/** Image-space evidence from a declared fixed view. A sighting can only propose review. */
import { sha256 } from './projects-sha256.mjs';

export const MAX_CAMERA_EVIDENCE_BYTES = 24 * 1024 * 1024;
export const WALDO_CLASSES = Object.freeze([
  'LightVehicle', 'Person', 'Building', 'UPole', 'Boat', 'Bike',
  'Container', 'Truck', 'Gastank', 'Digger', 'Solarpanels', 'Bus',
]);

const maxJpegBytes = 256 * 1024;
const zoneSchema = 'brainsnn.site-camera-zone.v1';
const centerZoneSchema = 'brainsnn.site-camera-zone.v2';
const modelId = 'MirilAI/WALDO41-YOLOv26';
const revision = '75add1ffe4cdb55e7519eccb5c58cf6e1ae44bb3';
const modelSha = '03026e4b13f90cc2bac6d6d6ff422f921c67d78b6bb67ae00c32723d97de7aaf';
const bundles = new WeakSet();
const zoneContexts = new WeakMap();

function requireValue(ok, message) {
  if (!ok) throw new Error(message);
}

function exactFields(obj, keys, label) {
  requireValue(obj && typeof obj === 'object' && !Array.isArray(obj) &&
    Object.keys(obj).length === keys.length && keys.every(key => Object.hasOwn(obj, key)),
  `Invalid ${label} fields.`);
}

function textField(value) {
  return typeof value === 'string' && value.length > 0 && value.length <= 256 &&
    value.trim().length > 0 && !/[\u0000-\u001f\u007f]/u.test(value);
}

function validId(value) {
  return typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/u.test(value);
}

function validSha(value) {
  return typeof value === 'string' && /^[a-f0-9]{64}$/u.test(value);
}

function fraction(value) {
  return Number.isFinite(value) && value >= 0 && value <= 1;
}

function utcMillis(value) {
  requireValue(typeof value === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/u.test(value),
    'Use UTC capture times including milliseconds.');
  const millis = Date.parse(value);
  requireValue(Number.isFinite(millis) && new Date(millis).toISOString() === value, 'Invalid UTC capture date.');
  return millis;
}

function freezeRecord(value) {
  if (value && typeof value === 'object') {
    Object.values(value).forEach(freezeRecord);
    Object.freeze(value);
  }
  return value;
}

// Read the encoded frame dimensions before the browser displays a preview. The worker
// re-encodes oriented input to plain JPEG, so an embedded EXIF rotation is ambiguous.
function checkJpeg(bytes, image) {
  requireValue(bytes.length >= 4 && bytes[0] === 0xff && bytes[1] === 0xd8 &&
    bytes.at(-2) === 0xff && bytes.at(-1) === 0xd9, 'Incomplete JPEG evidence.');
  const uint16 = i => bytes[i] * 256 + bytes[i + 1];
  let position = 2;
  let dimensionsVerified = false;
  while (position < bytes.length - 2) {
    requireValue(bytes[position] === 0xff, 'Malformed JPEG marker.');
    while (bytes[position] === 0xff) position++;
    const marker = bytes[position++];
    const length = uint16(position);
    requireValue(length >= 2 && position + length <= bytes.length - 2, 'Invalid JPEG segment length.');
    requireValue(marker !== 0xe1, 'Use a worker JPEG with orientation already applied.');
    if ([0xc0, 0xc1, 0xc2].includes(marker)) {
      requireValue(!dimensionsVerified && length >= 8 && uint16(position + 3) === image.height &&
        uint16(position + 5) === image.width, 'JPEG dimensions differ from the supplied evidence.');
      dimensionsVerified = true;
    }
    if (marker === 0xda) {
      requireValue(dimensionsVerified && length >= 6 && position + length < bytes.length - 2,
        'Missing JPEG image data or dimensions.');
      return;
    }
    position += length;
  }
  throw new Error('JPEG scan missing.');
}

