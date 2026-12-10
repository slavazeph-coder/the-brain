import test from 'node:test';
import assert from 'node:assert/strict';
import {parseScheduleCsv, SCHEDULE_HEADER} from '../../brainsnn-r3f-app/public/world/work-schedule.mjs';
import {appendScheduleEvent, exportScheduleReplay} from '../../brainsnn-r3f-app/public/world/work-schedule-events.mjs';
import {sha256} from '../../brainsnn-r3f-app/public/world/operational-twin.mjs';
import {createDefaultPlan, validatePlan, evaluatePlan, comparePlanScenarios, exportPlanReplay, importPlanReplay,
  quantityObservationReason, PLAN_LIMITS, MAX_PLAN_REPLAY_BYTES} from '../../brainsnn-r3f-app/public/world/work-schedule-plan.mjs';

const binding = {sceneSha256: 'a'.repeat(64), sourceSha256: 'b'.repeat(64), contentSha256: 'c'.repeat(64),
  revision: 7, units: 'm', coordinateFrame: 'right-handed-y-up'};
const parts = ['a', 'b', 'c', 'd'].map(componentId => ({componentId}));
function schedule(rows, inventory = parts) {
  return parseScheduleCsv([SCHEDULE_HEADER, ...rows].join('\n'), binding, inventory);
}
const diamond = schedule([
  'A,Foundation,2026-01-01,2026-01-03,,Team,Crane,Foundation,a',
  'B,East wing,2026-01-04,2026-01-05,A,Team,Crane,East,b',
  'C,West wing,2026-01-04,2026-01-08,A,Team,Crane,West,c',
  'D,Inspection,2026-01-09,2026-01-09,B|C,Reviewer,,Building,d',
]);
const original = JSON.stringify(diamond);
const scenario = (id = 'fast', changes = [{activityId: 'C', durationDays: 2, notBefore: null}]) =>
  ({id, name: 'Accelerated sequence', source: 'Planner scenario 1', changes, capacities: [], releases: [], levelResources: false});
const run = (plan = createDefaultPlan(diamond), extra = {}) => evaluatePlan({baseline: diamond, events: [], plan, asOf: '2026-01-01', ...extra});
const byId = result => Object.fromEntries(result.rows.map(row => [row.activityId, row]));
function role(plan, activityId, value) { plan.links.find(link => link.activityId === activityId).role = value; }
function quantity(id = 'qA', extra = {}) {
  return {id, activityId: 'A', componentId: 'a', kind: 'volume', unit: 'm3', amount: 10,
    basis: 'declared', source: 'Reviewed quantity worksheet A', rate: null, ...extra};
}
function quantityPlan() {
  const plan = createDefaultPlan(diamond);
  role(plan, 'A', 'construction-output'); plan.quantities.push(quantity());
  return plan;
}
function event(id, kind, extra = {}, at = '2026-01-01T09:00Z') {
  return {id, at, kind, source: 'Site report 1', reason: 'Authored journal example', ...extra};
}
function append(events, value, baseline = diamond) { return appendScheduleEvent(baseline, events, value); }
function reported(plan, events, quantityId, amount, eventId, at, state = 'working') {
  const q = plan.quantities.find(q => q.id === quantityId), source = `Source for ${eventId}`;
  const role = plan.links.find(link => link.activityId === q.activityId && link.componentId === q.componentId).role;
  const next = append(events, event(eventId, 'observe', {activityId: q.activityId, state,
    reason: quantityObservationReason(q, amount, role), source}, at));
  plan.fieldQuantities.push({quantityId, observationId: eventId, amount, source});
  return next;
}
const canonical = value => JSON.stringify(value, (_key, item) => item && typeof item === 'object' && !Array.isArray(item)
  ? Object.fromEntries(Object.keys(item).sort().map(key => [key, item[key]])) : item);
async function reseal(receipt) {
  const {sha256: _checksum, ...payload} = receipt;
  return {...payload, sha256: await sha256(canonical(payload))};
}

