// Shared with XIO Connect. Local, deterministic workload estimates only.
// The fixed fixture is checked against runGrace() by the BrainSNN tests.
import { hotelSnapshot, HOTEL_TTL_MS } from './hotel.mjs';
import { encodeHandoff } from './successor.mjs';

export const workforceDefaults = Object.freeze({
  guests: 10, staff: 2, robots: 1, seed: 7, station: 'pickup', walkSpeed: 1.2
});
export const hotelWork = Object.freeze({
  distance: 28.972651, trips: 24, targetMinutes: 35, speed: 0.5, hourlyCost: 30, robotHourlyCost: 12
});
const round = n => Math.round(n * 100) / 100;
function requireValue(ok, reason) {
  if (!ok) throw new Error(reason);
}

function parameters(options) {
  requireValue(options && typeof options === 'object' && !Array.isArray(options) &&
    Object.keys(options).every(k => Object.hasOwn(workforceDefaults, k)), 'Unknown workforce settings.');
  const input = { ...workforceDefaults, ...options };
  for (const [key, lo, hi] of [['guests',0,30],['staff',1,8],['robots',1,6],['seed',1,999999]]) {
    requireValue(Number.isInteger(input[key]) && input[key] >= lo && input[key] <= hi,
      'Set ' + key + ' to a whole number between ' + lo + ' and ' + hi + '.');
  }
  requireValue(['pickup','service'].includes(input.station), 'Choose a staging position.');
  requireValue(Number.isFinite(input.walkSpeed) && input.walkSpeed >= 0.5 && input.walkSpeed <= 2.5,
    'Set walking speed between 0.5 and 2.5 m/s.');
  return input;
}

// Paired runs see the same minute of foot traffic. Reserve a clear gap at
// the end of each minute so even a very busy crossing eventually drains.
function traffic({ seed, guests, walkSpeed }) {
  let state = seed;
  const random = () => ((state = (Math.imul(state, 1664525) + 1013904223) >>> 0) / 4294967296);
  return Array.from({length: guests}, (_, i) => {
    const start = 52 * (i + random()) / guests;
    return { start, end: start + 1.8 / walkSpeed, side: i % 2 ? 1 : -1 };
  });
}

// One shared crossing at 76% of the selected route. Merge arrivals from both
// directions in chronological order. A worker/robot must find a free interval
// before entering. No predicted positions are sent to a motion controller.
function shift(input, job, waves, manual, taskTiming = null) {
  const fleet = manual ? input.staff : input.robots;
  const station = manual || input.station === 'pickup' ? 0 : 0.2;
  const speed = manual ? input.walkSpeed : job.speed;
  // The reviewed task trial staffs the two endpoints separately. The original
  // public workforce exercise still assumes guest collection at the drop.
  const handling = taskTiming ? taskTiming.handlingSec / 2 : 12;
  const prep = handling + station * job.distance / input.walkSpeed; // carry to relay
  let dropFree = 0;
  const back = station * job.distance / input.walkSpeed;
  const workers = Array(input.staff).fill(0);
  const queue = [], events = [], jobs = [];
  let next = 0, freeAt = 0, pickupFree = 0, wait = 0, conflicts = 0, labour = 0, runtime = 0;

  function leg(task, returning, start) {
    const from = returning ? 1 : station, to = returning ? station : 1;
    const arrival = start + Math.abs(0.76 - from) * job.distance / speed;
    queue.push({ task, returning, start, from, to, arrival });
  }
  function prepare(unit, at) {
    const worker = manual ? unit : workers.indexOf(Math.min(...workers));
    // A single pickup bay releases loads at least four seconds apart.
    const begin = Math.max(at, workers[worker], pickupFree);
    pickupFree = begin + 4;
    const depart = begin + prep + (taskTiming?.teleopSec ?? 0);
    workers[worker] = begin + prep + back;
    const task = { number: ++next, unit, worker, begin, depart, staffBack: workers[worker], station };
    jobs.push(task);
    if (!manual) labour += prep + back;
    leg(task, false, depart);
  }
  for (let i = 0; i < Math.min(fleet, job.trips); i++) prepare(i, 0);
  while (queue.length) {
    queue.sort((a,b) => a.arrival - b.arrival || a.task.unit - b.task.unit);
    const event = queue.shift();
    const { task, returning, arrival, to } = event;
    const occupancy = Math.min(2, 0.9 / speed);
    let enter = Math.max(arrival, freeAt);
    const minute = Math.floor(enter / 60) * 60;
    for (const wave of waves) {
      if (minute + wave.start >= enter + occupancy) break;
      if (minute + wave.end > enter) enter = minute + wave.end;
    }
    // A crossing at the minute boundary may also overlap the next wave.
    if (enter + occupancy > minute + 60) {
      for (const wave of waves) {
        if (minute + 60 + wave.start >= enter + occupancy) break;
        if (minute + 60 + wave.end > enter) enter = minute + 60 + wave.end;
      }
    }
    freeAt = enter + occupancy;
    // Sum travel once so a split at 76% cannot turn an exact deadline into a miss.
    const end = event.start + Math.abs(to - event.from) * job.distance / speed + (enter - arrival);
    if (enter > arrival) { wait += enter - arrival; conflicts++; }
    events.push({ ...event, enter, end });
    if (!returning) {
      if (taskTiming) {
        // One receiving bay. Queue time consumes robot time, not staff time.
        task.delivered = Math.max(end, dropFree) + handling;
        dropFree = task.delivered;
        labour += handling;
      } else task.delivered = end + 12;
      leg(task, true, task.delivered);
    } else {
      task.returned = end;
      if (manual) labour += end - task.begin;
      else runtime += end - task.begin;
      if (next < job.trips) prepare(task.unit, end);
    }
  }
  const elapsed = Math.max(...jobs.map(j => j.delivered));
  return {
    events, jobs, elapsed, wait, conflicts, labour, runtime,
    completed: jobs.filter(j => j.delivered <= job.targetMinutes * 60 + 1e-9).length,
    cost: (labour * job.hourlyCost + runtime * job.robotHourlyCost) / 3600,
  };
}

