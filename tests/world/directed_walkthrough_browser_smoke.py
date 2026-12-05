"""Follow simulated handshake and refill encounters into source-bound shots and their video."""
import argparse
from functools import partial
from hashlib import sha256
import json
import os
from pathlib import Path
from tempfile import TemporaryDirectory
from threading import Thread

from playwright.sync_api import expect, sync_playwright

from splat_lamp_browser_smoke import download_bytes
from stereo_depth_browser_smoke import PUBLIC, QuietHandler, StaticServer

SHOT = 'Loading bay handoff'
NOTE = 'Review the two robots’ timing.'

# Compare glyph masks from the compositor to the same pixels in the decoded file.
# This catches a recorder that paints the full story but only encodes its opening frames.
def decoded_cues(file_input):
    return file_input.evaluate('''async input => {
      const url = URL.createObjectURL(input.files[0]);
      const video = document.createElement('video');
      video.muted = true;
      video.playsInline = true;
      video.style.cssText = 'position:fixed;bottom:0;left:0;width:2px;height:2px;pointer-events:none';
      document.body.append(video);
      const canvas = document.createElement('canvas');
      canvas.width = 1280;
      canvas.height = 720;
      const g = canvas.getContext('2d', {willReadFrequently: true});
      const matched = new Set();
      let callback, timer;
      try {
        await new Promise((resolve, reject) => {
          timer = setTimeout(() => reject(Error('Decoded preview timed out')), 45000);
          video.onended = resolve;
          video.onerror = () => reject(Error('Browser could not decode exported video'));
          const sample = () => {
            g.drawImage(video, 0, 0, canvas.width, canvas.height);
            for (const [text, cue] of Object.entries(window.tourCueMasks)) {
              if (matched.has(text)) continue;
              const pixels = g.getImageData(cue.x, cue.y, cue.width, cue.height).data;
              let shared = 0, total = 0;
              for (let i = 0; i < cue.mask.length; i++) {
                const bit = Number(pixels[i * 4 + 1] > 160);
                shared += bit * cue.mask[i];
                total += bit + cue.mask[i];
              }
              if (total && 2 * shared / total > 0.88) matched.add(text);
            }
            if (matched.size === Object.keys(window.tourCueMasks).length) resolve();
            else callback = video.requestVideoFrameCallback(sample);
          };
          callback = video.requestVideoFrameCallback(sample);
          video.src = url;
          video.play().catch(reject);
        });
        return Array.from(matched);
      } finally {
        clearTimeout(timer);
        video.cancelVideoFrameCallback(callback);
        video.pause();
        video.removeAttribute('src');
        video.load();
        video.remove();
        URL.revokeObjectURL(url);
      }
    }''')


def encounter(page, origin, folder):
    page.goto(origin + '/world/robot-handshake.html', wait_until='domcontentloaded')
    expect(page.locator('[data-ui="badge"]')).to_have_attribute('data-state', 'pass')
    page.get_by_text('Replay & compare policies', exact=True).click()
    page.get_by_label('Comparison policy').select_option('tight-delay')
    expect(page.locator('[data-evidence-original]')).to_have_text('PASS')
    expect(page.locator('[data-evidence-alternative]')).to_have_text('FAIL')
    path = folder / 'encounter.json'
    return path, json.loads(download_bytes(page, page.get_by_role('button', name='Download run evidence'), path))


