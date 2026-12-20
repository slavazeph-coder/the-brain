/** Inspect prerecorded streams on a declared common clock. No sensor or provider access. */
import { cloudGrid, samplePatches } from './foothold-focus.mjs';

const MAX_SAMPLES = 16_384, MAX_TICKS = 2_048, MAX_POINTS = 10_000;
const FIELD_HEADER = 24, FIELD_LEVELS = 65_535;
const MISSING = null;
const check = (ok, message) => { if (!ok) throw Error(message); };
const finite = (value, bound = 1e6) => Number.isFinite(value) && Math.abs(value) <= bound;
const integer = (n, min, max) => Number.isSafeInteger(n) && n >= min && n <= max;
const id = s => typeof s === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,63}$/.test(s);
const timestamp = ms => integer(ms, 0, 8_640_000_000_000_000);
function rows(value, min, max, name) {
  check(Array.isArray(value) && integer(value.length, min, max), 'Invalid ' + name + ' count.');
  for (let i = 0; i < value.length; i++) check(Object.hasOwn(value, i), 'Missing ' + name + ' entry.');
  return value;
}
function vector(value, n, bound = 10_000) {
  check(rows(value, n, n, 'vector component').every(x => finite(x, bound)), 'Invalid numeric vector.');
  return value;
}

// BSF1 little endian: magic, uint32 count, Float64 min and max, then uint16 codes.
// The codes are reversible. Between grid points the original values are approximate.
export function encodeSensorField(values) {
  rows(values, 1, MAX_SAMPLES, 'field value');
  let low = Infinity, high = -Infinity;
  for (const value of values) {
    check(finite(value), 'Non-finite or out-of-range field value.');
    low = Math.min(low, value);
    high = Math.max(high, value);
  }
  const bytes = new Uint8Array(FIELD_HEADER + values.length * 2);
  const view = new DataView(bytes.buffer);
  bytes.set([66, 83, 70, 49]);
  view.setUint32(4, values.length, true);
  view.setFloat64(8, low, true);
  view.setFloat64(16, high, true);
  for (let i = 0; i < values.length; i++) {
    const code = high === low ? 0 : Math.round((values[i] - low) / (high - low) * FIELD_LEVELS);
    view.setUint16(FIELD_HEADER + i * 2, code, true);
  }
  return bytes;
}

export function decodeSensorField(bytes) {
  check(bytes instanceof Uint8Array && bytes.byteLength >= FIELD_HEADER &&
    bytes.byteLength <= FIELD_HEADER + MAX_SAMPLES * 2, 'Invalid sensor field size.');
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const count = view.getUint32(4, true);
  const low = view.getFloat64(8, true), high = view.getFloat64(16, true);
  check(view.getUint32(0) === 0x42534631 && integer(count, 1, MAX_SAMPLES) &&
    bytes.byteLength === FIELD_HEADER + count * 2 && finite(low) && finite(high) && low <= high,
    'Invalid sensor field header.');
  return Array.from({ length: count }, (_, i) => {
    const code = view.getUint16(FIELD_HEADER + i * 2, true);
    check(high !== low || code === 0, 'Invalid constant sensor field.');
    return code === FIELD_LEVELS ? high : low + (high - low) * (code / FIELD_LEVELS);
  });
}

function measureField(values) {
  if (!values.length) return null;
  const encoded = encodeSensorField(values);
  const restored = decodeSensorField(encoded);
  let maxError = 0, totalError = 0;
  for (let i = 0; i < values.length; i++) {
    const error = Math.abs(values[i] - restored[i]);
    maxError = Math.max(maxError, error);
    totalError += error;
  }
  return { field: 'imu.gyroRadS[1]', units: 'rad/s', format: 'BSF1', samples: values.length,
    rawBytes: values.length * 8, encodedBytes: encoded.byteLength, maxError, meanError: totalError / values.length };
}

function blackout(intervals, timeMs, stepMs) {
  const last = intervals.at(-1);
  if (last && timeMs === last.endMs + stepMs) {
    last.endMs = timeMs;
    last.ticks++;
  } else intervals.push({ startMs: timeMs, endMs: timeMs, ticks: 1 });
}

