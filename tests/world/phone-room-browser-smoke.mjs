import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { readFile, stat } from 'node:fs/promises';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { extname, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { samplePhoneRoom, solvePhoneRoom, verifyPhoneRoom } from '../../brainsnn-r3f-app/public/world/phone-room.mjs';
import { verifySiteRehearsal } from '../../brainsnn-r3f-app/public/world/site-rehearsal.mjs';
import { exportPhoneRoomBlender } from '../../brainsnn-r3f-app/public/world/phone-room-blender.mjs';
import { exportPhoneRoomScene } from '../../brainsnn-r3f-app/public/world/phone-room-studio.mjs';
import { spatialEngineHash } from '../../brainsnn-r3f-app/public/world/spatial-engine.mjs';

const require = createRequire(new URL('../../brainsnn-r3f-app/package.json', import.meta.url));
const { chromium } = require('playwright');
const root = fileURLToPath(new URL('../../brainsnn-r3f-app/public/', import.meta.url));
const types = { '.html': 'text/html', '.mjs': 'application/javascript', '.js': 'application/javascript',
  '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml', '.woff2': 'font/woff2' };
const server = createServer(async (req, res) => {
  try {
    if (req.method !== 'GET') throw Error('Read-only fixture');
    const path = resolve(root, '.' + decodeURIComponent(new URL(req.url, 'http://local').pathname));
    if (!path.startsWith(root.endsWith(sep) ? root : root + sep) || !(await stat(path)).isFile()) throw Error('Not found');
    res.setHeader('Content-Type', types[extname(path)] || 'application/octet-stream');
    res.end(await readFile(path));
  } catch { res.statusCode = 404; res.end('Not found'); }
});
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const note = (page, hasText) => page.locator('#note').filter({ hasText }).waitFor();
async function download(page, id) {
  // Chromium can throttle a burst of ten downloads per second. Space
  // scripted clicks while still exercising each real download and its bytes.
  await new Promise(resolve => setTimeout(resolve, 120));
  const [file] = await Promise.all([page.waitForEvent('download'), page.locator('#' + id).click()]);
  return readFile(await file.path());
}
const json = async (page, id) => JSON.parse((await download(page, id)).toString('utf8'));
const open = (page, bundle) => page.locator('#file').setInputFiles({
  name: 'project.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(bundle))
});
async function checkWidth(page) {
  const { viewport, width } = await page.evaluate(() => ({ viewport: innerWidth, width: document.documentElement.scrollWidth }));
  assert.ok(width <= viewport + 1, 'Page overflows at ' + viewport + ' pixels, measured ' + width);
}

async function preview(page) {
  const pixels = await page.locator('#viewer canvas').evaluate(async canvas => {
    const gl = canvas.getContext('webgl2');
    if (!gl || gl.isContextLost()) throw Error('Missing WebGL2 context');
    await new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done)));
    const sample = document.createElement('canvas');
    sample.width = 80; sample.height = 54;
    const ctx = sample.getContext('2d');
    ctx.drawImage(canvas, 0, 0, sample.width, sample.height);
    const rgba = ctx.getImageData(0, 0, sample.width, sample.height).data;
    return Array.from(new Uint32Array(rgba.buffer));
  });
  assert.ok(new Set(pixels).size > 12, 'Empty WebGL room');
  return sha(Buffer.from(new Uint32Array(pixels).buffer));
}

