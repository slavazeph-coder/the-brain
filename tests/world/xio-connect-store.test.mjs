import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import {
  CONNECTOR_LIMITS,
  ConnectorError,
  canonicalJson,
  checkConnectorRecord,
  createPlaceConnectorStore,
  keepUsageTrimmed,
} from '../../brainsnn-r3f-app/src/server/placeConnectorStore.js';
import { createPrivatePlaceMcpEndpoint } from '../../brainsnn-r3f-app/src/server/placeMcp.js';
import { createPlaceConnectorAdmin } from '../../brainsnn-r3f-app/src/server/placeConnectorAdmin.js';
import { LINK_TOKEN, linkDigest } from '../../brainsnn-r3f-app/src/server/placeLinks.js';
import { testBuilding } from '../../brainsnn-r3f-app/src/place/testBuilding.js';
import { DEMO_PLACE } from '../../brainsnn-r3f-app/src/place/demoPlace.js';
import { createProjectTestPool } from './helpers/project-test-pool.mjs';

const require = createRequire(new URL('../../brainsnn-r3f-app/package.json', import.meta.url));
const express = require('express');
const { Client } = require('@modelcontextprotocol/sdk/client/index.js');
const { StreamableHTTPClientTransport } = require('@modelcontextprotocol/sdk/client/streamableHttp.js');

const TABLES = ['xio_connect_usage_daily', 'xio_connect_links', 'xio_connect_place_versions', 'xio_connect_places',
  'xio_connect_schema_migrations', 'xio_connect_reviews', 'xio_connect_replays'];
const BY = { by: 'Owner (test)' };

async function fixture() {
  const pool = await createProjectTestPool();
  for (const table of TABLES) await pool.query(`DROP TABLE IF EXISTS ${table} CASCADE`);
  let clock = Date.parse('2026-12-20T15:00:00Z');
  const store = createPlaceConnectorStore({ pool, env: {}, now: () => clock });
  return {
    pool,
    store,
    at: (when) => { clock = Date.parse(when); },
    advance: (ms) => { clock += ms; },
    close: () => pool.end(),
  };
}

async function refuses(promise, code) {
  await assert.rejects(promise, (error) => error instanceof ConnectorError && error.code === code);
}

test('xio connect store: saves a building, keeps every version, and ignores an identical save', async () => {
  const f = await fixture();
  try {
    const first = await f.store.putPlace(testBuilding(), BY);
    assert.equal(first.id, 'elm-street-12');
    assert.equal(first.version, 1);
    assert.equal(first.changed, true);
    const again = await f.store.putPlace(testBuilding(), BY);
    assert.equal(again.changed, false);
    assert.equal(again.version, 1);
    f.advance(60000);
    const edited = testBuilding();
    edited.shutoffs.find((shutoff) => shutoff.id === 'sh-4b-fixtures').location = {
      value: 'Under the kitchen sink, behind the bin.', status: 'observed', by: 'Building manager', at: '2026-12-20', evidence: 'photo:walk-2026-12-20/004',
    };
    const second = await f.store.putPlace(edited, { by: 'Building manager' });
    assert.equal(second.version, 2);
    assert.equal(second.updated_by, 'Building manager');
    const versions = await f.store.listVersions('elm-street-12');
    assert.deepEqual(versions.map((version) => [version.version, version.saved_by]), [[2, 'Building manager'], [1, 'Owner (test)']]);
    const old = await f.store.getPlace('elm-street-12', { version: 1 });
    assert.equal(old.record.shutoffs.find((shutoff) => shutoff.id === 'sh-4b-fixtures').location.status, 'unknown');
    const current = await f.store.getPlace('elm-street-12');
    assert.equal(current.version, 2);
    assert.equal(current.record.shutoffs.find((shutoff) => shutoff.id === 'sh-4b-fixtures').location.status, 'observed');
    assert.equal(current.record_sha256, checkConnectorRecord(edited).sha256);
    await refuses(f.store.getPlace('elm-street-12', { version: 9 }), 'version-not-found');
    await refuses(f.store.getPlace('nowhere-1'), 'place-not-found');
  } finally {
    await f.close();
  }
});

