"""Exercise location lookup and the shelf review round trip through the public UI."""
import argparse
from base64 import b64decode
from functools import partial
from hashlib import sha256
import json
import re
from pathlib import Path
from tempfile import TemporaryDirectory
from threading import Thread

from playwright.sync_api import expect, sync_playwright

from stereo_depth_browser_smoke import PUBLIC, QuietHandler, StaticServer


def save_review(page, directory):
    with page.expect_download() as saved:
        page.locator('#export-review').click()
    path = directory / saved.value.suggested_filename
    saved.value.save_as(path)
    return path, json.loads(path.read_bytes())


# An independent EAN-8 symbol for 96385074. White quiet zones flank its guard bars.
# The browser paints actual PNG pixels; the reader receives no digit metadata.
EAN8 = '101' + '0001011' + '0101111' + '0111101' + '0110111' + '01010' + '1001110' + '1110010' + '1000100' + '1011100' + '101'


def make_label_image(page):
    png = page.evaluate("""pattern => {
      const canvas = document.createElement('canvas');
      canvas.width = (pattern.length + 20) * 3;
      canvas.height = 72;
      const context = canvas.getContext('2d');
      context.fillStyle = 'white';
      context.fillRect(0, 0, canvas.width, canvas.height);
      context.fillStyle = 'black';
      [...pattern].forEach((bit, x) => {
        if (bit === '1') context.fillRect((x + 10) * 3, 8, 3, 56);
      });
      return canvas.toDataURL('image/png').split(',')[1];
    }""", EAN8)
    return {'name': 'shelf-photo.png', 'mimeType': 'image/png', 'buffer': b64decode(png)}


def check_panorama_seam(page):
    # A two-colour panorama makes both viewport rendering and image-coordinate
    # inversion observable independently of the app's projection functions.
    photo = {'name': 'stitched.svg', 'mimeType': 'image/svg+xml',
             'buffer': b'<svg xmlns="http://www.w3.org/2000/svg" width="480" height="240">'
                       b'<rect width="480" height="240" fill="red"/>'
                       b'<rect x="240" width="240" height="240" fill="blue"/></svg>'}
    page.locator('#source-file').set_input_files(photo)
    page.wait_for_function("document.querySelector('#still').naturalWidth === 480")
    page.locator('#frame-u').fill('0.97')
    page.locator('#frame-v').fill('0.5')
    page.locator('#panorama summary').click()
    page.locator('#pan-render').click()
    view = page.locator('#pan-view')
    expect(view).to_be_visible()
    expect(page.locator('#pan-angles')).to_contain_text('169.2')
    pixels = view.evaluate("""canvas => [0.5, 0.9].map(u => Array.from(
      canvas.getContext('2d').getImageData(Math.floor(canvas.width*u), canvas.height/2, 1, 1).data))""")
    assert pixels == [[0, 0, 255, 255], [255, 0, 0, 255]], pixels
    bounds = view.bounding_box()
    view.click(position={'x': bounds['width'] * 0.9, 'y': bounds['height'] / 2})
    expect(view).to_be_hidden()
    u = float(page.locator('#frame-u').input_value())
    v = float(page.locator('#frame-v').input_value())
    assert 0.035 < u < 0.055 and abs(v - 0.5) < 0.01, (u, v)


