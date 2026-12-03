export const FIELD_RECORDING_MAX_BYTES = 32 * 1024 ** 2;
export const FIELD_RECORDING_FORMATS = Object.freeze([
  Object.freeze({ id: 'pcd', label: 'Point cloud (PCD)', accept: '.pcd' }),
  Object.freeze({ id: 'tum', label: 'Pose trajectory (TUM)', accept: '.tum,.txt' }),
  Object.freeze({ id: 'apriltag', label: 'WebXR AprilTag diagnostics', accept: '.json' }),
  Object.freeze({ id: 'brainsnn', label: 'BrainSNN field recording', accept: '.json' }),
]);

const SCHEMA = 'brainsnn.field-recording.v1';
const MAX_HEADER_BYTES = 16 * 1024;
const MAX_DECOMPRESSED_BYTES = 48 * 1024 ** 2;
const MAX_SOURCE_POINTS = 2_000_000;
const MAX_PREVIEW_POINTS = 75_000;
const MAX_TRACKS = 64;
const MAX_SAMPLES = 100_000;
const MAX_POSITION_METRES = 10_000_000;
const KINDS = ['estimated', 'optical', 'predicted'];
const FRAME = Object.freeze({ upAxis: 'y', units: 'm', status: 'source-declared' });
const decoder = new TextDecoder('utf-8', { fatal: true });
const encoder = new TextEncoder();

function requireValue(condition, message) {
  if (!condition) throw new Error(message);
}

function bytesFor(input) {
  if (typeof input === 'string') {
    requireValue(input.length <= FIELD_RECORDING_MAX_BYTES, 'Choose a field recording up to 32 MiB.');
    input = encoder.encode(input);
  }
  const bytes = input instanceof ArrayBuffer ? new Uint8Array(input) : input;
  requireValue(bytes instanceof Uint8Array && bytes.length > 0 && bytes.length <= FIELD_RECORDING_MAX_BYTES,
    'Choose a nonempty field recording up to 32 MiB.');
  return bytes;
}

function readText(bytes) {
  try { return decoder.decode(bytes); } catch { throw new Error('The recording is not valid UTF-8 text.'); }
}

function readJson(bytes) {
  const text = readText(bytes);
  try { return JSON.parse(text); } catch { throw new Error('The recording is not valid JSON.'); }
}

function label(value, fallback) {
  return typeof value === 'string' ? value.replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, 240) || fallback : fallback;
}

function naturalNumber(value, maximum) {
  return Number.isSafeInteger(value) && value >= 0 && value <= maximum;
}

function positionValues(position) {
  return Array.isArray(position) && position.length === 3 && position.every(value =>
    Number.isFinite(value) && Math.abs(value) <= MAX_POSITION_METRES);
}

function positionInWorld(position, upAxis) {
  requireValue(positionValues(position), 'A position must contain three finite coordinates within 10,000 km.');
  const [x, y, z] = position;
  return (upAxis === 'z' ? [x, z, -y] : [x, y, z]).map(value => value || 0);
}

function orientationInWorld(orientation, upAxis) {
  requireValue(Array.isArray(orientation) && orientation.length === 4 && orientation.every(Number.isFinite),
    'A pose must have a finite XYZW quaternion.');
  const norm = Math.hypot(...orientation);
  requireValue(norm >= 0.98 && norm <= 1.02, 'A pose quaternion must be approximately unit length.');
  // Leave a normalized quaternion unchanged when reopening a portable recording.
  const [x, y, z, w] = orientation.map(value => (Math.abs(1 - norm) <= 1e-12 ? value : value / norm) || 0);
  if (upAxis === 'y') return [x, y, z, w];
  // Rotate the parent coordinate frame by -90° about X. The object's local frame stays the same.
  return [(x - w) * Math.SQRT1_2, (y + z) * Math.SQRT1_2, (z - y) * Math.SQRT1_2, (w + x) * Math.SQRT1_2];
}

function makeSample(timeS, position, orientation, upAxis, kind, breakBefore) {
  requireValue(Number.isFinite(timeS) && timeS >= 0, 'The recording contains an invalid timestamp.');
  return { timeS, position: positionInWorld(position, upAxis), orientation: orientationInWorld(orientation, upAxis), kind, breakBefore };
}

