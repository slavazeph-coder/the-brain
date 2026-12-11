"""Open an actually executed DA3 reconstruction in the production capture UI.

The packaged evidence was produced by the pinned Small model. This browser test
replays those files; it does not run a model, capture a site, or verify accuracy.
The separate native workflow requires fresh CPU inference and real worker jobs.
"""
from __future__ import annotations

from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
import json
import os
from pathlib import Path
import tempfile
from threading import Thread

from playwright.sync_api import sync_playwright, expect

ROOT = Path(__file__).resolve().parents[2]
PUBLIC = ROOT / 'brainsnn-r3f-app/public'
EXAMPLE = PUBLIC / 'world/examples/depth-anything3'
OUTPUT = ROOT / 'output/playwright/world/depth-anything3'


class QuietHandler(SimpleHTTPRequestHandler):
    def log_message(self, *_args):
        pass


def check_delayed_example_keeps_newer_scene(page):
    """Delay delivery of real example bytes; never fabricate model evidence."""
    page.evaluate('''() => {
        const original = window.fetch;
        let release;
        const gate = new Promise(resolve => { release = resolve; });
        const state = window.__da3DelayedExample = {ready:0, delivered:0, opened:0};
        const observe = event => {
            if (event.detail?.type === 'da3_recorded_example_opened') state.opened++;
        };
        document.addEventListener('world:event', observe);
        state.release = release;
        state.restore = () => {
            window.fetch = original;
            document.removeEventListener('world:event', observe);
        };
        window.fetch = async (input, init) => {
            const url = new URL(input instanceof Request ? input.url : input, location.href);
            const response = await original(input, init);
            if (url.origin !== location.origin ||
                !/^\\/world\\/examples\\/depth-anything3\\/reconstruction\\.(ply|json)$/.test(url.pathname)) return response;
            const bytes = await response.arrayBuffer();
            state.ready++;
            await gate;
            state.delivered++;
            return new Response(bytes, {status:response.status, headers:response.headers});
        };
    }''')
    try:
        options = page.locator('details.processing-options')
        if not options.evaluate('(element) => element.open'):
            options.locator('summary').click()
        page.locator('[data-action=da3-example]').click()
        page.wait_for_function('window.__da3DelayedExample.ready === 2')
        # Both public controls change sandbox intent without changing the map
        # tab. A viewRevision-only guard used to miss this exact transition.
        scene_selector = page.locator('#sandbox-scene')
        if scene_selector.is_visible():
            scene_selector.select_option('street')
        else:
            # Phones hide the desktop selector; use the visible World picker
            # with ordinary clicks, just as a person changing scenes would.
            world_picker = page.locator('#robot-setup .setup-worlds')
            if not world_picker.evaluate('(element) => element.open'):
                page.locator('#setup-worlds-label').click()
            world_picker.locator('[data-world="street"]').click()
        expect(page.locator('#workspace')).to_have_attribute('data-sandbox', 'street')
        # The phone's hidden sandbox counter is populated by this transition.
        # The original, altered and renamed clouds are the three existing
        # sources; the delayed request must not add a fourth after release.
        counter = page.locator('#sandbox-source-count')
        expect(counter).to_have_text('3 local sources')
        before = counter.text_content()
        page.evaluate('window.__da3DelayedExample.release()')
        page.wait_for_function('window.__da3DelayedExample.delivered === 2')
        # The in-memory Response bodies finish in microtasks. The next frame
        # observes the completed loader, avoiding a timing-based sleep.
        page.evaluate('() => new Promise(requestAnimationFrame)')
        expect(page.locator('#workspace')).to_have_attribute('data-sandbox', 'street')
        expect(page.locator('#sandbox-source-count')).to_have_text(before)
        assert page.evaluate('window.__da3DelayedExample.opened') == 0
    finally:
        page.evaluate('''() => {
            window.__da3DelayedExample.release();
            window.__da3DelayedExample.restore();
        }''')


