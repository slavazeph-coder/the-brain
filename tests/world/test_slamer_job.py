"""Submit RGB uploads to a genuine local worker and check the retrieved geometry."""
import hashlib
import io
import json
from pathlib import Path
import sys
import time
from zipfile import ZipFile

from fastapi.testclient import TestClient
import numpy as np
from PIL import Image
import pytest

from robotics.world_worker import camera_frames
from robotics.world_worker.app import create_app
from test_slamer_geometry import rendered_walk


def encoded_photos(images):
    # Use reverse-sorted filenames to detect accidental reordering.
    for index, rgb in enumerate(images):
        stream = io.BytesIO()
        Image.fromarray(rgb).save(stream, format='PNG')
        yield f'view{len(images) - index}.png', 'image', stream.getvalue()


def encoded_video(images):
    av = pytest.importorskip('av')
    stream = io.BytesIO()
    with av.open(stream, mode='w', format='mp4') as movie:
        codec = movie.add_stream('mpeg4', rate=6)
        codec.width, codec.height = images[0].shape[1::-1]
        codec.pix_fmt = 'yuv420p'
        for image in images:
            for packet in codec.encode(av.VideoFrame.from_ndarray(image, format='rgb24')):
                movie.mux(packet)
        for packet in codec.encode():
            movie.mux(packet)
    return [('walk.mp4', 'video', stream.getvalue())]


@pytest.mark.parametrize('kind', ['image', 'video'])
def test_private_worker_reconstructs_original_ordered_inputs(tmp_path, rendered_walk, kind):
    pytest.importorskip('cv2')
    root = Path(__file__).resolve().parents[2]
    sample = json.loads((root / 'robotics/world_worker/adapters.example.json').read_text())
    entry = next(e for e in sample if e['id'] == 'slamer-v2')
    assert not entry['enabled']
    entry['enabled'] = True
    entry['command'][:2] = [sys.executable, str(root / 'robotics/world_worker/slamer_job.py')]
    config = tmp_path / 'adapters.json'
    config.write_text(json.dumps([entry]))
    auth = 'local-worker-fixture-' + 'x' * 40
    inputs = list(encoded_photos(rendered_walk[0])) if kind == 'image' else encoded_video(rendered_walk[0])
    data_dir = tmp_path / 'worker'
    with TestClient(create_app(root=data_dir, token=auth, adapters=str(config)),
                    headers={'Authorization': 'Bearer ' + auth}) as api:
        upload_ids = []
        for name, media, data in inputs:
            resp = api.post('/v1/uploads', json={'kind': media, 'name': name, 'size': len(data)})
            assert resp.status_code == 201, resp.text
            uid = resp.json()['id']
            assert api.put(f'/v1/uploads/{uid}?offset=0', content=data,
                           headers={'Content-Type': 'application/octet-stream'}).status_code == 200
            upload_ids.append(uid)
        params = {'consent': True, 'upload_ids': upload_ids, 'engine': 'slamer-v2'}
        if kind == 'image':
            assert api.post('/v1/jobs', json={**params, 'upload_ids': upload_ids[:2]}).status_code == 422
        created = api.post('/v1/jobs', json=params)
        assert created.status_code == 201, created.text
        jid = created.json()['id']
        job = data_dir / 'jobs' / jid
        assert api.post(f'/v1/jobs/{jid}/start', json={}).status_code == 200
        deadline = time.monotonic() + 60
        while time.monotonic() < deadline:
            status = api.get(f'/v1/jobs/{jid}').json()
            if status['status'] in ('complete', 'failed', 'cancelled'):
                break
            time.sleep(.1)
        assert status['status'] == 'complete', (job / 'operator.log').read_text()
        items = {item['name']: item for item in status['artifacts']}
        assert {'points.ply', 'cameras.json', 'tracking.json', 'reconstruction.json', 'capture.json',
                'camera-frames.json'} <= items.keys()
        assert items['points.ply']['representation'] == 'point-cloud'
        assert items['points.ply']['units'] == 'arbitrary'
        index = next(i for i, item in enumerate(status['artifacts']) if item['name'] == 'points.ply')
        ticket = api.post(f'/v1/jobs/{jid}/ticket', json={'artifact': index}).json()
        cloud = api.get(ticket['url']).content
        assert cloud.startswith(b'ply\n') and hashlib.sha256(cloud).hexdigest() == items['points.ply']['sha256']
        ledger = camera_frames.load_record(job)
        evidence = json.loads((job / 'output/reconstruction.json').read_text())
        capture = json.loads((job / 'output/capture.json').read_text())
        cameras = json.loads((job / 'output/cameras.json').read_text())
        assert cameras['pointCloudSha256'] == items['points.ply']['sha256']
        assert cameras['captureSha256'] == capture['captureSha256'] == evidence['captureSha256']
        archive_index = next(i for i, item in enumerate(status['artifacts']) if item['name'] == 'registered-frames.zip')
        archive_ticket = api.post(f'/v1/jobs/{jid}/ticket', json={'artifact': archive_index}).json()
        payload = api.get(archive_ticket['url']).content
        assert evidence['registered_frame_archive']['sha256'] == hashlib.sha256(payload).hexdigest()
        with ZipFile(io.BytesIO(payload)) as archive:
            assert archive.namelist() == [row['image'] for row in cameras['frames']]
            for row in cameras['frames']:
                assert hashlib.sha256(archive.read(row['image'])).hexdigest() == row['imageSha256']
        assert ledger['sources'] == evidence['sources'] == [
            {'name': name, 'sha256': hashlib.sha256(data).hexdigest(), 'kind': media} for name, media, data in inputs]
        assert len(ledger['frames']) == evidence['capture']['registered_images'] == len(rendered_walk[0])
        assert evidence['metric_verified'] is False and evidence['model_weights_used'] is False
        assert evidence['camera_intrinsics']['basis'] == 'heuristic-long-side'
        for frame, source, registered in zip(ledger['frames'], capture['frames'], cameras['frames'], strict=True):
            assert frame['image']['sha256'] == registered['imageSha256'] == source['sha256']
            assert frame['origin']['sourceIndex'] == source['sourceIndex']
            assert (frame['timestamp'] is not None) == (kind == 'video')
            np.testing.assert_allclose(frame['cam_from_world'], registered['cam_from_world'])
        # This textured scene has valid stereo and local Gaussian support.
        assert items['dense.ply']['sha256'] == cameras['densePointCloudSha256']
        assert items['appearance.ply']['sha256'] == cameras['appearanceSha256']
        assert items['appearance.ply']['representation'] == 'gaussian-splat'
        assert all(c['sha256'] != cameras['appearanceSha256'] for c in ledger['clouds'])
