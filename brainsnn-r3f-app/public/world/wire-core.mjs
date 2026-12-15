// Wire a robot brain: the core. No DOM, so the page, the Node tests and the exported robot controllers share it.
//
// The player draws wires between a two-wheel robot's senses and its wheels. Those wires ARE the controller: a
// small network of leaky integrate-and-fire neurons, stepped at 1 ms, read out at 50 Hz as two wheel speeds.
// The same arithmetic is written out as Python, Arduino C++ and a ROS 2 node by wire-export.mjs. To keep every
// language bit-for-bit identical, the neuron update uses only + - * / and comparisons on literal constants
// (no exp or log at run time); the decay factors below are exp(-dt/tau) written out once.
//
// Rooms are top-down, in metres, x to the right and y DOWN (canvas order). Heading 0 faces +x; a positive turn
// is clockwise on screen, which is a turn to the robot's right.

export const BRAIN = Object.freeze({
  substeps: 20,                    // 1 ms neuron steps per 20 ms control step (50 Hz)
  leak: 0.05,                      // dt / tau_membrane = 1 ms / 20 ms
  synDecay: 0.9048374180359595,    // exp(-1 ms / 10 ms): synaptic current
  traceDecay: 0.9900498337491681,  // exp(-1 ms / 100 ms): motor rate estimate
  traceKick: 10,                   // 1 / 0.1 s, so the trace reads in spikes per second
  refractorySteps: 2,              // 2 ms
  floor: -1,                       // lowest membrane value (threshold is 1, reset is 0)
  inputBias: 0.9,                  // input current = bias + gain * sense: silent at 0, about 100 Hz at 1
  inputGain: 2.1,
  kick: 1.5,                       // synaptic current per spike per strength step
  fullSpeedHz: 150,                // a wheel neuron firing this fast drives its wheel at full speed
});

export const BODY = Object.freeze({
  radius: 0.11,       // m: a small two-wheel kit
  wheelBase: 0.18,    // m
  maxSpeed: 0.35,     // m/s per wheel at full command
  nearRange: 0.7,     // m from the robot's edge: a distance sense reads 0 beyond this, 1 when touching
  nearAngles: { nearL: -40, nearF: 0, nearR: 40 },  // degrees from the nose, negative = robot's left
  eyeAngles: { lightL: -30, lightR: 30 },
  control: 0.02,      // s per control step
});

// Inputs first, then helpers, then wheels: the order is the network's neuron order in every exported language.
export const NEURONS = Object.freeze([
  { id: 'go', kind: 'input', name: 'Always on', short: 'Go', says: 'Always firing. Use it to make the wheels turn.' },
  { id: 'lightL', kind: 'input', name: 'Left light eye', short: 'Light L', says: 'Fires faster when the charger light is to the left.' },
  { id: 'lightR', kind: 'input', name: 'Right light eye', short: 'Light R', says: 'Fires faster when the charger light is to the right.' },
  { id: 'nearL', kind: 'input', name: 'Left wall sense', short: 'Wall L', says: 'Fires faster as a wall comes close on the left.' },
  { id: 'nearF', kind: 'input', name: 'Front wall sense', short: 'Wall F', says: 'Fires faster as a wall comes close in front.' },
  { id: 'nearR', kind: 'input', name: 'Right wall sense', short: 'Wall R', says: 'Fires faster as a wall comes close on the right.' },
  { id: 'h1', kind: 'hidden', name: 'Helper neuron 1', short: 'Helper 1', says: 'Fires only when its wires push it. Use it to mix signals.' },
  { id: 'h2', kind: 'hidden', name: 'Helper neuron 2', short: 'Helper 2', says: 'Fires only when its wires push it. Use it to mix signals.' },
  { id: 'wheelL', kind: 'motor', name: 'Left wheel', short: 'Wheel L', says: 'The faster it fires, the faster the left wheel turns.' },
  { id: 'wheelR', kind: 'motor', name: 'Right wheel', short: 'Wheel R', says: 'The faster it fires, the faster the right wheel turns.' },
]);
export const INPUTS = NEURONS.filter(n => n.kind === 'input').map(n => n.id);
export const INDEX = Object.freeze(Object.fromEntries(NEURONS.map((n, i) => [n.id, i])));
export const MAX_WIRES = 14;
const L = INDEX.wheelL, R = INDEX.wheelR;

