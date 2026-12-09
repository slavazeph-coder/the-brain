import test from 'node:test';
import assert from 'node:assert/strict';
import {normalizeCoordination} from '../../brainsnn-r3f-app/public/world/trade-coordination.mjs';
import {blankTradeContext,normalizeTradeContext,prepareTradeDesign,checkTradeSemantics,
  localTradeDesign,validateTradeRun,applyDesignerOutput,tradeDesignSha256} from '../../brainsnn-r3f-app/public/world/trade-design.mjs';
import {createPlanReview,validatePlanReview,planReviewBinding,currentPlanStages,planInputPreflight,
  recordPlanStage,recordPlanCorrection} from '../../brainsnn-r3f-app/public/world/trade-plan-review.mjs';
import {validateTradeDesignState} from '../../brainsnn-r3f-app/public/world/trade-design-ui.mjs';

const proof=()=>({label:'Authored floor plan',locator:'Sheet A-01, dimension 1',sha256:'b'.repeat(64)});
function fixture(){
  const model=normalizeCoordination({schema:'brainsnn.trade-coordination.v1',name:'Authored fit-out',
    source:{kind:'authored',name:'Test floor plan',sha256:'a'.repeat(64),revision:7,units:'m',coordinateFrame:'right-handed-y-up',scaleStatus:'Authored regression fixture'},
    bounds:{min:[0,0,0],max:[10,4,10]},obstacles:[],routes:[],currency:'CAD',review:{}});
  const context=blankTradeContext(model);
  context.equipment=[{id:'plant',name:'Air source',kind:'equipment',componentId:null,evidence:proof()},
    {id:'terminal',name:'Air terminal',kind:'equipment',componentId:null,evidence:proof()}];
  context.ports=[{id:'start',name:'Outlet',equipmentId:'plant',trade:'hvac',service:'supply-air',point:[1,2,5]},
    {id:'end',name:'Inlet',equipmentId:'terminal',trade:'hvac',service:'supply-air',point:[9,2,5]}];
  context.connections=[{id:'air',name:'Supply connection',role:'hvac',fromPortId:'start',toPortId:'end',routeId:'air-route',width:.2,height:.2,clearance:.1,unitCost:null}];
  context.rules=[{id:'span',type:'plan-dimension',name:'Room width',discipline:'architecture',from:[0,0,0],to:[10,0,0],expectedLengthM:10,toleranceM:.02,evidence:proof()}];
  return {model,context,brief:'Route the entered supply-air connection.',roles:['hvac']};
}
const entered=source=>checkTradeSemantics(source.model,source.context).checks.filter(check=>check.ruleId);
const decision=(stage,more={})=>({stage,reviewer:'Authored reviewer',note:'Checked against the authored input only.',...more});
async function checked(source){
  const input=await prepareTradeDesign(source);let ledger=createPlanReview(input.model);
  ledger=await recordPlanStage(ledger,input,decision('read'));
  ledger=await recordPlanStage(ledger,input,decision('check-input'));
  return {input,ledger};
}

test('drawing discrepancies, missing dimensions and missing structural information remain distinct',()=>{
  const source=fixture(),before=structuredClone(source);source.context.rules[0].expectedLengthM=9;
  const wrong=entered(source)[0];assert.equal(wrong.status,'fail');assert.equal(wrong.actualLengthM,10);assert.equal(wrong.differenceM,1);
  source.context.rules[0].expectedLengthM=null;source.context.rules[0].toleranceM=null;
  source.context.rules.push({id:'load',type:'required-input',name:'Engineer load schedule',discipline:'structure',value:null,evidence:proof()});
  assert.deepEqual(entered(source).map(check=>check.status),['not-evaluated','not-evaluated']);
  assert.equal(entered(source)[1].value,null);assert.equal(planInputPreflight(source.model,source.context).ready,false);
  assert.deepEqual(source.model,before.model);
  source.context.rules[0]=before.context.rules[0];source.context.rules[1].value='Provided by the named structural designer, schedule S-02';
  assert.equal(planInputPreflight(source.model,source.context).ready,true);
  source.context.rules[1].evidence.locator='';assert.equal(entered(source)[1].status,'not-evaluated');
});

test('three-dimensional dimensions detect inconsistent levels, with inclusive entered tolerance',()=>{
  const source=fixture();Object.assign(source.context.rules[0],{discipline:'structure',from:[2,0,2],to:[2,3,2],expectedLengthM:2.98,toleranceM:.02});
  assert.equal(entered(source)[0].status,'pass');source.context.rules[0].expectedLengthM=2.97;
  assert.equal(entered(source)[0].status,'fail');
});

