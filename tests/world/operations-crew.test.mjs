import test from 'node:test';
import assert from 'node:assert/strict';
import { Worker } from 'node:worker_threads';
import { runOperationsCrew, sampleOperationsCrewRequest, validateOperationsCrewRequest, operationsCrewCapabilities,
  verifyOperationsCrewReceipt, OPERATIONS_CREW_DEPARTMENTS } from '../../brainsnn-r3f-app/public/world/operations-crew.mjs';
import { spatialEngineHash, spatialEngineCanonical } from '../../brainsnn-r3f-app/public/world/spatial-engine.mjs';
import { bindSpace, createBundle, reopenStudy, digest } from '../../brainsnn-r3f-app/public/world/operations-review.mjs';
import { sampleWorld } from '../../brainsnn-r3f-app/public/world/core.mjs';

const bind = request => { request.acquisition.source.sha256 = spatialEngineHash(request.input); return request; };
function small() {
  const request = sampleOperationsCrewRequest();
  request.input.candidates = [request.input.candidates[1]];
  request.input.seeds = [11];
  request.input.target.minimumThroughputPerHour = 0;
  delete request.input.outage;
  for (const scenario of [request.input.baseline, ...request.input.candidates]) {
    scenario.demand.jobs = 8; scenario.horizonSeconds = 600;
  }
  return bind(request);
}
let sampleReceipt;
const full = () => sampleReceipt ??= runOperationsCrew(sampleOperationsCrewRequest());
const reverseKeys = value => Array.isArray(value) ? value.map(reverseKeys) : value && typeof value === 'object'
  ? Object.fromEntries(Object.entries(value).reverse().map(([key, child]) => [key, reverseKeys(child)])) : value;
// Public checksums are recomputable. These attacks exercise structural and
// policy validation after the attacker has updated every enclosing digest.
function reseal(receipt) {
  receipt.manifest.artifacts = receipt.artifacts.map(({ content, ...row }) => row);
  receipt.resultSha256 = spatialEngineHash(Object.fromEntries(['status', 'decision', 'ranking', 'tasks', 'observations', 'outage', 'qualification'].map(key => [key, receipt[key]])));
  receipt.manifest.resultSha256 = receipt.resultSha256;
  receipt.manifestSha256 = spatialEngineHash(receipt.manifest);
  delete receipt.receiptSha256; delete receipt.receiptId;
  receipt.receiptSha256 = spatialEngineHash(receipt); receipt.receiptId = 'crew_' + receipt.receiptSha256.slice(0, 32);
  return receipt;
}

test('the authored crew selects two lifts using actual repeated simulation and thirty evidenced checks', () => {
  const receipt = full();
  assert.equal(receipt.schema, 'brainsnn.operations-crew.receipt.v1');
  assert.equal(receipt.execution, 'deterministic-tools');
  assert.equal(receipt.status, 'selected');
  assert.equal(receipt.decision.candidateId, 'candidate-2-lifts');
  assert.deepEqual(receipt.ranking.map(row => [row.candidateId, row.capitalCost, row.minimumThroughputPerHour, row.meetsTarget]), [
    ['candidate-2-lifts', 358000, 154, true], ['candidate-3-lifts', 448000, 160, true], ['candidate-1-lifts', 268000, 62, false],
  ]);
  assert.equal(receipt.tasks.length, 30);
  for (const department of OPERATIONS_CREW_DEPARTMENTS) assert.equal(receipt.tasks.filter(task => task.department === department).length, 5);
  const refs = new Set(receipt.evidence.map(row => row.ref));
  for (const task of receipt.tasks) {
    assert.ok(Object.keys(task.metrics).length > 0, task.id);
    assert.ok(task.evidenceRefs.length > 0 && task.evidenceRefs.every(ref => refs.has(ref)), task.id);
  }
  assert.ok(receipt.tasks.find(task => task.id === 'logistics.flow').metrics.repeats.every(row => row.conserved));
  assert.equal(receipt.qualification.modelCalls, 0);
  for (const field of ['physicalValidated', 'externalActions', 'paidProviderCalled', 'workOrderIssued', 'purchaseIssued', 'hardwareCommands', 'delegatedReviewApplied']) assert.equal(receipt.qualification[field], false);
  assert.equal(receipt.decision.externalAction, false);
});

