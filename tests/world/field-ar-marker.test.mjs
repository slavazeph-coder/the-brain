import assert from 'node:assert/strict';
import test from 'node:test';
import {detectMarker, markerGrid, markerSVG} from '../../brainsnn-r3f-app/public/world/field-ar-marker.mjs';
import {solvePose} from '../../brainsnn-r3f-app/public/world/field-ar-pose.mjs';

function blank(width = 320, height = 260) {
  return {width,height,data:new Uint8ClampedArray(width*height*4).fill(255)};
}

// Inverse rasterization of a plane tilted about its vertical axis, followed
// by camera roll. No detector transforms are reused in this reference.
function draw(frame, {grid = markerGrid(), angle = 0, tilt = 0, side = 130,
  cx = frame.width/2, cy = frame.height/2, light, blur = 0} = {}) {
  const c = Math.cos(angle), s = Math.sin(angle), scale = Math.cos(tilt);
  const perspective = Math.sin(tilt)*.55;
  function tone(x,y) {
    const u = ((x-cx)*c+(y-cy)*s)/side, v = ((y-cy)*c-(x-cx)*s)/side;
    const z = scale/(scale-perspective*u);
    const ink = grid[Math.floor(8*(v*z+.5))]?.[Math.floor(8*(u*z/scale+.5))];
    return ink ? 12 : 239;
  }
  const offsets = blur ? [-blur,0,blur] : [0];
  for (let j = 0; j < frame.height; j++) for (let i = 0; i < frame.width; i++) {
    let gray = tone(i+.5, j+.5);
    if (blur) {
      gray = 0;
      for (const dx of offsets) for (const dy of offsets) gray += tone(i+.5+dx, j+.5+dy);
      gray /= offsets.length**2;
    }
    if (light) gray = light(i,j,gray);
    const p = (j*frame.width+i)*4;
    frame.data[p] = frame.data[p+1] = frame.data[p+2] = Math.min(frame.data[p],gray);
  }
  return [[-.5,-.5],[.5,-.5],[.5,.5],[-.5,.5]].map(([u,v]) => [
    cx + side*(scale*c*u-s*v)/(1+perspective*u),
    cy + side*(scale*s*u+c*v)/(1+perspective*u),
  ]);
}

function check(options, tolerance = 1) {
  const frame = blank();
  const expected = draw(frame,options);
  const hit = detectMarker(frame);
  assert.ok(hit, JSON.stringify(options));
  assert.ok(hit.confidence > 0 && hit.confidence <= 1);
  assert.equal(hit.corners.length, 4);
  hit.corners.forEach(([x,y],i) => {
    const error = Math.hypot(x-expected[i][0],y-expected[i][1]);
    assert.ok(error < tolerance, `corner ${i} off by ${error} px for ${JSON.stringify(options)}`);
  });
  const {width,height} = frame;
  const {side,tilt,cx=width/2,cy=height/2} = options;
  const camera = {width,height,cx,cy,fx:side/.55,fy:side/.55};
  const pose = solvePose(hit.corners,camera,{size:.16,yaw:tilt*180/Math.PI,center:[0,0,0]});
  assert.ok(pose.rmsPx < .5);
  assert.ok(Math.abs(pose.translation[2] - .16/.55) < .005);
}

test('printed target has a physical A4 size and the same cells as the recognizer', () => {
  const svg = markerSVG();
  assert.match(svg, /width="210mm" height="297mm" viewBox="0 0 210 297"/);
  assert.match(svg, /translate\(25 68.5\) scale\(20\)/);
  assert.match(markerSVG(80), /translate\(65 108.5\) scale\(10\)/);
  for (const n of [59,171,Infinity,NaN,'90',null]) assert.throws(() => markerSVG(n));
  const cells = [...svg.matchAll(/M(\d) (\d)h1v1h-1z/g)].map(m => m[2] + m[1]);
  assert.deepEqual(cells, markerGrid().flatMap((row,y) => row.flatMap((ink,x) => ink ? [String(y)+x] : [])));
});

test('rotation and perspective preserve the printed corner order and subpixel fit', () => {
  for (let i = 0; i < 16; i++) check({angle:i*Math.PI/8,tilt:i%2 ? -.56 : .52,side:124});
  check({cx:102, cy:158, side:55, angle:.14, tilt:.36});
  check({side:66, angle:2.22, tilt:-.77, blur:.65});
  check({side:106, angle:-.69, tilt:-.41, blur:.65});
});

test('blur, shadows, glare and deterministic sensor noise', () => {
  let state = 29219;
  check({side:145, tilt:.61, angle:-.37, blur:1.2, light(x,y,v) {
    state = (Math.imul(1664525,state)+1013904223) >>> 0;
    const glare = 108*Math.exp(-((x-124)**2+(y-144)**2)/600);
    return v*(.35+.6*y/260)+glare+14*(state/2**32-.5);
  }});
});

test('wrong or incomplete targets, ambiguous matches and blank frames are rejected', () => {
  const reject = (...cases) => {
    const frame = blank();
    for (const options of cases) draw(frame,options);
    assert.equal(detectMarker(frame), null, JSON.stringify(cases));
  };
  reject();
  reject({side:20});
  reject({cx:54});
  reject({grid:markerGrid().map(row => row.reverse())});
  for (let bit = 0; bit < 64; bit++) {
    const grid = markerGrid(), frame = blank(128,128);
    grid[Math.floor(bit/8)][bit%8] ^= 1;
    draw(frame, {grid,side:84});
    assert.equal(detectMarker(frame),null,`Incorrect cell ${bit} must invalidate the target`);
  }
  reject({light:(x,y,v) => v/12+80});
  reject({cx:78, side:86}, {cx:240, side:86, angle:.42});
  const noise = blank();
  let state = 37;
  for (let i = 0; i < noise.data.length; i+=4) {
    state = (Math.imul(state,22695477)+1) >>> 0;
    noise.data.fill(state>>>24,i,i+3);
  }
  assert.equal(detectMarker(noise),null);
});

test('malformed input and excessive working sets are refused without touching frame bytes', () => {
  for (const frame of [undefined, {}, {width:640,height:480,data:new Uint8Array(22)},
    {width:64,height:64,data:new Int8Array(64*64*4)},
    {width:9e8,height:9e8}, {width:-3,height:20}]) assert.equal(detectMarker(frame),null);
  const frame = blank(1280,720);
  draw(frame,{angle:1.24, tilt:-.48, side:96});
  const copy = frame.data.slice();
  assert.ok(detectMarker(frame));
  assert.deepEqual(frame.data,copy);
});
