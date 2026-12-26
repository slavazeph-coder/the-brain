import test from 'node:test'
import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import {importProject} from '../public/world/play/project-import.mjs'
import {mission,empty,plan} from '../public/world/play/model.mjs'
import {createProject,portable,restoreProject,reportFor,draftFor} from '../public/world/play/project.mjs'
import {snapshot} from '../public/world/play/cloud.mjs'

const hash=v=>createHash('sha256').update(v).digest('hex')
// Independent fixture writer for World Projects' sorted-object-keys-v1 wire format.
function seal(payload){
 const bytes=JSON.stringify(payload,(_,v)=>v&&typeof v==='object'&&!Array.isArray(v)?Object.fromEntries(Object.keys(v).sort().map(k=>[k,v[k]])):v)
 return {...payload,integrity:{algorithm:'sha256',canonicalization:'sorted-object-keys-v1',sha256:hash(bytes),authenticated_signature:false}}
}
function data(doc=empty().world){
 const bytes=Buffer.from(JSON.stringify(doc,null,2))
 const source={id:'src_snapshot',name:'brainsnn-workspace-snapshot.json',media_type:'application/json',storage_kind:'inline',bytes:bytes.length,data_base64:bytes.toString('base64'),sha256:hash(bytes)}
 const revision={id:'rev_current',kind:'as_is',source_ids:[source.id],task:{kind:'delivery',goal:'Drop linen by the door'},label:'Measured floor',robot:{model:'Rover'}}
 return {schema:'brainsnn.project-export.v2',project:{id:'proj_example',title:'Hôtel demo',current_as_is_revision_id:revision.id,version:4,revisions:[revision]},
 sources:[source],includes_all_source_bytes:true,external_source_count:0,physical_validated:false}
}
test('File and team copies retain map lineage and require a fresh destination decision',async()=>{
 const payload=data()
 const input=seal(payload),{board,source}=await importProject(input)
 const original=createProject(board,{source})
 assert.equal(source.needsGoal,true)
 assert.equal((await portable(original)).replay,undefined)
 source.robotMatched=false
 const doc=await portable(original)
 const reopened=restoreProject(doc)
 assert.equal(reportFor(reopened).exportChecks,false)
 assert.equal((await portable(reopened)).replay,undefined)
 assert.equal(reopened.source.id,original.id)
 assert.equal(reopened.source.robotMatched,false)
 assert.equal(reopened.source.origin.sha256,source.sha256)
 assert.equal(reopened.source.origin.projectSha256,input.integrity.sha256)
 assert.equal(reopened.source.origin.sourceId,source.sourceId)
 assert.equal(reopened.source.origin.version,4)
 const quote=draftFor(reopened).sourceQuote
 assert(quote.includes(source.sha256)&&quote.includes(input.integrity.sha256))
 assert.match(quote,/Drop linen by the door/)
 reopened.goalConfirmed=true
 assert((await portable(reopened)).replay)
 const team=await snapshot(reopened)
 const next=restoreProject(JSON.parse(Buffer.from(team.data_base64,'base64').toString()))
 assert.equal(next.source.id,reopened.id)
 assert.deepEqual(next.source.origin,reopened.source.origin)
 assert.equal(reportFor(next).exportChecks,false)
 assert.equal(reportFor(next).motionAuthorized,false)
 assert.equal(next.source.origin.origin,undefined)
})

test('Projects v2 uses only the current baseline and keeps the robot, task and both hashes',async()=>{
 const world={...empty().world,provenance:'observed'}
 const p=data({schema:'brainsnn.workspace-snapshot.v1',world,robot:{name:'Cleaning robot',width:.58,depth:.68,speed:.3,margin:.1},robotCapability:{id:'cleaner'},source_names:['private-photo.png']})
 p.project.revisions[0].robot={model:'Cleaning robot',width_m:.58}
 p.project.revisions.unshift({id:'rev_previous',kind:'as_is',source_ids:['src_previous']})
 p.sources.unshift({...p.sources[0],id:'src_previous'})
 const file=seal(p),{board,source}=await importProject(file)
 assert.equal(board.custom.id,'cleaner')
 assert.equal(board.custom.depth,.68)
 assert.equal(source.robotMatched,true)
 assert.equal(source.needsGoal,true)
 assert.equal(source.revision,'rev_current')
 assert.equal(source.id,'proj_example')
 assert.equal(source.title,'Hôtel demo')
 assert.equal(source.version,4)
 assert.equal(source.task,'Drop linen by the door')
 assert.equal(source.sha256,p.sources[1].sha256)
 assert.equal(source.projectSha256,file.integrity.sha256)
 assert.equal(board.survey,false)
 assert.equal(board.world.provenance,'authored')
 assert.equal(mission(board).source,'game')
 assert.equal(mission(board).motionAuthorized,false)
 assert.equal(JSON.stringify({source,board}).includes('private-photo'),false)
})
test('Raw World v1 and exact offline mission are importable',async()=>{
 const {board,source}=await importProject(seal(data()))
 assert.equal(plan(board).ok,true)
 assert.equal(source.robotMatched,true)
 board.stops=[{x:4,z:3}]
 const m=mission(board)
 const read=await importProject(seal(data(m)))
 assert.deepEqual(read.board.stops,board.stops)
 assert.deepEqual(read.board.goal,board.goal)
 assert.equal(read.source.needsGoal,false)
 await assert.rejects(importProject(seal(data({...m,motionAuthorized:true}))),/offline mission/)
 const p=data()
 p.project.revisions[0].robot={model:'Other model'}
 assert.equal((await importProject(seal(p))).source.robotMatched,false)
})
test('Reject tampering with project identity or embedded map bytes and invalid base64',async()=>{
 const p=seal(data())
 p.project.title='Changed'
 await assert.rejects(importProject(p),/Project SHA-256/)
 const q=data()
 q.sources[0].sha256='0'.repeat(64)
 await assert.rejects(importProject(seal(q)),/embedded map failed/)
 q.sources[0].data_base64='!'+q.sources[0].data_base64.slice(1)
 await assert.rejects(importProject(seal(q)),/base64/)
 q.sources[0].bytes=524289
 await assert.rejects(importProject(seal(q)),/512 KiB/)
})
test('No fallback to proposals, external storage, unrelated, missing or ambiguous maps',async()=>{
 const p=data()
 p.project.revisions[0].kind='proposed'
 await assert.rejects(importProject(seal(p)),/as-is/)
 const q=data()
 q.sources[0].storage_kind='object'
 q.sources[0].data_base64=null
 q.sources[0].download_path='/api/world/v1/source'
 await assert.rejects(importProject(seal(q)),/External files/)
 const r=data()
 r.project.revisions[0].source_ids.push('src_another')
 await assert.rejects(importProject(seal(r)),/missing source/)
 r.sources.push({...r.sources[0],id:'src_another'})
 await assert.rejects(importProject(seal(r)),/Multiple maps/)
 r.sources[1].id=r.sources[0].id
 await assert.rejects(importProject(seal(r)),/duplicate/)
})
test('Projects cannot override review gates or import invalid geometry',async()=>{
 for(const [props,regex] of [[{provenance:'generated'},/Generated/],[{scaleReviewed:false},/scale/],[{mapReviewed:false},/obstacles/],[{width:0},/width/]]){
  await assert.rejects(importProject(seal(data({...empty().world,...props}))),regex)
 }
})
