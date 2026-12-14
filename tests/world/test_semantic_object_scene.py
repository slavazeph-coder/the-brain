"""Test native capture conversion against actual RGB-D evidence and an authored camera job."""
from hashlib import sha256
import json
from pathlib import Path
import sys

import numpy as np
import pytest
from PIL import Image, ImageDraw

from robotics.world_worker import object_scene as studio
from tests.world.test_semantic_instances import fixture, run

DESK = Path(__file__).resolve().parents[2] / 'brainsnn-r3f-app/public/world/examples/semantic-room'


def _write(path, value):
    path.write_text(json.dumps(value))
    return path


def _mesh(obj):
    g = obj['geometry']
    assert g['type'] == 'mesh'
    xyz = np.reshape(g['vertices'], (-1, 3))
    colors = np.reshape(g['colors'], (-1, 3))
    triangles = np.reshape(g['triangles'], (-1, 3))
    assert colors.shape == xyz.shape and colors.dtype.kind == 'i' and colors.min() >= 0 and colors.max() <= 255
    assert np.allclose(xyz.max(axis=0), np.array(obj['size']) / 2, atol=1e-7)
    assert np.allclose(xyz.min(axis=0), -np.array(obj['size']) / 2, atol=1e-7)
    assert np.array_equal(np.unique(triangles), np.arange(len(xyz)))
    a, b, c = xyz[triangles].transpose(1, 0, 2)
    assert np.all(np.linalg.norm(np.cross(b - a, c - a), axis=1) > 0)
    return xyz, triangles


def test_real_desk_source_pose_color_and_mesh():
    report = json.loads((DESK / 'instances.json').read_bytes())
    scene = studio.build(DESK / 'cloud.json', DESK / 'instances.json', masks=DESK / 'frame-masks.json')
    assert scene['schema'] == 'brainsnn.object-scene.v1' and scene['units'] == 'm' and scene['frame'] == 'right-handed-y-up'
    assert scene == json.loads((DESK / 'objects.json').read_bytes())
    evidence = scene['capture']
    assert evidence['source'] == report['source'] and evidence['maskFileChecked']
    assert evidence['instancesSha256'] == sha256((DESK / 'instances.json').read_bytes()).hexdigest()
    assert evidence['maskSha256'] == report['maskInput']['sha256']
    assert evidence['translationM'] == [0, 1.43802, 0]
    assert evidence['metricVerified'] is evidence['physicalAccuracyValidated'] is False
    assert evidence['unassignedCount'] == 4184 and sum(s['pointCount'] for s in evidence['surfaces']) == 1982
    assert [o['name'] for o in scene['objects']] == ['tv', 'chair', 'dining table', 'book']
    for obj, item in zip(scene['objects'], report['instances']):
        assert obj['id'] == item['id']
        assert obj['source'] == {'kind': 'capture', 'sha256': report['source']['sourceSha256'], 'ref': item['id']}
        assert obj['physics']['fixed'] and obj['material']['color'] == '#ffffff'
        assert obj['rotation'] == [0, 0, 0, 1] and min(obj['size']) >= .005
        xyz, _ = _mesh(obj)
        original = xyz + obj['position'] - evidence['translationM']
        assert np.allclose(original.min(axis=0), item['bounds']['min'])
        assert np.allclose(original.max(axis=0), item['bounds']['max'])
        assert len(set(obj['geometry']['colors'])) > 1
    assert scene['objects'] == studio.build(DESK / 'cloud.json', DESK / 'instances.json')['objects']


