import test from 'node:test'
import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import {empty} from '../public/world/play/model.mjs'
import {createProject,current} from '../public/world/play/project.mjs'
import {worldClient,snapshot} from '../public/world/play/cloud.mjs'

const origin='https://www.brainsnn.com'
const token='bsk_'+'x'.repeat(43)
const project={id:'proj_route',title:'North',version:3}
const makeClient=send=>worldClient(token,send,origin)
const hash=v=>createHash('sha256').update(v).digest('hex')
const response=data=>Response.json(data)

test('Project keys stay on trusted origins and are unusable after disconnect',async()=>{
  for(const host of ['https://brainsnn.com.example.org','https://example.org','http://brainsnn.com','https://brainsnn.com:8080']){
    assert.throws(()=>worldClient(token,fetch,host),/BrainSNN.com/)
  }
  assert.throws(()=>worldClient('redacted',fetch,origin),/API key/)
  let hits=0
  const app=makeClient(async (url,o)=>{
    hits++
    assert.equal(url,'/api/world/v1/me')
    assert.equal(o.method,'GET')
    assert.equal(o.credentials,'omit')
    assert.equal(o.redirect,'error')
    assert.equal(o.mode,'same-origin')
    assert.equal(o.cache,'no-store')
    assert.equal(o.headers.Authorization,'Bearer '+token)
    return response({scopes:['project:read']})
  })
  await app.me()
  await assert.rejects(app.get({id:'../keys'}),/Invalid/)
  app.close()
  await assert.rejects(app.me(),/Reconnect/)
  assert.equal(hits,1)
})

test('Append an immutable UTF-8 route snapshot using version and retry guard. Verify SHA before restoring a simulation copy',async()=>{
  const p=createProject(empty(),{title:'Dépôt',source:{needsGoal:true}})
  p.photo='data:image/jpeg;base64,AbCd'
  p.lastTrace={raw:'sensitive'}
  current(p).checks={runs:[{name:'Crowd',result:'reached'}]}
  const source=await snapshot(p)
  const bytes=Buffer.from(source.data_base64,'base64')
  assert.equal(hash(bytes),source.sha256)
  const doc=JSON.parse(bytes.toString())
  assert.equal(doc.photo,null)
  assert(!doc.lastTrace)
  assert(!doc.motionAuthorized)
  assert(!doc.replay)
  const {data_base64,...metadata}=source
  const row={...metadata,id:'src_saved',storage_kind:'inline',bytes:bytes.length}
  const key=crypto.randomUUID()
  const app=makeClient(async (url,o)=>{
    assert(!url.includes(token))
    if(o.method==='POST'){
      assert.equal(url,'/api/world/v1/projects/proj_route/sources')
      assert.equal(o.headers['Idempotency-Key'],key)
      assert.deepEqual(JSON.parse(o.body),{expected_version:3,...source})
      return response({project:{...project,version:4},resource:row})
    }
    assert.equal(url,'/api/world/v1/projects/proj_route/sources/src_saved')
    return response({source:row,data_base64})
  })
  assert.equal((await app.save(project,source,key)).version,4)
  const copy=await app.reopen(project,row)
  assert.notEqual(copy.id,p.id)
  assert.equal(copy.title,p.title)
  assert.equal(copy.source.needsGoal,true)
  assert.equal(current(copy).checks,null)
  assert.equal(current(copy).imported,true)
  assert.match(current(copy).prior,/Crowd/)
  await assert.rejects(app.reopen(project,{...row,sha256:'0'.repeat(64)}),/SHA-256/)
  await assert.rejects(app.reopen(project,{...row,storage_kind:'object'}),/snapshot/)
})

test('Oversize sources, stale writes and mismatched current maps fail closed',async()=>{
  const p=createProject(empty())
  p.title='a'.repeat(540000)
  await assert.rejects(snapshot(p),/512 KiB/)
  const app=makeClient(async()=>new Response('',{status:409}))
  await assert.rejects(app.save(project,{},crypto.randomUUID()),/project changed/)
  const other=makeClient(async()=>response({project:{...project,version:2}}))
  await assert.rejects(other.map(project),/Refresh/)
})

test('A team export passes the same verified map importer as a local file',async()=>{
  const bytes=Buffer.from(JSON.stringify(empty().world))
  const source={id:'src_route',bytes:bytes.length,name:'map.json',data_base64:bytes.toString('base64'),sha256:hash(bytes)}
  const revision={id:'rev_route',kind:'as_is',label:'Current',source_ids:[source.id],task:{goal:'Move goods'},robot:{model:'Rover'}}
  const data={schema:'brainsnn.project-export.v2',project:{...project,revisions:[revision],current_as_is_revision_id:revision.id},sources:[source]}
  const canonical=JSON.stringify(data,(_,v)=>v&&typeof v==='object'&&!Array.isArray(v)?Object.fromEntries(Object.keys(v).sort().map(k=>[k,v[k]])):v)
  data.integrity={algorithm:'sha256',canonicalization:'sorted-object-keys-v1',sha256:hash(canonical)}
  const app=makeClient(async url=>{assert.equal(url,'/api/world/v1/projects/proj_route/export');return response(data)})
  const copy=await app.map(project)
  assert.equal(copy.source.id,project.id)
  assert.equal(copy.source.needsGoal,true)
  assert.equal(current(copy).board.survey,false)
  data.project.title='Wrong place'
  await assert.rejects(app.map(project),/SHA-256/)
})
