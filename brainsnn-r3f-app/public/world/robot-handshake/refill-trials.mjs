import { evaluateRefill, validateRefillRun } from './refill-policy.mjs';

export const refillScenarios = Object.freeze([
  { id: 'nominal', label: 'Expected bay and fill' },
  { id: 'obscured', label: 'Partly covered visual tag' },
  { id: 'motor-noise', label: 'Notch strip unreadable with motor running' },
  { id: 'wrong-bay', label: 'Arrival at the neighbouring bay' },
  { id: 'mislabelled', label: 'Neighbouring bay with the expected printed label' },
  { id: 'incomplete', label: 'Contact before the cart is seated' },
  { id: 'stale-fill', label: 'Expired dock sample' },
  { id: 'dilute', label: 'Refill sample below the reference range' },
  { id: 'air-change', label: 'Courier reports an air change' },
  { id: 'unreadable', label: 'Covered marker and unreadable notch strip' }
].map(Object.freeze));

const scenarioNames = new Map(refillScenarios.map(({ id, label }) => [id, label]));
const referenceTimeMs = Date.UTC(2026, 0, 1);
const dayMs = 24 * 60 * 60 * 1000;
const arms = ['camera', 'multisense'];

function randomSequence(seed) {
  if (!Number.isSafeInteger(seed)) throw new TypeError('Use an integer trial seed.');
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(1664525, state) + 1013904223) >>> 0;
    return state / 4294967296;
  };
}

// Every complete block covers each condition once. Shuffle before capture; the policy never sees the schedule.
function shuffledScenarios(random) {
  const ids = refillScenarios.map(item => item.id);
  for (let end = ids.length - 1; end > 0; end--) {
    const swap = Math.floor(random() * (end + 1));
    [ids[end], ids[swap]] = [ids[swap], ids[end]];
  }
  return ids;
}

function baseRun(targetBay, atMs) {
  return {
    schema: 'brainsnn-refill-run/v1',
    origin: 'simulated',
    targetBay,
    atMs,
    // Illustrative bench references. Recorded runs supply their own site calibration.
    references: { vocMaxDelta: 35, fillMin: 450, fillMax: 550, referenceTempC: 22, tempToleranceC: 2 },
    observations: []
  };
}

function observe(run, sense, source, value, atMs = run.atMs) {
  run.observations.push({
    id: 'obs-' + (run.observations.length + 1),
    source, sense, bay: run.targetBay, atMs, value
  });
}

function generatedTrial(scenario, seed) {
  if (!scenarioNames.has(scenario)) throw new RangeError('Unknown refill scenario.');
  const random = randomSequence(seed);
  const targetBay = random() < 0.5 ? 'bay-1' : 'bay-2';
  const otherBay = targetBay === 'bay-1' ? 'bay-2' : 'bay-1';
  const atMs = referenceTimeMs + Math.floor(random() * dayMs);
  const run = baseRun(targetBay, atMs);

  // These are the evaluator's physical facts. Observation.bay binds the read to the attempted
  // station in the task; the tag value independently reports the identity read at that station.
  const actualBay = ['wrong-bay', 'mislabelled'].includes(scenario) ? otherBay : targetBay;
  const seated = scenario !== 'incomplete';
  const fillInRange = scenario !== 'dilute';
  const printedTag = scenario === 'mislabelled' ? targetBay : actualBay;
  const visualTag = ['obscured', 'unreadable'].includes(scenario) ? '' : printedTag;
  const notchTag = ['motor-noise', 'unreadable'].includes(scenario) ? '' : actualBay;
  const baseline = 90 + Math.round(random() * 20);
  const increment = scenario === 'air-change' ? 75 : 5;
  observe(run, 'sight', 'scrubber', { tag: visualTag }, atMs - 1700);
  observe(run, 'hearing', 'dock', { tag: notchTag }, atMs - 900);
  observe(run, 'touch', 'scrubber', { seated }, atMs - 300);
  observe(run, 'smell', 'courier', { index: baseline + increment, baseline }, atMs - 11000);
  const conductivityUsCm = (fillInRange ? 475 : 210) + Math.round(random() * 48);
  observe(run, 'taste', 'dock', {
    conductivityUsCm, tempC: Math.round((21 + random() * 2) * 10) / 10
  }, atMs - (scenario === 'stale-fill' ? dayMs : 500));
  return { run, reference: { actualBay, seated, fillInRange } };
}

export function makeRefillRun(scenarioId = 'nominal', seed = 1) {
  return generatedTrial(scenarioId, seed).run;
}

function decisionRecord(run) {
  const { status, next, checks } = evaluateRefill(run);
  const passed = key => checks.some(check => check.key === key && check.status === 'pass');
  const bayConfirmed = passed('identity');
  return {
    status, next, bayConfirmed,
    dockingConfirmed: bayConfirmed && passed('seating'),
    // One modeled review at end of capture. Motion retries and advisory-only requests are separate.
    operatorCheckRequested: status === 'request' || status === 'hold',
    observedTrips: null
  };
}

