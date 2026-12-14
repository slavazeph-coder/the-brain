import {test} from 'node:test'
import assert from 'node:assert/strict'
import {roomDraft,readRoom,roomBoard,designFor,openRoom} from '../public/world/play/room.mjs'
import {mission,plan} from '../public/world/play/model.mjs'
import {createProject,restoreProject,revise,portable,current} from '../public/world/play/project.mjs'
import {preflight} from '../public/world/play/preflight.mjs'
import {Pilot} from '../public/world/play/sim.mjs'

// Matches Room Starter/example-80cm.json, including the original scene binding.
const sample={
 schema:'brainsnn.room-design.draft1',
 sourceSha256:'cb09b5704bda9f4d7a880a2d97e38fe97f15d0695ec633f6c165ca259a7875ea',
 sceneSha256:'3ad19ac102abd0b5784af796867a0116d07364a428f03aff07afc5c410cba333',
 revision:0,
 edits:[
  {op:'finish',componentId:'1e58a1e1-5f8b-59c8-afb0-4abe8cb7525b',face:'+z',materialId:'paint-sage'},
  {op:'finish',componentId:'floor',face:'top',materialId:'oak-natural'},
  {op:'move',componentId:'1ca44213-a0ce-598c-a63c-9306a0367bd7',translationMeters:[0,0,.24],yawDegrees:0}
 ]
}
const example={paint:'sage',floor:'oak',piece:'full',shift:24}

test('Room Starter overlay matches the design schema and conserves the unseen area',()=>{
 assert.deepEqual(readRoom(sample),example)
 assert.deepEqual(roomDraft(example),sample)
 const b=roomBoard(example)
 const [sofa,hidden,table]=b.world.objects
 assert.equal(Math.round((table.z-(sofa.z+sofa.d))*100),80)
 assert.equal(hidden.kind,'unknown');assert.equal(hidden.locked,true)
 assert.deepEqual([hidden.x,hidden.z,hidden.w,hidden.d],[2.1,1.71,1.2,.64])
 assert.deepEqual(roomBoard({...example,piece:'none',shift:0}).world.objects,[sofa,hidden])
})
test('All edited finish, furniture and shift combinations round-trip to game geometry',()=>{
 for(const paint of ['chalk','sage','clay','ink'])for(const floor of ['stone','oak','walnut'])for(const piece of ['full','small','none']){
   for(let shift=0;shift<=(piece==='none'?0:95);shift++){
     const d={paint,floor,piece,shift},draft=roomDraft(d)
     if(draft.edits.length)assert.deepEqual(readRoom(draft),d)
     assert.deepEqual(designFor(roomBoard(d)),d)
   }
 }
})
test('Stale scenes, extra fields, duplicate or conflicting edits and invalid table changes are rejected',()=>{
 for(const patch of [
   {revision:1},{sourceSha256:''},{sceneSha256:''},{motionAuthorized:true},{schema:'x'},
   {edits:[]},{edits:[...sample.edits,sample.edits[0]]},
   {edits:[{...sample.edits[0],face:'-z'}]},
   {edits:[{...sample.edits[0],componentId:'floor'}]},
   {edits:[{...sample.edits[2],yawDegrees:90}]},
   {edits:[{...sample.edits[2],translationMeters:[0,0,1]}]},
   {edits:[{...sample.edits[2],translationMeters:[0,0,.151]}]},
   {edits:[{...sample.edits[2],translationMeters:[1,0,.24]}]},
   {edits:[{...sample.edits[2],doIt:true}]},
   {edits:[{op:'hide',componentId:sample.edits[2].componentId},sample.edits[2]]},
   {edits:[{op:'replace',componentId:sample.edits[2].componentId,assetId:'compact-table',sizeMeters:[.5,.2,.6]}]}
 ])assert.throws(()=>readRoom({...sample,...patch}),/matching scene/)
})
test('Same 80 cm gap can give different route outcomes for the same robot',()=>{
 const compact={...example,piece:'small',shift:9}
 const b=roomBoard(compact,'rover')
 assert.equal(Math.round((b.world.objects[2].z-1.08)*100),80)
 assert(plan(b).ok);assert(!plan(roomBoard(example,'rover')).ok)
 assert(plan(roomBoard({...example,shift:0},'rover')).ok)
 assert.deepEqual(plan(b),plan(roomBoard({...compact,paint:'clay',floor:'walnut'},'rover')))
})
test('Playable room mission executes autonomous simulation and survives motion-disabled export',async()=>{
 const b=roomBoard(readRoom(sample)),pilot=new Pilot(b)
 for(let i=0;i<1800&&pilot.status==='running';i++)pilot.tick()
 assert.equal(pilot.status,'reached');assert.equal(pilot.stars.size,3)
 const doc=mission(b)
 assert.equal(doc.motionAuthorized,false);assert.equal(doc.source,'game')
 assert.equal(doc.world.provenance,'authored');assert(preflight(doc).ok)
 const project=createProject(b)
 current(project).plays.push({status:'reached'})
 assert(revise(project,roomBoard({...example,paint:'ink'}),{},'Updated paint'))
 assert.equal(current(project).plays.length,0)
 const exported=await portable(project)
 assert.equal(exported.motionAuthorized,false)
 const active=current(restoreProject(exported)).board
 assert.deepEqual(designFor(active),{...example,paint:'ink'})
 active.stops.push({x:.85,z:2.4});assert.equal(designFor(active),null)
 active.stops=[];active.world.objects[0].x+=.1;assert.equal(designFor(active),null)
})

test('Room sheet previews the same board it creates, updates it and forks a fresh import',()=>{
 const before=globalThis.document,controls={}
 const ctx=new Proxy({createLinearGradient:()=>({addColorStop(){}})},{get:(obj,k)=>obj[k]??(()=>{})})
 const sheet={querySelector:id=>id==='canvas'?{getContext:()=>ctx}:controls[id]}
 globalThis.document={getElementById:()=>sheet}
 try{
   let game,saved,applied=false
   const tools={
     panel(title,body){for(const [,id] of body.matchAll(/id="(.*?)"/g))controls['#'+id]={}},
     board:()=>game,start:b=>{game=b},applyRoom:b=>{game=b;applied=true},download:d=>{saved=d}
   }
   const el=k=>controls['#room-'+k]
   openRoom(tools)
   el('target').onclick()
   assert.equal(el('gap').textContent,'80 cm gap')
   el('download').onclick()
   assert.deepEqual(saved,sample)
   el('play').onclick()
   assert.deepEqual(game,roomBoard(example))
   openRoom(tools)
   assert.equal(el('gap').textContent,'80 cm gap')
   el('bot').value='rover';el('bot').oninput()
   assert.equal(el('play').textContent,'Apply blocked layout')
   el('piece').value='small';el('piece').oninput();el('target').onclick()
   assert.equal(el('play').textContent,'Apply to project')
   el('play').onclick()
   assert.equal(applied,true)
   assert.deepEqual(game,roomBoard({...example,piece:'small',shift:9},'rover'))
   openRoom(tools,saved)
   assert.equal(el('play').textContent,'Create game project')
 }finally{
   if(before===undefined)delete globalThis.document
   else globalThis.document=before
 }
})
