import test from 'node:test';
import assert from 'node:assert/strict';
import {
  anchorCorners, checkPoint, projectPoint, solvePose, worldToCamera,
} from '../../brainsnn-r3f-app/public/world/field-ar-pose.mjs';

const lens = {width:1280, height:960, fx:1000, fy:1000, cx:640, cy:480};
const marker = {center:[3,2,0], size:.2, yaw:0};
const corners = [[540,380],[740,380],[740,580],[540,580]];
const close = (actual, expected, eps = 1e-8) => {
  assert.equal(actual.length, expected.length);
  actual.forEach((v,i) => assert.ok(Math.abs(v - expected[i]) < eps, `${i}: ${v} vs ${expected[i]}`));
};

test('a 200 mm marker spanning 200 px at f = 1000 px is one metre from the camera', () => {
  const fit = solvePose(corners, lens, marker);
  close(fit.rotation, [1,0,0, 0,-1,0, 0,0,-1]);
  close(fit.translation, [-3,2,1]);
  close(worldToCamera([3,2,0], fit), [0,0,1]);
  close(projectPoint([3.2,2.1,.5], fit, lens), [1040,280,.5]);
  assert.equal(fit.minEdgePx, 200);
  assert.ok(fit.rmsPx < 1e-8 && fit.maxErrorPx < 1e-8);
  // Scale changes cannot be detected by the corners alone.
  const wrongSize = solvePose(corners, lens, {...marker, size:.4});
  close(worldToCamera([3,2,0], wrongSize), [0,0,2]);
  assert.ok(wrongSize.rmsPx < 1e-8);
  assert.ok(checkPoint([3.2,2.1,.5], [1040,280], wrongSize, lens).errorMm > 400);
});

test('signed wall yaw is right-handed about Y, with the target top along +Y', () => {
  const target = {center:[5,1,-2], size:2, height:1, yaw:90};
  const points = anchorCorners(target);
  close(points[0], [5,1.5,-1]);
  close(points[1], [5,1.5,-3]);
  close(points[2], [5,.5,-3]);
  close(points[3], [5,.5,-1]);
  close(anchorCorners({...target,yaw:-90})[0], points[1]);
  close(anchorCorners({...target,yaw:450})[2], points[2]);
});

// Independently projected door with a 7° pitch and 15° roll. Marked pixels
// need different horizontal and vertical focal lengths and an offset principal point.
const door = {center:[2.8,1.5,.4], size:.86, height:2.06, yaw:-27};
const camera = {...lens, fx:1048, fy:940, cx:637, cy:501};
const doorPixels = [
  [667.4214212382,167.7319073866], [918.8456267882,200.3473491376],
  [731.1517143063,780.2070559463], [516.2548687610,689.3761342296],
];

test('an oblique door recovers both camera axes and unseen points off the plane', () => {
  const fit = solvePose(doorPixels, camera, door);
  close(fit.rotation, [
    .9659258263,.2568898472,-.0315421071,
    .2588190451,-.9587259617,.1177167462,
    0,-.1218693434,-.9925461516,
  ]);
  close(fit.translation, [-2.8773102416,.5463089177,3.9798224758]);
  close(projectPoint([3,2,.7], fit, camera), [813.4874339762,342.6641356391,3.0413014828]);
  close(projectPoint([2.5,1.3,.2], fit, camera), [597.9924023911,493.3604385065,3.6228830990]);
  assert.equal(fit.ambiguityDeg, 0);
  assert.throws(() => solvePose(doorPixels, camera, {...door, height:door.size}), /fit/);
});

test('upright and rolled views preserve the survey origin and the printed corner order', () => {
  const center = [480123.25, 4, -4820600.75];
  for (const yaw of [-60, 0, 60]) for (const height of [.6, 1.2]) {
    const a = {center, size:.6, height, yaw};
    for (const roll of [-Math.PI, -Math.PI/2, -.52, 0, Math.PI/2]) {
      const c = Math.cos(roll), s = Math.sin(roll);
      // Independent camera at centre + [0,0,3], looking down the world Z axis.
      const raster = ([X,Y,Z]) => {
        const x = X-center[0], y = Y-center[1], depth = 3-(Z-center[2]);
        return [640+1000*(x*c+y*s)/depth, 480+1000*(x*s-y*c)/depth];
      };
      const fit = solvePose(anchorCorners(a).map(raster), lens, a);
      const nearby = [480123.09, 4.2, -4820600.2];
      close(projectPoint(nearby, fit, lens).slice(0,2), raster(nearby), 1e-5);
    }
  }
});

