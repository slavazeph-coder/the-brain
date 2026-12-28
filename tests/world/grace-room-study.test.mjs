import assert from 'node:assert/strict';
import test from 'node:test';
import { exampleRoomStudy, planRoomStudy, readRoomStudy } from '../../brainsnn-r3f-app/public/connect/replay/room-study.mjs';
import { frameAt } from '../../brainsnn-r3f-app/public/connect/replay/room-player.mjs';

const clip=() => ({
  source:'local-video',profile:'full',condition:'clear',durationMs:5000,
  steps:[
    {skill:'towel',startMs:0,endMs:2000,trace:[0,10,20,30,70,100,350,490,810,845,979,1000]},
    {skill:'wipe',startMs:2000,endMs:5000,trace:[0,125,188,250,349,598,600,800,945,975,984,1000]},
  ],
});

test('Grace reconstructs both profiles. Staff work earns no simulated time',()=>{
  const sample=exampleRoomStudy();
  assert.deepEqual(readRoomStudy(JSON.parse(JSON.stringify(sample))),sample);
  assert.deepEqual(sample.summary,{completed:5,held:1,manualMs:32000,simulationMs:34800,unassisted:false});
  assert.equal(sample.steps.at(-1).reason,'personal');
  assert.equal(sample.steps.at(-1).simMs,0);
  const limited=exampleRoomStudy('limited');
  assert.equal(limited.summary.held,4);
  assert.equal(limited.summary.simulationMs,16500);
  assert.notEqual(limited.lessonId,sample.lessonId);
  for(const state of ['occupied','blocked']){
    const stop=exampleRoomStudy('full',state);
    assert.equal(stop.summary.completed,0);assert.equal(stop.summary.simulationMs,0);
    assert.ok(stop.steps.every(s=>s.reason===state));
  }
  const risk=exampleRoomStudy('full','personal');
  assert.equal(risk.steps[2].reason,'check-area');
  assert.equal(risk.steps[4].status,'hold');
});

test('preview interpolation uses demonstrated movement and exact step edges',()=>{
  const c=clip(), lesson=planRoomStudy(c);
  assert.equal(lesson.hardwareAuthorized,false);
  assert.equal(frameAt(lesson,1000).progress,.225);
  assert.equal(frameAt(lesson,1999).skill,'towel');
  assert.deepEqual(frameAt(lesson,2000).completed,['towel']);
  assert.equal(frameAt(lesson,5000).progress,1);
  const x=clip();x.steps[0].skill='personal';
  const held=planRoomStudy(x);
  assert.equal(held.summary.held,2);
  assert.equal(frameAt(held,2100).held,true);
  assert.deepEqual(frameAt(held,2100).completed,[]);
  c.steps[0].trace[6]=380;
  assert.notEqual(lesson.lessonId,planRoomStudy(c).lessonId);
  assert.equal(lesson.steps[0].trace[6],350);
});

test('switching humanoids on the same frame preserves the demonstration clock and applies each hold',()=>{
  const articulated=exampleRoomStudy('full'), gripper=exampleRoomStudy('limited');
  for(const ms of [0,2510,6000,8890,13450,22900,32000]){
    const a=frameAt(articulated,ms), b=frameAt(gripper,ms);
    assert.equal(a.profile,'full');
    assert.equal(b.profile,'limited');
    assert.equal(a.skill,b.skill);
    assert.equal(a.progress,b.progress);
    assert.equal(a.held,a.skill==='personal');
    assert.equal(b.held,!['waste','supplies'].includes(b.skill));
  }
  assert.deepEqual(frameAt(gripper,32000).completed,['waste','supplies']);
});

test('room packets reject additional fields, fabricated outcomes and inconsistent marks',()=>{
  for(const breakIt of [
    x=>x.hardwareAuthorized=true,x=>x.schema='test',x=>x.simulationOnly=false,
    x=>x.principal='unknown',x=>x.source='sample',x=>x.profile='unknown',x=>x.condition='private',
    x=>x.raw='blob:',x=>x.steps[0].frame='data:',x=>x.steps[0].trace[0]=1,
    x=>x.steps[0].trace[1]=900,x=>x.steps[0].trace.length=0,x=>x.steps[1].startMs=2100,
    x=>x.steps[0].skill='wipe',x=>x.steps[0].reason='personal',x=>x.steps[0].status='complete',
    x=>x.steps[0].simMs=15,x=>x.durationMs=4500,x=>x.summary.held=6,x=>x.lessonId='other',
    x=>x.summary.hardwareCommands=true,x=>x.steps=[],x=>x.steps[0].trace[5]=NaN,
  ]){
    const draft=planRoomStudy(clip()); breakIt(draft);
    assert.throws(()=>readRoomStudy(draft),/Invalid room lesson/);
  }
  assert.throws(()=>planRoomStudy({...clip(),video:'clip.mov'}));
  const bad=clip();bad.steps[1].endMs=2001;
  assert.throws(()=>planRoomStudy(bad));
});
