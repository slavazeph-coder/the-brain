/** Building-scale services coordination study.
 *
 * One labelled synthetic 8-storey office. Five rule-based specialists lay out their own
 * systems without seeing each other's work, as separate consultants do. One rule-based
 * reviewer finds clashes and checks the specialists' own rules. A bounded loop hands each
 * clash to the specialist whose element gives way, and repeats until the model is clean
 * or the round limit is reached.
 *
 * Every count in the result is computed from the geometry built here. Nothing in this
 * module calls an AI model, and nothing here is a measured or real building. Pipe sizes
 * use a pipe-schedule table and ducts a velocity limit: illustrative rules, not a
 * hydraulic or code-compliance calculation. Clash tests use axis-aligned envelopes, so
 * round pipes are tested by their bounding square (conservative).
 */

export const BUILDING_SCHEMA = 'brainsnn.building-coordination.v1';
export const BUILDING_LIMITS = { maxRounds: 10, fixesPerRun: 4 };

export const DISCIPLINES = {
  drainage: { label: 'Drainage', specialist: 'Drainage specialist' },
  ductwork: { label: 'Ductwork', specialist: 'HVAC specialist' },
  fire: { label: 'Sprinklers', specialist: 'Fire protection specialist' },
  water: { label: 'Domestic water', specialist: 'Plumbing specialist' },
  electrical: { label: 'Cable containment', specialist: 'Electrical specialist' },
};

export const SYSTEMS = {
  soil: { label: 'Soil and waste', discipline: 'drainage', color: '#aa8a67', shape: 'round', clearance: .025, hanger: 1.8 },
  supply: { label: 'Supply air', discipline: 'ductwork', color: '#f2ae59', shape: 'rect', clearance: .05, hanger: 3.0 },
  sprinkler: { label: 'Sprinkler pipe', discipline: 'fire', color: '#ef7974', shape: 'round', clearance: .025, hanger: 3.6 },
  cold: { label: 'Cold water', discipline: 'water', color: '#58b9ef', shape: 'round', clearance: .025, hanger: 2.4 },
  hot: { label: 'Hot water', discipline: 'water', color: '#b2a0ef', shape: 'round', clearance: .025, hanger: 2.4 },
  power: { label: 'Power tray', discipline: 'electrical', color: '#df7fba', shape: 'tray', clearance: .05, hanger: 1.5 },
  data: { label: 'Data tray', discipline: 'electrical', color: '#e3d965', shape: 'tray', clearance: .05, hanger: 1.5 },
};

/** Who gives way. Gravity drainage keeps its falls; large ducts are next hardest to move. */
export const PRIORITY_ORDER = ['soil', 'supply', 'sprinkler', 'cold', 'hot', 'power', 'data'];
const PRIORITY = {
  soil: { collector: 60, branch: 60, fixture: 60 },
  supply: { main: 50, feed: 50, branch: 46, drop: 44 },
  sprinkler: { main: 36, feed: 36, branch: 32, drop: 30 },
  cold: { main: 24, feed: 24, branch: 22 },
  hot: { main: 23, feed: 23, branch: 21 },
  power: { main: 14, feed: 14, branch: 12 },
  data: { main: 13, feed: 13, branch: 11 },
};
const FIXED = 1000, RISER = 90, TOL = .001;

export const FLOOR_TYPES = {
  lobby: { label: 'Lobby and retail', air: .065, headSpacing: 3.0, hazard: 'ordinary', maxArea: 12.1 },
  'open-plan': { label: 'Open-plan office', air: .075, headSpacing: 3.6, hazard: 'light', maxArea: 20.9 },
  meeting: { label: 'Meeting floor', air: .09, headSpacing: 3.6, hazard: 'light', maxArea: 20.9 },
};
const MAX_HEAD_SPACING = 4.6;
// Pipe-schedule table (heads served -> nominal size, steel outside diameter in metres).
const SCHEDULE = {
  light: [[2, 25, .0337], [3, 32, .0424], [5, 40, .0483], [10, 50, .0603], [30, 65, .0761], [60, 80, .0889], [100, 100, .1143], [Infinity, 150, .1683]],
  ordinary: [[2, 25, .0337], [3, 32, .0424], [5, 40, .0483], [10, 50, .0603], [20, 65, .0761], [40, 80, .0889], [100, 100, .1143], [Infinity, 150, .1683]],
};
const DUCT_VELOCITY = { main: 6.0, feed: 6.0, branch: 4.0 };

const r3 = v => Math.round(v * 1000) / 1000;
const add = (p, d) => [r3(p[0] + d[0]), r3(p[1] + d[1]), r3(p[2] + d[2])];
const same = (a, b) => Math.abs(a[0] - b[0]) < .0015 && Math.abs(a[1] - b[1]) < .0015 && Math.abs(a[2] - b[2]) < .0015;
const dist = (a, b) => Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]);
const ceil50 = v => Math.ceil(v * 20 - 1e-9) / 20;
const sameSize = (a, b) => a[0] === b[0] && a[1] === b[1] && a[2] === b[2];
function axisOf(a, b) {
  const d = [Math.abs(b[0] - a[0]), Math.abs(b[1] - a[1]), Math.abs(b[2] - a[2])];
  return d[0] >= d[1] && d[0] >= d[2] ? 0 : d[2] >= d[1] ? 2 : 1;
}
const inside = (x, z, r, m = 0) => x > r.x[0] - m && x < r.x[1] + m && z > r.z[0] - m && z < r.z[1] + m;

/* ------------------------------------------------------------------ building */

export function syntheticBuilding() {
  const levels = [];
  let floor = 0;
  for (let i = 0; i < 8; i++) {
    const height = i === 0 ? 4.5 : 3.8, ceilingAff = i === 0 ? 3.0 : 2.7, slab = .25;
    const type = i === 0 ? 'lobby' : i % 2 ? 'open-plan' : 'meeting';
    levels.push({ index: i, id: `L${i}`, name: i === 0 ? 'Ground' : `Level ${i}`, type, floor: r3(floor), height,
      ceiling: r3(floor + ceilingAff), soffit: r3(floor + height - slab), slabTop: r3(floor + height) });
    floor += height;
  }
  return {
    id: 'synthetic-office-8', label: 'Synthetic 8-storey office', synthetic: true,
    note: 'Generated for this study. Not a real or measured building.',
    footprint: { x: [0, 64], z: [0, 32] }, gridX: [0, 8, 16, 24, 32, 40, 48, 56, 64], gridZ: [0, 8, 16, 24, 32],
    column: .5, slab: .25, edgeBeam: { width: .4, depth: .6 },
    core: { x: [24, 40], z: [12, 20], wall: .3 },
    ahu: { x: [21.7, 23.9], z: [12.3, 14.9], outlet: [22.8, 13.6] },
    pantry: { x: [16, 21.4], z: [12, 20] }, toilets: { x: [42.6, 48], z: [12, 20] },
    spines: { north: [9, 12], south: [20, 23] },
    risers: {
      fire: { at: [20.4, 15.0], size: [.1683, .1683, 0], sys: 'sprinkler' },
      cold: { at: [40.6, 13.0], size: [.139, .139, 0], sys: 'cold' },
      hot: { at: [41.0, 13.0], size: [.126, .126, 0], sys: 'hot' },
      soil1: { at: [43.2, 19.4], size: [.11, .11, 0], sys: 'soil' },
      soil2: { at: [21.0, 19.4], size: [.11, .11, 0], sys: 'soil' },
      electrical: { at: [49.4, 18.6], size: [.8, .15, 0], sys: 'power' },
    },
    levels, roof: r3(floor),
  };
}

function structureFor(b, L) {
  const out = [], h = b.column / 2, y0 = L.floor, y1 = L.soffit;
  for (const x of b.gridX) for (const z of b.gridZ) {
    if (x >= b.core.x[0] && x <= b.core.x[1] && z >= b.core.z[0] && z <= b.core.z[1]) continue;
    const cx = Math.min(Math.max(x, h), 64 - h), cz = Math.min(Math.max(z, h), 32 - h);
    out.push({ id: `${L.id}:column:${x}-${z}`, type: 'column', label: `Column ${x / 8 + 1}-${String.fromCharCode(65 + z / 8)}`,
      min: [cx - h, y0, cz - h], max: [cx + h, y1, cz + h] });
  }
  const e = b.edgeBeam, yb = L.soffit - e.depth;
  out.push({ id: `${L.id}:beam:north`, type: 'beam', label: 'North edge beam', min: [0, yb, 0], max: [64, y1, e.width] });
  out.push({ id: `${L.id}:beam:south`, type: 'beam', label: 'South edge beam', min: [0, yb, 32 - e.width], max: [64, y1, 32] });
  out.push({ id: `${L.id}:beam:west`, type: 'beam', label: 'West edge beam', min: [0, yb, 0], max: [e.width, y1, 32] });
  out.push({ id: `${L.id}:beam:east`, type: 'beam', label: 'East edge beam', min: [64 - e.width, yb, 0], max: [64, y1, 32] });
  const c = b.core, w = c.wall;
  out.push({ id: `${L.id}:core:west`, type: 'core', label: 'Core west wall', min: [c.x[0], y0, c.z[0]], max: [c.x[0] + w, y1, c.z[1]] });
  out.push({ id: `${L.id}:core:east`, type: 'core', label: 'Core east wall', min: [c.x[1] - w, y0, c.z[0]], max: [c.x[1], y1, c.z[1]] });
  out.push({ id: `${L.id}:core:north`, type: 'core', label: 'Core north wall', min: [c.x[0], y0, c.z[0]], max: [c.x[1], y1, c.z[0] + w] });
  out.push({ id: `${L.id}:core:south`, type: 'core', label: 'Core south wall', min: [c.x[0], y0, c.z[1] - w], max: [c.x[1], y1, c.z[1]] });
  out.push({ id: `${L.id}:ahu`, type: 'equipment', label: 'Air handling unit', clearance: .1,
    min: [b.ahu.x[0], y0, b.ahu.z[0]], max: [b.ahu.x[1], r3(L.soffit - .15), b.ahu.z[1]] });
  return out.map(s => ({ ...s, level: L.index }));
}

