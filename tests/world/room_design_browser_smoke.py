"""Read the actual Object Studio download back through the room compiler."""
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
import json
import math
import os
from pathlib import Path
import sys
from threading import Thread

from playwright.sync_api import expect, sync_playwright
from object_studio_browser_smoke import PUBLIC, download

sys.path.insert(0, str(Path(__file__).resolve().parents[2]))
from robotics.scene_compiler.room_design import bundle


def exercise(browser, origin, width):
    errors = []
    page = browser.new_page(viewport={'width': width, 'height': 844}, reduced_motion='reduce')
    page.on('pageerror', lambda exc: errors.append(str(exc)))
    page.on('dialog', lambda dialog: dialog.accept())
    page.set_default_timeout(12000)
    page.goto(origin + '/world/objects.html#design')
    try:
        expect(page.locator('#rd-bound')).to_be_visible()
        assert page.evaluate('document.documentElement.scrollWidth <= innerWidth')
        page.click('#rd-preview')
        expect(page.locator('#rd-changes')).to_contain_text('0.24')
        expect(page.locator('#rd-export')).to_be_disabled()
        page.click('#rd-apply')
        draft = download(page, 'rd-export')
        assert len(json.loads(draft)['edits']) == 4
        room = (PUBLIC.parent / 'src/world/example-room.json').read_bytes()
        result = bundle(room, draft)
        assert result['proposal.glb'][:4] == b'glTF'
        quantities = json.loads(result['takeoff.json'])
        assert not quantities['purchaseReady'] and not quantities['metricVerified']
        assert math.isclose(quantities['materialM2']['oak-natural'], 22.68)
        page.click('#rd-price summary')
        page.fill('#rd-waste', '10')
        page.fill('#rd-rate', '20')
        estimate = json.loads(download(page, 'rd-estimate'))
        assert math.isclose(sum(quantities['materialM2'].values()), estimate['areaM2'])
        assert math.isclose(estimate['materialsCAD'], 1069.2)
        page.get_by_text('Compare robot routes', exact=True).click()
        expect(page.locator('#rd-map')).to_be_visible()
        page.check('#rd-reviewed')
        page.click('#rd-run')
        report = json.loads(download(page, 'rd-report'))
        assert report['simulationOnly'] and report['proposed']['result']['distance'] > 0
        assert any(x['name'] == 'Former footprint' for x in report['proposed']['world']['objects'])
        output = download(page, 'save')
        page.click('#undo')
        expect(page.locator('#rd-reviewed')).not_to_be_checked()
        expect(page.locator('#rd-report')).to_be_disabled()
        page.click('#import')
        page.locator('#file').set_input_files({'name':'saved.json','mimeType':'application/json','buffer':output})
        page.click('#load')
        expect(page.locator('#rd-export')).to_be_enabled()
        assert json.loads(download(page, 'rd-export')) == json.loads(draft)
        assert not errors, errors
    except Exception:
        print('Page errors', errors)
        raise
    finally:
        page.close()


if __name__ == '__main__':
    server = ThreadingHTTPServer(('127.0.0.1', 0), partial(SimpleHTTPRequestHandler, directory=str(PUBLIC)))
    Thread(target=server.serve_forever, daemon=True).start()
    try:
        with sync_playwright() as playwright:
            browser = playwright.chromium.launch(executable_path=os.environ.get('PLAYWRIGHT_CHROMIUM_PATH'),
                args=['--use-angle=swiftshader', '--enable-unsafe-swiftshader'])
            for width in [390, 1360]:
                exercise(browser, 'http://127.0.0.1:' + str(server.server_port), width)
            browser.close()
        print('Room design and compiled proposal matched on desktop and phone')
    finally:
        server.shutdown()
        server.server_close()
