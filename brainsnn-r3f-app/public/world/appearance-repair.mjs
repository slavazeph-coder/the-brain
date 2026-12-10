/** Deterministic, source-conditioned appearance preview. No learned model or geometry edit. */
export const MAX_APPEARANCE_INPUT_BYTES = 48 * 1024 ** 2;
export const MAX_APPEARANCE_SOURCE_BYTES = 64 * 1024 ** 2;
export const APPEARANCE_REPAIR_LIMITS = Object.freeze({
  inputBytes: MAX_APPEARANCE_INPUT_BYTES, sourceBytes: MAX_APPEARANCE_SOURCE_BYTES,
  views: 8, targetPixels: 262144, sourcePixels: 1048576, dimension: 4096,
});
export const APPEARANCE_REPAIR_METHOD = 'BrainSNN depth-tested source reprojection v1';
const INPUT_SCHEMA = 'brainsnn.appearance-repair.v1';
const REVIEW_SCHEMA = 'brainsnn.appearance-repair-review.v1';
const RESULT_SCHEMA = 'brainsnn.appearance-repair-result.v1';
const encoder = new TextEncoder();
// Expose a BOM to strict JSON validation instead of silently changing retained input bytes.
const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
const contexts = new WeakMap();
const results = new WeakMap();
const check = (ok, message) => { if (!ok) throw new Error(message); };
const finite = Number.isFinite;
const integer = (v, lo, hi) => Number.isSafeInteger(v) && v >= lo && v <= hi;
const digest = v => typeof v === 'string' && /^[a-f0-9]{64}$/.test(v);
const label = (v, max = 512) => typeof v === 'string' && v.length > 0 && v.length <= max && v.trim() === v && !/[\x00-\x1f\x7f]/u.test(v);
const id = v => typeof v === 'string' && /^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/.test(v);
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
const close = (a, b, eps = 1e-7) => Math.abs(a - b) <= eps;

function ownBytes(value, limit, name) {
  const bytes = value instanceof ArrayBuffer ? new Uint8Array(value) : value;
  check(bytes instanceof Uint8Array && bytes.buffer instanceof ArrayBuffer && bytes.byteLength > 0 && bytes.byteLength <= limit,
    `${name} must contain 1 to ${limit} bytes.`);
  // Buffer.slice() is a view. Construct a Uint8Array to own the data before any await.
  return new Uint8Array(bytes);
}

export async function appearanceSha256(value) {
  const bytes = typeof value === 'string' ? encoder.encode(value) : new Uint8Array(value);
  return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)), n => n.toString(16).padStart(2, '0')).join('');
}

function keys(object, allowed, name) {
  check(object && typeof object === 'object' && !Array.isArray(object), `${name} must be an object.`);
  check(Object.keys(object).every(k => allowed.includes(k)), `${name} contains an unsupported field.`);
}

/** JSON.parse silently overwrites duplicates, so scan every object before parsing it. */
function strictJson(text) {
  let i = 0;
  const ws = () => { while (i < text.length && /[\x20\t\r\n]/.test(text[i])) i++; };
  function string() {
    const start = i++;
    while (i < text.length) {
      const c = text[i++];
      if (c === '"') return JSON.parse(text.slice(start, i));
      if (c === '\\') i++;
    }
    throw new Error('Unterminated JSON string.');
  }
  function value(depth) {
    check(depth <= 32, 'Appearance JSON nesting exceeds 32 levels.');
    ws();
    if (text[i] === '{') {
      i++; ws(); const seen = new Set();
      if (text[i] === '}') { i++; return; }
      while (i < text.length) {
        check(text[i] === '"', 'Invalid JSON object key.');
        const key = string();
        check(!seen.has(key), `Duplicate JSON key: ${key.slice(0, 80)}.`);
        seen.add(key); ws(); check(text[i++] === ':', 'Invalid JSON object.');
        value(depth + 1); ws();
        if (text[i] === '}') { i++; return; }
        check(text[i++] === ',', 'Invalid JSON object separator.'); ws();
      }
    } else if (text[i] === '[') {
      i++; ws(); if (text[i] === ']') { i++; return; }
      while (i < text.length) {
        value(depth + 1); ws();
        if (text[i] === ']') { i++; return; }
        check(text[i++] === ',', 'Invalid JSON array separator.');
      }
    } else if (text[i] === '"') { string(); return; }
    else {
      const start = i;
      while (i < text.length && !/[\x20\t\r\n,\]}]/.test(text[i])) i++;
      check(i > start, 'Invalid JSON value.');
      JSON.parse(text.slice(start, i)); return;
    }
    throw new Error('Unterminated JSON value.');
  }
  try { value(0); ws(); check(i === text.length, 'Trailing JSON content.'); return JSON.parse(text); }
  catch (error) { throw new Error(`Invalid appearance JSON: ${error.message}`); }
}