/* ------------------------------------------------------------- specialists */

function run(L, sys, kind, tag, points, sizes, extra = {}) {
  return { id: `${L.id}:${sys}:${kind}:${tag}`, level: L.index, sys, kind, priority: PRIORITY[sys]?.[kind] ?? 10,
    points: points.map(p => p.map(r3)), sizes, parent: null, riser: null, terminal: null, ...extra };
}
const takeoffs = (xs, feedX) => [...new Set([...xs, feedX].map(r3))].sort((a, b) => a - b);
function excluded(b, x, z, m) {
  if (inside(x, z, b.core, m) || inside(x, z, b.ahu, m)) return true;
  return Object.values(b.risers).some(r => Math.abs(x - r.at[0]) < r.size[0] / 2 + m && Math.abs(z - r.at[1]) < r.size[1] / 2 + m);
}

/** HVAC specialist: supply mains on both corridors, branches to a 4 m diffuser grid. */
function designDuctwork(b, L) {
  const q = FLOOR_TYPES[L.type].air, runs = [], deep = L.index === 0 ? .5 : .4, top = L.soffit - .05;
  const mains = { north: 10.5, south: 21.5 }, feedX = b.ahu.outlet[0], yMain = r3(top - deep / 2);
  const diffusers = [];
  for (let i = 0; i < 16; i++) for (const z of [2, 6, 14, 18, 26, 30]) {
    const x = 2 + 4 * i;
    if ((z === 14 || z === 18) && x > 16 && x < 48) continue;
    if (!excluded(b, x, z, .4)) diffusers.push([x, z]);
  }
  const mainSize = flow => { const area = flow / DUCT_VELOCITY.main; return [Math.max(.2, ceil50(area / deep)), deep, r3(flow)]; };
  for (const [side, zm] of Object.entries(mains)) {
    const mine = diffusers.filter(([, z]) => side === 'north' ? z < 16 : z > 16);
    const branchFlow = new Map();
    const feedW = mainSize(mine.length * q)[0];
    for (const dir of [-1, 1]) {
      const xs = [...new Set(mine.map(d => d[0]))];
      for (const x of xs) {
        const zs = mine.filter(d => d[0] === x && Math.sign(d[1] - zm) === dir).map(d => d[1]).sort((a, c) => dir * (a - c));
        if (!zs.length) continue;
        const flow = r3(zs.length * q), h = .25, w = Math.max(.2, ceil50(flow / DUCT_VELOCITY.branch / h)), y = r3(top - h / 2);
        // A takeoff cannot sit on the air-handler feed: move it along the main and reach the diffusers with short arms.
        const clear = feedW / 2 + w / 2 + .1;
        const xb = Math.abs(x - feedX) < clear ? r3(x < feedX ? feedX - clear : feedX + clear) : x;
        // Top-aligned takeoff: the branch leaves the main's centreline and rises inside the main to its own level.
        const br = run(L, 'supply', 'branch', `${side}-x${x}-${dir < 0 ? 'n' : 's'}`, [[xb, yMain, zm], [xb, y, zm], [xb, y, zs.at(-1)]], [[w, h, flow], [w, h, flow]]);
        runs.push(br);
        branchFlow.set(xb, r3((branchFlow.get(xb) || 0) + flow));
        for (const z of zs) {
          const pts = xb === x ? [[x, y, z], [x, L.ceiling + .2, z]] : [[xb, y, z], [x, y, z], [x, L.ceiling + .2, z]];
          const drop = run(L, 'supply', 'drop', `${side}-x${x}-z${z}`, pts, pts.slice(1).map(() => [.25, .25, q]),
            { parent: br.id, terminal: { type: 'diffuser', at: [x, L.ceiling, z] } });
          runs.push(drop);
        }
      }
    }
    const xs = takeoffs([...branchFlow.keys()], feedX), total = r3([...branchFlow.values()].reduce((s, v) => s + v, 0));
    const size = mainSize;
    const y = yMain, points = xs.map(x => [x, y, zm]), sizes = [];
    for (let i = 0; i < xs.length - 1; i++) {
      const [x0, x1] = [xs[i], xs[i + 1]];
      const down = [...branchFlow].filter(([x]) => x1 <= feedX ? x <= x0 : x >= x1).reduce((s, [, f]) => s + f, 0);
      sizes.push(size(down));
    }
    const main = run(L, 'supply', 'main', side, points, sizes, { zone: { axis: 2, range: b.spines[side] }, flow: total });
    runs.push(main);
    for (const br of runs.filter(r => r.kind === 'branch' && r.id.includes(`:branch:${side}-`))) br.parent = main.id;
    runs.push(run(L, 'supply', 'feed', side, [[feedX, y, zm], [feedX, y, b.ahu.outlet[1]]], [size(total)],
      { parent: main.id, riser: `${L.id}:ahu` }));
  }
  return runs;
}

/** Fire protection specialist: equal head spacing, branch lines kept 0.6 m off column lines. */
function designSprinklers(b, L) {
  const ft = FLOOR_TYPES[L.type], table = SCHEDULE[ft.hazard], runs = [];
  const nx = Math.ceil(64 / ft.headSpacing), nz = Math.ceil(32 / ft.headSpacing), sx = 64 / nx, sz = 32 / nz;
  const od = n => table.find(([max]) => n <= max)[2];
  const lines = [];
  for (let i = 0; i < nx; i++) {
    let x = (i + .5) * sx;
    const col = b.gridX.find(g => Math.abs(g - x) < .6);
    if (col !== undefined) x = x < col ? col - .6 : col + .6;
    lines.push(r3(x));
  }
  const heads = [];
  for (const x of lines) for (let j = 0; j < nz; j++) {
    const z = r3((j + .5) * sz);
    if (!excluded(b, x, z, .3)) heads.push([x, z]);
  }
  const mains = { north: 10.9, south: 21.1 }, feedX = b.risers.fire.at[0];
  for (const [side, zm] of Object.entries(mains)) {
    const mine = heads.filter(([, z]) => side === 'north' ? z < 16 : z >= 16), served = new Map();
    const yMain = r3(L.soffit - .12 - od(mine.length) / 2);
    for (const x of lines) for (const dir of [-1, 1]) {
      const zs = mine.filter(h => h[0] === x && Math.sign(h[1] - zm) === dir).map(h => h[1]).sort((a, c) => dir * (a - c));
      if (!zs.length) continue;
      const rMax = od(zs.length) / 2, y = r3(L.soffit - .10 - rMax);
      const pts = [[x, yMain, zm], [x, y, zm], ...zs.map(z => [x, y, z])], sizes = zs.map((_, k) => { const n = zs.length - k, d = od(n); return [d, d, n]; });
      sizes.unshift(sizes[0]);
      const br = run(L, 'sprinkler', 'branch', `${side}-x${x}-${dir < 0 ? 'n' : 's'}`, pts, sizes);
      runs.push(br);
      served.set(x, (served.get(x) || 0) + zs.length);
      const li = lines.indexOf(x), across = Math.max(li > 0 ? x - lines[li - 1] : 0, li < lines.length - 1 ? lines[li + 1] - x : 0);
      const line = heads.filter(h => h[0] === x).map(h => h[1]).sort((p, q) => p - q);
      zs.forEach(z => {
        const k = line.indexOf(z), near = g => g <= sz * 1.5 ? g : 0;
        const along = Math.max(k > 0 ? near(z - line[k - 1]) : 0, k < line.length - 1 ? near(line[k + 1] - z) : 0);
        runs.push(run(L, 'sprinkler', 'drop', `${side}-x${x}-z${z}`, [[x, y, z], [x, L.ceiling, z]], [[.0337, .0337, 1]],
          { parent: br.id, terminal: { type: 'head', at: [x, L.ceiling, z], line: x, cover: { across: r3(across), along: r3(along || sz), maxArea: ft.maxArea } } }));
      });
    }
    const xs = takeoffs([...served.keys()], feedX), total = [...served.values()].reduce((s, v) => s + v, 0);
    const y = yMain, sizes = [];
    for (let i = 0; i < xs.length - 1; i++) {
      const [x0, x1] = [xs[i], xs[i + 1]];
      const n = [...served].filter(([x]) => x1 <= feedX ? x <= x0 : x >= x1).reduce((s, [, c]) => s + c, 0);
      sizes.push([od(n), od(n), n]);
    }
    const main = run(L, 'sprinkler', 'main', side, xs.map(x => [x, y, zm]), sizes, { zone: { axis: 2, range: b.spines[side] }, heads: total });
    runs.push(main);
    for (const br of runs.filter(r => r.kind === 'branch' && r.id.includes(`:branch:${side}-`))) br.parent = main.id;
    runs.push(run(L, 'sprinkler', 'feed', side, [[feedX, y, zm], [feedX, y, b.risers.fire.at[1]]], [[od(total), od(total), total]],
      { parent: main.id, riser: 'sprinkler:riser:fire' }));
  }
  return runs;
}

