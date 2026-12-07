import assert from 'node:assert/strict';
import test from 'node:test';
import { worldToGrid, toCell, toMetres, clearAt, nearestClear, farthestReachable, routeEnds, gridRows, FREE, OCCUPIED, UNKNOWN } from '../../brainsnn-r3f-app/public/world/space-grid.mjs';
import { LEVELS, roomFor } from '../../brainsnn-r3f-app/public/world/game-core.mjs';

const world = (over = {}) => ({ schema: 'brainsnn.world.v1', name: 'Corridor', width: 6, depth: 2, start: { x: 0.5, z: 1 }, objects: [], ...over });

test('the floor becomes cells with a wall ring; objects block and unknown areas are kept apart', () => {
  const g = worldToGrid(world({ objects: [{ id: 'rack', x: 2, z: 0, w: 1, d: 1, h: 2 }, { id: 'fog', kind: 'unknown', x: 4, z: 1, w: 1, d: 1, h: 0 }] }), { maxCols: 14, maxRows: 6, minCell: 0.5 });
  assert.equal(g.cell, 0.5);
  assert.deepEqual([g.cols, g.rows], [14, 6]);
  const rows = gridRows(g);
  assert.equal(rows[0], '#'.repeat(14));
  assert.equal(rows[5], '#'.repeat(14));
  assert.ok(rows.every(r => r[0] === '#' && r[13] === '#'));
  assert.equal(rows[1].slice(5, 7), '##', 'the rack covers x 2..3 m, z 0..1 m');
  assert.equal(rows[3].slice(9, 11), '??', 'unknown stays unknown, not free');
  assert.equal(g.cells[1 * g.cols + 1], FREE);
  assert.equal(g.cells[1 * g.cols + 5], OCCUPIED);
  assert.equal(g.cells[3 * g.cols + 9], UNKNOWN);
  assert.deepEqual(g.start, [2, 3]);
  assert.deepEqual(toCell(g, 0.5, 1), [2, 3]);
  assert.deepEqual(toMetres(g, [2, 3]), [0.75, 1.25]);
  assert.deepEqual(toCell(g, -5, 99), [1, 4], 'points off the floor clamp inside the wall ring');
});

test('the cell grows until a large floor fits the requested grid', () => {
  const g = worldToGrid(world({ width: 40, depth: 10 }), { maxCols: 42, maxRows: 30, minCell: 0.1 });
  assert.equal(g.cell, 1);
  assert.ok(g.cols <= 42 && g.rows <= 30);
  assert.throws(() => worldToGrid({ width: 0, depth: 1, objects: [] }), /Open a floor map/u);
  assert.throws(() => worldToGrid(null), /Open a floor map/u);
});

test('a non-rectangular floor walls off the cells outside it', () => {
  const L = world({ width: 4, depth: 4, start: { x: 0.5, z: 0.5 }, floor: [[0, 0], [4, 0], [4, 2], [2, 2], [2, 4], [0, 4]] });
  const rows = gridRows(worldToGrid(L, { maxCols: 6, maxRows: 6, minCell: 1 }));
  assert.deepEqual(rows, ['######', '#....#', '#....#', '#..###', '#..###', '######']);
});

test('clearance: a robot fits only where nothing but free floor is within its radius', () => {
  const g = worldToGrid(world({ objects: [{ id: 'post', x: 3, z: 0.9, w: 0.2, d: 0.2, h: 1 }] }), { maxCols: 62, maxRows: 22, minCell: 0.1 });
  const at = (x, z) => toCell(g, x, z);
  assert.ok(clearAt(g, at(1, 1), 0.3));
  assert.ok(!clearAt(g, at(1, 1), 1.1), 'the side walls are 1 m away');
  assert.ok(!clearAt(g, at(2.8, 1), 0.3), 'the post is 0.15 m away');
  assert.ok(!clearAt(g, at(3.05, 1), 0.01), 'inside the post');
  assert.ok(!clearAt(g, [-1, 0], 0.1), 'off the grid');
  const near = nearestClear(g, at(2.95, 1), 0.3);
  assert.ok(clearAt(g, near, 0.3));
  const [x] = toMetres(g, near);
  assert.ok(Math.abs(x - 3) > 0.3, `nearest clear spot ${x} m clears the post`);
});

test('routeEnds: the farthest spot the largest robot reaches, else what the smallest reaches', () => {
  // A 0.6 m doorway in a wall at x = 3 m: a 0.22 m robot passes, a 0.42 m robot does not.
  const door = world({ objects: [{ id: 'wall-a', x: 3, z: 0, w: 0.2, d: 0.7, h: 2 }, { id: 'wall-b', x: 3, z: 1.3, w: 0.2, d: 0.7, h: 2 }] });
  const g = worldToGrid(door, { maxCols: 64, maxRows: 24, minCell: 0.1 });
  const both = routeEnds(g, [0.22, 0.42]);
  assert.equal(both.reachedBy, 'all');
  assert.ok(toMetres(g, both.goal)[0] < 3, 'the large robot stays on the near side, so the goal does too');
  const small = farthestReachable(g, nearestClear(g, g.start, 0.22), 0.22);
  assert.ok(toMetres(g, small)[0] > 3.2, 'the small robot gets through the doorway');
  const tight = worldToGrid(world({ depth: 0.5 }), { maxCols: 64, maxRows: 10, minCell: 0.1 });
  const smallest = routeEnds(tight, [0.1, 0.42]);
  assert.equal(smallest.reachedBy, 'smallest', 'a 0.5 m corridor is too narrow for the 0.42 m robot');
  assert.equal(routeEnds(tight, [0.3, 0.42]), null, 'nobody fits');
});

test('every robot game room gives the platform toy a start and a reachable goal', () => {
  for (const level of LEVELS.filter(l => typeof l.room === 'function')) {
    const g = worldToGrid(roomFor(level, {}), { maxCols: 64, maxRows: 40, minCell: 0.1 });
    const ends = routeEnds(g, [0.23, 0.43]);
    assert.ok(ends, `${level.id}: some robot can move`);
    assert.notDeepEqual(ends.start, ends.goal, level.id);
    assert.ok(clearAt(g, ends.goal, ends.reachedBy === 'all' ? 0.43 : 0.23), level.id);
  }
});

test('the Arena accepts the start and goal picked from every game room, for every mobile robot preset (its planner has the last word)', async () => {
  const { default: vm } = await import('node:vm');
  const { readFile } = await import('node:fs/promises');
  const { arenaScene } = await import('../../brainsnn-r3f-app/public/world/space-grid.mjs');
  const context = { window: {} };
  vm.createContext(context);
  vm.runInContext(await readFile(new URL('../../brainsnn-r3f-app/public/arena/site-core.js', import.meta.url), 'utf8'), context);
  const core = context.window.BrainSNNSiteCore;
  for (const level of LEVELS.filter(l => typeof l.room === 'function')) {
    for (const id of ['g1', 'go2', 'stretch3', 'cleaner']) {
      const robot = core.robotPreset(id);
      const scene = arenaScene(roomFor(level, {}), robot, { accepts: s => core.plan({ ...s, scaleConfirmed: true }, robot, {}).status === 'complete' });
      assert.equal(scene.scaleConfirmed, false, 'the Arena asks for scale itself');
      assert.equal(core.plan(scene, robot, {}).status, 'needs-scale');
      const out = core.plan({ ...scene, scaleConfirmed: true }, robot, {});
      assert.equal(out.status, 'complete', `${level.id} with ${id}: ${out.reason}`);
      assert.ok(out.metrics.distance > 1, `${level.id} with ${id}: a real route, not the start`);
    }
  }
});