// ---------- wires ----------

export function canWire(from, to) {
  const a = NEURONS[INDEX[from]], b = NEURONS[INDEX[to]];
  return Boolean(a && b) && from !== to && a.kind !== 'motor' && b.kind !== 'input';
}

/** Keep only legal, de-duplicated wires with weights -3..3 (0 removed), in a stable order. */
export function cleanWires(wires, allowed = null) {
  const seen = new Set(), out = [];
  for (const w of wires || []) {
    const weight = Math.max(-3, Math.min(3, Math.round(Number(w?.weight) || 0)));
    const key = `${w?.from}>${w?.to}`;
    if (!weight || seen.has(key) || !canWire(w.from, w.to)) continue;
    if (allowed && (!allowed.includes(w.from) || !allowed.includes(w.to))) continue;
    seen.add(key); out.push({ from: w.from, to: w.to, weight });
    if (out.length >= MAX_WIRES) break;
  }
  return out;
}

// Share code: "go~wheelL+2.lightL~wheelR+2". Readable, URL-safe, and the same as a level's answer key.
export function encodeWires(wires) {
  return cleanWires(wires).map(w => `${w.from}~${w.to}${w.weight > 0 ? '+' : '-'}${Math.abs(w.weight)}`).join('.');
}
export function decodeWires(code) {
  const out = [];
  for (const part of String(code || '').split('.')) {
    const m = part.match(/^([a-zA-Z0-9]+)~([a-zA-Z0-9]+)([+-])([123])$/);
    if (m) out.push({ from: m[1], to: m[2], weight: (m[3] === '-' ? -1 : 1) * Number(m[4]) });
  }
  return cleanWires(out);
}

// ---------- the spiking brain ----------

export function createBrain(wires) {
  const n = NEURONS.length, clean = cleanWires(wires);
  return {
    wires: clean,
    syn: clean.map(w => [INDEX[w.from], INDEX[w.to], w.weight]),
    v: new Float64Array(n), s: new Float64Array(n), input: new Float64Array(n),
    ref: new Int32Array(n), spiked: new Uint8Array(n), count: new Uint16Array(n),
    traceL: 0, traceR: 0,
  };
}

/** One 20 ms control step. senses: values 0..1 keyed by input id (go is forced to 1). Returns wheel commands 0..1. */
export function stepBrain(b, senses) {
  const k = BRAIN, n = NEURONS.length, { v, s, input, ref, spiked, count, syn } = b;
  for (let i = 0; i < n; i += 1) input[i] = 0;
  for (let i = 0; i < INPUTS.length; i += 1) {
    let x = i === 0 ? 1 : Number(senses?.[INPUTS[i]]) || 0;
    if (x < 0) x = 0; else if (x > 1) x = 1;
    input[i] = k.inputBias + k.inputGain * x;
  }
  count.fill(0);
  for (let t = 0; t < k.substeps; t += 1) {
    for (let i = 0; i < n; i += 1) {
      if (ref[i] > 0) { ref[i] -= 1; v[i] = 0; spiked[i] = 0; continue; }
      v[i] = v[i] + k.leak * ((input[i] + s[i]) - v[i]);
      if (v[i] < k.floor) v[i] = k.floor;
      if (v[i] >= 1) { v[i] = 0; ref[i] = k.refractorySteps; spiked[i] = 1; count[i] += 1; } else spiked[i] = 0;
    }
    for (let i = 0; i < n; i += 1) s[i] = s[i] * k.synDecay;
    for (let j = 0; j < syn.length; j += 1) { const e = syn[j]; if (spiked[e[0]]) s[e[1]] = s[e[1]] + k.kick * e[2]; }
    b.traceL = b.traceL * k.traceDecay; if (spiked[L]) b.traceL = b.traceL + k.traceKick;
    b.traceR = b.traceR * k.traceDecay; if (spiked[R]) b.traceR = b.traceR + k.traceKick;
  }
  return { left: Math.min(1, b.traceL / k.fullSpeedHz), right: Math.min(1, b.traceR / k.fullSpeedHz) };
}

// ---------- rooms ----------

const deg = Math.PI / 180;
const clamp01 = x => (x < 0 ? 0 : x > 1 ? 1 : x);

