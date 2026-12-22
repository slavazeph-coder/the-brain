// A bounded association exercise with authored detections, not a camera model.
// Detection labels change each frame. Only measured position and appearance
// are available to the matcher; the fixture's identity is never a match key.
const camera = Object.freeze({ x: .5, z: .5, halfFov: 35, maxPanPerFrame: 22 });
const featureLimit = .18;
const ambiguityMargin = .13;
const requiredObservations = 2;
const distance = (a, b) => Math.hypot(a.x - b.x, a.z - b.z);
const appearanceDistance = (a, b) => Math.hypot(...a.map((value, i) => value - b[i]));
const clamp = (value, min, max) => Math.max(min, Math.min(max, value));
const bearing = point => Math.atan2(point.z - camera.z, point.x - camera.x) * 180 / Math.PI;
const angleDifference = (a, b) => (a - b + 540) % 360 - 180;
const point = (label, x, z, paint, reflector) => ({ label, x, z, appearance: [paint, reflector] });

// A synthetic cart crosses a similar cart, disappears behind a partition,
// and two candidates emerge. Even after a strong unique match appears, Grace
// requires a second compatible observation and explicit identity confirmation.
export function cartLockFrames() {
  return [
    { title:'Reference mark', detections:[point('A',2,2.7,.28,.80)] },
    { title:'Similar cart alongside', detections:[point('A',3.18,3.5,.42,.84),point('B',3,2.7,.29,.80)] },
    { title:'Occlusion', partition:true, detections:[point('A',4.0,3.6,.65,.30)] },
    { title:'Two plausible matches', detections:[point('B',5,2.42,.27,.79),point('A',5,2.98,.29,.8)] },
    { title:'First unique sighting', detections:[point('A',6.1,4.1,.65,.22),point('B',6,2.7,.28,.79)] },
    { title:'Second unique sighting', detections:[point('A',7,2.7,.29,.81),point('B',7.9,3.8,.42,.90)] },
    { title:'Continue observing', detections:[point('A',8.2,4.1,.41,.82),point('B',8,2.7,.28,.80)] },
  ].map((frame,tick)=>({ ...frame,tick }));
}

function validateFrame(frame) {
  if (!Number.isSafeInteger(frame?.tick) || frame.tick < 0 || frame.tick > 60 ||
      !Array.isArray(frame.detections) || frame.detections.length > 12 ||
      frame.detections.some(d => !d || typeof d.label !== 'string' || !/^[A-Z]$/.test(d.label) ||
        !Number.isFinite(d.x) || d.x < 0 || d.x > 12 || !Number.isFinite(d.z) || d.z < 0 || d.z > 6 ||
        !Array.isArray(d.appearance) || d.appearance.length !== 2 ||
        d.appearance.some(value => !Number.isFinite(value) || value < 0 || value > 1)) ||
      new Set(frame.detections.map(d=>d.label)).size !== frame.detections.length) {
    throw new Error('Check the simulated camera frame.');
  }
}

export function beginCartLock(frame) {
  validateFrame(frame);
  if (frame.tick !== 0 || frame.detections.length !== 1) throw new Error('Begin with one marked cart.');
  const sample = frame.detections[0];
  return {
    tick:0, status:'locked', reference:[...sample.appearance], last:{...sample,tick:0},
    velocity:{x:0,z:0}, pan:bearing(sample), predicted:{x:sample.x,z:sample.z},
    candidate:null, readiness:false, matches:[], reason:'Grace marked the reference cart in this authored frame.',
  };
}

function confirmed(state, sample, tick) {
  const elapsed = tick - state.last.tick;
  const velocity = elapsed ? { x:(sample.x-state.last.x)/elapsed, z:(sample.z-state.last.z)/elapsed } : state.velocity;
  return {
    ...state, status:'locked', last:{...sample,tick}, velocity, candidate:null, readiness:false,
    reason:'Cart identity confirmed. Grace continues observing the selected cart.',
  };
}

