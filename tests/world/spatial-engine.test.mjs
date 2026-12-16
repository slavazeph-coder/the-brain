import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { runSpatialEngine, sampleSpatialEngineRequest, spatialEngineCapabilities, spatialEngineCanonical,
  spatialEngineHash, verifySpatialEngineReceipt, SpatialEngineError, SPATIAL_ENGINE_LIMITS } from '../../brainsnn-r3f-app/public/world/spatial-engine.mjs';
import { normalizeWorld, routeWorld, planWorld, usdScene } from '../../brainsnn-r3f-app/public/world/core.mjs';
import { proposeWorld } from '../../brainsnn-r3f-app/public/world/reconstruction-map.mjs';
import { room, toColmap, K } from './fixtures/synthetic-room.mjs';

const copy = value => structuredClone(value);
const sha = value => createHash('sha256').update(value).digest('hex');
function source(request) { request.acquisition.source.sha256 = spatialEngineHash(request.input); return request; }
function roomRequest() {
  const data = room();
  // The old proposal fixture only uses down/forward axes + centre, and its
  // unused right axis is reflected. Supply proper OpenCV rigid cameras here.
  for (const c of data.reconstruction.cameras) {
    c.world_to_camera[0] = c.world_to_camera[0].map(v => -v);
    for (const row of c.world_to_camera)
      row[3] = -row.slice(0, 3).reduce((total, value, i) => total + value * c.camera_center[i], 0);
  }
  const request = sampleSpatialEngineRequest();
  request.input = { kind: 'reconstruction', points: data.points, reconstruction: data.reconstruction };
  request.acquisition.coordinateFrame = 'colmap'; request.acquisition.units = 'arbitrary';
  request.acquisition.calibration = { basis: 'authored', description: 'Synthetic room cameras and points; no captured media.' };
  delete request.goal;
  return source(request);
}
const engineError = (fn, code) => assert.throws(fn, error => error instanceof SpatialEngineError && (!code || error.code === code));

test('headless engine executes the shared World route algorithm and exports real matching bytes', () => {
  const request = sampleSpatialEngineRequest(), before = copy(request);
  const result = runSpatialEngine(request), world = normalizeWorld(request.input.world);
  assert.equal(result.status, 'ready');
  assert.deepEqual(result.world, world);
  assert.deepEqual(result.route, routeWorld(world, request.robot, request.goal));
  assert.deepEqual(request, before, 'no input edits or implicit review');
  assert.deepEqual(result.artifacts.map(row => row.name), ['world.json', 'route.json', 'scene.usda', 'engine-proof.json']);
  const files = Object.fromEntries(result.artifacts.map(row => [row.name, row.content]));
  assert.deepEqual(JSON.parse(files['world.json']), world);
  assert.deepEqual(JSON.parse(files['route.json']), result.route);
  assert.equal(files['scene.usda'], usdScene(world));
  for (const artifact of result.artifacts) {
    assert.equal(sha(artifact.content), artifact.sha256);
    assert.equal(Buffer.byteLength(artifact.content), artifact.bytes);
  }
  assert.equal(verifySpatialEngineReceipt(result, { request }).valid, true);
});

test('coverage uses the same planner when no goal is supplied', () => {
  const request = sampleSpatialEngineRequest(); delete request.goal;
  const result = runSpatialEngine(request);
  assert.equal(result.status, 'ready');
  assert.deepEqual(result.route, planWorld(request.input.world, request.robot));
  assert.ok(result.route.route.length > 100);
});

test('receipt identity is deterministic across key order and changes with robot, goal or exports', () => {
  const a = sampleSpatialEngineRequest();
  const b = Object.fromEntries(Object.entries(a).reverse());
  b.acquisition = Object.fromEntries(Object.entries(a.acquisition).reverse());
  assert.deepEqual(runSpatialEngine(a), runSpatialEngine(b));
  const original = runSpatialEngine(a);
  for (const mutate of [r => { r.robot.speed = .4; }, r => { r.goal.z = 11; }, r => { r.exports = ['world']; }]) {
    const changed = copy(a); mutate(changed);
    const result = runSpatialEngine(changed);
    assert.equal(result.inputSha256, original.inputSha256, 'source unchanged');
    assert.notEqual(result.requestSha256, original.requestSha256, 'intent bound');
    assert.notEqual(result.receiptId, original.receiptId);
  }
});

