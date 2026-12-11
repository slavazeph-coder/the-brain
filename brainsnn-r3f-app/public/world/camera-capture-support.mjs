// Pose agreement is sampled in the same displayed asset frame as camera-path.mjs.
// Raster visibility, occlusion, reconstruction quality and physical scale are outside this check.
import { createCameraPathPlayback, validateCameraPath } from './camera-path.mjs';

export const MAX_CAPTURE_LEDGER_BYTES = 1024 * 1024;
const CAMERA_FRAMES = 'brainsnn.camera-frames.v1';
const MESH_VIEWS = 'brainsnn.mesh-camera-views.v1';
const hexDigest = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const boundedText = (value, limit) => typeof value === 'string' && value.trim().length > 0 && value.length <= limit;
const positiveBytes = n => Number.isSafeInteger(n) && n > 0;
const check = (ok, message) => { if (!ok) throw Error(message); };
const dot = (a, b) => a[0]*b[0] + a[1]*b[1] + a[2]*b[2];
const subtract = (a, b) => a.map((n, i) => n - b[i]);
const unit = vector => { const length = Math.hypot(...vector); return vector.map(n => n / length); };
const angle = (a, b) => Math.acos(Math.min(1, Math.max(-1, dot(a, b)))) * 180 / Math.PI;

export function checkedRotation(matrix, rows) {
  check(Array.isArray(matrix) && matrix.length === rows && matrix.every(row => Array.isArray(row)
    && row.length === 4 && row.every(n => Number.isFinite(n) && Math.abs(n) <= 1e7)), 'Invalid capture pose matrix.');
  if (rows === 4) check(matrix[3].every((n, i) => n === Number(i === 3)), 'Invalid homogeneous pose row.');
  const [x, y, z] = matrix;
  const crossXY = [x[1]*y[2]-x[2]*y[1], x[2]*y[0]-x[0]*y[2], x[0]*y[1]-x[1]*y[0]];
  check([x,y,z].every(v => Math.abs(dot(v,v)-1) <= 1e-4) &&
    [dot(x,y),dot(x,z),dot(y,z)].every(n => Math.abs(n) <= 1e-4) &&
    Math.abs(dot(crossXY,z)-1) <= 1e-4, 'Source camera rotation contains scale, shear or reflection.');
}

function readCloudFrames(doc, source) {
  check(doc.metric_verified === false && Array.isArray(doc.clouds) && doc.clouds.length >= 1 && doc.clouds.length <= 3, 'Invalid cloud camera ledger.');
  const matches = doc.clouds.filter(cloud => cloud?.sha256 === source.sha256);
  check(matches.length === 1 && matches[0].bytes === source.bytes, 'Camera ledger belongs to a different source asset.');
  check(['colmap', 'right-handed-y-up'].includes(matches[0].coordinate_frame), 'Unknown cloud coordinate frame.');
  check(Array.isArray(doc.sources) && doc.sources.length >= 1 && doc.sources.length <= 12 &&
    doc.sources.every(s => hexDigest(s?.sha256) && ['image','video'].includes(s.kind)), 'Camera ledger is missing its capture source references.');
  check(hexDigest(doc.reconstruction?.sha256) && positiveBytes(doc.reconstruction.bytes), 'Camera ledger is missing its reconstruction reference.');
  check(Array.isArray(doc.frames) && doc.frames.length >= 1 && doc.frames.length <= 300, 'Use a cloud ledger with 1–300 frames.');
  return doc.frames.map(frame => {
    const index = frame?.origin?.sourceIndex;
    check(hexDigest(frame?.frame_id) && hexDigest(frame.image?.sha256) && positiveBytes(frame.image.bytes)
      && Number.isInteger(index) && index >= 0 && index < doc.sources.length, 'Capture frame has a missing image or source reference.');
    const m = frame.cam_from_world;
    checkedRotation(m, 3);
    // X_camera = R * X_world + t. Position is -Rᵀt, forward is Rᵀ[0,0,1].
    const eye = [0,1,2].map(i => -(m[0][i]*m[0][3] + m[1][i]*m[1][3] + m[2][i]*m[2][3]));
    return {id:frame.frame_id, eye, forward:unit(m[2].slice(0,3))};
  });
}

