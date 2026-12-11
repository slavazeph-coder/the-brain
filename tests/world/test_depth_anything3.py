"""Geometry/integrity contracts use authored predictions; actual inference is a separate CLI qualification."""
from pathlib import Path
from types import SimpleNamespace
import json
import numpy as np
import pytest
from PIL import Image

from robotics.world_worker import camera_frames, depth_anything3 as da3


def plane_prediction(n=2, h=28, w=42):
    rgb = np.zeros((n, h, w, 3), np.uint8)
    depth = np.full((n, h, w), 2., np.float32)
    conf = np.full_like(depth, 2.)
    k = np.repeat(np.array([[[40., 0, w/2], [0, 40., h/2], [0, 0, 1]]]), n, axis=0)
    poses = np.repeat(np.eye(4)[None, :3], n, axis=0)
    poses[:, 0, 3] = -np.arange(n)*.1
    return SimpleNamespace(depth=depth, conf=conf, processed_images=rgb, extrinsics=poses, intrinsics=k, is_metric={}, sky=None)


def screened(prediction, **kwargs):
    d, c, rgb, poses, k, sky = da3.validate_prediction(prediction, prediction.processed_images)
    return da3.consistent_preview(d, c, rgb, poses, k, sky, **kwargs)


def test_camera_z_lifting_and_crossview_roundtrip():
    p = plane_prediction()
    points, colours, counts, support, consistency = screened(p, confidence_percentile=0)
    assert len(points) == sum(row['consistent_points'] for row in counts)
    assert np.allclose(points[:, 2], -2)
    assert support.shape == p.depth.shape
    assert support.max() == 1
    assert consistency['directed_pairs'] == 2
    assert consistency['checked_pairs'] == 1
    assert consistency['qualified_accuracy'] is False
    assert counts[0]['consistent_points'] < counts[0]['predicted_pixels']


def test_overconfident_inconsistent_depth_is_rejected():
    p = plane_prediction(); p.depth[1] = 5; p.conf[:] = 10000
    with pytest.raises(ValueError, match='consistent points'):
        screened(p, confidence_percentile=0)


def test_coincident_cameras_cannot_support_each_other():
    p = plane_prediction(); p.extrinsics[1] = p.extrinsics[0]
    with pytest.raises(ValueError, match='consistent points'):
        screened(p)


def test_holes_sky_nonfinite_and_low_confidence_do_not_gain_support():
    p = plane_prediction(); p.sky = np.zeros_like(p.depth, dtype=bool)
    p.depth[0, :3] = np.nan; p.depth[1, :3] = np.nan
    p.sky[:, 3:5] = True; p.conf[:, 5:7] = np.inf
    points, _, counts, support, _ = screened(p)
    assert np.isfinite(points).all()
    assert support[:, :7].sum() == 0
    assert all(row['eligible_points'] < row['predicted_pixels'] for row in counts)


def test_preview_budget_does_not_change_consistency_denominator():
    p = plane_prediction()
    full = screened(p, max_points=200000)
    small = screened(p, max_points=100)
    assert len(small[0]) <= 100
    assert [r['consistent_points'] for r in small[2]] == [r['consistent_points'] for r in full[2]]
    assert np.array_equal(small[3], full[3])


@pytest.mark.parametrize('mutation', ['reflection','scale','skew','negative_focal','nan_pose','huge_focal','wrong_rgb','metric'])
def test_prediction_geometry_and_provenance_rejections(mutation):
    p = plane_prediction(); expected = p.processed_images.copy()
    if mutation == 'reflection': p.extrinsics[0, 0, 0] = -1
    if mutation == 'scale': p.extrinsics[0, :3, :3] *= 2
    if mutation == 'skew': p.intrinsics[0, 0, 1] = .1
    if mutation == 'negative_focal': p.intrinsics[0, 0, 0] = -1
    if mutation == 'nan_pose': p.extrinsics[0, 0, 3] = np.nan
    if mutation == 'huge_focal': p.intrinsics[0, 0, 0] = 1e100
    if mutation == 'wrong_rgb': p.processed_images[0] = 255
    if mutation == 'metric': p.is_metric = True
    with pytest.raises(ValueError): da3.validate_prediction(p, expected)


def test_homogeneous_extrinsics_have_explicit_last_row():
    p = plane_prediction()
    ext = np.repeat(np.eye(4)[None], 2, axis=0); ext[:, :3] = p.extrinsics
    p.extrinsics = ext
    assert da3.validate_prediction(p, p.processed_images)[3].shape == (2, 3, 4)
    p.extrinsics[0, 3, 3] = 2
    with pytest.raises(ValueError, match='homogeneous'): da3.validate_prediction(p, p.processed_images)


