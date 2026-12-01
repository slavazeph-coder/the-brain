/** A local planning journal. Field reports and reviewer decisions never drive the scenario. */
import {sha256} from './operational-twin.mjs';
import {isScheduleDate, validateBaseline} from './work-schedule.mjs';

export const REPLAY_SCHEMA = 'brainsnn.work-schedule-replay.v1';
export const MAX_REPLAY_BYTES = 4 * 1024 * 1024;
const maxEvents = 2048;
const common = ['id', 'at', 'kind', 'source', 'reason'];
const extra = new Map(Object.entries({
  hold: ['targetType', 'targetId'],
  release: ['holdId'],
  complete: ['activityId'],
  reschedule: ['activityId', 'start', 'finish'],
  observe: ['activityId', 'state'],
  review: ['observationId', 'decision'],
}));
const fieldStates = new Set(['working', 'blocked', 'waiting', 'complete', 'unknown']);
const targetTypes = ['activity', 'component', 'zone', 'crew', 'equipment'];

function expectFields(record, fields) {
  if (!record || typeof record !== 'object' || Array.isArray(record) ||
      Object.keys(record).length !== fields.length || !fields.every(key => Object.hasOwn(record, key))) {
    throw Error('Unexpected or missing schedule record fields.');
  }
}

function timestamp(value) {
  const match = typeof value === 'string' &&
    /^(\d{4}-\d{2}-\d{2})T([01]\d|2[0-3]):([0-5]\d)(?::([0-5]\d)(?:\.(\d{1,3}))?)?Z$/.exec(value);
  if (!match || !isScheduleDate(match[1])) throw Error('Use a valid UTC date and time ending in Z.');
  return match[1] + 'T' + match[2] + ':' + match[3] + ':' + (match[4] || '00') + '.' + (match[5] || '').padEnd(3, '0') + 'Z';
}

function checkText(value, max, name) {
  if (typeof value !== 'string' || value.length > max || !value.trim() || /[\u0000-\u001f\u007f]/u.test(value)) {
    throw Error('Enter a single-line ' + name + ' of up to ' + max + ' characters.');
  }
}

function scopeKeys(activity) {
  return [['activity', activity.id], ['zone', activity.zone], ['crew', activity.crew], ['equipment', activity.equipment],
    ...activity.componentIds.map(id => ['component', id])].filter(([, id]) => id);
}

function journal(baseline) {
  const scopes = new Map(targetTypes.map(type => [type, new Map()]));
  const byId = new Map();
  for (const activity of baseline.activities) {
    byId.set(activity.id, activity);
    for (const [type, id] of scopeKeys(activity)) {
      if (!scopes.get(type).has(id)) scopes.get(type).set(id, new Map());
    }
  }
  return {byId, scopes, byEventId: new Map(), completed: new Map(), dates: new Map(), observed: new Map(),
    reviewed: new Map(), lastAt: ''};
}

function activeHolds(state, activity) {
  const result = [];
  for (const [type, id] of scopeKeys(activity)) {
    result.push(...state.scopes.get(type).get(id).values());
  }
  return result;
}