def exercise(browser, origin, width, directory):
    page = browser.new_page(viewport={'width': width, 'height': 850},
                            has_touch=width < 500, accept_downloads=True)
    errors = []
    page.on('pageerror', lambda exc: errors.append(str(exc)))
    try:
        page.goto(origin + '/world/shelf-inventory.html', wait_until='domcontentloaded')
        query = page.locator('#sku-query')
        result = page.locator('#lookup-result')
        query.fill('OAT-01')
        expect(result).to_contain_text('Dry goods')
        page.locator('#visit summary').click()
        page.locator('#visit-x').fill('4')
        page.locator('#visit-z').fill('1.5')
        calculate = page.get_by_role('button', name='Calculate simulated route')
        calculate.click()
        route = page.locator('#visit-result')
        expect(route).to_contain_text('Simulated travel')
        expect(route).to_contain_text('1.00 m from Dry goods')
        # Inside the mapped rack, the simulated cart has no traversable destination.
        page.locator('#visit-z').fill('2.5')
        calculate.click()
        expect(route).not_to_contain_text('Simulated travel')
        expect(route).not_to_be_empty()
        query.fill('TEA-02')
        expect(result).to_contain_text('Pending review')
        expect(route).to_be_empty()
        calculate.click()
        expect(route).to_contain_text('reviewed shelf')
        assert page.evaluate('document.documentElement.scrollWidth <= innerWidth + 1'), width

        # Scan an independently generated label, pick the suggestion, and review it.
        photo = make_label_image(page)
        page.locator('#source-file').set_input_files(photo)
        page.wait_for_function("document.querySelector('#still').naturalWidth === 261")
        page.locator('#scan').click()
        suggestion = page.locator('#suggestions').get_by_role('button', name=re.compile('96385074'))
        suggestion.click()
        expect(page.locator('#sku')).to_have_value('96385074')
        page.locator('#shelf-select').select_option(index=0)
        page.locator('#add-sighting').click()
        row = page.locator('#evidence-list li').filter(has_text='96385074').filter(has_text='Dry goods')
        expect(row).to_contain_text(re.compile('pending', re.I))
        query.fill('96385074')
        expect(result).to_contain_text(re.compile('pending|await|review', re.I))
        row.get_by_role('button', name='Open frame').click()
        row.get_by_role('button', name='Accept', exact=True).click()
        expect(row).to_contain_text(re.compile('accepted', re.I))

        path, review = save_review(page, directory)
        record = next(s for s in review['sightings'] if s['sku'] == '96385074')
        shelf = next(s for s in review['shelves'] if s['id'] == record['shelfId'])
        assert record['review'] == 'accepted' and record['timeS'] == 0, record
        assert record['sourceSha256'] == sha256(photo['buffer']).hexdigest(), record
        assert 0.4 < record['u'] < 0.6 and 0.4 < record['v'] < 0.6, record
        expect(result).to_contain_text(shelf['label'])

        # A product can have two displays. Keep both observations and require an
        # explicit destination before the cart planner can calculate a route.
        page.locator('#shelf-select').select_option('chilled')
        page.locator('#frame-u').fill('0.5')
        page.locator('#frame-v').fill('0.5')
        page.locator('#add-sighting').click()
        second = page.locator('#evidence-list li').filter(has_text='96385074').filter(has_text='Chilled goods')
        second.get_by_role('button', name='Open frame').click()
        second.get_by_role('button', name='Accept', exact=True).click()
        expect(result).to_contain_text('Multiple reviewed shelves')
        expect(page.locator('#visit-destination')).to_have_value('')
        calculate.click()
        expect(route).to_contain_text('Choose one reviewed shelf')
        page.locator('#visit-destination').select_option('chilled')
        page.locator('#visit-x').fill('9')
        page.locator('#visit-z').fill('3.5')
        calculate.click()
        expect(route).to_contain_text('1.00 m from Chilled goods')
        path, review = save_review(page, directory)
        assert len([s for s in review['sightings'] if s['sku'] == '96385074' and s['review'] == 'accepted']) == 2

        # Reopen in a fresh page so a cached Blob cannot mask a broken hash check.
        page.reload(wait_until='domcontentloaded')
        expect(page.locator('#still')).to_be_visible()
        page.locator('#import-review').set_input_files(path)
        row.get_by_role('button', name='Open frame').click()
        expect(page.locator('#reattach-file')).to_be_visible()
        wrong = {**photo, 'buffer': photo['buffer'][:-1] + bytes([photo['buffer'][-1] ^ 1])}
        page.locator('#reattach-file').set_input_files(wrong)
        expect(page.locator('#status')).to_contain_text(re.compile('differ|mismatch|match|hash', re.I))
        expect(page.locator('#still')).to_be_hidden()
        page.locator('#reattach-file').set_input_files(photo)
        expect(page.locator('#still')).to_be_visible()
        query.fill('96385074')
        expect(result).to_contain_text(shelf['label'])
        # Exercise timestamped walkthroughs with a real video from the public app.
        clip = PUBLIC / 'videos/coherence-demo-scrub.webm'
        page.locator('#source-file').set_input_files(clip)
        expect(page.locator('#clip')).to_be_visible()
        page.wait_for_function("document.querySelector('#clip').readyState >= 2")
        page.locator('#clip-time').fill('1')
        page.locator('#seek').click()
        page.wait_for_function("Math.abs(document.querySelector('#clip').currentTime - 1) < 0.05")
        page.locator('#sku').fill('VIDEO-LABEL')
        page.locator('#shelf-select').select_option(index=0)
        page.locator('#frame-u').fill('0.25')
        page.locator('#frame-v').fill('0.7')
        page.locator('#add-sighting').click()
        expect(page.locator('#evidence-list')).to_contain_text('VIDEO-LABEL')
        _, with_video = save_review(page, directory)
        video_sighting = next(s for s in with_video['sightings'] if s['sku'] == 'VIDEO-LABEL')
        assert abs(video_sighting['timeS'] - 1) < 0.05, video_sighting
        assert video_sighting['sourceSha256'] == sha256(clip.read_bytes()).hexdigest()
        assert video_sighting['review'] == 'pending'
        check_panorama_seam(page)
        assert not errors, errors
        print(f'Chromium {width}px: barcode review, media hash checks, JSON round trip video timestamps and panorama seam passed.', flush=True)
    finally:
        page.close()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--origin', help='Test an existing BrainSNN server')
    parser.add_argument('--chromium', help='Path to an existing Chromium binary')
    args = parser.parse_args()
    server = None
    try:
        origin = args.origin
        if not origin:
            server = StaticServer(('127.0.0.1', 0), partial(QuietHandler, directory=PUBLIC))
            Thread(target=server.serve_forever, daemon=True).start()
            origin = f'http://127.0.0.1:{server.server_port}'
        with TemporaryDirectory() as folder, sync_playwright() as pw:
            browser = pw.chromium.launch(executable_path=args.chromium, headless=True)
            try:
                for width in (1280, 390):
                    exercise(browser, origin.rstrip('/'), width, Path(folder))
            finally:
                browser.close()
    finally:
        if server:
            server.shutdown()
            server.server_close()


if __name__ == '__main__':
    main()
