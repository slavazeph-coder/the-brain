"""Same-frame DA3 integration contracts; mocked inference is not qualification."""
from __future__ import annotations

import copy
from pathlib import Path
import sys
import types

import pytest

from robotics.world_worker import comparison_da3 as da3
from robotics.world_worker import comparison_measurements as measurements
from robotics.world_worker import reconstruction_comparison as comparison
from tests.world.test_reconstruction_comparison import prepared


def camera_evidence(capture):
    rows = []
    for index, frame in enumerate(capture['frames']):
        w, h = frame['width'], frame['height']
        # A known half-size raster makes the pixel-centre transform observable.
        rows.append({'image': frame['image'], 'imageSha256': frame['sha256'],
            'width': w // 2, 'height': h // 2, 'preparedWidth': w, 'preparedHeight': h,
            'preparedToCameraPixelCenter': [[.5, 0, -.25], [0, .5, -.25], [0, 0, 1]],
            'camera': {'model': 'PINHOLE', 'pixelConvention': 'integer-centres',
                       'params': [250., 250., (w // 2 - 1) / 2, (h // 2 - 1) / 2]},
            'cam_from_world': [[1., 0., 0., -float(index)], [0., 1., 0., 0.], [0., 0., 1., 0.]]})
    return {'schema': comparison.CAMERA_SCHEMA, 'captureSha256': capture['captureSha256'],
            'coordinateFrame': 'authored-interface-fixture-arbitrary', 'metricVerified': False, 'frames': rows}


def install_double(monkeypatch, writer):
    """Replace only the native seam; these tests do not install or run a model."""
    module = types.ModuleType('robotics.world_worker.depth_anything3')
    module.run_prepared = writer
    monkeypatch.setitem(sys.modules, module.__name__, module)
    import robotics.world_worker
    monkeypatch.setattr(robotics.world_worker, 'depth_anything3', module, raising=False)


def test_native_seam_uses_exact_ordered_jpegs_and_no_reference_inputs(tmp_path, monkeypatch):
    case, capture = prepared(tmp_path, exif=True)
    out = tmp_path / 'run'; out.mkdir()
    observed = []
    before = {p.name: p.read_bytes() for p in (case / 'frames').iterdir()}
    # A tempting neighbouring file must never become a predictor argument.
    (case / 'annotations.json').write_text('{"heldOutSecret":"never a predictor input"}')
    def native(paths, target, **settings):
        observed.append((paths, settings))
        comparison.write_json(target / 'cameras.json', camera_evidence(capture))
        return {'inferenceExecuted': True, 'metricVerified': False, 'points': 400,
                'device': {'type': settings['device']}}
    install_double(monkeypatch, native)
    result = da3.run(case, out, capture, source_dir=tmp_path / 'source', model_dir=tmp_path / 'model',
                     model='base', device='cpu', process_res=336)
    paths, settings = observed[0]
    assert paths == [case / 'frames' / row['image'] for row in capture['frames']]
    assert settings['preparations'] == capture['frames']
    assert settings['sources'] == capture['sources']
    assert settings['capture_sha256'] == capture['captureSha256']
    assert settings['model'] == 'base' and settings['process_res'] == 336
    assert not ({'annotations', 'extrinsics', 'intrinsics', 'known_cameras'} & settings.keys())
    assert {p.name: p.read_bytes() for p in (case / 'frames').iterdir()} == before
    assert result['inputFrames'] == result['registeredFrames'] == 3
    assert result['referenceCamerasUsed'] is result['heldOutReferencesUsedForInference'] is False
    assert result['scaleBasis'] == 'arbitrary-units' and not result['metricVerified']


@pytest.mark.parametrize('mutation,match', [
    (lambda value: value.update(captureSha256='0' * 64), 'different capture'),
    (lambda value: value['frames'][0].update(imageSha256='0' * 64), 'SHA-256'),
    (lambda value: value['frames'][0].pop('imageSha256'), 'hashes'),
    (lambda value: value['frames'][0].pop('preparedToCameraPixelCenter'), 'transforms'),
    (lambda value: value['frames'][0]['preparedToCameraPixelCenter'][0].__setitem__(0, 0.), 'invertible'),
    (lambda value: value['frames'][0]['cam_from_world'][0].__setitem__(0, -1.), 'proper'),
    (lambda value: value.update(metricVerified=True), 'unverified'),
    (lambda value: value['frames'].append(copy.deepcopy(value['frames'][0])), 'bounded'),
])
def test_camera_evidence_is_validated_even_without_reference_annotations(tmp_path, monkeypatch, mutation, match):
    case, capture = prepared(tmp_path)
    out = tmp_path / 'run'; out.mkdir()
    def native(paths, target, **settings):
        value = camera_evidence(capture); mutation(value)
        comparison.write_json(target / 'cameras.json', value)
        return {'inferenceExecuted': True, 'metricVerified': False}
    install_double(monkeypatch, native)
    with pytest.raises(ValueError, match=match):
        da3.run(case, out, capture, source_dir=tmp_path, model_dir=tmp_path)


@pytest.mark.parametrize('detail', [
    {'metricVerified': False}, {'inferenceExecuted': False, 'metricVerified': False},
    {'inferenceExecuted': True, 'metricVerified': True},
])
def test_missing_or_false_execution_provenance_cannot_become_completed_arm(tmp_path, monkeypatch, detail):
    case, capture = prepared(tmp_path)
    out = tmp_path / 'run'; out.mkdir()
    def native(paths, target, **settings):
        comparison.write_json(target / 'cameras.json', camera_evidence(capture))
        return detail
    install_double(monkeypatch, native)
    with pytest.raises(ValueError, match='real inference provenance'):
        da3.run(case, out, capture, source_dir=tmp_path, model_dir=tmp_path)


def test_changed_shared_frame_refuses_arm_after_native_return(tmp_path, monkeypatch):
    case, capture = prepared(tmp_path)
    out = tmp_path / 'run'; out.mkdir()
    def native(paths, target, **settings):
        comparison.write_json(target / 'cameras.json', camera_evidence(capture))
        paths[0].write_bytes(b'changed during inference')
        return {'inferenceExecuted': True, 'metricVerified': False}
    install_double(monkeypatch, native)
    with pytest.raises(ValueError, match='frame'):
        da3.run(case, out, capture, source_dir=tmp_path, model_dir=tmp_path)


def test_missing_camera_stays_in_denominator(tmp_path, monkeypatch):
    case, capture = prepared(tmp_path)
    out = tmp_path / 'run'; out.mkdir()
    def native(paths, target, **settings):
        evidence = camera_evidence(capture); evidence['frames'].pop()
        comparison.write_json(target / 'cameras.json', evidence)
        return {'inferenceExecuted': True, 'metricVerified': False}
    install_double(monkeypatch, native)
    result = da3.run(case, out, capture, source_dir=tmp_path, model_dir=tmp_path)
    assert result['inputFrames'] == 3 and result['registeredFrames'] == 2
    assert result['registrationFraction'] == pytest.approx(2 / 3)
    coverage = comparison.pose_coverage(capture, comparison.read_json(out / 'cameras.json'))
    assert coverage['missing'] == ['frame_0002.jpg']


def test_runner_freezes_da3_settings_and_retains_failure_alongside_colmap(tmp_path, monkeypatch):
    case, _ = prepared(tmp_path)
    calls = []
    def failed(command, log, *, timeout, env):
        calls.append((command, env))
        log.write_text('Authored transport fixture; no model inference.')
        return {'status': 'failed', 'exitCode': 7, 'coldWallSeconds': .1, 'timeoutSeconds': timeout}
    monkeypatch.setattr(comparison, 'bounded_process', failed)
    result = comparison.execute(case=case, out=tmp_path / 'run', engines=['colmap', 'depth-anything-3'],
        da3_source=tmp_path / 'source', da3_model_dir=tmp_path / 'weights', da3_model='base',
        da3_device='cuda', da3_process_res=336)
    assert [row['engine'] for row in result['runs']] == ['colmap', 'depth-anything-3']
    assert all(row['status'] == 'failed' for row in result['runs'])
    assert result['engineSettings']['depth-anything-3'] == {
        'model': 'base', 'device': 'cuda', 'processRes': 336,
        'referenceCamerasUsed': False, 'heldOutReferencesUsedForInference': False}
    assert '--da3-source' not in calls[0][0]
    command, env = calls[1]
    assert command[command.index('--da3-process-res') + 1] == '336'
    assert command[command.index('--da3-model-dir') + 1] == str((tmp_path / 'weights').resolve())
    assert env['HF_HUB_OFFLINE'] == env['TRANSFORMERS_OFFLINE'] == '1'
    assert comparison.ENGINES == ('colmap', 'vggt', 'vggt-ba')
    report = comparison.read_json(tmp_path / 'run/comparison.json')
    assert not report['promotion']['eligible']
    assert report['runs'][1]['status'] == 'failed'


@pytest.mark.parametrize('settings', [
    {'da3_model': 'large'}, {'da3_device': 'auto'}, {'da3_process_res': True},
    {'da3_process_res': 0}, {'da3_process_res': 505}, {'da3_process_res': 250},
])
def test_unreviewed_or_unbounded_settings_fail_before_creating_run(tmp_path, settings):
    case, _ = prepared(tmp_path)
    out = tmp_path / 'run'
    with pytest.raises(ValueError, match='DA3'):
        comparison.execute(case=case, out=out, engines=['depth-anything-3'], **settings)
    assert not out.exists()


def test_missing_installation_is_a_real_failed_subprocess_and_nonzero_cli(tmp_path):
    case, _ = prepared(tmp_path)
    out = tmp_path / 'run'
    code = comparison.main(['run', '--case', str(case), '--out', str(out),
                            '--engines', 'depth-anything-3', '--timeout', '15', '--python', sys.executable])
    assert code == 2
    row = comparison.read_json(out / 'run.json')['runs'][0]
    assert row['engine'] == 'depth-anything-3' and row['status'] == 'failed' and row['exitCode'] != 0
    assert '--da3-source and --da3-model-dir' in (out / 'depth-anything-3/engine.log').read_text()
    assert not (out / 'depth-anything-3/cameras.json').exists()


def test_da3_resized_camera_landmarks_score_in_shared_prepared_raster_without_metric_claim():
    from tests.world.test_comparison_measurements import scene
    cameras, annotations, capture, _ = scene(transformed=True, basis='synthetic-fixture')
    cameras['coordinateFrame'] = 'da3-opencv-world-arbitrary'
    cameras['captureSha256'] = capture['captureSha256']
    for row, frame in zip(cameras['frames'], capture['frames']):
        row.update(imageSha256=frame['sha256'], preparedWidth=frame['width'], preparedHeight=frame['height'])
    result = measurements.score(cameras, annotations, capture)
    assert result['summary']['validHeldOutCount'] == 7
    assert result['summary']['heldOutMaxAbsoluteErrorMeters'] < 1e-10
    assert result['nativeScale']['heldOutMedianAbsoluteErrorMeters'] is None
    assert not result['metricVerified'] and not result['independentAccuracyValidated']
    rows = [{'engine': 'depth-anything-3', 'status': 'completed', 'endToEndSeconds': .01,
             'measurementReport': result}]
    comparison.dimension_timing_gate(rows, predeclared=True, physical=False)
    assert not rows[0]['dimensionAndTimingGate']['passed']
