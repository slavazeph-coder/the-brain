import assert from 'node:assert/strict';
import { test } from 'node:test';
import { spatialEngineHash } from '../../brainsnn-r3f-app/public/world/spatial-engine.mjs';
import { runGrace } from '../../brainsnn-r3f-app/public/connect/replay/grace.mjs';
import { reviewFile, sameFeedbackGoal } from '../../brainsnn-r3f-app/public/connect/replay/workflow.mjs';
import { nextTrackingReview, trackingFeedbackFromReport, validTrackingFeedback } from '../../brainsnn-r3f-app/public/connect/replay/tracking-feedback.mjs';

const plan = runGrace();
function authoredReport(outcome, overrides = {}) {
  const payload = {
    schema: 'brainsnn.grace.hotel-multicam.v1', principal: 'Grace', source: 'simulation',
    planId:plan.id, receiptId:plan.receipt.receiptId, config:plan.config, floorSha256:spatialEngineHash(plan.site.world),
    simulationOnly:true, physicalValidated:false, hardwareCommands:false, outcome,
    ...overrides,
  };
  return {...payload,reportId:'multicam_'+spatialEngineHash(payload)};
}
const supported = {status:'complete',findings:[],delivery:{confirmedTraversals:1,elapsedSeconds:52}};
const missing = {status:'hold',findings:['tracking-gap','handoff-unconfirmed'],delivery:{confirmedTraversals:0,elapsedSeconds:null}};

test('reviewed camera evidence is bound to one plan, reports one traversal and grants no approval', () => {
  const reference = trackingFeedbackFromReport(plan,authoredReport(supported));
  assert.equal(reference.fromPlanId,plan.id);
  assert.equal(reference.fromReceiptId,plan.receipt.receiptId);
  assert.equal(reference.confirmedTraversals,1);
  assert.equal(nextTrackingReview(reference).patch,null);
  const exported = reviewFile(plan,null,{source:null,trackingFeedback:reference});
  assert.deepEqual(exported.trackingFeedback,reference);
  assert.equal(exported.decision,'pending');
  assert.equal(exported.outcome,null);
  assert.equal(exported.hardwareCommands,false);
  assert.equal(reviewFile(plan,null,{source:{},trackingFeedback:reference}).trackingFeedback,undefined);
});

test('a missing observation generates a held successor with the original goal, never the old approval', () => {
  const reference = trackingFeedbackFromReport(plan,authoredReport(missing));
  const held = runGrace({...plan.config,...nextTrackingReview(reference).patch});
  assert.notEqual(held.id,plan.id);
  assert.equal(held.status,'hold');
  assert.ok(sameFeedbackGoal(plan.config,held.config));
  const old = {planId:plan.id,decision:'approved',outcome:{source:'sample'}};
  const exported = reviewFile(held,old,{source:null,trackingFeedback:reference});
  assert.equal(exported.decision,'held');
  assert.equal(exported.outcome,null);
  assert.equal(exported.trackingFeedback.fromPlanId,plan.id);
  const ready = runGrace({...held.config,cart:'clear'});
  const successor = reviewFile(ready,old,{source:null,trackingFeedback:reference});
  assert.equal(successor.decision,'pending');
  assert.equal(successor.trackingFeedback.reportId,reference.reportId);
});

test('damaged identity, cross-plan, physical claims and contradictory traversal evidence fail closed', () => {
  const report=authoredReport(supported);
  for (const other of [
    {...report,reportId:'multicam_'+'f'.repeat(64)},
    authoredReport(supported,{source:'operator'}), authoredReport(supported,{physicalValidated:true}),
    authoredReport(supported,{hardwareCommands:true}), authoredReport(supported,{floorSha256:'wrong'}),
    authoredReport(supported,{planId:'replay_'+'f'.repeat(64)}), authoredReport(supported,{config:{...plan.config,budget:999}}),
    authoredReport({...supported,delivery:{confirmedTraversals:0,elapsedSeconds:null}}),
    authoredReport({...missing,findings:[]}), authoredReport({...missing,findings:['fake-reason']}),
  ]) assert.throws(()=>trackingFeedbackFromReport(plan,other));
  const reference=trackingFeedbackFromReport(plan,report);
  assert.equal(validTrackingFeedback({...reference,hardwareCommands:true}),false);
  assert.equal(validTrackingFeedback({...reference,elapsedSeconds:Infinity}),false);
  assert.equal(validTrackingFeedback({...reference,source:'operator'}),false);
});
