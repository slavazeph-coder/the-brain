import {test} from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {empty,mission} from '../public/world/play/model.mjs'
import {readTrace} from '../public/world/play/trace.mjs'
import {createProject,current,digest,compareTrace,summary,reportFor,draftFor,revise} from '../public/world/play/project.mjs'

async function fixture(){
 const board=empty('Two deliveries',13,8)
 board.stops=[{x:6,z:4}]
 const data=mission(board),[first,last]=data.goals
 const sha256=await digest(data),job_id='10'.repeat(16)
 const ack={job_id,sha256,goal:2,stamp:21,confirmed:true,source:'station'}
 const pose={...last,goal:2,arrived:false,speed_mps:0,heading_error_rad:.01}
 const trace={schema:'brainsnn.robot-trace.v1',mode:'offline',status:'completed',partial:false,
   job_id,sha256,mission_json:JSON.stringify(data,null,2),positions:[
     {...first,goal:1,arrived:true,stamp:10},
     {...pose,stamp:20},{...pose,stamp:20.5},{...pose,stamp:21,arrived:true,ack}
   ]}
 const project=createProject(board)
 return {board,data,trace,project,attach:async()=>{
   const record=await readTrace(trace)
   current(project).trace=compareTrace(data,record,trace,project)
   return record
 }}
}

test('Zero offset cannot hide a missed stop from Review, Grace or a site report',async()=>{
 const {trace,project,attach}=await fixture()
 trace.positions.shift()
 const {peak,stops}=await attach()
 assert.equal(peak,0)
 assert.equal(stops.firstProblem,0)
 assert.equal(stops.exchange,false)
 assert.match(summary(project).issues.join(' '),/Expected goal 1 before goal 2/)
 assert.match(draftFor(project).sourceQuote,/Expected goal 1/)
 assert.equal(reportFor(project).trace.stops.ordered,false)
})

test('A reported exchange never grants real delivery status or survives an edit',async()=>{
 const {project,board,attach}=await fixture()
 const {stops}=await attach()
 assert.equal(stops.ordered,true)
 assert.equal(stops.parked,true)
 assert.equal(stops.exchange,true)
 assert.deepEqual(stops.arrivals.map(a=>a.goal),[1,2])
 const report=reportFor(project)
 assert.equal(report.handoff,'unconfirmed')
 assert.equal(report.parking,'unverified')
 assert.equal(report.motionAuthorized,false)
 assert.match(draftFor(project).sourceQuote,/Independent verification/)
 revise(project,board,{payload:5},'Payload changed')
 assert.equal(reportFor(project).trace,null)
})

test('Partial, duplicated, out-of-range or interrupted runs never complete the stop review',async()=>{
 for(const mutate of [
   t=>t.partial=true,t=>t.status='cancelled',t=>t.status='failed',
   t=>t.positions[0].x+=.5,t=>t.positions[1].goal=1,
   t=>t.positions.push({...t.positions.at(-1)}),t=>t.positions.at(-1).arrived=false
 ]){
   const {trace}=await fixture()
   mutate(trace)
   const {stops}=await readTrace(trace)
   assert.equal(stops.ordered,false)
   assert.equal(stops.exchange,false)
   assert.notEqual(stops.firstProblem,null)
 }
})

test('Moving pass, bad heading, missing speed, gaps, drift and brief stops fail dwell',async()=>{
 for(const mutate of [
   p=>p[3].speed_mps=-.3,p=>p[2].heading_error_rad=.2,p=>delete p[1].speed_mps,
   p=>p.splice(2,1),p=>p[2].x+=.08,p=>p[1].stamp=20.2,p=>p[1].stamp=20.5
 ]){
   const {trace}=await fixture()
   mutate(trace.positions)
   const {stops}=await readTrace(trace)
   assert.equal(stops.ordered,true)
   assert.equal(stops.parked,false)
   assert.equal(stops.exchange,false)
 }
})

test('Require one acknowledgement for this job, mission, goal and sample',async()=>{
 for(const mutate of [
   t=>delete t.positions.at(-1).ack,t=>t.positions[1].ack=t.positions.at(-1).ack,
   t=>t.job_id='11'.repeat(16),t=>delete t.job_id,t=>t.positions.at(-1).ack.sha256='0'.repeat(64),
   t=>t.positions.at(-1).ack.goal=1,t=>t.positions.at(-1).ack.stamp=20.5,
   t=>t.positions.at(-1).ack.confirmed='true',t=>t.positions.at(-1).ack.source='unknown'
 ]){
   const {trace}=await fixture()
   mutate(trace)
   const {stops}=await readTrace(trace)
   assert.equal(stops.parked,true)
   assert.equal(stops.exchange,false)
 }
})

test('Existing replay with no measured stop stays readable and unconfirmed',async()=>{
 const t=JSON.parse(readFileSync(new URL('../public/world/play/example-trace.json',import.meta.url)))
 const {stops}=await readTrace(t)
 assert.equal(stops.ordered,true)
 assert.equal(stops.parked,false)
 assert.equal(stops.exchange,false)
 assert.equal(stops.jobId,null)
})
