import test from 'node:test';
import assert from 'node:assert/strict';
import { runDrills } from '../../brainsnn-r3f-app/public/connect/installation/stress.mjs';
import { simulate } from '../../brainsnn-r3f-app/public/connect/installation/planner.mjs';

const drills = runDrills();
const byId = id => drills[id - 1];

test('one reproducible simulated drill per room, with 20 distinct cases per phase', () => {
  assert.equal(drills.length, 100);
  assert.equal(new Set(drills.map(d => d.fault)).size, 100);
  assert.equal(new Set(drills.map(d => d.remedy)).size, 100);
  const phases = ['capture', 'fit', 'allocation', 'approval', 'installation'];
  for (const [index, d] of drills.entries()) {
    assert.equal(d.id, index + 1);
    assert.equal(d.phase, phases[Math.floor(index / 20)]);
    assert.equal(d.room, (3 + Math.floor(index / 10)) * 100 + 1 + index % 10);
    assert.equal(d.detected, true, d.fault);
    assert.equal(d.resolved, true, d.remedy);
    for (const detail of [d.fault, d.finding, d.remedy]) assert.ok(detail.trim());
  }
  assert.deepEqual(runDrills(), drills);
});

test('camera diagnostics distinguish tracking, depth, viewpoint, range, disagreement and scale', () => {
  for (const [id, rule] of [[1,/Tracking/], [2,/35 cm/], [4,/depth/], [9,/sideways/],
    [10,/endpoints moved/], [11,/disagree/], [13,/90 seconds/], [14,/metres/], [15,/0.20/]]) {
    assert.match(byId(id).finding, rule);
  }
});

test('fit drills identify seven missing views, dimension deficits and combined changes', () => {
  for (const id of [21,22,23,24,25,26,27]) assert.match(byId(id).finding, /^Check|^Record/);
  for (const id of [28,29,30,31,32,33,34,35,36,37,38,39]) assert.match(byId(id).finding, /mm short/);
  assert.match(byId(40).finding, /39 mm short.*55 mm short/);
});

test('inventory and approval drills catch insufficient stock, budget overruns and stale reviews', () => {
  assert.match(byId(42).finding, /spare/);
  assert.match(byId(48).finding, /C\$25/);
  assert.match(byId(57).finding, /unique/);
  assert.match(byId(58).finding, /cannot exceed/);
  assert.match(byId(64).finding, /site and specifications/);
  for (let id = 71; id <= 77; id++) assert.match(byId(id).finding, /another plan/);
  assert.match(byId(78).finding, /C\$50/);
});

test('inspection drills enforce six checks, unique evidence and the hotel model correction', () => {
  for (const id of [81,82,83,84,85,86]) assert.match(byId(id).finding, /Check failed/);
  assert.match(byId(87).finding, /serial/);
  assert.match(byId(88).finding, /own photo/);
  assert.match(byId(93).finding, /sign-off/);
  assert.match(byId(97).finding, /M30/);
  const hotel = simulate(4).rows.find(r => r.room === 1208);
  assert.equal(byId(98).room, 1208);
  assert.equal(byId(98).finding, hotel.attempts[0].problem);
  assert.match(byId(98).remedy, /M40/);
  assert.equal(hotel.verified, true);
  assert.doesNotMatch(JSON.stringify(drills), /photoSha256|planId|recordedAt|DRILL-|sessionId/);
});
