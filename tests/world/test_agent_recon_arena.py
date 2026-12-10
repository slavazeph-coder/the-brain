"""Authored protocol regressions; no AgentReconArena data, models or evaluation results."""
import copy
import importlib.util
import json
from pathlib import Path
import struct
import sys
import zipfile

import numpy as np
from PIL import Image
import pytest

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT))
SPEC = importlib.util.spec_from_file_location('agent_recon_arena_bridge', ROOT / 'scripts/world-agent-recon-arena/bridge.py')
bridge = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(bridge)


def write_json(path, value):
    path.write_text(json.dumps(value), encoding='utf-8')
    return path


@pytest.fixture
def source_case(tmp_path):
    (tmp_path / 'photos').mkdir()
    views = []
    for index, split in enumerate(('input', 'input', 'evaluation')):
        path = tmp_path / 'photos' / f'view-{index}.png'
        Image.new('RGB', (32, 24), (40 + index * 40, 70, 120)).save(path)
        matrix = np.eye(4)
        matrix[:3, 3] = [index, 0, 1]
        views.append({'id': f'view-{index}', 'split': split, 'image': f'photos/{path.name}',
                      'camera': {'model': 'PINHOLE', 'width': 32, 'height': 24, 'fx': 24., 'fy': 24., 'cx': 16., 'cy': 12.},
                      'c2w': matrix.tolist()})
    value = {'schema': bridge.SOURCE_SCHEMA, 'sceneId': 'authored-room',
             'dataset': {'name': 'authored regression', 'revision': 'test-v1', 'license': 'repository-test-code',
                         'provenance': 'authored; not official benchmark data'},
             'coordinateFrame': {'units': 'm', 'worldUp': '+z', 'cameraAxes': 'opencv', 'poseConvention': 'camera-to-world'},
             'views': views}
    path = write_json(tmp_path / 'source.json', value)
    return path, value


def stage(source_case):
    path, _ = source_case
    out = path.parent / 'agent'
    report = bridge.stage_inputs(manifest=path, out=out, audit=path.parent / 'split-audit.json')
    return out, report


def test_source_audit_does_not_claim_release_access_or_qualification():
    status = bridge.protocol()
    assert status['evaluationCode']['revision'] is None
    assert status['evaluationCode']['license'] is None
    assert status['data']['termsAcceptedByThisTool'] is False
    assert status['data']['downloadedByThisTool'] is False
    assert status['officialEvaluationExecuted'] is False
    assert status['leaderboardEligible'] is False


def test_staging_copies_only_inputs_and_keeps_audit_separate(source_case):
    path, value = source_case
    out, report = stage(source_case)
    assert report['inputCount'] == 2 and report['evaluationCount'] == 1
    assert report['heldout'][0]['sha256'] == bridge.comparison.sha(path.parent / value['views'][2]['image'])
    assert sorted(p.relative_to(out).as_posix() for p in out.rglob('*') if p.is_file()) == [
        'cameras.json', 'images/input_0000.png', 'images/input_0001.png', 'input-manifest.json']
    cameras = json.loads((out / 'cameras.json').read_text())
    assert cameras['coordinateFrame']['units'] == 'm'
    assert cameras['images'][1]['c2w'][0][3] == 1
    assert all('view-2' not in p.read_text() for p in out.glob('*.json'))
    assert report['inputUseAttested'] is False


def test_explicit_world_to_camera_is_inverted_without_guessing(source_case):
    path, value = source_case
    value['coordinateFrame']['poseConvention'] = 'world-to-camera'
    rotation = np.array([[0., -1, 0], [1., 0, 0], [0, 0, 1]])
    for view in value['views']:
        view.pop('c2w')
        view.update(R=rotation.tolist(), t=[1., 2., 3.])
    write_json(path, value)
    out, _ = stage(source_case)
    actual = np.array(json.loads((out / 'cameras.json').read_text())['images'][0]['c2w'])
    assert np.allclose(actual[:3, :3], rotation.T)
    assert np.allclose(actual[:3, 3], -rotation.T @ [1., 2., 3.])


def test_identical_bytes_across_split_are_rejected(source_case):
    path, value = source_case
    (path.parent / value['views'][2]['image']).write_bytes((path.parent / value['views'][0]['image']).read_bytes())
    with pytest.raises(ValueError, match='Identical image bytes'):
        stage(source_case)
    assert not (path.parent / 'agent').exists()