function applyEvent(state, input) {
  const fields = extra.get(input?.kind);
  if (!fields) throw Error('Unsupported work schedule event kind.');
  expectFields(input, [...common, ...fields]);
  checkText(input.source, 256, 'source or evidence locator');
  checkText(input.reason, 512, 'reason');
  if (typeof input.id !== 'string' || !/^[a-z0-9][a-z0-9_.:-]{0,63}$/i.test(input.id) || state.byEventId.has(input.id)) {
    throw Error('Use a unique event ID of 1 to 64 letters, digits, periods, colons, underscores or hyphens.');
  }
  const at = timestamp(input.at);
  if (at < state.lastAt) throw Error('Append events in chronological UTC order.');
  const event = Object.freeze({...input, at});
  const activity = state.byId.get(event.activityId);
  if (fields.includes('activityId') && !activity) throw Error('Unknown schedule activity.');

  switch (event.kind) {
    case 'hold': {
      const scope = state.scopes.get(event.targetType)?.get(event.targetId);
      if (!scope) throw Error('Choose a hold target used by this schedule.');
      scope.set(event.id, event);
      break;
    }
    case 'release': {
      const hold = state.byEventId.get(event.holdId);
      if (hold?.kind !== 'hold' || !state.scopes.get(hold.targetType).get(hold.targetId).delete(hold.id)) {
        throw Error('Release an existing, active hold.');
      }
      break;
    }
    case 'complete':
      if (state.completed.has(activity.id)) throw Error('This activity already has a simulated completion.');
      if (at.slice(0, 10) < (state.dates.get(activity.id)?.start ?? activity.start)) {
        throw Error('Move the scheduled start earlier before simulating an early completion.');
      }
      if (activeHolds(state, activity).length || activity.predecessors.some(id => !state.completed.has(id))) {
        throw Error('Clear active holds and finish the predecessors before simulating completion.');
      }
      state.completed.set(activity.id, event);
      break;
    case 'reschedule':
      if (state.completed.has(activity.id)) throw Error('A completed scenario activity cannot be rescheduled.');
      if (!isScheduleDate(event.start) || !isScheduleDate(event.finish) || event.start > event.finish) {
        throw Error('Use valid revised dates with finish on or after start.');
      }
      state.dates.set(activity.id, event);
      break;
    case 'observe':
      if (!fieldStates.has(event.state)) throw Error('Unknown field observation state.');
      state.observed.set(activity.id, event);
      break;
    case 'review':
      if (state.byEventId.get(event.observationId)?.kind !== 'observe' || !['accepted', 'rejected'].includes(event.decision)) {
        throw Error('Review an existing field observation with an accepted or rejected decision.');
      }
      state.reviewed.set(event.observationId, event);
      break;
  }
  state.byEventId.set(event.id, event);
  state.lastAt = at;
  return event;
}

function checkCount(events) {
  if (!Array.isArray(events) || events.length > maxEvents) throw Error('Use up to ' + maxEvents + ' schedule events.');
}

function readJournal(baseline, events) {
  checkCount(events);
  const state = journal(baseline);
  for (const event of events) applyEvent(state, event);
  return state;
}

export function appendScheduleEvent(baseline, events, event) {
  checkCount(events);
  if (events.length === maxEvents) throw Error('Work schedule event limit reached.');
  const state = readJournal(baseline, events);
  applyEvent(state, event);
  return Object.freeze([...state.byEventId.values()]);
}

function snapshot(baseline, state, day) {
  const rows = new Map();
  function evaluate(activity) {
    if (rows.has(activity.id)) return rows.get(activity.id);
    const revision = state.dates.get(activity.id);
    const currentStart = revision?.start ?? activity.start;
    const currentFinish = revision?.finish ?? activity.finish;
    const observation = state.observed.get(activity.id) ?? null;
    const review = observation ? state.reviewed.get(observation.id) ?? null : null;
    const row = {id: activity.id, currentStart, currentFinish, status: 'working',
      reason: 'Within the planned work window. No active hold or unfinished predecessor.',
      causeEventIds: [], observedStatus: review?.decision === 'accepted' ? observation.state : 'unknown', observation, review,
      revisionEventId: revision?.id ?? null};

    const completion = state.completed.get(activity.id);
    const holds = activeHolds(state, activity);
    if (completion) {
      row.status = 'complete';
      row.reason = completion.reason;
      row.causeEventIds = [completion.id];
    } else if (day < currentStart) {
      row.status = 'scheduled';
      row.reason = 'Scheduled to start ' + currentStart + '.';
    } else if (holds.length) {
      row.status = 'blocked';
      row.causeEventIds = holds.map(hold => hold.id);
      row.reason = holds[0].targetId + ': ' + holds[0].reason;
      if (holds.length > 1) row.reason += ' (' + (holds.length - 1) + ' additional active holds)';
    } else {
      const unfinished = activity.predecessors.filter(id => !state.completed.has(id));
      if (unfinished.length) {
        const predecessors = unfinished.map(id => evaluate(state.byId.get(id)));
        const causes = [...new Set(predecessors.flatMap(predecessor => predecessor.causeEventIds))];
        const first = state.byId.get(unfinished[0]);
        row.status = 'waiting';
        row.causeEventIds = causes;
        row.reason = 'Waiting for ' + first.name + (unfinished.length > 1 ? ' and ' + (unfinished.length - 1) + ' other predecessors' : '') + '.';
        if (causes.length) {
          const affected = predecessors.find(predecessor => predecessor.causeEventIds.length);
          const hold = state.byEventId.get(affected.causeEventIds[0]);
          row.reason += ' ' + state.byId.get(affected.id).name + ' depends on the held ' + hold.targetType + ' ' +
            hold.targetId + ': ' + hold.reason;
        }
      } else if (day > currentFinish) {
        row.status = 'overdue';
        row.reason = 'Planned finish ' + currentFinish + ' passed without a simulated completion.';
      }
    }
    rows.set(activity.id, row);
    return row;
  }
  return baseline.activities.map(evaluate);
}

