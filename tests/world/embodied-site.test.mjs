import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {BINDING_SCHEMA, bindPoints, validateSiteBinding, verifyEpisodeSpatial} from '../../brainsnn-r3f-app/public/world/embodied-site.mjs';

const root = fileURLToPath(new URL('../../', import.meta.url));
const eye = () => Array.from({length: 4}, (_, i) => Array.from({length: 4}, (_, j) => Number(i === j)));
function binding() {
  return {schema: BINDING_SCHEMA,
    site: {siteId: 'test-bay', mapId: 'test-map', revision: 'r2', frameId: 'site', scale: {units: 'm', basis: 'measured', referenceId: 'authored-reference'}},
    pose: {mapId: 'test-map', revision: 'r2', frameId: 'camera', clockId: 'test-clock', timestampNs: '1000000000', status: 'localized', siteFromFrame: eye(),
      scale: {units: 'm', basis: 'calibrated', referenceId: 'authored-calibration'}, source: {method: 'authored-contract-test', referenceId: 'pose-001'}},
    extrinsics: [{parentFrame: 'camera', childFrame: 'body', parentFromChild: eye(), calibrationId: 'camera-to-body-test'}], maxAgeNs: '100000000'};
}
function options(value = binding()) {
  return {observationFrame: 'body', observationTimestampNs: '1050000000', observationClockId: 'test-clock', siteBinding: value};
}
function close(a, b) {
  if (typeof a === 'number' && typeof b === 'number') { assert.ok(Math.abs(a - b) <= 1e-10, `${a} != ${b}`); return; }
  if (Array.isArray(a) && Array.isArray(b)) { assert.equal(a.length, b.length); a.forEach((x, i) => close(x, b[i])); return; }
  if (a !== null && b !== null && typeof a === 'object' && typeof b === 'object') { assert.deepEqual(Object.keys(a).sort(), Object.keys(b).sort()); Object.keys(a).forEach(k => close(a[k], b[k])); return; }
  assert.equal(a, b);
}
function rotatedBinding() {
  const b = binding();
  b.pose.siteFromFrame = [[0, -1, 0, 10], [1, 0, 0, 20], [0, 0, 1, 30], [0, 0, 0, 1]];
  b.extrinsics[0].parentFromChild[0][3] = 1;
  b.extrinsics.push({parentFrame: 'body', childFrame: 'sensor', calibrationId: 'sensor-test', parentFromChild: [[0, 1, 0, 0], [-1, 0, 0, 2], [0, 0, 1, 0], [0, 0, 0, 1]]});
  return b;
}
test('rotated translated sensor chain preserves local input and provenance', () => {
  const b = rotatedBinding(), points = [[1, 0, 0], [0, 0, 1]], before = structuredClone({b, points});
  const receipt = bindPoints(points, {...options(b), observationFrame: 'sensor'});
  assert.equal(receipt.state, 'site-bound');
  close(receipt.pointsSiteM, [[9, 21, 30], [8, 21, 31]]);
  assert.deepEqual(receipt.transformPath, ['site', 'camera', 'body', 'sensor']);
  assert.deepEqual(receipt.calibrationIds, ['camera-to-body-test', 'sensor-test']);
  assert.equal(receipt.poseAgeNs, '50000000');
  assert.equal(receipt.accuracyVerified, false); assert.equal(receipt.sourceProvenanceVerified, false);
  receipt.scale.site.referenceId = 'changed-copy';
  assert.deepEqual({b, points}, before);
});

