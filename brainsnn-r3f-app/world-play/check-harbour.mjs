import {test} from 'node:test'
import assert from 'node:assert/strict'
import {harbour,movePallet} from '../public/world/play/harbour.mjs'
import {clear,plan,mission,importWorld} from '../public/world/play/model.mjs'
import {Pilot} from '../public/world/play/sim.mjs'

test('Harbour Road EX-3 has a valid start and 15 cm left beside the pallet',()=>{
  const b=harbour(), w=b.world
  const pallet=w.objects.find(o=>o.id==='OBJ-PAL7')
  const right=w.objects.find(o=>o.id==='rack-4')
  assert.equal(w.provenance,'authored')
  assert.ok(w.objects.every(o=>clear(o,b)))
  assert.ok(Math.abs(right.x-pallet.x-pallet.w-.15)<1e-8)
  assert.ok(plan({...b,goal:{x:3.675,z:2},stops:[]}).ok)
  assert.equal(plan(b).ok,false)
  assert.equal(plan({...b,stops:[]}).ok,false)
  assert.throws(()=>mission(b))
  assert.throws(()=>new Pilot(b))
})

test('Staging C frees the original route and the exported goals reproduce the three-star run',()=>{
  const original=harbour(), revised=movePallet(original)
  assert.deepEqual(original,harbour())
  const expected=harbour(), item=expected.world.objects.find(o=>o.id==='OBJ-PAL7')
  Object.assign(item,{x:.9,z:13.1})
  assert.deepEqual(revised,expected)
  assert.ok(revised.world.objects.every(o=>clear(o,revised)))
  const preview=plan(revised)
  assert.equal(preview.ok,true)
  const doc=mission(revised)
  assert.equal(doc.source,'game')
  assert.equal(doc.motionAuthorized,false)
  assert.deepEqual(doc.goals,[...revised.stars,revised.goal])
  function run(b){
    const p=new Pilot(b)
    while(p.status==='running'&&p.time<120)p.tick()
    assert.equal(p.status,'reached')
    assert.ok(p.minGap>b.custom.margin)
    return p
  }
  const p=run(revised)
  assert.equal(p.stars.size,3)
  assert.deepEqual(run(importWorld(doc)).trace,p.trace)
})

test('Pallet proposal respects occupied space, prior edits and survey boundaries',()=>{
  const occupied=harbour()
  occupied.world.objects.push({id:'extra',name:'Cart',kind:'obstacle',x:1,z:13.2,w:.5,d:.5,h:1})
  assert.throws(()=>movePallet(occupied),/occupied/)
  assert.throws(()=>movePallet({...harbour(),survey:true}),/sample/)
  assert.throws(()=>movePallet(movePallet(harbour())),/sample/)
})
