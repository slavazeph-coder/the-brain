/** Thirty bounded deterministic checks over actual, shared operational simulations. */
import { exampleScenario, normalizeScenario, compileScenario, ENGINE_VERSION } from './operations-model.mjs';
import { createBundle, exportStudy, exportTables, validateObservations, parseObservationCsv,
  validateSpaceBinding, digest } from './operations-review.mjs';
import { spatialEngineCanonical, spatialEngineHash, SpatialEngineError } from './spatial-engine.mjs';

export const OPERATIONS_CREW_VERSION = '1.0.0';
export const OPERATIONS_CREW_REQUEST_SCHEMA = 'brainsnn.operations-crew.request.v1';
export const OPERATIONS_CREW_RECEIPT_SCHEMA = 'brainsnn.operations-crew.receipt.v1';
export const OPERATIONS_CREW_LIMITS = Object.freeze({ requestBytes: 1024 * 1024, responseBytes: 4 * 1024 * 1024,
  candidates: 3, seeds: 3, jobsPerScenario: 100, observationBytes: 128 * 1024, observationRows: 500,
  specialistChecks: 30, simulationRuns: 30, recommendedWorkerDeadlineMs: 8000 });
export const OPERATIONS_CREW_DEPARTMENTS = Object.freeze(['planning', 'procurement', 'production', 'quality', 'maintenance', 'logistics']);
export const OPERATIONS_CREW_ALLOWED_CHANGES = Object.freeze([
  'rack.lanes', 'rack.levels', 'rack.depth', 'rack.laneSpacingM', 'rack.bayDepthM', 'rack.levelHeightM', 'rack.shuttleType',
  'equipment.shuttles', 'equipment.lifts', 'equipment.shuttleSpeedMps', 'equipment.liftSpeedMps',
  'equipment.loadSeconds', 'equipment.transferSeconds', 'equipment.exitSeconds', 'equipment.bufferCapacity', 'equipment.transferCarSeconds',
  'costs.shuttle', 'costs.lift', 'costs.station', 'closures', 'spaceBinding.offsetX', 'spaceBinding.offsetZ',
]);
const SUPPORTED_CHECKS = new Map(Object.entries({
  planning: ['same-workload', 'target', 'repeat-range', 'backlog', 'decision'],
  procurement: ['capital', 'increment', 'currency', 'budget', 'tradeoffs'],
  production: ['throughput-change', 'queue', 'occupancy', 'lead-time', 'deadlock'],
  quality: ['provenance', 'coverage', 'error', 'holdout', 'completion'],
  maintenance: ['closures', 'experiment', 'throughput', 'backlog', 'nonprogress'],
  logistics: ['flow', 'loaded-travel', 'empty-travel', 'buffers', 'site-fit'],
}).flatMap(([department, ids]) => ids.map(id => [`${department}.${id}`, department])));
const ENGINE = Object.freeze({ id: 'brainsnn-operations-crew', version: OPERATIONS_CREW_VERSION });
const encoder = new TextEncoder();
const bytes = value => encoder.encode(value).length;
const plain = value => value !== null && typeof value === 'object' && !Array.isArray(value)
  && [Object.prototype, null].includes(Object.getPrototypeOf(value));
const hash = spatialEngineHash;
const canonical = spatialEngineCanonical;
const copy = value => JSON.parse(canonical(value));
const average = values => values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : null;
const min = values => values.length ? Math.min(...values) : null;
const max = values => values.length ? Math.max(...values) : null;
const at = (value, path) => path.split('.').reduce((object, key) => object?.[key], value) ?? null;
const cost = scenario => scenario.equipment.shuttles * scenario.costs.shuttle + scenario.equipment.lifts * scenario.costs.lift + scenario.costs.station;

export class OperationsCrewError extends Error {
  constructor(code, message, status = 400) { super(message); this.name = 'OperationsCrewError'; this.code = code; this.status = status; }
}
const fail = (message, code = 'invalid_request', status = 400) => { throw new OperationsCrewError(code, message, status); };
const check = (condition, message) => { if (!condition) fail(message); };
const budget = (condition, message) => { if (!condition) fail(message, 'budget_exceeded', 413); };
function object(value, label, allowed, required = allowed) {
  check(plain(value), `${label} must be a plain JSON object.`);
  check(Object.keys(value).every(key => allowed.includes(key)) && required.every(key => Object.hasOwn(value, key)), `${label} has missing or unsupported fields.`);
}
function text(value, label, limit = 200) {
  check(typeof value === 'string' && value.trim().length && value.trim() === value && value.length <= limit
    && !/[\u0000-\u001f\u007f-\u009f]/u.test(value), `${label} must be bounded, nonempty text without control characters or outer whitespace.`);
}
function id(value, label) {
  check(typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,79}$/.test(value), `${label} must be a bounded identifier.`);
}
function number(value, label, lo = 0, hi = 1e9, integer = false) {
  check(typeof value === 'number' && Number.isFinite(value) && value >= lo && value <= hi && (!integer || Number.isSafeInteger(value)),
    `${label} must be ${integer ? 'an integer' : 'a finite number'} from ${lo} to ${hi}.`);
}
function safely(fn) {
  try { return fn(); }
  catch (error) {
    if (error instanceof OperationsCrewError) throw error;
    if (error instanceof SpatialEngineError) throw new OperationsCrewError(error.code, error.message, error.status);
    throw new OperationsCrewError('invalid_request', String(error?.message || 'Invalid operations input.').slice(0, 400));
  }
}

