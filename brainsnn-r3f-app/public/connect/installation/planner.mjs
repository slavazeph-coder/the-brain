/**
 * Grace's local installation exercise. Project rules and costs are illustrative.
 * Neither the imported phone estimate nor a completed rehearsal authorizes work.
 */
import { evaluatePhoneSpan, PHONE_SOURCES } from '../../world/phone-span.mjs';
import { sha256 } from '../../world/projects-sha256.mjs';
import { sampleRooms } from './fixtures.mjs';

export const defaults = Object.freeze({ stock: 16, budget: 6000, moveCost: 45, modifyCost: 650 });
export const requirements = Object.freeze({
  M40: Object.freeze({ width: 430, height: 570, depth: 520, swing: 450, vent: 50, service: 600, route: 550 }),
  M30: Object.freeze({ width: 405, height: 540, depth: 500, swing: 410, vent: 40, service: 550, route: 520 }),
});
const axes = Object.keys(requirements.M40);
const labels = {
  width: 'Opening width', height: 'Opening height', depth: 'Cabinet depth', swing: 'Door swing',
  vent: 'Vent gap', service: 'Service access', route: 'Delivery path',
};
const requests = {
  width: 'Check the narrowest clear width between finished sides.',
  height: 'Check vertical clearance below the lowest rail.',
  depth: 'Check the back panel and plug projection from the side.',
  swing: 'Record the full door sweep beside the nearest obstruction.',
  vent: 'Check the rear air gap and the unobstructed outlet.',
  service: 'Check front access for maintenance and removal.',
  route: 'Check the narrowest point on the approach with packaging.',
};
// Bounds of the fictional quoted work. A cabinet alteration cannot widen a corridor.
const remedy = { width: 80, height: 100, depth: 100, swing: 80, vent: 40, service: 0, route: 0 };
const money = n => 'C$' + n.toLocaleString('en-CA');
const digest = value => Array.from(sha256(new TextEncoder().encode(JSON.stringify(value))),
  n => n.toString(16).padStart(2, '0')).join('');
function check(ok, message) { if (!ok) throw new Error(message); }

function fields(obj, allowed, label) {
  check(obj && typeof obj === 'object' && !Array.isArray(obj)
    && [Object.prototype, null].includes(Object.getPrototypeOf(obj))
    && Object.keys(obj).every(k => allowed.includes(k)), 'Check ' + label + ' fields.');
}

function int(n, min, max, label) {
  check(Number.isInteger(n) && n >= min && n <= max, 'Set ' + label + ' from ' + min + ' to ' + max + '.');
  return n;
}

function settings(input) {
  fields(input, Object.keys(defaults), 'cost and stock');
  const options = { ...defaults, ...input };
  for (const [k, limit] of Object.entries({ stock: 200, budget: 10000000, moveCost: 100000, modifyCost: 100000 })) {
    int(options[k], 0, limit, k);
  }
  return options;
}

// Snapshot every required minimum in canonical order, so a caller cannot
// change an existing plan by editing the original project form.
function projectSpecs(input) {
  const models = Object.keys(requirements);
  fields(input, models, 'project specifications');
  const specs = {};
  for (const model of models) {
    fields(input[model], axes, model);
    const minima = {};
    for (const k of axes) minima[k] = int(input[model][k], 1, 20000, model + ' ' + labels[k]);
    specs[model] = Object.freeze(minima);
  }
  for (const k of axes) {
    check(specs.M30[k] <= specs.M40[k], 'M30 ' + labels[k] + ' cannot exceed the M40 minimum.');
  }
  return Object.freeze(specs);
}

