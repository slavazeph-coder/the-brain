"""Spatial intent is a real route comparison, not an executable agent command."""
import json
import os
from playwright.sync_api import expect, sync_playwright

ORIGIN = os.environ.get('WORLD_SITE_URL', 'http://127.0.0.1:4180').rstrip('/')


def main():
    with sync_playwright() as p:
        for engine in os.environ.get('WORLD_BROWSERS', 'chromium,webkit').split(','):
            args = ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'] if engine == 'chromium' else []
            with getattr(p, engine).launch(args=args, executable_path=os.environ.get(f'PLAYWRIGHT_{engine.upper()}_PATH')) as browser:
                for width in (1360, 390):
                    with browser.new_context(viewport={'width': width, 'height': 844}, has_touch=width == 390,
                                             accept_downloads=True, service_workers='block') as ctx:
                        page = ctx.new_page()
                        page.goto(ORIGIN+'/world/spatial-intent.html', wait_until='domcontentloaded')
                        expect(page.locator('#intent-source')).to_contain_text('SHA-256', timeout=30000)
                        page.locator('#intent-x').fill('5')
                        page.locator('#intent-z').fill('4')
                        page.locator('#intent-preview').click()
                        expect(page.locator('#intent-outcome')).to_contain_text('Original: 8.12 m')
                        expect(page.locator('#intent-outcome')).to_contain_text('Proposal:')
                        with page.expect_download() as download:
                            page.locator('#intent-export').click()
                        receipt = json.loads(download.value.path().read_bytes())
                        assert receipt['comparison']['after']['status'] == 'unreachable'
                        assert receipt['candidate']['mapReviewed'] is False
                        assert receipt['hardwareCommandsIssued'] is False
                        assert page.locator('#intent-apply').is_hidden()
                        page.locator('#intent-action').select_option('add-box')
                        page.locator('#intent-x').fill('5')
                        page.locator('#intent-z').fill('4')
                        page.locator('#intent-text').fill('Add new equipment and compare the route.')
                        page.locator('#intent-preview').click()
                        expect(page.locator('#intent-export-map')).to_be_enabled(timeout=30000)
                        with page.expect_download() as candidate_download:
                            page.locator('#intent-export-map').click()
                        candidate = json.loads(candidate_download.value.path().read_bytes())
                        assert candidate['mapReviewed'] is False
                        assert candidate['objects'][-1]['id'] == 'proposed-box'
                        page.locator('#intent-action').select_option('note-object')
                        page.locator('#intent-text').fill('Inspect this cabinet.')
                        page.locator('#intent-preview').click()
                        expect(page.locator('#intent-outcome')).to_contain_text('service-cabinet')
                        page.locator('#intent-save-note').click()
                        expect(page.locator('#intent-notes')).to_contain_text('Inspect this cabinet.')
                        with page.expect_download() as saved:
                            page.locator('#intent-export-notes').click()
                        journal = json.loads(saved.value.path().read_bytes())
                        assert len(journal['notes']) == 1
                        page.reload(wait_until='domcontentloaded')
                        expect(page.locator('#intent-notes')).to_contain_text('Inspect this cabinet.', timeout=30000)
                        with page.expect_download() as context_download:
                            page.locator('#intent-context').click()
                        agent_context = json.loads(context_download.value.path().read_bytes())
                        assert agent_context['sourceSha256'] == journal['sourceSha256']
                        assert agent_context['hardwareCommandsAllowed'] is False
                        assert page.evaluate('document.documentElement.scrollWidth <= innerWidth+1')
                        # Exercise actual workspace bridge from the embedded workbench.
                        page.goto(ORIGIN+'/world/?open=spatial-intent', wait_until='domcontentloaded')
                        shell = 'iframe[title^="BrainSNN World Builder:"]'
                        page.wait_for_selector(f'{shell}, #studio-workbench', state='attached')
                        studio = page.frame_locator(shell) if page.locator(shell).count() else page
                        frame = studio.frame_locator('#studio-workbench-frame')
                        expect(frame.locator('#intent-source')).to_contain_text('Studio 01 / training floor', timeout=30000)
                        expect(frame.locator('#intent-source')).to_contain_text('SHA-256', timeout=30000)
                        expect(frame.locator('#intent-current')).to_be_visible()
                        expect(frame.locator('#intent-apply')).to_be_visible()
                        expect(frame.locator('#intent-object option[value="storage"]')).to_have_count(1)
                        expect(frame.locator('#intent-object option[value="service-cabinet"]')).to_have_count(0)
                        frame.locator('#intent-object').select_option('storage')
                        frame.locator('#intent-x').fill('15.5')
                        frame.locator('#intent-z').fill('4')
                        # The preceding gate now reaches the correct live map. The destination
                        # controls are in a collapsed native disclosure; exercise the real UI.
                        frame.get_by_text('Robot and destination', exact=True).click()
                        expect(frame.locator('#intent-gx')).to_be_visible()
                        frame.locator('#intent-gx').fill('2')
                        frame.locator('#intent-gz').fill('4')
                        frame.locator('#intent-text').fill('Move storage for review.')
                        frame.locator('#intent-preview').click()
                        expect(frame.locator('#intent-apply')).to_be_enabled(timeout=30000)
                        frame.locator('#intent-apply').click()
                        expect(studio.locator('#status')).to_contain_text('Review changed geometry', timeout=30000)
                        expect(studio.locator('#studio-workbench')).to_be_hidden()
                        updated = studio.locator('body').evaluate('(body) => body.ownerDocument.defaultView.brainsnnWorkspace.exportFactoryMap()')
                        storage = next(obj for obj in updated['objects'] if obj['id'] == 'storage')
                        assert updated['mapReviewed'] is False
                        assert abs(storage['x'] + storage['w'] / 2 - 15.5) < 1e-6
                        assert abs(storage['z'] + storage['d'] / 2 - 4) < 1e-6
                        # The applied map is published to the shared tab, but must stay unreviewed.
                        page.wait_for_function("JSON.parse(sessionStorage.getItem('brainsnn.space.v1') || 'null')?.world?.mapReviewed === false", timeout=10000)
                        page.goto(ORIGIN+'/world/spatial-intent.html', wait_until='domcontentloaded')
                        expect(page.locator('#intent-current')).to_be_visible(timeout=30000)
                        page.locator('#intent-current').click()
                        expect(page.locator('#intent-source')).to_contain_text('Studio 01 / training floor', timeout=30000)
                        expect(page.locator('#intent-source')).to_contain_text('review needed')
                        expect(page.locator('#intent-apply')).to_be_hidden()
                        print(f'PASS spatial intent {engine} {width}', flush=True)


if __name__ == '__main__':
    main()
