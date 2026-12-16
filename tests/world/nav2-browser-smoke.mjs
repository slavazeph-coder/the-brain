// Production-server browser qualification for the Nav2 download, pilot fields and real 404 responses.
// Run after `cd brainsnn-r3f-app && npm run build`: node tests/world/nav2-browser-smoke.mjs
// Uses local authored geometry and a mocked intake response. No payment, provider or robot is contacted.
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../', import.meta.url));
const app = join(root, 'brainsnn-r3f-app');
const require = createRequire(join(app, 'package.json'));
const { chromium } = require('playwright');
const probe = createServer();
probe.listen(0, '127.0.0.1'); await once(probe, 'listening');
const port = probe.address().port;
await new Promise(resolve => probe.close(resolve));
const base = `http://127.0.0.1:${port}`;
const server = spawn(process.execPath, ['dist/server.cjs'], {
  cwd: app, stdio: ['ignore', 'pipe', 'pipe'],
  env: { ...process.env, NODE_ENV: 'production', PORT: String(port), APP_URL: base,
    DATABASE_URL: '', WORLD_PROJECT_DATABASE_URL: '', WORLD_PROJECTS_ENABLED: '0',
    GEMINI_API_KEY: '', GOOGLE_API_KEY: '', OPENAI_API_KEY: '', ANTHROPIC_API_KEY: '',
    WORLD_REVIEW_ENABLED: '0', WORLD_TRADE_REVIEW_ENABLED: '0', STRIPE_SECRET_KEY: '' },
});
let serverLog = '';
for (const stream of [server.stdout, server.stderr]) stream.on('data', data => { serverLog = (serverLog + data).slice(-16000); });
const tmp = await mkdtemp(join(tmpdir(), 'brainsnn-nav2-browser-'));
let browser;
const python = (...args) => {
  const result = spawnSync('python3', ['-I', ...args], { encoding: 'utf8', timeout: 30000 });
  assert.equal(result.status, 0, result.stderr + result.stdout);
  return result.stdout;
};
const assertNoPageOverflow = async (page, stage) => {
  const layout = await page.evaluate(() => {
    const viewport = innerWidth, width = document.documentElement.scrollWidth;
    const candidates = width <= viewport + 1 ? [] : [...document.querySelectorAll('body *')].flatMap(element => {
      const bounds = element.getBoundingClientRect();
      if (!bounds.width || bounds.right <= viewport + 1) return [];
      const style = getComputedStyle(element);
      return [{
        element: element.tagName.toLowerCase() + (element.id ? `#${element.id}` : '') +
          (element.getAttribute('class') ? `.${element.getAttribute('class').trim().replace(/\s+/g, '.')}` : '') +
          (element.getAttribute('name') ? `[name=${element.getAttribute('name')}]` : ''),
        x: Math.round(bounds.x), width: Math.round(bounds.width), right: Math.round(bounds.right),
        overflowX: style.overflowX, minWidth: style.minWidth, columns: style.gridTemplateColumns,
      }];
    }).slice(0, 24);
    return { viewport, width, candidates };
  });
  assert.ok(layout.width <= layout.viewport + 1, `${stage} page overflow: ${JSON.stringify(layout)}`);
};

