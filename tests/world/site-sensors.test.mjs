import test from 'node:test';
import assert from 'node:assert/strict';
import { analyzeSiteSensors, sampleSiteSensors, encodeSensorField, decodeSensorField } from '../../brainsnn-r3f-app/public/world/site-sensors.mjs';
import { spatialEngineCanonical } from '../../brainsnn-r3f-app/public/world/spatial-engine.mjs';

test('three declared clocks align without erasing partial or shared camera outages', () => {
  const input = sampleSiteSensors();
  const saved = spatialEngineCanonical(input);
  const report = analyzeSiteSensors(input);
  assert.equal(spatialEngineCanonical(input), saved);
  assert.ok(Buffer.byteLength(saved) < 1024 * 1024);
  assert.ok(Buffer.byteLength(spatialEngineCanonical(report)) < 1024 * 1024);
  assert.deepEqual(analyzeSiteSensors(JSON.parse(saved)), report);
  assert.equal(report.timeline.ticks, 21);
  assert.equal(report.timeline.alignedTicks, 17);
  assert.deepEqual(report.timeline.blackouts, [{ startMs: 1900, endMs: 2100, ticks: 3 }]);
  assert.deepEqual(report.cameras.map(c => c.staleTicks), [3, 4, 3]);
  assert.equal(report.cameras[0].maxGapMs, 500);
  assert.equal(report.imu.maxGapMs, 20);
  assert.deepEqual(report.alignment[0], { timeMs: 1000, cameraFrameIndices: [0, 0, 0], imuSampleIndex: 0 });
  assert.deepEqual(report.alignment[5].cameraFrameIndices, [5, null, 5]);
  assert.deepEqual(report.alignment[9].cameraFrameIndices, [null, null, null]);
  assert.equal(report.alignment[9].imuSampleIndex, 45);
  assert.equal(report.qualification.sensorCalibrationVerified, false);
  assert.equal(report.qualification.physicalValidated, false);
  assert.equal(report.qualification.hardwareCommands, false);
});

function shortRecording() {
  return { schema: 'brainsnn.site-sensors.v1', startMs: 1000, endMs: 1400, stepMs: 100,
    cameras: [{ id: 'cam', frames: [1071, 1370], offsetMs: 30, maxAgeMs: 99 }],
    imu: { offsetMs: -20, maxAgeMs: 100, samples: [
      { timeMs: 1020, gyroRadS: [0, 1, 0], accelMps2: [0, 9, 0] },
      { timeMs: 1320, gyroRadS: [0, -1, 0], accelMps2: [0, 9, 0] },
    ] } };
}

test('future samples are never borrowed and an exact freshness boundary is inclusive', () => {
  const r = analyzeSiteSensors(shortRecording());
  assert.deepEqual(r.alignment.map(a => a.cameraFrameIndices[0]), [null, null, 0, null, 1]);
  assert.deepEqual(r.alignment.map(a => a.imuSampleIndex), [0, 0, null, 1, 1]);
  assert.equal(r.timeline.alignedTicks, 1);
  assert.deepEqual(r.timeline.blackouts, [{ startMs: 1000, endMs: 1100, ticks: 2 }, { startMs: 1300, endMs: 1300, ticks: 1 }]);
  assert.equal(r.imu.staleTicks, 1);
});

test('empty streams and absent optional evidence do not create a zero-error observation', () => {
  const input = shortRecording();
  input.imu.samples = [];
  input.cameras[0].frames = [];
  const r = analyzeSiteSensors(input);
  assert.equal(r.timeline.alignedTicks, 0);
  assert.equal(r.timeline.blackouts[0].ticks, 5);
  assert.equal(r.imu.staleTicks, 5);
  assert.equal(r.imu.maxGapMs, null);
  assert.equal(r.compression, null);
  assert.deepEqual(r.trajectory, { pairs: 0, rmseM: null, maxErrorM: null });
  assert.deepEqual(r.patches, []);
  assert.deepEqual(r.markers, []);
});