test('xio connect store: refuses the demo, an invalid record, a bad id, an oversized record and an unnamed save', async () => {
  const f = await fixture();
  try {
    await refuses(f.store.putPlace(structuredClone(DEMO_PLACE), BY), 'invalid-input');
    await assert.rejects(f.store.putPlace(testBuilding({ contacts: [] }), BY), (error) => {
      assert.equal(error.code, 'invalid-input');
      assert.match(error.problems.join('\n'), /contacts must list at least one person to call/);
      return true;
    });
    await refuses(f.store.putPlace(testBuilding({ id: 'Elm Street' }), BY), 'invalid-input');
    const huge = testBuilding();
    huge.assets[0].aliases = Array.from({ length: 3000 }, (_, index) => `alias-${index}-${'x'.repeat(80)}`);
    await assert.rejects(f.store.putPlace(huge, BY), /the limit is 262144/);
    await refuses(f.store.putPlace(testBuilding(), { by: '' }), 'invalid-input');
    assert.deepEqual(await f.store.listPlaces(), []);
    // Key order does not change the digest, so re-saving a re-serialized record is a no-op.
    assert.equal(canonicalJson({ b: 1, a: [1, { d: 2, c: 3 }] }), canonicalJson({ a: [1, { c: 3, d: 2 }], b: 1 }));
  } finally {
    await f.close();
  }
});

test('xio connect store: a link is shown once, stored as a digest, and opens only its building', async () => {
  const f = await fixture();
  try {
    await f.store.putPlace(testBuilding(), BY);
    await f.store.putPlace(testBuilding({ id: 'oak-avenue-3', name: 'Oak Avenue 3' }), BY);
    const { link, token } = await f.store.mintLink('elm-street-12', { label: 'Front desk', by: 'Owner (test)', days: 30 });
    assert.match(token, LINK_TOKEN);
    assert.equal(link.state, 'active');
    assert.equal(link.label, 'Front desk');
    assert.equal(link.expires_at, '2027-01-19T15:00:00.000Z');
    assert.equal('token' in link || 'digest' in link, false);
    const stored = (await f.pool.query('SELECT * FROM xio_connect_links')).rows;
    assert.equal(stored.length, 1);
    assert.equal(stored[0].digest, linkDigest(token));
    assert.equal(JSON.stringify(stored).includes(token), false);
    const opened = await f.store.resolveLink(token);
    assert.equal(opened.place.id, 'elm-street-12');
    assert.equal(opened.place.record.name, 'Elm Street 12');
    assert.equal(opened.link.id, link.id);
    assert.equal(await f.store.resolveLink(`${token.slice(0, -1)}${token.endsWith('A') ? 'B' : 'A'}`), null);
    assert.equal(await f.store.resolveLink('xcl_short'), null);
    const listed = await f.store.listLinks('elm-street-12');
    assert.deepEqual(listed.map((item) => [item.id, item.state]), [[link.id, 'active']]);
    assert.deepEqual(await f.store.listLinks('oak-avenue-3'), []);
    await refuses(f.store.mintLink('nowhere-1', { label: 'Desk', by: 'Owner (test)' }), 'place-not-found');
    await refuses(f.store.mintLink('elm-street-12', { label: '', by: 'Owner (test)' }), 'invalid-input');
    await refuses(f.store.mintLink('elm-street-12', { label: 'Desk', by: 'Owner (test)', days: CONNECTOR_LIMITS.linkDays + 1 }), 'invalid-input');
  } finally {
    await f.close();
  }
});

