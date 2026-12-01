/**
 * "Can the robot get through?": BrainSNN's one game (docs/robot-game.md). Pick a room, change one thing, send the
 * robot, earn up to three stars. Each level teaches one real product feature, and every star is a number the
 * planner computed in this browser (core.mjs routeWorld): whether the robot reached the goal, how far it kept from
 * everything, how long the route was, how much floor it can reach. Nothing here is a physics or safety result.
 *
 * Pure: no DOM, so tests walk every level without a page. game.mjs draws it.
 */
import { SCHEMA, ROBOTS, normalizeWorld, routeWorld } from './core.mjs';

export const GAME_KEY = 'brainsnn-robot-game-v1';
export const STEP = 0.5; // metres per arrow press

const home = (extra = []) => ({
  schema: SCHEMA, name: 'Home: living room and kitchen', width: 10, depth: 7, provenance: 'authored', scaleReviewed: true, mapReviewed: true,
  start: { x: 1, z: 1 },
  objects: [
    { id: 'wall-back', name: 'Wall', x: 5, z: 0, w: 0.3, d: 0.8, h: 1.1 },
    { id: 'wall-front', name: 'Wall', x: 5, z: 2.4, w: 0.3, d: 3.1, h: 1.1 },
    { id: 'sofa', name: 'Sofa', x: 0.4, z: 5.9, w: 2.2, d: 0.9, h: 0.85 },
    { id: 'table', name: 'Coffee table', x: 1.4, z: 3.6, w: 1.2, d: 0.7, h: 0.45 },
    { id: 'chair', name: 'Armchair', x: 3.3, z: 3.4, w: 0.9, d: 0.9, h: 0.9 },
    { id: 'shelf', name: 'Bookcase', x: 0, z: 2.2, w: 0.4, d: 1.4, h: 1.9 },
    { id: 'plant', name: 'Plant', x: 2.9, z: 6.4, w: 0.5, d: 0.5, h: 1.0 },
    { id: 'fridge', name: 'Fridge', x: 9.2, z: 0, w: 0.8, d: 0.8, h: 1.8 },
    { id: 'counter', name: 'Kitchen counter', x: 9.4, z: 1.6, w: 0.6, d: 3.4, h: 0.9 },
    { id: 'island', name: 'Kitchen island', x: 6.8, z: 3.4, w: 1.4, d: 1.0, h: 0.9 },
    { id: 'dining', name: 'Dining table', x: 6.9, z: 5.8, w: 1.6, d: 1.0, h: 0.75 },
    ...extra,
  ],
});

const storeroom = () => ({
  schema: SCHEMA, name: 'Shop storeroom', width: 12, depth: 8, provenance: 'authored', scaleReviewed: true, mapReviewed: true,
  start: { x: 1.2, z: 4 },
  objects: [
    { id: 'rack-top', name: 'Storage rack', x: 5.5, z: 0, w: 1, d: 3.4, h: 2.2 },
    { id: 'rolling', name: 'Rolling shelf', x: 5.5, z: 4.6, w: 1, d: 1.6, h: 1.6 },
    { id: 'rack-bottom', name: 'Storage rack', x: 5.5, z: 6.2, w: 1, d: 1.8, h: 2.2 },
    { id: 'pallet', name: 'Pallet of boxes', x: 8.6, z: 0.6, w: 1.2, d: 1.2, h: 1.2 },
    { id: 'bench', name: 'Work bench', x: 2.4, z: 0, w: 2, d: 0.8, h: 0.9 },
    { id: 'bins', name: 'Storage bins', x: 9.5, z: 6.4, w: 2, d: 1.2, h: 1.0 },
  ],
});

/**
 * The six levels. `movable` lists what the player may move; everything else stays put. Star rules use only the
 * planner's numbers. Levels 5 and 6 have no stars: they open the real product.
 */