/** Walls around the room plus its boxes, all as axis-aligned rectangles {x0,y0,x1,y1}. */
export function solids(room) {
  const t = 0.2, { w, h } = room;
  return [
    { x0: -t, y0: -t, x1: w + t, y1: 0, wall: true }, { x0: -t, y0: h, x1: w + t, y1: h + t, wall: true },
    { x0: -t, y0: 0, x1: 0, y1: h, wall: true }, { x0: w, y0: 0, x1: w + t, y1: h, wall: true },
    ...(room.boxes || []).map(b => ({ ...b })),
  ];
}

/** Distance from (x,y) along unit (dx,dy) to the first rectangle, or Infinity. Slab method. */
export function rayCast(rects, x, y, dx, dy) {
  let best = Infinity;
  for (const r of rects) {
    let t0 = -Infinity, t1 = Infinity;
    if (Math.abs(dx) < 1e-12) { if (x < r.x0 || x > r.x1) continue; }
    else { let a = (r.x0 - x) / dx, b = (r.x1 - x) / dx; if (a > b) [a, b] = [b, a]; t0 = Math.max(t0, a); t1 = Math.min(t1, b); }
    if (Math.abs(dy) < 1e-12) { if (y < r.y0 || y > r.y1) continue; }
    else { let a = (r.y0 - y) / dy, b = (r.y1 - y) / dy; if (a > b) [a, b] = [b, a]; t0 = Math.max(t0, a); t1 = Math.min(t1, b); }
    if (t1 >= Math.max(t0, 0) && t0 < best) best = Math.max(t0, 0);
  }
  return best;
}

/** Wall sense 0..1 from a measured distance in metres from the robot's edge. Exported controllers use the same rule. */
export function nearness(distance) {
  return clamp01((BODY.nearRange - distance) / BODY.nearRange);
}

/** Light eye 0..1 for a lamp at `bearing` radians from the nose (positive = right) and `distance` metres. */
export function lightEye(bearing, distance, eyeDeg) {
  const c = (1 + Math.cos(bearing - eyeDeg * deg)) / 2;
  const fall = 0.25 + 0.75 / (1 + (distance / 1.5) * (distance / 1.5));
  return clamp01(c * c * fall);
}

/** What the robot senses at a pose. The lamp hangs high, so boxes do not shade it. */
export function sense(room, rects, pose) {
  const out = { go: 1 }, rays = {};
  for (const [id, a] of Object.entries(BODY.nearAngles)) {
    const th = pose.th + a * deg, dx = Math.cos(th), dy = Math.sin(th);
    const hit = rayCast(rects, pose.x, pose.y, dx, dy);
    const edge = Math.max(0, hit - BODY.radius);
    out[id] = nearness(edge); rays[id] = Math.min(hit, BODY.radius + BODY.nearRange);
  }
  const dx = room.lamp.x - pose.x, dy = room.lamp.y - pose.y, d = Math.hypot(dx, dy);
  const bearing = Math.atan2(dy, dx) - pose.th;
  for (const [id, a] of Object.entries(BODY.eyeAngles)) out[id] = lightEye(bearing, d, a);
  return { senses: out, rays };
}

function push(rects, pose) {
  let touching = false;
  for (const r of rects) {
    const cx = Math.max(r.x0, Math.min(pose.x, r.x1)), cy = Math.max(r.y0, Math.min(pose.y, r.y1));
    let dx = pose.x - cx, dy = pose.y - cy, d = Math.hypot(dx, dy);
    if (d >= BODY.radius) continue;
    touching = true;
    if (d < 1e-9) {  // centre inside the box: leave by the shortest side
      const opts = [[pose.x - r.x0, -1, 0], [r.x1 - pose.x, 1, 0], [pose.y - r.y0, 0, -1], [r.y1 - pose.y, 0, 1]].sort((a, b) => a[0] - b[0]);
      const [depth, nx, ny] = opts[0];
      pose.x += nx * (depth + BODY.radius); pose.y += ny * (depth + BODY.radius);
    } else {
      const k = (BODY.radius - d) / d; pose.x += dx * k; pose.y += dy * k;
    }
  }
  return touching;
}

// ---------- levels ----------

