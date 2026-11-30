"""Worker admission and opt-in real ONNX evidence readback from an owner-only worker job."""
from base64 import b64decode
from hashlib import sha256
from io import BytesIO
import json
import os
from pathlib import Path
import sys

from fastapi.testclient import TestClient
from PIL import Image
import pytest

from robotics.world_worker.app import create_app
from robotics.world_worker import site_camera_job as adapter
from tests.world.test_layer_worker import B, ROOT, artifact, complete, configure, headers, prepare, upload


ENGINE = 'site-camera-detection'
REQUEST = {'schema': adapter.SCHEMA, 'cameraId': 'bay-east', 'viewId': 'fixed-v1', 'visitId': 'west-visit',
           'captureStartUtc': '2026-12-01T09:00:00.000Z', 'intervalSeconds': 2, 'maxFrames': 5}


def png():
    output = BytesIO()
    Image.new('RGB', (192, 144), '#67747b').save(output, 'PNG')
    return output.getvalue()


@pytest.mark.parametrize('patch', [
    {'schema': 'brainsnn.site-camera-zone.v1'}, {'captureStartUtc': '2026-12-01T09:00:00'},
    {'captureStartUtc': '2026-02-30T09:00:00Z'}, {'captureStartUtc': '2026-12-01T09:00:00.0001Z'},
    {'cameraId': []}, {'visitId': '../wrong'}, {'intervalSeconds': 0}, {'intervalSeconds': True},
    {'intervalSeconds': float('inf')}, {'intervalSeconds': 86401}, {'maxFrames': 129},
    {'maxFrames': True}, {'maxFrames': 1.0},
    {'model': '/local-model'}, {'provider': 'cuda'},
])
def test_camera_request_rejects_malformed_or_operator_parameters(patch):
    with pytest.raises(ValueError):
        adapter.validate_options({**REQUEST, **patch})


def test_camera_admission_requires_one_source_bound_to_same_owner_and_one_request(tmp_path):
    arguments, _ = configure(tmp_path)
    with TestClient(create_app(**arguments)) as client:
        image = upload(client, 'image', png())
        request = upload(client, adapter.OPTIONS_KIND, json.dumps(REQUEST).encode())
        for inputs in ([image], [request], [image, upload(client, 'image', png())],
                       [request, upload(client, adapter.OPTIONS_KIND, json.dumps(REQUEST).encode())]):
            assert prepare(client, ENGINE, inputs).status_code == 422
        assert prepare(client, ENGINE, [request, image], B).status_code == 404
        assert prepare(client, ENGINE, [request, image], source='a' * 32).status_code == 422
        assert prepare(client, ENGINE, [image, request]).status_code == 201


def test_malformed_options_fail_before_media_job_allocation(tmp_path):
    arguments, _ = configure(tmp_path)
    with TestClient(create_app(**arguments)) as client:
        image = upload(client, 'image', png())
        # Duplicate JSON keys can otherwise make admission and execution disagree.
        malformed = json.dumps(REQUEST).replace('"maxFrames": 5', '"maxFrames": 5, "maxFrames": 6')
        request = upload(client, adapter.OPTIONS_KIND, malformed.encode())
        assert prepare(client, ENGINE, [image, request]).status_code == 422
        assert client.get('/v1/jobs', headers=headers()).json()['jobs'] == []


def video():
    import av
    output = BytesIO()
    with av.open(output, mode='w', format='mp4') as container:
        stream = container.add_stream('mpeg4', rate=2)
        stream.width, stream.height, stream.pix_fmt = 192, 144, 'yuv420p'
        for color in ('#67747b', '#bbcabb', '#23292b'):
            frame = av.VideoFrame.from_image(Image.new('RGB', (192, 144), color))
            for packet in stream.encode(frame):
                container.mux(packet)
        for packet in stream.encode():
            container.mux(packet)
    return output.getvalue()


@pytest.mark.parametrize('kind, expected_name, offsets', [
    ('image', 'delivery-bay.png', [0]), ('video', 'delivery-bay.mp4', [0, 500, 1000]),
])
def test_real_model_http_job_preserves_input_identity_and_evidence(tmp_path, kind, expected_name, offsets):
    path = os.environ.get('WORLD_SITE_CAMERA_MODEL')
    if not path:
        pytest.skip('Set WORLD_SITE_CAMERA_MODEL to the pinned 4.1-S model for real private HTTP inference.')
    command = [sys.executable, str(ROOT / 'robotics/world_worker/site_camera_job.py'),
               '--input-manifest', '{input_manifest}', '--model', str(Path(path).resolve()), '--provider', 'cpu']
    args, _ = configure(tmp_path, command_overrides={ENGINE: command})
    media_bytes = png() if kind == 'image' else video()
    with TestClient(create_app(**args)) as client:
        media = upload(client, kind, media_bytes)
        request = upload(client, adapter.OPTIONS_KIND, json.dumps({**REQUEST, 'intervalSeconds': .5}).encode())
        job = complete(client, prepare(client, ENGINE, [media, request]))
        [entry] = job['artifacts']
        assert entry['kind'] == 'observations' and entry['metric_verified'] is False
        assert client.post(f"/v1/jobs/{job['id']}/ticket", json={'artifact': 0}, headers=headers(B)).status_code == 404
        bundle = json.loads(artifact(client, job, adapter.ARTIFACT))
        assert bundle['source'] == {'kind': kind, 'name': expected_name,
                                    'sha256': sha256(media_bytes).hexdigest(), 'captureStartUtc': REQUEST['captureStartUtc']}
        assert bundle['model']['provider'] == 'CPUExecutionProvider'
        assert bundle['sampling'] == {'intervalSeconds': .5, 'maxFrames': REQUEST['maxFrames']}
        assert [frame['offsetMs'] for frame in bundle['frames']] == offsets
        assert bundle['frames'][0]['capturedAtUtc'] == REQUEST['captureStartUtc']
        for frame in bundle['frames']:
            image = frame['image']
            assert image['width'] == 192 and image['height'] == 144
            assert sha256(b64decode(image['base64'], validate=True)).hexdigest() == image['sha256']
