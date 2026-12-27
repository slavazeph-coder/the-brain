import test from 'node:test';
import assert from 'node:assert/strict';
import {
  exampleWorksiteLesson, reviewWorksiteLesson, worksitePosition,
} from '../../brainsnn-r3f-app/public/connect/replay/worksite-lesson.mjs';

const clip = {sha256:'c'.repeat(64), reviewRequired:true, durationSec:8, sampleCount:17,
  motion:[.12,.12,.16,.1,0,0,.06,.04,.15,.04,.06,.08,.15,.02,.02,.07]};
const rows = [
  {skill:'stage',startMs:0,endMs:4000},
  {skill:'sort',startMs:4000,endMs:6000},
  {skill:'clear',startMs:6000,endMs:8000},
];

test('worksite uses its own demonstration, holds unknown material and keeps clocks separate', () => {
  const plan = exampleWorksiteLesson();
  assert.equal(plan.principal, 'Grace');
  assert.equal(plan.simulationOnly, true);
  assert.equal(plan.hardwareAuthorized, false);
  assert.equal(plan.source, 'sample');
  assert.deepEqual(plan.steps.map(s => s.skill), ['stage','sort','clear','hazard']);
  assert.equal(plan.durationMs, 20000);
  assert.equal(plan.simMs, 22100);
  assert.equal(plan.heldMs, 3000);
  assert.equal(worksitePosition(plan.steps[0],0), 0);
  assert.equal(worksitePosition(plan.steps[0],1), 1);
  assert.equal(worksitePosition(plan.steps.at(-1),1), 0);
});

test('changing the bay conditions or finding an unknown item blocks all following moves', () => {
  for (const condition of ['blocked','occupied']) {
    const plan = reviewWorksiteLesson(clip,rows,condition,true);
    assert.equal(plan.heldMs, 8000);
    assert.equal(plan.simMs, 0);
    assert.ok(plan.steps.every(s => s.held && worksitePosition(s,.8)===0));
  }
  const steps = rows.map((row,i) => i===1 ? {...row,skill:'hazard'} : row);
  const plan = reviewWorksiteLesson(clip,steps,'clear',true);
  assert.equal(plan.heldMs, 4000);
  assert.equal(plan.simMs, 5200);
  assert.deepEqual(plan.steps.map(s=>s.held), [false,true,true]);
});

test('worksite playback derives its pace from the reviewed intervals and emits no footage or file ID', () => {
  const plan = reviewWorksiteLesson(clip,rows,'clear',true);
  const other = reviewWorksiteLesson({...clip,motion:[...clip.motion].reverse()}, rows,'clear',true);
  assert.equal(plan.source,'local-video');
  assert.notEqual(worksitePosition(plan.steps[0],.5),worksitePosition(other.steps[0],.5));
  assert.equal(plan.heldMs,0);
  assert.equal(plan.steps[0].modeledMs,5200);
  assert.ok(!JSON.stringify(plan).includes(clip.sha256));
  assert.equal(plan.motion,undefined);
});

test('rejects hotel labels, missing evidence, gaps, partial demonstrations and invalid conditions', () => {
  const attempt = (steps, params={}) => reviewWorksiteLesson({...clip,...params},steps,'clear',true);
  assert.throws(()=>reviewWorksiteLesson(clip,rows,'clear',false),/Review/);
  assert.throws(()=>reviewWorksiteLesson(clip,rows,'lobby',true),/condition/);
  assert.throws(()=>attempt(rows,{sha256:null}),/recording/);
  assert.throws(()=>attempt(rows,{motion:Array(16).fill(0)}),/sustained/);
  assert.throws(()=>attempt([{...rows[0],skill:'towel'}]),/action/);
  assert.throws(()=>attempt([rows[0],rows[2]]),/gaps/);
  assert.throws(()=>attempt([rows[0]]),/entire/);
  assert.throws(()=>attempt([]),/four/);
});
