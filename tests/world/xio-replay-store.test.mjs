import { createRequire } from 'node:module';
import { once } from 'node:events';
import assert from 'node:assert/strict';
import test from 'node:test';
import { createProjectTestPool } from './helpers/project-test-pool.mjs';
import { testBuilding } from '../../brainsnn-r3f-app/src/place/testBuilding.js';
import { createPlaceConnectorAdmin } from '../../brainsnn-r3f-app/src/server/placeConnectorAdmin.js';
import { createPlaceConnectorStore } from '../../brainsnn-r3f-app/src/server/placeConnectorStore.js';
import { runGrace, hotelSite } from '../../brainsnn-r3f-app/public/connect/replay/grace.mjs';

const express = createRequire(new URL('../../brainsnn-r3f-app/package.json', import.meta.url))('express');
const by = 'Test operator';
const placeId = 'elm-street-12';
const otherId = 'oak-avenue-3';
// Synthetic test input exercising the observed-site code path.
const site = {
  schema: 'brainsnn.site-rehearsal.v1',
  world: { schema: 'brainsnn.world.v1', name: 'Fixture', width: 12, depth: 10, provenance: 'observed',
    floor: [[0, 0], [12, 0], [12, 10], [0, 10], [0, 0]],
    scaleReviewed: true, mapReviewed: true, start: { x: 1.5, z: 5 }, objects: [] },
  goal: { x: 10.5, z: 5 },
  robot: { name: 'Pilot robot', width: 0.55, depth: 0.68, speed: 0.5, margin: 0.15 },
  additions: [{ id: 'cart', kind: 'obstacle', x: 5, z: 4, w: 1, d: 2, h: 1.2 }],
};
const outcome = { attempts: 24, completed: 23, onTime: 22, interventions: 28, minutes: 39.5, cost: 7.85, source: 'operator' };

async function setup(t) {
  const pool = await createProjectTestPool({ connectionString: '' });
  t.after(() => pool.end());
  const store = createPlaceConnectorStore({ pool, env: {} });
  await store.putPlace(testBuilding(), { by });
  await store.putPlace(testBuilding({ id: otherId }), { by });
  return { store, pool };
}

