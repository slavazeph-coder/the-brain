"""Exercise live marker and manual corner tracking with a synthetic camera.

Only the permission prompt and video source are fixtures. The browser supplies
a real video track, and the page runs its own detector, pose solver, renderer
and track lifecycle. This cannot qualify a physical camera or site alignment.
"""
from functools import partial
from hashlib import sha256
import json
from math import cos, sin
import os
from threading import Thread
from zipfile import ZipFile

from playwright.sync_api import expect, sync_playwright

from stereo_depth_browser_smoke import PUBLIC, QuietHandler, StaticServer

CAMERA = """() => {
  const fixture = window.cameraFixture = {mode: 'deny', tracks: [], requests: []};
  navigator.mediaDevices.getUserMedia = async constraints => {
    fixture.requests.push(constraints);
    if (fixture.mode === 'deny') throw new DOMException('Camera denied', 'NotAllowedError');
    if (fixture.mode === 'pending') await new Promise(resolve => { fixture.release = resolve; });

    const {markerGrid} = await import('/world/field-ar-marker.mjs');
    const grid = markerGrid(), canvas = document.createElement('canvas');
    const width = canvas.width = 960, height = canvas.height = 540;
    const ctx = canvas.getContext('2d');
    // Independent perspective projection of a square target rotated about
    // its vertical axis. Express distance and offset in marker widths.
    const f = width / (2 * Math.tan(65 * Math.PI / 360));
    function project(i, j) {
      const x = i / grid.length - 0.5, y = j / grid.length - 0.5;
      const angle = fixture.mode === 'right' ? -0.27 : 0.27;
      const offset = fixture.mode === 'right' ? 0.7 : -0.7;
      const scale = f / (5 + x * Math.sin(angle));
      return [width / 2 + (offset + x * Math.cos(angle)) * scale, height / 2 + y * scale];
    }
    function fill(i, j, size, colour) {
      ctx.beginPath();
      ctx.moveTo(...project(i, j));
      ctx.lineTo(...project(i + size, j));
      ctx.lineTo(...project(i + size, j + size));
      ctx.lineTo(...project(i, j + size));
      ctx.closePath();
      ctx.fillStyle = colour;
      ctx.fill();
    }
    const stream = canvas.captureStream(15);
    const track = stream.getVideoTracks()[0];
    fixture.tracks.push(track);
    const timer = setInterval(() => {
      if (track.readyState === 'ended') return clearInterval(timer);
      if (fixture.mode === 'stalled') return;
      ctx.fillStyle = '#a3a3a3';
      ctx.fillRect(0, 0, width, height);
      if (fixture.mode === 'blank') return;
      if (fixture.mode === 'window') {
        // Four different L-shaped edges, with no printed target in view.
        const x = 240 + fixture.dx, y = 120 + fixture.dy;
        ctx.fillStyle = '#171717';
        ctx.fillRect(x, y, 480, 300);
        ctx.fillStyle = '#ededed';
        ctx.fillRect(x + 8, y + 8, 464, 284);
        if (fixture.cover) {
          ctx.fillStyle = '#a3a3a3';
          ctx.fillRect(x - 50, y - 50, 100, 100);
        }
        return;
      }
      fill(-1, -1, grid.length + 2, '#f8f8f8');
      grid.forEach((row, j) => row.forEach((black, i) => {
        if (black) fill(i, j, 1.03, '#0a0a0a');
      }));
      // A separate spot on the wall, 1.25 marker widths right of the
      // centre and half a marker width up. Never used by the pose solver.
      fixture.spot = project(1.75 * grid.length, 0);
      ctx.beginPath();
      ctx.arc(...fixture.spot, 6, 0, 2 * Math.PI);
      ctx.fillStyle = '#262626';
      ctx.fill();
    }, 50);
    return stream;
  };
}"""

# The source uses grayscale pixels only. Check the actual composite in
# addition to the state badge, so stale coloured geometry cannot linger.
COLOUR = """() => {
  const canvas = document.querySelector('#frame');
  const {data} = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height);
  let count = 0;
  for (let i = 0; i < data.length; i += 16) {
    if (Math.abs(data[i] - data[i + 1]) + Math.abs(data[i] - data[i + 2]) > 40) count++;
  }
  return count;
}"""


def check_zip(page):
    with page.expect_download() as saved:
        page.locator('#save').click()
    with ZipFile(saved.value.path()) as archive:
        assert archive.testzip() is None
        raw, marked = archive.read('frame.png'), archive.read('overlay.png')
        assert raw.startswith(b'\x89PNG') and marked.startswith(b'\x89PNG') and raw != marked
        review = json.loads(archive.read('review.json'))
        assert review['physicalAccuracyVerified'] is False and review['constructionApproved'] is False
        assert review['frame']['kind'] == 'camera' and review['method'] == 'square'
        assert review['observation']['errorMm'] < 6, review['observation']
        assert review['hashes'] == {
            name: sha256(archive.read(name)).hexdigest()
            for name in archive.namelist() if name != 'review.json'
        }
        pose = review['pose']
    # The frozen frame came from the left viewpoint, not the stalled one.
    # Recover its known orientation without calling the app's projection code.
    r = pose['rotation']
    assert len(r) == 9
    assert abs(r[0] - cos(.27)) < .02 and abs(r[6] - sin(.27)) < .02
    assert pose['rmsPx'] < 1, pose


