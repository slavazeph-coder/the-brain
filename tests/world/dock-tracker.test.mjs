import test from 'node:test';
import assert from 'node:assert/strict';
import {trackClip} from '../../brainsnn-r3f-app/public/world/dock-tracker.mjs';

const seeds = [
  {id:'forklift', keypoints:[[64.5, 63, 1], null]},
  {id:'pallet', keypoints:[[192, 64, 0.9]]},
];
const options = {startSeconds:2, endSeconds:2.3, hz:10};

// Decode and seek events are simulated. Pixel matching runs unmodified.
class Clip extends EventTarget {
  videoWidth = 256;
  videoHeight = 128;
  currentSrc = 'blob:test';
  duration = 3;
  readyState = 2;
  paused = false;
  time = 0;
  pause() { this.paused = true; }
  get currentTime() { return this.time; }
  set currentTime(t) {
    this.time = t;
    this.seeking = true;
    queueMicrotask(() => this.decode());
  }
  decode() {
    this.seeking = false;
    this.dispatchEvent(new Event('seeked'));
  }
}

function canvas(t, intensity) {
  const old = globalThis.document;
  t.after(() => {
    if (old) globalThis.document = old;
    else delete globalThis.document;
  });
  let time;
  const ctx = {
    clearRect() { time = null; },
    drawImage(video) {
      assert.ok(video.paused && !video.seeking);
      time = video.currentTime;
    },
    getImageData(_, __, width, height) {
      const data = new Uint8ClampedArray(width * height * 4);
      for (let j = 0; j < width * height; j++) {
        const pixel = intensity(j % width, Math.floor(j / width), Math.round((time - 2) * 10));
        data[j * 4] = data[j * 4 + 1] = data[j * 4 + 2] = pixel;
        data[j * 4 + 3] = pixel === null ? 0 : 255;
      }
      return {width, height, data};
    }
  };
  globalThis.document = {createElement: () => ({getContext: () => ctx})};
}

test('matches independent corners across exposure changes and retains source IDs, scores and missing points', async t => {
  canvas(t, (x, y, i) => (x < 128 ? x >= 64 + 10*i && y >= 63 - i : x >= 192 - i*3 && y >= 64 + 4*i) ? 200 : 25 + i*3);
  const progress = [];
  const frames = await trackClip(new Clip(), seeds, {...options, onFrame: frame => progress.push(frame)});
  assert.deepEqual(progress, frames);
  assert.deepEqual(frames.map(f => f.t), [2, 2.1, 2.2, 2.3]);
  assert.deepEqual(frames[0].observations, seeds);
  const [lift, pallet] = frames.at(-1).observations;
  assert.equal(lift.id, 'forklift');
  assert.deepEqual(lift.keypoints[0].slice(0,2), [94.5, 60]);
  assert.equal(lift.keypoints[1], null);
  assert.equal(pallet.id, 'pallet');
  assert.deepEqual(pallet.keypoints[0].slice(0,2), [183, 76]);
  assert.ok(pallet.keypoints[0][2] <= 0.9);
});

test('tracking drops featureless edges, occlusions and out-of-patch points without resurrecting them', async t => {
  canvas(t, (x, y, i) => ((x < 128 && i !== 1 && x >= 64 && y >= 63) || x >= 192) ? 230 : 30);
  const input = [{id:'lift', keypoints:[[64,63,1], [192,64,1], [2,63,1]]}];
  const frames = await trackClip(new Clip(), input, options);
  for (const frame of frames.slice(1)) assert.deepEqual(frame.observations[0].keypoints, [null, null, null]);
});

test('returns bounded source pixel coordinates on downscaled video and never seeks past the last image', async t => {
  const clip = new Clip();
  clip.videoWidth = 2560;
  clip.videoHeight = 256;
  clip.duration = 2.1;
  canvas(t, (x, y, i) => x >= 64 - 8*i && y >= 64 ? 160 : 20);
  const frames = await trackClip(clip, [{id:'pallet', keypoints:[[128,128,1]]}], {...options,endSeconds:2.1});
  assert.equal(frames.length, 2);
  assert.equal(frames[1].t, 2.1 - 0.001);
  assert.deepEqual(frames[1].observations[0].keypoints[0].slice(0,2), [112,128]);
});