export function observeCartLock(state, frame) {
  validateFrame(frame);
  if (frame.tick !== state.tick + 1) throw new Error('Observe consecutive simulated frames.');
  const elapsed = frame.tick - state.last.tick;
  const predicted = {
    x:clamp(state.last.x + state.velocity.x * elapsed,0,12),
    z:clamp(state.last.z + state.velocity.z * elapsed,0,6),
  };
  const desiredPan = bearing(predicted);
  const pan = state.pan + clamp(angleDifference(desiredPan,state.pan), -camera.maxPanPerFrame, camera.maxPanPerFrame);
  // Widen the motion gate only within a bounded uncertainty. Fast or remote
  // candidates still fail the gate, even when their appearance is similar.
  const motionLimit = Math.min(2.4, 1.25 + .3 * (elapsed - 1));
  const matches = frame.detections.map(sample => {
    const motionError = distance(sample,predicted);
    const appearanceError = appearanceDistance(sample.appearance,state.reference);
    const inView = Math.abs(angleDifference(bearing(sample),pan)) <= camera.halfFov;
    const eligible = inView && motionError <= motionLimit && appearanceError <= featureLimit;
    const cost = .6 * motionError / motionLimit + .4 * appearanceError / featureLimit;
    return {sample,motionError,appearanceError,inView,eligible,cost};
  });
  const candidates = matches.filter(match=>match.eligible).sort((a,b)=>a.cost-b.cost);
  const next = { ...state, tick:frame.tick, predicted, pan, matches, candidate:null, readiness:false };
  if (!candidates.length) return {...next,status:'lost',reason:'No reliable cart match in view. Grace holds identity at the last confirmed observation.'};
  if (candidates.length > 1 && candidates[1].cost-candidates[0].cost < ambiguityMargin) {
    return {...next,status:'ambiguous',reason:'Two plausible carts match. Grace holds identity and will not switch to either.'};
  }
  const sample = candidates[0].sample;
  if (state.status === 'locked') return confirmed(next,sample,frame.tick);
  const previous = state.candidate;
  const continuous = previous?.tick === frame.tick-1 && distance(previous.sample,sample) <= 1.5 &&
    appearanceDistance(previous.sample.appearance,sample.appearance) <= featureLimit;
  const count = continuous ? Math.min(requiredObservations, previous.count+1) : 1;
  const readiness = count >= requiredObservations;
  return {...next,status:'recheck',candidate:{sample,tick:frame.tick,count},readiness,
    reason:readiness ? 'Two consistent sightings. Grace needs confirmation of the same cart before restoring identity.' :
      'A plausible cart is visible. Grace holds identity until another consistent sighting and confirmation.'};
}

export function confirmCartLock(state) {
  if (state.status !== 'recheck' || !state.readiness || state.candidate?.tick !== state.tick) {
    throw new Error('Two consecutive reliable sightings are required before confirmation.');
  }
  return confirmed(state,state.candidate.sample,state.tick);
}

const template = `
  <p>Step through a simulated pan camera as a marked linen cart passes similar carts and a partition. Grace compares detection position, motion and two appearance features. When identity is uncertain, she waits for two consistent sightings and your confirmation.</p>
  <div class="cart-lock-head"><strong data-frame></strong><strong data-lock-status role="status"></strong></div>
  <canvas width="612" height="306" role="img" aria-label="Authored cart camera exercise"></canvas>
  <div class="cart-lock-legend"><span class="last">Last confirmed cart</span><span class="candidate">Candidate for review</span><span>Detection labels change per frame</span></div>
  <p data-lock-reason></p>
  <div class="cart-lock-metrics"><div><strong data-lock-pan></strong><span>Camera pan</span></div><div><strong data-lock-streak></strong><span>Recovery sightings</span></div></div>
  <div class="cart-lock-table"><table><thead><tr><th>Detection</th><th>Motion error</th><th>Appearance error</th><th>Check</th></tr></thead><tbody></tbody></table></div>
  <div class="choices"><button type="button" class="primary" data-lock-next>Next observation</button><button type="button" data-lock-confirm disabled>Confirm same cart</button><button type="button" class="plain" data-lock-reset>Restart cart test</button></div>
  <small>Authored detections with a simulated camera angle and one-second steps. No video, object detector, live camera or physical control. This exercise does not modify the linen forecast or trial decision.</small>`;

