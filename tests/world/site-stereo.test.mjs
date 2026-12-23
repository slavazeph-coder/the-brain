import test from 'node:test';
import assert from 'node:assert/strict';
import { createSiteStereoSequence as convert } from '../../brainsnn-r3f-app/public/world/site-stereo.mjs';
import { reconstructSiteCapture, verifySiteCapture } from '../../brainsnn-r3f-app/public/world/site-capture.mjs';
import { decodeSiteVideo } from '../../brainsnn-r3f-app/public/world/site-video.mjs';

const rig = {
  width: 96, height: 60, fx: 100, fy: 105, cxLeft: 48, cxRight: 46, cy: 30,
  baselineMeters: .16, cellM: .1,
  cameraToWorld: [1,0,0,3, 0,-1,0,1.5, 0,0,-1,5, 0,0,0,1],
};
const world = {schema:'brainsnn.world.v1', name:'Fixture', width:6, depth:6,
  objects:[], start:{x:1,z:1}, provenance:'observed', mapReviewed:true, scaleReviewed:true};

// A frontoparallel textured chart at 2 m gives 8 px of corrected disparity.
// The displaced principal points add 2 px to the raw horizontal shift.
function pixel(x, y) {
  let seed = Math.imul(17891 * x + 3211 * y + 37, 0x9e3779b1);
  seed = Math.imul(seed ^ (seed >>> 15), 0x85ebca6b);
  return [seed & 255, seed >>> 8 & 255, seed >>> 16 & 255];
}
function chart(timeMs = 0, shift = 10, {width, height} = rig) {
  const rgba = new Uint8ClampedArray(width * height * 8);
  for (let y = 0; y < height; y++) for (let x = 0; x < width * 2; x++) {
    const u = x >= width ? x - width + shift : x;
    rgba.set([...pixel(u, y), 255], (2 * width * y + x) * 4);
  }
  return {timeMs, rgba};
}

test('rectified video preserves left optical rays and colour through reconstruction and deterministic replay', async () => {
  const frames = [chart(), chart(125)];
  frames[1].rgba = new Uint8Array(frames[1].rgba);
  const input = await convert(rig, frames);
  assert.equal(input.source, 'stereo-estimate');
  assert.deepEqual(input, await convert(rig, frames));
  assert.deepEqual(input.frames.map(f => f.timeMs), [0,125]);
  for (const f of input.frames) {
    assert.deepEqual(f.cameraToWorld, rig.cameraToWorld);
    assert.ok(f.depthM.includes(0));
    assert.ok(f.depthM.filter(Boolean).length > 200);
    f.depthM.forEach((d,k) => {
      if (!d) return;
      assert.equal(d, 2);
      const x = (k % f.width - f.cx) * rig.fx / f.fx + rig.cxLeft;
      const y = (Math.floor(k / f.width) - f.cy) * rig.fy / f.fy + rig.cy;
      assert.deepEqual(f.rgb.slice(3*k,3*k+3), pixel(x, y));
    });
  }
  const report = reconstructSiteCapture(world, input);
  assert.equal(report.source, 'stereo-estimate');
  assert.equal(report.objects.length, 1);
  assert.equal(report.objects[0].observedFrames, 2);
  assert.equal(report.objects[0].guard.z, 3);
  assert.ok(report.frames.every(f => f.foreground > 200 && f.missingDepth > 0 && !f.outside));
  assert.equal(report.world.scaleReviewed, false);
  assert.equal(report.world.mapReviewed, false);
  assert.equal(report.physicalValidated, false);
  assert.equal(report.hardwareCommands, false);
  assert.ok(verifySiteCapture(report, world, input));
});

test('fixed pose carries through and out-of-map estimates count as outside image samples', async () => {
  const cameraToWorld = [...rig.cameraToWorld];
  cameraToWorld[3] = .1;
  const input = await convert({...rig, cameraToWorld}, [chart()]);
  cameraToWorld[3] = 5;
  const [f] = reconstructSiteCapture(world, input).frames;
  assert.ok(f.outside > 0 && f.foreground > 0);
});

