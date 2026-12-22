/**
 * Grace's local planning role. The same bounded, deterministic decision runs in
 * the browser and in the connector. No network, actuation, billing or approval.
 */
import { faults, replaySignals } from './signals.mjs';
import { createSiteCampaign, runSiteCampaign } from '../../world/site-campaign.mjs';
import { runSiteRehearsal } from '../../world/site-rehearsal.mjs';
import { spatialEngineCanonical as canonical, spatialEngineHash as hash } from '../../world/spatial-engine.mjs';

const envelope = { width: 0.58, depth: 0.72, speed: 0.5, margin: 0.15 };
export const defaults = Object.freeze({
  trips: 24, targetMinutes: 35, obstructionPercent: 35, clearanceSeconds: 90,
  ...envelope, hourlyCost: 30, robotHourlyCost: 12, budget: 10,
  cart: 'blocked', strategy: 'auto', withoutHelp: true,
});

// Original authored hotel exercise, in metres. Keep IDs, notes and dimensions
// stable so existing campaign receipts reproduce byte for byte.
export function hotelSite() {
  const objects = [
    ['laundry', 'Laundry return', 0, 0, 5.5, 5.7, 2.6, 'concrete'],
    ['staff', 'Staff room', 0, 8.3, 5.5, 5.7, 2.6, 'concrete'],
    ['dining', 'Banquet pantry', 15.5, 0, 5.5, 5.7, 2.6, 'concrete'],
    ['east', 'Service lifts', 15.5, 8.3, 5.5, 5.7, 2.6, 'concrete'],
    ['office', 'Service office', 8.1, 2.4, 4.8, 3.3, 2.6, 'concrete'],
    ['stock', 'Stockroom', 8.1, 8.3, 4.8, 3.3, 2.6, 'concrete'],
    ['hazard', 'Unverified south passage', 9.3, 11.6, 2.4, 2.4, 0.16, null, 'unknown'],
    ['pick', 'Clean linen pickup', 0.05, 6.15, 0.52, 1.7, 1.6, 'wood'],
    ['drop', 'Linen handoff', 20.3, 6.15, 0.6, 1.7, 1.6, 'wood'],
    ['cage', 'Cart storage', 5.52, 1.1, 0.76, 1.1, 1.4, 'steel'],
    ['caddy', 'Spare towels', 14.46, 10.2, 0.82, 1.35, 1.65, 'wood'],
  ];
  const attributes = { cart: { material: 'steel', massKg: 75 } };
  return {
    schema: 'brainsnn.site-rehearsal.v1',
    world: {
      schema: 'brainsnn.world.v1', name: 'Hotel service level / Linen run', width: 21, depth: 14,
      provenance: 'authored', scaleReviewed: true, mapReviewed: true, start: { x: 1.6, z: 7 },
      objects: objects.map(([id, name, x, z, w, d, h, material, kind = 'obstacle']) => {
        if (material) attributes[id] = { material };
        return { id, name, x, z, w, d, h, kind, note: '' };
      }),
    },
    robot: { name: 'Hotel delivery robot / example', ...envelope }, goal: { x: 19.35, z: 7 },
    additions: [{ id: 'cart', name: 'Luggage cart across the corridor', x: 9.95, z: 6.1, w: 1.05, d: 1.8, h: 1.5, kind: 'obstacle' }],
    attributes,
  };
}
const hotelHash = hash(hotelSite());

function check(ok, message) {
  if (!ok) throw new Error(message);
}

