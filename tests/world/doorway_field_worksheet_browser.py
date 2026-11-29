"""Check that a worker-prepared doorway worksheet uses its exact, locked field readings."""
import argparse
from contextlib import contextmanager
from functools import partial
from http.server import ThreadingHTTPServer
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
from tempfile import TemporaryDirectory
from threading import Thread

from playwright.sync_api import expect, sync_playwright

from doorway_field_browser_smoke import smoke as prepare_field_record, videos
from qualification_browser_smoke import PUBLIC, StaticFiles


@contextmanager
def serve(root):
    with ThreadingHTTPServer(('127.0.0.1', 0), partial(StaticFiles, directory=root)) as server:
        thread = Thread(target=server.serve_forever, daemon=True)
        thread.start()
        try:
            yield f'http://127.0.0.1:{server.server_port}'
        finally:
            server.shutdown()
            thread.join()


def check(page, url, folder, take, out):
    record = json.loads((folder / 'field-record.json').read_bytes())
    capture = json.loads((folder / 'capture.json').read_bytes())
    page.goto(f'{url}/{take}/challenge/control/annotate.html')
    expect(page.locator('#status')).to_contain_text('Capture loaded.')
    blocks = page.locator('#spanRows .span')
    expect(blocks).to_have_count(4)
    assert blocks.locator('h3').all_text_contents() == [r['label'] for r in record['readings']]
    assert blocks.locator('small').all_text_contents() == ['Scale calibration'] + ['Held-out reading'] * 3
    assert blocks.locator('input, button').count() == 0
    assert blocks.locator('select:enabled').count() == 8
    expect(page.locator('#worksheetRules')).to_contain_text('3 cm')
    expect(page.locator('#referenceBasis')).to_be_disabled()
    expect(page.locator('#addSpan')).to_be_hidden()
    page.locator('#newLandmark').fill('jamb_test')
    page.locator('#addLandmark').click()
    canvas = page.locator('#frameCanvas')
    for index, prepared in enumerate(capture['frames'][:2]):
        if index:
            page.locator('#next').click()
        expect(page.locator('#frameInfo')).to_contain_text(prepared['image'] + ' · ')
        canvas.click(position={'x': 50, 'y': 50})
        expect(page.locator('#status')).to_contain_text('jamb_test recorded in ' + prepared['image'])
    assert page.locator('#observationRows tr').count() == 2
    page.locator('#removeLandmark').click()

    data = {'schema': 'brainsnn.comparison-annotations.v1', 'captureSha256': capture['captureSha256'],
            'referenceBasis': 'physical-readings', 'landmarks': [], 'spans': []}
    for i, reading in enumerate(record['readings']):
        endpoints = []
        for j in range(2):
            name = f'fixture_{i}_{j}'
            endpoints.append(name)
            data['landmarks'].append({'id': name, 'observations': [
                {'image': item['image'], 'xy': [10 + i * 3, 10 + j]}
                for item in capture['frames'][:2]]})
        data['spans'].append({**reading, 'landmarks': endpoints})

    def restore(value):
        page.locator('#importFile').set_input_files({'name': 'marks.json', 'mimeType': 'application/json',
                                                    'buffer': json.dumps(value).encode()})
    restore(data)
    expect(page.locator('#status')).to_contain_text('Worksheet restored')
    with page.expect_download() as event:
        page.locator('#download').click()
    event.value.save_as(out)
    assert json.loads(out.read_bytes()) == data
    data['spans'][1]['distanceMeters'] += .008
    restore(data)
    expect(page.locator('#status')).to_contain_text('A reading differs from the field record.')


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--cases', type=Path, help='Optional prepared two-take directory carrying a real or authored field record')
    args = parser.parse_args()
    with TemporaryDirectory() as tmp, sync_playwright() as p:
        root = Path(tmp)
        executable = os.environ.get('PLAYWRIGHT_CHROMIUM_PATH')
        if not executable and not Path(p.chromium.executable_path).is_file():
            executable = shutil.which('chromium')
        browser = p.chromium.launch(executable_path=executable, args=['--no-sandbox'])
        try:
            page = browser.new_page(viewport={'width': 390, 'height': 844}, has_touch=True, accept_downloads=True)
            cases = args.cases
            if cases is None:
                paths = videos(root)
                record = root / 'doorway-field-record.json'
                with serve(PUBLIC) as url:
                    prepare_field_record(page, url, paths, record)
                cases = root / 'cases'
                subprocess.run([sys.executable, '-m', 'robotics.world_worker.doorway_trial', 'prepare',
                                '--forward', paths[0], '--reverse', paths[1], '--field-record', record,
                                '--out', cases], cwd=PUBLIC.parents[1], check=True)
            with serve(cases) as url:
                for take in ('forward', 'reverse'):
                    check(page, url, cases / take / 'challenge/control', take, root / (take + '-marked.json'))
                sidecar = (cases / 'forward/challenge/control/field-record.json').read_bytes()
                for response, message in [({'status': 404, 'body': ''}, 'is missing'),
                                          ({'status': 200, 'body': sidecar + b' '}, 'has changed')]:
                    page.route('**/field-record.json', lambda route: route.fulfill(**response))
                    page.goto(url + '/forward/challenge/control/annotate.html')
                    expect(page.locator('#status')).to_contain_text(message)
                    expect(page.locator('#download')).to_be_disabled()
                    expect(page.locator('#addLandmark')).to_be_disabled()
                    page.unroute('**/field-record.json')
                frame = json.loads((cases / 'forward/challenge/control/capture.json').read_bytes())['frames'][0]
                page.route('**/frames/' + frame['image'], lambda route: route.fulfill(
                    status=200, content_type='image/jpeg', body=b'x' * frame['bytes']))
                page.goto(url + '/forward/challenge/control/annotate.html')
                expect(page.locator('#status')).to_contain_text('Raster SHA-256 does not match')
                expect(page.locator('#download')).to_be_disabled()
                expect(page.locator('#importFile')).to_be_disabled()
        finally:
            browser.close()
    print('Passed both worker worksheets, locked metadata, round-trip download, wrong reading, missing and altered field records.')


if __name__ == '__main__':
    main()
