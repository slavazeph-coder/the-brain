/* Independent, local template/displacement review. No model weights or body templates. */
export const MAX_TEMPLATE_BYTES = 32 * 1024 ** 2;
export const MAX_SURFACE_BYTES = 64 * 1024 ** 2;
export const MAX_VERTICES = 200000;
export const MAX_FACES = 400000;
export const MAX_BONES = 64;
export const MAX_COORDINATE_METRES = 100;
export const MAX_OFFSET_METRES = 2;

const ENCODER = new TextEncoder();
const DECODER = new TextDecoder('utf-8', { fatal: true });
const ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,63}$/;
const SHA = /^[a-f0-9]{64}$/;
const STATES = new WeakMap();
const AREA_SQUARED_EPSILON = 1e-24;

function requireValue(ok, message) { if (!ok) throw new Error(message); }
function record(value, name, required, optional = []) {
  requireValue(value && typeof value === 'object' && !Array.isArray(value), `${name} must be an object.`);
  const keys = Object.keys(value);
  requireValue(keys.every(k => required.includes(k) || optional.includes(k)), `${name} contains an unsupported field.`);
  requireValue(required.every(k => Object.hasOwn(value, k)), `${name} is missing a required field.`);
  return value;
}
function finite(value, name, limit) {
  requireValue(typeof value === 'number' && Number.isFinite(value) && Math.abs(value) <= limit,
    `${name} must be a finite number within ±${limit}.`);
  return value;
}
function vector(value, size, name, limit) {
  requireValue(Array.isArray(value) && value.length === size, `${name} must contain ${size} numbers.`);
  for (let i = 0; i < size; i++) finite(value[i], name, limit);
  return value;
}
function textValue(value, name, limit = 120) {
  requireValue(typeof value === 'string' && value.length > 0 && value.length <= limit && !/[\x00-\x1f\x7f]/.test(value), `${name} must be bounded text.`);
}
function identifier(value, name) { requireValue(typeof value === 'string' && ID.test(value), `${name} must be a stable ASCII identifier (1–64 characters).`); }
function freeze(value) {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    for (const child of Object.values(value)) freeze(child);
    Object.freeze(value);
  }
  return value;
}
function bytes(value, limit, name) {
  let view;
  if (value instanceof Uint8Array) view = value;
  else if (value instanceof ArrayBuffer) view = new Uint8Array(value);
  else throw new Error(`${name} must be UTF-8 bytes.`);
  requireValue(view.byteLength >= 2 && view.byteLength <= limit, `${name} exceeds its ${limit / 1024 ** 2} MiB JSON limit or is empty.`);
  // Snapshot caller-owned bytes before parsing and hashing, including shared buffers.
  return new Uint8Array(view);
}
function parse(value, name) {
  try { return JSON.parse(DECODER.decode(value)); }
  catch { throw new Error(`${name} must be valid UTF-8 JSON.`); }
}
async function sha256(value) {
  requireValue(globalThis.crypto?.subtle, 'SHA-256 requires a secure browser context.');
  const result = await globalThis.crypto.subtle.digest('SHA-256', value);
  return Array.from(new Uint8Array(result), x => x.toString(16).padStart(2, '0')).join('');
}
function labels(value, count, name) {
  requireValue(Array.isArray(value) && value.length === count, `${name} must match the vertex count.`);
  const unique = new Set();
  for (const label of value) { textValue(label, name, 64); unique.add(label); }
  requireValue(unique.size <= 256, `${name} allows at most 256 classes.`);
}
function areaVector(positions, a, b, c) {
  const i = a * 3, j = b * 3, k = c * 3;
  const x1 = positions[j] - positions[i], y1 = positions[j + 1] - positions[i + 1], z1 = positions[j + 2] - positions[i + 2];
  const x2 = positions[k] - positions[i], y2 = positions[k + 1] - positions[i + 1], z2 = positions[k + 2] - positions[i + 2];
  return [y1 * z2 - z1 * y2, z1 * x2 - x1 * z2, x1 * y2 - y1 * x2];
}
function squaredLength(v) { return v[0] ** 2 + v[1] ** 2 + v[2] ** 2; }
function validateTemplate(template) {
  record(template, 'Template', ['schema', 'template', 'units', 'coordinateFrame', 'vertices', 'vertexIds', 'faces'], ['name', 'labels', 'uv', 'rig']);
  requireValue(template.schema === 'brainsnn.clothed-template.v1', 'Unsupported template schema.');
  record(template.template, 'Template identity', ['id', 'revision', 'restBasis']);
  identifier(template.template.id, 'Template id'); identifier(template.template.revision, 'Template revision');
  requireValue(['mean', 'shaped'].includes(template.template.restBasis), 'Template restBasis must be mean or shaped.');
  requireValue(template.units === 'metres' && template.coordinateFrame === 'right-handed-y-up', 'Template must declare metres and right-handed-y-up coordinates.');
  if (template.name !== undefined) textValue(template.name, 'Template name');
  const n = template.vertices?.length;
  requireValue(Array.isArray(template.vertices) && n >= 3 && n <= MAX_VERTICES, `Template requires 3–${MAX_VERTICES} vertices.`);
  const canonical = new Float64Array(n * 3);
  for (let i = 0; i < n; i++) canonical.set(vector(template.vertices[i], 3, 'Template vertex', MAX_COORDINATE_METRES), i * 3);
  requireValue(Array.isArray(template.vertexIds) && template.vertexIds.length === n, 'Stable vertexIds must match the vertex count.');
  const ids = new Set();
  for (const id of template.vertexIds) { identifier(id, 'Vertex id'); requireValue(!ids.has(id), 'Vertex ids must be unique.'); ids.add(id); }
  requireValue(Array.isArray(template.faces) && template.faces.length >= 1 && template.faces.length <= MAX_FACES, `Template requires 1–${MAX_FACES} triangle faces.`);
  const faces = new Uint32Array(template.faces.length * 3), seen = new Set(), edges = new Map(), displayCanonical = new Float32Array(canonical);
  for (let i = 0; i < template.faces.length; i++) {
    const face = template.faces[i];
    requireValue(Array.isArray(face) && face.length === 3 && face.every(x => Number.isSafeInteger(x) && x >= 0 && x < n), 'Faces must contain three valid vertex indices.');
    const sorted = [...face].sort((a, b) => a - b);
    requireValue(sorted[0] !== sorted[1] && sorted[1] !== sorted[2], 'A face repeats a vertex.');
    const key = sorted.join(','); requireValue(!seen.has(key), 'Duplicate triangle faces are not allowed.'); seen.add(key);
    const normal = areaVector(canonical, ...face);
    requireValue(squaredLength(normal) > AREA_SQUARED_EPSILON, 'Template contains a degenerate triangle.');
    requireValue(squaredLength(areaVector(displayCanonical, ...face)) > AREA_SQUARED_EPSILON, 'Template triangle collapses at browser display precision.');
    faces.set(face, i * 3);
    for (let j = 0; j < 3; j++) {
      const a = Math.min(face[j], face[(j + 1) % 3]), b = Math.max(face[j], face[(j + 1) % 3]), edgeKey = a * n + b;
      if (!edges.has(edgeKey)) edges.set(edgeKey, [a, b]);
    }
  }
  if (template.labels !== undefined) labels(template.labels, n, 'Template labels');
  if (template.uv !== undefined) {
    record(template.uv, 'UV layout', ['coordinates', 'faces']);
    requireValue(Array.isArray(template.uv.coordinates) && template.uv.coordinates.length >= 1 && template.uv.coordinates.length <= MAX_FACES * 3, 'UV coordinates exceed the bounded layout.');
    for (const uv of template.uv.coordinates) {
      vector(uv, 2, 'UV coordinate', 1); requireValue(uv.every(v => v >= 0), 'UV coordinates must be in [0, 1].');
    }
    requireValue(Array.isArray(template.uv.faces) && template.uv.faces.length === template.faces.length, 'UV faces must match mesh faces.');
    for (const face of template.uv.faces) requireValue(Array.isArray(face) && face.length === 3 && face.every(x => Number.isSafeInteger(x) && x >= 0 && x < template.uv.coordinates.length), 'UV faces contain an invalid index.');
  }
  let rig = null;
  if (template.rig !== undefined) {
    record(template.rig, 'Rig', ['bones', 'weights']);
    requireValue(Array.isArray(template.rig.bones) && template.rig.bones.length >= 1 && template.rig.bones.length <= MAX_BONES, `Rig requires 1–${MAX_BONES} bones.`);
    const boneIds = new Map(), bones = [];
    for (let i = 0; i < template.rig.bones.length; i++) {
      const bone = record(template.rig.bones[i], 'Bone', ['id', 'parent', 'pivot']); identifier(bone.id, 'Bone id');
      requireValue(!boneIds.has(bone.id), 'Bone ids must be unique.');
      requireValue(i === 0 ? bone.parent === null : typeof bone.parent === 'string' && boneIds.has(bone.parent), 'The first bone is the root; other parents must precede their children.');
      vector(bone.pivot, 3, 'Canonical bone pivot', MAX_COORDINATE_METRES);
      bones.push({ id: bone.id, parent: i ? boneIds.get(bone.parent) : -1, pivot: bone.pivot }); boneIds.set(bone.id, i);
    }
    requireValue(Array.isArray(template.rig.weights) && template.rig.weights.length === n, 'Rig weights must match vertices.');
    const joints = new Uint8Array(n * 4), weights = new Float64Array(n * 4);
    for (let i = 0; i < n; i++) {
      const row = template.rig.weights[i];
      requireValue(Array.isArray(row) && row.length >= 1 && row.length <= 4, 'Each vertex needs 1–4 bone influences.');
      let sum = 0; const unique = new Set();
      for (let j = 0; j < row.length; j++) {
        const pair = row[j];
        requireValue(Array.isArray(pair) && pair.length === 2 && Number.isSafeInteger(pair[0]) && pair[0] >= 0 && pair[0] < bones.length, 'Invalid bone influence index.');
        finite(pair[1], 'Bone weight', 1); requireValue(pair[1] > 0 && !unique.has(pair[0]), 'Bone weights must be positive and indices unique.');
        unique.add(pair[0]); sum += pair[1]; joints[i * 4 + j] = pair[0]; weights[i * 4 + j] = pair[1];
      }
      requireValue(Math.abs(sum - 1) <= 1e-6, 'Bone weights must sum to one within 1e-6.');
      for (let j = 0; j < row.length; j++) weights[i * 4 + j] /= sum;
    }
    rig = { bones, boneIds, joints, weights };
  }
  return { canonical, faces, edges: [...edges.values()], rig };
}