test('plan reservations constrain the actual route tool and preserve fixed source geometry',async()=>{
  const source=fixture();source.context.rules.push({id:'bay',type:'plan-reservation',name:'Structural connection bay',discipline:'structure',
    min:[4,0,4],max:[6,4,6],allowedObstacleIds:[],excludeConnectionIds:[],evidence:proof()});
  const before=structuredClone(source),input=await prepareTradeDesign(source);
  const rejected=applyDesignerOutput(input,input.model,'hvac',{summary:'Direct proposed route',operations:[{connectionId:'air',method:'route',points:[[1,2,5],[9,2,5]]}],requests:[],questions:[]});
  assert.equal(rejected.toolResults[0].status,'unresolved');assert.equal(rejected.model.routes.length,0);
  const report=await localTradeDesign(input);await validateTradeRun(input,report);
  assert.equal(report.model.routes.length,1);assert.ok(report.model.routes[0].points.length>2);
  assert.equal(report.semantics.checks.find(check=>check.ruleId==='bay').status,'pass');
  assert.deepEqual(report.model.obstacles,before.model.obstacles);assert.deepEqual(source,before);
  source.model.obstacles.push({id:'beam',name:'Existing beam',min:[4.2,2,4.2],max:[5,3,5]});
  assert.equal(planInputPreflight(source.model,source.context).ready,false);
  source.context.rules[1].allowedObstacleIds=['beam'];assert.equal(planInputPreflight(source.model,source.context).ready,true);
});

test('source bounds, exclusions, evidence hashes and field types are validated before planning',()=>{
  const base=fixture();
  for(const mutate of [
    s=>{s.context.rules[0].expectedLengthM='10';},s=>{s.context.rules[0].toleranceM=-.1;},
    s=>{s.context.rules[0].from=[-1,0,0];},s=>{s.context.rules[0].to=[NaN,0,0];},
    s=>{s.context.rules[0].discipline='structurally-certified';},s=>{s.context.rules[0].evidence.sha256='made-up';},
    s=>{s.context.rules[0].approved=true;},
  ]){const source=structuredClone(base);mutate(source);assert.throws(()=>normalizeTradeContext(source.model,source.context));}
  const bad=structuredClone(base);bad.context.rules.push({id:'zone',type:'plan-reservation',name:'Zone',discipline:'architecture',min:[2,0,2],max:[3,4,3],allowedObstacleIds:['unknown'],excludeConnectionIds:[],evidence:proof()});
  assert.throws(()=>normalizeTradeContext(bad.model,bad.context),/Unknown/);
});

test('review follows read, check, actual recorded build, check and approve on exact inputs',async()=>{
  const source=fixture(),{input,ledger:initial}=await checked(source),report=await localTradeDesign(input);
  let ledger=initial;
  await assert.rejects(recordPlanStage(createPlanReview(source.model),input,decision('check-input')),/preceding/);
  await assert.rejects(recordPlanStage(ledger,input,decision('check-model',{report})),/preceding/);
  ledger=await recordPlanStage(ledger,input,decision('build',{report}));
  ledger=await recordPlanStage(ledger,input,decision('check-model',{report}));
  ledger=await recordPlanStage(ledger,input,decision('approve',{report}));
  const state=currentPlanStages(ledger,planReviewBinding(source.model,source.context,source.brief,source.roles),report);
  assert.equal(state.approve.decision,'approved');assert.equal(state.build.decision,'recorded');
  assert.equal(report.execution.callCount,0);assert.equal(report.codeCompliance,'not-assessed');
  assert.deepEqual(validatePlanReview(ledger,source.model),ledger);
  const altered=structuredClone(report);altered.model.routes[0].points[1][2]+=1;
  await assert.rejects(recordPlanStage(ledger,input,decision('check-model',{report:altered})),/modified|hash/);
});

test('missing plan inputs block the input checkpoint and open model findings block approval',async()=>{
  const source=fixture();source.context.rules[0].expectedLengthM=null;
  const input=await prepareTradeDesign(source);let ledger=await recordPlanStage(createPlanReview(source.model),input,decision('read'));
  await assert.rejects(recordPlanStage(ledger,input,decision('check-input')),/Resolve missing/);
  ledger=await recordPlanStage(ledger,input,decision('check-input',{decision:'changes-requested'}));
  assert.equal(currentPlanStages(ledger,planReviewBinding(source.model,source.context,source.brief,source.roles))['check-input'].decision,'changes-requested');
  const blocked=fixture();blocked.model.obstacles.push({id:'blocked-start',name:'Fixed source obstruction',min:[.5,1,4.5],max:[1.5,3,5.5]});
  const checkedBlocked=await checked(blocked),report=await localTradeDesign(checkedBlocked.input);
  ledger=await recordPlanStage(checkedBlocked.ledger,checkedBlocked.input,decision('build',{report}));
  await assert.rejects(recordPlanStage(ledger,checkedBlocked.input,decision('check-model',{report})),/open computed/);
});

