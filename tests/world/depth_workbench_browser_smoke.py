"""Native depth review plus real WorkerClient protocol against an explicit local predictor fixture.

No model weights are loaded and no external service is contacted by this test.
"""
from __future__ import annotations

import argparse
import base64
from functools import partial
import hashlib
import io
import json
import os
from pathlib import Path
from tempfile import TemporaryDirectory
from threading import Thread
from urllib.parse import urlsplit
from zipfile import ZipFile

from PIL import Image
from playwright.sync_api import expect, sync_playwright
from stereo_depth_browser_smoke import PUBLIC, StaticServer
from world_showcase_browser_smoke import ShowcaseHandler

JOB_ID = 'd' * 32
UPLOAD_ID = 'e' * 32
TOKEN = 'local-depth-browser-fixture-token-0000'


def fixture():
    image = Image.new('RGB', (64, 48), (100, 140, 180))
    for x in range(16, 32):
        for y in range(12, 36):
            image.putpixel((x, y), (210, 140, 80))
    stream = io.BytesIO()
    image.save(stream, format='JPEG')
    raw = stream.getvalue()
    result = {
        'schema': 'brainsnn.depth-sequence.v1', 'engine': 'metric-depth-sequence',
        'source': {'kind': 'image', 'name': 'depth-test.jpg', 'sha256': hashlib.sha256(raw).hexdigest()},
        'model': {'repo': 'test/explicit-predictor', 'revision': 'browser-fixture', 'license': 'Authored test fixture'},
        'units': 'm', 'coordinateFrame': 'camera-x-right-y-down-z-forward', 'depthConvention': 'camera-z',
        'scale': {'basis': 'model-estimated', 'verified': False}, 'registration': {'available': False},
        'temporal': {'mode': 'independent-frames'}, 'provenance': {'inferenceExecuted': False},
        'additionalEvidenceRetained': {'fixture': True, 'reason': 'Test the real protocol without model inference'},
        'frames': [{'index': 0, 'timeSeconds': None, 'timestampBasis': 'still-image', 'width': 64, 'height': 48,
                    'inputWidth': 64, 'inputHeight': 48, 'camera': {'fx': 60, 'fy': 60, 'cx': 31.5, 'cy': 23.5},
                    'depth': [None if y < 5 else 2 if 16 <= x < 32 and 12 <= y < 36 else 5
                              for y in range(48) for x in range(64)],
                    'imageDataUrl': 'data:image/jpeg;base64,' + base64.b64encode(raw).decode()}],
    }
    return raw, json.dumps(result, separators=(',', ':')).encode()


class DepthHandler(ShowcaseHandler):
    def send_json(self, value, status=200):
        raw = json.dumps(value).encode()
        self.send_response(status)
        self.send_header('Content-Type', 'application/json')
        self.send_header('Content-Length', str(len(raw)))
        self.end_headers()
        self.wfile.write(raw)

    def check_token(self):
        assert self.headers.get('Authorization') == 'Bearer ' + TOKEN

    def job(self, status):
        result = self.server.depth_result
        return {'id': JOB_ID, 'engine': 'metric-depth-sequence', 'status': status,
                'artifacts': [{'name': 'depth-sequence.json', 'kind': 'evidence', 'size': len(result),
                               'sha256': hashlib.sha256(result).hexdigest()}] if status == 'complete' else []}

    def do_GET(self):
        if self.path == '/api/world/processing':
            return self.send_json({'available': False, 'passcode': False, 'visitors': False})
        if self.path == '/v1/capabilities':
            self.check_token()
            return self.send_json({'api_version': 'brainsnn.worker.v1', 'limits': {'chunk_bytes': 1024},
                                   'engines': [{'id': 'metric-depth-sequence', 'label': 'Fixture depth', 'available': True,
                                                'input_kinds': ['image', 'video'], 'max_inputs': 1},
                                               {'id': 'depth-pro-2', 'label': 'Restricted model', 'available': False,
                                                'input_kinds': ['image', 'video'], 'max_inputs': 1},
                                               {'id': 'photo-metric', 'label': 'Ordinary photo preview', 'available': True,
                                                'input_kinds': ['image'], 'max_inputs': 1}]})
        if self.path == '/v1/download/depth-fixture':
            self.server.ticket_reads += 1
            self.send_response(200)
            self.send_header('Content-Type', 'application/json')
            self.send_header('Content-Length', str(len(self.server.depth_result)))
            self.end_headers()
            self.wfile.write(self.server.depth_result)
            return
        return super().do_GET()

    def do_POST(self):
        self.check_token()
        raw = self.rfile.read(int(self.headers['Content-Length']))
        data = json.loads(raw)
        self.server.depth_writes.append((self.path, data))
        if self.path == '/v1/uploads':
            assert data['kind'] == 'image'
            assert data['size'] == len(self.server.depth_source)
            return self.send_json({'id': UPLOAD_ID, 'offset': 0, 'size': len(self.server.depth_source)}, 201)
        if self.path == '/v1/jobs':
            assert data == {'engine': 'metric-depth-sequence', 'upload_ids': [UPLOAD_ID], 'consent': True}
            assert bytes(self.server.uploaded) == self.server.depth_source
            return self.send_json(self.job('prepared'), 201)
        if self.path == f'/v1/jobs/{JOB_ID}/start':
            return self.send_json(self.job('complete'))
        if self.path == f'/v1/jobs/{JOB_ID}/ticket':
            assert data == {'artifact': 0}
            return self.send_json({'url': '/v1/download/depth-fixture'})
        self.send_json({'detail': 'Unknown fixture path'}, 404)

    def do_PUT(self):
        self.check_token()
        assert urlsplit(self.path).path == f'/v1/uploads/{UPLOAD_ID}'
        assert urlsplit(self.path).query == 'offset=' + str(len(self.server.uploaded))
        self.server.uploaded.extend(self.rfile.read(int(self.headers['Content-Length'])))
        return self.send_json({'offset': len(self.server.uploaded)})


