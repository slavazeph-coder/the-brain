import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { extname, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { verifySiteRehearsal } from '../../brainsnn-r3f-app/public/world/site-rehearsal.mjs';

// Exercise the production bundle over HTTP, including actual WebGL and exports.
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
await new Promise(done => server.listen(0, '127.0.0.1', done));
const base = 'http://127.0.0.1:' + server.address().port;
const screenshot = process.env.SITE_SCREENSHOT;

async function download(page, selector) {
  const [file] = await Promise.all([page.waitForEvent('download'), page.locator(selector).click()]);
  return { name: file.suggestedFilename(), bytes: await readFile(await file.path()) };
}
async function checkWidth(page, stage) {
  const dimensions = await page.evaluate(() => ({ viewport: innerWidth, width: document.documentElement.scrollWidth }));
  assert.ok(dimensions.width <= dimensions.viewport + 1, stage + ' page overflow ' + JSON.stringify(dimensions));
}
async function scene(page) {
  const canvas = page.locator('#viewer canvas');
  await canvas.waitFor();
  return canvas.evaluate(async element => {
    const gl = element.getContext('webgl2');
    if (!gl || gl.isContextLost()) throw Error('Missing or lost WebGL2 context.');
    // Sample the actual frame after render. An empty HTML canvas alone cannot pass.
    await new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done)));
    const sample = document.createElement('canvas');
    sample.width = 64; sample.height = 40;
    const ctx = sample.getContext('2d');
    ctx.drawImage(element, 0, 0, sample.width, sample.height);
    const pixels = ctx.getImageData(0, 0, sample.width, sample.height).data;
    if (new Set(new Uint32Array(pixels.buffer)).size < 16) throw Error('The 3D hall did not render.');
    return Array.from(pixels);
  });
}
const difference = (a, b) => a.reduce((n, v, i) => n + Math.abs(v - b[i]), 0) / a.length;
function verifyGLB(file, required = ['V-101', 'V-102', 'T-201', 'OUT-201']) {
  assert.match(file.name, /\.glb$/i);
  const bytes = file.bytes;
  assert.equal(bytes.toString('ascii', 0, 4), 'glTF');
  assert.equal(bytes.readUInt32LE(4), 2);
  assert.equal(bytes.readUInt32LE(8), bytes.length);
  assert.equal(bytes.toString('ascii', 16, 20), 'JSON');
  const end = 20 + bytes.readUInt32LE(12);
  const doc = JSON.parse(bytes.toString('utf8', 20, end));
  assert.equal(doc.asset.version, '2.0');
  assert.ok(doc.meshes.length >= 9 && doc.buffers[0].byteLength > 0);
  assert.equal(bytes.toString('ascii', end + 4, end + 8), 'BIN\0');
  assert.equal(end + 8 + bytes.readUInt32LE(end), bytes.length);
  for (const name of required) {
    assert.ok(doc.nodes.some(node => node.name === name), 'Missing exported equipment ' + name);
  }
  return doc;
}

