"""Opt-in end-to-end check with the pinned local model through the built site and a real worker."""
from contextlib import ExitStack
from hashlib import sha256
import json
import os
from pathlib import Path
import secrets
import subprocess
import sys
from tempfile import TemporaryDirectory

from playwright.sync_api import expect, sync_playwright

from asbuilt_hosted_browser_smoke import port, ready
from robotics.world_worker.deploy.railway.tenants import registry


ROOT = Path(__file__).resolve().parents[2]


def stop(process):
    process.terminate()
    try:
        process.wait(timeout=5)
    except subprocess.TimeoutExpired:
        process.kill()
        process.wait()


def check(page, site, passcode, photo, out):
    page.goto(site + '/world/facility.html?camera=1')
    page.locator('#facility-example').click()
    panel = page.locator('[data-site-camera]')
    expect(panel.locator('[data-sc-outcome]')).to_have_attribute('data-state', 'occupied-candidate', timeout=20000)
    panel.get_by_text('Process a photo or video', exact=True).click()
    form = panel.locator('[data-sc-process-form]')
    form.locator('[name=media]').set_input_files(photo)
    for key, value in {'cameraId':'trial-camera', 'viewId':'fixed-west', 'visitId':'software-trial',
                       'clock':'2026-12-01T09:00', 'credential':passcode}.items():
        form.locator('[name=' + key + ']').fill(value)
    form.locator('[name=consent]').check()
    form.get_by_role('button', name='Run detector').click()
    message = form.locator('[data-sc-job-status]')
    try:
        expect(message).to_have_text('Camera observations are ready for review.', timeout=90000)
    except AssertionError as error:
        raise AssertionError('Camera processing ended with ' + message.inner_text()) from error
    with page.expect_download() as saved:
        form.locator('[data-sc-save-output]').click()
    dest = out / 'site-camera-output.json'
    saved.value.save_as(dest)
    report = json.loads(dest.read_bytes())
    assert report['source']['sha256'] == sha256(photo.read_bytes()).hexdigest()
    assert report['source']['kind'] == 'image' and report['source']['name'] == photo.name
    assert report['model']['provider'] == 'CPUExecutionProvider' and len(report['frames']) == 1
    assert report['sampling'] == {'intervalSeconds':2, 'maxFrames':50}
    frame = report['frames'][0]
    expect(panel.locator('[data-sc-image]')).to_have_attribute('data-sha', frame['image']['sha256'])
    print(f"PASS raw owner upload, real WALDO inference, matching recording, displayed JPEG and downloaded "
          f"observations ({len(frame['detections'])} detections).", flush=True)


def main():
    model = Path(os.environ['WORLD_SITE_CAMERA_MODEL']).resolve(strict=True)
    with TemporaryDirectory(prefix='site-camera-http-') as tmp, ExitStack() as stack:
        root = Path(tmp)
        if os.getenv('WORLD_SITE_CAMERA_TEST_PHOTO'):
            photo = Path(os.environ['WORLD_SITE_CAMERA_TEST_PHOTO']).resolve(strict=True)
        else:
            from PIL import Image
            photo = root / 'authored-bay.png'
            Image.new('RGB', (320, 200), '#bbb9b0').save(photo)
        config = json.loads((ROOT / 'robotics/site_camera_detector/adapter.example.json').read_text())
        config[0].update(enabled=True, license_reviewed=True, command=[sys.executable,
            str(ROOT / 'robotics/world_worker/site_camera_job.py'), '--input-manifest', '{input_manifest}',
            '--model', str(model), '--provider', 'cpu'])
        config_path = root / 'adapters.json'
        config_path.write_text(json.dumps(config))
        passcode = secrets.token_urlsafe(20)
        tenants = root / 'tenants.json'
        tenants.write_text(json.dumps(registry({'WORLD_SITE_PASSCODE':passcode}, 20*1024**3, ['site-camera-detection'])))
        wp, sp = port(), port()
        while wp == sp:
            sp = port()
        site = f'http://127.0.0.1:{sp}'
        worker = f'http://127.0.0.1:{wp}'
        processes = [
            ([sys.executable, '-m', 'uvicorn', 'robotics.world_worker.app:create_app', '--factory',
              '--host','127.0.0.1','--port',str(wp),'--no-access-log'], ROOT,
             {'WORLD_WORKER_TOKEN':secrets.token_urlsafe(40),'WORLD_WORKER_DIR':str(root/'work'),
              'WORLD_ADAPTERS_FILE':str(config_path),'WORLD_TENANTS_FILE':str(tenants)}, worker+'/healthz'),
            (['node','dist/server.cjs'], ROOT/'brainsnn-r3f-app',
             {'NODE_ENV':'production','PORT':str(sp),'WORLD_WORKER_INTERNAL_URL':worker+'/',
              'WORLD_SITE_PASSCODE':passcode}, site+'/healthz')]
        for i, (cmd, cwd, env, probe) in enumerate(processes):
            log = stack.enter_context((root/f'server-{i}.log').open('wb'))
            proc = subprocess.Popen(cmd, cwd=cwd, env={**os.environ, **env}, stdout=log, stderr=log)
            stack.callback(stop, proc)
            ready(probe, proc)
        with sync_playwright() as p:
            for engine in os.environ.get('WORLD_BROWSERS', 'chromium').split(','):
                args = {'executable_path': os.environ.get('PLAYWRIGHT_'+engine.upper()+'_PATH')}
                browser = getattr(p, engine).launch(**args)
                try:
                    page = browser.new_page(viewport={'width':390,'height':844}, has_touch=True)
                    check(page, site, passcode, photo, root)
                finally:
                    browser.close()


if __name__ == '__main__':
    main()
