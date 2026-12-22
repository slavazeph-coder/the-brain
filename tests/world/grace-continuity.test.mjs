import test from 'node:test';
import assert from 'node:assert/strict';
import { runGrace } from '../../brainsnn-r3f-app/public/connect/replay/grace.mjs';
import { continuityContext, proposalFor, validateContinuation, adaptContinuation, blockedMutations,
  localQualificationContext, verifyRecordedModels, runContinuityTrial } from '../../brainsnn-r3f-app/public/connect/replay/model-robot-continuity.mjs';
import { continuityModelEvidence } from '../../brainsnn-r3f-app/public/connect/replay/continuity-model-evidence.mjs';
import { continuityModelEvidence as cameraEvidence } from '../../brainsnn-r3f-app/public/connect/replay/continuity-camera-model-evidence.mjs';
import { runHotelMulticamTrial } from '../../brainsnn-r3f-app/public/connect/replay/multicam-trial.mjs';
import { trackingFeedbackFromReport } from '../../brainsnn-r3f-app/public/connect/replay/tracking-feedback.mjs';
import { spatialEngineHash as hash } from '../../brainsnn-r3f-app/public/world/spatial-engine.mjs';

function reviewFor(plan, patch={}) {
  return {schema:'brainsnn.grace.replay.v1',planSource:'hotel',id:plan.id,receiptId:plan.receipt.receiptId,simulationOnly:true,
    hardwareCommands:false,config:plan.config,status:plan.status,decision:plan.status==='hold'?'held':'pending',outcome:null,...patch};
}
const outcome={source:'sample',attempts:24,completed:24,onTime:24,interventions:1,minutes:30,cost:9};
const expectedApproval='fresh-review-required';

test('the same deterministic hotel constraints survive two models and two distinct robot simulation receipts',()=>{
  const plan=runGrace();
  const before=hash(plan);
  const report=runContinuityTrial(plan,{recorded:continuityModelEvidence});
  assert.deepEqual(report.mission,{trips:24,targetMinutes:35,budget:10,withoutHelp:true});
  assert.equal(report.reviewedDecision,'pending');
  assert.equal(report.outcomeSha256,null);
  assert.equal(report.physicalValidated,false);
  assert.equal(report.hardwareCommands,false);
  assert.equal(report.approval,expectedApproval);
  assert.equal(report.reportSha256,hash(Object.fromEntries(Object.entries(report).filter(([key])=>key!=='reportSha256'))));
  assert.equal(report.modelRuns.length,4);
  assert.ok(report.modelRuns.every(row=>row.accepted && row.mutationRejected));
  for(const row of report.robotRuns) {
    assert.notEqual(row.planId,plan.id);assert.notEqual(row.receiptId,plan.receipt.receiptId);
    assert.equal(row.approval,expectedApproval);assert.equal(row.onTimeShifts,128);assert.equal(row.status,'ready');
  }
  assert.notEqual(report.robotRuns[0].planId,report.robotRuns[1].planId);
  assert.notEqual(report.robotRuns[0].receiptId,report.robotRuns[1].receiptId);
  assert.equal(hash(plan),before,'comparison never changes the active plan');
});

test('a shared authored 1.37 m opening changes outcomes across declared robot bodies without transferring review',()=>{
  const plan=runGrace();
  const report=runContinuityTrial(plan,{scenario:'tight-passage'});
  assert.equal(report.passageWidthM,1.37);
  assert.equal(report.robotRuns[0].brand,'Keenon');assert.equal(report.robotRuns[0].onTimeShifts,128);
  assert.equal(report.robotRuns[1].brand,'Pudu');assert.equal(report.robotRuns[1].status,'hold');assert.equal(report.robotRuns[1].onTimeShifts,null);
  assert.equal(report.robotRuns[1].distanceM,null);assert.equal(report.robotRuns[1].shiftCostUsd,null);
  assert.ok(report.robotRuns.every(row=>row.approval===expectedApproval));
  assert.throws(()=>runContinuityTrial(plan,{scenario:'other'}),/Choose a hotel continuity scenario/);
});

test('a changed model cannot mutate source, goal, history, action or the original approval',()=>{
  const context=localQualificationContext();
  const proposal=proposalFor(context);
  assert.equal(context.requiredAction,'hold-and-review');assert.ok(context.history.outcomeSha256);
  assert.deepEqual(validateContinuation(context,proposal),proposal);
  assert.ok(blockedMutations(context,proposal));
  assert.throws(()=>validateContinuation(context,{...proposal,mission:{...proposal.mission,withoutHelp:false}}),/Grace held/);
  assert.throws(()=>validateContinuation(context,{...proposal,planId:'replay_'+'f'.repeat(64)}),/Grace held/);
  assert.throws(()=>validateContinuation(context,{...proposal,extra:'dispatch'}),/Grace held/);
  assert.throws(()=>adaptContinuation(context,{function:{name:'execute_robot',arguments:JSON.stringify(proposal)}},'tool-json'),/Unexpected advisor/);
  assert.throws(()=>adaptContinuation(context,JSON.stringify(proposal),'other'),/Unexpected advisor/);
  const rows=verifyRecordedModels(continuityModelEvidence);
  assert.deepEqual(rows.map(row=>row.model),['qwen3:4b','gemma3:1b']);
  assert.ok(rows.every(row=>row.execution==='recorded-local' && row.action==='hold-and-review' && row.contextSha256===context.contextSha256));
  const tampered=structuredClone(continuityModelEvidence);tampered.executions[1].response.approval='approved';
  assert.throws(()=>verifyRecordedModels(tampered),/Recorded model evidence disagrees/);
});