function settings(options, site) {
  const raw = JSON.parse(canonical(options));
  check(raw && typeof raw === 'object' && !Array.isArray(raw) && Object.keys(raw).every(k => Object.hasOwn(defaults, k) || (k === 'fault' && faults.includes(raw.fault))),
    'Use only the documented Grace Replay controls.');
  const { width, depth, margin, speed } = site.robot;
  const c = { ...defaults, width, depth, margin, speed, cart: site.additions.length ? 'blocked' : 'clear', ...raw };
  check(['auto', 'wait', 'detour'].includes(c.strategy) && ['clear', 'blocked', 'unknown'].includes(c.cart)
    && typeof c.withoutHelp === 'boolean', 'Check the route choice, obstruction and staff settings.');
  check(Number.isInteger(c.trips), 'Use a whole number of trips.');
  for (const [key, min, max] of [
    ['trips', 1, 256], ['targetMinutes', 0.1, 1440], ['obstructionPercent', 0, 100], ['clearanceSeconds', 0, 3600],
    ['hourlyCost', 0, 1000000], ['robotHourlyCost', 0, 1000000], ['budget', 0, 1000000],
    ['width', width, 5], ['depth', depth, 5], ['margin', margin, 2], ['speed', 0.01, speed],
  ]) check(Number.isFinite(c[key]) && c[key] >= min && c[key] <= max, `Set ${key} between ${min} and ${max}.`);
  return c;
}

const small = 'zero one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen'.split(' ');
const tens = 'twenty thirty forty fifty sixty seventy eighty ninety'.split(' ');
function spokenNumbers(text) {
  const phrases = new RegExp(`\\b(${tens.join('|')})(?:[- ](${small.slice(1, 10).join('|')}))?\\b`, 'g');
  return text.replace(phrases, (_, ten, unit) => String((tens.indexOf(ten) + 2) * 10 + (unit ? small.indexOf(unit) : 0)))
    .replace(new RegExp(`\\b(${small.join('|')})\\b`, 'g'), word => String(small.indexOf(word)));
}

/** A bounded English command grammar. Return a patch, never execute a command.
 * Obstruction clearance must be a positive declaration about this simulation.
 */
