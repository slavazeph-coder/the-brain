import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import {
  MAX_TEMPLATE_BYTES, MAX_SURFACE_BYTES, MAX_VERTICES, MAX_FACES,
  computeTopologySha256, createAuthoredTemplateExample, loadTemplateSurface,
  evaluateSurface, makeReviewReceipt, exportOBJ,
} from '../../brainsnn-r3f-app/public/world/clothed-template-data.mjs';

const encode = value => new TextEncoder().encode(JSON.stringify(value));
const sha = value => createHash('sha256').update(value).digest('hex');
const near = (actual, expected, tolerance = 2e-6) => assert.ok(Math.abs(actual - expected) <= tolerance, `${actual} differs from ${expected}`);
const nearVector = (actual, expected) => expected.forEach((v, i) => near(actual[i], v));

function fixture() {
  return { schema: 'brainsnn.clothed-template.v1', template: { id: 'authored-triangle', revision: '1', restBasis: 'shaped' },
    units: 'metres', coordinateFrame: 'right-handed-y-up', vertices: [[0, 0, 0], [1, 0, 0], [0, 1, 0]], vertexIds: ['a', 'b', 'c'], faces: [[0, 1, 2]] };
}
function bound(template = fixture(), overrides = {}) {
  const templateBytes = encode(template);
  // Independent implementation of the documented hash grammar, not the helper under test.
  const surface = { schema: 'brainsnn.clothed-surface.v1', templateSha256: sha(templateBytes),
    topologySha256: sha(encode({ schema: 'brainsnn.clothed-topology.v1', vertexIds: template.vertexIds, faces: template.faces })),
    units: 'metres', coordinateFrame: 'right-handed-y-up', restBasis: template.template?.restBasis,
    offsets: template.vertices.map(() => [0, 0, 0]), ...overrides };
  return { template, surface, templateBytes, surfaceBytes: encode(surface) };
}
async function loaded(template, overrides) { const pair = bound(template, overrides); return loadTemplateSurface(pair.templateBytes, pair.surfaceBytes); }

test('authored example is deterministic, has real geometry, and keeps correspondence while posing', async () => {
  const first = await createAuthoredTemplateExample(), second = await createAuthoredTemplateExample();
  assert.deepEqual(first, second);
  const asset = await loadTemplateSurface(first.templateBytes, first.surfaceBytes);
  assert.equal(asset.vertexCount, 48); assert.equal(asset.faceCount, 72);
  assert.equal(asset.stats.normalFlipFaces, 0); assert.equal(asset.stats.collapsedFaces, 0);
  const rest = evaluateSurface(asset), posed = evaluateSurface(asset, { amount: 2, pose: { 'upper-body': [0, 0, 30] } });
  assert.deepEqual(rest.colors, posed.colors, 'canonical correspondence colours follow stable vertices');
  assert.notDeepEqual(rest.positions, posed.positions);
  near(posed.stats.maxOffsetMetres, rest.stats.maxOffsetMetres * 2);
  assert.ok(rest.stats.maxOffsetMetres > 0.08);
  assert.ok(rest.bounds.radius > 0.5 && rest.bounds.radius < 2);
  assert.equal(await computeTopologySha256(asset.template), asset.topologySha256);
  assert.equal(asset.templateSha256, sha(first.templateBytes));
  assert.equal(asset.surfaceSha256, sha(first.surfaceBytes));
});

test('exact bytes bind the template; semantically equal JSON with different whitespace is a different source', async () => {
  const pair = bound();
  await assert.rejects(loadTemplateSurface(new TextEncoder().encode(`${JSON.stringify(pair.template)}\n`), pair.surfaceBytes), /source SHA-256/);
  pair.template.vertices[1][0] = 1.1;
  await assert.rejects(loadTemplateSurface(encode(pair.template), pair.surfaceBytes), /source SHA-256/);
});

test('topology binding rejects reordered identifiers, changed winding and changed face order even when counts match', async () => {
  const template = fixture();
  template.vertices.push([1, 1, 0]); template.vertexIds.push('d'); template.faces.push([1, 3, 2]);
  const pair = bound(template);
  for (const change of [
    t => { [t.vertexIds[0], t.vertexIds[1]] = [t.vertexIds[1], t.vertexIds[0]]; },
    t => { t.faces[0] = [...t.faces[0]].reverse(); },
    t => { t.faces.reverse(); },
  ]) {
    const changed = structuredClone(template); change(changed); const changedBytes = encode(changed);
    await assert.rejects(loadTemplateSurface(changedBytes, encode({ ...pair.surface, templateSha256: sha(changedBytes) })), /Indexed topology/);
  }
  assert.equal(await computeTopologySha256(template), pair.surface.topologySha256, 'public helper matches independently encoded grammar');
});

