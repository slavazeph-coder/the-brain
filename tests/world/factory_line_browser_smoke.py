"""Exercise the factory project handoff from a real World Builder workbench."""
from functools import partial
import hashlib
import json
import os
from pathlib import Path
from tempfile import TemporaryDirectory
from threading import Thread

from playwright.sync_api import expect, sync_playwright

from stereo_depth_browser_smoke import PUBLIC, QuietHandler, StaticServer
from workbench_browser_navigation import wait_for_workbench_document


TARGET = '/world/factory-line.html'


def download(page, control, directory, *, keyboard=False):
    with page.expect_download() as event:
        if keyboard:
            control.press('Enter')
        else:
            control.click()
    path = directory / event.value.suggested_filename
    event.value.save_as(path)
    return path.read_bytes()


def smoke(page, origin, directory):
    errors, writes = [], []
    page.on('pageerror', lambda exc: errors.append(str(exc)))
    page.on('request', lambda req: writes.append(req.url) if req.method not in ('GET', 'HEAD') else None)
    page.goto(f'{origin}/world/?open=factory-line', wait_until='domcontentloaded')
    wait_for_workbench_document(page, TARGET)
    frame = page.frame_locator(f'iframe[src="{TARGET}"]')
    expect(frame.get_by_role('heading', name='Factory line handoff')).to_be_visible()
    original = page.evaluate('JSON.stringify(window.brainsnnWorkspace.exportFactoryMap())')
    frame.get_by_role('button', name='Use current Workspace map').click()
    expect(frame.locator('#map-status')).to_have_text('Layout and source receipt ready.')
    expect(frame.locator('#map-name')).to_contain_text('authored map')
    native_bytes = download(page, frame.get_by_role('button', name='Download layout (.oip)'), directory)
    receipt = json.loads(download(page, frame.get_by_role('button', name='Download receipt'), directory))
    native = json.loads(native_bytes)
    assert native['version'] == 7 and native['scene']['version'] == 4 and native['scene']['units'] == 'metric'
    assert receipt['sourceMapSha256'] == hashlib.sha256(original.encode()).hexdigest()
    assert receipt['projectSha256'] == hashlib.sha256(native_bytes).hexdigest()
    assert receipt['physicalOperationValidated'] is False
    unknown, = [item for item in receipt['objectMapping'] if item['kind'] == 'unknown']
    assert unknown['simulatedCollider'] is False
    parts = {part['id']: part for part in native['scene']['parts']}
    assert parts[unknown['partIds'][0]]['params']['solid'] is False
    assert 'stProgram' not in native

    sample = json.loads(download(page, frame.get_by_role('button', name='Download example (.oip)'), directory))
    assert sample['scene']['version'] == 4 and 'plcs' not in sample['scene']
    assert any(check.get('probe', {}).get('passed') for check in sample['tests'][0]['checks'])
    assert [row['value'] for row in sample['tests'][1]['inputs']] == [True, False]
    assert page.evaluate('JSON.stringify(window.brainsnnWorkspace.exportFactoryMap())') == original

    # The file path binds original bytes, and an unreviewed replacement clears the old export.
    original_data = json.loads(original)
    failed = {**original_data, 'provenance': 'observed', 'scaleReviewed': False}
    field = frame.locator('#world-file')
    field.set_input_files({'name': 'unreviewed.json', 'mimeType': 'application/json', 'buffer': json.dumps(failed).encode()})
    expect(frame.locator('#map-status')).to_contain_text('independently measured scale')
    expect(frame.locator('#map-downloads')).to_be_hidden()
    observed = {**original_data, 'name': 'Imported workspace', 'provenance': 'observed'}
    raw = json.dumps(observed, indent=2).encode()
    field.set_input_files({'name': 'reviewed.json', 'mimeType': 'application/json', 'buffer': raw})
    expect(frame.locator('#map-name')).to_have_text('Imported workspace · reviewed map')
    imported = json.loads(download(page, frame.get_by_role('button', name='Download receipt'), directory, keyboard=True))
    assert imported['sourceMapSha256'] == hashlib.sha256(raw).hexdigest()
    assert not errors, errors
    assert not writes, writes


def main():
    web_root = Path(os.environ.get('WORLD_WEB_ROOT', PUBLIC))
    with StaticServer(('127.0.0.1', 0), partial(QuietHandler, directory=web_root)) as http:
        thread = Thread(target=http.serve_forever, daemon=True)
        thread.start()
        try:
            origin = f'http://127.0.0.1:{http.server_port}'
            with sync_playwright() as playwright, TemporaryDirectory(prefix='world-factory-') as output:
                for engine in os.environ.get('WORLD_BROWSERS', 'chromium').split(','):
                    options = {}
                    if engine == 'chromium':
                        options['args'] = ['--enable-unsafe-swiftshader', '--use-gl=angle', '--use-angle=swiftshader']
                        if binary := os.environ.get('PLAYWRIGHT_CHROMIUM_PATH'):
                            options['executable_path'] = binary
                    browser = getattr(playwright, engine).launch(**options)
                    try:
                        for width in (1280, 390):
                            page = browser.new_page(viewport={'width': width, 'height': 844}, has_touch=width == 390,
                                                    accept_downloads=True, reduced_motion='reduce')
                            try:
                                smoke(page, origin, Path(output))
                                print(f'PASS {engine} {width}px: active and imported map, receipt, authored conveyor cell')
                            finally:
                                page.close()
                    finally:
                        browser.close()
        finally:
            http.shutdown()
            thread.join()


if __name__ == '__main__':
    main()
