/**
 * The space (a BrainSNN World v1 map, space.mjs) as an occupancy grid, for the tools that plan on cells: fleet
 * learning, the developer platform's planner toy and the Arena site view (arenaScene). Pure: no DOM, no storage.
 *
 * As in World Builder's own exports (core.mjs arenaMap), every object blocks, whatever its height, and unknown areas
 * block too: they are kept apart only so a tool can draw them differently. A ring of wall cells surrounds the floor,
 * a cell that runs past the floor's edge is wall, and on a non-rectangular floor (world.floor) every cell whose centre
 * lies outside the polygon is wall too. So the grid errs towards less floor, never more.
 * Column i (from 1) covers x in [(i - 1) * cell, i * cell); row j covers z the same way.
 */
export const FREE = 0, OCCUPIED = 1, UNKNOWN = 2;

/** {cols, rows, cell, cells, start, name}. The cell size grows until the floor fits maxCols × maxRows (walls included). */
export function worldToGrid(world, { maxCols = 60, maxRows = 45, minCell = 0.1 } = {}) {
  if (!world || !Array.isArray(world.objects) || !(world.width > 0) || !(world.depth > 0)) throw new Error('Open a floor map first.');
  const cell = Math.max(minCell, world.width / (maxCols - 2), world.depth / (maxRows - 2));
  const cols = Math.ceil(world.width / cell - 1e-9) + 2, rows = Math.ceil(world.depth / cell - 1e-9) + 2;
  const cells = new Uint8Array(cols * rows);
  for (let i = 0; i < cols; i++) { cells[i] = OCCUPIED; cells[(rows - 1) * cols + i] = OCCUPIED; }
  for (let j = 0; j < rows; j++) { cells[j * cols] = OCCUPIED; cells[j * cols + cols - 1] = OCCUPIED; }
  // A last column or row that only partly lies on the floor is wall: the grid never claims floor past the real edge.
  for (let j = 0; j < rows; j++) for (let i = 0; i < cols; i++) {
    if (i * cell > world.width + 1e-9 || j * cell > world.depth + 1e-9) cells[j * cols + i] = OCCUPIED;
  }
  const floor = Array.isArray(world.floor) && world.floor.length >= 3 ? world.floor : null;
  if (floor) {  // an L-shaped or other non-rectangular floor: cells whose centre lies outside it are walls
    for (let j = 1; j < rows - 1; j++) for (let i = 1; i < cols - 1; i++) {
      if (!inside([(i - 0.5) * cell, (j - 0.5) * cell], floor)) cells[j * cols + i] = OCCUPIED;
    }
  }
  for (const o of world.objects) {
    const value = o.kind === 'unknown' ? UNKNOWN : OCCUPIED;
    const i0 = 1 + Math.floor(o.x / cell), i1 = Math.ceil((o.x + o.w) / cell - 1e-9);
    const j0 = 1 + Math.floor(o.z / cell), j1 = Math.ceil((o.z + o.d) / cell - 1e-9);
    for (let j = Math.max(1, j0); j <= Math.min(rows - 2, j1); j++) {
      for (let i = Math.max(1, i0); i <= Math.min(cols - 2, i1); i++) {
        const at = j * cols + i;
        if (cells[at] !== OCCUPIED) cells[at] = value;
      }
    }
  }
  const grid = { cols, rows, cell, cells, name: world.name || 'Untitled map' };
  grid.start = toCell(grid, world.start?.x ?? Math.min(1, world.width / 2), world.start?.z ?? Math.min(1, world.depth / 2));
  return grid;
}

function inside([x, z], polygon) {
  let hit = false;
  for (let a = 0, b = polygon.length - 1; a < polygon.length; b = a++) {
    const [xa, za] = polygon[a], [xb, zb] = polygon[b];
    if ((za > z) !== (zb > z) && x < (xb - xa) * (z - za) / (zb - za) + xa) hit = !hit;
  }
  return hit;
}