async function example(page) {
  await note(page, 'Authored example');
  await page.locator('#glb:enabled').waitFor();
  const project = await json(page, 'save');
  const { input, report } = project;
  assert.deepEqual(input, samplePhoneRoom());
  assert.ok(verifyPhoneRoom(report, input).recomputed);
  assert.equal(report.world.mapReviewed, false);
  assert.equal(report.world.scaleReviewed, false);
  assert.equal(await page.locator('#dimensions tr').count(), report.dimensions.length);
  assert.equal(await page.locator('#cameras tr').count(), report.cameras.length);
  await checkWidth(page);
  const orbit = await preview(page);
  await page.locator('#match').click();
  const camera = await preview(page);
  assert.notEqual(camera, orbit, 'Match view must move the camera');
  await page.locator('#next').click();
  assert.equal(await page.locator('#scrub').inputValue(), '1');
  assert.notEqual(await preview(page), camera, 'Next frame must move the matched camera');
  await page.locator('#wire').click();
  assert.equal(await page.locator('#wire').getAttribute('aria-pressed'), 'true');

  // Camera mode hides some walls. They must all survive the GLB export.
  const studio = await json(page, 'studio');
  assert.deepEqual(studio, JSON.parse(JSON.stringify(exportPhoneRoomScene(report))));
  const glb = await download(page, 'glb');
  assert.equal(glb.toString('ascii', 0, 4), 'glTF');
  assert.equal(glb.readUInt32LE(4), 2);
  assert.equal(glb.readUInt32LE(8), glb.length);
  const model = JSON.parse(glb.toString('utf8', 20, 20 + glb.readUInt32LE(12)));
  assert.equal(model.meshes.length, studio.objects.length);
  const ids = model.nodes.map(node => node.extras?.id);
  for (const item of studio.objects) assert.ok(ids.includes(item.id), 'GLB missing ' + item.id);
  assert.deepEqual(await json(page, 'world'), report.world);
  assert.equal((await download(page, 'blender')).toString('utf8'), exportPhoneRoomBlender(report));
  const csv = (await download(page, 'csv')).toString('utf8').trim().split('\n');
  assert.equal(csv.length, report.dimensions.length + 1);
  assert.match(csv[0], /^id,value_m,basis,/);
  await page.locator('details:has(#download) summary').click();
  assert.deepEqual(await json(page, 'download'), input);
  await page.locator('#wire').click();
  await page.locator('#orbit').click();
  return project;
}

