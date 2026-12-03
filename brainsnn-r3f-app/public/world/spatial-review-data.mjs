/* Local, bounded spatial review. Planar operations execute with JSTS on the CPU. */
import { GeoJSONReader, GeoJSONWriter, IsValidOp, BufferOp, OverlayOp, UnaryUnionOp, RelateOp, SPATIAL_KERNEL_VERSION } from './spatial-kernel.mjs';

export const MAX_SPATIAL_BYTES = 16 * 1024 ** 2;
export const MAX_SPATIAL_FEATURES = 256;
export const MAX_SPATIAL_COORDINATES = 20000;
export const MAX_SPATIAL_OUTPUT_COORDINATES = 100000;
export const MAX_SPATIAL_SITE_RADIUS_M = 5000;
export const MAX_SPATIAL_RAYS = 256;
const MAX_LOCAL_COORDINATE = 1e7;
const MAX_SITE_SPAN = 20000;
const ID = /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,95}$/;
const encoder = new TextEncoder(), decoder = new TextDecoder('utf-8', { fatal: true });
const reader = new GeoJSONReader(), writer = new GeoJSONWriter();
const STATES = new WeakMap(), REVIEWS = new WeakMap();
const TYPES = new Set(['Point', 'MultiPoint', 'LineString', 'MultiLineString', 'Polygon', 'MultiPolygon']);