function* linesIn(text) {
  let offset = 0;
  while (offset < text.length) {
    const next = text.indexOf('\n', offset);
    const end = next < 0 ? text.length : next;
    const line = text.slice(offset, end).trim();
    if (line && !line.startsWith('#')) yield line;
    offset = end + 1;
  }
}

const decimal = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i;

function parseTum(bytes, name, upAxis) {
  const samples = [];
  let start, previous;
  for (const line of linesIn(readText(bytes))) {
    const fields = line.split(/\s+/);
    requireValue(fields.length === 8 && fields.every(value => decimal.test(value)),
      'TUM rows must be timestamp, XYZ position and XYZW quaternion, separated by whitespace.');
    const [timestamp, x, y, z, qx, qy, qz, qw] = fields.map(Number);
    requireValue(Number.isFinite(timestamp) && (previous === undefined || timestamp > previous),
      'TUM pose timestamps must strictly increase.');
    requireValue(samples.length < MAX_SAMPLES, 'Review at most 100,000 field poses at once.');
    start ??= timestamp;
    previous = timestamp;
    samples.push(makeSample(timestamp - start, [x, y, z], [qx, qy, qz, qw], upAxis, 'estimated', samples.length === 0));
  }
  requireValue(samples.length > 0, 'The TUM trajectory has no poses.');
  return makeRecording({ format: 'tum', name, upAxis, startTimeS: start }, [], [{ id: 'trajectory', label: 'Pose trajectory', droppedSamples: 0, samples }]);
}

function parseAprilTag(bytes, name) {
  const object = readJson(bytes)?.rawRecordings;
  requireValue(object && typeof object === 'object' && !Array.isArray(object), 'Choose a WebXR diagnostics JSON file containing rawRecordings.');
  const entries = Object.entries(object);
  requireValue(entries.length > 0 && entries.length <= MAX_TRACKS, 'Review 1 to 64 recorded AprilTags at once.');
  let total = 0;
  let startMs = Infinity;
  for (const [id, track] of entries) {
    const count = track?.count;
    requireValue(/^\d{1,10}$/.test(id) && naturalNumber(count, MAX_SAMPLES) && count > 0 && naturalNumber(track.dropped, Number.MAX_SAFE_INTEGER),
      'A recorded AprilTag has invalid identity or sample counts.');
    total += count;
    requireValue(total <= MAX_SAMPLES, 'Review at most 100,000 field poses at once.');
    for (const [key, length] of Object.entries({ t: count, pos: count * 3, quat: count * 4, source: count, brk: count })) {
      requireValue(Array.isArray(track[key]) && track[key].length === length, `AprilTag ${id} has an invalid ${key} array.`);
    }
    requireValue(Number.isFinite(track.t[0]) && track.t[0] >= 0, `AprilTag ${id} has an invalid timestamp.`);
    startMs = Math.min(startMs, track.t[0]);
  }
  const tracks = entries.map(([id, track]) => {
    let previous = -Infinity;
    const samples = track.t.map((timestamp, index) => {
      const kind = track.source[index];
      const segmentBreak = track.brk[index];
      requireValue(Number.isFinite(timestamp) && timestamp >= previous, `AprilTag ${id} timestamps must stay in chronological order.`);
      requireValue((kind === 0 || kind === 1) && (segmentBreak === 0 || segmentBreak === 1), `AprilTag ${id} has an invalid sample source or segment flag.`);
      previous = timestamp;
      return makeSample((timestamp - startMs) / 1000, track.pos.slice(index * 3, index * 3 + 3),
        track.quat.slice(index * 4, index * 4 + 4), 'z', kind === 0 ? 'optical' : 'predicted', index === 0 || segmentBreak === 1);
    });
    return { id: `tag-${id}`, label: `AprilTag ${id}`, droppedSamples: track.dropped, samples };
  });
  return makeRecording({ format: 'apriltag', name, upAxis: 'z', startTimeS: startMs / 1000 }, [], tracks);
}

