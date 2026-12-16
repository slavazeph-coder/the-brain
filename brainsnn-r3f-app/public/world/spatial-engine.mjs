/**
 * BrainSNN's bounded spatial engine, shared by Node, browser workers and HTTP.
 * The same World algorithms remain authoritative. This module binds their
 * inputs, stages and exported bytes; it does not confer physical authority.
 */
import { normalizeWorld, planningGate, planWorld, routeWorld, usdScene, sampleWorld,
  RouteUnavailableError, ROBOTS, LIMITS } from './core.mjs';
import { proposeWorld } from './reconstruction-map.mjs';
import { sha256 } from './projects-sha256.mjs';

export const SPATIAL_ENGINE_VERSION = '1.0.0';
export const SPATIAL_ENGINE_REQUEST_SCHEMA = 'brainsnn.spatial-engine.request.v1';
export const SPATIAL_ENGINE_RECEIPT_SCHEMA = 'brainsnn.spatial-engine.receipt.v1';
export const SPATIAL_ENGINE_LIMITS = Object.freeze({
  requestBytes: 1024 * 1024, responseBytes: 4 * 1024 * 1024,
  points: 10000, cameras: 64, objects: LIMITS.objects, cells: LIMITS.cells,
  floorCorners: 128, jsonDepth: 24, jsonValues: 200000,
});
const ENGINE = Object.freeze({ id: 'brainsnn-spatial-engine', version: SPATIAL_ENGINE_VERSION });
const EXPORTS = Object.freeze(['world', 'route', 'usd', 'proof']);
const SHA = /^[a-f0-9]{64}$/;
const enc = new TextEncoder();

export class SpatialEngineError extends Error {
  constructor(code, message, status = 400) { super(message); this.name = 'SpatialEngineError'; this.code = code; this.status = status; }
}
const fail = (message, code = 'invalid_request', status = 400) => { throw new SpatialEngineError(code, message, status); };
const assert = (condition, message) => { if (!condition) fail(message); };
const plain = value => value !== null && typeof value === 'object' && !Array.isArray(value)
  && [Object.prototype, null].includes(Object.getPrototypeOf(value));
function object(value, name, keys, required = []) {
  assert(plain(value), `${name} must be a plain JSON object.`);
  for (const key of Object.keys(value)) assert(keys.includes(key), `${name}.${key} is not supported.`);
  for (const key of required) assert(Object.hasOwn(value, key), `${name}.${key} is required.`);
}
function finite(value, min, max, name) {
  assert(typeof value === 'number' && Number.isFinite(value) && value >= min && value <= max,
    `${name} must be a finite number between ${min} and ${max}.`);
  return value;
}
function textValue(value, name, max = 240) {
  assert(typeof value === 'string' && value.trim().length > 0 && value === value.trim() && value.length <= max && !/[\u0000-\u001f\u007f]/u.test(value),
    `${name} must be nonempty text of at most ${max} characters without outer whitespace.`);
  return value;
}

