// Persistent software control; physics and hardware execution live elsewhere.
// Formula parity: robotics/embodied/controllers.py. No model service or network.
export const ENCODER_VERSION = 'force-slip-proprio/v1';
export const CONTROLLER_VERSION = 'grip-feedback-lif/v1';
export const ABLATIONS = Object.freeze(['none', 'no-touch', 'no-proprioception', 'no-vision']);
export const CONTROL_DEFAULTS = Object.freeze({ maxGripN: 8 });
const POPULATION = 8, NEURAL_DT = .001;
const clip = (x, low, high) => Math.min(high, Math.max(low, x));
function number(x, low, high, name) {
  if (typeof x !== 'number' || !Number.isFinite(x) || x < low || x > high) throw Error(`${name} must be finite in [${low}, ${high}]`);
  return x;
}
function vector(x, length, low, high, name) {
  if (!Array.isArray(x) || x.length !== length) throw Error(`${name} needs ${length} numbers`);
  x.forEach(v => number(v, low, high, name));
}
export function controllerMetadata(kind, ablation = 'none') {
  if (!['feedback', 'snn', 'cl-sdk'].includes(kind) || !ABLATIONS.includes(ablation)) throw Error('Unsupported controller or ablation');
  return { kind, ablation, version: CONTROLLER_VERSION, encoder: ENCODER_VERSION,
    decoder: kind === 'snn' ? 'bounded-force-integrator/v1' : 'bounded-feedback/v1',
    learning: 'none; fixed coefficients with persistent control state', biological: false,
    sensoryAccess: ['normal-force', 'contact-slip', 'hinge-position', 'visible-object-velocity'], hiddenTaskParametersUsed: [] };
}
export function initialNeural(kind) {
  controllerMetadata(kind);
  return {kind, observedAtS: 0, features: {normalN: 0, slipMps: 0, bendRad: 0,
    forceAvailable: false, proprioceptionAvailable: false, visionAvailable: false},
    targetForceN: 1, spikes: [], counts: {increase: 0, decrease: 0}};
}
export function sensoryFeatures(obs, ablation = 'none') {
  if (!obs || typeof obs !== 'object' || !ABLATIONS.includes(ablation)) throw Error('Invalid sensory observation or ablation');
  number(obs.tS, 0, 10.000001, 'observation clock');
  vector(obs.normalForceN, 2, 0, 10000, 'normalForceN');
  vector(obs.slipMps, 2, -100, 100, 'slipMps');
  vector(obs.objectVelocityMps, 3, -100, 100, 'objectVelocityMps');
  if (!Array.isArray(obs.jointPositionRad) || !obs.jointPositionRad.length || obs.jointPositionRad.length > 64) throw Error('Invalid jointPositionRad');
  obs.jointPositionRad.forEach(v => number(v, -100, 100, 'jointPositionRad'));
  if (typeof obs.objectVisible !== 'boolean') throw Error('Invalid objectVisible');
  const touch = ablation !== 'no-touch', proprio = ablation !== 'no-proprioception';
  const vision = obs.objectVisible && ablation !== 'no-vision';
  return {normalN: touch ? (obs.normalForceN[0] + obs.normalForceN[1]) / 2 : 0,
    slipMps: Math.max(touch ? Math.max(...obs.slipMps.map(Math.abs)) : 0, vision ? Math.max(0, -obs.objectVelocityMps[2]) : 0),
    bendRad: proprio ? Math.max(...obs.jointPositionRad.map(Math.abs)) : 0,
    forceAvailable: touch, proprioceptionAvailable: proprio, visionAvailable: vision};
}
export function createController(kind, config = {}, {ablation = 'none'} = {}) {
  const description = controllerMetadata(kind, ablation);
  if (kind === 'cl-sdk') throw Error('CL SDK requires the explicit native adapter');
  const maxGrip = number(config.maxGripN ?? 8, .1, 12, 'maxGripN');
  let grip, target, integral, lastTime, voltage, refractory, contactSeen;
  function reset() {
    grip = Math.min(1, maxGrip); target = Math.min(1, maxGrip); integral = 0; lastTime = null;
    voltage = Array(POPULATION * 2).fill(0); refractory = Array(POPULATION * 2).fill(0);
    contactSeen = false;
  }
  reset();
  return {
    reset,
    metadata: () => ({...description, maxGripN: maxGrip, neurons: kind === 'snn' ? POPULATION * 2 : 0, neuralDtS: kind === 'snn' ? NEURAL_DT : null}),
    step(obs, dtS) {
      const dt = number(dtS, .005, .05, 'control interval'), steps = Math.round(dt / NEURAL_DT);
      if (Math.abs(steps * NEURAL_DT - dt) > 1e-9) throw Error('Control interval must contain whole 1 ms neural steps');
      const features = sensoryFeatures(obs, ablation), t = obs.tS;
      if (lastTime !== null && Math.abs(t - lastTime - dt) > 1e-7) throw Error('Controller observation clock is not contiguous');
      lastTime = t;
      if (features.slipMps > .004) target += Math.min(6, (features.slipMps - .004) * 80) * dt;
      else target -= .025 * dt;
      target = clip(target, Math.min(1, maxGrip), maxGrip);
      const error = target - (features.forceAvailable ? features.normalN : grip);
      contactSeen ||= features.forceAvailable && features.normalN >= .01;
      const strainRelief = Math.max(0, features.bendRad - .25) * 30;
      const spikes = []; let increase = 0, decrease = 0, delta;
      if (kind === 'feedback') {
        integral = clip(integral + error * dt, -1, 1);
        delta = (8 * error + 3 * integral - strainRelief) * dt;
      } else {
        const currents = [.8 + 2.8 * Math.max(error, 0), .8 + 2.8 * Math.max(-error, 0)];
        const decay = Math.exp(-NEURAL_DT / .020);
        for (let step = 0; step < steps; step++) for (let neuron = 0; neuron < 2 * POPULATION; neuron++) {
          if (refractory[neuron] > 0) { refractory[neuron]--; voltage[neuron] = 0; continue; }
          const group = Math.floor(neuron / POPULATION), member = neuron % POPULATION;
          voltage[neuron] = voltage[neuron] * decay + clip(currents[group], 0, 12) * (1 - decay);
          if (voltage[neuron] >= .9 + .2 * member / (POPULATION - 1)) {
            voltage[neuron] = 0; refractory[neuron] = 2;
            if (group === 0) increase++; else decrease++;
            spikes.push({channel: neuron, tMs: (t + (step + 1) * NEURAL_DT) * 1000, polarity: group === 0 ? 'increase' : 'decrease'});
          }
        }
        delta = .06 * (increase - decrease) / POPULATION - strainRelief * dt;
      }
      grip = clip(grip + clip(delta, -20 * dt, 20 * dt), 0, maxGrip);
      if (features.forceAvailable && !contactSeen) { grip = Math.min(grip, .15); integral = 0; }
      return {gripN: grip, neural: {kind, observedAtS: t, features, targetForceN: target, spikes, counts: {increase, decrease}}};
    },
  };
}