/** Calendar dates are inclusive in UTC. A historical cursor only sees the log prefix available at that time. */
export function evaluateSchedule(baseline, events, asOf) {
  const until = isScheduleDate(asOf) ? asOf + 'T23:59:59.999Z' : timestamp(asOf);
  checkCount(events);
  const state = journal(baseline), day = until.slice(0, 10);
  let historical;
  for (const event of events) {
    if (!historical && timestamp(event?.at) > until) historical = snapshot(baseline, state, day);
    applyEvent(state, event);
  }
  return historical ?? snapshot(baseline, state, day);
}

function canonical(value) {
  return JSON.stringify(value, (_key, item) => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) return item;
    return Object.fromEntries(Object.keys(item).sort().map(key => [key, item[key]]));
  });
}

function checkedBytes(text) {
  if (text.length > MAX_REPLAY_BYTES || new TextEncoder().encode(text).length > MAX_REPLAY_BYTES) {
    throw Error('Work schedule replay exceeds 4 MiB.');
  }
  return text;
}

/** The checksum detects accidental changes. Anyone holding the journal can calculate a new one. */
export async function exportScheduleReplay(baseline, events) {
  const state = readJournal(baseline, events);
  const payload = {schema: REPLAY_SCHEMA, baseline: structuredClone(baseline), events: [...state.byEventId.values()]};
  const checksum = await sha256(checkedBytes(canonical(payload)));
  const receipt = {...payload, sha256: checksum};
  checkedBytes(JSON.stringify(receipt));
  return receipt;
}

export async function importScheduleReplay(input, binding, parts) {
  const source = typeof input === 'string' ? JSON.parse(checkedBytes(input)) : input;
  expectFields(source, ['schema', 'sha256', 'baseline', 'events']);
  if (source.schema !== REPLAY_SCHEMA || typeof source.sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(source.sha256)) {
    throw Error('Invalid work schedule replay schema or integrity checksum.');
  }
  checkedBytes(JSON.stringify(source));
  const baseline = validateBaseline(source.baseline, binding, parts);
  const events = Object.freeze([...readJournal(baseline, source.events).byEventId.values()]);
  const checksum = source.sha256;
  const payload = {schema: REPLAY_SCHEMA, baseline, events};
  if (await sha256(checkedBytes(canonical(payload))) !== checksum) throw Error('Schedule replay checksum does not match its contents.');
  return {baseline, events};
}

const maxTransitionWork = 1_000_000;
const encoder = new TextEncoder();
function dayAfter(date) {
  if (date === '9999-12-31') return null;
  return new Date(Date.parse(date + 'T00:00:00.000Z') + 86_400_000).toISOString().slice(0, 10);
}

function activityState(row) {
  return {scenario: row.status, reviewedField: row.observedStatus, reason: row.reason, causeEventIds: row.causeEventIds,
    currentStart: row.currentStart, currentFinish: row.currentFinish, revisionEventId: row.revisionEventId,
    observationId: row.observation?.id ?? null,
    reviewId: row.review?.id ?? null};
}

function stateChanged(before, after) {
  return before.status !== after.status || before.observedStatus !== after.observedStatus || before.reason !== after.reason ||
    before.revisionEventId !== after.revisionEventId || before.currentStart !== after.currentStart || before.currentFinish !== after.currentFinish ||
    before.observation?.id !== after.observation?.id || before.review?.id !== after.review?.id ||
    before.causeEventIds.length !== after.causeEventIds.length ||
    before.causeEventIds.some((id, index) => id !== after.causeEventIds[index]);
}

