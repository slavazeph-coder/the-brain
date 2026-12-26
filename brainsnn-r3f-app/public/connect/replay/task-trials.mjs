// Grace compares one reviewed, timed round trip with the same workload on
// two simulated hotel routes. A video supplies a clock, never floor geometry,
// clearance or permission to move. Only timing metadata enters the report.
import { runGrace } from './grace.mjs';
import { continuityContext, compareRobotBrands } from './model-robot-continuity.mjs';
import { simulateTaskShift } from '../../continuity/workforce.mjs';
import { spatialEngineCanonical as canonical, spatialEngineHash as hash } from '../../world/spatial-engine.mjs';

// Equal illustrative inputs keep OEM ranking independent of guessed prices.
// Monthly and setup amounts are per unit. Hourly rates exclude those charges.
export const taskTrialDefaults = Object.freeze({
  scenario: 'standard', shiftsPerMonth: 90, robots: 2, staff: 2, guests: 10,
  reclaimPercent: 50, handlingSec: 24, teleopSec: 0, teleopHourlyUsd: 30,
  keenonHourlyUsd: 3, puduHourlyUsd: 3, keenonMonthlyUsd: 0, puduMonthlyUsd: 0,
  keenonSetupUsd: 0, puduSetupUsd: 0,
});

export const hotelTaskExample = Object.freeze({source:'sample',task:'linen',durationSec:120,startSec:0,handoffSec:70,
  endSec:120,phases:Object.freeze([]),sha256:null,reviewed:true});

const check = (ok, message) => { if (!ok) throw new Error(message); };
const within = (value, lo, hi) => Number.isFinite(value) && value >= lo && value <= hi;
const round = n => Math.round(n * 100) / 100;
const copy = value => JSON.parse(canonical(value));
const object = x => x !== null && typeof x === 'object' && !Array.isArray(x);
const exact = (x, keys) => object(x) && Object.keys(x).length === keys.length && keys.every(k => Object.hasOwn(x,k));

function settings(options) {
  const patch = copy(options);
  check(object(patch) && Object.keys(patch).every(k => Object.hasOwn(taskTrialDefaults,k)), 'Unknown task assumption.');
  const input = {...taskTrialDefaults, ...patch};
  check(['standard','tight-passage'].includes(input.scenario), 'Choose a hotel passage.');
  for (const [key, lo, hi] of [['robots',1,6], ['staff',1,8], ['guests',0,30], ['shiftsPerMonth',1,2000]]) {
    check(Number.isInteger(input[key]) && within(input[key],lo,hi), 'Set ' + key + ' to a whole number between ' + lo + ' and ' + hi + '.');
  }
  check(within(input.reclaimPercent,0,100), 'Use 0–100% for recoverable payroll.');
  check(within(input.handlingSec,0,600) && within(input.teleopSec,0,600), 'Use 0–600 seconds per task for handling and remote help.');
  for (const key of Object.keys(input).filter(key => key.endsWith('Usd'))) {
    check(within(input[key],0,1e6), 'Set each USD amount between 0 and 1,000,000.');
  }
  return input;
}