/** Plumbing specialist: cold and hot mains on the north corridor to the pantry and toilets. */
function designWater(b, L) {
  const runs = [];
  const spec = {
    cold: { z: 10.25, xs: [17.6, 46.6], od: .092, branchOd: .06, feedX: b.risers.cold.at[0],
      branches: [[17.6, 13.4, 'pantry'], [44.6, 18.2, 'basins'], [46.6, 18.2, 'wcs']] },
    hot: { z: 10.45, xs: [17.9, 44.9], od: .085, branchOd: .06, feedX: b.risers.hot.at[0],
      branches: [[17.9, 13.4, 'pantry'], [44.9, 18.2, 'basins']] },
  };
  for (const [sys, s] of Object.entries(spec)) {
    const y = r3(L.soffit - .10 - s.od / 2), xs = takeoffs([...s.xs, ...s.branches.map(v => v[0])], s.feedX);
    const main = run(L, sys, 'main', 'north', xs.map(x => [x, y, s.z]), xs.slice(1).map(() => [s.od, s.od, 0]),
      { zone: { axis: 2, range: b.spines.north } });
    runs.push(main);
    const yb = r3(L.soffit - .10 - s.branchOd / 2);
    for (const [x, z, tag] of s.branches) {
      // A branch leaves the main and rises to its own preferred elevation before running to the fixtures.
      runs.push(run(L, sys, 'branch', tag, [[x, y, s.z], [x, yb, s.z], [x, yb, z]], [[s.branchOd, s.branchOd, 0], [s.branchOd, s.branchOd, 0]], { parent: main.id }));
    }
    runs.push(run(L, sys, 'feed', 'north', [[s.feedX, y, s.z], [s.feedX, y, b.risers[sys].at[1]]], [[s.od, s.od, 0]],
      { parent: main.id, riser: `${sys}:riser:${sys}` }));
  }
  return runs;
}

/** Drainage specialist: gravity runs in the void below the floor they serve, falls checked. */
function designDrainage(b, L, above) {
  if (!above) return [];
  const runs = [], soil = .11, waste = .056;
  const fall = (pts, slope, startY) => {
    // Points run downstream. Elevation drops by slope x horizontal distance travelled.
    let y = startY, out = [[pts[0][0], y, pts[0][1]]];
    for (let i = 1; i < pts.length; i++) { y -= slope * Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]); out.push([pts[i][0], r3(y), pts[i][1]]); }
    return out;
  };
  const s1 = b.risers.soil1.at, s2 = b.risers.soil2.at;
  const wcPlan = [[47.0, 12.8], [47.0, s1[1]], [s1[0] + .15, s1[1]]];
  const wc = run(L, 'soil', 'collector', 'wc', fall(wcPlan, 1 / 80, L.soffit - .08 - soil / 2), [[soil, soil, 0], [soil, soil, 0]],
    { riser: 'soil:riser:soil1', slope: 1 / 80, flowTo: 'end' });
  runs.push(wc);
  // The basin branch joins the WC collector, so it is laid from the joint (downstream) upwards.
  const join = 44.0, yJoin = wc.points[1][1] - (47.0 - join) / 80;
  const basinPlan = [[join, s1[1]], [join, 13.0]];
  const basinLen = s1[1] - 13.0;
  runs.push(run(L, 'soil', 'branch', 'basins', [[join, r3(yJoin), s1[1]], [join, r3(yJoin + basinLen / 40), 13.0]], [[waste, waste, 0]],
    { parent: wc.id, slope: 1 / 40, flowTo: 'start', plan: basinPlan }));
  const pantryPlan = [[17.2, 13.0], [17.2, s2[1]], [s2[0] - .15, s2[1]]];
  const pantry = run(L, 'soil', 'collector', 'pantry', fall(pantryPlan, 1 / 40, L.soffit - .08 - waste / 2), [[waste, waste, 0], [waste, waste, 0]],
    { riser: 'soil:riser:soil2', slope: 1 / 40, flowTo: 'end' });
  runs.push(pantry);
  const at = (r, x, z) => { // elevation of a collector at a plan point on it
    for (let i = 0; i < r.points.length - 1; i++) {
      const a = r.points[i], c = r.points[i + 1], k = axisOf(a, c), j = 2 - k;
      if (Math.abs(a[j] - (j === 0 ? x : z)) < .002) {
        const s = k === 0 ? x : z, t = (s - a[k]) / (c[k] - a[k]);
        if (t >= -.001 && t <= 1.001) return r3(a[1] + t * (c[1] - a[1]));
      }
    }
    return null;
  };
  const fixtures = [['wc', wc, 47.0, [13.0, 14.4, 15.8, 17.2], soil], ['pantry', pantry, 17.2, [13.0, 14.2], waste]];
  for (const [tag, parent, x, zs, d] of fixtures) for (const z of zs) {
    const y = at(parent, x, z);
    runs.push(run(L, 'soil', 'fixture', `${tag}-z${z}`, [[x, y, z], [x, L.soffit, z]], [[d, d, 0]], { parent: parent.id }));
  }
  return runs;
}

/** Electrical specialist: power and data trays on both corridors, power branches on grid lines. */
function designContainment(b, L) {
  const runs = [], e = b.risers.electrical.at;
  const trays = { power: { size: [.3, .075, 0], branch: [.15, .05, 0], z: { north: 10.6, south: 21.4 }, feedX: r3(e[0] - .2) },
    data: { size: [.15, .05, 0], z: { north: 10.0, south: 22.0 }, feedX: r3(e[0] + .25) } };
  for (const [sys, t] of Object.entries(trays)) for (const side of ['north', 'south']) {
    const zm = t.z[side], y = r3(L.soffit - .15 - t.size[1] / 2);
    const bx = t.branch ? b.gridX.slice(1, -1) : [];
    const xs = takeoffs([1.2, 62.8, ...bx], t.feedX);
    const main = run(L, sys, 'main', side, xs.map(x => [x, y, zm]), xs.slice(1).map(() => t.size), { zone: { axis: 2, range: b.spines[side] } });
    runs.push(main);
    for (const x of bx) {
      const yb = r3(L.soffit - .15 - t.branch[1] / 2), end = side === 'north' ? 1.2 : 30.8;
      runs.push(run(L, sys, 'branch', `${side}-x${x}`, [[x, y, zm], [x, yb, zm], [x, yb, end]], [t.branch, t.branch], { parent: main.id }));
    }
    runs.push(run(L, sys, 'feed', side, [[t.feedX, y, zm], [t.feedX, y, e[1]]], [t.size], { parent: main.id, riser: 'power:riser:electrical' }));
  }
  return runs;
}

function riserRuns(b) {
  return Object.entries(b.risers).map(([key, r]) => {
    const points = [[r.at[0], 0, r.at[1]], ...b.levels.map(L => [r.at[0], L.slabTop, r.at[1]])];
    return { id: `${r.sys}:riser:${key}`, level: null, sys: r.sys, kind: 'riser', priority: RISER, fixed: true,
      points: points.map(p => p.map(r3)), sizes: b.levels.map(() => r.size), parent: null, riser: null, terminal: null };
  });
}

export const SPECIALISTS = [
  { id: 'ductwork', design: designDuctwork },
  { id: 'fire', design: designSprinklers },
  { id: 'water', design: designWater },
  { id: 'drainage', design: (b, L) => designDrainage(b, L, L.index < b.levels.length - 1) },
  { id: 'electrical', design: designContainment },
];

/* ------------------------------------------------------------------ geometry */

function simplify(points, sizes) {
  const p = [points[0]], s = [];
  for (let i = 1; i < points.length; i++) {
    if (same(points[i], p.at(-1))) continue;
    p.push(points[i]); s.push(sizes[i - 1]);
  }
  for (let i = 1; i < p.length - 1;) {
    const a = p[i - 1], b = p[i], c = p[i + 1];
    const u = [b[0] - a[0], b[1] - a[1], b[2] - a[2]], v = [c[0] - b[0], c[1] - b[1], c[2] - b[2]];
    const cross = Math.hypot(u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]);
    if (cross <= 1e-4 * Math.hypot(...u) * Math.hypot(...v) && sameSize(s[i - 1], s[i])) { p.splice(i, 1); s.splice(i, 1); } else i++;
  }
  return { points: p, sizes: s };
}

let uid = 0;
function segmentBox(a, b, size, owner, extendA = true, extendB = true) {
  const k = axisOf(a, b), [w, h] = size, m = Math.max(w, h) / 2;
  const half = k === 1 ? [m, 0, m] : k === 0 ? [Math.min(w, h) / 2, h / 2, w / 2] : [w / 2, h / 2, Math.min(w, h) / 2];
  const min = [0, 1, 2].map(i => Math.min(a[i], b[i]) - half[i]), max = [0, 1, 2].map(i => Math.max(a[i], b[i]) + half[i]);
  // A segment that starts on its parent, or ends on its riser, stops there: no overhang into the neighbours of that joint.
  if (!extendA) { if (a[k] <= b[k]) min[k] = a[k]; else max[k] = a[k]; }
  if (!extendB) { if (b[k] >= a[k]) max[k] = b[k]; else min[k] = b[k]; }
  return { uid: ++uid, ...owner, axis: k, min, max };
}
function runElements(r, points = r.points, sizes = r.sizes, terminal = r.terminal) {
  const els = [], base = { owner: r.id, run: r, pri: r.priority, clr: SYSTEMS[r.sys].clearance };
  for (let i = 0; i < points.length - 1; i++) {
    const a = points[i], b = points[i + 1], level = r.level ?? i, k = axisOf(a, b);
    if (k !== 1 && Math.abs(b[1] - a[1]) > .02) { // sloped drainage: test in 1 m pieces
      const n = Math.ceil(dist(a, b));
      for (let j = 0; j < n; j++) {
        const p = a.map((v, q) => v + (b[q] - v) * j / n), q2 = a.map((v, q) => v + (b[q] - v) * (j + 1) / n);
        els.push(segmentBox(p, q2, sizes[i], { ...base, seg: i, level }));
      }
    } else els.push(segmentBox(a, b, sizes[i], { ...base, seg: i, level }, !(i === 0 && r.parent), !(i === points.length - 2 && r.riser)));
  }
  if (terminal?.type === 'diffuser') {
    const t = terminal.at;
    els.push({ uid: ++uid, ...base, seg: points.length - 2, level: r.level, axis: 1, plenum: true,
      min: [t[0] - .3, t[1], t[2] - .3], max: [t[0] + .3, t[1] + .2, t[2] + .3] });
  }
  return els;
}