try {
  const deadline = Date.now() + 30000;
  while (true) {
    if (server.exitCode !== null) throw Error(`Production server exited: ${serverLog}`);
    try { if ((await fetch(`${base}/healthz`)).ok) break; } catch { /* await local server */ }
    if (Date.now() > deadline) throw Error(`Production server did not start: ${serverLog}`);
    await new Promise(resolve => setTimeout(resolve, 150));
  }
  for (const path of ['/', '/world/', '/world/api.html', '/llms.txt', '/evidence', '/lab']) {
    const response = await fetch(base + path);
    assert.equal(response.status, 200, path);
    if (path === '/llms.txt') assert.match(await response.text(), /^# BrainSNN/m);
  }
  for (const path of ['/wp-admin', '/world/nope.html', '/this-page-does-not-exist']) {
    const response = await fetch(base + path), html = await response.text();
    assert.equal(response.status, 404, path);
    assert.match(html, /<meta name="robots" content="noindex"/);
    assert.doesNotMatch(html, /<link\s+rel="canonical"/);
  }

  const executablePath = [process.env.CHROMIUM_PATH, '/usr/lib/chromium/chromium'].find(path => path && existsSync(path));
  browser = await chromium.launch({ ...(executablePath && { executablePath }), args: ['--no-sandbox'] });
  for (const viewport of [{ width: 1440, height: 1000 }, { width: 390, height: 844 }]) {
    const context = await browser.newContext({ viewport, acceptDownloads: true });
    const page = await context.newPage(), pageErrors = [];
    page.on('pageerror', error => pageErrors.push(error.message));
    await context.route('**/*', route => {
      const url = route.request().url();
      return url.startsWith(base + '/') || /^(data|blob):/.test(url) ? route.continue() : route.abort();
    });
    await page.goto(`${base}/world/api.html`, { waitUntil: 'networkidle' });
    const source = page.locator('#waitlist-form [name=source]');
    const pilot = page.locator('[data-pilot-fields]');
    assert.equal(await pilot.isVisible(), false);
    await source.selectOption('site-pilot');
    assert.equal(await pilot.isVisible(), true);
    assert.equal(await page.locator('[name=pilot_robot]').evaluate(el => el.required), true);
    await page.locator('[name=pilot_robot]').fill('Authored AMR fixture, 0.6 x 0.7 m');
    await source.selectOption('api');
    assert.equal(await pilot.isVisible(), false);
    assert.equal(await page.locator('[name=pilot_robot]').isDisabled(), true);
    assert.equal(await page.locator('#waitlist-form').evaluate(form => new FormData(form).has('pilot_robot')), false);
    await source.selectOption('site-pilot');
    await page.locator('[name=email]').fill('nav2-browser@example.invalid');
    await page.locator('[name=name]').fill('Nav2 browser fixture');
    await page.locator('[name=use_case]').selectOption('robot-testing');
    await page.locator('[name=pilot_site]').selectOption({ label: 'Warehouse or logistics' });
    await page.locator('[name=pilot_stack]').selectOption({ label: 'ROS 2 / Nav2' });
    await page.locator('[name=details]').fill('Local UI qualification; no actual pilot request.');
    await page.locator('[name=consent]').check();
    let submitted;
    await page.route(`${base}/api/world/waitlist`, route => {
      submitted = route.request().postDataJSON();
      return route.fulfill({ status: 202, contentType: 'application/json', body: JSON.stringify({ message: 'Fixture received.' }) });
    });
    await page.locator('#waitlist-form button[type=submit]').click();
    await page.locator('[data-waitlist-status][data-kind=done]').waitFor();
    assert.equal(submitted.source, 'site-pilot');
    assert.match(submitted.details, /Robot: Authored AMR fixture/);
    assert.match(submitted.details, /Navigation: ROS 2 \/ Nav2/);
    await assertNoPageOverflow(page, 'Submitted pilot intake');

    await page.goto(`${base}/world/index.html?view=map&nosw=1`, { waitUntil: 'networkidle' });
    await page.locator('#tab-test').click();
    await page.locator('.goal-spot summary').click();
    await page.locator('#goal-x').fill('16');
    await page.locator('#goal-z').fill('11.5');
    await page.locator('[data-action=route-spot]').click();
    await page.locator('#status').filter({ hasText: 'Route to the spot:' }).waitFor();
    await page.locator('#tab-evidence').click();
    const downloadPromise = page.waitForEvent('download');
    await page.locator('[data-action=nav2-export]').click();
    const download = await downloadPromise;
    assert.match(download.suggestedFilename(), /^brainsnn-.*-nav2\.py$/);
    const script = await download.path(), folder = join(tmp, `package-${viewport.width}`);
    assert.match(python(script, '--check'), /files match manifest/);
    python(script, '--out', folder);
    python(script, '--verify', folder);
    assert.match(python(join(folder, 'run_route.py')), /Dry run: nothing was sent/);
    const manifest = JSON.parse(await readFile(join(folder, 'manifest.json'), 'utf8'));
    assert.equal(manifest.route.kind, 'goal');
    assert.equal(manifest.claims.physicalRobotValidated, false);
    assert.ok(manifest.files.some(file => file.path === 'LICENSE.nav2.txt'));
    await assertNoPageOverflow(page, 'Nav2 download');
    const response = await page.goto(`${base}/this-page-does-not-exist`);
    assert.equal(response.status(), 404);
    assert.equal(await page.locator('meta[name=robots]').getAttribute('content'), 'noindex');
    assert.equal(await page.locator('link[rel=canonical]').count(), 0);
    assert.deepEqual(pageErrors, [], `page errors at ${viewport.width}`);
    await context.close();
    console.log(`PASS ${viewport.width}px: pilot fields, verified Nav2 download and 404 metadata`);
  }
} finally {
  await browser?.close();
  server.kill('SIGTERM');
  await Promise.race([once(server, 'exit'), new Promise(resolve => setTimeout(resolve, 2000))]);
  if (server.exitCode === null) server.kill('SIGKILL');
  await rm(tmp, { recursive: true, force: true });
}
