import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {readReconstructionQuality, reconstructionQualityCard, assertReconstructionCloud, reconstructionBytesSha256, loadReconstructionExample} from '../../brainsnn-r3f-app/public/world/reconstruction-quality.mjs';

// Authored receipt values exercise presentation only; no model runs in this test.
function receipt() {
  return {
    schema:'brainsnn.reconstruction.v1', pipeline:'depth-anything-3',
    inference_executed:true, metric_verified:false, physics_ready:false,
    model:'depth-anything/DA3-SMALL', model_revision:'1'.repeat(40), source_revision:'2'.repeat(40),
    model_sha256:'3'.repeat(64), config_sha256:'4'.repeat(64), checkpoint_license:'Apache-2.0',
    device:'cpu', elapsed_seconds:5.25, preview_points:24,
    sources:[{kind:'video',sha256:'5'.repeat(64)}], capture:{images:3,registered_images:3},
    consistency:{method:'cross-view-camera-z-and-roundtrip',qualified_accuracy:false, checked_pairs:3,directed_pairs:6,
      required_supporting_views:1,relative_depth_tolerance:0.05,pixel_roundtrip_tolerance:2},
    view_counts:Array.from({length:3}, (_,view) => ({view,predicted_pixels:100,eligible_points:90,
      confidence_kept_points:60,consistent_points:12,preview_points:8,checked_other_views:2,confidence_cut:2.1})),
  };
}

test('reports all filtering denominators and keeps sampling distinct from consistency', () => {
  const facts=readReconstructionQuality(receipt());
  assert.equal(facts.predicted,300); assert.equal(facts.eligible,270);
  assert.equal(facts.confidence,180); assert.equal(facts.consistent,36);
  assert.equal(facts.preview,24); assert.equal(facts.retainedFraction,0.12);
  const html=reconstructionQualityCard(receipt());
  assert.match(html,/36 \(12\.0%\)/);
  assert.match(html,/Scale is unmeasured/);
  assert.match(html,/not a probability/);
  assert.match(html,/Shared model errors/);
  assert.match(html,/5\.3 s model setup and inference/);
});

test('invalid counts never produce a successful reconstruction summary', () => {
  for(const change of [
    r=>r.view_counts[1].consistent_points=80,
    r=>r.view_counts[0].confidence_kept_points=91,
    r=>r.view_counts[0].eligible_points=101,
    r=>r.view_counts[0].preview_points=13,
    r=>r.view_counts[0].predicted_pixels=NaN,
    r=>r.view_counts[1].view=0,
    r=>r.view_counts[0].predicted_pixels=0,
    r=>r.view_counts[0].checked_other_views=0,
    r=>r.preview_points=25,
    r=>r.capture.images=13,
    r=>r.capture.registered_images=2,
    r=>r.consistency.checked_pairs=0,
    r=>{r.consistency.checked_pairs=1;r.consistency.directed_pairs=2;},
    r=>r.consistency.required_supporting_views=3,
  ]) {
    const r=receipt();change(r);
    assert.deepEqual(readReconstructionQuality(r),{ok:false});
    const html=reconstructionQualityCard(r);
    assert.match(html,/incomplete or inconsistent/);assert.doesNotMatch(html,/Agreeing across views/);
  }
});

test('model execution, license, and metric assertions must match the supported native path', () => {
  for(const change of [
    r=>r.inference_executed=false,
    r=>r.metric_verified=true,
    r=>r.physics_ready=true,
    r=>r.consistency.qualified_accuracy=true,
    r=>r.model='depth-anything/DA3-GIANT',
    r=>r.checkpoint_license='CC-BY-NC-4.0',
    r=>r.model_revision='main',
    r=>r.model_sha256='',
    r=>r.sources[0].sha256='not-a-source',
    r=>r.device='<img src=x onerror=alert(1)>',
    r=>r.elapsed_seconds=Infinity,
  ]) {
    const r=receipt();change(r);
    assert.deepEqual(readReconstructionQuality(r),{ok:false});
    assert.doesNotMatch(reconstructionQualityCard(r),/<img|onerror|Infinity/);
  }
  const base=receipt();base.model='depth-anything/DA3-BASE';base.device='cuda';
  assert.equal(readReconstructionQuality(base).ok,true);
});