@pytest.mark.parametrize('mutation, message', [
    (lambda v: v['coordinateFrame'].update(units='mm'), 'Declare metres'),
    (lambda v: v['coordinateFrame'].update(cameraAxes='blender'), 'Declare metres'),
    (lambda v: v['views'][0]['camera'].update(width=31), 'stored raster'),
    (lambda v: v['views'][0]['camera'].update(fx=True), 'finite number'),
    (lambda v: v['views'][0]['c2w'][0].__setitem__(0, 2.), 'orthonormal'),
    (lambda v: v['views'][0].update(R=np.eye(3).tolist()), 'Do not mix'),
    (lambda v: v['views'][0].update(image='../outside.png'), 'stay inside'),
    (lambda v: v['views'][0].update(split='train'), 'explicit input or evaluation'),
])
def test_invalid_input_geometry_and_split_are_rejected(source_case, mutation, message):
    path, value = source_case
    mutation(value)
    write_json(path, value)
    with pytest.raises(ValueError, match=message):
        stage(source_case)


def test_symlinked_source_parent_is_rejected(source_case):
    path, value = source_case
    (path.parent / 'alias').symlink_to(path.parent / 'photos', target_is_directory=True)
    value['views'][0]['image'] = 'alias/view-0.png'
    write_json(path, value)
    with pytest.raises(ValueError, match='Symlinked'):
        stage(source_case)


def test_audit_cannot_be_put_in_agent_workspace(source_case):
    path, _ = source_case
    with pytest.raises(ValueError, match='outside the agent'):
        bridge.stage_inputs(manifest=path, out=path.parent / 'agent', audit=path.parent / 'agent/audit.json')


def test_staging_never_overwrites_existing_directory(source_case):
    path, _ = source_case
    out = path.parent / 'agent'
    out.mkdir()
    marker = out / 'keep.txt'
    marker.write_text('keep')
    with pytest.raises(ValueError, match='new output'):
        stage(source_case)
    assert marker.read_text() == 'keep'


def test_mutating_source_during_staging_cleans_only_new_output(source_case, monkeypatch):
    path, _ = source_case
    actual = bridge._snapshot_file
    calls = 0
    def snapshot_then_mutate(src, limit, relative=None):
        nonlocal calls
        result = actual(src, limit, relative)
        if Path(src).name == 'view-0.png':
            calls += 1
            if calls == 2:
                Path(src).write_bytes(Path(src).read_bytes() + b'changed')
        return result
    monkeypatch.setattr(bridge, '_snapshot_file', snapshot_then_mutate)
    with pytest.raises(ValueError, match='source image changed'):
        stage(source_case)
    assert not (path.parent / 'agent').exists()
    assert not (path.parent / 'split-audit.json').exists()
    assert path.exists()


def test_image_validation_and_staged_receipt_bind_the_same_decoded_bytes(source_case, monkeypatch):
    from PIL import PngImagePlugin
    path, _ = source_case
    original = PngImagePlugin.PngImageFile.verify
    changed = False
    def verify_then_replace(self):
        nonlocal changed
        result = original(self)
        if not changed:
            changed = True
            Image.new('RGB', (1, 1), (10, 20, 30)).save(path.parent / 'photos/view-0.png')
        return result
    monkeypatch.setattr(PngImagePlugin.PngImageFile, 'verify', verify_then_replace)
    with pytest.raises(ValueError, match='input changed during staging'):
        stage(source_case)
    assert changed
    assert not (path.parent / 'agent').exists()


