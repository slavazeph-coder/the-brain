/** Site binding parity with robotics/embodied/site_frames.py. No pose inference. */
export const BINDING_SCHEMA = 'brainsnn.site-binding.v1';
export const OBSERVATION_SCHEMA = 'brainsnn.site-observation.v1';
const MAX_POINTS = 4096, MAX_EXTRINSICS = 16, MAX_AGE_NS = 10000000000n;
const MAX_STAMP = (1n << 64n) - 1n;
const ID = /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,159}$/;
const FRAME = /^[A-Za-z][A-Za-z0-9_/-]{0,79}$/;
const STAMP = /^(?:0|[1-9][0-9]{0,19})$/;
const object = x => x !== null && typeof x === 'object' && !Array.isArray(x);
const ensure = (ok, message) => { if (!ok) throw Error(message); };
const full = (pattern, value) => typeof value === 'string' && pattern.exec(value)?.[0] === value;
const identity = () => Array.from({length: 4}, (_, i) => Array.from({length: 4}, (_, j) => Number(i === j)));

function fields(value, keys, label) {
  ensure(object(value) && Object.keys(value).length === keys.length && keys.every(k => Object.hasOwn(value, k)),
    `${label} requires exactly: ${[...keys].sort().join(', ')}`);
  return value;
}
function id(value, label) { ensure(full(ID, value), `Invalid ${label}`); return value; }
function frame(value) {
  ensure(full(FRAME, value) && !value.includes('..') && !value.includes('//'), 'Invalid ROS frame');
  return value;
}
function stamp(value, label) {
  let result;
  if (typeof value === 'number' && Number.isSafeInteger(value)) result = BigInt(value);
  else if (full(STAMP, value)) result = BigInt(value);
  else throw Error(`${label} must be a safe integer or canonical decimal string`);
  ensure(result >= 0n && result <= MAX_STAMP, `${label} is outside the unsigned 64-bit clock range`);
  return result;
}
function vector(value, count, label) {
  ensure(Array.isArray(value) && value.length === count, `Invalid ${label}`);
  return Array.from(value, x => { ensure(typeof x === 'number' && Number.isFinite(x) && Math.abs(x) <= 1e6, `${label} must be finite and in range`); return x; });
}
function rigid(value) {
  ensure(Array.isArray(value) && value.length === 4, 'Expected a 4x4 rigid transform');
  const rows = value.map(row => vector(row, 4, 'transform'));
  ensure(rows[3].every((x, j) => x === Number(j === 3)), 'Invalid homogeneous transform row');
  for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) {
    let dot = 0;
    for (let k = 0; k < 3; k++) dot += rows[k][i] * rows[k][j];
    ensure(Math.abs(dot - Number(i === j)) <= 1e-6, 'Transform must preserve measured metres; no scale or shear');
  }
  const [a, b, c] = rows;
  const det = a[0] * (b[1] * c[2] - b[2] * c[1]) - a[1] * (b[0] * c[2] - b[2] * c[0]) + a[2] * (b[0] * c[1] - b[1] * c[0]);
  ensure(Math.abs(det - 1) <= 1e-6, 'Transform must be a proper rotation, not a reflection');
  return rows;
}
const compose = (a, b) => a.map((row, i) => b[0].map((_, j) => row.reduce((sum, x, k) => sum + x * b[k][j], 0)));
const transform = (matrix, point) => matrix.slice(0, 3).map(row => point.reduce((sum, x, j) => sum + row[j] * x, 0) + row[3]);
function inverse(matrix) {
  const result = matrix.slice(0, 3).map((_, i) => matrix.slice(0, 3).map(row => row[i]).concat(0));
  for (let i = 0; i < 3; i++) result[i][3] = -result[i].slice(0, 3).reduce((sum, x, j) => sum + x * matrix[j][3], 0);
  return result.concat([[0, 0, 0, 1]]);
}
function equivalent(a, b) {
  if (typeof a === 'number' && typeof b === 'number') return Number.isFinite(a) && Number.isFinite(b) && Math.abs(a - b) <= Math.max(1e-8, 1e-8 * Math.max(Math.abs(a), Math.abs(b)));
  if (Array.isArray(a) && Array.isArray(b)) return a.length === b.length && a.every((x, i) => equivalent(x, b[i]));
  if (object(a) && object(b)) return Object.keys(a).length === Object.keys(b).length && Object.keys(a).every(k => Object.hasOwn(b, k) && equivalent(a[k], b[k]));
  return a === b;
}
function scale(value) {
  fields(value, ['units', 'basis', 'referenceId'], 'Metric scale');
  ensure(value.units === 'm' && ['measured', 'calibrated', 'inferred', 'unknown'].includes(value.basis), 'Declare metre units and measured/calibrated/inferred/unknown scale');
  if (value.referenceId !== null) id(value.referenceId, 'scale reference');
  ensure(!['measured', 'calibrated'].includes(value.basis) || value.referenceId !== null, 'Measured/calibrated scale requires a retained reference ID');
  return {...value};
}
export function validateSite(value) {
  fields(value, ['siteId', 'mapId', 'revision', 'frameId', 'scale'], 'Site');
  return {siteId: id(value.siteId, 'site ID'), mapId: id(value.mapId, 'map ID'), revision: id(value.revision, 'map revision'), frameId: frame(value.frameId), scale: scale(value.scale)};
}
export function validateSiteBinding(value) {
  fields(value, ['schema', 'site', 'pose', 'extrinsics', 'maxAgeNs'], 'Site binding');
  ensure(value.schema === BINDING_SCHEMA, 'Unknown site binding schema');
  const site = validateSite(value.site);
  const p = fields(value.pose, ['mapId', 'revision', 'frameId', 'clockId', 'timestampNs', 'status', 'siteFromFrame', 'scale', 'source'], 'Pose');
  ensure(['localized', 'lost', 'unlocalized'].includes(p.status), 'Pose status must be localized, lost or unlocalized');
  const source = fields(p.source, ['method', 'referenceId'], 'Pose source');
  const matrix = p.status !== 'localized' && p.siteFromFrame === null ? null : rigid(p.siteFromFrame);
  const pose = {mapId: id(p.mapId, 'pose map ID'), revision: id(p.revision, 'pose revision'), frameId: frame(p.frameId),
    clockId: id(p.clockId, 'pose clock ID'), timestampNs: String(stamp(p.timestampNs, 'pose timestamp')), status: p.status,
    siteFromFrame: matrix, scale: scale(p.scale), source: {method: id(source.method, 'pose method'), referenceId: id(source.referenceId, 'pose source reference')}};
  if (pose.frameId === site.frameId && matrix !== null) ensure(matrix.every((row, i) => row.every((x, j) => x === Number(i === j))), 'A frame-to-itself transform must be identity');
  const maxAge = stamp(value.maxAgeNs, 'maximum pose age');
  ensure(maxAge >= 1n && maxAge <= MAX_AGE_NS, 'Maximum pose age must be between 1 ns and 10 seconds');
  ensure(Array.isArray(value.extrinsics) && value.extrinsics.length <= MAX_EXTRINSICS, `Extrinsics must contain at most ${MAX_EXTRINSICS} calibrations`);
  const components = new Map();
  function root(name) { if (!components.has(name)) components.set(name, name); while (components.get(name) !== name) name = components.get(name); return name; }
  const extrinsics = value.extrinsics.map(entry => {
    fields(entry, ['parentFrame', 'childFrame', 'parentFromChild', 'calibrationId'], 'Extrinsic');
    const parent = frame(entry.parentFrame), child = frame(entry.childFrame);
    ensure(parent !== child && ![parent, child].includes(site.frameId), 'Extrinsics must connect distinct local frames, not override the site pose');
    const a = root(parent), b = root(child);
    ensure(a !== b, 'Extrinsic tree contains a duplicate or cyclic calibration path'); components.set(a, b);
    return {parentFrame: parent, childFrame: child, parentFromChild: rigid(entry.parentFromChild), calibrationId: id(entry.calibrationId, 'calibration ID')};
  });
  return {schema: BINDING_SCHEMA, site, pose, extrinsics, maxAgeNs: String(maxAge)};
}
function resolvePath(binding, observationFrame) {
  const graph = new Map(), add = (a, edge) => { const edges = graph.get(a) ?? []; edges.push(edge); graph.set(a, edges); };
  for (const item of binding.extrinsics) {
    add(item.parentFrame, [item.childFrame, item.parentFromChild, item.calibrationId]);
    add(item.childFrame, [item.parentFrame, inverse(item.parentFromChild), item.calibrationId]);
  }
  const start = binding.pose.frameId, pending = [[start, identity(), [start], []]], seen = new Set();
  while (pending.length) {
    const [current, matrix, names, calibrations] = pending.pop();
    if (current === observationFrame) return [matrix, names, calibrations];
    seen.add(current);
    for (const [neighbor, edge, calibration] of graph.get(current) ?? []) if (!seen.has(neighbor)) pending.push([neighbor, compose(matrix, edge), [...names, neighbor], [...calibrations, calibration]]);
  }
  return null;
}

