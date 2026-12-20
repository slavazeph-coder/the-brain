/**
 * Offline transport screening. All lengths and times are metres and seconds
 * unless a field indicates otherwise. The supplied path determines headings
 * and timing. It is never rewritten or qualified as a machine trajectory.
 *
 * Technical basis
 * - Rectangular tank modes, NASA SP-106 §2.2, equation 2.13b
 *   https://ntrs.nasa.gov/api/citations/19670006555/downloads/19670006555.pdf
 * - Archard wear at unit pressure and velocity exponents
 *   https://ansyshelp.ansys.com/public/Views/Secured/corp/v271/en/ans_mat/contwearmat.html
 * - Rainflow counting and Palmgren–Miner accumulation
 *   https://doc.comsol.com/6.4/doc/com.comsol.help.fatigue/fatigue_ug_sme.4.25.html
 * - Basquin stress-life relation, using alternating amplitude throughout
 *   https://help.solidworks.com/2024/english/SolidWorks/cworks/r_Calculation_Basquin_Constants_S-N_curve.htm
 */
import { spatialEngineCanonical as canonical, spatialEngineHash as hash } from './spatial-engine.mjs';

const g = 9.80665, pi = Math.PI;
const schema = 'brainsnn.site-load.v1';
const check = (value, message) => { if (!value) throw Error(message); };
const round = x => Number(x.toPrecision(10));

// These are authored example inputs. No material card, product rating, robot
// capability, fluid property or test certificate is inferred from a scene.
export function sampleSiteLoad() {
  return {
    schema, speedMps: .6, accelerationMps2: .55, brakingMps2: .8,
    lengthM: .36, widthM: .26, heightM: .3, dryMassKg: 4, dryCgM: .15,
    fillFraction: .6, densityKgM3: 1000, dampingRatio: .06,
    friction: .42, wearCoefficient: .00002, hardnessMPa: 120,
    supportLengthM: .18, supportDiameterM: .018, youngsModulusGPa: 69, yieldMPa: 180,
    fatigueAmplitudeMPa: 45, fatigueReferenceCycles: 1000000, fatigueSlope: 5, trips: 1000,
  };
}

const ranges = {
  speedMps: [.01, 3], accelerationMps2: [.01, 10], brakingMps2: [.01, 10],
  lengthM: [.05, 2], widthM: [.05, 2], heightM: [.05, 2], dryMassKg: [.01, 2000], dryCgM: [0, 2],
  fillFraction: [0, .95], densityKgM3: [1, 10000], dampingRatio: [0, .99],
  friction: [0, 2], wearCoefficient: [0, 1], hardnessMPa: [.1, 50000],
  supportLengthM: [.01, 5], supportDiameterM: [.001, 1], youngsModulusGPa: [.001, 1000],
  yieldMPa: [.01, 5000], fatigueAmplitudeMPa: [.01, 5000], fatigueReferenceCycles: [1, 1e12],
  fatigueSlope: [1, 15], trips: [1, 1e7],
};
function validate(load) {
  check(load?.schema === schema && Object.keys(load).every(k => k === 'schema' || Object.hasOwn(ranges, k)),
    'Use a complete Site Load v1 payload with declared properties.');
  for (const [k, [lo, hi]] of Object.entries(ranges)) {
    check(Number.isFinite(load[k]) && load[k] >= lo && load[k] <= hi, 'Invalid or missing ' + k + '.');
  }
  check(load.dryCgM <= load.heightM, 'Dry centre of mass must be inside the vessel.');
  check(load.fillFraction === 0 || load.fillFraction * load.heightM >= .001, 'Supply a dry vessel or at least 1 mm of liquid.');
  check(Number.isInteger(load.trips) && Number.isInteger(load.fatigueReferenceCycles), 'Trips and reference cycles must be integers.');
}