test('real studies reopen through the existing Operations tool and exports match the receipt', () => {
  const receipt = full(), selected = receipt.ranking.find(row => row.selected);
  const study = receipt.artifacts.find(file => file.name === `candidate-${selected.index + 1}.study.json`);
  const reopened = reopenStudy(study.content);
  assert.equal(reopened.reportSha256, selected.reportSha256);
  assert.equal(reopened.sourceSha256, selected.sourceSha256);
  for (const suffix of ['metrics.csv', 'resources.csv', 'jobs.csv']) {
    const file = receipt.artifacts.find(file => file.name === `candidate-${selected.index + 1}.${suffix}`);
    assert.ok(file.content.split('\r\n').length > 3);
    assert.equal(file.sha256, digest(file.content));
  }
  const outage = reopenStudy(receipt.artifacts.find(file => file.name === 'outage.study.json').content);
  assert.equal(outage.reportSha256, receipt.outage.reportSha256);
  assert.equal(receipt.outage.delta.throughputPerHour, outage.report.candidate.throughputPerHour - outage.report.baseline.throughputPerHour);
  assert.deepEqual(JSON.parse(receipt.artifacts.find(file => file.name === 'decision.json').content).decision, receipt.decision);
  assert.equal(verifyOperationsCrewReceipt(receipt, { request: sampleOperationsCrewRequest() }).valid, true);
});

test('missing held-out evidence is unavailable and never becomes a quality or physical pass', () => {
  const receipt = full();
  assert.equal(receipt.observations, null);
  for (const id of ['quality.coverage', 'quality.error', 'quality.holdout', 'quality.completion']) {
    const task = receipt.tasks.find(task => task.id === id);
    assert.equal(task.status, 'unavailable'); assert.equal(task.metrics.reason, 'observations-required');
  }
  assert.equal(receipt.tasks.find(task => task.id === 'logistics.site-fit').status, 'unavailable');
  assert.equal(receipt.qualification.independentObservationCollectionVerified, false);
  assert.equal(verifyOperationsCrewReceipt(receipt).recomputed, false);
  assert.equal(verifyOperationsCrewReceipt(receipt).authenticatesAuthor, false);
});

test('key order does not alter results, and the caller input is not mutated', () => {
  const request = small(), before = structuredClone(request);
  const first = runOperationsCrew(request), second = runOperationsCrew(reverseKeys(request));
  assert.deepEqual(first, second);
  assert.deepEqual(request, before);
  assert.deepEqual(first.request, validateOperationsCrewRequest(request));
  assert.equal(first.requestSha256, spatialEngineHash(request));
  assert.equal(first.inputSha256, spatialEngineHash(request.input));
});

test('receipt verification tolerates floating-point averaging at noninteger horizons', () => {
  const request = small(); request.input.seeds = [11, 23, 37];
  for (const scenario of [request.input.baseline, ...request.input.candidates]) {
    scenario.demand.jobs = 1; scenario.horizonSeconds = 123.4;
  }
  assert.equal(verifyOperationsCrewReceipt(runOperationsCrew(bind(request))).valid, true);
});

test('input evidence, exact request intent and downloaded bytes are bound independently', () => {
  const request = small(), receipt = runOperationsCrew(request);
  const changedSource = structuredClone(request); changedSource.input.owner.name = 'Another decision owner';
  assert.throws(() => runOperationsCrew(changedSource), /Source digest/);
  const differentIntent = bind(changedSource);
  assert.throws(() => verifyOperationsCrewReceipt(receipt, { request: differentIntent }), /different request/);
  for (const mutate of [
    value => { value.decision.candidateId = 'invented-option'; },
    value => { value.tasks[0].metrics.jobs++; },
    value => { value.artifacts[0].content += 'tampered'; },
    value => { value.request.input.owner.name = 'Different owner'; },
    value => { value.manifest.artifacts.pop(); },
  ]) {
    const changed = structuredClone(receipt); mutate(changed);
    assert.throws(() => verifyOperationsCrewReceipt(changed), /digest|match/);
  }
});

