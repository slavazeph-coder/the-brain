"""Private NPZ transport and optional real DA3 upload-to-download execution.

The always-on adapter is an explicitly numeric transport fixture with no model.
The opt-in test executes the pinned Small checkpoint in a separate interpreter;
it neither downloads a model nor substitutes fixture predictions.
"""
from __future__ import annotations

import hashlib
import io
import json
import os
from pathlib import Path
import sys
import time

from fastapi.testclient import TestClient
import numpy as np
from PIL import Image
import pytest

from robotics.world_worker.app import create_app

ROOT = Path(__file__).resolve().parents[2]
OPERATOR_TOKEN = 'authored-da3-worker-test-operator-' + 'x' * 32
ALLOWED_TOKEN = 'authored-da3-worker-allowed-' + 'a' * 32
DENIED_TOKEN = 'authored-da3-worker-denied-' + 'b' * 32


def headers(token=ALLOWED_TOKEN):
    return {'Authorization': 'Bearer ' + token}


def registry(path):
    path.write_text(json.dumps({'schema': 'brainsnn.world.tenants.v1', 'tenants': [
        {'id': 'da3-allowed', 'token_sha256': hashlib.sha256(ALLOWED_TOKEN.encode()).hexdigest(),
         'engines': ['inspect', 'depth-anything-3']},
        {'id': 'da3-denied', 'token_sha256': hashlib.sha256(DENIED_TOKEN.encode()).hexdigest(),
         'engines': ['inspect']},
    ]}))
    return path


def config(path, command, *, label, timeout=30):
    path.write_text(json.dumps([{'id': 'depth-anything-3', 'label': label, 'enabled': True,
        'license_reviewed': True, 'input_kinds': ['image'], 'max_inputs': 2,
        'timeout_seconds': timeout, 'command': command}]))
    return path


def upload(client, name, payload, *, token=ALLOWED_TOKEN):
    response = client.post('/v1/uploads', json={'name': name, 'kind': 'image', 'size': len(payload)},
                           headers=headers(token))
    assert response.status_code == 201, response.text
    uid = response.json()['id']
    for offset in range(0, len(payload), 4 * 1024 ** 2):
        response = client.put(f'/v1/uploads/{uid}?offset={offset}',
                              content=payload[offset:offset + 4 * 1024 ** 2], headers=headers(token))
        assert response.status_code == 200, response.text
    return uid


def start(client, ids):
    response = client.post('/v1/jobs', json={'engine': 'depth-anything-3', 'upload_ids': ids, 'consent': True},
                           headers=headers())
    assert response.status_code == 201, response.text
    jid = response.json()['id']
    assert response.json()['status'] == 'prepared'
    assert client.post(f'/v1/jobs/{jid}/start', json={}, headers=headers()).status_code == 200
    return jid


def wait(client, jid, *, timeout=30):
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        response = client.get('/v1/jobs/' + jid, headers=headers())
        assert response.status_code == 200, response.text
        job = response.json()
        if job['status'] in ('complete', 'failed', 'cancelled'):
            return job
        time.sleep(.05)
    pytest.fail('Private worker job did not terminate within its test deadline.')


def download(client, jid, index, artifact):
    endpoint = f'/v1/jobs/{jid}/ticket'
    assert client.post(endpoint, json={'artifact': index}).status_code == 401
    assert client.post(endpoint, json={'artifact': index}, headers=headers(DENIED_TOKEN)).status_code == 404
    response = client.post(endpoint, json={'artifact': index}, headers=headers())
    assert response.status_code == 200, response.text
    url = response.json()['url']
    assert url.startswith('/v1/download/') and ALLOWED_TOKEN not in url
    response = client.get(url)  # Only the signed, expiring download capability is sent.
    assert response.status_code == 200, response.text
    assert response.headers['content-disposition'].startswith('attachment')
    assert response.headers['content-security-policy'] == 'sandbox'
    assert 'no-store' in {part.strip() for part in response.headers['cache-control'].split(',')}
    assert len(response.content) == artifact['size']
    assert hashlib.sha256(response.content).hexdigest() == artifact['sha256']
    assert artifact['metric_verified'] is False and artifact['provenance'] == 'unverified-output'
    assert client.get(url + 'tampered').status_code == 403
    return response.content