test('xio connect store: links expire and revoke, and turning a building off stops all of its links', async () => {
  const f = await fixture();
  try {
    await f.store.putPlace(testBuilding(), BY);
    const short = await f.store.mintLink('elm-street-12', { label: 'Contractor, this week', by: 'Owner (test)', days: 1 });
    const desk = await f.store.mintLink('elm-street-12', { label: 'Front desk', by: 'Owner (test)' });
    f.advance(2 * 86400000);
    assert.equal(await f.store.resolveLink(short.token), null);
    assert.ok(await f.store.resolveLink(desk.token));
    const states = Object.fromEntries((await f.store.listLinks('elm-street-12')).map((item) => [item.label, item.state]));
    assert.deepEqual(states, { 'Contractor, this week': 'expired', 'Front desk': 'active' });
    await f.store.setPlaceDisabled('elm-street-12', true);
    assert.equal(await f.store.resolveLink(desk.token), null);
    await f.store.setPlaceDisabled('elm-street-12', false);
    assert.ok(await f.store.resolveLink(desk.token));
    const revoked = await f.store.revokeLink(desk.link.id, { by: 'Owner (test)' });
    assert.equal(revoked.changed, true);
    assert.equal(revoked.link.state, 'revoked');
    assert.equal(revoked.link.revoked_by, 'Owner (test)');
    assert.equal(await f.store.resolveLink(desk.token), null);
    assert.equal((await f.store.revokeLink(desk.link.id, BY)).changed, false);
    await refuses(f.store.revokeLink('lnk_000000000000000000000000', BY), 'link-not-found');
    await refuses(f.store.revokeLink('not-a-link', BY), 'invalid-input');
    const [place] = await f.store.listPlaces();
    assert.equal(place.active_links, 0);
  } finally {
    await f.close();
  }
});

test('xio connect store: counts calls per day and tool, ignores unknown tools, and marks the link as used', async () => {
  const f = await fixture();
  try {
    await f.store.putPlace(testBuilding(), BY);
    const { link } = await f.store.mintLink('elm-street-12', { label: 'Front desk', by: 'Owner (test)' });
    const use = (tool, ok = true) => f.store.recordUse({ placeId: 'elm-street-12', linkId: link.id, tool, ok });
    await use('find_shutoff');
    await use('find_shutoff');
    await use('find_shutoff', false);
    await use('get_place');
    await use('delete_everything');
    f.at('2026-12-21T09:00:00Z');
    await use('get_place');
    const { rows, since, until } = await f.store.usage({ days: 7 });
    assert.equal(since, '2026-12-15');
    assert.equal(until, '2026-12-21');
    assert.deepEqual(rows.map((row) => [row.day, row.tool, row.calls, row.failures]), [
      ['2026-12-21', 'get_place', 1, 0],
      ['2026-12-20', 'find_shutoff', 3, 1],
      ['2026-12-20', 'get_place', 1, 0],
    ]);
    const [listed] = await f.store.listLinks('elm-street-12');
    assert.equal(listed.last_used_at, '2026-12-21T09:00:00.000Z');
    await refuses(f.store.usage({ days: 0 }), 'invalid-input');
  } finally {
    await f.close();
  }
});

test('xio connect store: usage counts older than the retention window are deleted, at most once a day', async () => {
  const f = await fixture();
  try {
    await f.store.putPlace(testBuilding(), BY);
    const { link } = await f.store.mintLink('elm-street-12', { label: 'Front desk', by: 'Owner (test)' });
    const use = () => f.store.recordUse({ placeId: 'elm-street-12', linkId: link.id, tool: 'get_place', ok: true });
    f.at('2025-10-01T12:00:00Z');
    await use();
    const days = async () => (await f.pool.query(`SELECT to_char(day, 'YYYY-MM-DD') AS day FROM xio_connect_usage_daily ORDER BY day`)).rows.map((row) => row.day);
    assert.deepEqual(await days(), ['2025-10-01']);
    // 2026-12-20 is 445 days later: past the 400-day window, so the first call of the day removes the old count.
    f.at('2026-12-20T12:00:00Z');
    await use();
    assert.deepEqual(await days(), ['2026-12-20']);
  } finally {
    await f.close();
  }
});

test('xio connect store: old usage counts are deleted on a timer, even when no assistant calls', async () => {
  const f = await fixture();
  try {
    await f.store.putPlace(testBuilding(), BY);
    const { link } = await f.store.mintLink('elm-street-12', { label: 'Front desk', by: 'Owner (test)' });
    const use = () => f.store.recordUse({ placeId: 'elm-street-12', linkId: link.id, tool: 'get_place', ok: true });
    const days = async () => (await f.pool.query(`SELECT to_char(day, 'YYYY-MM-DD') AS day FROM xio_connect_usage_daily ORDER BY day`)).rows.map((row) => row.day);
    f.at('2025-10-01T12:00:00Z');
    await use();
    f.at('2025-12-01T12:00:00Z');
    await use();
    // The first count is 400 days old today, which is still kept; a day later it goes, with no call to prompt it.
    f.at('2026-11-05T12:00:00Z');
    assert.equal(await f.store.purgeUsage(), 0);
    f.at('2026-11-06T12:00:00Z');
    assert.equal(await f.store.purgeUsage(), 1);
    assert.deepEqual(await days(), ['2025-12-01']);
  } finally {
    await f.close();
  }
});

