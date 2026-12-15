/**
 * Local extrinsic recovery for a synchronized rig. Only explicit, fixed reference
 * cameras establish control points. Recovered cameras never calibrate each other.
 */
import {
  cameraModel, project, pixelRay, evidenceRig, evidenceRows, fuseFrame, evidenceMetrics,
  canonical, median, MAX_BYTES, MAX_FRAMES, MAX_OBSERVATIONS,
} from './multiview-evidence.mjs';
import {authoredMultiview} from './multiview-example.mjs';
import {digest} from './world-replay-core.mjs';

const encoder = new TextEncoder();
const check = (ok, message) => { if (!ok) throw Error(message); };
const sub = (a, b) => a.map((x, i) => x - b[i]);
const dot = (a, b) => a.reduce((s, x, i) => s + x * b[i], 0);
const matVec = (A, x) => A.map(row => dot(row, x));
const transpose = A => A[0].map((_, j) => A.map(row => row[j]));
const norm = x => Math.hypot(...x);
const finite = x => Number.isFinite(x) ? x : null;

// Left perturbation in right/down/forward camera coordinates. The caller's pose
// is camera-to-world, hence R' = R exp(-w) and C' = C - R' t.
function perturbed(camera, delta) {
  const w = delta.slice(3), theta = norm(w);
  const [a, b, c] = w.map(x => x / (theta || 1));
  const s = Math.sin(theta), d = 1 - Math.cos(theta), co = Math.cos(theta);
  const Q = [
    [co+a*a*d, a*b*d-c*s, a*c*d+b*s],
    [b*a*d+c*s, co+b*b*d, b*c*d-a*s],
    [c*a*d-b*s, c*b*d+a*s, co+c*c*d],
  ];
  const R = camera.cameraToWorldRotation.map(row => matVec(Q, row));
  return {...camera, cameraToWorldRotation:R, centreM:sub(camera.centreM, matVec(R, delta.slice(0, 3)))};
}

function motion(original, current) {
  if (!original.centreM || !current.centreM) return {shiftM:null,turnDeg:null};
  const trace = current.cameraToWorldRotation.reduce((sum, row, i) =>
    sum + dot(row, original.cameraToWorldRotation[i]), 0);
  return {shiftM:norm(sub(current.centreM, original.centreM)),
    turnDeg:Math.acos(Math.max(-1, Math.min(1, (trace - 1) / 2))) * 180 / Math.PI};
}

function solve(A, b) {
  // Diagonal scaling puts the translation and rotation columns on comparable
  // scales. Reject rank deficiency before adding any regularization.
  const n = A.length;
  const scale = A.map((row, i) => Math.sqrt(row[i]));
  if (!scale.every(x => x > 1e-9)) return null;
  const m = A.map((row, i) => [...row.map((x,j) => x / scale[i] / scale[j]), b[i] / scale[i]]);
  for (let i = 0; i < n; i++) {
    let pivot = i;
    for (let k = i+1; k < n; k++) if (Math.abs(m[k][i]) > Math.abs(m[pivot][i])) pivot = k;
    if (Math.abs(m[pivot][i]) < 1e-7) return null;
    [m[i],m[pivot]] = [m[pivot],m[i]];
    const divisor = m[i][i];
    for (let j = i; j <= n; j++) m[i][j] /= divisor;
    for (let k = 0; k < n; k++) if (k !== i) {
      const factor = m[k][i];
      for (let j = i; j <= n; j++) m[k][j] -= factor * m[i][j];
    }
  }
  const solution = m.map((row, i) => row[n] / scale[i]);
  return solution.every(Number.isFinite) ? solution : null;
}