def test_exact_pixel_center_resize_and_mixed_aspect_crop():
    plans = da3.preprocessing_plan([(400, 300), (300, 400)], 252)
    assert plans[0]['resized_size'] == [252, 196]
    assert plans[1]['resized_size'] == [196, 252]
    assert plans[0]['model_size'] == [196, 196]
    assert plans[0]['crop_left_top'] == [28, 0]
    m = np.asarray(plans[0]['preparedToModelPixelCenter'])
    mapped = m @ [199.5, 149.5, 1]
    assert np.allclose(mapped, [97.5, 97.5, 1])


@pytest.mark.parametrize('kwargs', [{'count':13}, {'count':1}, {'process_res':113}, {'process_res':518},
    {'device':'auto'}, {'max_points':True}, {'confidence_percentile':float('nan')},
    {'consistency_relative':0}, {'min_consistent_views':0}, {'min_consistent_views':2}])
def test_settings_are_explicit_and_bounded(kwargs):
    values = {'count':2, **kwargs}
    with pytest.raises(ValueError): da3.validate_settings(**values)


def input_photos(tmp_path):
    result = []
    for i in range(2):
        rgb = np.zeros((112, 168, 3), np.uint8)
        rgb[..., i] = np.arange(168, dtype=np.uint8)[None]
        path = tmp_path/f'image_{i:04d}.png'; Image.fromarray(rgb).save(path)
        result.append(path)
    return result


@pytest.fixture
def fake_native(monkeypatch):
    def predict(rasters, **kwargs):
        expected = da3._expected_rasters(rasters, da3.preprocessing_plan([(r.shape[1], r.shape[0]) for r in rasters], kwargs['process_res']))
        p = plane_prediction(len(rasters), expected.shape[1], expected.shape[2]); p.processed_images = expected
        return p, {'inference_executed': False, 'inferenceExecuted': False, 'metricVerified': False,
                   'fixture': 'Authored contract prediction; no learned model executed'}
    monkeypatch.setattr(da3, '_predict', predict)
    monkeypatch.setattr(da3, 'preflight', lambda *a, **k: {})
    return predict


def test_writer_binds_pixels_cloud_arrays_and_camera_frames(tmp_path, fake_native):
    paths = input_photos(tmp_path)
    out = tmp_path/'result'
    result = da3.run_prepared(paths, out, source_dir=tmp_path, model_dir=tmp_path, process_res=112, capture_sha256='a'*64)
    ledger = camera_frames.load_record(tmp_path, ledger_path=out/'camera-frames.json')
    assert len(ledger['frames']) == 2
    assert result['inference_executed'] is False
    assert result['metric_verified'] is False
    assert result['cloud']['sha256'] == da3.file_hash(out/'reconstruction.ply')
    cameras = json.loads((out/'cameras.json').read_text())
    assert cameras['captureSha256'] == 'a'*64
    assert cameras['frames'][0]['imageSha256'] == da3.file_hash(paths[0])
    with np.load(out/'depth-predictions.npz', allow_pickle=False) as arrays:
        assert set(arrays.files) == {'depth','confidence','rgb','extrinsics','intrinsics','sky','supporting_views'}
    # The camera in the ledger projects the emitted Y-up cloud; comparison uses native world axes.
    native = np.asarray(cameras['frames'][0]['cam_from_world'])
    ledger_pose = np.asarray(ledger['frames'][0]['cam_from_world'])
    point = np.array([.1, -.2, -2, 1])
    assert np.allclose(ledger_pose @ point, native @ (np.diag([1,-1,-1,1]) @ point))
    (out/'da3-frames/view_0000.png').write_bytes(b'changed')
    with pytest.raises(ValueError, match='match'): camera_frames.load_record(tmp_path, ledger_path=out/'camera-frames.json')


def test_changed_input_during_inference_is_never_published(tmp_path, fake_native, monkeypatch):
    paths = input_photos(tmp_path); out = tmp_path/'result'
    def change(*args, **kwargs):
        result = fake_native(*args, **kwargs); paths[0].write_bytes(paths[1].read_bytes()); return result
    monkeypatch.setattr(da3, '_predict', change)
    with pytest.raises(ValueError, match='changed'): da3.run_prepared(paths, out, source_dir=tmp_path, model_dir=tmp_path, process_res=112)
    assert not out.exists()