/** Preserve local points; return no site positions on an ordinary binding failure. */
export function bindPoints(pointsM, {observationFrame, observationTimestampNs, observationClockId, siteBinding, expectedSite} = {}) {
  const frameId = frame(observationFrame), clockId = id(observationClockId, 'observation clock ID'), time = stamp(observationTimestampNs, 'observation timestamp');
  ensure(Array.isArray(pointsM) && pointsM.length >= 1 && pointsM.length <= MAX_POINTS, `Observations require 1 to ${MAX_POINTS} local points`);
  const points = Array.from(pointsM, point => vector(point, 3, 'local point'));
  const binding = validateSiteBinding(siteBinding), {site, pose} = binding;
  const expected = expectedSite == null ? site : validateSite(expectedSite), age = time - BigInt(pose.timestampNs);
  const result = {schema: OBSERVATION_SCHEMA, state: 'body-relative-only', reason: null,
    siteId: site.siteId, mapId: site.mapId, revision: site.revision, siteFrame: site.frameId, observationFrame: frameId,
    observationTimestampNs: String(time), observationClockId: clockId, poseTimestampNs: pose.timestampNs, poseAgeNs: String(age),
    pointsSiteM: null, siteFromObservation: null, transformPath: [], calibrationIds: [],
    scale: {site: site.scale, pose: pose.scale}, source: pose.source, bodyRelativePreserved: true, accuracyVerified: false, sourceProvenanceVerified: false};
  const refuse = (code, message) => { result.reason = {code, message}; return result; };
  if (!equivalent(site, expected)) return refuse('site-mismatch', 'Binding differs from the retained current site manifest.');
  if (pose.mapId !== site.mapId || pose.revision !== site.revision) return refuse('map-revision-mismatch', 'Pose belongs to another map or revision.');
  if (pose.status !== 'localized') return refuse('pose-unavailable', 'The pose producer did not report a localized observation.');
  if (clockId !== pose.clockId) { result.poseAgeNs = null; return refuse('clock-mismatch', 'Pose and observation clocks differ; no clock conversion was supplied.'); }
  if (age < 0n) return refuse('future-pose', 'Pose is newer than the observation; future samples cannot locate past evidence.');
  if (age > BigInt(binding.maxAgeNs)) return refuse('stale-pose', 'Pose exceeds the declared freshness window.');
  if ([site.scale, pose.scale].some(s => !['measured', 'calibrated'].includes(s.basis))) return refuse('unanchored-scale', 'Site placement requires declared measured or calibrated metric scale.');
  const resolved = resolvePath(binding, frameId);
  if (resolved === null) return refuse('frame-disconnected', 'No calibrated transform chain connects this observation to the pose frame.');
  const [local, names, calibrations] = resolved, world = rigid(compose(pose.siteFromFrame, local));
  Object.assign(result, {state: 'site-bound', pointsSiteM: points.map(point => vector(transform(world, point), 3, 'site point')),
    siteFromObservation: world, transformPath: [site.frameId, ...names], calibrationIds: calibrations});
  return result;
}