// Direct linear transform in normalized image coordinates. The controls'
// centroid has positive depth for a visible scene, so fix that depth to one
// to remove projective scale. A plane or line cannot determine this solve.
function initialPose(camera, training) {
  const n = training.length;
  const centre = [0,1,2].map(i => training.reduce((s,r) => s+r.pointM[i],0)/n);
  const size = Math.sqrt(training.reduce((s,r) => s+norm(sub(r.pointM,centre))**2,0)/n);
  if (size < .05) return null;
  const A = Array.from({length:11}, () => Array(11).fill(0)), b = Array(11).fill(0);
  for (const {pointM,pixel,sigmaPx} of training) {
    const [x,y,z] = sub(pointM,centre).map(v=>v/size);
    const u = (pixel[0]-camera.cx)/camera.fx, v = (pixel[1]-camera.cy)/camera.fy;
    for (const [target,row] of [
      [u,[x,y,z,1,0,0,0,0,-x*u,-y*u,-z*u]],
      [v,[0,0,0,0,x,y,z,1,-x*v,-y*v,-z*v]],
    ]) {
      for (let i=0; i<11; i++) {
        const w = row[i]/sigmaPx**2;
        b[i] += w*target;
        for (let j=0; j<11; j++) A[i][j] += w*row[j];
      }
    }
  }
  const p = solve(A,b);
  if (!p) return null;
  const rows = [p.slice(0,3),p.slice(4,7),p.slice(8,11)];
  const lengths = rows.map(norm), scale = median(lengths);
  if (!(scale>1e-7) || lengths.some(x => x < .65*scale || x > 1.5*scale)) return null;
  const cross = ([x,y,z],[a,b,c]) => [y*c-z*b,z*a-x*c,x*b-y*a];
  const unit = row => row.map(x=>x/norm(row));
  const right = unit(rows[0]), down = unit(rows[1]), forward = cross(right,down);
  if (!(dot(forward,unit(rows[2])) > .85)) return null;
  const R = transpose([right,cross(unit(forward),right),unit(forward)]);
  const t = [p[3],p[7],1].map(x => x*size/scale);
  return {...camera,centreM:sub(centre,matVec(R,t)),cameraToWorldRotation:R};
}

function fitPose(seed, training, gate) {
  let camera = seed;
  for (let iteration = 0; iteration < 15; iteration++) {
    const Rt = transpose(camera.cameraToWorldRotation);
    const A = Array.from({length:6}, () => Array(6).fill(0)), b = Array(6).fill(0);
    let used = 0;
    for (const {pointM, pixel, sigmaPx} of training) {
      const [x,y,z] = matVec(Rt, sub(pointM, camera.centreM));
      if (z <= 1e-4) continue;
      const u = x / z, v = y / z;
      const du = pixel[0] - (camera.fx * u + camera.cx);
      const dv = pixel[1] - (camera.fy * v + camera.cy);
      // Huber weights for the initial solve, then refine actual inliers only.
      const distance = Math.hypot(du,dv);
      if (iteration >= 8 && distance > gate) continue;
      const weight = Math.min(1, gate / Math.max(1e-9, distance)) / (sigmaPx * sigmaPx);
      used++;
      for (const [r, J] of [
        [du, [1,0,-u,-u*y,z+u*x,-y].map(n => n * camera.fx / z)],
        [dv, [0,1,-v,-z-v*y,v*x,x].map(n => n * camera.fy / z)],
      ]) {
        for (let i = 0; i < 6; i++) {
          b[i] += weight * J[i] * r;
          for (let j = 0; j < 6; j++) A[i][j] += weight * J[i] * J[j];
        }
      }
    }
    if (used < 6) return null;
    const delta = solve(A,b);
    if (!delta || norm(delta.slice(0,3)) > 2 || norm(delta.slice(3)) > .6) return null;
    camera = perturbed(camera,delta);
    if (iteration >= 8 && norm(delta) < 1e-9) break;
  }
  return camera;
}

function assess(camera, rows, gate, min) {
  const errors = rows.map(({pointM,pixel}) => {
    const q = project(camera,pointM);
    return q?.inFrame ? norm(sub(q.pixel,pixel)) : Infinity;
  });
  const inliers = errors.filter(e => e <= gate).length;
  const spread = rows.filter((_,i) => errors[i] <= gate);
  // A cluster or a line of duplicate 2-D points cannot validate 6-DOF pose.
  const mx = spread.reduce((s,r) => s + r.pixel[0], 0) / (inliers || 1);
  const my = spread.reduce((s,r) => s + r.pixel[1], 0) / (inliers || 1);
  const dx = spread.map(r => r.pixel[0]-mx), dy = spread.map(r => r.pixel[1]-my);
  const area = dot(dx,dx)*dot(dy,dy) - dot(dx,dy)**2;
  return {px:finite(median(errors)), pass:inliers >= min && inliers >= .8*rows.length && area > 16*inliers**2};
}

