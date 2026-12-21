import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { createProjectTestPool } from './helpers/project-test-pool.mjs';
import { testBuilding } from '../../brainsnn-r3f-app/src/place/testBuilding.js';
import { testPacket } from '../../brainsnn-r3f-app/src/place/testPacket.js';
import { createPrivatePlaceMcpEndpoint } from '../../brainsnn-r3f-app/src/server/placeMcp.js';
import { createPlaceConnectorStore } from '../../brainsnn-r3f-app/src/server/placeConnectorStore.js';

const require = createRequire(new URL('../../brainsnn-r3f-app/package.json', import.meta.url));
const express = require('express');
const { Client } = require('@modelcontextprotocol/sdk/client/index.js');
const { StreamableHTTPClientTransport } = require('@modelcontextprotocol/sdk/client/streamableHttp.js');

test('XIO private stream ties evidence, review and decision to one connection and version', async (t) => {
  const pool = await createProjectTestPool({ connectionString: '' });
  const store = createPlaceConnectorStore({ pool, env: {} });
  const logs = [], clients = [];
  const endpoint = createPrivatePlaceMcpEndpoint({ store, log: (event) => logs.push(event) });
  const app = express();
  app.use('/mcp', endpoint.validateOrigin, express.json({ limit: '32kb' }));
  app.post('/mcp/p/:token', endpoint.handle);
  const server = app.listen(0, '127.0.0.1');
  t.after(async () => {
    await Promise.allSettled(clients.map((c) => c.close()));
    server.closeAllConnections();
    await new Promise((done) => server.close(done));
    await pool.end();
  });
  await new Promise((done) => server.once('listening', done));
  const by = 'Test owner', placeId = 'elm-street-12';
  await store.putPlace(testBuilding(), { by });
  async function open(options) {
    const { token, link } = await store.mintLink(placeId, { label: 'Test link', by, ...options });
    const url = new URL('http://127.0.0.1:' + server.address().port + '/mcp/p/' + token);
    const client = new Client({ name: 'xio-test', version: '1.0.0' });
    clients.push(client);
    await client.connect(new StreamableHTTPClientTransport(url));
    const call = (name, args = {}) => client.callTool({ name, arguments: args });
    return { client, call, token, link, url };
  }
  const { client, call, token, link, url } = await open({ review: true, packet: testPacket() });
  const other = await open({ review: true });
  const reader = await open({});
  const { tools } = await client.listTools();
  assert.equal(tools.length, 11);
  assert.deepEqual(tools.filter((tool) => !tool.annotations.readOnlyHint).map((tool) => tool.name), ['request_approval']);
  assert.equal((await reader.client.listTools()).tools.length, 8);
  assert.equal((await other.client.listTools()).tools.length, 10);
  const card = tools.find((tool) => tool.name === 'request_approval')._meta.ui.resourceUri;
  const view = (await client.readResource({ uri: card })).contents[0];
  assert.equal(view.mimeType, 'text/html;profile=mcp-app');
  assert.doesNotMatch(view.text, /Elm Street|innerHTML/);
  assert.equal((await client.listPrompts()).prompts.length, 5);
  assert.match((await client.getPrompt({ name: 'loss_review' })).messages[0].content.text, /get_claim_packet/);
  const context = (await call('get_place_context')).structuredContent;
  assert.equal(context.version, 1);
  assert.equal(context.reviewRequests, true);
  assert.equal(context.source.demo, false);
  assert.deepEqual(JSON.parse((await client.readResource({ uri: 'xio://building/context' })).contents[0].text), context);
  assert.equal((await call('get_claim_packet')).structuredContent.packet.placeId, placeId);
  await assert.rejects(other.client.readResource({ uri: 'xio://building/packet' }));
  const request = { version: 1, evidence: context.evidence[0], summary: 'Inspect the service pipe', amount_cents: 19000, currency: 'CAD' };
  assert.ok(request.evidence);
  for (const patch of [{ evidence: 'not observed' }, { version: 2 }, { decision: 'approved' }]) {
    assert.ok((await call('request_approval', { ...request, ...patch })).isError);
  }
  assert.equal((await store.listReviews(placeId)).length, 0);
  const receipt = (await call('request_approval', request)).structuredContent;
  assert.equal(receipt.status, 'pending');
  assert.equal(receipt.executed, false);
  assert.deepEqual((await call('request_approval', request)).structuredContent, receipt);
  const { id } = receipt;
  assert.ok((await other.call('get_approval_status', { id })).isError);
  await store.decideReview({ placeId, id, version: 1, by, decision: 'approved', reason: 'Review only' });
  const status = async () => (await call('get_approval_status', { id })).structuredContent;
  assert.deepEqual(await status(), { ...receipt, status: 'approved' });
  await store.putPlace(testBuilding({ name: 'Updated building' }), { by });
  assert.equal((await status()).stale, true);
  assert.ok((await call('request_approval', request)).isError);
  assert.ok(!(await client.listTools()).tools.some((tool) => tool.name === 'get_claim_packet'));
  await store.revokeLink(link.id, { by });
  assert.equal((await fetch(url, { method: 'POST' })).status, 404);
  assert.ok(logs.some((e) => e.tool === 'request_approval' && e.ok));
  for (const secret of [token, request.summary, request.evidence, id]) assert.ok(!JSON.stringify(logs).includes(secret));
});
