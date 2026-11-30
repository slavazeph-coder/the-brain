import test from 'node:test';
import assert from 'node:assert/strict';
import {isScheduleDate, parseScheduleCsv, SCHEDULE_HEADER} from '../../brainsnn-r3f-app/public/world/work-schedule.mjs';
import {appendScheduleEvent, evaluateSchedule, exportScheduleReplay, exportScheduleTransitions, importScheduleReplay, MAX_REPLAY_BYTES} from '../../brainsnn-r3f-app/public/world/work-schedule-events.mjs';

const binding = {
  sceneSha256: 'a'.repeat(64), sourceSha256: 'b'.repeat(64), contentSha256: 'c'.repeat(64),
  revision: 2, units: 'm', coordinateFrame: 'right-handed-y-up',
};
const parts = ['door', 'plant', 'office'].map(componentId => ({componentId}));
const baseline = parseScheduleCsv([SCHEDULE_HEADER,
  'install,Install air handler,2026-11-30,2026-12-01,deliver,Mechanical,Rig,Plant,plant',
  'deliver,Deliver air handler,2026-11-30,2026-11-30,,Logistics,Cart,Access,door|plant',
  'inspect,Inspect office,2026-11-30,2026-12-01,,Inspector,,Office,office',
  'handover,Hand over equipment,2026-11-30,2026-12-01,install,Test team,,Plant,plant',
].join('\n'), binding, parts);

const day = '2026-11-30';
function event(id, kind, extra, at = day + 'T09:00Z') {
  return {id, at, kind, source: 'Scenario A', reason: 'Documented cause ' + id, ...extra};
}
const closed = event('close', 'hold', {targetType: 'component', targetId: 'door'});
const reopen = event('reopen', 'release', {holdId: 'close'}, day + 'T11:00:00.000Z');
const complete = event('done', 'complete', {activityId: 'deliver'}, '2026-12-01T08:24:00Z');
const add = (events, record) => appendScheduleEvent(baseline, events, record);
const rowMap = (events, asOf = day) => Object.fromEntries(evaluateSchedule(baseline, events, asOf).map(row => [row.id, row]));

test('a simulated closure explains its effects through two predecessor links; unrelated work and field facts are unchanged', () => {
  const initial = rowMap([]);
  assert.equal(initial.deliver.status, 'working');
  assert.equal(initial.deliver.observedStatus, 'unknown');
  assert.equal(initial.install.status, 'waiting');
  assert.equal(initial.inspect.status, 'working');
  const first = add([], closed);
  const now = rowMap(first);
  assert.equal(now.deliver.status, 'blocked');
  assert.equal(now.install.status, 'waiting');
  assert.match(now.install.reason, /Deliver air handler/);
  assert.match(now.handover.reason, /Documented cause close/);
  assert.deepEqual(now.install.causeEventIds, [closed.id]);
  assert.deepEqual(now.handover.causeEventIds, [closed.id]);
  assert.deepEqual(now.inspect, initial.inspect);
  assert.equal(now.deliver.observedStatus, 'unknown');
  assert.deepEqual(rowMap(first, day + 'T08:59:59.999Z'), initial);
  const released = add(first, reopen);
  assert.equal(rowMap(released, day + 'T10:59:59.999Z').deliver.status, 'blocked');
  assert.deepEqual(rowMap(released), initial);
  assert.equal(rowMap(released, '2026-12-01').deliver.status, 'overdue');
  assert.equal(rowMap(add(released, complete), '2026-12-01').install.status, 'working');
  assert.equal(rowMap(add(released, complete), '2026-12-01').deliver.observedStatus, 'unknown');
});

test('overlapping component, activity, equipment, crew and work-area holds release independently', () => {
  let log = add([], closed);
  for (const [type, targetId] of [['crew', 'Logistics'], ['equipment', 'Cart'], ['zone', 'Access'], ['activity', 'deliver']]) {
    log = add(log, event(type, 'hold', {targetType: type, targetId}));
  }
  log = add(log, reopen);
  const held = rowMap(log);
  assert.equal(held.deliver.status, 'blocked');
  assert.deepEqual(new Set(held.deliver.causeEventIds), new Set(['activity', 'crew', 'equipment', 'zone']));
  assert.deepEqual(new Set(held.handover.causeEventIds), new Set(held.deliver.causeEventIds));
  assert.equal(held.inspect.status, 'working');
  assert.throws(() => add(log, {...reopen, id: 'duplicate-release'}), /active hold/);
  assert.throws(() => add(log, complete), /holds/);
});

test('a new report returns observed state to unknown until reviewed; scenario status remains independent', () => {
  const observe = event('observation', 'observe', {activityId: 'deliver', state: 'blocked', source: 'Walk 2, frame 94'});
  const accept = event('operator', 'review', {observationId: 'observation', decision: 'accepted', source: 'Field review 19'});
  const observed = add([], observe);
  assert.equal(rowMap(observed).deliver.observedStatus, 'unknown');
  assert.equal(rowMap(observed).deliver.observation.source, 'Walk 2, frame 94');
  const reviewed = add(observed, accept);
  const row = rowMap(reviewed).deliver;
  assert.equal(row.status, 'working');
  assert.equal(row.observedStatus, 'blocked');
  assert.equal(row.review.id, 'operator');
  assert.equal(rowMap(add(reviewed, {...observe, id: 'new-look', state: 'unknown'})).deliver.observedStatus, 'unknown');
  assert.equal(rowMap(add(reviewed, {...accept, id: 'retracted', decision: 'rejected'})).deliver.observedStatus, 'unknown');
  assert.equal(rowMap(reviewed).install.observation, null);
});

