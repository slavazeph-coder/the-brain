import test from 'node:test'
import assert from 'node:assert/strict'
import {canOpenGrace,openGraceDraft} from '../public/world/play/grace.mjs'

const grace='https://www.xioai.co'
const visible={task:'Review aisle clearance',sourceQuote:'One of five simulations failed',owner:null,due:null,location:null}
function windows() {
  const host=new EventTarget()
  const log=[],packets=[],links=[]
  const popup={postMessage:(data,to)=>packets.push({data,to})}
  Object.assign(host,{
    location:{origin:'https://www.brainsnn.com'},crypto,MessageChannel,
    open:(...args)=>{links.push(args);return popup},
    setInterval:fn=>{host.tick=fn},setTimeout:fn=>{host.expire=fn},
    clearTimeout:()=>{},clearInterval:()=>{}
  })
  return {host,popup,log,packets,links,report:msg=>log.push(msg)}
}
test('Grace transfer checks origin, popup, per-click ID and private channel before sending once',()=>{
  const {host,popup,log,packets,links,report}=windows()
  openGraceDraft({...visible,layout:'private',approved:true,user:'stranger'},report,host)
  assert.deepEqual(links,[[grace+'/grace','_blank']])
  host.tick()
  const {id}=packets[0].data
  assert.deepEqual(packets,[{data:{type:'brainsnn.grace.v1.hello',id},to:grace}])
  const sent=[]
  const port={postMessage:data=>sent.push(data),close:()=>{}}
  const offer=(origin,source,token)=>host.dispatchEvent(Object.assign(new Event('message'),{
    origin,source,data:{type:'brainsnn.grace.v1.ready',id:token},ports:[port]
  }))
  offer(grace+'.example.org',popup,id)
  offer(grace,{},id)
  offer(grace,popup,'stale')
  assert.equal(sent.length,0)
  offer(grace,popup,id)
  offer(grace,popup,id)
  assert.deepEqual(sent,[{id,type:'brainsnn.grace.v1.draft',draft:visible}])
  port.onmessage({data:{type:'brainsnn.grace.v1.staged',id:'wrong'}})
  assert.match(log.at(-1),/Waiting/)
  port.onmessage({data:{type:'brainsnn.grace.v1.staged',id}})
  assert.match(log.at(-1),/Review and approve/)
})

test('Grace leaves manual entry available on unsupported hosts, invalid input and blocked windows',()=>{
  const {host,links,log,report}=windows()
  assert.equal(canOpenGrace(host),true)
  openGraceDraft({...visible,sourceQuote:''},report,host)
  openGraceDraft({...visible,owner:'x'.repeat(251)},report,host)
  assert.equal(links.length,0)
  host.open=()=>null
  openGraceDraft(visible,report,host)
  assert.match(log.at(-1),/pop-ups/)
  host.location.origin='https://www.brainsnn.com.other.example'
  assert.equal(canOpenGrace(host),false)
  openGraceDraft(visible,report,host)
  assert.match(log.at(-1),/manual/)
})

test('Grace emits no draft while awaiting access and stops on timeout or navigation',()=>{
  for(const stop of [host=>host.expire(),host=>host.dispatchEvent(new Event('pagehide'))]){
    const {host,packets,log,report}=windows()
    openGraceDraft(visible,report,host)
    host.tick()
    stop(host)
    host.tick()
    assert.equal(packets.length,1)
    assert.equal(JSON.stringify(packets).includes(visible.task),false)
    assert.doesNotMatch(log.at(-1),/Review and approve/)
  }
})