def record_and_check(page, folder, path, require_video):
    record = page.locator('[data-tour-video]')
    supported = page.evaluate("""async () => {
      const {pickMime} = await import('./share-video.mjs');
      const {tourEncoderConfig} = await import('./camera-tour-encoder.mjs');
      return !!await tourEncoderConfig(1280, 720, 6_000_000) ||
        (typeof MediaRecorder === 'function' && !!HTMLCanvasElement.prototype.captureStream &&
        !!pickMime(type => MediaRecorder.isTypeSupported(type)));
    }""")
    if not supported:
        assert not require_video, 'Chromium desktop must export the actual video.'
        if record.is_enabled():
            record.click()
            expect(page.locator('[data-tour-status]')).to_contain_text('Recording stopped:')
        expect(page.locator('[data-tour-save-video]')).to_be_disabled()
        expect(page.locator('[data-tour-export]')).to_be_enabled()
        print('Browser has no supported encoder. Checked editable path availability.', flush=True)
        return
    # Observe calls on the recording compositor as well as verifying the exported media bytes.
    page.evaluate('''() => {
      window.tourCueMasks = {};
      const original = CanvasRenderingContext2D.prototype.fillText;
      CanvasRenderingContext2D.prototype.fillText = function(text, x, baseline, ...args) {
        const result = original.call(this, text, x, baseline, ...args);
        if (this.canvas.width === 1280 && this.canvas.height === 720 &&
            /Loading bay handoff|Simulated handshake · PASS|Inspection detail|Simulated refill · RETRY/.test(text) && !window.tourCueMasks[text]) {
          const width = Math.ceil(this.measureText(text).width) + 4;
          x = Math.floor(this.textAlign === 'right' ? x - width + 2 : x - 2);
          const y = Math.floor(baseline) - 27, height = 35;
          const pixels = this.getImageData(x, y, width, height).data;
          const mask = new Uint8Array(width * height);
          for (let i = 0; i < mask.length; i++) mask[i] = Number(pixels[i * 4 + 1] > 160);
          window.tourCueMasks[text] = {x, y, width, height, mask};
        }
        return result;
      };
    }''')
    record.click()
    page.wait_for_function("""() => !document.querySelector('[data-tour-save-video]').disabled ||
      document.querySelector('[data-tour-status]').textContent.startsWith('Recording stopped:')""", timeout=60_000)
    assert page.locator('[data-tour-save-video]').is_enabled(), page.locator('[data-tour-status]').inner_text()
    receipt = json.loads(download_bytes(page, page.locator('[data-tour-save-receipt]'), folder / 'video-receipt.json'))
    video = receipt['video']
    ext = 'mp4' if 'mp4' in video['type'] else 'webm'
    encoded = download_bytes(page, page.locator('[data-tour-save-video]'), folder / f'walkthrough.{ext}')
    assert video['bytes'] == len(encoded) > 2000, video
    assert video['sha256'] == sha256(encoded).hexdigest(), video
    if ext == 'mp4':
        assert encoded[4:8] == b'ftyp', 'Missing MP4 file-type header'
    else:
        assert encoded.startswith(b'\x1a\x45\xdf\xa3'), 'Missing WebM container header'
    assert receipt['source'] == path['source'] and receipt['keyframes'] == path['keyframes']
    cue = next(c for c in receipt['recording']['shotCues'] if c['name'] == SHOT)
    assert cue['handshake']['outcome'] == 'PASS' and cue['note'] == NOTE, cue
    refill = next(c['refill'] for c in receipt['recording']['shotCues'] if c.get('refill'))
    assert refill['origin'] == 'simulated' and refill['status'] == 'retry'
    review = page.locator('#tour-file-review')
    review.locator('summary').click()
    review.get_by_label('Recording receipt JSON').set_input_files(folder / 'video-receipt.json')
    media = review.get_by_label('Exported video')
    media.set_input_files(folder / f'walkthrough.{ext}')
    decoded = ' '.join(decoded_cues(media))
    assert all(cue in decoded for cue in (SHOT, 'Simulated handshake · PASS', 'Inspection detail', 'Simulated refill · RETRY')), decoded
    review.get_by_role('button', name='Check files').click()
    expect(review.get_by_role('status')).to_contain_text('Video matches the receipt')
    expect(review.get_by_role('listitem').filter(has_text=SHOT)).to_contain_text('Simulated PASS')
    expect(review.get_by_role('listitem').filter(has_text='Inspection detail')).to_contain_text('Simulated refill · RETRY')
    modified = bytearray(encoded)
    modified[-1] ^= 1
    media.set_input_files({'name': f'changed.{ext}', 'mimeType': 'video/' + ext, 'buffer': bytes(modified)})
    review.get_by_role('button', name='Check files').click()
    expect(review.get_by_role('status')).to_contain_text('Video differs')
    expect(review.get_by_role('listitem')).to_have_count(0)


