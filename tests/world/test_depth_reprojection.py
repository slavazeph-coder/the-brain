import hashlib
import json

import numpy as np
import pytest

from robotics.world_worker.depth_reprojection import CAMERA, evaluate, main


def example():
    w, h = 40, 20
    k = {'fx': 20, 'fy': 20, 'cx': 19.5, 'cy': 9.5}
    # A foreground slab starts at world X=0, Z=2; the background plane is at Z=4.
    # Moving right by .2 m shifts the near edge two integer-centre pixels.
    def frame(i, edge):
        z = np.where(np.indices((h, w))[1] >= edge, 2.0, 4.0)
        return {'index': i, 'timeSeconds': i*.1, 'timestampBasis': 'source-pts',
                'camera': dict(k), 'depth': z.flatten().tolist(), 'height': h, 'width': w}
    s = {'schema': 'brainsnn.depth-sequence.v1', 'units': 'm', 'depthConvention': 'camera-z',
         'coordinateFrame': CAMERA, 'scale': {'basis': 'authored-fixture', 'verified': False},
         'source': {'kind': 'video', 'sha256': 'a'*64}, 'frames': [frame(0, 20), frame(1, 18)]}
    m = np.eye(4)
    n = m.copy()
    n[0, 3] = .2
    p = {'schema': 'brainsnn.depth-poses.v1', 'sourceSha256': 'a'*64, 'coordinateFrame': CAMERA,
         'poseConvention': 'camera-to-world', 'translationUnits': 'm', 'poseSource': 'synthetic fixture',
         'frames': [{'index': i, 'timeSeconds': i*.1, 'worldFromCamera': pose.tolist()}
                    for i, pose in enumerate((m, n))]}
    return s, p


def files(tmp, s, p, **overrides):
    sequence, poses = tmp/'source.json', tmp/'pose.json'
    sequence.write_text(json.dumps(s))
    p = dict(p, depthArtifactSha256=hashlib.sha256(sequence.read_bytes()).hexdigest())
    p.update(overrides)
    poses.write_text(json.dumps(p))
    return sequence, poses


def test_moving_camera_observes_static_corner_and_zbuffer(tmp_path):
    s, p = example()
    report = evaluate(*files(tmp_path, s, p))
    forward, back = (report['pairs'][0][d] for d in ('forward', 'reverse'))
    assert report['supportedDirections'] == 2
    assert forward['sourceZBufferCollisions'] == 20
    assert forward['comparedPixels'] == 760 and back['comparedPixels'] == 760
    assert forward['agreementFraction'] == 1 and back['agreementFraction'] == 1
    assert forward['p90AbsoluteResidualM'] == pytest.approx(0)
    assert report['accuracyVerified'] is False
    assert report['pairs'][0]['baselineMetres'] == pytest.approx(.2)


def test_axis_depth_under_forward_motion(tmp_path):
    s, p = example()
    s['frames'][0]['depth'] = [4.] * 800
    s['frames'][1]['depth'] = [3.8] * 800
    p['frames'][1]['worldFromCamera'][0][3] = 0
    p['frames'][1]['worldFromCamera'][2][3] = .2
    row = evaluate(*files(tmp_path, s, p))['pairs'][0]['forward']
    assert row['comparedPixels'] > 500 and row['p90AbsoluteResidualM'] == pytest.approx(0)


def test_true_disagreement_is_retained_even_if_target_is_nearer(tmp_path):
    s, p = example()
    for index, z in enumerate((2, 1)):
        s['frames'][index]['depth'] = [z] * 800
    pair = evaluate(*files(tmp_path, s, p))['pairs'][0]
    assert pair['forward']['targetNearerCount'] == pair['forward']['comparedPixels']
    assert pair['reverse']['sourceNearerCount'] == pair['reverse']['comparedPixels']
    assert pair['forward']['agreementFraction'] == 0 and pair['forward']['medianAbsoluteResidualM'] == 1


@pytest.mark.parametrize('reason', ['out-of-view', 'missing-depth', 'too-little-support'])
def test_unsupported_frames_never_score_and_return_exit_three(tmp_path, reason):
    s, p = example()
    if reason == 'out-of-view':
        p['frames'][1]['worldFromCamera'][0][3] = 1000
    else:
        s['frames'][1]['depth'] = [None]*800
        if reason == 'too-little-support':
            s['frames'][1]['depth'][:15] = [1]*15
    inputs = files(tmp_path, s, p)
    row = evaluate(*inputs)['pairs'][0]['forward']
    assert row['status'] == 'insufficient-overlap' and row['medianAbsoluteResidualM'] is None
    assert main([*(str(p) for p in inputs), '--out', str(tmp_path/'report.json')]) == 3


@pytest.mark.parametrize('problem', ['source', 'artifact', 'time', 'units', 'handedness', 'depth', 'duplicate-index'])
def test_incompatible_evidence_is_rejected(tmp_path, problem):
    s, p = example()
    overrides = {}
    if problem == 'source':
        p['sourceSha256'] = 'b'*64
    elif problem == 'artifact':
        overrides['depthArtifactSha256'] = '0'*64
    elif problem == 'time':
        p['frames'][1]['timeSeconds'] += .01
    elif problem == 'units':
        p['translationUnits'] = 'cm'
    elif problem == 'handedness':
        p['frames'][1]['worldFromCamera'][0][0] = -1
    elif problem == 'duplicate-index':
        p['frames'][1]['index'] = s['frames'][1]['index'] = 0
    else:
        s['frames'][1]['depth'][0] = -1
    with pytest.raises(ValueError):
        evaluate(*files(tmp_path, s, p, **overrides))


def test_calibrated_intrinsics_must_match_each_grid(tmp_path):
    s, p = example()
    p['intrinsicsSource'] = 'Known pinhole camera in fixture'
    for depth, pose in zip(s['frames'], p['frames']):
        pose['rasterCamera'] = {**depth['camera'], 'width': 40, 'height': 20}
    report = evaluate(*files(tmp_path, s, p))
    assert report['intrinsicsSource'] == p['intrinsicsSource']
    p['frames'][0]['rasterCamera']['width'] = 640
    with pytest.raises(ValueError, match='dimensions'):
        evaluate(*files(tmp_path, s, p))


def test_shared_scale_error_on_a_plane_is_unobservable_with_lateral_motion(tmp_path):
    s, p = example()
    # Both model depths are 3 m. A separate sensor could observe a 4 m planar wall.
    for f in s['frames']:
        f['depth'] = [3.] * 800
    report = evaluate(*files(tmp_path, s, p))
    assert report['pairs'][0]['forward']['agreementFraction'] == 1
    assert report['accuracyVerified'] is False


def test_sensor_reference_retains_its_own_provenance(tmp_path):
    s, p = example()
    s['schema'] = 'brainsnn.rgbd-reference.v1'
    with pytest.raises(ValueError, match='sensor-reported'):
        evaluate(*files(tmp_path, s, p))
    s['scale'] = {'basis': 'sensor-reported', 'verified': False}
    report = evaluate(*files(tmp_path, s, p))
    assert report['scaleBasis'] == 'sensor-reported' and report['depthSchema'] == 'brainsnn.rgbd-reference.v1'