// Canonical JSON refuses coercion, sparse arrays, accessors and nonfinite values.
// Lone surrogates must not collapse to replacement bytes in the UTF-8 digest.
function canonical(value, maximum = SPATIAL_ENGINE_LIMITS.responseBytes) {
  let count = 0, approximate = 0;
  const seen = new Set();
  const charge = size => { approximate += size; if (approximate > maximum) fail('JSON exceeds the engine byte budget.', 'budget_exceeded', 413); };
  function string(value) {
    assert(!/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/u.test(value), 'JSON strings must contain well-formed Unicode.');
    const result = JSON.stringify(value); charge(enc.encode(result).length); return result;
  }
  function visit(value, depth) {
    if (++count > SPATIAL_ENGINE_LIMITS.jsonValues || depth > SPATIAL_ENGINE_LIMITS.jsonDepth)
      fail('JSON exceeds the engine structure budget.', 'budget_exceeded', 413);
    if (value === null) { charge(4); return 'null'; }
    if (typeof value === 'string') return string(value);
    if (typeof value === 'boolean') { charge(value ? 4 : 5); return value ? 'true' : 'false'; }
    if (typeof value === 'number') {
      assert(Number.isFinite(value), 'JSON numbers must be finite.');
      const result = JSON.stringify(value); charge(result.length); return result;
    }
    assert(typeof value === 'object' && (Array.isArray(value) || plain(value)), 'Use plain JSON values.');
    assert(!seen.has(value), 'JSON must not contain a cycle.'); seen.add(value);
    let result;
    if (Array.isArray(value)) {
      assert(Object.keys(value).length === value.length, 'Arrays must be dense and have no named properties.');
      charge(value.length + 2);
      result = '[' + Array.from({ length: value.length }, (_, index) => {
        const item = Object.getOwnPropertyDescriptor(value, String(index));
        assert(item && Object.hasOwn(item, 'value'), 'JSON must not contain accessors.');
        return visit(item.value, depth + 1);
      }).join(',') + ']';
    } else {
      const keys = Object.keys(value).sort(); charge(keys.length * 2 + 2);
      assert(Object.getOwnPropertySymbols(value).length === 0, 'JSON must not contain symbol keys.');
      result = '{' + keys.map(key => {
        assert(!['__proto__', 'prototype', 'constructor'].includes(key), 'Unsafe JSON property.');
        const item = Object.getOwnPropertyDescriptor(value, key);
        assert(item && Object.hasOwn(item, 'value'), 'JSON must not contain accessors.');
        return string(key) + ':' + visit(item.value, depth + 1);
      }).join(',') + '}';
    }
    seen.delete(value); return result;
  }
  const result = visit(value, 0);
  if (enc.encode(result).length > maximum) fail('JSON exceeds the engine byte budget.', 'budget_exceeded', 413);
  return result;
}
const digest = bytes => Array.from(sha256(bytes), n => n.toString(16).padStart(2, '0')).join('');
export function spatialEngineCanonical(value) { return canonical(value); }
export function spatialEngineHash(value) { return digest(enc.encode(canonical(value))); }
const clone = value => JSON.parse(canonical(value));
const jsonContent = value => canonical(value) + '\n';

function checkVector(value, name, length = 3, bound = 10000) {
  assert(Array.isArray(value) && value.length === length, `${name} requires ${length} coordinates.`);
  value.forEach((n, index) => finite(n, -bound, bound, `${name}[${index}]`));
}
function rotation(rows, name) {
  const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++)
    assert(Math.abs(dot(rows[i], rows[j]) - (i === j ? 1 : 0)) < 1e-4, `${name} requires a rigid rotation.`);
  const [a, b, c] = rows;
  const determinant = a[0] * (b[1] * c[2] - b[2] * c[1]) - a[1] * (b[0] * c[2] - b[2] * c[0]) + a[2] * (b[0] * c[1] - b[1] * c[0]);
  assert(Math.abs(determinant - 1) < 1e-4, `${name} must preserve handedness.`);
}
function checkReconstruction(input, acquisition) {
  assert(acquisition.units === 'arbitrary', 'Reconstruction proposals use arbitrary-unit camera/cloud coordinates. Use the calibrated native RGB-D adapter for metric camera depth.');
  assert(Array.isArray(input.points) && input.points.length >= 30 && input.points.length <= SPATIAL_ENGINE_LIMITS.points,
    `Reconstruction needs 30–${SPATIAL_ENGINE_LIMITS.points} points.`);
  input.points.forEach((point, i) => checkVector(point, `points[${i}]`));
  const r = input.reconstruction;
  assert(plain(r) && r.schema === 'brainsnn.reconstruction.v1', 'Use a BrainSNN reconstruction v1 record.');
  if (r.units !== undefined) assert(r.units === acquisition.units, 'Reconstruction and acquisition units must agree.');
  if (r.coordinate_frame !== undefined) assert(r.coordinate_frame === acquisition.coordinateFrame, 'Reconstruction and acquisition coordinate frames must agree.');
  assert(Array.isArray(r.cameras) && r.cameras.length >= 3 && r.cameras.length <= SPATIAL_ENGINE_LIMITS.cameras,
    `Reconstruction needs 3–${SPATIAL_ENGINE_LIMITS.cameras} camera poses.`);
  const names = new Set();
  r.cameras.forEach((camera, index) => {
    assert(plain(camera), 'Each camera must be an object.');
    if (camera.view !== undefined) assert(Number.isSafeInteger(camera.view) && camera.view >= 0 && camera.view <= 1000000, 'Camera view index must be a bounded nonnegative integer.');
    const name = camera.image ?? `view_${String(camera.view ?? index).padStart(4, '0')}`;
    textValue(name, 'Camera name', 160); assert(!names.has(name), 'Camera names must be unique.'); names.add(name);
    if (acquisition.coordinateFrame === 'right-handed-y-up') {
      const pose = camera.camera_to_world_y_up;
      assert(Array.isArray(pose) && pose.length === 4, 'Y-up cameras need a 4×4 camera_to_world_y_up matrix.');
      pose.forEach((row, i) => checkVector(row, `camera pose row ${i}`, 4));
      assert(pose[3].every((v, i) => v === (i === 3 ? 1 : 0)), 'Camera pose must have a homogeneous last row.');
      rotation(pose.slice(0, 3).map(row => row.slice(0, 3)), 'Camera pose');
      assert(camera.world_to_camera === undefined, 'Use one camera convention per acquisition.');
    } else {
      const pose = camera.world_to_camera;
      assert(Array.isArray(pose) && [3, 4].includes(pose.length), 'COLMAP cameras need a 3×4 or 4×4 world_to_camera matrix.');
      pose.forEach((row, i) => checkVector(row, `camera pose row ${i}`, 4));
      if (pose.length === 4) assert(pose[3].every((v, i) => v === (i === 3 ? 1 : 0)), 'Camera pose must have a homogeneous last row.');
      rotation(pose.slice(0, 3).map(row => row.slice(0, 3)), 'Camera pose');
      checkVector(camera.camera_center, 'Camera centre');
      pose.slice(0, 3).forEach(row => assert(Math.abs(row[0] * camera.camera_center[0] + row[1] * camera.camera_center[1] + row[2] * camera.camera_center[2] + row[3]) < 1e-4,
        'Camera centre must match its world-to-camera transform.'));
      assert(camera.camera_to_world_y_up === undefined, 'Use one camera convention per acquisition.');
    }
  });
  if (input.options !== undefined) {
    object(input.options, 'input.options', ['name', 'cameraHeight', 'robotHeight', 'measurement', 'useEstimate']);
    if (input.options.name !== undefined) textValue(input.options.name, 'Proposed map name', 160);
    if (input.options.cameraHeight !== undefined) finite(input.options.cameraHeight, .3, 2.5, 'Camera height');
    if (input.options.robotHeight !== undefined) finite(input.options.robotHeight, .2, 3, 'Robot height');
    if (input.options.useEstimate !== undefined) assert(typeof input.options.useEstimate === 'boolean', 'useEstimate must be a boolean.');
    if (input.options.measurement !== undefined) {
      object(input.options.measurement, 'measurement', ['a', 'b', 'distance'], ['a', 'b', 'distance']);
      checkVector(input.options.measurement.a, 'Measurement point A'); checkVector(input.options.measurement.b, 'Measurement point B');
      finite(input.options.measurement.distance, .05, 200, 'Measured distance');
    }
  }
}