function spansOf(report) {
  check(report?.schema === 'brainsnn.site-rehearsal.report.v1' && report.simulationOnly === true &&
    report.hardwareCommands === false && report.world?.mapReviewed === true && report.world.scaleReviewed === true &&
    ['observed','authored'].includes(report.world.provenance) && report.current?.status === 'planned' &&
    ['baseline', 'reroute', 'unchanged'].includes(report.decision), 'A planned Site Rehearsal on a reviewed floor is required.');
  const { reportSha256, ...body } = report;
  check(hash(body) === reportSha256, 'Site Rehearsal digest mismatch.');
  const { route, distance } = report.current;
  const { start, width, depth } = report.world;
  check(Array.isArray(route) && route.length >= 2 && route.length <= 6002 &&
    Number.isFinite(width) && Number.isFinite(depth) && Number.isFinite(distance) && distance > 0 &&
    route[0]?.x === start?.x && route[0]?.z === start?.z, 'Use a nonzero route from the World start.');
  const spans = [];
  let total = 0, prior;
  for (const point of route) {
    check(Number.isFinite(point?.x) && Number.isFinite(point?.z) && point.x >= 0 && point.x <= width &&
      point.z >= 0 && point.z <= depth, 'Route point outside the supplied World.');
    if (prior) {
      const dx = point.x - prior.x, dz = point.z - prior.z, length = Math.hypot(dx, dz);
      check(length > 1e-8, 'Remove duplicate route points.');
      const x = dx / length, z = dz / length, last = spans.at(-1);
      if (last && Math.hypot(last.x - x, last.z - z) <= 1e-9) last.length += length;
      else spans.push({ x, z, length });
      total += length;
    }
    prior = point;
  }
  check(Math.abs(total - distance) < 1e-6, 'Route length does not match the supplied rehearsal.');
  return spans;
}

/** Blend segment velocities at each corner. A constant acceleration phase
 * consumes v*dt/2 of each incident span. Bound dt by the sum of the two
 * speed caps divided by acceleration. The positive quadratic root below
 * guarantees both blends fit, even on short grid connectors. */
function motion(spans, { speedMps, accelerationMps2: a, brakingMps2: b }) {
  const turn = Math.min(a, b);
  const caps = spans.map(s => Math.min(speedMps, Math.sqrt(2 * s.length / (1/a + 1/b))));
  const speeds = spans.map(({length}, i) => {
    const A = 1/(i ? turn : a) + 1/(i < spans.length - 1 ? turn : b);
    const B = ((caps[i-1] ?? 0) + (caps[i+1] ?? 0)) / turn;
    return Math.min(speedMps, 4 * length / (B + Math.sqrt(B*B + 8*A*length)));
  });
  const ramps = spans.map(({x,z}, i) => {
    const dx = x*speeds[i] - (i ? spans[i-1].x*speeds[i-1] : 0);
    const dz = z*speeds[i] - (i ? spans[i-1].z*speeds[i-1] : 0);
    const dt = Math.hypot(dx,dz) / (i ? turn : a);
    return { dt, ax: dx/dt, az: dz/dt, turn: i > 0 };
  });
  const end = spans.at(-1);
  ramps.push({ dt: speeds.at(-1)/b, ax: -b*end.x, az: -b*end.z });
  const phases = [];
  for (let i = 0; i < spans.length; i++) {
    phases.push(ramps[i]);
    const dt = spans[i].length/speeds[i] - (ramps[i].dt + ramps[i+1].dt)/2;
    if (dt > 1e-10) phases.push({dt, ax:0, az:0});
  }
  phases.push(ramps.at(-1));
  return { phases, peakSpeedMps: Math.max(...speeds) };
}

/** One odd free-surface mode per axis. Project the static slope -a*x/g
 * onto sin(pi*x/L) on [-L/2,L/2]. Its edge elevation is -4aL/(pi²g).
 * Integrating x times this surface gives the horizontal liquid centroid.
 * Advance the damped oscillator analytically for a constant acceleration. */
function mode(length, depth, damping) {
  const k = pi / length, w2 = g*k*Math.tanh(k*depth);
  const decay = damping*Math.sqrt(w2), wd = Math.sqrt(w2 - decay*decay);
  const shift = depth ? 2*length/(pi*pi*depth) : 0;
  let eta=0, speed=0, target=0, c=1, s=0;
  return {
    frequency: Math.sqrt(w2)/(2*pi),
    prepare(a, dt) {
      target = depth ? -4*a*length/(pi*pi*g) : 0;
      const factor = Math.exp(-decay*dt);
      c = factor*Math.cos(wd*dt);
      s = wd ? factor*Math.sin(wd*dt)/wd : 0;
    },
    step() {
      const offset = eta - target;
      eta = target + offset*c + (speed + decay*offset)*s;
      speed = speed*c - (decay*speed + w2*offset)*s;
    },
    get rise() { return Math.abs(eta); },
    get displacement() { return shift*eta; },
    get acceleration() { return shift*(w2*(target-eta) - 2*decay*speed); },
  };
}

