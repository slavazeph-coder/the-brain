/** Upright asset motion from one stationary, rectified camera. Local metres, seconds, Z up. */
import {calibrate, fitPose, project} from './dock-fit.mjs';
import {sha256} from './operational-twin.mjs';
import {enuToWorld, importRegistered} from './world-replay-core.mjs';

export const DOCK_SCHEMA = 'brainsnn.dock-observations.v1';
export const MAX_INPUT = 8 * 1024 * 1024;
const assert = (value, message) => { if (!value) throw Error(message); };
const range = (v, a, b) => Number.isFinite(v) && v >= a && v <= b;
const id = v => typeof v === 'string' && /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,63}$/.test(v);
const hash = v => typeof v === 'string' && /^[a-f0-9]{64}$/.test(v);
const list = (v, lo, hi) => Array.isArray(v) && range(v.length, lo, hi);
const distinct = rows => new Set(rows.map(r => r?.id)).size === rows.length;
const angle = v => Math.atan2(Math.sin(v), Math.cos(v));
const gapS = 1.01;
const maxSpeed = 12; // m/s, a tracking sanity bound, not an operating limit
const displacement = (a,b) => Math.hypot(a.x-b.x,a.y-b.y,a.z-b.z);

function checkLayout(dock, tracks) {
  assert(range(dock?.width, 3, 100) && range(dock.depth, 3, 100) &&
    list(dock.bays, 0, 12) && distinct(dock.bays), 'Check the dock size and bay identifiers.');
  for (const [i, b] of dock.bays.entries()) {
    assert(id(b?.id) && range(b.width, .5, dock.width) && range(b.depth, .5, dock.depth) &&
      range(b.x, b.width/2, dock.width-b.width/2) &&
      dock.bays.slice(0, i).every(a => Math.abs(a.x-b.x) >= (a.width+b.width)/2-1e-9),
      'Each bay must be inside the dock without overlapping its neighbours.');
  }
  assert(list(tracks, 1, 8) && distinct(tracks), 'Use 1–8 distinct object IDs.');
  for (const t of tracks) {
    assert(id(t?.id) && ['forklift', 'pallet'].includes(t.kind) &&
      [t.length, t.width, t.height].every(d => range(d, .05, 15)), 'Check the object ID, type and metric dimensions.');
    const count = t.kind === 'forklift' ? 15 : 7;
    assert(list(t.model, count, count) && t.model.every(p => list(p, 3, 3) &&
      range(p[0], -t.length/2-.001, t.length/2+.001) && range(p[1], -t.width/2-.001, t.width/2+.001) &&
      range(p[2], 0, t.height+.001)) && new Set(t.model.map(p => p.join(','))).size === count,
      'Supply distinct local 3D landmarks inside the object, 15 for a forklift or 7 for a pallet.');
  }
}