function validateRequest(value) {
  // Snapshot before invoking algorithms: neither input mutation nor getters can
  // change the operation after hashing. The HTTP wrapper applies this same cap.
  const request = JSON.parse(canonical(value, SPATIAL_ENGINE_LIMITS.requestBytes));
  object(request, 'request', ['schema', 'operation', 'input', 'acquisition', 'robot', 'goal', 'exports'],
    ['schema', 'operation', 'input', 'acquisition', 'robot']);
  assert(request.schema === SPATIAL_ENGINE_REQUEST_SCHEMA, 'Use a spatial-engine request v1.');
  assert(request.operation === 'reconstruct-plan-export', 'Use the reconstruct-plan-export operation.');
  const { input, acquisition, robot } = request;
  assert(plain(input) && ['world', 'reconstruction'].includes(input.kind), 'Input kind must be world or reconstruction.');
  object(input, 'input', input.kind === 'world' ? ['kind', 'world'] : ['kind', 'points', 'reconstruction', 'options'],
    input.kind === 'world' ? ['kind', 'world'] : ['kind', 'points', 'reconstruction']);
  object(acquisition, 'acquisition', ['source', 'coordinateFrame', 'units', 'calibration'], ['source', 'coordinateFrame', 'units', 'calibration']);
  object(acquisition.source, 'acquisition.source', ['name', 'kind', 'sha256'], ['name', 'kind', 'sha256']);
  textValue(acquisition.source.name, 'Source name');
  assert(['input-json', 'external-capture'].includes(acquisition.source.kind), 'Source kind must be input-json or external-capture.');
  assert(typeof acquisition.source.sha256 === 'string' && SHA.test(acquisition.source.sha256), 'Source needs a lowercase SHA-256.');
  assert(['right-handed-y-up', 'colmap'].includes(acquisition.coordinateFrame), 'Declare the supported coordinate frame.');
  assert(['m', 'arbitrary'].includes(acquisition.units), 'Declare metres or arbitrary reconstruction units.');
  object(acquisition.calibration, 'calibration', ['basis', 'description'], ['basis', 'description']);
  assert(['authored', 'sensor-reported', 'operator-supplied', 'model-estimated', 'unknown'].includes(acquisition.calibration.basis), 'Declare the calibration basis.');
  textValue(acquisition.calibration.description, 'Calibration description', 500);
  if (acquisition.source.kind === 'input-json') assert(spatialEngineHash(input) === acquisition.source.sha256, 'Input JSON does not match its source SHA-256.');
  object(robot, 'robot', ['name', 'width', 'depth', 'speed', 'margin'], ['width', 'depth', 'speed']);
  if (robot.name !== undefined) textValue(robot.name, 'Robot name', 160);
  finite(robot.width, .1, 5, 'Robot width'); finite(robot.depth, .1, 5, 'Robot depth');
  finite(robot.speed, .01, 3, 'Robot speed'); if (robot.margin !== undefined) finite(robot.margin, 0, 2, 'Robot margin');
  if (request.goal !== undefined) { object(request.goal, 'goal', ['x', 'z'], ['x', 'z']); finite(request.goal.x, 0, 80, 'Goal x'); finite(request.goal.z, 0, 80, 'Goal z'); }
  if (request.exports !== undefined) {
    assert(Array.isArray(request.exports) && request.exports.length >= 1 && request.exports.length <= EXPORTS.length
      && request.exports.every(name => EXPORTS.includes(name)) && new Set(request.exports).size === request.exports.length,
    'Choose unique supported exports: world, route, usd, proof.');
  }
  if (input.kind === 'world') {
    assert(acquisition.units === 'm' && acquisition.coordinateFrame === 'right-handed-y-up', 'World inputs use metres in a right-handed Y-up frame.');
    assert(plain(input.world), 'World input must be an object.');
    assert(['authored', 'observed', 'generated'].includes(input.world.provenance), 'World provenance must be explicit.');
    for (const key of ['scaleReviewed', 'mapReviewed']) assert(typeof input.world[key] === 'boolean', `World ${key} must be explicit.`);
    assert(Array.isArray(input.world.objects) && input.world.objects.length <= SPATIAL_ENGINE_LIMITS.objects, 'World needs at most 128 objects.');
    input.world.objects.forEach(row => {
      assert(plain(row), 'World objects must be plain objects.');
      if (row.kind !== undefined) assert(['obstacle', 'unknown', 'no-go'].includes(row.kind), 'Unknown object kinds are not accepted.');
    });
    if (acquisition.calibration.basis === 'authored') assert(input.world.provenance === 'authored', 'Authored calibration must retain authored world provenance.');
  } else checkReconstruction(input, acquisition);
  return request;
}