/** Bound the work by actual date boundaries and events in the requested window.
 * The mode at midnight changes before events timestamped at that instant. Events sharing a timestamp retain journal order.
 */
export async function exportScheduleTransitions(baseline, events, from, through) {
  const begin = isScheduleDate(from) ? from + 'T00:00:00.000Z' : timestamp(from);
  const end = isScheduleDate(through) ? through + 'T23:59:59.999Z' : timestamp(through);
  if (begin > end) throw Error('Choose a transition range with end on or after start.');
  const replay = await exportScheduleReplay(baseline, events);
  const plan = replay.baseline;
  const ticks = new Map();
  function tick(at) {
    if (!ticks.has(at)) ticks.set(at, {calendar: false, events: []});
    return ticks.get(at);
  }
  function addBoundary(date) {
    if (!date) return;
    const at = date + 'T00:00:00.000Z';
    if (at >= begin && at <= end) tick(at).calendar = true;
  }
  for (const activity of plan.activities) {
    addBoundary(activity.start);
    addBoundary(dayAfter(activity.finish));
  }
  const state = journal(plan);
  for (const event of replay.events) {
    if (event.at > end) break;
    if (event.kind === 'reschedule') {
      addBoundary(event.start);
      addBoundary(dayAfter(event.finish));
    }
    if (event.at < begin) applyEvent(state, event);
    else tick(event.at).events.push(event);
  }
  const checkpoints = [...ticks.keys()].sort();
  const workPerSnapshot = plan.activities.reduce((sum, a) => sum + 1 + a.predecessors.length + a.componentIds.length, 0);
  const snapshots = [...ticks.values()].reduce((sum, t) => sum + Number(t.calendar) + t.events.length, 1);
  if (snapshots * workPerSnapshot > maxTransitionWork) {
    throw Error('This transition range exceeds one million activity and reference evaluations. Choose a shorter range.');
  }
  const priorInstant = new Date(Date.parse(begin) - 1).toISOString();
  let previous = snapshot(plan, state, priorInstant.slice(0, 10));
  const sourceIds = new Set();
  function summary(row) {
    row.causeEventIds.forEach(id => sourceIds.add(id));
    if (row.observation) sourceIds.add(row.observation.id);
    if (row.review) sourceIds.add(row.review.id);
    if (row.revisionEventId) sourceIds.add(row.revisionEventId);
    return activityState(row);
  }
  const steps = [];
  let bytes = 0;
  function account(value) {
    bytes += encoder.encode(JSON.stringify(value)).length;
    if (bytes > MAX_REPLAY_BYTES) throw Error('The transition report exceeds 4 MiB. Choose a shorter range.');
  }
  const initial = previous.map((row, index) => {
    const activity = plan.activities[index];
    const entry = {activityId: row.id, name: activity.name, crew: activity.crew, equipment: activity.equipment,
      zone: activity.zone, componentIds: activity.componentIds, predecessors: activity.predecessors, state: summary(row)};
    account(entry);
    return entry;
  });
  function record(at, event) {
    const current = snapshot(plan, state, at.slice(0, 10)), changes = [];
    for (let index = 0; index < current.length; index++) {
      if (stateChanged(previous[index], current[index])) {
        const change = {activityId: current[index].id, before: summary(previous[index]), after: summary(current[index])};
        account(change);
        changes.push(change);
      }
    }
    if (changes.length) {
      const trigger = event ? {kind: 'event', eventId: event.id} : {kind: 'calendar'};
      if (event) sourceIds.add(event.id);
      const step = {at, trigger, changes};
      account({at, trigger});
      steps.push(step);
    }
    previous = current;
  }
  for (const at of checkpoints) {
    const checkpoint = ticks.get(at);
    if (checkpoint.calendar) record(at, null);
    for (const event of checkpoint.events) {
      applyEvent(state, event);
      record(at, event);
    }
  }
  const result = {schema: 'brainsnn.work-schedule-transitions.v1', from: begin, through: end,
    initialAsOf: priorInstant, replaySha256: replay.sha256, binding: plan.binding, initial, steps,
    sourceEvents: replay.events.filter(event => sourceIds.has(event.id))};
  checkedBytes(JSON.stringify(result));
  return result;
}