function readRoom(record) {
  fields(record, ['room', 'sourceId', 'dimensions', 'spans'], 'room');
  const room = int(record.room, 1, 999999, 'room');
  const { sourceId = 'entered-' + room } = record;
  check(typeof sourceId === 'string' && sourceId.length <= 96 && sourceId.trim() &&
    !/[\u0000-\u001f\u007f]/.test(sourceId), 'Check source ID.');
  fields(record.dimensions, axes, 'dimensions');
  const dimensions = {};
  for (const key of axes) {
    const n = record.dimensions[key];
    dimensions[key] = n == null ? null : int(n, 0, 20000, labels[key]);
  }
  // Retain fingerprints and readings, never raw camera positions or tracking identifiers.
  const spans = {};
  if (record.spans !== undefined) {
    fields(record.spans, axes, 'phone spans');
    for (const axis of axes) {
      if (!Object.hasOwn(record.spans, axis)) continue;
      const span = record.spans[axis];
      fields(span, ['digest','source','lengthMm','spreadMm'], 'phone reading');
      const {digest,source,lengthMm,spreadMm} = span;
      check(typeof digest === 'string' && /^[0-9a-f]{64}$/.test(digest) && PHONE_SOURCES.includes(source) &&
        Number.isFinite(lengthMm) && lengthMm >= 200 && lengthMm <= 5000 && Number.isFinite(spreadMm) &&
        spreadMm >= 0 && spreadMm <= 25 && dimensions[axis] === Math.floor(lengthMm),
        'Check the phone reading for ' + labels[axis] + '.');
      spans[axis] = {digest,source,lengthMm,spreadMm};
    }
  }
  return { room, sourceId, dimensions, ...(Object.keys(spans).length ? {spans} : {}) };
}

export function phonePreview(raw) {
  const { distanceM, spreadM, source } = evaluatePhoneSpan(raw);
  const widthMm = distanceM * 1000;
  const candidate = widthMm >= requirements.M40.width ? 'M40' : widthMm >= requirements.M30.width ? 'M30' : null;
  const message = candidate ? candidate + ' meets the estimated width only.' : 'Neither model meets the estimated width.';
  return { widthMm: Math.round(widthMm * 10) / 10, spreadMm: Math.round(spreadM * 10000) / 10,
    source, metricVerified: false, message: message + ' Verify all dimensions independently before ordering.' };
}

function evaluate(record, options, specs) {
  const { dimensions } = record;
  const missing = axes.filter(k => dimensions[k] === null);
  const gaps = model => axes.filter(k => dimensions[k] !== null && dimensions[k] < specs[model][k]);
  const large = gaps('M40'), small = gaps('M30');
  const deficit = k => specs.M40[k] - dimensions[k];
  const canModify = !missing.length && large.length > 0 && large.every(k => deficit(k) <= remedy[k]);
  const blocked = missing.length > 0;
  const describe = (model, keys) => keys.map(k => labels[k] + ' is ' +
    (specs[model][k] - dimensions[k]) + ' mm short.').join(' ');
  const closest = axes.reduce((a, b) => deficit(a) >= deficit(b) ? a : b);
  const issue = blocked ? missing.map(k => requests[k]).join(' ') :
    large.length ? describe('M40', large) : labels[closest] + (deficit(closest) === 0 ?
      ' meets the M40 minimum exactly.' : ' clears the M40 minimum by ' + -deficit(closest) + ' mm.');
  const alt = (action, feasible, cost, hours, reason) => ({ action, feasible, cost, hours, reason });
  const alternatives = [
    alt('direct', !blocked && !large.length, 0, 0, issue),
    alt('stock', !blocked && !small.length, options.moveCost, 0.5, blocked ? issue :
      small.length ? describe('M30', small) : 'M30 clears the opening and access checks.'),
    alt('modify', canModify, options.modifyCost, 3, blocked ? issue : !large.length ? 'No change needed.' :
      canModify ? 'Proposed change for review. ' + large.map(k => labels[k] + ' +' + deficit(k) + ' mm.').join(' ') :
        'Outside the quoted cabinet work. Review access or alternatives.'),
  ];
  return { ...record, missing, issue, alternatives };
}