test('an input JSON source must match exactly; declared external bytes remain unverified', () => {
  const request = sampleSpatialEngineRequest();
  request.input.world.objects[0].w += .1;
  engineError(() => runSpatialEngine(request));
  source(request);
  assert.equal(runSpatialEngine(request).qualification.inputJsonVerified, true);
  request.acquisition.source = { kind: 'external-capture', name: 'retained-walk.mp4', sha256: '1'.repeat(64) };
  const external = runSpatialEngine(request);
  assert.equal(external.qualification.inputJsonVerified, false);
  assert.equal(external.qualification.externalSourceBytesVerified, false);
  assert.equal(external.stages[0].sourceBinding, 'declared-external-capture');
  assert.equal(external.manifest.source.source.sha256, '1'.repeat(64));
});

test('unreviewed and generated geometry yields actionable blocked stages without a route or USD', () => {
  for (const field of ['scaleReviewed', 'mapReviewed', 'generated']) {
    const request = sampleSpatialEngineRequest();
    if (field === 'generated') {
      request.input.world.provenance = 'generated';
      request.acquisition.calibration.basis = 'model-estimated';
    } else request.input.world[field] = false;
    source(request);
    const result = runSpatialEngine(request);
    assert.equal(result.status, 'review_required');
    assert.equal(result.route, null);
    assert.ok(result.reason);
    assert.deepEqual(result.artifacts.map(a => a.name), ['world.json', 'engine-proof.json']);
    assert.deepEqual(result.manifest.omittedExports.map(a => a.type), ['route', 'usd']);
    assert.equal(result.stages.find(s => s.id === 'planning').status, 'blocked');
    assert.equal(result.qualification.delegatedReviewApplied, false);
    assert.equal(verifySpatialEngineReceipt(result).valid, true);
  }
});

test('source-bound camera reconstruction really proposes the same map and never self-approves', () => {
  const request = roomRequest();
  const direct = proposeWorld(request.input);
  const result = runSpatialEngine(request);
  assert.deepEqual(result.world, direct.world);
  assert.deepEqual(result.reconstruction, direct.report);
  assert.equal(result.status, 'review_required');
  assert.equal(result.world.scaleReviewed, false); assert.equal(result.world.mapReviewed, false);
  assert.ok(result.world.objects.some(o => o.kind === 'unknown'));
  assert.equal(result.route, null);
  assert.equal(verifySpatialEngineReceipt(result, { request }).valid, true);
});

test('a supplied measured pair changes proposed scale but does not grant review or physical accuracy', () => {
  const request = roomRequest();
  request.input.options = { measurement: { a: toColmap([2, 1, 6]), b: toColmap([2.9, 1, 6]), distance: .9 } };
  source(request);
  const result = runSpatialEngine(request);
  assert.ok(Math.abs(result.reconstruction.metresPerUnit - 1 / K) < 1e-9);
  assert.equal(result.reconstruction.scaleSource, 'measured-pair');
  assert.equal(result.reconstruction.scaleVerified, false);
  assert.equal(result.status, 'review_required');
  assert.equal(result.qualification.physicalAccuracyVerified, false);
});

test('proper Y-up camera-to-world matrices retain the same reconstructed geometry', () => {
  const colmap = roomRequest(), yUp = copy(colmap);
  yUp.acquisition.coordinateFrame = 'right-handed-y-up';
  yUp.input.reconstruction.cameras = colmap.input.reconstruction.cameras.map((c, view) => {
    const [right, down, forward] = c.world_to_camera.map(row => row.slice(0, 3));
    return { view, image: c.image, camera_to_world_y_up: [0, 1, 2].map(i =>
      [right[i], -down[i], -forward[i], c.camera_center[i]]).concat([[0, 0, 0, 1]]) };
  });
  source(yUp);
  const before = runSpatialEngine(colmap), after = runSpatialEngine(yUp);
  assert.deepEqual(after.world, before.world);
  assert.equal(after.status, 'review_required');
  assert.notEqual(after.inputSha256, before.inputSha256, 'equivalent geometry has different source coordinates');
});

