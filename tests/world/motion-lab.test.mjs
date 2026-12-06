import test from 'node:test';
import assert from 'node:assert/strict';
import {makeMotionReceipt,planMotionLab,segmentDistance,sha256Text,verifyMotionReceipt,motionSkillIndex} from '../../brainsnn-r3f-app/public/world/motion-lab-core.mjs';
import {makeExample,campaignScenes} from '../../brainsnn-r3f-app/public/world/motion-lab-example.mjs';
import * as armApi from '../../brainsnn-r3f-app/public/world/robot-arm.mjs';
import * as worldApi from '../../brainsnn-r3f-app/public/world/core.mjs';
const plan=scene=>planMotionLab(scene,armApi,worldApi);
const point=(x,y,z=0)=>({x,y,z});
test('segment distance includes crossing, parallel, degenerate and separated segments',()=>{
  assert.equal(segmentDistance(point(0,0),point(2,0),point(1,-1),point(1,1)),0);
  assert.equal(segmentDistance(point(0,0),point(2,0),point(1,1),point(3,1)),1);
  assert.equal(segmentDistance(point(0,0),point(0,0),point(2,0),point(3,0)),2);
  assert.equal(segmentDistance(point(0,0),point(2,0),point(3,0),point(4,0)),1);
});
test('reviewed synthetic crossing arms require timing changes and retain both parked poses',()=>{
  const r=plan(makeExample());assert.equal(r.baseline.geometryClear,false);assert.ok(r.schedule);assert.equal(r.schedule.clear,true);assert.ok(r.schedule.lowerBoundM>0);assert.ok(r.schedule.makespanS>r.baseline.makespanS);assert.ok(r.schedule.delaysTicks.some(x=>x>0));assert.equal(r.physicsExecuted,false);assert.equal(r.physicalValidated,false);assert.equal(r.hardwareCommandsEnabled,false);assert.deepEqual(plan(makeExample()),r);
});
test('independent dense replay checks accepted joint paths at intermediate times',()=>{
  const r=plan(makeExample());assert.ok(r.schedule);
  for(let t=0;t<=r.schedule.makespanS+.0001;t+=.01){
    const poses=r.arms.map(a=>{const tick=Math.max(0,Math.min(a.jointsByTick.length-1,t/r.tickS-a.delayTicks)),k=Math.floor(tick),f=tick-k,q=a.jointsByTick[k].map((v,j)=>v+(a.jointsByTick[Math.min(k+1,a.jointsByTick.length-1)][j]-v)*f);return armApi.forwardArmKinematics(a.profile,q).segments;});
    for(const a of poses[0])for(const b of poses[1])assert.ok(segmentDistance(a.a,a.b,b.a,b.b)>a.radius+b.radius+r.clearanceM+r.arms[0].uncertaintyM+r.arms[1].uncertaintyM-1e-7,`at ${t}`);
  }
});
test('zero delay budget cannot repair a simultaneous conflict',()=>{const r=plan(makeExample({delayTicks:0}));assert.equal(r.status,'no-schedule-within-budget');assert.equal(r.schedule,null);});
test('already separated arms need no delay',()=>{const r=plan(makeExample({offsetM:.9}));assert.equal(r.baseline.geometryClear,true);assert.deepEqual(r.schedule.delaysTicks,[0,0]);});
test('a final-pose conflict cannot be repaired by hiding a completed arm',()=>{const s=makeExample();for(const a of s.arms)a.waypoints.pop();const r=plan(s);assert.equal(r.schedule,null);assert.equal(r.status,'no-schedule-within-budget');});
test('an occluded low-height cell is treated as an exclusion column',()=>{const s=makeExample();s.world.objects.push({id:'unknown-zone',name:'Unseen shelf',x:2.2,z:1.95,w:.2,d:.1,h:.01,kind:'unknown'});const r=plan(s);assert.equal(r.status,'static-path-rejected');assert.equal(r.schedule,null);assert.ok(r.staticFailures.length);});
test('unreviewed, generated, frame-mismatched, excessive and nonrectangular scenes fail closed',()=>{
  const cases=[s=>s.world.mapReviewed=false,s=>s.world.provenance='generated',s=>s.arms[0].profile.basePose.frameId='odom',s=>s.arms[0].profile.basePose.childFrameId='other',s=>s.arms[0].waypoints[1][0]=9,s=>s.clearanceM=NaN,s=>s.world.floor=[[0,0],[4.5,0],[2,4],[0,4]],s=>s.arms[1].id=s.arms[0].id,s=>s.world.objects=[{kind:'something-unknown'}]];
  for(const change of cases){const s=makeExample();change(s);assert.throws(()=>plan(s));}
});
test('review bundle binds exact source and report, never authorizes robot action',async()=>{const text=JSON.stringify(makeExample());const b=await makeMotionReceipt(text,armApi,worldApi);assert.equal(b.sourceText,text);assert.equal(b.sourceSha256,await sha256Text(text));assert.equal(b.reportSha256,await sha256Text(JSON.stringify(b.report)));assert.equal(b.graceHandoff.executionAuthorized,false);assert.equal(b.graceHandoff.requiresHumanReview,true);assert.equal(b.demonstration.eligibleForPhysicalSkillReuse,false);const changed=await makeMotionReceipt(text+' ',armApi,worldApi);assert.notEqual(changed.sourceSha256,b.sourceSha256);});
test('the campaign keeps rejected outcomes and is deterministic',()=>{const s=campaignScenes();assert.equal(s.length,12);const r=s.map(plan);assert.ok(r.some(x=>!x.baseline.geometryClear));assert.ok(r.some(x=>x.schedule));assert.ok(r.some(x=>!x.schedule));assert.ok(r.some(x=>x.baseline.geometryClear));assert.equal(r.length,12);console.log('Campaign summary:',JSON.stringify({simultaneous:r.filter(x=>x.baseline.geometryClear).length,scheduled:r.filter(x=>x.schedule).length,staticRejected:r.filter(x=>x.staticFailures.length).length}));});

test('skill reference index deduplicates, retains failure evidence and rejects tampered or execution-authorizing bundles',async()=>{
  const valid=await makeMotionReceipt(JSON.stringify(makeExample()),armApi,worldApi), rejected=await makeMotionReceipt(JSON.stringify(makeExample({delayTicks:0})),armApi,worldApi);
  const index=await motionSkillIndex([valid,valid,rejected],armApi,worldApi);assert.equal(index.entries.length,2);assert.equal(index.entries[0].eligibleForSimulationReview,true);assert.equal(index.entries[1].eligibleForSimulationReview,false);assert.ok(index.entries.every(x=>!x.eligibleForPhysicalReuse));
  assert.deepEqual(await verifyMotionReceipt(valid,armApi,worldApi),valid);
  const altered=structuredClone(valid);altered.graceHandoff.executionAuthorized=true;await assert.rejects(verifyMotionReceipt(altered,armApi,worldApi));
  const alteredReport=structuredClone(valid);alteredReport.report.physicalValidated=true;await assert.rejects(verifyMotionReceipt(alteredReport,armApi,worldApi));
});