const refusals = [
  ['map-revision-mismatch', b => { b.pose.mapId = 'other-map'; }],
  ['map-revision-mismatch', b => { b.pose.revision = 'r1'; }],
  ['clock-mismatch', b => { b.pose.clockId = 'other-clock'; }],
  ['future-pose', b => { b.pose.timestampNs = '2000000000'; }],
  ['stale-pose', b => { b.pose.timestampNs = '1'; }],
  ['pose-unavailable', b => { b.pose.status = 'lost'; b.pose.siteFromFrame = null; }],
  ['frame-disconnected', b => { b.extrinsics = []; }],
  ['unanchored-scale', b => { b.site.scale.basis = 'inferred'; }],
  ['unanchored-scale', b => { b.pose.scale.basis = 'unknown'; b.pose.scale.referenceId = null; }],
];
for (const [code, change] of refusals) test(`binding failure ${code} has no site coordinates`, () => {
  const b = binding(), points = [[.1, .2, .3]]; change(b);
  const receipt = bindPoints(points, options(b));
  assert.equal(receipt.state, 'body-relative-only'); assert.equal(receipt.reason.code, code);
  assert.equal(receipt.pointsSiteM, null); assert.equal(receipt.siteFromObservation, null);
  assert.equal(receipt.bodyRelativePreserved, true); assert.deepEqual(points, [[.1, .2, .3]]);
  if (code === 'clock-mismatch') assert.equal(receipt.poseAgeNs, null);
});
test('exact freshness boundary and epoch nanoseconds retain precision', () => {
  const b = binding();
  assert.equal(bindPoints([[0, 0, 0]], {...options(b), observationTimestampNs: '1100000000'}).state, 'site-bound');
  assert.equal(bindPoints([[0, 0, 0]], {...options(b), observationTimestampNs: '1100000001'}).reason.code, 'stale-pose');
  b.pose.timestampNs = '1796955123123456789';
  const receipt = bindPoints([[0, 0, 0]], {...options(b), observationTimestampNs: '1796955123123456814'});
  assert.equal(receipt.poseAgeNs, '25'); assert.equal(JSON.parse(JSON.stringify(receipt)).observationTimestampNs, '1796955123123456814');
  assert.throws(() => bindPoints([[0, 0, 0]], {...options(b), observationTimestampNs: Number(b.pose.timestampNs)}), /safe integer/);
});
test('separate current site rejects a self-consistent obsolete map', () => {
  const b = binding(), expectedSite = structuredClone(b.site); expectedSite.revision = 'r3';
  assert.equal(bindPoints([[0, 0, 0]], {...options(b), expectedSite}).reason.code, 'site-mismatch');
});
test('reflection, scaling, shear, malformed last row and nonfinite values fail before placement', () => {
  const matrices = [eye(), eye(), eye(), eye(), eye()];
  matrices[0][0][0] = -1; matrices[1][0][0] = 2; matrices[2][0][1] = .1; matrices[3][3][0] = .1; matrices[4][0][3] = NaN;
  for (const matrix of matrices) for (const where of ['pose', 'extrinsic']) {
    const b = binding();
    if (where === 'pose') b.pose.siteFromFrame = matrix; else b.extrinsics[0].parentFromChild = matrix;
    assert.throws(() => bindPoints([[0, 0, 0]], options(b)));
  }
});
test('bounds, canonical IDs and ambiguous calibration authorities are enforced', () => {
  assert.throws(() => bindPoints(Array.from({length: 4097}, () => [0, 0, 0]), options()));
  for (const invalid of [[], [[0, 1]], [[false, 0, 0]], [[Infinity, 0, 0]], Array(1), [Array(3)]]) assert.throws(() => bindPoints(invalid, options()));
  for (const time of ['01', '1e3', '1\n', -1, true, 1.5, '18446744073709551616']) assert.throws(() => bindPoints([[0, 0, 0]], {...options(), observationTimestampNs: time}));
  const duplicate = binding(); duplicate.extrinsics.push(structuredClone(duplicate.extrinsics[0])); assert.throws(() => validateSiteBinding(duplicate), /cyclic/);
  const invalidId = binding(); invalidId.site.mapId += '\n'; assert.throws(() => validateSiteBinding(invalidId), /Invalid map ID/);
  const override = binding(); override.extrinsics[0].parentFrame = 'site'; assert.throws(() => validateSiteBinding(override), /override/);
});
function episode() {
  const b = binding(); b.pose.clockId = 'embodied-sim-7'; b.pose.timestampNs = '0'; b.extrinsics[0].childFrame = 'embodied-fixture-z-up';
  const result = {siteBinding: b, task: {seed: 7}, runtime: {frameId: 'embodied-fixture-z-up'}, frames: []};
  for (const tS of [0, .02, .04, .12]) {
    const points = [[tS, 0, 0], [-tS, 0, 0]];
    result.frames.push({tS, observation: {taxelPositionsM: points}, spatial: bindPoints(points,
      {observationFrame: result.runtime.frameId, observationTimestampNs: Math.round(tS * 1e9), observationClockId: b.pose.clockId, siteBinding: b})});
  }
  return result;
}
test('episode spatial verification includes initial and stale frames and rejects altered site evidence', () => {
  const valid = episode(); assert.equal(verifyEpisodeSpatial(valid), valid); assert.equal(valid.frames.at(-1).spatial.reason.code, 'stale-pose');
  const mutations = [
    x => { x.frames[0].spatial.pointsSiteM[0][0] += 1; },
    x => { delete x.frames[0].spatial; },
    x => { x.frames[1].observation.taxelPositionsM[0][0] += .5; },
    x => { x.frames.at(-1).spatial.state = 'site-bound'; },
    x => { x.siteBinding.pose.revision = 'r1'; },
    x => { x.task.seed = 8; },
    x => { delete x.siteBinding; },
    x => { x.siteBinding = null; },
  ];
  for (const change of mutations) { const x = structuredClone(valid); change(x); assert.throws(() => verifyEpisodeSpatial(x)); }
  assert.doesNotThrow(() => verifyEpisodeSpatial({frames: [{tS: 0}]}));
});