test('unknown areas and no-go walls remain blocking after engine normalization', () => {
  for (const kind of ['unknown', 'no-go', 'obstacle']) {
    const request = sampleSpatialEngineRequest();
    request.input.world = { schema: 'brainsnn.world.v1', name: 'Split authored room', width: 6, depth: 4,
      provenance: 'authored', scaleReviewed: true, mapReviewed: true, start: { x: 1, z: 2 },
      objects: [{ id: 'wall', name: 'Dividing strip', x: 2.8, z: 0, w: .4, d: 4, h: 2, kind }] };
    request.goal = { x: 5, z: 2 }; source(request);
    const result = runSpatialEngine(request);
    assert.equal(result.status, 'route_blocked'); assert.equal(result.route, null);
    assert.match(result.reason, /No route/);
    assert.equal(result.world.objects[0].kind, kind);
    assert.equal(result.manifest.omittedExports.find(row => row.type === 'route').code, 'route_blocked');
    assert.equal(result.artifacts.some(a => a.name === 'scene.usda'), true, 'reviewed static geometry still exports');
  }
});

test('nonrectangular floor routes preserve the polygon and explain unavailable USD', () => {
  const request = sampleSpatialEngineRequest();
  request.input.world = { schema: 'brainsnn.world.v1', name: 'Authored L floor', width: 6, depth: 6,
    provenance: 'authored', scaleReviewed: true, mapReviewed: true, start: { x: 1, z: 1 }, objects: [],
    floor: [[0, 0], [6, 0], [6, 3], [3, 3], [3, 6], [0, 6]] };
  request.goal = { x: 1, z: 4.5 }; source(request);
  const result = runSpatialEngine(request);
  assert.equal(result.status, 'ready');
  assert.deepEqual(result.world.floor, request.input.world.floor);
  assert.equal(result.artifacts.some(row => row.name === 'scene.usda'), false);
  assert.match(result.manifest.omittedExports.find(row => row.type === 'usd').reason, /rectangular/);
  assert.equal(result.stages.at(-1).status, 'partial');
});

test('tampering any recorded output or file fails verification; a different request cannot adopt a receipt', () => {
  const request = sampleSpatialEngineRequest(), result = runSpatialEngine(request);
  for (const mutate of [r => { r.world.width++; }, r => { r.route.route[1].x++; },
    r => { r.artifacts[0].content += ' '; }, r => { r.manifest.artifacts[0].sha256 = 'a'.repeat(64); },
    r => { r.qualification.physicalValidated = true; }, r => { r.stages[0].inputSha256 = '0'.repeat(64); }]) {
    const altered = copy(result); mutate(altered);
    engineError(() => verifySpatialEngineReceipt(altered));
  }
  const another = copy(request); another.robot.width += .1;
  engineError(() => verifySpatialEngineReceipt(result, { request: another }));
  assert.equal(verifySpatialEngineReceipt(result).authenticatesAuthor, false);
});

test('invalid schemas, surprising values, unknown fields and unsupported units fail closed', () => {
  const cases = [
    r => { r.schema = 'future'; }, r => { r.operation = 'dispatch'; }, r => { r.extra = true; },
    r => { r.robot.width = true; }, r => { r.robot.margin = -1; }, r => { r.goal.x = Infinity; },
    r => { r.acquisition.source.sha256 = r.acquisition.source.sha256.toUpperCase(); },
    r => { r.acquisition.source.name = 'bad\nsource'; }, r => { r.acquisition.calibration.description = 'x'.repeat(501); },
    r => { r.acquisition.calibration.basis = 'automatically-verified'; }, r => { r.acquisition.units = 'mm'; },
    r => { r.exports = ['route', 'route']; }, r => { r.exports = ['robot-command']; },
    r => { r.input.world.objects = 'obstacle'; source(r); },
    r => { r.input.world.provenance = 'unknown'; source(r); },
    r => { r.input.world.scaleReviewed = 'true'; source(r); },
    r => { r.input.world.objects[0].kind = 'walk-through'; source(r); },
  ];
  for (const mutate of cases) { const request = sampleSpatialEngineRequest(); mutate(request); engineError(() => runSpatialEngine(request)); }
});

