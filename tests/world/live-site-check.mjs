// Post-deploy check of the live site (www.brainsnn.com by default): the homepage, the developer platform end to end
// in its in-tab sandbox, the API guide, the SDK files the quickstart downloads, the public API status, the one space
// (a tool page shows the tab's map and the Workspace reopens it), axe WCAG A/AA, phone layout and console errors. It reads public URLs only and writes nothing to the live API: everything that
// writes happens in the browser sandbox. Run by .github/workflows/brainsnn-live-verify.yml after each website deploy.
//
//   node tests/world/live-site-check.mjs                     # www.brainsnn.com
//   LIVE_URL=http://127.0.0.1:4180 node tests/world/live-site-check.mjs
//
// Served platform and SDK files are compared byte for byte with this checkout, so a pass also proves this commit is
// the one being served. Behind an HTTPS proxy, Node's fetch needs NODE_USE_ENV_PROXY=1 (Node 22.21+).
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { snippets } from '../../brainsnn-r3f-app/public/platform/platform-snippets.mjs';
import { chapters as showcaseChapters } from '../../brainsnn-r3f-app/public/world/showcase-features.mjs';
import { areaFromQuery, findToolBySlug, workspaceChapters } from '../../brainsnn-r3f-app/public/world/playground-catalog.mjs';

const require = createRequire(new URL('../../brainsnn-r3f-app/package.json', import.meta.url));
const { chromium } = require('playwright');
const axePath = require.resolve('axe-core/axe.min.js');
const PUBLIC = new URL('../../brainsnn-r3f-app/public/', import.meta.url);
const BASE = (process.env.LIVE_URL || 'https://www.brainsnn.com').replace(/\/$/, '');
const OUT = process.env.LIVE_CHECK_OUT || join(tmpdir(), 'brainsnn-live-check');
const executablePath = [process.env.CHROMIUM_PATH, '/opt/pw-browsers/chromium'].find(p => p && existsSync(p));
await mkdir(OUT, { recursive: true });

// Served verbatim from public/, so equal bytes mean this build is live.
const VERBATIM = ['platform/platform.mjs', 'platform/platform-sandbox.mjs', 'platform/platform-catalog.mjs', 'platform/platform-explorer.mjs',
  'platform/platform-workspace.mjs', 'platform/platform-organization.mjs', 'platform/platform-planner.mjs', 'platform/platform-snippets.mjs', 'platform/platform-dom.mjs',
  'platform/platform.css', 'brand/brand.css', 'companies/index.html', 'world/api.html', 'world/api-waitlist.mjs',
  'world/projects-client.mjs', 'world/projects-sha256.mjs', 'world/world-update-plan.mjs', 'world/projects-api.openapi.json', 'world/game.mjs',
  'world/space.mjs', 'world/space-bar.mjs', 'world/space-bar.css', 'world/space-grid.mjs'];

const results = [];
const check = async (name, fn) => {
  const started = Date.now();
  try { const detail = await fn(); results.push({ name, ok: true, ms: Date.now() - started, detail }); }
  catch (error) { results.push({ name, ok: false, ms: Date.now() - started, detail: String(error.message || error).slice(0, 400) }); }
};
const sha = bytes => createHash('sha256').update(bytes).digest('hex');

const browser = await chromium.launch(executablePath ? { executablePath } : {});
const consoleErrors = [];
const watch = (page, where) => {
  page.on('pageerror', e => consoleErrors.push(`${where}: ${e.message}`));
  // The explorer provokes API refusals on purpose; Chrome logs each 4xx as "Failed to load resource".
  page.on('console', m => { if (m.type() === 'error' && !/Failed to load resource: the server responded with a status of 4\d\d/.test(m.text())) consoleErrors.push(`${where}: ${m.text().slice(0, 200)}`); });
};
const axe = async (page, where) => {
  await page.addScriptTag({ path: axePath });
  const v = await page.evaluate(async () => (await axe.run(document, { runOnly: ['wcag2a', 'wcag2aa'] })).violations
    .map(x => `${x.id}: ${x.nodes.slice(0, 2).map(n => n.target.join(' ')).join(', ')}`));
  assert.deepEqual(v, [], `${where}: axe`);
  return 'axe 0';
};
const noOverflow = async (page, where) => {
  const s = await page.evaluate(() => ({ w: innerWidth, h: document.documentElement.scrollWidth }));
  assert.ok(s.h <= s.w + 1, `${where}: overflow ${JSON.stringify(s)}`);
};
const startSandbox = async page => {
  await page.goto(`${BASE}/platform/`, { waitUntil: 'networkidle' });
  await page.getByRole('button', { name: 'Start in the sandbox' }).click();
  await page.waitForFunction(() => document.getElementById('pf-mode')?.dataset.mode === 'sandbox');
};

