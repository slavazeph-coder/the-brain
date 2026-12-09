import test from 'node:test';
import assert from 'node:assert/strict';
import {authoredMultiview} from '../../brainsnn-r3f-app/public/world/multiview-example.mjs';
import {cameraModel,project,pixelRay,floorPoint,reconstruct,verifyReport,silhouetteIoU,fuseSurfaceColor} from '../../brainsnn-r3f-app/public/world/multiview-evidence.mjs';
import {authoredSyncRequest,gccPhat,synchronize} from '../../brainsnn-r3f-app/public/world/multiview-sync.mjs';
const near=(a,b,eps=1e-7)=>assert.ok(Math.abs(a-b)<eps, a+' != '+b);
test('four calibrated views reconstruct the authored metric target and hold out a camera',async()=>{
  const input=await authoredMultiview(),raw=JSON.stringify(input),report=await reconstruct(raw);
  assert.deepEqual(report.coverage,{cameraCount:4,frames:21,observations:84,points:21,reconstructed:21,unknown:0});
  assert.equal(report.metrics.holdoutWithinGate,21);
  assert.ok(report.metrics.medianFitReprojectionPx<1e-7);
  assert.ok(report.metrics.medianHoldoutReprojectionPx<1e-7);
  report.frames.forEach((f,i)=>{const truth=[-.8+i*.08,.6,-.25+.15*Math.sin(i/4)];f.points[0].pointM.forEach((v,k)=>near(v,truth[k]));assert.equal(f.points[0].fitCameraIds.length,3);});
  assert.equal(report.hardwareCommandsAllowed,false);
  assert.equal(report.modelExecutionVerified,false);
  assert.deepEqual(await verifyReport(raw,report),report);
  await assert.rejects(verifyReport(raw,{...report,roomSha256:'0'.repeat(64)}),/does not reproduce/);
});
test('reject incorrect calibration, missing consent, mismatched clocks, and identity-tracking schema',async()=>{
  const a=await authoredMultiview();a.cameras[0].cameraToWorldRotation[0][0]=0;
  await assert.rejects(reconstruct(JSON.stringify(a)),/orthonormal/);
  const b=await authoredMultiview();b.scope='consented-pose-study';
  await assert.rejects(reconstruct(JSON.stringify(b)),/Consent/);
  b.authorization.consentedParticipants=true;b.authorization.identityTracking=true;
  await assert.rejects(reconstruct(JSON.stringify(b)),/non-identity/);
  const c=await authoredMultiview();c.frames[0].points[0].observations[0].videoTimeS+=.1;
  await assert.rejects(reconstruct(JSON.stringify(c)),/Unsynchronized/);
});
test('reject an outlier, retain held-out disagreement and do not invent missing positions',async()=>{
  const a=await authoredMultiview();
  a.frames[0].points[0].observations[0].pixel[0]+=80;
  a.frames[0].points[0].observations[3].pixel[0]+=30;
  a.frames[1].points[0].observations=a.frames[1].points[0].observations.slice(0,1);
  const r=await reconstruct(JSON.stringify(a));
  assert.deepEqual(r.frames[0].points[0].rejectedCameraIds,['cam-a']);
  assert.equal(r.frames[0].points[0].holdout[0].withinGate,false);
  assert.equal(r.frames[1].points[0].pointM,null);
  assert.equal(r.coverage.unknown,1);
});
test('floor intersection, speed gate, and consented topology preserve explicit unknowns',async()=>{
  const a=await authoredMultiview(),c=cameraModel(a.cameras[0]),p=[.4,0,-.2],pixel=project(c,p).pixel;
  const ray=pixelRay(c,pixel);near(Math.hypot(...ray.direction),1);
  floorPoint(c,pixel,0).forEach((v,i)=>near(v,p[i]));
  a.maxSpeedMps=.01;
  const r=await reconstruct(JSON.stringify(a));
  assert.ok(r.frames.some(f=>f.points.some(p=>p.reason?.includes('Speed continuity'))));
  const b=await authoredMultiview();b.scope='consented-pose-study';b.authorization.consentedParticipants=true;
  b.skeleton={jointIds:['calibration-cart','unseen'],edges:[['calibration-cart','unseen']]};
  const pose=await reconstruct(JSON.stringify(b));
  assert.equal(pose.frames[0].points.find(p=>p.id==='unseen').pointM,null);
});
test('binary-mask IoU handles empty masks and exact frame binding',()=>{
  const frameSha256='a'.repeat(64),a={width:2,height:2,frameSha256,mask:[1,1,0,0]},b={...a,mask:[0,1,1,0]};
  near(silhouetteIoU(a,b).iou,1/3);assert.equal(silhouetteIoU({...a,mask:[0,0,0,0]},{...b,mask:[0,0,0,0]}).iou,null);
  assert.throws(()=>silhouetteIoU(a,{...b,frameSha256:'b'.repeat(64)}),/same frame/);
});
test('surface color uses only facing, registered and depth-consistent observations',async()=>{
  const a=await authoredMultiview(),point=[0,0,0],normal=[0,1,0],c=a.cameras[0],p=project(c,point);
  const sample={camera:c,frameSha256:'a'.repeat(64),pixel:p.pixel,rgb:[24,64,128],depthM:p.depthM};
  const good=fuseSurfaceColor(point,normal,[sample]);assert.equal(good.accepted.length,1);good.rgb.forEach((v,i)=>near(v,sample.rgb[i]));
  const blocked=fuseSurfaceColor(point,normal,[{...sample,depthM:p.depthM-1}]);assert.equal(blocked.rgb,null);
});
test('GCC-PHAT resolves known delayed pulses and removes acoustic travel offset',async()=>{
  const raw=authoredSyncRequest(),x=JSON.parse(raw),event=x.events[0];
  const q=gccPhat(event.reference,event.sensor,x.sampleRate,x.maxLagS);near(q.lagS,.006,.00025);
  const r=await synchronize(raw);near(r.suggestedVideoOffsetS,.025,.0003);assert.equal(r.consistentWithin10Ms,true);
  assert.equal(r.physicalValidated,false);
  assert.throws(()=>gccPhat(Array(1024).fill(0),Array(1024).fill(0),8000,.05),/Silent/);
  x.events[1].referenceStartS=0;await assert.rejects(synchronize(JSON.stringify(x)),/non-overlapping/);
});