test('canonical UTF-8 source bytes match independent SHA-256 and refuse ambiguous JSON', () => {
  const value = { z: 'Café 🧠', a: [0, true, null] };
  assert.equal(spatialEngineCanonical(value), '{"a":[0,true,null],"z":"Café 🧠"}');
  assert.equal(spatialEngineHash(value), sha(spatialEngineCanonical(value)));
  for (const bad of [NaN, Infinity, undefined, '\ud800', '\udfff', new Date(), Array(1), { x: undefined }]) engineError(() => spatialEngineHash(bad));
  const cyclic = {}; cyclic.self = cyclic; engineError(() => spatialEngineHash(cyclic));
  const accessor = {}; Object.defineProperty(accessor, 'x', { enumerable: true, get() { assert.fail('must not invoke getter'); } });
  engineError(() => spatialEngineHash(accessor));
  const array = [1]; Object.defineProperty(array, '0', { enumerable: true, get() { assert.fail('must not invoke array getter'); } });
  engineError(() => spatialEngineHash(array));
});

test('reconstruction rejects reflection, centre mismatch, duplicate poses and excessive point counts', () => {
  const cases = [
    r => { r.input.reconstruction.cameras[0].world_to_camera[0][0] += .2; },
    r => { r.input.reconstruction.cameras[0].camera_center[0] += .2; },
    r => { r.input.reconstruction.cameras[1].image = r.input.reconstruction.cameras[0].image; },
    r => { r.input.points[0].push(1); },
    r => { r.input.points = Array.from({ length: SPATIAL_ENGINE_LIMITS.points + 1 }, () => [0, 0, 0]); },
    r => { r.input.reconstruction.cameras = Array.from({ length: 65 }, () => r.input.reconstruction.cameras[0]); },
    r => { r.acquisition.units = 'm'; },
    r => { r.input.reconstruction.units = 'm'; },
    r => { r.input.reconstruction.coordinate_frame = 'right-handed-y-up'; },
    r => { r.input.reconstruction.cameras[0].view = true; },
  ];
  for (const mutate of cases) { const request = roomRequest(); mutate(request); source(request); engineError(() => runSpatialEngine(request)); }
});

test('request byte and structural budgets are enforced before algorithms run', () => {
  const request = sampleSpatialEngineRequest(); request.acquisition.calibration.description = 'x'.repeat(SPATIAL_ENGINE_LIMITS.requestBytes);
  engineError(() => runSpatialEngine(request), 'budget_exceeded');
  let nested = 0; for (let i = 0; i < 26; i++) nested = [nested];
  engineError(() => spatialEngineHash(nested), 'budget_exceeded');
});

test('engine reports native calibrated adapters separately and keeps physical claims false', () => {
  const capabilities = spatialEngineCapabilities();
  assert.deepEqual(capabilities.operations[0].runtime, ['node', 'browser-worker']);
  assert.ok(capabilities.nativeAdapters.some(a => a.id === 'calibrated-rgbd-reprojection' && a.execution === 'local-python' && a.availability === 'requires-local-install'));
  const receipt = runSpatialEngine(sampleSpatialEngineRequest());
  for (const key of ['physicalValidated', 'hardwareCommands', 'learnedModelExecuted']) {
    assert.equal(capabilities.qualification[key], false); assert.equal(receipt.qualification[key], false);
  }
  assert.equal(receipt.qualification.reviewFlagsSupplied, true, 'the authored map carried its review declarations');
  assert.equal(receipt.qualification.physicalAccuracyVerified, false);
  assert.equal(receipt.manifest.integrity.authenticatesAuthor, false);
});
