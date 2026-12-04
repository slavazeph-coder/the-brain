"""External camera intake tests use authored cameras and reference distances."""
import copy
import json

import pytest

from robotics.world_worker import comparison_candidate as cc
from robotics.world_worker import reconstruction_comparison as rc


@pytest.fixture
def candidate(tmp_path):
    fixture = tmp_path / 'authored'
    rc.self_test(fixture)
    case = fixture / 'case'
    capture = rc.validate_capture(case)
    cameras = rc.read_json(fixture / 'run' / 'colmap' / 'cameras.json')
    cameras['captureSha256'] = capture['captureSha256']
    for camera, frame in zip(cameras['frames'], capture['frames']):
        camera['imageSha256'] = frame['sha256']
        camera['cam_from_world'][0][3] *= .5
    camera_path = tmp_path / 'cameras.json'
    rc.write_json(camera_path, cameras)
    return {'case': case, 'cameras': camera_path, 'annotations': fixture / 'annotations.json',
            'method': 'Authored pose candidate', 'source_revision': 'c' * 40, 'scale_basis': 'model-estimated',
            'checkpoint_sha256': ['f' * 64]}


def test_candidate_separates_native_scale_from_fitted_landmark_measurements(candidate):
    result = cc.score_candidate(**candidate)
    measurement = result['measurementReport']
    assert result['candidate']['provenance'] == 'operator-declared'
    assert result['poseCoverage']['withPose'] == 3
    assert result['captureConsistency']['status'] == 'not-checked'  # authored stills, no temporal meaning
    assert measurement['scale']['metresPerReconstructionUnit'] == pytest.approx(2.)
    assert measurement['nativeScale']['validHeldOutCount'] == 7
    assert measurement['nativeScale']['heldOutMedianAbsoluteErrorMeters'] > .25
    assert measurement['summary']['heldOutMaxAbsoluteErrorMeters'] < 1e-9
    assert measurement['triangulation']['heldOutDistancesUsedForFitting'] is False
    for flag in ('annotationsPredeclared', 'inputUseAttested', 'inferenceExecutedByBrainSNN',
                 'promotionEligible', 'metricVerified', 'surveyAccuracyValidated', 'physicalRobotValidated'):
        assert result[flag] is False


def test_arbitrary_units_are_never_scored_as_native_metres(candidate):
    result = cc.score_candidate(**{**candidate, 'scale_basis': 'arbitrary-units', 'checkpoint_sha256': []})
    report = result['measurementReport']
    assert report['nativeScale']['basis'] == 'arbitrary-units'
    assert report['nativeScale']['validHeldOutCount'] == 0
    assert report['nativeScale']['heldOutMedianAbsoluteErrorMeters'] is None
    assert report['summary']['validHeldOutCount'] == 7


def test_partial_cameras_keep_missing_frames_in_the_receipt(candidate):
    cameras = rc.read_json(candidate['cameras'])
    missing = cameras['frames'].pop()['image']
    rc.write_json(candidate['cameras'], cameras)
    result = cc.score_candidate(**candidate)
    assert result['poseCoverage']['missing'] == [missing]
    assert result['poseCoverage']['withPose'] == 2
    assert result['measurementReport']['summary']['validHeldOutCount'] == 7


@pytest.mark.parametrize(('bad_value', 'message'), [
    ('capture', 'exact shared capture'), ('absent_hash', 'prepared JPEG'), ('wrong_hash', 'differs from the shared'),
    ('metric', 'unverified comparison cameras'), ('reflected_pose', 'proper and rigid'),
    ('undocumented_resize', 'explicit pixel transform'),
])
def test_candidate_refuses_incompatible_or_unbound_camera_inputs(candidate, bad_value, message):
    cameras = rc.read_json(candidate['cameras'])
    first = cameras['frames'][0]
    if bad_value == 'capture':
        cameras['captureSha256'] = 'e' * 64
    elif bad_value == 'absent_hash':
        first.pop('imageSha256')
    elif bad_value == 'wrong_hash':
        first['imageSha256'] = 'e' * 64
    elif bad_value == 'metric':
        cameras['metricVerified'] = True
    elif bad_value == 'reflected_pose':
        first['cam_from_world'][1][1] *= -1
    else:
        first['width'] //= 2
    rc.write_json(candidate['cameras'], cameras)
    with pytest.raises(ValueError, match=message):
        cc.score_candidate(**candidate)


def test_candidate_checks_actual_prepared_frame_bytes(candidate):
    image = candidate['case'] / 'frames' / 'frame_0000.jpg'
    image.write_bytes(image.read_bytes() + b'x')
    with pytest.raises(ValueError, match='missing, modified or outside'):
        cc.score_candidate(**candidate)


@pytest.mark.parametrize(('key', 'value', 'message'), [
    ('source_revision', 'main', 'Source revision'),
    ('scale_basis', 'measured', 'native model-estimated'),
    ('checkpoint_sha256', [], 'At least one checkpoint'),
    ('checkpoint_sha256', ['f' * 64] * 2, 'distinct lowercase checkpoint'),
])
def test_candidate_checks_method_provenance(candidate, key, value, message):
    with pytest.raises(ValueError, match=message):
        cc.score_candidate(**{**candidate, key: value})


def test_cli_preserves_existing_reports(candidate, tmp_path):
    options = copy.deepcopy(candidate)
    weights = options.pop('checkpoint_sha256')[0]
    argv = [item for key, value in options.items() for item in (f'--{key.replace("_", "-")}', str(value))]
    out = tmp_path / 'review.json'
    argv += ['--checkpoint-sha256', weights, '--out', str(out)]
    assert cc.main(argv) == 0
    original = out.read_bytes()
    assert json.loads(original)['schema'] == cc.SCHEMA
    assert cc.main(argv) == 1
    assert out.read_bytes() == original