let browser;
try {
  const executablePath = [process.env.BRAINSNN_CHROMIUM, process.env.CHROMIUM_PATH, '/usr/lib/chromium/chromium'].find(p => p && existsSync(p));
  browser = await chromium.launch({ headless: true, ...(executablePath ? { executablePath } : {}),
    args: ['--no-sandbox', '--enable-unsafe-swiftshader'] });
  for (const viewport of [{ width: 1440, height: 1000 }, { width: 390, height: 844 }]) {
    const context = await browser.newContext({ viewport, acceptDownloads: true });
    const page = await context.newPage(), errors = [], external = [], mutations = [];
    const picture = viewport.width === 390 ? 'phone' : 'desktop';
    page.on('pageerror', error => errors.push(error.message));
    context.on('request', req => { if (!['GET', 'HEAD'].includes(req.method())) mutations.push(req.url()); });
    await context.route('**/*', route => {
      const url = route.request().url();
      if (url.startsWith(base + '/') || /^(blob|data):/.test(url)) return route.continue();
      external.push(url); return route.abort();
    });
    const flow = text => page.locator('#flow').filter({ hasText: text }).waitFor();
    const valve = page.locator('#toggle-valve'), asset = page.locator('#asset');
    const tag = value => page.locator('#diagram [data-tag="' + value + '"]');
    try {
      await page.goto(base + '/world/site-rehearsal.html');
      await flow('1 of 1');
      assert.equal(await asset.inputValue(), 'V-101');
      await checkWidth(page, 'Initial');
      const orbit = await scene(page);
      if (screenshot) await page.screenshot({ path: screenshot + '-' + picture + '.png', fullPage: true });
      await page.locator('#walk').click();
      const walk = await scene(page);
      assert.ok(difference(walk, orbit) > 3, 'Walk must materially change the rendered viewpoint.');
      await page.locator('#orbit').click();
      await page.locator('#pause').click();
      const solid = await scene(page);
      await page.locator('#xray').click();
      assert.equal(await page.locator('#xray').getAttribute('aria-pressed'), 'true');
      assert.ok(difference(solid, await scene(page)) > 0.1, 'X-ray must affect visible equipment.');
      await page.locator('#xray').click();

      // Follow a continuation across both sheets before changing valve states.
      await tag('T-201').click();
      assert.equal(await asset.inputValue(), 'T-201');
      await tag('OUT-201').waitFor();
      await tag('F-101').click();
      assert.equal(await asset.inputValue(), 'F-101');
      await tag('P-101').click();
      assert.equal(await asset.inputValue(), 'P-101');
      await tag('V-101').click();
      assert.equal(await asset.inputValue(), 'V-101');
      await valve.click();
      await flow('0 of 1');
      assert.equal(await page.locator('#diagram [data-active="true"]').count(), 0);
      await asset.selectOption('V-102');
      await valve.click();
      await flow('1 of 1');
      await page.locator('#diagram [data-from="V-102"][data-to="T-201"][data-highlighted="true"]').waitFor();
      await page.locator('#block').click();
      const reroute = page.locator('#route-state').filter({ hasText: 'Reroute' });
      await reroute.waitFor();
      await checkWidth(page, 'Rerouted');
      const saved = await download(page, '#save');
      const { input, report } = JSON.parse(saved.bytes.toString('utf8'));
      assert.equal(verifySiteRehearsal(report, input).valid, true);
      assert.equal(report.decision, 'reroute');
      assert.deepEqual(report.process.closed, ['V-101']);
      assert.ok(report.process.paths[0].tags.includes('V-102'));
      assert.ok(report.current.distance > report.baseline.distance);
      assert.equal(report.hardwareCommands, false);
      assert.equal(report.paidModelCalls, 0);
      await page.locator('#clear').click();
      await reroute.waitFor({ state:'hidden' });
      const open = (name, buffer) => page.locator('#open').setInputFiles({name, buffer, mimeType:'application/json'});
      // A client may provide a physical description of the temporary item.
      // Clearing that item must also drop only its own material/physics record.
      const described=structuredClone(input);
      described.attributes[input.additions[0].id]={material:'steel',massKg:75};
      await open('cart.json', Buffer.from(JSON.stringify(described)));
      await reroute.waitFor();
      await page.locator('#clear').click();
      await reroute.waitFor({state:'hidden'});
      const clean=JSON.parse((await download(page,'#save')).bytes.toString('utf8'));
      assert.deepEqual(clean.input.attributes,input.attributes);
      assert.deepEqual(clean.input.additions,[]);
      assert.equal(clean.report.decision,'baseline');
      await open(saved.name, saved.bytes);
      await page.locator('#notice').filter({ hasText:'Verified' }).waitFor();
      await reroute.waitFor();
      await flow('1 of 1');
      assert.equal(await asset.inputValue(), 'V-102');
      verifyGLB(await download(page, '#glb'));
      assert.deepEqual(JSON.parse((await download(page, '#scene')).bytes.toString('utf8')), report.assets);
      assert.match((await download(page, '#xml')).bytes.toString('utf8'), /<mujoco\b[^>]*>[\s\S]*<worldbody>/);
      const initialTick = await page.locator('#playhead').textContent();
      await page.locator('#tick').press('End');
      assert.notEqual(await page.locator('#playhead').textContent(), initialTick);
      report.current.distance += 1;
      await open('tampered.json', Buffer.from(JSON.stringify({input,report})));
      await page.locator('#notice[data-state="error"]').waitFor();
      await checkWidth(page, 'Rejected report');

      // Compare without replacing the original run, then open the unreviewed
      // candidate. The prior drawings, sensor series and exports must be gone.
      const points = [[2, 0, 3, 'bin'], [3, 1, 4, 'bin']];
      await page.locator('#rescan').setInputFiles({ name: 'rescan.json', mimeType: 'application/json',
        buffer: Buffer.from(JSON.stringify({ points })) });
      await page.locator('#comparison').filter({ hasText: '1 added, 0 changed, 0 missing' }).waitFor();
      assert.ok(await reroute.isVisible());
      const candidate = await download(page, '#candidate');
      const map = JSON.parse(candidate.bytes.toString('utf8'));
      assert.equal(map.mapReviewed, false);
      assert.equal(map.scaleReviewed, false);
      const bin = map.objects.find(o => o.name === 'bin');
      assert.ok(bin && bin.x === 2 && bin.z === 3 && bin.w === 1 && bin.h === 1 && bin.d === 1);
      await open(candidate.name, candidate.bytes);
      await page.locator('#route-state').filter({ hasText: 'Review required' }).waitFor();
      for (const id of ['xml', 'scene']) assert.ok(await page.locator('#' + id).isDisabled());
      for (const id of ['candidate', 'drawing', 'toggle-valve', 'tick']) assert.ok(await page.locator('#' + id).isHidden());
      for (const id of ['diagram', 'sheets', 'path', 'comparison', 'playhead', 'timeline', 'tilt']) {
        assert.equal(await page.locator('#' + id).innerHTML(), '', 'Stale #' + id);
      }
      assert.match(await page.locator('#metrics').textContent(), /No time series/);
      assert.match(await page.locator('#flow').textContent(), /No process network/);
      const reopened = JSON.parse((await download(page, '#save')).bytes.toString('utf8'));
      assert.equal(verifySiteRehearsal(reopened.report, reopened.input).valid, true);
      assert.equal(reopened.report.decision, 'review_required');
      assert.deepEqual(reopened.input.world.objects, map.objects);
      assert.equal(reopened.report.process, null);
      assert.equal(reopened.report.sensors, null);
      const glb = verifyGLB(await download(page, '#glb'), [bin.id]);
      assert.ok(!glb.nodes.some(n => n.name === input.additions[0].id), 'Stale delivery in the 3D export');
      await checkWidth(page, 'Unreviewed rescan');
      assert.deepEqual(errors, []);
      assert.deepEqual(external, []);
      assert.deepEqual(mutations, []);
      console.log('PASS ' + picture + ' WebGL orbit/walk/X-ray, process sheets and bypass, reroute replay, exports, tamper rejection and unreviewed rescan');
    } catch (error) {
      console.error(picture, { errors, external, mutations, notice: await page.locator('#notice').textContent({ timeout: 1000 }).catch(() => null) });
      throw error;
    } finally { await context.close(); }
  }
} finally {
  await browser?.close();
  server.closeAllConnections();
  await new Promise(done => server.close(done));
}
