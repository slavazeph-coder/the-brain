import test from 'node:test';
import assert from 'node:assert/strict';
import { sampleSiteCapture, createSiteCaptureStream, reconstructSiteCapture as run, verifySiteCapture as verify,
  exportSiteCaptureScene as studio, exportSiteCaptureOBJ as obj } from '../../brainsnn-r3f-app/public/world/site-capture.mjs';
import { sampleSiteRehearsal, rehearsalFromWorld, runSiteRehearsal } from '../../brainsnn-r3f-app/public/world/site-rehearsal.mjs';
import { normalizeWorld, planningGate } from '../../brainsnn-r3f-app/public/world/core.mjs';
import { validateScene } from '../../brainsnn-r3f-app/public/world/object-scene.mjs';

const base=()=>normalizeWorld({schema:'brainsnn.world.v1',name:'Test',width:6,depth:6,objects:[],
  start:{x:1,z:1},provenance:'observed',mapReviewed:true,scaleReviewed:true});
const capture=(...frames)=>({schema:'brainsnn.site-capture-sequence.v1',source:'registered',units:'m',
  frame:'right-handed-y-up',cellM:.1,frames:frames.map((points,i)=>({timeMs:i*25,points}))});
const near=(x,y)=>assert.ok(Math.abs(x-y)<1e-6,x+' ≈ '+y);

test('authored RGB-D sequence produces persistent instances, visibility changes and editable last sightings',()=>{
  const {world}=sampleSiteRehearsal();
  const input=sampleSiteCapture(world);
  const original=JSON.stringify({world,input});
  const result=run(world,input);
  assert.equal(JSON.stringify({world,input}),original);
  assert.equal(result.objects.length,3);
  assert.deepEqual(result.changes.added,['capture-1','capture-2','capture-3']);
  assert.deepEqual(result.changes.moved,['capture-1']);
  assert.deepEqual(result.changes.missing,['capture-2']);
  assert.equal(result.objects[0].observedFrames,3);
  assert.equal(result.objects[0].material.family,'wood-like');
  assert.equal(result.objects[0].material.color,'#b47337');
  assert.equal(result.objects[0].material.hypothesis,true);
  assert.ok(result.frames.every(f=>f.outside===0&&f.foreground>0&&f.floor>0));
  const first=run(world,{...input,frames:input.frames.slice(0,2)});
  assert.deepEqual(result.frames.slice(0,2),first.frames);
  const scene=studio(result);
  assert.deepEqual(validateScene(scene),scene);
  assert.equal(scene.objects.length,3);
  assert.equal(scene.objects[0].id,result.objects[0].id);
  assert.ok(scene.objects.every(o=>o.geometry.type==='mesh'&&o.physics.fixed));
  assert.ok(scene.objects[0].geometry.vertices.length>24);
  assert.ok(result.objects.every(o=>o.mesh.inferredTriangles>0&&o.mesh.topTriangles>0));
  const file=obj(result);
  assert.deepEqual(file.match(/^o .+$/gm),['o capture-1','o capture-2','o capture-3']);
  const vertices=file.match(/^v .+$/gm).length;
  const faces=file.match(/^f .+$/gm);
  assert.equal(faces.length,scene.objects.reduce((n,o)=>n+o.geometry.triangles.length/3,0));
  assert.ok(faces.every(row=>row.split(' ').slice(1).every(i=>Number(i)>=1&&Number(i)<=vertices)));
  assert.equal(result.hardwareCommands,false);assert.equal(result.physicalValidated,false);
  assert.equal(result.paidModelCalls,0);assert.ok(planningGate(result.world));
  assert.equal(runSiteRehearsal(rehearsalFromWorld(result.world)).decision,'review_required');
});

test('registered pinhole depth and direct XYZ agree, including colour, dropped returns, floor and out-of-map samples',()=>{
  const world=base(),input=capture([]);
  input.frames=[{timeMs:0,width:4,height:1,fx:10,fy:10,cx:1,cy:0,
    cameraToWorld:[1,0,0,2.04,0,0,-1,3,0,1,0,1.04,0,0,0,1],
    depthM:[2,0,3,5],rgb:[12,34,56,0,0,0,100,200,100,220,220,220]}];
  const report=run(world,input);
  const same=run(world,capture([[1.84,1,1.04,12,34,56]]));
  assert.deepEqual(report.objects,same.objects);
  const [f]=report.frames;
  assert.deepEqual([f.foreground,f.floor,f.outside,f.missingDepth],[1,1,1,1]);
  const [o]=report.objects;
  near(o.guard.x,1.8);near(o.guard.z,1);near(o.guard.h,1);
  assert.equal(o.support,'sparse');
  assert.equal(o.material.color,'#0c2238');
  assert.equal(o.mesh.topTriangles,2);
  assert.equal(o.mesh.inferredTriangles,10);
  assert.deepEqual(studio(report).objects[0].position.map(n=>+n.toFixed(2)),[1.85,.5,1.05]);
});