def make_geometry(source_case, reference=None, candidate=None):
    source, _ = source_case
    root = source.parent
    _, staged = stage(source_case)
    reference = np.array([[0., 0, 0], [10., 0, 0]]) if reference is None else np.asarray(reference)
    candidate = np.array([[.049, 0, 0], [99., 0, 0]]) if candidate is None else np.asarray(candidate)
    np.save(root / 'reference.npy', reference)
    np.save(root / 'candidate.npy', candidate)
    np.save(root / 'ref-mask.npy', np.array([True] + [False] * (len(reference) - 1)))
    np.save(root / 'pred-mask.npy', np.array([True] + [False] * (len(candidate) - 1)))
    region = {'sceneId': 'authored-room', 'inputSha256': staged['inputSha256'], 'coordinateFrame': 'authored-z-up',
              'provenance': 'authored boolean-mask regression; no real visibility evidence'}
    region_path = write_json(root / 'region.json', region)
    value = {'schema': bridge.GEOMETRY_SCHEMA, 'sceneId': 'authored-room', 'units': 'm', 'alignment': 'none',
             'coordinateFrame': 'authored-z-up', 'inputSha256': staged['inputSha256'], 'inputManifest': 'agent/input-manifest.json',
             'observableRegion': {'path': region_path.name, 'sha256': bridge.comparison.sha(region_path)},
             'reference': {'points': 'reference.npy', 'observableMask': 'ref-mask.npy'},
             'candidate': {'points': 'candidate.npy', 'observableMask': 'pred-mask.npy'}}
    return write_json(root / 'geometry.json', value), value


def test_diagnostic_crops_both_sides_and_keeps_five_official_scores_unavailable(source_case):
    manifest, _ = make_geometry(source_case)
    result = bridge.geometry_diagnostic(manifest=manifest)
    assert result['localGeometry']['fScore'] == 1.
    assert result['reference']['observedPoints'] == result['candidate']['observedPoints'] == 1
    assert result['reference']['pointsBeforeCrop'] == result['candidate']['pointsBeforeCrop'] == 2
    assert all(value is None for value in result['officialScores'].values())
    assert result['samplingAndVisibilityVerified'] is False
    assert result['surveyAccuracyValidated'] is False
    assert result['reconstructionWallSeconds'] is None
    assert result['apiCostUsd'] is None
    assert result['diagnosticWallSeconds'] >= 0


def test_five_centimetres_is_strict_boundary_not_inclusive(source_case):
    manifest, _ = make_geometry(source_case, reference=[[0., 0, 0]], candidate=[[.05, 0, 0]])
    result = bridge.geometry_diagnostic(manifest=manifest)
    assert result['localGeometry']['precision'] == 0
    assert result['localGeometry']['recall'] == 0
    assert result['localGeometry']['fScore'] == 0


def test_empty_candidate_is_failure_but_empty_reference_is_unavailable(source_case):
    manifest, _ = make_geometry(source_case)
    np.save(manifest.parent / 'pred-mask.npy', np.array([False, False]))
    result = bridge.geometry_diagnostic(manifest=manifest)
    assert result['localGeometry']['fScore'] == 0
    assert result['localGeometry']['candidateToReferenceDistance']['medianMetres'] is None
    np.save(manifest.parent / 'ref-mask.npy', np.array([False, False]))
    with pytest.raises(ValueError, match='No observed reference'):
        bridge.geometry_diagnostic(manifest=manifest)


def test_geometry_masks_are_not_silently_cast_to_boolean(source_case):
    manifest, _ = make_geometry(source_case)
    np.save(manifest.parent / 'ref-mask.npy', np.array([1, 0]))
    with pytest.raises(ValueError, match='one boolean per point'):
        bridge.geometry_diagnostic(manifest=manifest)


def test_geometry_does_not_fit_scale_or_accept_unbound_region(source_case):
    manifest, value = make_geometry(source_case)
    value['alignment'] = 'icp'
    write_json(manifest, value)
    with pytest.raises(ValueError, match='automatic alignment'):
        bridge.geometry_diagnostic(manifest=manifest)
    value['alignment'] = 'none'
    value['observableRegion']['sha256'] = '0' * 64
    write_json(manifest, value)
    with pytest.raises(ValueError, match='declared SHA-256'):
        bridge.geometry_diagnostic(manifest=manifest)


def test_geometry_revalidates_staged_input_bytes(source_case):
    manifest, _ = make_geometry(source_case)
    image = manifest.parent / 'agent/images/input_0000.png'
    image.write_bytes(image.read_bytes() + b'changed')
    with pytest.raises(ValueError, match='no longer matches its receipt'):
        bridge.geometry_diagnostic(manifest=manifest)


