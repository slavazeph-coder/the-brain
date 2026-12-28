import express from 'express';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { describe, expect, it } from '../test/tinyVitest.js';
import { DEMO_PLACE } from '../place/demoPlace.js';
import { testBuilding } from '../place/testBuilding.js';
import {
  AI_CLIENT_ORIGINS,
  PRIVATE_SERVER_INSTRUCTIONS,
  allowedOrigins,
  createOriginGuard,
  createPlaceMcpEndpoint,
  createPrivatePlaceMcpEndpoint,
} from './placeMcp.js';
import { LINK_TOKEN, connectorUrl, linkDigest, newLinkToken } from './placeLinks.js';

// Captured at import, before any test runs: other suites stub the global fetch.
const nativeFetch = globalThis.fetch;
const SITE = 'https://www.brainsnn.com';

/** Express app with both connectors mounted the way server.ts mounts them. */
async function listen(mount) {
  const app = express();
  mount(app);
  const server = app.listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  return {
    base,
    close: async () => {
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
    },
  };
}

/** A store that keeps links in memory and remembers every call it was asked to count. */
function fakeStore(records = {}) {
  const links = new Map();
  const uses = [];
  let lookups = 0;
  let failing = false;
  return {
    uses,
    get lookups() { return lookups; },
    fail(value = true) { failing = value; },
    add(record, linkId = `lnk_${String(links.size).padStart(24, '0')}`) {
      const token = newLinkToken();
      links.set(linkDigest(token), { link: { id: linkId, label: 'Front desk' }, place: { id: record.id, version: 1, record } });
      return token;
    },
    revoke(token) { links.delete(linkDigest(token)); },
    async resolveLink(token) {
      lookups += 1;
      if (failing) throw new Error('database down');
      return links.get(linkDigest(token)) || null;
    },
    async recordUse(use) { uses.push(use); },
    ...records,
  };
}

async function privateConnector({ store = fakeStore(), clock } = {}) {
  const logs = [];
  let time = 0;
  const endpoint = createPrivatePlaceMcpEndpoint({ store, siteUrl: SITE, log: (entry) => logs.push(entry),
    cacheMs: 30_000, now: clock || (() => time) });
  const http = await listen((app) => {
    app.use('/mcp', endpoint.validateOrigin, express.json({ limit: '32kb' }));
    app.post('/mcp/p/:token', endpoint.handle);
    app.all('/mcp/p/:token', endpoint.methodNotAllowed);
  });
  const clients = [];
  async function connect(token) {
    const client = new Client({ name: 'private-test', version: '1.0.0' });
    await client.connect(new StreamableHTTPClientTransport(new URL(`${http.base}/mcp/p/${token}`), { fetch: nativeFetch }));
    clients.push(client);
    return client;
  }
  const post = (token, body = { jsonrpc: '2.0', id: 1, method: 'tools/list' }, headers = {}) => nativeFetch(`${http.base}/mcp/p/${token}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', ...headers },
    body: JSON.stringify(body),
  });
  return {
    store,
    logs,
    endpoint,
    connect,
    post,
    advance: (ms) => { time += ms; },
    close: async () => {
      for (const client of clients) await client.close();
      await http.close();
    },
  };
}

describe('the Origin check lets the assistants through and records every refusal', () => {
  it('allows the assistants, the site and its www or apex twin, and configured extras', () => {
    const allowed = allowedOrigins({ siteUrl: SITE, extra: ' https://staging.brainsnn.com , not a url, null, https://pm.example.com/path ' });
    for (const origin of AI_CLIENT_ORIGINS) expect(allowed.has(origin)).toBe(true);
    for (const origin of [SITE, 'https://brainsnn.com', 'https://staging.brainsnn.com', 'https://pm.example.com']) expect(allowed.has(origin)).toBe(true);
    expect(allowed.has('null')).toBe(false);
    expect([...allowed].some((origin) => origin.includes('not a url'))).toBe(false);
    // An apex site gets its www twin; a bare address or localhost gets none.
    expect(allowedOrigins({ siteUrl: 'https://brainsnn.com' }).has('https://www.brainsnn.com')).toBe(true);
    expect(allowedOrigins({ siteUrl: 'http://127.0.0.1:8080' }).has('http://www.127.0.0.1:8080')).toBe(false);
    expect(allowedOrigins({ siteUrl: 'http://localhost:3000' }).has('http://www.localhost:3000')).toBe(false);
  });

  it('answers each assistant and the apex domain, refuses lookalikes, and logs what it refused', async () => {
    const logs = [];
    const endpoint = createPlaceMcpEndpoint({ place: DEMO_PLACE, siteUrl: SITE, log: (entry) => logs.push(entry) });
    const http = await listen((app) => {
      app.use('/mcp', endpoint.validateOrigin, express.json({ limit: '32kb' }));
      app.post('/mcp', endpoint.handle);
    });
    try {
      const call = (origin) => nativeFetch(`${http.base}/mcp`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', 'user-agent': 'probe/1.0', ...(origin ? { origin } : {}) },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
      });
      for (const origin of [...AI_CLIENT_ORIGINS, SITE, 'https://brainsnn.com', undefined]) {
        expect((await call(origin)).status).toBe(200);
      }
      for (const origin of ['https://claude.ai.evil.example', 'https://evil.example', 'null']) {
        const response = await call(origin);
        expect(response.status).toBe(403);
        expect((await response.json()).error.message).toBe('Origin not allowed.');
      }
      const refused = logs.filter((entry) => entry.evt === 'mcp_origin_refused');
      expect(refused.map((entry) => entry.origin)).toEqual(['https://claude.ai.evil.example', 'https://evil.example', 'null']);
      expect(refused[0].agent).toBe('probe/1.0');
    } finally {
      await http.close();
    }
  });

  it('keeps control characters and long values out of the refusal log', () => {
    const logs = [];
    const guard = createOriginGuard({ siteUrl: SITE, log: (entry) => logs.push(entry) });
    const res = { status: () => res, json: () => res };
    const headers = { origin: `https://x.example\n{"evt":"forged"}${'a'.repeat(300)}`, 'user-agent': 'agent\r\nX: y' };
    guard({ get: (name) => headers[name] }, res, () => { throw new Error('must not pass'); });
    expect(logs).toHaveLength(1);
    expect(logs[0].origin.includes('\n')).toBe(false);
    expect(logs[0].origin.length).toBe(120);
    expect(logs[0].agent.includes('\r')).toBe(false);
  });
});

