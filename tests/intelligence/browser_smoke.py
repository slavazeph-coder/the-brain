"""Exercise the standalone export, the site's recordings and the real service in Chromium.

Run from the repository root with python -m pytest dependencies installed plus
playwright and Chromium. Invoke as python tests/intelligence/browser_smoke.py.
"""
from contextlib import contextmanager
import hashlib
import json
import os
from pathlib import Path
import socket
import subprocess
import sys
from tempfile import TemporaryDirectory
from threading import Thread

import uvicorn
from playwright.sync_api import sync_playwright, expect
from fastapi.staticfiles import StaticFiles

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT))
from robotics.intelligence.ledger import Ledger
from robotics.intelligence.service import create_app
from robotics.intelligence.review import review


@contextmanager
def serve(db):
    app = create_app(db, price_microusd=125)
    app.mount('/platform', StaticFiles(directory=ROOT / 'brainsnn-r3f-app/public/platform'))
    with socket.socket() as endpoint:
        endpoint.bind(('127.0.0.1', 0))
        port = endpoint.getsockname()[1]
        endpoint.listen()
        server = uvicorn.Server(uvicorn.Config(app, log_level='error'))
        thread = Thread(target=server.run, kwargs={'sockets': [endpoint]}, daemon=True)
        thread.start()
        try:
            yield f'http://127.0.0.1:{port}'
        finally:
            server.should_exit = True
            thread.join(10)
            assert not thread.is_alive()


def verify_download(page, folder):
    with page.expect_download() as download:
        page.click('#export')
    path = folder / 'run.json'
    download.value.save_as(path)
    row = json.loads(path.read_text(encoding='utf8'))
    receipt = row['receipt']
    for name, payload in [('result', receipt['result']), ('scene', row['scene'])]:
        raw = json.dumps(payload, sort_keys=True, ensure_ascii=False,
                         allow_nan=False, separators=(',', ':')).encode()
        assert hashlib.sha256(raw).hexdigest() == receipt[name + '_sha256']
    checked = review(path.read_text(encoding='utf8'), native=True)
    assert checked['passed'] == receipt['result']['passed']
    assert checked['dispatchAllowed'] is False
    return row


def recordings(page, folder):
    page.wait_for_selector('#runs button')
    examples = page.evaluate('window.BRAINSNN_RUNS')
    assert len(examples) >= 3
    assert {r['receipt']['result']['passed'] for r in examples} == {True, False}
    assert page.evaluate('document.documentElement.scrollWidth <= window.innerWidth')
    stage = page.locator('#stage')
    before = stage.screenshot()
    page.click('#top')
    assert before != stage.screenshot()
    page.click('#iso')
    for i, run in enumerate(examples):
        page.locator('#runs button').nth(i).click()
        result = run['receipt']['result']
        expect(page.locator('#verdict')).to_have_attribute('data-passed', str(result['passed']).lower())
        page.click('#receipt')
        assert json.loads(page.inner_text('#code')) == run['receipt']
        page.click('#request')
        assert json.loads(page.inner_text('#code')) == run['request']
        page.click('#python')
        compile(page.inner_text('#code'), '<snippet>', 'exec')
        if not result['actions']:
            expect(page.locator('#play')).to_be_disabled()
        else:
            page.locator('#timeline').press('End')
            expect(page.locator('#play')).to_have_text('Replay')
            assert int(page.input_value('#timeline')) == len(result['actions'])
    page.locator('#runs button').first.click()
    page.select_option('#speed', '2')
    page.click('#play')
    expect(page.locator('#timeline')).not_to_have_value('0')
    page.click('#play')
    expect(page.locator('#play')).to_have_text('Play')
    assert before != stage.screenshot()
    assert verify_download(page, folder) == examples[0]
    page.click('#connect')
    expect(page.locator('#setup')).to_be_visible()
    expect(page.locator('#key')).to_be_hidden()
    page.click('#close')


def live(page, base, key, ledger, folder):
    page.goto(base + '/lab/')
    expect(page.locator('#connect')).to_have_text('Connect API')
    page.click('#connect')
    page.fill('#key', 'wrong-key')
    page.click('#login-button')
    expect(page.locator('#login-error')).to_be_visible()
    page.fill('#key', key)
    page.click('#login-button')
    expect(page.locator('#local')).to_be_visible()
    assert not page.input_value('#key')
    assert ledger.usage(key)['plans'] == 0
    page.click('#run')
    expect(page.locator('#source')).to_have_text('Local API · Auto')
    expect(page.locator('#verdict')).to_have_attribute('data-passed', 'true')
    expect(page.locator('#usage')).to_contain_text('$0.000125 of')
    page.click('#recheck')
    expect(page.locator('#check-status')).to_contain_text('same verdict')
    record = verify_download(page, folder)
    assert key not in json.dumps(record)
    assert ledger.usage(key)['plans'] == 1
    page.select_option('#planner', 'direct')
    page.select_option('#controller', 'fixed')
    page.click('#run')
    expect(page.locator('#source')).to_have_text('Local API · Direct')
    expect(page.locator('#play')).to_be_disabled()
    expect(page.locator('#usage')).to_contain_text('$0.000250 of')
    assert ledger.site(key, 'workshop')['revision'] == 1
    assert ledger.usage(key)['plans'] == 2
    # Retain prior submissions and refuse further work at the cap.
    page.click('#run')
    expect(page.locator('#alert')).to_be_visible()
    assert ledger.usage(key)['plans'] == 2
    page.click('#receipt')
    record = json.loads(page.inner_text('#code'))
    assert record['result'] == ledger.get_plan(key, record['plan_id'])['result']
    page.locator('#runs button').last.click()
    site = ledger.site(key, 'workshop')
    ledger.put_site(key, 'workshop', 1, site['scene'], 'next')
    page.click('#recheck')
    expect(page.locator('#check-status')).to_contain_text('stale_revision')
    page.click('#connect')
    expect(page.locator('#local')).to_be_hidden()
    assert 'Recording' in page.inner_text('#source')
    assert key not in page.content()
    assert key not in page.evaluate('JSON.stringify([localStorage,sessionStorage,location.href])')


def main():
    with TemporaryDirectory() as tmp, sync_playwright() as driver:
        folder = Path(tmp)
        output = folder / 'lab.html'
        subprocess.run([sys.executable, str(ROOT / 'scripts/robot-lab-export.py'),
                        '--output', str(output)], check=True)
        db = Ledger(folder / 'test.sqlite')
        key = db.provision('lab-test', 250)
        browser = driver.chromium.launch(executable_path=os.getenv('PLAYWRIGHT_CHROMIUM_PATH'))
        errors = []
        try:
            with serve(db) as base:
                for width, url in [(390, output.as_uri()), (1440, base + '/platform/robot-lab/index.html')]:
                    page = browser.new_page(viewport={'width': width, 'height': 930})
                    page.set_default_timeout(8000)
                    page.on('pageerror', lambda error: errors.append(str(error)))
                    if url.startswith('file:'):
                        page.context.set_offline(True)
                    page.goto(url)
                    recordings(page, folder)
                    page.context.set_offline(False)
                    if width == 390:
                        live(page, base, key, db, folder)
                    page.close()
            assert not errors, errors
        finally:
            browser.close()
            db.close()
    print('Robot lab passed offline, site and local service checks.')


if __name__ == '__main__':
    main()
