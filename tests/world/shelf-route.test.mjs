import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { sampleWorld, RouteUnavailableError } from '../../brainsnn-r3f-app/public/world/core.mjs';
import {
  addShelf, addSource, addSighting, bindSource, createInventory, createInventoryFromWorld,
  parseInventory, reviewSighting,
} from '../../brainsnn-r3f-app/public/world/shelf-inventory-data.mjs';
import { planShelfVisit } from '../../brainsnn-r3f-app/public/world/shelf-route.mjs';

const exampleName = 'shelf-inventory-example.svg';
const bytes = await readFile(new URL('../../brainsnn-r3f-app/public/world/fixtures/' + exampleName, import.meta.url));
const evidence = await bindSource(Object.assign(new Blob([bytes], { type: 'image/svg+xml' }), { name: exampleName }));
const rackB = { id: 'bank-b', label: 'Training floor rack B', xM: 8.4, zM: 2.45 };
const aislePoint = { x: 8.4, z: 1.25 };
const sku = 'OAT-01';

function mapLabel(inventory, shelf = rackB) {
  inventory = addSource(inventory, evidence);
  inventory = addShelf(inventory, shelf);
  return addSighting(inventory, {
    id: 'oat-cartons', sku, shelfId: shelf.id, sourceSha256: evidence.sha256,
    timeS: 0, u: 0.185, v: 0.73, confidence: 1,
  });
}
function reviewed(world = sampleWorld(), shelf = rackB) {
  return reviewSighting(mapLabel(createInventoryFromWorld(world), shelf), 'oat-cartons', 'accepted');
}

test('native training floor produces a shelf-specific approach, reproducible after reimport', () => {
  const inventory = reviewed();
  const visit = planShelfVisit(inventory, sku, aislePoint);
  assert.deepEqual(visit.shelf, rackB);
  assert.deepEqual(visit.route[0], inventory.world.start);
  assert.deepEqual(visit.route.at(-1), aislePoint);
  assert.ok(Math.abs(visit.shelfDistanceM - 1.2) < 1e-9);
  const length = visit.route.slice(1).reduce((distance, p, i) =>
    distance + Math.hypot(p.x - visit.route[i].x, p.z - visit.route[i].z), 0);
  assert.ok(Math.abs(visit.distanceM - length) < 1e-9);
  assert.equal(visit.basis, 'authored');
  assert.equal(visit.safetyCertified, false);
  assert.equal(visit.policyExecuted, false);
  assert.deepEqual(planShelfVisit(parseInventory(JSON.stringify(inventory)), sku, aislePoint), visit);
});

test('missing, pending, rejected and ambiguous SKUs all hold a visit', () => {
  const pending = mapLabel(createInventoryFromWorld(sampleWorld()));
  const located = reviewSighting(pending, 'oat-cartons', 'accepted');
  let conflict = addShelf(located, { id: 'extra', label: 'Second display', xM: 8, zM: 6 });
  conflict = addSighting(conflict, { ...conflict.sightings[0], shelfId: 'extra', id: 'oat-endcap' });
  conflict = reviewSighting(conflict, 'oat-endcap', 'accepted');
  for (const [inventory, search] of [
    [located, 'other-SKU'], [pending, sku], [reviewSighting(located, 'oat-cartons', 'rejected'), sku], [conflict, sku],
  ]) assert.throws(() => planShelfVisit(inventory, search, aislePoint), /one reviewed shelf/);
  assert.equal(planShelfVisit(conflict, sku, aislePoint, rackB.id).shelf.id, rackB.id);
  assert.throws(() => planShelfVisit(conflict, sku, aislePoint, 'unknown-shelf'), /one reviewed shelf/);
  assert.throws(() => planShelfVisit(conflict, sku, aislePoint, 'extra'), /within 2 m/);
});

test('accepted labels cannot bypass map review, scale review or generated-map hold', () => {
  const blank = reviewSighting(mapLabel(createInventory({ name: 'Empty plan', widthM: 18, depthM: 13 })), 'oat-cartons', 'accepted');
  assert.throws(() => planShelfVisit(blank, sku, aislePoint), /reviewed geometry/);
  for (const [changes, reason] of [
    [{ provenance: 'observed', mapReviewed: false }, /Review obstacles/],
    [{ provenance: 'observed', scaleReviewed: false }, /measured scale/],
    [{ provenance: 'generated' }, /Generated/],
  ]) assert.throws(() => planShelfVisit(reviewed({ ...sampleWorld(), ...changes }), sku, aislePoint), reason);
});

test('operator point is required within two metres and native keepouts remain blocked', () => {
  const inventory = reviewed();
  assert.throws(() => planShelfVisit(inventory, sku), /aisle point/);
  assert.throws(() => planShelfVisit(inventory, sku, { x: 1, z: 1 }), /within 2 m/);
  assert.throws(() => planShelfVisit(inventory, sku, { x: rackB.xM, z: rackB.zM }), RouteUnavailableError);
  const nearUnknown = reviewed(sampleWorld(), { id: 'test', label: 'Sighted at edge', xM: 3, zM: 11.3 });
  assert.throws(() => planShelfVisit(nearUnknown, sku, { x: 1.5, z: 11.3 }), RouteUnavailableError);
  const world = sampleWorld();
  world.objects.push({ id: 'aisle-closed', name: 'Aisle crossing closed', kind: 'no-go', x: 6, z: 0, w: 0.5, d: world.depth });
  assert.throws(() => planShelfVisit(reviewed(world), sku, aislePoint), /cut off/);
});