test('hand-computed diamond takes 9 inclusive days and noncritical B has 3 days float', () => {
  const result = run(), rows = byId(result);
  assert.deepEqual(result.project, {start: '2026-01-01', finish: '2026-01-09', duration: 9, resolved: true});
  assert.deepEqual(Object.fromEntries(result.rows.map(r => [r.activityId, r.duration])), {A: 3, B: 2, C: 5, D: 1});
  assert.equal(rows.B.totalFloat, 3); assert.equal(rows.B.critical, false);
  assert.ok(['A', 'C', 'D'].every(id => rows[id].critical && rows[id].totalFloat === 0));
  assert.equal(rows.D.start, '2026-01-09');
  assert.ok(result.links.every(link => link.role === 'context'));
  assert.deepEqual(result.quantities.groups, []);
  assert.equal(result.resources.feasible, null); assert.equal(result.resources.completeCoverage, false);
  assert.equal(JSON.stringify(diamond), original);
});

test('shortening C to 2 gives 6 days without mutating the dated baseline; explicit gaps remain available', () => {
  const plan = createDefaultPlan(diamond); plan.scenarios.push(scenario());
  const result = run(plan, {scenarioId: 'fast'}), rows = byId(result);
  assert.equal(result.project.duration, 6); assert.equal(result.project.finish, '2026-01-06');
  assert.equal(rows.D.baselineStart, '2026-01-09'); assert.equal(rows.D.start, '2026-01-06');
  const comparison = comparePlanScenarios({baseline: diamond, events: [], plan, asOf: '2026-01-01'});
  assert.equal(comparison.baseline.project.duration, 9);
  assert.equal(comparison.scenarios[0].finishDeltaDays, -3);
  assert.equal(comparison.scenarios[0].durationDeltaDays, -3);
  plan.scenarios[0].changes.push({activityId: 'D', durationDays: null, notBefore: '2026-01-10'});
  assert.equal(run(plan, {scenarioId: 'fast'}).project.finish, '2026-01-10');
  assert.equal(JSON.stringify(diamond), original);
});

test('journal date revisions constrain only visible forecasts and preserve original dates', () => {
  const plan = createDefaultPlan(diamond);
  const events = append([], event('move', 'reschedule', {activityId: 'B', start: '2026-01-10', finish: '2026-01-11'}));
  assert.equal(run(plan, {events, asOf: '2026-01-01T08:59Z'}).project.finish, '2026-01-09');
  const rows = byId(run(plan, {events}));
  assert.equal(rows.B.start, '2026-01-10'); assert.equal(rows.B.duration, 2); assert.equal(rows.D.finish, '2026-01-12');
  assert.equal(rows.B.baselineStart, '2026-01-04');
});

test('resource reporting detects the known overlap; leveling delays dates but keeps dependency CPM float', () => {
  const plan = createDefaultPlan(diamond);
  plan.resources.push({id: 'crew', name: 'Concrete crew', unit: 'crew', capacity: 1, source: 'Crew roster'});
  plan.assignments.push(...['B', 'C'].map(activityId => ({activityId, resourceId: 'crew', units: 1, source: 'Work method'})));
  const report = run(plan);
  assert.deepEqual(report.resources.conflicts, [{resourceId: 'crew', name: 'Concrete crew', unit: 'crew', start: '2026-01-04',
    finish: '2026-01-05', demand: 2, capacity: 1, activityIds: ['B', 'C']}]);
  assert.equal(report.resources.feasible, false);
  assert.deepEqual(report.resources.coverage, {assignedActivities: 2, totalActivities: 4});
  plan.resourceMode = 'level';
  const result = run(plan), rows = byId(result);
  assert.equal(result.project.duration, 11); assert.equal(rows.C.start, '2026-01-06'); assert.equal(rows.D.finish, '2026-01-11');
  assert.equal(rows.C.resourceDelayDays, 2); assert.equal(rows.D.resourceDelayDays, 2);
  assert.equal(rows.B.totalFloat, 3); assert.equal(rows.C.totalFloat, 0); assert.equal(rows.C.critical, true);
  assert.equal(rows.C.plannedStart, '2026-01-04');
  assert.equal(result.resources.feasible, true); assert.equal(result.resources.completeCoverage, false);
  assert.deepEqual(result.resources.conflicts, []);
  assert.deepEqual(run(plan), result);
});

