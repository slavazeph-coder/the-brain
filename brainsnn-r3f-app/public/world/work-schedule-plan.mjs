/** Source-bound, elapsed-day construction planning. No geometry or journal is changed. */
import {sha256} from './operational-twin.mjs';
import {isScheduleDate, validateBaseline, validateScheduleBinding} from './work-schedule.mjs';
import {evaluateSchedule, exportScheduleReplay, importScheduleReplay, MAX_REPLAY_BYTES} from './work-schedule-events.mjs';

export const PLAN_SCHEMA = 'brainsnn.work-schedule-plan.v1';
export const PLAN_REPLAY_SCHEMA = 'brainsnn.work-schedule-plan-replay.v1';
export const MAX_PLAN_BYTES = 4 * 1024 * 1024;
export const MAX_PLAN_REPLAY_BYTES = 8 * 1024 * 1024;
export const PLAN_LIMITS = Object.freeze({links: 8192, resources: 128, assignments: 4096, quantities: 4096,
  fieldQuantities: 8192, scenarios: 16, horizonDays: 3660, work: 2_000_000});
export const PLAN_ROLES = Object.freeze(['construction-output', 'demolition-input', 'context', 'access', 'inspection-target']);
export const QUANTITY_UNITS = Object.freeze({count: 'count', length: 'm', area: 'm2', volume: 'm3', mass: 'kg', time: 'h'});
const DAY = 86_400_000;
const idPattern = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,63}$/;
const digestPattern = /^[0-9a-f]{64}$/;
const lifecycleRoles = new Set(['construction-output', 'demolition-input']);
const bases = new Set(['authored', 'declared', 'measured', 'derived']);
const maxTotal = 1e15;
const encoder = new TextEncoder();

function fields(value, names, label) {
  if (!value || typeof value !== 'object' || Array.isArray(value) ||
      Object.keys(value).length !== names.length || !names.every(name => Object.hasOwn(value, name))) {
    throw Error(`Unexpected or missing ${label} fields.`);
  }
}
function text(value, label, max = 256) {
  if (typeof value !== 'string' || !value.trim() || value.length > max || /[\u0000-\u001f\u007f]/u.test(value)) {
    throw Error(`Use 1 to ${max} single-line characters for ${label}.`);
  }
}
function id(value, label) {
  if (typeof value !== 'string' || !idPattern.test(value)) throw Error(`Invalid ${label} ID.`);
}
function number(value, label, min = 0, max = 1e6, integer = false) {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max || (integer && !Number.isInteger(value))) {
    throw Error(`Invalid finite ${label}${integer ? ' integer' : ''}; expected ${min} to ${max}.`);
  }
}
function array(value, max, label) {
  if (!Array.isArray(value) || value.length > max) throw Error(`Use at most ${max} ${label}.`);
}
function unique(set, key, label) {
  if (set.has(key)) throw Error(`Duplicate ${label}.`);
  set.add(key);
}
function canonical(value) {
  return JSON.stringify(value, (_key, item) => item && typeof item === 'object' && !Array.isArray(item)
    ? Object.fromEntries(Object.keys(item).sort().map(key => [key, item[key]])) : item);
}
function checkedBytes(value, limit, label) {
  const serialized = typeof value === 'string' ? value : JSON.stringify(value);
  if (typeof serialized !== 'string' || serialized.length > limit || encoder.encode(serialized).length > limit) {
    throw Error(`${label} exceeds ${limit / (1024 * 1024)} MiB.`);
  }
  return serialized;
}
function cursor(value) {
  if (isScheduleDate(value)) return `${value}T23:59:59.999Z`;
  const match = typeof value === 'string' && /^(\d{4}-\d{2}-\d{2})T([01]\d|2[0-3]):([0-5]\d)(?::([0-5]\d)(?:\.(\d{1,3}))?)?Z$/.exec(value);
  if (!match || !isScheduleDate(match[1])) throw Error('Use a valid UTC planning cursor ending in Z.');
  return `${match[1]}T${match[2]}:${match[3]}:${match[4] || '00'}.${(match[5] || '').padEnd(3, '0')}Z`;
}
function day(value) { return Date.parse(`${value}T00:00:00.000Z`) / DAY; }
function date(value) {
  const result = new Date(value * DAY).toISOString().slice(0, 10);
  if (!isScheduleDate(result)) throw Error('Planning dates exceed the supported calendar.');
  return result;
}
function pair(a, b) { return JSON.stringify([a, b]); }
function baselineChecked(baseline) {
  if (!Array.isArray(baseline?.activities) || !baseline.activities.length || baseline.activities.length > 512) {
    throw Error('Planning needs a validated schedule with 1 to 512 activities.');
  }
  const parts = new Set();
  for (const a of baseline.activities) {
    if (!Array.isArray(a?.componentIds) || a.componentIds.length > 1024) throw Error('Invalid baseline components.');
    a.componentIds.forEach(componentId => parts.add(componentId));
  }
  return validateBaseline(baseline, baseline.binding, [...parts].map(componentId => ({componentId})));
}
function horizon(dates, label) {
  if (!dates.length || Math.max(...dates) - Math.min(...dates) + 1 > PLAN_LIMITS.horizonDays) {
    throw Error(`${label} exceeds the ${PLAN_LIMITS.horizonDays}-day planning horizon.`);
  }
}
function budget() {
  let used = 0;
  return amount => {
    used += amount;
    if (used > PLAN_LIMITS.work) throw Error('Planning exceeds two million work evaluations. Reduce the schedule, resources or scenario comparison.');
  };
}
function sum(a, b) {
  const result = a + b;
  if (!Number.isFinite(result) || Math.abs(result) > maxTotal) throw Error('Planning quantity or value total exceeds its finite numeric limit.');
  return result;
}
function overCapacity(demand, capacity) {
  return demand > capacity && demand - capacity > Number.EPSILON * Math.max(demand, capacity) * 8;
}