function requireValue(ok, message) { if (!ok) throw new Error(message); }
function record(v, name) { requireValue(v && typeof v === 'object' && !Array.isArray(v), `${name} must be an object.`); return v; }
function finite(v, name, lo = -MAX_LOCAL_COORDINATE, hi = MAX_LOCAL_COORDINATE) {
  requireValue(typeof v === 'number' && Number.isFinite(v) && v >= lo && v <= hi, `${name} must be a finite number in [${lo}, ${hi}].`); return v;
}
function text(v, name, max = 160) { requireValue(typeof v === 'string' && v.length > 0 && v.length <= max && !/[\x00-\x1f\x7f]/.test(v), `${name} must be bounded text.`); return v; }
function copy(v) { return structuredClone(v); }
function freeze(v) { if (v && typeof v === 'object' && !Object.isFrozen(v)) { for (const x of Object.values(v)) freeze(x); Object.freeze(v); } return v; }
function jsonBytes(v) { return encoder.encode(JSON.stringify(v, null, 2) + '\n'); }
export async function spatialSHA256(bytes) {
  requireValue(globalThis.crypto?.subtle, 'SHA-256 requires a secure browser context.');
  return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)), b => b.toString(16).padStart(2, '0')).join('');
}
function sourceBytes(v) {
  const bytes = v instanceof ArrayBuffer ? new Uint8Array(v) : v;
  requireValue(bytes instanceof Uint8Array && bytes.byteLength >= 2 && bytes.byteLength <= MAX_SPATIAL_BYTES, 'Spatial input must be UTF-8 JSON bytes no larger than 16 MiB.');
  return new Uint8Array(bytes);
}
function boundedJSON(v, depth = 0, budget = { n: 0 }) {
  requireValue(depth <= 32 && ++budget.n <= 200000, 'JSON structure exceeds the spatial review limit.');
  if (typeof v === 'number') requireValue(Number.isFinite(v), 'JSON numbers must be finite.');
  else if (typeof v === 'string') requireValue(v.length <= 1024 * 1024, 'JSON text exceeds the spatial review limit.');
  else if (v && typeof v === 'object') {
    for (const [key, child] of Object.entries(v)) {
      requireValue(!['__proto__', 'prototype', 'constructor'].includes(key), 'Reserved object keys are not accepted in spatial input.');
      boundedJSON(child, depth + 1, budget);
    }
  }
}
function positions(geometry, visit) {
  const walk = v => { if (Array.isArray(v) && typeof v[0] === 'number') visit(v); else if (Array.isArray(v)) v.forEach(walk); };
  if (geometry.type === 'GeometryCollection') geometry.geometries.forEach(g => positions(g, visit));
  else walk(geometry.coordinates);
}
function mapPositions(geometry, fn) {
  const walk = v => typeof v[0] === 'number' ? fn(v) : v.map(walk);
  return { type: geometry.type, coordinates: walk(geometry.coordinates) };
}
function planar(geometry) { return mapPositions(geometry, p => p.slice(0, 2)); }
function polygonal(geometry) { return geometry.type === 'Polygon' || geometry.type === 'MultiPolygon'; }
function knownHeight(feature) { return typeof feature.properties?.baseM === 'number' && typeof feature.properties?.heightM === 'number'; }
function featureLabel(feature) {
  const name = typeof feature.properties?.name === 'string' ? feature.properties.name : feature.id;
  return name.replace(/[\x00-\x1f\x7f]/g, ' ').slice(0, 240);
}
function boundsOf(features) {
  const b = [Infinity, Infinity, -Infinity, -Infinity];
  for (const f of features) positions(f.geometry, p => { b[0] = Math.min(b[0], p[0]); b[1] = Math.min(b[1], p[1]); b[2] = Math.max(b[2], p[0]); b[3] = Math.max(b[3], p[1]); });
  return b;
}
function checkGeometry(g, coordinates, budget) {
  record(g, 'Geometry'); requireValue(TYPES.has(g.type), 'Use Point, LineString, Polygon or their Multi families; geometry collections are not accepted as input.');
  requireValue(Array.isArray(g.coordinates) && g.coordinates.length > 0, 'Empty or missing input geometry is not accepted.');
  const point = p => {
    requireValue(Array.isArray(p) && (p.length === 2 || p.length === 3), 'Each coordinate must have two or three numbers.');
    finite(p[0], 'X/longitude', coordinates === 'wgs84' ? -180 : -MAX_LOCAL_COORDINATE, coordinates === 'wgs84' ? 180 : MAX_LOCAL_COORDINATE);
    finite(p[1], 'Y/latitude', coordinates === 'wgs84' ? -90 : -MAX_LOCAL_COORDINATE, coordinates === 'wgs84' ? 90 : MAX_LOCAL_COORDINATE);
    if (p.length === 3) finite(p[2], 'Supplied Z', -10000, 10000);
    requireValue(++budget.n <= MAX_SPATIAL_COORDINATES, `Input is limited to ${MAX_SPATIAL_COORDINATES} coordinates.`);
  };
  const line = (v, ring = false) => {
    requireValue(Array.isArray(v) && v.length >= (ring ? 4 : 2), ring ? 'A ring needs at least four coordinates including closure.' : 'A line needs at least two coordinates.');
    v.forEach(point);
    for (let i = 1; i < v.length; i++) requireValue(v[i][0] !== v[i - 1][0] || v[i][1] !== v[i - 1][1], 'Consecutive repeated planar coordinates are not accepted.');
    if (ring) requireValue(v[0].length === v.at(-1).length && v[0].every((x, i) => x === v.at(-1)[i]), 'Polygon rings must close exactly.');
  };
  const polygon = v => { requireValue(Array.isArray(v) && v.length > 0 && v.length <= 128, 'A polygon needs a bounded exterior and optional holes.'); v.forEach(r => line(r, true)); };
  if (g.type === 'Point') point(g.coordinates);
  else if (g.type === 'MultiPoint') g.coordinates.forEach(point);
  else if (g.type === 'LineString') line(g.coordinates);
  else if (g.type === 'MultiLineString') g.coordinates.forEach(v => line(v));
  else if (g.type === 'Polygon') polygon(g.coordinates);
  else g.coordinates.forEach(polygon);
  let native;
  try { native = reader.read(planar(g)); } catch { throw new Error('Geometry could not be read by the pinned topology kernel.'); }
  const validity = new IsValidOp(native);
  requireValue(validity.isValid(), 'Invalid planar geometry: ' + (validity.getValidationError()?.toString() || 'topology check failed'));
  requireValue(!native.isEmpty() && (!polygonal(g) || native.getArea() > 0), 'Input geometry must have a nonempty planar extent.');
  return native;
}
function coordinateMetadata(coordinates, projection) {
  return { schema: 'brainsnn.spatial-coordinates.v1', coordinates, units: coordinates === 'wgs84' ? 'degrees' : 'metres',
    axisOrder: coordinates === 'wgs84' ? 'longitude,latitude[,Z]' : 'east,north[,Z]',
    projection, metricScaleVerified: false, verticalDatumVerified: false, rfc7946Coordinates: coordinates === 'wgs84' };
}
function workingCollection(features, coordinates, projection) {
  return { type: 'FeatureCollection', brainsnnCoordinates: coordinateMetadata(coordinates, projection), features };
}
async function makeAsset(state, features, coordinates, projection) {
  const geometries = new Map(), count = { n: 0 };
  for (const f of features) geometries.set(f.id, checkGeometry(f.geometry, coordinates, count));
  const bounds = boundsOf(features);
  if (coordinates === 'local-metres') requireValue(bounds[2] - bounds[0] <= MAX_SITE_SPAN && bounds[3] - bounds[1] <= MAX_SITE_SPAN, 'Local review is limited to a 20 km site extent.');
  const layer = freeze(workingCollection(copy(features), coordinates, projection));
  const layerBytes = jsonBytes(layer), workingSha256 = await spatialSHA256(layerBytes);
  const info = freeze({ name: state.name, coordinates, metricReady: coordinates === 'local-metres', projection,
    sourceSha256: state.sourceSha256, sourceBytes: state.bytes.byteLength, workingSha256,
    featureCount: features.length, coordinateCount: count.n, bounds,
    features: features.map(f => ({ id: f.id, name: featureLabel(f),
      type: f.geometry.type, heightM: f.properties?.heightM ?? null, baseM: f.properties?.baseM ?? null })) });
  const asset = Object.freeze({ info, layer });
  STATES.set(asset, { ...state, geometries, layerBytes, coordinates, projection });
  return asset;
}

