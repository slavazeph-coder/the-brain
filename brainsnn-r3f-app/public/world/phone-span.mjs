/** Local phone estimates. Agreement between views cannot reveal a common scale bias. */
export const PHONE_SOURCES = Object.freeze(['arkit-plane', 'arkit-lidar', 'webxr-plane']);
export const PHONE_MAX_BYTES = 16 * 1024;
const UUID = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
const subtract = (a,b) => a.map((x,i) => x-b[i]);
const norm = v => Math.hypot(...v);
const distance = (a,b) => norm(subtract(a,b));
const validPoint = v => Array.isArray(v) && v.length === 3 &&
  [0,1,2].every(i => Number.isFinite(v[i]) && Math.abs(v[i]) <= 1000);

function exact(value, keys) {
  if (!value || typeof value !== 'object' || Array.isArray(value) ||
      Object.keys(value).length !== keys.length || !keys.every(key => Object.hasOwn(value,key)))
    throw new Error('Unexpected phone measurement fields. Choose the original BrainSNN JSON file.');
}

function compareLengths(lengthsM) {
  if (!Array.isArray(lengthsM) || lengthsM.length !== 2 ||
      ![0,1].every(i => Number.isFinite(lengthsM[i]) && lengthsM[i] >= .20 && lengthsM[i] <= 5))
    throw new Error('Measure the same span twice. Choose a length between 0.20 and 5 m.');
  const distanceM = (lengthsM[0]+lengthsM[1])/2;
  const spreadM = Math.abs(lengthsM[0]-lengthsM[1]);
  // These are rescan rules for the pilot, never an uncertainty or accuracy specification.
  if (spreadM > Math.min(.025, Math.max(.01, distanceM*.01)) + 1e-9)
    throw new Error('The two lengths disagree. Start over on well-lit, clearly defined edges.');
  return {distanceM, spreadM, lengthsM:[...lengthsM], metricVerified:false};
}

function sampleRay(sample, lidar) {
  exact(sample, ['point','camera','time','tracking','depthResidualM']);
  const {point,camera,time,tracking,depthResidualM} = sample;
  if (!validPoint(point) || !validPoint(camera) || tracking !== 'normal' ||
      !Number.isFinite(time) || time < 0)
    throw new Error('Tracking was lost or the position is invalid. Repeat with steady tracking.');
  if (lidar ? !Number.isFinite(depthResidualM) || depthResidualM < 0 || depthResidualM > .03 : depthResidualM !== null)
    throw new Error('Check depth against the surface again. Avoid edges with objects behind them.');
  const ray = subtract(point,camera), range = norm(ray);
  if (range < .35 || range > 3) throw new Error('Stay 35 cm to 3 m from each endpoint.');
  return ray.map(v => v/range);
}

/** Recompute a 3D span from four observed hits in one local tracking frame. */
export function evaluatePhoneSpan(raw) {
  exact(raw, ['schema','source','sessionId','units','metricVerified','passes']);
  const {schema,source,sessionId,units,metricVerified,passes} = raw;
  if (schema !== 'brainsnn.phone-span.v1' || !PHONE_SOURCES.includes(source) ||
      typeof sessionId !== 'string' || !UUID.test(sessionId) || units !== 'm' || metricVerified !== false ||
      !Array.isArray(passes) || passes.length !== 2)
    throw new Error('Use a two-pass BrainSNN phone capture in metres.');
  for (const pass of passes) exact(pass, ['a','b']);
  const [first,second] = passes, hits = [first.a,first.b,second.a,second.b];
  const rays = hits.map(hit => sampleRay(hit,source === 'arkit-lidar'));
  if (hits.some((hit,i) => i && hit.time <= hits[i-1].time) || second.b.time-first.a.time > 90)
    throw new Error('Measure A then B twice, in order, within 90 seconds.');
  for (const i of [0,1]) {
    const cosine = rays[i].reduce((sum,v,k) => sum+v*rays[i+2][k],0);
    if (distance(hits[i].camera,hits[i+2].camera) < .20 || cosine > Math.cos(Math.PI/36))
      throw new Error('Step sideways at least 20 cm for a different view of both points. Repeat A then B.');
    if (distance(hits[i].point,hits[i+2].point) > .025 + 1e-9)
      throw new Error('The endpoints moved. Aim at the same two marks in the same order and rescan.');
  }
  return {source, ...compareLengths(passes.map(({a,b}) => distance(a.point,b.point)))};
}

/** Typed readings never count as sensor evidence. Only check their length agreement. */
export function evaluatePhoneEstimate(raw) {
  if (raw?.source !== 'phone-readings') return evaluatePhoneSpan(raw);
  exact(raw, ['source','lengthsM']);
  return {source:raw.source, ...compareLengths(raw.lengthsM)};
}

export async function readPhoneSpan(file) {
  if (!file || !Number.isSafeInteger(file.size) || file.size < 1 || file.size > PHONE_MAX_BYTES)
    throw new Error('Choose a BrainSNN phone measurement JSON file up to 16 KiB.');
  let raw;
  try { raw = JSON.parse(await file.text()); }
  catch { throw new Error('Unable to read this phone capture. Choose the original JSON file.'); }
  evaluatePhoneSpan(raw);
  return raw;
}