const ALL_INPUTS = ['go', 'lightL', 'lightR', 'nearL', 'nearF', 'nearR'];
const WHEELS = ['wheelL', 'wheelR'];
const HELPERS = ['h1', 'h2'];

// Each level ships the answer the tests check; the page never shows it unless asked for a hint.
export const LEVELS = Object.freeze([
  {
    id: 'wake', title: 'Wake it up',
    say: 'This robot has a brain with no wires. Tap Always on, then tap a wheel. Wire both wheels and press Go.',
    goal: 'Reach the glowing charger.',
    hint: 'Wire Always on to the left wheel and to the right wheel. Same strength on both, or it will curve.',
    room: { w: 4, h: 2, boxes: [], start: { x: 0.5, y: 1, th: 0 }, lamp: { x: 3.4, y: 1 } },
    allowed: ['go', ...WHEELS], par: 2, limit: 30,
    answer: 'go~wheelL+2.go~wheelR+2',
  },
  {
    id: 'light', title: 'Find the light',
    say: 'The charger glows. Each eye fires faster when the light is on its side. Wire the eyes to the wheels.',
    goal: 'Turn toward the light and reach it.',
    hint: 'Cross the wires: left eye to the right wheel, right eye to the left wheel. The far wheel speeds up, so the robot turns to the light.',
    room: { w: 4, h: 3, boxes: [], start: { x: 0.6, y: 2.4, th: 0 }, lamp: { x: 3.3, y: 0.7 } },
    allowed: ['go', 'lightL', 'lightR', ...WHEELS], par: 2, limit: 35,
    answer: 'lightL~wheelR+2.lightR~wheelL+2',
  },
  {
    id: 'hall', title: 'Do not touch the walls',
    say: 'Now it can feel walls. A wall sense fires faster as a wall comes close. Take the robot round the corner.',
    goal: 'Reach the charger with no bumps.',
    hint: 'Keep Always on to both wheels. Then wire the left wall sense to the left wheel and the right wall sense to the right wheel. A wall on one side speeds up that wheel and turns the robot away.',
    room: {
      w: 4.4, h: 3.2, start: { x: 0.45, y: 2.75, th: 0 }, lamp: { x: 3.95, y: 0.5 },
      boxes: [{ x0: 0, y0: 0, x1: 3.5, y1: 2.3 }],
    },
    allowed: ['go', 'nearL', 'nearF', 'nearR', ...WHEELS], par: 4, limit: 45,
    answer: 'go~wheelL+2.go~wheelR+2.nearL~wheelL+2.nearR~wheelR+2',
  },
  {
    id: 'boxes', title: 'Light behind a box',
    say: 'The light is behind a big box. Eyes pull the robot in. Wall senses keep it off the box. You need both.',
    goal: 'Get round the box to the charger.',
    hint: 'Use the crossed light wires from level 2 and the wall wires from level 3. Always on pushes it into the box, so try it without. If it still hits the box, wire the front wall sense to the left wheel so it turns right.',
    room: {
      w: 4.4, h: 3.2, start: { x: 0.5, y: 1.6, th: 0 }, lamp: { x: 3.9, y: 1.55 },
      boxes: [{ x0: 1.9, y0: 1.05, x1: 2.5, y1: 2.0 }, { x0: 1.2, y0: 0, x1: 1.5, y1: 0.55 }, { x0: 3.0, y0: 2.6, x1: 3.5, y1: 3.2 }],
    },
    allowed: [...ALL_INPUTS, ...WHEELS], par: 5, limit: 45,
    answer: 'lightL~wheelR+2.lightR~wheelL+2.nearL~wheelL+2.nearR~wheelR+2.nearF~wheelL+2',
  },
  {
    id: 'surprise', title: 'Surprise box',
    say: 'Someone drops a box in front of the robot while it drives. A good brain needs no map. It just feels and turns.',
    goal: 'Reach the charger even when a box lands in the way.',
    hint: 'Make the wall wires stronger than the light wires, so a box near the nose wins. A Hold back wire from the front wall sense to the right wheel also turns it away fast.',
    room: {
      w: 4.4, h: 3.2, start: { x: 0.5, y: 1.6, th: 0 }, lamp: { x: 3.9, y: 1.6 },
      boxes: [{ x0: 1.4, y0: 0, x1: 1.7, y1: 0.7 }, { x0: 2.6, y0: 2.5, x1: 2.9, y1: 3.2 }],
      surprise: { afterX: 1.6, ahead: 0.6, size: 0.4 },
    },
    allowed: [...ALL_INPUTS, ...HELPERS, ...WHEELS], par: 5, limit: 45,
    answer: 'lightL~wheelR+2.lightR~wheelL+2.nearL~wheelL+3.nearR~wheelR+3.nearF~wheelR-2',
  },
  {
    id: 'door', title: 'The doorway',
    say: 'The charger is in the next room. The door is off to one side. Wall senses must steer the robot through.',
    goal: 'Go through the door and reach the charger.',
    hint: 'The light pulls the robot at the wall. The wall senses push it off. Together they slide it along the wall to the door. Use strong wires on both.',
    room: {
      w: 4.4, h: 3.2, start: { x: 0.5, y: 2.0, th: 0 }, lamp: { x: 3.8, y: 1.6 },
      boxes: [{ x0: 2.1, y0: 0, x1: 2.3, y1: 0.9 }, { x0: 2.1, y0: 1.6, x1: 2.3, y1: 3.2 }],
    },
    allowed: [...ALL_INPUTS, ...HELPERS, ...WHEELS], par: 5, limit: 50,
    answer: 'lightL~wheelR+3.lightR~wheelL+3.nearL~wheelL+3.nearR~wheelR+3',
  },
]);
export const levelById = id => LEVELS.find(l => l.id === id) || LEVELS[0];
export const PAD_RADIUS = 0.25;