def test_published_mesh_silhouettes_on_reserved_camera(monkeypatch):
    # Reuse the original hand-drawn outlines. Compare projected triangles, not cloud centres.
    monkeypatch.syspath_prepend(str(Path(__file__).resolve().parents[2] / 'scripts/world-demo/benchmark'))
    from tum_desk_holdout import HELD_SHA, REFERENCE

    scene = json.loads((DESK / 'objects.json').read_bytes())
    manifest = json.loads((DESK / 'views.json').read_bytes())
    camera, = [f for f in manifest['frames'] if f['role'] == 'held-out']
    assert sha256((DESK / camera['file']).read_bytes()).hexdigest() == camera['imageSha256'] == HELD_SHA
    masks = json.loads((DESK / 'frame-masks.json').read_bytes())
    assert all(f['frameId'] != camera['frameId'] and f['imageSha256'] != HELD_SHA for f in masks['frames'])
    matrix = np.array(camera['cameraFromWorld'])
    fx, fy, cx, cy = camera['camera']['params']

    def mask(polygons):
        image = Image.new('1', (320, 240))
        draw = ImageDraw.Draw(image)
        for polygon in polygons:
            draw.polygon(polygon, fill=1)
        return np.asarray(image)

    def iou(left, right):
        return (left & right).sum() / (left | right).sum()

    by_name = {obj['name']: obj for obj in scene['objects']}
    for label, minimum in [('tv', .48), ('chair', .77)]:
        obj = by_name[label]
        xyz, triangles = _mesh(obj)
        original = xyz + obj['position'] - scene['capture']['translationM']
        local = original @ matrix[:, :3].T + matrix[:, 3]
        assert np.all(local[:, 2] > 0)
        pixels = np.rint(local[:, :2] / local[:, 2:] * [fx, fy] + [cx, cy]).astype(int)
        outline = mask(REFERENCE[label])
        rendered = mask([list(map(tuple, p)) for p in pixels[triangles].tolist()])
        control = np.pad(rendered[:, :-50], ((0, 0), (50, 0)))
        score, shifted = iou(outline, rendered), iou(outline, control)
        print(f'{label}: silhouette IoU {score:.3f}, shifted control {shifted:.3f}')
        assert score >= minimum and score > shifted + .08


def test_replay_original_job_and_compare_saved_fusion(tmp_path):
    cloud, masks = fixture(tmp_path)
    report = run(tmp_path, cloud, masks)
    saved = _write(tmp_path / 'instances.json', report)
    args = dict(job=tmp_path, masks=tmp_path / 'masks.json', context=True)
    scene = studio.build(tmp_path / 'review.json', saved, **args)
    assert scene['capture']['method'] == 'camera-replay'
    assert scene['objects'] == studio.build(tmp_path / 'review.json', **args)['objects']
    assert [o['name'] for o in scene['objects']] == ['Chair', 'Chair', 'Unassigned samples']
    assert len({o['id'] for o in scene['objects']}) == 3
    for obj in scene['objects']:
        _mesh(obj)
        assert min(obj['size']) >= .005 and obj['position'][1] >= obj['size'][1] / 2
    # A self-consistent subset could pass a structural check, but cannot match the full camera replay.
    report['instances'].pop()
    report['unassignedCount'] += 3
    _write(saved, report)
    with pytest.raises(ValueError, match='camera job'):
        studio.build(tmp_path / 'review.json', saved, **args)


@pytest.mark.parametrize('fault', ['cloudBytes', 'pointsSha256', 'units', 'coordinateFrame', 'maskBytes', 'sourceHash',
                                   'label', 'boolIndex', 'overlap', 'order', 'bounds', 'count', 'duplicateView',
                                   'maskRef', 'weakSupport', 'verified', 'identity', 'imageReuse'])
