import test from 'node:test';
import assert from 'node:assert/strict';
import {evaluatePhoneSpan, evaluatePhoneEstimate, readPhoneSpan, PHONE_MAX_BYTES} from '../../brainsnn-r3f-app/public/world/phone-span.mjs';
import {PROPOSAL,proposeWorld} from '../../brainsnn-r3f-app/public/world/reconstruction-map.mjs';
import {reviewQuestions} from '../../brainsnn-r3f-app/public/world/review-questions.mjs';
import {planningGate} from '../../brainsnn-r3f-app/public/world/core.mjs';
import {K, room} from './fixtures/synthetic-room.mjs';

function capture(source = 'arkit-plane', length = .90, offset = .004) {
  const sample=(x,time)=>({point:[x,0,0],camera:[x+(time>2?.4:0),0,1],time,tracking:'normal',
    depthResidualM:source==='arkit-lidar'?.01:null});
  return {schema:'brainsnn.phone-span.v1',sessionId:'46d7750e-7461-4932-97e4-eeae3bf30645',
    source,units:'m',metricVerified:false,passes:[
      {a:sample(0,1),b:sample(length-offset,2)},
      {a:sample(0,3),b:sample(length+offset,4)},
    ]};
}
test('recomputes two lengths for phone planes and LiDAR without claiming metric verification', async () => {
  for(const source of ['arkit-plane','arkit-lidar','webxr-plane']) {
    const file=new File([JSON.stringify(capture(source))],'capture.json');
    const r=evaluatePhoneSpan(await readPhoneSpan(file));
    assert.ok(Math.abs(r.distanceM-.9)<1e-10);
    assert.ok(Math.abs(r.spreadM-.008)<1e-10);
    assert.deepEqual(r.lengthsM,[.896,.904]);
    assert.equal(r.metricVerified,false);
  }
});
test('rejects untrusted provenance, units, tracking, depth and malformed or oversized input', async () => {
  for (const mutation of [
    v=>v.distanceM=1, v=>v.metricVerified=true, v=>v.units='mm', v=>v.sessionId=null,
    v=>v.source='camera', v=>v.passes.pop(), v=>v.passes[0].a.point=[0,0],
    v=>v.passes[1].a.tracking='limited', v=>v.passes[0].b.time=3,
    v=>v.passes[1].a.point[0]=Infinity, v=>v.passes[1].b.time=92,
    v=>v.passes[1].a.camera=[0,0,0], v=>v.passes[1].a.camera=[0,0,3.5],
    v=>v.passes[1].a.depthResidualM=.001, v=>v.passes[1].b.sessionId='another-session'
  ]) {
    const raw=capture();mutation(raw);assert.throws(()=>evaluatePhoneSpan(raw));
  }
  for (const depth of [null,.031,-.01,'0.01',NaN]){
    const raw=capture('arkit-lidar'); raw.passes[1].b.depthResidualM=depth;
    assert.throws(()=>evaluatePhoneSpan(raw),/depth/);
  }
  await assert.rejects(readPhoneSpan(new File(['?'],'x')),/Unable to read/);
  await assert.rejects(readPhoneSpan({size:PHONE_MAX_BYTES+1}),/16 KiB/);
});
test('equal lengths alone cannot hide a shifted pair, swapped ends or a repeated viewpoint',()=>{
  const raw=capture('webxr-plane',1,0);
  for(const hit of Object.values(raw.passes[1]))hit.point[1]+=.04;
  assert.throws(()=>evaluatePhoneSpan(raw),/endpoints/);
  const swap=capture();
  [swap.passes[1].a.point,swap.passes[1].b.point]=[swap.passes[1].b.point,swap.passes[1].a.point];
  assert.throws(()=>evaluatePhoneSpan(swap),/endpoints/);
  for (const camera of [[.1,0,1],[0,0,1.5]]) {
    const raw=capture();raw.passes[1].a.camera=camera;
    assert.throws(()=>evaluatePhoneSpan(raw),/sideways/);
  }
});
test('rescan on disagreement even with stable hits and enforce range, floor and cap',()=>{
  assert.throws(()=>evaluatePhoneSpan(capture('arkit-plane',.9,.009)),/disagree/);
  const compare=(a,b)=>evaluatePhoneEstimate({source:'phone-readings',lengthsM:[a,b]});
  assert.equal(compare(.9,.91).source,'phone-readings');
  assert.equal(compare(2,2.019).metricVerified,false);
  for(const pair of [[.19,.19],[5.1,5.1],[.9,.911],[2,2.021],[4,4.026],[.9,NaN]])assert.throws(()=>compare(...pair));
  assert.throws(()=>evaluatePhoneEstimate({source:'phone-readings',metricVerified:true,lengthsM:[1,1]}));
  assert.throws(()=>evaluatePhoneSpan({source:'phone-readings',lengthsM:[1,1]}));
});
test('phone scale supersedes assumed height and model but never becomes a measured pair or passes a review',()=>{
  const r=room(), a=r.points[0], b=r.points[6];
  r.reconstruction.scale_estimate={status:'estimated',metres_per_unit:1};
  for(const input of [capture(),{source:'phone-readings',lengthsM:[.90,.90]}]){
    const phoneSpan={a,b,capture:input};
    const {world,report}=proposeWorld({...r,phoneSpan,cameraHeight:2});
    assert.ok(Math.abs(report.metresPerUnit*K-1)<1e-10);
    assert.equal(report.scaleSource,'estimated-phone-span');
    assert.equal(report.phoneEstimate.source,input.source);
    assert.equal(report.measurement,null);assert.equal(report.scaleEstimate,null);
    assert.equal(report.assumedCameraHeight,null);assert.equal(report.scaleVerified,false);
    assert.equal(world.scaleReviewed,false);assert.equal(world.mapReviewed,false);
    assert.match(planningGate(world),/independently measured/);
    assert.match(reviewQuestions(world)[0].ask,/Two phone readings/);
    assert.ok(!JSON.stringify(report).includes('sessionId'));
    assert.throws(()=>proposeWorld({...r,phoneSpan,measurement:{a,b,distance:.9}}),/one scale source/);
    assert.throws(()=>proposeWorld({...r,phoneSpan:{...phoneSpan,b:a}}),/different points/);
    assert.throws(()=>proposeWorld({...r,phoneSpan:{...phoneSpan,b:r.points[1]}}),/above the floor/);
  }
});

