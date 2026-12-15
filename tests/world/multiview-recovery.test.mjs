import test from 'node:test';
import assert from 'node:assert/strict';
import {authoredRecovery, createRecoveryStream, recoverMultiview, verifyRecovery} from '../../brainsnn-r3f-app/public/world/multiview-recovery.mjs';
import {project} from '../../brainsnn-r3f-app/public/world/multiview-evidence.mjs';

const refs = ['cam-a','cam-b'];
const study = JSON.parse(JSON.stringify(await authoredRecovery()));
const run = (evidence, cameras = refs) => recoverMultiview(JSON.stringify(evidence),cameras);
const frameAtShift = () => ({...structuredClone(study),frames:[structuredClone(study.frames[4])]});
const observed = (point,id) => point.observations.find(o => o.cameraId === id);
const camera = (frame,id = 'cam-c') => frame.diagnostics.find(row => row.cameraId === id);
const near = (x,y,e=1e-7) => assert.ok(Math.abs(x-y)<e, x+' !~ '+y);

test('poses follow displacement and return, dropout changes neither source nor the trusted rig',async()=>{
  const original = JSON.stringify(study);
  const report = await run(study);
  const {frames,metrics,recovery} = report;
  assert.equal(report.schema,'brainsnn.multiview-recovery.v1');
  assert.equal(recovery.corrections,2);
  assert.equal(recovery.excludedCameraFrames,1);
  assert.equal(recovery.missingCameraFrames,1);
  assert.equal(recovery.framesWithHoldout,16);
  near(recovery.peakShiftM,.26);
  near(recovery.peakTurnDeg,3.275896,.00001);
  assert.equal(metrics.holdoutWithinGate,288);
  assert.equal(report.coverage.reconstructed,288);
  assert.equal(report.hardwareCommandsAllowed,false);
  assert.equal(report.physicalValidated,false);
  assert.equal(report.reviewRequired,true);
  assert.deepEqual(frames.map(f=>camera(f).state),[
    'stable','stable','stable','stable','recovered','stable','stable','excluded',
    'missing','stable','stable','stable','stable','recovered','stable','stable',
  ]);
  for (const [index,f] of frames.entries()) {
    const shifted = index>=4 && index<13;
    const expected = shifted ? [-2.76,2.06,-3.08] : study.cameras[2].centreM;
    expected.forEach((v,j)=>near(f.cameras[2].centreM[j],v));
    for (const i of [0,1,3]) assert.deepEqual(f.cameras[i],study.cameras[i]);
    assert.equal(camera(f,'cam-d').state,'witness');
    for (const p of f.points) {
      assert.deepEqual(p.fitCameraIds,[7,8].includes(index) ? refs : [...refs,'cam-c']);
      assert.equal(p.holdout[0].cameraId,'cam-d');
    }
  }
  for (const f of [frames[4],frames[13]]) {
    assert.ok(camera(f).beforePx>40);
    near(camera(f).afterPx,0);
    assert.equal(camera(f).fitCount,12);
    assert.equal(camera(f).checkCount,6);
    assert.ok(camera(f).checkIds.every(id=>!camera(f).fitIds.includes(id)));
  }
  assert.equal(JSON.stringify(study),original);
  assert.deepEqual(await verifyRecovery(original,report),report);
  await assert.rejects(verifyRecovery(original+' ',report),/reproduce/);
  report.frames[4].cameras[2].centreM[0]-=.01;
  await assert.rejects(verifyRecovery(original,report),/reproduce/);
});

test('live push uses only current and prior observations, snapshots inputs and reproduces batch results',async()=>{
  const {frames,...header} = structuredClone(study);
  const stream = createRecoveryStream(header,refs);
  header.cameras[2].sourceSha256 = '0'.repeat(64);
  for (const [i,frame] of frames.entries()) {
    const outcome = stream.push(frame);
    if(i===4)assert.equal(camera(outcome).state,'recovered');
    frame.points.length = 0;
    outcome.cameras[2].centreM[2] = 100;
    outcome.points.length = 0;
  }
  const {sourceText,report} = await stream.finish();
  assert.deepEqual(JSON.parse(sourceText),study);
  assert.deepEqual(report,await run(study));
  assert.throws(()=>stream.push(study.frames[0]),/closed/);
  await assert.rejects(stream.finish(),/closed/);
});

