import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { analyzeTaskVideo, reviewTaskFrames } from '../../brainsnn-r3f-app/public/connect/replay/task-video.mjs';

// A bright vertical stripe travels across a dark field, in source image space.
const stripe = (x, exposure = 0) => Uint8Array.from({length: 256}, (_, i) =>
  exposure + (i % 16 === x ? 170 : 20));
const review = positions => reviewTaskFrames(positions.map(x => stripe(x)), (positions.length - 1) / 2);

test('a bracketed stop proposes a timestamp for review and preserves the full clip timeline', () => {
  const result = review([0, 1, 2, 2, 2, 2, 2, 3, 4]);
  assert.deepEqual(result, {
    durationSec: 4, sampleCount: 9, motionFraction: 0.5, reviewRequired: true, handoffSec: 2,
    phases: [
      {kind:'motion', startSec:0, endSec:10/9},
      {kind:'pause', startSec:10/9, endSec:26/9},
      {kind:'motion', startSec:26/9, endSec:4},
    ],
  });
  assert.ok(Math.abs(review([0, 1, 2, 2, 2, 3, 4, 4, 4, 4, 5, 6]).handoffSec - 11/3) < 1e-9);
});

test('continuous motion, partial holds, isolated changes and momentary stops do not imply a handoff', () => {
  for (const xs of [[0,1,2,3,4], [0,0,0,1,2], [0,1,2,2,2], [0,1,1,1,2,3], [0,1,2,2,3,4]]) {
    assert.equal(review(xs).handoffSec, null);
  }
  assert.equal(review([0,1,2,3,4]).motionFraction, 1);
});

test('rejects blank or static captures, exposure swings, one-off cuts and missing frames', () => {
  assert.throws(() => review([2,2,2,2,2]), /No sustained motion/);
  assert.throws(() => review([1,1,1,7,7]), /No sustained motion/);
  assert.throws(() => reviewTaskFrames([0,30,0,30,0].map(v => stripe(2,v)), 2), /No sustained motion/);
  assert.throws(() => reviewTaskFrames([stripe(1), stripe(2), new Uint8Array(256)], 2), /contrast/);
  assert.throws(() => reviewTaskFrames([stripe(1), stripe(2), stripe(3).slice(5)], 2), /size/);
  assert.throws(() => reviewTaskFrames(Array(122).fill(stripe(0)), 180), /samples/);
  for (const seconds of [NaN, Infinity, -1, 0, 1.99, 181]) {
    assert.throws(() => reviewTaskFrames([], seconds), /2–180/);
  }
});

test('invalid files and playlist content never reach the browser media element', async () => {
  await assert.rejects(analyzeTaskVideo(new Blob()), /128 MiB/);
  await assert.rejects(analyzeTaskVideo(new Blob(['#EXTM3U\nhttps://example.com/media'], {type:'video/mp4'})), /MP4/);
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(analyzeTaskVideo(null, {signal:controller.signal}), {name:'AbortError'});
});

// Drive the actual browser sampler's seek events without shipping a media file.
function mockDecoder(t, duration = 2, atTime = time => stripe(Math.floor(time * 4) % 16), failAt = () => false) {
  const video = new EventTarget();
  Object.assign(video, {
    videoWidth: 64, videoHeight: 96, duration, readyState: 2,
    style: {}, setAttribute() {},
    remove() { this.mounted = false; },
    removeAttribute() { delete this.url; },
    load() { this.released = true; },
  });
  let position;
  Object.defineProperty(video,'src',{set(url) {
    this.url = url;
    this.error = null;
    position = undefined;
    queueMicrotask(() => this.dispatchEvent(new Event('loadedmetadata')));
  }});
  Object.defineProperty(video,'currentTime',{
    get() { return position; },
    set(t) {
      assert.ok(t > 0.1 && t < duration - 0.1, 'seek within clip edges for WebKit HEVC');
      position = t;
      if (failAt(t)) {
        this.error = {code: 2};
        queueMicrotask(() => this.dispatchEvent(new Event('error')));
        return;
      }
      queueMicrotask(() => this.dispatchEvent(new Event('seeked')));
    },
  });
  const canvas = {getContext: () => ({
    clearRect() {}, drawImage(target) { assert.equal(target.mounted, true); },
    getImageData() {
      const pixels = atTime(position);
      const data = Uint8ClampedArray.from({length:pixels.length * 4}, (_, i) => i % 4 === 3 ? 255 : pixels[i >> 2]);
      return {data};
    },
  })};
  globalThis.document = {
    body: {append(target) { target.mounted = true; }},
    createElement: name => name === 'video' ? video : canvas,
  };
  t.after(() => { delete globalThis.document; });
  t.mock.method(URL, 'revokeObjectURL');
  return {video, canvas};
}
const localMovie = () => new Blob(['0000ftypqt  ', new Uint8Array(1024 * 1024), 'tail']);

