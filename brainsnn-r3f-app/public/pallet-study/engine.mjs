// Offline planning only. Fleet values other than nominal capacity and maximum
// speed are editable scenario assumptions, not manufacturer bids or guarantees.
export const defaults = Object.freeze({
  distanceM: 60, loadKg: 800, moves: 180, shiftHours: 8, shiftsYear: 250,
  manualSec: 180, laborUsd: 32, oversightPct: 15, recoverablePct: 70, setupUsd: 12000, downtimePct: 5,
});

export const profiles = Object.freeze([
  {
    id: 'agilox', brand: 'AGILOX', model: 'OCF',
    source: 'https://www.agilox.net/en/product/agilox-ocf/',
    capacityKg: 1500, maxSpeedMps: 1.4,
    speedMps: 1, pickSec: 22, dropSec: 18, runtimeHours: 4, chargeMin: 12,
    priceUsd: 58000, annualUsd: 4800,
  },
  {
    id: 'seegrid', brand: 'Seegrid', model: 'Lift RS1',
    source: 'https://seegrid.com/autonomous-mobile-robots/lift-rs1-amr/',
    // 3,500 lb and 5 mph, rounded down in SI.
    capacityKg: 1587, maxSpeedMps: 2.23,
    speedMps: 1.2, pickSec: 18, dropSec: 16, runtimeHours: 5, chargeMin: 25,
    priceUsd: 68000, annualUsd: 5100,
  },
  {
    id: 'visionnav', brand: 'VisionNav', model: 'VNP20',
    source: 'https://www.visionnav.com/product/detail/vnp20-counterbalance-stacker-agv',
    capacityKg: 2000, maxSpeedMps: 2.5,
    speedMps: 1.4, pickSec: 24, dropSec: 18, runtimeHours: 4, chargeMin: 30,
    priceUsd: 64000, annualUsd: 5300,
  },
].map(Object.freeze));

export const limits = {
  distanceM: [1, 1000], loadKg: [1, 10000], moves: [1, 2000],
  shiftHours: [1, 24], shiftsYear: [1, 2190], manualSec: [1, 3600],
  laborUsd: [0, 1000], oversightPct: [0, 100], recoverablePct: [0, 100],
  setupUsd: [0, 1e7], downtimePct: [0, 100],
};

export const profileLimits = {
  speedMps: [0.1, 2.5], pickSec: [1, 600], dropSec: [1, 600],
  runtimeHours: [0.5, 24], chargeMin: [1, 720], priceUsd: [0, 1e7], annualUsd: [0, 1e7],
};

function validate(values, bounds) {
  for (const [key, [lo, hi]] of Object.entries(bounds)) {
    const n = values[key];
    if (!Number.isFinite(n) || n < lo || n > hi ||
        (['moves', 'shiftsYear', 'size'].includes(key) && !Number.isInteger(n))) {
      throw new RangeError(`Invalid ${key} (${lo}–${hi})`);
    }
  }
}

