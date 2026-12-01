import test from 'node:test';
import assert from 'node:assert/strict';
import {geometryBytes, relightDepthFrame} from '../../brainsnn-r3f-app/public/world/depth-appearance.mjs';
import {depthRange, authoredDepthSequence, exportDepthFramePLY} from '../../brainsnn-r3f-app/public/world/depth-sequence.mjs';

function sourcePixels(n) {
  const bytes = new Uint8ClampedArray(4 * n);
  for (let i = 0; i < bytes.length; i += 4) bytes.set([100, 140, 180, 255], i);
  return bytes;
}

test('lighting edits only RGB and retains the input geometry, missing mask and exact PLY', () => {
  const sequence = authoredDepthSequence(), frame = sequence.frames[0], range = depthRange(sequence);
  const original = structuredClone(frame), ply = exportDepthFramePLY(frame, range);
  const source = sourcePixels(frame.depth.length), bytes = source.slice();
  for (const preset of ['warm-left', 'cool-right']) {
    const edited = relightDepthFrame(frame, source, preset);
    assert.ok(edited.changedPixels > 0 && edited.changedPixels <= edited.normalPixels);
    assert.deepEqual(edited, relightDepthFrame(frame, source, preset));
    assert.deepEqual(frame, original);
    assert.deepEqual(geometryBytes(frame), geometryBytes(original));
    assert.equal(exportDepthFramePLY(frame, range), ply);
    assert.deepEqual(source, bytes);
    assert.notEqual(edited.rgba, source);
    for (let i = 0; i < frame.depth.length; i++) assert.equal(edited.rgba[4 * i + 3], source[4 * i + 3]);
  }
  const unchanged = relightDepthFrame(frame, source, 'neutral');
  assert.equal(unchanged.changedPixels, 0);
  assert.deepEqual(unchanged.rgba, bytes);
});

test('normal estimation skips holes, borders, transparent pixels and five-percent depth breaks', () => {
  const width = 9, height = 9;
  const frame = {width, height, depth: Array(81).fill(3), camera: {fx: 8, fy: 8, cx: 4, cy: 4}};
  const source = sourcePixels(81);
  frame.depth[20] = null;
  frame.depth[60] = 4;
  source[4 * 32 + 3] = 0;
  const edit = relightDepthFrame(frame, source, 'warm-left');
  for (const i of [0, 40 + 4, 20, 19, 21, 11, 29, 60, 59, 61, 51, 69, 32]) {
    assert.deepEqual(edit.rgba.slice(4 * i, 4 * i + 4), source.slice(4 * i, 4 * i + 4), `pixel ${i}`);
  }
  assert.equal(edit.normalPixels, 49 - 5 - 5 - 1);
  assert.equal(edit.changedPixels, edit.normalPixels);
  frame.depth.fill(null);
  assert.equal(relightDepthFrame(frame, source, 'warm-left').normalPixels, 0);
});

test('a tilted surface responds to light direction and to camera intrinsics', () => {
  const width = 9, height = 5, i = 4 * (2 * width + 4), source = sourcePixels(width * height);
  const frame = {width, height, depth: [], camera: {fx: 65, fy: 65, cx: 4, cy: 2}};
  const channel = (slope, preset) => {
    frame.depth = Array.from({length: width * height}, (_, p) => 3 / (1 + slope * (p % width - 4) / 65));
    return relightDepthFrame(frame, source, preset).rgba[i + 1];
  };
  assert.ok(channel(0.9, 'warm-left') > channel(-0.9, 'warm-left'));
  assert.ok(channel(0.9, 'cool-right') < channel(-0.9, 'cool-right'));
  const before = relightDepthFrame(frame, source, 'neutral');
  const key = geometryBytes(frame);
  const tiltedChannel = relightDepthFrame(frame, source, 'warm-left').rgba[i + 1];
  frame.camera.fx = 32;
  assert.notDeepEqual(geometryBytes(frame), key);
  assert.notEqual(relightDepthFrame(frame, source, 'warm-left').rgba[i + 1], tiltedChannel);
  assert.deepEqual(relightDepthFrame(frame, source, 'neutral').rgba, before.rgba);
  assert.throws(() => relightDepthFrame(frame, source.slice(1), 'neutral'), /RGBA pixel/);
  assert.throws(() => relightDepthFrame(frame, source, '__proto__'), /Unknown/);
});