def delay_setup_import(page, data):
    # Read a valid setup for this exact model, then hold delivery of its text.
    page.evaluate("""() => {
      delete cameraFixture.finishRead;
      const read = File.prototype.text;
      File.prototype.text = async function() {
        File.prototype.text = read;
        const value = await read.call(this);
        return new Promise(resolve => { cameraFixture.finishRead = () => resolve(value); });
      };
    }""")
    page.locator('#setup-file').set_input_files({
        'name': 'delayed.json', 'mimeType': 'application/json', 'buffer': data,
    })
    page.wait_for_function('typeof cameraFixture.finishRead === "function"')


def release_setup_import(page):
    page.evaluate("""async () => {
      cameraFixture.finishRead();
      await new Promise(resolve => setTimeout(resolve, 0));
    }""")
    expect(page.locator('#size')).to_have_value('0.16')
    expect(page.locator('#feature')).to_have_value('Wall spot')


def check_corners(page):
    tracking = page.locator('#tracking')
    view = page.locator('#frame')
    expect(tracking).to_have_attribute('data-state', 'demo')
    page.locator('#setup > summary').click()
    page.select_option('#reference', 'rectangle')
    page.locator('#size').fill('1.6')
    page.locator('#height').fill('1')
    page.locator('#settings button.primary').click()
    expect(page.locator('#alert')).to_be_hidden()
    page.evaluate("Object.assign(cameraFixture, {mode:'window', dx:0, dy:0})")
    page.locator('#camera').click()
    expect(tracking).to_have_attribute('data-state', 'searching')
    page.locator('#freeze').click()
    expect(tracking).to_have_attribute('data-state', 'photo')
    expect(view).to_have_attribute('data-overlay', 'off')
    corners = [[240, 120], [720, 120], [720, 420], [240, 420]]
    for x, y in corners:
        view.tap(position=view.evaluate("""(c, [x,y]) => ({
          x: x * c.clientWidth / 960, y: y * c.clientHeight / 540
        })""", [x, y]))
    expect(tracking).to_have_attribute('data-state', 'manual')
    page.locator('#follow').click()
    expect(tracking).to_have_text('Tracking corners')
    expect(view).to_have_attribute('data-overlay', 'on')
    assert page.evaluate('cameraFixture.tracks.map(t => t.readyState)') == ['ended', 'live']

    # Check the four painted registration dots against known screen motion,
    # independently of the app's reported pose and confidence.
    for dx, dy in [(0, 0), (14, -8), (28, -16)]:
        page.evaluate('([dx,dy]) => { Object.assign(cameraFixture, {dx,dy}); }', [dx, dy])
        page.wait_for_function("""points => {
          const ctx = document.querySelector('#frame').getContext('2d');
          return points.every(([x,y]) => {
            const [r,g,b] = ctx.getImageData(x,y,1,1).data;
            return r < 140 && g > 220 && b > 220;
          });
        }""", arg=[[x + dx, y + dy] for x, y in corners], timeout=2000)
        expect(tracking).to_have_attribute('data-state', 'tracking')
        expect(page.locator('#save')).to_be_disabled()

    # Losing only the top-left corner must end the entire fit and stream.
    page.evaluate('cameraFixture.cover = true')
    expect(tracking).to_have_attribute('data-state', 'lost', timeout=2000)
    expect(view).to_have_attribute('data-overlay', 'off')
    assert page.evaluate(COLOUR) == 0
    assert page.evaluate("cameraFixture.tracks.every(t => t.readyState === 'ended')")
    expect(page.locator('#follow')).to_be_hidden()
    for button in ('#save', '#image', '#freeze'):
        expect(page.locator(button)).to_be_disabled()


def check(browser, origin, exercise):
    page = browser.new_page(viewport={'width': 390, 'height': 844}, has_touch=True,
                            service_workers='block', reduced_motion='reduce')
    page.set_default_timeout(8000)
    errors, unexpected = [], []
    page.on('pageerror', lambda exc: errors.append(str(exc)))

    def local_reads(route):
        request = route.request
        if request.method not in ('GET', 'HEAD') or not request.url.startswith(origin + '/'):
            unexpected.append((request.method, request.url))
            route.abort()
        else:
            route.continue_()

    page.route('**/*', local_reads)
    page.add_init_script(f'({CAMERA})()')
    try:
        page.goto(origin + '/world/field-ar.html')
        exercise(page)
        assert page.evaluate('cameraFixture.requests.every(req => req.video && !req.audio)')
        assert not errors and not unexpected, (errors, unexpected)
    finally:
        page.close()


