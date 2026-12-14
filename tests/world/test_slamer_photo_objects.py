"""Exercise both local RGB paths with real TUM desk images. No weights or depth inputs."""
import hashlib
import importlib
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys

import numpy as np
from PIL import Image, ImageDraw
import pytest

from robotics.world_worker import object_scene

ROOT = Path(__file__).resolve().parents[2]
DESK = ROOT/'brainsnn-r3f-app/public/world/examples/semantic-room'
SCRIPT = ROOT/'scripts/world-demo/photo-objects.mjs'
VIEWS = json.loads((DESK/'views.json').read_text())['frames'][:4]


def sha(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def run_capture(out, *inputs):
    # Use this test environment's interpreter for both Python subprocesses.
    env = dict(os.environ, PATH=str(Path(sys.executable).parent) + os.pathsep + os.environ['PATH'])
    subprocess.run(['node', SCRIPT, *inputs, '--frames', '4', '--out', out,
                    '--baseline', '0,3,0.5437664', '--intrinsics', '517.3,516.5,318.6,255.3',
                    '--up=-0.009900866,-0.8520857,-0.5233087', '--radius', '2.5'],
                   cwd=ROOT, env=env, check=True, timeout=120)
    report = json.loads((out/'report.json').read_text())
    scene = json.loads((out/'objects.json').read_text())
    assert report['registeredFrames'] == report['preparedFrames'] == 4
    assert report['sceneSha256'] == sha(out/'objects.json')
    assert report['uprightSha256'] == sha(out/'upright.ply')
    assert report['metricVerified'] is report['segmentationVerified'] is report['physicalRobotValidated'] is False
    assert report['cloud'] == 'dense.ply' and report['outsideRadius'] > 0
    assert report['cloudSha256'] == sha(out/'run/slamer-v2/dense.ply')
    assert scene['simulationOnly'] is True
    assert all(o['geometry']['type'] == 'mesh' and o['geometry']['colors'] for o in scene['objects'])

    # Frames 1 and 2 contribute RGB to the map, but their camera separations
    # were not used to set scale. Catch regressions in translation, scale and axes.
    alignment = report['alignment']
    transform = np.array(alignment['worldToUpright'])
    rows = json.loads((out/'run/slamer-v2/cameras.json').read_text())['frames']
    for i in (1,2):
        est = np.array(rows[i]['cam_from_world'])
        ref = np.array(VIEWS[i]['cameraFromWorld'])
        centre = -est[:,:3].T @ est[:,3]
        pred = (transform[:,:3] @ centre + transform[:,3]) * alignment['metresPerUnit']
        assert np.linalg.norm(pred - (-ref[:,:3].T @ ref[:,3])) < .05
    return scene, report['decomposition']


def monitor_coverage(job, scene, monkeypatch):
    # Diagnostic only. Does the observed fragment cover the reserved view's whole
    # monitor outline? Reuse the published trace and restore reference heading.
    monkeypatch.syspath_prepend(str(ROOT/'scripts/world-demo/benchmark'))
    from tum_desk_holdout import HELD_SHA, REFERENCE

    held, = [v for v in json.loads((DESK/'views.json').read_text())['frames'] if v['role'] == 'held-out']
    assert sha(DESK/held['file']) == HELD_SHA
    obj = next(o for o in scene['objects'] if o['name'] == 'tv')
    xyz = np.reshape(obj['geometry']['vertices'],(-1,3)) + obj['position'] - scene['capture']['translationM']
    triangles = np.reshape(obj['geometry']['triangles'],(-1,3))
    alignment = json.loads((job/'report.json').read_text())['alignment']
    camera = np.array(held['cameraFromWorld'])
    basis = np.array(alignment['worldToUpright'])[:,:3]
    original = xyz @ basis @ np.array(VIEWS[0]['cameraFromWorld'])[:,:3]
    local = original @ camera[:,:3].T + camera[:,3]
    assert np.all(local[:,2] > 0)
    fx, fy, cx, cy = held['camera']['params']
    pixels = np.rint(local[:,:2] / local[:,2:] * [fx,fy] + [cx,cy]).astype(int)

    def silhouette(polygons):
        canvas = Image.new('1',(320,240))
        draw = ImageDraw.Draw(canvas)
        for polygon in polygons:
            draw.polygon(polygon,fill=1)
        return np.asarray(canvas)

    reference = silhouette(REFERENCE['tv'])
    rendered = silhouette([list(map(tuple,p)) for p in pixels[triangles].tolist()])
    overlap = np.count_nonzero(rendered & reference)
    print(f'Monitor coverage {overlap}/{reference.sum()} pixels, IoU {overlap / (rendered | reference).sum():.3f}')


def test_rgb_only_camera_reprojection_reuses_original_pixels_and_rejects_stale_masks(tmp_path, monkeypatch):
    photos = tmp_path/'photos'
    photos.mkdir()
    for row in VIEWS:
        path = DESK/row['file']
        assert row['role'] == 'fusion' and sha(path) == row['imageSha256']
        shutil.copyfile(path, photos/path.name)
    job = tmp_path/'review'
    scene, report = run_capture(job,'--photos',photos,'--masks',DESK/'frame-masks.json')
    assert report['method'] == 'reprojected-masks'
    assert report['originalMaskSha256'] == sha(DESK/'frame-masks.json')
    assert report['source']['sourceSha256'] == sha(job/'cloud.json')
    assert report['source']['ledgerSha256'] == sha(job/'output/camera-frames.json')
    assert report['source']['sourceArtifactSha256'] == sha(job/'run/slamer-v2/dense.ply')
    assert report['unassignedCount'] > 0
    assert {o['name'] for o in scene['objects']} >= {'tv','dining table','book'}
    assert all(o['physics']['fixed'] and o['source']['sha256'] == sha(job/'cloud.json') for o in scene['objects'])
    replay = object_scene.build(job/'cloud.json',job/'instances.json',job=job,masks=job/'frame-masks.json',pitch=.03)
    assert replay['objects'] == scene['objects']
    monitor_coverage(job,replay,monkeypatch)

    helper = importlib.import_module('scripts.world-demo.photo_object_masks')
    masks = json.loads((DESK/'frame-masks.json').read_text())
    for field, value in [('imageSha256','0'*64), ('width',640), ('imageSha256',VIEWS[1]['imageSha256'])]:
        stale = {**masks,'frames':[{**masks['frames'][0],field:value},*masks['frames'][1:]]}
        (job/'stale.json').write_text(json.dumps(stale))
        with pytest.raises(ValueError, match='distinct registered raster'):
            helper.reproject_masks(job,job/'stale.json',job/'output/camera-frames.json',job/'changed.json')
        assert not (job/'changed.json').exists()


def test_video_only_geometric_regions_are_bound_to_upright_cloud(tmp_path):
    av = pytest.importorskip('av')
    path = tmp_path/'desk.mp4'
    with av.open(str(path),mode='w') as movie:
        stream = movie.add_stream('mpeg4',rate=5)
        stream.width, stream.height, stream.pix_fmt, stream.bit_rate = 640, 480, 'yuv420p', 4_000_000
        for row in VIEWS:
            with Image.open(DESK/row['file']) as photo:
                frame = photo.convert('RGB').resize((640,480),Image.Resampling.BICUBIC)
                for packet in stream.encode(av.VideoFrame.from_image(frame)):
                    movie.mux(packet)
        for packet in stream.encode():
            movie.mux(packet)
    job = tmp_path/'review'
    scene, report = run_capture(job,'--video',path,'--gap','.012')
    assert len(scene['objects']) == report['objectCount'] > 1
    assert report['sha256'] == sha(job/'upright.ply')
    assert all(o['source']['sha256'] == report['sha256'] for o in scene['objects'])
