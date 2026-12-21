import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import test from 'node:test';
import { createPlaceConnectorAdmin } from '../../brainsnn-r3f-app/src/server/placeConnectorAdmin.js';
import { createPlaceConnectorStore } from '../../brainsnn-r3f-app/src/server/placeConnectorStore.js';
import { testBuilding } from '../../brainsnn-r3f-app/src/place/testBuilding.js';
import { testPacket } from '../../brainsnn-r3f-app/src/place/testPacket.js';
import { createProjectTestPool } from './helpers/project-test-pool.mjs';

const require = createRequire(new URL('../../brainsnn-r3f-app/package.json', import.meta.url));
const express = require('express');

test('only the owner can grant review access and record a decision for an exact version', async (t) => {
  const pool = await createProjectTestPool({ connectionString: null });
  t.after(() => pool.end());
  const store = createPlaceConnectorStore({ pool, env: {} });
  const { id: placeId } = await store.putPlace(testBuilding(), { by: 'Test owner' });
  const app = express();
  app.use('/api/xio-connect', express.json(), createPlaceConnectorAdmin({
    store, siteUrl: 'https://www.brainsnn.com', authorize: (req) => req.get('authorization') === 'Bearer owner',
  }));
  const server = app.listen(0, '127.0.0.1');
  t.after(() => { server.closeAllConnections(); server.close(); });
  await new Promise((resolve) => server.once('listening', resolve));
  const base = `http://127.0.0.1:${server.address().port}/api/xio-connect/places/${placeId}`;
  async function call(path, body, token = 'owner') {
    const response = await fetch(base + path, {
      method: body ? 'POST' : 'GET', body: JSON.stringify(body),
      headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
    });
    assert.equal(response.headers.get('cache-control'), 'no-store');
    return { status: response.status, data: await response.json() };
  }
  const plain = (await call('/links', { label: 'Office' })).data;
  assert.equal(plain.link.review, false);
  assert.equal(plain.link.packet_version, null);
  const options = { label: 'Plumber', review: true, packet: testPacket() };
  assert.equal((await call('/links', options, plain.token)).status, 401);
  assert.equal((await call('/links', { ...options, review: 'true' })).status, 422);
  assert.equal((await call('/links', { ...options, packet: testPacket({ demo: true }) })).status, 422);
  assert.equal((await call('/links', { ...options, packet: testPacket({ placeId: 'another-building' }) })).status, 422);
  const { link, token } = (await call('/links', options)).data;
  assert.equal(link.review, true);
  assert.equal(link.packet_version, 1);
  assert.equal(JSON.stringify((await call('/links')).data).includes(options.packet.title), false);
  const { id } = await store.requestReview({ placeId, linkId: link.id, version: 1,
    summary: 'Inspect cabinet', evidence: 'photo:visit-2', amountCents: 8800, currency: 'CAD' });
  assert.equal((await call('/reviews', undefined, token)).status, 401);
  const path = `/reviews/${id}/decision`;
  const proposal = { version: 1, decision: 'approved', reason: 'Checked the invoice.', by: 'spoofed', amountCents: 9000 };
  assert.equal((await call(path, proposal, token)).status, 401);
  for (const input of [{ decision: 'paid' }, { version: '1' }, { reason: ' ' }]) {
    assert.equal((await call(path, { ...proposal, ...input })).status, 422);
  }
  assert.equal((await call(path, { ...proposal, version: 2 })).status, 409);
  assert.equal((await call(path, proposal)).status, 200);
  assert.equal((await call(path, { ...proposal, decision: 'rejected' })).status, 409);
  const [row] = (await call('/reviews')).data.reviews;
  assert.equal(row.decidedBy, 'Site owner (web)');
  assert.equal(row.reason, proposal.reason);
  assert.equal(row.amountCents, 8800);
  assert.equal(row.status, 'approved');
});