def check_marker(page):
    tracking = page.locator('#tracking')
    camera = page.locator('#camera')
    freeze = page.locator('#freeze')
    stop = page.locator('#stop')

    def source(mode):
        page.evaluate('mode => { cameraFixture.mode = mode; }', mode)

    def state(name, overlay, timeout=6000):
        expect(tracking).to_have_attribute('data-state', name, timeout=timeout)
        expect(page.locator('#frame')).to_have_attribute('data-overlay', overlay)
        if name in ('tracking', 'lost', 'frozen', 'idle'):
            for button in ('#save', '#image'):
                expect(page.locator(button)).to_be_enabled(enabled=name == 'frozen')
        assert page.evaluate('document.documentElement.scrollWidth <= innerWidth + 1'), name

    def ended(count):
        page.wait_for_function("""n => cameraFixture.tracks.length === n &&
          cameraFixture.tracks.every(track => track.readyState === 'ended')""", arg=count)

    state('demo', 'on')
    assert page.evaluate('cameraFixture.requests.length') == 0
    camera.click()
    state('error', 'off')
    expect(freeze).to_be_disabled()

    # A cancelled permission prompt must never reopen the camera on resolution.
    source('pending')
    camera.click()
    page.wait_for_function('typeof cameraFixture.release === "function"')
    stop.click()
    page.evaluate('cameraFixture.release()')
    ended(1)
    state('idle', 'off')

    # Applying newer coordinates must supersede an earlier setup import.
    page.locator('#setup > summary').click()
    with page.expect_download() as saved:
        page.locator('#save-setup').click()
    old = json.loads(saved.value.path().read_bytes())
    old['anchor']['size'] = .31
    delayed = json.dumps(old).encode()
    delay_setup_import(page, delayed)
    # The printed square is 160 mm wide, centred at (0, 1.7, .005).
    for key, value in [('feature', 'Wall spot'), ('px', '0.20'), ('py', '1.78'), ('pz', '0.005')]:
        page.locator('#' + key).fill(value)
    page.locator('#settings button.primary').click()
    release_setup_import(page)
    expect(page.locator('#alert')).to_be_hidden()
    source('left')
    camera.click()
    state('tracking', 'on')
    expect(freeze).to_be_enabled()
    assert page.evaluate(COLOUR) > 0, 'No overlay on the monochrome camera image'
    source('blank')
    state('lost', 'off')
    expect(freeze).to_be_disabled()
    assert page.evaluate(COLOUR) == 0, 'Overlay remained on an empty wall'

    # A stalled stream still has a valid last marker frame. Re-detecting the
    # same pixels must not keep the pose alive.
    source('right')
    state('tracking', 'on')
    source('stalled')
    state('lost', 'off', timeout=2000)
    expect(freeze).to_be_disabled()
    assert page.evaluate(COLOUR) == 0, 'Overlay remained after the video stalled'

    # Submitting unchanged settings must not turn the last stale video frame
    # into a registered still photo, even though the square is detectable.
    page.locator('#settings button.primary').click()
    state('idle', 'off')
    ended(2)
    source('left')
    camera.click()
    state('tracking', 'on')
    delay_setup_import(page, delayed)
    freeze.click()
    release_setup_import(page)
    state('frozen', 'on')
    ended(3)
    assert page.evaluate(COLOUR) > 0
    page.locator('#check').click()
    view = page.locator('#frame')
    spot = view.evaluate("""c => ({
      x: cameraFixture.spot[0] * c.clientWidth / 960,
      y: cameraFixture.spot[1] * c.clientHeight / 540
    })""")
    view.tap(position=spot)
    expect(page.locator('#offset')).to_contain_text('within')
    check_zip(page)
    source('right')
    camera.click()
    state('tracking', 'on')
    stop.click()
    ended(4)
    state('idle', 'off')
    expect(freeze).to_be_disabled()

    camera.click()
    state('tracking', 'on')
    page.evaluate("window.dispatchEvent(new Event('pagehide'))")
    ended(5)
    state('idle', 'off')


def main():
    server = StaticServer(('127.0.0.1', 0), partial(QuietHandler, directory=str(PUBLIC)))
    thread = Thread(target=server.serve_forever, daemon=True)
    thread.start()
    try:
        with sync_playwright() as playwright:
            browser = playwright.chromium.launch(executable_path=os.environ.get('PLAYWRIGHT_CHROMIUM_PATH'))
            try:
                for exercise in (check_marker, check_corners):
                    check(browser, f'http://127.0.0.1:{server.server_port}', exercise)
            finally:
                browser.close()
    finally:
        server.shutdown()
        server.server_close()
        thread.join()
    print('Synthetic field camera passed permission, marker and corner tracking, loss, stall, freeze and stop.')


if __name__ == '__main__':
    main()