test('a transient local range error reopens the same movie once and retries the missing sample', async t => {
  const attempts = [];
  mockDecoder(t, 4, undefined, time => {
    if (time <= 3.8) return false;
    attempts.push(time);
    return attempts.length === 1;
  });
  const file = localMovie();
  const result = await analyzeTaskVideo(file);
  assert.equal(result.sampleCount, 17);
  assert.equal(attempts.length, 2);
  assert.equal(attempts[0], attempts[1]);
  assert.equal(result.sha256, createHash('sha256').update(new Uint8Array(await file.arrayBuffer())).digest('hex'));
  assert.equal(URL.revokeObjectURL.mock.callCount(), 2);
});

test('a persistent local read failure stops the analysis and releases both handles', async t => {
  const {video} = mockDecoder(t, 4, undefined, time => time > 3.8);
  await assert.rejects(analyzeTaskVideo(localMovie()), /could not be decoded/);
  assert.equal(video.mounted, false);
  assert.equal(URL.revokeObjectURL.mock.callCount(), 2);
});

test('interleaved seeks recover a known pause despite short forward seeks drifting to the next keyframe', async t => {
  let requested, decoded;
  mockDecoder(t, 120, time => {
    // Model a two-second GOP on a decoder reporting seeked at the requested
    // time while advancing by a full GOP and eventually repeating one frame.
    decoded = time > requested && time - requested < 2 ? Math.min(116, decoded + 2) : time;
    requested = time;
    return stripe(decoded >= 66 && decoded < 74 ? 15 : Math.floor(decoded * 3) % 15);
  });
  const review = await analyzeTaskVideo(localMovie());
  assert.ok(requested > 119);
  assert.deepEqual(review.phases.map(p => p.kind), ['motion', 'pause', 'motion']);
  assert.ok(Math.abs(review.handoffSec - 70) < 0.5);
  assert.equal(review.phases.at(-1).endSec, 120);
});

test('an even sample count reads each time bin exactly once', async t => {
  const bins = [];
  mockDecoder(t, 2.25, time => {
    const bin = Math.floor(time * 10 / 2.25);
    bins.push(bin);
    return stripe(bin);
  });
  const review = await analyzeTaskVideo(localMovie());
  assert.equal(bins.at(-1), 9);
  assert.deepEqual(bins.sort((a,b) => a-b), [0,1,2,3,4,5,6,7,8,9]);
  assert.deepEqual(review.phases, [{kind:'motion', startSec:0, endSec:2.25}]);
});

test('an odd sample count never seeks back after the last HEVC frame', async t => {
  const bins = [];
  mockDecoder(t, 4, time => {
    const bin = Math.floor(time * 17 / 4);
    bins.push(bin);
    return stripe(bin % 16);
  });
  const review = await analyzeTaskVideo(localMovie());
  assert.equal(bins.at(-1), 16);
  assert.deepEqual(bins.sort((a,b) => a-b), Array.from({length:17}, (_,i) => i));
  assert.equal(review.handoffSec, null);
});

test('caps seeks for long clips, binds all original bytes, reports progress and releases the decoder', async t => {
  const {video, canvas} = mockDecoder(t, 180);
  const file = localMovie(), progress = [];
  const result = await analyzeTaskVideo(file, {onProgress: n => progress.push(n)});
  assert.equal(result.sha256, createHash('sha256').update(new Uint8Array(await file.arrayBuffer())).digest('hex'));
  assert.equal(result.width, 64);
  assert.equal(result.height, 96);
  assert.equal(result.sampleCount, 121);
  assert.equal(progress.at(-1), 1);
  assert.ok(progress.every((n, i) => !i || n >= progress[i-1]));
  assert.ok(video.playsInline && video.muted && video.released);
  assert.equal(video.mounted, false);
  assert.equal(video.url, undefined);
  assert.equal(URL.revokeObjectURL.mock.callCount(), 1);
  assert.equal(canvas.width, 0);
});

test('cancelling during analysis or rejecting invalid metadata releases local resources', async t => {
  const {video} = mockDecoder(t);
  const controller = new AbortController();
  await assert.rejects(analyzeTaskVideo(localMovie(), {
    signal:controller.signal, onProgress: () => controller.abort(),
  }), {name:'AbortError'});
  assert.ok(video.released);
  assert.equal(video.mounted, false);
  video.duration = Infinity;
  await assert.rejects(analyzeTaskVideo(localMovie()), /2–180/);
  assert.equal(URL.revokeObjectURL.mock.callCount(), 2);
});
