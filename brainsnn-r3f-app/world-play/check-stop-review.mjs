import {test} from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {empty,mission} from '../public/world/play/model.mjs'
import {readTrace} from '../public/world/play/trace.mjs'
import {createProject,current,digest,compareTrace,summary,reportFor,draftFor,revise,draftReview,saveDraft,portable,restoreProject} from '../public/world/play/project.mjs'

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

test('Different telemetry for the same mission retires a saved draft, even if the outcome label is unchanged',async()=>{
 const {trace,project,attach}=await fixture()
 trace.project={id:project.id,revision:1}
 const first=await attach()
 const {draft,basis}=draftReview(project)
 const edited={...draft,owner:'Warehouse lead',due:'Before opening',task:'Inspect loading bay',sourceQuote:'Original reviewed text'}
 saveDraft(project,edited,basis)
 assert.deepEqual(reportFor(project).reviewDraft,edited)
 assert.equal(current(project).trace.binding,'project-revision')
 assert.equal((await attach()).traceSha256,first.traceSha256)
 assert.equal(draftReview(project).status,'saved')
 trace.positions[1].x+=.001
 const second=await attach()
 assert.equal(second.stops.exchange,true)
 assert.notEqual(second.traceSha256,first.traceSha256)
 assert.equal(current(project).trace.sha256,trace.sha256)
 assert.equal(draftReview(project).stale,true)
 assert.throws(()=>saveDraft(project,edited,basis),/Evidence changed/)
 trace.positions.shift()
 await attach()
 const report=reportFor(project)
 assert.equal(report.reviewDraftStatus,'refresh-required')
 assert.match(report.reviewDraft.sourceQuote,/Expected goal 1 before goal 2/)
 assert(report.reviewDraft.sourceQuote.includes(report.trace.traceSha256))
 assert.deepEqual(current(project).task,edited)
 assert.equal(report.motionAuthorized,false)
 const now=draftReview(project)
 saveDraft(project,now.draft,now.basis)
 assert.equal(reportFor(project).reviewDraftStatus,'saved')
})

test('A copy retains draft history and fictional warehouse lineage, without inheriting the local draft binding',async()=>{
 const {project}=await fixture()
 project.source={kind:'harbour',id:'EX-3',revision:'RT-1',hidden:'do not carry'}
 const {draft,basis}=draftReview(project)
 saveDraft(project,{...draft,task:'Old task',sourceQuote:'Old private quote'},basis)
 const doc=await portable(project)
 assert(!('draftBasis' in doc.versions[0]))
 doc.versions[0].draftBasis=basis
 const reopened=restoreProject(doc)
 assert.equal(current(reopened).task.sourceQuote,'Old private quote')
 assert.equal(draftReview(reopened).stale,true)
 const {sourceQuote,task}=reportFor(reopened).reviewDraft
 assert.notEqual(task,'Old task')
 assert(sourceQuote.includes(reopened.id))
 assert.match(sourceQuote,/Imported history \(unverified\) · EX-3 \/ RT-1/)
 assert.match(sourceQuote,/Fictional warehouse/)
 assert.doesNotMatch(sourceQuote,/Old private quote/)
 assert.equal(reopened.source.kind,'portable')
 assert(!('hidden' in reopened.source.origin))
})

test('A mission-only replay can be inspected across a payload change but cannot prove the new revision',async()=>{
 const {board,trace,project,attach}=await fixture()
 revise(project,board,{payload:34},'New payload')
 await attach()
 const report=reportFor(project)
 assert.equal(report.trace.binding,'mission-only')
 assert.match(report.issues.join(' '),/does not establish the project revision/)
 assert.equal(report.handoff,'unconfirmed')
 trace.project={id:project.id,revision:1}
 await assert.rejects(attach(),/another project or revision/)
 trace.project=null
 await assert.rejects(attach(),/Invalid trace project reference/)
})

test('Same pass count with different clearance or an earlier tabletop run cannot silently reuse an edited draft',async()=>{
 const {project}=await fixture(),r=current(project)
 r.checks={runs:[{name:'Dry floor',result:'reached',condition_exercised:true,elapsed_s:10,min_clearance_m:.4}]}
 r.plays=[{zone:true,at:'first',seconds:10,gap:.4}]
 r.tabletop={arrivalAt:'first',revision:1,summary:'Recorded exercise · tray',resultSha256:'a'.repeat(64)}
 const before=draftReview(project)
 saveDraft(project,before.draft,before.basis)
 r.checks.runs[0].min_clearance_m=.15
 assert.equal(draftReview(project).stale,true)
 r.plays.push({...r.plays[0],at:'second'})
 const report=reportFor(project)
 assert.match(report.tabletopLabel,/Earlier arrival/)
 assert(report.reviewDraft.sourceQuote.includes(report.tabletopLabel))
})
