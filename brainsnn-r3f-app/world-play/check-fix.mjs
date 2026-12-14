import test from 'node:test'
import assert from 'node:assert/strict'
import {searchFix,freezeDrop} from '../public/world/play/fix.mjs'
import {plan,clear,mission,importWorld,levelBoard,empty} from '../public/world/play/model.mjs'
import {endless} from '../public/world/play/endless.mjs'
import {Pilot} from '../public/world/play/sim.mjs'

function frozenShift(seed) {
  const b=importWorld(mission(endless(seed)))
  const p=new Pilot(b,{surprise:true})
  while (p.status==='running' && p.time<240) p.tick()
  assert.equal(p.status,'no-route')
  assert.equal(p.ep.extras.length,1)
  const frozen=p.ep.extras.reduce(freezeDrop,b)
  assert.equal(frozen.world.objects.length,b.world.objects.length+1)
  assert.equal(plan(frozen).ok,false)
  return frozen
}

test('Three single-item repairs reproduce on an independent static restart',()=>{
  for (const [seed,id,dz,seconds,gap] of [[21,'b4',.75,18.2,.373],[22,'b3',.5,18,.373],[24,'b4',-.5,22.7,.306]]) {
    const b=frozenShift(seed)
    const snapshot=structuredClone(b)
    const r=searchFix(b)
    assert.deepEqual(b,snapshot)
    assert.equal(r.ok,true)
    assert.equal(r.baselineGap,null)
    assert.ok(r.attempts>0 && r.attempts<=128)
    const obj=snapshot.world.objects.find(o=>o.id===id)
    assert.deepEqual(r.move,{id,name:obj.name,dx:0,dz})
    obj.z+=dz
    assert.deepEqual(r.board,snapshot)
    assert.ok(clear(obj,r.board))
    assert.equal(r.seconds,seconds)
    assert.equal(r.gap,gap)
    assert.equal(r.trace.length,10*seconds+1)
    const file=mission(r.board)
    assert.equal(file.motionAuthorized,false)
    assert.equal(file.source,'game')
    const run=new Pilot(importWorld(file))
    while(run.status==='running' && run.time<240) run.tick()
    assert.equal(run.status,'reached')
    assert.deepEqual(run.trace,r.trace)
  }
})

test('All other reviewed blocked layouts stay unresolved in this bounded search',()=>{
  for(const seed of [1,2,3,4,5,6,14,17,20,26,28,30]) {
    const r=searchFix(frozenShift(seed))
    assert.equal(r.ok,false,'shift '+seed)
    assert.equal(r.limited,false)
    assert.ok(r.attempts>0 && r.attempts<=128)
    assert.equal(r.board,undefined)
  }
})

test('Locked props, fixed obstacles and protected zones cannot be suggested',()=>{
  const b=frozenShift(22)
  const obj=b.world.objects.find(o=>o.id==='b3')
  const other=searchFix(b,{lockedIds:['b3']})
  if(other.ok) {
    assert.notEqual(other.move.id,'b3')
    assert.deepEqual(other.board.world.objects.find(o=>o.id==='b3'),obj)
  }
  for(const o of b.world.objects) if(o.id!=='b3') o.locked=true
  assert.equal(searchFix(b).move.id,'b3')
  assert.equal(searchFix(b,{lockedIds:['b3']}).attempts,0)
  for(const restriction of [{locked:true},{fixed:true},{movable:false},{kind:'unknown'},{kind:'no-go'}]) {
    const copy=structuredClone(b)
    Object.assign(copy.world.objects.find(o=>o.id===obj.id),restriction)
    assert.equal(searchFix(copy).attempts,0)
  }
  for(const o of b.world.objects) o.locked=true
  assert.equal(searchFix(b).attempts,0)
})

test('A simulated edit has no survey privileges and never changes its source',()=>{
  const b=levelBoard(2)
  b.world.provenance='observed'
  b.survey=true
  b.approval={approved:true}
  b.motionAuthorized=true
  const frozen=structuredClone(b)
  const r=searchFix(b)
  assert.equal(r.ok,true)
  assert.equal(r.board.survey,false)
  assert.equal(r.board.world.provenance,'authored')
  assert.equal(r.board.approval,undefined)
  assert.equal(r.board.motionAuthorized,undefined)
  assert.deepEqual(b,frozen)
  assert.equal(mission(r.board).source,'game')
  assert.equal(mission(r.board).motionAuthorized,false)
  const gameplay=new Pilot({...r.board,stars:[]})
  while(gameplay.status==='running' && gameplay.time<240) gameplay.tick()
  assert.deepEqual(gameplay.trace,r.trace)
  b.world.mapReviewed=false
  assert.equal(searchFix(b).attempts,0)
  assert.throws(()=>freezeDrop(b,{}))
  b.world.mapReviewed=true
  b.world.provenance='generated'
  assert.equal(searchFix(b).attempts,0)
})

test('Reject invalid cargo drops, overlap and covered start, stop or goal',()=>{
  const b=empty()
  b.stops=[{x:5,z:4}]
  const drop=(x,z)=>({x0:x-.25,z0:z-.25,x1:x+.25,z1:z+.25,h:.45})
  for(const p of [...b.stops,b.world.start,b.goal]) assert.throws(()=>freezeDrop(b,drop(p.x,p.z)))
  for(const bad of [{},drop(-1,1),drop(30,1),drop(NaN,1),{...drop(3,4),h:0}]) assert.throws(()=>freezeDrop(b,bad))
  const copied=[drop(3,4),drop(8,2)].reduce(freezeDrop,b)
  assert.equal(copied.world.objects.length,2)
  assert.equal(b.world.objects.length,0)
  assert.ok(copied.world.objects.every(o=>o.locked))
  assert.throws(()=>freezeDrop(copied,drop(3,4)))
  assert.equal(searchFix(copied).attempts,0)
})

test('Existing routes require measurable improvement under the same conditions',()=>{
  const r=searchFix(levelBoard(3))
  assert.equal(r.ok,true)
  assert.ok(r.gap>=r.baselineGap+.02-1e-8)
  assert.equal(r.board.stars.length,3)
  assert.equal(r.board.stops.length,0)
})
