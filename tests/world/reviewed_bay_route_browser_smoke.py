"""Test the reviewed delivery-bay route comparison from the real browser entry, without a robot."""
from functools import partial
import os
from pathlib import Path
from tempfile import TemporaryDirectory
from threading import Thread

from playwright.sync_api import expect, sync_playwright

from site_camera_browser_smoke import DIST, download, json_input, open_example
from stereo_depth_browser_smoke import QuietHandler, StaticServer


WORLD = {
    'schema': 'brainsnn.world.v1', 'name': 'Authored delivery aisle', 'width': 12, 'depth': 8,
    'provenance': 'authored', 'scaleReviewed': False, 'mapReviewed': False,
    'start': {'x': 1, 'z': 4}, 'objects': [],
}


def register_overhead_zone(page, camera, directory):
    """The first truck's box center lies inside this polygon, but its bottom center lies outside."""
    def action(name):
        return camera.locator(f'[data-sc-action="{name}"]')

    outcome = camera.locator('[data-sc-outcome]')
    readout = camera.locator('[data-sc-anchor-readout]')
    anchor = camera.locator('[data-sc-anchor]')
    expect(readout).to_have_attribute('data-anchor', 'bottom-center')
    setup = camera.locator('[data-sc-setup]')
    if not setup.evaluate('details => details.open'):
        setup.locator('summary').click()
    action('draw').click()
    expect(anchor).to_have_value('bottom-center')
    for x, y in [(33, 45), (46, 45), (46, 60), (33, 60)]:
        camera.locator('[data-sc-point-x]').fill(str(x))
        camera.locator('[data-sc-point-y]').fill(str(y))
        action('point').click()
    action('save-zone').click()
    expect(outcome).to_have_attribute('data-state', 'unknown')
    v1_path = directory / 'bottom-zone.json'
    original = download(page, action('export-zone'), v1_path)
    assert original['schema'] == 'brainsnn.site-camera-zone.v1' and 'anchor' not in original

    action('edit-zone').click()
    anchor.select_option('box-center')
    action('save-zone').click()
    expect(readout).to_have_attribute('data-anchor', 'box-center')
    expect(outcome).to_have_attribute('data-state', 'occupied-candidate')
    v2_path = directory / 'overhead-zone.json'
    overhead = download(page, action('export-zone'), v2_path)
    assert overhead['schema'] == 'brainsnn.site-camera-zone.v2' and overhead['anchor'] == 'box-center'
    assert overhead['polygon'] == original['polygon']
    for path, method, state in [(v1_path, 'bottom-center', 'unknown'), (v2_path, 'box-center', 'occupied-candidate')]:
        camera.locator('[data-sc-file="zone"]').set_input_files(str(path))
        expect(readout).to_have_attribute('data-anchor', method)
        expect(outcome).to_have_attribute('data-state', state)


def confirm_example(page, origin, directory):
    schedule, camera = open_example(page, origin, direct=True)
    expect(camera.locator('[data-sc-outcome]')).to_have_attribute('data-state', 'occupied-candidate')
    register_overhead_zone(page, camera, directory)
    reviewer = camera.locator('[data-sc-reviewer]')
    reviewer.fill('Route rehearsal test')
    camera.locator('[data-sc-activity]').select_option('delivery')
    camera.locator('[data-sc-action="accept"]').click()
    path = directory / 'confirmed-camera-review.json'
    receipt = download(page, camera.locator('[data-sc-action="receipt"]'), path)
    assert receipt['decision'] == 'confirmed' and receipt['source']['kind'] == 'authored'
    assert receipt['zone']['anchor'] == 'box-center'
    camera.locator('[data-sc-action="route"]').click()
    attached = page.locator('[data-bay-route]')
    expect(attached.locator('[data-br-receipt]')).to_contain_text('Authored sighting')
    expect(attached.locator('[data-br-action="compare"]')).to_be_disabled()
    attached.locator('[data-br-area]').select_option(index=1)
    note = attached.locator('[data-br-template-note]')
    expect(note).to_contain_text('already blocked')
    expect(note).to_be_visible()
    width = attached.locator('[data-br-width]')
    width.fill(str(float(width.input_value()) / 2))
    expect(note).to_be_hidden()
    attached.locator('[data-br-action="close"]').click()
    expect(schedule.locator('[data-ws-activity="delivery"]')).to_have_attribute('data-status', 'working')
    expect(schedule.locator('[data-ws-activity="delivery"]')).to_have_attribute('data-observed', 'unknown')
    expect(schedule.locator('[data-ws-event-count]')).to_have_text('(0)')
    return path, receipt


