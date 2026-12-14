import {test} from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {spawnSync} from 'node:child_process'
import {levelBoard,mission,empty} from '../public/world/play/model.mjs'
import {simulate,trials} from '../public/world/play/lab.mjs'
import {conditions,handling} from '../public/world/play/field.mjs'
import {Pilot} from '../public/world/play/sim.mjs'
import {readTrace} from '../public/world/play/trace.mjs'
import {renderCamera} from '../public/world/play/camera.mjs'
const b=levelBoard(0),m=mission(b)
test('Payload and traction limits affect both velocity ramps',()=>{
 const dry=handling(b,{}),heavy=handling(b,{payload:100}),slick=handling(b,{surface:'slick'})
 assert(heavy.maxAccel<dry.maxAccel&&heavy.maxYawAccel<dry.maxYawAccel&&slick.maxAccel<heavy.maxAccel)
 assert.deepEqual(conditions({payload:-9,blackout:'true',surface:'oil'}),conditions())
 const p=new Pilot(b,{},undefined,{payload:100})
 p.tick()
 assert(p.telemetry[0].speed_mps<=heavy.maxAccel*.1+1e-6)
 assert(p.telemetry[0].braking_m>=0)
 assert.equal(p.ep.controller.alpha,heavy.maxYawAccel)
})
test('Scenarios exercise all five cases and expose measured effects',()=>{
 const samples=[]
 const [dry,loaded,outage,drift,blocked]=trials.map(t=>simulate(m,t,t===trials[0]?p=>samples.push(p):null))
 assert.equal(dry.result,'reached')
 assert.equal(loaded.result,'reached')
 assert(loaded.elapsed_s>dry.elapsed_s)
 assert.equal(dry.peak_pose_error_m,0)
 assert(drift.peak_pose_error_m>0)
 assert.equal(outage.front_depth_missing_s,3.5)
 assert.equal(blocked.result,'no-route')
 assert(blocked.events.some(e=>e.type==='crate-drop'))
 assert.equal(samples.length,dry.elapsed_s*10)
 assert(samples.every(p=>Number.isFinite(p.clearance_m)&&p.clearance_m>=0))
 assert.deepEqual(m,mission(b))
})
test('An untriggered fault is reported on a short mission',()=>{
 const short=empty()
 short.goal={x:2.15,z:4}
 for(const trial of [trials[2],trials[4]])assert.equal(simulate(mission(short),trial).condition_exercised,false)
})
test('Scenarios refuse a motion-enabled or empty plan',()=>{
 assert.throws(()=>simulate({...m,motionAuthorized:true}))
 assert.throws(()=>simulate({...m,goals:[]}))
})
test('Depth outage and accumulated drift persist through intermediate goals',()=>{
 const multi=empty()
 multi.stops=[{x:4,z:4},{x:7,z:4}]
 const p=new Pilot(multi,{},undefined,{blackout:true,drift:true})
 while(p.status==='running'&&p.time<80)p.tick()
 assert.equal(p.status,'reached')
 assert.equal(p.events.filter(e=>e.type==='blackout-start').length,1)
 assert.equal(p.events.filter(e=>e.type==='blackout-end').length,1)
 assert.equal(p.telemetry.filter(s=>!s.front_depth).length,35)
 assert(p.telemetry.find(s=>s.leg===2).pose_error_m>0)
})
test('Camera changes with heading and with an obstacle dropped in front',()=>{
 let pixels
 const g={createImageData:(w,h)=>({data:new Uint8ClampedArray(w*h*4)}),putImageData:im=>pixels=im.data.slice()}
 const cam={width:160,height:90,getContext:()=>g}
 const pose={...b.world.start,th:0}
 renderCamera(cam,b,pose,[],m.route);const a=pixels
 renderCamera(cam,b,{...pose,th:Math.PI/2},[],m.route);assert(!Buffer.from(a).equals(Buffer.from(pixels)))
 renderCamera(cam,b,pose,[{x0:2.7,x1:3.4,z0:4.1,z1:5.3,h:1.45}],m.route)
 assert(!Buffer.from(a).equals(Buffer.from(pixels)))
})
test('Read-only trace verifies bytes, time ordering and plan offset',async()=>{
 const record=JSON.parse(readFileSync('../public/world/play/example-trace.json'))
 const r=await readTrace(record)
 assert(r.peak<.001&&r.samples.length>35&&r.mode==='offline')
 assert.equal(r.samples.at(-1).arrived,true)
 await assert.rejects(readTrace({...record,mission_json:record.mission_json+' '}),/mismatch/)
 await assert.rejects(readTrace({...record,positions:[...record.positions].reverse()}))
 record.positions[2].z+=.2
 assert((await readTrace(record)).peak>.1)
})
test('The Python one-command demo handles an exported mission on a temporary port',()=>{
 const r=spawnSync('python3',['-B','runner/try_sdk.py','runner/delivery.json'],{encoding:'utf8'})
 assert.equal(r.status,0,r.stderr)
 assert.match(r.stdout,/completed.*51 events/)
 assert.match(r.stdout,/11.35, 3.90 m/)
})
