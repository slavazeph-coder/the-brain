"""Replay a small camera job and project the published RGB envelope onto the withheld frame."""
from hashlib import sha256
import json
from pathlib import Path
import sys

import numpy as np
from PIL import Image, ImageDraw
import pytest

from robotics.world_worker import camera_frames, object_envelope as envelope, object_scene, semantic_instances
from tests.world.test_camera_frames import rekey
from tests.world.test_semantic_instances import fixture

ROOT = Path(__file__).resolve().parents[2]
DESK = ROOT / 'brainsnn-r3f-app/public/world/examples/semantic-room'


def read(path):
    return json.loads(path.read_bytes())


def digest(path):
    return sha256(path.read_bytes()).hexdigest()


def make_pair(job, baseline=.45):
    cloud, masks = fixture(job)
    ledger = job / 'output/camera-frames.json'
    record = read(ledger)
    record['frames'][1]['cam_from_world'][0][3] = -baseline
    rekey(record)
    ledger.unlink()
    camera_frames.write(job, record)
    masks['ledgerSha256'] = digest(ledger)
    # Synthetic rectangular silhouettes of a panel 2 m in front of both cameras.
    for ref, frame, x in zip(masks['frames'], record['frames'], [16, 16 - round(20 * baseline)]):
        ref['frameId'] = frame['frame_id']
        ref['instances'] = [{'id': 'Q', 'label': 'Panel', 'runs': [[y * 64 + x, 12] for y in range(4, 19)]}]
    for name, value in [('cloud.json', cloud), ('frame-masks.json', masks)]:
        (job / name).write_text(json.dumps(value))
    receipt = semantic_instances.build(job, job / 'cloud.json', job / 'frame-masks.json')
    (job / 'instances.json').write_text(json.dumps(receipt))
    scene = object_scene.build(job / 'cloud.json', job / 'instances.json', pitch=.03)
    (job / 'objects.json').write_text(json.dumps(scene))
    (job / 'report.json').write_text(json.dumps({'schema': 'brainsnn.photo-objects.v1', 'decomposition': scene['capture'],
                                                 'sceneSha256': digest(job / 'objects.json')}))
    return scene


def test_cli_binds_world_frame_and_does_not_mutate_scene(tmp_path, monkeypatch):
    scene = make_pair(tmp_path)
    output = tmp_path / 'estimate.json'
    monkeypatch.setattr(sys, 'argv', ['object_envelope', '--job', str(tmp_path), '--out', str(output)])
    envelope.main()
    preview = read(output)
    assert preview['schema'] == 'brainsnn.object-envelope.v1' and preview['hypothesisOnly'] is True
    assert preview['sceneSha256'] == digest(tmp_path / 'objects.json')
    assert scene == read(tmp_path / 'objects.json') and not preview['rejected']
    obj, = preview['objects']
    assert obj['anchorCount'] == 3 and obj['viewCount'] == 2 and obj['parallaxDegrees'] > 8
    assert obj['id'] == scene['objects'][0]['id'] and {'physics', 'material', 'colors'}.isdisjoint(obj)
    world = np.reshape(obj['vertices'], (-1, 3)) - scene['capture']['translationM']
    assert np.all((1.97 <= world[:, 2]) & (world[:, 2] <= 2.03))
    for dx, start in [(0, 16), (-.45, 7)]:
        pixels = np.floor((world[:, :2] + [dx, 0]) * 40 / world[:, 2:3] + [20.5, 15.5])
        assert np.all((pixels >= [start, 4]) & (pixels < [start + 12, 19]))
    with pytest.raises(FileExistsError):
        envelope.main()


def test_weak_baseline_withholds_all_volume(tmp_path):
    make_pair(tmp_path, baseline=.2)
    preview = envelope.build(tmp_path)
    assert not preview['objects']
    rejected, = preview['rejected']
    assert rejected['parallaxDegrees'] < 8 and 'parallax' in rejected['reason']


@pytest.mark.parametrize('change', ['bytes', 'pose', 'rows', 'mask'])
def test_stale_or_forged_scene_refused(tmp_path, change):
    make_pair(tmp_path)
    scene, report = tmp_path / 'objects.json', tmp_path / 'report.json'
    if change == 'bytes':
        scene.write_bytes(scene.read_bytes() + b' ')
    elif change == 'pose':
        edited = read(scene)
        edited['objects'][0]['position'][1] += .1
        scene.write_text(json.dumps(edited))
        report.write_text(json.dumps({**read(report), 'sceneSha256': digest(scene)}))
    elif change == 'rows':
        path = tmp_path / 'instances.json'
        data = read(path)
        data['instances'][0]['pointIndices'] = [0, 1, 2]
        path.write_text(json.dumps(data))
    else:
        path = tmp_path / 'frame-masks.json'
        path.write_bytes(path.read_bytes() + b' ')
    with pytest.raises(ValueError):
        envelope.build(tmp_path)


