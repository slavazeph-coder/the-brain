// Paired, deterministic sensitivity tests. Every configuration sees the same
// synthetic conditions. These equal-weight cases are not incident frequencies.
import {compare, defaults, profiles, simulate} from './engine.mjs';

const families = ['blocked-aisle','pickup-retry','drop-recovery','charger-delay',
  'heavier-load','detour','slow-traffic','peak-demand'];
const clamp = (value, lo, hi) => Math.max(lo, Math.min(hi, value));
const rounded = n => Math.round(n * 100) / 100;

function bounded(value, name, min, max) {
  if (!Number.isInteger(value) || value < min || value > max) {
    throw new RangeError(`Invalid ${name} (${min}–${max})`);
  }
}

// Reproduce an individual trial without generating all preceding trials.
function sampler(seed, index) {
  let state = (seed + Math.imul(index + 1, 0x9e3779b9)) >>> 0;
  const draw = () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 4294967296;
  };
  draw(); draw(); draw();
  return (lo, hi) => lo + Math.floor(draw() * (hi - lo + 1));
}

// Validate once, preserve immutable model ratings and snapshot the inputs so
// that edits while an asynchronous batch is running cannot change the result.
function snapshot(inputs, fleet, seed) {
  bounded(seed, 'seed', 0, 4294967295);
  if (!Array.isArray(fleet) || fleet.length !== profiles.length ||
      !profiles.every((p,i)=>fleet[i]?.id === p.id)) throw new RangeError('Expected all three models');
  const fields = {...defaults, ...inputs};
  const base = Object.fromEntries(Object.keys(defaults).map(k => [k,fields[k]]));
  const trucks = fleet.map(p => simulate(base, p, 1, {trace:false}).profile);
  return {base, trucks, seed};
}

function drawTrial({base,trucks,seed}, index) {
  const integer = sampler(seed,index);
  const kind = families[index % families.length];
  const inputs = {...base};
  // Common traffic and handling variation, applied proportionately and capped
  // at each model's rating. The approved manual cycle and prices stay fixed.
  const pace = integer(93,103) / 100;
  const handling = integer(97,108) / 100;
  const fleet = trucks.map(p => ({
    ...p, speedMps:clamp(p.speedMps * pace, .1, p.maxSpeedMps),
    pickSec:clamp(p.pickSec * handling, 1,600), dropSec:clamp(p.dropSec * handling, 1,600),
  }));
  let title, incident = null;
  const request = integer(1,Math.max(1,Math.min(20,Math.floor(base.moves / 3))));
  switch (kind) {
    case 'blocked-aisle': {
      const minutes = integer(3,18);
      incident = {resource:'zone', cause:kind, atRequest:request, seconds:minutes * 60};
      title = `Aisle blocked for ${minutes} min at crossing ${request}`;
      break;
    }
    case 'pickup-retry': {
      const seconds = integer(15,120);
      incident = {resource:'pickup', cause:kind, atRequest:request, seconds};
      title = `Pickup ${request} needs a retry (+${seconds} s)`;
      break;
    }
    case 'drop-recovery': {
      const seconds = integer(30,240);
      incident = {resource:'drop', cause:kind, atRequest:request, seconds};
      title = `Drop ${request} needs recovery (+${seconds} s)`;
      break;
    }
    case 'charger-delay': {
      const minutes = integer(10,60);
      incident = {resource:'charger', cause:kind, atRequest:1, seconds:minutes * 60};
      title = `First recharge delayed ${minutes} min if needed`;
      break;
    }
    case 'heavier-load':
      inputs.loadKg = Math.min(10000, Math.ceil(base.loadKg * integer(105,135) / 100));
      title = `Load test at ${inputs.loadKg} kg`;
      break;
    case 'detour':
      inputs.distanceM = Math.min(1000, Math.ceil(base.distanceM * integer(110,145) / 100));
      title = `Robot detour to ${inputs.distanceM} m one way`;
      break;
    case 'slow-traffic': {
      const slow = integer(10,35);
      for (const p of fleet) p.speedMps = Math.max(.1,p.speedMps * (1 - slow/100));
      title = `Traffic slows travel by up to ${slow}%`;
      break;
    }
    case 'peak-demand':
      inputs.moves = Math.min(2000, Math.ceil(base.moves * integer(110,145) / 100));
      title = `Peak shift of ${inputs.moves} moves`;
      break;
  }
  return {seed,index,kind,title,inputs,fleet,incident};
}

