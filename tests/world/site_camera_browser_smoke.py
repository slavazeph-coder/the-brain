"""Exercise fixed-camera zone review through the built World Builder on desktop and phone."""
from functools import partial
import json
import os
from pathlib import Path
import re
from tempfile import TemporaryDirectory
from threading import Thread

from playwright.sync_api import expect, sync_playwright

from stereo_depth_browser_smoke import PUBLIC, QuietHandler, StaticServer
from workbench_browser_navigation import wait_for_workbench_document


DIST = PUBLIC.parent / 'dist'


def json_input(name, data):
    return {'name': name, 'mimeType': 'application/json', 'buffer': json.dumps(data).encode()}


def download(page, button, path):
    with page.expect_download() as event:
        button.click()
    event.value.save_as(path)
    return json.loads(path.read_bytes())


def open_example(page, origin, *, direct):
    launch = 'check-a-delivery-bay' if direct else 'check-a-work-schedule'
    mode = 'camera' if direct else 'schedule'
    page.goto(f'{origin}/world/?open={launch}', wait_until='domcontentloaded')
    target = f'/world/facility.html?{mode}=1'
    wait_for_workbench_document(page, target)
    viewer = page.frame_locator(f'iframe[src="{target}"]')
    button = viewer.locator('#facility-example')
    expect(button).to_have_text('Open delivery bay example' if direct else 'Open doorway schedule example')
    button.click()
    schedule = viewer.locator('[data-work-schedule]')
    expect(schedule).to_have_attribute('data-ready', 'true', timeout=30000)
    camera = schedule.locator('[data-site-camera]')
    if not camera.evaluate('details => details.open'):
        camera.locator('summary').first.click()
    if not direct:
        camera.locator('[data-sc-action="example"]').click()
    return schedule, camera