def check_capture_ledger(page, folder, path):
    # Authored native-format ledger. These records exercise file and pose handling.
    source = path['source']
    fixture_hash = sha256(b'camera-test-fixture').hexdigest()
    camera = {'model': 'PINHOLE', 'params': [100, 100, 10, 10]}
    matrix = [[1, 0, 0, 0], [0, 1, 0, 0], [0, 0, 1, 0]]
    canonical = json.dumps([fixture_hash, fixture_hash, camera, matrix], separators=(',', ':'), sort_keys=True).encode()
    frame_id = sha256(b'brainsnn.camera-frame.v1\0' + canonical).hexdigest()
    ledger = {
        'schema': 'brainsnn.camera-frames.v1', 'metric_verified': False,
        'sources': [{'kind': 'image', 'name': 'fixture.jpg', 'sha256': fixture_hash}],
        'clouds': [{'name': 'output/' + source['name'], 'sha256': source['sha256'], 'bytes': source['bytes'],
                    'coordinate_frame': 'right-handed-y-up'}],
        'reconstruction': {'name': 'output/reconstruction.json', 'sha256': fixture_hash, 'bytes': 23},
        'frames': [{'frame_id': frame_id, 'camera': camera, 'cam_from_world': matrix, 'timestamp': None,
                    'origin': {'sourceIndex': 0, 'sourceWidth': 20, 'sourceHeight': 20,
                               'exifOrientation': 1, 'sourceToFramePixelCenter': None},
                    'image': {'name': 'fixture.jpg', 'sha256': fixture_hash, 'bytes': 24, 'width': 20, 'height': 20}}],
    }
    panel = page.locator('[data-tour-support]')
    panel.locator('summary').click()
    summary = panel.locator('[data-support-summary]')
    expect(summary).to_contain_text('unknown')
    file = panel.locator('[data-support-file]')
    raw = json.dumps(ledger).encode()
    file.set_input_files({'name': 'camera-frames.json', 'mimeType': 'application/json', 'buffer': raw})
    expect(panel.locator('[data-support-ledger]')).to_contain_text('matches the current asset')
    panel.locator('[data-support-distance]').fill('0.0001')
    expect(summary).to_contain_text('Capture gap')
    panel.locator('[data-support-angle]').fill('180')
    panel.locator('[data-support-distance]').fill('1000000')
    expect(summary).to_contain_text('Within tolerance')
    page.locator('[data-tour-name]').fill('Reframed view')
    expect(panel.locator('[data-support-shots]')).to_contain_text('Reframed view')
    report = json.loads(download_bytes(page, panel.get_by_role('button', name='Download coverage report'),
                                       folder / 'coverage.json'))
    assert report['ledgerFile']['sha256'] == sha256(raw).hexdigest()
    assert report['result']['supportedSamples'] == report['result']['sampleCount'] > 0
    page.locator('[data-tour-name]').fill(SHOT)
    ledger['clouds'][0]['sha256'] = fixture_hash
    file.set_input_files({'name': 'other.json', 'mimeType': 'application/json', 'buffer': json.dumps(ledger).encode()})
    expect(panel.locator('[data-support-ledger]')).to_contain_text('rejected')
    expect(summary).to_contain_text('unknown')
    expect(panel.locator('[data-support-export]')).to_be_disabled()
    panel.locator('summary').click()