// Python round uses ties-to-even. Episode time is bounded to seconds, so the
// conversion is an exact safe integer; epoch times use decimal strings above.
function episodeTimestamp(seconds) {
  ensure(typeof seconds === 'number' && Number.isFinite(seconds) && seconds >= 0 && seconds <= 10.000001, 'Invalid episode clock');
  const n = seconds * 1e9, low = Math.floor(n), fraction = n - low;
  return String(fraction > .5 || (fraction === .5 && low % 2 !== 0) ? low + 1 : low);
}

/** Recompute every receipt, including frame zero, from the retained episode. */
export function verifyEpisodeSpatial(episode) {
  ensure(object(episode) && Array.isArray(episode.frames) && episode.frames.length <= 2001, 'Invalid spatial episode');
  if (!Object.hasOwn(episode, 'siteBinding')) {
    ensure(episode.frames.every(f => object(f) && !Object.hasOwn(f, 'spatial')), 'Spatial receipt needs its retained site binding');
    return episode;
  }
  const binding = validateSiteBinding(episode.siteBinding);
  ensure(object(episode.task) && Number.isInteger(episode.task.seed) && episode.task.seed >= 0 && episode.task.seed <= 2147483647, 'Invalid episode seed');
  ensure(object(episode.runtime), 'Invalid episode runtime');
  const frameId = frame(episode.runtime.frameId), clockId = 'embodied-sim-' + episode.task.seed;
  for (const row of episode.frames) {
    ensure(object(row) && object(row.observation), 'Invalid spatial episode frame');
    const expected = bindPoints(row.observation.taxelPositionsM, {observationFrame: frameId,
      observationTimestampNs: episodeTimestamp(row.tS), observationClockId: clockId, siteBinding: binding});
    ensure(equivalent(row.spatial, expected), 'Spatial receipt differs from retained site binding');
  }
  return episode;
}