export function generateScenario(inputs = defaults, fleet = profiles, seed = 42, index = 0) {
  bounded(index, 'trial index', 0, 4294967295);
  return drawTrial(snapshot(inputs,fleet,seed),index);
}

export function replayScenario(inputs, fleet, seed, index) {
  const trial = generateScenario(inputs,fleet,seed,index);
  return {...trial, rows:compare(trial.inputs,trial.fleet,4,{incident:trial.incident})};
}

// Absolute shift seconds for a single synthetic move. Merge consecutive travel
// segments but keep pauses distinct. Never pass these labels to approval.
export function actionTruth(row, truck = 0, move = 1) {
  const actions = [];
  for (const e of row.events) {
    if (e.truck !== truck || e.move !== move || e.phase === 'charge' ||
        e.resource === 'charger' || e.phaseHint === 'idle' || e.phaseHint === 'charge') continue;
    const stopped = e.phase === 'downtime';
    // Only include a site pause that interrupts this cycle, not later charging.
    if (stopped && actions.at(-1)?.label === 'return' && actions.at(-1).finished) break;
    const label = stopped ? 'wait' : e.phase;
    const cause = stopped ? 'site-stop' : e.cause;
    const finished = e.finished && (label !== 'loaded' || e.to === 1) && (label !== 'return' || e.to === 0);
    const last = actions.at(-1);
    if (last && last.label === label && last.cause === cause && Math.abs(last.endSec - e.start) < 1e-7) {
      last.endSec = e.end;
      last.finished = finished;
    } else {
      const item = {label, startSec:e.start, endSec:e.end, finished};
      if (cause) item.cause = cause;
      actions.push(item);
    }
  }
  return actions;
}

function checkAbort(signal) {
  if (signal?.aborted) throw signal.reason ?? new DOMException('Cancelled','AbortError');
}

export async function runScenarios(inputs = defaults, fleet = profiles,
  {seed = 42, count = 100, signal, onProgress} = {}) {
  bounded(count, 'trial count', 1, 1000);
  checkAbort(signal);
  const settings = snapshot(inputs,fleet,seed);
  const totals = new Map();
  let lastYield = performance.now();
  for (let index = 0; index < count; index++) {
    checkAbort(signal);
    const trial = drawTrial(settings,index);
    const rows = compare(trial.inputs,trial.fleet,4,{incident:trial.incident,trace:false});
    for (const r of rows) {
      const key = r.profile.id + '-' + r.size;
      if (!totals.has(key)) totals.set(key,{
        id:r.profile.id, size:r.size, covered:0, eligibleCount:0, worstIndex:0,
        worstUnmet:-1, worstNet3yrUsd:Infinity, savings:0, net:0, annual:0, completed:0, wait:0,
      });
      const t = totals.get(key);
      if (r.eligible) t.eligibleCount++;
      if (r.eligible && !r.unmet) t.covered++;
      if (r.unmet > t.worstUnmet || (r.unmet === t.worstUnmet && r.net3yrUsd < t.worstNet3yrUsd)) {
        t.worstUnmet = r.unmet;
        t.worstNet3yrUsd = r.net3yrUsd;
        t.worstIndex = index;
      }
      t.savings += r.savingsUsd;
      t.net += r.net3yrUsd;
      t.annual += r.annualUsd;
      t.completed += r.completed;
      t.wait += r.waitSec;
    }
    // Bound work between yields even for very busy shifts. Return no partial
    // ranking if the user changes study or cancels during a callback.
    if (index + 1 === count || (index + 1) % 32 === 0 || performance.now() - lastYield >= 12) {
      onProgress?.(index + 1);
      checkAbort(signal);
      if (index + 1 < count) await new Promise(resolve => setTimeout(resolve,0));
      lastYield = performance.now();
    }
  }
  const summary = Array.from(totals.values(),t => ({
    id:t.id, size:t.size, covered:t.covered, coveragePct:rounded(t.covered * 100 / count),
    eligibleCount:t.eligibleCount, meanSavingsUsd:rounded(t.savings/count), meanNet3yrUsd:rounded(t.net/count),
    meanAnnualUsd:rounded(t.annual/count), meanCompleted:rounded(t.completed/count), meanWaitSec:rounded(t.wait/count),
    worstIndex:t.worstIndex, worstUnmet:t.worstUnmet,
  }));
  summary.sort((a,b)=>b.covered - a.covered || b.meanNet3yrUsd - a.meanNet3yrUsd || a.size - b.size);
  return {seed,count,summary};
}
