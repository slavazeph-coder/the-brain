"""Object Studio finish and catalogue regression against its production bundle."""
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
import json
import os
from threading import Thread

from playwright.sync_api import expect, sync_playwright
from object_studio_browser_smoke import PUBLIC, download


def verify(browser, origin):
    errors = []
    page = browser.new_page(viewport={'width': 390, 'height': 844}, reduced_motion='reduce')
    page.on('pageerror', lambda exc: errors.append(str(exc)))
    page.on('dialog', lambda dialog: dialog.accept())
    page.goto(origin + '/world/objects.html')
    page.click('#select-wall')
    page.click('[data-finish="paint-sage"]')
    expect(page.locator('#finish-face')).to_have_value('+z')
    page.click('#select-floor')
    page.click('[data-finish="walnut-smoked"]')
    page.select_option('#finish-angle', '45')
    page.select_option('#finish-repeat', '1.5')
    expect(page.locator('#selected-finish')).to_have_text('Walnut')
    assert page.evaluate('document.documentElement.scrollWidth <= innerWidth')
    page.select_option('#pick', 'table')
    page.click('#replace')
    expect(page.locator('#design-status')).to_contain_text('Recheck routes')
    page.click('#compare')
    expect(page.locator('#count')).to_have_text('Original')
    assert page.locator('aside').evaluate('(el) => el.inert')
    page.click('#compare')
    page.check('#retain-original')
    blob = download(page, 'save')
    saved = json.loads(blob)
    before = {row['id']: row for row in saved['comparisonSource']['objects']}
    after = {row['id']: row for row in saved['objects']}
    assert 'assetId' not in before['table'] and after['table']['assetId'] == 'compact-table'
    assert 'finish' not in before['wall']['material']
    assert after['wall']['material']['finish'] == 'paint-sage'
    assert after['floor']['material']['angle'] == 45 and after['floor']['material']['scale'] == 1.5
    page.click('#undo')
    assert 'assetId' not in next(o for o in json.loads(download(page, 'save'))['objects'] if o['id'] == 'table')
    page.click('#import')
    page.locator('#file').set_input_files({'name':'room.json', 'mimeType':'application/json', 'buffer':blob})
    page.click('#load')
    expect(page.locator('#compare')).to_be_enabled()
    page.set_viewport_size({'width':1280,'height':800})
    page.click('#select-floor')
    expect(page.locator('#finish-angle')).to_have_value('45')
    glb = download(page, 'glb')
    document = json.loads(glb[20:20+int.from_bytes(glb[12:16], 'little')])
    nodes = {row['extras']['id']:row for row in document['nodes']}
    assert nodes['table']['extras']['assetId'] == 'compact-table'
    assert len(document['images']) == 1
    for key in ['wall','floor']:
        parts = document['meshes'][nodes[key]['mesh']]['primitives']
        assert len(parts) == 2
        materials = [document['materials'][part['material']]['pbrMetallicRoughness'] for part in parts]
        assert ['baseColorTexture' in mat for mat in materials] == [key=='floor', False]
    page.click('#strip-finish')
    assert 'finish' not in next(o for o in json.loads(download(page,'save'))['objects'] if o['id']=='floor')['material']
    assert not errors, errors
    page.close()


if __name__ == '__main__':
    server = ThreadingHTTPServer(('127.0.0.1', 0), partial(SimpleHTTPRequestHandler, directory=str(PUBLIC)))
    Thread(target=server.serve_forever, daemon=True).start()
    try:
        with sync_playwright() as playwright:
            browser = playwright.chromium.launch(executable_path=os.environ.get('PLAYWRIGHT_CHROMIUM_PATH'),
                args=['--use-angle=swiftshader', '--enable-unsafe-swiftshader'])
            verify(browser, 'http://127.0.0.1:' + str(server.server_port))
            browser.close()
        print('Object Studio finish comparison, JSON round trip and textured GLB export passed')
    finally:
        server.shutdown()
        server.server_close()