def test_refuse_stale_or_modified_capture(tmp_path, fault):
    report = json.loads((DESK / 'instances.json').read_bytes())
    cloud, masks = DESK / 'cloud.json', DESK / 'frame-masks.json'
    one, two = report['instances'][:2]
    if fault == 'cloudBytes':
        cloud = _write(tmp_path / 'different-serialization.json', json.loads(cloud.read_bytes()))
    elif fault in ('pointsSha256', 'units', 'coordinateFrame'):
        report['source'][fault] = '0' * 64
    elif fault == 'maskBytes':
        masks = _write(tmp_path / 'masks.json', json.loads(masks.read_bytes()))
    elif fault == 'sourceHash':
        report['source']['sourceArtifactSha256'] = 'bad'
    elif fault == 'label':
        one['label'] = 'chair'
    elif fault == 'boolIndex':
        one['pointIndices'][0] = True
    elif fault == 'overlap':
        two['pointIndices'] = one['pointIndices']
    elif fault == 'order':
        one['pointIndices'].reverse()
    elif fault == 'bounds':
        one['bounds']['min'][0] += .01
    elif fault == 'count':
        report['unassignedCount'] += 1
    elif fault == 'duplicateView':
        one['views'][1] = one['views'][0]
    elif fault == 'maskRef':
        one['views'][0]['maskId'] = 'missing'
    elif fault == 'weakSupport':
        for v in one['views']:
            v['pointCount'] = 1
    elif fault == 'verified':
        report['metricVerified'] = True
    elif fault == 'identity':
        one['id'] = two['id']
    elif fault == 'imageReuse':
        for v in one['views']:
            v['imageSha256'] = one['views'][0]['imageSha256']
        masks = None
    with pytest.raises(ValueError):
        studio.build(cloud, _write(tmp_path / 'instances.json', report), masks=masks)


def test_automatic_clusters_use_the_same_compiler_memberships():
    scene = studio.build(DESK / 'cloud.json')
    evidence = scene['capture']
    assert evidence['method'] == 'compiler-clusters' and len(scene['objects']) > 1
    assert all(o['id'].startswith('cluster-') for o in scene['objects'])
    assert sum(s['pointCount'] for s in evidence['surfaces']) + evidence['unassignedCount'] == 6166
    assert scene == studio.build(DESK / 'cloud.json')


def test_internal_faces_removed_and_corner_colors_averaged(tmp_path):
    cloud = {'units': 'm', 'coordinateFrame': 'right-handed-y-up',
             'points': [[0, 0, 0, 255, 0, 0], [.1, .05, .05, 0, 0, 255]]}
    path = _write(tmp_path / 'small.json', cloud)
    with pytest.raises(ValueError, match='objects'):
        studio.build(path)
    obj, = studio.build(path, context=True)['objects']
    xyz, triangles = _mesh(obj)
    assert len(xyz) == 12 and len(triangles) == 20
    a, b, c = xyz[triangles].transpose(1, 0, 2)
    assert np.all(np.sum(np.cross(b - a, c - a) * a, axis=1) > 0)  # Outward winding.
    colors = np.reshape(obj['geometry']['colors'], (-1, 3))
    assert np.all(colors[xyz[:, 0] == 0] == [128, 0, 128])


def test_budget_coarsens_instead_of_dropping_members(tmp_path, monkeypatch):
    monkeypatch.setattr(studio, 'MAX_CELLS', 40)
    scene = studio.build(DESK / 'cloud.json', DESK / 'instances.json', pitch=.005, context=True)
    assert sum(s['occupiedCells'] for s in scene['capture']['surfaces']) <= 40
    assert sum(s['pointCount'] for s in scene['capture']['surfaces']) == 6166
    assert len(scene['objects']) == 5
    for obj in scene['objects']:
        _mesh(obj)


def test_cli_refuses_overwrite_and_invalid_inputs(tmp_path, monkeypatch):
    output = tmp_path / 'studio.json'
    monkeypatch.setattr(sys, 'argv', ['object_scene', '--cloud', str(DESK / 'cloud.json'), '--instances',
                                     str(DESK / 'instances.json'), '--out', str(output)])
    studio.main()
    original = output.read_bytes()
    assert len(json.loads(original)['objects']) == 4
    with pytest.raises(FileExistsError):
        studio.main()
    assert list(tmp_path.iterdir()) == [output] and output.read_bytes() == original
    for options in ({'job': tmp_path}, {'masks': DESK / 'frame-masks.json'}, {'pitch': 0}, {'pitch': float('nan')}):
        with pytest.raises(ValueError):
            studio.build(DESK / 'cloud.json', **options)
