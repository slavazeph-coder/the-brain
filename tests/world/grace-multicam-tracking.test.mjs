import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { warehouseValidation } from '../../brainsnn-r3f-app/public/connect/replay/multicam-benchmark-summary.mjs';
import {fitFloorCalibration,projectFloorContact,trackMulticam,scoreMulticam} from '../../brainsnn-r3f-app/public/connect/replay/multicam-tracking.mjs';
import {runHotelMulticamTrial,verifyHotelMulticamReport} from '../../brainsnn-r3f-app/public/connect/replay/multicam-trial.mjs';
import {runGrace} from '../../brainsnn-r3f-app/public/connect/replay/grace.mjs';

const close=(a,b)=>assert.ok(Math.abs(a-b)<1e-7, `${a} ≠ ${b}`);
const control=(u,v)=>({uv:[u,v],floor:{x:2+u/50+v/100,z:1+v/25}});
const controls=[[0,0],[300,0],[0,300],[300,300]].map(args=>control(...args));
const heldOut=[[100,150],[250,200]].map(args=>control(...args));

test('Independent controls measure floor calibration residual and reject degenerate fits',()=>{
  const c=fitFloorCalibration(controls,heldOut);const point=projectFloorContact(c,[150,100]);
  close(point.x,6);close(point.z,5);close(c.rmseM,0);close(c.maxErrorM,0);
  assert.throws(()=>fitFloorCalibration([control(0,0),control(1,1),control(2,2),control(3,3)],heldOut),/Degenerate/);
  const f={type:'equidistant',fx:100,fy:100,cx:50,cy:50,radiusLimitPx:100,center:[0,0,2],rotation:[[1,0,0],[0,-1,0],[0,0,-1]]};
  const hit=projectFloorContact(f,[50+Math.PI/4*100,50]);close(hit.x,2);close(hit.z,0);
  assert.equal(projectFloorContact(f,[200,50]),null);
});

const camera=id=>({id,clockOffsetMs:id==='east'?40:-20,calibration:{type:'homography',center:[0,0],scale:1,h:[1,0,0,0,1,0,0,0]}});
const contact=(x,z=1,appearance)=>({kind:'robot',uv:[x,z],confidence:.9,...(appearance?{appearance}:{})});
const frame=(cam,t,points,late=0)=>({camera:cam.id,timestampMs:t+cam.clockOffsetMs,arrivedAtMs:t+late,detections:points});

test('Matching clock offsets, one observation per camera and no future backfill',()=>{
  const west=camera('west'),east=camera('east');
  const frames=[frame(west,0,[contact(1)]),frame(east,0,[contact(1.05)]),frame(west,1000,[contact(2)]),frame(east,1000,[contact(2.02)],90),frame(east,2000,[contact(3)])];
  const report=trackMulticam({cameras:[west,east],frames,tickCount:3,periodMs:1000,windowMs:80});
  assert.equal(report.synchronization.acceptedFrames,4);assert.equal(report.synchronization.droppedFrames,1);assert.equal(report.synchronization.missingCameraFrames,2);
  const [p,q,r]=report.ticks.map(t=>t.samples[0]);assert.equal(p.id,q.id);assert.equal(q.id,r.id);
  assert.deepEqual(p.cameras,['east','west']);assert.deepEqual(q.cameras,['west']);assert.deepEqual(r.cameras,['east']);
  assert.equal(report.crossCameraHandoffs,1);
  // Remove the only on-time observation: later frames cannot fill the hole.
  const gap=trackMulticam({cameras:[west,east],frames:frames.filter(f=>f!==frames[2]),tickCount:3,periodMs:1000,windowMs:80});
  assert.equal(gap.ticks[1].samples.length,0);
});

test('Ambiguous cross-view candidates do not merge identities or invent contacts',()=>{
  const west=camera('west'),east=camera('east');
  const frames=[frame(west,0,[contact(1)]),frame(east,0,[contact(1)]),frame(west,1000,[contact(2)]),frame(east,1000,[contact(1.96),contact(2.04)])];
  const r=trackMulticam({cameras:[west,east],frames,tickCount:2,periodMs:1000,windowMs:80,fusionGateM:.65,ambiguityM:.08});
  assert.ok(r.ticks[1].ambiguous>0);assert.equal(r.ticks[1].samples.length,0);
});

test('Declared contact tolerance widens the metric fusion gate and weights the more stable view',()=>{
  const west=camera('west'),east=camera('east');
  west.calibration.h=[.01,0,0,0,.01,0,0,0];
  east.calibration.h=[.1,0,0,0,.1,0,0,0];
  const frames=[frame(west,0,[contact(100,100)]),frame(east,0,[contact(18,10)])];
  const input={cameras:[west,east],frames,tickCount:2,periodMs:1000,windowMs:80};
  assert.equal(trackMulticam(input).ticks[0].samples.length,2);
  const revised=trackMulticam({...input,projectionTolerancePx:4});
  assert.equal(revised.ticks[0].samples.length,1);
  const sample=revised.ticks[0].samples[0];
  assert.deepEqual(sample.cameras,['east','west']);
  assert.ok(sample.x>1&&sample.x<1.1);
  assert.equal(revised.ticks[1].samples.length,0);
  assert.throws(()=>trackMulticam({...input,projectionTolerancePx:21}),/Invalid bounded/);
  const far=[frames[0],frame(east,0,[contact(24,10)])];
  assert.equal(trackMulticam({...input,frames:far,projectionTolerancePx:20}).ticks[0].samples.length,2);
  const ambiguous=[frames[0],frame(east,0,[contact(9.6,10),contact(10.4,10)])];
  const held=trackMulticam({...input,frames:ambiguous,projectionTolerancePx:4});
  assert.ok(held.ticks[0].ambiguous>0);
  assert.equal(held.ticks[0].samples.length,0);
});

