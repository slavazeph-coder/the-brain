import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {denoiseSurveyCloud, recommendedSurveyDenoiseRadius, SURVEY_DENOISE_LIMITS} from '../../brainsnn-r3f-app/public/world/survey-denoise.mjs';
import {startSurveyDenoise} from '../../brainsnn-r3f-app/public/world/survey-denoise-client.mjs';
import {pointsSHA256} from '../../brainsnn-r3f-app/public/world/dimension-review.mjs';

const fixture = points => ({version: 1, kind: 'survey-scan-point-cloud', units: 'm', coordinateFrame: 'right-handed-y-up',
  source: 'Test survey', scale: {source: 'scan-file', metresPerUnit: 1, verified: false}, points,
  provenance: {keptPoints: points.length, voxelMetres: 0.02, metricVerified: false},
});
const row = (x, y, z, i = 0) => [x, y, z, i % 255, 90, 150];
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
function pointHash(points) {
  const prefix = Buffer.from('brainsnn.dimension-points.v1\0right-handed-y-up\0m\0');
  const values = Buffer.alloc(points.length * 48);
  points.forEach((row, index) => row.forEach((value, field) => values.writeDoubleLE(value, index * 48 + field * 8)));
  return sha(Buffer.concat([prefix, values]));
}
function indexHash(indices) {
  const bytes = Buffer.alloc(indices.length * 4);
  indices.forEach((id, index) => bytes.writeUInt32LE(id, index * 4));
  return sha(bytes);
}

test('local denoising keeps the exact raw rows separately and binds the preview to source row identities', async () => {
  const points = Array.from({length: 36}, (_, i) => row(Math.floor(i / 6) * 0.03, 0, i % 6 * 0.03, i));
  points.splice(7, 0, row(18.2, 1.5, -1.8, 88));
  const source = fixture(points), untouched = structuredClone(source);
  const updates = [];
  const sourceIndices = Uint32Array.from(points, (_, i) => i * 3 + 1);
  const {cloud, report} = await denoiseSurveyCloud(source, {consent: true, sourceSha256: 'abc'.repeat(21) + 'd', sourceIndices,
    onProgress: p => updates.push(p),
  });

  assert.deepEqual(source, untouched);
  assert.deepEqual(cloud.points, source.points.filter((_, i) => i !== 7));
  assert.notEqual(cloud.points[0], source.points[0]);
  assert.deepEqual(cloud.points.map((_, i) => cloud.originalIndices[i]), points.map((_, i) => i).filter(i => i !== 7));
  assert.deepEqual(cloud.sourceIndices, cloud.originalIndices.map(i => sourceIndices[i]));
  assert.deepEqual(cloud.scale, source.scale);
  assert.equal(cloud.kind, 'survey-denoised-preview');
  assert.equal(cloud.provenance.keptPoints, 36);
  assert.equal(source.provenance.keptPoints, 37);
  assert.deepEqual(cloud.denoise, report);
  assert.equal(report.schema, 'brainsnn.survey-denoise.v1');
  assert.equal(report.sourceSha256, 'abc'.repeat(21) + 'd');
  assert.equal(report.sourcePointsSha256, pointHash(points));
  assert.equal(report.retainedPointsSha256, pointHash(cloud.points));
  assert.equal(report.sourceIndicesSha256, indexHash(sourceIndices));
  assert.equal(report.retainedSourceIndicesSha256, indexHash(cloud.sourceIndices));
  assert.equal(report.removedPoints, 1);
  assert.equal(report.retainedPoints, 36);
  assert.equal(report.pointsAdded, 0);
  assert.equal(report.metricVerified, false);
  assert.deepEqual(updates.map(p => p.stage), ['indexing', 'screening', 'reporting', 'complete']);
  assert.equal(updates.at(-1).percent, 100);
  await assert.rejects(denoiseSurveyCloud(cloud, {consent: true}), /original prepared cloud/);
});

test('the screen uses 3D radius across cells and duplicated returns cannot corroborate themselves', async () => {
  const source = fixture([
    row(-0.015, 0, 0), row(0.005, 0, 0), row(0.02, 0, 0), row(0.04, 0, 0),
    row(0.05, 0, 0), row(0.065, 0, 0), row(0.08, 0, 0), row(0.10, 0, 0),
    row(0.03, 1, 0, 9), row(0.03, 1, 0, 10),
  ]);
  const {cloud, report} = await denoiseSurveyCloud(source, {consent: true, radiusM: 0.05, minNeighbors: 1});
  assert.deepEqual(cloud.originalIndices, [0, 1, 2, 3, 4, 5, 6, 7]);
  assert.equal(report.removedPoints, 2);
});

test('sparse source is held so even all isolated returns remain accessible in the original', async () => {
  const source = fixture([row(0, 0, 0), row(1, 0, 0), row(2, 0, 0), row(3, 0, 0)]);
  const {cloud, report} = await denoiseSurveyCloud(source, {consent: true});
  assert.equal(cloud, null);
  assert.equal(report.status, 'held');
  assert.equal(report.candidatePoints, 4);
  assert.equal(report.retainedPoints, 4);
  assert.equal(report.removedPoints, 0);
  assert.equal(report.retainedPointsSha256, null);
  assert.equal(source.points.length, 4);
});

