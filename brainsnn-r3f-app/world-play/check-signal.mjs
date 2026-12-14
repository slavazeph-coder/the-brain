import test from 'node:test'
import assert from 'node:assert/strict'
import {chapters, readings, rehearse, recording} from '../public/world/play/signal.mjs'
import {mission} from '../public/world/play/model.mjs'
for(const [i,[title,,level]] of chapters.entries())test(title+' has both a conflict and a clear path',()=>{
 assert.equal(readings(i).match,level)
 const runs=[0,2,6].map(delay=>rehearse(i,delay))
 assert.ok(runs.some(r=>r.passed))
 assert.ok(runs.some(r=>r.gap<0))
 for(const run of runs){
   assert.equal(run.result.result,'reached')
   assert.equal(mission(run.board).motionAuthorized,false)
   assert.equal(run.motionAuthorized,false)
   assert.ok(run.samples.length>10)
 }
})
test('untrusted recordings cannot supply authority or malformed poses',()=>{
 const f={t:0,position:[1,2,3],q:[0,0,0,1],flagged:false}
 const v={schema:'brainsnn.signal.v1',motionAuthorized:false,kind:'object',frames:[f,{...f,t:1}]}
 assert.equal(recording(v).frames.length,2)
 assert.throws(()=>recording({...v,motionAuthorized:true}))
 for(const patch of [{t:0},{q:[0,0,0,0]},{position:[1,2,Infinity]},{hands:[]},{flagged:0}]){
   assert.throws(()=>recording({...v,frames:[f,{...f,t:1,...patch}]}))
 }
})
import {compareClip} from '../public/world/play/signal.mjs'
test('aligned object playback rejects discontinuities and detects a crossing',()=>{
 const clip={kind:'object',frames:Array.from({length:241},(_,i)=>({t:i/10,p:[6.5,4,1],flagged:false}))}
 const result=compareClip(0,clip,0)
 assert.ok(result.full&&result.minGap<0&&!result.motionAuthorized)
 clip.frames[1].flagged=true
 assert.throws(()=>compareClip(0,clip,0))
 clip.frames.splice(1,4)
 assert.throws(()=>compareClip(0,clip,0))
})