test('browser receipts and failure states match actual Python binding output', () => {
  const cases = [{pointsM: [[1, 0, 0]], options: {...options(rotatedBinding()), observationFrame: 'sensor'}}];
  const reverse = rotatedBinding();
  reverse.extrinsics = [{parentFrame: 'body', childFrame: 'camera', parentFromChild: eye(), calibrationId: 'reverse-test'}];
  reverse.extrinsics[0].parentFromChild[0][3] = -1;
  cases.push({pointsM: [[0, 2, 0]], options: options(reverse)});
  for (const [, change] of refusals) { const b = binding(); change(b); cases.push({pointsM: [[.1, .2, .3]], options: options(b)}); }
  const epoch = binding(); epoch.pose.timestampNs = '1796955123123456789';
  cases.push({pointsM: [[0, 0, 0]], options: {...options(epoch), observationTimestampNs: '1796955123123456814'}});
  const zero = binding(); zero.pose.timestampNs = '0';
  cases.push({pointsM: [[0, 0, 0]], options: {...options(zero), observationTimestampNs: 0}});
  const script = `import json, sys
from robotics.embodied.site_frames import bind_points
results=[]
for case in json.load(sys.stdin):
    o=case['options']
    results.append(bind_points(case['pointsM'], observation_frame=o['observationFrame'], observation_timestamp_ns=o['observationTimestampNs'], observation_clock_id=o['observationClockId'], site_binding=o['siteBinding'], expected_site=o.get('expectedSite')))
print(json.dumps(results, allow_nan=False))`;
  const run = spawnSync(process.env.BRAINSNN_TEST_PYTHON ?? 'python3', ['-c', script], {cwd: root, input: JSON.stringify(cases), encoding: 'utf8', timeout: 10000, maxBuffer: 2 * 1024 ** 2});
  assert.equal(run.status, 0, run.stderr || String(run.error));
  const python = JSON.parse(run.stdout); cases.forEach((item, i) => close(bindPoints(item.pointsM, item.options), python[i]));
});

test('episode nanosecond conversion follows Python ties-to-even', () => {
  const e = episode(); e.frames = [{tS: .0200000005, observation: {taxelPositionsM: [[0, 0, 0], [0, 0, 0]]}}];
  const script = `import json, sys
from robotics.embodied.site_frames import bind_points
e=json.load(sys.stdin)
for f in e['frames']:
    f['spatial']=bind_points(f['observation']['taxelPositionsM'], observation_frame=e['runtime']['frameId'], observation_timestamp_ns=round(f['tS']*1e9), observation_clock_id='embodied-sim-'+str(e['task']['seed']), site_binding=e['siteBinding'])
print(json.dumps(e))`;
  const run = spawnSync(process.env.BRAINSNN_TEST_PYTHON ?? 'python3', ['-c', script], {cwd: root, input: JSON.stringify(e), encoding: 'utf8', timeout: 10000});
  assert.equal(run.status, 0, run.stderr || String(run.error));
  assert.doesNotThrow(() => verifyEpisodeSpatial(JSON.parse(run.stdout)));
});
