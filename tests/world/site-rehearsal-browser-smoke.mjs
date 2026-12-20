import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { extname, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { verifySiteRehearsal } from '../../brainsnn-r3f-app/public/world/site-rehearsal.mjs';
import { createSiteCampaign, verifySiteCampaign } from '../../brainsnn-r3f-app/public/world/site-campaign.mjs';
import { exportSiteCaptureScene, exportSiteCaptureOBJ, verifySiteCapture } from '../../brainsnn-r3f-app/public/world/site-capture.mjs';
import { simulateSiteLoad } from '../../brainsnn-r3f-app/public/world/site-loads.mjs';
import { verifySiteRobotPlan, sampleSiteRobotTelemetry, compareSiteRobotTelemetry }
  from '../../brainsnn-r3f-app/public/world/site-robot-bridge.mjs';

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
  // Chromium can throttle a burst of ten downloads per second. Space
  // scripted clicks while still exercising each real download and its bytes.
  await new Promise(resolve => setTimeout(resolve, 120));
  const [file] = await Promise.all([page.waitForEvent('download'), page.locator(selector).click()]);
  return { name: file.suggestedFilename(), bytes: await readFile(await file.path()) };
}
async function exerciseLab(page) {
  const select = async id => {
    const button = page.locator('#experiments-switch [aria-controls="' + id + '"]');
    await button.click();
    await page.locator('#' + id).waitFor();
    assert.equal(await button.getAttribute('aria-pressed'), 'true');
  };
  const json = async id => JSON.parse((await download(page, '#' + id)).bytes.toString('utf8'));

  await select('dispatch');
  await page.locator('#campaign-run').click();
  await page.locator('#policies tr').first().waitFor();
  const request = await json('campaign-request'), receipt = await json('campaign-report');
  assert.ok(verifySiteCampaign(receipt, { request }).recomputed);
  assert.equal(receipt.policyCount, 32);
  assert.equal(await page.locator('#policies tr').count(), 32);
  assert.match(await page.locator('#dispatch-stats').textContent(), /4,?096/);
  assert.equal(receipt.trialCount, 4096);
  assert.equal(receipt.shiftsPerPolicy, 128);
  assert.ok(receipt.rows.some(row => row.strategy === 'wait'));
  assert.ok(receipt.rows.some(row => row.strategy === 'detour'));
  assert.equal((await download(page, '#campaign-csv')).bytes.toString('utf8'), receipt.artifacts[0].content);
  await checkWidth(page, 'Ranked policies');

  await select('reconstruct');
  await page.locator('#capture-sample').click();
  await page.locator('#tracks').filter({ hasText: /\S/ }).waitFor();
  await page.locator('#capture-plan[aria-valuenow="1"]').waitFor();
  await page.locator('#capture-plan').press('ArrowRight');
  await page.locator('#capture-plan[aria-valuenow="2"]').waitFor();
  const depth = await json('depth-report'), sequence = await json('depth-input');
  assert.equal(depth.source, 'authored-example');
  assert.ok(depth.objects.length >= 2 && depth.changes.moved.length > 0);
  assert.equal(depth.world.mapReviewed, false);
  assert.equal(depth.world.scaleReviewed, false);
  assert.deepEqual(await json('depth-world'), depth.world);
  assert.deepEqual(await json('depth-scene'), exportSiteCaptureScene(depth));
  const obj = await download(page, '#depth-obj');
  assert.match(obj.name, /\.obj$/i);
  assert.equal(obj.bytes.toString('utf8'), exportSiteCaptureOBJ(depth));
  await checkWidth(page, 'Depth tracks');

  // Synthetic VP8 WebM. Three identical rectified pairs, 40×24 per eye.
  // The right eye is shifted five pixels left. This tests real browser decoding.
  await page.locator('#reconstruct summary').click();
  await page.locator('#stereo-rig').fill(JSON.stringify({width:40,height:24,fx:40,fy:40,
    cxLeft:19.5,cxRight:19.5,cy:11.5,baselineMeters:.15,cellM:.2,
    cameraToWorld:[1,0,0,6,0,-1,0,1.2,0,0,-1,10,0,0,0,1]}));
  await page.locator('#stereo-count').fill('3');
  const clip=await readFile(new URL('./fixtures/stereo-shift.webm.b64',import.meta.url),'ascii');
  await page.locator('#stereo-file').setInputFiles({name:'stereo.webm',mimeType:'video/webm',buffer:Buffer.from(clip,'base64')});
  await page.locator('#reconstruct-note').filter({hasText:/^(?!Computing).+/}).waitFor();
  assert.match(await page.locator('#reconstruct-note').textContent(),/3 frames/);
  const stereo=await json('depth-report');
  assert.equal(stereo.source,'stereo-estimate');
  assert.ok(stereo.objects.length>0);
  assert.equal(stereo.world.mapReviewed,false);

  await select('payload');
  await page.locator('#load-run').click();
  await page.locator('#payload-result').waitFor();
  const { load, result } = await json('load-save');
  assert.equal(result.physicalValidated, false);
  assert.equal(result.hardwareCommands, false);
  await checkWidth(page, 'Load results');

  await select('bridge');
  await page.locator('#robot-brand').selectOption({ label: 'Keenon' });
  await page.locator('#robot-plan').click();
  await page.locator('#bridge-result').waitFor();
  const plan = await json('robot-save');
  assert.equal(plan.brand, 'Keenon');
  assert.equal(plan.hardwareCommands, false);
  assert.deepEqual(await json('robot-path'), plan.path);
  const example = await json('robot-example');
  assert.deepEqual(example, sampleSiteRobotTelemetry(plan));
  await page.locator('#robot-loop').click();
  await page.locator('#robot-compare').waitFor();
  const comparison = await json('robot-compare');
  assert.equal(comparison.status, 'matched');
  assert.equal(comparison.source, 'simulation');
  assert.deepEqual(comparison, compareSiteRobotTelemetry(plan, example));
  await checkWidth(page, 'Recorded path comparison');
  return { request, depth, sequence, load, result, plan };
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
    const page = await context.newPage(), errors = [], external = [], mutations = [], apiCalls = [];
    const picture = viewport.width === 390 ? 'phone' : 'desktop';
    page.on('pageerror', error => errors.push(error.message));
    context.on('request', req => {
      if (!['GET', 'HEAD'].includes(req.method())) mutations.push(req.url());
      if (new URL(req.url()).pathname.startsWith('/api/')) apiCalls.push(req.url());
    });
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
      const lab = await exerciseLab(page);
      const saved = await download(page, '#save');
      const { input, report } = JSON.parse(saved.bytes.toString('utf8'));
      assert.equal(verifySiteRehearsal(report, input).valid, true);
      assert.equal(report.decision, 'reroute');
      assert.deepEqual(report.process.closed, ['V-101']);
      assert.ok(report.process.paths[0].tags.includes('V-102'));
      assert.ok(report.current.distance > report.baseline.distance);
      assert.equal(report.hardwareCommands, false);
      assert.equal(report.paidModelCalls, 0);
      assert.deepEqual(lab.request, createSiteCampaign(input));
      assert.ok(verifySiteCapture(lab.depth, report.world, lab.sequence).recomputed);
      assert.deepEqual(lab.result, simulateSiteLoad(report, lab.load));
      assert.ok(verifySiteRobotPlan(lab.plan, report, input).recomputed);
      await page.locator('#clear').click();
      await reroute.waitFor({ state:'hidden' });
      // Check each result's own hidden state, since inactive tabs are hidden too.
      for (const id of ['dispatch-result', 'reconstruct-result', 'payload-result', 'bridge-result', 'robot-compare']) {
        assert.ok(await page.locator('#' + id).evaluate(el => el.hidden), 'Stale #' + id);
      }
      assert.equal(await page.locator('#robot-status').textContent(), '');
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
      for (const id of ['xml', 'scene', 'robot-plan', 'load-run']) assert.ok(await page.locator('#' + id).isDisabled());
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
      assert.deepEqual(apiCalls, []);
      console.log('PASS ' + picture + ' WebGL orbit/walk/X-ray, process sheets and bypass, reroute replay, dispatch, depth capture, payload, robot logs, exports, tamper rejection and unreviewed rescan');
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