// Allocate the shared pickup, drop, narrow aisle and charger in request order.
// The next request is always the earliest free truck, with truck ID as tie-break.
// Each vehicle has its own approach lanes outside the central 30% of the route.
// Times here exclude a synchronized site stop. Only active work drains battery.
function runShift(input, p, size, outbound, back, cycle, incident, trace, parallel) {
  const horizon = input.shiftHours * 3600;
  const pause = horizon * input.downtimePct / 100;
  const available = horizon - pause;
  const middle = available / 2;
  const events = [];
  // In an isolated what-if, a second independent station serves the next
  // arrival. The truck stays occupied through any queue and recovery.
  let secondFree=0;
  const free = { pickup: 0, drop: 0, zone: 0, charger: 0 };
  const trucks = Array.from({ length: size }, (_, truck) => ({
    truck, time: 0, battery: p.runtimeHours * 3600, stage: 0, move: 0, paused: false,
  }));
  let issued = 0;
  let completed = 0;
  let waitSec = 0;
  let chargeSec = 0;
  let requests = 0;
  const phases = [
    ['pickup', 0, 0, p.pickSec, 'pickup'],
    ['loaded', 0, 0.35, outbound * 0.35],
    ['loaded', 0.35, 0.65, outbound * 0.30, 'zone'],
    ['loaded', 0.65, 1, outbound * 0.35],
    ['drop', 1, 1, p.dropSec, 'drop'],
    ['return', 1, 0.65, back * 0.35],
    ['return', 0.65, 0.35, back * 0.30, 'zone'],
    ['return', 0.35, 0, back * 0.35],
  ];

  function stop(t, at, loaded, phaseHint, progress = 0) {
    t.paused = true;
    events.push({ truck: t.truck, move: t.move, phase: 'downtime', phaseHint,
      start: middle, end: middle + pause, from: at, to: at, loaded,
      progressStart: progress, progressEnd: progress, finished: true });
  }

  // A batch uses the same clock and queue logic as replay, without retaining
  // millions of frame records. Only a requested replay allocates a timeline.
  function logPhase(t, phase, from, to, seconds, resource, loaded, cause, start, end, finish) {
    const position = u => from + (to - from) * u;
    const fraction = at => at === finish ? 1 : (at - start) / seconds;
    function emit(a, b, offset) {
      // Adding the site-stop offset may collapse floating-point queue noise.
      if (a + offset >= b + offset) return;
      const progressStart = fraction(a);
      const progressEnd = fraction(b);
      events.push({ truck: t.truck, move: t.move, phase, resource, loaded,
        start: a + offset, end: b + offset, from: position(progressStart), to: position(progressEnd),
        progressStart, progressEnd, finished: progressEnd === 1 });
      if (cause) events.at(-1).cause = cause;
    }
    if (pause && start <= middle && end > middle) {
      emit(start, middle, 0);
      stop(t, position(fraction(middle)), loaded, phase, fraction(middle));
      emit(middle, end, pause);
    } else {
      emit(start, end, start >= middle ? pause : 0);
    }
  }

  function record(t, phase, from, to, seconds, resource, loaded, cause) {
    const start = t.time;
    // Snap near-exact boundary hits so a round-off remainder cannot create
    // a zero-length drop after downtime or lose an on-time delivery.
    let finish = start + seconds;
    if (Math.abs(finish - middle) < 1e-8) finish = middle;
    if (Math.abs(finish - available) < 1e-8) finish = available;
    const end = Math.min(finish, available);
    if (trace) logPhase(t, phase, from, to, seconds, resource, loaded, cause, start, end, finish);
    if (phase === 'wait') waitSec += end - start;
    if (phase === 'charge') chargeSec += end - start;
    if (phase === 'drop' && finish <= available) completed++;
    t.time = end;
  }

  while (true) {
    let next;
    for (const t of trucks) {
      if (t.time >= available || (!t.stage && issued === input.moves)) continue;
      if (!next || t.time < next.time) next = t;
    }
    if (!next) break;
    const t = next;
    const charging = !t.stage && t.battery < cycle;
    if (!t.stage && !charging) t.move = ++issued;
    const [phase, from, to, seconds, resource] = charging
      ? ['charge', 0, 0, p.chargeMin * 60, 'charger'] : phases[t.stage];
    const loaded = phase === 'loaded' || phase === 'drop';
    if(resource && resource===parallel && secondFree<free[resource]){
      [free[resource],secondFree]=[secondFree,free[resource]];
    }
    if (resource && t.time < free[resource]) {
      record(t, 'wait', from, from, free[resource] - t.time, resource, loaded);
    }
    if (t.time >= available) continue;
    // Reserve the shared resource through recovery. Other trucks queue behind
    // it. A retry costs stationary time and never earns a second delivery.
    if (incident && resource === incident.resource && ++requests === incident.atRequest) {
      record(t, 'wait', from, from, incident.seconds, resource, loaded, incident.cause);
      free[resource] = t.time;
      if (t.time >= available) continue;
    }
    record(t, phase, from, to, seconds, resource, loaded);
    if (resource) free[resource] = t.time;
    if (charging) {
      t.battery = p.runtimeHours * 3600;
    } else {
      if (!t.stage) t.battery -= cycle;
      t.stage = (t.stage + 1) % phases.length;
    }
  }
  // Even idle vehicles lose the reserved time. Keep their timeline at staging.
  if (trace) for (const t of trucks) if (pause && !t.paused) stop(t, 0, false, 'idle');
  events.sort((a, b) => a.start - b.start || a.truck - b.truck);
  return { completed, waitSec, chargeSec, downtimeSec: pause * size, events };
}

const disruptions = {
  zone:'blocked-aisle', pickup:'pickup-retry', drop:'drop-recovery', charger:'charger-delay',
};