function readMeshFrames(doc, source) {
  check(doc.sourceGlbSha256 === source.sha256, 'Mesh camera ledger belongs to a different source asset.');
  check(doc.coordinateFrame === 'right-handed-y-up' && doc.cameraAxes === 'camera-x-right-y-down-z-forward' &&
    doc.poseConvention === 'camera-to-world' && doc.translationUnits === 'm', 'Unsupported mesh ledger coordinate convention.');
  check(boundedText(doc.poseSource,256) && boundedText(doc.scaleBasis,256), 'Mesh ledger needs pose and scale provenance.');
  check(Array.isArray(doc.frames) && doc.frames.length >= 1 && doc.frames.length <= 32, 'Use a mesh ledger with 1–32 frames.');
  const frames = [];
  const ids = new Set();
  for (const frame of doc.frames) {
    check(typeof frame?.id === 'string' && /^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/.test(frame.id) && !ids.has(frame.id), 'Invalid or duplicate mesh camera frame ID.');
    ids.add(frame.id);
    const m = frame.worldFromCamera;
    checkedRotation(m, 4);
    // A render-only camera list is also valid in the mesh pipeline. Require
    // a retained raster descriptor before comparing a shot to a capture pose.
    for (const key of ['rgb','depth']) if (frame[key] !== undefined) {
      const ref = frame[key];
      check(hexDigest(ref?.sha256) && boundedText(ref.path,240) &&
        (key !== 'depth' || (ref.units === 'm' && ref.convention === 'camera-z')), 'Invalid registered camera raster descriptor.');
    }
    if (frame.rgb || frame.depth) frames.push({id:frame.id, eye:[m[0][3],m[1][3],m[2][3]], forward:unit([m[0][2],m[1][2],m[2][2]])});
  }
  return frames;
}

/** Read only pose and raster references; no private paths are fetched. */
export function parseCaptureLedger(text, source) {
  check(typeof text === 'string' && text.length <= MAX_CAPTURE_LEDGER_BYTES
    && new TextEncoder().encode(text).length <= MAX_CAPTURE_LEDGER_BYTES, 'Choose a camera ledger JSON no larger than 1 MiB.');
  let doc;
  try { doc = JSON.parse(text); } catch { throw Error('Camera ledger is not valid JSON.'); }
  check(hexDigest(source?.sha256) && positiveBytes(source?.bytes), 'Open the original scan before loading its camera ledger.');
  check([CAMERA_FRAMES,MESH_VIEWS].includes(doc?.schema), 'Use a BrainSNN camera-frames.v1 or mesh-camera-views.v1 ledger.');
  check(doc.syntheticFixture === undefined || typeof doc.syntheticFixture === 'boolean', 'Invalid fixture declaration.');
  const frames = doc.schema === CAMERA_FRAMES ? readCloudFrames(doc,source) : readMeshFrames(doc,source);
  check(new Set(frames.map(f => f.id)).size === frames.length, 'Duplicate capture frame ID.');
  return {schema:doc.schema, source:{sha256:source.sha256,bytes:source.bytes}, frames, syntheticFixture:doc.syntheticFixture ?? null};
}

function displayFrames(path, frames) {
  const rotate = v => path.displayTransform === 'flip-y-z' ? [v[0],-v[1],-v[2]] : v;
  return frames.map(frame => ({id:frame.id,
    eye:rotate(frame.eye.map((v, i) => v + path.sourceTranslation[i])),
    forward:rotate(frame.forward)}));
}