class SpatialIndex {
  constructor(cell = 2) { this.cell = cell; this.map = new Map(); }
  keys(el, level = el.level) {
    const c = this.cell, out = [];
    for (let i = Math.floor(el.min[0] / c); i <= Math.floor(el.max[0] / c); i++)
      for (let j = Math.floor(el.min[2] / c); j <= Math.floor(el.max[2] / c); j++) out.push(level * 100000 + (i + 20) * 300 + (j + 20));
    return out;
  }
  add(el) { el.keys = this.keys(el); for (const k of el.keys) { let s = this.map.get(k); if (!s) this.map.set(k, s = new Set()); s.add(el); } }
  remove(el) { for (const k of el.keys) this.map.get(k)?.delete(el); }
  query(box, level) { const out = new Set(); for (const k of this.keys(box, level)) { const s = this.map.get(k); if (s) for (const e of s) out.add(e); } return out; }
}

function gap(a, b) {
  let g = -Infinity;
  for (let i = 0; i < 3; i++) { const s = Math.max(a.min[i] - b.max[i], b.min[i] - a.max[i]); if (s > g) g = s; }
  return g;
}
function related(a, b) {
  if (!a.run && !b.run) return true;
  if (!a.run || !b.run) { const r = a.run || b.run, o = a.run ? b : a; return r.riser === o.owner; }
  const ra = a.run, rb = b.run;
  if (ra === rb || ra.parent === rb.id || rb.parent === ra.id || ra.riser === rb.id || rb.riser === ra.id) return true;
  if (ra.riser && ra.riser === rb.riser && same(ra.points.at(-1), rb.points.at(-1))) return true;
  return Boolean(ra.parent && ra.parent === rb.parent && same(ra.points[0], rb.points[0]));
}

/* ------------------------------------------------------------------- model */

function createState(building, runs) {
  uid = 0;
  const state = { building, runs: new Map(), children: new Map(), elements: new Map(), structure: [], index: new SpatialIndex() };
  for (const L of building.levels) for (const s of structureFor(building, L)) {
    const el = { uid: ++uid, owner: s.id, run: null, pri: FIXED, clr: s.clearance ?? .025, level: s.level, min: s.min, max: s.max, structure: s };
    state.structure.push(el); state.index.add(el);
  }
  for (const r of runs) addRun(state, r);
  return state;
}
function addRun(state, r) {
  state.runs.set(r.id, r);
  if (r.parent) { if (!state.children.has(r.parent)) state.children.set(r.parent, []); state.children.get(r.parent).push(r.id); }
  index(state, r);
}
function index(state, r) {
  for (const el of state.elements.get(r.id) || []) state.index.remove(el);
  const els = runElements(r);
  for (const el of els) state.index.add(el);
  state.elements.set(r.id, els);
}
const childrenOf = (state, r) => (state.children.get(r.id) || []).map(id => state.runs.get(id));

function clashBetween(a, b) {
  const clr = Math.max(a.clr, b.clr), g = gap(a, b);
  return g < clr - 1e-4 ? { hard: g < -TOL, gap: g } : null;
}

/** The reviewer: every service element against its neighbours, one issue per pair of owners. */
export function detectIssues(state) {
  const issues = new Map();
  for (const els of state.elements.values()) for (const el of els) {
    if (el.run.kind === 'riser') continue;
    for (const n of state.index.query(el, el.level)) {
      if (n === el || (n.run && n.run.kind !== 'riser' && n.uid < el.uid) || related(el, n)) continue;
      const c = clashBetween(el, n);
      if (!c) continue;
      const key = el.owner < n.owner ? `${el.owner}|${n.owner}` : `${n.owner}|${el.owner}`;
      const prev = issues.get(key);
      if (!prev || (c.hard && !prev.hard) || (c.hard === prev.hard && c.gap < prev.gap)) issues.set(key, { key, a: el, b: n, ...c, level: el.level });
    }
  }
  return [...issues.values()];
}

function moverOf(issue) {
  const movable = el => el.run && !el.run.fixed && el.run.kind !== 'riser' && el.run.sys !== 'soil';
  const [a, b] = [issue.a, issue.b];
  if (movable(a) && movable(b)) return a.pri < b.pri || (a.pri === b.pri && a.owner > b.owner) ? [a, b] : [b, a];
  if (movable(a)) return [a, b];
  if (movable(b)) return [b, a];
  return null;
}

const MAX_LATERAL = { main: .9, feed: .6, branch: .6, drop: 0 };
const MAX_OFFSET = 1.6, MAX_NUDGE = .45, MAX_HEAD_NUDGE = .3;

function trial(state, r, change) {
  const d = change.d ? [...change.d] : [0, 0, 0];
  if (!change.d) d[change.axis] = change.delta;
  let pts, sizes, terminal = r.terminal;
  const moved = new Map();
  const kids = childrenOf(state, r);
  // Connectors stay square: rise or drop first, then run across. A diagonal service is never proposed.
  const up = [0, d[1], 0];
  if (change.type === 'shift') {
    pts = r.points.map(p => add(p, d)); sizes = [...r.sizes];
    const across = [d[0], 0, d[2]];
    if (r.parent) { pts.unshift(r.points[0], add(r.points[0], change.alongFirst ? across : up)); sizes.unshift(r.sizes[0], r.sizes[0]); }
    if (r.riser) { pts.push(add(r.points.at(-1), up), r.points.at(-1)); sizes.push(r.sizes.at(-1), r.sizes.at(-1)); }
    for (const c of kids) moved.set(c, d);
  } else if (change.type === 'level') {
    // Every horizontal part of the run on one level, with one square connector at the tee and the riser.
    const y = change.y, flat = p => [p[0], y, p[2]];
    pts = r.parent ? [r.points[0], ...r.points.map(flat)] : r.points.map(flat);
    sizes = r.parent ? [r.sizes[0], r.sizes[0], ...r.sizes] : [...r.sizes];
    if (r.parent) sizes.splice(1, 1);
    if (r.riser) { pts.push(r.points.at(-1)); sizes.push(r.sizes.at(-1)); }
    for (const c of kids) moved.set(c, [0, r3(y - c.points[0][1]), 0]);
  } else if (change.type === 'nudge') {
    pts = [r.points[0], ...r.points.map(p => add(p, d))]; sizes = [r.sizes[0], ...r.sizes];
    terminal = { ...r.terminal, at: add(r.terminal.at, d), moved: add(r.terminal.moved || [0, 0, 0], d) };
  } else {
    const i = change.seg, a = r.points[i], b = r.points[i + 1], k = axisOf(a, b), n = r.points.length;
    const lo = Math.max(change.lo, Math.min(a[k], b[k])), hi = Math.min(change.hi, Math.max(a[k], b[k]));
    if (hi - lo < .1) return null;
    const fwd = b[k] >= a[k], s1 = fwd ? lo : hi, s2 = fwd ? hi : lo;
    const at = s => { const t = (s - a[k]) / (b[k] - a[k] || 1); return a.map((v, q) => r3(q === k ? s : v + (b[q] - v) * t)); };
    const A = at(s1), B = at(s2);
    const startFree = i === 0 && !r.parent && same(A, a), endFree = i === n - 2 && !r.riser && !r.terminal && same(B, b);
    if (startFree && endFree) return null;
    const mid = startFree ? [add(A, d), add(B, d), B] : endFree ? [A, add(A, d), add(B, d)] : [A, add(A, d), add(B, d), B];
    const before = r.points.slice(0, startFree ? i : i + 1), after = r.points.slice(endFree ? i + 2 : i + 1);
    pts = [...before, ...mid, ...after];
    const total = pts.length - 1, keep = r.sizes.slice(i + 1);
    sizes = [...r.sizes.slice(0, i), ...Array(total - i - keep.length).fill(r.sizes[i]), ...keep];
    for (const c of kids) {
      const p = c.points[0];
      const onSeg = [0, 1, 2].every(q => q === k || Math.abs(p[q] - a[q] - (b[q] - a[q]) * ((p[k] - a[k]) / (b[k] - a[k] || 1))) < .002);
      if (onSeg && p[k] >= lo - .002 && p[k] <= hi + .002) moved.set(c, d);
    }
  }
  const next = simplify(pts, sizes);
  const kidsNext = [...moved].map(([c, dv]) => ({ run: c, d: dv,
    ...simplify([add(c.points[0], dv), add(c.points[0], [dv[0], 0, dv[2]]), ...c.points], [c.sizes[0], c.sizes[0], ...c.sizes]) }));
  return { change, points: next.points, sizes: next.sizes, terminal, kids: kidsNext };
}

function runLength(points) { let s = 0; for (let i = 0; i < points.length - 1; i++) s += dist(points[i], points[i + 1]); return s; }

function highOwners(state, r, els) {
  const out = new Set();
  for (const el of els) for (const n of state.index.query(el, el.level)) {
    if (n.owner === r.id || n.run?.parent === r.id || n.pri < r.priority || related(el, n)) continue;
    if (clashBetween(el, n)) out.add(n.owner);
  }
  return out;
}

