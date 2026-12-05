"""Exercise the World Builder search entry, registration and repeated handshake checks."""
from functools import partial
import os
from threading import Thread

from playwright.sync_api import expect, sync_playwright

from stereo_depth_browser_smoke import PUBLIC, QuietHandler, StaticServer
from workbench_browser_navigation import wait_for_workbench_document

TARGET = '/world/robot-handshake.html'


def exercise(browser, origin, width):
    page = browser.new_page(viewport={'width': width, 'height': 850}, reduced_motion='reduce')
    errors = []
    page.on('pageerror', lambda error: errors.append(str(error)))
    try:
        page.goto(origin + '/world/?nosw=1', wait_until='domcontentloaded')
        page.locator('#studio-search-open').click()
        page.locator('#studio-search').fill('handshake')
        page.locator(f'#studio-panel [data-studio-target="{TARGET}"]').click()
        wait_for_workbench_document(page, TARGET)
        lab = page.frame_locator('#studio-workbench-frame')
        badge = lab.locator('[data-ui="badge"]')
        expect(badge).to_have_attribute('data-state', 'pass')
        assert lab.locator('html').evaluate('(el) => el.scrollWidth <= el.clientWidth')

        lab.get_by_label('Growth preset').select_option(label='Too Dense')
        expect(badge).to_have_attribute('data-state', 'ready')
        run = lab.get_by_role('button', name='Run handshake')
        run.click()
        expect(badge).to_have_attribute('data-state', 'fail')
        lab.get_by_role('button', name='Enroll current tag').click()
        run.click()
        expect(badge).to_have_attribute('data-state', 'pass')

        lab.get_by_text('Continuous recheck', exact=True).click()
        lab.get_by_role('button', name='Start rechecking').click()
        lab.get_by_label('Encounter').select_option('missing')
        expect(badge).to_have_attribute('data-state', 'inconclusive', timeout=8000)
        history = lab.get_by_role('list', name='Eight most recent checks')
        expect(history.locator('li').first).to_contain_text('INCONCLUSIVE')
        lab.get_by_role('button', name='Stop rechecking').click()
        page.locator('#studio-workbench-close').click()
        expect(page.locator('#studio-workbench')).to_be_hidden()
        assert not errors, errors
    finally:
        page.close()


def main():
    with StaticServer(('127.0.0.1', 0), partial(QuietHandler, directory=PUBLIC)) as server:
        Thread(target=server.serve_forever, daemon=True).start()
        try:
            with sync_playwright() as playwright:
                for name in os.environ.get('WORLD_BROWSERS', 'chromium,webkit').split(','):
                    options = {}
                    if name == 'chromium' and os.environ.get('CHROMIUM_EXECUTABLE'):
                        options['executable_path'] = os.environ['CHROMIUM_EXECUTABLE']
                    browser = getattr(playwright, name).launch(**options)
                    try:
                        for width in [1280, 390]:
                            exercise(browser, f'http://127.0.0.1:{server.server_port}', width)
                            print(f'{name} {width}px: handshake workbench passed.', flush=True)
                    finally:
                        browser.close()
        finally:
            server.shutdown()


if __name__ == '__main__':
    main()