test('resource scenario capacity changes can resolve contention; zero capacity leaves the task and successors unresolved', () => {
  const plan = createDefaultPlan(diamond);
  plan.resources.push({id: 'crew', name: 'Crew', unit: 'crew', capacity: 1, source: 'Roster'});
  plan.assignments.push(...['B', 'C'].map(activityId => ({activityId, resourceId: 'crew', units: 1, source: 'Work method'})));
  plan.scenarios.push({...scenario('double', []), levelResources: true, capacities: [{resourceId: 'crew', capacity: 2}]});
  assert.equal(run(plan, {scenarioId: 'double'}).project.duration, 9);
  plan.scenarios[0].capacities[0].capacity = 0;
  const result = run(plan, {scenarioId: 'double'}), rows = byId(result);
  assert.equal(result.project.resolved, false); assert.equal(result.project.finish, null);
  assert.equal(rows.A.start, '2026-01-01'); assert.equal(rows.B.start, null); assert.equal(rows.D.finish, null);
  assert.equal(rows.B.totalFloat, 3, 'float still describes the dependency schedule');
  assert.ok(rows.B.blockers.some(b => b.kind === 'resource-capacity'));
  assert.equal(result.resources.feasible, false);
});

test('tiny positive demand on zero capacity is never feasible and floating sums use scale-relative tolerance', () => {
  const plan = createDefaultPlan(diamond);
  plan.resources.push({id: 'tiny', name: 'Tiny share', unit: 'share', capacity: 0, source: 'Zero availability'});
  plan.assignments.push({activityId: 'A', resourceId: 'tiny', units: 1e-10, source: 'Explicit positive demand'});
  assert.equal(run(plan).resources.feasible, false);
  assert.equal(run(plan).resources.conflicts[0].demand, 1e-10);
  plan.resourceMode = 'level';
  assert.equal(run(plan).rows[0].start, null);
  plan.resourceMode = 'report'; plan.resources[0].capacity = .3;
  plan.assignments = [{activityId: 'B', resourceId: 'tiny', units: .1, source: 'B'}, {activityId: 'C', resourceId: 'tiny', units: .2, source: 'C'}];
  assert.deepEqual(run(plan).resources.conflicts, []);
});

test('an active hold blocks even future-start tasks; future recorded releases are not visible at an earlier cursor', () => {
  const baseline = schedule(['A,Later task,2026-01-10,2026-01-12,,Crew,,Area,a']);
  const plan = createDefaultPlan(baseline);
  let events = append([], event('hold', 'hold', {targetType: 'activity', targetId: 'A'}), baseline);
  events = append(events, event('released', 'release', {holdId: 'hold'}, '2026-01-20T12:00Z'), baseline);
  const evaluate = (extra = {}) => evaluatePlan({baseline, events, plan, asOf: '2026-01-01', ...extra});
  assert.equal(evaluate().rows[0].scenarioStatus, 'scheduled');
  assert.equal(evaluate().rows[0].start, null); assert.equal(evaluate().project.resolved, false);
  plan.scenarios.push({...scenario('release', []), releases: [{holdId: 'hold', releaseOn: '2026-01-14'}]});
  const result = evaluate({scenarioId: 'release'});
  assert.equal(result.rows[0].start, '2026-01-14'); assert.equal(result.rows[0].finish, '2026-01-16');
  assert.equal(result.rows[0].scenarioStatus, 'scheduled', 'assumed release does not mutate the journal');
  assert.ok(result.assumptions.some(a => a.includes('not a journal release')));
  assert.equal(evaluate({asOf: '2026-01-21'}).project.resolved, true);
});

test('overlapping holds each require an explicit assumed release and blocked predecessors explain unresolved descendants', () => {
  const plan = createDefaultPlan(diamond);
  let events = append([], event('h1', 'hold', {targetType: 'activity', targetId: 'A'}));
  events = append(events, event('h2', 'hold', {targetType: 'component', targetId: 'a'}));
  plan.scenarios.push({...scenario('release', []), releases: [{holdId: 'h1', releaseOn: '2026-01-02'}]});
  const result = run(plan, {events, scenarioId: 'release'});
  assert.equal(result.project.resolved, false);
  assert.ok(byId(result).D.blockers.some(b => b.id === 'h2'));
  assert.ok(result.rows.every(row => row.totalFloat === null));
  plan.scenarios[0].releases.push({holdId: 'h2', releaseOn: '2026-01-03'});
  assert.equal(run(plan, {events, scenarioId: 'release'}).project.finish, '2026-01-11');
});