test('the template, offsets and metadata must agree instead of silently rescaling or reinterpreting a basis', async () => {
  for (const patch of [{ units: 'centimetres' }, { coordinateFrame: 'left-handed-z-up' }, { restBasis: 'mean' }]) {
    const pair = bound(fixture(), patch); await assert.rejects(loadTemplateSurface(pair.templateBytes, pair.surfaceBytes), /units, coordinate frame and rest basis/);
  }
  await assert.rejects(loaded(fixture(), { offsets: [[0, 0, 0]] }), /exact template vertex count/);
  await assert.rejects(loaded(fixture(), { templateSha256: 'a'.repeat(63) }), /lowercase SHA-256/);
  await assert.rejects(loaded(fixture(), { topologySha256: 'A'.repeat(64) }), /lowercase SHA-256/);
  await assert.rejects(loaded(fixture(), { sourceModelIdentityVerified: true }), /unsupported field/);
});

test('finite coordinate and displacement bounds apply before evaluation', async () => {
  for (const invalid of [null, '1', true, 101]) {
    const t = fixture(); t.vertices[0][0] = invalid;
    await assert.rejects(loaded(t), /finite number/);
  }
  for (const invalid of [[2.001, 0, 0], [1.5, 1.5, 0], [null, 0, 0], [true, 0, 0], [0, 0]]) {
    const offsets = [[0, 0, 0], invalid, [0, 0, 0]];
    await assert.rejects(loaded(fixture(), { offsets }), /offset|numbers/);
  }
  const pair = bound();
  const overflow = new TextEncoder().encode(JSON.stringify(pair.template).replace('"vertices":[[0', '"vertices":[[1e400'));
  await assert.rejects(loadTemplateSurface(overflow, pair.surfaceBytes), /finite number/);
});

test('indices, stable identifiers, duplicate faces and canonical degeneracies are rejected', async () => {
  for (const mutate of [
    t => { t.vertexIds[1] = 'a'; },
    t => { t.vertexIds[0] = 'a\nb'; },
    t => { t.vertexIds.pop(); },
    t => { t.faces[0] = [0, 0, 2]; },
    t => { t.faces[0] = [0, 1, 3]; },
    t => { t.faces[0] = [false, 1, 2]; },
    t => { t.faces[0] = [0, 1.5, 2]; },
    t => { t.faces.push([2, 1, 0]); },
    t => { t.vertices[2] = [2, 0, 0]; },
    t => { t.vertices = [[100, 0, 0], [100 - 1e-7, 0, 0], [100, 1, 0]]; },
  ]) { const t = fixture(); mutate(t); await assert.rejects(loaded(t), /Vertex|vertex|vertices|Faces|face|triangle|precision/); }
  await assert.rejects(loaded(fixture(), { offsets: [[0, 0, 0], [-1, 0, 0], [0, 0, 0]] }), /displaced surface.*degenerate/);
});

test('JSON byte, vertex and triangle budgets fail closed', async () => {
  const pair = bound();
  await assert.rejects(loadTemplateSurface(new Uint8Array(MAX_TEMPLATE_BYTES + 1), pair.surfaceBytes), /32 MiB/);
  await assert.rejects(loadTemplateSurface(pair.templateBytes, new Uint8Array(MAX_SURFACE_BYTES + 1)), /64 MiB/);
  await assert.rejects(loadTemplateSurface(new Uint8Array([0xff, 0xff]), pair.surfaceBytes), /UTF-8/);
  await assert.rejects(loadTemplateSurface('{}', pair.surfaceBytes), /UTF-8 bytes/);
  await assert.rejects(loadTemplateSurface(encode([]), pair.surfaceBytes), /Template must be an object/);
  const t = fixture(); t.vertices = Array(MAX_VERTICES + 1).fill([0, 0, 0]);
  await assert.rejects(loaded(t), /3–200000 vertices/);
  const excessiveFaces = fixture(); excessiveFaces.faces = Array(MAX_FACES + 1).fill([0, 1, 2]);
  await assert.rejects(loaded(excessiveFaces), /1–400000 triangle faces/);
});

