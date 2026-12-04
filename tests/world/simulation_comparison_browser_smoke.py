"""Exercise real World Builder workers, transitions and downloads in both browser engines."""
from functools import partial
from hashlib import sha256
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
import json
import os
from pathlib import Path
import re
from threading import Thread
from urllib.parse import urlsplit
from zipfile import ZipFile

from playwright.sync_api import expect, sync_playwright

ROOT = Path(__file__).resolve().parents[2]
PUBLIC = ROOT / 'brainsnn-r3f-app/public'
OUT = Path(os.environ.get('WORLD_COMPARISON_OUT', ROOT / 'output/playwright/world/simulation-comparison'))


class QuietHandler(SimpleHTTPRequestHandler):
    def log_message(self, *_):
        pass


def open_workbench(page, origin, slug, heading):
    response = page.goto(f'{origin}/world/?open={slug}', wait_until='domcontentloaded')
    assert response is not None and response.ok
    wrapper = 'iframe[title^="BrainSNN World Builder:"]'
    workbench = '#studio-workbench-frame'
    page.wait_for_selector(f'{wrapper}, {workbench}', state='attached')
    studio = page.frame_locator(wrapper) if page.locator(wrapper).count() else page
    frame = studio.frame_locator(workbench)
    expect(frame.get_by_role('heading', name=heading, exact=True)).to_be_visible(timeout=30000)
    assert frame.locator('body').evaluate('body => body.scrollWidth <= body.clientWidth + 1')
    return frame


def impact_check(page, origin):
    frame = open_workbench(page, origin, 'impact-review', 'Compare impact deformation')
    frame.locator('#impact-example').click()
    expect(frame.locator('#impact-review')).to_be_visible()
    frame_control = frame.locator('#impact-frame')
    frame_control.fill(frame_control.get_attribute('max'))
    expect(frame.locator('#impact-hotspot')).to_have_text(re.compile(r'^N\d+$'))
    expect(frame.locator('#impact-max')).not_to_have_text('0 mm')
    with page.expect_download() as item:
        frame.locator('#impact-export').click()
    with ZipFile(item.value.path()) as bundle:
        assert bundle.testzip() is None
        exported = json.loads(bundle.read('review.json'))
        reference = bundle.read('sources/reference.json')
        candidate = bundle.read('sources/candidate.json')
        serialized = json.dumps(exported)
        assert sha256(reference).hexdigest() in serialized
        assert sha256(candidate).hexdigest() in serialized

    frame.locator('#impact-intake summary').click()
    modified = json.loads(candidate)
    modified['caseId'] = 'different-study'
    frame.locator('#impact-reference').set_input_files({
        'name': 'reference.json', 'mimeType': 'application/json', 'buffer': reference,
    })
    frame.locator('#impact-candidate').set_input_files({
        'name': 'candidate.json', 'mimeType': 'application/json', 'buffer': json.dumps(modified).encode(),
    })
    expect(frame.locator('#impact-review')).to_be_hidden()
    frame.locator('#impact-open').click()
    expect(frame.locator('#impact-status')).to_contain_text('same caseId')
    expect(frame.locator('#impact-review')).to_be_hidden(timeout=5000)
    frame.locator('#impact-candidate').set_input_files({
        'name': 'candidate.json', 'mimeType': 'application/json', 'buffer': candidate,
    })
    frame.locator('#impact-open').click()
    expect(frame.locator('#impact-review')).to_be_visible()
    with page.expect_download() as item:
        frame.locator('#impact-export').click()
    with ZipFile(item.value.path()) as bundle:
        assert bundle.read('sources/reference.json') == reference
        assert bundle.read('sources/candidate.json') == candidate


def skill_check(page, origin):
    frame = open_workbench(page, origin, 'skill-training', 'Train a robot skill')
    frame.locator('#skill-start').click()
    expect(frame.locator('#skill-results')).to_be_visible(timeout=20000)
    expect(frame.locator('#skill-body-results tr')).to_have_count(2)
    expect(frame.locator('#skill-trace')).to_be_visible()
    with page.expect_download() as item:
        frame.locator('#skill-download').click()
    report = json.loads(Path(item.value.path()).read_text())
    assert report['schema'] == 'brainsnn.skill-training/v1'
    assert len(report['heldOut']['byBody']) == 2
    assert report['heldOut']['baseline']['episodes'] == report['heldOut']['trained']['episodes'] > 0
    assert report['receipt']['qualifications']['simulationOnly'] is True
    assert report['receipt']['qualifications']['deploymentReady'] is False
    frame.locator('#skill-case').select_option(index=1)
    expect(frame.locator('#skill-trace-result')).to_contain_text('Trained')
    frame.locator('#skill-seed').fill('1234')
    expect(frame.locator('#skill-results')).to_be_hidden()
    frame.locator('#skill-training-form').evaluate("""form => {
      form.requestSubmit();
      form.querySelector('#skill-cancel').click();
    }""")
    expect(frame.locator('#skill-status')).to_contain_text('canceled')
    expect(frame.locator('#skill-results')).to_be_hidden()


def main():
    OUT.mkdir(parents=True, exist_ok=True)
    live = os.environ.get('WORLD_COMPARISON_BASE')
    server = None
    if not live:
        server = ThreadingHTTPServer(('127.0.0.1', 0), partial(QuietHandler, directory=str(PUBLIC)))
        Thread(target=server.serve_forever, daemon=True).start()
    origin = live.rstrip('/') if live else f'http://127.0.0.1:{server.server_port}'
    try:
        with sync_playwright() as playwright:
            for engine in os.environ.get('WORLD_BROWSERS', 'chromium,webkit').split(','):
                executable = os.environ.get('PLAYWRIGHT_' + engine.upper() + '_PATH')
                options = {'executable_path': executable} if executable else {}
                if engine == 'chromium':
                    options['args'] = ['--no-sandbox']
                proxy = urlsplit(os.environ.get('HTTPS_PROXY', ''))
                if live and proxy.hostname and 'WORLD_COMPARISON_USE_PROXY' in os.environ:
                    options['proxy'] = {'server': f'{proxy.scheme}://{proxy.hostname}:{proxy.port}'}
                with getattr(playwright, engine).launch(**options) as browser:
                    for width in (1360, 390):
                        for name, check in [('impact-review', impact_check), ('skill-training', skill_check)]:
                            context = browser.new_context(
                                viewport={'width': width, 'height': 900}, has_touch=width == 390,
                                is_mobile=width == 390,
                                accept_downloads=True, service_workers='block', ignore_https_errors=bool(live),
                            )
                            page = context.new_page()
                            try:
                                check(page, origin)
                                (OUT / f'{engine}-{width}-{name}.json').write_text(json.dumps({
                                    'engine': engine, 'width': width, 'workbench': name, 'passed': True,
                                }) + '\n')
                                print(f'PASS {engine} {width}px {name}', flush=True)
                            except Exception:
                                page.screenshot(path=OUT / f'{engine}-{width}-{name}-failure.png', timeout=5000)
                                raise
                            finally:
                                context.close()
    finally:
        if server:
            server.shutdown()


if __name__ == '__main__':
    main()
