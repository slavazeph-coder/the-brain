import test from 'node:test';
import assert from 'node:assert/strict';
import {SCHEMA,normalizeWorld,planningGate} from '../../brainsnn-r3f-app/public/world/core.mjs';
import {INTENT_SCHEMA,spatialSourceSHA,previewSpatialIntent,verifySpatialPreview,validateSpatialIntent,createSpatialAgentContext,emptySpatialNotes,verifySpatialNotes} from '../../brainsnn-r3f-app/public/world/spatial-intent.mjs';

const robot={width:.35,depth:.45,speed:.5,margin:.1},goal={x:9,z:4};
const world=()=>normalizeWorld({schema:SCHEMA,name:'Measured example',width:10,depth:8,provenance:'authored',scaleReviewed:true,mapReviewed:true,start:{x:1,z:4},objects:[
  {id:'north',name:'North',x:4.55,z:0,w:.9,d:3.4,h:1},
  {id:'south',name:'South',x:4.55,z:4.6,w:.9,d:3.4,h:1},
  {id:'cabinet',name:'Cabinet',x:1,z:0,w:.9,d:.6,h:1.8},
  {id:'unknown',name:'Unseen corner',kind:'unknown',x:0,z:6,w:.8,d:.8,h:1}]});
async function draft(w,action={kind:'move-object',objectId:'cabinet',target:{x:5,z:4}}){
  return{schema:INTENT_SCHEMA,sourceSha256:await spatialSourceSHA(w),instruction:'Move the cabinet',action,sketch:[{x:1.45,z:.3},{x:5,z:4}]};
}
test('same robot/goal, blocked candidate, unchanged source and gated output',async()=>{
  const w=world(),snapshot=JSON.stringify(w),d=await draft(w),p=await previewSpatialIntent(w,d,robot,goal);
  assert.equal(p.comparison.before.status,'routed');assert.equal(p.comparison.after.status,'unreachable');
  assert.equal(p.candidate.mapReviewed,false);assert.ok(planningGate(p.candidate));
  assert.equal(p.physicalClearanceVerified,false);assert.equal(p.hardwareCommandsIssued,false);
  assert.equal(JSON.stringify(w),snapshot);assert.deepEqual(await verifySpatialPreview(w,JSON.parse(JSON.stringify(p))),p);
});
test('replay rejects tampered results, stale maps, unknown regions and malformed requests',async()=>{
  const w=world(),d=await draft(w),p=await previewSpatialIntent(w,d,robot,goal);
  await assert.rejects(verifySpatialPreview(w,{...p,physicalClearanceVerified:true}),/does not reproduce/);
  await assert.rejects(verifySpatialPreview(w,{...p,candidate:{...p.candidate,mapReviewed:true}}),/does not reproduce/);
  const changed={...w,name:'other'};await assert.rejects(validateSpatialIntent(d,changed),/another map revision/);
  await assert.rejects(validateSpatialIntent({...d,execute:true},w),/Invalid spatial intent fields/);
  await assert.rejects(validateSpatialIntent({...d,action:{...d.action,objectId:'unknown'}},w),/cannot be moved/);
  await assert.rejects(validateSpatialIntent({...d,sketch:Array(257).fill({x:1,z:1})},w),/256/);
  await assert.rejects(previewSpatialIntent(w,{...d,action:{...d.action,target:{x:0,z:0}}},robot,goal),/extends beyond/);
  await assert.rejects(previewSpatialIntent(w,{...d,action:{...d.action,target:{x:5,z:1}}},robot,goal),/overlaps/);
});
test('unreviewed source cannot generate a route preview, annotations retain 3D anchors without geometry edits',async()=>{
  const w={...world(),mapReviewed:false};
  await assert.rejects(previewSpatialIntent(w,await draft(w),robot,goal),/Review obstacles/);
  const note=await previewSpatialIntent(w,await draft(w,{kind:'note-object',objectId:'cabinet'}),robot,goal);
  assert.deepEqual(note.anchor,{x:1.45,y:.9,z:.3,objectId:'cabinet'});assert.equal(note.candidate,null);assert.equal(note.comparison,null);
  const location=await previewSpatialIntent(w,await draft(w,{kind:'note-location',target:{x:7,z:2}}),robot,goal);
  assert.deepEqual(location.anchor,{x:7,y:0,z:2});assert.equal(location.candidate,null);
});
test('validates exact source bytes and canonical review regardless of JSON property ordering',async()=>{
  const w=world(),d=await draft(w),p=await previewSpatialIntent(w,d,robot,goal);
  assert.deepEqual(await verifySpatialPreview(w,Object.fromEntries(Object.entries(p).reverse())),p);
  await assert.rejects(validateSpatialIntent({...d,sourceSha256:'0'.repeat(64)},w),/another map revision/);
});