function scenario(value, label) {
  object(value, label, ['schema', 'id', 'name', 'kind', 'origin', 'rack', 'equipment', 'demand', 'horizonSeconds', 'closures', 'costs', 'parameterSources', 'spaceBinding'],
    ['schema', 'id', 'name', 'kind', 'origin', 'rack', 'equipment', 'demand', 'horizonSeconds', 'closures', 'costs']);
  id(value.id, `${label}.id`); text(value.name, `${label}.name`);
  object(value.rack, `${label}.rack`, ['lanes', 'levels', 'depth', 'laneSpacingM', 'bayDepthM', 'levelHeightM', 'shuttleType']);
  object(value.equipment, `${label}.equipment`, ['shuttles', 'lifts', 'shuttleSpeedMps', 'liftSpeedMps', 'loadSeconds', 'transferSeconds', 'exitSeconds', 'bufferCapacity', 'transferCarSeconds']);
  object(value.demand, `${label}.demand`, ['jobs', 'interarrivalSeconds', 'jitter', 'storageFraction', 'initialInventory']);
  object(value.costs, `${label}.costs`, ['currency', 'shuttle', 'lift', 'station']);
  budget(value.demand.jobs <= OPERATIONS_CREW_LIMITS.jobsPerScenario, 'Operations Crew supports at most 100 jobs per scenario.');
  if (Array.isArray(value.closures)) value.closures.forEach(row => object(row, `${label}.closure`, ['resourceId', 'startSeconds', 'endSeconds']));
  if (value.parameterSources !== undefined) {
    check(plain(value.parameterSources), 'Parameter sources must be an object.');
    for (const source of Object.values(value.parameterSources)) {
      object(source, 'Parameter source', ['kind', 'reference', 'unit', 'value', 'sourceSha256', 'canonicalSourceSha256', 'samples'], ['kind', 'reference', 'unit']);
      text(source.reference, 'Parameter source reference'); text(source.unit, 'Parameter source unit', 40);
    }
  }
  if (value.spaceBinding !== undefined) {
    object(value.spaceBinding, 'Space binding', ['schema', 'sourceText', 'sourceSha256', 'widthM', 'depthM', 'offsetX', 'offsetZ', 'obstacles', 'qualification']);
    check(Array.isArray(value.spaceBinding.obstacles), 'Space obstacles must be an array.');
    value.spaceBinding.obstacles.forEach(row => object(row, 'Space obstacle', ['id', 'x', 'z', 'w', 'd', 'h']));
  }
  const normalized = normalizeScenario(value);
  // Canonical request snapshots sort keys. The legacy binding checks these
  // ordered records byte-for-byte, so restore its documented field order only.
  if (normalized.spaceBinding) normalized.spaceBinding.obstacles = normalized.spaceBinding.obstacles.map(({ id, x, z, w, d, h }) => ({ id, x, z, w, d, h }));
  // Compilation validates resource references; reviewed geometry retains its own evidence gate.
  compileScenario(normalized); validateSpaceBinding(normalized);
  return normalized;
}

/** Cheap bounded preflight. Returns retained input bytes as a fresh JSON snapshot; does not simulate. */
export function validateOperationsCrewRequest(value) {
  return safely(() => {
    const encoded = canonical(value);
    budget(bytes(encoded) <= OPERATIONS_CREW_LIMITS.requestBytes, 'Operations Crew requests must fit within 1 MiB.');
    const request = JSON.parse(encoded);
    object(request, 'Request', ['schema', 'operation', 'input', 'acquisition']);
    check(request.schema === OPERATIONS_CREW_REQUEST_SCHEMA && request.operation === 'compare-and-review', 'Use an Operations Crew compare-and-review request v1.');
    object(request.acquisition, 'Acquisition', ['source']);
    object(request.acquisition.source, 'Source', ['kind', 'name', 'sha256']);
    const source = request.acquisition.source;
    text(source.name, 'Source name', 160);
    check(source.kind === 'input-json' && typeof source.sha256 === 'string' && /^[a-f0-9]{64}$/.test(source.sha256), 'Retain an input-json source with a lowercase SHA-256 digest.');
    check(source.sha256 === hash(request.input), 'Source digest does not match the canonical Operations Crew input.');
    const input = request.input;
    object(input, 'Input', ['baseline', 'candidates', 'seeds', 'target', 'policy', 'owner', 'observations', 'outage'],
      ['baseline', 'candidates', 'seeds', 'target', 'policy', 'owner']);
    budget(Array.isArray(input.candidates) && input.candidates.length >= 1 && input.candidates.length <= OPERATIONS_CREW_LIMITS.candidates, 'Use one to three candidate scenarios.');
    budget(Array.isArray(input.seeds) && input.seeds.length >= 1 && input.seeds.length <= OPERATIONS_CREW_LIMITS.seeds, 'Use one to three repeat seeds.');
    input.seeds.forEach(seed => number(seed, 'Seed', 0, 2147483647, true));
    check(new Set(input.seeds).size === input.seeds.length, 'Repeat seeds must be unique.');
    const baseline = scenario(input.baseline, 'Baseline'), candidates = input.candidates.map((value, index) => scenario(value, `Candidate ${index + 1}`));
    check(new Set(candidates.map(value => value.id)).size === candidates.length && candidates.every(value => value.id !== baseline.id), 'Baseline and candidate IDs must be distinct.');
    for (const candidate of candidates) {
      check(candidate.kind === baseline.kind && candidate.horizonSeconds === baseline.horizonSeconds && hash(candidate.demand) === hash(baseline.demand), 'Comparisons require the same operation, demand, inventory and reporting horizon.');
      check(candidate.costs.currency === baseline.costs.currency, 'Compared equipment costs must use the same currency; no exchange rate is inferred.');
      check((candidate.spaceBinding?.sourceSha256 ?? null) === (baseline.spaceBinding?.sourceSha256 ?? null), 'Every candidate must retain the same reviewed-space reference as the baseline.');
    }
    object(input.target, 'Target', ['minimumThroughputPerHour']);
    number(input.target.minimumThroughputPerHour, 'Minimum throughput', 0, 1e6);
    object(input.owner, 'Decision owner', ['id', 'name']); id(input.owner.id, 'Owner ID'); text(input.owner.name, 'Owner name', 120);
    const policy = input.policy;
    object(policy, 'Policy', ['mode', 'currency', 'maxCapitalCost', 'maxAdditionalCost', 'maxChangedFields', 'maxLiftDelta', 'maxShuttleDelta', 'allowedChanges']);
    check(['select-within-limits', 'recommend-only'].includes(policy.mode), 'Use a documented selection policy.');
    check(typeof policy.currency === 'string' && /^[A-Z]{3}$/.test(policy.currency), 'Policy currency must be three uppercase letters.');
    number(policy.maxCapitalCost, 'Maximum capital cost'); number(policy.maxAdditionalCost, 'Maximum additional cost');
    number(policy.maxChangedFields, 'Maximum changed fields', 0, 32, true);
    number(policy.maxLiftDelta, 'Maximum lift count change', 0, 4, true); number(policy.maxShuttleDelta, 'Maximum shuttle count change', 0, 16, true);
    check(Array.isArray(policy.allowedChanges) && policy.allowedChanges.length <= OPERATIONS_CREW_ALLOWED_CHANGES.length
      && new Set(policy.allowedChanges).size === policy.allowedChanges.length
      && policy.allowedChanges.every(path => OPERATIONS_CREW_ALLOWED_CHANGES.includes(path)), 'Policy contains unsupported or repeated parameter paths.');
    if (input.observations !== undefined) {
      const observations = input.observations;
      object(observations, 'Observations', ['candidateId', 'seed', 'reference', 'csv']);
      check(candidates.some(candidate => candidate.id === observations.candidateId) && input.seeds.includes(observations.seed), 'Observations must name a retained candidate and seed.');
      text(observations.reference, 'Observation reference');
      check(typeof observations.csv === 'string' && observations.csv.length > 0, 'Supply observation CSV bytes.');
      budget(bytes(observations.csv) <= OPERATIONS_CREW_LIMITS.observationBytes, 'Observation CSV exceeds 128 KiB.');
      const rows = parseObservationCsv(observations.csv);
      budget(rows.length <= OPERATIONS_CREW_LIMITS.observationRows, 'Observation CSV exceeds 500 rows.');
    }
    if (input.outage !== undefined) {
      const outage = input.outage;
      object(outage, 'Outage experiment', ['candidateId', 'resourceId', 'startSeconds', 'endSeconds']);
      const candidate = candidates.find(value => value.id === outage.candidateId);
      check(candidate, 'Outage experiment must name a retained candidate.');
      check(compileScenario(candidate).resources.some(resource => resource.id === outage.resourceId), 'Outage resource is absent from the candidate.');
      number(outage.startSeconds, 'Outage start', 0, candidate.horizonSeconds);
      number(outage.endSeconds, 'Outage end', 0, candidate.horizonSeconds);
      check(outage.endSeconds > outage.startSeconds, 'Outage must end after its start.');
      budget(candidate.closures.length < 40, 'Leave room for the extra outage interval within the scenario closure budget.');
    }
    return request;
  });
}