export async function loadSpatialLayer(input, options = {}) {
  record(options, 'Import options');
  // Capture caller-controlled declarations before any digest await. A later
  // options mutation must never relabel geographic coordinates as metres.
  const declaredCoordinates = options.coordinates, declaredName = options.name;
  requireValue(['local-metres', 'wgs84'].includes(declaredCoordinates), 'Explicitly declare local metres or WGS84 longitude/latitude.');
  const bytes = sourceBytes(input); let document;
  try { document = JSON.parse(decoder.decode(bytes)); } catch { throw new Error('Spatial input must be valid UTF-8 JSON.'); }
  boundedJSON(document); record(document, 'Spatial layer');
  requireValue(document.type === 'FeatureCollection' && Array.isArray(document.features), 'Open a FeatureCollection with stable feature IDs.');
  requireValue(document.features.length >= 1 && document.features.length <= MAX_SPATIAL_FEATURES, `Use 1–${MAX_SPATIAL_FEATURES} features.`);
  if (document.crs !== undefined) throw new Error('Legacy CRS declarations are not accepted. Reproject externally or explicitly supply WGS84/local metre coordinates.');
  if (document.brainsnnCoordinates) requireValue(document.brainsnnCoordinates.coordinates === declaredCoordinates, 'The chosen coordinates disagree with the file coordinate declaration.');
  const ids = new Set(), count = { n: 0 };
  for (const feature of document.features) {
    record(feature, 'Feature'); requireValue(feature.type === 'Feature', 'Every collection entry must be a Feature.');
    requireValue(typeof feature.id === 'string' && ID.test(feature.id), 'Every feature needs a stable ASCII string id (1–96 characters).');
    requireValue(!ids.has(feature.id), 'Feature IDs must be unique.'); ids.add(feature.id);
    requireValue(feature.properties === null || (feature.properties && typeof feature.properties === 'object' && !Array.isArray(feature.properties)), 'Feature properties must be an object or null.');
    if (feature.properties?.heightM != null) finite(feature.properties.heightM, 'Prism heightM', 0, 1000);
    if (feature.properties?.baseM != null) finite(feature.properties.baseM, 'Prism baseM', -1000, 1000);
    checkGeometry(feature.geometry, declaredCoordinates, count);
  }
  let sourceProvenance = { embeddedMetadataPresent: Boolean(document.brainsnnSource), publisherIdentityVerified: false };
  if (document.brainsnnSource?.kind === 'workspace-map') {
    const metadata = document.brainsnnSource;
    record(metadata.world, 'Embedded original map');
    requireValue(typeof metadata.worldSha256 === 'string' && /^[a-f0-9]{64}$/.test(metadata.worldSha256), 'Embedded map needs its SHA-256 binding.');
    const actual = await spatialSHA256(encoder.encode(JSON.stringify(metadata.world)));
    requireValue(actual === metadata.worldSha256, 'Embedded map hash does not match the retained map.');
    sourceProvenance = { ...sourceProvenance, kind: 'workspace-map', worldSha256: actual, embeddedMapBytesVerified: true };
  }
  const name = declaredName === undefined ? (typeof document.name === 'string' ? document.name : 'Local spatial layer') : declaredName;
  text(name, 'Layer name');
  return makeAsset({ bytes, document: freeze(document), sourceSha256: await spatialSHA256(bytes),
    declaredCoordinates, name, sourceProvenance }, document.features, declaredCoordinates, null);
}

