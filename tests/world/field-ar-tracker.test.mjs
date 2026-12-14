import test from 'node:test';
import assert from 'node:assert/strict';
import {createTracker} from '../../brainsnn-r3f-app/public/world/field-ar-tracker.mjs';

const corners = [[67,47],[253,47],[253,193],[67,193]];

// Rasterize a window and its dark trim independently of the matching code.
// Antialias by integrating the overlap with the one-pixel boundary.
function windowFrame({width=320,height=240,dx=0,dy=0,angle=0,scale=1,gain=1,bias=0,noise=0} = {}) {
  const data = new Uint8ClampedArray(width*height*4);
  const c = Math.cos(angle), s = Math.sin(angle);
  const cover = d => Math.min(1,Math.max(0,d+.5));
  let seed = 27;
  for (let y=0; y<height; y++) for (let x=0; x<width; x++) {
    const u = x+.5-dx-width/2, v = y+.5-dy-height/2;
    const a = 93-Math.abs(u*c+v*s)/scale, b = 73-Math.abs(v*c-u*s)/scale;
    const luma = 205 - 180*cover(a)*cover(b) + 108*cover(a-6)*cover(b-6);
    seed = (Math.imul(seed,1664525)+1013904223) >>> 0;
    const p = 4*(y*width+x);
    data[p] = data[p+1] = data[p+2] = luma*gain+bias+noise*(seed/2**32-.5);
    data[p+3] = 255;
  }
  const expected = corners.map(([x,y]) => [
    width/2 + dx + scale*((x-160)*c-(y-120)*s),
    height/2 + dy + scale*((x-160)*s+(y-120)*c),
  ]);
  return {width,height,data,expected};
}

function check(hit, frame, tolerance) {
  assert.ok(hit);
  assert.ok(hit.confidence >= .84 && hit.confidence <= 1);
  assert.equal(hit.corners.length,4);
  for (let i=0; i<4; i++) {
    const [x,y] = hit.corners[i], [a,b] = frame.expected[i];
    assert.ok(Math.hypot(x-a,y-b) < tolerance,`Corner ${i} expected ${a},${b}, got ${x},${y}`);
  }
}

test('a window translates, changes exposure and turns without accumulating drift', () => {
  const first = windowFrame(), next = createTracker(first,corners);
  check(next(first),first,.001);
  for (let i=1; i<=16; i++) {
    const t = Math.sin(i*Math.PI/16);
    const frame = windowFrame({dx:32*t,dy:15*t,angle:.045*t,scale:1+.03*t,gain:.78,bias:27,noise:9});
    check(next(frame),frame,.75);
  }
  check(next(first),first,.001);
});

test('small valid steps cannot walk the registration beyond its original scale limit', () => {
  const next = createTracker(windowFrame(),corners);
  for (let step=1; step<=14; step++) {
    const frame = windowFrame({scale:1+.015*step});
    check(next(frame),frame,.75);
  }
  assert.equal(next(windowFrame({scale:1.225})),null);
});

test('subpixel taps and returned observations are independent of caller mutations', () => {
  const first = windowFrame(), taps = corners.map(([x,y])=>[x+.3,y-.2]);
  const next = createTracker(first,taps);
  first.data.fill(0);
  taps[0].fill(0);
  const shifted = windowFrame({dx:7,dy:-5});
  shifted.expected = shifted.expected.map(([x,y])=>[x+.3,y-.2]);
  const hit = next(shifted);
  check(hit,shifted,.001);
  hit.corners[1].fill(0);
  check(next(shifted),shifted,.001);
});

test('a missing or inconsistent corner ends tracking without extrapolation or reacquisition', () => {
  const first = windowFrame();
  for (const mode of ['occlusion','outlier','jump','exposure','resize','missing']) {
    const next = createTracker(first,corners);
    const frame = windowFrame({dx:mode === 'jump' ? 22 : 2, gain:mode === 'exposure' ? .04 : 1});
    if (mode === 'occlusion' || mode === 'outlier') {
      const other = windowFrame({dx:12});
      for (let j=20;j<76;j++) {
        const p = 4*(j*320+43);
        if (mode === 'occlusion') frame.data.fill(255,p,p+4*52);
        else frame.data.set(other.data.subarray(p,p+4*52),p);
      }
    }
    const sample = mode === 'resize' ? windowFrame({width:321}) : mode === 'missing' ? null : frame;
    assert.equal(next(sample),null,mode);
    assert.equal(next(first),null,mode);
  }
});

test('flat, linear, repeating and low contrast patches cannot initialize tracking', () => {
  assert.throws(() => createTracker(windowFrame({gain:.03}),corners), /high-contrast/);
  for (const kind of ['blank','edge','checkerboard','odd period']) {
    const frame = windowFrame();
    for (let y=0; y<240; y++) for (let x=0; x<320; x++) {
      const light = kind === 'blank' || (kind === 'edge' ? x<67 :
        kind === 'odd period' ? (x%9<4) !== (y%9<4) : (Math.floor(x/4)+Math.floor(y/4))%2);
      const p = 4*(y*320+x);
      frame.data.fill(light ? 225 : 30,p,p+3);
    }
    assert.throws(() => createTracker(frame,corners),/high-contrast|repeated patterns/);
  }
});

test('invalid frames, reversed coordinates, duplicate taps and border crops fail before tracking', () => {
  const first = windowFrame();
  assert.throws(()=>createTracker(undefined,corners),/camera frame/);
  assert.throws(()=>createTracker({...first,data:new Uint8Array(55)},corners),/camera frame/);
  for (const taps of [[],corners.slice().reverse(),[corners[0],...corners.slice(0,3)],
    [[0,0],...corners.slice(1)],[[NaN,42],...corners.slice(1)]]) {
    assert.throws(()=>createTracker(first,taps),/Mark four corners/);
  }
});

test('the full camera raster can be reused by callers without tracking overlays', () => {
  const first = windowFrame({width:1280,height:720});
  const original = first.data.slice();
  const next = createTracker(first,first.expected);
  check(next(first),first,.001);
  const frame = windowFrame({width:1280,height:720,dx:23,dy:-18});
  check(next(frame),frame,.001);
  assert.deepEqual(first.data,original);
});