test('typed quantity ownership excludes contextual components and keeps role, unit and currency groups separate', () => {
  const plan = quantityPlan();
  plan.quantities[0].rate = {amount: 2, currency: 'USD', source: 'Declared rate card'};
  role(plan, 'B', 'construction-output'); role(plan, 'C', 'demolition-input');
  plan.quantities.push(quantity('qB', {activityId: 'B', componentId: 'b', kind: 'area', unit: 'm2', amount: 5}),
    quantity('qC', {activityId: 'C', componentId: 'c', amount: 8, rate: {amount: 3, currency: 'CAD', source: 'Declared CAD rate'}}));
  const result = run(plan, {asOf: '2026-01-04'});
  assert.equal(result.quantities.groups.length, 3);
  assert.deepEqual(result.quantities.groups.map(g => [g.role, g.unit, g.total]),
    [['construction-output', 'm3', 10], ['construction-output', 'm2', 5], ['demolition-input', 'm3', 8]]);
  assert.deepEqual(result.quantities.values.map(v => [v.role, v.currency, v.total]),
    [['construction-output', 'USD', 20], ['demolition-input', 'CAD', 24]]);
  assert.equal(result.quantities.rows[0].plannedAmount, 10);
  assert.equal(result.quantities.rows[1].plannedAmount, 2.5);
  assert.ok(result.quantities.rows.every(q => q.simulatedAmount === 0 && q.fieldAmount === null));
  assert.equal(result.phases.find(p => p.activityId === 'D').role, 'context');
  role(plan, 'B', 'context');
  assert.throws(() => run(plan), /explicit construction-output/);
});

test('one lifecycle owner is allowed per component; aliases and duplicate units cannot double-count a quantity', () => {
  const baseline = schedule(['A,Build,2026-01-01,2026-01-01,,Crew,,Area,a', 'B,Inspect,2026-01-02,2026-01-02,A,Crew,,Area,a']);
  const plan = createDefaultPlan(baseline);
  role(plan, 'A', 'construction-output'); role(plan, 'B', 'inspection-target');
  assert.doesNotThrow(() => validatePlan(plan, baseline));
  for (const value of ['construction-output', 'demolition-input']) {
    role(plan, 'B', value);
    assert.throws(() => validatePlan(plan, baseline), /lifecycle ownership/);
  }
  const quantities = quantityPlan(); quantities.quantities.push(quantity('qAlias'));
  assert.throws(() => validatePlan(quantities, diamond), /Duplicate component quantity/);
  quantities.quantities.pop(); quantities.quantities[0].unit = 'm2';
  assert.throws(() => validatePlan(quantities, diamond), /kind and unit/);
});

test('numeric field evidence is unknown until reviewed, respects historical/rejected/superseding reports, and never becomes simulated completion', () => {
  const plan = quantityPlan();
  let events = reported(plan, [], 'qA', 4, 'seen1', '2026-01-01T09:00Z');
  events = append(events, event('accept1', 'review', {observationId: 'seen1', decision: 'accepted'}, '2026-01-01T10:00Z'));
  events = reported(plan, events, 'qA', 8, 'seen2', '2026-01-02T09:00Z', 'complete');
  events = append(events, event('reject2', 'review', {observationId: 'seen2', decision: 'rejected'}, '2026-01-02T10:00Z'));
  events = append(events, event('accept2', 'review', {observationId: 'seen2', decision: 'accepted'}, '2026-01-02T11:00Z'));
  const value = asOf => run(plan, {events, asOf}).quantities.rows[0];
  assert.equal(value('2026-01-01T09:30Z').fieldAmount, null);
  assert.equal(value('2026-01-01T10:30Z').fieldAmount, 4);
  assert.equal(value('2026-01-02T09:30Z').fieldAmount, null);
  assert.equal(value('2026-01-02T10:30Z').fieldAmount, null);
  assert.equal(value('2026-01-02T11:30Z').fieldAmount, 8);
  assert.equal(value('2026-01-02T11:30Z').simulatedAmount, 0);
  assert.equal(value('2026-01-02T11:30Z').fieldEvidence.reviewId, 'accept2');
  assert.equal(byId(run(plan, {events, asOf: '2026-01-02T11:30Z'})).A.scenarioStatus, 'working');
  assert.equal(byId(run(plan, {events, asOf: '2026-01-02T11:30Z'})).A.observedStatus, 'complete');
});