// Hash grammar: UTF-8 JSON.stringify of this exact object, preserving ID/face order.
// Positions, UVs and weights are additionally bound by templateSha256 of the original file.
function topologyBytes(template) {
  return ENCODER.encode(JSON.stringify({ schema: 'brainsnn.clothed-topology.v1', vertexIds: template.vertexIds, faces: template.faces }));
}
export async function computeTopologySha256(template) { validateTemplate(template); return sha256(topologyBytes(template)); }

export async function loadTemplateSurface(templateInput, surfaceInput) {
  const templateBytes = bytes(templateInput, MAX_TEMPLATE_BYTES, 'Template file');
  const surfaceBytes = bytes(surfaceInput, MAX_SURFACE_BYTES, 'Surface file');
  const template = parse(templateBytes, 'Template file'), surface = parse(surfaceBytes, 'Surface file');
  const state = validateTemplate(template), count = template.vertices.length;
  record(surface, 'Surface', ['schema', 'templateSha256', 'topologySha256', 'units', 'coordinateFrame', 'restBasis', 'offsets'], ['name', 'labels']);
  requireValue(surface.schema === 'brainsnn.clothed-surface.v1', 'Unsupported surface schema.');
  requireValue(typeof surface.templateSha256 === 'string' && SHA.test(surface.templateSha256) && typeof surface.topologySha256 === 'string' && SHA.test(surface.topologySha256), 'Surface requires lowercase SHA-256 bindings.');
  requireValue(surface.units === template.units && surface.coordinateFrame === template.coordinateFrame && surface.restBasis === template.template.restBasis, 'Surface units, coordinate frame and rest basis must match the provided template.');
  if (surface.name !== undefined) textValue(surface.name, 'Surface name');
  requireValue(Array.isArray(surface.offsets) && surface.offsets.length === count, 'Offsets must match the exact template vertex count.');
  const offsets = new Float64Array(count * 3);
  for (let i = 0; i < count; i++) {
    const offset = vector(surface.offsets[i], 3, 'Canonical offset', MAX_OFFSET_METRES);
    requireValue(Math.hypot(...offset) <= MAX_OFFSET_METRES, `Canonical offset magnitude exceeds ${MAX_OFFSET_METRES} metres.`);
    offsets.set(offset, i * 3);
  }
  if (surface.labels !== undefined) labels(surface.labels, count, 'Surface labels');
  const [templateSha256, surfaceSha256, topologySha256] = await Promise.all([sha256(templateBytes), sha256(surfaceBytes), sha256(topologyBytes(template))]);
  requireValue(surface.templateSha256 === templateSha256, 'Template source SHA-256 does not match the surface binding.');
  requireValue(surface.topologySha256 === topologySha256, 'Indexed topology / vertex-order SHA-256 does not match.');
  const asset = { template: freeze(template), surface: freeze(surface), templateSha256, surfaceSha256, topologySha256, vertexCount: count, faceCount: template.faces.length };
  state.offsets = offsets; state.labels = surface.labels || template.labels || null;
  state.sourceBytes = { template: templateBytes.byteLength, surface: surfaceBytes.byteLength };
  state.identityColors = correspondenceColors(state.canonical);
  STATES.set(asset, state);
  const evaluated = evaluateSurface(asset);
  requireValue(evaluated.stats.collapsedFaces === 0 && evaluated.stats.posedCollapsedFaces === 0, 'The provided displaced surface contains a degenerate triangle at browser display precision.');
  asset.stats = freeze(evaluated.stats);
  return Object.freeze(asset);
}