def check(page, origin, directory):
    errors, writes = [], []
    page.on('pageerror', lambda error: errors.append(str(error)))
    page.on('request', lambda req: writes.append(req.url) if req.method not in ('GET', 'HEAD') else None)
    path, receipt = confirm_example(page, origin, directory)
    page.locator('#studio-workbench-close').click()
    page.locator('#files').set_input_files(json_input('delivery-aisle.json', WORLD))
    expect(page.locator('#world-title')).to_have_text(WORLD['name'])
    page.locator('[data-tab="world"]').click()
    page.locator('#scale-reviewed').check()
    page.locator('#map-reviewed').check()
    original = download(page, page.locator('[data-action="map-export"]'), directory / 'before.json')

    page.locator('[data-tab="test"]').click()
    page.locator('[data-action="bay-route"]').click()
    dialog = page.locator('[data-bay-route]')
    expect(dialog).to_be_visible()
    receipt_file = dialog.locator('[data-br-file]')
    receipt_file.set_input_files(json_input('changed-review.json', {**receipt, 'reviewer': 'Edited after review'}))
    expect(dialog.locator('[data-br-receipt]')).to_have_text('Receipt refused.')
    expect(dialog.locator('[data-br-action="compare"]')).to_be_disabled()
    receipt_file.set_input_files(str(path))
    expect(dialog.locator('[data-br-receipt]')).to_contain_text('Authored sighting')
    for key, value in [('x', '5'), ('z', '3'), ('width', '1'), ('depth', '2'),
                       ('goal-x', '11'), ('goal-z', '4')]:
        dialog.locator(f'[data-br-{key}]').fill(value)
    approved = dialog.locator('[data-br-approved]')
    compare = dialog.locator('[data-br-action="compare"]')
    expect(compare).to_be_disabled()
    approved.check()
    compare.click()
    baseline = dialog.locator('[data-br-result="baseline"]')
    closed = dialog.locator('[data-br-result="closed"]')
    expect(baseline).to_have_attribute('data-status', 'routed')
    expect(closed).to_have_attribute('data-status', 'routed')
    expect(dialog.locator('[data-br-path]')).to_have_count(2)
    export = dialog.locator('[data-br-action="download"]')
    rerouted = download(page, export, directory / 'detour.json')
    check_trial(rerouted, receipt, outcome='detour')

    # A transverse closure reaches both map boundaries. Reuse exactly the same robot, map and goal.
    dialog.locator('[data-br-z]').fill('0')
    dialog.locator('[data-br-depth]').fill('8')
    expect(compare).to_be_disabled()
    expect(export).to_be_hidden()
    approved.check()
    compare.click()
    expect(closed).to_have_attribute('data-status', 'unreachable')
    expect(dialog.locator('[data-br-path]')).to_have_count(1)
    blocked = download(page, export, directory / 'blocked.json')
    check_trial(blocked, receipt, outcome='blocked')
    for key in ('before', 'goal', 'start', 'robot', 'mapSha256'):
        assert rerouted[key] == blocked[key]
    dialog.locator('[data-br-action="close"]').click()

    page.locator('[data-tab="world"]').click()
    after = download(page, page.locator('[data-action="map-export"]'), directory / 'after.json')
    assert original == after, 'Temporary simulation closure or route changed the working map'
    assert not errors, errors
    assert not writes, writes


def check_trial(report, receipt, outcome):
    assert report['schema'] == 'brainsnn.site-camera-route-comparison.v1'
    assert report['outcome'] == outcome and report['mapProvenance'] == 'authored'
    assert report['sourceReviewSha256'] == receipt['receiptSha256']
    assert report['frameSha256'] == receipt['frame']['image']['sha256']
    assert report['scheduleSha256'] == receipt['scheduleSha256'] and report['activityId'] == 'delivery'
    assert report['sightingSourceKind'] == 'authored' and report['footprintSource'] == 'operator-placed-map-metres'
    assert report['physicalValidation'] is False and report['robotDispatched'] is False
    assert report['before']['status'] == 'routed' and report['before']['route']
    branch = report['after']
    if outcome == 'blocked':
        assert branch['status'] == 'unreachable' and branch['route'] == []
        assert branch['reason'] and branch['distanceM'] is None and report['distanceDeltaM'] is None
    else:
        assert branch['status'] == 'routed' and branch['route'] != report['before']['route']
        assert branch['distanceM'] > report['before']['distanceM'] and report['distanceDeltaM'] > 0


def main():
    web_root = Path(os.environ.get('WORLD_WEB_ROOT', DIST)).resolve()
    with StaticServer(('127.0.0.1', 0), partial(QuietHandler, directory=web_root)) as server, TemporaryDirectory() as temp:
        thread = Thread(target=server.serve_forever, daemon=True)
        thread.start()
        try:
            with sync_playwright() as playwright:
                for engine in os.environ.get('WORLD_BROWSERS', 'chromium,webkit').split(','):
                    engine = engine.strip()
                    options = {'args': ['--enable-unsafe-swiftshader', '--use-angle=swiftshader']} if engine == 'chromium' else {}
                    executable = os.environ.get(f'PLAYWRIGHT_{engine.upper()}_PATH')
                    if executable:
                        options['executable_path'] = executable
                    with getattr(playwright, engine).launch(**options) as browser:
                        for width in [1280, 390]:
                            page = browser.new_page(viewport={'width': width, 'height': 844}, has_touch=width == 390,
                                                    accept_downloads=True, reduced_motion='reduce')
                            directory = Path(temp) / f'{engine}-{width}'
                            directory.mkdir()
                            check(page, f'http://127.0.0.1:{server.server_port}', directory)
                            page.close()
                            print(f'PASS {engine} {width}px: confirmed receipt, detour, blocked route and unchanged baseline map', flush=True)
        finally:
            server.shutdown()
            thread.join()


if __name__ == '__main__':
    main()
