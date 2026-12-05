import test from 'node:test';
import assert from 'node:assert/strict';
import { panoramaAngles, panoramaPointAt, renderShelfPanorama } from '../../brainsnn-r3f-app/public/world/shelf-panorama.mjs';

const near = (actual, expected) => assert.ok(Math.abs(actual - expected) < 1e-12, `${actual} differs from ${expected}`);
const center = { u: 0.5, v: 0.5, fovDeg: 90 };

test('center, horizontal FOV and aspect produce camera-relative rectilinear rays', () => {
  assert.deepEqual(panoramaAngles(0.25, 0), { yawDeg: -90, pitchDeg: 90 });
  assert.deepEqual(panoramaPointAt(center, 0.5, 0.5, 200, 100), { u: 0.5, v: 0.5 });
  near(panoramaPointAt(center, 1, 0.5, 200, 100).u, 0.625);
  near(panoramaPointAt(center, 0, 0.5, 200, 100).u, 0.375);
  near(panoramaPointAt(center, 0.5, 0, 200, 100).v, 0.5 - Math.atan(0.5) / Math.PI);
  // A planar crop at quarter width would incorrectly turn 22.5 degrees.
  near(panoramaPointAt(center, 0.75, 0.5, 200, 100).u, 0.5 + Math.atan(0.5) / (2 * Math.PI));
});

test('view rays cross the 360 seam and both poles without clipping or flipping top and bottom', () => {
  near(panoramaPointAt({ ...center, u: 0.99 }, 1, 0.5, 100, 100).u, 0.115);
  near(panoramaPointAt({ ...center, u: 0.01 }, 0, 0.5, 100, 100).u, 0.885);
  for (const [pitchV, edgeV, expectedV] of [[0, 0, 0.25], [1, 1, 0.75]]) {
    const ray = panoramaPointAt({ ...center, v: pitchV, u: 0.25 }, 0.5, edgeV, 100, 100);
    near(ray.u, 0.75);
    near(ray.v, expectedV);
  }
  assert.deepEqual(panoramaPointAt({ ...center, u: 0 }, 0.5, 0.5, 101, 101),
    panoramaPointAt({ ...center, u: 1 }, 0.5, 0.5, 101, 101));
});

function inMemorySurface(width, height, sourcePixels) {
  let output;
  const context = {
    drawImage() {},
    getImageData: () => ({ width, height, data: sourcePixels }),
    createImageData: (w, h) => ({ width: w, height: h, data: new Uint8ClampedArray(w * h * 4) }),
    putImageData: data => { output = data; },
  };
  return { width, height, getContext: () => context, output: () => output };
}

test('renderer interpolates across the source seam and samples the nearest polar row', () => {
  const media = { naturalWidth: 8, naturalHeight: 4 };
  const pixels = new Uint8ClampedArray(8 * 4 * 4);
  for (let row = 0; row < 4; row++) {
    for (let col = 0; col < 8; col++) pixels.set([col * 30, row * 70, 4, 255], 4 * (row * 8 + col));
  }
  const previous = globalThis.document;
  globalThis.document = { createElement: () => inMemorySurface(8, 4, pixels) };
  try {
    for (const [v, expectedGreen] of [[0, 0], [0.5, 105], [1, 210]]) {
      const canvas = inMemorySurface(3, 3);
      const result = renderShelfPanorama(media, canvas, { u: 0, v, fovDeg: 90 });
      assert.equal(result.width, 3);
      assert.equal(result.yawDeg, -180);
      assert.deepEqual([...canvas.output().data.slice(16, 20)], [105, expectedGreen, 4, 255]);
    }
    const large = inMemorySurface(1280, 720);
    const result = renderShelfPanorama(media, large, center);
    assert.deepEqual([result.width, result.height, large.width, large.height], [640, 360, 640, 360]);
  } finally {
    if (previous === undefined) delete globalThis.document;
    else globalThis.document = previous;
  }
});

test('malformed frame locations, source sizes and FOV are rejected before sampling', () => {
  assert.throws(() => panoramaAngles(null, 0.5), /inside/);
  assert.throws(() => panoramaPointAt({ ...center, fovDeg: 170 }, 0.5, 0.5, 10, 10), /horizontal view/);
  assert.throws(() => panoramaPointAt(center, 1.1, 0.5, 10, 10), /inside/);
  assert.throws(() => renderShelfPanorama({ videoWidth: 0, videoHeight: 0 }, {}, center), /dimensions/);
  assert.throws(() => renderShelfPanorama({ naturalWidth: 40000, naturalHeight: 20000 }, {}, center), /dimensions/);
});
