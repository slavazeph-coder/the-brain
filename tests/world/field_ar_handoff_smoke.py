"""Trade edits, local IFC import and stale AR setup rejection in real Chromium.

Build the app first so the pinned web-ifc browser bundle and WASM are available.
"""
from functools import partial
from hashlib import sha256
import json
import os
from threading import Thread

from playwright.sync_api import expect, sync_playwright

from stereo_depth_browser_smoke import PUBLIC, QuietHandler, StaticServer


def download_json(page, selector):
    with page.expect_download() as saved:
        page.locator(selector).click()
    return json.loads(saved.value.path().read_bytes())


def check(context, origin):
    errors, unexpected = [], []
    context.on('page', lambda page: page.on('pageerror', lambda exc: errors.append(str(exc))))

    def local_reads(route):
        request = route.request
        if request.method not in ('GET', 'HEAD') or not request.url.startswith(origin + '/'):
            unexpected.append((request.method, request.url))
            route.abort()
        else:
            route.continue_()

    context.route('**/*', local_reads)
    editor = context.new_page()
    editor.goto(origin + '/world/index.html?nosw=1&open=trade-coordination', wait_until='domcontentloaded')
    send = editor.locator('[data-trade-action="field-ar"]')
    editor.locator('[data-trade-action="example"]').click()
    expect(send).to_be_enabled(timeout=20000)
    editor.locator('[data-trade-field="name"]').fill('North supply duct')
    expect(send).to_be_disabled()
    editor.locator('[data-trade-action="apply"]').click()
    expect(send).to_be_enabled()
    session = download_json(editor, '[data-trade-action="json"]')
    with editor.expect_popup() as popup:
        send.click()
    field = popup.value
    expect(field.locator('#source')).to_have_text(session['model']['name'], timeout=20000)
    expect(field).to_have_url(origin + '/world/field-ar.html')
    expect(field.locator('#pick option[value="duct-1"]')).to_have_text('North supply duct')
    setup = download_json(field, '#save-setup')
    assert setup['modelSha256'] == session['modelSha256']
    field.locator('[data-mode="clash"]').click()
    expect(field.locator('#issues button')).to_have_count(2)
    field.locator('#reroute').click()
    expect(field.locator('#total')).to_have_text('0 open issues')
    assert download_json(editor, '[data-trade-action="json"]')['model'] == session['model']

    # A direct IFC selection must replace the proposal, preserve the source IDs
    # and require new placement evidence. Compare both actual import controls.
    prior = PUBLIC / 'world/fixtures/asbuilt-prior.ifc'
    field.locator('#model-file').set_input_files(prior)
    expect(field.locator('#source')).to_contain_text(prior.name, timeout=20000)
    expect(field.locator('#frame')).to_have_attribute('data-overlay', 'off')
    expect(field.locator('#save')).to_be_disabled()
    editor.locator('[data-trade-file]').set_input_files(prior)
    expect(editor.locator('[data-trade-status]')).to_contain_text('Opened ' + prior.name, timeout=20000)
    imported = download_json(editor, '[data-trade-action="json"]')
    assert imported['model']['source']['sha256'] == sha256(prior.read_bytes()).hexdigest()
    ids = [o['ifcGlobalId'] for o in imported['model']['obstacles']]
    assert len(ids) == 6 and ids == field.locator('#pick option').evaluate_all('nodes => nodes.map(n => n.value)')
    assert download_json(field, '#save-setup')['modelSha256'] == imported['modelSha256']
    field.locator('#setup-file').set_input_files({
        'name': 'previous.json', 'mimeType': 'application/json', 'buffer': json.dumps(setup).encode(),
    })
    expect(field.locator('#alert')).to_contain_text('exact building revision')
    expect(field.locator('#save')).to_be_disabled()
    # Editing the underlying map invalidates the coordinator's copy.
    field.close()
    editor.locator('[data-trade-action="world"]').click()
    expect(editor.locator('[data-trade-status]')).to_contain_text('Opened workspace map')
    expect(send).to_be_enabled()
    editor.locator('#tab-world').click()
    editor.locator('#object-name').fill('Changed in the original workspace')
    editor.locator('#object-name').press('Tab')
    editor.locator('#layer-tab-coordination').click()
    expect(editor.locator('[data-trade-stale]')).to_be_visible()
    expect(send).to_be_disabled()
    assert not errors and not unexpected, (errors, unexpected)


def main():
    with StaticServer(('127.0.0.1', 0), partial(QuietHandler, directory=str(PUBLIC))) as server:
        thread = Thread(target=server.serve_forever, daemon=True)
        thread.start()
        try:
            with sync_playwright() as playwright:
                browser = playwright.chromium.launch(
                    executable_path=os.environ.get('PLAYWRIGHT_CHROMIUM_PATH'),
                    args=['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'],
                )
                try:
                    context = browser.new_context(viewport={'width': 390, 'height': 844},
                                                  service_workers='block', reduced_motion='reduce')
                    check(context, f'http://127.0.0.1:{server.server_port}')
                finally:
                    browser.close()
        finally:
            server.shutdown()
            thread.join()
    print('Trade snapshot, isolated reroute, six IFC elements, stale setup rejection and local reads passed.')


if __name__ == '__main__':
    main()