function canonical(value) {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value && typeof value === 'object') return `{${Object.keys(value).sort().map(k => `${JSON.stringify(k)}:${canonical(value[k])}`).join(',')}}`;
  return JSON.stringify(value);
}

function rigidPose(m) {
  if (!Array.isArray(m) || m.length !== 4 || !m.every(row => Array.isArray(row) && row.length === 4 && row.every(v => finite(v) && Math.abs(v) <= 1e9))) return false;
  if (!m[3].every((v, j) => close(v, Number(j === 3), 1e-10))) return false;
  const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  const [a, b, c] = m;
  const det = a[0] * (b[1] * c[2] - b[2] * c[1]) - a[1] * (b[0] * c[2] - b[2] * c[0]) + a[2] * (b[0] * c[1] - b[1] * c[0]);
  return close(det, 1, 1e-6) && [a, b, c].every(row => close(dot(row, row), 1, 1e-6))
    && [dot(a, b), dot(a, c), dot(b, c)].every(v => close(v, 0, 1e-6));
}

const samePose = (a, b) => a.every((row, i) => row.every((v, j) => close(v, b[i][j], 1e-8)));
const cameraFields = frame => ({ id: frame.id, width: frame.width, height: frame.height, fx: frame.fx, fy: frame.fy, cx: frame.cx, cy: frame.cy, worldFromCamera: frame.worldFromCamera });

function frame(raw, source) {
  keys(raw, ['id', 'width', 'height', 'fx', 'fy', 'cx', 'cy', 'worldFromCamera', 'rgb', ...(source ? ['depth'] : [])], 'Camera frame');
  check(id(raw.id), 'Each camera needs a stable ID of up to 64 characters.');
  check(integer(raw.width, 1, APPEARANCE_REPAIR_LIMITS.dimension) && integer(raw.height, 1, APPEARANCE_REPAIR_LIMITS.dimension), 'Camera raster dimensions are invalid.');
  const pixels = raw.width * raw.height;
  check(source || pixels <= APPEARANCE_REPAIR_LIMITS.targetPixels, 'Target exceeds 262144 pixels.');
  check([raw.fx, raw.fy].every(v => finite(v) && v >= 1e-6 && v <= 1e6)
    && finite(raw.cx) && Math.abs(raw.cx) <= raw.width * 4 && finite(raw.cy) && Math.abs(raw.cy) <= raw.height * 4
    && rigidPose(raw.worldFromCamera), 'Invalid pinhole calibration or rigid camera-to-world pose.');
  check(Array.isArray(raw.rgb) && raw.rgb.length === 3 * pixels && raw.rgb.every(v => integer(v, 0, 255)), 'RGB must contain exactly three uint8 values per pixel.');
  if (source) check(Array.isArray(raw.depth) && raw.depth.length === pixels && raw.depth.every(v => v === null || finite(v) && v > 0 && v <= 1e9),
    'Source depth must contain positive finite camera-Z values or null for unknown.');
  const pose = Object.freeze(raw.worldFromCamera.map(row => Object.freeze([...row])));
  return Object.freeze({ ...cameraFields(raw), worldFromCamera: pose, rgb: Object.freeze([...raw.rgb]), ...(source ? { depth: Object.freeze([...raw.depth]) } : {}) });
}