export function reviewedTiming(value) {
  const clip = copy(value);
  check(exact(clip,['source','task','durationSec','startSec','handoffSec','endSec','sha256','reviewed','phases']) &&
    ['linen','towels','supplies'].includes(clip.task) && clip.reviewed === true, 'Confirm one complete delivery and return.');
  const {source, durationSec, startSec, handoffSec, endSec, sha256, phases} = clip;
  check(within(durationSec,2,180) && within(startSec,0,durationSec) && within(endSec,startSec+2,durationSec) &&
    Number.isFinite(handoffSec) && startSec < handoffSec && handoffSec < endSec,
    'Choose start, delivery and return in that order, spanning at least two seconds within the clip.');
  check(Array.isArray(phases), 'Check the motion timeline.');
  if (source === 'sample') {
    check(sha256 === null && phases.length === 0, 'Keep the sample separate from recorded evidence.');
    return clip;
  }
  check(source === 'video' && typeof sha256 === 'string' && /^[a-f0-9]{64}$/.test(sha256) &&
    phases.length > 0 && phases.length <= 120, 'Analyze the video before reviewing the task.');
  let time = 0, lastKind = null, motion = false;
  for (const phase of phases) {
    check(exact(phase,['kind','startSec','endSec']) && ['motion','pause'].includes(phase.kind) && phase.kind !== lastKind &&
      phase.startSec === time && within(phase.endSec,0,durationSec) && phase.endSec > time,
      'Use the original uninterrupted motion timeline.');
    if (phase.kind === 'motion' && time < endSec && phase.endSec > startSec) motion = true;
    time = phase.endSec;
    lastKind = phase.kind;
  }
  check(time === durationSec && motion, 'Include visible movement and the complete clip timeline.');
  return clip;
}

function manualBaseline({trips, hourlyCost, targetMinutes}, {startSec, handoffSec, endSec}, {staff, shiftsPerMonth}) {
  // Independent workers repeat the observed cycle. Do not add synthetic stops
  // on top of the manual times. Deadline is delivery, payroll includes return.
  const cycle = endSec - startSec;
  const lastDelivery = Math.floor((trips-1) / staff) * cycle + handoffSec - startSec;
  const shiftHours = trips * cycle / 3600;
  return {
    secondsPerTrip: cycle, elapsedMinutes: round(lastDelivery / 60), onTime: lastDelivery <= targetMinutes * 60 + 1e-9,
    staffHoursMonthly: round(shiftHours * shiftsPerMonth), shiftCostUsd: round(shiftHours * hourlyCost),
    costMonthlyUsd: round(shiftHours * hourlyCost * shiftsPerMonth),
  };
}

function held(route, reason) {
  return {
    ...route, route:null, distanceM:null, status:'hold', reason,
    completed:null, elapsedMinutes:null, staffHoursMonthly:null, hoursSavedMonthly:null, staffValueMonthlyUsd:null,
    realizableMonthlyUsd:null, robotMonthlyUsd:null, teleopMonthlyUsd:null, costMonthlyUsd:null, netMonthlyUsd:null,
    setupUsd:null, paybackMonths:null, firstYearNetUsd:null, shiftCostUsd:null, waitSeconds:null, runtimeHoursMonthly:null,
  };
}