function pcdHeader(bytes) {
  const header = new Map();
  const headerBytes = bytes.subarray(0, MAX_HEADER_BYTES);
  let dataOffset = 0;
  // Scan the ASCII header as bytes so binary data starts at the original offset.
  for (let offset = 0; offset < headerBytes.length;) {
    const end = headerBytes.indexOf(10, offset);
    if (end < 0) break;
    const line = readText(headerBytes.subarray(offset, end)).trim();
    offset = end + 1;
    if (!line || line.startsWith('#')) continue;
    const [rawKey, ...values] = line.split(/\s+/);
    const key = rawKey.toUpperCase();
    requireValue(!header.has(key), `The PCD header repeats ${key}.`);
    header.set(key, values);
    if (key === 'DATA') {
      dataOffset = offset;
      break;
    }
  }
  requireValue(dataOffset > 0 && header.get('DATA').length === 1, 'The PCD file has no valid DATA header.');
  const names = header.get('FIELDS') ?? header.get('FIELD');
  const sizes = header.get('SIZE')?.map(Number);
  const types = header.get('TYPE');
  const counts = header.get('COUNT')?.map(Number) ?? names?.map(() => 1);
  requireValue(names?.length >= 3 && names.length <= 64 && sizes?.length === names.length &&
    types?.length === names.length && counts?.length === names.length,
  'The PCD fields, sizes, types and counts do not form a valid layout.');

  let stride = 0;
  let columns = 0;
  const fields = names.map((name, index) => {
    const size = sizes[index];
    const type = types[index];
    const count = counts[index];
    const validType = type === 'F' ? size === 4 || size === 8 : ['I', 'U'].includes(type) && [1, 2, 4].includes(size);
    requireValue(validType && naturalNumber(count, 1024) && count > 0, `Unsupported PCD layout for ${name}.`);
    const field = { name, byteOffset: stride, column: columns, size, type, count };
    stride += size * count;
    columns += count;
    return field;
  });
  const axes = ['x', 'y', 'z'].map(name => fields.filter(field => field.name === name));
  requireValue(axes.every(axis => axis.length === 1 && axis[0].count === 1), 'PCD must contain one scalar x, y and z field per point.');
  const xyz = axes.map(axis => axis[0]);

  const scalar = key => header.get(key)?.length === 1 && /^\d+$/.test(header.get(key)[0]) ? Number(header.get(key)[0]) : null;
  const width = scalar('WIDTH');
  const height = scalar('HEIGHT');
  const count = scalar('POINTS') ?? width * height;
  requireValue(naturalNumber(count, MAX_SOURCE_POINTS) && count > 0,
    'The PCD source must declare 1 to 2,000,000 points.');
  requireValue(!header.has('POINTS') || scalar('POINTS') === count, 'The PCD POINTS declaration is invalid.');
  requireValue((width === null && height === null && !header.has('WIDTH') && !header.has('HEIGHT')) || width * height === count,
    'The PCD width and height do not match its point count.');
  return { mode: header.get('DATA')[0].toLowerCase(), dataOffset, xyz, stride, columns, count };
}

function pcdScalar(view, offset, { type, size }) {
  if (type === 'F') return size === 4 ? view.getFloat32(offset, true) : view.getFloat64(offset, true);
  if (type === 'I') return size === 1 ? view.getInt8(offset) : size === 2 ? view.getInt16(offset, true) : view.getInt32(offset, true);
  return size === 1 ? view.getUint8(offset) : size === 2 ? view.getUint16(offset, true) : view.getUint32(offset, true);
}

function decompressLzf(input, outputLength) {
  const output = new Uint8Array(outputLength);
  let from = 0;
  let to = 0;
  while (from < input.length) {
    const control = input[from++];
    if (control < 32) {
      const length = control + 1;
      requireValue(from + length <= input.length && to + length <= output.length, 'Invalid compressed PCD literal.');
      output.set(input.subarray(from, from + length), to);
      from += length;
      to += length;
      continue;
    }
    let length = control >> 5;
    requireValue(from + (length === 7 ? 1 : 0) < input.length, 'Incomplete compressed PCD reference.');
    if (length === 7) length += input[from++];
    let reference = to - ((control & 31) * 256 + input[from++]) - 1;
    length += 2;
    requireValue(reference >= 0 && to + length <= output.length, 'Invalid compressed PCD reference.');
    for (let index = 0; index < length; index++) output[to++] = output[reference++];
  }
  requireValue(to === output.length, 'Compressed PCD has the wrong expanded length.');
  return output;
}