def run_case(page, url, engine, width):
    errors = []
    page.on('pageerror', lambda error: errors.append(str(error)))
    record = json.loads((EXAMPLE/'reconstruction.json').read_text())
    expected = f"{record['preview_points']:,}"
    page.goto(url + '?da3Example=1&nosw=1')
    card = page.get_by_role('region', name='DA3 reconstruction report')
    expect(card).to_be_visible(timeout=30000)
    expect(card).to_contain_text('2 camera views')
    expect(card).to_contain_text(expected)
    expect(card).to_contain_text('Scale is unmeasured')
    expect(page.locator('#provenance')).to_have_text('VISUAL / SCALE UNVERIFIED')
    expect(page.locator('#visual-canvas')).to_be_visible()
    expect(page.locator('#path-scrub')).to_have_attribute('max', '1')
    page.locator('[data-action="path-step"][data-value="1"]').click()
    expect(page.locator('#scene-help')).to_contain_text('Camera 2 of 2')
    page.locator('[data-action="path-exit"]').click()
    expect(page.locator('#scene-help')).to_contain_text('Drag to orbit')
    assert page.locator('#run').is_disabled()
    card.locator('summary').click()
    expect(card).to_contain_text('not a probability')
    expect(card).to_contain_text('2 directed camera pairs')
    assert page.evaluate('document.documentElement.scrollWidth <= innerWidth + 1')
    card.screenshot(path=str(OUTPUT/f'{engine}-{width}-quality.png'))
    page.locator('#viewport').screenshot(path=str(OUTPUT/f'{engine}-{width}-points.png'))
    with page.expect_download() as event:
        page.locator('[data-action=arena-cloud]').click()
    exported = json.loads(event.value.path().read_bytes())
    assert exported['units'] == 'arbitrary'
    assert 1 <= len(exported['points']) <= record['preview_points']

    # A different cloud must not borrow this receipt just because it was opened last.
    with tempfile.TemporaryDirectory(prefix='da3-browser-') as directory:
        path = Path(directory)
        wrong_pipeline = {**record, 'pipeline':'colmap-sparse'}
        (path/'wrong-pipeline.json').write_text(json.dumps(wrong_pipeline))
        page.locator('#files').set_input_files(str(path/'wrong-pipeline.json'))
        expect(page.locator('#status')).to_contain_text('DA3 point cloud requires its matching reconstruction report')
        expect(card).to_be_visible()
        expect(card).to_contain_text(expected)
        altered = bytearray((EXAMPLE/'reconstruction.ply').read_bytes())
        # Change an ASCII coordinate digit after the header while retaining a valid PLY.
        start = altered.index(b'end_header\n') + len(b'end_header\n')
        index = next(i for i in range(start, len(altered)) if 48 <= altered[i] <= 56)
        altered[index] += 1
        (path/'different.ply').write_bytes(altered)
        page.locator('#files').set_input_files(str(path/'different.ply'))
        expect(card).to_have_count(0)
        page.locator('#files').set_input_files(str(EXAMPLE/'reconstruction.json'))
        expect(page.locator('#status')).to_contain_text('does not match this point cloud')
        expect(card).to_have_count(0)
        # Renaming the original PLY is harmless: its bytes are what bind the report.
        (path/'renamed.ply').write_bytes((EXAMPLE/'reconstruction.ply').read_bytes())
        page.locator('#files').set_input_files([str(path/'renamed.ply'),str(EXAMPLE/'reconstruction.json')])
        expect(card).to_be_visible()
        expect(card).to_contain_text(expected)
        # A manually bound cloud has no worker engine field: its existing DA3
        # receipt must still prevent a generic report from overwriting it.
        missing_pipeline = {key:value for key,value in record.items() if key != 'pipeline'}
        (path/'missing-pipeline.json').write_text(json.dumps(missing_pipeline))
        page.locator('#files').set_input_files(str(path/'missing-pipeline.json'))
        expect(page.locator('#status')).to_contain_text('DA3 point cloud requires its matching reconstruction report')
        expect(card).to_be_visible()
        expect(card).to_contain_text(expected)
    check_delayed_example_keeps_newer_scene(page)
    assert errors == [], errors
    return {'browser':engine,'width':width,'cloudSha256':record['cloud']['sha256'],
            'previewPoints':record['preview_points'],'modelExecutedInBrowser':False,
            'physicalAccuracyQualified':False,'sourceMismatchRejected':True,
            'wrongPipelineOverwriteRejected':True,'renamedOriginalAccepted':True,
            'delayedExamplePreservedNewerScene':True,'cameraViewAndOrbitExercised':True}


def main():
    OUTPUT.mkdir(parents=True, exist_ok=True)
    server=ThreadingHTTPServer(('127.0.0.1',0),partial(QuietHandler,directory=str(PUBLIC)))
    Thread(target=server.serve_forever,daemon=True).start()
    url=f'http://127.0.0.1:{server.server_port}/world/index.html'
    results=[]
    try:
        with sync_playwright() as p:
            for engine in os.environ.get('WORLD_BROWSERS','chromium,webkit').split(','):
                options={}
                if engine=='chromium' and os.environ.get('PLAYWRIGHT_CHROMIUM_PATH'):
                    options['executable_path']=os.environ['PLAYWRIGHT_CHROMIUM_PATH']
                with getattr(p,engine).launch(**options) as browser:
                    for width in (1360,390):
                        with browser.new_context(viewport={'width':width,'height':900},has_touch=width<500) as context:
                            page=context.new_page()
                            try:
                                results.append(run_case(page,url,engine,width))
                            except Exception:
                                page.screenshot(path=str(OUTPUT/f'{engine}-{width}-failure.png'),timeout=5000)
                                (OUTPUT/f'{engine}-{width}-failure.txt').write_text(page.locator('body').inner_text(timeout=5000))
                                raise
                            print(f'PASS DA3 recorded reconstruction {engine} {width}px',flush=True)
    finally:
        server.shutdown();server.server_close()
        (OUTPUT/'qualification.json').write_text(json.dumps({'results':results,
            'scope':'Replay of actual pinned DA3 output through the product UI; no browser model inference or physical accuracy claim.'},indent=2)+'\n')


if __name__=='__main__':
    main()
