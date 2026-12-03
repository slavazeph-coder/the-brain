import test from 'node:test';
import assert from 'node:assert/strict';
import { FIELD_RECORDING_MAX_BYTES, parseFieldRecording, serializeFieldRecording, summarizeFieldTrack } from '../../brainsnn-r3f-app/public/world/field-recording-data.mjs';

const parseCloud = bytes => parseFieldRecording(bytes, { format: 'pcd', name: 'registered.pcd', upAxis: 'z' });
const parsePath = text => parseFieldRecording(text, { format: 'tum', name: 'trajectory_online.tum', upAxis: 'y' });
const parseDiagnostics = value => parseFieldRecording(JSON.stringify(value), { format: 'apriltag', name: 'quest.json' });

function pcdHeader(mode, { fields = 'x y z', size = '4 4 4', type = 'F F F', count, points = 2 } = {}) {
  return Buffer.from(`# .PCD 0.7 - Point Cloud Data file format\r\nVERSION 0.7\r\nFIELDS ${fields}\r\nSIZE ${size}\r\nTYPE ${type}\r\n${count ? `COUNT ${count}\r\n` : ''}WIDTH ${points}\r\nHEIGHT 1\r\nPOINTS ${points}\r\nDATA ${mode}\r\n`);
}

function tagRecording(times, positions, more = {}) {
  return { count: positions.length, dropped: 0, t: times, pos: positions.flat(),
    quat: positions.flatMap(() => [0, 0, 0, 1]), source: positions.map(() => 0), brk: positions.map(() => 0), ...more };
}

test('explicit TUM import keeps timestamps, position, and orientation without promoting source claims', () => {
  const result = parsePath('# stamp tx ty tz qx qy qz qw\n1700000000 0 0 0 0 0 0 1\n1700000000.25 1 2 3 0 0 0 1\n');
  assert.equal(result.source.startTimeS, 1700000000);
  assert.deepEqual(result.frame, { upAxis: 'y', units: 'm', status: 'source-declared' });
  assert.deepEqual(result.tracks[0].samples[1], {
    timeS: 0.25, position: [1, 2, 3], orientation: [0, 0, 0, 1], breakBefore: false, kind: 'estimated',
  });
  const summary = summarizeFieldTrack(result.tracks[0]);
  assert.ok(Math.abs(summary.distanceM - Math.sqrt(14)) < 1e-12);
  assert.equal(summary.durationS, 0.25);
  assert.deepEqual(summary.countsByKind, { estimated: 2, optical: 0, predicted: 0 });
  assert.throws(() => parsePath('1 0 0 0 0 0 0 1\n1 1 0 0 0 0 0 1'), /strictly increase/);
  assert.throws(() => parsePath('1 0 0 0 0 0 0 0'), /unit length/);
  assert.throws(() => parsePath('1,0,0,0,0,0,0,1'), /TUM rows/);
  assert.throws(() => parseFieldRecording('1 0 0 0 0 0 0 1', { format: 'tum' }), /Declare the source up axis/);
});

test('ASCII PCD resolves named coordinates, declares the source frame and counts missing points', () => {
  const header = pcdHeader('ascii', { fields: 'intensity z x y normal', size: '4 4 4 4 4',
    type: 'F F F F F', count: '1 1 1 1 3', points: 3 });
  const result = parseCloud(Buffer.concat([header, Buffer.from('3 7 1 2 0 0 1\n4 8 3 4 0 1 0\n9 nan 0 0 0 1 0\n')]));
  assert.deepEqual(result.points, [[1, 7, -2], [3, 8, -4]]);
  assert.deepEqual(result.source, { format: 'pcd', name: 'registered.pcd', upAxis: 'z', pointCount: 3, pointStride: 1, skippedInvalidPointCount: 1 });
  assert.throws(() => parseCloud(Buffer.concat([header, Buffer.from('3 7 1 2 0 0 1\n')])), /point count/);
  assert.throws(() => parseCloud(Buffer.concat([header, Buffer.from('3 7 1 bad 0 0 1\n')])), /not a number/);
});

