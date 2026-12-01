"""Exercise the schedule from the World Builder launcher with a synthetic doorway.

Build the web app first. WORLD_WEB_ROOT can select the dist directory.
Set WORLD_BROWSERS=chromium,webkit to run both engines.
Simulated schedule outcomes and operator-entered records do not qualify field work.
"""
import hashlib
import json
import os
import re
from functools import partial
from pathlib import Path
from tempfile import TemporaryDirectory
from threading import Thread

from playwright.sync_api import expect, sync_playwright

from stereo_depth_browser_smoke import PUBLIC, QuietHandler, StaticServer


FIXTURES = PUBLIC / 'world/fixtures'
SCENE = FIXTURES / 'work-schedule.scene.json'
CLOUD = FIXTURES / 'work-schedule.cloud.json'
SCHEDULE = FIXTURES / 'work-schedule.csv'


def upload(name, data):
    return {'name': name, 'mimeType': 'application/json', 'buffer': data}


def smoke(page, origin, directory, *, has_touch=False):
    errors, uploads = [], []
    page.on('pageerror', lambda error: errors.append(str(error)))
    page.on('request', lambda req: uploads.append(req.url) if req.method not in ('GET', 'HEAD') else None)
    page.goto(origin + '/world/?open=check-a-work-schedule')
    viewer = page.frame_locator('iframe[src="/world/facility.html?schedule=1"]')
    viewer.locator('#facility-example').click()
    review = viewer.locator('#scene-facility-review')
    expect(review).to_have_attribute('data-state', 'ready', timeout=30000)
    panel = viewer.locator('[data-work-schedule]')
    expect(panel).to_have_attribute('data-ready', 'true', timeout=30000)

    def activity(activity_id):
        return panel.locator(f'[data-ws-activity="{activity_id}"]')

    def action(name):
        return panel.locator(f'[data-ws-action="{name}"]')

    def outcomes(delivery, install, inspection):
        for key, status in zip(('delivery', 'install', 'inspection'), (delivery, install, inspection)):
            expect(activity(key)).to_have_attribute('data-status', status)

    def export(filename, button='export'):
        with page.expect_download() as ticket:
            action(button).click()
        path = directory / filename
        ticket.value.save_as(path)
        return json.loads(path.read_bytes())

    outcomes('working', 'waiting', 'working')
    expect(activity('delivery')).to_have_attribute('data-observed', 'unknown')
    baseline = export('original.json')['baseline']
    assert baseline['binding']['sceneSha256'] == hashlib.sha256(SCENE.read_bytes()).hexdigest()
    delivery = next(item for item in baseline['activities'] if item['id'] == 'delivery')
    door_id = delivery['componentIds'][0]

    # Click the location on the actual plan, then focus the shared 3D viewer.
    panel.locator(f'[data-ws-part="{door_id}"]').click()
    expect(panel.locator('[data-ws-inspector]')).to_contain_text(delivery['name'])
    action('focus').click()
    expect(viewer.locator(f'[data-facility-component="{door_id}"]')).to_have_attribute('aria-pressed', 'true')
    expect(viewer.locator('.facility-stage canvas,.facility-stage svg')).to_be_visible()

    action('close-doorway').click()
    outcomes('blocked', 'waiting', 'working')
    marker = viewer.locator(f'[data-workface-component="{door_id}"]')
    expect(marker).to_have_attribute('data-status', 'blocked')
    assert marker.evaluate('node => !node.hidden'), 'Focused doorway marker was stale after the plan changed'
    viewer.locator('.facility-stage').scroll_into_view_if_needed()
    expect(marker).to_be_visible()
    marker.click()
    expect(panel.locator('[data-ws-inspector]')).to_contain_text(delivery['name'])
    activity('install').click()
    expect(panel.locator('[data-ws-inspector]')).to_contain_text(delivery['name'])
    expect(activity('delivery')).to_have_attribute('data-observed', 'unknown')
    closed = export('closed.json')
    assert closed['baseline'] == baseline and len(closed['events']) == 1
    action('release-doorway').click()
    outcomes('working', 'waiting', 'working')
    released = export('released.json')
    assert released['baseline'] == baseline and len(released['events']) == 2
    assert released['events'][0] == closed['events'][0]
    action('previous').click()
    outcomes('blocked', 'waiting', 'working')
    action('next').click()
    outcomes('working', 'waiting', 'working')

    # Starting from the actual CSV and restoring the exported log reproduces the closure.
    panel.locator('[data-ws-input="csv"]').set_input_files(str(SCHEDULE))
    expect(panel.locator('[data-ws-message]')).to_contain_text(SCHEDULE.name)
    from_csv = export('csv.json')
    assert from_csv['baseline'] == baseline and not from_csv['events']
    panel.locator('[data-ws-input="replay"]').set_input_files(str(directory / 'closed.json'))
    outcomes('blocked', 'waiting', 'working')
    assert export('restored.json') == closed
    assert panel.evaluate('el => el.ownerDocument.documentElement.scrollWidth <= el.ownerDocument.documentElement.clientWidth + 1')

    # A field report and its acceptance can disagree with a simulated hold.
    # Keep both accounts, their sources and the unmodified baseline after date updates.
    def field(name):
        return panel.locator(f'[data-ws-field="{name}"]')

    panel.locator('.ws-events > summary').click()
    field('kind').select_option('observe')
    field('activityId').select_option('delivery')
    field('state').select_option('working')
    field('source').fill('Authored field note A')
    field('reason').fill('Crew started a delivery in this fixture.')
    action('record').click()
    expect(panel.locator('[data-ws-event-count]')).to_have_text('(2)')
    expect(activity('delivery')).to_have_attribute('data-observed', 'unknown')
    field('kind').select_option('review')
    field('decision').select_option('accepted')
    field('source').fill('Fixture reviewer B')
    field('reason').fill('The note names this crew and activity.')
    action('record').click()
    expect(activity('delivery')).to_have_attribute('data-observed', 'working')
    outcomes('blocked', 'waiting', 'working')
    field('kind').select_option('reschedule')
    field('activityId').select_option('inspection')
    field('start').fill('2026-12-03')
    field('finish').fill('2026-12-05')
    field('source').fill('Planner revision C')
    field('reason').fill('Inspector is due later this week.')
    action('record').click()
    outcomes('blocked', 'waiting', 'scheduled')
    revised = export('revised.json')
    assert revised['baseline'] == baseline
    assert [ev['kind'] for ev in revised['events']] == ['hold', 'observe', 'review', 'reschedule']
    panel.locator('.ws-transitions > summary').click()
    transitions = export('transitions.json', 'transitions')
    assert transitions['replaySha256'] == revised['sha256']
    assert transitions['binding'] == baseline['binding']
    hold_id = closed['events'][0]['id']
    step = next(step for step in transitions['steps'] if step['trigger'].get('eventId') == hold_id)
    assert {change['activityId']: change['after']['scenario'] for change in step['changes']} == {
        'delivery': 'blocked', 'install': 'waiting',
    }
    # Two trades at the same doorway share a marker. Selecting its waiting glyph
    # should identify the waiting trade even when the working activity was selected.
    shared_csv = SCHEDULE.read_bytes().rstrip() + (
        f'\npermit,Verify delivery,2026-11-30,2026-12-04,delivery,Superintendent,,Doorway,{door_id}\n'
    ).encode()
    panel.locator('[data-ws-input="csv"]').set_input_files({
        'name': 'shared-door.csv', 'mimeType': 'text/csv', 'buffer': shared_csv,
    })
    expect(panel.locator('[data-ws-message]')).to_contain_text('shared-door.csv')

    def inspect_and_reset(activate):
        activate(activity('delivery'))
        expect(activity('delivery')).to_have_attribute('aria-pressed', 'true')
        expect(marker).to_have_attribute('data-status', 'waiting')
        viewer.locator('.facility-stage').scroll_into_view_if_needed()
        activate(marker)
        expect(activity('permit')).to_have_attribute('aria-pressed', 'true')
        activate(viewer.locator('[data-facility-action="reset"]'))
        expect(panel.locator('[data-ws-activity][aria-pressed="true"]')).to_have_count(0)

    # An immediate reset must receive the entire pointer gesture even when the
    # marker opened the inspector in a different scroll position in this iframe.
    inspect_and_reset(lambda control: control.click())
    if has_touch:
        inspect_and_reset(lambda control: control.tap())

    # The geometry and IDs stay identical, but this is now a different file revision.
    viewer.locator('#facility-clear').click()
    expect(review).to_have_count(0)
    viewer.locator('#facility-scene-file').set_input_files(upload('reserialized-scene.json', b'\n' + SCENE.read_bytes()))
    viewer.locator('#facility-cloud-file').set_input_files(str(CLOUD))
    expect(review).to_have_attribute('data-state', 'ready', timeout=30000)
    panel.locator('[data-ws-input="replay"]').set_input_files(str(directory / 'closed.json'))
    expect(panel.locator('[data-ws-message]')).to_contain_text(re.compile('binding|revision|scene|source', re.I))
    expect(panel).not_to_have_attribute('data-ready', 'true')
    assert not errors, errors
    assert not uploads, uploads