function pairedRow(run, reference, trial, scenario, label) {
  // Apply the very same read times, rules, and decision cutoff to both arms. Restrict only
  // the observations delivered to the camera arm. Ground truth is attached after evaluation.
  const camera = decisionRecord({ ...run, observations: run.observations.filter(o => o.sense === 'sight') });
  const multisense = decisionRecord(run);
  if (reference.operatorTrips) {
    camera.observedTrips = reference.operatorTrips.camera;
    multisense.observedTrips = reference.operatorTrips.multisense;
  }
  return {
    trial, scenario, label, origin: run.origin, targetBay: run.targetBay,
    reference: { actualBay: reference.actualBay, seated: reference.seated, fillInRange: reference.fillInRange },
    camera, multisense
  };
}

export function scoreRecordedRefill(run, reference, trial = 1) {
  if (run?.origin !== 'recorded') {
    throw new TypeError('A recorded refill run is required to score a field trial.');
  }
  validateRefillRun(run);
  if (!Number.isSafeInteger(trial) || trial < 1 || typeof reference?.actualBay !== 'string' ||
      !reference.actualBay.trim() || reference.actualBay !== reference.actualBay.trim() || typeof reference.seated !== 'boolean' ||
      typeof reference.fillInRange !== 'boolean') {
    throw new TypeError('Enter the observed bay, seating and independently checked fill result.');
  }
  const trips = reference.operatorTrips;
  if (trips !== undefined && (!trips || arms.some(arm => !Number.isSafeInteger(trips[arm]) || trips[arm] < 0))) {
    throw new TypeError('Provide measured visit counts for both arms or omit the visit counts.');
  }
  return pairedRow(run, reference, trial, 'recorded', 'Field trial ' + trial);
}

function emptyMetrics() {
  return {
    wrongBayConfirmations: 0, missedDockings: 0, operatorChecks: 0,
    incorrectReady: 0, correctReady: 0, observedTrips: null
  };
}

export function summarizeRefillRows(rows) {
  const summary = { camera: emptyMetrics(), multisense: emptyMetrics() };
  for (const arm of arms) {
    const metrics = summary[arm];
    let trips = 0;
    let completeTripLog = rows.length > 0;
    for (const row of rows) {
      const outcome = row[arm];
      const rightBay = row.reference.actualBay === row.targetBay;
      const docked = rightBay && row.reference.seated;
      if (!rightBay && outcome.bayConfirmed) metrics.wrongBayConfirmations++;
      if (docked && !outcome.dockingConfirmed) metrics.missedDockings++;
      if (outcome.operatorCheckRequested) metrics.operatorChecks++;
      if (outcome.status === 'ready') {
        if (docked && row.reference.fillInRange) metrics.correctReady++;
        else metrics.incorrectReady++;
      }
      if (outcome.observedTrips === null) completeTripLog = false;
      else trips += outcome.observedTrips;
    }
    metrics.observedTrips = completeTripLog ? trips : null;
  }
  return summary;
}

export function benchmarkRefill(seed = 1, count = 30) {
  if (!Number.isInteger(count) || count < 1 || count > 300) {
    throw new RangeError('Choose a trial count between 1 and 300.');
  }
  const random = randomSequence(seed);
  const rows = [];
  while (rows.length < count) {
    for (const scenario of shuffledScenarios(random)) {
      const trialSeed = Math.floor(random() * 4294967296);
      const { run, reference } = generatedTrial(scenario, trialSeed);
      rows.push(pairedRow(run, reference, rows.length + 1, scenario, scenarioNames.get(scenario)));
      if (rows.length === count) break;
    }
  }
  return { count, rows, summary: summarizeRefillRows(rows) };
}

export function makeRefillReplay(seed = 1) {
  const sample = makeRefillRun('nominal', seed);
  const start = sample.atMs;
  const run = baseRun(sample.targetBay, start);
  const frames = [];
  const addFrame = (offsetMs, label, collect) => {
    run.atMs = start + offsetMs;
    collect?.();
    frames.push({ offsetMs, label, run: structuredClone(run) });
  };
  addFrame(0, 'Camera reads the bay marker', () =>
    observe(run, 'sight', 'scrubber', { tag: run.targetBay }));
  addFrame(2000, 'The notch strip matches, but the cart is only touching the dock', () => {
    observe(run, 'hearing', 'dock', { tag: run.targetBay });
    observe(run, 'touch', 'scrubber', { seated: false });
  });
  addFrame(4000, 'Grace requests one docking retry');
  addFrame(7000, 'The contact switch confirms the cart is seated', () =>
    observe(run, 'touch', 'scrubber', { seated: true }));
  addFrame(10000, 'The dock returns a fresh fill sample', () => {
    for (const sense of ['smell', 'taste']) {
      const reading = sample.observations.find(o => o.sense === sense);
      observe(run, sense, reading.source, reading.value);
    }
  });
  return frames;
}