// ---- HTTP
await check('API status is available', async () => {
  const r = await fetch(`${BASE}/api/world/v1/status`);
  assert.equal(r.status, 200);
  const j = await r.json();
  assert.equal(j.available, true, JSON.stringify(j).slice(0, 200));
  return `available, storage ${j.storage}`;
});
await check('only the robot game may be framed, and only by Hugging Face', async () => {
  // The Hugging Face Space frames the game (docs/huggingface.md); every other page stays same-origin.
  const game = await fetch(`${BASE}/world/game.html?from=huggingface`), companies = await fetch(`${BASE}/companies/`);
  assert.equal(game.headers.get('x-frame-options'), null);
  assert.match(game.headers.get('content-security-policy') || '', /frame-ancestors 'self' https:\/\/huggingface\.co https:\/\/\*\.hf\.space;/);
  assert.equal(companies.headers.get('x-frame-options'), 'SAMEORIGIN');
  assert.match(companies.headers.get('content-security-policy') || '', /frame-ancestors 'self';/);
  return 'game: huggingface.co, *.hf.space; companies: same origin';
});
await check('/platform redirects to /platform/', async () => {
  const r = await fetch(`${BASE}/platform`, { redirect: 'manual' });
  assert.ok([301, 302, 307, 308].includes(r.status), `status ${r.status}`);
  assert.match(r.headers.get('location') || '', /\/platform\/$/);
  return `${r.status}`;
});
await check('platform and SDK files are this checkout, byte for byte', async () => {
  const stale = [];
  for (const path of VERBATIM) {
    const r = await fetch(`${BASE}/${path}`);
    const served = Buffer.from(await r.arrayBuffer());
    if (r.status !== 200 || sha(served) !== sha(await readFile(new URL(path, PUBLIC)))) stale.push(`${path} (${r.status})`);
  }
  assert.deepEqual(stale, []);
  return `${VERBATIM.length} files`;
});
for (const path of ['/', '/platform/', '/world/api.html']) {
  await check(`GET ${path}`, async () => { const r = await fetch(`${BASE}${path}`); assert.equal(r.status, 200); return `${r.status}`; });
}

