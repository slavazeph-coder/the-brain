import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import { createPackagingExample, exportFactoryLayout, OIP_REVISION } from '../../brainsnn-r3f-app/public/world/factory-oip.mjs';
import { sampleWorld } from '../../brainsnn-r3f-app/public/world/core.mjs';

const encode = value => new TextEncoder().encode(JSON.stringify(value));
const hash = value => createHash('sha256').update(value).digest('hex');
const fixture = () => ({
  ...sampleWorld(), width: 80, depth: 64, name: 'Workshop', provenance: 'observed',
  floor: [[0, 0], [80, 0], [50, 64], [0, 64]],
  objects: [
    { id: 'west-row', name: 'Long equipment row', kind: 'obstacle', x: 1, z: 3, w: 79, d: 3, h: 1.6 },
    { id: 'occluded', name: 'Occluded corner', kind: 'unknown', x: 5, z: 7, w: 2, d: 1, h: 4 },
    { id: 'hold', name: 'Hold zone', kind: 'no-go', x: 5, z: 8, w: 2, d: 1, h: 3 },
    { id: 'thin', name: 'Thin outline', kind: 'obstacle', x: 2, z: 7, w: 1, d: 0.3, h: 0.005 },
  ],
});

test('native OIP layout retains centre coordinates, axis order and full extent without mutating the World map', async () => {
  const world = fixture();
  const raw = encode(world);
  const before = structuredClone(world);
  const { receipt, projectText } = await exportFactoryLayout(raw);
  const native = JSON.parse(projectText);
  assert.deepEqual(world, before);
  assert.equal(native.version, 7);
  assert.equal(native.scene.version, 4);
  assert.equal(native.scene.units, 'metric');
  assert.equal(receipt.openIndustryProject.revision, OIP_REVISION);
  assert.deepEqual(receipt.originalFloor, world.floor);
  assert.equal(receipt.sourceMapSha256, hash(raw));
  assert.equal(receipt.projectSha256, hash(projectText));
  assert.equal(receipt.surveyAccuracyValidated, false);
  assert.equal(receipt.physicalOperationValidated, false);
  assert.equal(native.stProgram, undefined);
  const first = receipt.objectMapping[0];
  const row = first.partIds.map(id => native.scene.parts.find(part => part.id === id));
  assert.equal(first.sourceObjectId, 'west-row');
  assert.equal(first.simulatedCollider, true);
  assert.deepEqual(row.map(part => part.position), [[20.75, 0, 4.5], [60.25, 0, 4.5]]);
  assert.deepEqual(row.map(part => [part.params.length, part.params.width, part.params.height]), [[39.5, 3, 1.6], [39.5, 3, 1.6]]);
  assert.ok(native.scene.parts.filter(part => part.id.startsWith('world-edge-')).every(part => part.params.solid === false));
  assert.ok(native.scene.parts.some(part => part.id.startsWith('world-edge-2-') && part.rotationY < -Math.PI/2));
});

test('unknown, keep-out and sub-minimum obstacle heights yield distinct visual markers', async () => {
  const { receipt, projectText } = await exportFactoryLayout(encode(fixture()));
  const native = JSON.parse(projectText);
  const marks = receipt.objectMapping.slice(1);
  assert.deepEqual(marks.map(item => [item.kind, item.simulatedCollider]), [['unknown', false], ['no-go', false], ['obstacle', false]]);
  marks.forEach(({ partIds }) => {
    const [shape, note] = partIds.map(id => native.scene.parts.find(part => part.id === id));
    assert.equal(shape.params.solid, false);
    assert.equal(note.type, 'annotation');
    assert.match(note.params.text, /visual marker/u);
  });
});

test('identical geometry in differently serialized uploads keeps independent source receipts', async () => {
  const world = fixture();
  const a = await exportFactoryLayout(encode(world));
  const b = await exportFactoryLayout(new TextEncoder().encode(JSON.stringify(world, null, 2)));
  assert.notEqual(a.receipt.sourceMapSha256, b.receipt.sourceMapSha256);
  assert.notEqual(a.receipt.projectSha256, b.receipt.projectSha256);
  assert.deepEqual(a.receipt.objectMapping, b.receipt.objectMapping);
});

test('layout export requires reviewed map dimensions and refuses generated, oversized and malformed input', async () => {
  const world = fixture();
  await assert.rejects(exportFactoryLayout(encode({...world, scaleReviewed: false})), /independently measured/u);
  await assert.rejects(exportFactoryLayout(encode({...world, mapReviewed: false})), /Review obstacles/u);
  await assert.rejects(exportFactoryLayout(encode({...world, provenance: 'generated'})), /visual hypotheses/u);
  await assert.rejects(exportFactoryLayout(new Uint8Array(2 * 1024 * 1024 + 1)), /2 MiB/u);
  await assert.rejects(exportFactoryLayout(new Uint8Array([0xff])), /UTF-8 JSON/u);
});

test('authored conveyor example uses catalog IDs and contains nominal, physical probe and feed-pause sim checks', () => {
  const model = createPackagingExample();
  assert.match(model.name, /Conveyor packaging cell/u);
  assert.deepEqual(model.scene.parts.filter(part => part.packageId).map(part => part.packageId),
    ['oip.belt-conveyor', 'oip.box-spawner', 'oip.despawner']);
  assert.equal(model.scene.plcs, undefined);
  assert.match(model.stProgram, /FeedRunning := RunRequest AND NOT PauseFeed/u);
  assert.deepEqual(model.tests.map(spec => spec.duration), [12, 12]);
  assert.ok(model.tests[0].checks.some(check => check.probe?.passed));
  assert.ok(model.tests[1].inputs.every(input => input.tag === 'PauseFeed'));
  assert.ok(model.tests[1].checks.some(check => check.tag === 'PackedCount' && check.max === 3));
});
