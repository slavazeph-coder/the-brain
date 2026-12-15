"""Exercise Industrial planning, portable handoff and an authenticated-view feed double."""
import json
import os
from functools import partial
from pathlib import Path
from tempfile import TemporaryDirectory
from threading import Thread

from playwright.sync_api import expect, sync_playwright
from stereo_depth_browser_smoke import PUBLIC, QuietHandler, StaticServer


def export(page, target, selector):
    page.click('#wh-data')
    with page.expect_download() as event:
        page.click(selector)
    event.value.save_as(target)
    page.get_by_role('button', name='Close data panel').click()
    return json.loads(target.read_text())


def run(browser, origin, temp, bundle):
    errors, writes = [], []
    desktop = browser.new_page(viewport={'width': 1440, 'height': 960})
    mobile = browser.new_page(viewport={'width': 390, 'height': 844})
    for page in [desktop, mobile]:
        page.set_default_timeout(10000)
        page.on('pageerror', lambda err: errors.append(str(err)))
        page.on('request', lambda req: writes.append(req.url) if req.method != 'GET' else None)
    url = origin+'/world/industrial-planning.html?mode=warehouse'
    desktop.goto(url)
    expect(desktop.locator('#warehouse-tab')).to_have_attribute('aria-selected', 'true')
    expect(desktop.locator('#wh-dist')).to_have_text('115 m')
    expect(desktop.locator('#wh-gain')).to_have_text('85 m')
    expect(desktop.locator('#wh-problem')).to_contain_text('C-08')
    desktop.click('#wh-alerts')
    expect(desktop.locator('#wh-bin-detail')).to_contain_text('29 / 24')
    desktop.click('#wh-slot')
    expect(desktop.locator('#wh-proposals')).to_contain_text('D-14 → A-01')
    desktop.click('#wh-picks')
    desktop.wait_for_function("!document.querySelector('#wh-orbit').disabled || document.querySelector('#wh-hint').textContent.includes('unavailable')")
    renderer = desktop.locator('#wh-stage').get_attribute('data-renderer')
    if os.environ.get('REQUIRE_GPU'):
        assert renderer == 'webgl', renderer
    if renderer == 'webgl':
        desktop.click('#wh-walk')
        expect(desktop.locator('#wh-walk')).to_have_attribute('aria-pressed', 'true')
    desktop.click('#wh-play')
    desktop.wait_for_function("Number(document.getElementById('wh-time').value)>0.1")
    desktop.click('#wh-play')
    desktop.click('#wh-plan')
    expect(desktop.locator('#wh-stage canvas:visible')).to_have_count(1)
    desktop.click('#wh-block')
    desktop.select_option('#wh-cross', 'North · A–B')
    desktop.click('#wh-close-link')
    expect(desktop.locator('#wh-dist')).to_have_text('120 m')
    desktop.click('#wh-clear')
    desktop.fill('#wh-scan', 'B-13')
    desktop.press('#wh-scan', 'Enter')
    expect(desktop.locator('#wh-message')).to_contain_text('location')
    desktop.fill('#wh-scan', 'A-03')
    desktop.press('#wh-scan', 'Enter')
    desktop.fill('#wh-scan', 'WRONG')
    desktop.press('#wh-scan', 'Enter')
    expect(desktop.locator('#wh-message')).to_contain_text('Product code')
    expect(desktop.locator('#wh-prompt')).to_contain_text('PT-1202')
    route_path = temp/'route.json'
    packet = export(desktop, route_path, '#wh-route-file')
    assert packet['scans'] == ['A-03']
    assert packet['route']['distance'] == 115
    desktop.click('#ops-tab')
    expect(desktop.locator('#ops-panel')).to_be_visible()
    # All four modes survive the dock/warehouse integration, including keyboard
    # focus, lazy module loading and retained local scan progress on return.
    desktop.press('#ops-tab', 'End')
    expect(desktop.locator('#warehouse-tab')).to_be_focused()
    expect(desktop.locator('#warehouse-panel')).to_be_visible()
    desktop.press('#warehouse-tab', 'ArrowLeft')
    expect(desktop.locator('#dock-tab')).to_be_focused()
    expect(desktop.locator('#dock-panel')).to_be_visible()
    expect(desktop.locator('#dc-example')).to_be_visible()
    expect(desktop.locator('#warehouse-panel')).to_be_hidden()
    desktop.press('#dock-tab', 'Home')
    expect(desktop.locator('#factory-panel')).to_be_visible()
    desktop.press('#factory-tab', 'ArrowLeft')
    expect(desktop.locator('#warehouse-tab')).to_be_focused()
    expect(desktop.locator('#wh-prompt')).to_contain_text('PT-1202')
    mobile.goto((bundle/'BrainSNN-Warehouse.html').as_uri() if bundle else url)
    mobile.click('#wh-data')
    mobile.set_input_files('#wh-file', route_path)
    expect(mobile.locator('#wh-prompt')).to_contain_text('PT-1202')
    expect(mobile.locator('#wh-demo')).to_be_hidden()
    mobile.click('#wh-mobile')
    expect(mobile.locator('#wh-stage')).to_be_hidden()
    assert mobile.evaluate('document.documentElement.scrollWidth <= window.innerWidth')
    for i, v in enumerate(packet['route']['visits'][:-1]):
        if i:
            mobile.fill('#wh-scan', v['locationCode'])
            mobile.press('#wh-scan', 'Enter')
        mobile.fill('#wh-scan', v['barcode'])
        mobile.press('#wh-scan', 'Enter')
    expect(mobile.locator('#wh-next')).to_have_text('Return to packing')
    assert export(mobile, temp/'snapshot.json', '#wh-export') == packet['data']
    assert not writes and not errors, [writes, errors]
    print(browser.browser_type.name, renderer, 'desktop and phone handoff, scan rejection, packing and unchanged inventory passed')
    desktop.close()
    mobile.close()
    if bundle:
        erp = browser.new_page()
        erp.on('pageerror', lambda err: errors.append(str(err)))
        # Drive refresh manually. Each check waits for the resulting UI state.
        # Returning the timer promise through CDP can race browser garbage collection.
        erp.add_init_script("window.setInterval=(f,ms)=>{if(ms===20000)window.poll=f;};")
        erp.route('**/brainsnn/warehouse', lambda r: r.fulfill(
            path=bundle/'brainsnn_warehouse/viewer.html', content_type='text/html'))
        payload = packet['data']
        responses = [200]
        def respond(r):
            assert r.request.method == 'GET'
            r.fulfill(status=responses[0], json=payload)
        erp.route('**/brainsnn/warehouse/snapshot', respond)
        erp.add_init_script('''Object.defineProperty(navigator, 'clipboard', {value:{
            writeText:async text=>{window.copied=text;}
        }});''')
        erp.goto(origin+'/brainsnn/warehouse')
        expect(erp.locator('#wh-origin')).to_contain_text('Odoo')
        expect(erp.locator('#wh-demo')).to_be_hidden()
        erp.click('#wh-copy')
        link = erp.evaluate('window.copied')
        assert '#pick=' in link and 'WH-1042' not in link
        erp.fill('#wh-scan', 'A-03')
        erp.press('#wh-scan', 'Enter')
        payload['equipment'][0]['status'] = 'idle'
        erp.evaluate('void window.poll()')
        expect(erp.locator('#wh-units')).to_have_text('0 busy')
        expect(erp.locator('#wh-prompt')).to_contain_text('PT-1202')
        payload['bins'][2]['qty'] += 1
        erp.evaluate('void window.poll()')
        expect(erp.locator('#wh-prompt')).to_contain_text('location')
        expect(erp.locator('#wh-error')).to_contain_text('Inventory changed')
        responses[0] = 403
        erp.evaluate('void window.poll()')
        expect(erp.locator('#wh-body')).to_be_hidden()
        responses[0] = 200
        erp.evaluate('void window.poll()')
        expect(erp.locator('#wh-body')).to_be_visible()
        erp.goto('about:blank')
        erp.goto(link)
        expect(erp.locator('#wh-error')).to_contain_text('Linked route unavailable')
        expect(erp.locator('#wh-body')).to_be_hidden()
        payload['bins'][2]['qty'] -= 1
        erp.evaluate('void window.poll()')
        expect(erp.locator('#wh-error')).to_be_hidden()
        expect(erp.locator('#wh-order')).to_be_disabled()
        expect(erp.locator('#wh-dist')).to_have_text('115 m')
        expect(erp.locator('#wh-stage')).to_be_hidden()
        expect(erp.locator('#wh-prompt')).to_contain_text('A-03')
        assert not errors, errors
        erp.close()
        print('Packaged Odoo view with HTTP test feed passed')


if __name__ == '__main__':
    bundle = Path(os.environ['WAREHOUSE_PACKAGE']).resolve() if os.getenv('WAREHOUSE_PACKAGE') else None
    with TemporaryDirectory() as folder, StaticServer(('127.0.0.1', 0), partial(QuietHandler, directory=str(PUBLIC))) as server:
        Thread(target=server.serve_forever, daemon=True).start()
        try:
            with sync_playwright() as driver:
                for name in os.environ.get('WORLD_BROWSERS', 'chromium,webkit').split(','):
                    opts = {}
                    if name == 'chromium' and os.getenv('WAREHOUSE_CHROMIUM'):
                        opts.update(executable_path=os.environ['WAREHOUSE_CHROMIUM'],
                                    args=['--use-angle=swiftshader', '--enable-unsafe-swiftshader'])
                    instance = getattr(driver, name).launch(**opts)
                    try:
                        run(instance, 'http://127.0.0.1:'+str(server.server_port), Path(folder), bundle)
                    finally:
                        instance.close()
        finally:
            server.shutdown()
