import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import test from 'node:test';
import {cabinetCapability, cabinetCart, cabinetExampleWorlds, cabinetGoal, cabinetRoute, cabinetWorld} from '../../brainsnn-r3f-app/public/world/cabinet-placement.mjs';
import {blockers, planningGate, routeWorld} from '../../brainsnn-r3f-app/public/world/core.mjs';
import {profileEnvelope} from '../../brainsnn-r3f-app/public/world/robot-capability.mjs';
import {coordinationExample} from '../../brainsnn-r3f-app/public/world/trade-coordination.mjs';

const fixture = world => world.objects.find(o => o.id === 'service-cabinet');

test('cabinet placements use one authored service bay, cabinet envelope, cart, start and goal', async () => {
  const {wall, aisle} = await cabinetExampleWorlds();
  assert.deepEqual(wall.objects.filter(o => o.id !== 'service-cabinet'), aisle.objects.filter(o => o.id !== 'service-cabinet'));
  assert.deepEqual(wall.start, aisle.start);
  assert.equal(wall.provenance, 'authored');
  const manifest = JSON.parse(await readFile(new URL('../../brainsnn-r3f-app/public/world/forma/assets.json',import.meta.url)));
  const visual = manifest.assets.find(a => a.id === 'service-cabinet');
  assert.ok(visual.outputs.glb.sha256);
  for (const world of [wall,aisle]) {
    assert.equal(planningGate(world), null);
    const {w,d,h} = fixture(world);
    assert.deepEqual({width:w*1000, depth:d*1000, height:h*1000}, visual.dimensionsMm);
  }
  assert.deepEqual(profileEnvelope(cabinetCapability), cabinetCart);
  const pass = cabinetRoute(wall);
  assert.equal(pass.status, 'routed');
  assert.deepEqual(pass.result, routeWorld(wall,profileEnvelope(cabinetCapability),cabinetGoal));
  assert.ok(pass.result.distance > 8 && pass.result.distance < 8.5);
  assert.equal(pass.result.policyExecuted, false);
  const blocked = cabinetRoute(aisle);
  assert.equal(blocked.status, 'unreachable');
  assert.match(blocked.reason, /cut off/);
  const radius = Math.hypot(cabinetCart.width,cabinetCart.depth)/2 + cabinetCart.margin;
  assert.deepEqual(blockers(aisle,aisle.start,radius), []);
  assert.deepEqual(blockers(aisle,cabinetGoal,radius), []);
  assert.throws(() => cabinetRoute({...aisle, mapReviewed:false}), /Review obstacles/);
});

test('the service-bay projection keeps original floor bounds and blockers up to the exact cart height', async () => {
  const model = await coordinationExample();
  const floorObject = {id:'test-support', name:'Support', min:[2,cabinetCapability.body.height,2], max:[2.4,1,2.4]};
  // The stock beam is overhead. A support reaching the cart envelope must survive projection.
  const updated = {...model, obstacles:[...model.obstacles, floorObject]};
  const world = cabinetWorld(updated,'wall');
  assert.deepEqual([world.width, world.depth], [model.bounds.max[0]-model.bounds.min[0], model.bounds.max[2]-model.bounds.min[2]]);
  assert.ok(world.objects.some(o => o.id === 'obstacle:test-support' && o.x === 2 && o.z === 2));
  assert.ok(!world.objects.some(o => o.id === 'obstacle:beam-1'));
  assert.equal(model.obstacles.length, 1);
  assert.throws(() => cabinetWorld(model,'unexpected'), /Choose a cabinet/);
});