function diagnose(original, prior, controls, gate) {
  const training = controls.filter(row => !row.reserved), checks = controls.filter(row => row.reserved);
  const before = prior.centreM ? assess(prior,checks,gate,3) : {px:null, pass:false};
  const base = {cameraId:prior.id,fitCount:training.length,checkCount:checks.length,
    beforePx:before.px,afterPx:null,...motion(original,prior)};
  const exclude = reason => ({camera:prior,record:{...base,state:'excluded',reason}});
  if (training.length < 6 || checks.length < 3) return exclude('Insufficient synchronized controls.');
  const initial = prior.centreM === null;
  const fitBefore = initial ? {pass:false,px:null} : assess(prior,training,gate,6);
  if (before.pass && fitBefore.pass) {
    return {camera:prior,record:{...base,state:'stable',reason:'Pose agrees with reference views.',afterPx:before.px}};
  }
  const seed = initial ? initialPose(prior,training) : prior;
  const candidate = seed && fitPose(seed,training,gate);
  if (!candidate) return exclude('Pose solve is unstable or underconstrained.');
  const {shiftM,turnDeg} = initial ? {shiftM:0,turnDeg:0} : motion(original,candidate);
  if (shiftM > 1 || turnDeg > 20 || candidate.centreM.some(x => !Number.isFinite(x) || Math.abs(x) > 10000)) {
    return exclude('Moved beyond recovery bounds. Check rig calibration.');
  }
  const after = assess(candidate,checks,gate,3), fitAfter = assess(candidate,training,gate,6);
  if (!after.pass || !fitAfter.pass || after.px > .75*gate ||
      after.px >= .8*(before.px ?? Infinity) || fitAfter.px >= .8*(fitBefore.px ?? Infinity)) {
    return exclude('Correction did not improve both fit and reserved checks enough.');
  }
  // Re-validate the full pose before it can contribute to fusion.
  let camera;
  try { camera = cameraModel(candidate); }
  catch { return exclude('Recovered pose failed the camera model checks.'); }
  return {camera,record:{...base,state:'recovered',initial,
    reason:initial?'Initial pose solved from reference controls.':'Accepted on reserved landmarks.',
    afterPx:after.px,shiftM,turnDeg,fitIds:training.map(row=>row.id),checkIds:checks.map(row=>row.id)}};
}

export function recoveryRig(header) {
  const {measurementSource:source,...rig} = header;
  if (source !== undefined) {
    const sha = s => typeof s === 'string' && /^[a-f0-9]{64}$/.test(s);
    check(source?.basis === 'csv-observation-group' && Object.keys(source).length === 3 &&
      sha(source.csvSha256) && sha(source.mappingSha256),'Invalid measurement source.');
  }
  return evidenceRig(rig,{allowPending:true});
}

function stateFor(header, referenceIds) {
  const rig = recoveryRig(header);
  check(new Set([...rig.cameras.values()].map(c => c.sourceSha256)).size === rig.cameras.size,
    'Recovery needs distinct camera source hashes.');
  check(Array.isArray(referenceIds) && referenceIds.length >= 2 && referenceIds.length < rig.cameras.size &&
    referenceIds.every(id => rig.cameras.get(id)?.centreM) && new Set(referenceIds).size === referenceIds.length,
    'Choose at least two different fixed cameras and leave another camera to monitor.');
  return {rig,refs:new Set(referenceIds),roles:new Map(),current:new Map(rig.cameras),baselines:new Map(rig.cameras),
    controlHistory:new Map(),history:new Map(),partitions:new Map(),
    lastCameraTime:new Map(),frameOwner:new Map(),total:0,last:-1};
}