def test_numeric_npz_fixture_publishes_exact_private_bytes_without_expanding_upload_types(tmp_path):
    """Real subprocess/HTTP transport of numeric arrays; explicitly no AI execution."""
    archive = io.BytesIO()
    depth = np.arange(1, 7, dtype=np.float32).reshape(1, 2, 3)
    np.savez_compressed(archive, depth=depth, confidence=np.full(depth.shape, .75, np.float32),
                        valid=np.ones(depth.shape, np.uint8))
    payloads = {'depth-predictions.npz': archive.getvalue(),
        'fixture-evidence.json': json.dumps({'schema': 'brainsnn.numeric-transport-fixture.v1',
            'inferenceExecuted': False, 'metricVerified': False}).encode()}
    script = tmp_path / 'numeric_fixture.py'
    script.write_text('import json,sys\nfrom pathlib import Path\n'
        "out=Path(json.loads(Path(sys.argv[1]).read_bytes())['output_dir'])\n"
        f'payloads={payloads!r}\n'
        'for name,data in payloads.items(): (out/name).write_bytes(data)\n'
        "(out/'manifest.json').write_text(json.dumps({'artifacts':[{'name':n,'kind':'evidence'} for n in payloads]}))\n")
    adapters = config(tmp_path / 'adapters.json', [sys.executable, str(script), '{input_manifest}'],
                      label='Authored numeric transport fixture; no model execution')
    tenants = registry(tmp_path / 'tenants.json')
    image = io.BytesIO(); Image.new('RGB', (16, 16), (20, 40, 80)).save(image, format='PNG')
    with TestClient(create_app(root=tmp_path / 'private', token=OPERATOR_TOKEN,
                              adapters=str(adapters), tenants=str(tenants))) as client:
        assert client.get('/v1/capabilities').status_code == 401
        denied_uid = upload(client, 'denied.png', image.getvalue(), token=DENIED_TOKEN)
        assert client.post('/v1/jobs', json={'engine': 'depth-anything-3', 'upload_ids': [denied_uid], 'consent': True},
                           headers=headers(DENIED_TOKEN)).status_code == 403
        for kind in ('image', 'video', 'cloud'):
            assert client.post('/v1/uploads', json={'name': 'array.npz', 'kind': kind, 'size': 100},
                               headers=headers()).status_code == 422
        jid = start(client, [upload(client, 'input.png', image.getvalue())])
        job = wait(client, jid)
        assert job['status'] == 'complete', job
        assert {a['name'] for a in job['artifacts']} == set(payloads)
        for index, artifact in enumerate(job['artifacts']):
            raw = download(client, jid, index, artifact)
            assert raw == payloads[artifact['name']]
            if artifact['name'].endswith('.npz'):
                with np.load(io.BytesIO(raw), allow_pickle=False) as arrays:
                    assert set(arrays.files) == {'depth', 'confidence', 'valid'}
                    assert all(not arrays[name].dtype.hasobject for name in arrays.files)
                    np.testing.assert_array_equal(arrays['depth'], depth)
                    np.testing.assert_array_equal(arrays['confidence'], np.full(depth.shape, .75, np.float32))
            else:
                assert json.loads(raw)['inferenceExecuted'] is False