test('interrupted or invalid streams never yield partial accepted reports',async()=>{
  const {frames,...header} = study;
  const s = createRecoveryStream(header,refs);
  s.push(frames[0]);
  assert.throws(()=>s.push(frames[0]),/increase/);
  await assert.rejects(s.finish(),/closed/);
  const t = createRecoveryStream(header,refs);
  t.push(frames[1]);
  t.close();
  assert.throws(()=>t.push(frames[2]),/closed/);
  await assert.rejects(t.finish(),/closed/);
  const empty = createRecoveryStream(header,refs);
  await assert.rejects(empty.finish(),/at least one/);
  assert.throws(()=>createRecoveryStream(study,refs),/Unexpected/);
});

test('moderate pixel noise and one large training outlier do not drag the camera or pass the bad click through',async()=>{
  const x=structuredClone(study);
  let k=1;
  for(const f of x.frames)for(const p of f.points)for(const o of p.observations){
    o.pixel=o.pixel.map(v=>v+.5*Math.sin(k++*12345));
  }
  observed(x.frames[4].points[1],'cam-c').pixel[0]+=64;
  const r=await run(x);
  near(r.recovery.peakShiftM,.26,.01);
  assert.equal(r.recovery.corrections,2);
  assert.ok(camera(r.frames[4]).afterPx<1);
  assert.ok(r.metrics.medianHoldoutReprojectionPx<1);
  assert.deepEqual(r.frames[4].points[1].rejectedCameraIds,['cam-c']);
});

test('a held-out camera disagreement is reported and cannot influence recovery or fusion',async()=>{
  const x=frameAtShift();
  const a=await run(x);
  for(const p of x.frames[0].points)observed(p,'cam-d').pixel[0]+=51;
  const b=await run(x);
  assert.equal(b.metrics.holdoutWithinGate,0);
  assert.equal(b.metrics.holdoutViewCount,18);
  assert.deepEqual(a.frames[0].cameras,b.frames[0].cameras);
  assert.deepEqual(a.frames[0].diagnostics,b.frames[0].diagnostics);
  assert.deepEqual(a.frames[0].points.map(p=>p.pointM),b.frames[0].points.map(p=>p.pointM));
  for(const p of x.frames[0].points)p.observations.pop();
  const c=await run(x);
  assert.equal(c.recovery.corrections,1);
  assert.equal(c.metrics.holdoutViewCount,0);
  assert.equal(c.metrics.medianHoldoutReprojectionPx,null);
  assert.equal(c.recovery.framesWithHoldout,0);
});

test('contradictory reserved landmarks veto calibration despite a perfect pose fit on the training set',async()=>{
  const x=frameAtShift();
  const baseline=await run(x);
  const reserved=camera(baseline.frames[0]).checkIds;
  for(const p of x.frames[0].points)if(reserved.includes(p.id))observed(p,'cam-c').pixel[0]+=50;
  const r=await run(x);
  assert.equal(camera(r.frames[0]).state,'excluded');
  assert.match(camera(r.frames[0]).reason,/reserved/);
  assert.deepEqual(r.frames[0].cameras,study.cameras);
  assert.ok(r.frames[0].points.every(p=>!p.fitCameraIds.includes('cam-c')));
});

test('a missing reference, floor-only support or rank deficient geometry cannot silently re-anchor a rig',async()=>{
  const x=frameAtShift();
  for(const p of x.frames[0].points)p.observations.shift();
  const a=await run(x);
  assert.equal(a.recovery.corrections,0);
  assert.equal(a.coverage.unknown,18);
  assert.equal(camera(a.frames[0]).state,'excluded');
  const y=frameAtShift();
  for(const p of y.frames[0].points)p.floorY=0;
  const b=await run(y);
  assert.equal(camera(b.frames[0]).fitCount,0);
  const z=frameAtShift();
  for(const p of z.frames[0].points)p.observations=z.frames[0].points[0].observations;
  const c=await run(z);
  assert.equal(camera(c.frames[0]).state,'excluded');
  assert.match(camera(c.frames[0]).reason,/underconstrained/);
});

