// Read only the numeric timeline from the offline bridge. No executable
// assets, filenames, worker identities or authority from the imported file.
const finite = (x, lo, hi) => Number.isFinite(x) && x >= lo && x <= hi;
function check(ok) {
  if (!ok) throw new Error('Choose a synthetic motion JSON from world_human_bridge.py.');
}
export function readMotion(data) {
  check(data?.schema === 'brainsnn.human-motion.v1' && data.simulationOnly === true &&
    data.solverVerified === false && ['BREATH','MOTOR','SCORE'].includes(data.source) &&
    typeof data.sourceSha256 === 'string' && /^[a-f0-9]{64}$/.test(data.sourceSha256));
  const {jointNames, jointsM, pathM, motor, rateHz, durationS, heightM, speedMps} = data;
  check(Array.isArray(jointNames) && jointNames.includes('Hips') && jointNames.length <= 128 &&
    new Set(jointNames).size === jointNames.length && jointNames.every(x => typeof x === 'string' && /^[a-zA-Z0-9_]{1,64}$/.test(x)) &&
    Array.isArray(jointsM) && jointsM.length >= 2 && jointsM.length <= 1800 &&
    Array.isArray(pathM) && pathM.length === jointsM.length && finite(rateHz,1,240) &&
    finite(durationS,0,1800) && Math.abs((jointsM.length-1)/rateHz-durationS) < 1e-7 &&
    (heightM === null || finite(heightM,.5,2.8)));
  const hips = jointNames.indexOf('Hips');
  for (const [i,frame] of jointsM.entries()) {
    check(Array.isArray(frame) && frame.length === jointNames.length && frame.every(point =>
      Array.isArray(point) && point.length === 3 && point.every(n => finite(n,-1000,1000))));
    check(Array.isArray(pathM[i]) && pathM[i].length === 2 && [0,2].every((axis,k) =>
      finite(pathM[i][k],-2000,2000) && Math.abs(frame[hips][axis]-jointsM[0][hips][axis]-pathM[i][k]) < 0.00003));
  }
  check(speedMps === null || (data.source !== 'BREATH' && finite(speedMps,0.00001,12)));
  if (speedMps !== null) {
    // Same half-second chord estimator as the bridge (round ties to even).
    const half = rateHz / 2, step = Math.max(1, half % 2 === .5 ? Math.floor(half) : Math.round(half));
    let distance = 0;
    for (let i=0; i<pathM.length-1; i+=step) {
      const [x,z] = pathM[i], end = pathM[Math.min(i+step, pathM.length-1)];
      distance += Math.hypot(x-end[0],z-end[1]);
    }
    check(Math.abs(distance/durationS-speedMps) <= .005);
  }
  if (data.source === 'BREATH') check(motor === null);
  else if (motor !== null) check(motor?.experimental === true && finite(motor.peakActivation,0,1) &&
    finite(motor.meanActivation,0,motor.peakActivation));
  const profile = data.profile;
  if (profile) check(['SCORE','BREATH'].includes(profile.source) && profile.heightM === heightM &&
    profile.method === 'flat-floor-uniform-scale' && motor === null && Array.isArray(profile.garments) &&
    profile.garments.length <= 40 && profile.garments.every(x=>typeof x==='string' && x.length<=80));
  return { source:data.source, profile, authored:data.authoredExample === true, digest:data.sourceSha256, jointNames, jointsM, rateHz, durationS,
    heightM, motor, speedMps, usable:finite(speedMps,.5,2.5) };
}

export function drawMotion(canvas, clip, frame) {
  const ctx = canvas.getContext('2d');
  const points = clip.jointsM[frame], center = points[clip.jointNames.indexOf('Hips')];
  const scale = 170 / (clip.heightM || 1.8);
  const joints = new Map(clip.jointNames.map((name,i) => {
    const [x,y,z] = points[i];
    return [name, [120 + ((x-center[0])*.77 + (z-center[2])*.64)*scale, 111 - (y-center[1])*scale]];
  }));
  ctx.clearRect(0,0,240,220);
  ctx.strokeStyle = '#315161'; ctx.lineWidth = 1;
  for (let x=0;x<=240;x+=20) {ctx.beginPath();ctx.moveTo(x,0);ctx.lineTo(x,220);ctx.stroke();}
  const chain = (names, color) => {
    ctx.strokeStyle = color; ctx.lineJoin = ctx.lineCap = 'round'; ctx.lineWidth = 5;
    ctx.beginPath();
    for (const name of names) if (joints.has(name)) ctx.lineTo(...joints.get(name));
    ctx.stroke();
  };
  chain(['Hips','Spine','Spine1','Spine2','Neck','Head'], '#aed3f9');
  for (const side of ['Right','Left']) {
    const color = side === 'Left' ? '#73ebd3' : '#ffbe84';
    const joint = key => side + key;
    chain([joints.has('Neck') ? 'Neck' : 'Head', ...['Shoulder','Arm','ForeArm','Hand'].map(joint)], color);
    chain(['Hips', ...['UpLeg','Leg','Foot','ToeBase'].map(joint)], color);
  }
  ctx.fillStyle='#fff';
  for (const [name,p] of joints) {
    if (name === 'Root') continue;
    ctx.beginPath(); ctx.arc(...p, name === 'Head' ? 8 : 2.5,0,Math.PI*2); ctx.fill();
  }
}