function evaluate(state, r, t, target, before = highOwners(state, r, state.elements.get(r.id))) {
  const L = state.building.levels[r.level], els = runElements(r, t.points, t.sizes, t.terminal);
  for (const el of els) {
    if (el.min[1] < L.ceiling - TOL || el.max[1] > L.soffit + TOL) return null;
    if (el.min[0] < .4 || el.max[0] > 63.6 || el.min[2] < .4 || el.max[2] > 31.6) return null;
  }
  if (r.zone) { const { axis, range } = r.zone; for (const el of els) if (el.min[axis] < range[0] - TOL || el.max[axis] > range[1] + TOL) return null; }
  const low = new Set(), high = new Set(), kidHigh = new Set(), kidLow = new Set();
  for (const el of els) for (const n of state.index.query(el, el.level)) {
    if (n.owner === r.id || related(el, n) || n.run?.parent === r.id) continue;
    if (!clashBetween(el, n)) continue;
    if (n.pri >= r.priority) {
      // Never trade one clash for a new one with something that outranks this run.
      if (n.owner === target || !before.has(n.owner)) return null;
      high.add(n.owner);
    } else low.add(n.owner);
  }
  if (low.has(target)) return null;
  for (const k of t.kids) for (const [p, q] of [[add(k.run.points[0], k.d), add(k.run.points[0], [k.d[0], 0, k.d[2]])], [add(k.run.points[0], [k.d[0], 0, k.d[2]]), k.run.points[0]]]) {
    if (same(p, q)) continue;
    const con = segmentBox(p, q, k.run.sizes[0], { owner: k.run.id, run: k.run, pri: k.run.priority, clr: SYSTEMS[k.run.sys].clearance, level: k.run.level });
    if (con.min[1] < L.ceiling - TOL || con.max[1] > L.soffit + TOL) return null;
    for (const n of state.index.query(con, con.level)) {
      if (n.owner === r.id || n.owner === k.run.id || related(con, n)) continue;
      if (!clashBetween(con, n)) continue;
      (n.pri >= k.run.priority ? kidHigh : kidLow).add(`${k.run.id}|${n.owner}`);
    }
  }
  const added = runLength(t.points) - runLength(r.points) + t.kids.reduce((s, k) => s + runLength(k.points) - runLength(k.run.points), 0);
  const fittings = t.points.length - r.points.length + t.kids.reduce((s, k) => s + k.points.length - k.run.points.length, 0);
  return { score: high.size * 6 + low.size * 4 + kidHigh.size * 3 + kidLow.size + Math.max(0, added) + Math.max(0, fittings) * .25, low: low.size };
}

/** Nearest clear offsets for some of a run's horizontal segments, moving together along one axis.
 * Blocking comes only from elements the run must give way to (equal or higher priority). */
function slotDeltas(state, r, segs, axis, maxAbs, ignore = new Set()) {
  const L = state.building.levels[r.level], kids = new Set(state.children.get(r.id) || []);
  const blocked = [];
  let lo = -maxAbs, hi = maxAbs;
  const boxes = [];
  for (const s of segs) {
    const el = segmentBox(s.a, s.b, s.size, { owner: r.id, run: r, pri: r.priority, clr: SYSTEMS[r.sys].clearance, level: r.level });
    const hs = (el.max[axis] - el.min[axis]) / 2, c = (el.min[axis] + el.max[axis]) / 2;
    if (axis === 1) { lo = Math.max(lo, L.ceiling + hs - c); hi = Math.min(hi, L.soffit - hs - c); }
    else {
      const edge = axis === 0 ? 63.6 : 31.6;
      lo = Math.max(lo, .4 + hs - c); hi = Math.min(hi, edge - hs - c);
      if (r.zone?.axis === axis) { lo = Math.max(lo, r.zone.range[0] + hs - c); hi = Math.min(hi, r.zone.range[1] - hs - c); }
    }
    boxes.push({ el, hs, c });
  }
  if (!(lo <= hi)) return [];
  for (const { el, hs, c } of boxes) {
    const q = { min: [...el.min], max: [...el.max] };
    q.min[axis] = c + lo - hs - .2; q.max[axis] = c + hi + hs + .2;
    for (const n of state.index.query(q, el.level)) {
      if (n.owner === r.id || kids.has(n.owner) || ignore.has(n.owner) || n.pri < r.priority || related(el, n)) continue;
      const cl = Math.max(el.clr, n.clr) + .005;
      let overlaps = true;
      for (let o = 0; o < 3; o++) if (o !== axis && Math.max(el.min[o] - n.max[o], n.min[o] - el.max[o]) >= cl - 1e-4) overlaps = false;
      if (overlaps) blocked.push([n.min[axis] - cl - hs - c, n.max[axis] + cl + hs - c]);
    }
  }
  blocked.sort((p, q) => p[0] - q[0]);
  const merged = [];
  for (const b of blocked) if (merged.length && b[0] <= merged.at(-1)[1]) merged.at(-1)[1] = Math.max(merged.at(-1)[1], b[1]); else merged.push([...b]);
  const free = v => v >= lo - 1e-9 && v <= hi + 1e-9 && !merged.some(([s, e]) => v > s + 1e-9 && v < e - 1e-9);
  const hit = merged.find(([s, e]) => 0 > s && 0 < e);
  const out = [];
  if (hit) { if (free(hit[0])) out.push(hit[0]); if (free(hit[1])) out.push(hit[1]); }
  // Further clear levels: the edges of every gap, nearest first.
  const edges = merged.flatMap(([s, e]) => [s, e]).concat([lo, hi]).filter(free).sort((p, q) => Math.abs(p) - Math.abs(q));
  for (const v of edges) if (out.length < 4 && !out.some(w => Math.abs(w - v) < .005)) out.push(v);
  return out.map(v => r3(v)).filter(v => Math.abs(v) > .001);
}

function candidatesFor(state, r, el, o, before = new Set()) {
  const out = candidatesNear(r, el, o), ignore = new Set([...before].filter(id => id !== o.owner));
  if (r.kind === 'drop') return out;
  const horizontal = [];
  for (let i = 0; i < r.points.length - 1; i++) if (axisOf(r.points[i], r.points[i + 1]) !== 1) horizontal.push({ i, a: r.points[i], b: r.points[i + 1], size: r.sizes[i] });
  if (!horizontal.length) return out;
  for (const delta of slotDeltas(state, r, horizontal, 1, 2, ignore)) out.push({ type: 'shift', axis: 1, delta });
  const longest = horizontal.reduce((p, q) => dist(q.a, q.b) > dist(p.a, p.b) ? q : p), y0 = (longest.a[1] + longest.b[1]) / 2;
  const flat = horizontal.map(s => ({ ...s, a: [s.a[0], y0, s.a[2]], b: [s.b[0], y0, s.b[2]] }));
  if (horizontal.some(s => Math.abs(s.a[1] - y0) > .002 || Math.abs(s.b[1] - y0) > .002)) out.push({ type: 'level', y: r3(y0) });
  for (const delta of slotDeltas(state, r, flat, 1, 2, ignore)) out.push({ type: 'level', y: r3(y0 + delta) });
  const main = horizontal.reduce((p, q) => dist(q.a, q.b) > dist(p.a, p.b) ? q : p), j = 2 - axisOf(main.a, main.b);
  const reach = MAX_LATERAL[r.kind];
  if (reach) {
    const lateral = slotDeltas(state, r, horizontal, j, reach, ignore);
    for (const delta of lateral) out.push({ type: 'shift', axis: j, delta });
    // Boxed in on two sides: step sideways, then look for a clear level from there.
    const steps = [...new Set([...lateral, .05, -.05, .12, -.12, .25, -.25, .45, -.45, .7, -.7].filter(v => Math.abs(v) <= reach).map(r3))];
    for (const dj of steps) {
      const moved = horizontal.map(s => { const v = [0, 0, 0]; v[j] = dj; return { ...s, a: add(s.a, v), b: add(s.b, v) }; });
      for (const dy of slotDeltas(state, r, moved, 1, 2, ignore).slice(0, 2)) {
        const d = [0, dy, 0]; d[j] = dj;
        out.push({ type: 'shift', d });
        if (r.parent) out.push({ type: 'shift', d, alongFirst: true });
      }
    }
  }
  // Local offsets on the clashing segment, around this obstacle only.
  let seg = el.seg;
  if (axisOf(r.points[seg], r.points[seg + 1]) === 1) seg = horizontal.find(s => s.i === seg + 1 || s.i === seg - 1)?.i ?? -1;
  if (seg >= 0) {
    const a = r.points[seg], b = r.points[seg + 1], k = axisOf(a, b), [w, h] = r.sizes[seg];
    const c = Math.max(el.clr, o.clr) + .01, m = Math.max(w, h) / 2 + .03;
    const lo = Math.max(o.min[k] - c - m, Math.min(a[k], b[k])), hi = Math.min(o.max[k] + c + m, Math.max(a[k], b[k]));
    if (hi - lo >= .1) {
      const at = s => { const t = (s - a[k]) / (b[k] - a[k] || 1); return a.map((v, q) => q === k ? s : v + (b[q] - v) * t); };
      const piece = [{ a: at(lo), b: at(hi), size: r.sizes[seg] }];
      for (const delta of slotDeltas(state, r, piece, 1, 2, ignore)) out.push({ type: 'dogleg', seg, axis: 1, delta, lo: o.min[k] - c - m, hi: o.max[k] + c + m });
      for (const delta of slotDeltas(state, r, piece, 2 - k, MAX_OFFSET, ignore)) out.push({ type: 'dogleg', seg, axis: 2 - k, delta, lo: o.min[k] - c - m, hi: o.max[k] + c + m });
    }
  }
  return out;
}

