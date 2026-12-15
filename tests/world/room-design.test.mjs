import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {readRoom,roomScene,roomDraft,designBrief,estimateFinishes,compareRoutes,proposalMap}
  from '../../brainsnn-r3f-app/public/world/room-design.mjs';
const sample=()=>JSON.parse(readFileSync(new URL('../../brainsnn-r3f-app/src/world/example-room.json',import.meta.url)));
const request={start:{x:.81,z:3.19},goal:{x:4.59,z:3.19},robot:'cleaner',reviewed:true};
const near=(a,b)=>assert.ok(Math.abs(a-b)<1e-7,[a,b].join(' vs '));
function envelope(e) {
  e.sceneCanonical=JSON.stringify(e.scene);
  e.binding.sceneSha256=createHash('sha256').update(e.sceneCanonical).digest('hex');
  return e;
}

test('room inputs require matching source, scene bytes and revision, independent of JSON key order',async()=>{
  assert.equal(await readRoom({schema:'unrelated'}),null);
  await assert.rejects(readRoom(sample().scene),/room-input/);
  for(const change of [
    e=>e.scene.walls[0].centre[0]++,
    e=>e.sceneCanonical+=' ',
    e=>e.binding.revision++,
    e=>e.binding.sourceSha256='0'.repeat(64),
  ]){
    const e=sample(); change(e); await assert.rejects(readRoom(e));
  }
  const e=sample();e.scene=Object.fromEntries(Object.entries(e.scene).reverse());
  const {context,scene}=await readRoom(e);
  assert.deepEqual(roomDraft(context,scene).edits,[]);
});

test('brief creates a reviewable proposal and restores its unchanged original after JSON reload',async()=>{
  const {context:c,scene:s}=await readRoom(sample());
  const proposal=designBrief(c,s,'Walls sage, floor oak and move table 24 cm forward');
  const draft=roomDraft(c,proposal);
  assert.equal(draft.edits.length,4);
  assert.deepEqual(draft.edits.find(o=>o.op==='move').translationMeters,[0,0,.24]);
  const reopened=await readRoom(JSON.parse(JSON.stringify({...proposal,roomDesign:c})));
  assert.deepEqual(reopened.original,s);
  assert.deepEqual(roomDraft(reopened.context,reopened.scene),draft);
  assert.throws(()=>designBrief(c,s,'move table 501 cm forward'));
  assert.throws(()=>designBrief(c,s,'walls sage, send order'));
  assert.throws(()=>designBrief(c,s,'move floor 20 cm left'));
  assert.deepEqual(s,roomScene(c));
});

test('catalogue replacement and planar moves retain separate identities and correct relative height',async()=>{
  const {context:c,scene:s}=await readRoom(sample());
  const proposal=designBrief(c,s,'move table 40 cm right, replace table with compact table');
  const draft=roomDraft(c,proposal);
  assert.deepEqual(draft.edits.map(e=>e.op),['replace','move']);
  assert.deepEqual(draft.edits[1].translationMeters,[.4,0,0]);
  assert.equal(draft.edits[0].componentId,draft.edits[1].componentId);
  const restored=roomDraft(c,{...s,objects:s.objects.filter(o=>o.name!=='Sofa')});
  assert.equal(restored.edits[0].op,'hide');
});