// Each stream declares its local-to-common offset. Use only past or simultaneous
// frames, and never interpolate through a blackout or borrow a future sample.
function streamCursor(stream, times, stepMs) {
  const { offsetMs, maxAgeMs } = stream;
  check(integer(offsetMs, -60_000, 60_000) && integer(maxAgeMs, 0, 60_000),
    'Expected bounded clock offset and freshness threshold in milliseconds.');
  let previous = -1, index = -1, maxGapMs = null;
  const common = times.map(t => {
    check(timestamp(t) && timestamp(t + offsetMs) && t > previous, 'Stream timestamps must be strictly increasing.');
    if (previous !== -1) maxGapMs = Math.max(maxGapMs ?? 0, t - previous);
    previous = t;
    return t + offsetMs;
  });
  const summary = { offsetMs, maxAgeMs, freshTicks: 0, staleTicks: 0, maxGapMs, blackouts: [] };
  return {
    summary,
    at(timeMs) {
      while (index + 1 < common.length && common[index + 1] <= timeMs) index++;
      if (index < 0 || timeMs - common[index] > maxAgeMs) {
        summary.staleTicks++;
        blackout(summary.blackouts, timeMs, stepMs);
        return MISSING;
      }
      summary.freshTicks++;
      return index;
    },
  };
}

function compareTrajectory(pairs, inRange) {
  let last = -1, sum = 0, max = 0;
  for (const pair of rows(pairs, 0, MAX_TICKS, 'trajectory pair')) {
    check(inRange(pair?.timeMs) && pair.timeMs > last, 'Trajectory pairs require ordered common timestamps.');
    last = pair.timeMs;
    const ref = vector(pair.referenceM, 3), estimate = vector(pair.estimatedM, 3);
    const distance = Math.hypot(ref[0] - estimate[0], ref[1] - estimate[1], ref[2] - estimate[2]);
    sum += distance ** 2;
    max = Math.max(max, distance);
  }
  return { pairs: pairs.length, rmseM: pairs.length ? Math.sqrt(sum / pairs.length) : null,
    maxErrorM: pairs.length ? max : null };
}

function compareMarkers(events, markers, inRange) {
  const byId = new Map(), seen = new Set();
  for (const event of rows(events, 0, 128, 'event')) {
    check(id(event?.id) && !byId.has(event.id) && inRange(event.timeMs), 'Invalid or repeated event.');
    byId.set(event.id, event.timeMs);
  }
  return rows(markers, 0, 256, 'marker').map(marker => {
    check(id(marker?.id) && !seen.has(marker.id) && inRange(marker.timeMs) &&
      ['gaze', 'intent', 'exertion', 'error'].includes(marker.kind) && byId.has(marker.eventId),
      'Invalid marker or missing named event.');
    seen.add(marker.id);
    return { id: marker.id, kind: marker.kind, eventId: marker.eventId, timeMs: marker.timeMs,
      eventMs: byId.get(marker.eventId), offsetMs: marker.timeMs - byId.get(marker.eventId) };
  });
}

function inspectPatches(terrain) {
  if (terrain === undefined) return [];
  check(terrain?.units === 'm' && terrain.coordinateFrame === 'right-handed-y-up', 'Expected Y-up XYZ terrain in metres.');
  for (const p of rows(terrain.points, 1, MAX_POINTS, 'terrain point')) vector(p, 3);
  for (const p of rows(terrain.footholdsBaseXYM, 2, 2, 'foothold')) vector(p, 2);
  const grid = cloudGrid(terrain, vector(terrain.basePositionM, 3), terrain.yawRad);
  return samplePatches(grid.height_scan, terrain.footholdsBaseXYM).patches;
}

