// "Download a physics test for Genesis World" (public/world/genesis-export.mjs). The exported Python file imports only
// the standard library at module level, so these tests load it with plain python3 and check what it would build:
// the embedded map (including hostile names), the walls, the coordinate turn into Genesis's z-up frame and the route
// follower, without installing Genesis. tests/world/test_genesis_export.py runs it in Genesis itself where installed.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { sampleWorld, ROBOTS, routeWorld, SCHEMA } from '../../brainsnn-r3f-app/public/world/core.mjs';
import { genesisMap, genesisScript, genesisFileName, GENESIS_SCHEMA } from '../../brainsnn-r3f-app/public/world/genesis-export.mjs';

const app = new URL('../../brainsnn-r3f-app/', import.meta.url);
const read = path => readFileSync(new URL(path, app), 'utf8');
const robot = { ...ROBOTS.cleaner, margin: 0.1 };
const python = spawnSync('python3', ['--version']).status === 0 ? 'python3' : null;

/** Loads the exported file as a module in python3 and runs `probe` (Python source using `m`); returns its JSON. */
function inPython(script, probe) {
  const dir = mkdtempSync(join(tmpdir(), 'genesis-export-'));
  try {
    const file = join(dir, 'brainsnn-room-genesis.py');
    writeFileSync(file, script);
    const code = `import importlib.util, json, sys\ns = importlib.util.spec_from_file_location('m', sys.argv[1])\nm = importlib.util.module_from_spec(s)\ns.loader.exec_module(m)\n${probe}`;
    const run = spawnSync(python, ['-I', '-c', code, file], { encoding: 'utf8' });
    assert.equal(run.status, 0, run.stderr);
    return JSON.parse(run.stdout);
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

test('the export carries the reviewed map, the robot and its planned route', () => {
  const world = sampleWorld(), goal = routeWorld(world, robot, { x: 16, z: 11.5 });
  const map = genesisMap(world, robot, goal, { now: new Date('2026-11-30T12:00:00Z') });
  assert.equal(map.schema, GENESIS_SCHEMA);
  assert.equal(map.objects.length, world.objects.length);
  assert.deepEqual(map.route[0], { x: world.start.x, z: world.start.z });
  assert.deepEqual(map.route.at(-1), { x: 16, z: 11.5 });
  assert.equal(map.plan.algorithm, 'conservative-grid-bfs-route-v1');
  assert.equal(map.robot.width, robot.width);
  // Without a route, the export plans the floor-coverage route for this robot, as Try this robot route does.
  const coverage = genesisMap(world, robot);
  assert.equal(coverage.plan.algorithm, 'conservative-grid-dfs-v1');
  assert.ok(coverage.route.length > 100);
});

test('generated and unreviewed maps are refused, as for every other export', () => {
  assert.throws(() => genesisScript({ ...sampleWorld(), provenance: 'generated' }, robot), /Generated worlds/);
  assert.throws(() => genesisScript({ ...sampleWorld(), scaleReviewed: false }, robot), /scale/);
});

test('the file name is a safe slug', () => {
  assert.equal(genesisFileName(sampleWorld()), 'brainsnn-studio-01-training-floor-genesis.py');
  assert.equal(genesisFileName({ name: '../../etc/passwd' }), 'brainsnn-etc-passwd-genesis.py');
  assert.equal(genesisFileName({ name: '' }), 'brainsnn-room-genesis.py');
});

test('the Python file compiles and any map name survives intact', { skip: !python && 'python3 is not installed' }, () => {
  const hostile = `Bob's "room" ''' """ \\ end\\`;
  const world = { ...sampleWorld(), schema: SCHEMA, name: hostile };
  world.objects = world.objects.map((o, i) => (i ? o : { ...o, name: `Shelf ''' \\u0027 "x"` }));
  const script = genesisScript(world, robot);
  assert.match(script, /^#!\/usr\/bin\/env python3\n"""BrainSNN room for Genesis World: /);
  const out = inPython(script, `print(json.dumps({'name': m.MAP['name'], 'first': m.MAP['objects'][0]['name'], 'schema': m.MAP['schema']}))`);
  assert.deepEqual(out, { name: hostile, first: `Shelf ''' \\u0027 "x"`, schema: GENESIS_SCHEMA });
});

test('walls close the floor and the room is turned into z-up without mirroring', { skip: !python && 'python3 is not installed' }, () => {
  const out = inPython(genesisScript(sampleWorld(), robot), `
walls = m.walls()
a, b, c = m.to_genesis(0, 0), m.to_genesis(1, 0), m.to_genesis(0, 1)
# Right-handed check: (x axis) x (map z axis) must point down in Genesis (map y is up, so x cross z is -y).
cross = (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0])
print(json.dumps({'walls': len(walls), 'lengths': sorted(round(w[2], 2) for w in walls), 'origin': a, 'cross': cross,
                  'radius': round(m.RADIUS, 4), 'back': m.from_genesis(*m.to_genesis(3.5, 2.25)[:2])}))`);
  assert.equal(out.walls, 4);
  assert.deepEqual(out.lengths, [13.2, 13.2, 18.2, 18.2]);
  assert.deepEqual(out.origin, [0, 13, 0]);
  assert.equal(out.cross, -1);
  assert.equal(out.radius, Math.round(Math.hypot(0.58, 0.68) / 2 * 1e4) / 1e4);
  assert.deepEqual(out.back, [3.5, 2.25]);
});

test('the route follower reaches the end of the route and measures progress by distance', { skip: !python && 'python3 is not installed' }, () => {
  const goal = routeWorld(sampleWorld(), robot, { x: 16, z: 11.5 });
  // An ideal base that moves exactly as commanded: the follower alone must finish the route and stay on it.
  const out = inPython(genesisScript(sampleWorld(), robot, goal), `
f = m.Follower(m.MAP['route'], 0.3)
x, z = m.MAP['route'][0]['x'], m.MAP['route'][0]['z']
vx = vz = 0.0
worst, steps = 0.0, 0
while not f.done(x, z) and steps < 20000:
    worst = max(worst, f.deviation(x, z))
    vx, vz = f.step(x, z, vx, vz)
    x, z = x + vx * m.DT, z + vz * m.DT
    steps += 1
print(json.dumps({'done': f.done(x, z), 'seconds': steps * m.DT, 'worst': worst, 'progress': f.progress()}))`);
  assert.ok(out.done, 'reaches the goal');
  assert.ok(out.worst < 0.2, `stays within 0.2 m of the route (${out.worst})`);
  assert.ok(Math.abs(out.seconds - goal.travelSeconds) / goal.travelSeconds < 0.1, `takes about the planned time (${out.seconds} s vs ${goal.travelSeconds} s)`);
  assert.ok(out.progress > 0.98);
});

test('the Workspace offers the export and caches it for offline use', () => {
  const shell = read('public/world/app.mjs');
  assert.match(shell, /data-action="genesis-export"/);
  assert.match(shell, /await import\('\.\/genesis-export\.mjs'\)/, 'loaded only when asked for');
  assert.match(read('public/world/sw.js'), /'\.\/genesis-export\.mjs'/);
});