test('the policy enforces exact cost, currency, edit and fleet-change boundaries', () => {
  const request = small();
  Object.assign(request.input.policy, { maxCapitalCost: 358000, maxAdditionalCost: 90000, maxChangedFields: 1, maxLiftDelta: 1 });
  assert.equal(runOperationsCrew(bind(request)).status, 'selected', 'Exact inclusive boundaries are allowed.');
  const cases = [
    [{ maxCapitalCost: 357999.99 }, 'capital-cost-limit'],
    [{ maxAdditionalCost: 89999.99 }, 'additional-cost-limit'],
    [{ currency: 'USD' }, 'currency-mismatch'],
    [{ maxChangedFields: 0 }, 'changed-field-limit'],
    [{ maxLiftDelta: 0 }, 'lift-change-limit'],
    [{ allowedChanges: [] }, 'change-not-allowed'],
  ];
  for (const [edit, blocker] of cases) {
    const candidate = structuredClone(request); Object.assign(candidate.input.policy, edit);
    const receipt = runOperationsCrew(bind(candidate));
    assert.equal(receipt.status, 'hold', blocker);
    assert.equal(receipt.decision.candidateId, null, blocker);
    assert.ok(receipt.ranking[0].policyBlockers.includes(blocker), blocker);
    assert.equal(verifyOperationsCrewReceipt(receipt).valid, true);
  }
  const restrictedFleet = small(); restrictedFleet.input.candidates[0].equipment.shuttles++;
  restrictedFleet.input.policy.allowedChanges.push('equipment.shuttles'); restrictedFleet.input.policy.maxChangedFields = 2;
  assert.ok(runOperationsCrew(bind(restrictedFleet)).ranking[0].policyBlockers.includes('shuttle-change-limit'));
  const recommendation = small(); recommendation.input.policy.mode = 'recommend-only';
  const held = runOperationsCrew(bind(recommendation));
  assert.equal(held.status, 'hold'); assert.equal(held.decision.automaticSelection, false);
  assert.equal(held.decision.recommendedCandidateId, recommendation.input.candidates[0].id);
});

test('an unreachable throughput target produces no feasible option, not an approval request or fabricated success', () => {
  const request = small(); request.input.target.minimumThroughputPerHour = 1e6;
  const receipt = runOperationsCrew(bind(request));
  assert.equal(receipt.status, 'no_feasible_option');
  assert.equal(receipt.decision.candidateId, null);
  assert.equal(receipt.decision.automaticSelection, false);
  assert.equal(receipt.tasks.find(task => task.id === 'planning.target').status, 'blocked');
  assert.equal(receipt.tasks.find(task => task.id === 'maintenance.experiment').status, 'unavailable');
});

test('completed and unfinished observation records produce real error and coverage reports', () => {
  const request = small(), bundle = createBundle(request.input.baseline, request.input.candidates[0], { seeds: request.input.seeds });
  const run = bundle.report.candidateRuns[0], observed = run.jobs.filter(job => job.arrivalSeconds <= run.horizonSeconds);
  const csv = ['job_id,arrival_seconds,completed_seconds,status', ...observed.map(job =>
    `${job.id},${job.arrivalSeconds},${job.completedSeconds ?? ''},${job.completedSeconds === null ? 'unfinished' : 'completed'}`)].join('\n');
  request.input.observations = { candidateId: request.input.candidates[0].id, seed: 11,
    reference: 'Authored simulation-derived test observations, not field evidence', csv };
  const receipt = runOperationsCrew(bind(request));
  assert.equal(receipt.observations.matched, observed.length);
  assert.deepEqual(receipt.observations.missing, []);
  assert.equal(receipt.observations.metrics.completionMAESeconds, 0);
  assert.equal(receipt.tasks.find(task => task.id === 'quality.coverage').status, 'computed');
  assert.equal(receipt.tasks.find(task => task.id === 'quality.error').status, 'computed');
  assert.equal(receipt.qualification.physicalValidated, false);
  assert.equal(receipt.qualification.independentObservationCollectionVerified, false);
  assert.equal(verifyOperationsCrewReceipt(receipt).valid, true);
  const missingObservations = structuredClone(receipt);
  missingObservations.artifacts = missingObservations.artifacts.filter(file => file.name !== 'observations.json');
  assert.throws(() => verifyOperationsCrewReceipt(reseal(missingObservations)), /required artifact set/);
  const reused = structuredClone(request);
  reused.input.candidates[0].parameterSources['equipment.exitSeconds'] = {
    kind: 'measured', unit: 's', value: reused.input.candidates[0].equipment.exitSeconds,
    reference: 'Prior calibration file', sourceSha256: digest(csv),
  };
  assert.throws(() => runOperationsCrew(bind(reused)), /used for calibration/);
});

