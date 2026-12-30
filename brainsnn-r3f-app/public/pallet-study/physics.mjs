// Grace's local pallet screen. A first-order planning model only. There is no
// connection to a controller and no inference of physical properties from RGB.
import {defaults, profiles, profileLimits, simulate} from './engine.mjs';
import {verify} from './record.mjs';

export const physicsDefaults = Object.freeze({
  aisleM:4.5, turnRadiusM:1.1, stopGapM:2, friction:.45, offsetMm:10,
  yawDeg:.5, depthM:1, loadCenterM:.6, cgHeightM:.8,
});
export const physicsBounds = Object.freeze({
  aisleM:[.1,100], turnRadiusM:[.1,30], stopGapM:[0,100], friction:[.01,1.5],
  offsetMm:[-500,500], yawDeg:[-45,45], depthM:[0,3], loadCenterM:[.05,3], cgHeightM:[.05,8],
});
export const physicsLabels = Object.freeze({
  aisleM:'Aisle width (m)', turnRadiusM:'Turn radius (m)', stopGapM:'Stopping space (m)',
  friction:'Floor friction (μ)', offsetMm:'Fork offset (mm)', yawDeg:'Entry angle (°)',
  depthM:'Fork insertion (m)', loadCenterM:'Load centre from fork face (m)', cgHeightM:'Load centre above forks (m)',
});

function settingsFor(values) {
  if (!values || typeof values !== 'object' || Array.isArray(values)) throw new Error('Check the physical assumptions.');
  const settings = {...physicsDefaults};
  for (const [key,value] of Object.entries(values)) {
    if (!Object.hasOwn(physicsBounds,key) || !Number.isFinite(value) ||
        value < physicsBounds[key][0] || value > physicsBounds[key][1]) {
      throw new RangeError('Check ' + (physicsLabels[key] ?? 'physical assumptions'));
    }
    settings[key] = value;
  }
  return settings;
}

// Project only the part of a rotated rectangular footprint inside the route.
// Intersect all four edges with the pickup/drop planes. Using the full AABB
// here would let the far end of a rack outside the route block a clear aisle.
function crossSection({x,z,width,depth,yaw=0}) {
  if (![x,z,width,depth,yaw].every(v=>Number.isFinite(v) && Math.abs(v)<=1e5) || width<=0 || depth<=0)
    throw new RangeError('Check obstacle dimensions.');
  const a = yaw * Math.PI / 180, c = Math.cos(a), s = Math.sin(a);
  return [[-1,-1],[1,-1],[1,1],[-1,1]].map(([u,v])=>[
    x + (c*u*width - s*v*depth)/2, z + (s*u*width + c*v*depth)/2,
  ]);
}

export function routeClearance(objects, distanceM, aisleM) {
  if (!Array.isArray(objects) || objects.length>1000 || !Number.isFinite(distanceM) ||
      !Number.isFinite(aisleM) || distanceM<=0 || aisleM<=0) throw new RangeError('Check route dimensions.');
  let widthM = aisleM, blockingLabel = null;
  for (const object of objects) {
    if (object.kind!=='obstacle' && object.kind!=='rack') continue;
    const corners = crossSection(object), zs = [];
    for (let i=0; i<4; i++) {
      const [x,z] = corners[i], [x1,z1] = corners[(i+1)%4];
      if (x>=0 && x<=distanceM) zs.push(z);
      for (const plane of [0,distanceM]) {
        if (plane>Math.min(x,x1) && plane<Math.max(x,x1)) zs.push(z+(z1-z)*(plane-x)/(x1-x));
      }
    }
    if (!zs.length) continue;
    // The route stays on z=0. No lateral replanning or vertical clearance credit.
    const clear = 2 * Math.max(0, Math.min(...zs), -Math.max(...zs));
    if (clear<widthM) {
      widthM = clear;
      blockingLabel = typeof object.label==='string' && object.label.trim() ? object.label : object.kind;
    }
  }
  return {widthM, blockingLabel};
}

// A reviewed wait is an elapsed time, not a diagnosis of why a truck stopped.
// Include zero-wait cycles, bound outliers, shrink toward zero by two cycles
// and rebuild from the active history on every call so removing a run works.
function calibrationFor(runs, {distanceM,loadKg}, pickSec) {
  if (!Array.isArray(runs) || runs.length>500) throw new RangeError('Check approved history.');
  const seen = new Set(), waits = [];
  for (const run of runs) {
    const r = verify(run);
    if (seen.has(r.id)) throw new Error('Duplicate approval.');
    seen.add(r.id);
    if (!r.observed || r.distanceM!==distanceM || r.loadKg!==loadKg) continue;
    const tenths = r.observed.reduce((t,a)=>t+(a.label==='wait' ? Math.round((a.endSec-a.startSec)*10) : 0),0);
    waits.push(tenths/10);
  }
  const count = waits.length;
  const waitSec = count ? waits.reduce((a,b)=>a+b,0)/count : 0;
  const estimate = waits.reduce((sum,t)=>sum+Math.min(t,120),0)/(count+2);
  const delaySec = count>=3 ? Math.min(estimate,profileLimits.pickSec[1]-pickSec) : 0;
  return {count, waitCount:waits.filter(t=>t>0).length, waitSec, delaySec};
}

function check(id,label,margin,unit,detail) {
  return {id,label,margin,unit,detail,hold:margin<=1e-9};
}