function drawLock(canvas, state, frame) {
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  const scale = canvas.width/12;
  const xy = p=>[p.x*scale,p.z*scale];
  const [cx,cz] = xy(camera);
  const radial = angle=>angle*Math.PI/180;
  const circle = (point,r,fill,stroke) => {
    ctx.beginPath(); ctx.arc(...xy(point),r,0,Math.PI*2);
    if (fill) {ctx.fillStyle=fill;ctx.fill();}
    if (stroke) {ctx.strokeStyle=stroke;ctx.lineWidth=2;ctx.stroke();}
  };
  ctx.fillStyle='#091219';ctx.fillRect(0,0,canvas.width,canvas.height);
  ctx.strokeStyle='#20363e';ctx.lineWidth=1;
  for(let x=0;x<=12;x++){ctx.beginPath();ctx.moveTo(x*scale,0);ctx.lineTo(x*scale,canvas.height);ctx.stroke();}
  for(let z=0;z<=6;z++){ctx.beginPath();ctx.moveTo(0,z*scale);ctx.lineTo(canvas.width,z*scale);ctx.stroke();}
  ctx.beginPath();ctx.moveTo(cx,cz);ctx.arc(cx,cz,canvas.width*1.4,radial(state.pan-camera.halfFov),radial(state.pan+camera.halfFov));ctx.closePath();
  ctx.fillStyle='#73ebd311';ctx.fill();ctx.strokeStyle='#73ebd366';ctx.stroke();
  if(frame.partition){ctx.fillStyle='#6b7980';ctx.fillRect(3.6*scale,1.9*scale,.8*scale,1.5*scale);}
  circle(camera,7,'#a4c2ce','#f4f8fa');
  circle(state.predicted,10,null,'#92a8b5');
  circle(state.last,16,null,'#73ebd3');
  for(const sample of frame.detections){
    const current = state.status==='locked' && state.last.tick===state.tick && sample.label===state.last.label;
    const candidate = state.candidate?.sample.label===sample.label;
    circle(sample,12,current?'#73ebd3':candidate?'#ffbe84':'#7f99a7','#091219');
    ctx.fillStyle='#091219';ctx.font='bold 13px system-ui';ctx.textAlign='center';ctx.textBaseline='middle';
    ctx.fillText(sample.label,...xy(sample));
  }
}

export function attachCartLock(host) {
  host.innerHTML = template;
  const frames = cartLockFrames();
  const find = selector=>host.querySelector(selector);
  const next = find('[data-lock-next]'), confirm = find('[data-lock-confirm]');
  let state = beginCartLock(frames[0]);
  const labels = {locked:'Locked',lost:'Hold · Lost sight',ambiguous:'Hold · Ambiguous',recheck:'Hold · Identity review'};
  function render(){
    const frame = frames[state.tick];
    find('[data-frame]').textContent = `${state.tick+1}/${frames.length} · ${frame.title}`;
    const status=find('[data-lock-status]');status.textContent='Grace · '+labels[state.status];status.dataset.state=state.status;
    find('[data-lock-reason]').textContent=state.reason;
    find('[data-lock-pan]').textContent=state.pan.toFixed(1)+'°';
    find('[data-lock-streak]').textContent=(state.candidate?.count ?? 0)+' / '+requiredObservations;
    next.disabled=state.tick===frames.length-1;
    confirm.disabled=!state.readiness;
    const canvas=find('canvas');
    canvas.setAttribute('aria-label',`${frame.title}. ${labels[state.status]}. Camera pan ${state.pan.toFixed(1)} degrees.`);
    drawLock(canvas,state,frame);
    const body=find('tbody');body.replaceChildren();
    const rows = state.matches.length ? state.matches : frame.detections.map(sample=>({sample}));
    for(const match of rows){
      const selected = state.status==='locked' && state.last.tick===state.tick && state.last.label===match.sample.label;
      const proposed = state.candidate?.sample.label===match.sample.label;
      const verdict = selected?'Confirmed':proposed?'Review':match.inView===false?'Out of view':match.eligible?'Plausible':'Rejected';
      const row=body.insertRow();
      for(const text of [match.sample.label,match.motionError===undefined?'—':match.motionError.toFixed(2)+' m',match.appearanceError===undefined?'—':match.appearanceError.toFixed(2),verdict]) row.insertCell().textContent=text;
    }
  }
  next.onclick=()=>{state=observeCartLock(state,frames[state.tick+1]);render();};
  confirm.onclick=()=>{state=confirmCartLock(state);render();};
  function reset(){state=beginCartLock(frames[0]);render();}
  find('[data-lock-reset]').onclick=reset;
  reset();
  return {reset};
}