test('dated planner revisions preserve the frozen baseline and apply only after the event', () => {
  const revised = event('rev1', 'reschedule', {activityId: 'deliver', start: '2026-12-03', finish: '2026-12-04'});
  const log = add([], revised);
  assert.equal(rowMap(log, day + 'T08:59Z').deliver.currentStart, day);
  const row = rowMap(log).deliver;
  assert.equal(row.status, 'scheduled');
  assert.equal(row.currentFinish, '2026-12-04');
  assert.equal(baseline.activities[1].start, day);
  assert.throws(() => add(log, complete), /scheduled start/);
  assert.equal(rowMap(log, '2026-12-03').deliver.status, 'working');
  assert.throws(() => add([], {...revised, finish: '2026-12-02'}), /revised dates/);
  assert.equal(isScheduleDate('2026-02-29'), false);
});

test('the journal rejects unsupported claims, dangling links, invalid calendar values and time reversal', () => {
  const held = add([], closed);
  for (const input of [
    {...closed, completedOnSite: true}, {...closed, source: ''}, {...closed, reason: ' '}, {...closed, at: '2026-02-29T09:00Z'},
    {...closed, at: '2026-11-30T24:00Z'}, {...closed, at: '2026-11-30T09:10'}, {...closed, targetType: 'constructor'},
    {...closed, targetId: 'absent'}, {...reopen, holdId: 'missing'}, {...complete, activityId: 'install'},
    event('bad-observe', 'observe', {activityId: 'deliver', state: 'verified'}),
    event('bad-review', 'review', {observationId: 'close', decision: 'accepted'}),
  ]) assert.throws(() => add([], input));
  assert.throws(() => add(held, {...reopen, at: day + 'T08:00Z'}), /chronological/);
  assert.throws(() => evaluateSchedule(baseline, [closed, {...reopen, at: day + 'T08:00Z'}], day + 'T07:00Z'), /chronological/);
  assert.throws(() => add(held, closed), /unique/);
  assert.throws(() => add(held, {...closed, id: 'x', kind: '__proto__'}), /Unsupported/);
  assert.throws(() => add(add([], complete), {...complete, id: 'again'}), /already/);
  assert.throws(() => add(add([], complete), event('again', 'reschedule', {activityId: 'deliver', start: day, finish: day}, complete.at)), /rescheduled/);
});

test('normalized immutable events and source-bound replay round-trip; alterations and stale scenes are rejected', async () => {
  const caller = {...closed};
  let log = add([], caller);
  caller.reason = 'not part of the recorded event';
  assert.equal(log[0].reason, closed.reason);
  assert.equal(log[0].at, day + 'T09:00:00.000Z');
  assert.throws(() => { log[0].reason = 'mutate'; }, TypeError);
  assert.throws(() => log.pop(), TypeError);
  log = add(log, reopen);
  const receipt = await exportScheduleReplay(baseline, log);
  const serialized = JSON.stringify(receipt, null, 2);
  const readback = await importScheduleReplay(serialized, binding, parts);
  assert.deepEqual(readback.events, log);
  for (const at of [day + 'T08:00Z', day + 'T10:00Z', day + 'T12:00Z', '2026-12-01']) {
    assert.deepEqual(evaluateSchedule(readback.baseline, readback.events, at), evaluateSchedule(baseline, log, at));
  }
  receipt.events = receipt.events.map(entry => ({...entry, source: 'altered'}));
  await assert.rejects(importScheduleReplay(receipt, binding, parts), /checksum/);
  await assert.rejects(importScheduleReplay(serialized, {...binding, revision: 3}, parts), /scene|revision/);
  await assert.rejects(importScheduleReplay(serialized, binding, parts.slice(1)), /component/);
  await assert.rejects(importScheduleReplay(' '.repeat(MAX_REPLAY_BYTES + 1), binding, parts), /4 MiB/);
});

