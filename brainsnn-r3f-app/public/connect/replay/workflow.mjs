// Only public scenario controls may cross sites in a link. No free text,
// site geometry, decision or authorization is accepted from the query.
import { rehearsalFromWorld, verifySiteRehearsal } from '../../world/site-rehearsal.mjs';
import { faults } from './signals.mjs';
import { runGrace } from './grace.mjs';
import { verifySiteCampaign } from '../../world/site-campaign.mjs';
import { spatialEngineHash } from '../../world/spatial-engine.mjs';
import { validTrackingFeedback } from './tracking-feedback.mjs';

export function initialGoal(query) {
  const args = new URLSearchParams(query), config = {};
  function one(key) {
    if (args.getAll(key).length > 1) throw Error('Use one value for ' + key + '.');
    return args.get(key);
  }
  for (const [name, key, max] of [['target','targetMinutes',1440], ['trips','trips',256]]) {
    const raw = one(name);
    if (raw === null) continue;
    if (!/^[1-9]\d{0,3}$/.test(raw) || Number(raw) > max) throw Error('Check the ' + name + ' in this link.');
    config[key] = Number(raw);
  }
  const strategy = one('strategy'), noHelp = one('noHelp');
  if (strategy !== null) {
    if (!['wait','detour','auto'].includes(strategy)) throw Error('Check the route choice in this link.');
    config.strategy = strategy;
  }
  if (noHelp !== null) {
    if (!['1','0'].includes(noHelp)) throw Error('Check the staff setting in this link.');
    config.withoutHelp = noHelp === '1';
  }
  const fault = one('fault');
  if (fault !== null) {
    if (!faults.includes(fault)) throw Error('Unknown hotel failure test.');
    config.fault = fault;
  }
  const cart = one('cart');
  if (cart !== null) {
    if (!['blocked','unknown','clear'].includes(cart)) throw Error('Check the cart setting in this link.');
    config.cart = cart;
  }
  for (const [key, max] of [['obstructionPercent',100],['clearanceSeconds',3600],['budget',1000000]]) {
    const arg = one(key);
    if (arg === null) continue;
    const value = Number(arg);
    if (!/^[0-9]+(?:\.[0-9]+)?(?:e-\d+)?$/.test(arg) || !Number.isFinite(value) || value>max)
      throw Error('Check ' + key + ' in this link.');
    config[key] = value;
  }
  return config;
}

// Always recover planning inputs, never replay saved permissions or a field result.
export function readPlan(value) {
  let source = value;
  let config = {};
  if (value?.request && value?.receipt) {
    verifySiteCampaign(value.receipt, { request:value.request });
    if (Object.hasOwn(value, 'replay')) {
      const {source:original,config:controls,id} = value.replay ?? {};
      if (original !== null && !original?.world) throw Error('Missing replay floor.');
      const restored = runGrace(controls, original ?? undefined);
      if (restored.id !== id || restored.receipt.receiptSha256 !== value.receipt.receiptSha256)
        throw Error('Saved settings and simulation disagree. Check the source plan.');
      return {source:original, config:restored.config};
    }
    const {site,settings} = value.request.input;
    source = site;
    const { trips, targetMinutes, obstructionPercent, clearanceSeconds } = settings;
    config = { trips, targetMinutes, obstructionPercent, clearanceSeconds };
  } else if (value?.input && value?.report) {
    verifySiteRehearsal(value.report, value.input);
    source = value.input;
  } else if (['brainsnn.world.v1','brainsnn.spatial-engine.receipt.v1'].includes(value?.schema)) {
    source = rehearsalFromWorld(value.schema === 'brainsnn.world.v1' && !value.provenance
      ? {...value,provenance:'authored'} : value);
  }
  if (source?.schema !== 'brainsnn.site-rehearsal.v1' || !source.world || !source.robot || !source.goal || !Array.isArray(source.additions)) {
    throw Error('Choose a World, Site Rehearsal or saved simulation JSON file.');
  }
  const {schema,world,goal,robot,additions} = source;
  return {source:{schema,world,goal,robot,additions},config};
}

export function compareOutcome(plan, outcome) {
  const {attempts,completed,onTime,interventions,cost,minutes,source} = outcome;
  if (!['operator','sample'].includes(source) || ![attempts,completed,onTime,interventions].every(Number.isSafeInteger)
    || attempts !== plan.config.trips || completed > attempts || onTime > completed || onTime < 0
    || interventions < 0 || interventions > 1000000 || !Number.isFinite(cost) || cost < 0 || cost > 1000000
    || !Number.isFinite(minutes) || minutes <= 0 || minutes > 1440) {
    throw Error('Enter a complete shift. On-time deliveries cannot exceed completions or attempts.');
  }
  const costPerJob = completed ? cost / completed : null;
  const interventionsPer100 = interventions * 100 / attempts;
  const met = minutes <= plan.config.targetMinutes && onTime === attempts;
  const findings = [];
  if (!met) findings.push('Review the missed delivery target.');
  if (cost > plan.config.budget) findings.push('Recheck the shift budget.');
  if (interventionsPer100 > plan.selected.interventionsPer100) findings.push('Inspect the additional staff stops before the next run.');
  if (!findings.length) findings.push('Repeat under other conditions before expanding.');
  return {met, interventionsPer100, costPerJob, advice:findings.join(' ')};
}