function getState(asset) {
  const state = STATES.get(asset); requireValue(state, 'Load a validated template and surface first.'); return state;
}
function normalizedSettings(state, input = {}) {
  record(input, 'Review settings', [], ['amount', 'pose', 'colorMode']);
  const amount = input.amount === undefined ? 1 : input.amount, colorMode = input.colorMode === undefined ? 'correspondence' : input.colorMode;
  finite(amount, 'Displacement amount', 2); requireValue(amount >= 0, 'Displacement amount must be in [0, 2].');
  requireValue(['correspondence', 'offset', 'labels'].includes(colorMode), 'Unsupported color mode.');
  const sourcePose = input.pose === undefined ? {} : input.pose; record(sourcePose, 'Pose', [], state.rig ? [...state.rig.boneIds.keys()] : []);
  const pose = {};
  // Bone order makes the receipt deterministic regardless of incoming object key order.
  for (const bone of state.rig?.bones || []) {
    if (!Object.hasOwn(sourcePose, bone.id)) continue;
    const angles = vector(sourcePose[bone.id], 3, 'Bone XYZ angles in degrees', 180);
    if (angles.some(v => v !== 0)) pose[bone.id] = [...angles];
  }
  return { amount, colorMode, pose };
}
function identity() { return [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]; }
function translation(v) { const m = identity(); m[3] = v[0]; m[7] = v[1]; m[11] = v[2]; return m; }
function multiply(a, b) {
  const out = new Array(16).fill(0);
  for (let r = 0; r < 4; r++) for (let c = 0; c < 4; c++) for (let k = 0; k < 4; k++) out[r * 4 + c] += a[r * 4 + k] * b[k * 4 + c];
  return out;
}
function rotation(angles) {
  const [x, y, z] = angles.map(v => v * Math.PI / 180), cx = Math.cos(x), sx = Math.sin(x), cy = Math.cos(y), sy = Math.sin(y), cz = Math.cos(z), sz = Math.sin(z);
  // Column vectors: Rz * Ry * Rx, applied about fixed bone-frame axes.
  return [cz * cy, cz * sy * sx - sz * cx, cz * sy * cx + sz * sx, 0,
    sz * cy, sz * sy * sx + cz * cx, sz * sy * cx - cz * sx, 0,
    -sy, cy * sx, cy * cx, 0, 0, 0, 0, 1];
}
function skinPalette(rig, pose) {
  const worlds = [], palette = [];
  for (const bone of rig.bones) {
    const parent = bone.parent < 0 ? null : rig.bones[bone.parent];
    const local = translation(bone.pivot.map((v, i) => v - (parent?.pivot[i] || 0)));
    const world = multiply(parent ? worlds[bone.parent] : identity(), multiply(local, rotation(Object.hasOwn(pose, bone.id) ? pose[bone.id] : [0, 0, 0])));
    worlds.push(world); palette.push(multiply(world, translation(bone.pivot.map(v => -v))));
  }
  return palette;
}
function posePositions(canonical, rig, pose) {
  if (!rig || Object.keys(pose).length === 0) return new Float32Array(canonical);
  const palette = skinPalette(rig, pose), out = new Float32Array(canonical.length);
  for (let i = 0; i < canonical.length / 3; i++) {
    const x = canonical[i * 3], y = canonical[i * 3 + 1], z = canonical[i * 3 + 2];
    for (let j = 0; j < 4; j++) {
      const weight = rig.weights[i * 4 + j]; if (!weight) continue;
      const m = palette[rig.joints[i * 4 + j]];
      out[i * 3] += weight * (m[0] * x + m[1] * y + m[2] * z + m[3]);
      out[i * 3 + 1] += weight * (m[4] * x + m[5] * y + m[6] * z + m[7]);
      out[i * 3 + 2] += weight * (m[8] * x + m[9] * y + m[10] * z + m[11]);
    }
  }
  return out;
}
function boundPositions(positions) {
  const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < positions.length; i += 3) for (let a = 0; a < 3; a++) { min[a] = Math.min(min[a], positions[i + a]); max[a] = Math.max(max[a], positions[i + a]); }
  const center = min.map((v, i) => (v + max[i]) / 2);
  return { min, max, center, radius: Math.hypot(...max.map((v, i) => (v - min[i]) / 2)) };
}
function correspondenceColors(canonical) {
  const { min, max } = boundPositions(canonical), colors = new Float32Array(canonical.length);
  for (let i = 0; i < colors.length; i++) { const a = i % 3; colors[i] = max[a] === min[a] ? 0.5 : (canonical[i] - min[a]) / (max[a] - min[a]); }
  return colors;
}
function displayColors(state, settings) {
  if (settings.colorMode === 'correspondence') return new Float32Array(state.identityColors);
  const out = new Float32Array(state.canonical.length);
  if (settings.colorMode === 'offset') {
    let largest = 0;
    for (let i = 0; i < out.length; i += 3) largest = Math.max(largest, Math.hypot(...state.offsets.subarray(i, i + 3)) * settings.amount);
    for (let i = 0; i < out.length; i += 3) {
      const t = largest ? Math.hypot(...state.offsets.subarray(i, i + 3)) * settings.amount / largest : 0;
      out.set([0.1 + 0.9 * t, 0.65 - 0.35 * t, 1 - 0.9 * t], i);
    }
  } else {
    const palette = new Map();
    for (const label of new Set(state.labels || ['unlabelled'])) {
      let hash = 2166136261; for (const c of label) hash = Math.imul(hash ^ c.codePointAt(0), 16777619) >>> 0;
      palette.set(label, [0, 8, 16].map(shift => 0.2 + ((hash >>> shift) & 255) / 255 * 0.7));
    }
    for (let i = 0; i < out.length / 3; i++) out.set(palette.get(state.labels?.[i] || 'unlabelled'), i * 3);
  }
  return out;
}
function percentile(values, fraction) { return values[Math.max(0, Math.ceil(values.length * fraction) - 1)]; }
function geometryStats(state, canonical, posed, amount) {
  const offsets = new Float64Array(canonical.length / 3), stretch = new Float64Array(state.edges.length);
  for (let i = 0; i < offsets.length; i++) offsets[i] = Math.hypot(...state.offsets.subarray(i * 3, i * 3 + 3)) * amount;
  offsets.sort(); let largestStretch = 0, collapsedEdges = 0;
  for (let i = 0; i < state.edges.length; i++) {
    const [a, b] = state.edges[i], distance = p => Math.hypot(p[a * 3] - p[b * 3], p[a * 3 + 1] - p[b * 3 + 1], p[a * 3 + 2] - p[b * 3 + 2]);
    const ratio = distance(canonical) / distance(state.canonical); largestStretch = Math.max(largestStretch, ratio);
    if (ratio === 0) collapsedEdges++;
    stretch[i] = ratio === 0 ? Infinity : Math.abs(Math.log(ratio));
  }
  stretch.sort(); let normalFlipFaces = 0, collapsedFaces = 0, posedCollapsedFaces = 0;
  for (let i = 0; i < state.faces.length; i += 3) {
    const indices = state.faces.subarray(i, i + 3), before = areaVector(state.canonical, ...indices), after = areaVector(canonical, ...indices), visible = areaVector(posed, ...indices);
    if (squaredLength(after) <= AREA_SQUARED_EPSILON) collapsedFaces++;
    else if (before[0] * after[0] + before[1] * after[1] + before[2] * after[2] < 0) normalFlipFaces++;
    if (squaredLength(visible) <= AREA_SQUARED_EPSILON) posedCollapsedFaces++;
  }
  const p95Stretch = percentile(stretch, 0.95), mid = stretch.length >> 1;
  const medianStretch = stretch.length % 2 ? stretch[mid] : (stretch[mid - 1] + stretch[mid]) / 2;
  return { vertexCount: offsets.length, faceCount: state.faces.length / 3, uniqueEdges: state.edges.length,
    maxOffsetMetres: offsets[offsets.length - 1], p95OffsetMetres: percentile(offsets, 0.95),
    edgeLogStretchMedian: Number.isFinite(medianStretch) ? medianStretch : null,
    edgeLogStretchP95: Number.isFinite(p95Stretch) ? p95Stretch : null, maxEdgeStretch: largestStretch,
    collapsedEdges, normalFlipFaces, collapsedFaces, posedCollapsedFaces };
}