/** Put this exact descriptor in observe.reason before asking for the existing review decision.
 * A previously accepted generic activity note cannot acquire a new numerical meaning later.
 */
export function quantityObservationReason(quantity, amount, role) {
  id(quantity?.id, 'quantity'); id(quantity?.activityId, 'activity'); id(quantity?.componentId, 'component');
  if (!Object.hasOwn(QUANTITY_UNITS, quantity.kind) || QUANTITY_UNITS[quantity.kind] !== quantity.unit) throw Error('Quantity kind and unit do not match.');
  number(quantity.amount, 'quantity amount', Number.MIN_VALUE, 1e12, quantity.kind === 'count');
  number(amount, 'reported field quantity', 0, quantity.amount, quantity.kind === 'count');
  if (!lifecycleRoles.has(role)) throw Error('A numerical quantity observation requires its explicit construction-output or demolition-input role.');
  const reason = canonical({schema: 'brainsnn.work-quantity.v1', quantityId: quantity.id,
    activityId: quantity.activityId, componentId: quantity.componentId, kind: quantity.kind, unit: quantity.unit,
    role, total: quantity.amount, amount});
  text(reason, 'quantity observation descriptor', 512);
  return reason;
}

/** A deliberately editable sidecar. Legacy component references only establish context. */
export function createDefaultPlan(baseline) {
  const b = baselineChecked(baseline);
  if (b.activities.reduce((count, a) => count + a.componentIds.length, 0) > PLAN_LIMITS.links) throw Error(`Use at most ${PLAN_LIMITS.links} planning component links.`);
  const plan = {schema: PLAN_SCHEMA, binding: {...b.binding}, resourceMode: 'report',
    links: b.activities.flatMap(a => a.componentIds.map(componentId => ({activityId: a.id, componentId,
      role: 'context', source: 'Imported schedule component reference'}))),
    resources: [], assignments: [], quantities: [], fieldQuantities: [], scenarios: []};
  return validatePlan(plan, b);
}

