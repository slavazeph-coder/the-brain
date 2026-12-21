import test from 'node:test';
import assert from 'node:assert/strict';
import { createProjectTestPool } from './helpers/project-test-pool.mjs';
import { testBuilding } from '../../brainsnn-r3f-app/src/place/testBuilding.js';
import { testPacket } from '../../brainsnn-r3f-app/src/place/testPacket.js';
import { CONNECTOR_LIMITS, COUNTED_TOOLS, createPlaceConnectorStore } from '../../brainsnn-r3f-app/src/server/placeConnectorStore.js';

const placeId = 'elm-street-12';
const by = 'Test owner';
const linkDefaults = { label: 'Plumbing contractor', by, days: 1 };
const request = {
  placeId, version: 1, summary: 'Check the supply line', evidence: 'photo:walk-2026-12-12/021',
  amountCents: 24000, currency: 'CAD',
};
const fail = (promise, code) => assert.rejects(promise, { code });

test('XIO agent reviews are opt-in, version-bound and link-specific', async (t) => {
  // Isolate migration tests from any concurrent World Projects suites.
  const pool = await createProjectTestPool({ connectionString: '' });
  t.after(() => pool.end());
  let clock = Date.parse('2026-12-20T15:00:00Z');
  const create = () => createPlaceConnectorStore({ pool, env: {}, now: () => clock });
  const original = create();
  await original.putPlace(testBuilding(), { by });
  const regular = await original.mintLink(placeId, linkDefaults);

  // Recreate a pre-upgrade installation with an active legacy reader.
  await pool.query('DROP TABLE xio_connect_reviews');
  await pool.query('ALTER TABLE xio_connect_links DROP COLUMN can_review, DROP COLUMN packet, DROP COLUMN packet_version');
  await pool.query("UPDATE xio_connect_schema_migrations SET id='previous'");
  const store = create();
  const legacy = await store.resolveLink(regular.token);
  assert.equal(legacy.link.review, false);
  assert.equal('packet' in legacy.link, false);
  await fail(store.requestReview({ ...request, linkId: regular.link.id }), 'review-unavailable');
  await fail(store.mintLink(placeId, { ...linkDefaults, review: 'false' }), 'invalid-input');

  const packet = testPacket();
  for (const badPacket of [
    { ...packet, demo: true }, { ...packet, placeId: 'oak-avenue-3' }, { ...packet, schema: 'unknown' },
    { ...packet, units: ['other'] }, { ...packet, extra: 'x'.repeat(CONNECTOR_LIMITS.packetBytes) },
  ]) {
    await fail(store.mintLink(placeId, { ...linkDefaults, packet: badPacket }), 'invalid-input');
  }
  const privateLink = await store.mintLink(placeId, { ...linkDefaults, review: true, packet });
  const other = await store.mintLink(placeId, { ...linkDefaults, review: true });
  assert.equal(privateLink.link.packet_version, 1);
  assert.equal((await store.resolveLink(privateLink.token)).link.review, true);
  assert.deepEqual((await store.resolveLink(privateLink.token)).link.packet, packet);
  assert.equal('packet' in (await store.resolveLink(other.token)).link, false);
  const packetOnly = await store.mintLink(placeId, { ...linkDefaults, packet });
  await fail(store.requestReview({ ...request, linkId: packetOnly.link.id }), 'review-unavailable');
  await pool.query('UPDATE xio_connect_links SET packet=$1::jsonb WHERE id=$2',
    [JSON.stringify({ ...packet, placeId: 'another-building' }), packetOnly.link.id]);
  assert.equal('packet' in (await store.resolveLink(packetOnly.token)).link, false);
  const listed = JSON.stringify(await store.listLinks(placeId));
  assert.ok(!listed.includes(packet.title) && !listed.includes(privateLink.token));

  const linkId = privateLink.link.id;
  const submit = (fields = {}) => store.requestReview({ ...request, linkId, ...fields });
  for (const patch of [
    { amountCents: -1 }, { amountCents: 1.1 }, { amountCents: 100000001 }, { amountCents: '900' },
    { currency: 'GBP' }, { currency: undefined }, { version: '1' }, { evidence: '' }, { summary: '   ' },
    { summary: 'bad\ncontrol' }, { evidence: 'x'.repeat(601) },
  ]) await fail(submit(patch), 'invalid-input');
  await fail(submit({ version: 2 }), 'stale-version');
  await store.putPlace(testBuilding({ id: 'oak-avenue-3' }), { by });
  await fail(submit({ placeId: 'oak-avenue-3' }), 'review-unavailable');
  const [pending, same] = await Promise.all([submit(), submit({ summary: ' Check the supply line ' })]);
  assert.equal(pending.status, 'pending');
  assert.match(pending.id, /^rev_[a-f0-9]{24}$/);
  assert.deepEqual(same, pending);
  assert.equal((await store.listReviews(placeId)).length, 1);
  assert.deepEqual(await store.listReviews('oak-avenue-3'), []);
  const { id } = pending;
  const read = (patch = {}) => store.getReview({ placeId, linkId, id, ...patch });
  await fail(read({ linkId: other.link.id }), 'review-not-found');
  await fail(read({ placeId: 'oak-avenue-3' }), 'review-not-found');
  const decide = (patch = {}) => store.decideReview({ placeId, id, version: 1, decision: 'approved', reason: 'Owner decision', by, ...patch });
  await fail(decide({ placeId: 'oak-avenue-3' }), 'review-not-found');
  await fail(decide({ by: '' }), 'invalid-input');
  await fail(decide({ reason: 'X'.repeat(601) }), 'invalid-input');
  await fail(decide({ decision: 'pending' }), 'invalid-input');
  await fail(decide({ version: 2 }), 'stale-version');
  await store.setPlaceDisabled(placeId, true);
  await fail(submit(), 'review-unavailable');
  await fail(decide(), 'review-unavailable');
  await fail(read(), 'review-not-found');
  await store.setPlaceDisabled(placeId, false);

  const decisions = await Promise.allSettled([decide(), decide({ decision: 'rejected' })]);
  assert.equal(decisions.filter((x) => x.status === 'fulfilled').length, 1);
  assert.equal(decisions.find((x) => x.status === 'rejected').reason.code, 'already-decided');
  const decided = decisions.find((x) => x.status === 'fulfilled').value;
  assert.ok(['approved', 'rejected'].includes(decided.status));
  assert.deepEqual(await read(), { ...decided, stale: false });
  assert.deepEqual(await submit(), decided);
  const [audit] = await store.listReviews(placeId);
  assert.equal(audit.decidedBy, by);
  assert.equal(audit.reason, 'Owner decision');
  assert.equal(audit.evidence, request.evidence);
  assert.equal(audit.amountCents, request.amountCents);
  assert.equal(audit.currency, request.currency);
  assert.ok(audit.decidedAt && audit.createdAt);
  assert.equal((await store.getPlace(placeId)).version, 1);

  const amended = await submit({ amountCents: request.amountCents + 1 });
  assert.notEqual(amended.id, id);
  assert.equal(amended.status, 'pending');
  for (let i = 2; i < CONNECTOR_LIMITS.reviewsPerLinkVersion; i++) await submit({ amountCents: i });
  await fail(submit({ amountCents: 0 }), 'review-limit');
  assert.deepEqual(await submit(), decided);

  await store.putPlace(testBuilding({ name: 'Elm Street, corrected' }), { by });
  assert.equal('packet' in (await store.resolveLink(privateLink.token)).link, false);
  assert.equal((await read()).stale, true);
  assert.ok((await store.listReviews(placeId)).every((row) => row.stale));
  await fail(decide({ id: amended.id }), 'stale-version');
  await fail(decide({ id: amended.id, version: 2 }), 'stale-version');
  await fail(submit(), 'stale-version');
  const fresh = await submit({ version: 2 });
  assert.notEqual(fresh.id, id);
  await store.revokeLink(linkId, { by });
  await fail(decide(fresh), 'review-unavailable');
  await fail(read(), 'review-not-found');
  await fail(submit({ version: 2 }), 'review-unavailable');

  const expiring = await submit({ linkId: other.link.id, version: 2, currency: 'USD', amountCents: 0 });
  clock += 86400000;
  await fail(decide(expiring), 'review-unavailable');
  await fail(read({ id: expiring.id, linkId: other.link.id }), 'review-not-found');
  assert.ok((await store.listReviews(placeId)).every((row) => row.stale));
  for (const tool of ['get_place_context', 'prepare_visit', 'compare_visits', 'request_approval', 'get_approval_status', 'get_claim_packet']) {
    assert.ok(COUNTED_TOOLS.includes(tool));
  }
  await store.deletePlace(placeId, { confirm: placeId });
  assert.equal((await pool.query('SELECT id FROM xio_connect_reviews')).rows.length, 0);
});