export function simulate(inputs = defaults, profile = profiles[0], size = 1,
  {incident = null, trace = true, parallel = null} = {}) {
  if(parallel!==null && !['pickup','drop','zone','charger'].includes(parallel))
    throw new RangeError('Unknown parallel resource');
  if (incident !== null && (!Object.hasOwn(disruptions, incident.resource) ||
      disruptions[incident.resource] !== incident.cause ||
      !Number.isInteger(incident.atRequest) || incident.atRequest < 1 || incident.atRequest > 4000 ||
      !Number.isInteger(incident.seconds) || incident.seconds < 1 || incident.seconds > 3600)) {
    throw new RangeError('Invalid synthetic interruption');
  }
  const input = { ...defaults, ...inputs };
  validate(input, limits);
  if (input.shiftHours * input.shiftsYear > 8784) {
    throw new RangeError('Total shift hours exceed a calendar year (8,784 hours)');
  }
  validate({ size }, { size: [1, 4] });
  const spec = profiles.find(p => p.id === profile.id);
  if (!spec) throw new RangeError('Unknown forklift model');
  // Allow editing only operating assumptions. A saved run cannot raise a rating.
  const p = { ...spec };
  for (const key of Object.keys(profileLimits)) if (Object.hasOwn(profile, key)) p[key] = profile[key];
  validate(p, { ...profileLimits, speedMps: [0.1, p.maxSpeedMps] });

  const outboundSec = input.distanceM / p.speedMps;
  const returnSec = input.distanceM / Math.min(p.maxSpeedMps, p.speedMps * 1.15);
  const cycle = outboundSec + returnSec + p.pickSec + p.dropSec;
  let reason = '';
  if (input.loadKg > p.capacityKg) reason = `Load exceeds ${p.capacityKg} kg rating`;
  else if (cycle > p.runtimeHours * 3600) reason = 'One cycle exceeds battery runtime';
  const result = reason
    ? { completed: 0, waitSec: 0, chargeSec: 0, downtimeSec: 0, events: [] }
    : runShift(input, p, size, outboundSec, returnSec, cycle, incident, trace, parallel);

  // Each unmet pallet still costs its full manual cycle. Oversight is the share
  // of automated work's labor cost retained. All yearly amounts are USD, pre-tax.
  const unmet = input.moves - result.completed;
  const unit = input.manualSec * input.laborUsd * input.shiftsYear / 3600;
  const manualUsd = unit * input.moves;
  const fallbackUsd = unit * unmet;
  const automatedHours = result.completed * input.manualSec * input.shiftsYear / 3600;
  const oversightUsd = automatedHours * input.laborUsd * input.oversightPct / 100;
  // Reassigning staff saves time but only the recoverable portion reduces payroll.
  const freedHours = automatedHours * (100 - input.oversightPct) / 100;
  const recoverableHours = freedHours * input.recoverablePct / 100;
  const retainedUsd = freedHours * input.laborUsd * (100 - input.recoverablePct) / 100;
  const fleetUsd = p.annualUsd * size;
  const annualUsd = fallbackUsd + oversightUsd + retainedUsd + fleetUsd;
  const savingsUsd = Math.round((manualUsd - annualUsd) * 100) / 100;
  const capexUsd = input.setupUsd + p.priceUsd * size;
  return {
    profile: p, size, eligible: !reason, reason, ...result, unmet, outboundSec, returnSec,
    perHour: result.completed / input.shiftHours, manualUsd, annualUsd, savingsUsd, capexUsd,
    fleetUsd, fallbackUsd, oversightUsd, retainedUsd, freedHours, recoverableHours,
    paybackMonths: savingsUsd > 0 ? 12 * capexUsd / savingsUsd : null,
    net3yrUsd: 3 * savingsUsd - capexUsd,
  };
}

// Rank by feasibility, demand coverage and then three-year net benefit. The
// caller must still check net benefit against leaving the operation manual.
export function compare(inputs = defaults, fleet = profiles, maxSize = 4, options) {
  validate({ size: maxSize }, { size: [1, 4] });
  const rows = fleet.flatMap(p => Array.from({ length: maxSize }, (_, i) => simulate(inputs, p, i + 1, options)));
  return rows.sort((a, b) => Number(b.eligible) - Number(a.eligible) || a.unmet - b.unmet ||
    b.net3yrUsd - a.net3yrUsd || a.size - b.size);
}
