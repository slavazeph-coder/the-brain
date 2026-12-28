import { planRoomStudy, readRoomStudy } from './room-study.mjs';

// Illustrative inputs in a single currency. Minutes apply to just the reviewed
// routine, including the work that remains with staff. Each fee covers one
// unit for the month, excluding separately priced remote assistance.
export const roomDefaults = Object.freeze({
  minutes: 10, daily: 30, days: 26, rate: 30, cashPercent: 50,
  review: 1, remote: 0.25, remoteRate: 40, fullFee: 1200, limitedFee: 650,
});
export const roomLimits = Object.freeze({
  minutes: [0.01, 1440], daily: [0, 10000], days: [0, 31], rate: [0, 10000],
  cashPercent: [0, 100], review: [0, 1440], remote: [0, 1440],
  remoteRate: [0, 10000], fullFee: [0, 10000000], limitedFee: [0, 10000000],
});
for (const range of Object.values(roomLimits)) Object.freeze(range);

function checkInputs(input) {
  if (!input || Object.keys(input).some(key => !Object.hasOwn(roomLimits, key))) {
    throw new RangeError('Check the savings assumptions.');
  }
  for (const [key, [low, high]] of Object.entries(roomLimits)) {
    const value = input[key];
    const whole = key === 'daily' || key === 'days';
    if (!Number.isFinite(value) || value < low || value > high || (whole && !Number.isInteger(value))) {
      throw new RangeError(`Use ${whole ? 'a whole number' : 'a number'} between ${low} and ${high} for ${key}.`);
    }
  }
}

function estimate(plan, input, fee) {
  // Use the demonstrated duration of supported steps for staff time. A slower
  // simulated robot never earns extra labour credit for taking longer.
  const supportedMs = plan.steps.reduce((sum, step) =>
    sum + (step.status === 'simulated' ? step.endMs - step.startMs : 0), 0);
  const share = supportedMs / plan.durationMs;
  // Scale both clocks to the entered routine length. This is an upper bound
  // on full runs per day before travel, downtime, setup or charging.
  const handlingMinutes = input.minutes * plan.summary.simulationMs / plan.durationMs;
  const maxDaily = handlingMinutes > 0 ? Math.floor(1440 / handlingMinutes) : 0;
  const modeledRuns = Math.min(input.daily, maxDaily) * input.days;

  // Staff still cover held steps and runs above capacity. Charge review and
  // average remote assistance once per attempted run, even if uneconomic.
  const staffDelta = (input.minutes * share - input.review) * modeledRuns / 60;
  const freedHours = Math.max(0, staffDelta);
  const extraHours = Math.max(0, -staffDelta);
  const capacityValue = freedHours * input.rate;
  const cashAvoided = capacityValue * input.cashPercent / 100;
  const extraCost = extraHours * input.rate;
  const remoteCost = modeledRuns * input.remote * input.remoteRate / 60;
  const breakEvenFee = cashAvoided - extraCost - remoteCost;
  return {
    plan, share, maxDaily, modeledRuns, freedHours, extraHours, capacityValue,
    cashAvoided, extraCost, remoteCost, fee, breakEvenFee, net: breakEvenFee - fee,
  };
}

// Keep scenario costs local and separate from the reviewed XIO export.
export function compareRoomSavings(lesson, input = roomDefaults) {
  checkInputs(input);
  const { source, condition, durationMs, steps } = readRoomStudy(lesson);
  const spans = steps.map(({ skill, startMs, endMs, trace }) => ({ skill, startMs, endMs, trace }));
  const run = profile => planRoomStudy({ source, condition, durationMs, steps: spans, profile });
  const runs = input.days * input.daily;
  return {
    runs, baselineHours: input.minutes * runs / 60,
    full: estimate(run('full'), input, input.fullFee),
    limited: estimate(run('limited'), input, input.limitedFee),
  };
}