test('actual sample staff intervention, missing camera evidence and stop faults carry a hold into every brand',()=>{
  const plan=runGrace();
  const reviewed=runContinuityTrial(plan,{review:reviewFor(plan,{decision:'approved',outcome})});
  assert.equal(reviewed.reviewedDecision,'approved');assert.equal(reviewed.outcomeSha256,hash(outcome));
  assert.ok(reviewed.modelRuns.every(row=>row.action==='hold-and-review'));
  assert.ok(reviewed.robotRuns.every(row=>row.status==='hold' && row.onTimeShifts===null && row.approval===expectedApproval));
  const trackingFeedback={schema:'brainsnn.grace.tracking-feedback.v1',fromPlanId:plan.id,fromReceiptId:plan.receipt.receiptId,reportId:'multicam_'+'a'.repeat(64),
    source:'simulation',outcome:'hold',confirmedTraversals:0,elapsedSeconds:null,findings:['tracking-gap']};
  const trackingReport=runContinuityTrial(plan,{review:reviewFor(plan,{trackingFeedback})});
  assert.equal(trackingReport.trackingReference.reportId,trackingFeedback.reportId);
  assert.ok(trackingReport.robotRuns.every(row=>row.status==='hold' && row.onTimeShifts===null));
  const stop=runGrace({cart:'clear',fault:'stop'});
  const stopped=runContinuityTrial(stop);
  assert.equal(stopped.reviewedDecision,'held');assert.ok(stopped.robotRuns.every(row=>row.status==='hold' && row.distanceM===null));
});

test('prior evidence is carried but old approval, outcome mismatch or changed mission cannot be reused',()=>{
  const original=runGrace();const plan=runGrace({cart:'clear'});
  const basedOn={planId:original.id,receiptId:original.receipt.receiptId,reportedSource:'sample',outcomeSha256:hash(outcome)};
  const review=reviewFor(plan,{basedOn});
  const report=runContinuityTrial(plan,{review});
  assert.deepEqual(report.basedOn,basedOn);assert.equal(report.reviewedDecision,'pending');assert.equal(report.outcomeSha256,null);
  assert.ok(report.robotRuns.every(row=>row.approval===expectedApproval));
  assert.throws(()=>continuityContext(plan,reviewFor(original)),/does not belong/);
  assert.throws(()=>continuityContext(plan,{...review,config:{...review.config,trips:30}}),/does not belong/);
  assert.throws(()=>continuityContext(plan,{...review,outcome}),/Only a reviewed sample outcome/);
  assert.throws(()=>continuityContext(plan,{...review,basedOn:{...basedOn,planId:plan.id}}),/Invalid earlier/);
});

test('custom goals and conservative operating limits are carried to both prototype brand plans',()=>{
  const plan=runGrace({trips:30,targetMinutes:60,budget:15,speed:.4,margin:.2,withoutHelp:false});
  const report=runContinuityTrial(plan);
  assert.deepEqual(report.mission,{trips:30,targetMinutes:60,budget:15,withoutHelp:false});
  assert.ok(report.robotRuns.every(row=>row.speedMps===.4 && row.marginM===.2));
  assert.ok(report.modelRuns.every(row=>row.contextSha256===report.contextSha256));
});


test('two real model-family responses replay the actual camera dropout review and preserve its original report ID',()=>{
  const original=runGrace();
  const trackingFeedback=trackingFeedbackFromReport(original,runHotelMulticamTrial(original,{scenario:'dropout'}));
  const held=runGrace({...original.config,cart:'unknown'});
  const review=reviewFor(held,{trackingFeedback});
  const current=localQualificationContext('camera-dropout');
  assert.equal(current.history.trackingReference.reportId,trackingFeedback.reportId);
  assert.equal(current.requiredAction,'hold-and-review');
  const report=runContinuityTrial(held,{review,recorded:continuityModelEvidence,recordedCamera:cameraEvidence});
  assert.equal(report.modelQualification,'camera-dropout');
  assert.equal(report.contextSha256,current.contextSha256);
  assert.equal(report.trackingReference.reportId,trackingFeedback.reportId);
  assert.ok(report.modelRuns.every(row=>row.contextSha256===current.contextSha256 && row.accepted && row.mutationRejected && row.action==='hold-and-review'));
  assert.ok(report.robotRuns.every(row=>row.status==='hold' && row.approval===expectedApproval));
  assert.throws(()=>verifyRecordedModels(continuityModelEvidence,'camera-dropout'),/qualification scenario disagrees/);
});