test('trajectory error is Euclidean per pair and marker times retain signed event offsets', () => {
  const input = sampleSiteSensors();
  input.trajectory = [
    { timeMs: 1200, referenceM: [1, 2, 3], estimatedM: [4, 6, 3] },
    { timeMs: 1300, referenceM: [1, 2, 3], estimatedM: [1, 2, 3] },
  ];
  const r = analyzeSiteSensors(input);
  assert.deepEqual(r.trajectory, { pairs: 2, rmseM: Math.sqrt(25 / 2), maxErrorM: 5 });
  assert.deepEqual(r.markers.map(m => [m.kind, m.offsetMs]), [['gaze', -80], ['intent', -220], ['exertion', 40], ['error', 90]]);
  assert.equal(r.qualification.mentalStateInferred, false);
  input.markers[0].eventId = 'unseen';
  assert.throws(() => analyzeSiteSensors(input), /missing named event/);
});

test('two foothold patches retain missing terrain and reject arbitrary units', () => {
  const input = sampleSiteSensors();
  const { patches } = analyzeSiteSensors(input);
  assert.deepEqual(patches.map(p => p.known_count), [49, 48]);
  assert.equal(patches[0].height_range_m, 0);
  assert.equal(patches[1].heights.filter(x => x === null).length, 1);
  assert.equal(patches[1].status.filter(x => x === 'unknown').length, 1);
  input.terrain.units = 'arbitrary';
  assert.throws(() => analyzeSiteSensors(input), /metres/);
});

test('stream, timeline and marker validation reject malformed or excessive input', () => {
  for (const corrupt of [
    i => { i.endMs = i.startMs + i.stepMs * 2048; },
    i => { i.stepMs = 0; },
    i => { i.cameras[1].id = i.cameras[0].id; },
    i => { i.cameras[1].frames.reverse(); },
    i => { i.cameras[0].frames[1] = i.cameras[0].frames[0]; },
    i => { i.cameras[0].offsetMs = 60_001; },
    i => { i.cameras[0].maxAgeMs = -1; },
    i => { i.cameras[0].frames = Array(4097).fill(0); },
    i => { delete i.imu.samples[1]; },
    i => { i.imu.samples[0].gyroRadS[1] = NaN; },
    i => { i.trajectory[0].estimatedM[0] = Infinity; },
    i => { i.trajectory[1].timeMs = 1000; },
    i => { i.events[1].id = i.events[0].id; },
    i => { i.markers[0].timeMs = 10; },
    i => { i.markers[1].kind = 'mind-reading'; },
    i => { i.terrain.points = Array(10001).fill([0, 0, 0]); },
  ]) {
    const input = sampleSiteSensors();
    corrupt(input);
    assert.throws(() => analyzeSiteSensors(input), Error, corrupt.toString());
  }
});

test('quantized bytes round trip on an offset view and report measured single-field errors', () => {
  const input = sampleSiteSensors();
  const source = input.imu.samples.map(row => row.gyroRadS[1]);
  const packed = encodeSensorField(source);
  const padded = new Uint8Array(packed.length + 9);
  padded.set(packed, 5);
  const decoded = decodeSensorField(padded.subarray(5, -4));
  assert.deepEqual(encodeSensorField(decoded), packed);
  const errors = source.map((value, i) => Math.abs(value - decoded[i]));
  const { compression: measured } = analyzeSiteSensors(input);
  assert.equal(measured.rawBytes, new Float64Array(source).byteLength);
  assert.equal(measured.encodedBytes, packed.byteLength);
  assert.ok(measured.encodedBytes < measured.rawBytes);
  assert.equal(measured.meanError, errors.reduce((sum, n) => sum + n, 0) / errors.length);
  assert.equal(measured.maxError, Math.max(...errors));
  assert.ok(measured.maxError > 0 && measured.maxError <= (Math.max(...source) - Math.min(...source)) / (2 * 65535) + 1e-14);
  assert.deepEqual(decodeSensorField(encodeSensorField([-2, -2, -2])), [-2, -2, -2]);
});

test('invalid sensor field headers, truncated bytes and unbounded values are rejected', () => {
  for (const field of [[], new Array(2), [Infinity], [1_000_001], Array(16385).fill(0)]) {
    assert.throws(() => encodeSensorField(field));
  }
  const valid = encodeSensorField([1, 2, 3]);
  const badMagic = valid.slice(); badMagic[0] = 0;
  const badBounds = valid.slice(); new DataView(badBounds.buffer).setFloat64(8, NaN, true);
  const badCode = encodeSensorField([1, 1]); badCode[24] = 1;
  for (const bytes of [valid.subarray(1), valid.subarray(0, -1), badMagic, badBounds, badCode, new Uint8Array(1_000_000)]) {
    assert.throws(() => decodeSensorField(bytes));
  }
});
