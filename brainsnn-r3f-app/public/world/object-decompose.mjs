/** Local, unverified proposals. Keep the original scan and use the workshop
 * for objects that should be joined, split or kept despite low support. */
import {MAX_FILE_BYTES, STRIDE, alignToFloor, fitFloorPlane, floorAlong, parseVisualAsset} from './visual-geometry.mjs';
import {MAX_PORTABLE_BYTES, portableSamples, readPortableObject} from './portable-object.mjs';
import {objectifySha256} from './objectify-core.mjs';
import {SCENE_SCHEMA, validateScene} from './object-scene.mjs';

const axes = [0, 1, 2];
const MAX_OBJECTS = 160;
// One isolated occupied cell needs at most 8 vertices and 12 triangles.
const CELL_BUDGET = 18000;
const LOCAL_COLOR_DISTANCE2 = .26**2;
const SEED_COLOR_DISTANCE2 = .38**2;
const cleanName = text => text.replace(/[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/gu, '').trim().slice(0, 100);
const extent = (rows, axis, min = true) => rows.reduce(
  (bound, row) => min ? Math.min(bound, row[axis]) : Math.max(bound, row[axis]), min ? Infinity : -Infinity);

// Avoid deleting the base of a cluster of chairs as if it were a floor. A low
// plane must have broad support across the room and objects above it.
function separateFloor(rows, gap) {
  const sample = rows.filter((_, i) => i % Math.ceil(rows.length / 6000) === 0);
  const fitted = fitFloorPlane(sample, 80);
  const plane = fitted?.normal[1] > .999 ? floorAlong(sample, [0, 1, 0], fitted.tolerance) : fitted;
  if (!plane || plane.normal[1] < .94 || plane.inlierFraction < .10) return null;
  const up = alignToFloor(sample, plane);
  const tolerance = Math.min(plane.tolerance, gap / 4);
  const band = up.filter(row => Math.abs(row[1]) <= tolerance);
  if (band.length < .08 * sample.length || extent(up, 1, false) < 2 * gap ||
      up.filter(row => row[1] < -tolerance).length > .05 * up.length) return null;
  const x = extent(up, 0), z = extent(up, 2);
  const width = extent(up, 0, false) - x, depth = extent(up, 2, false) - z;
  if (Math.min(width, depth) < 5 * gap) return null;
  const tile = fraction => Math.min(7, Math.floor(8 * fraction));
  const support = new Set(band.map(r => 8 * tile((r[0] - x) / width) + tile((r[2] - z) / depth)));
  if (support.size < 24) return null;
  const aligned = alignToFloor(rows, plane);
  let floorPoints = 0;
  for (let i = 0; i < aligned.length; i++) {
    aligned[i].push(rows[i][6]); // original vertex ID
    if (Math.abs(aligned[i][1]) <= tolerance) floorPoints++;
  }
  return {above: aligned.filter(r => r[1] > tolerance), floorPoints};
}

const colorDistance = (a, b) => (a[3]-b[3])**2 + (a[4]-b[4])**2 + (a[5]-b[5])**2;

// Traverse a sparse lattice of colour groups instead of comparing all pairs
// of samples. A crowded cell can hold at most four distinct colour seeds.
function components(rows, gap) {
  const grid = new Map(), cells = [];
  for (const row of rows) {
    const coord = axes.map(i => Math.floor(row[i] / (1.55 * gap)));
    const key = coord.join(',');
    if (!grid.has(key)) grid.set(key, []);
    const bucket = grid.get(key);
    let cell, distance = Infinity;
    for (const c of bucket) {
      const d = colorDistance(c.rows[0], row);
      if (d < distance) { cell = c; distance = d; }
    }
    if (distance > LOCAL_COLOR_DISTANCE2 && bucket.length < 4) {
      cell = {coord, rows: []};
      bucket.push(cell);
      cells.push(cell);
    }
    cell.rows.push(row);
  }
  const regions = [];
  // Prefer well-supported seeds. Cap total colour drift as well as local
  // contrast so a chain of gradual shades cannot bridge an entire room.
  cells.sort((a, b) => b.rows.length - a.rows.length);
  for (const start of cells) {
    if (start.visited) continue;
    const pending = [start], region = [];
    start.visited = true;
    while (pending.length) {
      const cell = pending.pop(), [x, y, z] = cell.coord;
      for (const row of cell.rows) region.push(row);
      for (let a = x-1; a <= x+1; a++) for (let b = y-1; b <= y+1; b++) for (let c = z-1; c <= z+1; c++) {
        const near = grid.get(a + ',' + b + ',' + c);
        if (!near) continue;
        for (const other of near) {
          if (other.visited || colorDistance(cell.rows[0], other.rows[0]) > LOCAL_COLOR_DISTANCE2 ||
              colorDistance(start.rows[0], other.rows[0]) > SEED_COLOR_DISTANCE2) continue;
          other.visited = true;
          pending.push(other);
        }
      }
    }
    if (region.length >= 6) regions.push(region);
  }
  return regions;
}

function candidate(rows) {
  if (rows.length < 6) return null;
  const min = axes.map(i => extent(rows, i)), max = axes.map(i => extent(rows, i, false));
  const size = axes.map(i => Math.max(.005, max[i] - min[i]));
  if (size.some(n => n > 100)) throw Error('An object exceeds 100 m. Check metres per unit or lower the gap.');
  // At least six distinct samples, with some width off the longest axis line.
  const axis = size.indexOf(Math.max(...size));
  const a = rows.find(r => r[axis] === min[axis]), b = rows.find(r => r[axis] === max[axis]);
  if (b[axis] - a[axis] < .005) return null;
  const distinct = new Set();
  let spread = false;
  for (const r of rows) {
    if (distinct.size < 6) distinct.add(r.slice(0, 3).join(','));
    const t = (r[axis] - a[axis]) / (b[axis] - a[axis]);
    if (axes.some(i => Math.abs(r[i] - a[i] - t * (b[i] - a[i])) >= .0025)) spread = true;
    if (spread && distinct.size === 6) return {rows, min, max, size};
  }
  return null;
}

// Surface the exposed faces of occupied cells only. Coarsen until all of
// this region fits. Strides include padding to avoid wraparound on edge tests.
function surface({rows, min, size}, budget, gap) {
  const [w, h, d] = size;
  let pitch = Math.max(.005, Math.min(1.55 * gap, Math.max(...size) / 5,
    1.6 * Math.sqrt((w*h + w*d + h*d) / rows.length)));
  const cells = new Map();
  let stride;
  do {
    const counts = size.map(n => Math.max(1, Math.floor(n / pitch)));
    stride = [1, counts[0] + 2, (counts[0] + 2) * (counts[1] + 2)];
    cells.clear();
    for (const r of rows) {
      const pos = axes.map(i => Math.min(counts[i] - 1, Math.floor((r[i] - min[i]) * counts[i] / size[i])));
      const id = pos[0] + stride[1] * pos[1] + stride[2] * pos[2];
      if (!cells.has(id)) cells.set(id, {pos, sum: [0,0,0], count: 0});
      if (cells.size > budget) break;
      const cell = cells.get(id);
      for (const i of axes) cell.sum[i] += r[i + 3];
      cell.count++;
    }
    pitch *= 1.5;
  } while (cells.size > budget);

  const corners = new Map(), triangles = [], vertices = [], colors = [];
  for (const [id, {pos, sum, count}] of cells) for (const i of axes) for (const sign of [-1, 1]) {
    if (cells.has(id + sign * stride[i])) continue;
    const u = (i + 1) % 3, v = (i + 2) % 3;
    const base = sign > 0 ? id + stride[i] : id;
    const face = [base, base + stride[u], base + stride[u] + stride[v], base + stride[v]];
    const ids = face.map((key, j) => {
      if (!corners.has(key)) {
        const point = pos.slice();
        if (sign > 0) point[i]++;
        if (j === 1 || j === 2) point[u]++;
        if (j >= 2) point[v]++;
        corners.set(key, {index: corners.size, point, inset: [0,0,0], rgb: [0,0,0], faces: 0});
      }
      const corner = corners.get(key);
      corner.faces++;
      for (const k of axes) {
        corner.rgb[k] += sum[k] / count;
        if (k !== i) corner.inset[k] += pos[k] + .5 - corner.point[k];
      }
      return corner.index;
    });
    const [a,b,c,e] = sign > 0 ? ids : ids.reverse();
    triangles.push(a,b,c, a,c,e);
  }

  // Soften voxel edges toward adjacent face centres, then restore the observed
  // extents. Thin sheets have a minimum proxy thickness of 5 mm.
  const lower = [Infinity,Infinity,Infinity], upper = [-Infinity,-Infinity,-Infinity];
  for (const {point, inset, faces, rgb} of corners.values()) for (const i of axes) {
    const x = point[i] + .5 * inset[i] / faces;
    vertices.push(x);
    lower[i] = Math.min(lower[i], x);
    upper[i] = Math.max(upper[i], x);
    colors.push(Math.round(255 * rgb[i] / faces));
  }
  for (let j = 0; j < vertices.length; j++) {
    const i = j % 3;
    const x = ((vertices[j] - lower[i]) / (upper[i] - lower[i]) - .5) * size[i];
    vertices[j] = Math.round(x * 1e6) / 1e6;
  }
  return {type: 'mesh', vertices, colors, triangles};
}

export async function decomposeScan(file, {metresPerUnit = 1, gap = .08, onReport} = {}) {
  if (!Number.isFinite(metresPerUnit) || metresPerUnit < .001 || metresPerUnit > 1000)
    throw Error('Use 0.001 to 1,000 metres per unit.');
  if (!Number.isFinite(gap) || gap < .005 || gap > 2) throw Error('Use a gap from 0.005 to 2 metres.');
  const portable = /\.brainobject$/i.test(file?.name);
  if (!portable && !/\.(ply|splat)$/i.test(file?.name)) throw Error('Choose a .ply, .splat or .brainobject file.');
  if (!Number.isSafeInteger(file.size) || file.size < 1 || file.size > (portable ? MAX_PORTABLE_BYTES : MAX_FILE_BYTES))
    throw Error(portable ? 'Choose a bounded portable object.' : 'Choose a scan up to 64 MiB.');
  const bytes = await file.arrayBuffer();
  if (bytes.byteLength !== file.size) throw Error('The scan length changed.');
  const pack = portable ? await readPortableObject(bytes) : null;
  const sha256 = pack?.sha256 ?? await objectifySha256(bytes);
  const {points, total, sourceIndices} = pack
    ? {points: portableSamples(pack), total: pack.count}
    : parseVisualAsset(bytes, file.name);
  const rows = [];
  for (let i = 0; i < points.length; i += STRIDE) {
    if (points[i + 9] < .04) continue;
    rows.push([points[i] * metresPerUnit, points[i+1] * metresPerUnit, points[i+2] * metresPerUnit,
      points[i+6], points[i+7], points[i+8], sourceIndices?.[i / STRIDE] ?? i / STRIDE]);
  }
  const floor = pack ? null : separateFloor(rows, gap);
  const regions = pack ? [rows] : components(floor?.above ?? rows, gap);
  const candidates = regions.map(candidate).filter(Boolean).sort((a, b) => b.rows.length - a.rows.length);
  const kept = candidates.slice(0, MAX_OBJECTS);
  if (!kept.length) throw Error('No supported surface found. Check scale, increase the gap or select a denser scan.');
  const surfacePoints = kept.reduce((n, c) => n + c.rows.length, 0);
  const low = axes.map(i => Math.min(...kept.map(c => c.min[i])));
  const high = axes.map(i => Math.max(...kept.map(c => c.max[i])));
  const origin = axes.map(i => (low[i] + high[i]) / 2);
  origin[1] = floor ? 0 : low[1];
  const objects = kept.map((item, index) => {
    const {size, min, max, rows} = item;
    const position = axes.map(i => (min[i] + max[i]) / 2 - origin[i]);
    position[1] = Math.max(position[1], size[1] / 2);
    const budget = 8 + Math.floor((CELL_BUDGET - 8 * kept.length) * rows.length / surfacePoints);
    const first = extent(rows, 6);
    const ref = 'grid-v1 scale=' + metresPerUnit + ' gap=' + gap + ' first=' + first + ' samples=' + rows.length;
    return {
      id: 'region-' + first,
      name: pack && cleanName(pack.name) || 'Region ' + (index + 1),
      position, rotation: [0, 0, 0, 1], size, geometry: surface(item, budget, gap),
      material: {color: '#ffffff', roughness: .8, metalness: 0},
      physics: {fixed: Math.max(...size) > 2, mass: 1, friction: .55, restitution: .1},
      source: {kind: pack ? 'selection' : 'import', ref, sha256},
    };
  });
  const scene = validateScene({schema: SCENE_SCHEMA, units: 'm', frame: 'right-handed-y-up',
    title: 'Scan proposals', objects});
  const retainedPoints = points.length / STRIDE, floorPoints = floor?.floorPoints ?? 0;
  onReport?.({sha256, totalPoints: total, retainedPoints, surfacePoints, floorPoints,
    floorDetected: !!floor, filteredPoints: retainedPoints - floorPoints - surfacePoints,
    largestRegionPoints: kept[0].rows.length, candidateCount: candidates.length, objectCount: objects.length, metresPerUnit, gap});
  return scene;
}
