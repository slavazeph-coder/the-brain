"""Verify source-bound field recording review in the World Builder workbench."""
from functools import partial
import hashlib
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
import json
import os
from pathlib import Path
from threading import Thread
import zipfile

from playwright.sync_api import expect, sync_playwright


ROOT = Path(__file__).resolve().parents[2]
WEB = ROOT / os.environ.get('WORLD_WEB_ROOT', 'brainsnn-r3f-app/public')
OUT = ROOT / 'output/playwright/world/field-recording'


class Quiet(SimpleHTTPRequestHandler):
    def log_message(self, *_):
        pass


def check(page, url):
    page.goto(url + '/world/?open=field-recording', wait_until='domcontentloaded')
    frame = page.frame_locator('#studio-workbench-frame')
    expect(frame.get_by_role('heading', name='Review field recordings')).to_be_visible(timeout=30000)
    frame.locator('#example').click()
    expect(frame.locator('#status')).to_contain_text('Authored loading bay example opened')
    expect(frame.locator('#metrics')).to_contain_text('Path length')
    assert frame.locator('#plan').evaluate('node => node.scrollWidth <= document.documentElement.clientWidth')
    assert frame.locator('body').evaluate('node => node.scrollWidth <= node.clientWidth + 1')
    assert frame.locator('#plan').evaluate('node => node.getContext("2d").getImageData(0, 0, 1, 1).data[3] === 255')
    frame.locator('#sample').fill('1')
    expect(frame.locator('#sample-note')).to_contain_text('1 s elapsed')
    with page.expect_download() as download:
        frame.locator('#export').click()
    with zipfile.ZipFile(download.value.path()) as bundle:
        receipt = json.loads(bundle.read('review.json'))
        assert receipt['evidence'] == 'authored-example'
        assert receipt['alignment'] == 'authored-shared-frame'
        assert len(receipt['sources']) == 2
        for source in receipt['sources']:
            assert hashlib.sha256(bundle.read(source['sourcePath'])).hexdigest() == source['sha256']
            assert hashlib.sha256(bundle.read(source['normalizedPath'])).hexdigest() == source['normalizedSha256']

    frame.locator('#intake summary').click()
    frame.locator('#format').select_option('apriltag')
    assert frame.locator('#review').is_hidden()
    body = json.dumps({'rawRecordings': {'7': {
        'count': 3, 'dropped': 1, 't': [0, 500, 2000],
        'pos': [0, 0, 0, 0, 2, 0, 0, 4, 0], 'quat': [0, 0, 0, 1] * 3,
        'source': [0, 1, 0], 'brk': [0, 0, 1],
    }}}).encode()
    frame.locator('#recording-file').set_input_files({'name': 'quest-raw.json', 'mimeType': 'application/json', 'buffer': body})
    frame.locator('#open').click()
    expect(frame.locator('#status')).to_contain_text('source bytes hashed')
    expect(frame.locator('#metrics')).to_contain_text('Predicted samples')
    frame.locator('#sample').fill('1')
    expect(frame.locator('#sample-note')).to_contain_text('predicted')
    with page.expect_download() as download:
        frame.locator('#export').click()
    with zipfile.ZipFile(download.value.path()) as bundle:
        receipt = json.loads(bundle.read('review.json'))
        assert bundle.read('sources/recording.json') == body
        assert receipt['trackSummaries'][0]['segmentCount'] == 2
        assert receipt['trackSummaries'][0]['distanceM'] == 2
        assert receipt['trackSummaries'][0]['countsByKind'] == {'estimated': 0, 'optical': 2, 'predicted': 1}
    frame.locator('#clear').click()
    expect(frame.locator('#review')).to_be_hidden()


def main():
    OUT.mkdir(parents=True, exist_ok=True)
    server = ThreadingHTTPServer(('127.0.0.1', 0), partial(Quiet, directory=str(WEB)))
    Thread(target=server.serve_forever, daemon=True).start()
    origin = f'http://127.0.0.1:{server.server_port}'
    try:
        with sync_playwright() as playwright:
            for browser_name in os.environ.get('WORLD_BROWSERS', 'chromium,webkit').split(','):
                engine = getattr(playwright, browser_name)
                executable = os.environ.get('PLAYWRIGHT_CHROMIUM_PATH') if browser_name == 'chromium' else None
                options = {'executable_path': executable, 'args': ['--no-sandbox']} if executable else {}
                with engine.launch(**options) as browser:
                    for width in (1360, 390):
                        page = browser.new_page(viewport={'width': width, 'height': 920}, has_touch=width == 390, accept_downloads=True)
                        try:
                            check(page, origin)
                            (OUT / f'{browser_name}-{width}.json').write_text(json.dumps({
                                'browser': browser_name, 'viewportWidth': width, 'status': 'passed',
                                'checks': ['catalog', 'render', 'scrub', 'exact ZIP bytes', 'AprilTag provenance', 'clear'],
                            }, indent=2) + '\n', encoding='utf-8')
                            print(f'PASS {browser_name} {width}px field recording', flush=True)
                        except BaseException:
                            page.screenshot(path=OUT / f'{browser_name}-{width}-failure.png', full_page=True, timeout=5000)
                            raise
                        finally:
                            page.close()
    finally:
        server.shutdown()


if __name__ == '__main__':
    main()