test('subpixel corner jitter retains a rigid fit and reports the actual pixel residuals', () => {
  const errors = [[.23,-.36],[.17,.28],[-.29,.14],[.31,-.18]];
  const taps = doorPixels.map((p,i) => p.map((v,k) => v + errors[i][k]));
  const fit = solvePose(taps, camera, door);
  const r = fit.rotation;
  const det = r[0]*(r[4]*r[8]-r[5]*r[7]) + r[1]*(r[5]*r[6]-r[3]*r[8]) + r[2]*(r[3]*r[7]-r[4]*r[6]);
  assert.ok(Math.abs(det - 1) < 1e-10);
  const residuals = anchorCorners(door).map((p,i) => checkPoint(p,taps[i],fit,camera).errorPx);
  close([fit.rmsPx, fit.maxErrorPx], [Math.hypot(...residuals)/2, Math.max(...residuals)]);
  assert.ok(fit.rmsPx > 0 && fit.rmsPx < .4);
  assert.ok(checkPoint([3,2,.7], [813.4874,342.6641], fit, camera).errorPx < 1);
});

test('a distant square can have two plausible tilts despite a tiny corner residual', () => {
  const a = {...marker, size:.16, yaw:30};
  const pixels = anchorCorners(a).map(([x,y,z]) => [640+1000*(x-3)/(5-z),480-1000*(y-2)/(5-z)]);
  const fit = solvePose(pixels,lens,a);
  assert.ok(fit.rmsPx < 1e-7);
  assert.ok(fit.ambiguityDeg > 55 && fit.ambiguityDeg < 65);
});

test('held-out click errors use separate focal lengths at the predicted depth', () => {
  const fit = solvePose(corners, lens, marker);
  const {errorPx,errorMm} = checkPoint([3,2,-1], [643,484], fit, {...lens,fy:500});
  // At 2 m, 3 horizontal pixels = 6 mm and 4 vertical pixels = 16 mm.
  close([errorPx,errorMm], [5,Math.hypot(6,16)]);
  assert.equal(projectPoint([3,2,1], fit, lens), null);
  assert.equal(projectPoint([3,2,5], fit, lens), null);
  close(projectPoint([4,2,0], fit, lens), [1640,480,1]);
  for (const p of [[4,2,0], [3,2,5], [3,NaN,0]]) {
    assert.throws(() => checkPoint(p, [640,480], fit, lens), /landmark/);
  }
  for (const tap of [[0,-1], [1280,100], [1,960], [NaN,3], [], null]) {
    assert.throws(() => checkPoint([3,2,0], tap, fit, lens), /landmark/);
  }
});

test('rejects missing, clipped, reversed, self-crossed, tiny, skewed and grazing targets', () => {
  for (const bad of [null, [], Array(4), corners.slice(0,3), [[NaN,10], ...corners.slice(1)],
    [[-3,10], ...corners.slice(1)], corners.toReversed(), [corners[0],corners[2],corners[1],corners[3]],
    [[100,100],[119,100],[119,119],[100,119]], [[100,100],[150,100],[200,100],[250,100]],
    [[100,100],[400,100],[110,120],[100,400]], [[100,100],[300,100],[700,300],[150,300]],
  ]) assert.throws(() => solvePose(bad, lens, marker));
  const a = {...marker, size:1, yaw:84};
  const grazing = anchorCorners(a).map(([x,y,z]) => [640+1000*(x-3)/(3-z),480-1000*(y-2)/(3-z)]);
  assert.throws(() => solvePose(grazing,lens,a), /fit/);
});

test('invalid lens and anchor fields cannot silently change the units or pose', () => {
  for (const patch of [{width:0}, {height:1.2}, {fx:0}, {fy:Infinity}, {cx:-10}, {cy:960}, {cy:'480'}]) {
    assert.throws(() => solvePose(corners, {...lens, ...patch}, marker), /camera/);
  }
  for (const patch of [{center:[1,2]}, {center:[1,1,1e8]}, {center:[1,NaN,1]}, {size:.049},
    {size:Infinity}, {yaw:'30'}, {height:null}, {height:-1}, {height:21}]) {
    assert.throws(() => solvePose(corners, lens, {...marker, ...patch}), /metric/);
    assert.throws(() => anchorCorners({...marker, ...patch}), /metric/);
  }
});
