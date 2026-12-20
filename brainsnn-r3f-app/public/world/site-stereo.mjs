/** Fixed, synchronized rectified stereo. All calibration is for the full
 * resolution of one eye. No rectification, pose estimation or hole filling. */
import { estimateStereoDepth, MAX_STEREO_WIDTH, MAX_STEREO_HEIGHT } from './stereo-depth-data.mjs';
import { validateSiteCameraPose } from './site-capture.mjs';

const MAX_FRAMES = 8;
const PIXELS_PER_FRAME = 20000 / MAX_FRAMES;
const inRange = (n, low, high) => Number.isFinite(n) && n >= low && n <= high;
const only = (obj, keys) => obj && typeof obj === 'object' && !Array.isArray(obj) &&
  Object.keys(obj).every(k => keys.includes(k));

// Preserve the exact rays tested by the matcher. Its regular sample grid can
// start off centre. Include missing edge cells to keep the principal point
// inside the new raster even for asymmetric calibration.
function axis(size, principal, firstMatch, step) {
  const offset = firstMatch % step;
  const origin = offset >= step / 2 ? offset - step : offset;
  return {
    origin,
    count: Math.ceil((size - .5 - origin) / step + .5),
    centre: (principal - origin) / step,
  };
}

async function matchFrame({timeMs, rgba}, calibration, sampleStep) {
  const {width, height, fx, fy, cxLeft, cy, cameraToWorld} = calibration;
  const pitch = width * 4;
  const left = new Uint8Array(pitch * height), right = new Uint8Array(left.length);
  for (let i = 0; i < left.length; i += pitch) {
    left.set(rgba.subarray(2*i, 2*i + pitch), i);
    right.set(rgba.subarray(2*i + pitch, 2*i + 2*pitch), i);
  }
  // The matcher already requires textured patches, distinct correlation
  // peaks and reverse agreement. Keep only its accepted optical depths.
  const {samples, sampleStep: step} = await estimateStereoDepth({
    left, right, width, height, calibration, options: {sampleStep},
  });
  const valid = samples.filter(s => s.depthMeters <= 200);
  if (!valid.length) throw Error(`No reliable stereo depth within 200 m at ${timeMs} ms. Check texture, calibration and view order.`);
  const u = axis(width, cxLeft, valid[0].x, step);
  const v = axis(height, cy, valid[0].y, step);
  const depthM = Array(u.count * v.count).fill(0);
  const rgb = Array(3 * depthM.length).fill(0);
  for (const {x, y, depthMeters} of valid) {
    const k = (y - v.origin) / step * u.count + (x - u.origin) / step;
    depthM[k] = depthMeters;
    const src = (y * width + x) * 4;
    for (let c = 0; c < 3; c++) rgb[3*k + c] = left[src + c];
  }
  return {timeMs, width: u.count, height: v.count, fx: fx / step, fy: fy / step,
    cx: u.centre, cy: v.centre, cameraToWorld: [...cameraToWorld], depthM, rgb};
}

/** Each decoded frame has an integer timeMs and a packed RGBA byte view of
 * size (2 * width) × height, left eye first on each row. cameraToWorld maps
 * left optical coordinates (+X right, +Y down, +Z forward) to Y-up metres. */
export async function createSiteStereoSequence(rig, frames) {
  if (!only(rig, ['width','height','fx','fy','cxLeft','cxRight','cy','baselineMeters','cameraToWorld','cellM'])) {
    throw Error('Supply a fixed rectified stereo rig with per-eye calibration and cameraToWorld.');
  }
  const {width, height, cxLeft, cxRight, cy, cellM = .12} = rig;
  if (!Number.isInteger(width) || !Number.isInteger(height) ||
      !inRange(width, 32, MAX_STEREO_WIDTH) || !inRange(height, 24, MAX_STEREO_HEIGHT)) {
    throw Error(`Use per-eye dimensions from 32 × 24 to ${MAX_STEREO_WIDTH} × ${MAX_STEREO_HEIGHT} pixels.`);
  }
  if (![cxLeft, cxRight].every(x => inRange(x, -.5, width - .5)) || !inRange(cy, -.5, height - .5)) {
    throw Error('Supply principal points within each eye.');
  }
  if (!inRange(cellM, .03, .5)) throw Error('Use cellM between .03 and .5 metres.');
  validateSiteCameraPose(rig.cameraToWorld);
  const calibration = {...rig, cameraToWorld: [...rig.cameraToWorld]};
  if (!Array.isArray(frames) || !inRange(frames.length, 1, MAX_FRAMES)) throw Error('Supply 1 to 8 stereo frames.');
  let previous = -1;
  const decoded = [];
  for (const frame of frames) {
    if (!only(frame, ['timeMs','rgba']) || !Number.isSafeInteger(frame.timeMs) || frame.timeMs <= previous) {
      throw Error('Supply fixed-camera RGBA frames with strictly increasing nonnegative integer timeMs.');
    }
    const {timeMs, rgba} = frame;
    if (!(rgba instanceof Uint8ClampedArray || rgba instanceof Uint8Array) || rgba.length !== width * height * 8) {
      throw Error('Expected left and right RGBA images side by side at calibrated resolution.');
    }
    previous = timeMs;
    decoded.push({timeMs, rgba});
  }

  // Bound the whole sequence, including unmatched pixels. Keep the sampling
  // grid stable if more frames are later appended to an existing sequence.
  let step = 4;
  while ((Math.ceil(width / step) + 1) * (Math.ceil(height / step) + 1) > PIXELS_PER_FRAME) step++;
  const result = [];
  for (const frame of decoded) result.push(await matchFrame(frame, calibration, step));
  return {schema: 'brainsnn.site-capture-sequence.v1', units: 'm', frame: 'right-handed-y-up',
    source: 'stereo-estimate', cellM, frames: result};
}
