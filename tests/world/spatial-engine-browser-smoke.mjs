import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { resolve, extname, sep } from 'node:path';
import { createRequire } from 'node:module';
import { createWorldProjectService } from '../../brainsnn-r3f-app/src/server/worldProjectService.js';
import { createWorldEngineService } from '../../brainsnn-r3f-app/src/server/worldEngineService.js';
import { sampleSpatialEngineRequest, spatialEngineHash } from '../../brainsnn-r3f-app/public/world/spatial-engine.mjs';
import { createProjectTestPool } from './helpers/project-test-pool.mjs';

const require = createRequire(new URL('../../brainsnn-r3f-app/package.json', import.meta.url));
const { chromium } = require('playwright');
const root = fileURLToPath(new URL('../../brainsnn-r3f-app/public/', import.meta.url));
const workerPath = fileURLToPath(new URL('../../brainsnn-r3f-app/scripts/spatial-engine-node-worker.mjs', import.meta.url));
const pool = await createProjectTestPool(), projects = createWorldProjectService({ pool, env: {} });
const tenant = await projects.provisionTenant({ name: 'Engine browser fixture' });
const key = await projects.provisionKey({ tenant_id: tenant.id, actor_name: 'Browser fixture', role: 'admin' });
const otherTenant = await projects.provisionTenant({ name: 'Other engine browser tenant' });
const otherKey = await projects.provisionKey({ tenant_id: otherTenant.id, actor_name: 'Other browser fixture', role: 'admin' });
const engine = createWorldEngineService({ projects, workerPath, env: {} });
const types = { '.html': 'text/html', '.mjs': 'application/javascript', '.js': 'application/javascript', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml', '.woff2': 'font/woff2', '.zip': 'application/zip' };
const server = createServer(async (req, res) => {
  if (req.url.startsWith('/api/world/v1/engine')) return engine.handle(req, res);
  if (req.url.startsWith('/api/world/v1')) return projects.handle(req, res);
  try {
    const pathname = decodeURIComponent(new URL(req.url, 'http://local').pathname);
    const path = resolve(root, '.' + pathname);
    if (!path.startsWith(root.endsWith(sep) ? root : root + sep) || !(await stat(path)).isFile()) throw Error('not found');
    res.setHeader('Content-Type', types[extname(path)] || 'application/octet-stream'); res.end(await readFile(path));
  } catch { res.statusCode = 404; res.end('Not found'); }
});
await new Promise(done => server.listen(0, '127.0.0.1', done));
const base = `http://127.0.0.1:${server.address().port}`;
const app = await fetch(base + '/api/world/v1/projects', { method: 'POST', headers: { Authorization: `Bearer ${key.token}`,
  'Content-Type': 'application/json', 'Idempotency-Key': 'engine-browser-project' }, body: JSON.stringify({ title: 'Browser engine project', description: 'Authored browser test.' }) }).then(r => r.json());
const otherApp = await fetch(base + '/api/world/v1/projects', { method: 'POST', headers: { Authorization: `Bearer ${otherKey.token}`,
  'Content-Type': 'application/json', 'Idempotency-Key': 'engine-browser-other-project' }, body: JSON.stringify({ title: 'Other tenant project', description: 'Connection privacy fixture.' }) }).then(r => r.json());
let browser;
try {
  browser = await chromium.launch({ headless: true, ...(process.env.BRAINSNN_CHROMIUM || existsSync('/usr/lib/chromium/chromium') ? { executablePath: process.env.BRAINSNN_CHROMIUM || '/usr/lib/chromium/chromium' } : {}), args: ['--no-sandbox'] });
  const page = await browser.newPage({ viewport: { width: 1360, height: 1000 }, acceptDownloads: true });
  const errors = []; page.on('pageerror', error => errors.push(error.message));
  await page.goto(base + '/world/engine.html');
  await page.getByRole('button', { name: 'Run locally', exact: true }).click();
  await page.locator('#engine-status').filter({ hasText: 'Route and exports prepared' }).waitFor();
  assert.equal(await page.locator('#engine-artifacts button').count(), 4);
  assert.equal(await page.locator('#engine-stages li').count(), 4);
  const [download] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Download receipt', exact: true }).click()]);
  assert.equal(download.suggestedFilename(), 'brainsnn-engine-receipt.json');
  const receipt = JSON.parse(await readFile(await download.path(), 'utf8'));
  assert.equal(receipt.status, 'ready'); assert.equal(receipt.qualification.physicalValidated, false);
  const invalid = JSON.parse(await page.locator('#engine-request').inputValue()); invalid.acquisition.source.sha256 = '0'.repeat(64);
  await page.locator('#engine-request').fill(JSON.stringify(invalid));
  await page.getByRole('button', { name: 'Run locally', exact: true }).click();
  await page.locator('#engine-status[data-state=error]').waitFor();
  assert.match(await page.locator('#engine-status').textContent(), /hash|digest|source/i);
  await page.getByRole('button', { name: 'Load example', exact: true }).click();
  const privateRequest = sampleSpatialEngineRequest();
  privateRequest.input.world.name = 'Project A private geometry';
  privateRequest.acquisition.source.sha256 = spatialEngineHash(privateRequest.input);
  await page.locator('#engine-request').fill(JSON.stringify(privateRequest, null, 2));
  await page.locator('.engine-cloud summary').click();
  await page.locator('#engine-key').fill(key.token); await page.locator('#engine-project').fill(app.project.id);
  await page.getByRole('button', { name: 'Connect project', exact: true }).click();
  await page.locator('#engine-connection').filter({ hasText: 'Connected as' }).waitFor();
  assert.equal(await page.locator('#engine-key').inputValue(), '');
  assert.deepEqual(JSON.parse(await page.locator('#engine-request').inputValue()), privateRequest, 'First connection preserves the selected local input');
  let drop = true, acceptedId;
  await page.route('**/api/world/v1/engine/runs', async route => {
    const response = await route.fetch();
    if (drop) { drop = false; acceptedId = (await response.json()).run.id; await route.abort('failed'); }
    else await route.fulfill({ response });
  });
  await page.getByRole('button', { name: 'Run in project', exact: true }).click();
  await page.getByRole('button', { name: 'Retry the same request', exact: true }).waitFor();
  await page.getByRole('button', { name: 'Retry the same request', exact: true }).click();
  await page.locator('#engine-status').filter({ hasText: 'saved run ' + acceptedId }).waitFor();
  const usage = await fetch(base + '/api/world/v1/usage', { headers: { Authorization: `Bearer ${key.token}` } }).then(r => r.json());
  assert.equal(usage.billing.processing_jobs_started, 1);
  await page.locator('#engine-key').fill(otherKey.token); await page.locator('#engine-project').fill(otherApp.project.id);
  await page.getByRole('button', { name: 'Connect project', exact: true }).click();
  await page.locator('#engine-connection').filter({ hasText: 'Other tenant project' }).waitFor();
  assert.deepEqual(JSON.parse(await page.locator('#engine-request').inputValue()), sampleSpatialEngineRequest(), 'Direct tenant/project switching clears the previous project input');
  assert.equal(await page.locator('#engine-key').inputValue(), '');
  assert.equal(await page.locator('#engine-receipt').isDisabled(), true);
  assert.equal(await page.locator('#engine-open-world').isDisabled(), true);
  assert.equal(await page.locator('#engine-artifacts button').count(), 0);
  assert.equal(await page.locator('#engine-retry').isHidden(), true);
  assert.equal((await page.locator('#engine-status').textContent()).includes(acceptedId), false);
  await page.getByRole('button', { name: 'Disconnect', exact: true }).click();
  assert.equal(await page.locator('#engine-project').inputValue(), '');
  assert.equal(await page.locator('#engine-cloud-run').isDisabled(), true);
  assert.equal(await page.locator('#engine-receipt').isDisabled(), true);
  assert.equal(await page.locator('#engine-artifacts button').count(), 0);
  const stored = await page.evaluate(() => [JSON.stringify(localStorage), JSON.stringify(sessionStorage)].join(' '));
  assert.equal(stored.includes(key.token), false);
  assert.equal(stored.includes(otherKey.token), false);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByRole('button', { name: 'Load example', exact: true }).click();
  await page.getByRole('button', { name: 'Run locally', exact: true }).click();
  await page.locator('#engine-status').filter({ hasText: 'Route and exports prepared' }).waitFor();
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1), 'No horizontal overflow on a phone');
  if (process.env.ENGINE_UI_SCREENSHOT) await page.screenshot({ path: process.env.ENGINE_UI_SCREENSHOT, fullPage: true });
  assert.deepEqual(errors, []);
  console.log('Engine desktop/phone, real local worker, source-bound hosted run and lost-response retry passed.');
} finally {
  await browser?.close(); server.closeAllConnections(); await new Promise(done => server.close(done)); await pool.end();
}