export function spatialEngineCapabilities() {
  return clone({ schema: 'brainsnn.spatial-engine.capabilities.v1', engine: ENGINE,
    operations: [{ id: 'reconstruct-plan-export', inputKinds: ['world', 'reconstruction'],
      runtime: ['node', 'browser-worker'], exports: EXPORTS,
      description: 'Compose the existing reconstruction map proposal, conservative route planner and source-bound exports.' }],
    limits: SPATIAL_ENGINE_LIMITS,
    nativeAdapters: [{ id: 'calibrated-rgbd-reprojection', execution: 'local-python', availability: 'requires-local-install',
      entryPoint: 'python -m robotics.world_worker.depth_reprojection',
      inputSchemas: ['brainsnn.depth-sequence.v1', 'brainsnn.rgbd-reference.v1', 'brainsnn.depth-poses.v1'],
      description: 'Existing source-bound bidirectional depth reprojection with calibrated pinhole poses. Requires NumPy and local files; not executed by this JavaScript operation.' },
    { id: 'registered-rgbd-fusion', execution: 'local-python', availability: 'requires-local-install',
      entryPoint: 'python scripts/world-mesh-fusion/fuse_rgbd.py',
      description: 'Existing bounded TSDF fusion of registered RGB-D views; requires Open3D and source-bound local files.' }],
    qualification: { physicalValidated: false, hardwareCommands: false, learnedModelExecuted: false,
      claim: 'Map and route preparation. Reviewed input flags are caller declarations, not physical verification.' } });
}