export function operationsCrewCapabilities() {
  return { schema: 'brainsnn.operations-crew.capabilities.v1', engine: { ...ENGINE }, simulationEngine: ENGINE_VERSION,
    requestSchema: OPERATIONS_CREW_REQUEST_SCHEMA, receiptSchema: OPERATIONS_CREW_RECEIPT_SCHEMA,
    operation: 'compare-and-review', execution: 'deterministic-tools', departments: [...OPERATIONS_CREW_DEPARTMENTS],
    checksPerDepartment: 5, limits: { ...OPERATIONS_CREW_LIMITS }, allowedChanges: [...OPERATIONS_CREW_ALLOWED_CHANGES],
    templates: ['warehouse', 'service-delivery'], modelCalls: 0, externalActions: false,
    qualifications: ['Finite-horizon scenarios with entered geometry, timings, demand and cost.',
      'Thirty computed checks share simulator output; they are not thirty LLM runs.',
      'A local simulation choice does not issue an order, dispatch equipment or establish field accuracy.'] };
}

export function sampleOperationsCrewRequest() {
  const baseline = exampleScenario(); baseline.id = 'baseline-one-lift'; baseline.name = 'Authored baseline: one lift';
  const candidates = [1, 2, 3].map(lifts => ({ ...copy(baseline), id: `candidate-${lifts}-lifts`, name: `${lifts} lift${lifts === 1 ? '' : 's'}`,
    equipment: { ...baseline.equipment, lifts } }));
  const input = { baseline, candidates, seeds: [11, 23, 37], target: { minimumThroughputPerHour: 100 },
    policy: { mode: 'select-within-limits', currency: 'CAD', maxCapitalCost: 500000, maxAdditionalCost: 200000,
      maxChangedFields: 1, maxLiftDelta: 2, maxShuttleDelta: 0, allowedChanges: ['equipment.lifts'] },
    owner: { id: 'authored-operations-owner', name: 'Authored example owner' },
    outage: { candidateId: 'candidate-2-lifts', resourceId: 'lift-1', startSeconds: 0, endSeconds: 600 } };
  return { schema: OPERATIONS_CREW_REQUEST_SCHEMA, operation: 'compare-and-review', input,
    acquisition: { source: { kind: 'input-json', name: 'operations-crew-input.json', sha256: hash(input) } } };
}

function changesBetween(baseline, candidate) {
  return OPERATIONS_CREW_ALLOWED_CHANGES.filter(path => hash(at(baseline, path)) !== hash(at(candidate, path)))
    .map(path => ({ path, before: at(baseline, path), after: at(candidate, path) }));
}
function policyFor(baseline, candidate, policy) {
  const changes = changesBetween(baseline, candidate), capitalCost = cost(candidate), additionalCost = capitalCost - cost(baseline), blockers = [];
  if (candidate.costs.currency !== policy.currency) blockers.push('currency-mismatch');
  if (capitalCost > policy.maxCapitalCost) blockers.push('capital-cost-limit');
  if (additionalCost > policy.maxAdditionalCost) blockers.push('additional-cost-limit');
  if (changes.length > policy.maxChangedFields) blockers.push('changed-field-limit');
  if (changes.some(change => !policy.allowedChanges.includes(change.path))) blockers.push('change-not-allowed');
  if (Math.abs(candidate.equipment.lifts - baseline.equipment.lifts) > policy.maxLiftDelta) blockers.push('lift-change-limit');
  if (Math.abs(candidate.equipment.shuttles - baseline.equipment.shuttles) > policy.maxShuttleDelta) blockers.push('shuttle-change-limit');
  return { capitalCost, additionalCost, changes, policyBlockers: blockers, withinPolicy: blockers.length === 0 };
}
function rank(input, bundles) {
  const baseline = normalizeScenario(input.baseline);
  const rows = bundles.map((bundle, index) => {
    const candidate = bundle.report.candidateRuns[0].scenario, runs = bundle.report.candidateRuns;
    const minimumThroughputPerHour = min(runs.map(run => run.metrics.throughputPerHour));
    const deadlockedSeeds = runs.filter(run => run.deadlock !== null).map(run => run.seed);
    const meetsTarget = minimumThroughputPerHour >= input.target.minimumThroughputPerHour && deadlockedSeeds.length === 0;
    const policy = policyFor(baseline, candidate, input.policy);
    return { index, candidateId: candidate.id, name: candidate.name, currency: candidate.costs.currency, ...policy,
      minimumThroughputPerHour, meanThroughputPerHour: bundle.report.candidate.throughputPerHour,
      maximumThroughputPerHour: max(runs.map(run => run.metrics.throughputPerHour)),
      maximumUnfinished: max(runs.map(run => run.metrics.unfinished)), meanUnfinished: bundle.report.candidate.unfinished,
      meetsTarget, deadlockedSeeds, eligible: meetsTarget && policy.withinPolicy, selected: false,
      sourceSha256: bundle.sourceSha256, reportSha256: bundle.reportSha256 };
  });
  rows.sort((a, b) => Number(b.eligible) - Number(a.eligible) || Number(b.meetsTarget) - Number(a.meetsTarget)
    || (a.meetsTarget && b.meetsTarget ? a.capitalCost - b.capitalCost : 0)
    || b.minimumThroughputPerHour - a.minimumThroughputPerHour || a.maximumUnfinished - b.maximumUnfinished || a.capitalCost - b.capitalCost || a.index - b.index);
  return rows;
}
function decide(input, ranking) {
  // Recompute the choice independently of a retained ranking's presentation order.
  const feasible = ranking.filter(row => row.meetsTarget), eligible = ranking.filter(row => row.eligible)
    .sort((a, b) => a.capitalCost - b.capitalCost || b.minimumThroughputPerHour - a.minimumThroughputPerHour
      || a.maximumUnfinished - b.maximumUnfinished || a.index - b.index)[0];
  const state = !feasible.length ? 'no_feasible_option' : !eligible || input.policy.mode === 'recommend-only' ? 'hold' : 'selected';
  const reason = state === 'no_feasible_option' ? 'No candidate meets the target in every repeat without simulated deadlock.'
    : !eligible ? 'Target-feasible candidates exceed the entered currency, cost or change policy.'
      : input.policy.mode === 'recommend-only' ? 'The policy allows recommendations only; no configuration was automatically selected.'
        : 'Selected the lowest entered equipment cost meeting the throughput target in every repeat within the declared policy.';
  return { state, candidateId: state === 'selected' ? eligible.candidateId : null, recommendedCandidateId: eligible?.candidateId ?? null,
    reason, owner: copy(input.owner), automaticSelection: state === 'selected', externalAction: false,
    scope: 'Local simulated configuration selection; no purchase, MES write, work order or physical dispatch.' };
}