export function evaluateSurface(asset, input = {}) {
  const state = getState(asset), settings = normalizedSettings(state, input), canonical = new Float64Array(state.canonical.length);
  for (let i = 0; i < canonical.length; i++) canonical[i] = state.canonical[i] + state.offsets[i] * settings.amount;
  // The displacement is applied in canonical space BEFORE the same LBS as the base body.
  const positions = posePositions(canonical, state.rig, settings.pose), basePositions = posePositions(state.canonical, state.rig, settings.pose);
  return { positions, basePositions, faces: new Uint32Array(state.faces), colors: displayColors(state, settings),
    stats: geometryStats(state, canonical, positions, settings.amount), bounds: boundPositions(positions), settings };
}

export function makeReviewReceipt(asset, input = {}) {
  const state = getState(asset), evaluated = evaluateSurface(asset, input);
  return { schema: 'brainsnn.clothed-template.review.v1',
    sources: { templateSha256: asset.templateSha256, surfaceSha256: asset.surfaceSha256, topologySha256: asset.topologySha256,
      templateBytes: state.sourceBytes.template, surfaceBytes: state.sourceBytes.surface },
    template: { ...asset.template.template }, units: 'metres', coordinateFrame: 'right-handed-y-up',
    settings: evaluated.settings, stats: evaluated.stats, bounds: evaluated.bounds,
    semantics: { labels: !!state.labels, uvLayout: !!asset.template.uv, skeletalRig: !!state.rig,
      offsetsAppliedBeforeSkinning: true, skinning: state.rig ? 'linear blend skinning; X then Y then Z Euler degrees' : 'none',
      rigContract: 'Independent canonical-pivot rig with 1–4 influences per vertex; no model-specific pose correctives or SMPL-X body evaluation',
      correspondence: 'file-bound stable vertex identifiers and indexed topology; semantic correctness unverified',
      quality: 'canonical geometry statistics only; edge statistics use unique edges',
      sourceModelIdentityVerified: false, upstreamInferenceExecuted: false, metricScaleVerified: false,
      collisionValidated: false, clothDynamicsValidated: false, registrationAccuracyValidated: false,
      upstreamCompatibilityVerified: false },
    usage: 'Local visual research review. Keep both source JSON files for correspondence, labels, UV layout and rig data.' };
}