test('openings reduce finish area, wall fragments share one compiler edit and doorways stay blocked',async()=>{
  const e=sample(),w=e.scene.walls[0];
  w.centre[2]=1.5; // Put this wall inside the map, not just outside its perimeter.
  e.scene.openings=[{hostWall:w.name,hostComponentId:w.componentId,offsetMeters:1,sillMeters:0,widthMeters:.9,heightMeters:2}];
  const {scene:s,context:c}=await readRoom(envelope(e));
  const p=designBrief(c,s,'walls clay, floor oak');
  const v=estimateFinishes(c,p,10,20);
  near(v.areaM2,48.6-1.8);
  near(v.materialsCAD,v.areaM2*1.1*20);
  assert.equal(v.purchaseReady,false);
  assert.equal(v.items.length,3);
  assert.equal(roomDraft(c,p).edits.length,3);
  assert.ok(proposalMap(c,p,request.start).objects.some(o=>o.name===w.name&&o.w>5));
  p.objects.find(o=>o.id.includes('_part_0')).material.angle=45;
  assert.throws(()=>roomDraft(c,p),/same finish/);
  e.scene.openings.push({...e.scene.openings[0]});
  await assert.rejects(readRoom(envelope(e)),/Overlapping/);
});

test('custom tints and structural changes cannot silently enter a compiler draft',async()=>{
  const {context:c,scene:s}=await readRoom(sample());
  const p=designBrief(c,s,'floor porcelain');
  p.objects[0].material.roughness=.7;
  assert.throws(()=>roomDraft(c,p),/custom surface/);
  s.objects[0].position[1]+=.1;
  assert.throws(()=>roomDraft(c,s),/structure/);
  assert.throws(()=>estimateFinishes(c,s,-1));
  assert.throws(()=>estimateFinishes(c,s,5,Infinity));
});

test('route previews require map review and retain old footprints as well as unseen cells',async()=>{
  const {context:c,scene:s}=await readRoom(sample());
  const p=designBrief(c,s,'move table 50 cm left');
  assert.throws(()=>compareRoutes(c,p,{...request,reviewed:false}),/Review/);
  const report=compareRoutes(c,p,request);
  assert.ok(report.simulationOnly && !report.physicalRobotValidated);
  assert.ok(report.original.result.distance>0 && report.proposed.result.distance>0);
  const blocked=report.proposed.world.objects.filter(o=>o.kind==='unknown');
  assert.equal(blocked.length,c.scene.unknown.length+1);
  const former=blocked.find(o=>o.name==='Former footprint');
  const denied=compareRoutes(c,p,{...request,goal:{x:former.x+former.w/2,z:former.z+former.d/2}});
  assert.ok(denied.proposed.reason && !denied.proposed.result);
});

test('unplaced evidence is preserved without fabricating a pose or opening the route gate',async()=>{
  const e=sample();
  e.scene.objects.push({name:'absent',label:'Chair',componentId:'aaaa1111-0000-4000-8000-123456789abc',provenance:'detected-unplaced'});
  const {context:c,scene:s}=await readRoom(envelope(e));
  assert.equal(c.scene.objects.length,4);
  assert.equal(s.objects.length,5);
  assert.throws(()=>proposalMap(c,s,request.start,true),/unplaced/);
});

test('reviewed doors retain closed thin leaves even on rotated walls and cannot be removed by a draft',async()=>{
  const e=sample(),w=e.scene.walls[1],id='aaaa1111-0000-4000-8000-abc456789abc';
  e.scene.openings=[{id:'entry',kind:'door',doorComponentId:id,hostWall:w.name,hostComponentId:w.componentId,
    offsetMeters:.5,sillMeters:0,widthMeters:1,heightMeters:2}];
  const {scene:s,context:c}=await readRoom(envelope(e));
  const door=s.objects.find(o=>o.id===id);
  assert.deepEqual(door.size,[1,2,.05]);
  near(door.position[2],w.centre[2]+(1-w.size[0]/2)*Math.sin(w.yaw_degrees*Math.PI/180));
  near(door.position[1],1);
  const p=designBrief(c,s,'walls clay');
  assert.equal(roomDraft(c,p).edits.length,2);
  assert.ok(!p.objects.find(o=>o.id===id).material.finish);
  assert.throws(()=>roomDraft(c,{...s,objects:s.objects.filter(o=>o.id!==id)}),/closed door/);
  e.scene.openings[0].doorComponentId=w.componentId;
  await assert.rejects(readRoom(envelope(e)),/distinct component/);
});
