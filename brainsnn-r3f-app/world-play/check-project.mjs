import {test} from 'node:test'
import assert from 'node:assert/strict'
import {spawnSync} from 'node:child_process'
import {mkdtempSync,readFileSync,writeFileSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {createProject,current,revise,runRecord,reportFor,draftFor,check,restoreProject,portable,compareTrace,summary} from '../public/world/play/project.mjs'
import {harbour} from '../public/world/play/harbour.mjs'
import {endless} from '../public/world/play/endless.mjs'
import {mission,levelBoard,empty} from '../public/world/play/model.mjs'
import {findChange} from '../public/world/play/fix-worker.mjs'
import {simulate,trials} from '../public/world/play/lab.mjs'
import {readTrace} from '../public/world/play/trace.mjs'
import {Pilot} from '../public/world/play/sim.mjs'

test('Shared incident to proposal, play, review, Grace and isolated history',async()=>{
 const b=harbour(),p=createProject(b,{source:{id:'EX-3',revision:'RT-1',kind:'harbour'}})
 const old=current(p)
 assert.equal(check(b).ok,false)
 assert(!('replay' in await portable(p)))
 const change=findChange({board:b,harbour:true})
 assert(change.ok&&change.staging)
 assert.equal(change.seconds,27.4)
 assert(revise(p,change.board,{},'Move pallet to lane C'))
 const r=current(p)
 assert(!revise(p,change.board,{},'No actual change'))
 const pilot=new Pilot(change.board,{})
 while(pilot.status==='running'&&pilot.time<75)pilot.tick()
 r.plays.push(runRecord(pilot,change.board))
 assert.equal(r.plays[0].zone,true)
 assert.equal(r.plays[0].stars,3)
 const m=mission(change.board)
 r.checks={runs:trials.map(t=>simulate(m,t))}
 const s=summary(p)
 assert.equal(s.good,4)
 assert.match(s.issues.join(' '),/did not trigger/)
 r.task=draftFor(p)
 assert.match(r.task.sourceQuote,/EX-3/)
 assert.match(r.task.sourceQuote,/27.4 s/)
 const report=reportFor(p)
 assert.equal(report.motionAuthorized,false)
 assert.equal(report.parking,'unverified')
 assert.equal(report.handoff,'unconfirmed')
 assert.equal(old.plays.length,0)
 assert.equal(old.board.world.objects[3].x,3)
 assert(revise(p,change.board,{payload:80},'Load change'))
 assert(!current(p).task&&!current(p).checks&&!current(p).plays.length)
 assert.equal(r.task.owner,'Owen Trask')
})
test('Cargo drill freezes the actual obstruction and makes a second independent revision',()=>{
 const b=endless(22),p=createProject(b),trial=simulate(mission(b),trials[4])
 assert.equal(trial.result,'no-route')
 const f=findChange({board:b,extras:trial.drops,settings:trial.settings})
 assert.equal(f.ok,true)
 assert.equal(f.move.dz,.5)
 assert.equal(f.seconds,18)
 assert.equal(check(f.baseline).ok,false)
 assert(revise(p,f.baseline,trial.settings,'Frozen'))
 assert(revise(p,f.board,trial.settings,'Moved crate'))
 assert.equal(current(p).n,3)
 assert(check(current(p).board).ok)
 assert.equal(b.world.objects.length+1,f.board.world.objects.length)
})
test('Project transfer preserves geometry, prevents importing runtime authority or untrusted verdicts',async()=>{
 const b=levelBoard(0);b.survey=true;b.world.provenance='observed'
 const p=createProject(b)
 current(p).checks={runs:[{name:'forged',result:'approved'}]}
 const q=await portable(p)
 assert.equal(JSON.parse(q.replay.mission_json).source,'game')
 const next=restoreProject(JSON.parse(JSON.stringify(q)))
 assert.notEqual(p.id,next.id)
 assert.equal(current(next).board.survey,false)
 assert.equal(current(next).checks,null)
 assert.equal(mission(current(next).board).source,'game')
 assert.match(current(next).prior,/forged/)
 assert.equal(current(p).board.world.provenance,'observed')
 q.versions[0].board.stars=[{x:-1,z:1}]
 assert.throws(()=>restoreProject(q))
})
test('Portable replay for Python and Node, digest match and stale trace rejection',async t=>{
 const dir=mkdtempSync(join(tmpdir(),'route-project-'))
 t.after(()=>rmSync(dir,{recursive:true,force:true}))
 const b=levelBoard(0),p=createProject(b),doc=await portable(p)
 const input=join(dir,'project.json'),out=join(dir,'run.json')
 const invoke=()=>spawnSync('python3',['-B','runner/try_sdk.py',input,'--trace',out],{encoding:'utf8'})
 writeFileSync(input,JSON.stringify(doc))
 const py=invoke()
 assert.equal(py.status,0,py.stderr)
 const raw=JSON.parse(readFileSync(out,'utf8')),record=await readTrace(raw)
 assert.deepEqual(raw.project,{id:p.id,revision:1})
 assert.equal(record.stops.jobId,raw.job_id)
 assert.equal(record.stops.ordered,true)
 assert.equal(record.stops.parked,false)
 assert.equal(record.stops.exchange,false)
 assert.equal(compareTrace(mission(b),record,raw,p).sha256,doc.replay.sha256)
 assert.throws(()=>compareTrace(mission(b),record,raw,createProject(b)),/another project/)
 const inherited=compareTrace(mission(b),record,raw,restoreProject(doc))
 assert.equal(inherited.sha256,doc.replay.sha256)
 assert.equal(inherited.binding,'portable-parent')
 revise(p,b,{payload:23},'Different settings')
 assert.throws(()=>compareTrace(mission(b),record,raw,p),/another project/)
 assert.throws(()=>compareTrace(mission(levelBoard(1)),record,raw),/different mission/)
 const cli=()=>spawnSync(process.execPath,['runner/scenarios.mjs',input],{encoding:'utf8'})
 const scenarios=cli()
 assert.equal(scenarios.status,0,scenarios.stderr)
 assert.equal(JSON.parse(scenarios.stdout).runs.length,5)
 doc.replay.mission_json+=' '
 writeFileSync(input,JSON.stringify(doc))
 assert.notEqual(cli().status,0)
 assert.match(invoke().stderr,/SHA-256 mismatch/)
})
test('Complete long SDK replay returns positions from the start',async t=>{
 const b=empty('Retention',70,8)
 b.custom={id:'test',width:.50,depth:.50,speed:.20,margin:.1}
 b.stops=[{x:35,z:4}]
 const dir=mkdtempSync(join(tmpdir(),'long-return-'))
 t.after(()=>rmSync(dir,{recursive:true,force:true}))
 const input=join(dir,'mission.json'),out=join(dir,'run.json')
 writeFileSync(input,JSON.stringify(mission(b),null,2))
 const py=spawnSync('python3',['-B','runner/try_sdk.py',input,'--trace',out],{encoding:'utf8'})
 assert.equal(py.status,0,py.stderr)
 const raw=JSON.parse(readFileSync(out,'utf8')),record=await readTrace(raw)
 assert.equal(record.samples.length,669)
 assert.equal(record.partial,false)
 assert(record.samples[0].stamp<.1)
 assert(record.samples.at(-1).arrived)
 assert.deepEqual(record.stops.arrivals.map(a=>a.goal),[1,2])
})
test('Bound revision count preserves the starting layout and strict numbering',async()=>{
 const b=levelBoard(0),p=createProject(b)
 for(let i=1;i<30;i++)revise(p,b,{payload:i},'Change '+i)
 assert.equal(p.versions.length,21);assert.equal(current(p).n,30);assert.equal(p.versions[0].n,1)
 assert.equal(current(restoreProject(await portable(p))).n,30)
})
