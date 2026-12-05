import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import {
  addShelf, addSighting, addSource, bindSource, createInventory, INVENTORY_LIMITS,
  lookupSku, parseInventory, reviewSighting,
} from '../../brainsnn-r3f-app/public/world/shelf-inventory-data.mjs';

function file(bytes, name, type = 'image/svg+xml') {
  return Object.assign(new Blob([bytes], { type }), { name });
}

const image = file('<svg xmlns="http://www.w3.org/2000/svg"><text>Oats</text></svg>', 'shelf.svg');
const original = await bindSource(image);

function plan() {
  let inventory = createInventory({ name: 'Aisle 3', widthM: 15, depthM: 7 });
  inventory = addSource(inventory, original);
  inventory = addShelf(inventory, { id: 'west', label: 'West endcap', xM: 2, zM: 2 });
  return addShelf(inventory, { id: 'east', label: 'East endcap', xM: 13, zM: 2 });
}

const observation = {
  id: 'read-1', shelfId: 'west', sku: '001-Oats', sourceSha256: original.sha256,
  confidence: 0.9, timeS: 0, u: 0.25, v: 0.4,
};

test('source identity uses complete bytes, survives renaming, and detects an altered file', async () => {
  assert.equal(original.sha256, createHash('sha256').update(await image.text()).digest('hex'));
  const renamed = await bindSource(file(await image.text(), 'renamed.svg'));
  const inventory = plan();
  assert.equal(addSource(inventory, renamed), inventory);
  const other = await bindSource(file((await image.text()).replace('Oats', 'Rice'), image.name));
  assert.equal(other.size, original.size);
  assert.notEqual(other.sha256, original.sha256);
  assert.throws(() => addSource(inventory, { ...original, size: original.size - 1 }), /conflict/i);
  await assert.rejects(bindSource(file('', 'empty.png', 'image/png')), /nonempty/i);
  await assert.rejects(bindSource(file('text', 'receipt.json', 'application/json')), /image or video/i);
});

test('only operator-reviewed locations appear as targets, and multiple pins are retained', () => {
  const inventory = plan();
  assert.equal(lookupSku(inventory, observation.sku).status, 'missing');
  const pending = addSighting(inventory, { ...observation, review: 'accepted' });
  assert.equal(pending.sightings[0].review, 'pending');
  assert.equal(lookupSku(pending, ' 001-oats ').status, 'pending');
  assert.deepEqual(lookupSku(pending, '001-oats').shelves, []);
  const approved = reviewSighting(pending, 'read-1', 'accepted');
  const located = lookupSku(approved, '001-OATS');
  assert.equal(located.status, 'located');
  assert.deepEqual(located.shelves, [inventory.shelves[0]]);
  let two = addSighting(approved, { ...observation, id: 'read-2', shelfId: 'east' });
  two = reviewSighting(two, 'read-2', 'accepted');
  assert.equal(lookupSku(two, '001-oats').status, 'conflict');
  assert.deepEqual(lookupSku(two, '001-oats').shelves.map(shelf => shelf.id), ['west', 'east']);
  let rejected = reviewSighting(two, 'read-2', 'rejected');
  rejected = reviewSighting(rejected, 'read-1', 'rejected');
  assert.equal(lookupSku(rejected, '001-oats').status, 'missing');
  assert.equal(lookupSku(rejected, '001-oats').sightings.length, 2);
  assert.equal(lookupSku(two, '001-oats').status, 'conflict');
  assert.equal(inventory.sightings.length, 0);
});

test('repeated accepted observations of one shelf yield one target', () => {
  let inventory = addSighting(plan(), observation);
  inventory = addSighting(inventory, { ...observation, id: 'another-read' });
  for (const row of inventory.sightings) inventory = reviewSighting(inventory, row.id, 'accepted');
  assert.equal(lookupSku(inventory, observation.sku).status, 'located');
  assert.equal(lookupSku(inventory, observation.sku).sightings.length, 2);
});

test('portable inventory preserves source, reviews, metric pins and video timestamp', async () => {
  const source = await bindSource(file('video bytes for hash test', 'clip.mp4', 'video/mp4'));
  let inventory = addSource(plan(), source);
  inventory = addSighting(inventory, { ...observation, sourceSha256: source.sha256, timeS: 13.25 });
  inventory = reviewSighting(inventory, observation.id, 'accepted');
  const imported = parseInventory(JSON.stringify({ ...inventory, result: 'fabricated' }));
  assert.deepEqual(imported, inventory);
  assert.deepEqual(lookupSku(imported, observation.sku), lookupSku(inventory, observation.sku));
  assert.notEqual(imported.sources[0], inventory.sources[0]);
});