/** Validate every nested field without changing the baseline, caller's plan or source geometry. */
export function validatePlan(plan, baseline) {
  const b = baselineChecked(baseline);
  fields(plan, ['schema', 'binding', 'resourceMode', 'links', 'resources', 'assignments', 'quantities', 'fieldQuantities', 'scenarios'], 'planning sidecar');
  if (plan.schema !== PLAN_SCHEMA || !['report', 'level'].includes(plan.resourceMode)) throw Error('Unsupported planning schema or resource mode.');
  validateScheduleBinding(plan.binding);
  if (canonical(plan.binding) !== canonical(b.binding)) throw Error('The planning sidecar belongs to different source geometry or scene revision.');
  for (const key of ['links', 'resources', 'assignments', 'quantities', 'fieldQuantities', 'scenarios']) array(plan[key], PLAN_LIMITS[key], key);
  const activities = new Map(b.activities.map(a => [a.id, a]));
  const pairs = new Set(b.activities.flatMap(a => a.componentIds.map(c => pair(a.id, c))));
  if (pairs.size !== plan.links.length) throw Error('Declare exactly one role for every schedule component reference.');
  const seenLinks = new Set(), owners = new Set(), links = new Map();
  for (const link of plan.links) {
    fields(link, ['activityId', 'componentId', 'role', 'source'], 'component link');
    const key = pair(link.activityId, link.componentId);
    if (!pairs.has(key) || !PLAN_ROLES.includes(link.role)) throw Error('Unknown schedule component link or role.');
    unique(seenLinks, key, 'component link');
    text(link.source, 'component link source');
    if (lifecycleRoles.has(link.role)) unique(owners, link.componentId, 'component lifecycle ownership; construction and demolition need separate source revisions');
    links.set(key, link);
  }
  const resources = new Map();
  for (const resource of plan.resources) {
    fields(resource, ['id', 'name', 'unit', 'capacity', 'source'], 'resource');
    id(resource.id, 'resource'); text(resource.name, 'resource name'); text(resource.unit, 'resource unit', 32); text(resource.source, 'resource source');
    number(resource.capacity, 'resource capacity');
    if (resources.has(resource.id)) throw Error('Duplicate resource ID.');
    resources.set(resource.id, resource);
  }
  const assigned = new Set();
  for (const a of plan.assignments) {
    fields(a, ['activityId', 'resourceId', 'units', 'source'], 'resource assignment');
    if (!activities.has(a.activityId) || !resources.has(a.resourceId)) throw Error('Unknown resource assignment activity or resource.');
    unique(assigned, pair(a.activityId, a.resourceId), 'resource assignment');
    number(a.units, 'resource demand', Number.MIN_VALUE); text(a.source, 'resource demand source');
  }
  const quantities = new Map(), quantityKeys = new Set();
  for (const q of plan.quantities) {
    fields(q, ['id', 'activityId', 'componentId', 'kind', 'unit', 'amount', 'basis', 'source', 'rate'], 'quantity');
    id(q.id, 'quantity');
    if (quantities.has(q.id)) throw Error('Duplicate quantity ID.');
    const link = links.get(pair(q.activityId, q.componentId));
    if (!link || !lifecycleRoles.has(link.role)) throw Error('A quantity needs an explicit construction-output or demolition-input owner.');
    if (!Object.hasOwn(QUANTITY_UNITS, q.kind) || QUANTITY_UNITS[q.kind] !== q.unit) throw Error('Quantity kind and unit do not match the supported units.');
    unique(quantityKeys, pair(q.componentId, q.kind), 'component quantity kind');
    number(q.amount, 'quantity amount', Number.MIN_VALUE, 1e12, q.kind === 'count');
    if (!bases.has(q.basis)) throw Error('Use authored, declared, measured or derived quantity provenance.');
    text(q.source, 'quantity source');
    if (q.rate !== null) {
      fields(q.rate, ['amount', 'currency', 'source'], 'quantity rate');
      number(q.rate.amount, 'unit rate', 0, 1e9);
      if (typeof q.rate.currency !== 'string' || !/^[A-Z]{3}$/.test(q.rate.currency)) throw Error('Use a three-letter uppercase currency code.');
      text(q.rate.source, 'unit rate source');
      number(q.amount * q.rate.amount, 'quantity value', 0, maxTotal);
    }
    quantities.set(q.id, q);
  }
  const fieldKeys = new Set();
  for (const field of plan.fieldQuantities) {
    fields(field, ['quantityId', 'observationId', 'amount', 'source'], 'field quantity');
    const q = quantities.get(field.quantityId);
    if (!q) throw Error('Unknown field quantity.');
    id(field.observationId, 'observation'); text(field.source, 'field quantity source');
    number(field.amount, 'reported field quantity', 0, q.amount, q.kind === 'count');
    unique(fieldKeys, pair(field.quantityId, field.observationId), 'field quantity observation');
  }
  const scenarios = new Set();
  for (const scenario of plan.scenarios) {
    fields(scenario, ['id', 'name', 'source', 'changes', 'capacities', 'releases', 'levelResources'], 'scenario');
    id(scenario.id, 'scenario');
    if (scenario.id === 'baseline') throw Error('The baseline scenario ID is reserved.');
    unique(scenarios, scenario.id, 'scenario ID'); text(scenario.name, 'scenario name'); text(scenario.source, 'scenario source');
    if (typeof scenario.levelResources !== 'boolean') throw Error('Scenario resource leveling must be a boolean.');
    array(scenario.changes, 512, 'scenario activity changes'); array(scenario.capacities, PLAN_LIMITS.resources, 'scenario capacities'); array(scenario.releases, 2048, 'scenario hold releases');
    const changes = new Set(), capacities = new Set(), releases = new Set();
    for (const change of scenario.changes) {
      fields(change, ['activityId', 'durationDays', 'notBefore'], 'scenario activity change');
      if (!activities.has(change.activityId)) throw Error('Unknown scenario activity.');
      unique(changes, change.activityId, 'scenario activity change');
      if (change.durationDays !== null) number(change.durationDays, 'scenario duration', 1, PLAN_LIMITS.horizonDays, true);
      if (change.notBefore !== null && !isScheduleDate(change.notBefore)) throw Error('Use a valid scenario not-before date.');
      if (change.durationDays === null && change.notBefore === null) throw Error('A scenario activity change must change duration or not-before date.');
    }
    for (const capacity of scenario.capacities) {
      fields(capacity, ['resourceId', 'capacity'], 'scenario capacity');
      if (!resources.has(capacity.resourceId)) throw Error('Unknown scenario resource.');
      unique(capacities, capacity.resourceId, 'scenario resource capacity'); number(capacity.capacity, 'scenario resource capacity');
    }
    for (const release of scenario.releases) {
      fields(release, ['holdId', 'releaseOn'], 'scenario hold release');
      id(release.holdId, 'hold'); unique(releases, release.holdId, 'scenario hold release');
      if (!isScheduleDate(release.releaseOn)) throw Error('Use a valid assumed hold release date.');
    }
    horizon([...b.activities.flatMap(a => [day(a.start), day(a.finish)]),
      ...scenario.changes.filter(c => c.notBefore).map(c => day(c.notBefore)),
      ...scenario.releases.map(r => day(r.releaseOn))], 'Scenario dates');
  }
  horizon(b.activities.flatMap(a => [day(a.start), day(a.finish)]), 'Baseline');
  checkedBytes(plan, MAX_PLAN_BYTES, 'Planning sidecar');
  return structuredClone(plan);
}