def launch(pw, name):
    options = {'headless': True}
    if name == 'chromium':
        options['args'] = ['--no-sandbox', '--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader']
        executable = os.environ.get('PLAYWRIGHT_CHROMIUM_PATH') or os.environ.get('BROWSER_EXECUTABLE')
        if executable:
            options['executable_path'] = executable
    return getattr(pw, name).launch(**options)


def allow_local(context, origin):
    external = []

    def local_only(route):
        if route.request.url.startswith(origin + '/'):
            route.continue_()
        else:
            external.append(route.request.url)
            route.abort()

    context.route('http**/*', local_only)
    return external


def exercise_zed(page, get):
    get('zed-example').click()
    expect(get('origin')).to_contain_text('AUTHORED EXAMPLE')
    expect(get('zed-stats')).to_contain_text('Keep scores ≤ 100')
    get('zed-threshold').fill('30')
    expect(get('zed-stats')).to_contain_text('Keep scores ≤ 30')
    with page.expect_download() as pending:
        get('save-ply').click()
    assert 'Authored ZED example optical-axis depth' in pending.value.path().read_text()

    sensor_result = {
        'schema': 'brainsnn.depth-sequence.v1', 'engine': 'zed-sdk-depth',
        'source': {'kind': 'sensor-frame', 'name': 'sample.npz', 'sha256': 'a' * 64},
        'model': {'repo': 'StereoLabs ZED SDK', 'license': 'External SDK terms'},
        'units': 'm', 'coordinateFrame': 'camera-x-right-y-down-z-forward', 'depthConvention': 'camera-z',
        'scale': {'basis': 'sensor-reported', 'verified': False}, 'registration': {'available': False},
        'temporal': {'mode': 'external-sensor-frame'}, 'provenance': {'inferenceExecuted': False},
        'zed': {'calibration': 'sdk-rectified-left', 'captureOrigin': 'simulated', 'originalUnits': 'm', 'samplingStride': 1},
        'frames': [{'index': 0, 'timestampBasis': 'not-available', 'timeSeconds': None,
                    'width': 2, 'height': 2, 'inputWidth': 2, 'inputHeight': 2,
                    'camera': {'fx': 2, 'fy': 2, 'cx': 0.5, 'cy': 0.5},
                    'depth': [2, 4, None, 1], 'zedConfidence': [18, 90, 42, None]}],
    }
    sensor_bytes = json.dumps(sensor_result).encode()
    get('zed-file').set_input_files({'name': 'sensor-depth.json', 'mimeType': 'application/json', 'buffer': sensor_bytes})
    expect(get('status')).to_contain_text('ZED depth opened locally')
    expect(get('basis')).to_contain_text('simulated')
    expect(get('badge')).to_have_text('Sensor-reported metres')
    expect(get('valid')).to_have_text('2 / 4')
    get('zed-threshold').fill('30')
    expect(get('valid')).to_have_text('1 / 4')
    depth = get('map')
    bounds = depth.bounding_box()
    depth.click(position={'x': bounds['width'] * 0.75, 'y': bounds['height'] * 0.25})
    expect(get('probe')).to_contain_text('depth withheld by the confidence filter')
    expect(get('probe')).to_contain_text('ZED confidence 90 / 100')
    with page.expect_download() as pending:
        get('save-ply').click()
    sensor_ply = pending.value.path().read_text()
    assert 'zed_confidence_max 30' in sensor_ply and 'element vertex 1' in sensor_ply
    with page.expect_download() as pending:
        get('save-json').click()
    assert pending.value.path().read_bytes() == sensor_bytes


