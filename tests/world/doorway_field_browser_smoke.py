"""Exercise the local field handoff in a phone-sized Chromium viewport using generated videos."""
import argparse
from functools import partial
import hashlib
from http.server import ThreadingHTTPServer
import json
import os
from pathlib import Path
import shutil
import subprocess
from tempfile import TemporaryDirectory
from threading import Thread

from playwright.sync_api import expect, sync_playwright
from qualification_browser_smoke import PUBLIC, StaticFiles


def videos(root):
    paths = [root / 'walk-in.mp4', root / 'walk-out.mov']
    for path, pattern in zip(paths, ('testsrc2', 'smptebars')):
        subprocess.run(['ffmpeg', '-v', 'error', '-f', 'lavfi', '-i', f'{pattern}=size=320x256:rate=24',
                        '-frames:v', '40', '-c:v', 'mpeg4', '-threads', '1', str(path)], check=True)
    # A valid, ignorable ISO-BMFF free box crosses the existing 4 MiB hashing chunk boundary.
    payload = 4 * 1024 * 1024 + 29
    with paths[0].open('ab') as output:
        output.write((payload + 8).to_bytes(4, 'big') + b'free' + bytes(payload))
    return paths


def smoke(page, url, sources, output, offline=None):
    if offline is not None:
        page.context.set_offline(True)
        page.goto(offline.resolve().as_uri())
        intake = page.main_frame
        intake.locator('#prepare:enabled').wait_for()
    else:
        page.goto(url + '/world/?open=check-a-doorway-across-two-walks')
        viewer = page.frame_locator('iframe[src="/world/doorway-field.html"]')
        viewer.locator('#prepare:enabled').wait_for()
        expect(page.locator('#studio-workbench')).to_have_attribute('data-state', 'ready')
        intake = page.frame(url=url + '/world/doorway-field.html')
    assert intake is not None and intake.evaluate('document.documentElement.scrollWidth === innerWidth')
    traffic = []
    page.on('request', lambda request: traffic.append(request.url) if request.frame == intake else None)
    def field(name):
        return intake.locator(f'[name="{name}"]')
    def write(name, value):
        field(name).fill(value)
    def submit():
        intake.locator('#prepare').tap()
    result, status = intake.locator('#result'), intake.locator('#status')
    intake.locator('#prepare').press('Enter')
    expect(status).to_contain_text('Walk in')
    expect(result).to_be_hidden()
    assert field('forward').evaluate('input => input.validity.valueMissing')
    assert intake.locator('#download').get_attribute('href') is None
    field('forward').set_input_files(sources[0])
    field('reverse').set_input_files(sources[0])
    field('independent').check()
    field('method').select_option('tape')
    write('instrument', 'Authored test instrument')
    write('measuredOn', '2026-11-26')
    identifiers = ['calibration', 'check_1', 'check_2', 'check_3']
    for name, distance in zip(identifiers, ['2.234', '.914', '2.035', '1.4']):
        write(name + '-label', 'Fixture endpoints ' + name)
        write(name + '-distance', distance)
        write(name + '-uncertainty', '3')
    field('withheld').check()
    submit()
    expect(status).to_contain_text('same bytes')
    assert result.is_hidden()
    field('reverse').set_input_files(sources[1])
    write('check_1-distance', '0')
    submit()
    assert result.is_hidden() and not field('check_1-distance').evaluate('e => e.checkValidity()')
    write('check_1-distance', '.914')
    field('check_2-date').locator('xpath=ancestor::details/summary').click()
    write('check_2-date', '2026-11-27')
    field('check_2-method').select_option('laser')
    write('check_2-instrument', 'Fixture laser')
    submit()
    expect(result).to_be_visible()
    link = intake.get_by_role('link', name='Download field record')

    def save():
        with page.expect_download() as event:
            link.click()
        item = event.value
        assert item.suggested_filename == 'doorway-field-record.json'
        item.save_as(output)
        return json.loads(output.read_text())

    record = save()
    assert record['schema'] == 'brainsnn.doorway-field-record.v1'
    assert 'robot' not in record and record['independentTakesDeclared'] and record['withheldReadingsDeclared']
    assert [(r['id'], r['role']) for r in record['readings']] == [
        (name, 'calibration' if i == 0 else 'held-out') for i, name in enumerate(identifiers)]
    assert record['readings'][1]['distanceMeters'] == .914
    assert all(r['uncertaintyMeters'] == .003 for r in record['readings'])
    assert record['readings'][2]['method'] == 'laser' and record['readings'][2]['measuredOn'] == '2026-11-27'
    for key, src in zip(('forward', 'reverse'), sources):
        assert record['takes'][key] == {'name': src.name, 'bytes': src.stat().st_size,
                                       'sha256': hashlib.sha256(src.read_bytes()).hexdigest()}

    field('includeRobot').check()
    assert result.is_hidden() and link.count() == 0
    for key, value in {'robotId': 'fixture-cart', 'radiusM': '.25', 'heightM': '1.25', 'marginM': '.05'}.items():
        write(key, value)
    submit()
    expect(result).to_be_visible()
    with_robot = save()
    assert with_robot.pop('robot') == {'id': 'fixture-cart', 'radiusM': .25, 'heightM': 1.25, 'marginM': .05}
    assert with_robot == record
    field('reverse').set_input_files([])
    assert result.is_hidden()
    submit()
    assert result.is_hidden() and not field('reverse').evaluate('e => e.checkValidity()')
    field('reverse').set_input_files({'name': 'wrong.txt', 'mimeType': 'text/plain', 'buffer': b'x'})
    submit()
    expect(status).to_contain_text('MOV or MP4')
    assert result.is_hidden()
    assert not traffic, traffic


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--save-test-fixture', type=Path, help='New directory for the authored videos and downloaded record')
    parser.add_argument('--offline-html', type=Path, help='Also exercise the packaged local HTML with networking offline')
    args = parser.parse_args()
    with TemporaryDirectory() as tmp, ThreadingHTTPServer(('127.0.0.1', 0), partial(StaticFiles, directory=PUBLIC)) as server:
        root = Path(tmp)
        if args.save_test_fixture:
            root = args.save_test_fixture
            root.mkdir(parents=True, exist_ok=False)
        paths = videos(root)
        thread = Thread(target=server.serve_forever, daemon=True)
        thread.start()
        try:
            with sync_playwright() as p:
                binary = os.environ.get('PLAYWRIGHT_CHROMIUM_PATH')
                if not binary and not Path(p.chromium.executable_path).is_file():
                    binary = shutil.which('chromium')
                browser = p.chromium.launch(executable_path=binary, args=['--no-sandbox'])
                try:
                    page = browser.new_page(viewport={'width': 390, 'height': 844}, is_mobile=True,
                                            has_touch=True, accept_downloads=True)
                    url = f'http://127.0.0.1:{server.server_port}'
                    output = root / 'doorway-field-record.json'
                    smoke(page, url, paths, output)
                    if args.offline_html:
                        smoke(page, url, paths, output, args.offline_html)
                        print('Passed standalone file:// field intake and download with browser networking disabled.')
                finally:
                    browser.close()
        finally:
            server.shutdown()
            thread.join()
    print('Passed mobile-size Chromium field intake, source hashes, distinct-take checks, readings and optional robot.')


if __name__ == '__main__':
    main()
