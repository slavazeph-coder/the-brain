"""Open the service-bay comparison and printable capture kit through their site links."""
from hashlib import sha256
import json
import os
from pathlib import Path
import re

from playwright.sync_api import expect, sync_playwright

ROOT = Path(__file__).resolve().parents[2]
ASSETS = ROOT / 'brainsnn-r3f-app/public/world/forma'
ORIGIN = os.environ.get('WORLD_SITE_URL', 'http://127.0.0.1:4180').rstrip('/')
OUTPUT = ROOT / 'output/playwright/world/forma'


def fits_screen(body):
    sizes = body.evaluate('b => [document.documentElement.scrollWidth, b.scrollWidth, innerWidth]')
    assert max(sizes[:2]) <= sizes[2] + 1, f'Horizontal overflow: {sizes}'


def downloaded(page, link):
    with page.expect_download() as pending:
        link.click()
    item = pending.value
    assert item.failure() is None
    return item.suggested_filename, item.path().read_bytes()


def verify_glb(page, scope, link, name):
    link.click()
    expect(scope.locator('#viewer-status')).to_contain_text(name + '.glb', timeout=30000)
    expect(scope.locator('#mesh-stage canvas')).to_be_visible()
    scope.locator('#surface-check').click()
    filename, report = downloaded(page, scope.locator('#surface-download'))
    assert filename == 'surface-inspection.json'
    audit = json.loads(report)
    assert audit['totals']['triangles'] > 0
    assert audit['source']['sha256'] == sha256((ASSETS / (name + '.glb')).read_bytes()).hexdigest()


def capture_kit(page):
    page.goto(ORIGIN + '/world/api.html#site-pilot', wait_until='domcontentloaded')
    page.locator('#site-pilot a[href="/world/forma/capture-kit.html"]').click()
    expect(page).to_have_url(re.compile(r'/world/forma/capture-kit\.html$'))
    fits_screen(page.locator('body'))
    for expected in ['landscape-cradle.3mf', 'accessory-bay.3mf', 'room-target.pdf']:
        link = page.locator(f'a[download][href$="/{expected}"], a[download][href="{expected}"]')
        filename, data = downloaded(page, link)
        assert filename == expected and data == (ASSETS / expected).read_bytes()
    for name in ['landscape-cradle', 'accessory-bay']:
        verify_glb(page, page, page.locator(f'a[href$="?fixture={name}"]'), name)
        page.go_back(wait_until='domcontentloaded')
        expect(page).to_have_url(re.compile(r'/world/forma/capture-kit\.html$'))


def studio_at(page, slug):
    page.goto(f'{ORIGIN}/world/?open={slug}', wait_until='domcontentloaded')
    wrapper = 'iframe[title^="BrainSNN World Builder:"]'
    page.wait_for_selector(f'{wrapper}, #studio-workbench', state='attached')
    return page.frame_locator(wrapper) if page.locator(wrapper).count() else page


def cabinet(page):
    studio = studio_at(page, 'trade-coordination')
    entry = studio.get_by_role('link', name='Compare cabinet placements for a service cart')
    expect(entry).to_be_visible(timeout=30000)
    entry.click()
    workbench = studio.frame_locator('#studio-workbench-frame')
    expect(workbench.locator('[data-cabinet-status]')).to_have_attribute('data-outcome', 'routed', timeout=30000)
    fits_screen(workbench.locator('body'))
    verify_glb(page, workbench, workbench.locator('[data-cabinet-visual]'), 'service-cabinet')

    studio = studio_at(page, 'cabinet-placement')
    workbench = studio.frame_locator('#studio-workbench-frame')
    for placement, outcome in [('wall', 'routed'), ('aisle', 'unreachable')]:
        if placement == 'aisle':
            studio.locator('#studio-search-open').click()
            studio.locator('#studio-search').fill('cabinet placements')
            studio.locator('#studio-panel [data-studio-target="/world/cabinet-placement.html"]').click()
            expect(studio.locator('#studio-workbench')).to_have_attribute('data-state', 'ready')
            if page.viewport_size['width'] == 390:
                # Revealing a control in the lower part of the nested frame must not
                # snap the parent page back to its header just before the click.
                visible = studio.locator('#studio-workbench-frame').evaluate("""async frame => {
                    frame.scrollIntoView({ block: 'center', behavior: 'instant' });
                    await new Promise(requestAnimationFrame);
                    await new Promise(requestAnimationFrame);
                    return frame.getBoundingClientRect().bottom <= innerHeight + 1;
                }""")
                assert visible, 'The workbench scrolled the cabinet controls off screen'
        workbench.locator(f'[data-cabinet-placement="{placement}"]').click()
        status = workbench.locator('[data-cabinet-status]')
        expect(status).to_have_attribute('data-outcome', outcome)
        expect(workbench.locator('[data-cabinet-path]')).to_have_count(1 if placement == 'wall' else 0)
        if placement == 'wall':
            expect(status).to_contain_text('8.12 m')
        else:
            page.once('dialog', lambda dialog: dialog.dismiss())
            workbench.locator('[data-cabinet-workspace]').click()
            expect(status).to_be_visible()
        accept = lambda dialog: dialog.accept()
        page.on('dialog', accept)
        workbench.locator('[data-cabinet-workspace]').click()
        page.remove_listener('dialog', accept)
        expected = 'Route to the spot: 8.1 m' if placement == 'wall' else 'No route reaches that spot'
        expect(studio.locator('#status')).to_contain_text(expected, timeout=30000)
        expect(studio.locator('#studio-workbench')).to_be_hidden()
        expect(studio.locator('#metric-distance')).to_have_text('8.1 m' if placement == 'wall' else '—')
        expect(studio.locator('#replay')).to_be_enabled(enabled=placement == 'wall')


def main():
    OUTPUT.mkdir(parents=True, exist_ok=True)
    with sync_playwright() as playwright:
        for engine in os.environ.get('WORLD_BROWSERS', 'chromium,webkit').split(','):
            args = ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'] if engine == 'chromium' else []
            executable = os.environ.get(f'PLAYWRIGHT_{engine.upper()}_PATH')
            with getattr(playwright, engine).launch(executable_path=executable, args=args) as browser:
                for width in (1360, 390):
                    for check in (cabinet, capture_kit):
                        label = f'{engine}-{width}-{check.__name__}'
                        with browser.new_context(viewport={'width': width, 'height': 844}, is_mobile=width == 390,
                                                 has_touch=width == 390, service_workers='block') as context:
                            page = context.new_page()
                            errors = []
                            page.on('pageerror', lambda error: errors.append(str(error)))
                            try:
                                check(page)
                                assert not errors, errors
                                print(f'PASS {label}', flush=True)
                            except Exception as error:
                                print(f'FAIL {label}: {error}; frames: {[frame.url for frame in page.frames]}', flush=True)
                                if not page.is_closed():
                                    try:
                                        page.screenshot(path=OUTPUT / f'{label}-failure.png', timeout=5000)
                                    except Exception as capture_error:
                                        print(f'Unable to capture {label}: {capture_error}', flush=True)
                                raise


if __name__ == '__main__':
    main()