def smoke_zed(origin, output):
    reports = []
    engines = os.environ.get('WORLD_BROWSERS', 'chromium,webkit').split(',')
    with sync_playwright() as pw:
        for name in engines:
            browser = launch(pw, name)
            for width in (1360, 390):
                context = browser.new_context(viewport={'width': width, 'height': 1000}, reduced_motion='reduce',
                                              accept_downloads=True)
                external = allow_local(context, origin)
                page = context.new_page()
                errors = []
                page.on('pageerror', lambda error: errors.append(str(error)))
                page.goto(origin + '/world/?nosw=1&open=depth-zed', wait_until='domcontentloaded')
                panel = page.locator('#layer-panel-depth')
                expect(panel).to_be_visible(timeout=20000)
                exercise_zed(page, lambda key: panel.locator('[data-depth-' + key + ']'))
                assert not errors, errors
                assert not external, external
                page.screenshot(path=output / f'zed-{name}-{width}.png')
                reports.append({'browser': name, 'viewportWidth': width, 'fixture': 'authored-and-simulated',
                                'confidenceFilter': True, 'pixelProbe': True, 'filteredPly': True,
                                'originalDepthJson': True})
                context.close()
            browser.close()
    evidence = json.dumps(reports, indent=2)
    (output / 'zed-summary.json').write_text(evidence + '\n')
    print(evidence)