test('multiple quantities on one activity retain their own latest reviewed reports; a generic note cannot add a new amount', () => {
  const plan = quantityPlan();
  plan.quantities.push(quantity('area', {kind: 'area', unit: 'm2', amount: 20}));
  let events = reported(plan, [], 'qA', 4, 'volume-seen', '2026-01-01T08:00Z');
  events = append(events, event('volume-ok', 'review', {observationId: 'volume-seen', decision: 'accepted'}, '2026-01-01T09:00Z'));
  events = reported(plan, events, 'area', 6, 'area-seen', '2026-01-01T10:00Z');
  events = append(events, event('area-ok', 'review', {observationId: 'area-seen', decision: 'accepted'}, '2026-01-01T11:00Z'));
  events = append(events, event('generic', 'observe', {activityId: 'A', state: 'blocked'}, '2026-01-01T12:00Z'));
  assert.deepEqual(run(plan, {events}).quantities.rows.map(q => q.fieldAmount), [4, 6]);
  assert.equal(run(plan, {events}).rows[0].observedStatus, 'unknown');
  plan.fieldQuantities.push({quantityId: 'qA', observationId: 'generic', amount: 7, source: 'Site report 1'});
  assert.throws(() => run(plan, {events}), /recorded numerical observation/);
});

test('changing the accepted amount, total, measurement kind, lifecycle role or source invalidates the numeric review binding', () => {
  const plan = quantityPlan();
  let events = reported(plan, [], 'qA', 4, 'seen', '2026-01-01T09:00Z');
  events = append(events, event('ok', 'review', {observationId: 'seen', decision: 'accepted'}, '2026-01-01T10:00Z'));
  for (const mutate of [
    p => { p.fieldQuantities[0].amount = 5; },
    p => { p.quantities[0].amount = 11; },
    p => { p.quantities[0].kind = 'area'; p.quantities[0].unit = 'm2'; },
    p => { p.links[0].role = 'demolition-input'; },
    p => { p.fieldQuantities[0].source = 'Different evidence'; },
  ]) {
    const changed = structuredClone(plan); mutate(changed);
    assert.throws(() => run(changed, {events}), /recorded numerical observation/);
  }
  const excessive = structuredClone(plan); excessive.fieldQuantities[0].amount = 11;
  assert.throws(() => run(excessive, {events}), /reported field quantity/);
  assert.throws(() => quantityObservationReason(plan.quantities[0], 4), /explicit construction-output/);
});

test('same-timestamp prefix replay reveals numerical acceptance only after that review and still validates the hidden journal', async () => {
  const plan = quantityPlan();
  let events = reported(plan, [], 'qA', 4, 'seen', '2026-01-01T09:00Z');
  events = append(events, event('ok', 'review', {observationId: 'seen', decision: 'accepted'}));
  assert.equal(run(plan, {events, eventCount: 0}).quantities.rows[0].fieldAmount, null);
  assert.equal(run(plan, {events, eventCount: 1}).quantities.rows[0].fieldAmount, null);
  assert.equal(run(plan, {events, eventCount: 2}).quantities.rows[0].fieldAmount, 4);
  assert.equal(run(plan, {events, eventCount: 2, asOf: '2026-01-01T08:59Z'}).quantities.rows[0].fieldAmount, null);
  for (const eventCount of [-1, 3, .5, null, Infinity]) assert.throws(() => run(plan, {events, eventCount}), /prefix/);
  assert.throws(() => run(plan, {events: [...events, {...events[1], id: 'bad', at: '2025-12-31T09:00Z'}], eventCount: 0}), /chronological/);
  const receipt = await exportPlanReplay({baseline: diamond, events, plan, asOf: '2026-01-01', eventCount: 1});
  assert.equal(receipt.scheduleReplay.events.length, 2); assert.equal(receipt.eventCount, 1);
  const restored = await importPlanReplay(receipt, binding, parts);
  assert.equal(restored.events.length, 2); assert.equal(restored.result.quantities.rows[0].fieldAmount, null);
});