// WGS84 ellipsoid positions are projected onto the explicitly chosen local EN plane.
// The horizontal plane is bounded to a 5 km source chord; supplied Z is preserved,
// not converted into an independently established vertical datum.
function ecef(lon, lat) {
  const rad = Math.PI / 180, a = 6378137, e2 = 6.6943799901413165e-3;
  const phi = lat * rad, lambda = lon * rad, n = a / Math.sqrt(1 - e2 * Math.sin(phi) ** 2);
  return [n * Math.cos(phi) * Math.cos(lambda), n * Math.cos(phi) * Math.sin(lambda), n * (1 - e2) * Math.sin(phi)];
}
export async function projectSpatialLayer(asset, options = {}) {
  const state = STATES.get(asset); requireValue(state, 'Open a spatial layer first.'); record(options, 'Projection options');
  requireValue(state.declaredCoordinates === 'wgs84', 'Only an original WGS84 source can use this projection.');
  const bounds = boundsOf(state.document.features);
  const origin = options.origin === undefined ? [(bounds[0] + bounds[2]) / 2, (bounds[1] + bounds[3]) / 2] : options.origin;
  requireValue(Array.isArray(origin) && origin.length === 2, 'Projection origin must be [longitude, latitude].');
  finite(origin[0], 'Origin longitude', -180, 180); finite(origin[1], 'Origin latitude', -90, 90);
  const center = ecef(...origin), lambda = origin[0] * Math.PI / 180, phi = origin[1] * Math.PI / 180;
  const east = [-Math.sin(lambda), Math.cos(lambda), 0], north = [-Math.sin(phi) * Math.cos(lambda), -Math.sin(phi) * Math.sin(lambda), Math.cos(phi)];
  let maximumSourceChordM = 0;
  const project = p => {
    const v = ecef(p[0], p[1]).map((x, i) => x - center[i]), distance = Math.hypot(...v);
    requireValue(distance <= MAX_SPATIAL_SITE_RADIUS_M, 'WGS84 projection is limited to points within 5 km of the chosen origin. Choose a smaller site or an explicit origin for a dateline crossing.');
    maximumSourceChordM = Math.max(maximumSourceChordM, distance);
    const xy = [v.reduce((s, x, i) => s + x * east[i], 0), v.reduce((s, x, i) => s + x * north[i], 0)];
    return p.length === 3 ? [...xy, p[2]] : xy;
  };
  const features = state.document.features.map(f => ({ ...copy(f), geometry: mapPositions(f.geometry, project) }));
  const projection = freeze({ method: 'WGS84 ECEF to local east-north tangent plane', origin: origin.slice(),
    maxRadiusM: MAX_SPATIAL_SITE_RADIUS_M, maximumSourceChordM, ellipsoid: 'WGS84',
    sourceAltitudeForHorizontalProjectionM: 0, suppliedZTransformed: false, surveyAccuracyVerified: false });
  return makeAsset(state, features, 'local-metres', projection);
}