test('transition audit records UTC date changes before same-timestamp holds and releases; the initial state precedes the inclusive range', async () => {
  const midnight = day + 'T00:00:00Z';
  const events = add(add([], {...closed, at: midnight}), {...reopen, at: midnight});
  const report = await exportScheduleTransitions(baseline, events, day, '2026-12-02');
  assert.equal(report.replaySha256, (await exportScheduleReplay(baseline, events)).sha256);
  assert.equal(report.initialAsOf, '2026-11-29T23:59:59.999Z');
  assert.ok(report.initial.every(row => row.state.scenario === 'scheduled'));
  const {crew, equipment, zone, componentIds, predecessors} = report.initial.find(row => row.activityId === 'install');
  assert.deepEqual({crew, equipment, zone, componentIds, predecessors},
    {crew: 'Mechanical', equipment: 'Rig', zone: 'Plant', componentIds: ['plant'], predecessors: ['deliver']});
  assert.deepEqual(report.steps.slice(0, 3).map(step => step.trigger), [
    {kind: 'calendar'}, {kind: 'event', eventId: 'close'}, {kind: 'event', eventId: 'reopen'},
  ]);
  const impact = report.steps[1].changes;
  assert.ok(!impact.some(row => row.activityId === 'inspect'));
  const waiting = impact.find(row => row.activityId === 'install');
  assert.equal(waiting.before.scenario, 'waiting');
  assert.deepEqual(waiting.after.causeEventIds, ['close']);
  assert.deepEqual(report.sourceEvents.map(e => e.id), ['close', 'reopen']);
  assert.ok(report.steps.some(step => step.at === '2026-12-01T00:00:00.000Z' &&
    step.changes.some(c => c.activityId === 'deliver' && c.after.scenario === 'overdue')));
  assert.ok(report.steps.some(step => step.at === '2026-12-02T00:00:00.000Z' &&
    step.changes.some(c => c.activityId === 'inspect' && c.after.scenario === 'overdue')));
});

test('transition audit skips superseded date boundaries, traces field evidence, handles sparse millennia, and respects cutoff', async () => {
  let log = add([], event('rev', 'reschedule', {activityId: 'deliver', start: '2999-12-01', finish: '2999-12-05'}));
  log = add(log, event('seen', 'observe', {activityId: 'deliver', state: 'blocked', source: 'Frame 30'}));
  log = add(log, event('reviewed', 'review', {observationId: 'seen', decision: 'accepted', source: 'Review A'}));
  const report = await exportScheduleTransitions(baseline, log, '2026-12-01', '9999-12-31');
  const deliverySteps = report.steps.filter(step => step.changes.some(c => c.activityId === 'deliver'));
  assert.deepEqual(deliverySteps.map(step => step.at.slice(0, 10)), ['2999-12-01', '2999-12-06']);
  assert.equal(report.initial.find(row => row.activityId === 'deliver').state.reviewedField, 'blocked');
  assert.equal(report.sourceEvents.find(e => e.id === 'seen').source, 'Frame 30');
  assert.equal(report.sourceEvents.find(e => e.id === 'rev').kind, 'reschedule');
  assert.equal(report.sourceEvents.find(e => e.id === 'reviewed').source, 'Review A');
  const partial = await exportScheduleTransitions(baseline, log, day + 'T06:00Z', day + 'T08:00:00.001Z');
  assert.deepEqual(partial.steps, []);
  assert.deepEqual(partial.sourceEvents, []);
  await assert.rejects(exportScheduleTransitions(baseline, log, '9999-12-31', day), /end on or after start/);
});

test('one simulated zone hold affects eleven assigned resources while twenty-three other resources keep working', () => {
  const csv = [SCHEDULE_HEADER, ...Array.from({length: 34}, (_, i) =>
    `r${i},Assignment ${i},${day},${day},,Crew ${i},,Area ${i < 11 ? 'A' : 'B'},${i < 11 ? 'door' : 'office'}`)].join('\n');
  const plan = parseScheduleCsv(csv, binding, parts);
  const hold = event('close-area', 'hold', {targetType: 'zone', targetId: 'Area A'});
  const rows = evaluateSchedule(plan, appendScheduleEvent(plan, [], hold), day);
  assert.equal(rows.filter(row => row.status === 'blocked').length, 11);
  assert.equal(rows.filter(row => row.status === 'working').length, 23);
  assert.ok(rows.every(row => row.observedStatus === 'unknown'));
});

test('oversized transition requests refuse before evaluating an expensive timeline', async () => {
  const csv = [SCHEDULE_HEADER, ...Array.from({length: 500}, (_, i) =>
    `r${i},Assignment,${day},${day},,Team,,Work zone,door`)].join('\n');
  const plan = parseScheduleCsv(csv, binding, parts);
  const events = Array.from({length: 1000}, (_, i) => event('h' + i, 'hold', {targetType: 'zone', targetId: 'Work zone'}));
  await assert.rejects(exportScheduleTransitions(plan, events, day, day), /shorter range/);
  const smaller = await exportScheduleTransitions(plan, events, day + 'T08:00Z', day + 'T08:30Z');
  assert.equal(smaller.initial.length, 500);
  assert.deepEqual(smaller.steps, []);
});

test('branching dependencies attribute the reported hold to its own predecessor', () => {
  const csv = [SCHEDULE_HEADER,
    `east,East work,${day},${day},,A,,East,office`,
    `west,West work,${day},${day},,B,,West,door`,
    `follow,Final check,${day},${day},east|west,C,,Building,plant`,
  ].join('\n');
  const plan = parseScheduleCsv(csv, binding, parts);
  const [,, follow] = evaluateSchedule(plan, appendScheduleEvent(plan, [], closed), day);
  assert.match(follow.reason, /West work depends on the held component door: Documented cause close/);
  assert.deepEqual(follow.causeEventIds, [closed.id]);
});