def smoke(page, origin, web_root, directory, phone, screenshot=None):
    errors, writes = [], []
    page.on('pageerror', lambda error: errors.append(str(error)))
    page.on('request', lambda req: writes.append(req.url) if req.method not in ('GET', 'HEAD') else None)
    schedule, camera = open_example(page, origin, direct=True)
    outcome = camera.locator('[data-sc-outcome]')
    frame = camera.locator('[data-sc-frame]')
    activity = schedule.locator('[data-ws-activity="delivery"]')
    event_count = schedule.locator('[data-ws-event-count]')

    def action(name):
        return camera.locator(f'[data-sc-action="{name}"]')

    def cannot_use(name):
        expect(camera.locator(f'[data-sc-action="{name}"]:visible:enabled')).to_have_count(0)

    def unaffected():
        expect(activity).to_have_attribute('data-observed', 'unknown')
        expect(activity).to_have_attribute('data-status', 'working')
        expect(event_count).to_have_text('(0)')

    # A truck in view is a candidate only when its position intersects the registered bay.
    expect(outcome).to_have_attribute('data-state', 'occupied-candidate', timeout=20000)
    expect(camera.locator('[data-sc-image]')).to_be_visible()
    expect(frame.locator('option')).to_have_count(3)
    if screenshot:
        camera.locator('[data-sc-image]').scroll_into_view_if_needed()
        page.screenshot(path=screenshot, animations='disabled')
    cannot_use('draft-hold')
    cannot_use('draft-report')
    unaffected()
    expect(camera.locator('[data-sc-box][data-matched="true"]')).to_have_count(1)
    for index, expected_boxes in [('1', 0), ('2', 1)]:
        frame.select_option(index)
        expect(camera.locator('[data-sc-box]')).to_have_count(expected_boxes)
        expect(camera.locator('[data-sc-box][data-matched="true"]')).to_have_count(0)
        expect(outcome).to_have_attribute('data-state', 'unknown')
        cannot_use('draft-hold')
        cannot_use('draft-report')
        unaffected()
    frame.select_option('0')

    fixture_path = web_root / 'world/fixtures/site-camera-example.json'
    evidence = json.loads(fixture_path.read_bytes())
    source = evidence['frames'][0]['image']
    assert source['width'] == 640 and source['height'] == 360
    expect(camera.locator('[data-sc-image]')).to_have_js_property('naturalWidth', source['width'])

    # Draw the bay with touch/pointer. Independently check the exported image-relative coordinates.
    camera.locator('[data-sc-setup] > summary').click()
    action('draw').click()
    camera.locator('[data-sc-area]').select_option(label='Delivery doorway')
    surface = camera.locator('[data-sc-overlay]')
    points = [(24, 31), (58, 31), (58, 84), (24, 84)]
    for x, y in points:
        bounds = surface.bounding_box()
        pos = {'x': round(bounds['width'] * x / 100), 'y': round(bounds['height'] * y / 100)}
        (surface.tap if phone else surface.click)(position=pos)
    action('save-zone').click()
    expect(outcome).to_have_attribute('data-state', 'occupied-candidate')
    zone_path = directory / 'saved-zone.json'
    zone = download(page, action('export-zone'), zone_path)
    assert len(zone['polygon']) == len(points)
    for (x, y), (px, py) in zip(zone['polygon'], points):
        assert abs(x - px / 100) < .02 and abs(y - py / 100) < .02, zone['polygon']

    # Numeric controls also handle keyboard-only setup.
    action('draw').click()
    for x, y in [(64, 31), (92, 31), (92, 85), (64, 85)]:
        camera.locator('[data-sc-point-x]').fill(str(x))
        camera.locator('[data-sc-point-y]').fill(str(y))
        action('point').press('Enter')
    action('save-zone').press('Enter')
    expect(outcome).to_have_attribute('data-state', 'unknown')
    frame.select_option('2')
    expect(outcome).to_have_attribute('data-state', 'occupied-candidate')
    camera.locator('[data-sc-file="zone"]').set_input_files(str(zone_path))
    expect(outcome).to_have_attribute('data-state', 'unknown')
    frame.select_option('0')
    expect(outcome).to_have_attribute('data-state', 'occupied-candidate')

    camera.locator('[data-sc-activity]').select_option('delivery')
    camera.locator('[data-sc-reviewer]').fill('Site review test')
    action('dismiss').click()
    dismissed = download(page, action('receipt'), directory / 'dismissed.json')
    assert dismissed['decision'] == 'dismissed'
    assert dismissed['sampling'] == evidence['sampling']
    cannot_use('draft-hold')
    unaffected()
    frame.select_option('1')
    frame.select_option('0')
    action('accept').click()
    cannot_use('draft-report')  # Authored observations cannot prefill a field report.
    unaffected()
    receipt = download(page, action('receipt'), directory / 'receipt.json')
    assert receipt['schema'] == 'brainsnn.site-camera-review.v1'
    assert receipt['decision'] == 'confirmed' and receipt['activityId'] == 'delivery'
    assert receipt['sampling'] == evidence['sampling']
    assert receipt['source']['kind'] == 'authored' and receipt['reviewer'] == 'Site review test'
    assert receipt['frame']['image']['sha256'] == source['sha256']
    action('draft-hold').click()
    unaffected()
    schedule.locator('[data-ws-action="record"]').click()
    expect(activity).to_have_attribute('data-status', 'blocked')
    expect(activity).to_have_attribute('data-observed', 'unknown')
    expect(schedule.locator('[data-ws-activity="install"]')).to_have_attribute('data-status', 'waiting')
    expect(schedule.locator('[data-ws-activity="inspection"]')).to_have_attribute('data-status', 'working')
    replay_path = directory / 'hold-replay.json'
    replay = download(page, schedule.locator('[data-ws-action="export"]'), replay_path)
    assert [event['kind'] for event in replay['events']] == ['hold']
    assert receipt['receiptSha256'] in replay['events'][0]['source']

    # Restore the exported hold from the original schedule entry point and preserve the field distinction.
    schedule, camera = open_example(page, origin, direct=False)
    schedule.locator('[data-ws-input="replay"]').set_input_files(str(replay_path))
    expect(schedule.locator('[data-ws-activity="delivery"]')).to_have_attribute('data-status', 'blocked')
    expect(schedule.locator('[data-ws-activity="delivery"]')).to_have_attribute('data-observed', 'unknown')
    assert download(page, schedule.locator('[data-ws-action="export"]'), directory / 'restored.json') == replay

    # Reject a valid calibration for another camera, and media that no longer matches its frame hash.
    message = camera.locator('[data-sc-message]')
    camera.locator('[data-sc-file="bundle"]').set_input_files(str(fixture_path))
    expect(message).to_contain_text('Frame hashes checked')
    camera.locator('[data-sc-file="zone"]').set_input_files(json_input('other-camera.json', {**zone, 'cameraId': 'other-camera'}))
    expect(message).to_contain_text(re.compile('camera|view|match', re.I))
    evidence['frames'][0]['image']['sha256'] = '0' * 64
    camera.locator('[data-sc-file="bundle"]').set_input_files(json_input('damaged-frame.json', evidence))
    expect(message).to_contain_text(re.compile('hash|sha|digest|integrity|checksum', re.I))
    cannot_use('draft-hold')
    assert camera.evaluate('e => e.ownerDocument.documentElement.scrollWidth <= e.ownerDocument.documentElement.clientWidth + 1')
    assert not errors, errors
    assert not writes, writes