// ---------- episodes ----------

export function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
function gauss(rng) { const u = Math.max(rng(), 1e-12), v = rng(); return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v); }

/**
 * A run of one brain in one room. Options model a real kit: `noise` adds seeded jitter to every sense,
 * `mismatch` slows the left (negative) or right (positive) wheel by that fraction.
 */
export function createEpisode(room, wires, { limit = 45, noise = 0, mismatch = 0, seed = 1, record = true } = {}) {
  const ep = {
    room: { ...room, boxes: [...(room.boxes || [])] }, brain: createBrain(wires),
    pose: { ...room.start }, t: 0, bumps: 0, touching: false, distance: 0, outcome: null,
    limit, noise, mismatch, rng: mulberry32(seed), dropped: null, path: [], frames: [],
    record, last: null, anchor: { x: room.start.x, y: room.start.y, t: 0 },
  };
  ep.rects = solids(ep.room);
  return ep;
}

export function stepEpisode(ep) {
  if (ep.outcome) return ep;
  const { room, pose } = ep, B = BODY;
  const s = room.surprise;
  if (s && !ep.dropped && pose.x >= s.afterX) {
    const cx = pose.x + Math.cos(pose.th) * s.ahead, cy = pose.y + Math.sin(pose.th) * s.ahead, half = s.size / 2;
    const box = { x0: Math.max(0.05, cx - half), y0: Math.max(0.05, cy - half), x1: Math.min(room.w - 0.05, cx + half), y1: Math.min(room.h - 0.05, cy + half), dropped: true };
    const clearOfRobot = pose.x + B.radius < box.x0 || pose.x - B.radius > box.x1 || pose.y + B.radius < box.y0 || pose.y - B.radius > box.y1;
    const clearOfPad = Math.hypot(Math.max(box.x0 - room.lamp.x, 0, room.lamp.x - box.x1), Math.max(box.y0 - room.lamp.y, 0, room.lamp.y - box.y1)) > PAD_RADIUS + B.radius * 2;
    ep.dropped = clearOfRobot && clearOfPad ? box : { skipped: true };
    if (!ep.dropped.skipped) { ep.room.boxes.push(box); ep.rects = solids(ep.room); }
  }
  const { senses, rays } = sense(room, ep.rects, pose);
  if (ep.noise) for (const id of INPUTS) if (id !== 'go') senses[id] = clamp01(senses[id] + gauss(ep.rng) * ep.noise);
  const cmd = stepBrain(ep.brain, senses);
  const vl = cmd.left * B.maxSpeed * (ep.mismatch < 0 ? 1 + ep.mismatch : 1);
  const vr = cmd.right * B.maxSpeed * (ep.mismatch > 0 ? 1 - ep.mismatch : 1);
  const v = (vl + vr) / 2, w = (vl - vr) / B.wheelBase, half = B.control / 2;
  let touching = false;
  for (let i = 0; i < 2; i += 1) {
    const x0 = pose.x, y0 = pose.y;
    pose.x += Math.cos(pose.th) * v * half; pose.y += Math.sin(pose.th) * v * half; pose.th += w * half;
    touching = push(ep.rects, pose) || touching;
    ep.distance += Math.hypot(pose.x - x0, pose.y - y0);
  }
  if (touching && !ep.touching) ep.bumps += 1;
  ep.touching = touching;
  ep.t = Math.round((ep.t + B.control) * 1000) / 1000;
  ep.last = { senses, rays, cmd: { left: cmd.left, right: cmd.right }, spikes: Array.from(ep.brain.count) };
  if (ep.record) ep.frames.push({ t: ep.t, x: pose.x, y: pose.y, th: pose.th, left: cmd.left, right: cmd.right, spikes: ep.last.spikes, touching });
  if (Math.hypot(pose.x - room.lamp.x, pose.y - room.lamp.y) <= PAD_RADIUS) ep.outcome = 'reached';
  else if (ep.t >= ep.limit) ep.outcome = 'timeout';
  else if (ep.t - ep.anchor.t >= 4) {
    // No real progress in four seconds: pinned against a wall or not moving at all.
    if (Math.hypot(pose.x - ep.anchor.x, pose.y - ep.anchor.y) < 0.06) ep.outcome = ep.distance < 0.02 ? 'still' : 'stuck';
    else ep.anchor = { x: pose.x, y: pose.y, t: ep.t };
  }
  return ep;
}

