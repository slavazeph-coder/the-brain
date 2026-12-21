import test from 'node:test';
import assert from 'node:assert/strict';
import { reviewCartTrack } from '../../brainsnn-r3f-app/public/connect/replay/clip.mjs';

const frames = xs => xs.map((x, i) => ({
  t: i / 5,
  observations: [{ id: 'cart', keypoints: [x === null ? null : [x, 64, 0.9]] }],
}));
const review = xs => reviewCartTrack(frames(xs), 320, 192);
const pause = [60, 64, 65, 63, 64, 64, 64, 68];

test('cart review finds separate waits bracketed by motion and preserves image coordinates and times', () => {
  const result = review([...pause, 72, 72, 72, 72, 72, 72, 72, 77]);
  assert.equal(result.lostAt, null);
  assert.deepEqual(result.samples[1], { t: 0.2, x: 64, y: 64 });
  assert.deepEqual(result.pauses, [{ first: 1, last: 6, duration: 1 }, { first: 8, last: 14, duration: 1.2 }]);
  assert.deepEqual(reviewCartTrack(frames(pause.map(x => 3 * x)), 3840, 2160).pauses, [result.pauses[0]]);
});

test('partial or short stops, slow drift and a stationary view do not offer a clearance estimate', () => {
  for (const xs of [pause.slice(1), pause.slice(0, -1), pause.slice(0, 5).concat(68),
    Array.from({ length: 30 }, (_, i) => 60 + 0.3 * i), Array(12).fill(60)]) {
    assert.deepEqual(review(xs).pauses, []);
  }
});

test('losing the mark invalidates every wait, even if the corner appears again', () => {
  const result = review([...pause, null, ...pause]);
  assert.equal(result.lostAt, 1.6);
  assert.deepEqual(result.samples, review(pause).samples);
  assert.deepEqual(result.pauses, []);
  assert.deepEqual(review([]), { samples: [], lostAt: 0, pauses: [] });
});

test('hold at the first missing, untrusted, out-of-bounds or mistimed sample', () => {
  for (const bad of [[64, 64, 0.59], [64, 64, 1.1], [NaN, 64, 1], [64, -1, 1], [320, 64, 1], []]) {
    const data = frames(pause);
    data[2].observations[0].keypoints[0] = bad;
    assert.equal(reviewCartTrack(data, 320, 192).lostAt, 0.4);
  }
  for (const frame of [null, { t: 0.4 }, { ...frames([60])[0], t: 0.6 }]) {
    const data = frames(pause);
    data[2] = frame;
    assert.equal(reviewCartTrack(data, 320, 192).lostAt, 0.4);
  }
});