test('IDF1 uses global identity assignment and matches distinct positions, including after gaps',()=>{
  const ref=(t)=>({tMs:t,samples:[{id:'a',kind:'robot',x:1,z:1},{id:'b',kind:'robot',x:2,z:1}]});
  const pred=(t,reverse=false)=>({tMs:t,samples:[{id:reverse?'v':'u',kind:'robot',x:1,z:1},{id:reverse?'u':'v',kind:'robot',x:2,z:1}]});
  const score=scoreMulticam([pred(0),pred(1000),pred(2000,true)],[ref(0),ref(1000),ref(2000)]);
  close(score.idf1,2/3);assert.equal(score.idTruePositiveSamples,4);assert.equal(score.idSwitches,2);assert.equal(score.matchedSamples,6);
  const gap=scoreMulticam([pred(0),{tMs:1000,samples:[]},pred(2000,true)],[ref(0),ref(1000),ref(2000)]);
  assert.equal(gap.idSwitches,2);assert.equal(gap.missedSamples,2);assert.equal(gap.idTruePositiveSamples,2);
  // Cardinality first: selecting a single close pair would incorrectly miss
  // two feasible same-class observations. The gate must match both.
  const a={tMs:0,samples:[{id:'a',kind:'robot',x:0,z:0},{id:'b',kind:'robot',x:1,z:0}]};
  const b={tMs:0,samples:[{id:'u',kind:'robot',x:.01,z:0},{id:'v',kind:'robot',x:-.9,z:0}]};
  assert.equal(scoreMulticam([b],[a],{gateM:1}).matchedSamples,2);
});

test('Hotel camera handoff retains single traversal and dropout cannot reacquire an unverified asset',()=>{
  const p=runGrace(),good=runHotelMulticamTrial(p),bad=runHotelMulticamTrial(p,{scenario:'dropout'});
  assert.equal(good.reportId,'multicam_7e707c2038dd40695a0370c9cbaffffe91c7bedc038e84154e6354b6aa4afb4f');
  assert.equal(bad.reportId,'multicam_b62394aec7a31231b3c8f26e72c9cdf6fb7ef434a2320c5e468fa76f26f66e3f');
  assert.equal(good.outcome.status,'complete');assert.equal(good.metrics.idf1,1);assert.equal(good.metrics.idSwitches,0);
  assert.equal(good.cameraCount,3);assert.equal(good.continuity.missingTicks,0);assert.ok(good.continuity.crossCameraHandoffs>=2);
  assert.equal(good.outcome.delivery.confirmedTraversals,1);assert.equal(good.trackEvidence.length,61);assert.equal(good.synchronization.acceptedFrames,183);
  assert.equal(bad.outcome.status,'hold');assert.ok(bad.outcome.findings.includes('tracking-gap'));assert.ok(bad.outcome.findings.includes('clock-mismatch'));
  assert.equal(bad.outcome.delivery.confirmedTraversals,0);assert.equal(bad.outcome.delivery.elapsedSeconds,null);assert.ok(bad.continuity.missingTicks>0);
  assert.equal(bad.synchronization.acceptedFrames+bad.synchronization.missingCameraFrames,183);
  for(const r of [good,bad]){
    assert.equal(r.planId,p.id);assert.equal(r.receiptId,p.receipt.receiptId);assert.deepEqual(r.config,p.config);
    assert.equal(r.principal,'Grace');assert.equal(r.source,'simulation');assert.equal(r.hardwareCommands,false);assert.equal(r.physicalValidated,false);
    assert.equal(verifyHotelMulticamReport(r,p),true);assert.equal(verifyHotelMulticamReport({...r,receiptId:'tampered'},p),false);
    assert.ok(JSON.stringify(r).length<100000);
  }
  assert.equal(verifyHotelMulticamReport(good,runGrace({speed:.4})),false);
});


test('Published benchmark summary reflects the measured external hold and separate overlap',()=>{
  const receipt=JSON.parse(readFileSync(new URL('../../docs/evidence/multicam-warehouse-validation-2026-12-22.json',import.meta.url),'utf8'));
  const final=receipt.runs.geometryOnlyFinal, separate=receipt.runs.separateOverlap;
  assert.equal(warehouseValidation.overallIdf1,final.metrics.all.idf1);
  assert.equal(warehouseValidation.idSwitches,final.metrics.all.idSwitches);
  assert.equal(warehouseValidation.positionRmseM,final.metrics.all.positionRmseM);
  assert.equal(warehouseValidation.otherPairIdf1,separate.metrics.all.idf1);
  assert.equal(warehouseValidation.archiveSha256,final.attribution.observationsSha256);
  assert.equal(warehouseValidation.referenceSha256,final.attribution.referenceSha256);
  assert.ok(warehouseValidation.overallIdf1<warehouseValidation.minimumIdf1);
  assert.equal(warehouseValidation.status,'hold');
});