function order(activities, spend) {
  const byId = new Map(activities.map(a => [a.id, a])), visited = new Set(), result = [];
  function visit(a) {
    if (visited.has(a.id)) return;
    spend(1 + a.predecessors.length);
    for (const predecessor of [...a.predecessors].sort()) visit(byId.get(predecessor));
    visited.add(a.id); result.push(a);
  }
  [...activities].sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0).forEach(visit);
  return result;
}
function affects(hold, a) {
  if (hold.targetType === 'activity') return hold.targetId === a.id;
  if (hold.targetType === 'component') return a.componentIds.includes(hold.targetId);
  return a[hold.targetType] === hold.targetId;
}
function blocker(kind, id, reason) { return {kind, id, reason}; }
function uniqueBlockers(list) { return [...new Map(list.map(item => [pair(item.kind, item.id), item])).values()]; }
function activityPhase(row, until) {
  if (!row.start || !row.finish) return 'unresolved';
  if (until.slice(0, 10) < row.start) return 'scheduled';
  return until.slice(0, 10) > row.finish ? 'complete' : 'in-progress';
}
function plannedFraction(row, until) {
  if (!row.start || !row.finish) return null;
  return Math.max(0, Math.min(1, (Date.parse(until) + 1 - day(row.start) * DAY) / (row.duration * DAY)));
}