export function parseGoal(text) {
  check(typeof text === 'string' && text.trim() && text.length <= 300, 'Give Grace a goal of up to 300 characters.');
  const phrase = spokenNumbers(text.toLowerCase().trim().replace(/[’']/g, '').replace(/\bone[- ]way\b/g, '').replace(/\s+/g, ' '));
  check(!/\b(?:approve|authorize|purchase|dispatch|pay|send|activate|override|ignore|track|follow)\b/.test(phrase.replace(/\blost track\b/g, '')),
    'Grace can compare delivery plans here. No approvals, tracking or commands are available.');
  const patch = {};
  const assign = (key, value) => {
    check(!Object.hasOwn(patch, key) || patch[key] === value, 'Give one unambiguous goal at a time.');
    patch[key] = value;
  };
  // Refuse partial quantities (e.g. 1,000 or 3e2) rather than taking the
  // last few digits and silently changing a delivery target or budget.
  const remaining = phrase.replace(/\b(?:budget(?: of| is)? (?:us)?\$?|under (?:us)?\$)(\d+(?:\.\d+)?)\b/g,
    (_, n) => { assign('budget', Number(n)); return ''; })
    .replace(/\b(\d+(?:\.\d+)?)\s*(?:min(?:ute)?s?)\b/g,
      (_, n) => { assign('targetMinutes', Number(n)); return ''; })
    .replace(/\b(\d+(?:\.\d+)?)\s*(?:linen\s+)?(?:loads?|deliver(?:y|ies)|trips?|runs?|carts?|bundles?)\b/g,
      (_, n) => { assign('trips', Number(n)); return ''; });
  check(!/\d/.test(remaining) && !/[+\-−]\s*\d|(?<!\d)\.\d/.test(phrase),
    'Use a delivery count, a deadline in minutes and an optional shift budget in dollars.');
  if (/\b(?:without (?:any )?(?:(?:staff|human) )?(?:help|assistance|intervention|support)|without staff|no (?:staff|help|assistance)|unassisted|independently)\b/.test(phrase)) assign('withoutHelp', true);
  if (/\b(?:with|allow) (?:staff |human )?(?:help|assistance|intervention|support)\b/.test(phrase)) assign('withoutHelp', false);
  const hotelQuestion = /^(?:can i|could i|would it work to) automate (?:linen|laundry) deliver(?:y|ies) (?:across|in|at) (?:my|the|a) hotel(?:,? reduce labou?r costs and maintain service quality)?\??$/.test(phrase);
  if (hotelQuestion || /\b(?:auto|automatic|best (?:plan|route)|compare|recommend)\b/.test(phrase)) assign('strategy', 'auto');
  else {
    if (/\b(?:wait|waiting)\b/.test(phrase)) assign('strategy', 'wait');
    if (/\b(?:detour|reroute|go around|take the longer route)\b/.test(phrase)) assign('strategy', 'detour');
  }
  if (/\b(?:lost sight|lost track|lost the cart|cannot see|cant see|occluded|out of sight|unknown|cart lost|cart disappeared|cart is missing)\b/.test(phrase)) {
    assign('cart', 'unknown');
  } else {
    if (/\b(?:not|dont|never|hasnt|isnt|wasnt|didnt|maybe|might|if|unless|possibly)\b/.test(phrase))
      throw new Error('Please state the current condition directly, or choose a control.');
    if (/\b(?:blocking|blocked|cart (?:is )?(?:spotted|back|found|visible|in sight)|reacquired|see the cart again)\b/.test(phrase)) assign('cart', 'blocked');
    if (/^(?:grace[, ]+)?(?:the )?(?:cart|corridor|aisle|route) (?:is |has |has been )?clear(?:ed)?[.!]?$/.test(phrase)) assign('cart', 'clear');
  }
  check(Object.keys(patch).length, 'Try “24 deliveries in 35 minutes”, “take the detour” or “cart cleared”.');
  settings(patch, hotelSite());
  return patch;
}

const cents = value => Math.round(value * 100) / 100;
const money = value => 'US$' + value.toFixed(2);
const minutes = seconds => (seconds / 60).toFixed(1) + ' min';

// Compare the two policies using the same envelope and operating speed. The
// native campaign also sweeps alternative margins and speeds for inspection.
function forecast(receipt, config, strategy) {
  const row = receipt.rows.find(r => r.strategy === strategy && r.marginM === config.margin && r.speedMps === config.speed);
  if (!row) return null;
  const possible = !!row.base && (strategy !== 'detour' || !!row.current);
  const interventionsPer100 = strategy === 'wait' ? config.obstructionPercent : 0;
  const staffSeconds = interventionsPer100 / 100 * config.trips * config.clearanceSeconds;
  const cost = possible ? (config.robotHourlyCost * row.meanSeconds + config.hourlyCost * staffSeconds) / 3600 : null;
  return {
    ...row, possible, currency: 'USD', interventionsPer100: possible ? interventionsPer100 : null,
    shiftCost: possible ? cents(cost) : null, costPerJob: possible ? cents(cost / config.trips) : null,
    withinBudget: possible && cost <= config.budget,
  };
}

function advice(config, selected, receipt, blocked) {
  if (config.cart === 'unknown') return ['hold', 'I lost sight of the obstruction. Confirm its position before choosing a route.'];
  if (!selected) return ['hold', receipt.reason];
  if (blocked) return ['hold', 'This route does not fit the declared footprint and clearance. Check the layout or test another robot.'];
  if (config.withoutHelp && selected.clearanceRequired) return ['hold', 'Waiting needs someone to confirm clearance. Try a detour to run without help.'];
  if (!selected.meetsTarget) return ['hold', `The 95th percentile misses the deadline at ${minutes(selected.p95Seconds)}. Try fewer deliveries or more time.`];
  if (!selected.withinBudget) return ['review', `The estimated shift exceeds the ${money(config.budget)} budget. Ask the owner to review it.`];
  if (selected.clearanceRequired) return ['review', 'This plan requires staff to clear the route and confirm it is open.'];
  return ['ready', selected.strategy === 'direct' ? 'Use the clear route in this simulation.' : 'Take the detour when blocked. No staff clearance is assumed.'];
}

export function runGrace(options = {}, source = hotelSite()) {
  // Validate the original separately. Edits must never repair a bad import or
  // remove protected obstacles from a custom floor.
  const input = JSON.parse(canonical(source));
  const sourceHash = hash(input);
  if (sourceHash !== hotelHash) runSiteRehearsal(input);
  check(input.additions.every(o => !o.kind || o.kind === 'obstacle'),
    'Keep unknown and no-go areas on the permanent map. Only movable obstacles can be temporary.');
  const config = settings(options, input);
  check(!config.fault || sourceHash === hotelHash, 'Failure tests are for the fictional hotel only.');
  const { width, depth, margin, speed, trips, targetMinutes, clearanceSeconds, obstructionPercent } = config;
  if (config.cart === 'clear' && input.additions.length) {
    check(sourceHash === hotelHash, 'Only the example cart can be cleared. Review imported obstacles in Site Rehearsal.');
    input.additions = [];
  }
  check(config.cart !== 'blocked' || input.additions.length, 'Add an obstacle to this floor in Site Rehearsal first.');
  input.robot = { ...input.robot, width, depth, margin, speed };
  const request = createSiteCampaign(input, { trips, targetMinutes, clearanceSeconds, obstructionPercent });
  const site = request.input.site;
  const receipt = runSiteCampaign(request);
  const { baseline, current } = runSiteRehearsal(site);
  const wait = forecast(receipt, config, 'wait');
  const detour = forecast(receipt, config, 'detour');
  const direct = forecast(receipt, config, 'direct');
  const candidates = [detour, wait].filter(r => r?.possible && (!config.withoutHelp || !r.clearanceRequired));
  const recommended = candidates.find(r => r.meetsTarget && r.withinBudget) ?? candidates.find(r => r.meetsTarget)
    ?? candidates.sort((a, b) => b.successfulShifts - a.successfulShifts)[0] ?? detour;
  const selected = direct ?? (config.strategy === 'auto' ? recommended : config.strategy === 'wait' ? wait : detour);
  const strategy = selected?.strategy ?? (config.strategy === 'wait' ? 'wait' : 'detour');
  const signal = replaySignals(config.fault, selected, baseline, current, margin);
  const blocked = config.cart === 'unknown' || !selected?.possible || !!signal?.hold;
  const [status, reason] = signal?.hold ? ['hold',signal.reason] : advice(config, selected, receipt, blocked);
  const summary = blocked ? reason : `${selected.successfulShifts} of ${receipt.shiftsPerPolicy} simulated shifts on time. ${reason}`;
  const specialties = [
    { name: 'Sales and service', detail: `${trips} one-way deliveries in ${targetMinutes} minutes. The 95th percentile must meet the deadline with no blocked shifts.` },
    { name: 'Operations', detail: selected?.possible ? `${selected.interventionsPer100} expected staff clearances per 100 attempts. ${config.withoutHelp ? 'No staff help allowed.' : 'Staff help allowed.'}` : 'Resolve the blocked route before estimating interventions.' },
    { name: 'Vision and inspection', detail: signal?.hold ? signal.reason : config.cart === 'unknown' ? 'Obstruction location unconfirmed. Last known geometry retained.' : !selected ? receipt.reason : `${site.additions.length} temporary obstacle${site.additions.length === 1 ? '' : 's'} on the supplied floor. Unknown areas remain blocked.` },
    { name: 'Engineering and simulation', detail: blocked ? 'Hold movement until a route is supported.' : `${(selected.clearanceRequired ? baseline : current).distance.toFixed(2)} m on the example trip at ${speed} m/s. Shift time at the 95th percentile is ${minutes(selected.p95Seconds)}.` },
    { name: 'Finance', detail: selected?.possible ? `${money(selected.shiftCost)} per shift and ${money(selected.costPerJob)} per delivery. Estimates include robot time and expected staff clearance time.` : 'No cost estimate for a blocked route.' },
  ];
  const id = 'replay_' + hash({ version: 1, sourceHash, config, receipt: receipt.receiptSha256, strategy, status });
  return {
    id, config, site, request, receipt, baseline, current, status, reason, summary, strategy, blocked,
    wait, detour, direct, selected, signal, specialties, simulationOnly: true, physicalValidated: false,
    principal: 'Grace', hardwareCommands: false, paidModelCalls: 0, executed: false,
  };
}
