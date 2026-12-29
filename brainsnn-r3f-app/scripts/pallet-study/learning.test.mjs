import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {adjust,learn,cycleEstimate,observation,cohort} from '../../public/pallet-study/learning.mjs';
import {clipKey,checkActions,importSemantic} from '../../public/pallet-study/labels.mjs';
import {askGrace,pack,plan,reopen} from '../../public/pallet-study/study.mjs';
import {defaults} from '../../public/pallet-study/engine.mjs';

test('Grace accepts a fleet comparison in pallet moves',()=>{
  const result=askGrace(plan(defaults),'Compare 260 pallet moves in 8 hours with 2 Seegrid forklifts.');
  assert.equal(result.inputs.moves,260);
  assert.equal(result.inputs.shiftHours,8);
  assert.equal(result.current.size,2);
  assert.equal(result.current.profile.id,'seegrid');
});
const actions=(drop=9)=>['pickup','loaded','wait','loaded','drop','return'].map((label,i)=>{
  const points=[0,2,4,5,7,drop,12];
  return {label,startSec:points[i],endSec:points[i+1],confidence:.7};
});
const ticket=(i,drop=10)=>({
  id:String(i).padStart(64,'0'),source:'capture',distanceM:60,loadKg:800,suggested:actions(),
  evidence:{source:'local-video',reviewed:true,startSec:0,endSec:12,durationSec:12,dropSec:drop,dropMethod:'manual',
    annotation:{method:'motion',actions:actions(drop)}}});
test('only explicitly approved local capture tickets enter learning',()=>{
  for(const confirmed of [false,undefined,'false',1,{}])assert.throws(()=>observation(ticket(2),confirmed));
  for(const mutate of [
    t=>t.source='import', t=>t.source='simulation', t=>t.id='invalid',t=>t.evidence.reviewed=false,
    t=>t.evidence.durationSec=2, t=>t.evidence.startSec=-1, t=>t.suggested[1].endSec+=.1,
    t=>t.evidence.annotation.actions[0].command='dispatch', t=>t.evidence.annotation.method='synthetic',
    t=>t.evidence.annotation.actions[2].label='drop',t=>t.evidence.dropSec=9
  ]){const a=ticket(2);mutate(a);assert.throws(()=>observation(a,true));}
  const a=ticket(1);a.file='warehouse.mov';a.video='blob:secret';a.payroll=100;
  const saved=observation(a,true);
  assert.doesNotMatch(JSON.stringify(saved),/warehouse|blob:|payroll|secret/);
  assert.equal(saved.seconds,12);
  delete a.evidence.annotation;
  assert.equal(observation(a,true).method,'manual');
});
test('rolling corrections improve held-out boundary estimates and roll back after removal',()=>{
  const runs=[1,2,3].map(i=>observation(ticket(i),true,i));
  const baseline=actions();
  const m=learn(runs,'motion');
  assert.equal(m.tested,2);
  assert.ok(m.rawMAE>m.trialMAE);
  assert.equal(adjust(baseline,m)[4].endSec,9.6);
  assert.equal(baseline[4].endSec,9);
  assert.deepEqual(adjust(baseline,learn(runs.slice(1),'motion')),baseline);
  assert.deepEqual(adjust(baseline,learn(runs,'sam-qwen')),baseline);
  assert.deepEqual(cohort(runs,{...defaults,loadKg:1}),[]);
  assert.deepEqual(cohort(runs,{...defaults,distanceM:600}),[]);
  assert.equal(cohort(runs,defaults,runs[0].id).length,2);
  assert.deepEqual(cycleEstimate([...runs,{seconds:3600}]),{count:4,seconds:12,deviation:0});
  const inconsistent=[10,8,10,8].map((d,i)=>observation(ticket(i,d),true,i+1));
  assert.deepEqual(adjust(baseline,learn(inconsistent,'motion')),baseline);
});
test('only contiguous, ordered labels survive the study handoff and no local credentials follow',()=>{
  const study=plan({...defaults,manualSec:12},undefined,ticket(1).evidence);
  const data=pack(study);
  assert.match(data.schema,/v2$/);
  assert.deepEqual(reopen(data).evidence,study.evidence);
  assert.doesNotMatch(JSON.stringify(data),/suggested|approvedAt|sha256|clipKey|tracks|consent/);
  const bad=structuredClone(data);bad.evidence.annotation.actions[0].endSec=5;assert.throws(()=>reopen(bad));
  assert.throws(()=>reopen({...data,approved:true}));
  assert.throws(()=>reopen({...data,schema:'brainsnn.grace.pallet.v1'}));
  assert.throws(()=>checkActions(actions(7),0,12));
});
test('SAM + Qwen labels bind to the selected bytes and reject empty, stale or malformed evidence',async()=>{
  assert.equal(await clipKey(new File(['examplefreebrainsnn.pallet.synthetic.v1'],'renamed.mov')),'synthetic');
  const file=new File(['example'],'clip.mov');
  const payload={schema:'brainsnn.pallet.labels.v1',method:'sam-qwen',
    sha256:createHash('sha256').update('example').digest('hex'),durationSec:12,actions:actions(),
    tracks:[0,1,2].map(n=>({timeSec:n*2,x:n*.2,y:.2,w:.1,h:.1}))};
  assert.equal((await importSemantic(payload,file,12)).tracks.length,3);
  assert.equal(await clipKey(file),await clipKey(new File(['example'],'different-name.mov')));
  assert.notEqual(await clipKey(file),await clipKey(new File(['other'],'clip.mov')));
  await assert.rejects(()=>importSemantic(payload,new File(['other'],'clip.mov'),12),/different video/);
  for(const patch of [{durationSec:11},{tracks:[]},{tracks:[...payload.tracks,payload.tracks[0]]},
    {approved:true},{tracks:payload.tracks.map(b=>({...b,w:2}))},{method:'motion'},{actions:actions(13)}])
    await assert.rejects(()=>importSemantic({...payload,...patch},file,12));
});