test('changes to source, geometry, brief, selected roles or requirements make checkpoints stale',async()=>{
  const source=fixture(),{ledger}=await checked(source);
  for(const change of [
    s=>{s.model.review.notes='New review';},s=>{s.brief='A revised scope';},s=>{s.roles=['hvac','power'];},
    s=>{s.context.rules[0].toleranceM=.1;},s=>{s.context.rules[0].evidence.locator='A-02';},
  ]){const next=structuredClone(source);change(next);assert.deepEqual(currentPlanStages(ledger,planReviewBinding(next.model,next.context,next.brief,next.roles)),{});}
  const changed=structuredClone(source.model);changed.source.revision++;
  assert.throws(()=>validatePlanReview(ledger,changed),/another source/);
});

test('correction records retain before/after digests and the changed rule reaches subsequent designers',async()=>{
  const source=fixture(),{ledger:prior}=await checked(source),after=structuredClone(source.context);
  after.rules[0].expectedLengthM=9.5;
  const ledger=recordPlanCorrection(prior,source.model,source.context,after,{ruleId:'span',reviewer:'Project reviewer',note:'Revised drawing dimension',brief:source.brief,roles:source.roles});
  const correction=ledger.entries.at(-1);assert.equal(correction.kind,'correction');
  assert.equal(correction.beforeRuleSha256,tradeDesignSha256(source.context.rules[0]));
  assert.equal(correction.afterRuleSha256,tradeDesignSha256(after.rules[0]));
  assert.equal(correction.previousContextSha256,tradeDesignSha256(source.context));
  assert.deepEqual(currentPlanStages(ledger,planReviewBinding(source.model,after,source.brief,source.roles)),{});
  const input=await prepareTradeDesign({...source,context:after});assert.equal(input.context.rules[0].expectedLengthM,9.5);
  assert.throws(()=>recordPlanCorrection(prior,source.model,source.context,source.context,{ruleId:'span',reviewer:'R',note:'No change'}),/changed value/);
});

test('review imports reject tampering, stage skipping and backwards chronology',async()=>{
  const source=fixture(),{ledger}=await checked(source);
  const modified=structuredClone(ledger);modified.entries[0].note='Changed';assert.throws(()=>validatePlanReview(modified,source.model),/modified/);
  const skipped=structuredClone(ledger);skipped.entries=skipped.entries.slice(1);skipped.entries[0].previousSha256=null;
  const {sha256,...content}=skipped.entries[0];skipped.entries[0].sha256=tradeDesignSha256(content);
  assert.throws(()=>validatePlanReview(skipped,source.model),/preceding/);
  const input=await prepareTradeDesign(source);
  await assert.rejects(recordPlanStage(ledger,input,decision('read',{at:'2000-01-01T00:00:00.000Z'})),/chronology/);
});

test('saved service design remains compatible with v1 and carries the ledger in v2',async()=>{
  const source=fixture(),{ledger}=await checked(source);
  const base={schema:'brainsnn.trade-design-state.v1',context:source.context,brief:source.brief,roles:source.roles,receipts:[],historyTruncated:false};
  assert.deepEqual(await validateTradeDesignState(source.model,base),base);
  const next={...base,schema:'brainsnn.trade-design-state.v2',planReview:ledger};
  assert.deepEqual(await validateTradeDesignState(source.model,next),next);
  const invalid=structuredClone(next);invalid.planReview.entries[1].decision='approved-by-engineer';
  await assert.rejects(validateTradeDesignState(source.model,invalid),/stage|decision/);
});

test('plan-only sources can record and reopen input checkpoints before service connections exist',async()=>{
  const source=fixture();source.context.connections=[];source.context.equipment=[];source.context.ports=[];
  const {ledger}=await checked(source);
  const saved={schema:'brainsnn.trade-design-state.v2',context:source.context,brief:source.brief,roles:source.roles,receipts:[],historyTruncated:false,planReview:ledger};
  assert.deepEqual(await validateTradeDesignState(source.model,saved),saved);
  assert.equal(currentPlanStages(ledger,planReviewBinding(source.model,source.context,source.brief,source.roles))['check-input'].decision,'approved');
});
