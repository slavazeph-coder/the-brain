"""Local browser check. Requires Python Playwright, Chromium and FFmpeg with libvpx."""
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from tempfile import TemporaryDirectory
from threading import Thread
import hashlib
import json
import math
import os
import subprocess

from playwright.sync_api import expect, sync_playwright

PUBLIC = Path(__file__).resolve().parents[2] / 'brainsnn-r3f-app/public'


def camera(x, y, z):
    # Pinhole projection independent of the browser implementation.
    a, b = 14 / math.sqrt(260), 8 / math.sqrt(260)
    depth = a * (y+10) + b * (9-z)
    return (480 + 752*(x-6)/depth, 270 + 752*((9-z)*a-(y+10)*b)/depth)


def markers(t):
    # Four marked forklift roof corners at the first frame, moving 0.5 m/s.
    return [camera(6+x*3.5+t*.5, 4+y*1.2, .96*2.2)
            for x, y in [(-.32, -.46), (.04, -.46), (.04, .46), (-.32, .46)]]


def make_clip(path):
    corners = [camera(x, y, z) for z in [0, 3] for x, y in [(0, 0), (12, 0), (12, 8), (0, 8)]]
    data = bytearray()
    for f in range(11):
        frame = bytearray([70]) * (960*540)
        for u, v in corners + markers(f/10):
            for y in range(-6, 7):
                for x in range(-6, 7):
                    frame[(round(v)+y)*960+round(u)+x] = 245 if (x >= 0) == (y >= 0) else 8
        data.extend(frame)
    subprocess.run(['ffmpeg', '-v', 'error', '-f', 'rawvideo', '-pix_fmt', 'gray', '-s', '960x540',
                    '-r', '10', '-i', '-', '-c:v', 'libvpx', '-b:v', '800k', '-pix_fmt', 'yuv420p',
                    str(path)], input=data, check=True)
    return corners


def exercise(page, url, directory):
    errors = []
    page.on('pageerror', lambda exc: errors.append(str(exc)))
    page.goto(url + '/world/industrial-planning.html?mode=dock&nosw=1')
    el = lambda key: page.locator('#dc-' + key)
    ds = lambda key: page.locator('[data-ds="' + key + '"]')
    page.set_default_timeout(12000)
    expect(el('accepted')).to_have_text('161 / 161')
    el('track').select_option('pallet-1')
    expect(el('accepted')).to_have_text('156 / 161')
    el('time').evaluate("el=>{el.value=51;el.dispatchEvent(new Event('input'))}")
    expect(el('quality')).to_have_text('Unknown')
    el('play').click()
    page.locator('#dock-tab').press('Home')
    expect(page.locator('#factory-panel')).to_be_visible()
    page.locator('#factory-tab').press('End')
    expect(el('play')).to_have_text('Play')
    for w in (320, 390, 1280):
        page.set_viewport_size({'width': w, 'height': 900})
        assert page.evaluate('document.documentElement.scrollWidth<=innerWidth+1')
    video = directory / 'marks.webm'
    corners = make_clip(video)
    el('new').click()
    ds('file').set_input_files(video)
    ds('id').fill('browser-test')
    ds('end').fill('1')
    ds('hz').fill('10')
    page.get_by_text('Enter pixel', exact=True).click()

    def mark(points):
        for u, v in points:
            ds('u').fill(str(u))
            ds('v').fill(str(v))
            ds('add').click()

    mark(corners)
    expect(ds('error')).to_contain_text('0.00 px RMS')
    ds('objects').click()
    mark(markers(0))
    ds('run').click()
    expect(el('source-title')).to_have_text('Local clip · landmarks')
    expect(el('accepted')).to_have_text('11 / 11')
    assert .35 < float(el('distance').inner_text().split()[0]) < .65
    el('play').click()
    expect(el('clock')).to_have_text('1.00 / 1.00 s')
    expect(el('play')).to_have_text('Play')
    expect(el('state')).to_be_empty()
    # A changed calibration must not mutate the already solved review.
    el('new').click()
    ds('camera').click()
    ds('undo').click()
    el('setup').locator('summary').first.click()
    el('exports').locator('summary').click()

    def download(key):
        with page.expect_download() as event:
            el(key).click()
        return event.value.path().read_bytes()

    raw = download('source')
    saved = json.loads(raw)
    assert len(saved['controls']) == 8
    assert saved['videoSha256'] == hashlib.sha256(video.read_bytes()).hexdigest()
    assert hashlib.sha256(raw).hexdigest() == json.loads(download('report'))['observationsSha256']
    expect(el('world')).to_be_disabled()
    el('scale').check()
    registered = json.loads(download('world'))
    assert registered['tracks'][0]['category'] == 'forklift'
    el('files').locator('summary').click()
    el('input').set_input_files({'name': 'data.json', 'mimeType': 'application/json', 'buffer': raw})
    expect(el('source-title')).to_have_text('Landmarks only')
    expect(el('scale')).not_to_be_checked()
    el('video').set_input_files({'name': 'other.webm', 'mimeType': 'video/webm', 'buffer': b'wrong'})
    expect(el('state')).to_contain_text('SHA-256 differs')
    el('video').set_input_files(video)
    expect(el('source-title')).to_have_text('Local clip · landmarks')
    el('input').set_input_files({'name': 'bad.json', 'mimeType': 'application/json', 'buffer': b'{}'})
    expect(el('state')).to_contain_text('Expected dock observations')
    expect(el('review')).to_be_hidden()
    expect(el('exports')).to_be_hidden()
    assert not errors, errors


if __name__ == '__main__':
    with ThreadingHTTPServer(('127.0.0.1', 0), partial(SimpleHTTPRequestHandler, directory=str(PUBLIC))) as server:
        Thread(target=server.serve_forever, daemon=True).start()
        with TemporaryDirectory() as tmp, sync_playwright() as playwright:
            browser = playwright.chromium.launch(executable_path=os.getenv('PLAYWRIGHT_CHROMIUM_EXECUTABLE'))
            try:
                exercise(browser.new_page(), f'http://127.0.0.1:{server.server_port}', Path(tmp))
                print('Dock replay browser checks passed.')
            finally:
                browser.close()
                server.shutdown()
