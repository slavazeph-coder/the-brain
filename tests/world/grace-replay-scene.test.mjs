import test from 'node:test';
import assert from 'node:assert/strict';
import { hotelSite, runGrace } from '../../brainsnn-r3f-app/public/connect/replay/grace.mjs';
import { sampleWorld } from '../../brainsnn-r3f-app/public/world/core.mjs';
import { sceneTrip } from '../../brainsnn-r3f-app/public/connect/replay/scene.mjs';
import { createRoutePlayback } from '../../brainsnn-r3f-app/public/world/game-motion.mjs';

test('detour samples the returned planner route continuously through each corner', () => {
  const plan = runGrace({ strategy: 'detour' });
  const trip = sceneTrip(plan);
  const expected = createRoutePlayback(plan.current.route);
  assert.equal(trip.points, plan.current.route);
  assert.ok(Math.abs(trip.length - plan.current.distance) < 1e-6);
  for (let step = 0; step <= 100; step++) {
    const pose = trip.sample(step / 100);
    const {x, z} = expected.sample(step / 100);
    assert.ok(Math.hypot(pose.x - x, pose.z - z) < 1e-8);
    assert.equal(pose.paused, false);
    assert.equal(pose.cleared, false);
  }
});

test('waiting freezes the robot upstream and scrubbing backward restores the cart', () => {
  const plan = runGrace({ strategy: 'wait', clearanceSeconds: 90, withoutHelp: false });
  const trip = sceneTrip(plan);
  assert.equal(trip.points, plan.baseline.route);
  assert.equal(trip.sample(0).distanceM, 0);
  const pose = trip.sample(.4);
  assert.ok(pose.paused && !pose.cleared);
  const {width, depth, margin} = plan.site.robot;
  assert.ok(pose.x + Math.hypot(width, depth) / 2 + margin < trip.active[0].x);
  assert.deepEqual(trip.sample(.6), pose);
  assert.equal(trip.sample(1).distanceM, trip.length);
  assert.ok(trip.sample(1).cleared);
  assert.deepEqual(trip.sample(.4), pose);
  const immediate = sceneTrip({ ...plan, clearanceSeconds: 0 });
  assert.ok(!immediate.sample(.6).paused && immediate.sample(.6).cleared);
});

test('clear corridor uses the baseline with no cart or simulated hold', () => {
  const plan = runGrace({ cart: 'clear' });
  const trip = sceneTrip(plan);
  assert.equal(trip.points, plan.baseline.route);
  assert.deepEqual(trip.active, []);
  assert.equal(trip.sample(.5).paused, false);
  assert.equal(trip.sample(1).distanceM, trip.length);
});

test('unknown cart retains its last known footprint and never animates', () => {
  const plan = runGrace({ cart: 'unknown' });
  const trip = sceneTrip(plan);
  assert.equal(trip.unknown, true);
  assert.deepEqual(trip.active, plan.site.additions);
  assert.equal(trip.sample, undefined);
  assert.equal(sceneTrip({ ...plan, blocked: false }).sample, undefined);
});

test('an imported floor keeps its own endpoints and temporary obstacles', () => {
  const {schema, robot} = hotelSite();
  const site = {
    schema, robot, world: sampleWorld(), goal: {x: 16, z: 12},
    additions: [{id: 'trolley', name: 'Trolley', x: 9, z: 6, w: 1, d: 1, h: 1, kind: 'obstacle'}],
  };
  const trip = sceneTrip(runGrace({strategy: 'detour'}, site));
  const position = ({x, z}) => ({x, z});
  assert.deepEqual(position(trip.sample(0)), site.world.start);
  assert.deepEqual(position(trip.sample(1)), site.goal);
  assert.equal(trip.active[0].id, 'trolley');
});

test('blocked, absent and unreviewed inputs cannot fall back to a moving route', () => {
  const plan = runGrace();
  for (const patch of [{ blocked: true }, { site: null }, { current: null },
    { current: { ...plan.current, status: 'blocked' } }, { current: { route: [] } }]) {
    assert.equal(sceneTrip({ ...plan, ...patch }).sample, undefined);
  }
  for (const patch of [{ scaleReviewed: false }, { mapReviewed: false }, { provenance: 'generated' }]) {
    const site = { ...plan.site, world: { ...plan.site.world, ...patch } };
    assert.equal(sceneTrip({ ...plan, site }).sample, undefined);
  }
});