function priceRun(route, context, config, manual, input) {
  if (context.requiredAction === 'hold-and-review' || config.fault) {
    return held(route,'Review the original hotel hold, fault or evidence before comparing costs.');
  }
  if (route.status === 'hold' || !route.route?.length || !route.distanceM) {
    return held(route,'This robot cannot clear the route or meet the original deadline. Check the passage and route.');
  }
  if (!['direct','detour'].includes(route.strategy)) {
    return held(route,'Waiting requires verified clearance. Choose a clear route or a detour.');
  }
  const {trips, targetMinutes, budget, hourlyCost} = config;
  const {staff, guests, robots, shiftsPerMonth, reclaimPercent, teleopSec, teleopHourlyUsd} = input;
  const key = route.brand.toLowerCase();
  const robotHourlyCost = input[key + 'HourlyUsd'];
  const trial = simulateTaskShift({staff, guests, robots}, {
    trips, targetMinutes, distance:route.distanceM, speed:route.speedMps, hourlyCost, robotHourlyCost,
  }, input);

  const monthlyHours = seconds => seconds * shiftsPerMonth / 3600;
  const laborHours = monthlyHours(trial.labour);
  const savedHours = monthlyHours(manual.secondsPerTrip * trips - trial.labour);
  const staffValue = round(savedHours * hourlyCost);
  // Deduct the full cost of extra labor even if no saved hours would reduce payroll.
  const realizable = round(staffValue * (staffValue > 0 ? reclaimPercent / 100 : 1));
  const fixed = input[key + 'MonthlyUsd'] * robots;
  const robotCost = round(monthlyHours(trial.runtime) * robotHourlyCost + fixed);
  const remoteCost = round(monthlyHours(teleopSec * trips) * teleopHourlyUsd);
  const net = round(realizable - robotCost - remoteCost);
  const setup = round(input[key + 'SetupUsd'] * robots);
  const firstYear = round(12 * net - setup);
  const shiftCost = trial.cost + fixed / shiftsPerMonth + teleopSec * trips * teleopHourlyUsd / 3600;
  const holds = [];
  if (config.withoutHelp && teleopSec > 0) holds.push('Remote assistance conflicts with the no-help goal.');
  // Even continuous operation cannot supply more than 31 days per unit.
  if (monthlyHours(trial.runtime) > robots * 31 * 24) holds.push('Monthly workload exceeds the fleet’s available hours.');
  if (trial.completed < trips) holds.push(trial.completed + ' of ' + trips + ' deliveries meet the deadline.');
  if (shiftCost > budget + 1e-9) holds.push('Recurring shift cost exceeds the budget.');
  const reason = holds.join(' ') || (net <= 0 ? 'No recurring cash savings at these rates.'
    : firstYear <= 0 ? 'Setup consumes the first year of savings.' : 'The modeled shift fits. Review costs and field evidence.');
  return {
    ...route, status:holds.length ? 'hold' : 'review', reason,
    completed:trial.completed, elapsedMinutes:round(trial.elapsed / 60), waitSeconds:round(trial.wait),
    runtimeHoursMonthly:round(monthlyHours(trial.runtime)), staffHoursMonthly:round(laborHours),
    hoursSavedMonthly:round(savedHours), staffValueMonthlyUsd:staffValue, realizableMonthlyUsd:realizable,
    robotMonthlyUsd:robotCost, teleopMonthlyUsd:remoteCost, costMonthlyUsd:round(manual.costMonthlyUsd - net),
    netMonthlyUsd:net, setupUsd:setup, paybackMonths:net > 0 ? round(setup / net) : null,
    firstYearNetUsd:firstYear, shiftCostUsd:round(shiftCost),
  };
}

export function compareTaskTrials(plan, evidence, options = {}, review = null) {
  const clip = reviewedTiming(evidence);
  const input = settings(options);
  check(plan?.principal === 'Grace' && canonical(plan) === canonical(runGrace(plan.config)),
    'Run the current fictional hotel plan again before comparing the task.');
  const context = continuityContext(plan, review);
  const manual = manualBaseline(plan.config,clip,input);
  const rows = compareRobotBrands(plan,context,input.scenario,{includeGeometry:true})
    .map(route => priceRun(route,context,plan.config,manual,input));
  const eligible = rows.filter(row => row.status === 'review' && row.firstYearNetUsd > 0)
    .sort((a,b) => b.firstYearNetUsd - a.firstYearNetUsd);
  const tied = eligible.length > 1 && eligible[0].firstYearNetUsd === eligible[1].firstYearNetUsd;
  const body = {
    schema:'brainsnn.grace.task-trial.v1', principal:'Grace', simulationOnly:true, physicalValidated:false,
    hardwareCommands:false, executionAllowed:false, approval:'fresh-review-required', currency:'USD',
    planId:plan.id, receiptId:plan.receipt.receiptId, config:copy(plan.config),
    contextSha256:context.contextSha256, history:context.history,
    evidence:clip, input, manual, rows, tied, recommended:tied ? null : eligible[0]?.brand ?? null,
  };
  return {id:'task_' + hash(body), ...body};
}

// A self-hash is not authorization. Verify by recomputing both routes and all
// costs against the active plan and decision, including any new evidence hold.
export function verifyTaskTrial(report, plan, review = null) {
  const trial = compareTaskTrials(plan, report?.evidence, report?.input, review);
  check(canonical(report) === canonical(trial), 'The task trial changed. Run both robots again.');
  return trial;
}