test('reviewed-space bindings survive canonical request ordering and reject unknown binding fields', () => {
  const request = small(), world = sampleWorld();
  world.width = 50; world.depth = 40; world.cell = 1;
  world.objects = [{ ...world.objects[0], x: 40, z: 30 }];
  request.input.baseline = bindSpace(request.input.baseline, world);
  request.input.candidates = request.input.candidates.map(candidate => bindSpace(candidate, world));
  const receipt = runOperationsCrew(bind(request));
  assert.equal(receipt.tasks.find(task => task.id === 'logistics.site-fit').status, 'computed');
  assert.equal(verifyOperationsCrewReceipt(receipt).valid, true);
  assert.equal(reopenStudy(receipt.artifacts.find(file => file.name === 'candidate-1.study.json').content).reportSha256, receipt.ranking[0].reportSha256);
  request.input.candidates[0].spaceBinding.inventedApproval = true;
  assert.throws(() => validateOperationsCrewRequest(bind(request)), /Space binding/);
});

test('malformed input, unsupported changes, nonfinite numbers and resource budgets fail before simulation', () => {
  const cases = [
    [request => { request.input.owner.name = 'bad\u0000owner'; }, 400],
    [request => { request.input.policy.allowedChanges = ['demand.jobs']; }, 400],
    [request => { request.input.candidates[0].equipment.magic = true; }, 400],
    [request => { request.input.candidates[0].costs.currency = 'USD'; }, 400],
    [request => { request.input.candidates[0].demand.jobs++; }, 400],
    [request => { request.input.candidates[0].id = request.input.baseline.id; }, 400],
    [request => { request.input.seeds = [11, 11]; }, 400],
    [request => { request.input.seeds = [1, 2, 3, 4]; }, 413],
    [request => { request.input.candidates = Array.from({ length: 4 }, (_, index) => ({ ...request.input.candidates[0], id: 'candidate-' + index })); }, 413],
    [request => { request.input.baseline.demand.jobs = 101; }, 413],
    [request => { request.input.owner.name = 'x'.repeat(1024 * 1024); }, 413],
    [request => { request.input.outage = { candidateId: request.input.candidates[0].id, resourceId: 'missing-resource', startSeconds: 0, endSeconds: 10 }; }, 400],
  ];
  for (const [edit, status] of cases) {
    const request = small(); edit(request);
    assert.throws(() => validateOperationsCrewRequest(bind(request)), error => error.status === status, edit.toString());
  }
  const nonfinite = small(); nonfinite.input.policy.maxCapitalCost = Infinity;
  assert.throws(() => validateOperationsCrewRequest(nonfinite), /finite/);
  const deep = small(); let nested = {}; deep.extra = nested;
  for (let depth = 0; depth < 30; depth++) { nested.next = {}; nested = nested.next; }
  assert.throws(() => validateOperationsCrewRequest(deep), error => error.status === 413);
  const controls = small(); controls.input.owner.name = '\ud800';
  assert.throws(() => validateOperationsCrewRequest(controls), /Unicode/);
});

test('receipt checksums cannot grant external or physical authority even when recomputed', () => {
  const receipt = structuredClone(full());
  receipt.qualification.physicalValidated = true;
  receipt.manifest.qualification = receipt.qualification;
  assert.throws(() => verifyOperationsCrewReceipt(reseal(receipt)), /authority/);
});

test('resealed receipts cannot omit, replace, duplicate or invent required artifacts', () => {
  const cases = [
    ['all studies and CSV missing', receipt => { receipt.artifacts = receipt.artifacts.filter(file => file.name === 'decision.json'); }],
    ['one candidate CSV missing', receipt => { receipt.artifacts = receipt.artifacts.filter(file => file.name !== 'candidate-1.jobs.csv'); }],
    ['outage files missing', receipt => { receipt.artifacts = receipt.artifacts.filter(file => !file.name.startsWith('outage.')); }],
    ['unexpected artifact replacement', receipt => { receipt.artifacts[0].name = 'candidate-99.study.json'; }],
    ['unrequested observation artifact', receipt => { receipt.artifacts[0].name = 'observations.json'; }],
    ['unexpected extra artifact', receipt => { receipt.artifacts.push({ ...receipt.artifacts[0], name: 'unexpected.study.json' }); }],
    ['wrong media type', receipt => { receipt.artifacts[0].mediaType = 'text/csv;charset=utf-8'; }],
    ['duplicate artifact identity', receipt => { receipt.artifacts[1].name = receipt.artifacts[0].name; }],
  ];
  for (const [label, mutate] of cases) {
    const receipt = structuredClone(full()); mutate(receipt);
    assert.throws(() => verifyOperationsCrewReceipt(reseal(receipt)), /artifact|Artifact/, label);
  }
});

