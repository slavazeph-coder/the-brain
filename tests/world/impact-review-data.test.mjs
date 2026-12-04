import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { IMPACT_MAX_BYTES, compareImpactRuns, makeImpactExample } from '../../brainsnn-r3f-app/public/world/impact-review-data.mjs';

const digest = bytes => createHash('sha256').update(bytes).digest('hex');
const xyz = () => [0, 0, 0];
const json = value => JSON.stringify(value);
const compare = (a, b) => compareImpactRuns(json(a), json(b));

function source(count = 3) {
  const nodes = Array.from({ length: count }, (_, i) => ({ id: 'n' + i, restM: [i % 2, Math.floor(i / 2), 0] }));
  return {
    schema: 'brainsnn.impact-run/v1', label: 'Solver A', sourceType: 'external-fem',
    caseId: 'plate 7', frameId: 'lab frame', units: { position: 'm', displacement: 'm', time: 's' },
    displacementBasis: 'from-rest', nodes, triangles: count >= 3 ? [[0, 1, 2]] : [],
    frames: [0, 1, 2].map(timeS => ({ timeS, displacementsM: nodes.map(xyz) })),
  };
}

test('numeric vector errors, nearest-rank P95, RMS over nodes and the earliest peak', () => {
  const ref = source(20);
  const candidate = structuredClone(ref);
  candidate.sourceType = 'external-model';
  for (const frame of candidate.frames.slice(1)) {
    frame.displacementsM = ref.nodes.map((_, i) => [3 * (i + 1), 4 * (i + 1), 0]);
  }
  const { report, frames } = compare(ref, candidate);
  assert.equal(report.evidence, 'source-declared-external');
  assert.deepEqual(report.frames[0], { timeS: 0, rmsM: 0, p95M: 0, maxM: 0, hotspotNodeId: null });
  assert.deepEqual(frames[1].errorsM, Array.from({ length: 20 }, (_, i) => 5 * (i + 1)));
  assert.ok(Math.abs(report.frames[1].rmsM - Math.sqrt(25 * 2870 / 20)) < 1e-11);
  assert.ok(Math.abs(report.rmsM - Math.sqrt(2 * 25 * 2870 / 60)) < 1e-11);
  assert.equal(report.frames[1].p95M, 95);
  assert.equal(report.frames[1].maxM, 100);
  assert.deepEqual(report.peak, { timeS: 1, maxM: 100, hotspotNodeId: 'n19' });
});

test('persistent IDs remap local face and displacement indices, allowing cyclic triangle rotations and source face order', () => {
  const ref = source(4);
  ref.triangles = [[0, 1, 2], [1, 3, 2]];
  ref.frames[1].displacementsM = [[0.1, 0, 0], [0, 2, 0], [0, 0, 3], [1, 1, 1]];
  const candidate = structuredClone(ref);
  const order = [3, 2, 0, 1];
  candidate.nodes = order.map(i => ref.nodes[i]);
  candidate.triangles = [[0, 1, 3], [1, 2, 3]];
  for (const frame of candidate.frames) frame.displacementsM = order.map(i => frame.displacementsM[i]);
  const { report, mesh, frames } = compare(ref, candidate);
  assert.equal(report.peak.hotspotNodeId, null);
  assert.equal(report.peak.maxM, 0);
  assert.deepEqual(mesh, {
    nodeIds: ref.nodes.map(n => n.id), restPositionsM: ref.nodes.map(n => n.restM), triangles: ref.triangles,
  });
  assert.deepEqual(frames[1].candidateDisplacementsM, ref.frames[1].displacementsM);
});

test('the report hashes the exact UTF-8 source bytes including padding, and flags identical inputs', () => {
  const text = json(source());
  const bytes = Buffer.from('  ' + text + '\r\n');
  const sliced = Buffer.concat([Buffer.from([0xff]), bytes, Buffer.from([0xff])]).subarray(1, 1 + bytes.length);
  const { report } = compareImpactRuns(text, sliced);
  assert.equal(report.reference.sha256, digest(text));
  assert.equal(report.candidate.sha256, digest(bytes));
  assert.equal(report.candidate.bytes, bytes.length);
  assert.equal(report.identicalSourceBytes, false);
  assert.equal(report.peak.maxM, 0);
  assert.equal(compareImpactRuns(bytes, Uint8Array.from(bytes).buffer).report.identicalSourceBytes, true);
  assert.throws(() => compareImpactRuns(Buffer.from([0xff]), bytes), /UTF-8 JSON/);
  assert.throws(() => compareImpactRuns({}, bytes), /nonempty JSON/);
  assert.throws(() => compareImpactRuns(new Uint8Array(IMPACT_MAX_BYTES + 1), bytes), /16 MiB/);
});