def test_array_change_after_last_mask_hash_cannot_score_new_points_under_old_digest(source_case, monkeypatch):
    manifest, _ = make_geometry(source_case)
    original_sha, original_load = bridge.comparison.sha, np.load
    loaded, changed = 0, False
    def track_load(*args, **kwargs):
        nonlocal loaded
        result = original_load(*args, **kwargs)
        loaded += 1
        return result
    def hash_then_change(path):
        nonlocal changed
        result = original_sha(path)
        if Path(path).name == 'ref-mask.npy' and loaded >= 2 and not changed:
            changed = True
            with_points = original_load(manifest.parent / 'reference.npy', mmap_mode='r+')
            with_points[0] = [50., 0., 0.]
            with_points.flush()
        return result
    monkeypatch.setattr(np, 'load', track_load)
    monkeypatch.setattr(bridge.comparison, 'sha', hash_then_change)
    with pytest.raises(ValueError, match='changed before publication'):
        bridge.geometry_diagnostic(manifest=manifest)
    assert changed


def test_input_manifest_parse_and_receipt_cannot_bind_different_versions(source_case, monkeypatch):
    manifest, _ = make_geometry(source_case)
    original = bridge.comparison.sha
    changed = False
    def hash_then_replace(path):
        nonlocal changed
        result = original(path)
        if Path(path) == manifest.parent / 'agent/cameras.json' and not changed:
            changed = True
            target = manifest.parent / 'agent/input-manifest.json'
            value = json.loads(target.read_text())
            value['sceneId'] = 'wrong-scene-after-validation'
            write_json(target, value)
        return result
    monkeypatch.setattr(bridge.comparison, 'sha', hash_then_replace)
    with pytest.raises(ValueError, match='changed before publication'):
        bridge.geometry_diagnostic(manifest=manifest)
    assert changed


def test_geometry_cli_rechecks_sources_after_computation_before_publication(source_case, monkeypatch):
    manifest, _ = make_geometry(source_case)
    actual = bridge.geometry_diagnostic
    def compute_then_change(*, manifest):
        report = actual(manifest=manifest)
        np.save(Path(manifest).parent / 'reference.npy', np.array([[50., 0., 0.], [10., 0., 0.]]))
        return report
    monkeypatch.setattr(bridge, 'geometry_diagnostic', compute_then_change)
    out = manifest.parent / 'review.json'
    assert bridge.main(['geometry', '--manifest', str(manifest), '--out', str(out)]) == 1
    assert not out.exists()
    assert not list(out.parent.glob('.arena-*'))


def test_geometry_writer_rechecks_after_flushing_temporary_output(source_case, monkeypatch):
    manifest, _ = make_geometry(source_case)
    original = bridge.os.fsync
    changed = False
    def flush_then_change(descriptor):
        nonlocal changed
        original(descriptor)
        if not changed:
            changed = True
            np.save(manifest.parent / 'reference.npy', np.array([[50., 0., 0.], [10., 0., 0.]]))
    monkeypatch.setattr(bridge.os, 'fsync', flush_then_change)
    out = manifest.parent / 'review.json'
    assert bridge.main(['geometry', '--manifest', str(manifest), '--out', str(out)]) == 1
    assert changed and not out.exists()
    assert not list(out.parent.glob('.arena-*'))


def stamp(seconds):
    return f'2026-12-10T10:00:{seconds:02d}.000Z'


def call(identifier, start, end, *, status='ok', usage=None):
    return {'type': 'call', 'id': identifier, 'provider': 'authored', 'model': 'test-only', 'reasoning': None,
            'started_at': stamp(start), 'ended_at': stamp(end), 'status': status,
            'usage': dict(zip(bridge.TOKEN_KINDS, [10, 20, 0, 5, 2])) if usage is None else usage}


def log_file(tmp_path, records, header=None):
    path = tmp_path / 'log.jsonl'
    header = {'type': 'run', 'schema': 'arena_vlm_log/v1', 'scene': 'authored-room'} if header is None else header
    path.write_text('\n'.join(json.dumps(row) for row in [header, *records]) + '\n')
    return path


def test_log_cost_time_rule_merges_parallel_intervals_and_excludes_failed_calls_and_waits(tmp_path):
    path = log_file(tmp_path, [
        call('a', 0, 10), call('b', 5, 15),
        {'type': 'tool', 'started_at': stamp(12), 'ended_at': stamp(20)},
        call('failed', 18, 25, status='error'),
        {'type': 'harness', 'started_at': stamp(20), 'ended_at': stamp(40), 'usage_limit': True},
        {'type': 'harness', 'started_at': stamp(40), 'ended_at': stamp(45), 'usage_limit': False}])
    result = bridge.inspect_log(log=path, scene='authored-room')
    assert result['wallTimeSeconds'] == 25
    assert result['observedElapsedSeconds'] == 45
    assert result['limitWaitUnionSeconds'] == 20
    assert result['totalTokens'] == 70  # reasoning is already in output, not added twice
    assert result['tokens']['reasoning'] == 4
    assert result['records']['callError'] == 1
    assert result['priceUsd'] is None
    assert result['fullTraceVerified'] is False