test('invalid coordinates, dangling references, and silent overwrites are rejected', () => {
  const inventory = plan();
  const registered = addSighting(inventory, observation);
  for (const fields of [
    { u: -0.1 }, { v: 1.001 }, { confidence: NaN }, { timeS: 1 },
    { shelfId: 'unknown' }, { sourceSha256: 'a'.repeat(64) },
  ]) assert.throws(() => addSighting(inventory, { ...observation, ...fields }));
  assert.throws(() => addSighting(registered, observation), /duplicate/i);
  assert.throws(() => addShelf(inventory, inventory.shelves[0]), /duplicate/i);
  assert.throws(() => addShelf(inventory, { ...inventory.shelves[0], xM: 15.01 }), /position/i);
  assert.throws(() => reviewSighting(registered, observation.id, 'automatic'), /decision/i);
  assert.throws(() => reviewSighting(registered, 'missing-id', 'accepted'), /existing/i);
});

test('import validates version, limits, uniqueness, review state and references before applying', () => {
  const inventory = addSighting(plan(), observation);
  for (const changes of [
    { schema: 'v2' }, { depthM: 0 }, { sources: [] }, { shelves: [] },
    { sources: [...inventory.sources, ...inventory.sources] },
    { shelves: new Array(INVENTORY_LIMITS.shelves + 1).fill(inventory.shelves[0]) },
    { sightings: [{ ...inventory.sightings[0], review: 'located' }] },
    { sightings: [{ ...inventory.sightings[0], confidence: null }] },
    { sightings: [...inventory.sightings, ...inventory.sightings] },
  ]) assert.throws(() => parseInventory({ ...inventory, ...changes }));
  assert.throws(() => parseInventory(' '.repeat(INVENTORY_LIMITS.jsonBytes + 1)), /8 MiB/);
});

test('native floor-map binding preserves collision geometry and authorship across inventory export', async () => {
  const { createInventoryFromWorld, inventoryPlanningHold } = await import('../../brainsnn-r3f-app/public/world/shelf-inventory-data.mjs');
  const { sampleWorld } = await import('../../brainsnn-r3f-app/public/world/core.mjs');
  const world = sampleWorld();
  const bound = createInventoryFromWorld(JSON.stringify(world));
  assert.equal(bound.widthM, world.width);
  assert.equal(bound.depthM, world.depth);
  assert.equal(inventoryPlanningHold(bound), null);
  assert.deepEqual(bound.world, world);
  assert.deepEqual(parseInventory(JSON.stringify(bound)).world, world);
  assert.throws(() => parseInventory({ ...bound, widthM: 40 }), /dimensions differ/);
  assert.throws(() => createInventoryFromWorld({ ...world, schema: 'unknown' }), /BrainSNN World v1/);
  assert.match(inventoryPlanningHold(plan()), /geometry/);
  const unreviewed = createInventoryFromWorld({ ...world, provenance: 'observed', mapReviewed: false });
  assert.match(inventoryPlanningHold(unreviewed), /obstacles/);
  const generated = createInventoryFromWorld({ ...world, provenance: 'generated' });
  assert.match(inventoryPlanningHold(parseInventory(generated)), /Generated/);
  assert.equal(generated.world.scaleReviewed, false);
});

test('valid UPC-A and zero-prefixed EAN-13 share a lookup key without rewriting the label', () => {
  const upcA = '036000291452', ean13 = '0036000291452';
  let inventory = addSighting(plan(), { ...observation, sku: ean13 });
  inventory = reviewSighting(inventory, observation.id, 'accepted');
  assert.equal(lookupSku(inventory, upcA).status, 'located');
  inventory = addSighting(inventory, { ...observation, id: 'printed', sku: upcA, shelfId: 'east' });
  inventory = reviewSighting(inventory, 'printed', 'accepted');
  for (const code of [upcA, ean13]) {
    const result = lookupSku(parseInventory(JSON.stringify(inventory)), code);
    assert.equal(result.status, 'conflict');
    assert.deepEqual(result.sightings.map(sighting => sighting.sku), [ean13, upcA]);
  }
});

test('arbitrary twelve-character identifiers and failed UPC checksums stay distinct', () => {
  for (const code of ['036000291453', 'O36000291452', '12345', '00001234']) {
    const inventory = addSighting(plan(), { ...observation, sku: code });
    assert.equal(lookupSku(inventory, '0' + code).status, 'missing');
    assert.equal(lookupSku(inventory, code.toLowerCase()).status, 'pending');
  }
});