test('other reconstruction paths keep their existing presentation', () => {
  for(const value of [null,{}, {...receipt(),pipeline:'colmap-sparse'}, {...receipt(),schema:'unrecognized'}]) {
    assert.equal(readReconstructionQuality(value),null);
    assert.equal(reconstructionQualityCard(value),'');
  }
});

test('cloud attachment binds exact bytes and point count without relying on a filename', () => {
  const r=receipt();r.cloud={sha256:'6'.repeat(64),bytes:2000,point_count:24};
  const binding={sha256:r.cloud.sha256,bytes:2000,pointCount:24};
  assert.doesNotThrow(()=>assertReconstructionCloud(r,binding));
  for(const change of [b=>b.sha256='7'.repeat(64),b=>b.bytes++,b=>b.pointCount++]) {
    const b={...binding};change(b);
    assert.throws(()=>assertReconstructionCloud(r,b),/does not match/);
  }
  const absent=receipt();assert.throws(()=>assertReconstructionCloud(absent,binding),/does not match/);
  const wrong={...r,cloud:{...r.cloud,point_count:23}};
  assert.throws(()=>assertReconstructionCloud(wrong,binding),/does not match/);
  assert.doesNotThrow(()=>assertReconstructionCloud({pipeline:'colmap-sparse'},{}));
  for(const report of [null,{}, {...r,pipeline:'colmap-sparse'}]) {
    assert.throws(()=>assertReconstructionCloud(report,binding,{required:true}),/requires its matching reconstruction report/);
  }
  assert.equal(reconstructionBytesSha256(new TextEncoder().encode('abc')),'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
});

test('an empty view remains in the denominator and carries no confidence cutoff', () => {
  const r=receipt();
  Object.assign(r.view_counts[0],{eligible_points:0,confidence_kept_points:0,consistent_points:0,preview_points:0,confidence_cut:null});
  r.preview_points=16;
  assert.equal(readReconstructionQuality(r).predicted,300);
  assert.equal(readReconstructionQuality(r).retainedFraction,24/300);
});

test('the packaged actual-inference example loads only its bound local artifacts', async () => {
  const calls=[];
  const example=await loadReconstructionExample({fetchImpl:async (url,options)=>{
    calls.push({url,options});return new Response(await readFile(url));
  }});
  assert.equal(example.evidence.inference_executed,true);
  assert.equal(example.evidence.cloud.sha256,reconstructionBytesSha256(example.cloud));
  assert.equal(example.evidence.cloud.bytes,example.cloud.byteLength);
  assert.equal(calls.length,2);
  assert.deepEqual(calls.map(c=>c.url.pathname.split('/').at(-1)).sort(),['reconstruction.json','reconstruction.ply']);
  for(const call of calls){assert.equal(call.options.credentials,'omit');assert.equal(call.options.redirect,'error');}
});

test('a stale or modified example cannot borrow the recorded model evidence', async () => {
  await assert.rejects(loadReconstructionExample({fetchImpl:async url=>{
    const bytes=await readFile(url);
    if(url.pathname.endsWith('.ply'))bytes[bytes.length-2]^=1;
    return new Response(bytes);
  }}),/does not match this point cloud/);
});

test('example reads are bounded even when Content-Length is absent', async () => {
  let cancelled=false;
  await assert.rejects(loadReconstructionExample({fetchImpl:async url=>{
    if(url.pathname.endsWith('.json'))return new Response(await readFile(url));
    return new Response(new ReadableStream({
      start(controller){controller.enqueue(new Uint8Array(2*1024**2+1));},
      cancel(){cancelled=true;},
    }));
  }}),/size limit/);
  assert.equal(cancelled,true);
});

test('a cancelled example cannot attach even if a custom transport ignores cancellation', async () => {
  const controller=new AbortController();controller.abort();
  await assert.rejects(loadReconstructionExample({signal:controller.signal,fetchImpl:async url=>new Response(await readFile(url))}),{name:'AbortError'});
});