def test_unknown_tokens_remain_unknown_instead_of_becoming_zero(tmp_path):
    usage = dict(zip(bridge.TOKEN_KINDS, [None, 20, 0, 5, None]))
    path = log_file(tmp_path, [call('a', 0, 10), call('b', 10, 20, usage=usage)])
    result = bridge.inspect_log(log=path)
    assert result['tokens']['input_uncached'] is None
    assert result['tokens']['reasoning'] is None
    assert result['reportedTokenSubtotals']['input_uncached'] == 10
    assert result['requestsMissingTokenCounts']['input_uncached'] == 1
    assert result['totalTokens'] is None


@pytest.mark.parametrize('records, match', [
    ([call('a', 10, 0)], 'nonnegative'),
    ([call('a', 5, 10), call('b', 0, 5)], 'ordered'),
    ([call('same', 0, 5), call('same', 5, 10)], 'unique'),
    ([{**call('a', 0, 5), 'started_at': '2026-12-10T10:00:00Z'}], 'millisecond'),
    ([call('a', 0, 5, usage=dict(zip(bridge.TOKEN_KINDS, [1, 0, 0, 3, 4])))], 'includes reasoning'),
    ([call('a', 0, 5, usage=dict(zip(bridge.TOKEN_KINDS, [True, 0, 0, 3, 2])))], 'nonnegative integers'),
    ([{'type': 'harness', 'started_at': stamp(0), 'ended_at': stamp(5), 'usage_limit': 'false'}], 'boolean'),
    ([{'type': 'tool', 'call': 'missing', 'started_at': stamp(0), 'ended_at': stamp(5)}], 'earlier model'),
])
def test_log_rejects_ambiguous_or_invalid_accounting(tmp_path, records, match):
    path = log_file(tmp_path, records)
    with pytest.raises(ValueError, match=match):
        bridge.inspect_log(log=path)


def test_nonagentic_log_preserves_measured_seconds_and_hardware(tmp_path):
    path = log_file(tmp_path, [{'type': 'non-agentic', 'seconds': 1.234, 'hardware': 'authored CPU description'}])
    result = bridge.inspect_log(log=path)
    assert result['mode'] == 'non-agentic' and result['wallTimeSeconds'] == 1.234
    assert result['hardware'] == 'authored CPU description'
    assert result['tokens'] is None and result['priceUsd'] is None
    with pytest.raises(ValueError, match='different scene'):
        bridge.inspect_log(log=path, scene='other')


def test_blob_reference_scan_cannot_switch_to_a_different_log_snapshot(tmp_path):
    path = log_file(tmp_path, [call('a', 0, 1)])
    review = bridge.inspect_log(log=path)
    log_file(tmp_path, [call('different', 0, 2)])
    with pytest.raises(ValueError, match='exact reviewed run log bytes'):
        bridge._log_blobs(path, expected_log=review['log'])


def test_mixed_nonagentic_log_and_duplicate_json_keys_are_rejected(tmp_path):
    path = log_file(tmp_path, [{'type': 'non-agentic', 'seconds': 1., 'hardware': 'CPU'}, call('a', 0, 5)])
    with pytest.raises(ValueError, match='exactly one run'):
        bridge.inspect_log(log=path)
    path.write_text('{"type":"run","type":"run"}\n')
    with pytest.raises(ValueError, match='Duplicate JSON'):
        bridge.inspect_log(log=path)


def test_cli_writes_review_once_and_refuses_overwrite(tmp_path):
    path = log_file(tmp_path, [call('a', 0, 1)])
    out = tmp_path / 'review.json'
    args = ['log', '--log', str(path), '--out', str(out)]
    assert bridge.main(args) == 0
    original = out.read_bytes()
    assert bridge.main(args) == 1
    assert out.read_bytes() == original