function baseStats(asset, resultFeatures = [], selectedCount = 0) {
  const state = STATES.get(asset), metric = asset.info.metricReady;
  const resultGeometries = resultFeatures.map(f => reader.read(planar(f.geometry)));
  return { inputFeatureCount: asset.info.featureCount, resultFeatureCount: resultFeatures.length, selectedFeatureCount: selectedCount,
    inputAreaM2: metric ? [...state.geometries.values()].reduce((s, g) => s + g.getArea(), 0) : null,
    resultAreaM2: metric ? resultGeometries.reduce((s, g) => s + g.getArea(), 0) : null,
    resultLengthM: metric ? resultGeometries.reduce((s, g) => s + g.getLength(), 0) : null,
    areaMethod: 'sum-of-feature-areas; overlaps are counted unless union was requested',
    knownHeightCount: asset.layer.features.filter(f => polygonal(f.geometry) && knownHeight(f)).length,
    unknownHeightCount: asset.layer.features.filter(f => polygonal(f.geometry) && !knownHeight(f)).length };
}
function receiptBase(asset) {
  const s = STATES.get(asset);
  return { schema: 'brainsnn.spatial-review.v1', execution: { engine: SPATIAL_KERNEL_VERSION, backend: 'cpu', gpuExecuted: false },
    source: { name: asset.info.name, sha256: s.sourceSha256, bytes: s.bytes.byteLength, coordinates: s.declaredCoordinates, provenance: s.sourceProvenance },
    workingCoordinates: coordinateMetadata(s.coordinates, s.projection),
    workingLayer: { sha256: asset.info.workingSha256, bytes: s.layerBytes.byteLength },
    qualification: { surveyAccuracyVerified: false, metricScaleVerified: false, physicalClearanceVerified: false,
      terrainModelled: false, completeObstacleCoverageVerified: false, sensorDetectionModelled: false } };
}
export function spatialSnapshot(asset) {
  requireValue(STATES.has(asset), 'Open a spatial layer first.');
  return { info: asset.info, layer: asset.layer, result: workingCollection([], asset.info.coordinates, asset.info.projection),
    receipt: { ...receiptBase(asset), operation: asset.info.projection ? 'project' : 'open', result: null },
    stats: baseStats(asset), settings: { operation: 'select', featureIds: [], maskIds: [] }, visibility: null };
}
function choose(asset, values, label, fallback) {
  const ids = values === undefined ? fallback : values;
  requireValue(Array.isArray(ids) && ids.length <= MAX_SPATIAL_FEATURES, `${label} must be a bounded list of feature IDs.`);
  requireValue(new Set(ids).size === ids.length, `${label} cannot repeat feature IDs.`);
  const byId = new Map(asset.layer.features.map(f => [f.id, f]));
  return ids.map(id => { requireValue(typeof id === 'string' && byId.has(id), `${label} names an unknown feature.`); return byId.get(id); });
}
function resultFeature(feature, geometry, operation, sourceFeatureIds) {
  return { type: 'Feature', id: feature.id, properties: copy(feature.properties), geometry,
    brainsnnDerivation: { operation, sourceFeatureIds } };
}
function nativePolygonResult(native) {
  if (native.isEmpty()) return null;
  const written = writer.write(native), polygons = [];
  const collect = g => { if (g.type === 'Polygon' && g.coordinates.length) polygons.push(g.coordinates); else if (g.type === 'MultiPolygon') polygons.push(...g.coordinates); else if (g.type === 'GeometryCollection') g.geometries.forEach(collect); };
  collect(written);
  return polygons.length === 0 ? null : polygons.length === 1 ? { type: 'Polygon', coordinates: polygons[0] } : { type: 'MultiPolygon', coordinates: polygons };
}
function unionNative(features) {
  return UnaryUnionOp.union(reader.read({ type: 'GeometryCollection', geometries: features.map(f => planar(f.geometry)) }));
}
function validateOutput(features) {
  let count = 0;
  for (const f of features) {
    positions(f.geometry, p => { requireValue(p.every(Number.isFinite), 'The geometry kernel returned a nonfinite coordinate.'); requireValue(++count <= MAX_SPATIAL_OUTPUT_COORDINATES, 'Operation output exceeds 100,000 coordinates.'); });
    const native = reader.read(planar(f.geometry));
    requireValue(new IsValidOp(native).isValid(), 'The geometry kernel returned invalid topology; no result was published.');
  }
}
function rayIntervals(geometry, start, direction, rangeM) {
  const result = writer.write(geometry), intervals = [];
  const t = p => Math.max(0, Math.min(rangeM, (p[0] - start[0]) * direction[0] + (p[1] - start[1]) * direction[1]));
  const visit = g => {
    if (g.type === 'Point' && g.coordinates.length) { const value = t(g.coordinates); intervals.push([value, value]); }
    else if (g.type === 'LineString' && g.coordinates.length) { const values = g.coordinates.map(t); intervals.push([Math.min(...values), Math.max(...values)]); }
    else if (g.type === 'MultiPoint') g.coordinates.forEach(c => visit({ type: 'Point', coordinates: c }));
    else if (g.type === 'MultiLineString') g.coordinates.forEach(c => visit({ type: 'LineString', coordinates: c }));
    else if (g.type === 'GeometryCollection') g.geometries.forEach(visit);
  };
  visit(result); return intervals;
}
function firstPrismDistance(intervals, sensorZ, slope, base, top) {
  let best = Infinity;
  for (const [lo, hi] of intervals) {
    let zlo = -Infinity, zhi = Infinity;
    if (Math.abs(slope) < 1e-15) { if (sensorZ < base || sensorZ > top) continue; }
    else { const a = (base - sensorZ) / slope, b = (top - sensorZ) / slope; zlo = Math.min(a, b); zhi = Math.max(a, b); }
    const enter = Math.max(lo, zlo), leave = Math.min(hi, zhi);
    if (enter <= leave + 1e-9) best = Math.min(best, Math.max(0, enter));
  }
  return best;
}
function visibilityReview(asset, selected, input) {
  const s = STATES.get(asset); record(input, 'Visibility sensor');
  requireValue(Array.isArray(input.position) && input.position.length === 3, 'Sensor position must be [east, north, up].');
  const position = input.position.map((v, i) => finite(v, 'Sensor position', i === 2 ? -1000 : -MAX_LOCAL_COORDINATE, i === 2 ? 2000 : MAX_LOCAL_COORDINATE));
  const sensor = { position, headingDeg: finite(input.headingDeg, 'Heading', -360, 360),
    horizontalFovDeg: finite(input.horizontalFovDeg, 'Horizontal FOV', 1, 360), rangeM: finite(input.rangeM, 'Ray range', 0.1, 5000),
    targetHeightM: finite(input.targetHeightM, 'Target height', -1000, 2000), rayCount: input.rayCount ?? 91 };
  requireValue(Number.isInteger(sensor.rayCount) && sensor.rayCount >= 2 && sensor.rayCount <= MAX_SPATIAL_RAYS, 'Use 2–256 visibility rays.');
  const obstacles = selected.filter(f => polygonal(f.geometry));
  requireValue(obstacles.length <= 128, 'Visibility review is limited to 128 selected footprint prisms.');
  let sparsePointsIgnored = 0;
  for (const f of selected) if (['Point', 'MultiPoint'].includes(f.geometry.type)) positions(f.geometry, () => sparsePointsIgnored++);
  const rays = [], resultFeatures = [], counts = { blocked: 0, unknown: 0, unobserved: 0 }, slope = (sensor.targetHeightM - position[2]) / sensor.rangeM;
  for (let i = 0; i < sensor.rayCount; i++) {
    const fraction = sensor.horizontalFovDeg === 360 ? i / sensor.rayCount : i / (sensor.rayCount - 1);
    const bearingDeg = sensor.headingDeg - sensor.horizontalFovDeg / 2 + sensor.horizontalFovDeg * fraction;
    const radians = bearingDeg * Math.PI / 180, direction = [Math.sin(radians), Math.cos(radians)];
    const endXY = [position[0] + direction[0] * sensor.rangeM, position[1] + direction[1] * sensor.rangeM];
    const rayGeometry = reader.read({ type: 'LineString', coordinates: [position.slice(0, 2), endXY] });
    let known = { distanceM: Infinity, id: null }, unknown = { distanceM: Infinity, id: null };
    for (const f of obstacles) {
      const g = s.geometries.get(f.id);
      if (!rayGeometry.getEnvelopeInternal().intersects(g.getEnvelopeInternal())) continue;
      const intervals = rayIntervals(OverlayOp.intersection(rayGeometry, g), position, direction, sensor.rangeM);
      if (!intervals.length) continue;
      const distanceM = knownHeight(f) ? firstPrismDistance(intervals, position[2], slope, f.properties.baseM, f.properties.baseM + f.properties.heightM) : Math.min(...intervals.map(v => v[0]));
      const target = knownHeight(f) ? known : unknown;
      if (distanceM < target.distanceM || (distanceM === target.distanceM && f.id < target.id)) { target.distanceM = distanceM; target.id = f.id; }
    }
    const status = known.distanceM <= unknown.distanceM && known.id !== null ? 'blocked' : unknown.id !== null ? 'unknown' : 'unobserved';
    const hit = status === 'blocked' ? known : status === 'unknown' ? unknown : { distanceM: sensor.rangeM, id: null };
    const end = [position[0] + direction[0] * hit.distanceM, position[1] + direction[1] * hit.distanceM, position[2] + slope * hit.distanceM];
    const ray = { index: i, bearingDeg, status, blockerId: status === 'blocked' ? known.id : null,
      unknownId: status === 'unknown' ? unknown.id : null, distanceM: hit.distanceM, end,
      firstKnownFeatureId: known.id, firstUnknownFeatureId: unknown.id,
      firstKnownDistanceM: Number.isFinite(known.distanceM) ? known.distanceM : null,
      firstUnknownDistanceM: Number.isFinite(unknown.distanceM) ? unknown.distanceM : null };
    rays.push(ray); counts[status]++;
    // A sensor inside a prism gives a zero-length segment: retain that evidence
    // as a Point rather than publishing invalid duplicate line coordinates.
    const geometry = hit.distanceM <= 1e-12 ? { type: 'Point', coordinates: position.slice() } : { type: 'LineString', coordinates: [position.slice(), end] };
    resultFeatures.push({ type: 'Feature', id: `ray:${String(i).padStart(3, '0')}`, properties: { status, bearingDeg, distanceM: hit.distanceM,
      blockerId: ray.blockerId, unknownId: ray.unknownId, firstKnownFeatureId: known.id, firstUnknownFeatureId: unknown.id,
      firstKnownDistanceM: ray.firstKnownDistanceM, firstUnknownDistanceM: ray.firstUnknownDistanceM }, geometry,
      brainsnnDerivation: { operation: 'visibility', sourceFeatureIds: [known.id, unknown.id].filter(Boolean) } });
  }
  return { features: resultFeatures, visibility: { sensor, rays, sparsePointsIgnored, terrainModelled: false,
    physicalClearanceVerified: false, interpretation: 'Sampled rays against selected footprint prisms only; unobserved means no modeled hit, never verified free space.' }, counts };
}