describe('a private link opens one real building', () => {
  it('shapes link secrets, digests and connector addresses', () => {
    const token = newLinkToken();
    expect(LINK_TOKEN.test(token)).toBe(true);
    expect(newLinkToken() === token).toBe(false);
    expect(linkDigest(token)).toMatch(/^[a-f0-9]{64}$/);
    expect(connectorUrl('https://www.brainsnn.com/', token)).toBe(`https://www.brainsnn.com/mcp/p/${token}`);
  });

  it('serves the building with private instructions, verified steps and its own source', async () => {
    const c = await privateConnector();
    const token = c.store.add(testBuilding());
    try {
      const client = await c.connect(token);
      expect(client.getInstructions()).toBe(PRIVATE_SERVER_INSTRUCTIONS);
      expect(client.getInstructions()).not.toContain('replay_hotel');
      expect((await client.listPrompts()).prompts.some((p) => p.name === 'hotel_linen_run')).toBe(false);
      expect((await client.callTool({ name: 'replay_hotel', arguments: {} })).isError).toBe(true);
      expect((await client.callTool({ name: 'test_hotel_multicam', arguments: {} })).isError).toBe(true);
      expect((await client.callTool({ name: 'compare_pallet_fleets', arguments: {} })).isError).toBe(true);
      expect((await client.callTool({ name: 'test_hotel_continuity', arguments: {} })).isError).toBe(true);
      expect(PRIVATE_SERVER_INSTRUCTIONS).not.toMatch(/fictional|Maple Court|Elm Street/);
      const { tools } = await client.listTools();
      expect(tools.map((tool) => tool.name)).toEqual(['get_place', 'find_shutoff', 'find_asset', 'get_history', 'search_place', 'get_place_context', 'prepare_visit', 'compare_visits']);
      expect(tools.every((tool) => tool.annotations.readOnlyHint === true && !/Fictional/.test(tool.description))).toBe(true);
      const leak = await client.callTool({ name: 'find_shutoff', arguments: { utility: 'water', unit: '4B' } });
      expect(leak.isError).toBe(undefined);
      expect(leak.structuredContent.source).toEqual({ id: 'elm-street-12', name: 'Elm Street 12', demo: false });
      expect(leak.structuredContent.recommended).toBe('sh-riser-b');
      const riser = leak.structuredContent.shutoffs.find((shutoff) => shutoff.id === 'sh-riser-b');
      expect(riser.steps[0]).toMatch(/quarter turn clockwise/);
      expect(riser.stepsVerified).toEqual({ by: 'Building manager', at: '2026-12-15' });
      const own = leak.structuredContent.shutoffs.find((shutoff) => shutoff.id === 'sh-4b-fixtures');
      expect(own.steps).toEqual([]);
      expect(own.location.status).toBe('unknown');
      const overview = await client.callTool({ name: 'get_place', arguments: {} });
      expect(overview.structuredContent.place.demo).toBe(false);
      expect(overview.structuredContent.place.disclaimer).toBe(null);
    } finally {
      await c.close();
    }
  });

  it('counts each call against its building and link, and logs neither the secret nor the question', async () => {
    const c = await privateConnector();
    const token = c.store.add(testBuilding(), 'lnk_0123456789abcdef01234567');
    try {
      const client = await c.connect(token);
      await client.callTool({ name: 'search_place', arguments: { query: 'leak over my bed in 4B' } });
      const missing = await client.callTool({ name: 'find_shutoff', arguments: { utility: 'water', unit: '9Z' } });
      expect(missing.isError).toBe(true);
      expect(missing.content[0].text).toMatch(/Unit 9Z is not in the Elm Street 12 record/);
      await new Promise((resolve) => setTimeout(resolve, 10));
      expect(c.store.uses).toEqual([
        { placeId: 'elm-street-12', linkId: 'lnk_0123456789abcdef01234567', tool: 'search_place', ok: true },
        { placeId: 'elm-street-12', linkId: 'lnk_0123456789abcdef01234567', tool: 'find_shutoff', ok: false },
      ]);
      const logged = JSON.stringify(c.logs);
      expect(logged).not.toContain(token);
      expect(logged).not.toContain('leak over my bed');
      expect(c.logs.some((entry) => entry.evt === 'mcp_tool' && entry.place === 'elm-street-12' && entry.link === 'lnk_0123456789abcdef01234567')).toBe(true);
    } finally {
      await c.close();
    }
  });

  it('answers an unknown or malformed link with 404 and never asks the store about a malformed one', async () => {
    const c = await privateConnector();
    try {
      const malformed = await c.post('not-a-link');
      expect(malformed.status).toBe(404);
      expect((await malformed.json()).error.message).toMatch(/not active\. Ask the building manager/);
      expect(c.store.lookups).toBe(0);
      const unknown = newLinkToken();
      expect((await c.post(unknown)).status).toBe(404);
      expect((await c.post(unknown)).status).toBe(404);
      // The miss is cached, so guessing costs the database one lookup per guess at most.
      expect(c.store.lookups).toBe(1);
    } finally {
      await c.close();
    }
  });

  it('stops a revoked link once the cache expires, or at once after forget()', async () => {
    const c = await privateConnector();
    const token = c.store.add(testBuilding());
    try {
      expect((await c.post(token)).status).toBe(200);
      c.store.revoke(token);
      expect((await c.post(token)).status).toBe(200);
      c.advance(30_001);
      expect((await c.post(token)).status).toBe(404);
      const second = c.store.add(testBuilding());
      expect((await c.post(second)).status).toBe(200);
      c.store.revoke(second);
      c.endpoint.forget();
      expect((await c.post(second)).status).toBe(404);
    } finally {
      await c.close();
    }
  });

  it('says the record is unavailable when the store fails, and recovers when it is back', async () => {
    const c = await privateConnector();
    const token = c.store.add(testBuilding());
    try {
      c.store.fail(true);
      const down = await c.post(token);
      expect(down.status).toBe(503);
      expect((await down.json()).error.message).toMatch(/not available right now/);
      expect(c.logs.some((entry) => entry.evt === 'mcp_private_unavailable')).toBe(true);
      c.store.fail(false);
      expect((await c.post(token)).status).toBe(200);
    } finally {
      await c.close();
    }
  });

  it('refuses to serve the demo or a broken record through a private link', async () => {
    const c = await privateConnector();
    const demo = c.store.add(structuredClone(DEMO_PLACE));
    const broken = c.store.add(testBuilding({ contacts: [] }));
    try {
      for (const token of [demo, broken]) {
        const response = await c.post(token);
        expect(response.status).toBe(503);
        expect((await response.json()).error.message).toMatch(/needs its manager to fix it/);
      }
      expect(c.logs.filter((entry) => entry.evt === 'mcp_private_record_invalid')).toHaveLength(2);
      expect(c.store.uses).toEqual([]);
    } finally {
      await c.close();
    }
  });

  it('serves a record with extra fields without failing the client\'s output check', async () => {
    const record = testBuilding();
    record.contacts[0].email = 'manager@example.com';
    record.walks[0].weather = 'Rain';
    const c = await privateConnector();
    const token = c.store.add(record);
    try {
      const client = await c.connect(token);
      const overview = await client.callTool({ name: 'get_place', arguments: {} });
      expect(overview.isError).toBe(undefined);
      expect(JSON.stringify(overview.structuredContent)).not.toContain('manager@example.com');
    } finally {
      await c.close();
    }
  });

  it('applies the Origin check to private links too', async () => {
    const c = await privateConnector();
    const token = c.store.add(testBuilding());
    try {
      expect((await c.post(token, undefined, { origin: 'https://evil.example' })).status).toBe(403);
      expect((await c.post(token, undefined, { origin: 'https://claude.ai' })).status).toBe(200);
      expect((await c.post(token, undefined, { origin: 'https://chatgpt.com' })).status).toBe(200);
    } finally {
      await c.close();
    }
  });

  it('needs a store to start', () => {
    let refused = false;
    try { createPrivatePlaceMcpEndpoint({ store: {} }); } catch { refused = true; }
    expect(refused).toBe(true);
  });
});
