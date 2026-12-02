"""Actual local trade review: edits, proposals, source changes, replay and downloads.

Uses the integrated Workspace and its real module worker. No planner response,
model output, exchange file or network result is mocked. One delayed File read
is rejected deliberately to verify that superseded imports cannot change status.
"""
from __future__ import annotations

import argparse
import csv
from functools import partial
import hashlib
import io
import json
import os
from pathlib import Path
import re
from threading import Thread
from xml.etree import ElementTree as ET
import zipfile

from playwright.sync_api import expect, sync_playwright
from stereo_depth_browser_smoke import PUBLIC, QuietHandler, StaticServer


ROOT = Path(__file__).resolve().parents[2]


def no_overflow(page, panel):
    size = panel.evaluate("""el => ({viewport:innerWidth,
      page:document.documentElement.scrollWidth, body:document.body.scrollWidth,
      panel:Math.ceil(el.getBoundingClientRect().width), content:el.scrollWidth})""")
    assert max(size['page'], size['body']) <= size['viewport'] + 1, size
    assert size['content'] <= size['panel'] + 1, size


def download(page, control, target=None):
    with page.expect_download(timeout=15000) as pending:
        control.click()
    saved = pending.value
    assert saved.failure() is None
    data = saved.path().read_bytes()
    if target:
        target.write_bytes(data)
    return data, saved.suggested_filename


def current_session(page, panel, target=None):
    data, name = download(page, panel.locator('[data-trade-action="json"]'), target)
    assert name == 'coordination-review.json'
    value = json.loads(data)
    assert value['schema'] == 'brainsnn.trade-session.v1'
    assert re.fullmatch('[a-f0-9]{64}', value['modelSha256'])
    actual_digest = page.evaluate("""async model => Array.from(new Uint8Array(await crypto.subtle.digest(
      'SHA-256', new TextEncoder().encode(JSON.stringify(model)))), n => n.toString(16).padStart(2, '0')).join('')""", value['model'])
    assert value['modelSha256'] == actual_digest, 'The downloaded model must hash to its declared identity.'
    assert value['report']['sourceSha256'] == value['model']['source']['sha256']
    assert value['codeCompliance'] == 'not-assessed'
    assert value['report']['codeCompliance'] == 'not-assessed'
    assert all(entry['model']['source'] == value['model']['source'] for entry in value['journal'])
    return value


def verify_downloads(page, panel, saved, output, prefix):
    action = lambda key: panel.locator(f'[data-trade-action="{key}"]')
    model_hash, source_hash = saved['modelSha256'], saved['model']['source']['sha256']
    ifc, ifc_name = download(page, action('ifc'), output / f'{prefix}.ifc')
    assert ifc_name == 'trade-coordination.ifc'
    text = ifc.decode()
    assert text.startswith('ISO-10303-21;') and text.rstrip().endswith('END-ISO-10303-21;')
    assert "FILE_SCHEMA(('IFC4'))" in text
    assert source_hash in text and model_hash in text
    assert 'IFCDUCTSEGMENT(' in text and 'IFCPIPESEGMENT(' in text
    assert 'CodeCompliance' in text and 'not-assessed' in text
    exported_guids = set(re.findall(r"=IFC(?:DUCTSEGMENT|PIPESEGMENT|CABLESEGMENT|BUILDINGELEMENTPROXY)\('([0-3][0-9A-Za-z_$]{21})'", text))

    bcf, bcf_name = download(page, action('bcf'), output / f'{prefix}.bcfzip')
    assert bcf_name == 'trade-coordination.bcfzip'
    with zipfile.ZipFile(io.BytesIO(bcf)) as archive:
        assert archive.testzip() is None
        assert ET.fromstring(archive.read('bcf.version')).attrib['VersionId'] == '2.1'
        topics = [name for name in archive.namelist() if name.endswith('/markup.bcf')]
        assert len(topics) == saved['report']['totals']['openIssues']
        assert topics, 'The fixture must exercise actual clash exchange, not an empty ZIP.'
        for name in topics:
            topic = ET.fromstring(archive.read(name))
            assert topic.find('./Header/File/Filename').text == ifc_name, 'BCF must name the actual companion IFC download.'
            assert topic.find('./Topic').attrib['TopicStatus'] == 'Open'
            description = topic.find('./Topic/Description').text
            assert source_hash in description and model_hash in description
            assert 'not assessed' in description
            reference = topic.find('./Viewpoints')
            viewpoint_path = name.rsplit('/', 1)[0] + '/' + reference.find('Viewpoint').text
            viewpoint = ET.fromstring(archive.read(viewpoint_path))
            assert reference.attrib['Guid'] == viewpoint.attrib['Guid']
            selection = {node.attrib['IfcGuid'] for node in viewpoint.findall('./Components/Selection/Component')}
            assert selection and selection <= exported_guids, 'Selected BCF elements must exist in the downloaded IFC.'

    raw_csv, _ = download(page, action('csv'), output / f'{prefix}.csv')
    rows = list(csv.DictReader(io.StringIO(raw_csv.decode())))
    assert len(rows) == 3
    priced = next(row for row in rows if row['route_id'] == 'duct-1')
    assert float(priced['length_m']) == 8 and float(priced['unit_cost_per_m']) == 25
    assert float(priced['total_cost']) == 200 and priced['currency'] == 'CAD'
    assert all(row['source_sha256'] == source_hash and row['model_sha256'] == model_hash for row in rows)
    assert sum(row['pricing_status'] == 'unpriced' for row in rows) == 2
    raw_html, _ = download(page, action('report'), output / f'{prefix}.html')
    html = raw_html.decode()
    assert '<!doctype html>' in html.lower() and 'Content-Security-Policy' in html
    assert '<script' not in html.lower()
    assert source_hash in html and model_hash in html and 'CAD 200.00' in html
    assert 'not assessed' in html.lower()


