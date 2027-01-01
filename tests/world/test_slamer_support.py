"""Synthetic RGB landmark projections, a sampled floor and an elevated block."""
import copy
import json

import numpy as np
import pytest

from robotics.world_worker import reconstruction_comparison as rc, slamer_support as support
from robotics.world_worker.geometry import write_point_cloud
from tests.world.test_comparison_measurements import scene


BASE = {'origin': [0., .4, 2.], 'forward': [0., 0., 1.], 'up': [0., -1., 0.]}


def fixture(tmp_path, angle=0.):
    cameras, marks, capture, _ = scene(basis='synthetic-fixture')
    cameras['captureSha256'] = capture['captureSha256']
    x, z = np.meshgrid(np.linspace(-1, 1, 51), np.linspace(2, 5, 61))
    floor = np.stack((x, .4 + x * np.tan(np.radians(angle)), z), axis=-1).reshape(-1, 3)
    block = np.mgrid[-.1:.11:.025, .19:.34:.025, 3:3.21:.025].reshape(3, -1).T
    points = np.concatenate((floor, block, [[.6, .3, 3.], [0., 0., -2.]]))
    ply = tmp_path / 'points.ply'
    write_point_cloud(ply, points, np.zeros_like(points), coordinate_frame='colmap')
    cameras['pointCloudSha256'] = rc.sha(ply)
    return capture, cameras, tmp_path, marks


def test_simulation_geometry_observed_gaps_and_nearest_record_per_pixel(tmp_path):
    inputs = fixture(tmp_path)
    report = support.assess(*inputs, base=BASE, out=tmp_path)
    json.dumps(report, allow_nan=False)
    assert report['passed'] and report['spanErrorM'] < 1e-10
    assert report['floorTiltDeg'] == pytest.approx(0., abs=1e-5)
    assert not report['surveyAccuracyValidated'] and not report['physicalRobotValidated']
    evidence = report['support']
    assert len(evidence['objects']) == 1
    obj = evidence['objects'][0]
    assert obj['points'] > 50 and obj['floorPointsBelow'] > 0
    assert obj['baseInference'] and obj['observedGapM'] > .05
    assert not evidence['clearanceVerified']
    meta = report['pointmap']
    assert meta['sha256'] == rc.sha(tmp_path / 'pointmap.npz')
    assert meta['referenceBasis'] == 'synthetic-fixture' and not meta['metricVerified']
    assert meta['frames'][1]['imageSha256'] == inputs[0]['frames'][1]['sha256']
    with np.load(tmp_path / 'pointmap.npz', allow_pickle=False) as data:
        assert int((data['object_id'] == obj['id']).sum()) == obj['points']
        assert data['offsets'][-1] == meta['samples']
        start, stop = data['offsets'][1:3]
        pixels = data['uv'][start:stop]
        assert len(np.unique(pixels, axis=0)) == len(pixels)
        # The elevated sample at (.6,.3,3) projects onto the floor at (.8,.4,4).
        match = np.all(pixels == [500, 351], axis=1)
        xyz = data['xyz_base_m'][data['point_index'][start:stop][match]]
        np.testing.assert_allclose(xyz, [[2.5, -1.5, .25]], atol=1e-6)


def test_withheld_changes_cannot_change_scale_or_cloud_and_block_export(tmp_path):
    inputs = fixture(tmp_path)
    initial = support.assess(*inputs)
    assert initial['floorReference'] == 'seed-camera-minus-y'
    assert not initial['independentGravityValidated'] and not initial['passed']
    inputs[-1]['spans'][1]['distanceMeters'] += .05
    result = support.assess(*inputs, base=BASE, out=tmp_path)
    assert result['status'] == 'held' and result['spanErrorM'] == pytest.approx(.05)
    assert initial['measurements']['scale'] == result['measurements']['scale']
    assert initial['support'] == result['support']
    assert not (tmp_path / 'pointmap.npz').exists()


