/** A review ledger for entered plan constraints. Hashes bind declarations to
 * their inputs; they are not signatures or engineering approvals. */
import {DESIGN_SCHEMA, DESIGN_ROLES, normalizeTradeContext, checkTradeSemantics,
  prepareTradeDesign, validateTradeRun, tradeDesignCanonical, tradeDesignSha256,
  tradeModelSha256} from './trade-design.mjs';
import {normalizeCoordination} from './trade-coordination.mjs';

export const PLAN_REVIEW_SCHEMA = 'brainsnn.trade-plan-review.v1';
export const PLAN_RULE_TYPES = Object.freeze(['plan-dimension', 'plan-reservation', 'required-input']);
export const PLAN_STAGES = Object.freeze({read:'Read the source', 'check-input':'Check inputs', build:'Build proposal', 'check-model':'Check model', approve:'Approve this study'});
const copy = value => structuredClone(value), fail = message => {throw Error(message);};
const same = (a,b) => tradeDesignCanonical(a) === tradeDesignCanonical(b);
const hash = value => {if(typeof value !== 'string'||!/^[a-f0-9]{64}$/.test(value))fail('Use an exact review digest.');return value;};
const text = (value,max=1000) => {if(typeof value!=='string'||!value.trim()||value.length>max||/[\u0000-\u001f\u007f]/u.test(value))fail('Use bounded review text.');return value.trim();};
const fields = (value,keys) => {if(!value||Array.isArray(value)||Object.keys(value).length!==keys.length||keys.some(key=>!Object.hasOwn(value,key)))fail('Unexpected plan review fields.');};
const iso = value => {if(typeof value!=='string'||!/^\d{4}-\d\d-\d\dT/.test(value)||!Number.isFinite(Date.parse(value)))fail('Use a recorded ISO timestamp.');return value;};

export function planReviewBinding(rawModel,rawContext,brief='',roles=Object.keys(DESIGN_ROLES)) {
  const model=normalizeCoordination(rawModel),context=normalizeTradeContext(model,rawContext);
  if(typeof brief!=='string'||brief.length>2000||!Array.isArray(roles)||new Set(roles).size!==roles.length||roles.some(role=>!Object.hasOwn(DESIGN_ROLES,role)))fail('Invalid review brief or role selection.');
  const orderedRoles=Object.keys(DESIGN_ROLES).filter(role=>roles.includes(role));
  const modelSha256=tradeModelSha256(model),contextSha256=tradeDesignSha256(context);
  return {sourceSha256:model.source.sha256,sourceRevision:model.source.revision,modelSha256,contextSha256,
    inputSha256:tradeDesignSha256({schema:DESIGN_SCHEMA,modelSha256,contextSha256,brief:brief.trim(),roles:orderedRoles})};
}

export function createPlanReview(model) {
  const source=normalizeCoordination(model).source;
  return {schema:PLAN_REVIEW_SCHEMA,sourceSha256:source.sha256,sourceRevision:source.revision,entries:[]};
}

function bindingFields(binding,ledger){
  fields(binding,['sourceSha256','sourceRevision','modelSha256','contextSha256','inputSha256']);
  for(const key of ['sourceSha256','modelSha256','contextSha256','inputSha256'])hash(binding[key]);
  if(binding.sourceSha256!==ledger.sourceSha256||binding.sourceRevision!==ledger.sourceRevision)fail('Review record belongs to a different source revision.');
}