function candidatesNear(r, el, o) {
  const out = [], c = Math.max(el.clr, o.clr) + .01;
  if (r.kind === 'drop') {
    const [w] = r.sizes[0], diffuser = r.terminal?.type === 'diffuser', half = diffuser ? .3 : w / 2, t = r.terminal.at;
    const limit = diffuser ? MAX_NUDGE : MAX_HEAD_NUDGE;
    for (const axis of [0, 2]) for (const target of [o.max[axis] + c + half, o.min[axis] - c - half]) {
      const delta = r3(target - t[axis]), moved = [...(r.terminal.moved || [0, 0, 0])];
      moved[axis] += delta;
      const cover = r.terminal.cover;
      // A relocated head must stay inside its hazard coverage area, with a 2% margin.
      if (cover && (cover.across + Math.abs(moved[0])) * (cover.along + Math.abs(moved[2])) > cover.maxArea * .98) continue;
      if (Math.abs(moved[axis]) <= limit && Math.abs(delta) > .001) out.push({ type: 'nudge', axis, delta });
    }
    return out;
  }
  let seg = el.seg;
  if (axisOf(r.points[seg], r.points[seg + 1]) === 1) {
    // A vertical connector: work from the horizontal run next to it.
    seg = seg + 1 < r.points.length - 1 ? seg + 1 : seg - 1;
    if (seg < 0 || axisOf(r.points[seg], r.points[seg + 1]) === 1) return out;
    const a = r.points[seg], b = r.points[seg + 1], k = axisOf(a, b), j = 2 - k, [w, h] = r.sizes[seg], yc = (a[1] + b[1]) / 2;
    for (const yt of [o.min[1] - c - h / 2, o.max[1] + c + h / 2]) out.push({ type: 'shift', axis: 1, delta: r3(yt - yc) });
    const jc = (a[j] + b[j]) / 2;
    for (const t of [o.max[j] + c + w / 2, o.min[j] - c - w / 2]) { const dj = r3(t - jc); if (Math.abs(dj) <= MAX_LATERAL[r.kind]) out.push({ type: 'shift', axis: j, delta: dj }); }
    return out.filter(x => Math.abs(x.delta) > .001);
  }
  const a = r.points[seg], b = r.points[seg + 1], k = axisOf(a, b), j = 2 - k, [w, h] = r.sizes[seg];
  const m = Math.max(w, h) / 2 + .03, lo = o.min[k] - c - m, hi = o.max[k] + c + m, yc = (a[1] + b[1]) / 2;
  for (const yt of [o.min[1] - c - h / 2, o.max[1] + c + h / 2]) {
    const dy = r3(yt - yc);
    if (Math.abs(dy) < .002) continue;
    out.push({ type: 'dogleg', seg, axis: 1, delta: dy, lo, hi }, { type: 'shift', axis: 1, delta: dy });
  }
  const jc = (a[j] + b[j]) / 2;
  for (const t of [o.max[j] + c + w / 2, o.min[j] - c - w / 2]) {
    const dj = r3(t - jc);
    if (Math.abs(dj) < .002) continue;
    if (Math.abs(dj) <= MAX_LATERAL[r.kind]) out.push({ type: 'shift', axis: j, delta: dj });
    if (Math.abs(dj) <= MAX_OFFSET) out.push({ type: 'dogleg', seg, axis: j, delta: dj, lo, hi });
  }
  return out;
}

export function methodOf(change) {
  if (change.type === 'nudge') return 'moved-terminal';
  if (change.type === 'level') return 'relevelled';
  if (change.d) return change.d[0] || change.d[2] ? (change.d[1] ? 'moved-run' : 'moved-sideways') : change.d[1] < 0 ? 'lowered-run' : 'raised-run';
  if (change.axis === 1) return change.type === 'shift' ? (change.delta < 0 ? 'lowered-run' : 'raised-run') : (change.delta < 0 ? 'dropped-under' : 'rose-over');
  return change.type === 'shift' ? 'moved-sideways' : 'offset-around';
}
export const METHODS = {
  'dropped-under': 'Dropped under', 'rose-over': 'Rose over', 'lowered-run': 'Lowered whole run', 'raised-run': 'Raised whole run',
  'moved-sideways': 'Moved sideways', 'relevelled': 'Re-levelled whole run', 'moved-run': 'Moved down and sideways', 'offset-around': 'Offset around', 'moved-terminal': 'Moved a head or diffuser',
};

function apply(state, r, t) {
  r.points = t.points; r.sizes = t.sizes; r.terminal = t.terminal; index(state, r);
  const changed = [{ id: r.id, points: r.points, sizes: r.sizes, terminal: r.terminal }];
  for (const k of t.kids) { k.run.points = k.points; k.run.sizes = k.sizes; index(state, k.run); changed.push({ id: k.run.id, points: k.points, sizes: k.sizes, terminal: k.run.terminal }); }
  return changed;
}

function currentClash(state, r, owner) {
  let best = null;
  for (const el of state.elements.get(r.id)) for (const n of state.index.query(el, el.level)) {
    if (n.owner !== owner || related(el, n)) continue;
    const c = clashBetween(el, n);
    if (c && (!best || (c.hard && !best.hard) || (c.hard === best.hard && c.gap < best.gap))) best = { el, n, ...c };
  }
  return best;
}

const disciplineOf = el => el.run ? SYSTEMS[el.run.sys].discipline : 'structure';
const pairKey = (a, b) => [disciplineOf(a), disciplineOf(b)].sort().join('|');
const centreOf = (a, b) => [0, 1, 2].map(i => r3((Math.max(a.min[i], b.min[i]) + Math.min(a.max[i], b.max[i])) / 2));
function issueRecord(is) {
  const ownerLabel = el => el.run ? el.run.id : el.structure.label;
  return { key: is.key, level: is.level, hard: is.hard, gap: r3(is.gap), at: centreOf(is.a, is.b),
    a: is.a.owner, b: is.b.owner, aLabel: ownerLabel(is.a), bLabel: ownerLabel(is.b), pair: pairKey(is.a, is.b) };
}

/* ------------------------------------------------------------- the loop */

export function designBuilding(building = syntheticBuilding()) {
  const runs = [...riserRuns(building)];
  const bySpecialist = {};
  for (const s of SPECIALISTS) {
    const mine = building.levels.flatMap(L => s.design(building, L));
    bySpecialist[s.id] = mine.length; runs.push(...mine);
  }
  return { runs, bySpecialist };
}

const clone = r => ({ ...r, points: r.points.map(p => [...p]), sizes: r.sizes.map(s => [...s]), terminal: r.terminal && { ...r.terminal, at: [...r.terminal.at] } });

/** Run the whole study. Deterministic: the same building gives the same result. */
export function runBuildingCoordination({ maxRounds = BUILDING_LIMITS.maxRounds } = {}) {
  const building = syntheticBuilding(), { runs, bySpecialist } = designBuilding(building);
  const initial = runs.map(clone), state = createState(building, runs);
  const rounds = [], seen = new Set();
  const rounds_ = Math.max(1, Math.min(20, maxRounds | 0));
  for (let round = 1; round <= rounds_ + 1; round++) {
    const issues = detectIssues(state);
    for (const is of issues) seen.add(is.key);
    const entry = { round, issues: issues.map(issueRecord), found: summarizeIssues(issues), fixes: [], changes: [], unresolved: 0 };
    rounds.push(entry);
    if (!issues.length || round > rounds_) break;
    const byMover = new Map();
    for (const is of issues) {
      const m = moverOf(is);
      if (!m) { entry.unresolved++; continue; }
      const [mine, other] = m;
      if (!byMover.has(mine.run)) byMover.set(mine.run, []);
      byMover.get(mine.run).push({ is, other: other.owner, otherPri: other.pri });
    }
    const movers = [...byMover].sort(([a], [b]) => b.priority - a.priority || (a.id < b.id ? -1 : 1));
    for (const [r, list] of movers) {
      list.sort((x, y) => Number(y.is.hard) - Number(x.is.hard) || y.otherPri - x.otherPri || (x.other < y.other ? -1 : 1));
      let fixes = 0;
      for (const { other } of list) {
        if (fixes >= BUILDING_LIMITS.fixesPerRun) { entry.unresolved++; continue; }
        const now = currentClash(state, r, other);
        if (!now) continue;
        let best = null;
        const before = highOwners(state, r, state.elements.get(r.id));
        for (const change of candidatesFor(state, r, now.el, now.n, before)) {
          const t = trial(state, r, change);
          if (!t) continue;
          const v = evaluate(state, r, t, other, before);
          if (v && (!best || v.score < best.v.score)) best = { t, v };
        }
        if (!best) { entry.unresolved++; continue; }
        entry.changes.push(...apply(state, r, best.t));
        entry.fixes.push({ run: r.id, discipline: SYSTEMS[r.sys].discipline, method: methodOf(best.t.change), against: other, level: r.level });
        fixes++;
      }
    }
  }
  const last = rounds.at(-1), remaining = last.issues;
  const quantities = buildingQuantities(state);
  const checks = reviewRules(state);
  return {
    schema: BUILDING_SCHEMA,
    study: { building: building.label, synthetic: true, agents: 'rule-based', note: building.note,
      method: 'Five rule-based specialists design independently. A rule-based reviewer finds clashes. Each clash goes to the specialist whose element has lower priority, which tries local offsets, run moves and terminal moves and keeps the cheapest one that clears every higher-priority element.' },
    building, specialists: SPECIALISTS.map(s => ({ id: s.id, ...DISCIPLINES[s.id], runs: bySpecialist[s.id] })),
    priority: PRIORITY_ORDER,
    rounds: rounds.map(r => ({ round: r.round, found: r.found, fixes: summarizeFixes(r.fixes), fixed: r.fixes.length, unresolved: r.unresolved, issues: r.issues,
      moves: r.fixes.map(f => ({ run: f.run, discipline: f.discipline, method: f.method, against: f.against })), changes: r.changes })),
    iterations: rounds.filter(r => r.fixes.length).length,
    conflicts: { raised: seen.size, open: remaining.length, resolved: seen.size - remaining.length, firstRound: rounds[0].issues.length },
    clean: remaining.length === 0,
    initial, final: [...state.runs.values()].map(clone), structure: state.structure.map(s => ({ ...s.structure })),
    quantities, checks,
  };
}