test('Grace owner API retains a reproducible custom footprint, never takes a client decision or executes work', async (t) => {
  const { store, pool } = await setup(t);
  const app = express();
  const owner = 'Bearer test-owner';
  app.use('/api/xio-connect', express.json({ limit: '1mb' }), createPlaceConnectorAdmin({
    store, authorize: req => req.headers.authorization === owner, siteUrl: 'https://www.brainsnn.com',
  }));
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  const send = async (path, data, status, authorization = owner) => {
    const url = 'http://127.0.0.1:' + server.address().port + '/api/xio-connect/places/' + placeId + '/replays' + path;
    const response = await fetch(url, { method: data ? 'POST' : 'GET',
      headers: { 'Content-Type': 'application/json', authorization }, body: JSON.stringify(data) });
    const result = await response.json();
    assert.equal(response.headers.get('cache-control'), 'no-store');
    assert.equal(response.status, status, JSON.stringify(result));
    return result;
  };
  const link = await store.mintLink(placeId, { label: 'Reviewer', review: true, by });
  const result = runGrace({ width: 0.62, depth: 0.79 }, site);
  const proposal = { site, config: result.config, version: 1, planId: result.id };
  await send('', undefined, 401, 'Bearer ' + link.token);
  await send('', proposal, 401, '');
  assert.deepEqual(await send('', undefined, 200), { replays: [] });
  const relabeled = runGrace().site;
  relabeled.world.provenance = 'observed';
  relabeled.world.name = 'New name';
  relabeled.world.objects.reverse();
  await send('', { version: 1, site: relabeled, config: {}, planId: runGrace({}, relabeled).id }, 422);
  for (const patch of [
    { site: null }, { site: hotelSite() }, { site: { ...site, sensors: [] } }, { selected: result.selected },
    { site: { ...site, world: { ...site.world, recording: 'private' } } },
    { site: { ...site, additions: [{ ...site.additions[0], sensors: [] }] } },
    { status: 'ready' }, { decision: 'approved' }, { version: '1' }, { planId: 'x'.repeat(71) },
    { site: { ...site, world: { ...site.world, name: 'x'.repeat(65536) } } },
    { config: { ...result.config, depth: 0.4 } }, { config: { ...result.config, width: 0.4 } },
  ]) await send('', { ...proposal, ...patch }, 422);
  await send('', { ...proposal, config: { ...result.config, budget: 25 } }, 409);
  const [saved, retry] = await Promise.all([send('', proposal, 201), send('', proposal, 201)]);
  assert.deepEqual(retry, saved);
  assert.deepEqual(saved.selected, result.selected);
  assert.equal(saved.config.width, 0.62);
  assert.equal(saved.config.depth, 0.79);
  assert.deepEqual(saved.site, site);
  assert.equal(saved.decision, 'pending');
  assert.equal(saved.simulationOnly, true);
  assert.equal(saved.physicalValidated, false);
  assert.equal(saved.hardwareCommands, false);
  assert.equal(saved.outcome, null);
  const path = '/' + saved.id;
  const base = { version: 1, planId: saved.planId };
  const decision = { ...base, decision: 'approved', reason: 'Supervised one-shift study' };
  await send(path + '/decision', decision, 401, 'Bearer ' + link.token);
  await send(path + '/outcome', { ...base, outcome }, 409);
  await send(path + '/decision', { ...decision, by: 'spoof' }, 422);
  const approved = await send(path + '/decision', decision, 200);
  assert.equal(approved.decidedBy, 'Site owner (web)');
  assert.equal(approved.decision, 'approved');
  await send(path + '/outcome', { ...base, outcome }, 401, 'Bearer ' + link.token);
  for (const patch of [
    { attempts: 25 }, { completed: 25 }, { completed: 0 }, { onTime: 24 }, { onTime: 0.5 }, { onTime: -1 },
    { interventions: -1 }, { interventions: 1.5 }, { cost: -1 }, { minutes: 0 }, { minutes: 1441 },
    { source: 'sample' }, { issued: true },
  ]) await send(path + '/outcome', { ...base, outcome: { ...outcome, ...patch } }, 422);
  const completed = await send(path + '/outcome', { ...base, outcome }, 200);
  assert.deepEqual(completed.outcome, outcome);
  assert.equal(completed.recordedBy, approved.decidedBy);
  assert.equal(completed.physicalValidated, false);
  await send(path + '/outcome', { ...base, outcome }, 409);
  assert.deepEqual((await send('', undefined, 200)).replays, [completed]);
  assert.deepEqual(await createPlaceConnectorStore({ pool, env: {} }).listReplays(placeId), [completed]);
  assert.deepEqual(await store.listReplays(otherId), []);
  assert.equal((await store.resolveLink(link.token)).place.record.name, 'Elm Street 12');
  assert.equal(JSON.stringify(await store.resolveLink(link.token)).includes(saved.planId), false);
  await store.deletePlace(placeId, { confirm: placeId });
  assert.equal((await pool.query('SELECT * FROM xio_connect_replays')).rows.length, 0);
});

test('Grace rejects holds, stale versions, cross-building writes and duplicate owner decisions', async t => {
  const { pool } = await setup(t);
  // Upgrade an existing database without losing its active buildings.
  await pool.query('DROP TABLE xio_connect_replays');
  await pool.query("UPDATE xio_connect_schema_migrations SET id='pre-replay'");
  const store = createPlaceConnectorStore({ pool, env: {} });
  const create = async (config) => {
    const result = runGrace(config, site);
    return store.proposeReplay(placeId, { version: 1, planId: result.id, site, config }, { by });
  };
  const draft = await create({});
  const decide = (record, patch = {}, id = placeId) => store.decideReplay(id, record.id, {
    planId: record.planId, version: 1, decision: 'approved', reason: 'Trial', ...patch,
  }, { by });
  const recordShift = (record, patch = {}, id = placeId) => store.recordReplayOutcome(id, record.id, {
    planId: record.planId, version: 1, outcome, ...patch,
  }, { by });
  const held = await create({ cart: 'unknown' });
  assert.equal(held.decision, 'held');
  await assert.rejects(decide(held), { code: 'decision-closed' });
  await assert.rejects(decide(draft, {}, otherId), { code: 'replay-not-found' });
  await assert.rejects(decide(draft, { planId: held.planId }), { code: 'stale-plan' });
  await assert.rejects(decide(draft, { reason: ' ' }), { code: 'invalid-input' });
  await assert.rejects(decide(draft, { decision: 'ignored' }), { code: 'invalid-input' });
  await store.setPlaceDisabled(placeId, true);
  assert.ok((await store.listReplays(placeId)).every(row => row.stale));
  await assert.rejects(decide(draft), { code: 'place-disabled' });
  await store.setPlaceDisabled(placeId, false);
  const reviewed = await create({ budget: 1 });
  assert.equal(reviewed.status, 'review');
  assert.equal((await decide(reviewed, { decision: 'declined' })).decision, 'declined');
  await assert.rejects(recordShift(reviewed), { code: 'outcome-unavailable' });
  const both = await Promise.allSettled([decide(draft), decide(draft)]);
  assert.equal(both.filter(item => item.status === 'fulfilled').length, 1);
  assert.equal(both.find(item => item.status === 'rejected').reason.code, 'decision-closed');
  await assert.rejects(recordShift(draft, {}, otherId), { code: 'replay-not-found' });
  await assert.rejects(recordShift(draft, { planId: held.planId }), { code: 'stale-plan' });
  const pending = await create({ budget: 13 });
  await store.putPlace(testBuilding({ name: 'Changed record' }), { by });
  assert.ok((await store.listReplays(placeId)).every(row => row.stale));
  await assert.rejects(decide(pending), { code: 'stale-version' });
  await assert.rejects(recordShift(draft), { code: 'stale-version' });
  await assert.rejects(recordShift(draft, { version: 2 }), { code: 'stale-plan' });
  await assert.rejects(create({}), { code: 'stale-version' });
});