export function exportOBJ(asset, input = {}) {
  const evaluated = evaluateSurface(asset, input);
  requireValue(evaluated.stats.posedCollapsedFaces === 0, 'Cannot export a posed surface with degenerate triangles.');
  const lines = ['# BrainSNN template displacement review', '# Units: declared metres; frame: right-handed-y-up',
    `# templateSha256 ${asset.templateSha256}`, `# surfaceSha256 ${asset.surfaceSha256}`, `# topologySha256 ${asset.topologySha256}`,
    `# settings ${JSON.stringify(evaluated.settings)}`, '# OBJ is a posed geometry snapshot; retain both JSON sources for semantics and skeletal rig.'];
  for (let i = 0; i < evaluated.positions.length; i += 3) {
    lines.push(`# vertexId ${asset.template.vertexIds[i / 3]}`);
    lines.push(`v ${evaluated.positions[i]} ${evaluated.positions[i + 1]} ${evaluated.positions[i + 2]}`);
  }
  if (asset.template.uv) for (const uv of asset.template.uv.coordinates) lines.push(`vt ${uv[0]} ${uv[1]}`);
  for (let i = 0; i < asset.template.faces.length; i++) {
    lines.push(`f ${asset.template.faces[i].map((index, corner) => asset.template.uv ? `${index + 1}/${asset.template.uv.faces[i][corner] + 1}` : index + 1).join(' ')}`);
  }
  return `${lines.join('\n')}\n`;
}