test('rejects missing correspondence, reversed views and textureless frames without fabricating depth', async () => {
  const flat = chart(20);
  flat.rgba.fill(255);
  await assert.rejects(convert(rig, [chart(), flat]), /No reliable stereo depth.*20 ms/);
  await assert.rejects(convert(rig, [chart(0,-10)]), /No reliable stereo depth/);
  await assert.rejects(convert({...rig, baselineMeters: 20}, [chart()]), /within 200 m/);
});

test('requires strict framing, calibrated intrinsics, rigid pose and bounded times', async () => {
  const frame = chart();
  for (const invalid of [{width:961}, {height:23}, {baselineMeters:0}, {cxRight:undefined},
    {fy:NaN}, {cellM:.51}, {cameraToWorld:[-1,...rig.cameraToWorld.slice(1)]}, {fxx:100}]) {
    await assert.rejects(convert({...rig,...invalid}, [frame]));
  }
  for (const frames of [[], [frame,frame], Array(9).fill(frame), [{...frame,timeMs:-1}],
    [{...frame,timeMs:1.5}], [{...frame, cameraToWorld:rig.cameraToWorld}],
    [{timeMs:0,rgba:frame.rgba.subarray(4)}], [{timeMs:0,rgba:[...frame.rgba]}]]) {
    await assert.rejects(convert(rig, frames));
  }
});

test('eight frames fit the capture budget and appending frames leaves earlier rays unchanged', async () => {
  const large = {...rig, width:240, height:180, cxLeft:120, cxRight:118, cy:90};
  const {rgba} = chart(0,10,large);
  const frames = Array.from({length:8}, (_,timeMs) => ({timeMs,rgba}));
  const sequence = await convert(large, frames);
  assert.ok(sequence.frames.reduce((n,f) => n + f.depthM.length,0) <= 20000);
  assert.deepEqual(sequence.frames[0], (await convert(large, [frames[0]])).frames[0]);
  assert.equal(reconstructSiteCapture(world, sequence).frames.length, 8);
});

test('a frame is copied once the browser presents it, not at the seeked event', async t => {
  // Chromium can fire seeked while the video still shows nothing, or the picture before. Here the new picture only
  // arrives with the presentation callback.
  let showing = 0, copied = 0;
  class Video extends EventTarget {
    videoWidth = 80; videoHeight = 24; duration = 3;
    set src(url) { queueMicrotask(() => this.dispatchEvent(new Event('loadedmetadata'))); }
    set currentTime(seconds) { this.next = 10 * Math.ceil(seconds); queueMicrotask(() => this.dispatchEvent(new Event('seeked'))); }
    requestVideoFrameCallback(done) { return setTimeout(() => { showing = this.next; done(); }, 2); }
    cancelVideoFrameCallback(id) { clearTimeout(id); }
    removeAttribute() {}
    load() {}
  }
  const canvas = { getContext: () => ({ drawImage() { copied = showing; },
    getImageData: (x, y, width, height) => ({ data: new Uint8ClampedArray(width * height * 4).fill(copied) }) }) };
  const browser = { document: { createElement: tag => tag === 'video' ? new Video() : canvas },
    requestAnimationFrame: done => setTimeout(done, 40), cancelAnimationFrame: clearTimeout };
  Object.assign(globalThis, browser);
  t.after(() => { for (const name of Object.keys(browser)) delete globalThis[name]; });
  const frames = await decodeSiteVideo(new File(['clip'], 'stereo.webm'), { width: 40, height: 24 }, 3, new AbortController().signal);
  assert.deepEqual(frames.map(({ timeMs, rgba }) => [timeMs, rgba[0]]), [[500, 10], [1500, 20], [2500, 30]]);
});
