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
def serve(db, **options):
    app = create_app(db, price_microusd=125, **options)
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


def account_flow(page, db, folder):
    """Use real server routes. All external HTTP calls terminate at a test transport."""
    import hmac
    import time
    from urllib.parse import parse_qs
    import httpx
    from robotics.intelligence.billing import Billing
    from robotics.intelligence.signup import Signup

    session = {}
    email = 'robot@example.com'

    def provider(request):
        if request.url.host == 'project.supabase.co':
            assert json.loads(request.content)['email'] == email
            if request.url.path == '/auth/v1/otp':
                return httpx.Response(200, json={})
            assert request.url.path == '/auth/v1/verify'
            if json.loads(request.content)['token'] != '018622':
                return httpx.Response(403)
            return httpx.Response(200, json={
                'token_type': 'bearer', 'access_token': 'mock-access',
                'user': {'id': 'da68d693-b5db-4cea-9a85-7aa526756118', 'email': email,
                         'email_confirmed_at': '2026-10-10T12:00:00Z'}
            })
        assert request.url.host == 'api.stripe.com'
        if request.url.path == '/v1/account':
            return httpx.Response(200, json={'id': 'acct_pilot'})
        assert request.url.path == '/v1/checkout/sessions'
        form = parse_qs(request.content.decode())
        assert form['line_items[0][price_data][unit_amount]'] == ['500']
        session.update(id='cs_test_sample', object='checkout.session', livemode=False, mode='payment',
                       currency='usd', amount_total=500, status='open',
                       client_reference_id=form['client_reference_id'][0],
                       url='https://checkout.stripe.com/c/pay/test')
        return httpx.Response(200, json=session)

    mock = httpx.MockTransport(provider)
    signup = Signup('https://project.supabase.co', 'sb_publishable_'+'x'*32, 'z'*40, 125, mock)
    billing = Billing('acct_pilot', 'sk_test_'+'a'*32, 'whsec_'+'b'*32, 500,
                      'https://lab.example.com', False, mock)
    with serve(db, signup=signup, billing=billing) as base:
        page.goto(base+'/lab/')
        expect(page.locator('#connect')).to_have_text('Connect API')
        page.click('#connect')
        page.click('#signup summary')
        page.fill('#email', email)
        page.click('#send-code')
        page.fill('#otp','111111')
        page.click('#verify-code')
        expect(page.locator('#signup-error')).to_be_visible()
        page.fill('#otp','018622')
        page.click('#verify-code')
        expect(page.locator('#issued')).to_be_visible()
        key = page.input_value('#key')
        assert key.startswith('bsnn_') and not page.input_value('#otp')
        assert not page.input_value('#email')
        page.click('#show-key')
        expect(page.locator('#key')).to_have_attribute('type','text')
        page.click('#login-button')
        expect(page.locator('#checkout')).to_have_text('Test adding US$5.00 credit')
        page.click('#run')
        expect(page.locator('#source')).to_have_text('Local API · Auto')
        page.click('#fleet')
        expect(page.locator('#fleet-list')).to_contain_text('1 passed')
        assert page.evaluate('document.documentElement.scrollWidth <= window.innerWidth')
        assert key not in json.dumps(verify_download(page, folder))
        page.click('#checkout')
        expect(page.locator('#pay')).to_have_attribute('href','https://checkout.stripe.com/c/pay/test')
        expect(page.locator('#payment-note')).to_contain_text('Test checkout')
        assert db.usage(key)['remaining_microusd'] == 0
        paid = dict(session, status='complete', payment_status='paid', payment_intent='pi_demo')
        payload = json.dumps(dict(id='evt_demo', object='event', type='checkout.session.completed',
                                  livemode=False, data={'object': paid})).encode()
        ts = str(int(time.time()))
        sig = hmac.digest(billing.webhook_secret.encode(), ts.encode()+b'.'+payload, 'sha256').hex()
        with httpx.Client(base_url=base, trust_env=False) as client:
            for _ in range(2):
                result = client.post('/v1/billing/webhook', content=payload, headers={
                    'Stripe-Signature': f't={ts},v1={sig}', 'Content-Type': 'application/json'})
                assert result.status_code == 200
        page.click('#refresh')
        expect(page.locator('#usage')).to_contain_text('$5.000125')
        expect(page.locator('#pay')).to_be_hidden()
        assert db.usage(key)['remaining_microusd'] == 5000000
        db_tenant = db.authenticate(key)
        with db._tx(True) as conn:
            conn.execute('INSERT INTO billing_holds VALUES(?,?)',
                         (db_tenant, 'pi_demo'))
        page.click('#refresh')
        expect(page.locator('#usage')).to_contain_text('paused for billing review')
        expect(page.locator('#run')).to_be_disabled()
        expect(page.locator('#checkout')).to_be_disabled()
        page.click('#connect')
        expect(page.locator('#fleet-view')).to_be_hidden()
        assert not page.input_value('#key')
        assert key not in page.evaluate('JSON.stringify([localStorage,sessionStorage,location.href])')
        assert key not in page.content() and 'mock-access' not in page.content()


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
            page = browser.new_page(viewport={'width': 390, 'height': 844})
            page.set_default_timeout(8000)
            page.on('pageerror', lambda error: errors.append(str(error)))
            account_flow(page, db, folder)
            page.close()
            assert not errors, errors
        finally:
            browser.close()
            db.close()
    print('Robot lab passed offline, site, service, account and simulated checkout checks.')


if __name__ == '__main__':
    main()