// Streaming turning points, three-point rainflow with half-cycle residue.
// The S-N reference is stress amplitude (half the full range) in MPa.
function fatigue(load) {
  const stack = [];
  let damage = 0, last = 0, sign = 0;
  const count = (range, cycles) => {
    damage += cycles * (range/(2*load.fatigueAmplitudeMPa)) ** load.fatigueSlope / load.fatigueReferenceCycles;
  };
  function reverse(value) {
    stack.push(value);
    while (stack.length >= 3) {
      const n = stack.length, range = Math.abs(stack[n-2] - stack[n-3]);
      if (Math.abs(stack[n-1] - stack[n-2]) < range) break;
      if (n === 3) {
        count(range, .5);
        stack.shift();
      } else {
        count(range, 1);
        stack.splice(n-3, 2);
      }
    }
  }
  function add(value) {
    if (value === last) return;
    const next = Math.sign(value - last);
    if (next !== sign) reverse(last);
    sign = next;
    last = value;
  }
  return { add, finish() {
    add(0);
    reverse(last);
    for (let i=1; i<stack.length; i++) count(Math.abs(stack[i]-stack[i-1]), .5);
    return damage * load.trips;
  }};
}

const assumptions = [
  'Inputs are declarations. The sample uses illustrative vessel, fluid, contact, material and motion values.',
  'Level floor, gravity 9.80665 m/s², fixed X/Z vessel axes and blended velocity changes. Smoothed corners are unverified for clearance.',
  'Open rectangular vessel, one linear damped mode per axis and small surface slopes. Density is constant. No CFD, waves breaking or impact.',
  'Centred payload and rigid deck. Contact demand assumes sticking. Slip distance is a separate Coulomb estimate with equal static and sliding friction.',
  'Single solid circular cantilever in linear elasticity. Archard wear uses estimated sliding distance. No changes to contact geometry.',
  'Eight support fibres, rainflow, amplitude-based Basquin curve and Miner damage. Independent trips start at rest. No mean stress correction.',
  'Heuristic range warnings use rise above 25% of the smaller depth or span and deflection above 10% of column length.',
  'After any threshold crossing the response is extrapolated. No field validation, structural certification, robot commands or manufacturer limits.',
];