test('simulated completion counts the owned quantity without altering duration or inventing measured completion', () => {
  const plan = quantityPlan();
  const events = append([], event('done', 'complete', {activityId: 'A'}, '2026-01-03T09:00Z'));
  const result = run(plan, {events, asOf: '2026-01-03'});
  assert.equal(result.quantities.rows[0].simulatedAmount, 10); assert.equal(result.quantities.rows[0].fieldAmount, null);
  assert.equal(result.rows[0].duration, 3); assert.equal(result.project.duration, 9);
  assert.equal(result.rows[0].observedStatus, 'unknown');
});

test('strict nested schemas reject unsupported claims, malformed numbers, missing references and repeated overrides', () => {
  const mutations = [
    p => { p.verified = true; }, p => { p.links[0].measured = true; }, p => { p.links[0].source = ''; },
    p => { p.links[0].role = 'built'; }, p => { p.links[0].componentId = 'outside'; },
    p => { p.resources.push({id: 'r', name: 'R', unit: 'worker', capacity: null, source: 'Roster'}); },
    p => { p.resources.push({id: 'r', name: 'R', unit: 'worker', capacity: Infinity, source: 'Roster'}); },
    p => { p.resources.push({id: 'r', name: 'R', unit: 'worker', capacity: NaN, source: 'Roster'}); },
    p => { p.assignments.push({activityId: 'A', resourceId: 'missing', units: 1, source: 'Demand'}); },
    p => { p.scenarios.push({...scenario(), changes: [{activityId: 'C', durationDays: null, notBefore: null}]}); },
    p => { p.scenarios.push({...scenario(), changes: [{activityId: 'C', durationDays: -1, notBefore: null}]}); },
    p => { p.scenarios.push({...scenario(), changes: [{activityId: 'C', durationDays: Infinity, notBefore: null}]}); },
    p => { p.scenarios.push({...scenario(), changes: [{activityId: 'C', durationDays: 1.5, notBefore: null}]}); },
    p => { p.scenarios.push({...scenario(), changes: [scenario().changes[0], scenario().changes[0]]}); },
    p => { p.scenarios.push({...scenario(), name: 'Bad\nname'}); },
  ];
  for (const mutate of mutations) { const plan = createDefaultPlan(diamond); mutate(plan); assert.throws(() => validatePlan(plan, diamond)); }
  const plan = quantityPlan(); plan.quantities[0].rate = {amount: -1, currency: 'USD', source: 'Quote'};
  assert.throws(() => validatePlan(plan, diamond), /unit rate/);
  plan.quantities[0].rate = {amount: 1, currency: 'usd', source: 'Quote'};
  assert.throws(() => validatePlan(plan, diamond), /currency/);
});

test('source identity, horizon, quantity and finite work budgets refuse unsupported jobs before misleading output', () => {
  const stale = createDefaultPlan(diamond); stale.binding.revision++;
  assert.throws(() => validatePlan(stale, diamond), /source geometry/);
  const far = createDefaultPlan(diamond); far.scenarios.push({...scenario(), changes: [{activityId: 'C', durationDays: null, notBefore: '9999-12-31'}]});
  assert.throws(() => validatePlan(far, diamond), /horizon/);
  const huge = quantityPlan(); huge.quantities = Array(PLAN_LIMITS.quantities + 1).fill(huge.quantities[0]);
  assert.throws(() => validatePlan(huge, diamond), /at most/);
  const finish = new Date(Date.parse('2026-01-01T00:00Z') + (PLAN_LIMITS.horizonDays - 1) * 86_400_000).toISOString().slice(0, 10);
  const baseline = schedule(Array.from({length: 160}, (_, i) => `a${i},Work ${i},2026-01-01,${finish},,Crew,,Area,a`));
  const plan = createDefaultPlan(baseline); plan.resourceMode = 'level';
  plan.resources = Array.from({length: 4}, (_, i) => ({id: `r${i}`, name: `Resource ${i}`, unit: 'units', capacity: 1000, source: 'Explicit capacity'}));
  plan.assignments = baseline.activities.flatMap(a => plan.resources.map(r => ({activityId: a.id, resourceId: r.id, units: 1, source: 'Explicit demand'})));
  assert.throws(() => evaluatePlan({baseline, events: [], plan, asOf: '2026-01-01'}), /two million/);
});