function aggregateResources(runs) {
  const grouped = new Map();
  for (const run of runs) for (const resource of run.resources) {
    if (!grouped.has(resource.id)) grouped.set(resource.id, { id: resource.id, kind: resource.kind, capacity: resource.capacity, values: [] });
    grouped.get(resource.id).values.push(resource);
  }
  return [...grouped.values()].map(({ id, kind, capacity, values }) => ({ id, kind, capacity,
    meanQueueSeconds: average(values.map(value => value.queueSeconds)), maximumQueue: max(values.map(value => value.maxQueue)),
    meanUtilization: average(values.map(value => value.utilization)), maximumUtilization: max(values.map(value => value.utilization)),
    meanProductiveUtilization: average(values.map(value => value.productiveUtilization)),
    meanBlockedSeconds: average(values.map(value => value.blockedSeconds)), maximumInUse: max(values.map(value => value.maxInUse)),
    meanUnavailableSeconds: average(values.map(value => value.unavailableSeconds)) }));
}

function checksFor({ input, inputSha256, bundles, ranking, decision, observations, outage }) {
  const tasks = [], inputRef = `input:${inputSha256}`, allRefs = bundles.map(bundle => `report:${bundle.reportSha256}`);
  const focus = ranking.find(row => row.candidateId === decision.candidateId) ?? ranking[0], bundle = bundles[focus.index];
  const report = bundle.report, runs = report.candidateRuns, scenario = runs[0].scenario, resourceRows = aggregateResources(runs);
  const focusRefs = [`report:${bundle.reportSha256}`];
  const add = (department, suffix, title, status, finding, metrics, evidenceRefs) => tasks.push({
    id: `${department}.${suffix}`, department, title, status, finding, metrics, evidenceRefs,
  });
  const comparisons = (fn) => ranking.map(row => ({ candidateId: row.candidateId, ...fn(row, bundles[row.index].report) }));
  const obsRefs = observations ? [`observations:${observations.sourceSha256}`, `report:${observations.reportSha256}`] : [inputRef];
  const outageRefs = outage ? [`report:${outage.reportSha256}`, inputRef] : [inputRef];

  add('planning', 'same-workload', 'Freeze the compared workload', 'computed', 'Every comparison retains identical demand, inventory, repeat seeds and reporting horizon.',
    { jobs: input.baseline.demand.jobs, horizonSeconds: input.baseline.horizonSeconds, seeds: input.seeds, candidates: bundles.length, demandSha256: hash(input.baseline.demand) }, [inputRef, ...allRefs]);
  add('planning', 'target', 'Check throughput in every repeat', ranking.some(row => row.meetsTarget) ? 'computed' : 'blocked',
    'A candidate meets the target only when its minimum repeated throughput reaches the target without deadlock.',
    { targetPerHour: input.target.minimumThroughputPerHour, candidates: comparisons(row => ({ minimumPerHour: row.minimumThroughputPerHour, meetsTarget: row.meetsTarget, deadlockedSeeds: row.deadlockedSeeds })) }, allRefs);
  add('planning', 'repeat-range', 'Measure variation between repeats', 'computed', 'The spread describes these seeded experiments; it is not a statistical confidence interval or a forecast.',
    { candidates: comparisons(row => ({ minimumPerHour: row.minimumThroughputPerHour, meanPerHour: row.meanThroughputPerHour, maximumPerHour: row.maximumThroughputPerHour, spreadPerHour: row.maximumThroughputPerHour - row.minimumThroughputPerHour })) }, allRefs);
  add('planning', 'backlog', 'Keep unfinished work visible', 'computed', 'Completed-job performance is reported alongside work still unfinished at the reporting horizon.',
    { candidates: comparisons((row, value) => ({ maximumUnfinished: row.maximumUnfinished, meanUnfinished: row.meanUnfinished, notArrived: value.candidate.notArrived })) }, allRefs);
  add('planning', 'decision', 'Apply the selection policy', decision.state === 'selected' ? 'computed' : 'blocked', decision.reason,
    { state: decision.state, selected: decision.candidateId, recommended: decision.recommendedCandidateId, ownerId: input.owner.id, policyMode: input.policy.mode }, [inputRef, ...allRefs]);

  add('procurement', 'capital', 'Calculate entered equipment cost', 'computed', 'Capital totals use declared vehicle, lift and station costs; tooling, tax, financing and lifecycle costs are not inferred.',
    { candidates: comparisons((row, value) => { const s = value.candidateRuns[0].scenario; return { currency: row.currency,
      shuttleCost: s.equipment.shuttles * s.costs.shuttle, liftCost: s.equipment.lifts * s.costs.lift, stationCost: s.costs.station, total: row.capitalCost }; }) }, [inputRef, ...allRefs]);
  add('procurement', 'increment', 'Calculate incremental capital', 'computed', 'Each alternative is compared with the same entered baseline cost.',
    { baselineCapitalCost: cost(input.baseline), candidates: comparisons(row => ({ additionalCost: row.additionalCost, additionalPercent: cost(input.baseline) === 0 ? null : row.additionalCost / cost(input.baseline) * 100 })) }, [inputRef]);
  add('procurement', 'currency', 'Match policy currency', ranking.every(row => row.currency === input.policy.currency) ? 'computed' : 'blocked',
    'No currency conversion is performed. A different policy currency prevents selection.',
    { policyCurrency: input.policy.currency, scenarioCurrency: input.baseline.costs.currency, matches: ranking.every(row => row.currency === input.policy.currency) }, [inputRef]);
  add('procurement', 'budget', 'Check capital and change limits', ranking.some(row => row.withinPolicy) ? 'computed' : 'blocked',
    'Every allowed edit, fleet-count delta, total-cost limit and incremental-cost limit is checked before selection.',
    { candidates: comparisons(row => ({ withinPolicy: row.withinPolicy, blockers: row.policyBlockers, changes: row.changes })) }, [inputRef]);
  const frontier = ranking.filter(a => !ranking.some(b => b.candidateId !== a.candidateId && b.capitalCost <= a.capitalCost
    && b.minimumThroughputPerHour >= a.minimumThroughputPerHour && b.maximumUnfinished <= a.maximumUnfinished
    && (b.capitalCost < a.capitalCost || b.minimumThroughputPerHour > a.minimumThroughputPerHour || b.maximumUnfinished < a.maximumUnfinished)));
  add('procurement', 'tradeoffs', 'Expose cost and throughput tradeoffs', 'computed', 'Non-dominated alternatives are identified among the supplied candidates; this is not a global optimum.',
    { nondominatedCandidateIds: frontier.map(row => row.candidateId), compared: ranking.length }, [inputRef, ...allRefs]);

  add('production', 'throughput-change', 'Measure paired throughput change', 'computed', 'Changes are measured against paired baseline runs using the same workload.',
    { candidates: comparisons((row, value) => ({ baselinePerHour: value.baseline.throughputPerHour, candidatePerHour: value.candidate.throughputPerHour, changePerHour: value.delta.throughputPerHour,
      changePercent: value.baseline.throughputPerHour === 0 ? null : value.delta.throughputPerHour / value.baseline.throughputPerHour * 100 })) }, allRefs);
  add('production', 'queue', 'Find accumulated waiting pressure', 'computed', 'Resources are ranked by mean accumulated job waiting across repeats. Waiting pressure alone does not prove a causal bottleneck.',
    { candidateId: focus.candidateId, resources: [...resourceRows].sort((a, b) => b.meanQueueSeconds - a.meanQueueSeconds || a.id.localeCompare(b.id)).slice(0, 5) }, focusRefs);
  add('production', 'occupancy', 'Separate productive and blocked occupancy', 'computed', 'Utilization includes declared capacity; productive occupancy excludes equipment held while waiting downstream.',
    { candidateId: focus.candidateId, resources: [...resourceRows].sort((a, b) => b.meanProductiveUtilization - a.meanProductiveUtilization || a.id.localeCompare(b.id)).slice(0, 5) }, focusRefs);
  add('production', 'lead-time', 'Report completed-job lead times', 'computed', 'Lead-time statistics cover completed jobs only; each repeat retains its completed and unfinished counts.',
    { candidateId: focus.candidateId, repeats: runs.map(run => ({ seed: run.seed, completed: run.metrics.completed, unfinished: run.metrics.unfinished, meanSeconds: run.metrics.meanLeadSeconds, p95Seconds: run.metrics.p95LeadSeconds })) }, focusRefs);
  add('production', 'deadlock', 'Detect simulated nonprogress', ranking.some(row => row.deadlockedSeeds.length) ? 'blocked' : 'computed',
    'Reported deadlocks come from the event simulator; horizon backlog is not relabelled as deadlock.',
    { candidates: comparisons((row, value) => ({ deadlocks: value.candidateRuns.filter(run => run.deadlock !== null).map(run => ({ seed: run.seed, type: run.deadlock.type, time: run.deadlock.time, jobs: run.deadlock.jobs })) })) }, allRefs);

  add('quality', 'provenance', 'Audit declared parameter evidence', 'computed', 'Source hashes bind the supplied input. Parameter evidence labels remain declarations and do not establish physical accuracy.',
    { inputJsonVerified: true, scenarios: [input.baseline, ...input.candidates].map(s => ({ id: s.id, origin: s.origin,
      sources: Object.entries(s.parameterSources ?? {}).map(([parameter, source]) => ({ parameter, kind: source.kind, reference: source.reference, sourceSha256: source.sourceSha256 ?? null })) })) }, [inputRef]);
  add('quality', 'coverage', 'Match held-out observation records', !observations ? 'unavailable' : observations.missing.length || observations.extra.length ? 'blocked' : 'computed',
    !observations ? 'No observation CSV was supplied; field-data coverage cannot be checked.' : 'Missing and extra jobs remain visible rather than being silently discarded.',
    observations ? { candidateId: input.observations.candidateId, seed: observations.runSeed, matched: observations.matched, missing: observations.missing, extra: observations.extra } : { reason: 'observations-required' }, obsRefs);
  add('quality', 'error', 'Measure paired timing errors', observations?.metrics.pairedCompletions ? 'computed' : 'unavailable',
    observations?.metrics.pairedCompletions ? 'Timing errors compare supplied completed-job records with the named simulated repeat.' : 'Paired completed-job observations are required to calculate timing errors.',
    observations ? observations.metrics : { reason: 'observations-required' }, obsRefs);
  add('quality', 'holdout', 'Check for calibration-data reuse', observations ? 'computed' : 'unavailable',
    observations ? 'The CSV reference, original bytes and canonical records were checked against calibration sources. A distinct file does not prove independent collection.' : 'No held-out CSV was supplied; independence is not asserted.',
    observations ? { sourceSha256: observations.sourceSha256, canonicalSourceSha256: observations.canonicalSourceSha256, role: observations.role, calibrationReuseDetected: false, independentCollectionVerified: false } : { reason: 'observations-required' }, obsRefs);
  add('quality', 'completion', 'Compare observed completion and unfinished work', observations ? 'computed' : 'unavailable',
    observations ? 'Observed totals are retained with simulated totals and unmatched records; they do not confer a physical pass.' : 'Observed completion and unfinished work are unavailable without source records.',
    observations ? { observedCompleted: observations.metrics.observedCompleted, observedUnfinished: observations.rows.filter(row => row.completedSeconds === null).length,
      simulatedCompleted: observations.metrics.simulatedCompleted, matched: observations.matched, unpairedRecords: observations.rows.length - observations.metrics.pairedCompletions } : { reason: 'observations-required' }, obsRefs);

  add('maintenance', 'closures', 'Inventory declared unavailability', 'computed', 'The simulator treats entered closures as non-preemptive: acquired operations finish before new acquisitions wait.',
    { candidateId: focus.candidateId, closures: scenario.closures, resources: resourceRows.filter(resource => resource.meanUnavailableSeconds > 0).map(resource => ({ id: resource.id, meanUnavailableSeconds: resource.meanUnavailableSeconds })) }, [inputRef, ...focusRefs]);
  add('maintenance', 'experiment', 'Bind a resource-outage experiment', outage ? 'computed' : 'unavailable',
    outage ? 'The supplied resource and outage interval were replayed against the same candidate and demand.' : 'No outage experiment was requested; no failure prediction is invented.',
    outage ? { candidateId: input.outage.candidateId, resourceId: input.outage.resourceId, startSeconds: input.outage.startSeconds, endSeconds: input.outage.endSeconds, seeds: input.seeds } : { reason: 'outage-experiment-required' }, outageRefs);
  add('maintenance', 'throughput', 'Measure outage throughput impact', outage ? 'computed' : 'unavailable',
    outage ? 'This is the simulated impact of entered unavailability, not a failure forecast or maintenance prescription.' : 'Outage throughput impact requires a declared experiment.',
    outage ? { beforePerHour: outage.baseline.throughputPerHour, afterPerHour: outage.candidate.throughputPerHour, changePerHour: outage.delta.throughputPerHour } : { reason: 'outage-experiment-required' }, outageRefs);
  add('maintenance', 'backlog', 'Measure outage backlog impact', outage ? 'computed' : 'unavailable',
    outage ? 'The paired outage comparison retains unfinished work at the same reporting horizon.' : 'Outage backlog impact requires a declared experiment.',
    outage ? { before: outage.baseline.unfinished, after: outage.candidate.unfinished, change: outage.delta.unfinished, maximumAfter: outage.maximumUnfinished } : { reason: 'outage-experiment-required' }, outageRefs);
  add('maintenance', 'nonprogress', 'Check outage nonprogress', !outage ? 'unavailable' : outage.deadlockedSeeds.length ? 'blocked' : 'computed',
    outage ? 'Deadlocked repeats are retained even if other repeats complete; no external work order is generated.' : 'No resource failure, recovery result or work order is inferred.',
    outage ? { deadlockedSeeds: outage.deadlockedSeeds, seeds: input.seeds, workOrderIssued: false } : { reason: 'outage-experiment-required' }, outageRefs);

  const conservation = bundles.flatMap(value => value.report.candidateRuns.map(run => ({ candidateId: run.scenario.id, seed: run.seed,
    jobs: run.jobs.length, arrived: run.metrics.arrived, completed: run.metrics.completed, unfinished: run.metrics.unfinished, notArrived: run.metrics.notArrived,
    conserved: run.metrics.arrived === run.metrics.completed + run.metrics.unfinished && run.jobs.length === run.metrics.arrived + run.metrics.notArrived })));
  add('logistics', 'flow', 'Account for every simulated job', conservation.every(row => row.conserved) ? 'computed' : 'blocked',
    'Job conservation checks account for completed, unfinished and not-yet-arrived work in every candidate repeat.', { repeats: conservation }, allRefs);
  add('logistics', 'loaded-travel', 'Measure loaded travel', 'computed', 'Distances come from actual simulated motion segments within the reporting window.',
    { candidates: comparisons((row, value) => ({ meanMetres: value.candidate.loadedM, baselineMetres: value.baseline.loadedM, changeMetres: value.delta.loadedM })) }, allRefs);
  add('logistics', 'empty-travel', 'Measure empty repositioning', 'computed', 'Empty movement is reported separately from carried loads; distance is not an energy estimate.',
    { candidates: comparisons((row, value) => ({ meanMetres: value.candidate.emptyM, baselineMetres: value.baseline.emptyM,
      emptyFraction: value.candidate.emptyM + value.candidate.loadedM === 0 ? null : value.candidate.emptyM / (value.candidate.emptyM + value.candidate.loadedM) })) }, allRefs);
  add('logistics', 'buffers', 'Check finite-buffer pressure', 'computed', 'Declared buffer capacities, maximum occupancy and queue pressure are taken from the event records.',
    { candidateId: focus.candidateId, buffers: resourceRows.filter(resource => resource.kind === 'buffer') }, focusRefs);
  const binding = validateSpaceBinding(scenario), compiled = compileScenario(scenario);
  add('logistics', 'site-fit', 'Check reviewed-space footprint binding', binding ? 'computed' : 'unavailable',
    binding ? 'The conservative equipment envelope fits its retained reviewed map. This is not a swept-volume traffic or physical safety check.' : 'Only an entered template is available; fit to a reviewed physical site is unavailable.',
    { candidateId: focus.candidateId, binding: binding ?? null, templateNodes: compiled.nodes.length, templateSlots: compiled.slots.length }, [inputRef, ...focusRefs]);
  return tasks;
}