function validateInput(raw) {
  keys(raw, ['schema', 'source', 'provenance', 'conventions', 'target', 'views', 'settings'], 'Appearance input');
  check(raw.schema === INPUT_SCHEMA, `Choose ${INPUT_SCHEMA} input or a saved appearance review.`);
  keys(raw.source, ['name', 'sha256', 'bytes'], 'Source');
  check(label(raw.source.name, 256) && !/[\\/]/.test(raw.source.name) && digest(raw.source.sha256)
    && integer(raw.source.bytes, 1, MAX_APPEARANCE_SOURCE_BYTES), 'Source needs a filename, SHA-256 and exact byte count.');
  keys(raw.provenance, ['kind', 'description', 'poseSource', 'scaleBasis'], 'Provenance');
  check(['authored', 'provided'].includes(raw.provenance.kind)
    && ['description', 'poseSource', 'scaleBasis'].every(k => label(raw.provenance[k])), 'Declare the capture origin, pose source and scale basis.');
  const conventions = { cameraAxes: 'camera-x-right-y-down-z-forward', poseConvention: 'camera-to-world', depthConvention: 'camera-z', depthUnits: 'source-units', colorSpace: 'srgb8' };
  keys(raw.conventions, Object.keys(conventions), 'Conventions');
  check(Object.entries(conventions).every(([k, v]) => raw.conventions[k] === v), 'Unsupported camera, depth or color convention.');
  check(Array.isArray(raw.views) && raw.views.length >= 1 && raw.views.length <= APPEARANCE_REPAIR_LIMITS.views, 'Supply 1 to 8 posed source views.');
  check(raw.views.every(v => integer(v?.width, 1, APPEARANCE_REPAIR_LIMITS.dimension) && integer(v?.height, 1, APPEARANCE_REPAIR_LIMITS.dimension))
    && raw.views.reduce((sum, v) => sum + v.width * v.height, 0) <= APPEARANCE_REPAIR_LIMITS.sourcePixels, 'Source views exceed 1048576 total pixels.');
  const target = frame(raw.target, false), views = raw.views.map(v => frame(v, true)).sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
  const ids = new Set([target.id]);
  for (let i = 0; i < views.length; i++) {
    check(!ids.has(views[i].id), 'Target and source camera IDs must be distinct.'); ids.add(views[i].id);
    check(!samePose(views[i].worldFromCamera, target.worldFromCamera), 'A target camera cannot also be a source view; keep the target held out.');
    check(views.slice(0, i).every(v => !samePose(v.worldFromCamera, views[i].worldFromCamera)), 'Duplicate source poses cannot increase independent support.');
  }
  const defaults = { relativeDepthTolerance: 0.08, colorDisagreementThreshold: 0.12, minViews: 1 };
  if (raw.settings !== undefined) keys(raw.settings, Object.keys(defaults), 'Settings');
  const settings = { ...defaults, ...raw.settings };
  check(finite(settings.relativeDepthTolerance) && settings.relativeDepthTolerance > 0 && settings.relativeDepthTolerance <= 0.5
    && finite(settings.colorDisagreementThreshold) && settings.colorDisagreementThreshold >= 0 && settings.colorDisagreementThreshold <= 1
    && integer(settings.minViews, 1, views.length), 'Invalid depth tolerance, linear-color threshold or minimum source support.');
  return Object.freeze({ schema: INPUT_SCHEMA, source: Object.freeze({ ...raw.source }), provenance: Object.freeze({ ...raw.provenance }),
    conventions: Object.freeze(conventions), target, views: Object.freeze(views), settings: Object.freeze(settings) });
}