test('xio connect store: the timer runs soon after start and then daily, and a failure is reported and tried again', async () => {
  const runs = [];
  const warned = [];
  let failing = true;
  const store = { enabled: true, purgeUsage: async () => { runs.push(1); if (failing) { failing = false; throw new Error('elm-street-12 is private'); } return 0; } };
  const stop = keepUsageTrimmed(store, { firstMs: 5, everyMs: 10, warn: (text) => warned.push(text) });
  // The timers are unref'd, so this one keeps the test's process alive until they have run.
  for (let i = 0; i < 200 && runs.length < 3; i += 1) await new Promise((resolve) => setTimeout(resolve, 10));
  stop();
  assert.ok(runs.length >= 3, `ran ${runs.length} times`);
  assert.deepEqual(warned, ['XIO Connect could not delete old usage counts. It will try again in a day.']);
  const after = runs.length;
  await new Promise((resolve) => setTimeout(resolve, 40));
  assert.equal(runs.length, after);
});

test('xio connect store: with no database there is nothing to trim', async () => {
  let ran = false;
  const stop = keepUsageTrimmed({ enabled: false, purgeUsage: async () => { ran = true; return 0; } }, { firstMs: 1, everyMs: 1 });
  await new Promise((resolve) => setTimeout(resolve, 20));
  stop();
  assert.equal(ran, false);
});

test('xio connect store: deleting a building removes its record, versions, links and counts, and needs the id twice', async () => {
  const f = await fixture();
  try {
    await f.store.putPlace(testBuilding(), BY);
    await f.store.putPlace(testBuilding({ emergency: 'Call the on-call number first.' }), BY);
    const { link, token } = await f.store.mintLink('elm-street-12', { label: 'Front desk', by: 'Owner (test)' });
    await f.store.recordUse({ placeId: 'elm-street-12', linkId: link.id, tool: 'get_place', ok: true });
    await refuses(f.store.deletePlace('elm-street-12'), 'invalid-input');
    await refuses(f.store.deletePlace('elm-street-12', { confirm: 'elm-street-1' }), 'invalid-input');
    assert.deepEqual(await f.store.deletePlace('elm-street-12', { confirm: 'elm-street-12' }), { id: 'elm-street-12', deleted: true, versions: 2, links: 1, usage_rows: 1 });
    assert.equal(await f.store.resolveLink(token), null);
    for (const table of TABLES.slice(0, 4)) {
      assert.equal(Number((await f.pool.query(`SELECT count(*) AS n FROM ${table}`)).rows[0].n), 0, table);
    }
    await refuses(f.store.deletePlace('elm-street-12', { confirm: 'elm-street-12' }), 'place-not-found');
  } finally {
    await f.close();
  }
});

test('xio connect store: the pilot gate counts buildings answered in each of the last two weeks', async () => {
  const f = await fixture();
  try {
    const ids = ['b-one', 'b-two', 'b-three', 'b-four', 'b-five'];
    const links = {};
    for (const id of ids) {
      await f.store.putPlace(testBuilding({ id, name: `Building ${id}` }), BY);
      links[id] = (await f.store.mintLink(id, { label: 'Staff', by: 'Owner (test)' })).link.id;
    }
    const use = (id, ok = true) => f.store.recordUse({ placeId: id, linkId: links[id], tool: 'find_shutoff', ok });
    f.at('2026-12-08T12:00:00Z');
    for (const id of ['b-one', 'b-two', 'b-three', 'b-five']) await use(id);
    await use('b-four', false);
    f.at('2026-12-16T12:00:00Z');
    for (const id of ['b-one', 'b-two', 'b-three', 'b-four', 'b-five']) await use(id);
    await f.store.setPlaceDisabled('b-five', true);
    f.at('2026-12-20T15:00:00Z');
    const gate = await f.store.gate({ weeks: 2, need: 3 });
    assert.equal(gate.as_of, '2026-12-20');
    assert.deepEqual(gate.buildings[0].weeks.map((week) => [week.from, week.to]), [['2026-12-14', '2026-12-20'], ['2026-12-07', '2026-12-13']]);
    const verdicts = Object.fromEntries(gate.buildings.map((building) => [building.id, building.passes]));
    // b-four only failed in the first week; b-five was turned off.
    assert.deepEqual(verdicts, { 'b-five': false, 'b-four': false, 'b-one': true, 'b-three': true, 'b-two': true });
    assert.equal(gate.passing, 3);
    assert.equal(gate.passes, true);
    assert.equal((await f.store.gate({ weeks: 2, need: 4 })).passes, false);
  } finally {
    await f.close();
  }
});