function artifact(name, mediaType, content) { return { name, mediaType, bytes: bytes(content), sha256: digest(content), content }; }
function bundleArtifacts(bundle, prefix) {
  const tables = exportTables(bundle);
  // Preserve the existing study serializer's object order: its reopen contract
  // compares the retained Grace handoff exactly as exported by that module.
  return [artifact(`${prefix}.study.json`, 'application/json', JSON.stringify(exportStudy(bundle)) + '\n'),
    ...['metrics', 'resources', 'jobs'].map(kind => artifact(`${prefix}.${kind}.csv`, 'text/csv;charset=utf-8', tables[kind]))];
}
function requiredArtifacts(input) {
  const expected = new Map();
  for (const prefix of [...input.candidates.map((_, index) => `candidate-${index + 1}`), ...(input.outage ? ['outage'] : [])]) {
    expected.set(`${prefix}.study.json`, 'application/json');
    for (const kind of ['metrics', 'resources', 'jobs']) expected.set(`${prefix}.${kind}.csv`, 'text/csv;charset=utf-8');
  }
  if (input.observations) expected.set('observations.json', 'application/json');
  expected.set('decision.json', 'application/json');
  return expected;
}
function resultFields(receipt) {
  return { status: receipt.status, decision: receipt.decision, ranking: receipt.ranking, tasks: receipt.tasks,
    observations: receipt.observations, outage: receipt.outage, qualification: receipt.qualification };
}