function summarizeIssues(issues) {
  const byPair = {}, byLevel = {};
  let hard = 0;
  for (const is of issues) { if (is.hard) hard++; const k = pairKey(is.a, is.b); byPair[k] = (byPair[k] || 0) + 1; byLevel[is.level] = (byLevel[is.level] || 0) + 1; }
  return { total: issues.length, hard, clearance: issues.length - hard, byPair, byLevel };
}
function summarizeFixes(fixes) {
  const byDiscipline = {}, byMethod = {};
  for (const f of fixes) { byDiscipline[f.discipline] = (byDiscipline[f.discipline] || 0) + 1; byMethod[f.method] = (byMethod[f.method] || 0) + 1; }
  return { byDiscipline, byMethod };
}

/* ---------------------------------------------------------- quantities */

/** The drawable parts of one run. buildingQuantities counts exactly these and the 3D view draws exactly these,
 * so the component count on screen and the instances in the model cannot drift apart.
 * Segments are straight lengths between fittings; a hanger is a rod from the top of a horizontal length to the slab
 * (one per started hanger spacing) or, on a riser, a clamp at each intermediate floor. */
export function runParts(r, building) {
  const riser = r.kind === 'riser', soffit = riser ? null : building.levels[r.level].soffit;
  const parts = { segments: [], fittings: [], terminals: [], hangers: [] };
  const diameter = i => Math.max(r.sizes[i][0], r.sizes[i][1]);
  // Half the cross-section of length i, by axis: what a fitting must cover where that length ends.
  const section = i => { const [w, h] = r.sizes[i], k = axisOf(r.points[i], r.points[i + 1]); return k === 0 ? [0, h / 2, w / 2] : k === 2 ? [w / 2, h / 2, 0] : [w / 2, 0, h / 2]; };
  const cover = (...ks) => [0, 1, 2].map(q => Math.max(...ks.map(k => section(k)[q])));
  for (let i = 0; i < r.points.length - 1; i++) {
    const a = r.points[i], b = r.points[i + 1], [w, h] = r.sizes[i], len = dist(a, b), level = riser ? i : r.level;
    parts.segments.push({ a, b, w, h, len, axis: axisOf(a, b), level });
    if (!riser && axisOf(a, b) !== 1 && r.kind !== 'drop' && len >= .3) {
      const n = Math.ceil(len / SYSTEMS[r.sys].hanger);
      for (let k = 0; k < n; k++) {
        const t = (k + .5) / n;
        parts.hangers.push({ at: [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t + h / 2, a[2] + (b[2] - a[2]) * t], to: soffit, level });
      }
    }
    if (i > 0) {
      const p = r.points[i - 1], u = [a[0] - p[0], a[1] - p[1], a[2] - p[2]], v = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
      const dot = (u[0] * v[0] + u[1] * v[1] + u[2] * v[2]) / (Math.hypot(...u) * Math.hypot(...v));
      parts.fittings.push({ type: dot > .9999 ? 'reducer' : 'elbow', at: a, d: Math.max(diameter(i - 1), diameter(i)), half: cover(i - 1, i), level });
    }
  }
  if (riser) for (let i = 1; i < r.points.length - 1; i++) parts.hangers.push({ at: r.points[i], to: null, level: i, w: r.sizes[i][0], h: r.sizes[i][1] });
  if (r.parent) parts.fittings.push({ type: 'tee', at: r.points[0], d: diameter(0), half: cover(0), level: r.level });
  else if (r.riser) parts.fittings.push({ type: 'tee', at: r.points.at(-1), d: diameter(r.sizes.length - 1), half: cover(r.sizes.length - 1), level: r.level });
  if (r.terminal?.type === 'head' || r.terminal?.type === 'diffuser') parts.terminals.push({ type: r.terminal.type, at: r.terminal.at, level: r.level });
  if (r.kind === 'fixture') parts.terminals.push({ type: 'fixture', at: r.points.at(-1), d: diameter(r.sizes.length - 1), level: r.level });
  return parts;
}

/** Every drawable part in a set of runs, tagged with its run, system and level, for the 3D and plan views. */
export function buildingScene(building, runs) {
  const out = { segments: [], fittings: [], terminals: [], hangers: [] };
  for (const r of runs) {
    const parts = runParts(r, building);
    for (const key of Object.keys(out)) for (const part of parts[key]) { part.id = r.id; part.sys = r.sys; part.kind = r.kind; out[key].push(part); }
  }
  return out;
}

export function buildingQuantities(state) {
  const sys = {}, terminals = { heads: 0, diffusers: 0, fixtures: 0 }, fittings = { elbows: 0, tees: 0, reducers: 0 };
  let segments = 0, hangers = 0, risers = 0;
  for (const key of Object.keys(SYSTEMS)) sys[key] = { length: 0, segments: 0, hangers: 0 };
  for (const r of state.runs.values()) {
    const s = sys[r.sys], parts = runParts(r, state.building);
    if (r.kind === 'riser') risers++;
    for (const seg of parts.segments) { s.length += seg.len; s.segments++; segments++; }
    s.hangers += parts.hangers.length; hangers += parts.hangers.length;
    for (const f of parts.fittings) fittings[`${f.type}s`]++;
    for (const t of parts.terminals) terminals[t.type === 'head' ? 'heads' : t.type === 'diffuser' ? 'diffusers' : 'fixtures']++;
  }
  for (const s of Object.values(sys)) s.length = r3(s.length);
  const sum = keys => r3(keys.reduce((t, k) => t + sys[k].length, 0));
  const fittingCount = fittings.elbows + fittings.tees + fittings.reducers, terminalCount = terminals.heads + terminals.diffusers + terminals.fixtures;
  return {
    systems: sys, segments, fittings: { ...fittings, total: fittingCount }, terminals, hangers, risers,
    components: segments + fittingCount + terminalCount + hangers,
    componentsDefinition: 'Straight duct, pipe and tray lengths between fittings, plus fittings (elbows, tees, reducers), heads, diffusers, fixture connections and hangers.',
    lengths: { pipe: sum(['sprinkler', 'cold', 'hot', 'soil']), duct: sum(['supply']), tray: sum(['power', 'data']), total: sum(Object.keys(SYSTEMS)) },
  };
}

/* ----------------------------------------------------- reviewer rule checks */

function reviewRules(state) {
  const b = state.building, checks = [];
  let outside = 0;
  for (const els of state.elements.values()) for (const el of els) {
    if (el.run.kind === 'riser') continue;
    const L = b.levels[el.level];
    if (el.min[1] < L.ceiling - TOL || el.max[1] > L.soffit + TOL) outside++;
  }
  checks.push({ id: 'void', label: 'Services stay between ceiling and slab', passed: outside === 0, detail: `${outside} elements outside the ceiling void.` });
  let falls = 0, drainageSegments = 0, minSlope = Infinity;
  for (const r of state.runs.values()) if (r.sys === 'soil' && r.slope) {
    for (let i = 0; i < r.points.length - 1; i++) {
      const [a, c] = r.flowTo === 'start' ? [r.points[i + 1], r.points[i]] : [r.points[i], r.points[i + 1]];
      const run_ = Math.hypot(c[0] - a[0], c[2] - a[2]); if (run_ < .05) continue;
      const slope = (a[1] - c[1]) / run_; drainageSegments++; minSlope = Math.min(minSlope, slope / r.slope);
      if (slope < r.slope * .99) falls++;
    }
  }
  checks.push({ id: 'falls', label: 'Drainage falls toward its stack at its design slope', passed: falls === 0,
    detail: `${drainageSegments} drainage lengths checked, ${falls} below 1:80 (soil) or 1:40 (waste).` });
  let fast = 0, ducts = 0, peak = 0;
  for (const r of state.runs.values()) if (r.sys === 'supply' && DUCT_VELOCITY[r.kind]) for (const [w, h, q] of r.sizes) {
    const v = q / (w * h); ducts++; peak = Math.max(peak, v); if (v > DUCT_VELOCITY[r.kind] + 1e-6) fast++;
  }
  checks.push({ id: 'velocity', label: 'Duct air speed within 6 m/s (mains) and 4 m/s (branches)', passed: fast === 0,
    detail: `${ducts} duct sizes checked, fastest ${peak.toFixed(2)} m/s.` });
  let wide = 0, largest = 0, headsChecked = 0, worstArea = 0, over = 0;
  for (const L of b.levels) {
    const ft = FLOOR_TYPES[L.type], lines = new Map(), sx = 64 / Math.ceil(64 / ft.headSpacing), sz = 32 / Math.ceil(32 / ft.headSpacing);
    const nearX = g => g <= sx * 1.5 + .7 ? g : 0, nearZ = g => g <= sz * 1.5 ? g : 0;
    for (const r of state.runs.values()) if (r.level === L.index && r.terminal?.type === 'head') {
      const key = r.terminal.line;
      if (!lines.has(key)) lines.set(key, { x: key, heads: [] });
      lines.get(key).heads.push(r.terminal.at);
      headsChecked++;
    }
    const xs = [...new Set([...lines.values()].map(l => l.x))].sort((p, q) => p - q);
    for (const l of lines.values()) {
      const hs = l.heads.sort((p, q) => p[2] - q[2]), i = xs.indexOf(l.x);
      for (let k = 0; k < hs.length; k++) {
        // Neighbours across a core, shaft or plant room are not spacing: walls interrupt the line there.
        const x = hs[k][0], across = Math.max(i > 0 ? nearX(x - xs[i - 1]) : 0, i < xs.length - 1 ? nearX(xs[i + 1] - x) : 0) || sx;
        const along = Math.max(k > 0 ? nearZ(hs[k][2] - hs[k - 1][2]) : 0, k < hs.length - 1 ? nearZ(hs[k + 1][2] - hs[k][2]) : 0) || sz;
        const s = Math.max(along, across), area = along * across / ft.maxArea;
        largest = Math.max(largest, s); worstArea = Math.max(worstArea, area);
        if (s > MAX_HEAD_SPACING + 1e-6) wide++;
        if (area > 1 + 1e-6) over++;
      }
    }
  }
  checks.push({ id: 'heads', label: 'Sprinkler heads within 4.6 m of their neighbours and inside their coverage area', passed: wide === 0 && over === 0,
    detail: `${headsChecked} heads checked, widest spacing ${largest.toFixed(2)} m (${wide} over 4.6 m). Coverage peaks at ${Math.round(worstArea * 100)}% of the hazard limit (${over} heads over).` });
  let schedule = 0, pipes = 0;
  for (const r of state.runs.values()) if (r.sys === 'sprinkler' && (r.kind === 'branch' || r.kind === 'main')) {
    const L = b.levels[r.level], table = SCHEDULE[FLOOR_TYPES[L.type].hazard];
    for (const [od, , n] of r.sizes) { pipes++; if (table.find(([max]) => n <= max)[2] > od + 1e-9) schedule++; }
  }
  checks.push({ id: 'schedule', label: 'Sprinkler pipe sizes match the pipe-schedule table', passed: schedule === 0,
    detail: `${pipes} pipe sizes checked, ${schedule} undersized. A pipe schedule is illustrative, not a hydraulic calculation.` });
  return checks;
}

