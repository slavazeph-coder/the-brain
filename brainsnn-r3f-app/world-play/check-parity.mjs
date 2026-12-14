// Run from the source root with node --test check-parity.mjs.
import test from 'node:test'
import assert from 'node:assert/strict'
import {spawnSync} from 'node:child_process'
import {mkdtempSync, writeFileSync, rmSync, cpSync, mkdirSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {empty,levelBoard,mission,importWorld} from '../public/world/play/model.mjs'
import {preflight} from '../public/world/play/preflight.mjs'
import {trials,simulate} from '../public/world/play/lab.mjs'

const python=`import sys
from edge_jobs import inspect_mission, Problem
try:
 inspect_mission(sys.stdin.buffer.read())
except Problem as exc:
 print(exc)
 sys.exit(2)`

function both(m,expected){
 const result=preflight(m)
 assert.equal(result.ok,expected,result.issues.join(' '))
 const sdk=spawnSync('python3',['-B','-c',python],{cwd:'runner',input:JSON.stringify(m,null,2),encoding:'utf8'})
 assert.equal(sdk.status,expected?0:2,sdk.stdout+sdk.stderr)
 return result
}

// Exercise both branches of the UMD loader. A .js file under a type:module
// package uses the same global branch as native browser ESM and module workers.
test('Explicit rectangle works in the shipped CLI layout and native ESM',t=>{
 const dir=mkdtempSync(join(tmpdir(),'world-parity-'))
 t.after(()=>rmSync(dir,{recursive:true,force:true}))
 const simDir=join(dir,'simulation')
 mkdirSync(simDir)
 for(const name of ['arena/site-core.js','world/core.mjs','world/autonomy.mjs','world/residual-policy.mjs',...['model','lab','field','sim'].map(x=>'world/play/'+x+'.mjs')])cpSync('../public/'+name,join(simDir,name))
 cpSync('runner/scenarios.mjs',join(dir,'scenarios.mjs'))
 const b=levelBoard(0),implicit=mission(b)
 b.world.floor=[[0,0],[13,0],[13,8],[0,8]]
 const explicit=mission(b)
 both(explicit,true)
 assert.deepEqual(implicit.route,explicit.route)
 writeFileSync(join(dir,'explicit.json'),JSON.stringify(explicit))
 const expected=trials.map(t=>simulate(implicit,t).result)
 for(const type of ['commonjs','module']){
  writeFileSync(join(dir,'package.json'),JSON.stringify({type}))
  const cli=spawnSync(process.execPath,['scenarios.mjs','explicit.json'],{cwd:dir,encoding:'utf8'})
  assert.equal(cli.status,0,cli.stderr||cli.stdout)
  assert.deepEqual(JSON.parse(cli.stdout).runs.map(r=>r.result),expected)
 }
})
test('Long slow leg is rejected before the API call',()=>{
 const b=importWorld({...empty('Slow',28,8).world,provenance:'observed'})
 b.custom={id:'test',width:.5,depth:.5,speed:.10,margin:.15}
 const out=both(mission(b),false)
 assert.match(out.issues[0],/180 s/)
 assert.equal(out.legs[0].seconds.toFixed(1),'215.6')
 b.stops=[{x:14,z:4}]
 assert.equal(both(mission(b),true).legs.length,2)
})

function straight(points,speed=.1){
 const m=mission(empty('Straight',30,8))
 m.robot.speed=speed
 m.route=points.map(x=>({x,z:4}));m.goals=m.route.slice(1);m.world.start=m.route[0]
 return m
}
test('Leg time must be strictly under 180 s and total at most 1200 s',()=>{
 for(const x of [19.99,20,20.01])both(straight([2,x]),x<20)
 const total=straight([2,17,2,17,2,17,2,17,2])
 assert.equal(both(total,true).seconds,1200)
 both(straight([2,17,2,17,2,17,2,17,1.99]),false)
})
test('Goal order, distinct positions, count and motion policy are enforced',()=>{
 const m=straight([2,4,6,8])
 both(m,true)
 both({...m,goals:[m.goals[1],m.goals[0],m.goals[2]]},false)
 both({...m,goals:[m.goals[1]]},false)
 both(straight([2,4,4]),false)
 both({...m,motionAuthorized:true},false)
 both(straight(Array.from({length:18},(_,i)=>i+1)),true)
 // The Python service can read more goals than World v1. Enforce the shared subset.
 assert.match(preflight(straight(Array.from({length:19},(_,i)=>i+1))).issues[0],/17 goals/)
})
test('Check swept segments for crossed boxes and concave floor edges',()=>{
 const m=straight([2,10])
 m.world.floor=[[0,0],[30,0],[30,8],[7,8],[7,6],[5,6],[5,8],[0,8]]
 both(m,true)
 m.world.floor[4][1]=m.world.floor[5][1]=3
 both(m,false)
 delete m.world.floor
 m.world.objects=[{id:'wall',x:5,z:3.9,w:1,d:1}]
 both(m,false)
})
test('Reject malformed floor, invalid survey and out-of-bounds route',()=>{
 const m=straight([2,10])
 const bad={...m,world:{...m.world,floor:[[0,0],[0,8],[30,0],[30,8]]}}
 assert.equal(preflight(bad).ok,false)
 assert.throws(()=>importWorld(bad),/cross/)
 both({...m,source:'survey'},false)
 both(straight([2,0]),false)
 both({...m,world:{...m.world,scaleReviewed:false}},false)
})
