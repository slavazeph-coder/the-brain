import test from 'node:test'
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {startProjectPlatformFixture} from './project-platform-server.mjs'
import {snapshot,worldClient} from '../../brainsnn-r3f-app/public/world/play/cloud.mjs'
import {createProject,current} from '../../brainsnn-r3f-app/public/world/play/project.mjs'
import {levelBoard} from '../../brainsnn-r3f-app/public/world/play/model.mjs'

test('World Projects v1 retains a route snapshot without mutating an as-is revision or granting privileges',async t=>{
  const fixture=await startProjectPlatformFixture({tenantId:'play_'+randomUUID()})
  t.after(()=>fixture.close())
  const {credentials,url}=fixture
  const app=role=>worldClient(credentials[role].token,(path,options)=>fetch(url+path,options),url)
  const editor=app('editor'),reader=app('reader')
  assert.equal((await editor.me()).actor.role,'editor')
  const project=await editor.create('Robot route',randomUUID())
  const board=levelBoard(0)
  async function append(action,body){
    const res=await fetch(url+'/api/world/v1/projects/'+project.id+'/'+action,{
      method:'POST',headers:{Authorization:'Bearer '+credentials.editor.token,'Content-Type':'application/json','Idempotency-Key':randomUUID()},
      body:JSON.stringify(body)
    })
    const data=await res.json()
    assert.equal(res.status,201,data.error?.message)
    return data
  }
  const {resource:map}=await append('sources',{expected_version:project.version,name:'floor.json',media_type:'application/json',content_text:JSON.stringify(board.world)})
  const {project:baseline}=await append('revisions',{expected_version:2,label:'Floor',kind:'as_is',source_ids:[map.id],robot:{model:'Rover'},task:{kind:'delivery',goal:'Check loading bay access'}})
  const p=await editor.map(baseline)
  assert.equal(p.source.revision,baseline.current_as_is_revision_id)
  assert.equal(p.source.needsGoal,true)
  assert.equal(current(p).board.survey,false)
  const route=createProject(board)
  current(route).checks={runs:[{name:'Simulation',result:'reached'}]}
  const data=await snapshot(route),key=randomUUID()
  const saved=await editor.save(baseline,data,key)
  assert.equal(saved.version,4)
  assert.equal(saved.current_as_is_revision_id,baseline.current_as_is_revision_id)
  assert.equal(saved.trials.length,0)
  assert.equal(saved.evidence.length,0)
  assert.equal((await editor.save(baseline,data,key)).sources.length,2)
  await assert.rejects(editor.save(baseline,data,randomUUID()),/project changed/)
  await assert.rejects(reader.save(saved,data,randomUUID()),/permission/)
  const refreshed=await reader.get((await reader.list()).find(x=>x.id===project.id))
  const copy=await reader.reopen(refreshed,refreshed.sources.find(s=>s.sha256===data.sha256))
  assert.notEqual(copy.id,route.id)
  assert.equal(current(copy).checks,null)
  assert.equal(current(copy).imported,true)
  assert.equal(current(copy).board.survey,false)
  assert.match(current(copy).prior,/Simulation/)
  editor.close()
  reader.close()
})
