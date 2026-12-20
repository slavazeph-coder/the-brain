"""Production asset smoke for the editor, local worker, exports and one-use file handoff."""
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
import json
import os
from pathlib import Path
from threading import Thread

from playwright.sync_api import expect, sync_playwright

PUBLIC = Path(__file__).resolve().parents[2] / 'brainsnn-r3f-app/public'
# expect() has its own 5s default; page.set_default_timeout does not change it.
# Match object-studio.js's 45s worker deadline plus 5s for UI result delivery.
TRIAL_RESULT_TIMEOUT_MS = 50000


def download(page, button):
    with page.expect_download() as result:
        page.locator('#' + button).click()
    return result.value.path().read_bytes()


def verify(browser, origin):
    page = browser.new_page(viewport={'width': 390, 'height': 844}, reduced_motion='reduce')
    page.set_default_timeout(30000)
    errors, writes = [], []
    page.on('pageerror', lambda err: errors.append(str(err)))
    page.on('request', lambda req: writes.append(req.url) if req.method not in {'GET', 'HEAD'} else None)
    page.on('dialog', lambda dialog: dialog.accept())
    page.goto(origin + '/world/objects.html')
    expect(page.locator('#count')).to_have_text('74 objects')
    assert page.evaluate('document.documentElement.scrollWidth <= innerWidth')
    page.locator('#run').click()
    expect(page.locator('#result')).to_contain_text('1 tilted', timeout=TRIAL_RESULT_TIMEOUT_MS)
    trial = download(page, 'report')
    record = json.loads(trial)
    assert record['simulationOnly'] and len(record['frames']) == 91
    page.locator('#apply').click()
    saved = json.loads(download(page, 'save'))
    assert saved['objects'][0]['position'] == record['frames'][-1][0]['position']
    page.locator('#undo').click()
    assert json.loads(download(page, 'save')) == record['scene']
    page.locator('#keep').click()
    page.select_option('#scene', 'workshop')
    page.locator('#run').click()
    expect(page.locator('#result')).to_contain_text('Pad contact', timeout=TRIAL_RESULT_TIMEOUT_MS)
    page.locator('#restore').click()
    page.locator('#place').click()
    expect(page.locator('#count')).to_have_text('81 objects')
    scene = json.loads(download(page, 'save'))
    assert scene['objects'][-1]['source'] == saved['objects'][0]['source']
    page.select_option('#scene', 'rgb')
    expect(page.locator('#count')).to_have_text('3 objects')
    before = download(page, 'save')
    page.locator('#envelope').click()
    expect(page.locator('#amber')).to_be_visible()
    assert download(page, 'save') == before
    glb = download(page,'glb')
    doc = json.loads(glb[20:20+int.from_bytes(glb[12:16],'little')])
    assert len(doc['meshes']) == len(doc['nodes']) == 3
    page.locator('#next-photo').click()
    expect(page.locator('#exposure')).to_have_attribute('src', './examples/semantic-room/view-1.jpg')
    page.select_option('#scene', 'desk')
    expect(page.locator('#run')).to_be_disabled()
    page.locator('#solo').click()
    page.locator('#snap').click()
    page.locator('#movable').check()
    page.locator('#run').click()
    expect(page.locator('#playback')).to_be_visible(timeout=TRIAL_RESULT_TIMEOUT_MS)
    assert download(page, 'glb')[:4] == b'glTF'
    page.locator('#import').click()
    page.locator('#file').set_input_files({'name': 'trial.json', 'mimeType': 'application/json', 'buffer': trial})
    page.locator('#load').click()
    expect(page.locator('#status')).to_contain_text('Recomputed', timeout=TRIAL_RESULT_TIMEOUT_MS)
    assert json.loads(download(page, 'report'))['report'] == record['report']
    page.locator('#restore').click()
    page.locator('#import').click()
    page.locator('#file').set_input_files({'name':'broken.json', 'mimeType':'application/json', 'buffer':b'{}'})
    page.locator('#load').click()
    expect(page.locator('#file-status')).to_contain_text('Check')
    page.locator('#close').click()
    expect(page.locator('#count')).to_have_text('74 objects')
    page.close()

    page = browser.new_page(viewport={'width': 1280, 'height': 800})
    page.on('pageerror', lambda err: errors.append(str(err)))
    page.goto(origin + '/world/index.html?nosw=1#showcase-scan')
    expect(page.locator('#showcase-scan')).to_have_attribute('aria-selected', 'true')
    page.locator('#showcase-panel [data-showcase-target="/world/objects.html"]').click()
    # createWorkbench calls adopt() on iframe load, after the editor bundle
    # and resources finish. Navigation has a separate deadline from the
    # 5 s DOM assertions below. A missing load or wrong tool must still fail.
    expect(page.locator('#studio-workbench')).to_have_attribute('data-state', 'ready', timeout=30000)
    expect(page.locator('#studio-workbench-loading')).to_be_hidden()
    studio = page.frame_locator('#studio-workbench-frame')
    expect(studio.locator('html')).to_have_attribute('data-embedded', 'studio')
    expect(studio.locator('nav[data-studio-hidden="site-header"]')).to_have_count(1)
    expect(studio.locator('nav')).to_be_hidden()
    expect(studio.locator('h1')).to_be_visible()
    expect(studio.locator('#import')).to_be_enabled()
    expect(studio.locator('#save')).to_be_visible()
    expect(studio.locator('#count')).to_have_text('74 objects')
    page.locator('#studio-workbench-close').click()
    page.goto(origin + '/world/splat.html')
    page.locator('[data-scan-example=reading]').click()
    expect(page.locator('#viewer-status')).to_contain_text('Reading room ready', timeout=30000)
    with page.expect_popup() as popup:
        page.locator('#open-object-studio').click()
    child = popup.value
    child.on('pageerror', lambda err: errors.append(str(err)))
    expect(child.locator('#incoming')).to_contain_text('Arrange a room', timeout=30000)
    child.locator('#load').click()
    expect(child.locator('#count')).to_have_text('8 objects', timeout=30000)
    assert not errors and not writes, (errors, writes)
    browser.close()


if __name__ == '__main__':
    server = ThreadingHTTPServer(('127.0.0.1', 0), partial(SimpleHTTPRequestHandler, directory=str(PUBLIC)))
    Thread(target=server.serve_forever, daemon=True).start()
    try:
        with sync_playwright() as playwright:
            verify(playwright.chromium.launch(executable_path=os.environ.get('PLAYWRIGHT_CHROMIUM_PATH'),
                args=['--use-angle=swiftshader', '--enable-unsafe-swiftshader']), 'http://127.0.0.1:' + str(server.server_port))
        print('Object Studio browser flow passed')
    finally:
        server.shutdown()
        server.server_close()