test('label-free grouping preserves earlier guard volumes through motion, loss and reacquisition',()=>{
  const world=base();
  world.objects=[{id:'cart',kind:'obstacle',x:1,z:2,w:.3,d:.1,h:1},
    {id:'barrier',kind:'no-go',x:1.1,z:2,w:1,d:.5,h:1},
    {id:'blind',kind:'unknown',x:3,z:2,w:.3,d:.5,h:0}];
  const cart=x=>[[x,1,2.02],[x+.1,.5,2.02],[x+.2,.5,2.02]];
  const missing=run(world,capture(cart(1.02),cart(1.42),[]));
  assert.deepEqual(missing.changes.missing,['cart']);
  assert.deepEqual(missing.changes.moved,['cart']);
  assert.deepEqual(missing.changes.added,[]);
  assert.equal(missing.changes.removalsApproved,false);
  assert.equal(missing.objects[0].status,'missing');
  near(missing.world.objects[0].x,1);near(missing.world.objects[0].w,.7);
  assert.deepEqual(missing.world.objects.slice(1),normalizeWorld(world).objects.slice(1));
  const recovered=run(world,capture(cart(1.02),cart(1.42),[],cart(1.42)));
  assert.deepEqual(recovered.changes.missing,[]);
  assert.equal(recovered.objects[0].observedFrames,3);
  assert.equal(recovered.objects[0].id,'cart');
  assert.equal(recovered.world.scaleReviewed,false);
  assert.equal(recovered.world.mapReviewed,false);
  const noEvidence=run(world,capture([[2,0,2]],[]));
  assert.deepEqual(noEvidence.changes.unobserved,['cart']);
  assert.deepEqual(noEvidence.world.objects,normalizeWorld(world).objects);
  assert.throws(()=>studio(noEvidence),/No captured/);
  assert.throws(()=>obj(noEvidence),/No captured/);
});

test('ambiguous associations preserve both existing objects with a separate unreviewed hypothesis',()=>{
  const world=base();
  world.objects=['a','b'].map(id=>({id,x:2,z:3,w:.1,d:.1,h:.45,kind:'obstacle'}));
  const result=run(world,capture([[2.05,.45,3.05]]));
  assert.deepEqual(result.changes.unobserved,['a','b']);
  assert.equal(result.world.objects.length,3);assert.equal(result.objects[0].ambiguous,true);
  assert.equal(result.objects[0].material.family,'unclassified');
  assert.deepEqual(result.world.objects.slice(0,2),normalizeWorld(world).objects);
});

test('mesh aggregation bounds geometry, retains the floor edge and never promotes generated input',()=>{
  const world=base();world.provenance='generated';world.width=4.02;
  const points=Array.from({length:1600},(_,i)=>[(i%40)*.1+.05,.6+((i%2)*.2),Math.floor(i/40)*.1+.05]);
  points.push([4.02,.7,1]);
  const result=run(world,capture(points));
  assert.equal(result.objects.length,1);
  assert.ok(result.objects[0].mesh.cellM>.1);
  assert.equal(result.world.provenance,'generated');
  assert.ok(planningGate(result.world));
  near(result.world.objects[0].w,4.02);
  const scene=studio(result);
  assert.equal(validateScene(scene).objects.length,1);
  near(scene.objects[0].size[0],4.02);
});

test('order-independent XYZ grouping and exports escape arbitrary World IDs',()=>{
  const world=base();
  world.objects=[{id:'bad\no injected',x:1,z:1,w:.2,d:.1,h:.5},{id:'track-1',x:2,z:2,w:.1,d:.1,h:.5}];
  const points=[[2.05,.5,2.05],[1.02,.5,1.02],[1.12,.5,1.03]];
  const result=run(world,capture(points));
  assert.deepEqual(result.objects,run(world,capture(points.slice().reverse())).objects);
  assert.deepEqual(studio(result).objects.map(o=>o.id),['track-2','track-1']);
  assert.doesNotMatch(obj(result),/injected/);
});

