import { defaults, runGrace } from './grace.mjs';
import { encodeHandoff, decodeHandoff, validateSuccessor } from '../../continuity/successor.mjs';
import { hotelProfile, hotelSnapshot, HOTEL_TTL_MS } from '../../continuity/hotel.mjs';
import { simulatedCandidate } from '../../continuity/hotel-adapters.mjs';

// A fixed public exercise. Never translate a custom floor or a modified
// operating envelope into a standard hotel handoff.
export function canRehearse(plan, trackingFeedback) {
  return trackingFeedback?.outcome !== 'hold' && plan?.principal === 'Grace' && plan.simulationOnly === true &&
    !plan.blocked && !plan.signal?.hold && !plan.config?.fault &&
    plan.status === 'ready' && plan.strategy === 'detour' &&
    Object.entries(defaults).every(([key, value]) => plan.config?.[key] === value);
}

export function rehearseHandoff({ plan, model, robot, trackingFeedback, shortcut = false, now = Date.now() }) {
  if (!canRehearse(plan, trackingFeedback) || plan.id !== runGrace().id)
    throw new Error('Restore the original 35-minute hotel exercise before testing a handoff.');
  const from = hotelProfile('openai', 'pudu');
  const to = hotelProfile(model, robot);
  const expiresAt = now + HOTEL_TTL_MS;

  // First session. Serialize the last known facts before the interruption.
  const before = runGrace({ cart: 'clear', width: from.widthMm / 1000 });
  const prior = hotelSnapshot({ expiresAt, blocked: false });
  const saved = encodeHandoff(prior);
  const candidate = simulatedCandidate(decodeHandoff(saved), from.model, from.robot, { route: before.strategy });
  const original = validateSuccessor({ handoff: saved, current: prior, profile: from, candidate, now });
  if (before.status !== 'ready' || !original.ok) throw new Error('The original plan needs review.');

  // Second session. The current cart observation and the new robot profile
  // come from the host. Do not accept the previous session as their source.
  const current = hotelSnapshot({ expiresAt, blocked: true });
  const stale = validateSuccessor({ handoff: saved, current, profile: from, candidate, now });
  if (!stale.reasons.includes('stale-handoff')) throw new Error('The stale plan was not rejected.');
  const after = runGrace({ cart: 'blocked', width: to.widthMm / 1000 });
  if (after.status !== 'ready' || after.blocked || after.strategy !== 'detour')
    throw new Error('The replacement route needs review.');

  const handoff = encodeHandoff(current);
  const response = simulatedCandidate(decodeHandoff(handoff), model, robot,
    { route: shortcut ? before.strategy : after.strategy });
  const verdict = validateSuccessor({ handoff, current, profile: to, candidate: response, now });
  return {
    original, stale, verdict, profile: to, expiresAt, steps: response.steps,
    previousPlan: before.id, replacementPlan: after.id,
    direct: before.current.distance, detour: after.current.distance,
    onTime: after.selected.successfulShifts, shifts: after.receipt.shiftsPerPolicy,
    handoff: verdict.ok ? handoff : null,
    simulationOnly: true, physicalValidated: false, paidModelCalls: 0,
    hardwareCommands: false, executed: false
  };
}