export function sampleSpatialEngineRequest() {
  const input = { kind: 'world', world: sampleWorld() };
  return { schema: SPATIAL_ENGINE_REQUEST_SCHEMA, operation: 'reconstruct-plan-export', input,
    acquisition: { source: { name: 'BrainSNN authored training floor', kind: 'input-json', sha256: spatialEngineHash(input) },
      coordinateFrame: 'right-handed-y-up', units: 'm', calibration: { basis: 'authored', description: 'Authored example coordinates; no captured site or measured dimensions.' } },
    robot: { ...ROBOTS.cleaner, margin: .1 }, goal: { x: 16, z: 11.5 }, exports: [...EXPORTS] };
}

/** Run in a dedicated worker when called by a UI or shared HTTP service. */
export function runSpatialEngine(value) {
  const request = validateRequest(value), inputSha256 = spatialEngineHash(request.input), requestSha256 = spatialEngineHash(request);
  const stages = [{ id: 'acquisition', status: 'completed', inputSha256, outputSha256: spatialEngineHash(request.acquisition),
    sourceBinding: request.acquisition.source.kind === 'input-json' ? 'verified-input-json' : 'declared-external-capture' }];
  let world, reconstruction = null;
  try {
    if (request.input.kind === 'world') world = normalizeWorld(request.input.world);
    else {
      const proposal = proposeWorld({ points: request.input.points, reconstruction: request.input.reconstruction, ...request.input.options });
      world = proposal.world; reconstruction = proposal.report;
      // The proposal routine keeps these false; fail if future refactoring
      // silently promotes an inferred map into a reviewed one.
      assert(!world.scaleReviewed && !world.mapReviewed, 'Reconstruction proposals cannot self-approve.');
    }
  } catch (error) {
    if (error instanceof SpatialEngineError) throw error;
    fail(error.message, 'invalid_geometry');
  }
  stages.push({ id: 'geometry', status: 'completed', inputSha256, outputSha256: spatialEngineHash({ world, reconstruction }),
    algorithm: request.input.kind === 'world' ? 'world-v1-normalization' : 'reconstruction-map-proposal-v1' });
  let route = null, status = 'ready', gate = planningGate(world);
  if (request.goal && (request.goal.x > world.width || request.goal.z > world.depth)) fail('Goal lies outside this world.', 'invalid_geometry');
  if (gate) status = 'review_required';
  else {
    try { route = request.goal ? routeWorld(world, request.robot, request.goal) : planWorld(world, request.robot); }
    catch (error) {
      if (!(error instanceof RouteUnavailableError)) fail(error.message, 'invalid_geometry');
      status = 'route_blocked'; gate = error.message;
    }
  }
  stages.push({ id: 'planning', status: route ? 'completed' : 'blocked', inputSha256: spatialEngineHash({ world, robot: request.robot, goal: request.goal ?? null }),
    outputSha256: route ? spatialEngineHash(route) : null, reason: gate, algorithm: route?.algorithm ?? null });
  const qualification = {
    inputJsonVerified: request.acquisition.source.kind === 'input-json', externalSourceBytesVerified: false,
    calibrationBasis: request.acquisition.calibration.basis,
    reviewFlagsSupplied: request.input.kind === 'world' && world.scaleReviewed && world.mapReviewed,
    physicalAccuracyVerified: false, physicalValidated: false, hardwareCommands: false,
    learnedModelExecuted: false, delegatedReviewApplied: false,
    claim: 'Geometry and route preparation only. Input declarations and agreement do not verify physical scale or authorize robot motion.',
  };
  const resultSha256 = spatialEngineHash({ world, route, reconstruction });
  const artifacts = [], omittedExports = [];
  function add(name, mediaType, content) {
    const bytes = enc.encode(content);
    artifacts.push({ name, mediaType, bytes: bytes.length, sha256: digest(bytes), content });
  }
  for (const type of request.exports ?? EXPORTS) {
    if (type === 'world') add('world.json', 'application/json', jsonContent(world));
    if (type === 'route') {
      if (route) add('route.json', 'application/json', jsonContent(route));
      else omittedExports.push({ type, reason: gate, code: status });
    }
    if (type === 'usd') {
      if (planningGate(world)) omittedExports.push({ type, reason: planningGate(world), code: 'review_required' });
      else {
        try { add('scene.usda', 'text/plain', usdScene(world)); }
        catch (error) { omittedExports.push({ type, reason: error.message, code: 'unsupported_geometry' }); }
      }
    }
    if (type === 'proof') add('engine-proof.json', 'application/json', jsonContent({ schema: 'brainsnn.spatial-engine.proof.v1',
      engine: ENGINE, inputSha256, requestSha256, resultSha256, source: request.acquisition, status, reason: gate,
      worldSha256: spatialEngineHash(world), routeSha256: route ? spatialEngineHash(route) : null, stages, qualification,
      integrity: { algorithm: 'SHA-256', authenticatesAuthor: false } }));
  }
  const manifest = { schema: 'brainsnn.spatial-engine.manifest.v1', engine: ENGINE, inputSha256, requestSha256, resultSha256,
    source: request.acquisition, status, artifacts: artifacts.map(({ content, ...row }) => row), omittedExports,
    qualification, integrity: { algorithm: 'SHA-256', authenticatesAuthor: false } };
  const manifestSha256 = spatialEngineHash(manifest);
  stages.push({ id: 'exports', status: omittedExports.length ? 'partial' : 'completed', inputSha256: resultSha256,
    outputSha256: manifestSha256, artifacts: artifacts.length, omittedExports: omittedExports.length });
  const receipt = { schema: SPATIAL_ENGINE_RECEIPT_SCHEMA, engine: { ...ENGINE }, inputSha256, requestSha256, resultSha256,
    status, reason: gate, world, route, reconstruction, stages, artifacts, manifest, manifestSha256, qualification };
  const receiptSha256 = spatialEngineHash(receipt);
  const result = { ...receipt, receiptSha256, receiptId: `spatial_${receiptSha256.slice(0, 32)}` };
  canonical(result, SPATIAL_ENGINE_LIMITS.responseBytes);
  return result;
}