// ---- homepage and API guide, desktop
const desk = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
await check('homepage: title, headline, route changes, menu, font, axe', async () => {
  const p = await desk.newPage(); watch(p, 'home');
  await p.goto(`${BASE}/`, { waitUntil: 'networkidle' });
  assert.equal(await p.title(), 'BrainSNN | Ask the building. Get an answer you can check.');
  assert.equal(await p.locator('#fd-title').innerText(), 'From physical to digital.');
  await p.getByRole('button', {name:'Run demo'}).click();
  await p.getByRole('button', {name:'Move the cart'}).click();
  assert.match(await p.getByRole('status').innerText(), /11.2 m/);
  await p.getByRole('button', {name:'Start over'}).click();
  await p.getByRole('button', {name:'Open menu'}).click();
  for (const href of ['/world/?open=walk','/world/','/world/?open=developer-platform']) {
    assert.ok(await p.locator('dialog nav a[href="' + href + '"]').isVisible(), href);
  }
  await p.keyboard.press('Escape');
  assert.ok(await p.evaluate(async () => { await document.fonts.ready; return [...document.fonts].some(f => f.family.includes('Inter') && f.status === 'loaded'); }), 'Inter loaded');
  // Site links lead into the Workspace (/world/?open=<tool>, ?area=<area>), so check each link and, behind it, the
  // page the tool opens, the same lookup the Workspace does (public/world/playground-catalog.mjs).
  const links = await p.locator('a[href^="/"]').evaluateAll(as => [...new Set(as.map(a => { const u = new URL(a.href); return u.pathname + u.search; }))]);
  const workspace = workspaceChapters(showcaseChapters);
  const pages = new Set();
  const broken = [];
  for (const href of links) {
    pages.add(href.split('?')[0]);
    const url = new URL(href, BASE);
    if (/^\/world\/(index\.html)?$/.test(url.pathname)) {
      const slug = url.searchParams.get('open'), area = url.searchParams.get('area');
      if (slug) { const tool = findToolBySlug(workspace, slug); if (!tool) broken.push(`${href} opens no tool`); else if (tool.feature.target.startsWith('/')) pages.add(tool.feature.target.split('#')[0]); }
      if (area && !areaFromQuery(area)) broken.push(`${href} opens no area`);
    }
  }
  for (const page of pages) { const r = await fetch(`${BASE}${page}`); if (r.status >= 400) broken.push(`${page} ${r.status}`); }
  assert.deepEqual(broken, []);
  await p.screenshot({ path: join(OUT, 'home.png'), fullPage: true });
  const r = await axe(p, 'home');
  await p.close();
  return `${links.length} links, ${pages.size} pages behind them, ${r}`;
});
await check('robot game opens on level 1; the page for companies lists five outputs', async () => {
  const p = await desk.newPage(); watch(p, 'game');
  await p.goto(`${BASE}/world/game.html`, { waitUntil: 'networkidle' });
  assert.equal(await p.title(), 'Can the robot get through? | BrainSNN');
  await p.waitForFunction(() => window.brainsnnGame?.level, null, { timeout: 15000 });
  assert.match(await p.locator('#level-count').innerText(), /level 1 of 6/i);
  assert.ok(await p.locator('#go').isVisible(), 'Go button');
  await p.goto(`${BASE}/companies/`, { waitUntil: 'networkidle' });
  assert.match(await p.locator('h1').innerText(), /^Real spaces\.\s+One spatial intelligence API\.$/);
  assert.equal(await p.locator('table tbody tr').count(), 5);
  await p.close();
  return 'ok';
});
await check('one space: a tool page shows this tab\'s map, and the Workspace reopens it', async () => {
  // docs/one-space.md. The map lives in this tab's sessionStorage only; nothing is sent anywhere.
  const p = await desk.newPage(); watch(p, 'one space');
  const world = { schema: 'brainsnn.world.v1', name: 'Live check room', width: 6, depth: 4, provenance: 'own', start: { x: 0.6, z: 0.6 },
    objects: [{ id: 'rack', name: 'Rack', x: 2.5, z: 1.2, w: 1, d: 1.6, h: 2 }] };
  await p.goto(`${BASE}/world/autonomy.html`, { waitUntil: 'domcontentloaded' });
  await p.evaluate(space => sessionStorage.setItem('brainsnn.space.v1', JSON.stringify(space)),
    { schema: 'brainsnn.space.v1', source: 'workspace', updatedAt: new Date().toISOString(), world });
  await p.reload({ waitUntil: 'domcontentloaded' });
  const bar = p.locator('.space-bar');
  await bar.waitFor({ state: 'visible', timeout: 20000 });
  assert.match(await bar.innerText(), /Live check room[\s\S]*6 × 4 m[\s\S]*This tool can use it/);
  await p.goto(`${BASE}/world/`, { waitUntil: 'domcontentloaded' });
  const ws = p.frameLocator('iframe[title^="BrainSNN World Builder"]');
  await ws.locator('#world-title', { hasText: 'Live check room' }).waitFor({ timeout: 45000 });
  assert.match(await ws.locator('#status').innerText(), /Your space is open: Live check room/);
  await p.close();
  return 'bar and reopen';
});
await check('API guide links the platform and the pilot', async () => {
  const p = await desk.newPage(); watch(p, 'api.html');
  await p.goto(`${BASE}/companies/`, { waitUntil: 'networkidle' });
  await p.locator('.companies-actions').first().getByRole('link', { name: 'Request a site pilot' }).click();
  const intake = p.locator('#waitlist-form');
  await intake.getByRole('button', { name: 'Request a site pilot' }).waitFor();
  assert.equal(await intake.locator('[name=source]').inputValue(), 'site-pilot');
  assert.equal(await intake.locator('[name=use_case]').inputValue(), 'scan-to-sim');
  await p.locator('.platform-cta').getByRole('link', { name: 'Join the API beta' }).click();
  await intake.getByRole('button', { name: 'Join the API beta' }).waitFor();
  await p.locator('#site-pilot').getByRole('link', { name: 'Request a site pilot' }).click();
  await intake.getByRole('button', { name: 'Request a site pilot' }).waitFor();
  await p.goto(`${BASE}/world/api.html`, { waitUntil: 'networkidle' });
  await intake.getByRole('button', { name: 'Join the API beta' }).waitFor();
  assert.equal(await intake.locator('[name=source]').inputValue(), 'api');
  assert.ok(await p.locator('.platform-cta a[href*="developer-platform"]').count(), 'platform call to action');
  assert.ok(await p.locator('#site-pilot').count(), 'pilot section');
  await p.close();
  return 'ok';
});