def authored_glb(path, mutate=None):
    positions = np.array([[0, 0, 0], [1, 0, 0], [0, 1, 0]], dtype='<f4').tobytes()
    indices = np.array([0, 1, 2], dtype='<u2').tobytes()
    body = positions + indices
    body += b'\0' * (-len(body) % 4)
    document = {'asset': {'version': '2.0'}, 'scene': 0, 'scenes': [{'nodes': [0, 1]}],
                'nodes': [{'name': 'Authored panel', 'mesh': 0},
                          {'name': 'Authored assembly', 'children': [2, 3]},
                          {'name': 'Left part', 'mesh': 0, 'translation': [2, 0, 0]},
                          {'name': 'Right part', 'mesh': 0, 'translation': [2, 1, 0]}],
                'buffers': [{'byteLength': len(body)}],
                'bufferViews': [{'buffer': 0, 'byteOffset': 0, 'byteLength': len(positions)},
                                {'buffer': 0, 'byteOffset': len(positions), 'byteLength': len(indices)}],
                'accessors': [{'bufferView': 0, 'componentType': 5126, 'count': 3, 'type': 'VEC3',
                               'min': [0, 0, 0], 'max': [1, 1, 0]},
                              {'bufferView': 1, 'componentType': 5123, 'count': 3, 'type': 'SCALAR'}],
                'meshes': [{'primitives': [{'attributes': {'POSITION': 0}, 'indices': 1, 'material': 0}]}],
                'materials': [{'name': 'Authored matte', 'pbrMetallicRoughness': {'baseColorFactor': [.5, .4, .3, 1.]}}]}
    if mutate:
        mutate(document)
    head = json.dumps(document).encode()
    head += b' ' * (-len(head) % 4)
    path.write_bytes(struct.pack('<4sII', b'glTF', 2, 28 + len(head) + len(body)) +
                     struct.pack('<I4s', len(head), b'JSON') + head + struct.pack('<I4s', len(body), b'BIN\0') + body)
    return path


def make_bundle(source_case):
    source, _ = source_case
    root = source.parent
    _, staged = stage(source_case)
    authored_glb(root / 'authored.glb')
    log_file(root, [{'type': 'non-agentic', 'seconds': .125, 'hardware': 'authored regression fixture; not a real reconstruction run'}])
    value = {'schema': bridge.BUNDLE_SCHEMA, 'sceneId': 'authored-room', 'inputSha256': staged['inputSha256'],
             'inputManifest': 'agent/input-manifest.json', 'scene': 'authored.glb', 'log': 'log.jsonl',
             'method': {'name': 'authored protocol regression', 'revision': 'a' * 40},
             'frameProvenance': 'Authored coordinates solely for package validation; no metric registration claim.',
             'objects': [{'id': 'panel', 'rootNode': 0}, {'id': 'assembly', 'rootNode': 1}]}
    return write_json(root / 'bundle.json', value), value


def test_local_bundle_contains_only_allowed_candidate_files_and_validated_groups(source_case):
    manifest, _ = make_bundle(source_case)
    (manifest.parent / 'unselected-secret.txt').write_text('never package this')
    archive = manifest.parent / 'submission.zip'
    report = bridge.package_bundle(manifest=manifest, out=archive)
    with zipfile.ZipFile(archive) as package:
        assert package.namelist() == ['authored-room/scene.glb', 'authored-room/log.jsonl']
        assert package.read('authored-room/scene.glb') == (manifest.parent / 'authored.glb').read_bytes()
    assert report['structure']['triangles'] == 3
    assert report['structure']['objectGroups'][1]['meshParts'] == [2, 3]
    assert report['structure']['structuralGroupingValidated'] is True
    assert report['structure']['physicalObjectIdentityVerified'] is False
    assert report['structure']['blender52ImportVerified'] is False
    assert report['submissionPerformed'] is False
    assert report['officialEvaluationExecuted'] is False


@pytest.mark.parametrize('mutate, match', [
    (lambda value: value.update(objects=[{'id': 'panel', 'rootNode': 0}]), 'Every active mesh'),
    (lambda value: value['objects'].append({'id': 'overlap', 'rootNode': 2}), 'disjoint'),
    (lambda value: value['objects'][1].update(rootNode=0), 'distinct'),
])
def test_bundle_rejects_missing_and_overlapping_physical_groups(source_case, mutate, match):
    manifest, value = make_bundle(source_case)
    mutate(value)
    write_json(manifest, value)
    archive = manifest.parent / 'submission.zip'
    with pytest.raises(ValueError, match=match):
        bridge.package_bundle(manifest=manifest, out=archive)
    assert not archive.exists()