export async function analyseSpatialLayer(asset, input = {}) {
  const state = STATES.get(asset); requireValue(state, 'Open a spatial layer first.'); record(input, 'Operation settings');
  requireValue(asset.info.metricReady, 'Project the WGS84 layer explicitly before running spatial operations.');
  requireValue(['select', 'buffer', 'clip', 'union', 'visibility'].includes(input.operation), 'Choose select, buffer, clip, union or visibility.');
  const allowed = ['operation', 'featureIds', 'maskIds', ...(input.operation === 'buffer' ? ['distanceM', 'quadrantSegments'] : []), ...(input.operation === 'visibility' ? ['sensor'] : [])];
  requireValue(Object.keys(input).every(key => allowed.includes(key)), 'Operation settings contain an unsupported field.');
  if (input.quadrantSegments !== undefined) requireValue(input.quadrantSegments === 16, 'This review uses exactly 16 segments per buffer quadrant.');
  const selected = choose(asset, input.featureIds, 'Selection', asset.layer.features.map(f => f.id));
  const masks = choose(asset, input.maskIds, 'Mask selection', []);
  requireValue(masks.length === 0 || ['select', 'clip'].includes(input.operation), 'Only select and clip operations accept a mask.');
  requireValue(selected.length > 0, 'Choose at least one source feature.');
  const settings = { operation: input.operation, featureIds: selected.map(f => f.id), maskIds: masks.map(f => f.id) };
  let features = [], visibility = null, rayCounts;
  try {
    if (input.operation === 'select') {
      features = selected.filter(f => masks.length === 0 || masks.some(m => RelateOp.intersects(state.geometries.get(f.id), state.geometries.get(m.id)))).map(f => resultFeature(f, copy(f.geometry), 'select', [f.id]));
    } else if (input.operation === 'buffer') {
      settings.distanceM = finite(input.distanceM, 'Buffer distance', -1000, 1000);
      requireValue(settings.distanceM !== 0, 'Buffer distance must be nonzero.');
      settings.quadrantSegments = 16;
      features = selected.flatMap(f => { const geometry = nativePolygonResult(BufferOp.bufferOp(state.geometries.get(f.id), settings.distanceM, 16)); return geometry ? [resultFeature(f, geometry, 'buffer', [f.id])] : []; });
    } else if (input.operation === 'clip') {
      requireValue(masks.length > 0 && masks.every(f => polygonal(f.geometry)), 'Clip requires at least one polygon mask.');
      requireValue(selected.every(f => polygonal(f.geometry)), 'Polygon clipping requires polygon source features.');
      const mask = unionNative(masks);
      features = selected.flatMap(f => { const geometry = nativePolygonResult(OverlayOp.intersection(state.geometries.get(f.id), mask)); return geometry ? [resultFeature(f, geometry, 'clip', [f.id, ...settings.maskIds])] : []; });
    } else if (input.operation === 'union') {
      requireValue(selected.every(f => polygonal(f.geometry)), 'Union requires polygon source features.');
      const geometry = nativePolygonResult(unionNative(selected));
      features = geometry ? [resultFeature({ id: 'result:union', properties: { name: 'Dissolved selected polygons' } }, geometry, 'union', settings.featureIds)] : [];
    } else {
      const value = visibilityReview(asset, selected, input.sensor); features = value.features; visibility = value.visibility; rayCounts = value.counts; settings.sensor = visibility.sensor;
    }
  } catch (error) { throw new Error(error?.message || 'The topology kernel could not complete this operation. No partial result was published.'); }
  validateOutput(features);
  const result = workingCollection(features, 'local-metres', asset.info.projection), resultBytes = jsonBytes(result);
  requireValue(resultBytes.byteLength <= 32 * 1024 ** 2, 'Result exceeds the 32 MiB review limit.');
  const stats = { ...baseStats(asset, features, selected.length), ...(rayCounts ? { rayCounts } : {}) };
  const receipt = { ...receiptBase(asset), operation: settings.operation, settings, stats,
    sourceFeatureIds: settings.featureIds, maskFeatureIds: settings.maskIds,
    result: { sha256: await spatialSHA256(resultBytes), bytes: resultBytes.byteLength, featureCount: features.length },
    visibility: visibility ? { sensor: visibility.sensor, rayCounts, sparsePointsIgnored: visibility.sparsePointsIgnored,
      primitive: 'vertical prism with polygon exterior and holes; explicit baseM and heightM',
      sourceFootprintSha256: asset.info.workingSha256, interpretation: visibility.interpretation } : null };
  const review = freeze({ info: asset.info, layer: asset.layer, result, receipt, stats, settings, visibility });
  REVIEWS.set(review, { asset, resultBytes }); return review;
}