test('xio connect store: a stored building answers through its private link, end to end, and the call is counted', async () => {
  const f = await fixture();
  const logs = [];
  let server;
  let client;
  try {
    await f.store.putPlace(testBuilding(), BY);
    const { link, token } = await f.store.mintLink('elm-street-12', { label: 'Front desk', by: 'Owner (test)' });
    const endpoint = createPrivatePlaceMcpEndpoint({ store: f.store, siteUrl: 'https://www.brainsnn.com', log: (entry) => logs.push(entry) });
    const app = express();
    app.use('/mcp', endpoint.validateOrigin, express.json({ limit: '32kb' }));
    app.post('/mcp/p/:token', endpoint.handle);
    server = app.listen(0, '127.0.0.1');
    await new Promise((resolve) => server.once('listening', resolve));
    const url = new URL(`http://127.0.0.1:${server.address().port}/mcp/p/${token}`);
    client = new Client({ name: 'store-e2e', version: '1.0.0' });
    await client.connect(new StreamableHTTPClientTransport(url));
    const answer = await client.callTool({ name: 'find_shutoff', arguments: { utility: 'water', unit: '4B' } });
    assert.equal(answer.structuredContent.recommended, 'sh-riser-b');
    assert.deepEqual(answer.structuredContent.shutoffs.find((shutoff) => shutoff.id === 'sh-riser-b').stepsVerified, { by: 'Building manager', at: '2026-12-15' });
    let rows = [];
    for (let tries = 0; tries < 50 && rows.length === 0; tries += 1) {
      rows = (await f.store.usage({ days: 1 })).rows;
      if (rows.length === 0) await new Promise((resolve) => setTimeout(resolve, 20));
    }
    assert.deepEqual(rows.map((row) => [row.place_id, row.tool, row.calls]), [['elm-street-12', 'find_shutoff', 1]]);
    await f.store.revokeLink(link.id, BY);
    endpoint.forget();
    const after = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list' }) });
    assert.equal(after.status, 404);
    assert.equal(JSON.stringify(logs).includes(token), false);
  } finally {
    await client?.close().catch(() => {});
    server?.closeAllConnections();
    if (server) await new Promise((resolve) => server.close(resolve));
    await f.close();
  }
});

test('xio connect store: without a database it says so instead of pretending', async () => {
  const store = createPlaceConnectorStore({ env: {} });
  assert.equal(store.enabled, false);
  assert.deepEqual(await store.status(), { available: false });
  await refuses(store.putPlace(testBuilding(), BY), 'connector-store-unavailable');
  assert.equal(createPlaceConnectorStore({ env: { DATABASE_URL: 'postgres://user@127.0.0.1:1/none', XIO_CONNECT_PRIVATE_ENABLED: '0' } }).enabled, false);
});