def smoke(browser, origin, output, width, browser_name):
    prefix = f'trade-coordination-{browser_name}-{width}'
    context = browser.new_context(viewport={'width': width, 'height': 900 if width > 600 else 844},
                                  has_touch=width < 600, reduced_motion='reduce', accept_downloads=True)
    page = context.new_page()
    errors, writes = [], []
    page.on('pageerror', lambda error: errors.append(str(error)))

    def read_only(route):
        if route.request.method not in ('GET', 'HEAD', 'OPTIONS'):
            writes.append(route.request.url)
            route.abort()
        else:
            route.continue_()

    page.route('**/*', read_only)
    page.goto(origin + '/world/index.html?nosw=1&open=trade-coordination', wait_until='domcontentloaded')
    panel = page.locator('#layer-panel-coordination')
    action = lambda key: panel.locator(f'[data-trade-action="{key}"]')
    field = lambda key: panel.locator(f'[data-trade-field="{key}"]')
    status = panel.locator('[data-trade-status]')
    try:
        expect(panel).to_be_visible(timeout=20000)
        expect(page.locator('#layer-tab-coordination')).to_have_attribute('aria-selected', 'true')
        action('example').click()
        expect(status).to_contain_text('Opened authored example')
        expect(panel.locator('[data-trade-binding]')).to_contain_text('3 trade routes')
        expect(panel.locator('[data-trade-binding]')).to_contain_text('AUTHORED EXAMPLE')
        expect(panel.locator('[data-trade-issue]')).to_have_count(2)
        expect(panel.locator('[data-trade-stage] canvas, [data-trade-stage] svg').first).to_be_visible()
        no_overflow(page, panel)
        initial = current_session(page, panel)
        assert initial['report']['totals']['openIssues'] == 2
        assert initial['model']['source']['kind'] == 'authored'
        source_hash = initial['model']['source']['sha256']
        assert source_hash[:12] in panel.locator('[data-trade-binding]').inner_text()

        field('unitCost').fill('25')
        expect(panel.locator('[data-trade-dirty]')).to_be_visible()
        expect(action('json')).to_be_disabled()
        expect(action('propose')).to_be_disabled()
        action('apply').click()
        expect(status).to_contain_text('Route saved')
        expect(panel.locator('[data-trade-stats]')).to_contain_text('200.00 CAD')
        field('jurisdiction').fill('Authored review jurisdiction')
        field('codeEdition').fill('Fixture requirements for designer review')
        field('reviewer').fill('Browser QA reviewer')
        field('notes').fill('Check clearances and system design. This is an authored browser fixture.')
        expect(action('report')).to_be_disabled()
        action('review').click()
        expect(status).to_contain_text('Review notes retained')
        costed = current_session(page, panel, output / f'{prefix}-review.json')
        assert costed['model']['source']['sha256'] == source_hash
        assert costed['report']['totals']['pricedTotal'] == 200
        assert costed['report']['totals']['unpricedRoutes'] == 2
        assert len(costed['journal']) == 3
        verify_downloads(page, panel, costed, output, prefix)
        print(f'{browser_name} {width}px: source identity, entered costs and five exchange downloads verified.', flush=True)

        action('propose').click()
        expect(panel.locator('[data-trade-proposal]')).to_be_visible(timeout=15000)
        expect(status).to_contain_text('Proposal ready')
        assert current_session(page, panel)['model'] == costed['model'], 'Preview must retain the current design until accepted.'
        field('name').fill('Pending name edit')
        expect(panel.locator('[data-trade-proposal]')).to_be_hidden()
        expect(action('accept')).to_be_hidden()
        expect(action('json')).to_be_disabled()
        expect(panel.locator('[data-trade-view-label]')).to_have_text(re.compile(r'^Current design(?: · unapplied form edits)?$'))
        panel.locator('[data-trade-route]').select_option('water-1')
        expect(status).to_contain_text('Apply or discard this route’s edits before choosing another.')
        expect(status).to_have_class(re.compile('error'))
        expect(panel.locator('[data-trade-route]')).to_have_value('duct-1')
        action('discard').click()
        expect(field('name')).to_have_value('Supply duct')
        assert current_session(page, panel)['model'] == costed['model']
        action('propose').click()
        expect(panel.locator('[data-trade-proposal]')).to_be_visible(timeout=15000)
        action('accept').click()
        expect(status).to_contain_text('Proposal accepted')
        expect(panel.locator('[data-trade-issue]')).to_have_count(0)
        expect(action('bcf')).to_be_disabled()
        accepted = current_session(page, panel, output / f'{prefix}-accepted.json')
        assert accepted['report']['totals']['openIssues'] == 0
        before, after = costed['model']['routes'][0], accepted['model']['routes'][0]
        assert after['points'] != before['points']
        assert after['points'][0] == before['points'][0] and after['points'][-1] == before['points'][-1]
        assert accepted['model']['routes'][1:] == costed['model']['routes'][1:]
        assert accepted['model']['obstacles'] == costed['model']['obstacles']
        assert accepted['model']['source'] == costed['model']['source']
        print(f'{browser_name} {width}px: stale preview invalidated; accepted worker proposal resolves both clashes.', flush=True)

        panel.locator('.trade-replay > summary').click()
        replay = panel.locator('[data-trade-replay]')
        replay.focus()
        replay.press('Home')
        expect(replay).to_have_value('0')
        expect(panel.locator('[data-trade-view-label]')).to_contain_text('Recorded step 1')
        assert current_session(page, panel)['model'] == accepted['model'], 'Replay is a view, not a rollback.'
        action('current').click()
        expect(panel.locator('[data-trade-view-label]')).to_have_text('Current design')

        panel.locator('[data-trade-route]').select_option('power-1')
        expect(field('locked')).to_be_checked()
        expect(action('propose')).to_be_disabled()
        assert re.search('unlock|locked', action('propose').get_attribute('title'), re.I)
        panel.locator('[data-trade-route]').select_option('water-1')
        field('trade').select_option('drainage')
        action('apply').click()
        expect(status).to_contain_text('Route saved')
        expect(action('propose')).to_be_disabled()
        assert re.search('drainage|fall', action('propose').get_attribute('title'), re.I)
        before_bad_file = current_session(page, panel)
        previous_source_label = panel.locator('[data-trade-source]').inner_text()
        previous_binding = panel.locator('[data-trade-binding]').inner_text()
        panel.locator('[data-trade-file]').set_input_files({'name': 'bad-review.json', 'mimeType': 'application/json', 'buffer': b'{broken'})
        expect(status).to_have_class(re.compile('error'))
        assert not status.inner_text().startswith('Opened'), 'A failed import must not display a success label.'
        expect(panel.locator('[data-trade-source]')).to_have_text(previous_source_label)
        expect(panel.locator('[data-trade-binding]')).to_have_text(previous_binding)
        assert current_session(page, panel)['model'] == before_bad_file['model'], 'A bad file must leave the open design intact.'

        # A downloaded session returns through the real file picker with its history and identity.
        panel.locator('[data-trade-file]').set_input_files(output / f'{prefix}-review.json')
        expect(status).to_contain_text(f'Opened {prefix}-review.json')
        restored = current_session(page, panel)
        assert restored['model'] == costed['model'] and restored['journal'] == costed['journal']

        scene_file = PUBLIC / 'world/fixtures/asbuilt-current.scene.json'
        panel.locator('[data-trade-file]').set_input_files(scene_file)
        expect(status).to_contain_text('Opened asbuilt-current.scene.json')
        compiled = current_session(page, panel)
        assert compiled['model']['source']['kind'] == 'compiled-scene'
        assert compiled['model']['source']['sha256'] == hashlib.sha256(scene_file.read_bytes()).hexdigest()
        assert compiled['model']['routes'] == [] and len(compiled['journal']) == 1
        expect(panel.locator('[data-trade-editor]')).to_be_hidden()

        # Hold one old file read, replace it through the real example control,
        # then deliver the rejected read after the newer source has loaded.
        page.evaluate("""() => {
          const original = File.prototype.arrayBuffer;
          const descriptor = Object.getOwnPropertyDescriptor(File.prototype, 'arrayBuffer');
          const state = window.__tradeDelayedFileRead = {started: false};
          Object.defineProperty(File.prototype, 'arrayBuffer', {configurable: true, writable: true,
            value: function() {
              if (this.name !== 'obsolete-review.json') return original.call(this);
              state.started = true;
              return new Promise((resolve, reject) => { state.reject = reject; });
            }});
          state.restore = () => descriptor ? Object.defineProperty(File.prototype, 'arrayBuffer', descriptor)
            : delete File.prototype.arrayBuffer;
        }""")
        panel.locator('[data-trade-file]').set_input_files({'name': 'obsolete-review.json', 'mimeType': 'application/json', 'buffer': b'{}'})
        page.wait_for_function('window.__tradeDelayedFileRead?.started === true')
        action('example').click()
        expect(status).to_contain_text('Opened authored example')
        fresh_status = status.inner_text()
        expect(panel.locator('[data-trade-binding]')).to_contain_text('AUTHORED EXAMPLE')
        page.evaluate("""async () => {
          const state = window.__tradeDelayedFileRead;
          state.reject(new Error('Obsolete source file failed after replacement.'));
          // A subsequent task runs after the rejected read and its catch handlers.
          await new Promise(resolve => setTimeout(resolve, 0));
          state.restore();
          delete window.__tradeDelayedFileRead;
        }""")
        expect(status).to_have_text(fresh_status)
        expect(status).not_to_have_class(re.compile('error'))
        assert current_session(page, panel)['model'] == initial['model'], 'An obsolete file error must retain the newer source model.'

        # Import the live workspace snapshot, then edit that map through its actual controls.
        action('world').click()
        expect(status).to_contain_text('Opened workspace map')
        workspace_source = current_session(page, panel)['model']['source']['sha256']
        page.locator('#tab-world').click()
        name = page.locator('#object-name')
        name.fill(f'Changed source object at {width}px')
        name.press('Tab')
        page.locator('#layer-tab-coordination').click()
        expect(panel).to_be_visible()
        expect(panel.locator('[data-trade-stale]')).to_be_visible()
        expect(action('json')).to_be_disabled()
        expect(action('check')).to_be_disabled()
        action('world').click()
        expect(panel.locator('[data-trade-stale]')).to_be_hidden()
        expect(action('json')).to_be_enabled()
        assert current_session(page, panel)['model']['source']['sha256'] != workspace_source

        # Keep the useful authored scene for visual review after completing the source lifecycle checks.
        action('example').click()
        expect(status).to_contain_text('Opened authored example')
        expect(panel.locator('[data-trade-issue]')).to_have_count(2)
        expect(panel.locator('[data-trade-stage] canvas, [data-trade-stage] svg').first).to_be_visible()
        no_overflow(page, panel)
        assert not errors, errors
        assert not writes, writes
        panel.screenshot(path=str(output / f'{prefix}.png'))
        print(f'{browser_name} {width}px: source-bound review, costs, five downloads, real worker proposal, replay and stale-source guard passed.', flush=True)
    except Exception:
        page.screenshot(path=str(output / f'{prefix}-failure.png'), full_page=True)
        print(json.dumps({'browser': browser_name, 'width': width, 'errors': errors, 'writes': writes,
                          'status': status.all_text_contents(), 'url': page.url}), flush=True)
        raise
    finally:
        context.close()


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--output', type=Path, default=ROOT / 'output/playwright/world')
    args = parser.parse_args()
    args.output.mkdir(parents=True, exist_ok=True)
    server = StaticServer(('127.0.0.1', 0), partial(QuietHandler, directory=str(PUBLIC)))
    Thread(target=server.serve_forever, daemon=True).start()
    try:
        with sync_playwright() as pw:
            browser_names = [name.strip() for name in os.environ.get('WORLD_BROWSERS', 'chromium').split(',') if name.strip()]
            assert browser_names and all(name in ('chromium', 'webkit') for name in browser_names), 'WORLD_BROWSERS accepts chromium,webkit.'
            for browser_name in browser_names:
                launch = dict(headless=True)
                if browser_name == 'chromium':
                    launch['args'] = ['--no-sandbox', '--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader']
                    executable = os.environ.get('BROWSER_EXECUTABLE') or os.environ.get('PLAYWRIGHT_CHROMIUM_PATH')
                    if executable:
                        launch['executable_path'] = executable
                browser = getattr(pw, browser_name).launch(**launch)
                try:
                    for width in [1360, 390]:
                        smoke(browser, f'http://127.0.0.1:{server.server_port}', args.output, width, browser_name)
                finally:
                    browser.close()
    finally:
        server.shutdown()
        server.server_close()


if __name__ == '__main__':
    main()