export const LEVELS = [
  { id: 'first', title: 'First run', teaches: 'Robot route on a checked map',
    say: 'This robot vacuum wants to get to the kitchen. Press Go and watch it drive.',
    room: () => home(), robot: 'vacuum', goal: { x: 8.4, z: 1.4 }, goalName: 'the kitchen', movable: [],
    stars: { kind: 'route', records: [9.5, 8.5] } },
  { id: 'make-room', title: 'Make room', teaches: 'When the room changes, the route changes',
    say: 'Moving boxes are in the doorway, so the robot has to go the long way. Move the boxes, then press Go again.',
    room: () => home([{ id: 'boxes', name: 'Moving boxes', x: 4.4, z: 0.9, w: 1.2, d: 1.2, h: 1.0 }]), robot: 'vacuum',
    goal: { x: 8.4, z: 1.4 }, goalName: 'the kitchen', movable: ['boxes', 'table', 'chair'],
    stars: { kind: 'shorter', cuts: [1, 5, 9] } },
  { id: 'fit', title: 'Will it fit?', teaches: 'A route made for this robot’s size',
    say: 'This delivery robot is wide. The gap between the shelves is too small for it. Move the rolling shelf to make room.',
    room: () => storeroom(), robot: 'amr', goal: { x: 10.8, z: 4 }, goalName: 'the back door', movable: ['rolling', 'pallet'],
    stars: { kind: 'route', records: [14, 11] } },
  { id: 'before-after', title: 'Before and after', teaches: 'Compare a room before and after a change',
    say: 'Move the furniture so the robot can clean more of the floor. We keep a copy from before, so you can compare.',
    room: () => home(), robot: 'vacuum', goal: { x: 8.4, z: 1.4 }, goalName: 'the kitchen', movable: ['sofa', 'table', 'chair', 'plant', 'dining', 'island'],
    stars: { kind: 'area', gains: [0.5, 1.5, 2.5] } },
  { id: 'own-room', title: 'Your own room', teaches: 'Capture: from a phone video to a room',
    say: 'Now try a room of your own. Film it with your phone, or add photos. Your room stays a preview until its size is checked.',
    unscored: true },
  { id: 'for-real', title: 'Do it for real', teaches: 'The same room and robot, for work',
    say: 'Companies do this with their real buildings and robots. See how your room would go to BrainSNN, or ask us to check a site.',
    unscored: true },
];
export const TOTAL_STARS = LEVELS.filter(l => !l.unscored).length * 3;

export function levelById(id) { return LEVELS.find(l => l.id === id) || null; }

/** A fresh room for a level, with any player moves applied ({id: {x, z}}). Unknown ids and illegal moves are dropped. */
export function roomFor(level, moves = {}) {
  const world = normalizeWorld(level.room());
  for (const o of world.objects) {
    const m = moves[o.id];
    if (!m || !level.movable.includes(o.id)) continue;
    o.x = clamp(m.x, 0, world.width - o.w); o.z = clamp(m.z, 0, world.depth - o.d);
  }
  return world;
}

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, Number.isFinite(v) ? v : lo));
const overlaps = (a, b) => a.x < b.x + b.w - 1e-9 && b.x < a.x + a.w - 1e-9 && a.z < b.z + b.d - 1e-9 && b.z < a.z + a.d - 1e-9;
export const robotFor = level => ({ ...ROBOTS[level.robot], margin: 0.1 });
export const footprintRadius = robot => Math.hypot(robot.width, robot.depth) / 2;

/**
 * Move one object by (dx, dz) metres. It stays on the floor, does not overlap anything else, and leaves the robot's
 * start and the goal free. Returns {world, moved, reason}.
 */
