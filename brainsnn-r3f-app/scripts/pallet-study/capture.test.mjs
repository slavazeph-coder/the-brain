import test from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {readFile, mkdtemp, rm} from 'node:fs/promises';
import {execFileSync} from 'node:child_process';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {reviewMove, pauseIndex} from '../../public/pallet-study/capture.mjs';

const sample = {durationSec: 61, startSec: 0, dropSec: 28, endSec: 60.2, distanceM: 40, loadKg: 800};

test('capture uses a complete cycle and retains only reviewed measurements', () => {
  const result = reviewMove({...sample, filename:'private.mov', address:'site'});
  assert.deepEqual(result, {manualSec:60.2, distanceM:40, loadKg:800,
    evidence:{source:'local-video', reviewed:true, durationSec:61, startSec:0,
      dropSec:28, endSec:60.2, dropMethod:'manual'}});
  assert.equal(reviewMove({...sample, startSec:2.1}).manualSec, 58.1);
});

test('rejects missing or unordered marks, bad durations, load and distance', () => {
  for (const value of [
    {startSec:-1}, {dropSec:0}, {endSec:0}, {dropSec:62}, {dropSec:NaN}, {durationSec:Infinity},
    {endSec:62}, {endSec:28}, {endSec:.7, dropSec:.4}, {distanceM:0}, {distanceM:Infinity},
    {loadKg:1.5}, {loadKg:0}, {loadKg:10001}, {endSec:3601, durationSec:3601}
  ]) assert.throws(() => reviewMove({...sample,...value}));
});

test('pause detection requires motion on both sides', () => {
  assert.equal(pauseIndex([5,6,6,8,0,8,9,8,9]), 4);
  for (const list of [[0,0,0,0,0], [6,6,6,6,6], [6,6,0,0,0], [.2,.5,0,.6,.4]])
    assert.equal(pauseIndex(list), null);
});

// CAPTURE_BROWSER=1 node --test capture.test.mjs   (requires ffmpeg and Playwright)
test('local preview, review, re-selection, invalidation and cleanup on a phone viewport',
  {skip: process.env.CAPTURE_BROWSER !== '1'}, async t => {
    const dir = await mkdtemp(join(tmpdir(), 'move-'));
    t.after(() => rm(dir, {recursive:true, force:true}));
    const path = join(dir, 'private.webm');
    execFileSync('ffmpeg', ['-v','error','-f','lavfi','-i','testsrc2=size=240x140:rate=10:duration=5',
      '-c:v','libvpx','-g','5','-threads','1',path]);
    const {chromium} = createRequire(import.meta.url)('playwright');
    const browser = await chromium.launch({executablePath:process.env.CHROMIUM_PATH,
      args:['--disable-dev-shm-usage','--disable-gpu']});
    t.after(() => browser.close());
    const page = await browser.newPage({viewport:{width:320,height:670},isMobile:true,hasTouch:true});
    page.setDefaultTimeout(6000);
    const errors = [], extraRequests = [];
    page.on('pageerror', e => errors.push(e.message));
    await page.route('**/*', async route => {
      const url = route.request().url();
      if (url === 'https://local.test/') return route.fulfill({contentType:'text/html', body:`
        <meta name="viewport" content="width=device-width,initial-scale=1">
        <link rel="stylesheet" href="capture.css"><main></main>
        <script type="module">
          import {mountCapture} from "/capture.mjs";
          window.results = []; window.revoked = 0;
          const revoke = URL.revokeObjectURL;
          URL.revokeObjectURL = url => { window.revoked++; revoke(url) };
          window.cleanup = mountCapture(document.querySelector('main'), v => results.push(v),
            {distanceM:36.5, loadKg:750});
        </script>`});
      if (url === 'https://local.test/capture.mjs' || url === 'https://local.test/capture.css')
        return route.fulfill({contentType:url.endsWith('mjs')?'text/javascript':'text/css',
          body:await readFile(new URL('../../public/pallet-study/'+url.split('/').pop(),import.meta.url))});
      extraRequests.push(url);
      return route.abort();
    });
    await page.goto('https://local.test/');
    const upload = page.locator('input[type=file]').last();
    assert.equal(await page.locator('input[type=file]').first().getAttribute('capture'),'environment');
    await upload.setInputFiles({name:'bad.mov',mimeType:'video/quicktime',buffer:Buffer.from('bad')});
    await page.getByText(/could not play/).waitFor();
    await upload.setInputFiles(path);
    const apply = page.locator('[data-apply]'), check = page.locator('input[type=checkbox]');
    await apply.waitFor();
    assert.equal(await page.locator('video').getAttribute('preload'), 'metadata');
    assert.equal(await page.locator('input[name=endSec]').inputValue(), '5');
    assert.ok(await apply.isDisabled());
    assert.equal(await page.evaluate(() => document.body.scrollWidth <= innerWidth),true);
    await page.locator('[data-suggest]').click();
    await page.locator('button[data-suggest]:has-text("Find a pause")').waitFor();
    await page.locator('video').evaluate(v => { v.currentTime = 2.5; });
    await page.locator('button[data-set=dropSec]').click();
    await check.check();
    assert.ok(await apply.isEnabled());
    await page.locator('input[name=endSec]').fill('1.7');
    assert.ok(!await check.isChecked() && await apply.isDisabled());
    await page.locator('input[name=endSec]').fill('4.8');
    await check.check();
    await apply.click();
    assert.deepEqual(await page.evaluate(() => results),[reviewMove({
      ...sample,durationSec:5,endSec:4.8,dropSec:2.5,distanceM:36.5,loadKg:750
    })]);
    await page.locator('[data-suggest]').click();
    await upload.setInputFiles(path);
    await apply.waitFor();
    assert.equal(await page.locator('input[name=dropSec]').inputValue(),'');
    assert.ok(await apply.isDisabled());
    await page.locator('[data-clear]').click();
    assert.equal(await page.locator('video').count(),0);
    await upload.setInputFiles(path);
    await apply.waitFor();
    await page.evaluate(() => cleanup());
    assert.equal(await page.evaluate(() => revoked),4);
    assert.deepEqual(errors,[]);
    assert.deepEqual(extraRequests,[]);
  });