/** Content integrity only. Rehashing can never authenticate an author or a physical trial. */
export function verifySpatialEngineReceipt(value, { request } = {}) {
  const receipt = JSON.parse(canonical(value));
  assert(plain(receipt), 'Receipt must be a JSON object.');
  assert(receipt.schema === SPATIAL_ENGINE_RECEIPT_SCHEMA && receipt.engine?.id === ENGINE.id
    && receipt.engine?.version === ENGINE.version, 'Receipt engine or schema does not match.');
  const { receiptSha256, receiptId, ...body } = receipt;
  assert(SHA.test(String(receiptSha256)) && spatialEngineHash(body) === receiptSha256, 'Receipt digest does not match.');
  assert(receiptId === `spatial_${receiptSha256.slice(0, 32)}`, 'Receipt identifier does not match.');
  assert(plain(receipt.manifest) && Array.isArray(receipt.manifest.artifacts), 'Receipt needs an artifact manifest.');
  assert(plain(receipt.qualification), 'Receipt needs qualification details.');
  for (const key of ['externalSourceBytesVerified', 'physicalAccuracyVerified', 'physicalValidated', 'hardwareCommands', 'learnedModelExecuted', 'delegatedReviewApplied'])
    assert(receipt.qualification[key] === false, 'This engine does not establish physical, model or delegated-review authority.');
  assert(spatialEngineHash(receipt.qualification) === spatialEngineHash(receipt.manifest.qualification), 'Manifest qualification does not match.');
  assert(spatialEngineHash(receipt.manifest) === receipt.manifestSha256, 'Manifest digest does not match.');
  assert(spatialEngineHash({ world: receipt.world, route: receipt.route, reconstruction: receipt.reconstruction }) === receipt.resultSha256, 'Result digest does not match.');
  assert(Array.isArray(receipt.artifacts) && receipt.artifacts.length === receipt.manifest.artifacts.length, 'Artifact manifest does not match.');
  for (let i = 0; i < receipt.artifacts.length; i++) {
    const { content, ...row } = receipt.artifacts[i];
    assert(typeof content === 'string' && spatialEngineHash(row) === spatialEngineHash(receipt.manifest.artifacts[i]), 'Artifact identity does not match.');
    const bytes = enc.encode(content);
    assert(bytes.length === row.bytes && digest(bytes) === row.sha256, 'Artifact bytes do not match.');
  }
  for (const key of ['inputSha256', 'requestSha256', 'resultSha256', 'status']) assert(receipt.manifest[key] === receipt[key], 'Manifest is bound to another operation.');
  if (request !== undefined) {
    const checked = validateRequest(request);
    assert(spatialEngineHash(checked) === receipt.requestSha256 && spatialEngineHash(checked.input) === receipt.inputSha256, 'Receipt is bound to a different request.');
  }
  return { valid: true, receiptId, inputSha256: receipt.inputSha256, manifestSha256: receipt.manifestSha256,
    authenticatesAuthor: false, physicalValidated: false };
}