export function checkInput(input) {
  assert(input?.schema === DOCK_SCHEMA && id(input.viewId), 'Expected dock observations with a fixed view ID.');
  const {width, height, controls, holdouts = [], frames, tracks, detector, origin} = input;
  assert(['authored', 'local-tracker', 'detector'].includes(origin), 'Unknown keypoint source.');
  if (origin !== 'authored') assert(hash(input.videoSha256), 'Original clip SHA-256 required.');
  if (origin === 'detector') assert(hash(detector?.sha256) && typeof detector.name === 'string' &&
    detector.name.trim() && detector.name.length <= 100, 'Identify the detector and checkpoint SHA-256.');
  assert([width, height].every(d => Number.isInteger(d) && range(d, 64, 4096)) &&
    width*height <= 4096*2160, 'Invalid source image dimensions.');
  checkLayout(input.dock, tracks);
  const pixel = (u, v) => range(u, 0, width) && range(v, 0, height);
  assert(list(controls, 6, 64) && list(holdouts, 0, 64), 'Use 6–64 measured calibration points.');
  const points = [...controls, ...holdouts];
  assert(points.every(p => list(p, 5, 5) && p.slice(0, 3).every(n => range(n, -200, 200)) && pixel(p[3], p[4])) &&
    new Set(points.map(p => p.slice(0, 3).join(','))).size === points.length &&
    new Set(points.map(p => p.slice(3).join(','))).size === points.length, 'Camera controls and check points must be distinct and in frame.');
  assert(list(frames, 2, 1200), 'Use 2–1,200 frames.');
  let previous = -1;
  for (const f of frames) {
    assert(range(f?.t, 0, 86400) && f.t-previous >= .001-1e-9 && f.t-frames[0].t <= 300,
      'Supply increasing timestamps in seconds over at most 5 minutes.');
    previous = f.t;
    assert(list(f.observations, 0, tracks.length) && distinct(f.observations), 'Use at most one observation per object per frame.');
    for (const o of f.observations) {
      const track = tracks.find(t => t.id === o?.id);
      assert(track && list(o.keypoints, track.model.length, track.model.length) && o.keypoints.every(p =>
        p === null || (list(p, 3, 3) && pixel(p[0], p[1]) && range(p[2], 0, 1))),
      'Match each object to its model with [u,v,score] pixel coordinates or null for hidden points.');
    }
  }
  const camera = calibrate(controls);
  assert(camera.rmsPx <= 4 && camera.centre[2] > 0, 'Check camera position and controls. Use an elevated view with at most 4 px RMS error.');
  const errors = holdouts.map(p => {
    const uv = project(camera.matrix, p);
    return uv ? Math.hypot(uv[0]-p[3], uv[1]-p[4]) : Infinity;
  });
  camera.holdoutRmsPx = errors.length ? Math.sqrt(errors.reduce((s, e) => s + e*e, 0) / errors.length) : null;
  assert(camera.holdoutRmsPx === null || camera.holdoutRmsPx <= 6, 'Withheld camera points exceed 6 px RMS. Register this view again.');
  return camera;
}

// Never extrapolate into a missing detection. Restart velocity after every break.
function smooth(raw, previous, dt) {
  const pose = {}, rate = {};
  for (const axis of ['x','y','z','yaw']) {
    const prediction = previous ? previous.pose[axis]+previous.rate[axis]*dt : raw[axis];
    const error = axis === 'yaw' ? angle(raw[axis]-prediction) : raw[axis]-prediction;
    const corrected = prediction + .74*error;
    pose[axis] = axis === 'yaw' ? angle(corrected) : axis === 'z' ? Math.max(0, corrected) : corrected;
    rate[axis] = previous ? previous.rate[axis] + .22*error/dt : 0;
  }
  const speed = Math.hypot(rate.x,rate.y,rate.z);
  if (speed > maxSpeed) for (const axis of ['x','y','z']) rate[axis] *= maxSpeed/speed;
  rate.yaw = Math.max(-Math.PI,Math.min(Math.PI,rate.yaw));
  return {pose, rate};
}

function bayAt(dock, p) {
  return dock.bays.find(b => Math.abs(p.x-b.x) <= b.width/2 && p.y >= dock.depth-b.depth && p.y <= dock.depth)?.id ?? null;
}