test('report validation recomputes evidence and binds the base, time series, geometry and review flags',()=>{
  const world=base(),input=capture([[3,.8,2]]);
  const result=run(world,input);
  assert.deepEqual(verify(JSON.parse(JSON.stringify(result)),world,input),
    {valid:true,recomputed:true,authenticatesAuthor:false,reportSha256:result.reportSha256});
  assert.throws(()=>verify(result,{...world,width:7},input),/differs/);
  assert.throws(()=>verify(result,world,capture([[3,.8,2]],[])),/differs/);
  for(const mutate of [r=>r.objects[0].mesh.vertices[0]++,r=>r.world.mapReviewed=true,r=>r.hardwareCommands=true]){
    const bad=structuredClone(result);mutate(bad);
    assert.throws(()=>verify(bad,world,input),/differs/);
    assert.throws(()=>obj(bad),/digest/);
  }
});

test('bad units, malformed camera poses, unsupported keys, unsafe geometry and excessive work fail closed',()=>{
  const world=base(),input=sampleSiteCapture(world);
  for(const mutate of [
    x=>x.frame='z-up',x=>x.source='unknown',x=>x.units='mm',x=>x.cellM=0,x=>x.frames=[],
    x=>x.frames[1].timeMs=0,x=>x.frames[0].cameraToWorld[0]=-1,x=>x.frames[0].cameraToWorld[0]=.9,
    x=>x.frames[0].cameraToWorld.pop(),x=>x.frames[0].fx=0,x=>x.frames[0].depthM.pop(),
    x=>x.frames[0].rgb[5]=256,x=>x.frames[0].points=[],x=>x.physicalValidated=true]){
    const bad=structuredClone(input);mutate(bad);assert.throws(()=>run(world,bad));
  }
  for(const p of [[3,4,7],[3,.1,3,'label'],[3,Infinity,2],[3,2,3,1,1,-1]])
    assert.throws(()=>run(world,capture([p])));
  assert.throws(()=>run(world,capture(...Array(65).fill([]))),/64/);
  assert.throws(()=>run(world,capture(Array(20001).fill([1,1,1]))),/budget/);
  const excessive=Array.from({length:129},(_,i)=>[.5+(i%16)*.3,.5,.5+Math.floor(i/16)*.3]);
  assert.throws(()=>run(world,capture(excessive)),/Too many/);
  assert.throws(()=>run({...world,floor:null},input),/bounds/);
  assert.throws(()=>run({...world,objects:[{id:'o',x:0,z:0,w:1,d:1,h:1,kind:'unblocked'}]},input),/obstacle/);
});

test('capture stream snapshots replay exactly and caller edits cannot change retained evidence',()=>{
  const {world}=sampleSiteRehearsal();
  const input=sampleSiteCapture(world),original=structuredClone(world);
  const options={source:input.source,cellM:input.cellM};
  const stream=createSiteCaptureStream(world,options);
  const empty=stream.snapshot();
  assert.equal(empty.report,null);
  assert.deepEqual(empty.sequence.frames,[]);
  assert.deepEqual(stream.checkpoint(),empty);
  world.width=1;options.source='registered';
  for(let i=0;i<input.frames.length;i++){
    const frame=structuredClone(input.frames[i]);
    const report=stream.push(frame);
    const sequence={...input,frames:input.frames.slice(0,i+1)};
    const expected=run(original,sequence);
    assert.deepEqual(report,expected);
    frame.depthM.fill(0);report.world.mapReviewed=true;report.objects.splice(0);
    const state=stream.snapshot();
    assert.deepEqual(state,{world:original,sequence,report:expected});
    assert.equal(verify(state.report,state.world,state.sequence).valid,true);
    state.sequence.frames[0].timeMs=999;
    state.world.objects.splice(0);state.report.world.scaleReviewed=true;
    assert.deepEqual(stream.snapshot().report,expected);
  }
  const closed=stream.checkpoint(),prior=structuredClone(closed.report.world);
  assert.equal(prior.provenance,'authored');
  closed.report.world.objects.splice(0);
  assert.deepEqual(stream.snapshot().world,prior);
  const next=stream.push({timeMs:2000,points:[]});
  assert.deepEqual(next.world.objects,prior.objects);
  assert.equal(next.source,'authored-example');
  assert.ok(planningGate(next.world));
});

