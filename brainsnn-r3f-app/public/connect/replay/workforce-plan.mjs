import { runGrace } from './grace.mjs';
import { simulateWorkforce, workforceDefaults, hotelWork, makeWorkforceReview } from '../../continuity/workforce.mjs';
import { canRehearse } from './continuity.mjs';

export function jobFor(plan) {
  if (!plan?.simulationOnly || plan.principal !== 'Grace' || plan.blocked || plan.signal?.hold ||
      plan.config?.fault || plan.config?.cart === 'unknown' || !plan.selected?.possible ||
      !['detour','direct'].includes(plan.strategy) || plan.current?.status !== 'planned') {
    throw new Error('Resolve any route hold and choose a clear path or a detour to compare staff and robots.');
  }
  const {trips, targetMinutes, speed, hourlyCost, robotHourlyCost} = plan.config;
  return {distance: plan.current.distance, trips, targetMinutes, speed, hourlyCost, robotHourlyCost};
}

export function compareWorkforce(plan, options) {
  const job = jobFor(plan);
  const study = simulateWorkforce(options, job);
  const alternatives = [];
  for (const station of ['pickup', 'service']) {
    for (let robots = 1; robots <= 6; robots++) {
      const {result} = simulateWorkforce({...study.input, station, robots}, job);
      if (result.status === 'review') {
        alternatives.push({station, robots, result});
        break;
      }
    }
  }
  alternatives.sort((a,b) => a.robots - b.robots || b.result.netUsd - a.result.netUsd);
  return { ...study, suggested: alternatives[0] ?? null, decisionId: plan.id };
}

let sampleId;
export function publicExercise(plan, site) {
  if (site || !canRehearse(plan)) return false;
  sampleId ??= runGrace().id;
  const job = jobFor(plan);
  return plan.id === sampleId && Object.entries(hotelWork).every(([key,value]) => job[key] === value);
}

export function workforcePacket(plan, site, study, now) {
  if (!publicExercise(plan,site) || plan.id !== study?.decisionId) {
    throw new Error('Recheck the original hotel plan before exporting a review.');
  }
  const packet = makeWorkforceReview(study.input, now);
  if (JSON.stringify(study.result) !== JSON.stringify(packet.result)) throw new Error('Recheck the displayed result.');
  return packet;
}

export function workforceQuery(query) {
  const params = new URLSearchParams(query);
  const input = { ...workforceDefaults };
  for (const key of Object.keys(input)) {
    const values = params.getAll('crew_' + key);
    if (!values.length) continue;
    if (values.length !== 1 || !values[0].trim()) throw new Error('Check the workforce link.');
    input[key] = key === 'station' ? values[0] : Number(values[0]);
  }
  return simulateWorkforce(input).input;
}