export function moveObject(level, world, id, dx, dz) {
  if (!level.movable.includes(id)) return { world, moved: false, reason: 'That one stays where it is.' };
  const target = world.objects.find(o => o.id === id);
  if (!target) return { world, moved: false, reason: 'Pick something to move first.' };
  const x = round(clamp(target.x + dx, 0, world.width - target.w)), z = round(clamp(target.z + dz, 0, world.depth - target.d));
  if (Math.abs(x - target.x) < 1e-9 && Math.abs(z - target.z) < 1e-9) return { world, moved: false, reason: 'It is already at the wall.' };
  const next = { ...target, x, z };
  if (world.objects.some(o => o.id !== id && overlaps(next, o))) return { world, moved: false, reason: 'Something is in the way.' };
  const r = footprintRadius(robotFor(level)) + 0.05;
  for (const p of [world.start, level.goal]) {
    if (p.x > x - r && p.x < x + next.w + r && p.z > z - r && p.z < z + next.d + r) return { world, moved: false, reason: 'Keep the robot’s start and goal clear.' };
  }
  return { world: { ...world, objects: world.objects.map(o => (o.id === id ? next : o)) }, moved: true, reason: '' };
}
const round = v => Math.round(v * 1000) / 1000;

/** The moves a world makes against the level's starting room: {id: {x, z}} for each moved object. */
export function movesOf(level, world) {
  const start = new Map(normalizeWorld(level.room()).objects.map(o => [o.id, o]));
  const moves = {};
  for (const o of world.objects) {
    const s = start.get(o.id);
    if (s && (Math.abs(s.x - o.x) > 1e-6 || Math.abs(s.z - o.z) > 1e-6)) moves[o.id] = { x: o.x, z: o.z };
  }
  return moves;
}

/** Distance from a point to the nearest solid thing: an object (any kind but no-go) or the floor's edge. */
function nearest(world, p) {
  let d = Math.min(p.x, p.z, world.width - p.x, world.depth - p.z);
  for (const o of world.objects) {
    if (o.kind === 'no-go') continue;
    const dx = Math.max(o.x - p.x, 0, p.x - (o.x + o.w)), dz = Math.max(o.z - p.z, 0, p.z - (o.z + o.d));
    d = Math.min(d, Math.hypot(dx, dz));
  }
  return d;
}

/** Run the planner for this level and world. Returns the planner's result plus the game's measured numbers. */
export function run(level, world) {
  const robot = robotFor(level);
  try {
    const result = routeWorld(world, robot, level.goal);
    const radius = footprintRadius(robot);
    const clearance = Math.max(0, Math.min(...result.route.map(p => nearest(world, p))) - radius);
    return { reached: true, result, metres: result.distance, clearance, area: result.reachableArea, robot };
  } catch (error) {
    return { reached: false, reason: error.message, robot, area: null };
  }
}

/**
 * Stars for one run, with a plain line for each (what was needed and what happened). `baseline` is the run on the
 * level's starting room (for "shorter" and "area" levels).
 */
export function score(level, outcome, baseline = null) {
  const s = level.stars, lines = [];
  if (!s) return { stars: 0, lines };
  const m = v => `${v.toFixed(1)} m`;
  if (s.kind === 'route') {
    // Reaching the goal, then two route lengths: shorter routes are quicker and simpler for a real robot.
    lines.push({ ok: outcome.reached, text: outcome.reached ? `It reached ${level.goalName}.` : `It could not reach ${level.goalName}.` });
    s.records.forEach((record, i) => {
      const ok = outcome.reached && outcome.metres <= record + 1e-9;
      lines.push({ ok, text: i === 0 ? (ok ? `Route ${m(outcome.metres)}: under ${m(record)}.` : `Get the route under ${m(record)}${outcome.reached ? ` (now ${m(outcome.metres)})` : ''}.`) : (ok ? `Under ${m(record)} too.` : `Then under ${m(record)}.`) });
    });
  } else if (s.kind === 'shorter') {
    const cut = outcome.reached && baseline?.reached ? baseline.metres - outcome.metres : 0;
    s.cuts.forEach((need, i) => lines.push({ ok: cut >= need - 1e-9, text: i === 0 ? `Route ${cut > 0 ? `${m(cut)} shorter` : 'not shorter yet'} (aim: ${m(need)}).` : `${m(need)} shorter.` }));
  } else if (s.kind === 'area') {
    const gain = outcome.reached && baseline?.area != null && outcome.area != null ? outcome.area - baseline.area : 0;
    const now = `${gain >= 0 ? '+' : ''}${gain.toFixed(1)} m²`;
    s.gains.forEach((need, i) => lines.push({ ok: outcome.reached && gain >= need - 1e-9,
      text: i === 0 ? (outcome.reached ? `More floor the robot can clean: ${now} (aim: +${need} m²).` : `The robot cannot reach ${level.goalName} now.`) : `+${need} m² more floor.` }));
  }
  return { stars: lines.filter(l => l.ok).length, lines };
}