export function runEpisode(room, wires, options = {}) {
  const ep = createEpisode(room, wires, options);
  while (!ep.outcome) stepEpisode(ep);
  return ep;
}

export function summary(ep, level = null) {
  const reached = ep.outcome === 'reached', wires = ep.brain.wires.length;
  const stars = !level ? null : [reached, reached && ep.bumps === 0, reached && wires <= level.par];
  return {
    outcome: ep.outcome, reached, time_s: ep.t, bumps: ep.bumps, wires, distance_m: Math.round(ep.distance * 100) / 100,
    surprise: ep.dropped ? (ep.dropped.skipped ? 'skipped' : 'dropped') : 'none',
    stars, starCount: stars ? stars.filter(Boolean).length : null,
  };
}

export function playLevel(level, wires) {
  const room = level.room, clean = cleanWires(wires, level.allowed);
  return summary(runEpisode(room, clean, { limit: level.limit, record: false }), level);
}

// ---------- new rooms: does the brain work somewhere it has never seen, on a less perfect robot? ----------

function free(room, x, y, margin) {
  if (x < margin || y < margin || x > room.w - margin || y > room.h - margin) return false;
  return room.boxes.every(b => x < b.x0 - margin || x > b.x1 + margin || y < b.y0 - margin || y > b.y1 + margin);
}

/** Grid search: can a robot-sized disc get from the start to the charger at all? */
export function reachable(room, cell = 0.05) {
  const margin = BODY.radius + 0.02, nx = Math.ceil(room.w / cell), ny = Math.ceil(room.h / cell);
  const key = (i, j) => j * nx + i, seen = new Uint8Array(nx * ny);
  const si = Math.floor(room.start.x / cell), sj = Math.floor(room.start.y / cell);
  const gi = Math.floor(room.lamp.x / cell), gj = Math.floor(room.lamp.y / cell);
  const q = [[si, sj]]; seen[key(si, sj)] = 1;
  while (q.length) {
    const [i, j] = q.shift();
    if (Math.abs(i - gi) <= 1 && Math.abs(j - gj) <= 1) return true;
    for (const [di, dj] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const a = i + di, b = j + dj;
      if (a < 0 || b < 0 || a >= nx || b >= ny || seen[key(a, b)]) continue;
      seen[key(a, b)] = 1;
      if (free(room, (a + 0.5) * cell, (b + 0.5) * cell, margin)) q.push([a, b]);
    }
  }
  return false;
}