def test_mask_holes_and_disconnected_cells():
    # The centre and all projected corners can be valid even with a conflicting pixel between them.
    bad = np.zeros((21, 21), dtype=int)
    bad[9, 10] = 1
    matrix = np.array([[500, 0, 10, 0], [0, 500, 10, 0], [0, 0, 1, 0]])
    assert not len(envelope._inside(np.array([[0, 0, 1]]), matrix, .9, 1.1, bad.cumsum(0).cumsum(1)))
    occupied = np.ones((5, 1, 1), dtype=bool)
    occupied[3] = False
    points = np.array([[x, .01, .01] for x in [.01, .04, .07, .13]])
    cells, count = envelope._anchored(occupied, points, np.zeros(3))
    assert count == 3 and cells[:, 0].tolist() == [0, 1, 2]
    with pytest.raises(envelope.Unsupported):
        envelope._anchored(occupied, np.repeat(points[:1], 5, axis=0), np.zeros(3))


def test_published_rgb_pair_on_the_reserved_fifth_camera(monkeypatch):
    monkeypatch.syspath_prepend(str(ROOT / 'scripts/world-demo/benchmark'))
    from tum_desk_holdout import HELD_SHA, REFERENCE

    masks = read(DESK / 'frame-masks.json')
    frames = read(DESK / 'views.json')['frames']
    held, = [f for f in frames if f['role'] == 'held-out']
    assert digest(DESK / held['file']) == held['imageSha256'] == HELD_SHA
    assert HELD_SHA not in [f['imageSha256'] for f in masks['frames']]
    scene, report, sidecar = [read(DESK / name) for name in ('rgb-objects.json', 'rgb-report.json', 'rgb-envelope.json')]
    assert sidecar['sceneSha256'] == report['sceneSha256'] == digest(DESK / 'rgb-objects.json')
    assert report['preparedFrames'] == report['registeredFrames'] == 4
    monitor, = [o for o in scene['objects'] if o['name'] == 'tv']
    obj, = sidecar['objects']
    assert obj['id'] == monitor['id'] and obj['anchorCount'] >= 3 and obj['parallaxDegrees'] >= 8
    assert {o['id'] for o in sidecar['rejected']} == {o['id'] for o in scene['objects']} - {obj['id']}
    assert all(o['parallaxDegrees'] < 8 for o in sidecar['rejected'])
    # Undo the simulated floor translation and align the first camera's heading to the TUM reference.
    shift = report['decomposition']['translationM']
    rotation = np.array(report['alignment']['worldToUpright'])[:, :3] @ np.array(frames[0]['cameraFromWorld'])[:, :3]
    pose = np.array(held['cameraFromWorld'])
    fx, fy, cx, cy = held['camera']['params']

    def mask(polygons):
        image = Image.new('1', (320, 240))
        draw = ImageDraw.Draw(image)
        for polygon in polygons:
            draw.polygon(polygon, fill=1)
        return np.asarray(image)

    target = mask(REFERENCE['tv'])

    def score(mesh, position):
        xyz = np.reshape(mesh['vertices'], (-1, 3)) + position - shift
        local = xyz @ rotation @ pose[:, :3].T + pose[:, 3]
        assert np.all(local[:, 2] > 0)
        uv = np.rint(local[:, :2] / local[:, 2:] * [fx, fy] + [cx, cy]).astype(int)
        tris = np.reshape(mesh['triangles'], (-1, 3))
        prediction = mask([list(map(tuple, p)) for p in uv[tris].tolist()])
        control = np.pad(prediction[:, :-50], ((0, 0), (50, 0)))
        return [(target & p).sum() / (target | p).sum() for p in (prediction, control)]

    observed, _ = score(monitor['geometry'], monitor['position'])
    estimated, shifted = score(obj, [0, 0, 0])
    print(f'RGB source IoU {observed:.3f}, estimate {estimated:.3f}, shifted estimate {shifted:.3f}')
    assert estimated >= .52 and estimated > max(observed, shifted) + .08