test('agent context exports only bounded reviewed map data and advertises gated actions',async()=>{
  const w=world(),c=await createSpatialAgentContext(w,robot,goal);
  assert.equal(c.sourceSha256,await spatialSourceSHA(w));assert.equal(c.hardwareCommandsAllowed,false);
  assert.equal(c.geometryReviewRequired,true);assert.deepEqual(c.allowedActions,['note-object','note-location','move-object','add-box']);
  const unreviewed=await createSpatialAgentContext({...w,mapReviewed:false},robot,goal);
  assert.deepEqual(unreviewed.allowedActions,['note-object','note-location']);
  c.world.objects[0].x=0;assert.equal(w.objects[0].x,4.55);
});
test('persistent annotation journal replays exact source and rejects moves, duplicates, tampering and stale maps',async()=>{
  const w=world(),empty=emptySpatialNotes(await spatialSourceSHA(w));
  const note=await previewSpatialIntent(w,await draft(w,{kind:'note-object',objectId:'cabinet'}),robot,goal);
  const journal={...empty,notes:[note]};
  assert.deepEqual(await verifySpatialNotes(w,JSON.parse(JSON.stringify(journal))),journal);
  await assert.rejects(verifySpatialNotes({...w,name:'changed'},journal),/another map revision/);
  await assert.rejects(verifySpatialNotes(w,{...empty,notes:[note,note]}),/Duplicate/);
  await assert.rejects(verifySpatialNotes(w,{...empty,notes:[{...note,anchor:{...note.anchor,x:8}}]}),/does not reproduce/);
  const move=await previewSpatialIntent(w,await draft(w),robot,goal);
  await assert.rejects(verifySpatialNotes(w,{...empty,notes:[move]}),/Only annotations/);
});

test('new dimensioned geometry is bounded, source-preserving and held for review',async()=>{
  const w=world(),action={kind:'add-box',objectId:'new-equipment',name:'New equipment',target:{x:5,z:4},width:.9,depth:.6,height:1.8};
  const d=await draft(w,action),p=await previewSpatialIntent(w,d,robot,goal);
  assert.equal(p.candidate.objects.length,w.objects.length+1);
  assert.deepEqual(p.anchor,{x:5,y:.9,z:4,objectId:'new-equipment'});
  assert.equal(p.candidate.objects.at(-1).w,.9);
  assert.equal(p.comparison.before.status,'routed');assert.equal(p.comparison.after.status,'unreachable');
  assert.equal(p.candidate.mapReviewed,false);assert.equal(p.candidate.provenance,'authored');
  assert.deepEqual(await verifySpatialPreview(w,p),p);
  await assert.rejects(validateSpatialIntent({...d,action:{...action,objectId:'cabinet'}},w),/already exists/);
  await assert.rejects(validateSpatialIntent({...d,action:{...action,height:0}},w),/Box height/);
  await assert.rejects(previewSpatialIntent(w,{...d,action:{...action,target:{x:5,z:1}}},robot,goal),/overlaps/);
});
