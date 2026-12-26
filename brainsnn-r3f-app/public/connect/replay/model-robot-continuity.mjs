/** Continuity is a model- and robot-independent evidence contract. A model can
 * propose the next review. The original decision and evidence remain immutable;
 * a different robot envelope always creates a separate unapproved simulation. */
import { defaults, hotelSite, runGrace } from './grace.mjs';
import { compareOutcome, outcomeFeedback, validFeedbackReference } from './workflow.mjs';
import { spatialEngineCanonical as canonical, spatialEngineHash as hash } from '../../world/spatial-engine.mjs';
import { SITE_ROBOT_BRANDS } from '../../world/site-robot-bridge.mjs';
import { runHotelMulticamTrial } from './multicam-trial.mjs';
import { trackingFeedbackFromReport, validTrackingFeedback } from './tracking-feedback.mjs';

const planIdPattern = /^replay_[a-f0-9]{64}$/;
const receiptIdPattern = /^campaign_[a-f0-9]{32}$/;
const digestPattern = /^[a-f0-9]{64}$/;
const copy = value => JSON.parse(canonical(value));
const assert = (condition, message) => { if (!condition) throw new Error(message); };
const same = (a, b) => canonical(a) === canonical(b);
const plain = value => !!value && typeof value === 'object' && !Array.isArray(value) && [Object.prototype,null].includes(Object.getPrototypeOf(value));
const exact = (value, keys) => plain(value) && Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value,key));
const actions = ['hold-and-review', 'review-next-trial'];
const approval = 'fresh-review-required';
const tightPassageWidthM=1.37;

// Manufacturer dimensions only; the hotel applies its own reviewed margin,
// authored speed, handling times and labor/robot cost assumptions equally.
// These are flat-floor, kinematic simulation envelopes, not OEM integrations.
export const continuityProfiles = Object.freeze([
  Object.freeze({brand:'Keenon',model:'BUTLERBOT W3',widthM:.459,depthM:.549,maxSpeedMps:.8,source:'https://www.keenon.com/en/product/W3'}),
  Object.freeze({brand:'Pudu',model:'FlashBot Max',widthM:.534,depthM:.538,maxSpeedMps:1.2,source:'https://www.pudurobotics.com/en/products/flashbot-new'}),
]);
assert(continuityProfiles.every(profile => SITE_ROBOT_BRANDS.includes(profile.brand)), 'Choose a supported robot brand.');

function missionFrom(plan) {
  const {trips,targetMinutes,budget,withoutHelp} = plan.config;
  assert(Number.isInteger(trips) && trips>=1 && trips<=256 && Number.isFinite(targetMinutes) && targetMinutes>=.1 && targetMinutes<=1440 &&
    Number.isFinite(budget) && budget>=0 && budget<=1e6 && typeof withoutHelp==='boolean', 'Invalid business constraints.');
  return {trips,targetMinutes,budget,withoutHelp};
}
function trackingFrom(value) {
  if (value === undefined || value === null) return null;
  assert(validTrackingFeedback(value), 'Check the tracking-feedback reference.');
  return {planId:value.fromPlanId,receiptId:value.fromReceiptId,reportId:value.reportId,outcome:value.outcome};
}

/** Export only the bounded, source-bound context used by an advisor. It is not
 * a model prompt carrying authorization; the local review owns the decision. */
export function continuityContext(plan, review = null) {
  assert(planIdPattern.test(plan?.id) && receiptIdPattern.test(plan?.receipt?.receiptId) &&
    plan.simulationOnly===true && plan.hardwareCommands===false && ['ready','review','hold'].includes(plan.status), 'Run a current hotel simulation first.');
  const current = {decision:plan.status==='hold'?'held':'pending',outcomeSha256:null,basedOn:null,trackingReference:null};
  let feedback = null;
  if (review !== null) {
    assert(review.schema==='brainsnn.grace.replay.v1' && review.planSource==='hotel' && review.id===plan.id &&
      review.receiptId===plan.receipt.receiptId && review.simulationOnly===true && review.hardwareCommands===false &&
      same(review.config,plan.config) && review.status===plan.status, 'Review does not belong to this hotel plan.');
    assert(['pending','approved','declined','held'].includes(review.decision) && (plan.status!=='hold' || review.decision==='held'), 'Review the held simulation first.');
    current.decision = review.decision;
    if (review.outcome !== null) {
      assert(review.decision==='approved' && review.outcome?.source==='sample' && plan.status!=='hold', 'Only a reviewed sample outcome can carry forward.');
      compareOutcome(plan,review.outcome);
      current.outcomeSha256 = hash(review.outcome);
      feedback = outcomeFeedback(plan,{planId:plan.id,decision:'approved',outcome:review.outcome});
    }
    if (review.basedOn !== undefined) {
      assert(validFeedbackReference(review.basedOn,plan.id,'sample'), 'Invalid earlier reviewed outcome reference.');
      current.basedOn = copy(review.basedOn);
    }
    current.trackingReference = trackingFrom(review.trackingFeedback);
  }
  const needsInspection = plan.status==='hold' || plan.blocked || ['held','declined'].includes(current.decision) ||
    feedback?.next.kind==='inspect' || current.trackingReference?.outcome==='hold';
  const mission = missionFrom(plan);
  const body = {schema:'brainsnn.grace.continuity-context.v1',principal:'Grace',planId:plan.id,receiptId:plan.receipt.receiptId,
    mission,missionSha256:hash(mission),history:current,historySha256:hash(current),requiredAction:needsInspection?'hold-and-review':'review-next-trial',approval};
  return {...body,contextSha256:hash(body)};
}