/* ------------------------------------------------------------- playback */

/** Geometry as it stood at the start of a round (round 1 is the specialists' first designs). */
export function buildingStateAt(result, round) {
  const byId = new Map(result.initial.map(r => [r.id, r]));
  const out = new Map(byId);
  for (const entry of result.rounds) {
    if (entry.round >= round) break;
    for (const c of entry.changes) out.set(c.id, { ...out.get(c.id), points: c.points, sizes: c.sizes, terminal: c.terminal });
  }
  return [...out.values()];
}

/** Compact record for export and for an optional AI reviewer. No geometry beyond issue points. */
export function buildingSummary(result) {
  const q = result.quantities;
  return {
    schema: 'brainsnn.building-coordination-summary.v1', building: result.building.label, synthetic: true, agents: 'rule-based',
    levels: result.building.levels.map(L => ({ id: L.id, type: L.type, ceiling: L.ceiling, soffit: L.soffit, void: r3(L.soffit - L.ceiling) })),
    priority: result.priority, iterations: result.iterations, conflicts: result.conflicts, clean: result.clean,
    rounds: result.rounds.map(r => ({ round: r.round, found: r.found.total, hard: r.found.hard, clearance: r.found.clearance, byPair: r.found.byPair, fixed: r.fixed, unresolved: r.unresolved, methods: r.fixes.byMethod })),
    quantities: { components: q.components, segments: q.segments, fittings: q.fittings, terminals: q.terminals, hangers: q.hangers, risers: q.risers, lengths: q.lengths,
      systems: Object.fromEntries(Object.entries(q.systems).map(([k, v]) => [k, { length: v.length, segments: v.segments }])) },
    checks: result.checks.map(c => ({ id: c.id, passed: c.passed, detail: c.detail })),
    open: result.rounds.at(-1).issues.slice(0, 40).map(i => ({ key: i.key, level: i.level, hard: i.hard, pair: i.pair, a: i.aLabel, b: i.bLabel })),
  };
}

/* -------------------------------------------------------------- exports */

// Text that starts like a formula is prefixed so a spreadsheet shows it rather than evaluating it. Numbers stay numbers.
const csvCell = v => {
  let t = String(v ?? '');
  if (typeof v === 'string' && /^[=+\-@\t\r]/.test(t)) t = `'${t}`;
  return /[",\n\r]/.test(t) ? `"${t.replace(/"/g, '""')}"` : t;
};
const csv = rows => rows.map(row => row.map(csvCell).join(',')).join('\r\n') + '\r\n';

/** Every clash the reviewer raised, one row per round it was seen in. */
export function buildingIssuesCSV(result) {
  const rows = [['round', 'level', 'severity', 'gap_m', 'disciplines', 'element_a', 'element_b', 'x', 'y', 'z', 'still_open']];
  const open = new Set(result.rounds.at(-1).issues.map(i => i.key));
  for (const r of result.rounds) for (const i of r.issues)
    rows.push([r.round, result.building.levels[i.level]?.id ?? i.level, i.hard ? 'hard' : 'clearance', i.gap, i.pair, i.aLabel, i.bLabel, ...i.at, open.has(i.key) ? 'yes' : 'no']);
  return csv(rows);
}

/** Quantities by system, then totals, with the definition of a component. */
export function buildingQuantitiesCSV(result) {
  const q = result.quantities, rows = [['system', 'discipline', 'length_m', 'straight_lengths', 'hangers']];
  for (const [key, s] of Object.entries(q.systems)) rows.push([SYSTEMS[key].label, DISCIPLINES[SYSTEMS[key].discipline].label, s.length, s.segments, s.hangers]);
  rows.push([], ['total', 'count']);
  rows.push(['components', q.components], ['straight lengths', q.segments], ['elbows', q.fittings.elbows], ['tees', q.fittings.tees], ['reducers', q.fittings.reducers],
    ['sprinkler heads', q.terminals.heads], ['diffusers', q.terminals.diffusers], ['fixture connections', q.terminals.fixtures], ['hangers and riser clamps', q.hangers],
    ['pipe length m', q.lengths.pipe], ['duct length m', q.lengths.duct], ['tray length m', q.lengths.tray]);
  rows.push([], ['note', `${result.building.note} ${q.componentsDefinition}`]);
  return csv(rows);
}

/* ------------------------------------------------ optional AI review */

export const BUILDING_REVIEW_SCHEMA = 'brainsnn.building-review.v1';
/** The AI reviewers read the summary only. They comment; they never change the model or its counts. */
export const BUILDING_REVIEWERS = Object.freeze({
  geometry: { label: 'Geometry reviewer', focus: 'Inspect the clash counts per round, the discipline pairs that clashed, the methods used and anything left open. Say what axis-aligned envelopes cannot judge: round pipes tested as squares, no insulation, no access or maintenance zones, no real fitting radii.' },
  systems: { label: 'Systems reviewer', focus: 'Inspect the rule checks: ceiling void, drainage falls, duct air speed, sprinkler spacing and coverage, and the pipe schedule. Name what a real design still needs that this study does not do, such as hydraulic calculation, pressure drop, electrical loads, acoustics and access.' },
  evidence: { label: 'Evidence reviewer', focus: 'Separate what is synthetic, what is computed from the geometry and what is assumed. Flag any wording a reader could mistake for a real project, code compliance, a hydraulic calculation or AI agents doing the design.' },
});

function reviewFail(message) { throw Error(`Invalid building review: ${message}`); }
const reviewText = (value, max, what) => {
  if (typeof value !== 'string' || !value.trim() || value.length > max) reviewFail(`${what} must be text up to ${max} characters.`);
  return value.trim();
};

/** Bounds and references for one reviewer's JSON, checked against the summary it was given. */
export function validateBuildingCritique(summary, raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) reviewFail('expected an object.');
  if (JSON.stringify(raw).length > 32 * 1024) reviewFail('the review is larger than 32 KB.');
  const keys = ['summary', 'findings', 'needsRevision'];
  if (Object.keys(raw).length !== keys.length || keys.some(k => !Object.hasOwn(raw, k))) reviewFail('use exactly summary, findings and needsRevision.');
  if (typeof raw.needsRevision !== 'boolean') reviewFail('needsRevision must be true or false.');
  if (!Array.isArray(raw.findings) || raw.findings.length > 12) reviewFail('findings must be a list of up to 12.');
  const rounds = new Set(summary.rounds.map(r => r.round)), checks = new Set(summary.checks.map(c => c.id));
  const findings = raw.findings.map(f => {
    if (!f || typeof f !== 'object' || Array.isArray(f)) reviewFail('each finding must be an object.');
    const fk = ['severity', 'message', 'rounds', 'checks'];
    if (Object.keys(f).length !== fk.length || fk.some(k => !Object.hasOwn(f, k))) reviewFail('a finding uses exactly severity, message, rounds and checks.');
    if (!['info', 'warning', 'blocker'].includes(f.severity)) reviewFail('severity must be info, warning or blocker.');
    if (!Array.isArray(f.rounds) || f.rounds.length > 12 || f.rounds.some(n => !rounds.has(n))) reviewFail('rounds must name rounds in this study.');
    if (!Array.isArray(f.checks) || f.checks.length > 8 || f.checks.some(c => !checks.has(c))) reviewFail('checks must name checks in this study.');
    return { severity: f.severity, message: reviewText(f.message, 500, 'A finding'), rounds: [...new Set(f.rounds)], checks: [...new Set(f.checks)] };
  });
  return { summary: reviewText(raw.summary, 1200, 'The summary'), findings, needsRevision: raw.needsRevision || findings.some(f => f.severity === 'blocker') };
}