test('solved displacement beyond the original pose bounds is excluded instead of accepted by accumulation',async()=>{
  const x=frameAtShift();
  const base=await run(x);
  const moved={...x.cameras[2],centreM:[-1.85,2,-3]};
  x.frames[0].points.forEach((p,i)=>{
    const projected=project(moved,base.frames[0].points[i].pointM);
    assert.ok(projected.inFrame);
    observed(p,'cam-c').pixel=projected.pixel;
  });
  const r=await run(x);
  assert.equal(r.recovery.corrections,0);
  assert.match(camera(r.frames[0]).reason,/bounds/);
  assert.deepEqual(r.frames[0].cameras,study.cameras);
});

test('roles, authorization, clock consistency and source bindings are enforced before calibration',async()=>{
  for(const invalid of [[],['cam-a'],['cam-a','cam-a'],['cam-a','cam-x'],['cam-b','cam-d'],[...refs,'cam-c']]){
    await assert.rejects(run(study,invalid),/different fixed|held out|monitored/);
  }
  for(const [modify,expected] of [
    [x=>{x.scope='consented-pose-study';},/Consent/],
    [x=>{x.authorization.localOnly=false;},/Authorized/],
    [x=>{x.cameras[1].sourceSha256=x.cameras[0].sourceSha256;},/distinct/],
    [x=>{x.frames[0].points[0].observations[2].role='holdout';},/disjoint/],
    [x=>{x.frames[0].points[1].observations[0].frameSha256='e'.repeat(64);},/one source/],
    [x=>{x.frames[0].points[1].observations[0].videoTimeS+=.001;},/one source/],
    [x=>{x.frames[0].points[0].observations[1].videoTimeS+=.2;},/Unsynchronized/],
    [x=>{x.cameras[2].lens='unknown';},/pinhole/],
  ]) {
    const x=frameAtShift();modify(x);
    await assert.rejects(run(x),expected);
  }
  await assert.rejects(recoverMultiview(' '.repeat(8*1024*1024+1),refs),/8 MiB/);
});

test('an additional failing fit camera cannot be used to calibrate the monitored peer',async()=>{
  const x=frameAtShift();
  const expected=await run(x);
  x.cameras.push({...x.cameras[2],id:'cam-e',sourceSha256:'0'.repeat(64)});
  for(const p of x.frames[0].points)p.observations.push({...observed(p,'cam-c'),cameraId:'cam-e',
    frameSha256:'1'.repeat(64),pixel:[100,120]});
  const result=await run(x);
  assert.equal(camera(result.frames[0],'cam-e').state,'excluded');
  assert.deepEqual(camera(result.frames[0]),camera(expected.frames[0]));
  assert.deepEqual(result.frames[0].points,expected.frames[0].points);
});

