// The public status page (brainsnn-r3f-app/public/status): it reads only public endpoints, says what it measured, and
// reports failures rather than hiding them.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { CHECKS, runChecks, headline } from '../../brainsnn-r3f-app/public/status/status.mjs';

const reply = (status, body) => ({ ok: status >= 200 && status < 300, status, json: async () => { if (body === undefined) throw new Error('not json'); return body; } });

test('everything working, with one request per endpoint', async () => {
  const calls = [];
  const results = await runChecks(async url => { calls.push(url); return url === '/healthz' ? reply(200, { status: 'ok' }) : reply(200, { available: true, object_storage: { configured: true } }); });
  assert.deepEqual(results.map(r => [r.id, r.state]), [['website', 'up'], ['projects', 'up'], ['files', 'up']]);
  assert.deepEqual(calls.sort(), ['/api/world/v1/status', '/healthz'], 'the shared status endpoint is read once');
  assert.equal(headline(results), 'Every checked service is working.');
});

test('a storage outage, an invalid bucket configuration and a dead site are each reported', async () => {
  let results = await runChecks(async url => url === '/healthz' ? reply(200, { status: 'ok' }) : reply(200, { available: false, object_storage: { configured: true, configuration_invalid: true } }));
  assert.deepEqual(results.map(r => r.state), ['up', 'down', 'down']);
  assert.equal(headline(results), '2 of 3 services are not working.');
  results = await runChecks(async () => { throw new TypeError('network'); });
  assert.ok(results.every(r => r.state === 'down' && r.ms === null));
  assert.equal(headline(results), 'BrainSNN is not working right now.');
  results = await runChecks(async () => reply(502, undefined));
  assert.ok(results.every(r => r.state === 'down'));
});

test('a hanging endpoint times out instead of leaving the page on "Checking"', async () => {
  const results = await runChecks((url, { signal }) => new Promise((_, reject) => signal.addEventListener('abort', () => reject(new Error('aborted')))), 50);
  assert.ok(results.every(r => r.state === 'down'));
});

test('the page checks only public endpoints and claims no independent monitoring', async () => {
  assert.ok(CHECKS.every(c => ['/healthz', '/api/world/v1/status'].includes(c.url)));
  const html = await readFile(new URL('../../brainsnn-r3f-app/public/status/index.html', import.meta.url), 'utf8');
  assert.match(html, /served by the same system it checks/);
  const trust = await readFile(new URL('../../brainsnn-r3f-app/public/trust/index.html', import.meta.url), 'utf8');
  assert.match(trust, /not independent monitoring/);
});