export function analyzeDock(input) {
  const camera = checkInput(input);
  const {frames, dock, tracks} = input;
  const thresholdPx = Math.max(3, Math.min(10, input.width/160));
  const results = tracks.map(track => {
    let last = null, distanceM = 0, observedS = 0, stationaryS = 0, accepted = 0;
    const baySeconds = Object.fromEntries(dock.bays.map(b => [b.id, 0]));
    const samples = frames.map(({t, observations}) => {
      const obs = observations.find(o => o.id === track.id);
      const raw = obs && fitPose(camera.matrix, track.model, obs.keypoints, {thresholdPx, lift:track.kind === 'pallet'});
      let reason = null;
      if (!obs || obs.keypoints.filter(p => p && p[2] >= .25).length < 4) reason = 'insufficient landmarks';
      else if (!raw || raw.inliers.length < 4) reason = 'poor fit';
      else if (!range(raw.x, 0, dock.width) || !range(raw.y, 0, dock.depth) || !range(raw.z, 0, 15)) reason = 'outside model';
      if (last && t-last.t > gapS) last = null;
      const dt = last ? t-last.t : 0;
      if (!reason && last && displacement(raw,last.raw) > maxSpeed*dt)
        reason = 'abrupt displacement';
      if (reason) {
        last = null;
        return {t, pose:null, speedMps:null, bay:null, reason};
      }
      // A new sample interval can be much longer than the previous one.
      // Reinitialize the filter on cadence changes and discard overshoots.
      const reset = last?.dt && (dt > 2*last.dt || dt < last.dt/2);
      let {pose, rate} = smooth(raw, reset ? null : last, dt);
      if (last && (displacement(pose,last.pose) > maxSpeed*dt ||
          !range(pose.x,0,dock.width) || !range(pose.y,0,dock.depth) || !range(pose.z,0,15))) {
        last = null;
        ({pose,rate} = smooth(raw,null,0));
      }
      const bay = bayAt(dock, pose);
      let speedMps = null;
      if (last) {
        const ds = Math.hypot(pose.x-last.pose.x,pose.y-last.pose.y);
        speedMps = ds/dt;
        observedS += dt;
        distanceM += ds;
        if (speedMps < .10) stationaryS += dt;
        if (bay && bay === last.bay) baySeconds[bay] += dt;
      }
      last = {raw, pose, rate, t, bay, dt:last ? dt : 0};
      accepted++;
      return {t, raw, pose, speedMps, bay};
    });
    return {id:track.id, accepted, distanceM, observedS, stationaryS, baySeconds, samples};
  });
  return {schema:'brainsnn.dock-motion.v1', camera, thresholdPx, results, physicalValidated:false,
    hardwareCommandsAllowed:false, sourceGeometryChanged:false};
}

export function motionCsv(report) {
  const rows = ['track_id,clip_seconds,status,x_m,y_m,z_m,yaw_rad,speed_mps,bay_id,inliers,rms_px'];
  for (const track of report.results) for (const s of track.samples) {
    const p = s.pose;
    rows.push([track.id,s.t,s.reason ?? 'estimated',p?.x,p?.y,p?.z,p?.yaw,s.speedMps,s.bay,
      s.raw?.inliers.length,s.raw?.rmsPx].join(','));
  }
  return rows.join('\r\n')+'\r\n';
}

/** Export only after an operator checks the scale. Split discontinuities into
 * separate sequences so World Replay can never interpolate through a loss. */
export async function registeredReplay(input, reviewed) {
  assert(reviewed === true && input.origin !== 'authored', 'Review the metric scale of your own capture first.');
  const {results, camera} = analyzeDock(input);
  const start = input.frames[0].t, duration = input.frames.at(-1).t-start;
  const tracks = [];
  for (const [i, track] of input.tracks.entries()) {
    let part = null;
    for (const {pose:p, t, speedMps} of results[i].samples) {
      if (!p) continue;
      if (speedMps === null) {
        part = {id:track.id+'.segment-'+tracks.length, category:track.kind, kind:'dynamic', samples:[]};
        tracks.push(part);
      }
      part.samples.push({t:t-start, position:enuToWorld([p.x,p.y,p.z+track.height/2]),
        heading:p.yaw, size:[track.length,track.height,track.width],confidence:null});
    }
  }
  assert(tracks.length && tracks.length <= 1024, 'World Replay needs 1–1,024 tracked segments.');
  const {width:w,depth:d,bays} = input.dock;
  const rectangle = (x,y,a,b) => [[x,y],[x+a,y],[x+a,y+b],[x,y+b],[x,y]].map(([u,v]) => enuToWorld([u,v,0]));
  const data = {schema:'brainsnn.registered-replay-input.v1',name:'Dock motion estimates · '+input.viewId,
    frame:'right-handed-y-up-local-m',metricScaleReviewed:true,units:'m',origin:null,duration,maxGapS:gapS,
    observationsSha256:await sha256(JSON.stringify(input)),videoSha256:input.videoSha256,
    ego:input.frames.map(f=>({t:f.t-start,position:enuToWorld(camera.centre),
      heading:Math.atan2(camera.matrix[9],camera.matrix[8]),size:[.14,.12,.10],confidence:null})),
    tracks,lanes:[rectangle(0,0,w,d),...bays.map(b=>rectangle(b.x-b.width/2,d-b.depth,b.width,b.depth))],buildings:[]};
  await importRegistered(JSON.stringify(data));
  return data;
}