// A report can explain a gap, but the aggregate counts do not identify its
// cause or establish a new speed, clearance time or obstruction probability.
// Keep every business constraint and ask for evidence before another trial.
export function outcomeFeedback(plan, record) {
  if (plan.status === 'hold' || record?.decision !== 'approved' || record.stale ||
      record.planId !== plan.id || !record.outcome) return null;
  const outcome = record.outcome;
  const result = compareOutcome(plan, outcome);
  const findings = [];
  if (!result.met) findings.push('target-missed');
  if (outcome.cost > plan.config.budget) findings.push('budget-exceeded');
  if (result.interventionsPer100 > plan.selected.interventionsPer100 ||
      (plan.config.withoutHelp && outcome.interventions > 0)) findings.push('staff-above-forecast');
  if (result.costPerJob !== null && result.costPerJob > plan.selected.costPerJob) findings.push('cost-per-completion-above-forecast');
  let next = {kind:'repeat',reason:'repeat'};
  if (findings.includes('staff-above-forecast')) next = {kind:'inspect',reason:'inspect-staff',patch:{cart:'unknown'}};
  else if (findings.includes('target-missed')) next = {kind:'inspect',reason:'inspect-target'};
  else if (findings.includes('budget-exceeded') || findings.includes('cost-per-completion-above-forecast')) next = {kind:'inspect',reason:'inspect-cost'};
  return {schema:'brainsnn.grace.feedback.v1',fromPlanId:plan.id,fromReceiptId:plan.receipt.receiptId,
    reportedSource:outcome.source,findings,next};
}

export const feedbackMessages = Object.freeze({
  'inspect-staff':'Hold the next trial. Check the staff intervention log and route evidence. Test the missing-observation hold without assuming the cart actually disappeared.',
  'inspect-target':'Hold the next trial. Check delivery timestamps, handoff and route delays against the original deadline; a shift total cannot identify the bottleneck.',
  'inspect-cost':'Hold the next trial. Check paid staff time, robot runtime and other cost entries against the original budget; a total cost cannot identify the cause.',
  repeat:'Review another operating condition and repeat the trial before expanding.',
});

export function feedbackReference(plan, record) {
  const feedback = outcomeFeedback(plan, record);
  if (!feedback) return null;
  return {planId:feedback.fromPlanId,receiptId:feedback.fromReceiptId,reportedSource:feedback.reportedSource,
    outcomeSha256:spatialEngineHash(record.outcome)};
}

export function validFeedbackReference(value, id, reportedSource) {
  return !!value && typeof value === 'object' && Object.keys(value).length === 4 &&
    /^replay_[a-f0-9]{64}$/.test(value.planId) && value.planId !== id &&
    /^campaign_[a-f0-9]{32}$/.test(value.receiptId) && value.reportedSource === reportedSource &&
    /^[a-f0-9]{64}$/.test(value.outcomeSha256);
}

export function sameFeedbackGoal(a,b) {
  return ['trips','targetMinutes','budget','withoutHelp'].every(key => a[key] === b[key]);
}

export function reviewFile(plan, record, {source, basedOn, trackingFeedback} = {}) {
  const bound = plan.status !== 'hold' && record && record.planId === plan.id && !record.stale;
  const feedback = outcomeFeedback(plan,record);
  return {
    schema:'brainsnn.grace.replay.v1', planSource:source === null ? 'hotel' : 'site', id:plan.id, simulationOnly:true, hardwareCommands:false,
    physicalValidated:false, blocked:plan.blocked, config:plan.config, status:plan.status, strategy:plan.strategy,
    selected:plan.blocked ? null : plan.selected, receiptId:plan.receipt.receiptId,
    decision:plan.status === 'hold' ? 'held' : bound ? record.decision : 'pending',
    outcome:feedback ? record.outcome : null,
    ...(feedback ? {feedback} : {}), ...(validFeedbackReference(basedOn,plan.id,source === null ? 'sample' : 'operator') ? {basedOn} : {}),
    ...(source === null && validTrackingFeedback(trackingFeedback) ? {trackingFeedback} : {}),
  };
}