function validateImage(image) {
  exactFields(image, ['mime', 'width', 'height', 'sha256', 'base64'], 'frame image');
  requireValue(image.mime === 'image/jpeg' && [image.width, image.height]
    .every(n => Number.isInteger(n) && n >= 1 && n <= 1280) && validSha(image.sha256),
  'Invalid frame image dimensions, MIME type or SHA-256.');
  const encoded = image.base64;
  requireValue(typeof encoded === 'string' && encoded.length > 0 &&
    encoded.length <= 4 * Math.ceil(maxJpegBytes / 3), 'JPEG evidence exceeds 256 KiB or is missing.');
  let decoded;
  try { decoded = atob(encoded); } catch { throw new Error('Invalid JPEG base64.'); }
  requireValue(decoded.length <= maxJpegBytes && btoa(decoded) === encoded, 'Invalid or oversized JPEG base64.');
  const bytes = Uint8Array.from(decoded, c => c.charCodeAt(0));
  checkJpeg(bytes, image);
  const digest = Array.from(sha256(bytes), byte => byte.toString(16).padStart(2, '0')).join('');
  requireValue(digest === image.sha256, 'JPEG SHA-256 differs from the supplied frame evidence.');
}

function validateDetection(detection, minScore) {
  exactFields(detection, ['classId', 'label', 'score', 'box'], 'detection');
  const {classId, label, score, box} = detection;
  requireValue(Number.isInteger(classId) && classId >= 0 && classId < WALDO_CLASSES.length &&
    label === WALDO_CLASSES[classId], 'Unknown or mismatched WALDO detection class.');
  requireValue(fraction(score) && score >= minScore, 'Detection score outside the stated extraction range.');
  requireValue(Array.isArray(box) && box.length === 4 && box.every(fraction) &&
    box[0] < box[2] && box[1] < box[3], 'Use a positive, normalized xyxy detection box.');
}

function validateModel(model, authored) {
  if (authored) {
    exactFields(model, ['id', 'minScore'], 'authored fixture model');
    requireValue(model.id === 'authored-fixture' && model.minScore === 0, 'Invalid authored fixture identity.');
    return;
  }
  exactFields(model, ['id', 'variant', 'revision', 'sha256', 'provider', 'minScore'], 'detector');
  requireValue(model.id === modelId && model.variant === 'S' && model.revision === revision &&
    model.sha256 === modelSha && ['CPUExecutionProvider', 'CUDAExecutionProvider'].includes(model.provider),
  'Unsupported detector model, revision, weight hash or provider.');
  requireValue(fraction(model.minScore) && model.minScore > 0, 'Invalid detector extraction threshold.');
}

export async function parseCameraEvidence(text) {
  requireValue(typeof text === 'string' && text.length <= MAX_CAMERA_EVIDENCE_BYTES &&
    new TextEncoder().encode(text).byteLength <= MAX_CAMERA_EVIDENCE_BYTES, 'Camera observations limit is 24 MiB.');
  const bundle = JSON.parse(text);
  exactFields(bundle, ['schema', 'cameraId', 'viewId', 'visitId', 'source', 'model', 'sampling', 'frames'], 'observations');
  requireValue(bundle.schema === 'brainsnn.site-camera-observations.v1' &&
    [bundle.cameraId, bundle.viewId, bundle.visitId].every(validId), 'Invalid observation schema, camera, view or visit ID.');
  const {source, model, sampling, frames} = bundle;
  exactFields(source, ['kind', 'name', 'sha256', 'captureStartUtc'], 'capture source');
  requireValue(['image', 'video', 'authored'].includes(source.kind) && textField(source.name) && validSha(source.sha256),
    'Invalid capture source.');
  const start = utcMillis(source.captureStartUtc);
  validateModel(model, source.kind === 'authored');
  exactFields(sampling, ['intervalSeconds', 'maxFrames'], 'sampling policy');
  requireValue(Number.isFinite(sampling.intervalSeconds) && sampling.intervalSeconds >= 0.001 &&
    Number.isInteger(sampling.maxFrames) && sampling.maxFrames >= 1 && sampling.maxFrames <= 128,
  'Use a finite sampling interval of at least 0.001 seconds and a cap of 1 to 128 frames.');
  requireValue(Array.isArray(frames) && frames.length >= 1 && frames.length <= sampling.maxFrames,
    'Frame count exceeds the requested sampling cap or the visit is empty.');
  const ids = new Set();
  let previousOffset = -1;
  for (const [index, frame] of frames.entries()) {
    exactFields(frame, ['id', 'offsetMs', 'capturedAtUtc', 'image', 'detections'], 'frame');
    requireValue(validId(frame.id) && !ids.has(frame.id), 'Frame IDs must be valid and unique.');
    ids.add(frame.id);
    requireValue(Number.isSafeInteger(frame.offsetMs) && frame.offsetMs > previousOffset &&
      utcMillis(frame.capturedAtUtc) === start + frame.offsetMs, 'Capture times and frame offsets must agree and increase.');
    // VFR can yield frames on opposite sides of a sample boundary just milliseconds apart.
    // The nth sample still cannot precede its nth boundary (allow clock quantization to ms).
    requireValue(index === 0 || frame.offsetMs + 1 >= index * sampling.intervalSeconds * 1000,
      'More samples than the requested interval allows at this capture time.');
    previousOffset = frame.offsetMs;
    validateImage(frame.image);
    requireValue(frame.image.width === frames[0].image.width && frame.image.height === frames[0].image.height,
      'A registered camera view must use consistent frame dimensions.');
    requireValue(Array.isArray(frame.detections) && frame.detections.length <= 300, 'Maximum 300 detections per frame.');
    frame.detections.forEach(detection => validateDetection(detection, model.minScore));
  }
  requireValue(source.kind !== 'image' || (frames.length === 1 && frames[0].offsetMs === 0),
    'A still source has exactly one frame at offset zero.');
  freezeRecord(bundle);
  bundles.add(bundle);
  return bundle;
}