export function runOperationsCrew(value) {
  return safely(() => {
    const request = validateOperationsCrewRequest(value), input = request.input, inputSha256 = hash(input), requestSha256 = hash(request);
    const baseline = scenario(input.baseline, 'Baseline');
    const bundles = input.candidates.map((candidate, index) => createBundle(baseline, scenario(candidate, `Candidate ${index + 1}`), { seeds: input.seeds }));
    const ranking = rank(input, bundles), decision = decide(input, ranking);
    ranking.forEach(row => { row.selected = row.candidateId === decision.candidateId; });
    const artifacts = bundles.flatMap((bundle, index) => bundleArtifacts(bundle, `candidate-${index + 1}`));
    let observations = null, outage = null;
    const evidence = [{ ref: `input:${inputSha256}`, kind: 'input', sha256: inputSha256 },
      ...bundles.map(bundle => ({ ref: `report:${bundle.reportSha256}`, kind: 'simulation-report', sha256: bundle.reportSha256 }))];
    if (input.observations) {
      const spec = input.observations, index = input.candidates.findIndex(candidate => candidate.id === spec.candidateId);
      observations = validateObservations(spec.csv, bundles[index], { side: 'candidate', seed: spec.seed, reference: spec.reference, role: 'validation' });
      evidence.push({ ref: `observations:${observations.sourceSha256}`, kind: 'operator-supplied-observations', sha256: observations.sourceSha256 });
      artifacts.push(artifact('observations.json', 'application/json', canonical(observations) + '\n'));
    }
    if (input.outage) {
      const spec = input.outage, original = scenario(input.candidates.find(candidate => candidate.id === spec.candidateId), 'Outage candidate'), candidate = copy(original);
      if (candidate.spaceBinding) candidate.spaceBinding.obstacles = original.spaceBinding.obstacles;
      candidate.id = original.id.slice(0, 70) + '-outage'; candidate.name = 'Declared outage counterfactual';
      candidate.closures.push({ resourceId: spec.resourceId, startSeconds: spec.startSeconds, endSeconds: spec.endSeconds });
      const bundle = createBundle(original, candidate, { seeds: input.seeds });
      outage = { candidateId: original.id, sourceSha256: bundle.sourceSha256, reportSha256: bundle.reportSha256,
        baseline: bundle.report.baseline, candidate: bundle.report.candidate, delta: bundle.report.delta,
        maximumUnfinished: max(bundle.report.candidateRuns.map(run => run.metrics.unfinished)),
        deadlockedSeeds: bundle.report.candidateRuns.filter(run => run.deadlock !== null).map(run => run.seed) };
      evidence.push({ ref: `report:${outage.reportSha256}`, kind: 'outage-simulation-report', sha256: outage.reportSha256 });
      artifacts.push(...bundleArtifacts(bundle, 'outage'));
    }
    const tasks = checksFor({ input, inputSha256, bundles, ranking, decision, observations, outage });
    const qualification = { inputJsonVerified: true, execution: 'deterministic-tools', specialistChecks: 30, modelCalls: 0,
      paidProviderCalled: false, physicalValidated: false, independentObservationCollectionVerified: false,
      externalActions: false, purchaseIssued: false, workOrderIssued: false, hardwareCommands: false, delegatedReviewApplied: false,
      selectionScope: 'Entered simulation target, currency, capital and change policy; observed-data quality is reported separately.',
      claim: 'Thirty deterministic checks share actual bounded simulator results. Source labels, seeded repeats and local selection do not establish field accuracy, purchase authority or physical deployment approval.' };
    artifacts.push(artifact('decision.json', 'application/json', canonical({ decision, ranking, qualification }) + '\n'));
    const receipt = { schema: OPERATIONS_CREW_RECEIPT_SCHEMA, engine: { ...ENGINE }, simulationEngine: ENGINE_VERSION,
      execution: 'deterministic-tools', request, inputSha256, requestSha256, status: decision.state,
      decision, ranking, tasks, observations, outage, evidence, artifacts, qualification };
    receipt.resultSha256 = hash(resultFields(receipt));
    receipt.manifest = { schema: 'brainsnn.operations-crew.manifest.v1', engine: { ...ENGINE }, simulationEngine: ENGINE_VERSION,
      inputSha256, requestSha256, resultSha256: receipt.resultSha256, status: receipt.status,
      artifacts: artifacts.map(({ content, ...row }) => row), evidence, qualification };
    receipt.manifestSha256 = hash(receipt.manifest);
    receipt.receiptSha256 = hash(receipt); receipt.receiptId = 'crew_' + receipt.receiptSha256.slice(0, 32);
    budget(bytes(canonical(receipt)) <= OPERATIONS_CREW_LIMITS.responseBytes, 'Operations Crew receipt exceeds 4 MiB.');
    return receipt;
  });
}

