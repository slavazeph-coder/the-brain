import test from 'node:test'
import assert from 'node:assert/strict'
import {simulationCopy,takeCapture} from '../public/world/play/capture.mjs'
import {sampleWorld} from '../public/world/core.mjs'

function snapshot() {
  const world=sampleWorld()
  world.provenance='observed'
  world.objects[0].fixed=true
  return {schema:'brainsnn.workspace-snapshot.v1',motionAuthorized:false,world,
    robot:{id:'cleaner',width:.58,depth:.68,margin:.1,speed:.3},goal:null}
}

test('Builder review preserves measured size and fixed objects, never motion authorization or source media',()=>{
  const {board,options}=simulationCopy(JSON.stringify({...snapshot(),source_files:['omitted'],token:'omitted'}))
  assert.equal(board.custom.id,'cleaner')
  assert.equal(board.custom.width,.58)
  assert.equal(board.world.objects[0].locked,true)
  assert.equal(board.survey,false)
  assert.equal(board.world.provenance,'authored')
  assert.equal(options.source.needsGoal,true)
  assert.doesNotMatch(JSON.stringify({board,options}),/omitted/)
})

test('reject unreviewed or generated geometry and malformed capabilities',()=>{
  for(const patch of [{mapReviewed:false},{scaleReviewed:false},{provenance:'generated'},{provenance:'bad'}]){
    const v=snapshot()
    Object.assign(v.world,patch)
    assert.throws(()=>simulationCopy(JSON.stringify(v)))
  }
  for(const patch of [{motionAuthorized:true},{robot:{}},{goal:{x:-3,z:0}},{token:'x'.repeat(524289)}]){
    assert.throws(()=>simulationCopy(JSON.stringify({...snapshot(),...patch})))
  }
})

test('one-time Builder transfer requires the correct origin, opener and challenge', async()=>{
  let receive,clean=false
  const sent=[],origin='https://www.brainsnn.com',nonce=crypto.randomUUID()
  const source={postMessage:(data,to)=>sent.push([data,to])}
  const win={location:{hash:'#builder='+nonce,pathname:'/world/play/index.html',origin},
    opener:source,history:{replaceState:()=>{win.location.hash=''}},
    addEventListener:(_,fn)=>{receive=fn},removeEventListener:()=>{clean=true}}
  const project=takeCapture(win)
  assert.deepEqual(sent,[[{type:'brainsnn-play-ready',nonce},origin]])
  const data={type:'brainsnn-play-map',nonce,content:JSON.stringify(snapshot())}
  receive({data,origin:'https://example.org',source})
  receive({data,origin,source:{}})
  receive({data:{...data,nonce:'incorrect'},origin,source})
  assert.equal(clean,false)
  receive({data,origin,source})
  assert.equal((await project).options.source.kind,'builder')
  assert.equal(clean,true)
  assert.deepEqual(sent[1],[{type:'brainsnn-play-result',nonce,ok:true},origin])
  assert.equal(await takeCapture(win),null)
})
