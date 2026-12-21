"""Local browser check. Requires Python Playwright, Chromium and FFmpeg with libvpx."""
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from tempfile import TemporaryDirectory
from threading import Thread
import os
import subprocess

from playwright.sync_api import expect, sync_playwright

PUBLIC = Path(__file__).resolve().parents[2] / 'brainsnn-r3f-app/public'


def make_clip(path, lost=False):
    # A high-contrast corner travels at 20 px/s, stops from 1.0 to 2.4 s
    # then continues. In the second fixture it disappears at 2.0 s.
    data = bytearray()
    for i in range(80):
        frame = bytearray(320 * 192)
        x = 64 + min(i, 20) + max(0, i - 48)
        if not lost or i < 40:
            for y in range(64, 112):
                frame[y*320+x:y*320+x+50] = bytes([255]) * 50
        data.extend(frame)
    subprocess.run(['ffmpeg', '-v', 'error', '-f', 'rawvideo', '-pix_fmt', 'gray', '-s', '320x192',
                    '-r', '20', '-i', '-', '-c:v', 'libvpx', '-b:v', '800k', '-pix_fmt', 'yuv420p',
                    str(path)], input=data, check=True)
    return path


def exercise(page, base, directory):
    errors, uploads = [], []
    page.on('pageerror', lambda e: errors.append(str(e)))
    page.goto(base + '/connect/replay/')
    page.locator('#evidence summary').click()
    clip = page.locator('#clip')
    file = clip.locator('input[type=file]')
    status = clip.get_by_role('status')
    mark = clip.locator('canvas')
    timeline = clip.get_by_role('slider')
    wait = page.locator('#settings [name=clearanceSeconds]')
    expect(wait).to_have_value('90')
    page.on('request', lambda r: uploads.append(r.url) if r.method != 'GET' else None)

    def start(video):
        file.set_input_files(video)
        expect(mark).to_be_visible()
        size = mark.bounding_box()
        track = clip.get_by_role('button', name='Track cart')
        expect(track).to_be_disabled()
        mark.click(position={'x': size['width'] * 64 / 320, 'y': size['height'] * 64 / 192})
        track.click()

    first = make_clip(directory / 'pause.webm')
    start(first)
    expect(timeline).to_be_visible(timeout=15000)
    expect(clip.locator('select')).to_contain_text('1.0 s – 2.4 s (1.4 s)')
    timeline.press('ArrowRight')
    expect(clip.locator('[data-time]')).to_have_text('1.2 s')
    assert page.evaluate('document.documentElement.scrollWidth <= innerWidth + 1')
    apply = clip.locator('[data-action=apply]')
    expect(apply).to_be_disabled()
    expect(wait).to_have_value('90')
    clip.get_by_role('checkbox').check()
    apply.click()
    expect(wait).to_have_value('1.4')
    expect(page.locator('[data-cart=blocked]')).to_have_attribute('aria-pressed', 'true')
    clip.get_by_role('button', name='Mark again').click()
    expect(status).to_contain_text('Tap')
    mark.press('ArrowRight')
    expect(clip.get_by_role('button', name='Track cart')).to_be_enabled()
    remove = clip.get_by_role('button', name='Remove clip')
    remove.click()
    assert clip.locator('video').get_attribute('src') is None

    start(make_clip(directory / 'lost.webm', lost=True))
    expect(timeline).to_be_visible(timeout=15000)
    expect(status).to_contain_text('Lost the mark at 2.0 s')
    expect(apply).to_be_hidden()
    expect(page.locator('[data-cart=unknown]')).to_have_attribute('aria-pressed', 'true')
    expect(page.locator('#state')).to_have_attribute('data-state', 'hold')
    expect(wait).to_have_value('1.4')
    remove.click()
    expect(page.locator('#state')).to_have_attribute('data-state', 'hold')
    file.set_input_files({'name': 'invalid.webm', 'mimeType': 'video/webm', 'buffer': b'invalid'})
    expect(status).to_contain_text('Could not decode')
    start(first)
    page.locator('#reset').click()
    expect(mark).to_be_hidden()
    assert clip.locator('video').get_attribute('src') is None
    expect(wait).to_have_value('90')
    assert not uploads, uploads
    assert not errors, errors


if __name__ == '__main__':
    with ThreadingHTTPServer(('127.0.0.1', 0), partial(SimpleHTTPRequestHandler, directory=str(PUBLIC))) as server:
        Thread(target=server.serve_forever, daemon=True).start()
        with TemporaryDirectory() as tmp, sync_playwright() as playwright:
            browser = playwright.chromium.launch(executable_path=os.getenv('PLAYWRIGHT_CHROMIUM_EXECUTABLE'))
            try:
                exercise(browser.new_page(viewport={'width': 375, 'height': 900}),
                         f'http://127.0.0.1:{server.server_port}', Path(tmp))
                print('Grace hotel clip checks passed.')
            finally:
                browser.close()
                server.shutdown()