def main():
    web_root = Path(os.environ.get('WORLD_WEB_ROOT', PUBLIC))
    with StaticServer(('127.0.0.1', 0), partial(QuietHandler, directory=web_root)) as server:
        thread = Thread(target=server.serve_forever, daemon=True)
        thread.start()
        try:
            origin = f'http://127.0.0.1:{server.server_port}'
            with sync_playwright() as p, TemporaryDirectory(prefix='world-schedule-') as temp:
                for engine in os.environ.get('WORLD_BROWSERS', 'chromium').split(','):
                    options = {}
                    if engine == 'chromium':
                        options['args'] = ['--enable-unsafe-swiftshader', '--use-gl=angle', '--use-angle=swiftshader']
                        if os.environ.get('PLAYWRIGHT_CHROMIUM_PATH'):
                            options['executable_path'] = os.environ['PLAYWRIGHT_CHROMIUM_PATH']
                    browser = getattr(p, engine).launch(**options)
                    try:
                        for width in (1280, 390):
                            page = browser.new_page(viewport={'width': width, 'height': 844},
                                                    has_touch=width == 390, accept_downloads=True)
                            try:
                                smoke(page, origin, Path(temp), has_touch=width == 390)
                                print(f'PASS {engine} {width}px: authored schedule, linked views, hold, release, CSV and replay')
                            finally:
                                page.close()
                    finally:
                        browser.close()
        finally:
            server.shutdown()
            thread.join()


if __name__ == '__main__':
    main()