test('async feed archives full windows, retries the pending frame and retains swept guards through gaps',async()=>{
  const world=base();
  world.geometrySource={kind:'test',name:'Test',warnings:['Check the unloading area.']};
  const stream=createSiteCaptureStream(world,{cellM:.1});
  const closed=[];
  async function* feed(){
    yield {timeMs:0,points:[[1.05,.9,2.05]]};
    yield {timeMs:1,points:[[1.45,.8,2.05]]};
    for(let timeMs=2;timeMs<66;timeMs++)yield {timeMs,points:[]};
  }
  for await(const frame of feed()){
    try{stream.push(frame);}
    catch(error){
      assert.equal(error.code,'capture_window_full');
      assert.equal(frame.timeMs,64);
      closed.push(stream.checkpoint());
      stream.push(frame);
    }
  }
  const [{world:initial,sequence,report}]=closed;
  assert.equal(sequence.frames.length,64);
  assert.equal(verify(report,initial,sequence).valid,true);
  const last=stream.snapshot();
  assert.deepEqual(last.sequence.frames.map(f=>f.timeMs),[64,65]);
  assert.equal(verify(last.report,last.world,last.sequence).valid,true);
  assert.deepEqual(last.world,report.world);
  assert.deepEqual(last.report.world.objects,report.world.objects);
  assert.deepEqual(last.report.world.geometrySource.warnings,report.world.geometrySource.warnings);
  assert.deepEqual(last.report.changes.unobserved,['capture-1']);
  assert.equal(last.report.world.mapReviewed,false);
  assert.equal(last.report.world.scaleReviewed,false);
  const [guard]=last.report.world.objects;
  near(guard.x,1);near(guard.w,.5);near(guard.h,.9);
});

test('bad stream frames leave the previous report and watermark intact across checkpoints',()=>{
  const world=base();
  for(const options of [{cellM:0},{source:'camera'},{mapReviewed:true}])
    assert.throws(()=>createSiteCaptureStream(world,options));
  const stream=createSiteCaptureStream(world);
  stream.push({timeMs:2,points:[[1,.5,1]]});
  const before=stream.snapshot();
  for(const f of [
    {timeMs:2,points:[]},{timeMs:1,points:[]},{timeMs:3,points:[[8,1,1]]},
    {timeMs:3,points:[[1,2,Infinity]]},{timeMs:3,source:'authored-example',points:[]},
    {timeMs:3,points:Array.from({length:129},(_,i)=>[.5+(i%16)*.3,.5,.5+Math.floor(i/16)*.3])},
  ]){
    assert.throws(()=>stream.push(f));
    assert.deepEqual(stream.snapshot(),before);
  }
  assert.deepEqual(stream.checkpoint(),before);
  const reset=stream.snapshot();
  assert.throws(()=>stream.push({timeMs:2,points:[]}),/strictly increase/);
  assert.deepEqual(stream.snapshot(),reset);
  const next=stream.push({timeMs:3,points:[[1,.5,1]]});
  assert.deepEqual(next.changes.retained,['capture-1']);
  assert.deepEqual(next.changes.added,[]);
});

test('stream enforces cumulative sample and byte budgets without losing the last batch',()=>{
  const stream=createSiteCaptureStream(base());
  const dense=Array(20000).fill([1,.5,1]);
  const full=stream.push({timeMs:0,points:dense});
  assert.throws(()=>stream.push({timeMs:1,points:[[7,.5,1]]}),/bounds/);
  assert.throws(()=>stream.push({timeMs:1,points:dense.concat([[1,.5,1]])}),/budget/);
  const separated=Array.from({length:129},(_,i)=>[.5+(i%16)*.3,.5,.5+Math.floor(i/16)*.3]);
  assert.throws(()=>stream.push({timeMs:1,points:separated}),/Too many/);
  const precise=Array(9600).fill([1.1234567890123457,.9135619384624927,2.1324567890123456]);
  const one={timeMs:1,points:precise},two={timeMs:2,points:precise};
  assert.throws(()=>stream.push(one),{code:'capture_window_full'});
  assert.deepEqual(stream.checkpoint().report,full);
  const current=stream.push(one);
  assert.throws(()=>stream.push(two),{code:'capture_window_full'});
  assert.deepEqual(stream.checkpoint().report,current);
  assert.equal(stream.push(two).frames[0].timeMs,2);
});

test('stream carries generated provenance and stereo warnings through repeated rollover',()=>{
  const world={...base(),provenance:'generated'};
  const stream=createSiteCaptureStream(world,{source:'stereo-estimate'});
  for(let timeMs=0;timeMs<3;timeMs++){
    const report=stream.push({timeMs,points:[[1,.5,1]]});
    assert.equal(report.source,'stereo-estimate');
    assert.ok(report.limitations.some(s=>s.includes('stereo')));
    assert.equal(report.world.provenance,'generated');
    assert.equal(report.physicalValidated,false);assert.equal(report.simulationOnly,true);
    assert.equal(report.world.mapReviewed,false);assert.equal(report.world.scaleReviewed,false);
    stream.checkpoint();
  }
});