function plan(records, input, simulationOnly, specs = requirements) {
  const options = settings(input);
  check(Array.isArray(records) && records.length > 0 && records.length <= 200, 'Use 1 to 200 rooms.');
  const rooms = Array.from(records, readRoom).sort((a, b) => a.room - b.room);
  check(new Set(rooms.map(r => r.room)).size === rooms.length, 'Each room must be unique.');
  const digests = rooms.flatMap(room => Object.values(room.spans ?? {}).map(span => span.digest));
  check(new Set(digests).size === digests.length, 'Use a separate capture for each room and clearance.');
  const rows = rooms.map(r => evaluate(r, options, specs));
  // Every available compact is interchangeable. Cover rooms with no quoted
  // alternative first. Then use stock if it saves cost (or time at equal cost).
  const ranked = rows.filter(({ alternatives: [direct, stock, modify] }) =>
    !direct.feasible && stock.feasible && (!modify.feasible || stock.cost <= modify.cost));
  ranked.sort((a, b) => Number(a.alternatives[2].feasible) - Number(b.alternatives[2].feasible) || a.room - b.room);
  const allocations = new Map(ranked.slice(0, options.stock).map((r, i) => [r.room, 'M30-' + (i + 1)]));
  const counts = { direct: 0, stock: 0, modify: 0, recheck: 0, verified: 0 };
  let cost = 0, baseline = 0, hours = 0, baselineHours = 0;
  for (const row of rows) {
    const [direct, stock, modify] = row.alternatives;
    const stockId = allocations.get(row.room) ?? null;
    if (stock.feasible && !stockId && allocations.size >= options.stock) {
      stock.feasible = false;
      stock.reason = 'No compatible spare remains after allocation.';
    }
    const choice = direct.feasible ? direct : stockId ? stock : modify.feasible ? modify : null;
    const action = choice?.action ?? 'recheck';
    const model = !choice ? null : stockId ? 'M30' : 'M40';
    const reason = choice ? choice.reason : row.missing.length ? row.issue :
      stock.reason + ' ' + modify.reason;
    Object.assign(row, { action, model, stockId, reason, cost: choice?.cost ?? 0, hours: choice?.hours ?? 0,
      proof: null, verified: false, problem: choice ? '' : reason });
    counts[action]++;
    cost += row.cost;
    hours += row.hours;
    // Counterfactual quote: every nonstandard resolved room would need a
    // custom solution at the cabinet allowance. Not itself a feasible plan.
    if (choice && !direct.feasible) {
      baseline += modify.cost;
      baselineHours += modify.hours;
    }
  }
  const hold = counts.recheck ? 'Resolve ' + counts.recheck + ' room checks before approval.' :
    cost > options.budget ? 'Plan exceeds the budget by ' + money(cost - options.budget) + '.' : '';
  const planId = digest(['installation-v1', simulationOnly, options, specs, rows]);
  return { schema: 'brainsnn.installation.v1', planId, options, specs, simulationOnly,
    physicalValidated: false, hardwareCommands: false, rows, counts, cost, baseline, savings: baseline - cost,
    hours, baselineHours, hold, canApprove: simulationOnly && !hold, approved: false };
}

export function planRooms(records, options = {}, specs = requirements) {
  return plan(records, options, false, projectSpecs(specs));
}

// Proof records are fictional fixtures, never physical installation attestations.
// Expected assignment, checklist and sign-off are checked against the current plan.
export const checks = Object.freeze(['fit', 'swing', 'vent', 'service', 'route', 'modification']);
function sampleProof(row, planId, wrong = false, retake = false) {
  const model = wrong ? 'M30' : row.model;
  return {
    room: row.room, planId, sourceId: row.sourceId, model,
    serial: wrong ? 'unassigned-1208' : row.stockId ?? 'M40-' + row.room,
    photoId: 'demo-photo-' + row.room + (retake ? '-2' : '-1'),
    checks: Object.fromEntries(checks.map(k => [k, true])),
    signoff: wrong ? '' : 'Demo inspector',
  };
}

function proofIssue(row, planId, proof, duplicates) {
  if (!proof) return 'Missing completion evidence.';
  if (proof.planId !== planId || proof.room !== row.room || proof.sourceId !== row.sourceId) {
    return 'Evidence does not match this room, survey and plan.';
  }
  if (proof.model !== row.model) return 'Wrong model. Expected ' + row.model + '.';
  if (proof.serial !== (row.stockId ?? 'M40-' + row.room)) return 'Unit does not match the allocation.';
  if (typeof proof.photoId !== 'string' || !proof.photoId.trim() || duplicates.has(proof.photoId)) {
    return 'A unique completion image reference is required.';
  }
  for (const key of checks) if (proof.checks?.[key] !== true) return 'Check failed or missing for ' + key + '.';
  if (typeof proof.signoff !== 'string' || !proof.signoff.trim()) return 'Inspector sign-off required.';
  return '';
}