def check_model_bundle(page, origin, path, directory):
    """Optional check with actual worker output. This tests the handoff, independent of field accuracy."""
    evidence = json.loads(path.read_bytes())
    assert evidence['source']['kind'] in ('image', 'video'), 'Supply a captured image or video inference bundle'
    schedule, camera = open_example(page, origin, direct=True)
    camera.locator('[data-sc-file="bundle"]').set_input_files(str(path))
    expect(camera.locator('[data-sc-message]')).to_contain_text('Frame hashes checked', timeout=30000)
    source = camera.locator('[data-sc-source]')
    expect(source).to_contain_text('Camera observation')
    # Find one category returned by the genuine detector, at its recorded extraction threshold.
    first = evidence['frames'][0]
    assert first['detections'], 'The optional positive handoff check needs a detection on its first frame'
    detected = first['detections'][0]
    setup = camera.locator('[data-sc-setup]')
    if not setup.evaluate('details => details.open'):
        setup.locator('summary').click()
    camera.locator('[data-sc-action="draw"]').click()
    camera.locator('[data-sc-area]').select_option('Delivery doorway')
    camera.locator('[data-sc-threshold]').fill(str(evidence['model']['minScore']))
    camera.locator(f'[data-sc-classes] input[value="{detected["label"]}"]').check()
    for x, y in [(0, 0), (100, 0), (100, 100), (0, 100)]:
        camera.locator('[data-sc-point-x]').fill(str(x))
        camera.locator('[data-sc-point-y]').fill(str(y))
        camera.locator('[data-sc-action="point"]').click()
    camera.locator('[data-sc-action="save-zone"]').click()
    expect(camera.locator('[data-sc-outcome]')).to_have_attribute('data-state', 'occupied-candidate')
    camera.locator('[data-sc-reviewer]').fill('Browser contract test')
    camera.locator('[data-sc-action="accept"]').click()
    receipt = download(page, camera.locator('[data-sc-action="receipt"]'), directory / 'model-receipt.json')
    assert receipt['source'] == evidence['source'] and receipt['model'] == evidence['model']
    assert receipt['sampling'] == evidence['sampling']
    assert receipt['frame']['image']['sha256'] == first['image']['sha256']
    camera.locator('[data-sc-action="draft-report"]').click()
    expect(schedule.locator('[data-ws-field="kind"]')).to_have_value('observe')
    expect(schedule.locator('[data-ws-field="state"]')).to_have_value('unknown')
    form_source = schedule.locator('[data-ws-field="source"]')
    expect(form_source).to_have_value(re.compile(receipt['receiptSha256']))
    camera.locator('[data-sc-action="example"]').click()
    expect(camera.locator('[data-sc-source]')).to_contain_text('Authored example')
    expect(form_source).to_have_value('')
    expect(schedule.locator('[data-ws-event-count]')).to_have_text('(0)')
    expect(schedule.locator('[data-ws-activity="delivery"]')).to_have_attribute('data-observed', 'unknown')
    print(f'PASS actual detector handoff from {evidence["model"]["provider"]}: receipt and unrecorded field draft', flush=True)


def main():
    web_root = Path(os.environ.get('WORLD_WEB_ROOT', DIST)).resolve()
    with StaticServer(('127.0.0.1', 0), partial(QuietHandler, directory=web_root)) as server, TemporaryDirectory() as temp:
        thread = Thread(target=server.serve_forever, daemon=True)
        thread.start()
        try:
            with sync_playwright() as playwright:
                for engine in os.getenv('WORLD_BROWSERS', 'chromium,webkit').split(','):
                    engine = engine.strip()
                    options = {'args': ['--use-angle=swiftshader', '--enable-unsafe-swiftshader']} if engine == 'chromium' else {}
                    binary = os.environ.get(f'PLAYWRIGHT_{engine.upper()}_PATH')
                    if binary:
                        options['executable_path'] = binary
                    with getattr(playwright, engine).launch(**options) as browser:
                        for width in [1280, 390]:
                            page = browser.new_page(viewport={'width': width, 'height': 844}, has_touch=width == 390,
                                                    reduced_motion='reduce', accept_downloads=True)
                            output = Path(os.environ.get('WORLD_SITE_CAMERA_OUT', temp)) / f'{engine}-{width}'
                            output.mkdir(parents=True, exist_ok=True)
                            screenshot = output / 'bay.png' if 'WORLD_SITE_CAMERA_OUT' in os.environ else None
                            smoke(page, f'http://127.0.0.1:{server.server_port}', web_root, output, width == 390, screenshot)
                            model_path = os.getenv('WORLD_SITE_CAMERA_EVIDENCE')
                            if model_path and width == 1280:
                                check_model_bundle(page, f'http://127.0.0.1:{server.server_port}', Path(model_path), output)
                            page.close()
                            print(f'PASS {engine} {width}px: zone, candidate review, authored hold, frame hashes and replay', flush=True)
        finally:
            server.shutdown()
            thread.join()


if __name__ == '__main__':
    main()