function readPcdBinary(bytes, layout, collect) {
  const { mode, xyz, stride, count, dataOffset } = layout;
  const size = stride * count;
  let data = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const compressed = mode === 'binary_compressed';
  let payloadEnd = size;
  if (compressed) {
    requireValue(bytes.length >= 8 && data.getUint32(4, true) === size && size <= MAX_DECOMPRESSED_BYTES,
      'The compressed PCD sizes do not match its declared point layout.');
    payloadEnd = 8 + data.getUint32(0, true);
  }
  // Legacy PCL Linux writers reserved a 4 KiB header page, then wrote the payload
  // immediately after the actual header. Only its exact, zero-filled tail is padding.
  if (bytes.length !== payloadEnd) {
    const paddingLength = 4096 - dataOffset;
    requireValue(paddingLength > 0 && bytes.length - payloadEnd === paddingLength &&
      bytes.subarray(payloadEnd).every(byte => byte === 0),
    compressed ? 'The compressed PCD sizes do not match its declared point layout.' : 'The binary PCD size does not match its point count.');
  }
  if (compressed) data = new DataView(decompressLzf(bytes.subarray(8, payloadEnd), size).buffer);
  for (let index = 0; index < count; index++) {
    const position = xyz.map(field => pcdScalar(data, compressed ? field.byteOffset * count + index * field.size : index * stride + field.byteOffset, field));
    collect(position, index);
  }
}

function parsePcd(bytes, name, upAxis) {
  const layout = pcdHeader(bytes);
  const data = bytes.subarray(layout.dataOffset);
  const pointStride = Math.ceil(layout.count / MAX_PREVIEW_POINTS);
  const points = [];
  let skippedInvalidPointCount = 0;
  let firstValid;
  function collect(position, index) {
    if (!position.every(Number.isFinite)) {
      skippedInvalidPointCount++;
      return;
    }
    requireValue(positionValues(position), 'A PCD position lies outside the supported coordinate range.');
    firstValid ??= position;
    if (index % pointStride === 0) points.push(positionInWorld(position, upAxis));
  }
  if (layout.mode === 'ascii') {
    let count = 0;
    for (const line of linesIn(readText(data))) {
      requireValue(count < layout.count, 'The ASCII PCD has too many point rows.');
      const fields = line.split(/\s+/);
      requireValue(fields.length === layout.columns, 'An ASCII PCD row does not match its fields.');
      const position = layout.xyz.map(field => {
        const token = fields[field.column];
        requireValue(decimal.test(token) || /^[+-]?(?:nan|inf(?:inity)?)$/i.test(token), 'An ASCII PCD coordinate is not a number.');
        return Number(token);
      });
      collect(position, count++);
    }
    requireValue(count === layout.count, 'The ASCII PCD point count does not match its header.');
  } else {
    requireValue(layout.mode === 'binary' || layout.mode === 'binary_compressed', 'Use an ASCII, binary or binary-compressed PCD file.');
    readPcdBinary(data, layout, collect);
  }
  requireValue(firstValid, 'The PCD file has no finite XYZ points.');
  if (!points.length) points.push(positionInWorld(firstValid, upAxis));
  return makeRecording({ format: 'pcd', name, upAxis, pointCount: layout.count, pointStride, skippedInvalidPointCount }, points, []);
}

function makeRecording(source, points, tracks) {
  return { schema: SCHEMA, source, frame: { ...FRAME }, points, tracks };
}

