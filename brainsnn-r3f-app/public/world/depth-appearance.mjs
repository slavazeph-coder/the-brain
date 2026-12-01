// A camera-relative style edit of an aligned RGB review raster with read-only depth.
import {probeDepth} from './depth-sequence.mjs';

export const LIGHT_PRESETS = Object.freeze({
  neutral: {label: 'Original colours'},
  'warm-left': {label: 'Warm light from the left', direction: [-0.70, -0.28, -0.66], tint: [1.26, 1.02, 0.78]},
  'cool-right': {label: 'Cool light from the right', direction: [0.70, -0.28, -0.66], tint: [0.76, 1.04, 1.30]},
});

// Central differences on unprojected camera-space points. Keep holes, raster borders and
// depth breaks out of the normal estimate, rather than bridging surfaces at object edges.
function surfaceNormal(frame, x, y) {
  const z = frame.depth[y * frame.width + x];
  if (z === null) return null;
  const samples = [[x - 1, y], [x + 1, y], [x, y - 1], [x, y + 1]];
  const points = [];
  for (const [u, v] of samples) {
    const neighbour = frame.depth[v * frame.width + u];
    if (neighbour === null || Math.abs(neighbour - z) > 0.05 * z) return null;
    points.push(probeDepth(frame, u, v).position);
  }
  const [left, right, up, down] = points;
  const [ax, ay, az] = right.map((v, i) => v - left[i]);
  const [bx, by, bz] = down.map((v, i) => v - up[i]);
  const normal = [by * az - bz * ay, bz * ax - bx * az, bx * ay - by * ax];
  const length = Math.hypot(...normal);
  return length > 0 ? normal.map(v => v / length) : null;
}

const linear = Array.from({length: 256}, (_, i) => {
  const c = i / 255;
  return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
});
const srgb = c => Math.round(255 * (c <= 0.0031308 ? 12.92 * c : 1.055 * Math.min(c, 1) ** (1 / 2.4) - 0.055));

export function relightDepthFrame(frame, source, preset) {
  if (!Object.hasOwn(LIGHT_PRESETS, preset)) throw Error('Unknown lighting preset.');
  if (!(source instanceof Uint8ClampedArray) || source.length !== frame.width * frame.height * 4) {
    throw Error('Provide one RGBA pixel per depth sample.');
  }
  const {direction, tint} = LIGHT_PRESETS[preset];
  const rgba = new Uint8ClampedArray(source);
  const light = direction?.map(v => v / Math.hypot(...direction));
  let normalPixels = 0, changedPixels = 0;
  for (let y = 1; y < frame.height - 1; y++) {
    for (let x = 1; x < frame.width - 1; x++) {
      const i = 4 * (y * frame.width + x);
      if (!source[i + 3]) continue;
      const normal = surfaceNormal(frame, x, y);
      if (!normal) continue;
      normalPixels++;
      if (!light) continue;
      const diffuse = Math.max(0, normal[0] * light[0] + normal[1] * light[1] + normal[2] * light[2]);
      const gain = 0.4 + 0.85 * diffuse;
      for (let k = 0; k < 3; k++) rgba[i + k] = srgb(linear[source[i + k]] * gain * tint[k]);
      if (rgba[i] !== source[i] || rgba[i + 1] !== source[i + 1] || rgba[i + 2] !== source[i + 2]) changedPixels++;
    }
  }
  return {rgba, normalPixels, changedPixels};
}

export function geometryBytes(frame) {
  const {width, height, camera: {fx, fy, cx, cy}, depth} = frame;
  return new TextEncoder().encode(JSON.stringify([width, height, fx, fy, cx, cy, depth]));
}