test('a noise-heavy source can still preview supported returns and retains all original rows', async () => {
  const source = fixture([row(0, 0, 0), row(0.01, 0, 0), row(0.02, 0, 0),
    ...Array.from({length: 8}, (_, i) => row(i + 1, 0, 0)),
  ]);
  const {cloud, report} = await denoiseSurveyCloud(source, {consent: true});
  assert.equal(report.removedPoints, 8);
  assert.equal(report.retainedPoints, 3);
  assert.deepEqual(cloud.originalIndices, [0, 1, 2]);
  assert.equal(source.points.length, 11);
});

test('support that exceeds the bounded search is retained rather than labeled noise', async () => {
  const nearbyCell = Array.from({length: 200}, (_, i) => row(0.9, 0.9, -0.9 - i / 10000));
  const source = fixture([row(0, 0, 0), ...nearbyCell]);
  const {cloud, report} = await denoiseSurveyCloud(source, {consent: true, radiusM: 1});
  assert.equal(report.retainedByBudget, 1);
  assert.equal(report.removedPoints, 0);
  assert.deepEqual(cloud.points[0], source.points[0]);
});

test('the radius follows thinned survey resolution within explicit bounds', () => {
  assert.equal(recommendedSurveyDenoiseRadius({}), 0.08);
  assert.equal(recommendedSurveyDenoiseRadius({provenance: {voxelMetres: 0.07}}), 0.14);
  assert.equal(recommendedSurveyDenoiseRadius({provenance: {voxelMetres: 1.4}}), 2);
});

test('consent, metre units, finite row data, source vertex IDs and operation limits are validated', async () => {
  const source = fixture([row(0, 0, 0)]);
  await assert.rejects(denoiseSurveyCloud(source), /approve local denoising/i);
  await assert.rejects(denoiseSurveyCloud({...source, units: 'arbitrary'}, {consent: true}), /metric source/);
  await assert.rejects(denoiseSurveyCloud(source, {consent: true, minNeighbors: 9}), /1 to 8/);
  await assert.rejects(denoiseSurveyCloud(source, {consent: true, radiusM: 2.1}), /0.01 to 2/);
  await assert.rejects(denoiseSurveyCloud(source, {consent: true, sourceSha256: 'x'}), /SHA-256/);
  await assert.rejects(denoiseSurveyCloud(fixture([new Array(6)]), {consent: true}), /finite XYZ/);
  await assert.rejects(denoiseSurveyCloud(source, {consent: true, sourceIndices: []}), /match all source points/);
  await assert.rejects(denoiseSurveyCloud(fixture([row(0, 0, 0), row(1, 0, 0)]),
    {consent: true, sourceIndices: [8, 8]}), /unique and ascending/);
  await assert.rejects(denoiseSurveyCloud(fixture(new Array(SURVEY_DENOISE_LIMITS.points + 1)), {consent: true}), /100,000/);
});

test('a full hosted PLY review capacity keeps 100,000 row identities within a dedicated survey bound', async () => {
  const count = 100000;
  const points = Array.from({length: count}, (_, i) => row(Math.floor(i / 400) * 0.02, 0, i % 400 * 0.02, i));
  const source = fixture(points);
  await assert.rejects(pointsSHA256(source), /50,000 ordered points/);
  const sourceIndices = Uint32Array.from(points, (_, i) => 7 + i * 2);
  const {cloud, report} = await denoiseSurveyCloud(source, {consent: true, sourceIndices});
  assert.equal(report.inputPoints, count);
  assert.equal(report.retainedPoints, count);
  assert.equal(report.retainedPointsSha256, report.sourcePointsSha256);
  assert.equal(report.retainedSourceIndicesSha256, report.sourceIndicesSha256);
  assert.equal(cloud.originalIndices.at(-1), count - 1);
  assert.equal(cloud.sourceIndices.at(-1), sourceIndices.at(-1));
});

test('terminating the dedicated worker settles cancellation and ignores late progress and results', async () => {
  const originalWorker = globalThis.Worker;
  const workers = [];
  globalThis.Worker = class {
    constructor(url, options) { this.url = url; this.options = options; workers.push(this); }
    postMessage(message) { this.message = structuredClone(message); }
    terminate() { this.terminated = true; }
  };
  try {
    const source = fixture([row(0, 0, 0)]);
    assert.throws(() => startSurveyDenoise(source), /approve local denoising/i);
    assert.equal(workers.length, 0);
    const progress = [];
    const job = startSurveyDenoise(source, {consent: true, onProgress: update => progress.push(update)});
    const worker = workers[0];
    assert.match(worker.url.pathname, /survey-denoise-worker\.mjs$/);
    assert.deepEqual(worker.options, {type: 'module'});
    assert.deepEqual(worker.message.cloud, source);
    worker.onmessage({data: {progress: {stage: 'indexing', percent: 12}}});
    assert.deepEqual(progress, [{stage: 'indexing', percent: 12}]);
    job.cancel();
    await assert.rejects(job.result, {name: 'AbortError'});
    assert.equal(worker.terminated, true);
    assert.equal(worker.onmessage, null);
    assert.equal(source.points.length, 1);
  } finally {
    if (originalWorker === undefined) delete globalThis.Worker;
    else globalThis.Worker = originalWorker;
  }
});