// Seekable, lossless VP9 WebM, 480×320 at 24 fps. A 60 px square lies at
// (210,130) on the same plane as four distinct checker corners. The entire
// pattern moves (+2,+1) px every six frames. With a 60 cm tile and f=300 px this
// is a 3.6 × 2.4 m rectangle viewed straight down from a height of 3 m.
const clip = Buffer.from(await readFile(new URL('./fixtures/phone-tile.webm.b64', import.meta.url), 'ascii'), 'base64');
const openClip = page => page.locator('#video').setInputFiles({ name: 'tile.webm', mimeType: 'video/webm', buffer: clip });
const corners = [[60, 40], [420, 40], [420, 280], [60, 280]];
async function walkthrough(page, touch) {
  await openClip(page);
  await note(page, 'Enter the reference width');
  assert.equal(await page.locator('#film button').count(), 8);
  for (const id of ['save', 'glb', 'world', 'studio', 'blender', 'rehearse'])
    assert.ok(await page.locator('#' + id).isDisabled(), 'Stale export ' + id);
  await page.locator('#size').fill('60');
  await page.locator('#focal').fill('300');
  await page.locator('#tile').click();
  await note(page, 'Proposed a high-contrast rectangle');
  assert.equal(await page.locator('#tool').inputValue(), 'corner');
  const canvas = page.locator('#marks');
  const { width, height } = await canvas.boundingBox();
  const scale = Math.min(width / 480, height / 320);
  async function mark(u, v) {
    const position = { x: width / 2 + (u - 240) * scale, y: height / 2 + (v - 160) * scale };
    if (touch) await canvas.tap({ position });
    else await canvas.click({ position });
  }
  for (const [u, v] of corners) await mark(u, v);
  await page.locator('#track').click();
  await note(page, /Suggested \d+ more views/);
  assert.match(await page.locator('#note').textContent(), /Suggested 7 more views/);
  assert.equal(await page.locator('#film button[data-used="true"]').count(), 8);
  await page.locator('#solve').click();
  await note(page, '8 camera views');
  const project = await json(page, 'save');
  const { input, report } = project;
  assert.ok(verifyPhoneRoom(report, input).recomputed);
  assert.deepEqual(input.source, { kind: 'video', sha256: sha(clip) });
  assert.equal(input.frames.length, 8);
  assert.equal(new Set(input.frames.map(f => f.pixelsSha256)).size, 8);
  assert.ok(Math.abs(report.areaM2 - 8.64) < 0.1, 'Incorrect floor scale');
  assert.equal(report.cameras.length, 8);
  for (const [i, frame] of input.frames.entries()) {
    assert.equal(frame.timeMs, 125 + 250 * i);
    assert.equal(frame.tile.length, 4);
    assert.equal(frame.marks.length, 4);
    for (const [j, mark] of frame.marks.entries()) {
      const [x, y] = corners[j];
      assert.ok(Math.hypot(mark.u - (x + 2 * i), mark.v - (y + i)) < 1.5, 'Feature drift in frame ' + (i + 1));
    }
    assert.ok(Math.abs(report.cameras[i].cameraToWorld[7] - 3) < .03, 'Incorrect camera height');
  }
  assert.equal(await page.locator('#accuracy').textContent(), 'Scale unchecked');
  await page.locator('#from').selectOption('P1');
  await page.locator('#to').selectOption('P2');
  await page.locator('#known').fill('3.6');
  await page.locator('#check').click();
  await page.locator('#accuracy').filter({ hasText: 'Within entered tolerance' }).waitFor();
  const checked = await json(page, 'save');
  assert.equal(checked.report.areaM2, report.areaM2, 'Independent check cannot change scale');
  assert.equal(checked.report.checks[0].withinTolerance, true);

  // Simulate losing sight of the tile in the last view. Four shared points
  // carry the earlier calibration into that view without claiming a new one.
  await page.locator('#film button').last().click();
  for (const { u, v } of checked.input.frames.at(-1).tile) {
    await mark(u, v);
    await page.locator('#remove').click();
  }
  await page.locator('#transfer').click();
  await note(page, 'to transfer scale');
  await page.locator('#solve').click();
  await note(page, '8 camera views');
  const transferred = await json(page, 'save');
  assert.ok(verifyPhoneRoom(transferred.report, transferred.input).recomputed);
  assert.deepEqual(transferred.input.frames.at(-1).ties, ['P1', 'P2', 'P3', 'P4']);
  assert.equal(transferred.report.cameras.at(-1).control, 'transferred');
  assert.equal(transferred.report.checks[0].withinTolerance, true);
  assert.match(await page.locator('#warnings').textContent(), /transferred scale/);
  await checkWidth(page);
  await page.locator('#exclude').click();
  await page.locator('#solve').click();
  await note(page,'7 camera views');
  const partial=await json(page,'save');
  assert.equal(partial.input.frames.length,7);
  assert.deepEqual(partial.editor.frames,[{...transferred.input.frames.at(-1),excluded:true}]);
  return {transferred,partial};
}

async function reopen(page, authored, {transferred:measured,partial}) {
  await open(page, authored);
  await note(page, 'Verified by reconstructing');
  const { reportSha256, ...body } = measured.report;
  assert.equal(spatialEngineHash(body), reportSha256);
  body.areaM2 += 1;
  await open(page, { input: measured.input, report: { ...body, reportSha256: spatialEngineHash(body) } });
  await note(page, 'report does not match');
  assert.deepEqual(await json(page, 'save'), authored, 'A rejected project cannot replace the active one');
  await open(page, partial);
  await note(page, 'Verified by reconstructing');
  assert.equal(await page.locator('#source').textContent(), 'Marks only');
  assert.ok(await page.locator('#tile').isDisabled());
  await openClip(page);
  await page.locator('#source').filter({ hasText: '480 × 320 px' }).waitFor();
  await note(page, '7 camera views');
  assert.equal(await page.locator('#film button').count(),8);
  await page.locator('#film button').last().click();
  assert.equal(await page.locator('#exclude').textContent(),'Include view');
  await page.locator('#exclude').click();
  await page.locator('#solve').click();
  await note(page, '8 camera views');
  assert.ok(await page.locator('#tile').isEnabled());
  assert.deepEqual(await json(page, 'save'), measured, 'Reattaching the same video preserves the marks');
}