export async function createAuthoredTemplateExample() {
  const template = { schema: 'brainsnn.clothed-template.v1', name: 'Authored block person',
    template: { id: 'brainsnn-authored-block-person', revision: '1', restBasis: 'mean' },
    units: 'metres', coordinateFrame: 'right-handed-y-up', vertices: [], vertexIds: [], faces: [], labels: [],
    uv: { coordinates: [[0, 0], [1, 0], [1, 1], [0, 1]], faces: [] },
    rig: { bones: [{ id: 'root', parent: null, pivot: [0, 0, 0] }, { id: 'upper-body', parent: 'root', pivot: [0, 0.9, 0] }], weights: [] } };
  const offsets = [], facePattern = [[0, 2, 1], [0, 3, 2], [4, 5, 6], [4, 6, 7], [0, 1, 5], [0, 5, 4], [3, 7, 6], [3, 6, 2], [0, 4, 7], [0, 7, 3], [1, 2, 6], [1, 6, 5]];
  function box(id, min, max, label, pad, upper) {
    const start = template.vertices.length;
    const corners = [[0, 0, 0], [1, 0, 0], [1, 1, 0], [0, 1, 0], [0, 0, 1], [1, 0, 1], [1, 1, 1], [0, 1, 1]];
    for (let i = 0; i < corners.length; i++) {
      const corner = corners[i]; template.vertices.push(corner.map((v, a) => min[a] + v * (max[a] - min[a])));
      template.vertexIds.push(`${id}-${i}`); template.labels.push(label); offsets.push([pad * (corner[0] ? 1 : -1), 0, pad * (corner[2] ? 1 : -1)]);
      template.rig.weights.push(upper ? [[1, 1]] : [[0, 1]]);
    }
    for (let i = 0; i < facePattern.length; i++) { template.faces.push(facePattern[i].map(v => v + start)); template.uv.faces.push(i % 2 ? [0, 2, 3] : [0, 1, 2]); }
  }
  box('torso', [-0.22, 0.88, -0.12], [0.22, 1.45, 0.12], 'jacket', 0.06, true);
  box('head', [-0.12, 1.48, -0.11], [0.12, 1.78, 0.11], 'skin', 0, true);
  box('left-arm', [-0.48, 1.02, -0.08], [-0.31, 1.42, 0.08], 'jacket', 0.035, true);
  box('right-arm', [0.31, 1.02, -0.08], [0.48, 1.42, 0.08], 'jacket', 0.035, true);
  box('left-leg', [-0.2, 0, -0.09], [-0.04, 0.86, 0.09], 'trousers', 0.025, false);
  box('right-leg', [0.04, 0, -0.09], [0.2, 0.86, 0.09], 'trousers', 0.025, false);
  const templateBytes = ENCODER.encode(`${JSON.stringify(template, null, 2)}\n`);
  const surface = { schema: 'brainsnn.clothed-surface.v1', name: 'Authored jacket and trousers offsets',
    templateSha256: await sha256(templateBytes), topologySha256: await computeTopologySha256(template),
    units: 'metres', coordinateFrame: 'right-handed-y-up', restBasis: 'mean', offsets };
  return { templateBytes, surfaceBytes: ENCODER.encode(`${JSON.stringify(surface, null, 2)}\n`), templateName: 'authored-template.json', surfaceName: 'authored-clothing.json' };
}