export async function exportSpatialReview(asset, review) {
  const state = STATES.get(asset), resultState = REVIEWS.get(review);
  requireValue(state && resultState?.asset === asset, 'Run a successful review of the current source before exporting.');
  const entries = [{ name: 'source.json', data: new Uint8Array(state.bytes) }, { name: 'layer.json', data: new Uint8Array(state.layerBytes) },
    { name: 'result.json', data: new Uint8Array(resultState.resultBytes) }];
  const outputs = await Promise.all(entries.map(async e => ({ name: e.name, bytes: e.data.byteLength, sha256: await spatialSHA256(e.data) })));
  const receipt = { ...review.receipt, outputs };
  entries.push({ name: 'review.json', data: jsonBytes(receipt) });
  entries.push({ name: 'README.txt', data: encoder.encode('BrainSNN spatial review\n\nsource.json contains the exact original bytes. layer.json is the working layer and result.json is the operation result.\nLocal/projected coordinates are declared metres with explicit brainsnnCoordinates metadata; these files are not advertised as RFC7946 longitude/latitude GeoJSON.\nThe report binds source bytes, working geometry, operation settings and outputs with SHA-256. These local hashes do not authenticate a publisher.\nAll operations ran on the CPU with the pinned JSTS kernel. GPU/cuGeo execution, survey accuracy, terrain coverage and physical clearance remain unqualified.\nVisibility is sampled against selected footprint prisms only. Unknown heights and sparse points do not establish free space.\n') });
  return { entries, receipt };
}