export function screenMove(inputs=defaults, profile=profiles[0], settings={}, runs=[], objects=[]) {
  const input = {...defaults,...inputs};
  // Always use the engine's catalog rating and validated working speed.
  const p = simulate(input,profile,1,{trace:false}).profile;
  const options = settingsFor(settings);
  const {aisleM,turnRadiusM,stopGapM,friction,offsetMm,yawDeg,depthM,loadCenterM,cgHeightM} = options;
  const clearance = routeClearance(objects,input.distanceM,aisleM);
  const calibration = calibrationFor(runs,input,p.pickSec);
  const adjustedProfile = {...p,pickSec:p.pickSec+calibration.delaySec};

  // Illustrative dimensions shared across models. Never increase the nominal
  // capacity for a load closer than the assumed reference distance.
  const g = 9.81, referenceM = .6, halfWidthM = .55, halfLengthM = 1.3;
  const slope = Math.tan(yawDeg*Math.PI/180);
  const driftMm = Math.max(Math.abs(offsetMm),Math.abs(offsetMm+depthM*slope*1000));
  const loadShiftM = Math.abs(offsetMm/1000 + loadCenterM*slope);
  const momentMargin = (p.capacityKg*referenceM - input.loadKg*loadCenterM)*g/1000;
  const speed = Math.min(p.maxSpeedMps,p.speedMps*1.15); // faster empty leg
  const decel = Math.min(1.5,friction*g);
  const stopM = speed*.5 + speed**2/(2*decel);
  const turnAccel = speed**2/turnRadiusM;
  const loadAccel = p.speedMps**2/turnRadiusM;
  const sweepM = 2*Math.hypot(turnRadiusM+halfWidthM,halfLengthM);
  const checks = [
    check('payload','Nominal load',p.capacityKg-input.loadKg,'kg',input.loadKg+' kg against '+p.capacityKg+' kg nominal.'),
    check('moment','Load moment',momentMargin,'kN·m','Assumes a 0.60 m reference load centre. Verify the data plate and lift height.'),
    check('entry','Pocket clearance',40-driftMm,'mm',driftMm.toFixed(1)+' mm peak misalignment within 40 mm lateral play.'),
    check('support','Fork support',depthM-loadCenterM,'m','Insertion must extend beyond the projected centre of the load.'),
    check('brake','Straight stop',stopGapM-stopM,'m',stopM.toFixed(2)+' m for the faster leg with 0.5 s response and up to 1.5 m/s² braking.'),
    check('traction','Turning traction',friction*g-turnAccel,'m/s²',turnAccel.toFixed(2)+' m/s² lateral demand against μg on a level floor.'),
    check('tilt','Load tipping',.35-loadShiftM-loadAccel*cgHeightM/g,'m','Rigid load on 0.70 m support. This excludes truck stability and load restraint.'),
    check('sweep','Turn clearance',clearance.widthM-sweepM,'m',sweepM.toFixed(2)+' m full turn envelope in '+clearance.widthM.toFixed(2)+' m centred space.'),
  ];
  const assumptions = 'Screening only. Every fleet uses the same assumed 2.6 × 1.1 m footprint, independent of the captured truck. The model tests a full turn at the narrowest point. Verify geometry, friction and manufacturer limits. Reviewed waits add a trial delay at pickup.';
  return {checks, hold:checks.some(c=>c.hold), clearance, calibration, adjustedProfile, assumptions};
}

// Keep baseline results independent. A physical hold receives no autonomous
// output credit. Use the same cost engine at 100% downtime for manual fallback.
export function comparePhysics(inputs=defaults, fleet=profiles, settings={}, runs=[], objects=[], {trace=false}={}) {
  if (!Array.isArray(fleet) || fleet.length!==profiles.length || !profiles.every((p,i)=>fleet[i]?.id===p.id))
    throw new RangeError('Expected all three models.');
  const rows = fleet.flatMap(profile=>{
    const physics = screenMove(inputs,profile,settings,runs,objects);
    const issues = physics.checks.filter(c=>c.hold).map(c=>c.label);
    return [1,2,3,4].map(size=>{
      const baseline = simulate(inputs,profile,size,{trace});
      const row = simulate(physics.hold ? {...inputs,downtimePct:100} : inputs,
        physics.adjustedProfile,size,{trace:trace && !physics.hold});
      if (physics.hold) {
        row.eligible = false;
        row.reason = 'Review ' + issues.join(', ');
      }
      return {...row,physics,baseline};
    });
  });
  return rows.sort((a,b)=>Number(b.eligible)-Number(a.eligible) || a.unmet-b.unmet ||
    b.net3yrUsd-a.net3yrUsd || a.size-b.size);
}

// Paired deterministic perturbations, never samples for an approval history.
export function stressPhysics(inputs=defaults, profile=profiles[0], settings={}, runs=[], objects=[]) {
  const s = settingsFor(settings);
  const variants = [
    ['skew','Skewed approach',{offsetMm:s.offsetMm+(s.offsetMm<0?-45:45)}],
    ['short','Shallow insertion',{depthM:s.depthM-.5}],
    ['forward','Forward load shift',{loadCenterM:s.loadCenterM+.4}],
    ['slick','Reduced traction',{friction:s.friction*.16}],
    ['stop','Obstructed stop',{stopGapM:s.stopGapM*.5}],
    ['tall','Raised load centre',{cgHeightM:s.cgHeightM+1.5}],
    ['tight','Tighter bend',{turnRadiusM:s.turnRadiusM*.5}],
    ['narrow','Restricted turn space',{aisleM:s.aisleM-1}],
  ];
  return variants.map(([id,title,changes])=>{
    const trial = {...s};
    for (const [key,value] of Object.entries(changes)) {
      const [lo,hi] = physicsBounds[key];
      trial[key] = Math.max(lo,Math.min(hi,value));
    }
    return {id,title,settings:trial,inputs:{...defaults,...inputs},...screenMove(inputs,profile,trial,runs,objects)};
  });
}