// A sample must satisfy both thresholds with ONE camera. Rank candidates by
// the worse of their two threshold ratios so a passing candidate always wins.
function bestMatch(view, frames, maxDistance, maxAngleDegrees) {
  const forward = unit(subtract(view.target,view.eye));
  let best;
  for (const frame of frames) {
    const distance = Math.hypot(...subtract(frame.eye,view.eye));
    const angleDegrees = angle(forward,frame.forward);
    const score = Math.max(distance / maxDistance, angleDegrees / maxAngleDegrees);
    if (!best || score < best.score) best = {score,distance,angleDegrees,time:view.time,frameId:frame.id,eye:view.eye,forward};
  }
  return best;
}

function gapAdvice(worst, maxDistance, maxAngleDegrees) {
  const position = worst.distance / maxDistance > 1 + 1e-9;
  const direction = worst.angleDegrees / maxAngleDegrees > 1 + 1e-9;
  const action = position && direction ? 'Capture from closer to the planned camera and face its target'
    : position ? 'Add a capture pass nearer the planned camera position' : 'Capture from this area while facing the planned target';
  return action + ' at ' + worst.time.toFixed(2) + ' s.';
}

/** Compare a bounded set of sampled positions AND view directions against source-bound poses. */
export function evaluateCaptureSupport(value, ledger, {maxDistance=1, maxAngleDegrees=35}={}) {
  const path = validateCameraPath(value);
  check(Number.isFinite(maxDistance) && maxDistance > 0 && maxDistance <= 1e6 &&
    Number.isFinite(maxAngleDegrees) && maxAngleDegrees > 0 && maxAngleDegrees <= 180, 'Set a positive distance up to 1,000,000 scene units and angle up to 180°.');
  if (ledger) check(ledger.source.sha256 === path.source.sha256 && ledger.source.bytes === path.source.bytes, 'Camera ledger belongs to a different source asset.');
  const reason = !ledger ? 'Open the camera ledger for this exact scan to check the shot path.'
    : ledger.syntheticFixture ? 'The ledger declares synthetic camera views. Capture support is unknown.'
    : !ledger.frames.length ? 'This ledger contains no cameras linked to captured images or depth rasters.'
    : '';
  const frames = reason ? [] : displayFrames(path,ledger.frames);
  const playback = createCameraPathPlayback(path);
  const shots = path.keyframes.map((frame, index) => {
    const next = path.keyframes[index+1];
    const start = frame.time, end = next?.time ?? start;
    const shot = {index,name:frame.shot?.name || 'Shot ' + (index+1),start,end,
      status:'unknown',sampleCount:0,supportedSamples:0,worst:null,advice:reason};
    if (!frames.length) return shot;
    // Include each start, the last endpoint and intermediate positions even
    // in short fast moves. A fixed upper bound keeps UI work predictable.
    const intervals = next ? Math.min(128, Math.max(2, Math.ceil((end-start)*4),
      Math.ceil(Math.hypot(...subtract(next.eye,frame.eye)) / (maxDistance / 2)))) : 1;
    let worst;
    for (let i = 0; i < intervals; i++) {
      const view = playback.sample(start + (end-start)*i/intervals);
      const match = bestMatch(view,frames,maxDistance,maxAngleDegrees);
      if (match.score <= 1 + 1e-9) shot.supportedSamples++;
      if (!worst || match.score > worst.score) worst = match;
    }
    const {score, ...sample} = worst;
    shot.worst = sample;
    shot.sampleCount = intervals;
    shot.status = shot.supportedSamples === intervals ? 'supported' : 'gap';
    shot.advice = shot.status === 'gap' ? gapAdvice(sample,maxDistance,maxAngleDegrees) : 'Each sampled view is within the chosen pose tolerances.';
    return shot;
  });
  const sampleCount = shots.reduce((total,shot) => total+shot.sampleCount,0);
  const supportedSamples = shots.reduce((total,shot) => total+shot.supportedSamples,0);
  return {status:reason ? 'unknown' : supportedSamples === sampleCount ? 'supported' : 'gap',reason,
    frameCount:frames.length,sampleCount,supportedSamples,shots,maxDistance,maxAngleDegrees};
}