export function validatePlanReview(raw,model) {
  fields(raw,['schema','sourceSha256','sourceRevision','entries']);
  const expected=createPlanReview(model);
  if(raw.schema!==PLAN_REVIEW_SCHEMA||raw.sourceSha256!==expected.sourceSha256||raw.sourceRevision!==expected.sourceRevision
    ||!Array.isArray(raw.entries)||raw.entries.length>64)fail('Plan review belongs to another source or exceeds 64 records.');
  if(new TextEncoder().encode(JSON.stringify(raw)).length>128*1024)fail('Plan review exceeds 128 KiB.');
  let previous=null,time=-Infinity;const processed=[];
  for(const entry of raw.entries){
    const common=['kind','binding','reviewer','note','at','previousSha256','sha256'];
    fields(entry,common.concat(entry.kind==='stage'?['stage','decision','candidateModelSha256','runSha256']:entry.kind==='correction'?['ruleId','beforeRuleSha256','afterRuleSha256','previousContextSha256']:[]));
    if(!['stage','correction'].includes(entry.kind))fail('Unknown plan review record.');
    bindingFields(entry.binding,raw);text(entry.reviewer,160);text(entry.note);iso(entry.at);
    if(Date.parse(entry.at)<time||entry.previousSha256!==previous)fail('Plan review chronology or chain changed.');
    if(entry.kind==='stage'){
      if(!Object.hasOwn(PLAN_STAGES,entry.stage)||!['approved','changes-requested','recorded'].includes(entry.decision)
        ||(entry.stage==='build')!==(entry.decision==='recorded'))fail('Invalid review stage or decision.');
      if(['build','check-model','approve'].includes(entry.stage)){hash(entry.candidateModelSha256);hash(entry.runSha256);}
      else if(entry.candidateModelSha256!==null||entry.runSha256!==null)fail('Input review cannot claim a model result.');
      const prior=Object.keys(PLAN_STAGES)[Object.keys(PLAN_STAGES).indexOf(entry.stage)-1];
      const progress=stageProgress(processed,entry.binding,entry.runSha256);
      if(entry.decision!=='changes-requested'&&prior&&progress[prior]?.decision!==(prior==='build'?'recorded':'approved'))fail('A plan review skips its preceding stage.');
    }else{
      text(entry.ruleId,80);hash(entry.beforeRuleSha256);hash(entry.afterRuleSha256);hash(entry.previousContextSha256);
    }
    const {sha256,...content}=entry;if(hash(sha256)!==tradeDesignSha256(content))fail('A plan review record was modified.');
    previous=sha256;time=Date.parse(entry.at);processed.push(entry);
  }
  return copy(raw);
}

function append(raw,model,entry){
  const ledger=validatePlanReview(raw,model);
  if(ledger.entries.length>=64)fail('This source has 64 review records. Download its review before starting another source revision.');
  const content={...entry,previousSha256:ledger.entries.at(-1)?.sha256??null};
  ledger.entries.push({...content,sha256:tradeDesignSha256(content)});
  return validatePlanReview(ledger,model);
}

function stageProgress(entries,binding,runSha256){
  const result={};
  for(const entry of entries){
    if(entry.kind!=='stage'||!same(entry.binding,binding))continue;
    if(['build','check-model','approve'].includes(entry.stage)&&entry.runSha256!==runSha256)continue;
    result[entry.stage]=entry;
    if(entry.decision==='changes-requested'){
      const names=Object.keys(PLAN_STAGES),index=names.indexOf(entry.stage);
      for(const later of names.slice(index+1))delete result[later];
    }
  }
  return result;
}

export function currentPlanStages(ledger,binding,report=null){
  return stageProgress(ledger.entries,binding,report?tradeDesignSha256(report):null);
}

export function planInputPreflight(model,context){
  const report=checkTradeSemantics(model,context),checks=report.checks.filter(check=>PLAN_RULE_TYPES.includes(check.type));
  // Existing routes may need rebuilding. Fixed-source conflicts and missing
  // requirements must be reviewed before the input checkpoint can pass.
  const blockers=checks.filter(check=>check.status==='not-evaluated'||check.status==='fail'
    &&(check.type!=='plan-reservation'||check.obstacleIds?.length));
  return {checks,blockers,ready:blockers.length===0,scope:'entered-plan-constraints',codeCompliance:'not-assessed'};
}

function modelFindingsOpen(report){
  return report.geometry.issues.length||report.semantics.checks.some(check=>check.status!=='pass')
    ||report.reviews.some(review=>review.output.needsRevision);
}

/** Retained run bodies have already passed validateTradeRun at this boundary.
 * Recompute checkpoints whenever their input snapshot is still available. */