export function createAuthoredSpatialExample() {
  const rect = (x0, y0, x1, y1) => [[[x0, y0], [x1, y0], [x1, y1], [x0, y1], [x0, y0]]];
  const feature = (id, name, geometry, properties = {}) => ({ type: 'Feature', id, properties: { name, ...properties }, geometry });
  const west = rect(-22, 0, -7, 22); west.push([[-19, 6], [-19, 16], [-11, 16], [-11, 6], [-19, 6]]);
  const document = { type: 'FeatureCollection', name: 'Authored intersection and sensor review',
    brainsnnSource: { kind: 'authored-example', description: 'Original synthetic geometry, not a surveyed intersection or LiDAR capture.' },
    features: [
      feature('site-mask', 'Review boundary', { type: 'Polygon', coordinates: rect(-30, -30, 30, 35) }, { role: 'mask', baseM: null, heightM: null }),
      feature('west-building', 'Building with courtyard', { type: 'Polygon', coordinates: west }, { role: 'obstacle', baseM: 0, heightM: 12 }),
      feature('east-building', 'East building', { type: 'Polygon', coordinates: rect(8, 0, 24, 22) }, { role: 'obstacle', baseM: 0, heightM: 8 }),
      feature('unknown-height', 'Unmeasured roadside object', { type: 'Polygon', coordinates: rect(2, -9, 7, -2) }, { role: 'obstacle', baseM: null, heightM: null }),
      feature('raised-canopy', 'Raised canopy', { type: 'Polygon', coordinates: rect(-5, 8, 5, 12) }, { role: 'obstacle', baseM: 3.5, heightM: 1 }),
      feature('approach', 'Authored approach line', { type: 'LineString', coordinates: [[0, -26], [0, 28]] }, { role: 'route' }),
      feature('sparse-samples', 'Sparse points; coverage unknown', { type: 'MultiPoint', coordinates: [[0, 4, 0], [1, 8, 0], [-1, 14, 0]] }, { role: 'samples' }),
    ] };
  return { bytes: jsonBytes(document), options: { coordinates: 'local-metres', name: document.name },
    settings: { operation: 'visibility', featureIds: ['west-building', 'east-building', 'unknown-height', 'raised-canopy', 'sparse-samples'],
      sensor: { position: [0, -18, 1.6], headingDeg: 0, horizontalFovDeg: 120, rangeM: 55, targetHeightM: 1.6, rayCount: 91 } } };
}