test('resealed receipts must retain the exact supported checks in their declared departments', () => {
  const cases = [
    ['unsupported task replacement', receipt => { receipt.tasks[0].id = 'planning.not-a-supported-check'; }],
    ['missing task', receipt => { receipt.tasks.pop(); }],
    ['unexpected extra task', receipt => { receipt.tasks.push({ ...receipt.tasks[0], id: 'planning.extra' }); }],
    ['duplicate task', receipt => { receipt.tasks[1].id = receipt.tasks[0].id; }],
    ['department reassignment preserving counts', receipt => {
      const planning = receipt.tasks.find(task => task.department === 'planning');
      const procurement = receipt.tasks.find(task => task.department === 'procurement');
      planning.department = 'procurement'; procurement.department = 'planning';
    }],
  ];
  for (const [label, mutate] of cases) {
    const receipt = structuredClone(full()); mutate(receipt);
    assert.throws(() => verifyOperationsCrewReceipt(reseal(receipt)), /supported specialist checks|different department/, label);
  }
});

test('reordering and resealing a receipt cannot change the lowest-cost policy choice', () => {
  const receipt = structuredClone(full());
  [receipt.ranking[0], receipt.ranking[1]] = [receipt.ranking[1], receipt.ranking[0]];
  const forged = receipt.ranking[0].candidateId;
  receipt.decision.candidateId = forged; receipt.decision.recommendedCandidateId = forged;
  receipt.ranking.forEach(row => { row.selected = row.candidateId === forged; });
  const decision = receipt.artifacts.find(file => file.name === 'decision.json');
  decision.content = spatialEngineCanonical({ decision: receipt.decision, ranking: receipt.ranking, qualification: receipt.qualification }) + '\n';
  decision.bytes = Buffer.byteLength(decision.content); decision.sha256 = digest(decision.content);
  assert.throws(() => verifyOperationsCrewReceipt(reseal(receipt)), /decision contradicts/);
});

test('capabilities describe real local execution and the bounded sample fits the receipt limit', () => {
  const capabilities = operationsCrewCapabilities();
  assert.equal(capabilities.execution, 'deterministic-tools');
  assert.equal(capabilities.checksPerDepartment * capabilities.departments.length, 30);
  assert.equal(capabilities.modelCalls, 0); assert.equal(capabilities.externalActions, false);
  assert.equal(capabilities.limits.candidates, 3); assert.equal(capabilities.limits.jobsPerScenario, 100);
  assert.ok(Buffer.byteLength(spatialEngineCanonical(full())) < capabilities.limits.responseBytes);
});

test('the actual core executes inside the hosted worker memory and stack budget', { timeout: 20000 }, async () => {
  const moduleUrl = new URL('../../brainsnn-r3f-app/public/world/operations-crew.mjs', import.meta.url).href;
  const script = `const {parentPort,workerData}=require('node:worker_threads'); import(${JSON.stringify(moduleUrl)}).then(module=>{const result=module.runOperationsCrew(workerData);parentPort.postMessage({status:result.status,checks:result.tasks.length,valid:module.verifyOperationsCrewReceipt(result).valid});});`;
  const worker = new Worker(script, { eval: true, execArgv: [], workerData: small(), resourceLimits: { maxOldGenerationSizeMb: 128, stackSizeMb: 4 } });
  try {
    const result = await new Promise((resolve, reject) => { worker.once('message', resolve); worker.once('error', reject); worker.once('exit', code => { if (code) reject(Error('Worker exited with code ' + code)); }); });
    assert.deepEqual(result, { status: 'selected', checks: 30, valid: true });
  } finally { await worker.terminate(); }
});