function advance(state, rawFrame) {
  const {rig,refs,roles,current,partitions} = state;
  const frame = evidenceRows(rawFrame,rig,state.last), observed = new Map();
  for (const row of frame.points) {
    state.total += row.observations.length;
    check(state.total <= MAX_OBSERVATIONS,'Observation budget exceeded.');
    for (const obs of row.observations) {
      const id = obs.camera.id;
      check(obs.camera.centreM!==null || obs.role==='fit','A holdout camera requires an independent initial pose.');
      check(!refs.has(id) || obs.role === 'fit','A reference camera cannot be held out.');
      check(!roles.has(id) || roles.get(id) === obs.role,'Camera fit and holdout roles must remain disjoint.');
      roles.set(id,obs.role);
      const prior = observed.get(id);
      check(!prior || (prior.frameSha256 === obs.frameSha256 && prior.videoTimeS === obs.videoTimeS),
        'A camera must use one source frame and time per synchronized sample.');
      observed.set(id,obs);
    }
  }
  // Check once per observed camera, not once per landmark. The master clock
  // may advance while a stale camera frame still falls inside its sync window.
  for (const [id,{videoTimeS,frameSha256}] of observed) {
    check(videoTimeS > (state.lastCameraTime.get(id) ?? -1),
      'Camera timestamps must increase, including after a dropout.');
    check(!state.frameOwner.has(frameSha256) || state.frameOwner.get(frameSha256) === id,
      'The same frame cannot supply observations for different cameras.');
    state.lastCameraTime.set(id,videoTimeS);
    state.frameOwner.set(frameSha256,id);
  }
  // Build the 3-D controls independently of every monitored camera and witness.
  // Do not turn a floor assumption into a pseudo-surveyed landmark.
  const controlFrame = {timeS:frame.timeS,points:frame.points.filter(row => row.floorY === null)
    .map(row => ({...row,observations:row.observations.filter(o => refs.has(o.camera.id) && o.sigmaPx <= rig.gate)}))};
  const anchors = fuseFrame(controlFrame,rig,state.controlHistory).points;
  const controls = new Map(anchors.filter(p => p.pointM && p.fitResiduals.every(o => o.pixelError <= rig.gate))
    .map(p => [p.id,p.pointM]));
  const diagnostics = [], allowed = new Set(refs);
  for (const [id,original] of state.baselines) {
    const prior = current.get(id);
    if (!observed.has(id) || refs.has(id) || roles.get(id) === 'holdout') {
      const mode = !observed.has(id) ? 'missing' : refs.has(id) ? 'reference' : 'witness';
      diagnostics.push({cameraId:id,state:mode,reason:{missing:'No synchronized observation.',
        reference:'Fixed reference pose.',witness:'Held out of calibration and fusion.'}[mode],
        beforePx:null,afterPx:null,...motion(original,prior),fitCount:0,checkCount:0});
      continue;
    }
    // Assign a permanent split by (camera, landmark) on first observation.
    // A missing joint in a later frame cannot promote a check to a fit point.
    const split = partitions.get(id) || new Map();
    partitions.set(id,split);
    const rows = [];
    const ordered = [...frame.points].sort((a,b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
    for (const row of ordered) {
      const obs = row.observations.find(o => o.camera.id === id);
      if (!obs || !controls.has(row.id) || obs.sigmaPx > rig.gate) continue;
      if (!split.has(row.id)) split.set(row.id,split.size % 3 === 2);
      rows.push({id:row.id,pixel:obs.pixel,sigmaPx:obs.sigmaPx,pointM:controls.get(row.id),reserved:split.get(row.id)});
    }
    const {camera,record} = diagnose(original,prior,rows,rig.gate);
    diagnostics.push(record);
    if (record.state !== 'excluded') {
      if (!original.centreM) state.baselines.set(id,camera);
      current.set(id,camera);
      allowed.add(id);
    }
  }
  const filtered = frame.points.map(row => ({...row,observations:row.observations
    .filter(o => o.role === 'holdout' || (allowed.has(o.camera.id) && o.sigmaPx <= rig.gate))
    .map(o => {
      const camera = current.get(o.camera.id);
      return {...o,camera,ray:pixelRay(camera,o.pixel)};
    })}));
  state.last = frame.timeS;
  const fused = fuseFrame({...frame,points:filtered},rig,state.history);
  return {...fused,cameras:[...current.values()],diagnostics};
}

async function summarize(sourceText, header, state, frames) {
  check(frames.length > 0,'Supply at least one synchronized frame.');
  check([...state.roles].some(([id,role]) => !state.refs.has(id) && role === 'fit'),
    'At least one monitored fit camera must be present outside the reference set.');
  const rows = frames.flatMap(f => f.diagnostics), {rig} = state;
  const report = {
    schema:'brainsnn.multiview-recovery.v1',sourceSha256:await digest(sourceText),
    roomSha256:rig.roomSha256,frame:header.frame,scope:header.scope,authorization:header.authorization,
    ...(header.measurementSource ? {measurementSource:header.measurementSource} : {}),
    referenceCameraIds:[...state.refs].sort(),cameras:[...rig.cameras.values()],skeleton:rig.skeleton,
    frames,...evidenceMetrics(frames,rig.cameras.size,state.total),
    recovery:{
      initializations:rows.filter(row => row.initial).length,
      corrections:rows.filter(row => row.state === 'recovered' && !row.initial).length,
      excludedCameraFrames:rows.filter(row => row.state === 'excluded').length,
      missingCameraFrames:rows.filter(row => row.state === 'missing').length,
      framesWithHoldout:frames.filter(f => f.points.some(p => p.holdout?.length)).length,
      peakShiftM:Math.max(...rows.map(row => row.shiftM)),
      peakTurnDeg:Math.max(...rows.map(row => row.turnDeg)),
    },
    limits:[
      ...(header.measurementSource ? ['frameSha256 binds CSV observation groups, not decoded images.'] : []),
      'Given fixed reference poses, undistorted intrinsics, offsets and landmark identities. Only the other fit camera poses can change.',
      'Reserved landmarks decide whether to accept a correction. Only holdout cameras supply independent reprojection checks.',
      'Excluded and missing poses are last-known values for context only. They contribute no observations to the fit.',
      'Source and consent declarations are not independently authenticated. No sensor control or physical accuracy claim.',
    ],
    reviewRequired:true,physicalValidated:false,hardwareCommandsAllowed:false,modelExecutionVerified:false,
  };
  return {...report,reportSha256:await digest(canonical(report))};
}

/** Incremental local intake. One synchronized evidence frame per push, no
 * lookahead. finish() retains the exact generated replay JSON and its digest.
 * A bad frame terminates the study to avoid carrying partial calibration state.
 */
export function createRecoveryStream(header, referenceIds) {
  const frames = [], inputs = [];
  const prefix = JSON.stringify(header);
  check(typeof prefix === 'string' && encoder.encode(prefix).length <= MAX_BYTES,'Input exceeds 8 MiB.');
  let rigHeader = JSON.parse(prefix), state = stateFor(rigHeader,referenceIds);
  let bytes = encoder.encode(prefix).length + 12;
  function close() { state = rigHeader = null; frames.length = inputs.length = 0; }
  function push(frame) {
    check(state,'Recovery stream closed.');
    try {
      check(frames.length < MAX_FRAMES,'Frame budget exceeded.');
      const raw = JSON.stringify(frame);
      check(typeof raw === 'string','Expected a frame object.');
      bytes += encoder.encode(raw).length + (frames.length ? 1 : 0);
      check(bytes <= MAX_BYTES,'Input exceeds 8 MiB.');
      const copy = JSON.parse(raw);
      const output = advance(state,copy);
      inputs.push(copy);
      frames.push(output);
      return structuredClone(output);
    } catch (error) { close(); throw error; }
  }
  async function finish() {
    check(state,'Recovery stream closed.');
    const sourceText = JSON.stringify({...rigHeader,frames:inputs});
    const pending = summarize(sourceText,rigHeader,state,[...frames]);
    close();
    return {sourceText,report:await pending};
  }
  return {push,finish,close};
}

export async function recoverMultiview(raw, referenceIds) {
  check(typeof raw === 'string' && encoder.encode(raw).length <= MAX_BYTES,'Input exceeds 8 MiB.');
  const {frames,...header} = JSON.parse(raw);
  check(Array.isArray(frames) && frames.length >= 1 && frames.length <= MAX_FRAMES,'Frame budget exceeded.');
  const state = stateFor(header,referenceIds);
  const results = frames.map(frame => advance(state,frame));
  return summarize(raw,header,state,results);
}

export async function verifyRecovery(raw,report) {
  const fresh = await recoverMultiview(raw,report.referenceCameraIds);
  check(canonical(fresh) === canonical(report),'Recovery report does not reproduce from exact source.');
  return fresh;
}

/** Four virtual cameras, a known disturbance, a partial observation, a
 * dropout and a return. No recovered extrinsics are provided to the solver. */
export async function authoredRecovery() {
  const {frames:unused,...header} = await authoredMultiview();
  const frames = [], {cameras} = header;
  const adjusted = {...perturbed(cameras[2],[0,0,0,.025,.05,.012]),
    centreM:[-2.76,2.06,-3.08]};
  for (let k = 0; k < 16; k++) {
    const timeS = k / 5;
    const hashes = await Promise.all(cameras.map(c => digest('authored-recovery/'+c.id+'/'+k)));
    const points = [];
    for (let i = 0; i < 18; i++) {
      const point = [((i*7)%19-9)*.082 + .15*Math.sin(timeS),.15+((i*11)%19)*.048,((i*3)%19-9)*.07];
      const observations = [];
      for (let j = 0; j < cameras.length; j++) {
        if (j === 2 && (k === 8 || (k === 7 && i > 4))) continue;
        const camera = j === 2 && k >= 4 && k < 13 ? adjusted : cameras[j];
        const {pixel} = project(camera,point);
        observations.push({cameraId:camera.id,videoTimeS:timeS+camera.offsetS,pixel,
          sigmaPx:1,frameSha256:hashes[j],role:j === 3 ? 'holdout' : 'fit'});
      }
      points.push({id:'target-'+String(i).padStart(2,'0'),observations});
    }
    frames.push({timeS,points});
  }
  return {...header,frames};
}