async function handoff(page) {
  await page.locator('#example').click();
  await note(page, 'Authored example');
  await page.locator('#rehearse').click();
  await page.locator('#notice').filter({ hasText: 'Recomputed the marks' }).waitFor();
  assert.match(await page.locator('#route-state').textContent(), /Review required/);
  assert.equal(await page.evaluate(() => sessionStorage.getItem('brainsnn.phone-room.pending')), null);
  assert.ok(await page.locator('#phone-room-evidence').isVisible());
  assert.match(await page.locator('#phone-room-origin').textContent(), /-2\.5, -2\.5/);
  assert.match(await page.locator('#phone-room-checks').textContent(), /within entered tolerance/);
  const saved = await json(page, 'save');
  assert.deepEqual(saved.input.phoneRoom.input, samplePhoneRoom());
  assert.equal(verifySiteRehearsal(saved.report, saved.input).valid, true);
  await page.locator('#reset').click();
  assert.equal(await page.locator('#phone-room-evidence').isVisible(), false);
  await page.locator('#open').setInputFiles({name:'rehearsal.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(saved))});
  await page.locator('#notice').filter({hasText:'Verified by recomputing'}).waitFor();
  assert.ok(await page.locator('#phone-room-evidence').isVisible());
  assert.deepEqual(await json(page, 'save'), saved);
  const phoneProject = {input:saved.input.phoneRoom.input,report:solvePhoneRoom(saved.input.phoneRoom.input)};
  await page.locator('#open').setInputFiles({name:'phone-room.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(phoneProject))});
  await page.locator('#notice').filter({hasText:'Recomputed the marks'}).waitFor();
  assert.deepEqual((await json(page, 'save')).input.phoneRoom, saved.input.phoneRoom);
}

await new Promise(done => server.listen(0, '127.0.0.1', done));
const base = 'http://127.0.0.1:' + server.address().port;
let browser;
try {
  const executablePath = [process.env.BRAINSNN_CHROMIUM, process.env.CHROMIUM_PATH, '/usr/lib/chromium/chromium'].find(p => p && existsSync(p));
  browser = await chromium.launch({ headless: true, ...(executablePath ? { executablePath } : {}),
    args: ['--no-sandbox', '--enable-unsafe-swiftshader'] });
  for (const viewport of [{ width: 1440, height: 1000 }, { width: 390, height: 844 }]) {
    const phone = viewport.width === 390;
    const context = await browser.newContext({ viewport, isMobile: phone, hasTouch: phone, acceptDownloads: true });
    const page = await context.newPage(), errors = [], unexpected = [];
    page.setDefaultTimeout(15000);
    page.on('pageerror', error => errors.push(error.message));
    await context.route('**/*', route => {
      const req = route.request(), url = req.url();
      if (/^(blob|data):/.test(url) || (req.method() === 'GET' && url.startsWith(base + '/') && !url.startsWith(base + '/api/')))
        return route.continue();
      unexpected.push(req.method() + ' ' + url);
      return route.abort();
    });
    try {
      await page.goto(base + '/world/phone-room.html');
      const authored = await example(page);
      const measured = await walkthrough(page, phone);
      await reopen(page, authored, measured);
      await handoff(page);
      assert.deepEqual(errors, []);
      assert.deepEqual(unexpected, []);
      console.log('PASS', phone ? 'phone' : 'desktop', 'WebGL, exports, video tracking, dimension check, shared points, replay, tamper rejection and Site Rehearsal');
    } catch (error) {
      console.error(viewport, { errors, unexpected, note: await page.locator('#note').textContent({ timeout: 1000 }).catch(() => null) });
      throw error;
    } finally { await context.close(); }
  }
} finally {
  await browser?.close();
  server.closeAllConnections();
  await new Promise(done => server.close(done));
}