function getFrame(bundle, id) {
  requireValue(bundles.has(bundle), 'Open and verify the camera observation bundle first.');
  const frame = bundle.frames.find(item => item.id === id);
  requireValue(frame, 'Frame does not belong to this evidence bundle.');
  return frame;
}

const epsilon = 1e-12;
function cross(a, b, c) {
  return (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
}
function onSegment(a, b, p) {
  return Math.abs(cross(a, b, p)) <= epsilon &&
    [0, 1].every(i => p[i] >= Math.min(a[i], b[i]) - epsilon && p[i] <= Math.max(a[i], b[i]) + epsilon);
}
function intersect(a, b, c, d) {
  if (onSegment(a,b,c) || onSegment(a,b,d) || onSegment(c,d,a) || onSegment(c,d,b)) return true;
  return (cross(a,b,c) > 0) !== (cross(a,b,d) > 0) && (cross(c,d,a) > 0) !== (cross(c,d,b) > 0);
}
function validatePolygon(points) {
  requireValue(Array.isArray(points) && points.length >= 3 && points.length <= 32 &&
    points.every(point => Array.isArray(point) && point.length === 2 && point.every(fraction)),
  'Draw a polygon with 3 to 32 normalized vertices.');
  const count = points.length;
  let area2 = 0;
  for (let i = 0; i < count; i++) {
    const a = points[i], b = points[(i + 1) % count], c = points[(i + 2) % count];
    requireValue(Math.hypot(b[0] - a[0], b[1] - a[1]) > epsilon, 'Zone contains repeated vertices.');
    requireValue(!onSegment(a, b, c) && !onSegment(b, c, a), 'Zone edges double back.');
    area2 += a[0] * b[1] - b[0] * a[1];
    for (let j = i + 2; j < count; j++) {
      if (i === 0 && j === count - 1) continue;
      requireValue(!intersect(a, b, points[j], points[(j + 1) % count]), 'Zone polygon crosses or touches itself.');
    }
  }
  requireValue(Math.abs(area2) > epsilon, 'Zone polygon has no area.');
}

function containsPoint(points, p) {
  let inside = false;
  for (let i = 0, j = points.length - 1; i < points.length; j = i++) {
    const a = points[j], b = points[i];
    if (onSegment(a, b, p)) return true;
    if ((a[1] > p[1]) !== (b[1] > p[1]) &&
      p[0] < a[0] + (b[0] - a[0]) * (p[1] - a[1]) / (b[1] - a[1])) inside = !inside;
  }
  return inside;
}

/** Place a marker on a normalized detector box using the same image coordinates as zone membership. */
export function cameraBoxAnchor([xMin, yMin, xMax, yMax], anchor = 'bottom-center') {
  requireValue(anchor === 'bottom-center' || anchor === 'box-center', 'Choose a supported box anchor.');
  return [(xMin + xMax) / 2, anchor === 'box-center' ? (yMin + yMax) / 2 : yMax];
}

export function registerCameraZone(bundle, frameId, {zoneName, polygon, classes = ['Truck'], threshold = 0.5, anchor = 'bottom-center'}) {
  const frame = getFrame(bundle, frameId);
  requireValue(anchor === 'bottom-center' || anchor === 'box-center', 'Choose a supported box anchor.');
  // Preserve existing bookmarks, calibration checksums and review receipts for the default placement.
  const version = anchor === 'bottom-center' ? {schema:zoneSchema} : {schema:centerZoneSchema, anchor};
  return validateCameraZone({
    ...version, zoneName, cameraId: bundle.cameraId, viewId: bundle.viewId,
    width: frame.image.width, height: frame.image.height, referenceFrameSha256: frame.image.sha256,
    referenceSourceKind: bundle.source.kind === 'authored' ? 'authored' : 'capture',
    referenceSourceSha256: bundle.source.sha256, referenceOffsetMs: frame.offsetMs, polygon, classes, threshold,
  }, bundle);
}

export function validateCameraZone(value, bundle) {
  requireValue(bundles.has(bundle), 'Open and verify the camera observation bundle first.');
  if (zoneContexts.get(value)?.has(bundle)) return value;
  const centerZone = value?.schema === centerZoneSchema;
  const fields = ['schema', 'zoneName', 'cameraId', 'viewId', 'width', 'height', 'referenceFrameSha256',
    'referenceSourceKind', 'referenceSourceSha256', 'referenceOffsetMs', 'polygon', 'classes', 'threshold'];
  exactFields(value, centerZone ? [...fields, 'anchor'] : fields, 'zone');
  requireValue(centerZone ? value.anchor === 'box-center' : value.schema === zoneSchema, 'Invalid zone schema or anchor.');
  requireValue(textField(value.zoneName) && value.zoneName.trim() === value.zoneName,
    'Invalid zone name or schema.');
  requireValue(value.cameraId === bundle.cameraId && value.viewId === bundle.viewId, 'Zone camera or fixed view differs.');
  const image = bundle.frames[0].image;
  requireValue(value.width === image.width && value.height === image.height, 'Zone camera frame dimensions differ.');
  const sourceKind = bundle.source.kind === 'authored' ? 'authored' : 'capture';
  requireValue(value.referenceSourceKind === sourceKind, 'Zone registration and observations have different source kinds.');
  requireValue(validSha(value.referenceFrameSha256) && validSha(value.referenceSourceSha256) &&
    Number.isSafeInteger(value.referenceOffsetMs) && value.referenceOffsetMs >= 0, 'Invalid zone reference frame or source.');
  if (value.referenceSourceSha256 === bundle.source.sha256) {
    const reference = bundle.frames.find(frame => frame.offsetMs === value.referenceOffsetMs);
    requireValue(!reference || reference.image.sha256 === value.referenceFrameSha256, 'Zone registration frame has changed.');
  }
  requireValue(Array.isArray(value.classes) && value.classes.length > 0 && value.classes.length <= WALDO_CLASSES.length &&
    new Set(value.classes).size === value.classes.length && value.classes.every(label => WALDO_CLASSES.includes(label)),
  'Choose at least one unique supported object class.');
  requireValue(fraction(value.threshold) && value.threshold >= bundle.model.minScore,
    'Zone threshold must be at least the detector extraction threshold and at most 1.');
  validatePolygon(value.polygon);
  const zone = zoneContexts.has(value) ? value : freezeRecord({
    ...value, polygon: value.polygon.map(point => [...point]), classes: [...value.classes],
  });
  if (!zoneContexts.has(zone)) zoneContexts.set(zone, new WeakSet());
  zoneContexts.get(zone).add(bundle);
  return zone;
}

export function evaluateCameraZone(bundle, frameId, value, options = {}) {
  const frame = getFrame(bundle, frameId);
  const zone = validateCameraZone(value, bundle);
  requireValue(options && typeof options === 'object' && !Array.isArray(options) &&
    Object.keys(options).every(key => key === 'threshold'), 'Only the threshold can be varied during evaluation.');
  const {threshold} = options;
  const cutoff = threshold === undefined ? zone.threshold : threshold;
  requireValue(fraction(cutoff) && cutoff >= bundle.model.minScore, 'Threshold is outside the detector extraction range.');
  const matches = frame.detections.filter(({label, score, box}) => zone.classes.includes(label) && score >= cutoff &&
    containsPoint(zone.polygon, cameraBoxAnchor(box, zone.anchor)));
  return Object.freeze({
    status: matches.length ? 'occupied-candidate' : 'unknown', matches: Object.freeze(matches),
    frameId: frame.id, capturedAt: frame.capturedAtUtc, zoneName: zone.zoneName,
  });
}