def test_installed_da3_small_private_worker_upload_job_and_all_five_artifacts(tmp_path):
    """Actual local Small model on official SOH photos, never mocked/downloaded here.

    Set WORLD_DA3_SOURCE and WORLD_DA3_MODEL_DIR to the pinned installed source
    and Small snapshot. WORLD_DA3_PYTHON selects its separate native interpreter.
    These photographs establish execution, not independent physical accuracy.
    """
    source_value, model_value = os.environ.get('WORLD_DA3_SOURCE'), os.environ.get('WORLD_DA3_MODEL_DIR')
    if not source_value and not model_value:
        pytest.skip('Set WORLD_DA3_SOURCE and WORLD_DA3_MODEL_DIR for actual pinned Small worker execution.')
    assert source_value and model_value, 'Provide both the installed source and Small checkpoint.'
    source, model = Path(source_value).resolve(), Path(model_value).resolve()
    # Preserve a virtual environment's executable path: resolving its symlink
    # to the base interpreter would drop the installed native model packages.
    python = Path(os.environ.get('WORLD_DA3_PYTHON', sys.executable)).absolute()
    assert python.is_file() and os.access(python, os.X_OK)
    photos = sorted((source / 'assets/examples/SOH').glob('*.png'))
    assert len(photos) == 2, 'Use the two unmodified SOH photos in the pinned official source checkout.'
    adapters = config(tmp_path / 'adapters.json', [str(python), str(ROOT / 'robotics/world_worker/depth_anything3.py'),
        '--input-manifest', '{input_manifest}', '--source-dir', str(source), '--model-dir', str(model),
        '--model', 'small', '--device', 'cpu', '--process-res', '252'], label='Pinned native DA3 Small, CPU', timeout=180)
    tenants = registry(tmp_path / 'tenants.json')
    private = tmp_path / 'private'
    with TestClient(create_app(root=private, token=OPERATOR_TOKEN,
                              adapters=str(adapters), tenants=str(tenants))) as client:
        capabilities = client.get('/v1/capabilities', headers=headers()).json()
        assert next(e for e in capabilities['engines'] if e['id'] == 'depth-anything-3')['available']
        source_hashes = {hashlib.sha256(photo.read_bytes()).hexdigest() for photo in photos}
        jid = start(client, [upload(client, photo.name, photo.read_bytes()) for photo in photos])
        job = wait(client, jid, timeout=190)
        log = private / 'jobs' / jid / 'operator.log'
        assert job['status'] == 'complete', (job, log.read_text(errors='replace')[-6000:] if log.exists() else '')
        expected = {'reconstruction.ply', 'reconstruction.json', 'camera-frames.json', 'cameras.json', 'depth-predictions.npz'}
        assert {artifact['name'] for artifact in job['artifacts']} == expected
        downloaded = {artifact['name']: download(client, jid, index, artifact)
                      for index, artifact in enumerate(job['artifacts'])}
        artifacts = {artifact['name']: artifact for artifact in job['artifacts']}
        evidence = json.loads(downloaded['reconstruction.json'])
        assert evidence['pipeline'] == 'depth-anything-3' and evidence['inference_executed'] is True
        assert evidence['model'] == 'depth-anything/DA3-SMALL' and evidence['checkpoint_license'] == 'Apache-2.0'
        assert evidence['device'] == 'cpu' and evidence['capture']['registered_images'] == 2
        assert evidence['metric_verified'] is evidence['physics_ready'] is evidence['policy_executed'] is False
        assert {row['sha256'] for row in evidence['sources']} == source_hashes
        assert evidence['cloud']['sha256'] == artifacts['reconstruction.ply']['sha256']
        assert evidence['cloud']['bytes'] == len(downloaded['reconstruction.ply'])
        assert evidence['preview_points'] == artifacts['reconstruction.ply']['point_count'] >= 30
        assert evidence['depth_predictions']['sha256'] == artifacts['depth-predictions.npz']['sha256']
        from robotics.world_worker import camera_frames
        ledger = camera_frames.validate(json.loads(downloaded['camera-frames.json']), private / 'jobs' / jid,
                                        expected_cloud_sha256=artifacts['reconstruction.ply']['sha256'])
        assert len(ledger['frames']) == 2 and {row['sha256'] for row in ledger['sources']} == source_hashes
        cameras = json.loads(downloaded['cameras.json'])
        assert cameras['schema'] == 'brainsnn.comparison-cameras.v1' and cameras['metricVerified'] is False
        assert len(cameras['frames']) == 2
        with np.load(io.BytesIO(downloaded['depth-predictions.npz']), allow_pickle=False) as arrays:
            assert set(arrays.files) == {'depth', 'confidence', 'rgb', 'extrinsics', 'intrinsics', 'sky', 'supporting_views'}
            assert all(not arrays[name].dtype.hasobject for name in arrays.files)
            depth = arrays['depth']
            assert depth.ndim == 3 and depth.shape[0] == 2 and 14 <= min(depth.shape[1:]) <= max(depth.shape[1:]) <= 504
            assert arrays['confidence'].shape == arrays['supporting_views'].shape == depth.shape
            assert arrays['rgb'].shape == (*depth.shape, 3)
            assert np.isfinite(arrays['extrinsics']).all() and np.isfinite(arrays['intrinsics']).all()
            assert np.count_nonzero(arrays['supporting_views']) >= evidence['preview_points']