def exercise(browser, origin, folder, width, engine):
    folder.mkdir(parents=True, exist_ok=True)
    page = browser.new_page(viewport={'width': width, 'height': 850}, has_touch=width < 500,
                            accept_downloads=True, reduced_motion='reduce')
    errors = []
    page.on('pageerror', lambda error: errors.append(str(error)))
    try:
        evidence_file, evidence = encounter(page, origin, folder)
        page.goto(origin + '/world/splat.html#camera-tour', wait_until='domcontentloaded')
        page.get_by_role('button', name='Open the practice reading room', exact=True).click()
        expect(page.locator('#viewer-status')).to_contain_text('Reading room ready')
        page.locator('[data-tour-interval]').fill('1')
        page.locator('[data-tour-draft]').click()
        shots = page.locator('[data-tour-shot]')
        assert shots.locator('option').count() >= 3
        shots.select_option('1')
        page.locator('[data-tour-name]').fill(SHOT)
        page.locator('[data-tour-note]').fill(NOTE)
        page.locator('[data-tour-evidence]').set_input_files(evidence_file)
        expect(page.locator('[data-tour-evidence-state]')).to_contain_text('PASS')
        page.locator('[data-tour-jump]').click()
        assert page.locator('#camera-tour').evaluate('el => el.scrollWidth <= el.clientWidth + 1')
        shots.select_option('2')
        refill = {'schema': 'brainsnn-refill-run/v1', 'origin': 'simulated', 'targetBay': 'Bay 2', 'atMs': 1000,
                  'references': {'vocMaxDelta': 30, 'fillMin': 100, 'fillMax': 150, 'referenceTempC': 22, 'tempToleranceC': 2},
                  'observations': [{'id': 'contact', 'source': 'dock', 'sense': 'touch', 'bay': 'Bay 2', 'atMs': 990,
                                    'value': {'seated': False}}]}
        page.locator('[data-tour-evidence]').set_input_files(
            {'name': 'refill.json', 'mimeType': 'application/json', 'buffer': json.dumps(refill).encode()})
        expect(page.locator('[data-tour-evidence-state]')).to_contain_text('Simulated refill · RETRY')
        expect(page.locator('[data-tour-checks]')).to_contain_text('Incomplete contact')
        assert json.loads(download_bytes(page, page.locator('[data-tour-save-evidence]'), folder / 'attached-refill.json')) == refill
        shots.select_option('1')
        path_file = folder / 'camera-path.json'
        path = json.loads(download_bytes(page, page.locator('[data-tour-export]'), path_file))
        assert path['provenance'] == 'authored' and path['physicalRobotValidated'] is False
        assert path['keyframes'][1]['shot'] == {'name': SHOT, 'note': NOTE, 'handshake': evidence}

        assert path['keyframes'][2]['shot']['refill'] == refill
        check_capture_ledger(page, folder, path)

        page.locator('[data-tour-detach]').click()
        detached = json.loads(download_bytes(page, page.locator('[data-tour-export]'), folder / 'detached.json'))
        assert not detached['keyframes'][1]['shot'].get('handshake')
        page.locator('[data-tour-clear]').click()
        page.locator('[data-tour-import]').set_input_files(path_file)
        expect(page.locator('[data-tour-play]')).to_be_enabled()
        shots.select_option('1')
        expect(page.locator('[data-tour-name]')).to_have_value(SHOT)
        expect(page.locator('[data-tour-note]')).to_have_value(NOTE)
        expect(page.locator('[data-tour-evidence-state]')).to_contain_text('PASS')
        page.locator('[data-tour-play]').click()
        expect(page.locator('[data-tour-stop]')).to_be_enabled()
        expect(page.locator('[data-tour-stop]')).to_be_disabled(timeout=30_000)
        expect(page.locator('[data-tour-status]')).to_contain_text('complete')
        if width >= 500:
            record_and_check(page, folder, path, require_video=engine == 'chromium')

        page.locator('[data-scan-example=studio]').click()
        expect(page.locator('#viewer-status')).to_contain_text('Empty studio ready')
        page.locator('[data-tour-import]').set_input_files(path_file)
        expect(page.locator('[data-tour-status]')).to_contain_text('rejected')
        expect(page.locator('[data-tour-play]')).to_be_disabled()
        if width < 500:
            page.get_by_text('Write a shot list', exact=True).click()
            script = page.locator('[data-tour-script]')
            submit = page.locator('[data-tour-apply-script]')
            script.fill('Wide 1s | Room entrance\nUnknown 2s')
            submit.click()
            expect(page.locator('[data-tour-status]')).to_contain_text('Line 2')
            expect(page.locator('[data-tour-export]')).to_be_disabled()
            script.fill('Wide 1s | Room entrance\nDetail 2s | Controller\nHold 1s | Review')
            submit.click()
            scripted = json.loads(download_bytes(page, page.locator('[data-tour-export]'), folder / 'scripted-path.json'))
            assert scripted['duration'] == 4
            assert [f['shot']['name'] for f in scripted['keyframes'][:3]] == ['Room entrance', 'Controller', 'Review']
            assert scripted['source'] != path['source']
        assert not errors, errors
        print(f'{engine} {width}px: saved encounter, same-run comparison, named shots, scoped replay and asset mismatch checked.', flush=True)
    finally:
        page.close()


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--out', type=Path)
    options = parser.parse_args()
    with StaticServer(('127.0.0.1', 0), partial(QuietHandler, directory=PUBLIC)) as server, TemporaryDirectory() as temp:
        Thread(target=server.serve_forever, daemon=True).start()
        try:
            with sync_playwright() as playwright:
                for engine in os.environ.get('WORLD_BROWSERS', 'chromium,webkit').split(','):
                    launch = {}
                    if engine == 'chromium':
                        launch['args'] = ['--use-angle=swiftshader', '--enable-unsafe-swiftshader']
                        if os.environ.get('CHROMIUM_EXECUTABLE'):
                            launch['executable_path'] = os.environ['CHROMIUM_EXECUTABLE']
                    browser = getattr(playwright, engine).launch(**launch)
                    try:
                        for width in (1024, 390):
                            exercise(browser, f'http://127.0.0.1:{server.server_port}',
                                     (options.out or Path(temp)) / f'{engine}-{width}', width, engine)
                    finally:
                        browser.close()
        finally:
            server.shutdown()


if __name__ == '__main__':
    main()
