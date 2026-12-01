// BrainSNN developer platform in a real browser, against the production World Projects handlers (PGlite by default):
// the live-key workflow from first request to an independent client approval, keys, usage, the sandbox, hostile
// text, idempotent replays, keys never stored, phone layout, dark mode and an axe WCAG A/AA scan.
//   node tests/world/platform-browser-smoke.mjs     (CHROMIUM_PATH, PLATFORM_SMOKE_OUT optional)
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { mkdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { existsSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { startProjectPlatformFixture } from './project-platform-server.mjs';
import { createProjectsClient } from '../../brainsnn-r3f-app/public/world/projects-client.mjs';

const require = createRequire(new URL('../../brainsnn-r3f-app/package.json', import.meta.url));
const { chromium } = require('playwright');
const axePath = require.resolve('axe-core/axe.min.js');
const executablePath = [process.env.CHROMIUM_PATH, '/opt/pw-browsers/chromium', '/usr/bin/chromium'].find(p => p && existsSync(p));
const output = process.env.PLATFORM_SMOKE_OUT || join(tmpdir(), 'brainsnn-platform-smoke');
await mkdir(output, { recursive: true });

// Its own workspace: CI shares one PostgreSQL database with the earlier browser smoke, and this test counts projects and keys.
const fixture = await startProjectPlatformFixture({ tenantId: `tenant_platform_smoke_${randomUUID().slice(0, 8)}` });
const key = role => fixture.credentials[role].token;
const sdk = role => createProjectsClient({ apiKey: key(role), baseUrl: `${fixture.url}/api/world/v1` });
const browser = await chromium.launch(executablePath ? { executablePath } : {});
const errors = [];
const watch = page => {
  page.on('pageerror', error => errors.push(`pageerror: ${error.message}`));
  // Chrome logs every 4xx answer as "Failed to load resource"; the explorer provokes API refusals on purpose and
  // shows them on the page, which the steps above assert. Anything else logged as an error fails the run.
  page.on('console', message => {
    if (message.type() === 'error' && !/^Failed to load resource: the server responded with a status of 4\d\d/.test(message.text())) errors.push(`console: ${message.text()}`);
  });
};
const toast = (page, text) => page.waitForFunction(value => document.getElementById('pf-toast')?.textContent.includes(value), text);
const approvable = page => page.waitForFunction(() => [...document.querySelectorAll('button')].some(b => b.textContent.trim() === 'Approve' && !b.disabled));
async function noOverflow(page, where) {
  const size = await page.evaluate(() => ({ width: innerWidth, html: document.documentElement.scrollWidth }));
  assert.ok(size.html <= size.width + 1, `${where}: horizontal overflow ${JSON.stringify(size)}`);
}
async function noStoredKeys(page) {
  const stored = await page.evaluate(() => JSON.stringify({ local: { ...localStorage }, session: { ...sessionStorage } }));
  for (const role of ['admin', 'editor', 'reviewer', 'reader']) assert.ok(!stored.includes(key(role)), `${role} key stored`);
  assert.ok(!/bsk_/.test(stored) && !/bsk_/.test(page.url()), 'no key in storage or URL');
}
async function connect(page, role) {
  if (await page.locator('#pf-disconnect').isVisible()) await page.locator('#pf-disconnect').click();
  await page.locator('#pf-connect-open').click();
  await page.getByRole('tab', { name: 'My key' }).click();
  await page.locator('#pf-key').fill(key(role));
  await page.locator('#pf-key-form').getByRole('button', { name: 'Connect' }).click();
  await page.waitForFunction(() => document.getElementById('pf-mode')?.dataset.mode === 'live');
  assert.equal(await page.locator('#pf-key').inputValue(), '', 'the key field is cleared');
  await noStoredKeys(page);
}
async function explorerSend(page, opId, expectStatus) {
  await page.goto(`${fixture.url}/platform/#/explorer/${opId}`);
  await page.getByRole('heading', { level: 2 }).first().waitFor();
  // Repeating an operation (as-is, then proposed revision) refills the body from what the session learned.
  const refill = page.getByRole('button', { name: 'Refill from my session' });
  if (await refill.count()) await refill.click();
  const button = page.getByRole('button', { name: /^Send (GET|POST)/ });
  // The last result stays on screen until the new response renders: mark it, then wait for a fresh one.
  await page.evaluate(() => document.querySelectorAll('.pf-status').forEach(el => { el.dataset.stale = 'true'; }));
  await button.click();
  await page.locator('.pf-status:not([data-stale])').waitFor();
  const status = (await page.locator('.pf-status').textContent()).trim();
  assert.equal(status, String(expectStatus), `${opId}: ${status} ${await page.locator('.pf-response').innerText()}`);
}
async function axe(page, where) {
  await page.addScriptTag({ path: axePath });
  const violations = await page.evaluate(async () => (await axe.run(document, { runOnly: ['wcag2a', 'wcag2aa'] })).violations
    .map(v => `${v.id}: ${v.nodes.slice(0, 2).map(n => n.target.join(' ')).join(', ')}`));
  assert.deepEqual(violations, [], `${where}: axe WCAG A/AA`);
}

try {
  // ---------------------------------------------------------------- live key, desktop
  const context = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
  const page = await context.newPage();
  watch(page);
  await page.goto(`${fixture.url}/platform/`, { waitUntil: 'networkidle' });
  await page.waitForFunction(() => document.getElementById('pf-service')?.dataset.ok === 'true');
  await page.getByRole('heading', { name: /Build with/ }).waitFor();
  await page.getByRole('button', { name: 'Drop a crate in the aisle' }).click();
  await page.waitForFunction(() => /rerouted|blocked/.test(document.getElementById('pf-toy-results')?.textContent || ''));
  await axe(page, 'home');
  await page.screenshot({ path: join(output, 'home.png'), fullPage: true });

  await connect(page, 'editor');
  await explorerSend(page, 'getMe', 200);
  await explorerSend(page, 'createProject', 201);
  // A retry with the same Idempotency-Key is answered from the ledger, not done twice.
  await page.getByRole('button', { name: 'Send again with the same Idempotency-Key' }).click();
  await page.getByText('Request replayed', { exact: true }).waitFor();
  assert.equal((await sdk('editor').listProjects()).projects.length, 1, 'the replay created nothing');
  await explorerSend(page, 'addSource', 201);
  await explorerSend(page, 'createRevision', 201);
  assert.match(await page.locator('.pf-next button').innerText(), /Record the proposed revision/, 'next step after the as-is revision');
  await explorerSend(page, 'createRevision', 201);
  assert.match(await page.locator('.pf-next button').innerText(), /Add evidence/, 'next step after the proposed revision');
  for (const [op, status] of [['addEvidence', 201], ['createChange', 201]]) await explorerSend(page, op, status);
  await page.getByRole('button', { name: /Confirm the evidence/ }).waitFor();
  await page.screenshot({ path: join(output, 'explorer.png'), fullPage: true });
  // The editor cannot decide: the explorer shows the API's refusal and what to do.
  await explorerSend(page, 'decideChange', 403);
  await page.getByText('Your key\'s role cannot do this').waitFor();
  await axe(page, 'explorer');

  // The client reviewer approves in plain words.
  await connect(page, 'reviewer');
  await page.goto(`${fixture.url}/platform/#/projects`);
  await page.locator('.pf-project').first().click();
  await page.getByRole('heading', { name: 'Waiting on you' }).waitFor();
  assert.ok(await page.getByRole('button', { name: 'Approve' }).isDisabled(), 'approval waits for confirmed evidence');
  // A reason typed before confirming the evidence survives the reload that confirming triggers.
  const reasonText = 'The crate is in the walk frames; the route is fine.';
  await page.getByLabel('Your reason (kept with the decision)').fill(reasonText);
  await page.getByRole('button', { name: 'Confirm', exact: true }).click();
  await toast(page, 'Evidence confirmed.');
  await approvable(page);
  assert.equal(await page.getByLabel('Your reason (kept with the decision)').inputValue(), reasonText, 'the typed reason survives the reload');
  await page.getByRole('button', { name: 'Approve' }).click();
  await toast(page, 'Approved:');
  await page.getByText('approved a change').first().waitFor();
  const [project] = (await sdk('reader').listProjects()).projects;
  const record = (await sdk('reader').getProject(project.id)).project;
  assert.equal(record.changes[0].status, 'approved');
  assert.equal(record.changes[0].decisions.at(-1).actor_name, 'Fixture reviewer');
  await axe(page, 'client view');
  await page.screenshot({ path: join(output, 'client-view.png'), fullPage: true });

  // Keys: refused politely without keys:manage; an admin issues a key once and revokes another.
  await page.goto(`${fixture.url}/platform/#/keys`);
  await page.getByText('Only an admin key can manage keys').waitFor();
  await connect(page, 'admin');
  await page.goto(`${fixture.url}/platform/#/keys`);
  await page.getByRole('cell', { name: /Fixture reader/ }).waitFor();
  await page.getByPlaceholder('e.g. Dana at Acme Robotics').fill('Dana at Acme Robotics');
  await page.getByRole('button', { name: 'Issue key' }).click();
  const secret = (await page.locator('.pf-secret code').textContent()).trim();
  assert.match(secret, /^bsk_[A-Za-z0-9_-]{43}$/);
  assert.equal((await createProjectsClient({ apiKey: secret, baseUrl: `${fixture.url}/api/world/v1` }).me()).actor.name, 'Dana at Acme Robotics');
  const stored = await page.evaluate(() => JSON.stringify({ ...localStorage, ...sessionStorage }));
  assert.ok(!stored.includes(secret), 'an issued key is never stored');
  await page.getByRole('button', { name: 'I saved it' }).click();
  // The service commits the issuance, but the page receives a truncated first response.
  const keyAttempts = [];
  const keyRoute = '**/api/world/v1/keys';
  await page.route(keyRoute, async route => {
    if (route.request().method() !== 'POST') return route.continue();
    const response = await route.fetch();
    keyAttempts.push({ id: route.request().headers()['idempotency-key'], replay: response.headers()['idempotency-replayed'] });
    if (keyAttempts.length === 1) return route.fulfill({ status: 201, contentType: 'application/json', body: '{"key":' });
    return route.fulfill({ response });
  });
  await page.getByPlaceholder('e.g. Dana at Acme Robotics').fill('Retry fixture');
  const keyForm = page.getByRole('form', { name: 'Issue a key' });
  await keyForm.evaluate(form => { form.requestSubmit(); form.requestSubmit(); });
  await page.getByRole('button', { name: 'Retry key request' }).click();
  await page.getByText('The key for Retry fixture was already issued.', { exact: false }).waitFor();
  await page.unroute(keyRoute);
  assert.equal(keyAttempts.length, 2, 'one submission and one explicit retry');
  assert.ok(keyAttempts[0].id);
  assert.equal(keyAttempts[1].id, keyAttempts[0].id);
  assert.equal(keyAttempts[1].replay, 'true');
  assert.equal((await sdk('admin').listKeys()).keys.filter(k => k.actor_name === 'Retry fixture').length, 1);
  assert.equal(await page.getByRole('button', { name: 'Copy key' }).count(), 0);
  const readerRow = page.getByRole('row', { name: /Fixture reader/ });
  await readerRow.getByRole('button', { name: 'Revoke' }).click();
  await readerRow.getByRole('button', { name: /Revoke Fixture reader/ }).click();
  await toast(page, 'no longer works');
  await assert.rejects(sdk('reader').me(), error => error.code === 'invalid-api-key');
  await axe(page, 'keys');

  // Organization: who has access, what happened (including the revocation above) and deleting a project by its title.
  await page.goto(`${fixture.url}/platform/#/team`);
  await page.getByRole('heading', { name: /people have live access/ }).waitFor();
  await page.getByRole('row', { name: /Dana at Acme Robotics/ }).getByText('1 live key').waitFor();
  await page.getByRole('row', { name: /Fixture reader/ }).getByText('No live key').waitFor();
  await axe(page, 'team');
  await page.goto(`${fixture.url}/platform/#/audit`);
  await page.getByRole('row', { name: /revoked a key/ }).first().waitFor();
  const download = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Download CSV' }).click();
  const csv = await readFile(await (await download).path(), 'utf8');
  assert.match(csv.split('\n')[0], /^at,category,type,actor_id,actor_name,actor_role,project_id,resource_id,detail$/);
  assert.ok(csv.includes('key.revoked') && csv.includes('project.created'));
  await page.getByLabel('Show').selectOption('project');
  assert.equal(await page.getByRole('row', { name: /revoked a key/ }).count(), 0);
  await axe(page, 'audit log');
  const doomed = (await sdk('editor').createProject({ title: 'Delete me <b>now</b>' })).project;
  await page.goto(`${fixture.url}/platform/#/projects/${doomed.id}`);
  const zone = page.getByRole('form', { name: 'Delete this project' });
  const confirmDelete = zone.getByRole('button', { name: 'Delete this project' });
  await zone.waitFor();
  assert.equal(await confirmDelete.isDisabled(), true);
  await zone.getByLabel('Project title').fill('Delete me');
  assert.equal(await confirmDelete.isDisabled(), true, 'a partial title does not arm deletion');
  await zone.getByLabel('Project title').fill('Delete me <b>now</b>');
  await axe(page, 'delete card');
  await confirmDelete.click();
  await toast(page, 'Deleted');
  await page.waitForURL(/#\/projects$/);
  await assert.rejects(sdk('editor').getProject(doomed.id), error => error.code === 'not-found');
  await page.goto(`${fixture.url}/platform/#/audit`);
  await page.getByRole('row', { name: /deleted a project/ }).waitFor();

  await page.goto(`${fixture.url}/platform/#/usage`);
  await page.getByRole('meter', { name: 'Projects' }).waitFor();
  await page.goto(`${fixture.url}/platform/#/docs`);
  await page.getByRole('heading', { name: 'The eight words' }).waitFor();
  await axe(page, 'docs');

  // Hostile text from the API is shown as text.
  await sdk('editor').createProject({ title: '<img src=x onerror="window.platformXss=1">Aisle' });
  await page.goto(`${fixture.url}/platform/#/projects`);
  await page.getByText('<img src=x onerror="window.platformXss=1">Aisle').waitFor();
  assert.equal(await page.evaluate(() => window.platformXss), undefined);
  await noStoredKeys(page);

  // Dark mode keeps working.
  await page.locator('#pf-theme').click();
  assert.ok(['dark', 'light'].includes(await page.evaluate(() => document.documentElement.dataset.theme)));
  await page.goto(`${fixture.url}/platform/#/`);
  await page.getByRole('heading', { name: /Build with/ }).waitFor();
  await axe(page, 'home, other theme');
  await context.close();

  // ---------------------------------------------------------------- sandbox, phone
  const phone = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 });
  const p = await phone.newPage();
  watch(p);
  await p.goto(`${fixture.url}/platform/`, { waitUntil: 'networkidle' });
  await noOverflow(p, 'phone home');
  await p.getByRole('button', { name: 'Start in the sandbox' }).click();
  await p.waitForFunction(() => document.getElementById('pf-mode')?.dataset.mode === 'sandbox');
  await p.getByRole('button', { name: 'Fill the sandbox with a sample site' }).click();
  await p.getByRole('heading', { name: 'Warehouse aisle 4 (sample)' }).waitFor();
  await p.getByRole('button', { name: 'Confirm', exact: true }).click();
  await toast(p, 'Evidence confirmed.');
  await approvable(p);
  await p.getByLabel('Your reason (kept with the decision)').fill('Looks right.');
  await p.getByRole('button', { name: 'Approve' }).click();
  await toast(p, 'Approved:');
  await noOverflow(p, 'phone client view');
  // The sandbox is the only mode that shows the role switch, so scan it here too (dark violet once failed contrast).
  await axe(p, 'sandbox client view');
  await p.screenshot({ path: join(output, 'phone-client-view.png'), fullPage: true });
  // Only a key with project:delete sees the delete card; in the sandbox the reviewer has none, the admin does.
  assert.equal(await p.getByRole('form', { name: 'Delete this project' }).count(), 0);
  await p.locator('#pf-role').getByRole('button', { name: 'Admin' }).click();
  await p.getByRole('form', { name: 'Delete this project' }).waitFor();
  await noOverflow(p, 'phone delete card');
  await axe(p, 'sandbox delete card');
  await p.goto(`${fixture.url}/platform/#/audit`);
  await p.getByRole('row', { name: /approved a change/ }).waitFor();
  await noOverflow(p, 'phone audit log');
  await p.goto(`${fixture.url}/platform/#/team`);
  await p.getByRole('heading', { name: '4 of 4 people have live access' }).waitFor();
  await noOverflow(p, 'phone team');
  // The person who proposed cannot approve: in the sandbox, the page says so and offers to switch.
  await p.locator('#pf-role').getByRole('button', { name: 'Operator' }).click();
  await p.goto(`${fixture.url}/platform/#/explorer/decideChange`);
  await p.getByRole('heading', { name: /Record approval/ }).waitFor();
  await noOverflow(p, 'phone explorer');
  await p.goto(`${fixture.url}/platform/#/processing`);
  await p.getByText('The sandbox does not run processing').waitFor();
  await p.goto(`${fixture.url}/platform/#/`);
  assert.equal((await p.locator('.pf-checklist li.is-done').count()) >= 4, true, 'the sandbox walk ticks the checklist');
  await noOverflow(p, 'phone home after');
  await noStoredKeys(p);
  await phone.close();

  assert.deepEqual(errors, [], 'no page or console errors');
  console.log(`platform smoke passed; screenshots in ${output}`);
} finally {
  await browser.close();
  await fixture.close();
}