def smoke(origin, output, server):
    with sync_playwright() as pw:
        browser = launch(pw, 'chromium')
        context = browser.new_context(viewport={'width': 1360, 'height': 1000}, reduced_motion='reduce', accept_downloads=True)
        page = context.new_page()
        errors = []
        page.on('pageerror', lambda error: errors.append(str(error)))
        external = allow_local(context, origin)
        page.goto(origin + '/world/index.html?nosw=1#layer-tab-depth', wait_until='domcontentloaded')
        panel = page.locator('#layer-panel-depth')
        expect(panel).to_be_visible(timeout=20000)
        get = lambda key: panel.locator('[data-depth-' + key + ']')
        expect(get('run')).to_be_disabled()
        get('example').click()
        expect(get('origin')).to_contain_text('NO INFERENCE')
        expect(get('frame-label')).to_contain_text('Frame 1 of 5')
        depth = get('map')
        bounds = depth.bounding_box()
        depth.click(position={'x': 20.5 / 64 * bounds['width'], 'y': 20.5 / 48 * bounds['height']})
        expect(get('probe')).to_contain_text('forward depth 2.00 m')
        expect(get('marker')).to_be_visible()
        panel.get_by_text('Compare with a known forward distance', exact=True).click()
        get('known').fill('2.5')
        expect(get('check-result')).to_contain_text('-0.500 m (-20.0%)')
        get('next').click()
        expect(get('known')).to_have_value('')
        expect(get('frame-label')).to_contain_text('authored time 0.50 s')
        get('map').press('ArrowRight')
        expect(get('probe')).to_contain_text('Pixel 21, 20')
        panel.get_by_text('Look around this frame in 3D', exact=True).click()
        before = get('points').screenshot()
        panel.locator('[data-depth-turn="left"]').click()
        assert before != get('points').screenshot(), 'The orbit control should change the visible depth points.'
        with page.expect_download() as pending:
            get('save-ply').click()
        ply = pending.value.path().read_text()
        assert 'not measured or registered' in ply
        assert 'review_frame_index 1' in ply
        with page.expect_popup() as popup_pending:
            get('save-project').click()
        popup = popup_pending.value
        expect(popup.locator('#handoff-note')).to_contain_text('brainsnn-depth-review.json')
        expect(popup.locator('#save-handoff')).to_be_disabled()
        popup.close()

        exercise_zed(page, get)

        # Full connected service flow: capability gate, explicit source consent,
        # actual chunk upload, job, ticket, checksum validation and result reopening.
        get('connect').click()
        page.locator('#worker-url').fill(origin)
        page.locator('#worker-token').fill(TOKEN)
        page.locator('#connect').click()
        expect(page.locator('#connection-status')).to_contain_text('Connected.')
        page.locator('#connection button[aria-label="Close"]').click()
        expect(get('availability')).to_contain_text('1 depth engine is available')
        expect(get('engine').locator('option[value="depth-pro-2"]')).to_have_js_property('disabled', True)
        # The ordinary capture route consumes reconstruction artifacts, so depth
        # sequences must be offered only by their dedicated native workbench.
        page.locator('#tab-capture').click()
        expect(page.locator('#engine option[value="photo-metric"]')).to_have_count(1)
        expect(page.locator('#engine option[value="metric-depth-sequence"]')).to_have_count(0)
        expect(page.locator('#engine option[value="depth-pro-2"]')).to_have_count(0)
        get('source').set_input_files({'name': 'depth-test.jpg', 'mimeType': 'image/jpeg', 'buffer': server.depth_source})
        expect(get('run')).to_be_disabled()
        get('consent').check()
        expect(get('run')).to_be_enabled()
        get('run').click()
        expect(get('status')).to_contain_text('Depth result opened', timeout=20000)
        expect(get('name')).to_have_text('depth-test.jpg')
        expect(get('origin')).to_contain_text('SOURCE FILE MATCHED')
        expect(get('basis')).to_contain_text('Frames estimated independently')
        assert server.ticket_reads == 1
        assert bytes(server.uploaded) == server.depth_source
        get('lighting').locator('summary').click()
        original_rgb = get('image').evaluate("canvas => canvas.toDataURL()")
        original_depth = get('map').evaluate("canvas => canvas.toDataURL()")
        get('light-preset').select_option('cool-right')
        expect(get('save-light')).to_be_enabled()
        with page.expect_download() as edited:
            get('save-light').click()
        receipt = json.loads(edited.value.path().read_text())
        assert receipt['sourceIdentity'] == 'checked-against-selected-file'
        assert receipt['depthSequenceSha256'] == hashlib.sha256(server.depth_result).hexdigest()
        assert receipt['changedPixels'] > 0 and receipt['originalRgbaSha256'] != receipt['editedRgbaSha256']
        assert receipt['measured'] is False and receipt['collisionReady'] is False
        result = json.loads(server.depth_result)['frames'][0]
        geometry = [result['width'], result['height'], *[result['camera'][k] for k in ('fx','fy','cx','cy')], result['depth']]
        geometry_hash = hashlib.sha256(json.dumps(geometry, separators=(',', ':')).encode()).hexdigest()
        assert receipt['geometrySha256'] == geometry_hash
        with Image.open(io.BytesIO(base64.b64decode(receipt['imageDataUrl'].split(',')[1]))) as png:
            assert hashlib.sha256(png.convert('RGBA').tobytes()).hexdigest() == receipt['editedRgbaSha256']
        with page.expect_download() as preview:
            get('save-light-png').click()
        assert preview.value.path().read_bytes() == base64.b64decode(receipt['imageDataUrl'].split(',')[1])
        get('light-preset').select_option('neutral')
        assert get('light-preview').evaluate("canvas => canvas.toDataURL()") == original_rgb
        assert get('map').evaluate("canvas => canvas.toDataURL()") == original_depth
        with page.expect_download() as pending:
            get('save-json').click()
        saved = pending.value.path().read_bytes()
        assert saved == server.depth_result, 'The full original evidence and result bytes must survive download.'
        assert json.loads(saved)['additionalEvidenceRetained']['fixture'] is True

        # Reopen from the actual workspace result registry; no new job is created.
        get('clear').click()
        panel.get_by_text('Open a saved depth result', exact=True).click()
        get('results').select_option(index=1)
        get('open-result').click()
        expect(get('result')).to_be_visible()
        expect(get('status')).to_contain_text('Depth result opened')
        expect(get('name')).to_have_text('depth-test.jpg')
        expect(get('origin')).to_contain_text('SOURCE FILE MATCHED')
        assert sum(path == '/v1/jobs' for path, _ in server.depth_writes) == 1
        assert server.ticket_reads == 2
        panel.screenshot(path=output / 'depth-workbench-desktop.png')

        # Import refuses a claimed verified map and keeps the previous valid review.
        invalid = json.loads(server.depth_result)
        invalid['scale']['verified'] = True
        get('file').set_input_files({'name': 'invalid.json', 'mimeType': 'application/json', 'buffer': json.dumps(invalid).encode()})
        expect(get('status')).to_contain_text('estimated, unregistered depth only')
        expect(get('name')).to_have_text('depth-test.jpg')
        for width in (390, 320):
            page.set_viewport_size({'width': width, 'height': 844})
            panel.scroll_into_view_if_needed()
            page.screenshot(path=output / f'depth-workbench-{width}.png')
            assert page.evaluate('document.documentElement.scrollWidth <= innerWidth + 1')
            assert panel.locator('button:visible').evaluate_all('(buttons)=>buttons.every(b=>b.getBoundingClientRect().height>=44)')
        missing = json.loads(server.depth_result)
        missing['frames'][0]['imageDataUrl'] = None
        get('file').set_input_files({'name': 'depth-only.json', 'mimeType': 'application/json', 'buffer': json.dumps(missing).encode()})
        expect(get('light-status')).to_contain_text('no aligned RGB')
        expect(get('save-light')).to_be_disabled()
        expect(get('light-preview')).to_be_hidden()
        get('real-example').click()
        expect(get('origin')).to_contain_text('FREIBURG3 KINECT')
        expect(get('light-preview')).to_be_visible()
        expect(get('capture-credit')).to_contain_text('CC BY 4.0')
        expect(get('sensor-check')).to_be_visible()
        expect(get('sensor-check')).to_contain_text('64,182')
        expect(get('light-preset')).to_have_value('warm-left')
        with page.expect_download() as bundled:
            get('save-light-png').click()
        with ZipFile(bundled.value.path()) as archive:
            assert 'CC BY 4.0' in archive.read('CREDITS.txt').decode()
            assert any(name.endswith('.png') for name in archive.namelist())
        with page.expect_download() as derived:
            get('save-light').click()
        camera_edit = json.loads(derived.value.path().read_text())
        assert camera_edit['attribution']['license'] == 'CC BY 4.0'
        assert camera_edit['changedPixels'] > 0
        assert camera_edit['scale']['verified'] is False
        get('next').click()
        expect(get('light-status')).to_contain_text('Frame 2')
        # Reprocessing the very same source must never inherit the pinned evaluation.
        different = json.loads((PUBLIC / 'world/examples/depth/tum-fr3-depth.json').read_bytes())
        different['frames'][0]['depth'] = [None] * len(different['frames'][0]['depth'])
        get('file').set_input_files({'name': 'reprocessed.json', 'mimeType': 'application/json', 'buffer': json.dumps(different).encode()})
        expect(get('status')).to_contain_text('Saved depth opened locally')
        expect(get('sensor-check')).to_be_hidden()
        expect(get('capture-credit')).to_be_visible()
        assert sum(path == '/v1/jobs' for path, _ in server.depth_writes) == 1
        assert not errors, errors
        assert not external, external
        print(json.dumps({'depthProbe': True, 'opticalZ': True, 'frameScrub': True, 'pointsExport': True,
                          'projectHandoff': True, 'dedicatedDepthEngineRoute': True,
                          'realWorkerClientFixture': True, 'inferenceExecuted': False,
                          'lightingExportWithSourceAndGeometryDigests': True, 'missingRgbHandled': True, 'shippedFreiburg3Capture': True,
                          'originalEvidenceBytes': True, 'sourceUploadBytes': len(server.uploaded),
                          'ticketReads': server.ticket_reads, 'mobileWidths': [390, 320], 'pageErrors': errors}, indent=2))
        browser.close()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--out', type=Path)
    parser.add_argument('--zed-only', action='store_true', help='run ZED review on desktop and phone')
    args = parser.parse_args()
    server = StaticServer(('127.0.0.1', 0), partial(DepthHandler, directory=str(PUBLIC)))
    server.depth_source, server.depth_result = fixture()
    server.depth_writes, server.uploaded, server.ticket_reads = [], bytearray(), 0
    Thread(target=server.serve_forever, daemon=True).start()
    try:
        with TemporaryDirectory() as temporary:
            output = args.out or Path(temporary)
            output.mkdir(parents=True, exist_ok=True)
            origin = f'http://127.0.0.1:{server.server_port}'
            if args.zed_only:
                smoke_zed(origin, output)
            else:
                smoke(origin, output, server)
    finally:
        server.shutdown()


if __name__ == '__main__':
    main()