test('xio connect admin API: owner-only, saves records, shows a new link once, and revokes it', async () => {
  const f = await fixture();
  let revokes = 0;
  const app = express();
  app.use('/api/xio-connect', express.json({ limit: '1mb' }), createPlaceConnectorAdmin({
    store: f.store,
    authorize: (req) => (req.get('authorization') === 'Bearer owner-session' ? { kind: 'owner' } : null),
    siteUrl: 'https://www.brainsnn.com',
    onRevoke: () => { revokes += 1; },
    waitlist: { list: async () => [
      { email: 'a@example.com', name: 'Pat', source: 'connect-move-out', updated_at: '2026-12-19T10:00:00.000Z' },
      { email: 'b@example.com', name: 'Sam', source: 'connect-appfolio-claude', updated_at: '2026-12-20T09:00:00.000Z' },
      { email: 'c@example.com', name: 'Lee', source: 'api', updated_at: '2026-12-20T11:00:00.000Z' },
    ] },
  }));
  const server = app.listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  const base = `http://127.0.0.1:${server.address().port}/api/xio-connect`;
  const call = async (method, path, body, owner = true) => {
    const response = await fetch(`${base}${path}`, { method, headers: { 'content-type': 'application/json', ...(owner ? { authorization: 'Bearer owner-session' } : {}) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    return { status: response.status, cache: response.headers.get('cache-control'), body: await response.json() };
  };
  try {
    const anonymous = await call('GET', '/places', undefined, false);
    assert.equal(anonymous.status, 401);
    assert.equal(anonymous.cache, 'no-store');
    const saved = await call('PUT', '/places/elm-street-12', testBuilding());
    assert.equal(saved.status, 200);
    assert.equal(saved.body.version, 1);
    assert.equal(saved.body.updated_by, 'Site owner (web)');
    assert.equal((await call('PUT', '/places/oak-avenue-3', testBuilding())).status, 422);
    const broken = await call('PUT', '/places/elm-street-12', testBuilding({ emergency: '' }));
    assert.equal(broken.status, 422);
    assert.match(broken.body.problems.join('\n'), /emergency must be text/);
    const minted = await call('POST', '/places/elm-street-12/links', { label: 'Front desk', days: 30 });
    assert.equal(minted.status, 201);
    assert.match(minted.body.token, LINK_TOKEN);
    assert.equal(minted.body.url, `https://www.brainsnn.com/mcp/p/${minted.body.token}`);
    const listed = await call('GET', '/places/elm-street-12/links');
    assert.equal(JSON.stringify(listed.body).includes(minted.body.token), false);
    assert.deepEqual(listed.body.links.map((link) => link.state), ['active']);
    const revoked = await call('POST', `/links/${minted.body.link.id}/revoke`);
    assert.equal(revoked.body.changed, true);
    assert.equal(revokes, 1);
    assert.equal(await f.store.resolveLink(minted.body.token), null);
    assert.equal((await call('GET', '/usage?days=two')).status, 422);
    assert.equal((await call('GET', '/gate?weeks=2&need=1')).body.total, 1);
    assert.equal((await call('GET', '/places/elm-street-12?version=1')).body.record.id, 'elm-street-12');
    // Sign-ups per page: XIO Connect pages only, and no names or addresses leave the server.
    const demand = await call('GET', '/demand');
    assert.equal(demand.body.total, 2);
    assert.deepEqual(demand.body.pages.slice(0, 2).map((row) => [row.path, row.signups]), [['/connect/appfolio/claude/', 1], ['/connect/q/move-out/', 1]]);
    assert.equal(/@|Pat|Sam/.test(JSON.stringify(demand.body)), false);
    assert.equal((await call('GET', '/demand', undefined, false)).status, 401);
    const offline = express();
    offline.use('/x', createPlaceConnectorAdmin({ store: createPlaceConnectorStore({ env: {} }), authorize: () => true, siteUrl: 'https://www.brainsnn.com' }));
    const other = offline.listen(0, '127.0.0.1');
    await new Promise((resolve) => other.once('listening', resolve));
    try {
      const response = await fetch(`http://127.0.0.1:${other.address().port}/x/places`);
      assert.equal(response.status, 503);
      assert.equal((await response.json()).code, 'connector-store-unavailable');
      const noWaitlist = await fetch(`http://127.0.0.1:${other.address().port}/x/demand`);
      assert.equal(noWaitlist.status, 503);
      assert.equal((await noWaitlist.json()).code, 'waitlist-unavailable');
    } finally {
      other.closeAllConnections();
      await new Promise((resolve) => other.close(resolve));
    }
  } finally {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
    await f.close();
  }
});
