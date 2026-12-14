import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync,rmSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {spawnSync} from 'node:child_process'
import {levels,levelBoard,plan,optimize,clear,mission,importWorld,empty} from '../public/world/play/model.mjs'
import {Pilot} from '../public/world/play/sim.mjs'
import {endless} from '../public/world/play/endless.mjs'

function runPilot(board,level){
 const p=new Pilot(board,level)
 let steps=0
 while(p.status==='running'&&steps++<3500)p.tick()
 assert.equal(p.status,'reached')
 assert.equal(p.stars.size,board.stars.length)
 return p
}
function offline(doc){
 const dir=mkdtempSync(join(tmpdir(),'brainsnn-'))
 try{
   const file=join(dir,'mission.json')
   writeFileSync(file,JSON.stringify(doc,null,2))
   const r=spawnSync('python3',['-B','runner/runner.py',file],{encoding:'utf8'})
   assert.equal(r.status,0,r.stderr)
   const rows=r.stdout.trim().split('\n').map(s=>JSON.parse(s))
   assert.equal(rows.at(-1).event,'complete')
   assert.equal(rows.at(-1).mode,'offline')
   assert.equal(rows.at(-1).goals,doc.goals.length)
   if(doc.source==='game'){
     const denied=spawnSync('python3',['-B','runner/runner.py',file,'--live'],{encoding:'utf8'})
     assert.equal(denied.status,2)
     assert.match(denied.stderr,/offline only/)
   }
 }finally{rmSync(dir,{recursive:true,force:true})}
}
for(const [i,level] of levels.entries()){
 test(level.name+' · three stars and offline replay',()=>{
   const b=levelBoard(i)
   if(i===2){
     assert(!plan(b).ok)
     Object.assign(b.world.objects[5],{x:11.3,z:.22})
   }
   assert(b.world.objects.every(o=>clear(o,b)))
   if(i)b.stops=optimize(b).stops
   assert(plan(b).ok)
   const p=runPilot(b,level)
   assert.equal(p.events.filter(e=>e.type==='crate-replan').length,level.twice?2:level.surprise?1:0)
   const doc=mission(b)
   assert.equal(doc.motionAuthorized,false);assert.equal(doc.source,'game')
   assert.deepEqual(mission(importWorld(doc)).route,doc.route)
   offline(doc)
 })
}
test('Generated shifts are repeatable with at least one valid pickup sequence',()=>{
 for(let i=1;i<=12;i++){
   const b=endless(i)
   assert.deepEqual(b,endless(i))
   assert(plan(b,b.world.start,b.stars).ok)
   assert(b.world.objects.every(o=>clear(o,b)))
 }
})
test('Refuse generated and unreviewed maps',()=>{
 const {world}=empty()
 assert.throws(()=>importWorld({...world,provenance:'generated'}))
 assert.throws(()=>importWorld({...world,scaleReviewed:false}))
 assert.throws(()=>importWorld({...world,mapReviewed:false}))
 assert.throws(()=>importWorld({...world,depth:Infinity}))
 assert.throws(()=>importWorld({...world,objects:[{w:-1}]}))
})
test('Observed survey and custom dimensions are bound to the mission. Re-import as simulation only.',()=>{
 const b=importWorld({...empty().world,provenance:'observed'})
 b.custom={id:'unit07',width:.7,depth:.9,margin:.2,speed:.4}
 b.stops=[{x:3.5,z:4.5},{x:5.35,z:6.1}]
 assert(plan(b).ok)
 const doc=mission(b)
 assert.deepEqual(doc.robot,b.custom)
 assert.equal(doc.motionAuthorized,false);assert.equal(doc.source,'survey')
 assert.equal(mission(importWorld(doc)).source,'game')
 offline(doc)
 runPilot(b,{})
})
test('No clearance through closed lanes or unknown cells',()=>{
 const b=empty()
 b.world.objects.push({id:'wall',x:4,z:0,w:.1,d:8,h:1,kind:'unknown'})
 assert(!plan(b).ok)
 assert.throws(()=>mission(b))
 assert.throws(()=>new Pilot(b))
})
test('Reject invalid goals and prevent malformed custom profiles',()=>{
 const doc=mission(levelBoard(0))
 assert.throws(()=>importWorld({...doc,goals:[{x:1,z:300}]}))
 assert.throws(()=>importWorld({...doc,robot:{...doc.robot,width:0}}))
 assert.throws(()=>importWorld({...doc,robot:{...doc.robot,speed:Infinity}}))
})
test('The first generated shift can be completed by the autonomous controller',()=>{
 const b=endless(1);b.stops=optimize(b).stops;runPilot(b,{})
})