test('binary PCD reads mixed integer/float fields with their original binary sizes', () => {
  const header = pcdHeader('binary', { fields: 'x intensity y z', size: '4 2 8 1', type: 'F U F I' });
  const points = Buffer.alloc(30);
  points.writeFloatLE(1, 0); points.writeUInt16LE(65535, 4); points.writeDoubleLE(2, 6); points.writeInt8(3, 14);
  points.writeFloatLE(8, 15); points.writeUInt16LE(123, 19); points.writeDoubleLE(-4.5, 21); points.writeInt8(-12, 29);
  assert.deepEqual(parseCloud(Buffer.concat([header, points])).points, [[1, 3, -2], [8, -12, 4.5]]);
  assert.throws(() => parseCloud(Buffer.concat([header, points.subarray(1)])), /binary PCD size/);
});

test('binary-compressed PCD resolves field-major coordinates, including repeated LZF bytes', () => {
  const header = pcdHeader('binary_compressed');
  const data = Buffer.alloc(24);
  [1, 8, 2, -4.5, 3, -12].forEach((number, index) => data.writeFloatLE(number, index * 4));
  const prefix = Buffer.alloc(8);
  prefix.writeUInt32LE(25); prefix.writeUInt32LE(24, 4);
  assert.deepEqual(parseCloud(Buffer.concat([header, prefix, Buffer.from([23]), data])).points, [[1, 3, -2], [8, -12, 4.5]]);
  prefix.writeUInt32LE(5);
  assert.deepEqual(parseCloud(Buffer.concat([header, prefix, Buffer.from([0, 0, 224, 14, 0])])).points, [[0, 0, 0], [0, 0, 0]]);
  assert.throws(() => parseCloud(Buffer.concat([header, prefix, Buffer.from([0, 0, 224, 14, 1])])), /compressed PCD reference/);
  prefix.writeUInt32LE(1_000_000, 4);
  assert.throws(() => parseCloud(Buffer.concat([header, prefix, Buffer.from([0, 0, 224, 14, 0])])), /compressed PCD sizes/);
});

test('legacy PCL binary writers may leave exactly the unused part of a 4 KiB header page as trailing zeros', () => {
  const point = Buffer.alloc(12);
  [1, 2, 3].forEach((value, index) => point.writeFloatLE(value, index * 4));
  const prefix = Buffer.alloc(8);
  prefix.writeUInt32LE(13);
  prefix.writeUInt32LE(12, 4);
  for (const mode of ['binary', 'binary_compressed']) {
    const header = pcdHeader(mode, { points: 1 });
    const payload = mode === 'binary' ? point : Buffer.concat([prefix, Buffer.from([11]), point]);
    const exact = Buffer.concat([header, payload]);
    const padded = Buffer.concat([exact, Buffer.alloc(4096 - header.length)]);
    assert.deepEqual(parseCloud(padded).points, [[1, 3, -2]]);
    assert.throws(() => parseCloud(padded.subarray(0, -1)), /PCD size/);
    assert.throws(() => parseCloud(exact.subarray(0, -1)), /PCD size/);
    assert.throws(() => parseCloud(Buffer.concat([padded, Buffer.alloc(1)])), /PCD size/);
    padded[padded.length - 1] = 1;
    assert.throws(() => parseCloud(padded), /PCD size/);
  }
});

test('the preview thins deterministically, and source counts distinguish missing and retained points', () => {
  const pointCount = 75_001;
  const result = parseCloud(Buffer.concat([pcdHeader('ascii', { points: pointCount }),
    Buffer.from(Array.from({ length: pointCount }, (_, i) => i === 2 ? 'nan 0 0\n' : `${i} 0 0\n`).join(''))]));
  assert.equal(result.source.pointCount, pointCount);
  assert.equal(result.source.pointStride, 2);
  assert.equal(result.source.skippedInvalidPointCount, 1);
  assert.equal(result.points.length, 37_500);
  assert.deepEqual(result.points.slice(0, 3), [[0, 0, 0], [4, 0, 0], [6, 0, 0]]);
});

