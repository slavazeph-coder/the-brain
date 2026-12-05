import test from 'node:test';
import assert from 'node:assert/strict';
import {createRefillRequest, applyRefillReply} from '../../brainsnn-r3f-app/public/world/robot-handshake/refill-handoff.mjs';
import {evaluateRefill} from '../../brainsnn-r3f-app/public/world/robot-handshake/refill-policy.mjs';

const now = Date.UTC(2026, 11, 4);
const refs = {vocMaxDelta:20, fillMin:80, fillMax:120, referenceTempC:20, tempToleranceC:2};
function obs(id, source, sense, value, atMs = now) {
  return {id, source, sense, value, atMs, bay:'Bay A', instrument:'unit-' + source, calibration:'field-check'};
}
function capture() {
  return {
    schema:'brainsnn-refill-run/v1', origin:'recorded', site:'Site 1', referenceId:'cal-A',
    targetBay:'Bay A', atMs:now, references:{...refs},
    observations:[obs('seen', 'scrubber', 'sight', {tag:'Bay A'}), obs('seat', 'dock', 'touch', {seated:true})],
    mapPose:{frame:'Surveyed A', atMs:now, positionM:[1,2,3]}, captureSha256:'b'.repeat(64),
  };
}
function reply(request, observation = obs('fill', 'dock', 'taste', {conductivityUsCm:100, tempC:20}, now + 12)) {
  return {schema:'brainsnn-refill-reply/v1', requestId:request.id, observation};
}

test('a fresh attributed dock reply resolves the fill check and preserves original pose and files', async () => {
  const run = capture();
  const request = await createRefillRequest(run, 0, now + 10, 'dock-check-1');
  assert.equal(request.sense, 'taste');
  assert.equal(request.site, run.site);
  assert.match(request.captureDigest, /^[0-9a-f]{64}$/);
  const response = reply(request);
  const pending = applyRefillReply(run, request, response, now + 15);
  // Mutations made while the asynchronous digest runs cannot alter the captured reply.
  response.observation.value.conductivityUsCm = 3;
  const updated = await pending;
  assert.equal(evaluateRefill(updated).status, 'ready');
  assert.equal(updated.observations.length, 3);
  assert.equal(run.observations.length, 2);
  assert.deepEqual(updated.mapPose, run.mapPose);
  assert.equal(updated.captureSha256, run.captureSha256);
  assert.equal(updated.peerHandoffs[0].captureAtMs, now);
  assert.equal(updated.peerHandoffs[0].captureDigest, request.captureDigest);
  assert.equal(updated.peerHandoffs[0].observationId, 'fill');
  await assert.rejects(applyRefillReply(updated, request, reply(request), now + 19));
});

test('request binding tolerates field reordering and reviewer annotations but rejects different underlying evidence', async () => {
  const run = capture();
  const request = await createRefillRequest(run, 0, now + 10, 'r1');
  const reordered = Object.fromEntries(Object.entries(run).reverse());
  reordered.annotation = 'Checked by the second shift';
  const accepted = await applyRefillReply(reordered, request, reply(request), now + 19);
  assert.equal(accepted.annotation, reordered.annotation);
  for (const updated of [
    {...run, site:'other site'}, {...run, referenceId:'other calibration'},
    {...run, references:{...refs, fillMin:88}}, {...run, mapPose:{...run.mapPose, frame:'B'}},
    {...run, observations:run.observations.map(o => ({...o, instrument:'other device'}))},
  ]) await assert.rejects(applyRefillReply(updated, request, reply(request), now + 19), /differs/);
  for (const field of ['captureDigest', 'captureAtMs', 'source', 'sense', 'expiresAtMs', 'targetBay', 'site']) {
    const modified = {...request, [field]:typeof request[field] === 'number' ? request[field] + 1 : 'different'};
    await assert.rejects(applyRefillReply(run, modified, reply(request), now + 19));
  }
});

test('request index follows live freshness, rejects historical capture and cannot reopen an expired encounter', async () => {
  const run = capture();
  const live = await createRefillRequest(run, 0, now + 5100, 'live');
  assert.equal(live.sense, 'touch');
  assert.equal(live.expiresAtMs, now + 65100);
  await assert.rejects(createRefillRequest(run, 0, now - 1, 'x'));
  await assert.rejects(createRefillRequest(run, 0, now + 120001, 'x'));
  await assert.rejects(createRefillRequest({...run, origin:'simulated'}, 0, now, 's'));
  await assert.rejects(createRefillRequest(run, -1, now, 'r'));
  await assert.rejects(createRefillRequest(run, 20, now, 'r'));
  await assert.rejects(createRefillRequest(run, 0, now, 'a\nb'));
  const last = await createRefillRequest(run, 0, now + 120000, 'last-window');
  const answer = obs('station', 'courier', 'sight', {tag:'Bay B'}, now + 120010);
  const next = await applyRefillReply(run, last, reply(last, answer), now + 120020);
  assert.equal(evaluateRefill(next).status, 'hold');
  await assert.rejects(createRefillRequest(next, 0, now + 120021, 'rollover'), /window/);
});

test('requires a single matching fresh measurement and an explicit bounded receipt clock', async () => {
  const run = capture();
  const request = await createRefillRequest(run, 0, now, 'r1');
  const good = reply(request);
  for (const change of [
    {source:'courier'}, {sense:'sight'}, {bay:'Bay B'}, {origin:'simulated'}, {site:'X'},
    {referenceId:'other'}, {instrument:''}, {calibration:''}, {id:'seen'},
    {atMs:now}, {atMs:now+30}, {value:{conductivityUsCm:-20, tempC:20}},
  ]) await assert.rejects(applyRefillReply(run, request, {...good, observation:{...good.observation, ...change}}, now + 18));
  for (const bad of [{...good, requestId:'r2'}, {...good, command:'refill'}, {...good, schema:'bad'}]) {
    await assert.rejects(applyRefillReply(run, request, bad, now + 18));
  }
  for (const received of [undefined, now, now + 60001]) {
    await assert.rejects(applyRefillReply(run, request, good, received), /window/);
  }
  const contactRequest = await createRefillRequest(run, 0, now+6000, 'touch');
  const contact = obs('contact', 'dock', 'touch', {seated:true}, now+6010);
  await assert.rejects(applyRefillReply(run, contactRequest, reply(contactRequest, contact), now+11100), /fresh/);
});

test('rejects invalid origins, resource limits, reused request IDs and inconsistent prior receipts', async () => {
  const run = capture();
  const wrongOrigin = {...run, observations:run.observations.map(o => ({...o, origin:'simulated'}))};
  await assert.rejects(createRefillRequest(wrongOrigin, 0, now, 'r1'));
  await assert.rejects(createRefillRequest({...run, observations:[]}, 0, now, 'r1'));
  await assert.rejects(createRefillRequest({...run, note:'x'.repeat(256*1024)}, 0, now, 'r1'), /size/);
  const request = await createRefillRequest(run, 0, now + 10, 'r1');
  const updated = await applyRefillReply(run, request, reply(request), now + 20);
  await assert.rejects(createRefillRequest(updated, 0, now + 5200, 'r1'), /used/);
  updated.peerHandoffs[0].observationId = 'missing';
  await assert.rejects(createRefillRequest(updated, 0, now + 5200, 'r2'), /history|receipt/);
});