function floatBytes(values, bytesPerValue) {
  const bytes = new Uint8Array(values.length * bytesPerValue), view = new DataView(bytes.buffer);
  for (let i = 0; i < values.length; i++) {
    if (bytesPerValue === 8) view.setFloat64(i * 8, values[i] ?? 0, true);
    else view.setFloat32(i * 4, values[i], true);
  }
  return bytes;
}

async function inputRasterIdentity(input) {
  const frames = [];
  for (const f of [input.target, ...input.views]) frames.push({ id: f.id, rgbSha256: await appearanceSha256(Uint8Array.from(f.rgb)),
    ...(f.depth ? { depthSha256: await appearanceSha256(floatBytes(f.depth, 8)), depthEncoding: 'float64-le; zero=unknown' } : {}) });
  return { frames, sha256: await appearanceSha256(canonical(frames)) };
}

/** Own all bytes synchronously. Registration remains a producer declaration. */
export async function createAppearanceRepairContext({ sourceBytes, inputBytes }) {
  const source = ownBytes(sourceBytes, MAX_APPEARANCE_SOURCE_BYTES, 'Source'), supplied = ownBytes(inputBytes, MAX_APPEARANCE_INPUT_BYTES, 'Appearance input');
  let text;
  try { text = decoder.decode(supplied); } catch { throw new Error('Appearance input must be valid UTF-8 JSON.'); }
  let raw = strictJson(text), review = null;
  if (raw?.schema === REVIEW_SCHEMA) {
    review = raw;
    keys(review, ['schema', 'method', 'source', 'inputJson', 'inputSha256', 'inputBytes', 'rasterSha256', 'cameraSha256', 'result'], 'Saved review');
    check(typeof review.inputJson === 'string' && review.inputJson.length <= MAX_APPEARANCE_INPUT_BYTES, 'Saved review is missing its original input JSON.');
    text = review.inputJson; raw = strictJson(text);
  }
  const originalInputBytes = encoder.encode(text);
  check(originalInputBytes.length <= MAX_APPEARANCE_INPUT_BYTES, 'Saved review input exceeds 48 MiB.');
  const input = validateInput(raw); // Full validation before any asynchronous digest.
  const sourceSha256 = await appearanceSha256(source);
  check(source.length === input.source.bytes && sourceSha256 === input.source.sha256, 'Appearance input does not match the exact original source bytes.');
  const inputSha256 = await appearanceSha256(originalInputBytes);
  const cameraSha256 = await appearanceSha256(canonical({ target: cameraFields(input.target), views: input.views.map(cameraFields), conventions: input.conventions }));
  const rasters = await inputRasterIdentity(input);
  const context = Object.freeze({ schema: 'brainsnn.appearance-repair-context.v1', input, source: input.source,
    inputSha256, rasterSha256: rasters.sha256, cameraSha256, inputBytes: new Uint8Array(originalInputBytes), replayVerified: Boolean(review) });
  contexts.set(context, { input, text, originalInputBytes, source, inputSha256, cameraSha256, rasterSha256: rasters.sha256, frameRasters: rasters.frames });
  if (review) {
    check(review.method === APPEARANCE_REPAIR_METHOD && canonical(review.source) === canonical(input.source)
      && review.inputBytes === originalInputBytes.length && review.inputSha256 === inputSha256 && review.rasterSha256 === rasters.sha256
      && review.cameraSha256 === cameraSha256, 'Saved review input, source or camera identity changed.');
    const replay = await repairAppearance(context);
    check(canonical(review.result) === canonical(results.get(replay).receipt), 'Saved appearance output does not reproduce from the retained input.');
  }
  return context;
}

function toWorld(frame, x, y, z) {
  const m = frame.worldFromCamera, a = (x - frame.cx) * z / frame.fx, b = (y - frame.cy) * z / frame.fy;
  return [m[0][0] * a + m[0][1] * b + m[0][2] * z + m[0][3], m[1][0] * a + m[1][1] * b + m[1][2] * z + m[1][3], m[2][0] * a + m[2][1] * b + m[2][2] * z + m[2][3]];
}

