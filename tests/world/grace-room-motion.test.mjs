import test from 'node:test';
import assert from 'node:assert/strict';
import { reviewTaskFrames } from '../../brainsnn-r3f-app/public/connect/replay/task-video.mjs';
import {
  analyzeRoomVideo, learnTrace, proposeCuts, teachRoomSkills, recognizeRoomSkills,
} from '../../brainsnn-r3f-app/public/connect/replay/room-motion.mjs';

// One camera view with a moving stripe and optional exposure changes.
const frames = (positions, exposure = 0) => positions.map((x, i) =>
  Uint8Array.from({length:256}, (_, p) => (i % 2) * exposure + 20 + (p % 16 === x ? 140 : 0)));
const take = (id, positions, exposure) => ({
  ...reviewTaskFrames(frames(positions, exposure), (positions.length - 1) / 2, {includeMotion:true, sampleWidth:16}),
  sha256:id.repeat(64),
});

test('opt-in sampling includes changed fractions and spatial histograms but no imagery', async () => {
  const xs = [0,1,2,2,2,3,4];
  const base = reviewTaskFrames(frames(xs), 3);
  const {motion, motionGrid, sha256, ...rest} = take('a',xs,25);
  assert.deepEqual(rest, base);
  assert.deepEqual(motion, [.125,.125,0,0,.125,.125]);
  assert.equal(motionGrid.length, xs.length - 1);
  assert.deepEqual(motionGrid, take('a', xs).motionGrid);
  assert.equal(motionGrid[0].length, 32);
  assert.equal(motionGrid[0].reduce((a,b) => a + b), 1);
  assert.ok(motionGrid[2].every(v => v === 0));
  await assert.rejects(analyzeRoomVideo(new Blob(['not a movie!'])), /MP4/);
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(analyzeRoomVideo(null, {signal:controller.signal}), {name:'AbortError'});
});

test('a quiet boundary beats a uniform cut and all suggested steps have usable motion', () => {
  const clip = take('b', [0,1,2,2,2,3,4,5,6,7,8]);
  const cuts = proposeCuts(clip, 2);
  assert.deepEqual(cuts, [0,1591,5000]);
  assert.deepEqual(proposeCuts(clip, 1), [0,5000]);
  assert.deepEqual(proposeCuts(clip, 2), cuts);
  assert.equal(learnTrace(clip,cuts[0],cuts[1]).length, 12);
  assert.equal(learnTrace(clip,cuts[1],cuts[2]).length, 12);
  const dense = take('c',Array.from({length:25}, (_, i) => i % 16));
  const six = proposeCuts(dense,6);
  assert.equal(six.length,7);
  for (let i = 0; i < 6; i++) learnTrace(dense, six[i], six[i+1]);
});

test('a taught clock follows activity, preserves pauses and changes with reviewed marks', () => {
  const slow = take('b',[0,1,2,2,2,2,2,3,4]);
  const clock = learnTrace(slow,0,4000);
  assert.equal(clock.length, 12);
  assert.equal(clock[0], 0);
  assert.equal(clock.at(-1), 1000);
  assert.ok(clock.every((n, i) => Number.isInteger(n) && (!i || n >= clock[i-1])));
  assert.deepEqual(clock.slice(4,8), [500,500,500,500]);
  const fast = take('c',[0,1,2,3,4,5,6,7,8]);
  assert.notDeepEqual(clock, learnTrace(fast,0,4000));
  assert.notDeepEqual(clock, learnTrace(slow,0,3250));
  assert.deepEqual(clock, learnTrace(take('b',[0,1,2,2,2,2,2,3,4],35),0,4000));
});

test('rejects unobserved spans, isolated jump cuts, forged samples and out-of-range edits', () => {
  const clip = take('c',[0,1,2,2,2,2,4,4,4]);
  for (const n of [0, 1.5, 7, NaN]) assert.throws(() => proposeCuts(clip,n), /six steps/);
  assert.throws(() => proposeCuts(clip,2), /fewer steps/);
  assert.throws(() => learnTrace(clip,1200,4000), /sustained/);
  assert.throws(() => learnTrace(clip,1250,2100), /sustained/);
  for (const [a,b] of [[-1,4000],[0,4001],[10,500],[0,NaN],[4.3,3999],[3000,2500]]) {
    assert.throws(() => learnTrace(clip,a,b), /half a second/);
  }
  for (const motion of [null,[1,2],Array(8),Array(8).fill(-1),Array(8).fill(NaN),Array(8).fill(1.1)]) {
    assert.throws(() => proposeCuts({...clip,motion},1), /complete/);
  }
});

const first = take('a',[0,1,2,3,3,3,3,3,12,13,14,15,15]);
const second = take('b',[15,14,13,12,13,12,12,12,12,0,1,2,1,2,3],35);
const steps = [{skill:'towel',startMs:0,endMs:2500},{skill:'wipe',startMs:4000,endMs:6000}];

test('one-shot learning matches reviewed motions in a fresh take in reverse order with changed pace', () => {
  const model = teachRoomSkills(first,steps);
  assert.equal(JSON.stringify(model), '{}');
  const matches = recognizeRoomSkills(model,second,proposeCuts(second,2));
  assert.deepEqual(matches.map(x => x.skill), ['wipe','towel']);
  assert.ok(matches.every(x => x.distance >= 0 && x.distance <= 0.28));
  assert.throws(() => recognizeRoomSkills(model,first,[0,6000]), /different recording/);
  assert.throws(() => recognizeRoomSkills({},second,[0,7000]), /Teach/);
  assert.throws(() => teachRoomSkills({...first,sha256:null}, steps), /recorded clip/);
  assert.throws(() => teachRoomSkills(first,[steps[1],steps[0]]), /time order/);
  assert.throws(() => teachRoomSkills(first,[{...steps[0],skill:'other'}]), /room skills/);
});

test('the matcher abstains on an unfamiliar location, a tie and missing evidence', () => {
  const unknown = take('c',[5,6,5,6,5]);
  const [out] = recognizeRoomSkills(teachRoomSkills(first,steps),unknown,[0,2000]);
  assert.equal(out.skill, null);
  assert.ok(out.distance > 0.28);
  const tied = take('d',[5,6,5,6,5,6,5,6,5,6,5,6,5]);
  const model = teachRoomSkills(tied,steps);
  assert.equal(recognizeRoomSkills(model, unknown,[0,2000])[0].skill, null);
  assert.throws(() => recognizeRoomSkills(model, {...unknown,motionGrid:[]},[0,2000]), /Record video/);
  assert.throws(() => recognizeRoomSkills(model, unknown,[0,10,2000]), /half a second/);
  assert.throws(() => recognizeRoomSkills(model, unknown,[0]), /six steps/);
});