export function analyzeSiteSensors(input) {
  check(input?.schema === 'brainsnn.site-sensors.v1', 'Expected brainsnn.site-sensors.v1.');
  const { startMs, endMs, stepMs, cameras, imu } = input;
  check(timestamp(startMs) && timestamp(endMs) && endMs >= startMs && integer(stepMs, 1, 60_000) &&
    (endMs - startMs) % stepMs === 0 && (endMs - startMs) / stepMs < MAX_TICKS,
    'Expected an inclusive timeline of 1–2048 evenly spaced ticks.');
  const inRange = t => timestamp(t) && t >= startMs && t <= endMs;
  const names = new Set();
  const views = rows(cameras, 1, 8, 'camera').map(camera => {
    check(id(camera?.id) && !names.has(camera.id), 'Expected unique camera IDs.');
    names.add(camera.id);
    const frames = rows(camera.frames, 0, 4096, 'camera frame');
    return streamCursor(camera, frames, stepMs);
  });
  const samples = rows(imu?.samples, 0, MAX_SAMPLES, 'IMU sample');
  const motion = streamCursor(imu, samples.map(row => {
    vector(row?.gyroRadS, 3, 1000);
    vector(row.accelMps2, 3, 1000);
    return row.timeMs;
  }), stepMs);
  const timeline = { startMs, endMs, stepMs, ticks: 1 + (endMs - startMs) / stepMs, alignedTicks: 0, blackouts: [] };
  const alignment = Array.from({ length: timeline.ticks }, (_, i) => {
    const timeMs = startMs + i * stepMs;
    const cameraFrameIndices = views.map(view => view.at(timeMs));
    const imuSampleIndex = motion.at(timeMs);
    if (cameraFrameIndices.every(index => index === MISSING)) blackout(timeline.blackouts, timeMs, stepMs);
    if (imuSampleIndex !== MISSING && cameraFrameIndices.every(index => index !== MISSING)) timeline.alignedTicks++;
    return { timeMs, cameraFrameIndices, imuSampleIndex };
  });
  return {
    schema: 'brainsnn.site-sensors.report.v1', timeline, alignment,
    cameras: views.map((view, i) => ({ id: cameras[i].id, frames: cameras[i].frames.length, ...view.summary })),
    imu: { samples: samples.length, ...motion.summary },
    trajectory: compareTrajectory(input.trajectory === undefined ? [] : input.trajectory, inRange),
    markers: compareMarkers(input.events === undefined ? [] : input.events, input.markers === undefined ? [] : input.markers, inRange),
    patches: inspectPatches(input.terrain), compression: measureField(samples.map(row => row.gyroRadS[1])),
    qualification: {
      clock: 'declared-offsets', physicalValidated: false, sensorCalibrationVerified: false, modelCalls: 0,
      hardwareCommands: false, mentalStateInferred: false,
      notes: [
        'Freshness uses the last sample at or before each tick. Blackouts include both endpoint ticks. Timeline blackouts indicate no fresh camera.',
        'Trajectory error compares supplied same-frame positions in metres. Marker offsets are declared marker time minus named event time.',
        'Reported markers cannot establish intention, fatigue, causality or cognitive state. Terrain coverage cannot establish safe footing.',
        'Field size compares a Float64 array with a header and quantized 16-bit codes for gyro Y only. Original values are approximate.',
      ],
    },
  };
}

export function sampleSiteSensors() {
  const startMs = 1000, endMs = 3000, stepMs = 100;
  const camera = (id, offsetMs, omit) => ({
    id, offsetMs, maxAgeMs: 100,
    frames: Array.from({ length: 21 }, (_, i) => startMs + stepMs * i)
      .filter(t => !omit(t)).map(t => t - offsetMs),
  });
  const sharedGap = t => t >= 1800 && t < 2200;
  const points = [];
  for (let x = -8; x <= 8; x++) for (let z = -5; z <= 5; z++) {
    if (x === 5 && z === 0) continue; // A real coverage hole in the authored sample.
    const y = x < 0 ? 0 : z * .002;
    points.push([x * .05, y, z * .05], [x * .05 + .001, y, z * .05]);
  }
  return {
    schema: 'brainsnn.site-sensors.v1', source: 'authored-example', startMs, endMs, stepMs,
    cameras: [camera('front', 0, sharedGap), camera('left', 17, t => sharedGap(t) || (t >= 1400 && t < 1600)),
      camera('right', -12, sharedGap)],
    imu: { offsetMs: 4, maxAgeMs: 35, samples: Array.from({ length: 101 }, (_, i) => ({
      timeMs: startMs + i * 20 - 4, gyroRadS: [0, .3 * Math.sin(i / 9), 0], accelMps2: [.15 * Math.cos(i / 8), 9.81, 0],
    })) },
    trajectory: Array.from({ length: 11 }, (_, i) => ({
      timeMs: startMs + i * 200, referenceM: [i * .1, 0, .5], estimatedM: [i * .1 + .003 * i, 0, .5 + .002 * i],
    })),
    events: [{ id: 'approach', timeMs: 1400 }, { id: 'stop', timeMs: 2400 }],
    markers: [
      { id: 'look-left', kind: 'gaze', eventId: 'approach', timeMs: 1320 },
      { id: 'declared-stop', kind: 'intent', eventId: 'stop', timeMs: 2180 },
      { id: 'effort-note', kind: 'exertion', eventId: 'stop', timeMs: 2440 },
      { id: 'error-note', kind: 'error', eventId: 'stop', timeMs: 2490 },
    ],
    terrain: { units: 'm', coordinateFrame: 'right-handed-y-up', points, basePositionM: [0, .8, 0], yawRad: 0,
      footholdsBaseXYM: [[-.2, 0], [.2, 0]] },
  };
}
