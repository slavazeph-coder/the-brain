"""Molmo3 native grounding-format interoperability against a real loopback HTTP transport."""
import base64
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from io import BytesIO
import json
from threading import Thread

import numpy as np
from PIL import Image
import pytest

from robotics.world_worker import molmo_frame_masks as molmo


# Built by processing_molmo3.py::mask_to_rle from allenai/Molmo3-4B@59552be97,
# with the non-square, disconnected ground truth below. Includes negative run deltas.
RLE = {'size':[9, 17], 'counts':';630W2MlM00000007N'}


def expected():
    ground_truth = np.zeros((9, 17), dtype=bool)
    ground_truth[2:8, 1:3] = True
    ground_truth[1:4, 11:16] = True
    ground_truth[8, 16] = True
    return ground_truth


def answer(elements, model='molmo3', finish='stop'):
    content = json.dumps({'text':'', 'multi_modal':elements})
    return json.dumps({'model':model, 'choices':[{'finish_reason':finish, 'message':{'content':content}}]}).encode()


def test_vendor_compressed_sample_matches_every_registered_pixel():
    assert np.array_equal(molmo.decode_mask(RLE, 17, 9), expected())
    assert np.array_equal(molmo.decode_mask({'size':[1,2],'counts':'02'}, 2, 1), [[True, True]])
    assert np.array_equal(molmo.decode_mask({'size':[1,2],'counts':'2'}, 2, 1), [[False, False]])


@pytest.mark.parametrize('rle', [
    {'size':[9,17], 'counts':'o'}, {'size':[9,17], 'counts':'!'}, {'size':[9,17],'counts':'1'},
    {'size':[17,9], 'counts':RLE['counts']}, {'size':[9,17], 'counts':'0000'}, {'size':[9,17], 'counts':[-1]},
    {'size':[9,17], 'counts':'ooooooooooooooo'}, {'size':[9,17], 'counts':'P3P3'}, {'size':[9.0,17], 'counts':RLE['counts']},
])
def test_rejects_invalid_run_lengths_and_dimensions(rle):
    with pytest.raises(ValueError):
        molmo.decode_mask(rle, 17, 9)


@pytest.mark.parametrize('response', [
    answer([{'type':'segmentation', 'mm_ids':[1], 'masks':[RLE]}]),
    answer([{'type':'segmentation', 'mm_ids':[], 'masks':[RLE]}]),
    answer([{'type':'segmentation', 'masks':[RLE]*33}]), answer([],finish='length'),answer([],model='wrong'),
])
def test_rejects_bad_completion_source_and_truncation(response):
    with pytest.raises(ValueError):
        list(molmo.masks_from_completion(response, (17,9), 'chair'))


def test_served_protocol_uses_exact_rgb_and_native_grounding_without_following_redirects(monkeypatch):
    png = Image.new('RGB',(17,9),(53,29,87))
    results = []
    redirect = False

    class Handler(BaseHTTPRequestHandler):
        def do_POST(self):
            payload = json.loads(self.rfile.read(int(self.headers['Content-Length'])))
            results.append((self.path, self.headers.get('Authorization'), payload))
            if redirect:
                self.send_response(307)
                self.send_header('Location', f'http://127.0.0.1:{self.server.server_port}/other')
                self.end_headers()
                return
            body = answer([{'type':'points', 'coordinates':[]},
                           {'type':'segmentation', 'label':'chair', 'mm_ids':None, 'masks':[RLE]}])
            self.send_response(200)
            self.send_header('Content-Length',str(len(body)))
            self.end_headers()
            self.wfile.write(body)

        def log_message(self,*args):
            pass

    monkeypatch.setenv('WORLD_MOLMO_API_KEY','test-local-key')
    with ThreadingHTTPServer(('127.0.0.1',0), Handler) as server:
        loop = Thread(target=server.serve_forever,daemon=True)
        loop.start()
        try:
            detect = molmo.detector(['chair'],server.server_port)
            (name, mask), = detect(png)
            path, auth, payload = results[0]
            assert path == '/v1/chat/completions' and auth == 'Bearer test-local-key'
            assert payload['model'] == 'molmo3' and payload['vllm_xargs'] == {'grounding':'json_objects'}
            content = payload['messages'][0]['content']
            assert 'chair' in content[1]['text']
            prefix, data = content[0]['image_url']['url'].split(',',1)
            assert prefix == 'data:image/png;base64'
            with Image.open(BytesIO(base64.b64decode(data))) as restored:
                assert restored.tobytes() == png.tobytes() and restored.size == png.size
            assert name == 'chair' and np.array_equal(mask, expected())
            redirect = True
            with pytest.raises(ValueError, match='307'):
                list(detect(png))
            assert len(results) == 2
        finally:
            server.shutdown()
            loop.join()


def test_empty_grounding_and_no_dangerous_endpoint_variants():
    assert list(molmo.masks_from_completion(answer([]),(17,9),'chair')) == []
    with pytest.raises(ValueError):
        molmo.detector(['chair'],'https://example.com')
    with pytest.raises(ValueError):
        molmo.detector(['chair','CHAIR'])