test('canonical offsets are applied before rotation about the real bone pivot', async () => {
  const t = fixture(); t.vertices = [[1, 0, 0], [2, 0, 0], [1, 1, 0]];
  t.rig = { bones: [{ id: 'root', parent: null, pivot: [1, 0, 0] }], weights: [[[0, 1]], [[0, 1]], [[0, 1]]] };
  const asset = await loaded(t, { offsets: [[0.25, 0.25, 0], [0.25, 0.25, 0], [0.25, 0.25, 0]] });
  const result = evaluateSurface(asset, { pose: { root: [0, 0, 90] } });
  nearVector(result.basePositions.slice(0, 3), [1, 0, 0]);
  nearVector(result.positions.slice(0, 3), [0.75, 0.25, 0]);
  nearVector(result.positions.slice(3, 6), [0.75, 1.25, 0]);
  nearVector(result.positions.slice(6, 9), [-0.25, 0.25, 0]);
  assert.equal(result.stats.normalFlipFaces, 0, 'a proper pose rotation is not a canonical normal flip');
  near(result.stats.edgeLogStretchP95, 0);
});

test('bone hierarchy and normalized blend weights compose before the bind inverse', async () => {
  const t = fixture(); t.vertices = [[2.5, 0, 0], [3, 0, 0], [2.5, 1, 0]];
  t.rig = { bones: [{ id: 'root', parent: null, pivot: [1, 0, 0] }, { id: 'child', parent: 'root', pivot: [2, 0, 0] }],
    weights: [[[0, 0.5], [1, 0.5]], [[1, 1]], [[1, 1]]] };
  const asset = await loaded(t, { offsets: [[0.25, 0, 0], [0.25, 0, 0], [0.25, 0, 0]] });
  const result = evaluateSurface(asset, { pose: { child: [0, 0, 90], root: [0, 0, 90] } });
  nearVector(result.positions.slice(0, 3), [0.625, 1.375, 0]);
  nearVector(result.positions.slice(3, 6), [-0.25, 1, 0]);
  nearVector(result.positions.slice(6, 9), [0.25, 0, 0]);
  assert.deepEqual(Object.keys(result.settings.pose), ['root', 'child']);
  assert.equal(makeReviewReceipt(asset).semantics.offsetsAppliedBeforeSkinning, true);
});

test('invalid weights, joints, cycles and pose parameters cannot enter the rig', async () => {
  const base = fixture(); base.rig = { bones: [{ id: 'root', parent: null, pivot: [0, 0, 0] }], weights: [[[0, 1]], [[0, 1]], [[0, 1]]] };
  for (const mutate of [
    t => { t.rig.weights[0] = [[0, 0.5]]; },
    t => { t.rig.weights[0] = [[0, -1]]; },
    t => { t.rig.weights[0] = [[0, 0.5], [0, 0.5]]; },
    t => { t.rig.weights[0] = [[1, 1]]; },
    t => { t.rig.weights[0] = [[true, 1]]; },
    t => { t.rig.weights.pop(); },
    t => { t.rig.bones[0].parent = 'root'; },
    t => { t.rig.bones.push({ id: 'child', parent: 'future', pivot: [0, 1, 0] }); },
    t => { t.rig.bones.push({ id: 'root', parent: 'root', pivot: [0, 1, 0] }); },
  ]) { const t = structuredClone(base); mutate(t); await assert.rejects(loaded(t), /Bone|bone|Rig|parents|root/); }
  const asset = await loaded(base);
  for (const settings of [{ amount: -0.1 }, { amount: 2.1 }, { amount: null }, { colorMode: 'unknown' }, { pose: null }, { pose: { absent: [0, 0, 0] } }, { pose: { root: [0, 0, 181] } }, { pose: { root: [0, 0, null] } }, { pose: { root: new Array(3) } }]) {
    assert.throws(() => evaluateSurface(asset, settings));
  }
  const inheritedName = structuredClone(base); inheritedName.rig.bones[0].id = 'constructor';
  const inheritedAsset = await loaded(inheritedName);
  assert.doesNotThrow(() => evaluateSurface(inheritedAsset));
});