test('ties use stable persistent IDs and the RMS retains tiny representable errors', () => {
  const ref = source(2);
  ref.nodes[0].id = 'z-last';
  ref.nodes[1].id = 'a-first';
  const candidate = structuredClone(ref);
  candidate.frames[1].displacementsM = [[-1e-250, 0, 0], [1e-250, 0, 0]];
  const { report } = compare(ref, candidate);
  assert.deepEqual(report.frames[1], { timeS: 1, rmsM: 1e-250, p95M: 1e-250, maxM: 1e-250, hotspotNodeId: 'a-first' });
});

test('mismatched case, frame, nodes, oriented topology, rest pose or times fail closed', () => {
  const ref = source(4);
  const failures = [
    [other => { other.caseId = 'other'; }, /caseId/],
    [other => { other.frameId = 'camera'; }, /frameId/],
    [other => { other.nodes[2].id = 'absent'; }, /ID sets/],
    [other => { other.nodes[2].restM[0] = 1e-12; }, /Rest positions/],
    [other => { other.triangles = []; }, /triangle counts/],
    [other => { other.triangles = [[1, 0, 2]]; }, /connectivity or winding/],
    [other => { other.triangles = [[0, 1, 3]]; }, /connectivity or winding/],
    [other => { other.frames[1].timeS += 1e-10; }, /times must match exactly/],
    [other => { other.frames.pop(); }, /times must match exactly/],
  ];
  for (const [mutate, reason] of failures) {
    const candidate = structuredClone(ref);
    mutate(candidate);
    assert.throws(() => compare(ref, candidate), reason);
  }
});

test('malformed numbers, metadata, arrays and bounds fail before metric computation', () => {
  const ref = source();
  for (const [mutate, reason] of [
    [other => { other.schema = 'other'; }, /schema/],
    [other => { other.units.position = 'mm'; }, /metres/],
    [other => { delete other.units.time; }, /seconds/],
    [other => { other.displacementBasis = 'absolute-position'; }, /from-rest/],
    [other => { other.sourceType = 'measured'; }, /sourceType/],
    [other => { other.frameId = ' x'; }, /frameId/],
    [other => { other.nodes[1].id = other.nodes[0].id; }, /unique/],
    [other => { other.nodes[1].id = 123; }, /node IDs/],
    [other => { other.nodes[1].restM = [0, 0, 1e20]; }, /rest position/],
    [other => { other.triangles = [[0, 1, 3]]; }, /triangle/],
    [other => { other.triangles = [[0, 0, 1]]; }, /triangle/],
    [other => { other.triangles.push([1, 0, 2]); }, /duplicate/],
    [other => { other.frames[1].displacementsM[0] = [0, '0', 0]; }, /finite XYZ/],
    [other => { other.frames[1].displacementsM.pop(); }, /finite XYZ/],
    [other => { other.frames[1].timeS = other.frames[0].timeS; }, /strictly increasing/],
    [other => { other.frames[0].timeS = -1; }, /nonnegative/],
    [other => { other.frames = []; }, /frames/],
    [other => { other.nodes = []; }, /20,000 nodes/],
    [other => { other.frames = Array(501).fill(other.frames[0]); }, /500 frames/],
    [other => { other.nodes = Array(20_001).fill(other.nodes[0]); }, /20,000 nodes/],
    [other => { other.triangles = Array(40_001).fill([0, 1, 2]); }, /40,000 surface triangles/],
    [other => { other.nodes = Array(251).fill(other.nodes[0]); other.frames = Array(400).fill(other.frames[0]); }, /100,000 node samples/],
  ]) {
    const candidate = structuredClone(ref);
    mutate(candidate);
    assert.throws(() => compare(ref, candidate), reason);
  }
  const huge = json(ref).replace('"restM":[0,0,0]', '"restM":[0,1e400,0]');
  assert.throws(() => compareImpactRuns(json(ref), huge), /invalid rest position/);
  ref.sourceType = 'external-model';
  assert.throws(() => compare(ref, source()), /Reference sourceType/);
});

test('authored channel replay has repeatable inputs, real geometry and a visible nonzero discrepancy', () => {
  const first = makeImpactExample();
  assert.deepEqual(first, makeImpactExample());
  const { report, mesh, frames } = compareImpactRuns(first.referenceText, first.candidateText);
  assert.equal(report.evidence, 'authored-example');
  assert.equal(report.nodeCount, 28);
  assert.equal(report.triangleCount, 36);
  assert.equal(report.frameCount, 5);
  assert.equal(report.peak.timeS, 0.048);
  assert.ok(report.peak.maxM > 0.01);
  assert.equal(mesh.restPositionsM.length, frames[0].errorsM.length);
  assert.match(report.limits.join(' '), /material certification/);
  const external = JSON.parse(first.candidateText);
  external.sourceType = 'external-model';
  assert.equal(compareImpactRuns(first.referenceText, json(external)).report.evidence, 'authored-example');
});

test('a pair may omit display triangles and supply displacement-only nodal results', () => {
  const ref = source(1);
  delete ref.triangles;
  const candidate = structuredClone(ref);
  candidate.triangles = [];
  const { mesh, report } = compare(ref, candidate);
  assert.deepEqual(mesh.triangles, []);
  assert.equal(report.triangleCount, 0);
});
