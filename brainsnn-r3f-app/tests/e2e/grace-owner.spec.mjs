import { test, expect } from '@playwright/test';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { createProjectTestPool } from '../../../tests/world/helpers/project-test-pool.mjs';
import { createPlaceConnectorAdmin } from '../../src/server/placeConnectorAdmin.js';
import { createPlaceConnectorStore } from '../../src/server/placeConnectorStore.js';
import { createWorldWorkerProxy } from '../../src/server/worldWorkerProxy.js';
import { testBuilding } from '../../src/place/testBuilding.js';

// Exercise the real sign-in, owner routes, simulation worker and PostgreSQL
// schema in isolation. The temporary building and owner never leave this test.
test('Grace keeps field trials bound to the chosen building, version and decision', async ({ page }) => {
  const pool = await createProjectTestPool({ connectionString: '' });
  const store = createPlaceConnectorStore({ pool, env: {} });
  const passcode = randomBytes(24).toString('hex');
  const sessions = createWorldWorkerProxy({ WORLD_SITE_PASSCODE: passcode, WORLD_WORKER_INTERNAL_URL: 'http://127.0.0.1:1/' });
  const app = express();
  app.use('/api/world', sessions.handle);
  app.use('/api/xio-connect', express.json(), createPlaceConnectorAdmin({
    store, authorize: req => sessions.ownerSession(req), siteUrl: 'http://localhost',
  }));
  app.use(express.static(fileURLToPath(new URL('../../public/', import.meta.url))));
  const server = app.listen(0, '127.0.0.1');
  try {
    await once(server, 'listening');
    const by = 'Test owner';
    const { id } = await store.putPlace(testBuilding(), { by });
    const other = await store.putPlace(testBuilding({ id: 'maple-house-2', name: 'Second property' }), { by });
    const site = {
      schema: 'brainsnn.site-rehearsal.v1',
      world: { schema: 'brainsnn.world.v1', name: 'Test floor', width: 12, depth: 10, provenance: 'observed',
        scaleReviewed: true, mapReviewed: true, start: { x: 1.5, z: 5 }, objects: [] },
      goal: { x: 10.5, z: 5 },
      robot: { name: 'Test robot', width: 0.55, depth: 0.68, speed: 0.5, margin: 0.15 },
      additions: [{ id: 'cart', kind: 'obstacle', x: 5, z: 4, w: 1, d: 2, h: 1.2 }],
    };
    const loadSite = () => page.setInputFiles('#site', {
      name: 'test.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(site)),
    });
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.goto('http://127.0.0.1:' + server.address().port + '/connect/replay/');
    await expect(page.locator('#owner-panel')).toBeHidden();
    await page.click('#approve');
    await page.click('#fill');
    await page.click('#save-result');
    await expect(page.locator('#outcome')).toContainText('Fictional shift');
    await page.evaluate(() => {
      const key = 'brainsnn.replay.hotel.history.v1';
      const [row] = JSON.parse(sessionStorage.getItem(key));
      sessionStorage.setItem(key, JSON.stringify([null, { ...row, config: {} }, { ...row, outcome: {} }, row]));
    });
    await page.reload();
    await expect(page.locator('#history button')).toHaveCount(1);
    await expect(page.locator('#decision')).toContainText('pending');
    await loadSite();
    await page.fill('#passcode', passcode);
    await page.click('#signin button');
    await page.selectOption('#place', id);
    await page.click('#tune summary');
    await page.fill('[name=width]', '0.62');
    await page.fill('[name=depth]', '0.79');
    await page.click('#settings button');
    await page.click('#save-owner');
    await page.fill('#why', 'Supervised test only');
    await page.click('#approve');
    for (const [key, value] of Object.entries({ completed: 23, onTime: 21, interventions: 28, minutes: 36.5, cost: 7.88 })) {
      await page.fill('#actual input[name=' + key + ']', String(value));
    }
    await page.click('#save-result');
    await expect(page.locator('#outcome')).toContainText('23/24 completed');
    const [saved] = await store.listReplays(id);
    expect(saved).toMatchObject({ site, config: { width: 0.62, depth: 0.79 }, decision: 'approved',
      outcome: { interventions: 28, source: 'operator' }, physicalValidated: false, hardwareCommands: false });
    await page.click('#next-feedback');
    await expect(page.locator('#state')).toHaveText('On hold');
    await expect(page.locator('#approve')).toBeHidden();
    await page.click('#save-owner');
    await expect(page.locator('#decision')).toContainText('held');
    const records = await store.listReplays(id);
    const feedback = records.find(row => row.basedOnReplayId === saved.id);
    expect(feedback).toMatchObject({decision:'held',outcome:null,basedOn:{planId:saved.planId,receiptId:saved.receiptId,reportedSource:'operator'}});
    await page.selectOption('#place', other.id);
    await page.click('#refresh');
    await expect(page.locator('#prior')).toContainText('No trials');
    await expect(page.locator('#outcome')).toBeEmpty();
    await page.reload();
    await loadSite();
    await page.selectOption('#place', id);
    await page.click('#refresh');
    await page.locator('#prior button').filter({hasText:'approved'}).click();
    await expect(page.locator('#outcome')).toContainText('23/24 completed');
    await page.click('[data-goal="45 minutes"]');
    await page.click('#save-owner');
    await page.fill('#why', 'Recheck the site');
    await store.putPlace(testBuilding({ name: 'New revision' }), { by });
    await page.click('#approve');
    await expect(page.locator('#review-error')).toContainText('Reload');
    await page.click('#refresh');
    await expect(page.locator('#place option:checked')).toContainText('v2');
    await expect(page.locator('#prior button').first()).toBeDisabled();
    await page.click('#logout');
    await expect(page.locator('#signin')).toBeVisible();
    expect(errors).toEqual([]);
  } finally {
    server.close();
    await pool.end();
  }
});
