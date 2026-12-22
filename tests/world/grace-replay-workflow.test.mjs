import test from 'node:test';
import assert from 'node:assert/strict';
import { hotelSite, runGrace } from '../../brainsnn-r3f-app/public/connect/replay/grace.mjs';
import { initialGoal, readPlan, compareOutcome, feedbackReference, outcomeFeedback, reviewFile, sameFeedbackGoal } from '../../brainsnn-r3f-app/public/connect/replay/workflow.mjs';

test('links carry only bounded scenario controls', () => {
  assert.deepEqual(initialGoal('?target=30&trips=24&strategy=detour&noHelp=1&cart=unknown&budget=3.45&clearanceSeconds=90&obstructionPercent=20&approve=1&site=private'),
    { targetMinutes:30, trips:24, strategy:'detour', withoutHelp:true, cart:'unknown', budget:3.45, clearanceSeconds:90, obstructionPercent:20 });
  for (const q of ['target=1&target=2','target=-4','trips=257','strategy=run','noHelp=true','cart=lost','budget=NaN','clearanceSeconds=3601','obstructionPercent=999'])
    assert.throws(() => initialGoal(q));
});

test('the settings and layout of a saved hold must reproduce the same plan and dispatch receipt', () => {
  const {request, receipt, config, id} = runGrace({cart:'unknown',budget:7.25,strategy:'wait'});
  const saved = {request,receipt,replay:{source:null,config,id},decision:'approved'};
  assert.deepEqual(readPlan(saved),{source:null,config});
  assert.equal(runGrace(readPlan(saved).config).status, 'hold');
  assert.throws(() => readPlan({...saved,replay:{...saved.replay,config:{...config,cart:'blocked'}}}), /disagree/);
  assert.throws(() => readPlan({...saved,receipt:{...receipt,receiptSha256:'bad'}}));
  assert.throws(() => readPlan({schema:'brainsnn.grace.replay.v1',decision:'approved'}));
});

test('custom floor remains a custom plan and unverified geometry cannot acquire observed provenance', () => {
  const source = hotelSite();
  source.world.name = 'Training room';
  const {request,receipt,id,config} = runGrace({width:.69},source);
  assert.deepEqual(readPlan({request,receipt,replay:{source,config,id}}),{source,config});
  const {provenance,...world} = source.world;
  assert.equal(readPlan(world).source.world.provenance,'authored');
  assert.equal(readPlan({request,receipt}).source.world.name,'Training room');
});

test('only a matching active approval can supply the result, and review exports omit geometry and operator notes', () => {
  const plan = runGrace();
  const outcome = {attempts:24,completed:23,onTime:22,interventions:1,minutes:38,cost:11,source:'operator'};
  const record = {planId:plan.id,decision:'approved',outcome,reason:'private contents'};
  const result = compareOutcome(plan,outcome);
  assert.equal(result.met,false);
  assert.match(result.advice,/missed.*budget.*staff stops/);
  assert.equal(compareOutcome(plan,{...outcome,completed:0,onTime:0}).costPerJob,null);
  for (const invalid of [{attempts:23},{onTime:24},{completed:25},{source:'verified'},{cost:Infinity},{minutes:0},{interventions:-1}])
    assert.throws(()=>compareOutcome(plan,{...outcome,...invalid}));
  assert.deepEqual(reviewFile(plan,record).outcome,outcome);
  assert.doesNotMatch(JSON.stringify(reviewFile(plan,record)),/private contents|Laundry return/);
  for (const patch of [{stale:true},{planId:'other'},{decision:'declined'}]) assert.equal(reviewFile(plan,{...record,...patch}).outcome,null);
  const held=runGrace({cart:'unknown'});
  const exported=reviewFile(held,{...record,planId:held.id});
  assert.equal(exported.decision,'held');
  assert.equal(exported.outcome,null);
  assert.equal(exported.selected,null);
});

test('Grace turns an approved outcome into a bounded follow-up without changing the business goal', () => {
  const plan = runGrace();
  const outcome = {attempts:24,completed:23,onTime:22,interventions:1,minutes:38,cost:11,source:'sample'};
  const record = {planId:plan.id,decision:'approved',outcome};
  const before = JSON.stringify({plan,record});
  const feedback = outcomeFeedback(plan,record);
  assert.deepEqual(feedback, {schema:'brainsnn.grace.feedback.v1',fromPlanId:plan.id,fromReceiptId:plan.receipt.receiptId,
    reportedSource:'sample',findings:['target-missed','budget-exceeded','staff-above-forecast','cost-per-completion-above-forecast'],
    next:{kind:'inspect',reason:'inspect-staff',patch:{cart:'unknown'}}});
  const next = runGrace({...plan.config,...feedback.next.patch});
  assert.equal(sameFeedbackGoal(plan.config,next.config),true);
  assert.notEqual(next.id,plan.id);
  assert.equal(next.status,'hold');
  const reference = feedbackReference(plan,record);
  const shifted = reviewFile(next,record,{source:null,basedOn:reference});
  assert.equal(shifted.decision,'held');
  assert.equal(shifted.outcome,null);
  assert.equal(shifted.planSource,'hotel');
  assert.deepEqual(shifted.basedOn,reference);
  assert.equal(Object.hasOwn(shifted,'feedback'),false);
  assert.deepEqual(reviewFile(plan,record,{source:null}).feedback,feedback);
  for (const changed of [{stale:true},{planId:next.id},{decision:'declined'}]) {
    assert.equal(outcomeFeedback(plan,{...record,...changed}),null);
  }
  assert.equal(JSON.stringify({plan,record}),before);
});

test('aggregate delay and cost reports prompt evidence checks without inventing new operating settings', () => {
  const plan=runGrace();
  const base={attempts:24,completed:24,onTime:24,interventions:0,minutes:30,cost:4,source:'sample'};
  const feedback = value=>outcomeFeedback(plan,{planId:plan.id,decision:'approved',outcome:{...base,...value}});
  assert.deepEqual(feedback({minutes:40}).next,{kind:'inspect',reason:'inspect-target'});
  assert.deepEqual(feedback({cost:10.01}).next,{kind:'inspect',reason:'inspect-cost'});
  assert.deepEqual(feedback({cost:8}).next,{kind:'inspect',reason:'inspect-cost'});
  assert.deepEqual(feedback({}).next,{kind:'repeat',reason:'repeat'});
  assert.equal(sameFeedbackGoal(plan.config,{...plan.config,budget:11}),false);
});