test('calendar boundaries include weekends, leap days and one-day terminal dates', () => {
  for (const [start, finish, duration] of [['2028-02-28', '2028-03-01', 3], ['2026-01-02', '2026-01-05', 4], ['9999-12-31', '9999-12-31', 1]]) {
    const baseline = schedule([`A,Task,${start},${finish},,Crew,,Area,a`]);
    const result = evaluatePlan({baseline, events: [], plan: createDefaultPlan(baseline), asOf: start});
    assert.equal(result.project.duration, duration); assert.equal(result.rows[0].finish, finish);
  }
});

test('full source-bound receipt recomputes selected scenario, preserves every scenario, and detects tampered payload/result', async () => {
  const plan = createDefaultPlan(diamond); plan.scenarios.push(scenario(), scenario('slow', [{activityId: 'C', durationDays: 7, notBefore: null}]));
  const args = {baseline: diamond, events: [], plan, asOf: '2026-01-02', scenarioId: 'fast'};
  const receipt = await exportPlanReplay(args);
  assert.equal(receipt.scheduleReplay.sha256, (await exportScheduleReplay(diamond, [])).sha256);
  const restored = await importPlanReplay(JSON.stringify(receipt), binding, parts);
  assert.equal(restored.plan.scenarios.length, 2); assert.equal(restored.scenarioId, 'fast');
  assert.equal(restored.result.project.duration, 6); assert.deepEqual(restored.result, evaluatePlan(args));
  const changed = structuredClone(receipt); changed.plan.scenarios[0].changes[0].durationDays = 3;
  await assert.rejects(importPlanReplay(changed, binding, parts), /replay checksum/);
  await assert.rejects(importPlanReplay(await reseal(changed), binding, parts), /result checksum/);
  const resultHashChanged = structuredClone(receipt); resultHashChanged.resultSha256 = 'd'.repeat(64);
  await assert.rejects(importPlanReplay(await reseal(resultHashChanged), binding, parts), /result checksum/);
  await assert.rejects(importPlanReplay(receipt, {...binding, contentSha256: 'd'.repeat(64)}, parts), /scene|revision/);
  await assert.rejects(importPlanReplay(receipt, binding, parts.slice(1)), /component/);
  await assert.rejects(importPlanReplay(' '.repeat(MAX_PLAN_REPLAY_BYTES + 1), binding, parts), /8 MiB/);
  const extra = {...receipt, approved: true}; await assert.rejects(importPlanReplay(extra, binding, parts), /fields/);
});

test('receipt hashes include the full future journal and prefix even when the visible outcome is unchanged', async () => {
  const plan = createDefaultPlan(diamond);
  const events = append([], event('future', 'observe', {activityId: 'A', state: 'working'}, '2026-02-01T09:00Z'));
  const a = await exportPlanReplay({baseline: diamond, events, plan, asOf: '2026-01-01', eventCount: 0});
  const b = await exportPlanReplay({baseline: diamond, events, plan, asOf: '2026-01-01', eventCount: 1});
  assert.equal(a.scheduleReplay.sha256, b.scheduleReplay.sha256);
  assert.notEqual(a.sha256, b.sha256); assert.notEqual(a.resultSha256, b.resultSha256);
  const changed = structuredClone(a); changed.scheduleReplay.events[0].source = 'Altered later source';
  await assert.rejects(importPlanReplay(await reseal(changed), binding, parts), /Schedule replay checksum/);
});