test('both phone anchors must be XYZ points in the supplied reconstruction',()=>{
  const r=room(), a=r.points[0], b=r.points[6];
  const shift=([x,y,z])=>[x+1000,y,z];
  for(const [p,q] of [[shift(a),b],[a,shift(b)],[shift(a),shift(b)]]){
    assert.throws(()=>proposeWorld({...r,phoneSpan:{a:p,b:q,capture:capture()}}),/both phone endpoints/);
  }
  // Existing independently supplied references can still use arbitrary coordinates.
  assert.equal(proposeWorld({...r,measurement:{a:shift(a),b:shift(b),distance:.9}}).report.scaleSource,'measured-pair');
});

test('phone matching reads only XYZ in strided buffers, including picks skipped by grid sampling',()=>{
  const r=room(), stride=6;
  // Force a sampling step of two while keeping only the fixture points finite.
  const points=new Float32Array((PROPOSAL.maxPoints+1)*stride).fill(NaN);
  r.points.forEach((p,i)=>points.set(p,(i===0||i===6?2*i+1:2*i)*stride));
  const xyz=i=>Array.from(points.subarray(i*stride,i*stride+3));
  const a=xyz(1),b=xyz(13),input={points,stride,reconstruction:r.reconstruction};
  const phoneSpan={a,b,capture:capture('webxr-plane')};
  const {report}=proposeWorld({...input,phoneSpan});
  assert.ok(Math.abs(report.metresPerUnit*K-1)<1e-5);
  // The translated pair keeps the length and appears only in non-position attributes.
  const shift=([x,y,z])=>[Math.fround(x+1000),y,z];
  const fake={...phoneSpan,a:shift(a),b:shift(b)};
  points.set(fake.a,1*stride+3);points.set(fake.b,13*stride+3);
  assert.throws(()=>proposeWorld({...input,phoneSpan:fake}),/both phone endpoints/);
  for(const invalid of [0,-1,2,3.5,NaN])
    assert.throws(()=>proposeWorld({...input,stride:invalid,phoneSpan}),/stride/);
});