function applyProofs(result, proofs) {
  check(result.approved && result.simulationOnly, 'Approve the current sample plan first.');
  check(Array.isArray(proofs) && proofs.length <= result.rows.length, 'Check the proof batch size.');
  const byRoom = new Map(), seen = new Set(), duplicates = new Set();
  for (const proof of proofs) {
    check(proof && Number.isInteger(proof.room) && !byRoom.has(proof.room)
      && result.rows.some(r => r.room === proof.room), 'Use one proof per known room.');
    byRoom.set(proof.room, proof);
    if (seen.has(proof.photoId)) duplicates.add(proof.photoId);
    seen.add(proof.photoId);
  }
  for (const row of result.rows) {
    row.proof = byRoom.get(row.room) ?? null;
    row.problem = proofIssue(row, result.planId, row.proof, duplicates);
    row.verified = !row.problem;
    if (row.verified) result.counts.verified++;
    if (row.proof) row.attempts.push({ proof: row.proof, problem: row.problem, verified: row.verified });
  }
  const held = result.rows.filter(r => !r.verified);
  result.hold = !held.length ? '' : held.length === 1 ?
    'Room ' + held[0].room + ' · ' + held[0].problem : held.length + ' installation checks are open.';
  result.audit.push({ event: 'sample-inspection', planId: result.planId, verified: result.counts.verified,
    held: held.map(row => row.room) });
  return result;
}

/** Re-evaluate a fictional inspection batch against the current approval. */
export function reviewSampleProofs(options, approvedPlanId, proofs) {
  const result = simulate(2, options);
  check(result.planId === approvedPlanId, 'The approved plan changed. Repeat the review.');
  result.stage = 3;
  return applyProofs(result, proofs);
}

/**
 * Deterministic replay from the input controls, never restored permissions.
 * 0 survey, 1 follow-up, 2 simulated approval, 3 inspection, 4 correction.
 */
export function simulate(stage = 0, options = {}) {
  int(stage, 0, 4, 'sample stage');
  const survey = plan(sampleRooms(), options, true);
  const result = stage === 0 ? survey : plan(sampleRooms(true), options, true);
  const { rows, planId } = result;
  const followUps = survey.rows.filter(row => row.missing.length);
  result.audit = [{ event: 'sample-survey', planId: survey.planId, counts: survey.counts,
    requests: followUps.map(({ room, sourceId, issue, missing }) => ({ room, sourceId, issue, missing })) }];
  for (const row of rows) row.attempts = [];
  if (stage >= 1) {
    result.audit.push({ event: 'sample-recheck', planId,
      evidence: followUps.map(({ room, missing }) => {
        const updated = rows.find(r => r.room === room);
        return { room, sourceId: updated.sourceId,
          checks: Object.fromEntries(missing.map(k => [k, updated.dimensions[k]])) };
      }) });
  }
  result.stage = !result.canApprove && stage > 1 ? 1 : stage;
  if (result.stage < 2) return result;
  result.approved = true;
  result.canApprove = false;
  result.audit.push({ event: 'sample-manager-approval', planId, cost: result.cost, budget: result.options.budget });
  if (result.stage === 2) return result;

  const proofs = rows.map(row => sampleProof(row, planId, row.room === 1208));
  applyProofs(result, proofs);
  if (stage === 4) {
    const row = rows.find(r => r.room === 1208);
    const correction = sampleProof(row, planId, false, true);
    result.audit.push({ event: 'sample-correction', room: row.room, from: row.proof.photoId, to: correction.photoId });
    // Keep the rejected attempt while revalidating the entire batch, including image reuse.
    result.counts.verified = 0;
    for (const r of rows) if (r !== row) r.attempts = [];
    applyProofs(result, proofs.map(p => p.room === row.room ? correction : p));
  }
  return result;
}
