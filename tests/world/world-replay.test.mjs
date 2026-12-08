import test from 'node:test';
import assert from 'node:assert/strict';
import {authoredExample,importRoadwork,importRegistered,frameAt,atTime,auditScene,targetCamera,smoothCamera,frameTiming,enuToWorld} from '../../brainsnn-r3f-app/public/world/world-replay-core.mjs';
import {sceneHash,fitReferenceAlignment,auditClockPairs,authoredDiagnostics,variantFrom,viewSupport} from '../../brainsnn-r3f-app/public/world/world-replay-studies.mjs';
import {authoredEnvironment,parseEnvironment,environmentAt} from '../../brainsnn-r3f-app/public/world/world-environment.mjs';

test('source times, ENU mapping and no interpolation through missing observations',async()=>{
  const scene=await authoredExample(),before=structuredClone(scene);
  assert.deepEqual(enuToWorld([1,2,3]),[1,3,-2]);
  assert.equal(frameAt(scene,0).ego.basis,'source-sample');
  assert.equal(frameAt(scene,.1).ego.basis,'display-interpolation');
  assert.equal(frameAt(scene,7.5).objects.some(x=>x.id==='cart-1'),false);
  assert.deepEqual(frameAt(scene,7.5).unknownTrackIds,['cart-1']);
  assert.equal(frameAt(scene,7).objects.some(x=>x.id==='cart-1'),true);
  assert.equal(frameAt(scene,8).objects.some(x=>x.id==='cart-1'),true);
  const a={t:0,position:[0,0,0],heading:Math.PI-.1,size:[1,1,1],confidence:.9},b={...a,t:.2,heading:-Math.PI+.1};
  assert.ok(Math.abs(Math.abs(atTime([a,b],.1,.31).heading)-Math.PI)<1e-9);
  assert.equal(atTime([a,b],.1,.1),null);
  const report=auditScene(scene);assert.equal(report.egoSamples,91);assert.equal(report.trackCount,12);assert.equal(report.missingTrackIntervals,1);
  assert.equal(report.physicalValidated,false);assert.deepEqual(scene,before);
});
test('synthetic fixture matching released ROADWork4D fields, no real dataset qualification',async()=>{
  const files={
    'manifest.json':JSON.stringify({source_fps:5,n_frames:3,projection_origin:{lat:43,lon:-79},ego_vehicle:{length_m:4,height_m:1.5,width_m:2}}),
    'frames.json':JSON.stringify({frames:[0,1,2].map(i=>({frame_id:i,timestamp_s:i*.2,annotations:i===1?[]:[{instance_id:7,translation_enu:[2,i,1],yaw_enu:0,size_lwh:[1,2,3],confidence:.8}]}))}),
    'tracks.json':JSON.stringify({instances:{7:{category:'cone',kind:'static'}}}),
    'ego_trajectory.json':JSON.stringify({frames:[0,1,2,3,4].map(i=>({timestamp_s:i*.1,position_enu:[i,0,1.5],heading_rad:0}))}),
    'lanes.json':JSON.stringify({lanes:[{centerline_enu:[[0,0],[5,0]]}]}),
    'buildings.json':JSON.stringify({buildings:[{height_m:4,footprint_enu:[[0,2],[2,2],[2,3],[0,3]]}]})
  };
  const scene=await importRoadwork(files);assert.equal(scene.provenance,'roadwork4d-recovered');assert.deepEqual(scene.tracks[0].samples[0].size,[1,3,2]);
  assert.deepEqual(scene.tracks[0].samples[1].position,[2,1,-2]);assert.equal(scene.sources.length,6);
  assert.deepEqual(frameAt(scene,.2).unknownTrackIds,['roadwork:7']);
  await assert.rejects(importRoadwork({...files,'manifest.json':JSON.stringify({source_fps:5,n_frames:2})}),/census/);
  await assert.rejects(importRoadwork({...files,'osm.pkl':'not allowed'}),/JSON files only/);
  const raw=JSON.stringify({...scene,schema:'brainsnn.registered-replay-input.v1',metricScaleReviewed:true,units:'m'});
  assert.equal((await importRegistered(raw)).provenance,'registered-source');
  await assert.rejects(importRegistered(JSON.stringify({...scene,schema:'brainsnn.registered-replay-input.v1',units:'m'})));
});
test('hypothetical dynamic retiming is revision-bound and does not alter baseline',async()=>{
  const scene=await authoredExample(),before=structuredClone(scene),hash=await sceneHash(scene);
  const req={schema:'brainsnn.replay-variant.v1',sceneSha256:hash,trackId:'cart-1',offsetS:-1};
  const result=await variantFrom(scene,req);
  assert.equal(result.receipt.provenance,'counterfactual-retiming');assert.ok(result.receipt.omittedSamples>0);
  assert.equal(result.receipt.closedLoopExecuted,false);assert.equal(result.receipt.hardwareCommandsAllowed,false);
  assert.deepEqual(scene,before);assert.notEqual(result.receipt.variantSceneSha256,hash);
  await assert.rejects(variantFrom(scene,{...req,trackId:'cone-0'}),/dynamic/);
  await assert.rejects(variantFrom(scene,{...req,sceneSha256:'0'.repeat(64)}),/revision/);
});
test('presentation smoothing is bounded and separate from source',async()=>{
  const scene=await authoredExample(),frame=frameAt(scene,5),before=structuredClone(frame);
  const target=targetCamera(frame,'chase'),prior=targetCamera(frame,'overhead'),smooth=smoothCamera(prior,target,1/60);
  assert.notDeepEqual(smooth,prior);assert.notDeepEqual(smooth,target);
  assert.deepEqual(smoothCamera(prior,target,1),target);
  assert.deepEqual(frame,before);assert.equal(viewSupport(scene,frame,'chase').basis,'ego-position-distance-only; no view coverage, lens or visibility qualification');
  const timing=frameTiming([16,17,50]);assert.equal(timing.count,3);assert.equal(timing.over33Ms,1);assert.equal(timing.p95IntervalMs,50);assert.equal(frameTiming([16,1500]).over1000Ms,1);
});
test('alignment uses independent held-out points, sensor timing computes only an illustrative displacement',async()=>{
  const r=await authoredDiagnostics();assert.ok(r.alignment.holdout.after.rmsM<1e-8);assert.ok(r.alignment.holdout.before.rmsM>.1);
  assert.ok(Math.abs(r.clock.referenceMinusSensorMs-30)<1e-8);assert.ok(Math.abs(r.clock.offsetDistanceIllustrationM-.45)<1e-8);assert.equal(r.clock.physicalValidated,false);
  const pair=(id,x)=>({id,source:[x,0,0],reference:[x+1,0,0]});
  const req={schema:'brainsnn.reference-alignment.v1',sourceSha256:'a'.repeat(64),referenceSha256:'b'.repeat(64),fit:[pair('a',0),pair('b',1),pair('c',2)],holdout:[pair('d',3),pair('e',4)]};
  await assert.rejects(fitReferenceAlignment(req),/Degenerate/);
  await assert.rejects(fitReferenceAlignment({...req,holdout:[pair('d',0),pair('e',4)]}),/Repeated/);
  await assert.rejects(auditClockPairs({schema:'brainsnn.sensor-clock-audit.v1',sourceSha256:'a'.repeat(64),referenceSha256:'b'.repeat(64),speedMps:15,pairs:[{sensorS:2,referenceS:3},{sensorS:1,referenceS:2},{sensorS:3,referenceS:4}]}),/ordered/);
});
test('environmental context carries ensemble coverage, vector wind and rejects stale or mismatched input',async()=>{
  const registration='a'.repeat(64),grid=await authoredEnvironment(registration);
  const req={x:0,z:0,registrationSha256:registration,validAt:grid.validAt};
  const v=await environmentAt(grid,req);assert.equal(v.inside,true);assert.equal(v.values.temperatureC.mean,-1);
  assert.equal(v.values.windSpeedMps.knownCount,2);assert.equal(v.physicalValidated,false);
  const missing=await environmentAt(grid,{...req,x:100,z:100});assert.equal(missing.values.windSpeedMps.unknownCount,1);
  assert.equal(missing.values.windSpeedMps.p10,null);
  const outside=await environmentAt(grid,{...req,x:999,z:999});assert.equal(outside.inside,false);assert.equal(outside.values.temperatureC.mean,null);
  await assert.rejects(environmentAt(grid,{...req,registrationSha256:'b'.repeat(64)}),/registration/);
  await assert.rejects(environmentAt(grid,{...req,validAt:'2026-12-07T02:00:00Z'}),/time mismatch/);
  await assert.rejects(environmentAt({...grid,provider:'forged'},req),/digest mismatch/);
  assert.equal(await (await import('../../brainsnn-r3f-app/public/world/world-replay-core.mjs')).digest(grid.sourceText),grid.sourceSha256);
  const {sourceText,sourceSha256,gridSha256,limits,physicalValidated,hardwareCommandsAllowed,...raw}=grid;
  await assert.rejects(parseEnvironment(JSON.stringify({...raw,issuedAt:'2026-02-30T00:00:00Z'})),/calendar/);
});