function validatedNormalized(value) {
  requireValue(value?.schema === SCHEMA && value.frame?.upAxis === FRAME.upAxis && value.frame?.units === FRAME.units &&
    value.frame?.status === FRAME.status, 'The BrainSNN recording needs a field-recording.v1 schema and declared Y-up metres.');
  const { source, points, tracks } = value;
  requireValue(source && FIELD_RECORDING_FORMATS.some(entry => entry.id === source.format) && ['y', 'z'].includes(source.upAxis) &&
    (source.format !== 'apriltag' || source.upAxis === 'z'), 'The BrainSNN recording has an invalid source declaration.');
  requireValue(Array.isArray(points) && points.length <= MAX_PREVIEW_POINTS && Array.isArray(tracks) && tracks.length <= MAX_TRACKS &&
    points.length + tracks.length > 0, 'The BrainSNN recording has empty or oversized geometry.');
  const cleanSource = { format: source.format, name: label(source.name, 'Field recording'), upAxis: source.upAxis };
  if (source.startTimeS !== undefined) {
    requireValue(Number.isFinite(source.startTimeS), 'The BrainSNN recording has an invalid source timestamp.');
    cleanSource.startTimeS = source.startTimeS;
  }
  if (source.pointCount !== undefined) {
    requireValue(naturalNumber(source.pointCount, MAX_SOURCE_POINTS) && source.pointCount >= points.length &&
      naturalNumber(source.pointStride, MAX_SOURCE_POINTS) && source.pointStride >= 1 &&
      naturalNumber(source.skippedInvalidPointCount, source.pointCount - points.length), 'The BrainSNN recording has invalid cloud counts.');
    Object.assign(cleanSource, { pointCount: source.pointCount, pointStride: source.pointStride, skippedInvalidPointCount: source.skippedInvalidPointCount });
  }
  let total = 0;
  const ids = new Set();
  const cleanTracks = tracks.map(track => {
    requireValue(track && typeof track.id === 'string' && /^[\w.-]{1,100}$/.test(track.id) && !ids.has(track.id) &&
      Array.isArray(track.samples) && track.samples.length > 0 && naturalNumber(track.droppedSamples ?? 0, Number.MAX_SAFE_INTEGER),
    'The BrainSNN recording has an invalid or duplicate track.');
    ids.add(track.id);
    total += track.samples.length;
    requireValue(total <= MAX_SAMPLES, 'Review at most 100,000 field poses at once.');
    let previous = -Infinity;
    const samples = track.samples.map((sample, index) => {
      requireValue(sample && sample.timeS >= previous && KINDS.includes(sample.kind) && typeof sample.breakBefore === 'boolean',
        'The BrainSNN recording has invalid pose ordering or provenance.');
      previous = sample.timeS;
      return makeSample(sample.timeS, sample.position, sample.orientation, 'y', sample.kind, index === 0 || sample.breakBefore);
    });
    return { id: track.id, label: label(track.label, track.id), droppedSamples: track.droppedSamples ?? 0, samples };
  });
  return makeRecording(cleanSource, points.map(point => positionInWorld(point, 'y')), cleanTracks);
}

export function parseFieldRecording(input, { format, name, upAxis } = {}) {
  const bytes = bytesFor(input);
  const sourceName = label(name, 'Field recording');
  if (format === 'brainsnn') return validatedNormalized(readJson(bytes));
  if (format === 'apriltag') return parseAprilTag(bytes, sourceName);
  requireValue(format === 'pcd' || format === 'tum', 'Choose a supported field recording format.');
  requireValue(upAxis === 'y' || upAxis === 'z', 'Declare the source up axis before importing its coordinates.');
  return format === 'pcd' ? parsePcd(bytes, sourceName, upAxis) : parseTum(bytes, sourceName, upAxis);
}

export function serializeFieldRecording(recording) {
  const text = JSON.stringify(validatedNormalized(recording));
  bytesFor(text);
  return text;
}

function segmentDistance(a, b) {
  return Math.hypot(...b.position.map((value, index) => value - a.position[index]));
}

export function summarizeFieldTrack({ samples }) {
  const countsByKind = { estimated: 0, optical: 0, predicted: 0 };
  const distanceByKindM = { estimated: 0, optical: 0, predicted: 0 };
  const lastByKind = new Map();
  let previous;
  let distanceM = 0;
  let activeDurationS = 0;
  let peakSpeedMps = null;
  let segmentCount = 0;
  let elevationGainM = 0;
  for (const sample of samples) {
    countsByKind[sample.kind]++;
    if (!previous || sample.breakBefore) {
      segmentCount++;
      lastByKind.clear();
    } else if (sample.timeS > previous.timeS) {
      const distance = segmentDistance(previous, sample);
      const seconds = sample.timeS - previous.timeS;
      const speed = distance / seconds;
      distanceM += distance;
      activeDurationS += seconds;
      if (Number.isFinite(speed)) peakSpeedMps = Math.max(peakSpeedMps ?? 0, speed);
      elevationGainM += Math.max(0, sample.position[1] - previous.position[1]);
    }
    const previousOfKind = lastByKind.get(sample.kind);
    if (previousOfKind && sample.timeS > previousOfKind.timeS) distanceByKindM[sample.kind] += segmentDistance(previousOfKind, sample);
    lastByKind.set(sample.kind, sample);
    previous = sample;
  }
  const first = samples[0];
  const last = samples.at(-1);
  const average = distanceM / activeDurationS;
  return { sampleCount: samples.length, durationS: first ? last.timeS - first.timeS : 0, segmentCount,
    distanceM, averageSpeedMps: Number.isFinite(average) ? average : null, peakSpeedMps,
    displacementM: first ? segmentDistance(first, last) : 0, elevationGainM, countsByKind, distanceByKindM };
}
