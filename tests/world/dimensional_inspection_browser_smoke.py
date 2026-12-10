"""Real Survey UI -> native inspection -> source-bound review, desktop and phone.

All geometry is explicitly authored software evidence. This is not field qualification.
"""
from __future__ import annotations

from functools import partial
import hashlib
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
import io
import json
import os
from pathlib import Path
import re
import subprocess
import sys
import tempfile
from threading import Thread
import zipfile

from playwright.sync_api import sync_playwright, expect

ROOT = Path(__file__).resolve().parents[2]
PUBLIC = ROOT / 'brainsnn-r3f-app/public'
ARTIFACTS = ROOT / 'output/playwright/world/dimensional-inspection'
NATIVE = ROOT / 'robotics/world_worker/dimensional_inspection.py'


class QuietHandler(SimpleHTTPRequestHandler):
    def log_message(self, *_args):
        pass


def native(*args):
    run = subprocess.run([sys.executable, str(NATIVE), *map(str, args)],
                         check=True, capture_output=True, text=True)
    return json.loads(run.stdout)


def download_json(page, selector):
    with page.expect_download() as event:
        page.locator(selector).click()
    return json.loads(event.value.path().read_bytes())


def run_case(page, url, directory, engine, width):
    errors = []
    page.on('pageerror', lambda error: errors.append(str(error)))
    page.goto(url)
    expect(page.locator('[data-report-file]')).to_be_disabled()
    page.locator('#survey-inspection-example').click()
    expect(page.locator('[data-result-heading]')).to_have_text('Native inspection: fail', timeout=20000)
    expect(page.locator('[data-result-basis]')).to_contain_text('Authored regression fixture')
    expect(page.locator('[data-result-summary]')).to_contain_text('6 / 6 accepted')
    expect(page.locator('[data-result-summary]')).to_contain_text('2 pass · 1 fail · 1 indeterminate')
    expect(page.locator('[data-result-summary]')).to_contain_text('False / false')
    expect(page.locator('[data-feature-results] article')).to_have_count(6)
    expect(page.locator('[data-dimension-results] article')).to_have_count(4)
    angle = page.locator('[data-dimension-results] article').filter(has_text='axis-alignment')
    expect(angle).to_contain_text('2 °')
    expect(angle).to_contain_text('0.05 °')
    expect(page.locator('#survey-inspection-download')).to_be_visible()

    with page.expect_download() as event:
        page.locator('#survey-inspection-download').click()
    payload = event.value.path().read_bytes()
    with zipfile.ZipFile(io.BytesIO(payload)) as bundle:
        assert set(bundle.namelist()) == {'cloud.json', 'reference.json', 'manifest.json', 'report.json', 'README.txt'}
        manifest = json.loads(bundle.read('manifest.json'))
        report = json.loads(bundle.read('report.json'))
        assert manifest['source']['sha256'] == hashlib.sha256(bundle.read('cloud.json')).hexdigest()
        assert manifest['reference']['sha256'] == hashlib.sha256(bundle.read('reference.json')).hexdigest()
        assert report['source']['path'] == 'cloud.json'
        assert 'manifestBaseDirectory' not in report
        # Explicit fixed members, never extract an untrusted archive by pathname.
        for name in ('cloud.json', 'reference.json', 'manifest.json', 'report.json'):
            (directory / name).write_bytes(bundle.read(name))

    page.locator('[data-reviewer]').fill('Browser qualification operator')
    page.locator('[data-review-note]').fill('Authored geometry only; physical accuracy remains unverified.')
    review = download_json(page, '[data-export-review]')
    assert review['status'] == 'draft-review'
    assert review['reportSha256'] == report['reportSha256']
    assert review['report']['reportSha256'] == report['reportSha256']
    assert review['physicalValidated'] is False and review['certified'] is False
    assert review['reviewer'] == 'Browser qualification operator'
    advisory = download_json(page, '[data-export-advisory]')
    assert advisory['dimensionCounts'] == {'pass': 2, 'fail': 1, 'indeterminate': 1}
    assert advisory['physicalCommandsAllowed'] is False and advisory['advisoryOnly'] is True
    assert not any(key in advisory for key in ('points', 'images', 'features', 'commands', 'tools'))
    survey_review = download_json(page, '#survey-json')
    assert survey_review['dimensionalInspection']['reportSha256'] == report['reportSha256']

    page.locator('[data-feature-id]').fill('unsaved-region')
    page.locator('[data-export-manifest]').click()
    expect(page.locator('[data-inspection-status]')).to_contain_text('Save or clear the edited region draft')
    page.locator('[data-clear-feature-draft]').click()
    expect(page.locator('[data-feature-list] li')).to_have_count(6)

    # A job exported by the actual form is executed by the actual Python CLI.
    job = download_json(page, '[data-export-manifest]')
    assert len(job['features']) == 6 and len(job['measurements']) == 4
    assert job['reference']['path'] == manifest['reference']['path']
    expect(page.locator('[data-inspection-result]')).to_be_hidden()
    job_path = directory / 'browser-job.json'
    job_path.write_text(json.dumps(job), encoding='utf-8')
    fresh = directory / 'fresh-report.json'
    assert native('--manifest', job_path, '--out', fresh)['overallStatus'] == 'fail'
    replay = directory / 'fresh-replay.json'
    assert native('--replay', fresh, '--out', replay)['reproduced'] is True
    fresh_report = json.loads(fresh.read_text())
    page.locator('[data-report-file]').set_input_files(str(fresh))
    expect(page.locator('[data-inspection-status]')).to_contain_text('Native report imported: fail')
    expect(page.locator('[data-result-heading]')).to_have_text('Native inspection: fail')

    # Repeat-scan diagnostics require an explicit common-frame confirmation.
    second_cloud = json.loads((directory / 'cloud.json').read_text())
    second_cloud['source'] = 'Second authored acquisition identity; same exact geometry'
    second_bytes = (json.dumps(second_cloud) + '\n').encode()
    (directory / 'second-cloud.json').write_bytes(second_bytes)
    second_job = json.loads(json.dumps(job))
    second_job['source'].update(path='second-cloud.json', sha256=hashlib.sha256(second_bytes).hexdigest())
    second_path = directory / 'second-job.json'
    second_path.write_text(json.dumps(second_job))
    second_report = directory / 'second-report.json'
    native('--manifest', second_path, '--out', second_report)
    page.locator('[data-repeat-details] summary').click()
    page.locator('[data-baseline-file]').set_input_files(str(second_report))
    expect(page.locator('[data-repeat-status]')).to_contain_text('Confirm the common physical frame')
    expect(page.locator('[data-repeat-results] article')).to_have_count(0)
    page.locator('[data-common-frame]').check()
    expect(page.locator('[data-repeat-results] article')).to_have_count(4)
    expect(page.locator('[data-repeat-status]')).to_contain_text('different source files')

    page.locator('[data-result-heading]').scroll_into_view_if_needed()
    page.screenshot(path=str(ARTIFACTS / f'{engine}-{width}-results.png'))
    assert page.evaluate('document.documentElement.scrollWidth <= innerWidth + 1'), 'Horizontal overflow'

    # Editing a frozen setting invalidates the active receipt before it can export.
    page.locator('[data-reference-revision]').fill('changed-reference')
    expect(page.locator('[data-inspection-result]')).to_be_hidden()
    expect(page.locator('[data-inspection-status]')).to_contain_text('Settings changed')
    assert download_json(page, '#survey-json')['dimensionalInspection'] is None
    page.locator('[data-report-file]').set_input_files(str(fresh))
    expect(page.locator('[data-inspection-status]')).to_contain_text('Native report imported')
    expect(page.locator('[data-reference-revision]')).to_have_value(job['reference']['revision'])

    altered = json.loads(fresh.read_text())
    altered['measurements'][0]['measured'] += .01
    tampered = directory / 'tampered-report.json'
    tampered.write_text(json.dumps(altered))
    page.locator('[data-report-file]').set_input_files(str(tampered))
    expect(page.locator('[data-inspection-status]')).to_contain_text(re.compile('digest|hash|fingerprint', re.I))
    expect(page.locator('[data-inspection-result]')).to_be_hidden()

    # Same preview points in different original bytes must not inherit a report.
    page.locator('#survey-file').set_input_files(str(directory / 'second-cloud.json'))
    expect(page.locator('#survey-review')).to_be_hidden()
    expect(page.locator('#survey-inspection-download')).to_be_hidden()
    page.locator('#survey-open').click()
    expect(page.locator('#survey-status')).to_have_text('Cloud ready for survey review.')
    page.locator('[data-report-file]').set_input_files(str(fresh))
    expect(page.locator('[data-inspection-status]')).to_contain_text(re.compile('source', re.I))
    expect(page.locator('[data-inspection-result]')).to_be_hidden()
    expect(page.locator('[data-feature-list] li')).to_have_count(0)
    assert not errors, errors
    return {'engine': engine, 'width': width, 'status': 'passed',
            'nativeReportSha256': fresh_report['reportSha256'],
            'sourceSha256': fresh_report['source']['sha256'],
            'evidenceBasis': 'authored-regression-fixture', 'physicalValidated': False,
            'checks': ['example ZIP identity', 'native form job execution', 'native replay',
                       'report import', 'repeat frame confirmation', 'draft review export',
                       'aggregate advisory', 'setting invalidation', 'tamper rejection',
                       'original-source mismatch', 'phone layout']}