function toCamera(frame, p) {
  const m = frame.worldFromCamera, x = p[0] - m[0][3], y = p[1] - m[1][3], z = p[2] - m[2][3];
  return [m[0][0] * x + m[1][0] * y + m[2][0] * z, m[0][1] * x + m[1][1] * y + m[2][1] * z, m[0][2] * x + m[1][2] * y + m[2][2] * z];
}

function project(frame, world) {
  const [x, y, z] = toCamera(frame, world);
  if (!(z > 1e-12) || !finite(z)) return null;
  const u = frame.fx * x / z + frame.cx, v = frame.fy * y / z + frame.cy;
  if (!finite(u) || !finite(v) || u < -0.5 || v < -0.5 || u >= frame.width - 0.5 || v >= frame.height - 0.5) return null;
  return { x: u, y: v, z, index: Math.floor(v + 0.5) * frame.width + Math.floor(u + 0.5) };
}

const srgbToLinear = value => { const c = value / 255; return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; };
const linearToSrgb = value => { const c = clamp(value, 0, 1); return Math.round(255 * (c <= 0.0031308 ? 12.92 * c : 1.055 * c ** (1 / 2.4) - 0.055)); };
const LINEAR = Float64Array.from({ length: 256 }, (_, i) => srgbToLinear(i));

function magnificationAt(source, target, world, sourceProjection) {
  const pc = toCamera(target, world), z = pc[2], sm = source.worldFromCamera, tm = target.worldFromCamera;
  // Local source image plane at fixed depth. This is a resampling estimate, not a recovered surface normal.
  const axes = [0, 1].map(column => [0, 1, 2].map(row => tm[0][row] * sm[0][column] + tm[1][row] * sm[1][column] + tm[2][row] * sm[2][column]));
  const columns = axes.map((a, i) => {
    const s = sourceProjection.z / (i === 0 ? source.fx : source.fy);
    return [target.fx * (a[0] * z - pc[0] * a[2]) * s / (z * z), target.fy * (a[1] * z - pc[1] * a[2]) * s / (z * z)];
  });
  return clamp(Math.abs(columns[0][0] * columns[1][1] - columns[0][1] * columns[1][0]), 1e-6, 1e6);
}