export function simulateSiteLoad(report, load) {
  const input = JSON.parse(canonical(load));
  validate(input);
  const checked = JSON.parse(canonical(report));
  const spans = spansOf(checked);
  const { phases, peakSpeedMps } = motion(spans, input);
  const durationS = phases.reduce((sum, p) => sum + p.dt, 0);
  check(durationS <= 1800, 'Limit simulated transport to 30 minutes per trip.');
  const { lengthM: length, widthM: width, heightM: height, supportDiameterM: d, supportLengthM: L } = input;
  const depth = input.fillFraction * height;
  const liquidKg = input.densityKgM3 * length * width * depth;
  const massKg = input.dryMassKg + liquidKg, weight = massKg*g;
  const cg = (input.dryMassKg * input.dryCgM + liquidKg*depth/2) / massKg;
  const x = mode(length, depth, input.dampingRatio), z = mode(width, depth, input.dampingRatio);
  const I = pi*d**4/64, EI = input.youngsModulusGPa*1e9*I, bend = d/(2*I*1e6);
  const compression = weight/(pi*d*d/4*1e6);
  const fibres = Array.from({length:8}, (_,i) => ({ x: Math.cos(i*pi/4), z: Math.sin(i*pi/4), meter: fatigue(input) }));
  const maxStep = 1 / Math.max(50, 64*x.frequency, 64*z.frequency);
  const restS = depth ? Math.min(10, 2/Math.min(x.frequency,z.frequency)) : 1;
  phases.push({dt:restS, ax:0, az:0});
  const samples = phases.reduce((total, phase) => total + Math.ceil(phase.dt/maxStep) + 1, 0);
  check(samples <= 250000, 'Load simulation exceeds 250,000 samples.');
  let peakAccelerationMps2=0, peakTurnAccelerationMps2=0, peakSloshM=0, peakStressMPa=0;
  let peakDeflectionMm=0, slipMarginN=Infinity, tipMarginM=Infinity, slideDistanceM=0, vx=0, vz=0;
  const capacity = input.friction*weight;
  // Each independent trip includes static loading and unloading of the column.
  for (const f of fibres) f.meter.add(compression);
  for (const phase of phases) {
    const { ax, az } = phase, accel = Math.hypot(ax,az);
    peakAccelerationMps2 = Math.max(peakAccelerationMps2, accel);
    if (phase.turn) peakTurnAccelerationMps2 = Math.max(peakTurnAccelerationMps2, accel);
    const count = Math.ceil(phase.dt/maxStep), dt = phase.dt/count;
    x.prepare(ax,dt);
    z.prepare(az,dt);
    let lastFx, lastFz;
    for(let i=0; i<=count; i++) {
      if (i) { x.step(); z.step(); }
      peakSloshM = Math.max(peakSloshM, x.rise + z.rise);
      const fx = massKg*ax + liquidKg*x.acceleration, fz = massKg*az + liquidKg*z.acceleration;
      slipMarginN = Math.min(slipMarginN, capacity - Math.hypot(fx,fz));
      // Projection onto the Coulomb friction disk, independent from the
      // no-slip slosh response. Include post-braking motion during rest.
      if (i) {
        const prior = Math.hypot(vx,vz);
        vx -= (lastFx + fx)*dt/(2*massKg);
        vz -= (lastFz + fz)*dt/(2*massKg);
        const speed = Math.hypot(vx,vz);
        const scale = speed ? Math.max(0, 1 - input.friction*g*dt/speed) : 0;
        vx *= scale;
        vz *= scale;
        slideDistanceM += dt*(prior + speed*scale)/2;
      }
      lastFx = fx;
      lastFz = fz;
      // Offset of the vertical reaction from the vessel centre. The first
      // moment uses the equilibrium fluid centroid height and drops pitch.
      const mx = g*liquidKg*x.displacement - massKg*cg*ax - liquidKg*depth*x.acceleration/2;
      const mz = g*liquidKg*z.displacement - massKg*cg*az - liquidKg*depth*z.acceleration/2;
      tipMarginM = Math.min(tipMarginM, length/2-Math.abs(mx)/weight, width/2-Math.abs(mz)/weight);
      // Axial compression and biaxial bending under a tip force plus moment.
      const sx = bend*(mx - fx*L), sz = bend*(mz - fz*L);
      peakStressMPa = Math.max(peakStressMPa, compression + Math.hypot(sx,sz));
      peakDeflectionMm = Math.max(peakDeflectionMm, 1000*L*L/EI*Math.hypot(mx/2-fx*L/3, mz/2-fz*L/3));
      for (const f of fibres) f.meter.add(compression + sx*f.x + sz*f.z);
    }
  }
  for (const f of fibres) f.meter.add(compression);
  const fatigueDamage = Math.max(...fibres.map(f => f.meter.finish()));
  const wearMm3 = 1000 * input.wearCoefficient * weight * slideDistanceM * input.trips / input.hardnessMPa;
  const spillMarginM = height-depth-peakSloshM;
  const flags = [];
  if (depth && peakSloshM > .25*Math.min(depth, length, width)) flags.push('linear-slosh-limit');
  if (depth && peakSloshM >= depth) flags.push('bottom-exposure');
  if (spillMarginM <= 0) flags.push('spill');
  if (slipMarginN <= 0) flags.push('slip');
  if (tipMarginM <= 0) flags.push('tip');
  if (Math.hypot(vx,vz) > .001) flags.push('residual-sliding');
  if (peakDeflectionMm > 100*L) flags.push('large-deflection');
  if (peakStressMPa >= input.yieldMPa) flags.push('yield');
  if (fatigueDamage >= 1) flags.push('fatigue');
  return {
    schema:'brainsnn.site-load.report.v1', reportSha256:checked.reportSha256, loadSha256:hash(input),
    durationS:round(durationS), postStopWindowS:round(restS), turns:spans.length-1, samples,
    massKg:round(massKg), liquidKg:round(liquidKg), peakSpeedMps:round(peakSpeedMps),
    peakAccelerationMps2:round(peakAccelerationMps2), peakTurnAccelerationMps2:round(peakTurnAccelerationMps2),
    frequenciesHz:[round(x.frequency),round(z.frequency)], peakSloshM:round(peakSloshM),
    spillMarginM:round(spillMarginM), slipMarginN:round(slipMarginN), tipMarginM:round(tipMarginM),
    peakStressMPa:round(peakStressMPa), peakDeflectionMm:round(peakDeflectionMm),
    slideDistanceM:round(slideDistanceM), wearMm3:round(wearMm3), fatigueDamage:round(fatigueDamage),
    trips:input.trips, flags, assumptions:[...assumptions], physicalValidated:false, simulationOnly:true,
    hardwareCommands:false, paidModelCalls:0,
  };
}