export function validatePlanReviewForDesign(raw,model,context,brief,roles,receipts){
  const ledger=validatePlanReview(raw,model),active=roles.filter(role=>context.connections.some(connection=>connection.role===role));
  const snapshots=[{model,context,brief,roles:active.length?active:roles.length?roles:Object.keys(DESIGN_ROLES)},...receipts.map(receipt=>receipt.input)];
  for(const entry of ledger.entries){
    if(entry.kind!=='stage')continue;
    const snapshot=snapshots.find(input=>planReviewBinding(input.model,input.context,input.brief,input.roles).inputSha256===entry.binding.inputSha256);
    if(snapshot&&!same(entry.binding,planReviewBinding(snapshot.model,snapshot.context,snapshot.brief,snapshot.roles)))fail('A checkpoint binding differs from its retained inputs.');
    if(snapshot&&entry.stage==='check-input'&&entry.decision==='approved'&&!planInputPreflight(snapshot.model,snapshot.context).ready)fail('A recorded input approval has unresolved plan findings.');
    if(entry.runSha256){
      const receipt=receipts.find(value=>tradeDesignSha256(value.report)===entry.runSha256);
      if(receipt){
        if(entry.candidateModelSha256!==receipt.report.candidateModelSha256||entry.binding.inputSha256!==receipt.input.inputSha256
          ||Date.parse(entry.at)<Date.parse(receipt.report.execution.completedAt))fail('A checkpoint does not match its retained design run.');
        if(['check-model','approve'].includes(entry.stage)&&entry.decision==='approved'&&modelFindingsOpen(receipt.report))fail('A recorded model approval has unresolved findings.');
      }
    }
  }
  return ledger;
}

export async function recordPlanStage(raw,input,{stage,decision='approved',reviewer,note,report=null,at=new Date().toISOString()}){
  const prepared=await prepareTradeDesign(input);if(!same(prepared,input))fail('Review inputs changed; prepare the current design again.');
  const ledger=validatePlanReview(raw,input.model),binding=planReviewBinding(input.model,input.context,input.brief,input.roles);
  if(!Object.hasOwn(PLAN_STAGES,stage))fail('Unknown plan review stage.');
  const needsRun=['build','check-model','approve'].includes(stage);
  if(needsRun){if(!report)fail('This review stage needs a recorded design run.');await validateTradeRun(input,report);if(Date.parse(at)<Date.parse(report.execution.completedAt))fail('A decision cannot precede its design run.');}
  const state=currentPlanStages(ledger,binding,report),prior=Object.keys(PLAN_STAGES)[Object.keys(PLAN_STAGES).indexOf(stage)-1];
  if(decision!=='changes-requested'&&prior&&state[prior]?.decision!==(prior==='build'?'recorded':'approved'))fail('Record the preceding review stage for these exact inputs first.');
  if(stage==='check-input'&&decision==='approved'&&!planInputPreflight(input.model,input.context).ready)fail('Resolve missing dimensions, evidence and fixed-source plan conflicts before checking inputs.');
  if(['check-model','approve'].includes(stage)&&decision==='approved'&&modelFindingsOpen(report))
    fail('The candidate still has open computed findings or requested revisions. Record changes requested and correct them first.');
  return append(ledger,input.model,{kind:'stage',binding,reviewer:text(reviewer,160),note:text(note),at:iso(at),stage,
    decision:stage==='build'?'recorded':decision,candidateModelSha256:needsRun?report.candidateModelSha256:null,runSha256:needsRun?tradeDesignSha256(report):null});
}

export function recordPlanCorrection(raw,model,before,after,{ruleId,reviewer,note,brief='',roles=Object.keys(DESIGN_ROLES),at=new Date().toISOString()}){
  const previous=normalizeTradeContext(model,before),next=normalizeTradeContext(model,after);
  const from=previous.rules.find(rule=>rule.id===ruleId),to=next.rules.find(rule=>rule.id===ruleId);
  if(!from||!to||!PLAN_RULE_TYPES.includes(from.type)||!PLAN_RULE_TYPES.includes(to.type)||same(from,to))fail('An expert correction needs an existing plan rule and a changed value.');
  return append(raw,model,{kind:'correction',binding:planReviewBinding(model,next,brief,roles),reviewer:text(reviewer,160),note:text(note),at:iso(at),ruleId,
    beforeRuleSha256:tradeDesignSha256(from),afterRuleSha256:tradeDesignSha256(to),previousContextSha256:tradeDesignSha256(previous)});
}