@pytest.mark.parametrize('mutate, match', [
    (lambda doc: doc['buffers'][0].update(uri='https://example.invalid/scan.bin'), 'External'),
    (lambda doc: doc['nodes'][1].update(children=[1, 2, 3]), 'parentless'),
    (lambda doc: doc['nodes'].append({'name': 'orphan'}), 'unreachable'),
    (lambda doc: doc['meshes'][0]['primitives'][0].pop('material'), 'explicit valid material'),
])
def test_bundle_rejects_external_resources_bad_graph_and_missing_material(source_case, mutate, match):
    manifest, _ = make_bundle(source_case)
    authored_glb(manifest.parent / 'authored.glb', mutate)
    with pytest.raises(ValueError, match=match):
        bridge.package_bundle(manifest=manifest, out=manifest.parent / 'submission.zip')


def test_bundle_only_includes_hash_verified_log_blobs(source_case):
    manifest, _ = make_bundle(source_case)
    root = manifest.parent
    (root / 'blobs').mkdir()
    image = root / 'photos/view-0.png'
    name = bridge.comparison.sha(image) + '.png'
    (root / 'blobs' / name).write_bytes(image.read_bytes())
    row = call('a', 0, 1)
    row['request'] = {'messages': [{'type': 'image', 'path': 'blobs/' + name}]}
    log_file(root, [row])
    archive = root / 'submission.zip'
    report = bridge.package_bundle(manifest=manifest, out=archive)
    with zipfile.ZipFile(archive) as package:
        assert f'authored-room/blobs/{name}' in package.namelist()
    assert len(report['files']) == 3
    (root / 'blobs' / name).write_bytes(b'changed')
    with pytest.raises(ValueError, match='filename does not match'):
        bridge.package_bundle(manifest=manifest, out=root / 'other.zip')


def test_bundle_cannot_follow_blob_path_escape_or_symlink(source_case):
    manifest, _ = make_bundle(source_case)
    root = manifest.parent
    row = call('a', 0, 1)
    row['request'] = {'type': 'image', 'path': '../photos/view-2.png'}
    log_file(root, [row])
    with pytest.raises(ValueError, match='relative, content-addressed'):
        bridge.package_bundle(manifest=manifest, out=root / 'submission.zip')
    name = bridge.comparison.sha(root / 'photos/view-0.png') + '.png'
    (root / 'blobs').mkdir()
    (root / 'blobs' / name).symlink_to(root / 'photos/view-0.png')
    row['request']['path'] = 'blobs/' + name
    log_file(root, [row])
    with pytest.raises(ValueError, match='Symlinked'):
        bridge.package_bundle(manifest=manifest, out=root / 'submission.zip')


@pytest.mark.parametrize('contents,extension,message', [
    (b'not an image at all', 'png', 'cannot identify image'),
    (None, 'jpg', 'wrong format'),
])
def test_bundle_validates_image_blob_bytes_not_just_digest_suffix(source_case, contents, extension, message):
    manifest, _ = make_bundle(source_case)
    root = manifest.parent
    contents = (root / 'photos/view-0.png').read_bytes() if contents is None else contents
    (root / 'blobs').mkdir()
    relative = 'blobs/' + bridge.hashlib.sha256(contents).hexdigest() + '.' + extension
    (root / relative).write_bytes(contents)
    row = call('a', 0, 1)
    row['request'] = {'type': 'image', 'path': relative}
    log_file(root, [row])
    archive = root / 'submission.zip'
    with pytest.raises((ValueError, OSError), match=message):
        bridge.package_bundle(manifest=manifest, out=archive)
    assert not archive.exists()


def test_blender_file_is_not_mislabeled_as_validated(source_case):
    manifest, value = make_bundle(source_case)
    (manifest.parent / 'scene.blend').write_bytes(b'BLENDER')
    value['scene'] = 'scene.blend'
    write_json(manifest, value)
    with pytest.raises(ValueError, match='separate Blender 5.2 audit'):
        bridge.package_bundle(manifest=manifest, out=manifest.parent / 'submission.zip')
