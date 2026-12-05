import assert from 'node:assert/strict';
import test from 'node:test';
import { evaluateRefill } from '../../brainsnn-r3f-app/public/world/robot-handshake/refill-policy.mjs';
import {
  benchmarkRefill, makeRefillReplay, makeRefillRun, refillScenarios, scoreRecordedRefill, summarizeRefillRows
} from '../../brainsnn-r3f-app/public/world/robot-handshake/refill-trials.mjs';

test('a seeded, paired block visits each condition once per ten attempts', () => {
  const a = benchmarkRefill(4321);
  assert.deepEqual(a, benchmarkRefill(4321));
  assert.notDeepEqual(a.rows.map(r => r.scenario), benchmarkRefill(74).rows.map(r => r.scenario));
  assert.equal(a.count, 30);
  assert.deepEqual(a.rows.map(row => row.trial), Array.from({ length: 30 }, (_, i) => i + 1));
  for (let i = 0; i < a.count; i += refillScenarios.length) {
    assert.deepEqual(a.rows.slice(i, i + 10).map(r => r.scenario).sort(), refillScenarios.map(s => s.id).sort());
  }
  assert.deepEqual(summarizeRefillRows(a.rows), a.summary);
  assert.throws(() => benchmarkRefill(1, 0), /count/);
  assert.throws(() => benchmarkRefill(1, 301), /count/);
  assert.throws(() => benchmarkRefill(NaN), /seed/);
  assert.equal(benchmarkRefill(123, 7).rows.length, 7);
});

test('paired comparison credits identity separately from a seated, ready refill', () => {
  const { summary, rows } = benchmarkRefill(123, 10);
  assert.ok(rows.every(row => row.origin === 'simulated'));
  assert.equal(summary.camera.correctReady, 0);
  assert.equal(summary.camera.incorrectReady, 0);
  assert.equal(summary.camera.wrongBayConfirmations, 1);
  assert.equal(summary.camera.observedTrips, null);
  assert.equal(summary.multisense.incorrectReady, 0);
  assert.equal(summary.multisense.wrongBayConfirmations, 0);
  assert.ok(summary.multisense.correctReady > 0);
  assert.ok(summary.camera.missedDockings > summary.multisense.missedDockings);
  const find = id => rows.find(row => row.scenario === id);
  assert.equal(find('incomplete').multisense.status, 'retry');
  assert.equal(find('stale-fill').multisense.status, 'request');
  assert.equal(find('dilute').multisense.status, 'hold');
  assert.equal(find('obscured').multisense.bayConfirmed, true);
  assert.equal(find('obscured').camera.bayConfirmed, false);
  assert.equal(find('unreadable').multisense.bayConfirmed, false);
  assert.equal(find('air-change').multisense.status, 'ready');
});

test('generated input has no scenario name, evaluator answer or stale decision embedded in it', () => {
  for (const { id } of refillScenarios) {
    const run = makeRefillRun(id, 22);
    assert.deepEqual(Object.keys(run).sort(), ['schema', 'origin', 'targetBay', 'atMs', 'references', 'observations'].sort());
    assert.equal(run.observations.length, 5);
    assert.ok(run.observations.every(o => !o.id.includes(id)));
    assert.equal(run.origin, 'simulated');
  }
  assert.throws(() => makeRefillRun('typo'), /scenario/);
});

test('a ten second replay keeps previous frames frozen and only confirms readiness after reseating and sampling', () => {
  const frames = makeRefillReplay(19);
  assert.deepEqual(frames.map(f => f.offsetMs), [0, 2000, 4000, 7000, 10000]);
  assert.deepEqual(frames.map(f => evaluateRefill(f.run).status), ['request', 'retry', 'retry', 'request', 'ready']);
  assert.deepEqual(frames.map(f => f.run.atMs - frames[0].run.atMs), frames.map(f => f.offsetMs));
  for (const frame of frames) assert.ok(frame.run.observations.every(o => o.atMs <= frame.run.atMs));
  frames.at(-1).run.observations[0].value.tag = 'changed';
  assert.notEqual(frames[0].run.observations[0].value.tag, 'changed');
});

test('field scoring requires independent truth and keeps observed trips distinct from review requests', () => {
  const run = makeRefillRun('nominal');
  const reference = { actualBay: run.targetBay, seated: true, fillInRange: true };
  assert.throws(() => scoreRecordedRefill(run, reference), /recorded/);
  Object.assign(run, {origin: 'recorded', site: 'Test bench', referenceId: 'Fixture'});
  for (const reading of run.observations) Object.assign(reading, {instrument: reading.sense, calibration: 'Fixture'});
  const recorded = scoreRecordedRefill(run, reference);
  const differentTruth = scoreRecordedRefill(run, { ...reference, fillInRange: false });
  assert.deepEqual(recorded.multisense, differentTruth.multisense);
  assert.equal(summarizeRefillRows([differentTruth]).multisense.incorrectReady, 1);
  assert.equal(summarizeRefillRows([recorded]).camera.observedTrips, null);
  const withTrips = scoreRecordedRefill(run, { ...reference, operatorTrips: { camera: 3, multisense: 0 } }, 2);
  const summary = summarizeRefillRows([withTrips]);
  assert.equal(summary.camera.observedTrips, 3);
  assert.equal(summary.multisense.observedTrips, 0);
  assert.equal(summary.camera.operatorChecks, 1);
  assert.equal(summarizeRefillRows([recorded, withTrips]).camera.observedTrips, null);
  assert.throws(() => scoreRecordedRefill(run, { ...reference, operatorTrips: { camera: 2 } }), /both arms/);
  assert.throws(() => scoreRecordedRefill(run, { ...reference, seated: 'false' }), /observed bay/);
  const corrupt = { ...run, observations: [...run.observations, run.observations[0]] };
  assert.throws(() => scoreRecordedRefill(corrupt, reference), /duplicate/);
});