def main():
    ARTIFACTS.mkdir(parents=True, exist_ok=True)
    server = ThreadingHTTPServer(('127.0.0.1', 0), partial(QuietHandler, directory=str(PUBLIC)))
    Thread(target=server.serve_forever, daemon=True).start()
    results = []
    try:
        with tempfile.TemporaryDirectory(prefix='dimensional-browser-') as temp, sync_playwright() as p:
            for engine in os.environ.get('WORLD_BROWSERS', 'chromium,webkit').split(','):
                engine = engine.strip()
                launch = {}
                if engine == 'chromium' and os.environ.get('PLAYWRIGHT_CHROMIUM_PATH'):
                    launch['executable_path'] = os.environ['PLAYWRIGHT_CHROMIUM_PATH']
                with getattr(p, engine).launch(**launch) as browser:
                    for width in (1360, 390):
                        directory = Path(temp) / f'{engine}-{width}'
                        directory.mkdir()
                        with browser.new_context(viewport={'width': width, 'height': 900},
                                                 has_touch=width == 390, accept_downloads=True,
                                                 service_workers='block') as context:
                            results.append(run_case(context.new_page(),
                                f'http://127.0.0.1:{server.server_port}/world/survey-review.html?nosw=1',
                                directory, engine, width))
                            print(f'PASS dimensional inspection {engine} {width}px', flush=True)
    finally:
        server.shutdown()
        server.server_close()
        (ARTIFACTS / 'qualification.json').write_text(json.dumps({
            'schema': 'brainsnn.dimensional-inspection-browser-qualification.v1',
            'results': results, 'physicalValidated': False, 'officialArenaEvaluation': False,
            'scope': 'Authored software workflow, not captured scanner or multi-camera footage.'}, indent=2) + '\n')


if __name__ == '__main__':
    main()