export function toCell(grid, x, z) {
  return [Math.min(grid.cols - 2, Math.max(1, 1 + Math.floor(x / grid.cell))), Math.min(grid.rows - 2, Math.max(1, 1 + Math.floor(z / grid.cell)))];
}
export function toMetres(grid, [i, j]) { return [(i - 0.5) * grid.cell, (j - 0.5) * grid.cell]; }

/** Whether a robot of `radius` metres centred on cell [i, j] touches nothing but free floor. */
export function clearAt(grid, [i, j], radius) {
  const { cols, rows, cell, cells } = grid, cx = (i + 0.5) * cell, cz = (j + 0.5) * cell, reach = Math.ceil(radius / cell) + 1;
  if (i < 0 || j < 0 || i >= cols || j >= rows || cells[j * cols + i] !== FREE) return false;
  for (let b = Math.max(0, j - reach); b <= Math.min(rows - 1, j + reach); b++) {
    for (let a = Math.max(0, i - reach); a <= Math.min(cols - 1, i + reach); a++) {
      if (cells[b * cols + a] === FREE) continue;
      const dx = Math.max(a * cell - cx, 0, cx - (a + 1) * cell), dz = Math.max(b * cell - cz, 0, cz - (b + 1) * cell);
      if (Math.hypot(dx, dz) < radius) return false;
    }
  }
  return true;
}

/** The nearest cell to `from` where the robot fits, or null. Breadth first over all cells, so it also finds a start
 *  for a map whose start sits on the edge of an object. */
export function nearestClear(grid, from, radius) {
  if (clearAt(grid, from, radius)) return from;
  const seen = new Uint8Array(grid.cols * grid.rows), queue = [from];
  seen[from[1] * grid.cols + from[0]] = 1;
  for (let k = 0; k < queue.length; k++) {
    const [i, j] = queue[k];
    for (const [di, dj] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const n = [i + di, j + dj];
      if (n[0] < 0 || n[1] < 0 || n[0] >= grid.cols || n[1] >= grid.rows || seen[n[1] * grid.cols + n[0]]) continue;
      seen[n[1] * grid.cols + n[0]] = 1;
      if (clearAt(grid, n, radius)) return n;
      queue.push(n);
    }
  }
  return null;
}

/** Every cell a robot of `radius` metres can reach from `start` (4-connected), without the start: farthest in a
 *  straight line first, so a goal reads as "the far end of the floor", not a spot near the start reached the long way. */
export function reachable(grid, start, radius) {
  if (!start || !clearAt(grid, start, radius)) return [];
  const dist = new Int32Array(grid.cols * grid.rows).fill(-1), queue = [start];
  dist[start[1] * grid.cols + start[0]] = 0;
  for (let k = 0; k < queue.length; k++) {
    const p = queue[k], d = dist[p[1] * grid.cols + p[0]];
    for (const [di, dj] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const n = [p[0] + di, p[1] + dj], at = n[1] * grid.cols + n[0];
      if (n[0] < 0 || n[1] < 0 || n[0] >= grid.cols || n[1] >= grid.rows || dist[at] >= 0 || !clearAt(grid, n, radius)) continue;
      dist[at] = d + 1;
      queue.push(n);
    }
  }
  const away = ([i, j]) => (i - start[0]) ** 2 + (j - start[1]) ** 2;
  return queue.slice(1).map(c => [c, away(c)]).sort((a, b) => b[1] - a[1]).map(([c]) => c);
}

/** The reachable cell farthest (in a straight line) from `start` for a robot of `radius` metres, or null. */
export function farthestReachable(grid, start, radius) {
  return reachable(grid, start, radius)[0] || null;
}

/**
 * Start and goal for comparing robots on this floor: the map's start (or the nearest spot the smallest robot fits),
 * and the farthest point the largest robot can reach from there, else the farthest the smallest can reach.
 * Returns {start, goal, reachedBy} with reachedBy 'all' or 'smallest', or null when the smallest robot cannot move.
 */