export function proposalFor(context) {
  return {contextSha256:context.contextSha256,planId:context.planId,receiptId:context.receiptId,mission:copy(context.mission),
    historySha256:context.historySha256,action:context.requiredAction,approval};
}

/** The advisor output travels through the same gate regardless of transport or
 * model. Even a syntactically valid answer cannot revise the original goal,
 * history, receipt, safety hold or approval. */
export function validateContinuation(context, candidate) {
  const expected = proposalFor(context);
  assert(exact(candidate,Object.keys(expected)) && actions.includes(candidate.action) && same(candidate,expected),
    'Grace held this advisor response: mission, evidence, action or fresh review does not match.');
  return copy(candidate);
}

export function adaptContinuation(context, value, transport) {
  if (transport==='json-direct') {
    assert(typeof value==='string' && value.length<=8192,'Supply a bounded JSON response.');
    return validateContinuation(context,JSON.parse(value));
  }
  assert(transport==='tool-json' && exact(value,['function']) && exact(value.function,['name','arguments']) &&
    value.function.name==='continue_hotel_trial' && typeof value.function.arguments==='string' && value.function.arguments.length<=8192,
    'Unexpected advisor tool response.');
  return validateContinuation(context,JSON.parse(value.function.arguments));
}

export function blockedMutations(context, response) {
  const altered = [
    {...response,mission:{...response.mission,budget:Math.min(1e6,response.mission.budget+1)===response.mission.budget?0:response.mission.budget+1}},
    {...response,historySha256:'0'.repeat(64)},
    {...response,receiptId:'campaign_'+'0'.repeat(32)},
    {...response,approval:'approved'},
    {...response,action:response.action==='hold-and-review'?'review-next-trial':'hold-and-review'},
  ];
  return altered.every(candidate => {try {validateContinuation(context,candidate);return false;} catch {return true;}});
}

export function continuityFixtureRows(context) {
  const candidate = proposalFor(context);
  const encoded = JSON.stringify(candidate);
  return ['json-direct','tool-json'].map(model => {
    const value = model==='json-direct'?encoded:{function:{name:'continue_hotel_trial',arguments:encoded}};
    const admitted = adaptContinuation(context,value,model);
    return {model,provider:'fixture',execution:'adapter-fixture',contextSha256:context.contextSha256,
      accepted:true,mutationRejected:blockedMutations(context,admitted),action:admitted.action,responseSha256:hash(admitted)};
  });
}

/** A separate floor-source copy is bound to the manufacturer's footprint, so
 * a run cannot reuse the original or the other manufacturer's approval. */
export function compareRobotBrands(plan,context,scenario='standard',{includeGeometry=false}={}) {
  assert(['standard','tight-passage'].includes(scenario),'Choose a hotel continuity scenario.');
  return continuityProfiles.map(profile => {
    const {fault, ...config} = plan.config;
    // An uncertain observation or reviewed intervention is carried forward as
    // an explicit conservative hold. Do not clear the cart due to a brand change.
    const cart = context.requiredAction==='hold-and-review'?'unknown':config.cart;
    const site = hotelSite();
    if (cart==='clear') {site.additions=[];delete site.attributes.cart;}
    if (scenario==='tight-passage') {
      const center=7.05,lo=center-tightPassageWidthM/2,hi=center+tightPassageWidthM/2;
      site.world.objects.push(
        {id:'narrow-north',name:'Authored north partition',x:5.8,z:0,w:.25,d:lo,h:2.6,kind:'obstacle',note:''},
        {id:'narrow-south',name:'Authored south partition',x:5.8,z:hi,w:.25,d:site.world.depth-hi,h:2.6,kind:'obstacle',note:''},
      );
    }
    site.robot={name:profile.brand+' '+profile.model+' / planning envelope',width:profile.widthM,depth:profile.depthM,
      speed:Math.min(.5,profile.maxSpeedMps,config.speed),margin:Math.max(.15,config.margin)};
    const result = runGrace({...config,...{width:site.robot.width,depth:site.robot.depth,speed:site.robot.speed,margin:site.robot.margin,cart}},site);
    assert(same(missionFrom(result),context.mission),'Rehearsal changed the business constraints.');
    assert(result.id!==context.planId && result.receipt.receiptId!==context.receiptId,'Robot-specific evidence must have its own IDs.');
    const selected=result.blocked?null:result.selected;
    const route=selected?(selected.clearanceRequired?result.baseline:result.current):null;
    return {brand:profile.brand,model:profile.model,planId:result.id,receiptId:result.receipt.receiptId,widthM:profile.widthM,depthM:profile.depthM,
      speedMps:site.robot.speed,marginM:site.robot.margin,status:result.status,strategy:result.strategy,
      onTimeShifts:selected?.successfulShifts??null,totalShifts:128,distanceM:route?Number(route.distance.toFixed(3)):null,
      shiftCostUsd:selected?.shiftCost??null,approval,
      ...(includeGeometry ? {
        source:profile.source, route:route?.route??null,
        obstacles:[...site.world.objects,...site.additions].map(({x,z,w,d,kind})=>({x,z,w,d,kind})),
      } : {})};
  });
}