/** Content and policy verification, not source authorship or a simulator rerun. */
export function verifyOperationsCrewReceipt(value, { request: suppliedRequest } = {}) {
  return safely(() => {
    const serialized = canonical(value);
    budget(bytes(serialized) <= OPERATIONS_CREW_LIMITS.responseBytes, 'Operations Crew receipt exceeds 4 MiB.');
    const receipt = JSON.parse(serialized), { receiptSha256, receiptId, ...body } = receipt;
    check(receipt.schema === OPERATIONS_CREW_RECEIPT_SCHEMA && hash(receipt.engine) === hash(ENGINE)
      && receipt.simulationEngine === ENGINE_VERSION && receipt.execution === 'deterministic-tools', 'Receipt engine or schema does not match.');
    check(typeof receiptSha256 === 'string' && /^[a-f0-9]{64}$/.test(receiptSha256) && hash(body) === receiptSha256
      && receiptId === 'crew_' + receiptSha256.slice(0, 32), 'Receipt digest does not match.');
    const request = validateOperationsCrewRequest(receipt.request);
    check(hash(request) === receipt.requestSha256 && hash(request.input) === receipt.inputSha256, 'Receipt does not match its retained request.');
    if (suppliedRequest !== undefined) check(hash(validateOperationsCrewRequest(suppliedRequest)) === receipt.requestSha256, 'Receipt belongs to a different request.');
    check(receipt.resultSha256 === hash(resultFields(receipt)) && receipt.manifestSha256 === hash(receipt.manifest), 'Result or manifest digest does not match.');
    for (const field of ['inputSha256', 'requestSha256', 'resultSha256', 'status']) check(receipt.manifest[field] === receipt[field], 'Manifest belongs to a different result.');
    check(hash(receipt.manifest.qualification) === hash(receipt.qualification) && hash(receipt.manifest.evidence) === hash(receipt.evidence), 'Manifest evidence or qualifications differ.');
    check(receipt.qualification.inputJsonVerified === true && receipt.qualification.execution === 'deterministic-tools'
      && receipt.qualification.specialistChecks === 30 && receipt.qualification.modelCalls === 0, 'Receipt misstates execution.');
    for (const field of ['paidProviderCalled', 'physicalValidated', 'independentObservationCollectionVerified', 'externalActions', 'purchaseIssued', 'workOrderIssued', 'hardwareCommands', 'delegatedReviewApplied'])
      check(receipt.qualification[field] === false, 'Receipt cannot grant provider, purchase or physical authority.');
    const expectedArtifacts = requiredArtifacts(request.input);
    check(Array.isArray(receipt.artifacts) && Array.isArray(receipt.manifest.artifacts)
      && receipt.artifacts.length === receipt.manifest.artifacts.length, 'Artifact manifest does not match.');
    check(receipt.artifacts.length === expectedArtifacts.size, 'Receipt must contain the exact required artifact set for its retained request.');
    const names = new Set();
    receipt.artifacts.forEach((file, index) => {
      object(file, 'Artifact', ['name', 'mediaType', 'bytes', 'sha256', 'content']);
      const { content, ...row } = file;
      check(typeof file.name === 'string' && /^[a-z0-9][a-z0-9.-]{0,79}$/.test(file.name) && !names.has(file.name), 'Invalid or repeated artifact name.'); names.add(file.name);
      check(expectedArtifacts.has(file.name) && file.mediaType === expectedArtifacts.get(file.name), 'Artifact name or media type is not required by the retained request.');
      check(typeof content === 'string' && bytes(content) === file.bytes && digest(content) === file.sha256
        && hash(row) === hash(receipt.manifest.artifacts[index]), 'Artifact bytes or identity do not match.');
    });
    check(Array.isArray(receipt.evidence) && new Set(receipt.evidence.map(row => row.ref)).size === receipt.evidence.length, 'Evidence references must be unique.');
    const refs = new Set(receipt.evidence.map(row => row.ref));
    check(Array.isArray(receipt.tasks) && receipt.tasks.length === SUPPORTED_CHECKS.size
      && new Set(receipt.tasks.map(task => task.id)).size === SUPPORTED_CHECKS.size
      && receipt.tasks.every(task => SUPPORTED_CHECKS.has(task.id)), 'Receipt needs the exact thirty supported specialist checks.');
    for (const department of OPERATIONS_CREW_DEPARTMENTS) check(receipt.tasks.filter(task => task.department === department).length === 5, 'Receipt needs five checks per department.');
    for (const task of receipt.tasks) {
      object(task, 'Specialist task', ['id', 'department', 'title', 'status', 'finding', 'metrics', 'evidenceRefs']);
      check(task.department === SUPPORTED_CHECKS.get(task.id), 'Specialist check belongs to a different department.');
      text(task.title, 'Specialist title', 120); text(task.finding, 'Specialist finding', 800);
      check(['computed', 'blocked', 'unavailable'].includes(task.status) && plain(task.metrics) && typeof task.finding === 'string'
        && Array.isArray(task.evidenceRefs) && task.evidenceRefs.length > 0 && task.evidenceRefs.every(ref => refs.has(ref)), 'A specialist result lacks bounded evidence.');
    }
    check(Array.isArray(receipt.ranking) && receipt.ranking.length === request.input.candidates.length, 'Candidate ranking is incomplete.');
    const rankedIds = new Set();
    for (const row of receipt.ranking) {
      const candidate = request.input.candidates.find(candidate => candidate.id === row.candidateId);
      check(candidate && !rankedIds.has(row.candidateId), 'Ranking repeats or invents a candidate.'); rankedIds.add(row.candidateId);
      check(row.index === request.input.candidates.indexOf(candidate) && row.name === candidate.name && row.currency === candidate.costs.currency,
        'Ranked candidate identity differs from retained input.');
      const policy = policyFor(normalizeScenario(request.input.baseline), normalizeScenario(candidate), request.input.policy);
      for (const field of ['capitalCost', 'additionalCost', 'changes', 'policyBlockers', 'withinPolicy']) check(hash(row[field]) === hash(policy[field]), 'Ranked policy calculation differs from retained input.');
      number(row.minimumThroughputPerHour, 'Retained minimum throughput', 0, 1e9);
      number(row.meanThroughputPerHour, 'Retained mean throughput', 0, 1e9);
      number(row.maximumThroughputPerHour, 'Retained maximum throughput', 0, 1e9);
      const roundoff = Number.EPSILON * 16 * Math.max(1, row.maximumThroughputPerHour);
      check(row.minimumThroughputPerHour <= row.meanThroughputPerHour + roundoff
        && row.meanThroughputPerHour <= row.maximumThroughputPerHour + roundoff, 'Retained throughput range is inconsistent.');
      number(row.maximumUnfinished, 'Retained unfinished work', 0, candidate.demand.jobs, true);
      number(row.meanUnfinished, 'Retained mean unfinished work', 0, row.maximumUnfinished);
      check(Array.isArray(row.deadlockedSeeds) && new Set(row.deadlockedSeeds).size === row.deadlockedSeeds.length
        && row.deadlockedSeeds.every(seed => request.input.seeds.includes(seed)), 'Ranked deadlock repeat is absent from the request.');
      check(row.meetsTarget === (row.minimumThroughputPerHour >= request.input.target.minimumThroughputPerHour && row.deadlockedSeeds.length === 0)
        && row.eligible === (row.meetsTarget && policy.withinPolicy), 'Ranked feasibility contradicts the target or policy.');
    }
    const decision = decide(request.input, receipt.ranking);
    check(hash(decision) === hash(receipt.decision) && receipt.status === decision.state
      && receipt.ranking.every(row => row.selected === (row.candidateId === decision.candidateId)), 'Receipt decision contradicts its retained policy.');
    const decisionFile = receipt.artifacts.find(file => file.name === 'decision.json');
    check(decisionFile && hash(JSON.parse(decisionFile.content)) === hash({ decision: receipt.decision, ranking: receipt.ranking, qualification: receipt.qualification }), 'Decision artifact differs from the receipt.');
    return { valid: true, receiptId, inputSha256: receipt.inputSha256, requestSha256: receipt.requestSha256,
      authenticatesAuthor: false, physicalValidated: false, recomputed: false };
  });
}