test('feedback trials bind an approved report to a different plan at the same building version and goal', async t => {
  const {store,pool}=await setup(t);
  const save = async (config, extra={}, target=placeId, floor=site) => {
    const plan=runGrace(config,floor);
    return store.proposeReplay(target,{version:1,planId:plan.id,site:floor,config:plan.config,...extra},{by});
  };
  const original=await save({});
  const approve = row=>store.decideReplay(placeId,row.id,{version:1,planId:row.planId,decision:'approved',reason:'Review'},{by});
  await assert.rejects(save({cart:'unknown'},{basedOnReplayId:original.id}),{code:'feedback-unavailable'});
  await approve(original);
  await store.recordReplayOutcome(placeId,original.id,{version:1,planId:original.planId,outcome},{by});
  await assert.rejects(save({cart:'unknown'},{basedOnReplayId:original.id},otherId),{code:'feedback-unavailable'});
  await assert.rejects(save({cart:'unknown',targetMinutes:45},{basedOnReplayId:original.id}),{code:'feedback-mismatch'});
  await assert.rejects(save({cart:'unknown'},{basedOnReplayId:original.id},placeId,{...site,goal:{x:10,z:5}}),{code:'feedback-mismatch'});
  await assert.rejects(save({},{basedOnReplayId:original.id}),{code:'feedback-mismatch'});
  await save({speed:.4});
  await assert.rejects(save({speed:.4},{basedOnReplayId:original.id}),{code:'feedback-existing'});
  const hold=await save({cart:'unknown'},{basedOnReplayId:original.id});
  assert.equal(hold.decision,'held');
  assert.equal(hold.outcome,null);
  assert.equal(hold.basedOn.planId,original.planId);
  assert.equal(hold.basedOn.receiptId,original.receiptId);
  assert.match(hold.basedOn.outcomeSha256,/^[a-f0-9]{64}$/);
  assert.equal(hold.basedOn.reportedSource,'operator');
  assert.equal(hold.basedOnReplayId,original.id);
  assert.deepEqual(await save({cart:'unknown'},{basedOnReplayId:original.id}),hold);
  const next=await save({speed:.45},{basedOnReplayId:original.id});
  assert.equal(next.decision,'pending');
  assert.equal(next.outcome,null);
  assert.deepEqual(next.basedOn,hold.basedOn);
  const restarted = createPlaceConnectorStore({pool,env:{}});
  const rows=await restarted.listReplays(placeId);
  assert.deepEqual(rows.find(row=>row.id===original.id).outcome,outcome);
  assert.deepEqual(rows.find(row=>row.id===next.id).basedOn,hold.basedOn);
  await store.putPlace(testBuilding({name:'Revised site'}),{by});
  const plan=runGrace({speed:.49},site);
  await assert.rejects(store.proposeReplay(placeId,{version:2,site,config:plan.config,planId:plan.id,basedOnReplayId:original.id},{by}),{code:'feedback-unavailable'});
});