test('geometry statistics reveal reversed normals and collapse while receipts remain JSON-safe', async () => {
  const asset = await loaded(fixture(), { offsets: [[0, 0, 0], [-2, 0, 0], [0, 0, 0]] });
  assert.equal(asset.stats.normalFlipFaces, 1);
  const result = evaluateSurface(asset, { amount: 0.5 });
  assert.equal(result.stats.collapsedFaces, 1); assert.equal(result.stats.posedCollapsedFaces, 1);
  assert.equal(result.stats.collapsedEdges, 1); assert.equal(result.stats.edgeLogStretchP95, null);
  assert.throws(() => exportOBJ(asset, { amount: 0.5 }), /degenerate/);
  const receipt = makeReviewReceipt(asset, { amount: 0.5 });
  assert.deepEqual(JSON.parse(JSON.stringify(receipt)), receipt);
  for (const field of ['sourceModelIdentityVerified', 'upstreamInferenceExecuted', 'metricScaleVerified', 'collisionValidated', 'clothDynamicsValidated', 'registrationAccuracyValidated', 'upstreamCompatibilityVerified']) assert.equal(receipt.semantics[field], false);
});

test('rig-induced collapse is detected separately from canonical surface quality and cannot be exported', async () => {
  const t = fixture();
  t.rig = { bones: [{ id: 'root', parent: null, pivot: [0, 0, 0] }, { id: 'child', parent: 'root', pivot: [0, 0, 0] }],
    weights: t.vertices.map(() => [[0, 0.5], [1, 0.5]]) };
  const asset = await loaded(t), settings = { pose: { child: [0, 0, 180] } };
  const evaluated = evaluateSurface(asset, settings);
  assert.equal(evaluated.stats.collapsedFaces, 0);
  assert.equal(evaluated.stats.normalFlipFaces, 0);
  assert.equal(evaluated.stats.posedCollapsedFaces, 1);
  assert.throws(() => exportOBJ(asset, settings), /posed surface with degenerate/);
  assert.match(makeReviewReceipt(asset, settings).semantics.rigContract, /no model-specific pose correctives/);
});

test('OBJ retains exact vertex order, UV seams and source hashes while JSON keeps rig and labels', async () => {
  const t = fixture(); t.labels = ['skin', 'jacket', 'jacket'];
  t.uv = { coordinates: [[0, 0], [1, 0], [1, 1], [0.2, 0.2]], faces: [[3, 1, 2]] };
  const asset = await loaded(t, { labels: ['hair', 'coat', 'coat'] }), obj = exportOBJ(asset);
  assert.match(obj, new RegExp(asset.templateSha256)); assert.match(obj, new RegExp(asset.surfaceSha256));
  assert.match(obj, /# vertexId a\nv 0 0 0/); assert.match(obj, /f 1\/4 2\/2 3\/3\n/);
  assert.equal(obj.match(/^v /gm).length, 3); assert.equal(obj.match(/^vt /gm).length, 4);
  assert.deepEqual(asset.surface.labels, ['hair', 'coat', 'coat']);
  const labelled = evaluateSurface(asset, { colorMode: 'labels' });
  assert.deepEqual(labelled.colors.slice(3, 6), labelled.colors.slice(6, 9));
  assert.notDeepEqual(labelled.colors.slice(0, 3), labelled.colors.slice(3, 6));
  for (const mutate of [t => { t.uv.faces[0][0] = 4; }, t => { t.uv.faces = []; }, t => { t.uv.coordinates[0][0] = -1; }, t => { t.labels = ['skin']; }]) {
    const invalid = structuredClone(t); mutate(invalid); await assert.rejects(loaded(invalid), /UV|labels/);
  }
});

test('source snapshots and derived results cannot mutate the validated asset or later receipts', async () => {
  const pair = bound(), pending = loadTemplateSurface(pair.templateBytes, pair.surfaceBytes);
  pair.templateBytes.fill(32); pair.surfaceBytes.fill(32);
  const asset = await pending, before = makeReviewReceipt(asset);
  assert.throws(() => { asset.template.vertices[0][0] = 9; }, TypeError);
  assert.throws(() => { asset.surface.offsets[0][0] = 9; }, TypeError);
  const evaluated = evaluateSurface(asset); evaluated.positions.fill(9); evaluated.faces.fill(2); evaluated.colors.fill(0);
  before.settings.pose.foo = [1, 2, 3];
  assert.equal(makeReviewReceipt(asset).settings.pose.foo, undefined);
  near(evaluateSurface(asset).positions[0], 0);
  assert.deepEqual(evaluateSurface(asset).faces, new Uint32Array([0, 1, 2]));
  assert.throws(() => evaluateSurface({ ...asset }), /validated template/);
  const once = makeReviewReceipt(asset, { pose: {}, amount: 1, colorMode: 'offset' });
  const again = makeReviewReceipt(asset, { colorMode: 'offset', amount: 1 });
  assert.deepEqual(once, again);
});