function validateJob(job) {
  requireValue(Number.isInteger(job.trips) && job.trips > 0 && job.trips <= 256 &&
    [[job.distance,.000001,100000],[job.targetMinutes,.1,1440],[job.speed,.01,3]].every(
      ([x,lo,hi]) => Number.isFinite(x) && x >= lo && x <= hi) &&
    [job.hourlyCost, job.robotHourlyCost].every(x => Number.isFinite(x) && x >= 0 && x <= 1e6),
    'Use a planned route with a finite distance, speed, goal and rates.');
}

// Reuse the same crossing, fleet and return scheduler without modifying any
// existing handoff packet or applying recorded timings to the public fixture.
export function simulateTaskShift(options, job, { handlingSec, teleopSec }) {
  const input = parameters(options);
  validateJob(job);
  requireValue(input.station === 'pickup' && [handlingSec, teleopSec].every(
    x => Number.isFinite(x) && x >= 0 && x <= 600), 'Check pickup, handling and remote assistance times.');
  return shift(input, job, traffic(input), false, { handlingSec, teleopSec });
}

export function simulateWorkforce(options = {}, job = hotelWork) {
  const input = parameters(options);
  validateJob(job);
  const waves = traffic(input);
  const baseline = shift(input, job, waves, true);
  const trial = shift(input, job, waves, false);
  const all = trial.completed === job.trips;
  const result = {
    status: all ? 'review' : 'hold',
    reason: all ? 'All deliveries fit the modelled deadline. Review the return route and staffing on site.'
      : 'Only ' + trial.completed + ' of ' + job.trips + ' deliveries fit the deadline with return trips.',
    completed: trial.completed, elapsedSeconds: round(trial.elapsed), staffMinutes: round(trial.labour / 60),
    waitSeconds: round(trial.wait), baselineMinutes: round(baseline.labour / 60),
    savedMinutes: round((baseline.labour - trial.labour) / 60), netUsd: round(baseline.cost - trial.cost),
    conflicts: trial.conflicts
  };
  return { input, result, baseline, trial, waves, job, simulationOnly: true, executionAllowed: false };
}

// XIO independently repeats the fixed public exercise. This compact receipt
// has no uploaded layout, motion samples or authority. It is not a signature.
export function makeWorkforceReview(options = {}, now = Date.now()) {
  requireValue(Number.isSafeInteger(now) && now >= 0 && Number.isSafeInteger(now + HOTEL_TTL_MS), 'Invalid review clock.');
  const {input, result} = simulateWorkforce(options);
  const expiresAt = now + HOTEL_TTL_MS;
  const scenarioId = ['linen24-v1', input.guests, input.staff, input.robots, input.seed, input.station, input.walkSpeed].join('/');
  const snapshot = hotelSnapshot({ expiresAt });
  const workload = encodeHandoff({ ...snapshot, evidence: snapshot.evidence + '/' + scenarioId,
    reason: snapshot.reason + '. Workforce timing: ' + result.status + '. Simulation only.' });
  return {
    schema: 'brainsnn.workforce-review.v1', simulationOnly: true, executionAllowed: false,
    handoff: encodeHandoff(snapshot), workload, expiresAt, scenarioId, input, result
  };
}

function matches(actual, expected) {
  if (!expected || typeof expected !== 'object') return actual === expected;
  return actual && typeof actual === 'object' && !Array.isArray(actual) &&
    Object.keys(actual).length === Object.keys(expected).length &&
    Object.keys(expected).every(k => Object.hasOwn(actual, k) && matches(actual[k], expected[k]));
}
export function verifyWorkforceReview(file, now = Date.now()) {
  requireValue(Number.isSafeInteger(now) && now >= 0 && Number.isSafeInteger(file?.expiresAt) &&
    now < file.expiresAt && file.expiresAt - now <= HOTEL_TTL_MS, 'Expired or invalid workforce review.');
  const fresh = makeWorkforceReview(file.input, file.expiresAt - HOTEL_TTL_MS);
  requireValue(matches(file, fresh), 'Workforce review does not match a fresh simulation.');
  return fresh;
}