test('WebXR diagnostics retain per-tag timing, frame, breaks, and independent observation types', () => {
  const result = parseDiagnostics({ rawRecordings: {
    14: tagRecording([100, 200, 400, 600, 900], [[0, 0, 0], [1, 0, 0], [3, 0, 0], [40, 0, 0], [41, 0, 1]],
      { source: [0, 1, 0, 0, 0], brk: [0, 0, 0, 1, 0], dropped: 5 }),
    30: tagRecording([1200], [[1, 2, 3]]),
  } });
  assert.equal(result.source.startTimeS, 0.1);
  assert.equal(result.tracks[0].droppedSamples, 5);
  assert.deepEqual(result.tracks[1].samples[0].position, [1, 3, -2]);
  assert.deepEqual(result.tracks[1].samples[0].orientation, [-Math.SQRT1_2, 0, 0, Math.SQRT1_2]);
  assert.equal(result.tracks[1].samples[0].timeS, 1.1);
  const summary = summarizeFieldTrack(result.tracks[0]);
  assert.equal(summary.segmentCount, 2);
  assert.equal(summary.durationS, 0.8);
  assert.equal(summary.distanceM, 3 + Math.SQRT2);
  assert.equal(summary.distanceByKindM.optical, 3 + Math.SQRT2);
  assert.equal(summary.distanceByKindM.predicted, 0);
  assert.equal(summary.elevationGainM, 1);
  assert.deepEqual(summary.countsByKind, { estimated: 0, optical: 4, predicted: 1 });
  assert.equal(summarizeFieldTrack(result.tracks[1]).peakSpeedMps, null);
});

test('valid zero-duration observations never produce infinite speeds and invalid diagnostics fail closed', () => {
  const result = parseDiagnostics({ rawRecordings: { 3: tagRecording([100, 100], [[0, 0, 0], [1, 0, 0]], { source: [0, 1] }) } });
  const summary = summarizeFieldTrack(result.tracks[0]);
  assert.equal(summary.distanceM, 0);
  assert.equal(summary.peakSpeedMps, null);
  assert.equal(summary.averageSpeedMps, null);
  assert.throws(() => parseDiagnostics({ rawRecordings: { 3: tagRecording([100, 99], [[0, 0, 0], [1, 0, 0]]) } }), /chronological/);
  assert.throws(() => parseDiagnostics({ rawRecordings: { 3: tagRecording([100], [[0, 0, 0]], { source: [2] }) } }), /invalid sample source/);
  assert.throws(() => parseDiagnostics({ rawRecordings: { 3: tagRecording([100], [[0, 0, 0]], { quat: [1, 0, 0] }) } }), /invalid quat/);
  assert.throws(() => parseDiagnostics({ rawRecordings: {} }), /1 to 64/);
});

test('serialized field recordings round-trip geometry, frame and source provenance', () => {
  const aprilTag = parseDiagnostics({ rawRecordings: { 3: tagRecording([100], [[2, 3, 4]]) } });
  const cloud = parseCloud(Buffer.concat([pcdHeader('ascii'), Buffer.from('1 2 3\n4 5 6\n')]));
  for (const recording of [parsePath('1 -0 0 0 0 0 0 1'), aprilTag, cloud]) {
    const reopened = parseFieldRecording(serializeFieldRecording(recording), { format: 'brainsnn' });
    assert.deepEqual(reopened, recording);
  }
  const recording = parsePath('1 1 2 3 0 0 0 1');
  recording.tracks.push(recording.tracks[0]);
  assert.throws(() => serializeFieldRecording(recording), /duplicate track/);
  recording.frame.status = 'independently measured';
  assert.throws(() => serializeFieldRecording(recording), /declared Y-up metres/);
  assert.throws(() => parseFieldRecording(new Uint8Array(FIELD_RECORDING_MAX_BYTES + 1), { format: 'tum', upAxis: 'y' }), /32 MiB/);
});