test('initializes an unknown fit camera from non-coplanar controls, never from a guessed pose',async()=>{
  const x=structuredClone(study);
  x.cameras[2].centreM=x.cameras[2].cameraToWorldRotation=null;
  // Start with a dropout and a partial view, then capture a full frame.
  for(const p of x.frames[0].points)p.observations.splice(2,1);
  x.frames[1].points.length=5;
  const report=await run(x);
  assert.equal(report.recovery.initializations,1);
  assert.equal(report.recovery.corrections,2);
  for(const f of report.frames.slice(0,2)){
    assert.equal(f.cameras[2].centreM,null);
    assert.equal(f.cameras[2].cameraToWorldRotation,null);
    assert.ok(f.points.every(p=>!p.fitCameraIds.includes('cam-c')));
  }
  const initial=report.frames[2];
  assert.equal(camera(initial).initial,true);
  assert.equal(camera(initial).beforePx,null);
  assert.ok(camera(initial).afterPx<1e-6);
  study.cameras[2].centreM.forEach((x,i)=>near(initial.cameras[2].centreM[i],x));
  study.cameras[2].cameraToWorldRotation.flat().forEach((x,i)=>near(initial.cameras[2].cameraToWorldRotation.flat()[i],x));
  assert.equal(camera(report.frames[4]).initial,false);
  near(report.recovery.peakShiftM,.26);
  assert.deepEqual(await verifyRecovery(JSON.stringify(x),report),report);
  const {reconstruct,cameraModel}=await import('../../brainsnn-r3f-app/public/world/multiview-evidence.mjs');
  await assert.rejects(reconstruct(JSON.stringify(x)),/rotation/);
  assert.throws(()=>cameraModel(x.cameras[2]),/rotation/);
  await assert.rejects(run(x,['cam-a','cam-c']),/fixed/);
  const noWitness=frameAtShift();
  noWitness.cameras[3].centreM=noWitness.cameras[3].cameraToWorldRotation=null;
  await assert.rejects(run(noWitness),/independent initial pose/);
  x.cameras[2].centreM=[0,0,0];
  await assert.rejects(run(x),/rotation/);
});

test('flat targets cannot initialize an unconstrained camera and bad reserved pixels block a first pose',async()=>{
  const x=frameAtShift();
  for(const [i,p] of x.frames[0].points.entries()){
    const plane=[(i%6)*.15,.2+Math.floor(i/6)*.3,0];
    for(const obs of p.observations)obs.pixel=project(x.cameras.find(c=>c.id===obs.cameraId),plane).pixel;
  }
  x.cameras[2].centreM=x.cameras[2].cameraToWorldRotation=null;
  const a=await run(x);
  assert.equal(a.recovery.initializations,0);
  assert.equal(camera(a.frames[0]).state,'excluded');
  assert.equal(a.frames[0].cameras[2].centreM,null);
  const y=frameAtShift();
  y.cameras[2].centreM=y.cameras[2].cameraToWorldRotation=null;
  y.frames[0].points.forEach((p,i)=>{if(i%3===2)observed(p,'cam-c').pixel[0]+=26;});
  const b=await run(y);
  assert.equal(b.recovery.initializations,0);
  assert.match(camera(b.frames[0]).reason,/reserved/);
  assert.ok(b.frames[0].points.every(p=>!p.fitCameraIds.includes('cam-c')));
});

test('a newer master sample cannot reuse or rewind camera time across a dropout', async()=>{
  const {frames,...header}=study;
  const first=frames[1];
  for(const step of [0,-.001]){
    const missing=structuredClone(first), resumed=structuredClone(first);
    missing.timeS+=.002;
    resumed.timeS+=.004;
    for(const p of missing.points){
      p.observations=p.observations.filter(o=>o.cameraId!=='cam-c');
      for(const o of p.observations)o.videoTimeS+=.002;
    }
    for(const p of resumed.points)for(const o of p.observations){
      o.videoTimeS+=o.cameraId==='cam-c'?step:.004;
    }
    await assert.rejects(run({...header,frames:[first,missing,resumed]}),/Camera timestamps must increase/);
    const stream=createRecoveryStream(header,refs);
    stream.push(first);
    assert.equal(camera(stream.push(missing)).state,'missing');
    assert.throws(()=>stream.push(resumed),/Camera timestamps must increase/);
    await assert.rejects(stream.finish(),/closed/);
  }
});

test('copying a reference image into another view never supplies independent evidence', async()=>{
  const {frames,...header}=study;
  for(const cameraId of ['cam-c','cam-d']){
    for(const index of [0,1]){
      const copied=structuredClone(frames[index]);
      for(const p of copied.points){
        observed(p,cameraId).frameSha256=observed(frames[0].points[0],'cam-a').frameSha256;
      }
      const samples=[...frames.slice(0,index),copied];
      await assert.rejects(run({...header,frames:samples}),/different cameras/);
      const stream=createRecoveryStream(header,refs);
      if(index)stream.push(frames[0]);
      assert.throws(()=>stream.push(copied),/different cameras/);
      await assert.rejects(stream.finish(),/closed/);
    }
  }
});
