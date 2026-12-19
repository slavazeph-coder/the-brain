import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { extname, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { sampleOperationsCrewRequest, verifyOperationsCrewReceipt } from '../../brainsnn-r3f-app/public/world/operations-crew.mjs';
import { reopenStudy } from '../../brainsnn-r3f-app/public/world/operations-review.mjs';

// Real local module workers and files. No mocked simulation or provider transport.
const require = createRequire(new URL('../../brainsnn-r3f-app/package.json', import.meta.url));
const { chromium } = require('playwright');
const root = fileURLToPath(new URL('../../brainsnn-r3f-app/public/', import.meta.url));
const types = { '.html': 'text/html', '.mjs': 'application/javascript', '.js': 'application/javascript',
  '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml', '.woff2': 'font/woff2' };
const server = createServer(async (request, response) => {
  try {
    assert.equal(request.method, 'GET', 'Local crew must not perform a server mutation');
    const pathname = decodeURIComponent(new URL(request.url, 'http://local').pathname);
    const path = resolve(root, '.' + pathname);
    if (!path.startsWith(root.endsWith(sep) ? root : root + sep) || !(await stat(path)).isFile()) throw Error('Not found');
    response.setHeader('Content-Type', types[extname(path)] || 'application/octet-stream');
    response.end(await readFile(path));
  } catch { response.statusCode = 404; response.end('Not found'); }
});
await new Promise(done => server.listen(0, '127.0.0.1', done));
const base = `http://127.0.0.1:${server.address().port}`;
let browser;
const sha256 = content => createHash('sha256').update(content).digest('hex');
const overflow = async (page, stage) => {
  const layout = await page.evaluate(() => {
    const viewport = innerWidth, width = document.documentElement.scrollWidth;
    const candidates = width <= viewport + 1 ? [] : [...document.querySelectorAll('body *')].flatMap(element => {
      const rect = element.getBoundingClientRect();
      return rect.width && rect.right > viewport + 1 ? [{ element: `${element.tagName}#${element.id}.${element.className}`,
        right: Math.round(rect.right), width: Math.round(rect.width) }] : [];
    }).slice(0, 20);
    return { viewport, width, candidates };
  });
  assert.ok(layout.width <= layout.viewport + 1, `${stage}: ${JSON.stringify(layout)}`);
};
const downloadFrom = async (page, locator) => {
  const [download] = await Promise.all([page.waitForEvent('download'), locator.click()]);
  return { name: download.suggestedFilename(), content: await readFile(await download.path(), 'utf8') };
};

try {
  const executablePath = [process.env.BRAINSNN_CHROMIUM, process.env.CHROMIUM_PATH, '/usr/lib/chromium/chromium'].find(path => path && existsSync(path));
  browser = await chromium.launch({ headless: true, ...(executablePath ? { executablePath } : {}), args: ['--no-sandbox'] });
  for (const viewport of [{ width: 1440, height: 1000 }, { width: 390, height: 844 }]) {
    const context = await browser.newContext({ viewport, acceptDownloads: true });
    const page = await context.newPage(), errors = [], externalRequests = [], mutations = [];
    let observedWorkers = 0;
    page.on('pageerror', error => errors.push(error.message));
    page.on('worker', () => observedWorkers++);
    context.on('request', request => { if (!['GET', 'HEAD'].includes(request.method())) mutations.push(request.url()); });
    await context.route('**/*', route => {
      const url = route.request().url();
      if (url.startsWith(base + '/') || /^(blob|data):/.test(url)) return route.continue();
      externalRequests.push(url); return route.abort();
    });
    await page.goto(base + '/world/operations-crew.html');
    await page.locator('#crew-status').filter({ hasText: 'Authored warehouse ready' }).waitFor();
    assert.equal(await page.locator('script[src$="space-bar.mjs"]').getAttribute('data-space'), 'own');
    assert.match(await page.locator('.crew-scope').textContent(), /Deterministic tool checks/);
    await overflow(page, 'Initial page');

    // Cancellation really creates and immediately terminates a worker, before it can publish a result.
    await page.evaluate(() => {
      document.getElementById('crew-run').click();
      document.getElementById('crew-cancel').click();
    });
    await page.locator('#crew-status').filter({ hasText: 'Run cancelled' }).waitFor();
    assert.equal(await page.locator('#crew-result').isHidden(), true);
    assert.equal(await page.locator('#crew-receipt').isDisabled(), true);
    assert.equal(await page.locator('#crew-cancel').isHidden(), true);

    await page.getByRole('button', { name: 'Run 30 checks', exact: true }).click();
    await page.locator('#crew-status[data-state=success]').filter({ hasText: '30 checks completed locally' }).waitFor({ timeout: 15000 });
    assert.ok(observedWorkers >= 1, 'The comparison executes in a real browser worker');
    assert.equal(await page.locator('.crew-department').count(), 6);
    assert.equal(await page.locator('[data-task]').count(), 30);
    assert.equal(await page.locator('.crew-department[open]').count(), 0, 'Thirty findings start in six compact departments');
    const saved = await downloadFrom(page, page.getByRole('button', { name: 'Download receipt', exact: true }));
    assert.equal(saved.name, 'brainsnn-operations-crew-receipt.json');
    assert.ok(Buffer.byteLength(saved.content) <= 4 * 1024 * 1024, 'The receipt can be reopened within the advertised receipt limit');
    const receipt = JSON.parse(saved.content);
    assert.equal(verifyOperationsCrewReceipt(receipt, { request: sampleOperationsCrewRequest() }).valid, true);
    assert.equal(receipt.tasks.length, 30);
    assert.equal(receipt.decision.externalAction, false);
    assert.equal(receipt.ranking.length, await page.locator('#crew-ranking tbody tr').count());
    const selected = receipt.ranking.find(candidate => candidate.selected);
    assert.ok(selected, 'The authored example produces an actual selected plan');
    assert.ok(selected.eligible);
    assert.match(await page.locator('#crew-decision-title').textContent(), new RegExp(selected.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
    assert.equal(await page.locator('#crew-ranking tr[data-selected=true]').count(), 1);

    const study = await downloadFrom(page, page.getByRole('button', { name: `Download selected study · ${selected.name}`, exact: false }));
    assert.match(study.name, /\.study\.json$/);
    const artifact = receipt.artifacts.find(item => item.name === study.name);
    assert.equal(sha256(study.content), artifact.sha256);
    // Reopen through the existing simulator contract: this actually recomputes the selected paired experiment.
    const replay = reopenStudy(JSON.parse(study.content));
    assert.equal(replay.reportSha256, selected.reportSha256);
    assert.equal(JSON.parse(replay.sourceText).candidate.id, selected.candidateId);
    const allFiles = page.locator('.crew-artifact-more > summary'); await allFiles.click();
    const csvArtifact = receipt.artifacts.find(item => item.name.endsWith('.csv'));
    assert.ok(csvArtifact, 'Computed CSV evidence is exported');
    const csv = await downloadFrom(page, page.locator('[data-artifact]').filter({ hasText: csvArtifact.name }));
    assert.equal(csv.content, csvArtifact.content);
    assert.equal(sha256(csv.content), csvArtifact.sha256);
    await allFiles.click();

    const quality = page.locator('[data-department=quality]'); await quality.locator('summary').first().click();
    assert.ok(await quality.locator('[data-state=unavailable]').count() > 0, 'Missing observations remain explicitly unavailable');
    await quality.locator('.crew-task details summary').first().click();
    await overflow(page, 'Expanded specialist evidence');
    if (viewport.width === 390 && process.env.OPERATIONS_CREW_SCREENSHOT) {
      await page.screenshot({ path: process.env.OPERATIONS_CREW_SCREENSHOT, fullPage: true });
    }

    // Reopen the downloaded receipt using its untouched source identity; no simulation replay is claimed.
    // Harmless trailing JSON whitespace makes a valid receipt exceed the separate 1 MiB request cap.
    const receiptBytes = saved.content + ' '.repeat(Math.max(0, 1024 * 1024 + 64 - Buffer.byteLength(saved.content)));
    await page.locator('#crew-file').setInputFiles({ name: saved.name, mimeType: 'application/json', buffer: Buffer.from(receiptBytes) });
    await page.locator('#crew-status[data-state=success]').filter({ hasText: 'Receipt verified' }).waitFor({ timeout: 15000 });
    assert.match(await page.locator('#crew-status').textContent(), /simulation was not rerun/);
    assert.equal(await page.locator('[data-task]').count(), 30);
    assert.deepEqual(JSON.parse(await page.locator('#crew-request').inputValue()), receipt.request);

    const tampered = structuredClone(receipt); tampered.artifacts[0].content += '\nchanged';
    await page.locator('#crew-file').setInputFiles({ name: 'changed-receipt.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(tampered)) });
    await page.locator('#crew-status[data-state=error]').waitFor();
    assert.match(await page.locator('#crew-status').textContent(), /digest|hash|match/i, 'A modified artifact is rejected by receipt verification');
    assert.equal(await page.locator('#crew-result').isHidden(), true);
    assert.equal(await page.locator('#crew-receipt').isDisabled(), true);
    assert.equal(await page.locator('[data-artifact]').count(), 0);

    const requestText = JSON.stringify(sampleOperationsCrewRequest());
    const oversizedRequest = requestText + ' '.repeat(1024 * 1024 + 1 - Buffer.byteLength(requestText));
    await page.locator('#crew-file').setInputFiles({ name: 'too-large-request.json', mimeType: 'application/json', buffer: Buffer.from(oversizedRequest) });
    await page.locator('#crew-status[data-state=error]').filter({ hasText: '1 MiB' }).waitFor();
    await page.locator('#crew-file').setInputFiles({ name: 'too-large-receipt.json', mimeType: 'application/json', buffer: Buffer.alloc(4 * 1024 * 1024 + 1, 32) });
    await page.locator('#crew-status[data-state=error]').filter({ hasText: '4 MiB' }).waitFor();
    await page.getByRole('button', { name: 'Load warehouse example', exact: true }).click();
    await page.locator('#crew-editor > summary').click();
    const changed = JSON.parse(await page.locator('#crew-request').inputValue());
    changed.input.target.minimumThroughputPerHour += 1;
    await page.locator('#crew-request').fill(JSON.stringify(changed, null, 2));
    await page.getByRole('button', { name: 'Run 30 checks', exact: true }).click();
    await page.locator('#crew-status[data-state=error]').waitFor();
    assert.match(await page.locator('#crew-status').textContent(), /source|hash|digest/i, 'Changed input cannot reuse its earlier source hash');
    await page.getByRole('button', { name: 'Bind edited input', exact: true }).click();
    await page.locator('#crew-status').filter({ hasText: 'Edited input bound' }).waitFor();
    const rebound = await downloadFrom(page, page.getByRole('button', { name: 'Save request', exact: true }));
    assert.notEqual(JSON.parse(rebound.content).acquisition.source.sha256, receipt.request.acquisition.source.sha256);
    await overflow(page, 'Editable request');
    assert.deepEqual(errors, [], 'No browser page errors');
    assert.deepEqual(externalRequests, [], 'The local crew makes no external request');
    assert.deepEqual(mutations, [], 'The local crew makes no server mutation');
    await context.close();
    console.log(`PASS ${viewport.width}px: real crew worker, 30 findings, selected study replay, receipt verification, cancellation and bounded import`);
  }
} finally {
  await browser?.close();
  server.closeAllConnections(); await new Promise(done => server.close(done));
}