/** Progress: best stars per level and the best route per level. Malformed storage starts again. */
export function readProgress(raw) {
  const out = { stars: {}, best: {}, opened: {} };
  if (!raw || typeof raw !== 'object') return out;
  for (const l of LEVELS) {
    const st = raw.stars?.[l.id]; if (Number.isInteger(st) && st >= 0 && st <= 3) out.stars[l.id] = st;
    const b = raw.best?.[l.id]; if (typeof b === 'number' && Number.isFinite(b) && b > 0 && b < 1e4) out.best[l.id] = b;
    if (raw.opened?.[l.id] === true) out.opened[l.id] = true;
  }
  return out;
}
export const starsTotal = progress => Object.values(progress.stars).reduce((a, b) => a + b, 0);
/** A level is done with any star, or, for the unscored ones, once opened. Each level opens when the one before is done. */
export function done(progress, level) { return level.unscored ? !!progress.opened[level.id] : (progress.stars[level.id] || 0) > 0; }
export function unlocked(progress, index) { return index <= 0 || done(progress, LEVELS[index - 1]); }

/** Challenge links carry the level, the player's moves and their route, in the URL fragment (nothing is uploaded). */
export function encodeChallenge(level, world, metres) {
  const moves = movesOf(level, world);
  const body = JSON.stringify({ v: 1, l: level.id, m: Object.entries(moves).map(([id, p]) => [id, p.x, p.z]), r: Math.round(metres * 10) / 10 });
  return base64url(body);
}
export function decodeChallenge(text) {
  try {
    const data = JSON.parse(unbase64url(String(text).slice(0, 2000)));
    const level = levelById(data?.l);
    if (data?.v !== 1 || !level || level.unscored || !Array.isArray(data.m) || data.m.length > 20) return null;
    const moves = {};
    for (const entry of data.m) {
      if (!Array.isArray(entry) || entry.length !== 3) return null;
      const [id, x, z] = entry;
      if (typeof id !== 'string' || !level.movable.includes(id) || !Number.isFinite(x) || !Number.isFinite(z)) return null;
      moves[id] = { x, z };
    }
    const r = Number(data.r);
    return { level, moves, metres: Number.isFinite(r) && r > 0 && r < 1e4 ? r : null };
  } catch { return null; }
}
function base64url(text) {
  const bytes = new TextEncoder().encode(text); let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
function unbase64url(text) {
  const bin = atob(text.replace(/-/g, '+').replace(/_/g, '/'));
  return new TextDecoder().decode(Uint8Array.from(bin, c => c.charCodeAt(0)));
}

/**
 * The same room for work: the World JSON the BrainSNN API retains as a source, and the two real calls that create a
 * project and save it (World Projects API, projects-api.openapi.json). Recording the robot run as a simulation
 * trial needs a revision first; the API guide covers that.
 */
export function apiRecipe(level, world, origin = 'https://www.brainsnn.com') {
  const json = JSON.stringify(world);
  const base = `${origin}/api/world/v1`;
  return {
    worldJson: json,
    curl: [
      `curl -s -X POST ${base}/projects \\\n  -H "Authorization: Bearer $BRAINSNN_KEY" -H "Content-Type: application/json" \\\n  -d '{"title":"${world.name.replace(/'/g, '’')}"}'`,
      `# Use the project id and version from that answer:\ncurl -s -X POST ${base}/projects/$PROJECT_ID/sources \\\n  -H "Authorization: Bearer $BRAINSNN_KEY" -H "Content-Type: application/json" \\\n  -d @source.json   # {"expected_version": $VERSION, "name": "room.json", "media_type": "application/json", "content_text": <the room below>}`,
    ].join('\n\n'),
  };
}