// ---- developer platform, desktop
await check('platform home talks to the live API; the planner toy runs', async () => {
  const p = await desk.newPage(); watch(p, 'platform');
  await p.goto(`${BASE}/platform/`, { waitUntil: 'networkidle' });
  await p.waitForFunction(() => document.getElementById('pf-service')?.dataset.ok === 'true', null, { timeout: 15000 });
  await p.getByRole('heading', { name: /Build with/ }).waitFor();
  await p.getByRole('button', { name: 'Drop a crate in the aisle' }).click();
  await p.waitForFunction(() => /rerouted|blocked/.test(document.getElementById('pf-toy-results')?.textContent || ''));
  await p.screenshot({ path: join(OUT, 'platform-home.png'), fullPage: true });
  const r = await axe(p, 'platform home');
  await p.close();
  return r;
});
await check('sandbox: sample site, confirm evidence, approve as the client', async () => {
  const p = await desk.newPage(); watch(p, 'sandbox');
  await startSandbox(p);
  await p.getByRole('button', { name: 'Fill the sandbox with a sample site' }).click();
  await p.getByRole('heading', { name: 'Warehouse aisle 4 (sample)' }).waitFor();
  assert.ok(await p.getByRole('button', { name: 'Approve' }).isDisabled(), 'approval waits for confirmed evidence');
  await p.getByRole('button', { name: 'Confirm', exact: true }).click();
  await p.getByText('Evidence confirmed.').first().waitFor();
  await p.waitForFunction(() => [...document.querySelectorAll('button')].some(b => b.textContent.trim() === 'Approve' && !b.disabled));
  await p.getByLabel('Your reason (kept with the decision)').fill('Live check: the crate is in the walk frames.');
  await p.getByRole('button', { name: 'Approve' }).click();
  await p.getByText(/Approved:/).first().waitFor();
  const stored = await p.evaluate(() => JSON.stringify({ ...localStorage, ...sessionStorage }));
  assert.ok(!/bsk_/.test(stored), 'no key in browser storage');
  const r = await axe(p, 'client view');
  await p.close();
  return r;
});
await check('sandbox explorer: create, replay with the same key, keyless snippets', async () => {
  const p = await desk.newPage(); watch(p, 'explorer');
  await startSandbox(p);
  await p.goto(`${BASE}/platform/#/explorer/createProject`);
  await p.getByRole('heading', { level: 2 }).first().waitFor();
  await p.getByRole('button', { name: /^Send POST/ }).click();
  await p.locator('.pf-status').waitFor();
  assert.equal((await p.locator('.pf-status').textContent()).trim(), '201');
  await p.getByRole('button', { name: 'Send again with the same Idempotency-Key' }).click();
  await p.getByText('Request replayed', { exact: true }).waitFor();
  const code = (await p.locator('pre').allInnerTexts()).join('\n');
  assert.ok(!/bsk_/.test(code), 'no key in snippets');
  const r = await axe(p, 'explorer');
  await p.close();
  return r;
});
await check('platform docs render', async () => {
  const p = await desk.newPage(); watch(p, 'docs');
  await p.goto(`${BASE}/platform/#/docs`, { waitUntil: 'networkidle' });
  await p.getByRole('heading', { name: 'The eight words' }).waitFor();
  const r = await axe(p, 'docs');
  await p.close();
  return r;
});

// ---- the JavaScript quickstart, as a developer copies it
await check('JavaScript quickstart runs as copied against the live API', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'brainsnn-quickstart-'));
  try {
    const { javascript } = snippets({ method: 'GET', path: '/status', op: { id: 'getStatus', public: true }, origin: BASE });
    const urls = javascript.match(/curl -sS -O (\S+) -O (\S+)/).slice(1);
    for (const url of urls) {
      const r = await fetch(url);
      assert.equal(r.status, 200, url);
      await writeFile(join(dir, url.split('/').pop()), Buffer.from(await r.arrayBuffer()));
    }
    await writeFile(join(dir, 'example.mjs'), javascript);
    const { stdout } = await promisify(execFile)(process.execPath, ['example.mjs'], { cwd: dir, timeout: 30_000 });
    assert.match(stdout, /available: true/);
    return 'status answered';
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

// ---- phone
const phone = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
await check('phone: homepage and platform fit; the sandbox works', async () => {
  const p = await phone.newPage(); watch(p, 'phone');
  await p.goto(`${BASE}/`, { waitUntil: 'networkidle' });
  await noOverflow(p, 'phone home');
  await startSandbox(p);
  await noOverflow(p, 'phone platform');
  await p.getByRole('button', { name: 'Fill the sandbox with a sample site' }).click();
  await p.getByRole('heading', { name: 'Warehouse aisle 4 (sample)' }).waitFor();
  await noOverflow(p, 'phone client view');
  await p.screenshot({ path: join(OUT, 'phone-platform.png'), fullPage: true });
  await p.close();
  return 'no overflow';
});

await check('no console errors', async () => { assert.deepEqual(consoleErrors, []); return 'clean'; });
await browser.close();

const failed = results.filter(r => !r.ok);
await writeFile(join(OUT, 'results.json'), JSON.stringify({ base: BASE, at: new Date().toISOString(), results }, null, 2));
for (const r of results) console.log(`${r.ok ? 'PASS' : 'FAIL'}  ${r.name}  (${r.ms} ms)  ${r.detail ?? ''}`);
console.log(`\n${results.length - failed.length}/${results.length} passed against ${BASE}; screenshots in ${OUT}`);
process.exit(failed.length ? 1 : 0);