export function newRoom(seed) {
  const rng = mulberry32(seed * 7919 + 17);
  for (let attempt = 0; attempt < 200; attempt += 1) {
    const w = 4.4, h = 3.2;
    const start = { x: 0.45 + rng() * 0.5, y: 0.5 + rng() * (h - 1), th: 0 };
    const lamp = { x: w - 0.45 - rng() * 0.6, y: 0.45 + rng() * (h - 0.9) };
    start.th = Math.atan2(lamp.y - start.y, lamp.x - start.x) + (rng() - 0.5) * 2 * 60 * deg;
    const boxes = [], count = 2 + Math.floor(rng() * 3);
    for (let i = 0; i < count * 6 && boxes.length < count; i += 1) {
      const bw = 0.25 + rng() * 0.6, bh = 0.25 + rng() * 0.6;
      const x0 = 1.1 + rng() * (w - 2.4), y0 = rng() * (h - bh);
      const box = { x0: round3(x0), y0: round3(y0), x1: round3(x0 + bw), y1: round3(y0 + bh) };
      const room = { w, h, boxes: [...boxes, box] };
      if (!free(room, start.x, start.y, BODY.radius + 0.3) || !free(room, lamp.x, lamp.y, PAD_RADIUS + 0.2)) continue;
      boxes.push(box);
    }
    const room = { w, h, start, lamp, boxes, seed };
    if (seed % 5 === 2 || seed % 5 === 4) room.surprise = { afterX: start.x + 0.9, ahead: 0.6, size: 0.35 };
    if (reachable(room)) return room;
  }
  throw Error(`no reachable room for seed ${seed}`);
}
const round3 = x => Math.round(x * 1000) / 1000;

export const NEW_ROOM_SEEDS = Object.freeze([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
export const READY_AT = 8;   // rooms reached out of ten
export const READY_BUMPS = 3; // bumps allowed across all ten: a real robot that scrapes walls is not ready

// One brain the tests hold to clearing the last three levels and the new rooms. The page offers it only as a spoiler.
export const CHAMPION = 'go~wheelL+1.go~wheelR+1.lightL~wheelR+1.lightR~wheelL+1.nearL~wheelR-1.nearR~wheelL-1.nearF~wheelL+3';

/** The robot-ready check: ten unseen rooms, sense jitter, one wheel weaker than the other. */
export function newRoomTrial(seed) {
  const room = newRoom(seed), rng = mulberry32(seed * 31 + 5);
  const mismatch = Math.round((rng() < 0.5 ? -1 : 1) * (0.04 + rng() * 0.11) * 100) / 100;
  return { seed, room, options: { limit: 50, noise: 0.04, mismatch, seed } };
}

export function newRoomsTest(wires, seeds = NEW_ROOM_SEEDS, { paths = false } = {}) {
  const rooms = seeds.map(seed => {
    const { room, options } = newRoomTrial(seed);
    const ep = runEpisode(room, wires, { ...options, record: paths });
    const out = { seed, room: ep.room, mismatch: options.mismatch, ...summary(ep) };
    if (paths) out.path = ep.frames.filter((_, i) => i % 5 === 0).map(f => [f.x, f.y]);
    return out;
  });
  const passed = rooms.filter(r => r.reached).length;
  const bumps = rooms.reduce((n, r) => n + r.bumps, 0);
  return { passed, of: rooms.length, ready: passed >= READY_AT && bumps <= READY_BUMPS, bumps, rooms };
}

/** A fixed, brain-independent sense sequence. Exported controllers replay it to prove they match the browser. */
export function selftestInputs(steps = 150) {
  const out = [];
  for (let i = 0; i < steps; i += 1) {
    const t = i * BODY.control;
    out.push([
      1,
      round3(0.5 + 0.45 * Math.sin(t * 2.1)), round3(0.5 + 0.45 * Math.cos(t * 1.7)),
      round3(Math.max(0, Math.sin(t * 1.3))), round3(Math.max(0, Math.sin(t * 0.9 + 1))), round3(Math.max(0, Math.cos(t * 1.1))),
    ]);
  }
  return out;
}
export function selftestOutputs(wires, inputs = selftestInputs()) {
  const b = createBrain(wires);
  return inputs.map(row => {
    const cmd = stepBrain(b, Object.fromEntries(INPUTS.map((id, i) => [id, row[i]])));
    return [cmd.left, cmd.right];
  });
}