function compute(input) {
  const { target, views, settings } = input, n = target.width * target.height, tolerance = settings.relativeDepthTolerance;
  const proposals = views.map(() => new Float64Array(n));
  let projectedSamples = 0, sourceDepthSamples = 0;
  for (let s = 0; s < views.length; s++) {
    const view = views[s], buffer = proposals[s];
    for (let j = 0; j < view.depth.length; j++) {
      const d = view.depth[j]; if (d === null) continue; sourceDepthSamples++;
      const p = project(target, toWorld(view, j % view.width, Math.floor(j / view.width), d));
      if (!p) continue; projectedSamples++;
      if (!buffer[p.index] || p.z < buffer[p.index]) buffer[p.index] = p.z;
    }
  }
  const originalRgb = Uint8Array.from(target.rgb), reprojectedRgb = new Uint8Array(3 * n), repairedRgb = new Uint8Array(originalRgb);
  const supportCount = new Uint8Array(n), coverageMask = new Uint8Array(n), conflictMask = new Uint8Array(n), repairMask = new Uint8Array(n), dominantSourceIndex = new Uint8Array(n);
  const confidence = new Float32Array(n), colorDisagreement = new Float32Array(n), magnification = new Float32Array(n), targetDepth = new Float32Array(n);
  let rejectedProposals = 0, geometricRejectedPixels = 0, observedPixels = 0, coveredPixels = 0, repairedPixels = 0, conflictPixels = 0, insufficientSupportPixels = 0;
  for (let i = 0; i < n; i++) {
    const x = i % target.width, y = Math.floor(i / target.width);
    const candidates = proposals.map((buffer, sourceIndex) => ({ d: buffer[i], sourceIndex })).filter(p => p.d > 0).sort((a, b) => a.d - b.d || a.sourceIndex - b.sourceIndex);
    let chosen = null, supporters = null;
    for (const candidate of candidates) {
      const world = toWorld(target, x, y, candidate.d), samples = [];
      let contradicted = false;
      for (let k = 0; k < views.length; k++) {
        const view = views[k], p = project(view, world); if (!p) continue;
        const d = view.depth[p.index]; if (d === null) continue;
        if (d > p.z * (1 + tolerance)) { contradicted = true; break; }
        const relativeError = Math.abs(d - p.z) / Math.max(d, p.z);
        if (relativeError <= tolerance) samples.push({ k, p, relativeError });
      }
      if (contradicted) { rejectedProposals++; continue; }
      if (samples.length) { chosen = world; supporters = samples; targetDepth[i] = candidate.d; break; }
    }
    if (!supporters) { if (candidates.length) geometricRejectedPixels++; continue; }
    observedPixels++; supportCount[i] = supporters.length;
    const low = [Infinity, Infinity, Infinity], high = [-Infinity, -Infinity, -Infinity], sum = [0, 0, 0];
    let weights = 0, mag = 0, bestWeight = -1;
    for (const s of supporters) {
      const view = views[s.k], m = magnificationAt(view, target, chosen, s.p);
      const weight = 1 / ((1 + s.relativeError / tolerance) * Math.max(1, m));
      for (let channel = 0; channel < 3; channel++) {
        const color = LINEAR[view.rgb[s.p.index * 3 + channel]];
        low[channel] = Math.min(low[channel], color); high[channel] = Math.max(high[channel], color); sum[channel] += weight * color;
      }
      if (weight > bestWeight) { bestWeight = weight; dominantSourceIndex[i] = s.k + 1; }
      weights += weight; mag += weight * m;
    }
    const disagreement = Math.max(...high.map((v, c) => v - low[c]));
    colorDisagreement[i] = disagreement; magnification[i] = mag / weights;
    for (let c = 0; c < 3; c++) reprojectedRgb[i * 3 + c] = linearToSrgb(sum[c] / weights);
    if (disagreement > settings.colorDisagreementThreshold) { conflictMask[i] = 1; conflictPixels++; }
    if (supporters.length >= settings.minViews) { coverageMask[i] = 1; coveredPixels++; }
    else insufficientSupportPixels++;
    if (coverageMask[i] && !conflictMask[i]) {
      repairedPixels++; repairMask[i] = 1;
      for (let c = 0; c < 3; c++) repairedRgb[i * 3 + c] = reprojectedRgb[i * 3 + c];
      confidence[i] = clamp((supporters.length / views.length) * (1 - disagreement) / Math.max(1, magnification[i]), 0, 1);
    }
  }
  const summary = { pixelCount: n, sourceViewCount: views.length, observedPixels, coveredPixels, repairedPixels, conflictPixels,
    unobservedPixels: n - observedPixels, insufficientSupportPixels, coverageFraction: coveredPixels / n, repairedFraction: repairedPixels / n,
    rejectedProposals, geometricRejectedPixels, sourceDepthSamples, projectedSamples };
  const diagnostics = { geometryModified: false, learnedModelExecuted: false, metricAccuracyVerified: false, physicalRobotValidated: false,
    sourceRegistrationVerified: false, targetHeldOutByIdAndPose: true, sourceViewOrder: views.map(v => v.id),
    depthUnits: 'source-units', projection: 'nearest pixel centres; per-source z-buffer; contradicted depth withheld; bilateral depth visibility',
    color: 'visible source RGB blended in linear sRGB; conflicting or insufficient support retains original target RGB',
    confidence: 'uncalibrated display score from support fraction, color agreement and local image-plane magnification',
    unsupportedPixels: 'original target rendering retained; no inpainting or geometric completion' };
  return { width: target.width, height: target.height, originalRgb, reprojectedRgb, repairedRgb, supportCount, coverageMask, conflictMask, repairMask,
    dominantSourceIndex, confidence, colorDisagreement, magnification, targetDepth, summary, diagnostics };
}

