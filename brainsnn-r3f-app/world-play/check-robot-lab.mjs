import test from 'node:test'
import assert from 'node:assert/strict'
import { recordings } from '../public/world/play/tabletop-runs.mjs'
import { readTabletop, stationRecord, tabletopLabel } from '../public/world/play/tabletop.mjs'

const reached=()=>({n:4,plays:[{zone:true,status:'reached',at:'2026-12-14T04:12:31Z'}]})

test('Robot Lab uses five replayable BrainSNN recordings and scores both grip and tool motion',()=>{
  const runs=recordings.map(readTabletop)
  assert.deepEqual(runs.map((v,i)=>stationRecord(reached(),i).score),[2,0,1,0,3])
  assert.deepEqual(runs.map(r=>r.receipt.result.actions.length),[56,0,64,56,56])
  assert.equal(runs[1].receipt.result.reason,'collision')
  assert.equal(runs[3].receipt.result.reason,'grasp_failed')
  for(const [i,{receipt}] of runs.entries()){
    const exercise=stationRecord(reached(),i)
    assert.equal(exercise.recording,receipt.plan_id)
    assert.equal(exercise.resultSha256,receipt.result_sha256)
    assert.equal(exercise.motionAuthorized,false)
    assert.equal(exercise.handoff,'unconfirmed')
    assert.equal(exercise.simulationOnly,true)
  }
})

test('Scores require a recent successful game arrival and can never use a supplied report',()=>{
  const r=reached()
  assert.throws(()=>stationRecord({...r,plays:[]},0),/zone/)
  assert.throws(()=>stationRecord(r,-1),/bundled/)
  assert.throws(()=>stationRecord(r,recordings.length),/bundled/)
  assert.throws(()=>stationRecord(r,readTabletop(recordings[0])),/bundled/)
  r.tabletop=stationRecord(r,4)
  assert.match(tabletopLabel(r),/3\/3 stars/)
  assert.match(tabletopLabel({...r,n:5}),/Earlier arrival/)
  r.plays.push({zone:false,status:'blocked',at:'2026-12-14T04:14:01Z'})
  assert.match(tabletopLabel(r),/Earlier arrival/)
  assert.throws(()=>stationRecord(r,4),/zone/)
})

test('External playback requires bounded simulated tabletop data',()=>{
  for(const edit of [
    ({scene})=>scene.bounds[0]=0,
    ({scene})=>scene.obstacles[0][3]=-1,
    ({request})=>request.controller='unknown',
    ({receipt:r})=>r.result.actions[1][3]=2,
    ({receipt:r})=>r.result.actions[1][0]=30,
    ({receipt:r})=>r.result.dt=0,
    ({receipt:r})=>r.result.actions=Array(1501).fill([0,0,0,0]),
    ({receipt:r})=>r.result.grasp.physical_robot=true,
    ({receipt:r})=>r.result.hardware_dispatch=true,
    ({receipt:r})=>r.result.physical_validated=true,
    ({receipt:r})=>r.result.simulation_only=false,
    ({receipt:r})=>r.result.grasp.dropped=true
  ]){
    const data=JSON.parse(recordings[0])
    edit(data)
    assert.throws(()=>readTabletop(JSON.stringify(data)),/Robot Lab/)
  }
  for(const invalid of ['null','{}','[]','{','x'.repeat(500001)])assert.throws(()=>readTabletop(invalid),/Robot Lab/)
})