test('rejects unbounded requests, unloaded sources and malformed seeds before decoding', async () => {
  const clip = new Clip();
  clip.duration = 40;
  for (const invalid of [{hz:0}, {hz:11}, {startSeconds:-1}, {endSeconds:33}, {endSeconds:41}, {endSeconds:NaN}]) {
    await assert.rejects(trackClip(clip, seeds, {...options,...invalid}), /30 seconds/);
  }
  for (const keypoints of [[], [null], [[256,10,1]], [[10,NaN,1]], [[3,4,0]], Array(16).fill([4,4,1])]) {
    await assert.rejects(trackClip(clip, [{id:'lift', keypoints}], options), /keypoints/);
  }
  await assert.rejects(trackClip(clip, [seeds[0], seeds[0]], options), /distinct/);
  clip.readyState = 0;
  await assert.rejects(trackClip(clip, seeds, options), /Load/);
});

test('a changed source, mismatched seek or decode failure never emits a mislabeled frame', async t => {
  canvas(t, () => 0);
  const frames = [];
  for (const change of [
    clip => { clip.currentSrc = 'blob:other'; },
    clip => { clip.time = 1; },
    clip => { clip.dispatchEvent(new Event('emptied')); },
  ]) {
    const clip = new Clip();
    clip.decode = () => { change(clip); Clip.prototype.decode.call(clip); };
    await assert.rejects(trackClip(clip, seeds, {...options,onFrame: f => frames.push(f)}), /changed|moved|decoded/);
  }
  assert.deepEqual(frames, []);
});

test('aborting an in-flight seek ignores late frames and cancels the timeout', async t => {
  canvas(t, () => 0);
  const clip = new Clip(), controller = new AbortController(), frames = [];
  clip.decode = () => controller.abort();
  await assert.rejects(trackClip(clip, seeds, {...options,signal:controller.signal,onFrame:f => frames.push(f)}), {name:'AbortError'});
  Clip.prototype.decode.call(clip);
  assert.deepEqual(frames, []);
});

test('decodes the first image after metadata and refuses a blank draw instead of reusing stale pixels', async t => {
  canvas(t, (x, y, i) => i === -20 ? 50 : null);
  const clip = new Clip(), frames = [], seeks = [];
  clip.readyState = 1;
  clip.decode = () => {
    seeks.push(clip.currentTime);
    clip.readyState = 2;
    Clip.prototype.decode.call(clip);
  };
  await assert.rejects(trackClip(clip, seeds, {startSeconds:0,endSeconds:1,hz:10,onFrame:f => frames.push(f)}), /No image/);
  assert.deepEqual(seeks, [0.001, 0, 0.1 + 1e-4]);
  assert.deepEqual(frames.map(f => f.t), [0]);
});

test('waits for presentation when seeked fires before the decoded image is ready', async t => {
  canvas(t, () => 50);
  const clip = new Clip();
  let presented = null;
  clip.requestVideoFrameCallback = callback => { clip.present = callback; return 1; };
  clip.decode = () => {
    Clip.prototype.decode.call(clip);
    queueMicrotask(() => { presented = clip.time; clip.present(); });
  };
  const frames = await trackClip(clip, seeds, {...options, onFrame: ({t}) => assert.ok(Math.abs(presented - t) <= 1.01e-4)});
  assert.equal(frames.length, 4);
});

test('cancels an outstanding presentation callback on a failed seek', async t => {
  canvas(t, () => 50);
  const clip = new Clip();
  let cancelled;
  clip.requestVideoFrameCallback = () => 12;
  clip.cancelVideoFrameCallback = id => { cancelled = id; };
  clip.decode = () => clip.dispatchEvent(new Event('error'));
  await assert.rejects(trackClip(clip, seeds, options), /decoded/);
  assert.equal(cancelled, 12);
});