const BYTE_RASTERS = ['originalRgb', 'reprojectedRgb', 'repairedRgb', 'supportCount', 'coverageMask', 'conflictMask', 'repairMask', 'dominantSourceIndex'];
const FLOAT_RASTERS = ['confidence', 'colorDisagreement', 'magnification', 'targetDepth'];

async function rasterHashes(result) {
  const hashes = {};
  for (const name of BYTE_RASTERS) hashes[name] = { sha256: await appearanceSha256(result[name]), encoding: 'uint8', values: result[name].length };
  for (const name of FLOAT_RASTERS) hashes[name] = { sha256: await appearanceSha256(floatBytes(result[name], 4)), encoding: 'float32-le', values: result[name].length };
  return hashes;
}

async function makeReceipt(state, result) {
  const receipt = { schema: RESULT_SCHEMA, method: APPEARANCE_REPAIR_METHOD, sourceSha256: state.input.source.sha256, inputSha256: state.inputSha256,
    rasterSha256: state.rasterSha256, cameraSha256: state.cameraSha256, width: result.width, height: result.height,
    summary: structuredClone(result.summary), diagnostics: structuredClone(result.diagnostics), rasters: await rasterHashes(result) };
  return { ...receipt, resultSha256: await appearanceSha256(canonical(receipt)) };
}

/** The context keeps immutable input separate from all displayed output buffers. */
export async function repairAppearance(context) {
  const state = contexts.get(context); check(state, 'Open the appearance input in this worker before running repair.');
  const computed = compute(state.input), receipt = await makeReceipt(state, computed);
  const result = { ...computed, schema: RESULT_SCHEMA, method: APPEARANCE_REPAIR_METHOD, sourceSha256: receipt.sourceSha256, inputSha256: receipt.inputSha256,
    rasterSha256: receipt.rasterSha256, cameraSha256: receipt.cameraSha256, rasters: structuredClone(receipt.rasters), resultSha256: receipt.resultSha256 };
  results.set(result, { context, receipt });
  return result;
}

/** Store exact input plus a recomputable receipt; outputs are reproduced when reopened. */
export async function exportAppearanceRepair(context, result) {
  const state = contexts.get(context), known = results.get(result);
  check(state && known?.context === context, 'Run this source/input before saving its review.');
  // Snapshot every externally reachable value before the first digest await.
  const snapshot = { width: result.width, height: result.height, summary: structuredClone(result.summary), diagnostics: structuredClone(result.diagnostics) };
  for (const name of BYTE_RASTERS) { check(result[name] instanceof Uint8Array, 'Appearance raster type changed.'); snapshot[name] = new Uint8Array(result[name]); }
  for (const name of FLOAT_RASTERS) { check(result[name] instanceof Float32Array, 'Appearance raster type changed.'); snapshot[name] = new Float32Array(result[name]); }
  const publicIdentity = { schema: result.schema, method: result.method, sourceSha256: result.sourceSha256, inputSha256: result.inputSha256,
    rasterSha256: result.rasterSha256, cameraSha256: result.cameraSha256, resultSha256: result.resultSha256, rasters: structuredClone(result.rasters) };
  const receipt = await makeReceipt(state, snapshot);
  check(canonical(receipt) === canonical(known.receipt) && Object.entries(publicIdentity).every(([k, v]) => canonical(v) === canonical(receipt[k])), 'Displayed appearance output changed; rerun before saving.');
  const review = { schema: REVIEW_SCHEMA, method: APPEARANCE_REPAIR_METHOD, source: { ...state.input.source }, inputJson: state.text,
    inputSha256: state.inputSha256, inputBytes: state.originalInputBytes.length, rasterSha256: state.rasterSha256, cameraSha256: state.cameraSha256, result: receipt };
  check(encoder.encode(JSON.stringify(review)).length <= MAX_APPEARANCE_INPUT_BYTES, 'Saved review exceeds 48 MiB; reduce the input rasters to leave room for the review record.');
  return review;
}