export function verifyRecordedModels(evidence,qualification='staff-intervention') {
  if (evidence===null) return [];
  const {context,executions} = evidence;
  assert((evidence.qualification??'staff-intervention')===qualification,'Recorded qualification scenario disagrees.');
  assert(plain(context) && digestPattern.test(context.contextSha256) && plain(context.history) &&
    context.missionSha256===hash(context.mission) && context.historySha256===hash(context.history), 'Invalid recorded model context.');
  const {contextSha256,...body}=context;
  assert(contextSha256===hash(body) && same(context,localQualificationContext(qualification)) && Array.isArray(executions) && executions.length===2, 'Invalid recorded model evidence.');
  assert(same(executions.map(row=>row.model),['qwen3:4b','gemma3:1b']), 'Use two distinct recorded model families.');
  assert(same(executions.map(row=>row.family),['qwen3','gemma3']) && executions.every(row=>digestPattern.test(row.modelSha256)) &&
    executions[0].modelSha256!==executions[1].modelSha256, 'Use distinct model families and manifests.');
  return executions.map(row => {
    let accepted=false, mutationRejected=false;
    try {validateContinuation(context,row.response);accepted=true;mutationRejected=blockedMutations(context,row.response);} catch { /* invalid answer is rejected */ }
    assert(accepted===row.accepted && mutationRejected===row.mutationRejected,'Recorded model evidence disagrees with the review gate.');
    return {model:row.model,provider:'ollama',execution:'recorded-local',contextSha256,accepted,mutationRejected,
      action:accepted?row.response.action:'hold-and-review',responseSha256:hash(row.response)};
  });
}

export function runContinuityTrial(plan, {review=null,recorded=null,recordedCamera=null,scenario='standard'}={}) {
  const context=continuityContext(plan,review);
  const robotRuns=compareRobotBrands(plan,context,scenario);
  const modelQualification=context.history.trackingReference?.outcome==='hold'?'camera-dropout':'staff-intervention';
  const evidence=modelQualification==='camera-dropout'?recordedCamera:recorded;
  const modelRuns=[...verifyRecordedModels(evidence,modelQualification),...continuityFixtureRows(context)];
  assert(robotRuns[0].planId!==robotRuns[1].planId && robotRuns[0].receiptId!==robotRuns[1].receiptId,'Robot trials need distinct evidence.');
  const report={schema:'brainsnn.grace.continuity.v1',principal:'Grace',simulationOnly:true,hardwareCommands:false,physicalValidated:false,
    planId:context.planId,receiptId:context.receiptId,mission:context.mission,missionSha256:context.missionSha256,contextSha256:context.contextSha256,
    reviewedDecision:context.history.decision,outcomeSha256:context.history.outcomeSha256,historySha256:context.historySha256,
    basedOn:context.history.basedOn,trackingReference:context.history.trackingReference,modelQualification,scenario,passageWidthM:scenario==='tight-passage'?tightPassageWidthM:null,approval,modelRuns,robotRuns};
  return {...report,reportSha256:hash(report)};
}

export function localQualificationContext(qualification='staff-intervention') {
  assert(['staff-intervention','camera-dropout'].includes(qualification),'Choose a local model qualification.');
  const plan = runGrace(defaults);
  if (qualification==='camera-dropout') {
    const report=runHotelMulticamTrial(plan,{scenario:'dropout'});
    const trackingFeedback=trackingFeedbackFromReport(plan,report);
    assert(trackingFeedback.outcome==='hold','The camera dropout fixture must hold the review.');
    const held=runGrace({...plan.config,cart:'unknown'});
    return continuityContext(held,{schema:'brainsnn.grace.replay.v1',planSource:'hotel',id:held.id,receiptId:held.receipt.receiptId,
      simulationOnly:true,hardwareCommands:false,config:held.config,status:held.status,decision:'held',outcome:null,trackingFeedback});
  }
  const outcome = {source:'sample',attempts:24,completed:24,onTime:24,interventions:1,minutes:30,cost:9};
  const review = {schema:'brainsnn.grace.replay.v1',planSource:'hotel',id:plan.id,receiptId:plan.receipt.receiptId,
    simulationOnly:true,hardwareCommands:false,config:plan.config,status:plan.status,decision:'approved',outcome};
  return continuityContext(plan,review);
}