def test_dense_without_floor_falls_back_only_after_checksum_verification(tmp_path):
    inputs = fixture(tmp_path)
    line = np.column_stack((np.zeros(120), np.linspace(-1, 1, 120), np.ones(120)))
    dense = tmp_path / 'dense.ply'
    write_point_cloud(dense, line, np.zeros_like(line), coordinate_frame='colmap')
    inputs[1]['densePointCloudSha256'] = rc.sha(dense)
    result = support.assess(*inputs, base=BASE)
    assert result['passed'] and result['sourcePlyName'] == 'points.ply'
    assert result['rejectedDenseFloor']['sourcePlySha256'] == rc.sha(dense)
    inputs[1]['densePointCloudSha256'] = '0' * 64
    with pytest.raises(ValueError, match='ledger'):
        support.assess(*inputs, base=BASE)


def test_missing_and_duplicate_checks_are_held(tmp_path):
    inputs = fixture(tmp_path)
    assert support.assess(*inputs[:-1])['status'] == 'held'
    marks = inputs[-1]
    marks['spans'] = marks['spans'][:1]
    assert not support.assess(*inputs)['passed']
    clone = copy.deepcopy(marks['landmarks'][1])
    clone['id'] = 'reused'
    marks['landmarks'].append(clone)
    marks['spans'].append({**marks['spans'][0], 'role': 'held-out', 'id': 'duplicate',
                           'landmarks': ['reused', 'p0']})
    assert 'Duplicate' in support.assess(*inputs)['reasons'][0]
    inputs[1]['frames'] = inputs[1]['frames'][:1]
    result = support.assess(*inputs)
    assert not result['passed'] and result['spanErrorM'] is None


def test_declared_up_and_floor_disagreement(tmp_path):
    inputs = fixture(tmp_path, 8.)
    result = support.assess(*inputs, base=BASE, out=tmp_path)
    assert result['status'] == 'held'
    assert result['floorTiltDeg'] == pytest.approx(8., abs=.01)
    assert not (tmp_path / 'pointmap.npz').exists()
    inputs[-1]['floorLandmarks'] = ['p0', 'p1', 'p5']
    result = support.assess(*inputs)
    assert result['floorReference'] == 'annotated-geometry'
    assert result['floorTiltDeg'] > 8.


def test_rejects_stale_or_ambiguous_inputs(tmp_path):
    inputs = fixture(tmp_path)
    with pytest.raises(ValueError, match='orthogonal'):
        support.assess(*inputs, base={**BASE, 'forward': BASE['up']})
    inputs[1]['densePointCloudSha256'] = 'a' * 64
    with pytest.raises(ValueError, match='regular local'):
        support.assess(*inputs)
    del inputs[1]['densePointCloudSha256']
    inputs[1]['pointCloudSha256'] = 'a' * 64
    with pytest.raises(ValueError, match='ledger'):
        support.assess(*inputs)


@pytest.mark.parametrize('index', [0, 1])
def test_uncertain_calibration_or_withheld_span_holds_export(tmp_path, index):
    inputs = fixture(tmp_path)
    inputs[-1]['spans'][index]['uncertaintyMeters'] = .031
    report = support.assess(*inputs, base=BASE, out=tmp_path)
    assert report['status'] == 'held' and 'uncertainty' in report['reasons'][0]
    assert not (tmp_path / 'pointmap.npz').exists()


def test_dense_takes_precedence_and_tiny_or_narrow_floor_holds(tmp_path):
    inputs = fixture(tmp_path)
    for count in (4, 500):
        dense = tmp_path / 'dense.ply'
        points = np.random.default_rng(27).uniform([-.01, .4, 2.], [.01, .4, 4.], (count, 3))
        write_point_cloud(dense, points, np.zeros_like(points), coordinate_frame='colmap')
        inputs[1]['densePointCloudSha256'] = rc.sha(dense)
        result = support.assess(*inputs, base=BASE, out=tmp_path)
        assert result['sourcePlyName'] == 'dense.ply' and result['status'] == 'held'
        assert not (tmp_path / 'pointmap.npz').exists()
        if count == 500:
            assert result['support']['minorFloorSpreadM'] < .2