def test_changed_input_during_publication_leaves_no_completed_manifest(tmp_path, fake_native, monkeypatch):
    paths = input_photos(tmp_path); out = tmp_path/'result'; write = da3._write_json
    def change(path, value):
        write(path, value)
        if path.name == 'reconstruction.json': paths[0].write_bytes(paths[1].read_bytes())
    monkeypatch.setattr(da3, '_write_json', change)
    with pytest.raises(ValueError, match='changed'): da3.run_prepared(paths, out, source_dir=tmp_path, model_dir=tmp_path, process_res=112)
    assert not (out/'manifest.json').exists()


def test_duplicate_inputs_and_stale_preparation_are_refused(tmp_path):
    paths = input_photos(tmp_path)
    with pytest.raises(ValueError, match='unique'): da3._prepare_inputs([paths[0], paths[0]], None, None, 112)
    other = tmp_path/'copy.png'; other.write_bytes(paths[0].read_bytes())
    with pytest.raises(ValueError, match='Identical'): da3._prepare_inputs([paths[0], other], None, None, 112)
    prep = [{'image': p.name, 'sourceIndex': i, 'sha256': '0'*64} for i,p in enumerate(paths)]
    with pytest.raises(ValueError, match='hash'): da3._prepare_inputs(paths, prep, None, 112)


def test_checkpoint_mismatch_and_noncommercial_model_are_refused(tmp_path):
    with pytest.raises(ValueError, match='pinned'): da3._check_model_files(tmp_path, da3.MODELS['small'])
    with pytest.raises(ValueError, match='Small or Base'): da3.preflight(tmp_path, tmp_path, 'large')
    link = tmp_path/'symlink'; link.symlink_to(tmp_path, target_is_directory=True)
    with pytest.raises(ValueError, match='regular'): da3.preflight(link, tmp_path)


def test_read_snapshot_budget_and_duplicate_json(tmp_path):
    p = tmp_path/'input'; p.write_bytes(b'abcdef')
    with pytest.raises(ValueError, match='budget'): da3._bounded_bytes(p, 5)
    with pytest.raises(ValueError, match='Duplicate'): da3._json(b'{"a":1,"a":2}')
    with pytest.raises(ValueError, match='finite'): da3._json(b'{"a":NaN}')


def test_combined_input_raster_budget(tmp_path, monkeypatch):
    paths = input_photos(tmp_path)
    monkeypatch.setattr(da3, 'MAX_PIXELS', 30000)
    with pytest.raises(ValueError, match='combined'): da3._prepare_inputs(paths, None, None, 112)


def test_deleted_original_after_prediction_clears_manifest(tmp_path, monkeypatch):
    from robotics.world_worker import sparse_colmap
    paths = input_photos(tmp_path); out = tmp_path/'output'
    monkeypatch.setattr(da3, 'preflight', lambda *a, **k: {})
    def prepare(path, target, **kwargs):
        target.write_bytes(path.read_bytes())
        return {'sourceSha256': da3.file_hash(path), 'sourceWidth': 168, 'sourceHeight':112,
                'exifOrientation':1, 'sourceToPreparedPixelCenter': np.eye(3).tolist()}
    monkeypatch.setattr(sparse_colmap, 'prepare_photo', prepare)
    def predict(*args, **kwargs):
        out.mkdir(); (out/'manifest.json').write_text('{}'); paths[0].unlink(); return {}
    monkeypatch.setattr(da3, 'run_prepared', predict)
    request = {'schema':'brainsnn.adapter.v1','output_dir':str(out),
               'inputs':[{'kind':'image','path':str(p),'name':p.name} for p in paths]}
    with pytest.raises(FileNotFoundError): da3.run(request, source_dir=tmp_path, model_dir=tmp_path)
    assert not (out/'manifest.json').exists()


def test_deleted_adapter_request_clears_manifest(tmp_path, monkeypatch):
    out = tmp_path/'output'; request_path = tmp_path/'request.json'
    request_path.write_text(json.dumps({'output_dir':str(out)}))
    def run(*args, **kwargs):
        out.mkdir(); (out/'manifest.json').write_text('{}'); request_path.unlink()
        return {'inference_executed':False,'preview_points':0}
    monkeypatch.setattr(da3, 'run', run)
    with pytest.raises(ValueError): da3.main(['--input-manifest',str(request_path)])
    assert not (out/'manifest.json').exists()