function evaluateChecked(baseline, events, plan, until, scenarioId, spend, eventCount = events.length) {
  const scenario = scenarioId === 'baseline' ? null : plan.scenarios.find(s => s.id === scenarioId);
  if (scenarioId !== 'baseline' && !scenario) throw Error('Unknown planning scenario.');
  if (!Array.isArray(events) || events.length > 2048) throw Error('Use at most 2048 schedule events.');
  // Bound the existing evaluator's possible transitive cause propagation before invoking it.
  const references = baseline.activities.reduce((n, a) => n + 1 + a.predecessors.length + a.componentIds.length, 0);
  spend(references * Math.max(1, events.length));
  const completeRows = evaluateSchedule(baseline, events, until); // Validate the hidden tail as well.
  number(eventCount, 'journal prefix length', 0, events.length, true);
  const scheduleRows = eventCount === events.length ? completeRows : evaluateSchedule(baseline, events.slice(0, eventCount), until);
  const snapshots = new Map(scheduleRows.map(row => [row.id, row]));
  spend(events.length + plan.links.length + plan.quantities.length + plan.fieldQuantities.length);
  const eventMap = new Map(events.map(e => [e.id, e])), holds = new Map();
  const quantitiesById = new Map(plan.quantities.map(q => [q.id, q]));
  const linkMap = new Map(plan.links.map(link => [pair(link.activityId, link.componentId), link]));
  const numericReports = new Map(), numericReviews = new Map();
  for (const event of events.slice(0, eventCount)) {
    if (cursor(event.at) > until) break;
    if (event.kind === 'hold') holds.set(event.id, event);
    else if (event.kind === 'release') holds.delete(event.holdId);
    else if (event.kind === 'review') numericReviews.set(event.observationId, event);
    else if (event.kind === 'observe') {
      let descriptor;
      try { descriptor = JSON.parse(event.reason); } catch { /* A generic activity note has no quantity identity. */ }
      const q = quantitiesById.get(descriptor?.quantityId);
      if (descriptor?.schema === 'brainsnn.work-quantity.v1' && q?.activityId === event.activityId) {
        numericReports.set(q.id, event);
      }
    }
  }
  for (const field of plan.fieldQuantities) {
    const q = quantitiesById.get(field.quantityId), observation = eventMap.get(field.observationId);
    if (observation?.kind !== 'observe' || observation.activityId !== q.activityId) {
      throw Error('Field quantity must reference an observation for its own activity.');
    }
    const role = linkMap.get(pair(q.activityId, q.componentId)).role;
    if (observation.reason !== quantityObservationReason(q, field.amount, role) || observation.source !== field.source) {
      throw Error('Field quantity does not match its recorded numerical observation and source. Record a new quantity observation and review.');
    }
  }
  for (const candidate of plan.scenarios) for (const release of candidate.releases) {
    spend(1);
    const hold = eventMap.get(release.holdId);
    if (hold?.kind !== 'hold' || release.releaseOn < hold.at.slice(0, 10)) throw Error('An assumed release must reference an existing hold and not precede it.');
  }
  const changes = new Map((scenario?.changes || []).map(c => [c.activityId, c]));
  const releases = new Map((scenario?.releases || []).map(r => [r.holdId, r]));
  const capacities = plan.resources.map(resource => ({...resource,
    capacity: scenario?.capacities.find(c => c.resourceId === resource.id)?.capacity ?? resource.capacity}));
  const resourceMap = new Map(capacities.map(r => [r.id, r]));
  const mode = scenario ? (scenario.levelResources ? 'level' : 'report') : plan.resourceMode;
  const topo = order(baseline.activities, spend), byId = new Map(), successors = new Map(topo.map(a => [a.id, []]));
  const currentDates = scheduleRows.flatMap(row => [day(row.currentStart), day(row.currentFinish)]);
  horizon(currentDates, 'Current dated schedule');
  const origin = Math.min(...currentDates), end = origin + PLAN_LIMITS.horizonDays - 1;
  const assumptions = ['All durations are inclusive UTC calendar days; weekends are included.',
    'Dependency CPM anchors root activities to their scheduled start. Successor baseline gaps are not mandatory constraints; use a dated reschedule or scenario not-before date.',
    'Baseline dates remain unchanged. Earliest planned dates are calculated values, not observed starts or finishes.',
    'Total float and critical flags describe dependency CPM only; resource delays do not redefine that critical path.',
    'Resource feasibility covers declared capacities and demands only. The serial non-preemptive leveling heuristic is deterministic, not an optimum.',
    'Planned quantities use linear calendar interpolation. Simulated quantities require explicit journal completion; each field quantity needs the latest exact numerical report for that quantity and its latest accepted review at the cursor.',
    'Local source labels and reviewer decisions are not authenticated. Supplied quantities and unit rates are not independent measurements.'];
  if (scenario) assumptions.push(`Scenario ${scenario.name}: ${scenario.source}`);
  let blockerBytes = 0;
  function accountBlockers(blockers) {
    blockerBytes += encoder.encode(JSON.stringify(blockers)).length;
    if (blockerBytes > MAX_PLAN_REPLAY_BYTES) throw Error('Planning blocker details exceed 8 MiB. Reduce the active holds or dependency scope.');
  }
  for (const a of topo) {
    const state = snapshots.get(a.id), change = changes.get(a.id);
    const duration = change?.durationDays ?? (day(state.currentFinish) - day(state.currentStart) + 1);
    number(duration, 'activity duration', 1, PLAN_LIMITS.horizonDays, true);
    let earliest = a.predecessors.length ? origin : day(state.currentStart);
    if (state.revisionEventId) earliest = Math.max(earliest, day(state.currentStart));
    if (change?.notBefore) earliest = Math.max(earliest, day(change.notBefore));
    const blockers = [];
    for (const predecessor of a.predecessors) {
      successors.get(predecessor).push(a.id);
      const previous = byId.get(predecessor);
      if (previous._finish === null) {
        spend(1 + previous.blockers.length);
        blockers.push(blocker('predecessor', predecessor, `Predecessor ${predecessor} has no resolved finish.`), ...previous.blockers);
      }
      else earliest = Math.max(earliest, previous._finish + 1);
    }
    for (const hold of holds.values()) {
      spend(1 + (hold.targetType === 'component' ? a.componentIds.length : 0));
      if (state.status === 'complete' || !affects(hold, a)) continue;
      const release = releases.get(hold.id);
      if (release) earliest = Math.max(earliest, day(release.releaseOn));
      else blockers.push(blocker('hold', hold.id, `${hold.targetType} ${hold.targetId}: ${hold.reason}; no assumed release date.`));
    }
    if (earliest < origin || earliest + duration - 1 > end) throw Error(`Activity ${a.id} exceeds the ${PLAN_LIMITS.horizonDays}-day planning horizon.`);
    const start = blockers.length ? null : earliest, finish = start === null ? null : start + duration - 1;
    const boundedBlockers = uniqueBlockers(blockers);
    accountBlockers(boundedBlockers);
    byId.set(a.id, {activityId: a.id, name: a.name, baselineStart: a.start, baselineFinish: a.finish,
      start: start === null ? null : date(start), finish: finish === null ? null : date(finish), duration,
      plannedStart: start === null ? null : date(start), plannedFinish: finish === null ? null : date(finish),
      totalFloat: null, critical: null, resourceDelayDays: start === null ? null : 0,
      blockers: boundedBlockers, scenarioStatus: state.status, observedStatus: state.observedStatus,
      reason: state.reason, observationId: state.observation?.id ?? null, reviewId: state.review?.id ?? null,
      _start: start, _finish: finish, _latest: null});
  }
  for (const release of releases.values()) if (holds.has(release.holdId)) {
    assumptions.push(`Assumed release of hold ${release.holdId} makes work available on ${release.releaseOn}; this is not a journal release or field fact.`);
  }
  const cpmResolved = [...byId.values()].every(r => r._finish !== null);
  if (cpmResolved) {
    const finish = Math.max(...[...byId.values()].map(r => r._finish));
    for (const a of [...topo].reverse()) {
      const row = byId.get(a.id), following = successors.get(a.id);
      const latestFinish = following.length ? Math.min(...following.map(id => byId.get(id)._latest - 1)) : finish;
      row._latest = latestFinish - row.duration + 1;
      row.totalFloat = row._latest - row._start;
      row.critical = row.totalFloat === 0;
    }
  }
  const demands = new Map(topo.map(a => [a.id, []]));
  for (const assignment of plan.assignments) demands.get(assignment.activityId).push(assignment);
  spend(plan.assignments.length);
  if (mode === 'level') {
    blockerBytes = 0;
    const usage = new Map(capacities.map(r => [r.id, new Float64Array(PLAN_LIMITS.horizonDays)]));
    const pending = new Set(topo.map(a => a.id)), done = new Set();
    while (pending.size) {
      const ready = topo.filter(a => pending.has(a.id) && a.predecessors.every(id => done.has(id)));
      spend(topo.length);
      ready.sort((a, b) => (byId.get(a.id)._start ?? Infinity) - (byId.get(b.id)._start ?? Infinity) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
      const a = ready[0], row = byId.get(a.id), assigned = demands.get(a.id);
      pending.delete(a.id); done.add(a.id);
      for (const predecessor of a.predecessors) {
        const previous = byId.get(predecessor);
        if (previous._finish === null) {
          spend(1 + previous.blockers.length);
          row.blockers.push(blocker('predecessor', predecessor, `Predecessor ${predecessor} has no resource-feasible finish.`), ...previous.blockers);
        }
      }
      for (const demand of assigned) if (overCapacity(demand.units, resourceMap.get(demand.resourceId).capacity)) {
        row.blockers.push(blocker('resource-capacity', demand.resourceId, `Demand ${demand.units} exceeds declared capacity ${resourceMap.get(demand.resourceId).capacity}.`));
      }
      row.blockers = uniqueBlockers(row.blockers);
      let candidate = row._start;
      if (!row.blockers.length) {
        candidate = Math.max(candidate, ...a.predecessors.map(id => byId.get(id)._finish + 1));
        let found = false;
        while (candidate + row.duration - 1 <= end) {
          let conflict = null;
          for (let d = candidate; d < candidate + row.duration && conflict === null; d++) for (const demand of assigned) {
            spend(1);
            if (overCapacity(usage.get(demand.resourceId)[d - origin] + demand.units, resourceMap.get(demand.resourceId).capacity)) { conflict = d; break; }
          }
          if (conflict === null) { found = true; break; }
          candidate = conflict + 1;
        }
        if (!found) row.blockers.push(blocker('resource-horizon', a.id, `No non-preemptive resource slot within ${PLAN_LIMITS.horizonDays} days.`));
      }
      if (row.blockers.length) {
        row.start = row.finish = row._start = row._finish = row.resourceDelayDays = null;
      } else {
        for (let d = candidate; d < candidate + row.duration; d++) for (const demand of assigned) {
          spend(1); usage.get(demand.resourceId)[d - origin] += demand.units;
        }
        row.resourceDelayDays = candidate - row._start;
        row._start = candidate; row._finish = candidate + row.duration - 1;
        row.start = date(row._start); row.finish = date(row._finish);
      }
      accountBlockers(row.blockers);
    }
  }
  const conflicts = [];
  for (const resource of capacities) {
    const points = new Map();
    function point(at, activityId, units) {
      if (!points.has(at)) points.set(at, []);
      points.get(at).push({activityId, units});
    }
    for (const demand of plan.assignments) {
      spend(1);
      if (demand.resourceId !== resource.id) continue;
      const row = byId.get(demand.activityId);
      if (row._start === null) continue;
      point(row._start, row.activityId, demand.units); point(row._finish + 1, row.activityId, -demand.units);
    }
    const ticks = [...points.keys()].sort((a, b) => a - b), active = new Map();
    for (let i = 0; i < ticks.length - 1; i++) {
      for (const item of points.get(ticks[i])) {
        spend(1);
        if (item.units < 0) active.delete(item.activityId); else active.set(item.activityId, item.units);
      }
      spend(active.size);
      const demand = [...active.values()].reduce((a, b) => a + b, 0);
      if (overCapacity(demand, resource.capacity)) conflicts.push({resourceId: resource.id, name: resource.name, unit: resource.unit,
        start: date(ticks[i]), finish: date(ticks[i + 1] - 1), demand, capacity: resource.capacity, activityIds: [...active.keys()].sort()});
    }
  }
  const rows = baseline.activities.map(a => {
    const {_start, _finish, _latest, ...row} = byId.get(a.id);
    return row;
  });
  const resolved = rows.every(row => row.finish !== null), knownStarts = rows.filter(row => row.start).map(row => day(row.start));
  const projectStart = knownStarts.length ? Math.min(...knownStarts) : null;
  const projectFinish = resolved ? Math.max(...rows.map(row => day(row.finish))) : null;
  const project = {start: projectStart === null ? null : date(projectStart), finish: projectFinish === null ? null : date(projectFinish),
    duration: projectFinish === null ? null : projectFinish - projectStart + 1, resolved};
  const fieldMap = new Map(plan.fieldQuantities.map(field => [pair(field.quantityId, field.observationId), field]));
  const quantityRows = plan.quantities.map(q => {
    const row = byId.get(q.activityId), state = snapshots.get(q.activityId), link = linkMap.get(pair(q.activityId, q.componentId));
    const observation = numericReports.get(q.id), review = observation ? numericReviews.get(observation.id) : null;
    const field = review?.decision === 'accepted' ? fieldMap.get(pair(q.id, observation.id)) : null;
    const fraction = plannedFraction(row, until);
    return {...q, role: link.role, plannedAmount: fraction === null ? null : q.amount * fraction,
      simulatedAmount: state.status === 'complete' ? q.amount : 0, fieldAmount: field?.amount ?? null,
      fieldEvidence: field ? {observationId: observation.id, observationAt: cursor(observation.at), reviewId: review.id,
        reviewedAt: cursor(review.at), source: field.source, observationSource: observation.source, reviewSource: review.source} : null};
  });
  const groups = new Map(), values = new Map(), roleCounts = new Map();
  for (const q of quantityRows) roleCounts.set(q.role, (roleCounts.get(q.role) || 0) + 1);
  for (const q of quantityRows) {
    spend(1);
    const key = JSON.stringify([q.role, q.kind, q.unit]);
    if (!groups.has(key)) groups.set(key, {role: q.role, kind: q.kind, unit: q.unit, total: 0, planned: 0, simulated: 0,
      field: null, fieldCovered: 0, totalItems: 0, fieldItems: 0, unresolvedItems: 0});
    const group = groups.get(key);
    group.total = sum(group.total, q.amount); group.totalItems++;
    if (q.plannedAmount === null) { group.planned = null; group.unresolvedItems++; }
    else if (group.planned !== null) group.planned = sum(group.planned, q.plannedAmount);
    group.simulated = sum(group.simulated, q.simulatedAmount);
    if (q.fieldAmount !== null) {
      group.field = sum(group.field ?? 0, q.fieldAmount); group.fieldCovered = sum(group.fieldCovered, q.amount); group.fieldItems++;
    }
    if (!q.rate) continue;
    const valueKey = pair(q.role, q.rate.currency);
    if (!values.has(valueKey)) values.set(valueKey, {role: q.role, currency: q.rate.currency, total: 0, planned: 0, simulated: 0,
      field: null, pricedItems: 0, totalItems: roleCounts.get(q.role), fieldItems: 0});
    const value = values.get(valueKey), rate = q.rate.amount;
    value.total = sum(value.total, q.amount * rate); value.pricedItems++;
    if (q.plannedAmount === null) value.planned = null;
    else if (value.planned !== null) value.planned = sum(value.planned, q.plannedAmount * rate);
    value.simulated = sum(value.simulated, q.simulatedAmount * rate);
    if (q.fieldAmount !== null) { value.field = sum(value.field ?? 0, q.fieldAmount * rate); value.fieldItems++; }
  }
  const assignedActivities = new Set(plan.assignments.map(a => a.activityId)).size;
  const warnings = [];
  if (!resolved) warnings.push('At least one activity has an unresolved hold, predecessor or resource forecast.');
  if (conflicts.length) warnings.push('Declared resource capacities are exceeded by the displayed dates.');
  if (assignedActivities < rows.length) warnings.push('Some activities have no numeric resource demands; resource coverage is incomplete.');
  const result = {schema: 'brainsnn.work-schedule-plan-result.v1', asOf: until, eventCount, scenarioId, scenarioName: scenario?.name ?? 'Dependency baseline',
    rows, project, links: structuredClone(plan.links),
    resources: {mode, capacities, assignments: structuredClone(plan.assignments), conflicts,
      coverage: {assignedActivities, totalActivities: rows.length}, completeCoverage: assignedActivities === rows.length,
      feasible: plan.assignments.length ? !conflicts.length && rows.filter(r => demands.get(r.activityId).length).every(r => r.start !== null) : null},
    quantities: {rows: quantityRows, groups: [...groups.values()], values: [...values.values()]},
    phases: plan.links.map(link => ({...link, plannedPhase: activityPhase(byId.get(link.activityId), until),
      scenarioStatus: snapshots.get(link.activityId).status, observedStatus: snapshots.get(link.activityId).observedStatus})),
    assumptions, warnings};
  checkedBytes(result, MAX_PLAN_REPLAY_BYTES, 'Planning result');
  return result;
}

export function evaluatePlan({baseline, events, plan, asOf, scenarioId = 'baseline', eventCount = events.length}) {
  const b = baselineChecked(baseline), p = validatePlan(plan, b);
  return evaluateChecked(b, events, p, cursor(asOf), scenarioId, budget(), eventCount);
}

/** Compare all named scenarios at exactly the same journal cursor. */
export function comparePlanScenarios({baseline, events, plan, asOf, eventCount = events.length}) {
  const b = baselineChecked(baseline), p = validatePlan(plan, b), until = cursor(asOf), spend = budget();
  const initial = evaluateChecked(b, events, p, until, 'baseline', spend, eventCount);
  const scenarios = p.scenarios.map(scenario => {
    const result = evaluateChecked(b, events, p, until, scenario.id, spend, eventCount);
    return {id: scenario.id, name: scenario.name, result,
      finishDeltaDays: result.project.finish && initial.project.finish ? day(result.project.finish) - day(initial.project.finish) : null,
      durationDeltaDays: result.project.duration !== null && initial.project.duration !== null ? result.project.duration - initial.project.duration : null};
  });
  const result = {baseline: initial, scenarios};
  checkedBytes(result, MAX_PLAN_REPLAY_BYTES, 'Scenario comparison');
  return result;
}

/** Checksums bind the full journal, all scenarios, selected scenario and cursor. They are not signatures. */
export async function exportPlanReplay({baseline, events, plan, asOf, scenarioId = 'baseline', eventCount = events.length}) {
  const b = baselineChecked(baseline), p = validatePlan(plan, b), until = cursor(asOf), journal = structuredClone(events);
  const scheduleReplay = await exportScheduleReplay(b, journal);
  const result = evaluateChecked(scheduleReplay.baseline, scheduleReplay.events, p, until, scenarioId, budget(), eventCount);
  const resultSha256 = await sha256(canonical(result));
  const payload = {schema: PLAN_REPLAY_SCHEMA, scheduleReplay, plan: p, asOf: until, eventCount, scenarioId, resultSha256};
  const sha = await sha256(checkedBytes(canonical(payload), MAX_PLAN_REPLAY_BYTES, 'Planning replay'));
  const receipt = {...payload, sha256: sha};
  checkedBytes(receipt, MAX_PLAN_REPLAY_BYTES, 'Planning replay');
  return receipt;
}

export async function importPlanReplay(input, binding, parts) {
  const source = JSON.parse(checkedBytes(input, MAX_PLAN_REPLAY_BYTES, 'Planning replay'));
  fields(source, ['schema', 'scheduleReplay', 'plan', 'asOf', 'eventCount', 'scenarioId', 'resultSha256', 'sha256'], 'planning replay');
  if (source.schema !== PLAN_REPLAY_SCHEMA || typeof source.sha256 !== 'string' || typeof source.resultSha256 !== 'string' ||
      !digestPattern.test(source.sha256) || !digestPattern.test(source.resultSha256)) throw Error('Unsupported planning replay or checksum.');
  const {sha256: checksum, ...payload} = source;
  if (await sha256(canonical(payload)) !== checksum) throw Error('Planning replay checksum does not match its contents.');
  if (source.asOf !== cursor(source.asOf)) throw Error('Planning replay needs a canonical UTC cursor.');
  checkedBytes(source.scheduleReplay, MAX_REPLAY_BYTES, 'Embedded schedule replay');
  const {baseline, events} = await importScheduleReplay(source.scheduleReplay, binding, parts);
  const plan = validatePlan(source.plan, baseline);
  const result = evaluateChecked(baseline, events, plan, source.asOf, source.scenarioId, budget(), source.eventCount);
  if (await sha256(canonical(result)) !== source.resultSha256) throw Error('Planning result checksum does not match recomputation.');
  return {baseline, events, plan, asOf: source.asOf, eventCount: source.eventCount, scenarioId: source.scenarioId, result};
}