export function routeEnds(grid, radii) {
  const small = Math.min(...radii), large = Math.max(...radii);
  const startLarge = nearestClear(grid, grid.start, large);
  const goalLarge = startLarge && farthestReachable(grid, startLarge, large);
  if (goalLarge) return { start: startLarge, goal: goalLarge, reachedBy: 'all' };
  const start = nearestClear(grid, grid.start, small);
  const goal = start && farthestReachable(grid, start, small);
  return goal ? { start, goal, reachedBy: 'smallest' } : null;
}

/** Text rows, one character per cell: '#' occupied, '?' unknown, '.' free. */
export function gridRows(grid) {
  const out = [];
  for (let j = 0; j < grid.rows; j++) {
    let row = '';
    for (let i = 0; i < grid.cols; i++) { const c = grid.cells[j * grid.cols + i]; row += c === OCCUPIED ? '#' : c === UNKNOWN ? '?' : '.'; }
    out.push(row);
  }
  return out;
}

/**
 * The space as an Arena site scene (arena/site-core.js) for a robot {width, depth} in metres. Every object blocks,
 * unknown and no-go areas included, as in World Builder's own Arena export (core.mjs arenaMap). The goal is the
 * farthest floor the Arena's own envelope for this robot (half its diagonal + 5 cm) can reach from the start, with
 * 2 cm to spare for the grid. Scale is never confirmed here: the Arena asks for that, whatever the Workspace reviewed.
 */
export function arenaScene(world, robot, { accepts } = {}) {
  const radius = Math.hypot(robot.width, robot.depth) / 2 + 0.07;
  const g = worldToGrid(world, { maxCols: 120, maxRows: 120, minCell: 0.05 });
  const ends = routeEnds(g, [Math.min(radius, 0.25), radius]);
  if (!ends) throw new Error('No robot fits on this floor. Check the map in the Workspace.');
  const at = cell => toMetres(g, cell).map(v => Math.round(v * 100) / 100);
  const warnings = ['From the Workspace map in this browser tab. Unknown and no-go areas stay obstacles.'];
  if (ends.reachedBy === 'smallest') warnings.push('This robot cannot leave the start; the goal is where a smaller robot can reach.');
  if (world.objects.length > 128) warnings.push('Only the first 128 objects were kept.');
  const scene = { name: world.name || 'My space', width: world.width, depth: world.depth,
    floor: Array.isArray(world.floor) && world.floor.length >= 3 ? world.floor : [[0, 0], [world.width, 0], [world.width, world.depth], [0, world.depth]],
    start: at(ends.start), goal: at(ends.goal), scaleConfirmed: false,
    obstacles: world.objects.slice(0, 128).map((o, i) => ({ id: String(o.id || `object-${i + 1}`).slice(0, 80), label: `${o.name || 'Object'} [${o.kind || 'obstacle'}]`,
      x: o.x + o.w / 2, z: o.z + o.d / 2, width: Math.max(0.02, o.w), depth: Math.max(0.02, o.d), height: Math.max(0.02, o.h || 0.02) })),
    source: { kind: 'workspace', name: 'The space open in the Workspace', warnings } };
  if (!accepts || accepts(scene)) return scene;
  // The Arena plans on its own, coarser grid, which can close a passage this one leaves open. Ask it: farthest first,
  // at most 48 tries spread over everything the robot reaches here.
  const cells = reachable(g, ends.start, ends.reachedBy === 'all' ? radius : Math.min(radius, 0.25));
  const stride = Math.max(1, Math.floor(cells.length / 48));
  for (let k = stride; k < cells.length; k += stride) {
    const tried = { ...scene, goal: at(cells[k]) };
    if (accepts(tried)) return tried;
  }
  warnings.push('The Arena found no route from the start at its grid size. Move the goal, or check passages in the Workspace.');
  return scene;
}
