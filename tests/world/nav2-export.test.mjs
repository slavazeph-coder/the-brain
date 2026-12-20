// "Download a Nav2 package for ROS 2" (public/world/nav2-export.mjs). The downloaded Python file needs only python3, so
// these tests run it for real: it writes the folder, checks it, refuses a changed file, and its runner does a dry run
// and, against stand-in rclpy and nav2_simple_commander modules, sends the route the way Nav2's commander API expects.
// tests/world/nav2_loopback_run.sh runs a package in real Nav2 (ROS 2 Jazzy, loopback simulator); it is not part of CI.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync, mkdtempSync, rmSync, mkdirSync, appendFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { sampleWorld, ROBOTS, routeWorld, SCHEMA } from '../../brainsnn-r3f-app/public/world/core.mjs';
import { nav2Package, nav2Script, nav2FileName, occupancyGrid, cellOf, routePoses, CELL, MIN_POSE_SPACING, NAV2_PACKAGE_SCHEMA } from '../../brainsnn-r3f-app/public/world/nav2-export.mjs';

const app = new URL('../../brainsnn-r3f-app/', import.meta.url);
const read = path => readFileSync(new URL(path, app), 'utf8');
const robot = { ...ROBOTS.cleaner, margin: 0.1 };
const python = spawnSync('python3', ['--version']).status === 0 ? 'python3' : null;
const NOW = { now: new Date('2026-12-15T12:00:00Z') };
const goalRoute = () => routeWorld(sampleWorld(), robot, { x: 16, z: 11.5 });

/** Writes the downloaded file into a fresh folder, runs fn(dir, file), and cleans up. */
function withScript(script, fn) {
  const dir = mkdtempSync(join(tmpdir(), 'nav2-export-'));
  try {
    const file = join(dir, 'brainsnn-room-nav2.py');
    writeFileSync(file, script);
    return fn(dir, file);
  } finally { rmSync(dir, { recursive: true, force: true }); }
}
const run = (args, opts = {}) => spawnSync(python, args, { encoding: 'utf8', ...opts });

test('every file is hashed in the manifest and the version is built from those hashes', async () => {
  const pkg = await nav2Package(sampleWorld(), robot, goalRoute(), NOW);
  const m = pkg.manifest;
  assert.equal(m.schema, NAV2_PACKAGE_SCHEMA);
  assert.deepEqual(m.files.map(f => f.path), ['nav2-map.pgm', 'nav2-map.yaml', 'route-poses.json', 'bt/navigate-route.jazzy.xml', 'bt/navigate-route.humble.xml', 'nav2-params-override.yaml', 'LICENSE.nav2.txt', 'run_route.py', 'README.txt']);
  for (const f of pkg.files) {
    const entry = m.files.find(e => e.path === f.path);
    assert.equal(entry.sha256, createHash('sha256').update(f.bytes).digest('hex'), f.path);
    assert.equal(entry.bytes, f.bytes.length, f.path);
  }
  const build = createHash('sha256').update(m.files.map(f => `${f.sha256}  ${f.path}\n`).join('')).digest('hex').slice(0, 12);
  assert.equal(m.version, `1.0.0+${build}`);
  assert.deepEqual(m.claims, { nav2Executed: false, physicalRobotValidated: false, safetyCertified: false, motorCommandsFromBrainSNN: false });
  assert.equal(m.route.kind, 'goal');
  assert.equal(m.behaviourTrees.licenseFile, 'LICENSE.nav2.txt');
  const license = pkg.files.find(f => f.path === 'LICENSE.nav2.txt').text;
  assert.match(license, /Apache-2\.0/);
  assert.match(license, /END OF TERMS AND CONDITIONS/);
  assert.match(license, /RemovePassedGoals/);
  // The same inputs give the same package: a site can be re-exported and compared by version alone.
  assert.equal((await nav2Package(sampleWorld(), robot, goalRoute(), NOW)).manifest.version, m.version);
});

test('the map is a trinary Nav2 map: the floor is free, every object and the border are occupied', async () => {
  const world = sampleWorld(), pkg = await nav2Package(world, robot, goalRoute(), NOW), grid = pkg.grid;
  const yaml = pkg.files.find(f => f.path === 'nav2-map.yaml').text;
  assert.equal(yaml, 'image: nav2-map.pgm\nmode: trinary\nresolution: 0.05\norigin: [-0.05, -13.05, 0.0]\nnegate: 0\noccupied_thresh: 0.65\nfree_thresh: 0.196\n');
  const pgm = pkg.files[0].bytes, header = 'P5\n362 262\n255\n';
  assert.equal(new TextDecoder().decode(pgm.slice(0, header.length)), header);
  assert.equal(pgm.length, header.length + 362 * 262);
  const at = p => { const { row, col } = cellOf(grid, p); return grid.cells[row * grid.width + col]; };
  assert.equal(at(world.start), CELL.free, 'the start is free');
  assert.equal(at({ x: 9, z: 4.5 }), CELL.free, 'open floor between the racks and the islands is free');
  for (const o of world.objects) assert.equal(at({ x: o.x + o.w / 2, z: o.z + o.d / 2 }), CELL.occupied, `${o.name} (${o.kind}) is occupied`);
  for (let c = 0; c < grid.width; c++) { assert.equal(grid.cells[c], CELL.occupied); assert.equal(grid.cells[(grid.height - 1) * grid.width + c], CELL.occupied); }
  for (let r = 0; r < grid.height; r++) { assert.equal(grid.cells[r * grid.width], CELL.occupied); assert.equal(grid.cells[r * grid.width + grid.width - 1], CELL.occupied); }
  assert.ok(grid.cells.every(v => v === CELL.free || v === CELL.occupied), 'no unknown cells: unknown areas are occupied');
  assert.deepEqual(pkg.manifest.map.encoding, { floor: 'free', obstacle: 'occupied', unknown: 'occupied', 'no-go': 'occupied', outsideFloor: 'occupied' });
});

test("map_server's pixel-to-world rule puts each object where BrainSNN has it, turned into ROS's z-up frame", async () => {
  const world = sampleWorld(), grid = occupancyGrid(world);
  // map_server: column j, row i (from the top) is at x = ox + (j + 0.5) res, y = oy + (height - i - 0.5) res.
  const toRos = ({ row, col }) => ({ x: grid.origin[0] + (col + 0.5) * grid.resolution, y: grid.origin[1] + (grid.height - row - 0.5) * grid.resolution });
  for (const o of world.objects) {
    const centre = { x: o.x + o.w / 2, z: o.z + o.d / 2 }, ros = toRos(cellOf(grid, centre));
    assert.ok(Math.abs(ros.x - centre.x) <= grid.resolution / 2 + 1e-9, `${o.id} x`);
    assert.ok(Math.abs(ros.y + centre.z) <= grid.resolution / 2 + 1e-9, `${o.id} y = -z`);
  }
});

test('cells outside a reviewed floor outline are occupied', () => {
  // An L-shaped room: the 6 x 4 m corner at x > 6, z > 4 is not floor.
  const world = { ...sampleWorld(), width: 12, depth: 8, objects: [], start: { x: 1, z: 1 }, floor: [[0, 0], [12, 0], [12, 4], [6, 4], [6, 8], [0, 8]] };
  const norm = { ...world, floor: world.floor };
  const grid = occupancyGrid(norm), at = p => { const { row, col } = cellOf(grid, p); return grid.cells[row * grid.width + col]; };
  assert.equal(at({ x: 3, z: 6 }), CELL.free);
  assert.equal(at({ x: 9, z: 2 }), CELL.free);
  assert.equal(at({ x: 9, z: 6 }), CELL.occupied, 'outside the L');
  assert.equal(at({ x: 6.1, z: 4.1 }), CELL.occupied);
});

test('route poses run from the start to the goal in the map frame, at least half a metre apart', async () => {
  const goal = goalRoute(), pkg = await nav2Package(sampleWorld(), robot, goal, NOW), poses = pkg.route.poses;
  assert.deepEqual([poses[0].x, poses[0].y], [1, -1]);
  assert.deepEqual([poses.at(-1).x, poses.at(-1).y], [16, -11.5]);
  for (let i = 1; i < poses.length; i++) {
    const a = poses[i - 1], b = poses[i];
    assert.ok(Math.hypot(b.x - a.x, b.y - a.y) >= MIN_POSE_SPACING - 1e-9, `pose ${i} spacing`);
    assert.ok(Math.abs(Math.atan2(b.y - a.y, b.x - a.x) - b.yaw) < 1e-3, `pose ${i} faces the way it was reached`);
  }
  assert.ok(pkg.manifest.route.goalRadius_m >= 0.25 && pkg.manifest.route.goalRadius_m <= 0.7);
  for (const distro of ['jazzy', 'humble']) assert.match(pkg.files.find(f => f.path === `bt/navigate-route.${distro}.xml`).text, new RegExp(`<RemovePassedGoals [^>]*radius="${pkg.manifest.route.goalRadius_m}"`));
  // A straight two-point route stays two poses, and a route that doubles back keeps the turn.
  assert.equal(routePoses([{ x: 0, z: 0 }, { x: 1, z: 0 }, { x: 2, z: 0 }]).length, 2);
  assert.equal(routePoses([{ x: 0, z: 0 }, { x: 3, z: 0 }, { x: 1, z: 0 }]).length, 3);
});

test('without a route the coverage preview is planned, thinned and labelled as coverage', async () => {
  const pkg = await nav2Package(sampleWorld(), robot, null, NOW);
  assert.equal(pkg.manifest.route.kind, 'coverage');
  assert.equal(pkg.manifest.route.algorithm, 'conservative-grid-dfs-v1');
  assert.match(pkg.manifest.limitations[0], /not a coverage controller/);
  assert.match(pkg.files.find(f => f.path === 'README.txt').text, /not a coverage controller/);
});

test('generated and unreviewed maps are refused, as for every other export', async () => {
  await assert.rejects(nav2Script({ ...sampleWorld(), provenance: 'generated' }, robot), /Generated worlds/);
  await assert.rejects(nav2Script({ ...sampleWorld(), scaleReviewed: false }, robot), /scale/);
  await assert.rejects(nav2Script({ ...sampleWorld(), mapReviewed: false }, robot), /Review obstacles/);
});

test('the file name is a safe slug', () => {
  assert.equal(nav2FileName(sampleWorld()), 'brainsnn-studio-01-training-floor-nav2.py');
  assert.equal(nav2FileName({ name: '../../etc/passwd' }), 'brainsnn-etc-passwd-nav2.py');
  assert.equal(nav2FileName({ name: '' }), 'brainsnn-room-nav2.py');
});

test('python3 writes the folder, checks it, and refuses a changed or missing file', { skip: !python && 'python3 is not installed' }, async () => {
  const script = await nav2Script(sampleWorld(), robot, goalRoute(), NOW);
  withScript(script, (dir, file) => {
    const check = run(['-I', file, '--check']);
    assert.equal(check.status, 0, check.stderr);
    assert.match(check.stdout, /OK: 9 files match manifest 1\.0\.0\+[0-9a-f]{12}/);
    const out = join(dir, 'pkg'), write = run(['-I', file, '--out', out]);
    assert.equal(write.status, 0, write.stderr);
    assert.match(write.stdout, /all 9 files match/);
    const manifest = JSON.parse(readFileSync(join(out, 'manifest.json'), 'utf8'));
    for (const f of manifest.files) assert.equal(createHash('sha256').update(readFileSync(join(out, f.path))).digest('hex'), f.sha256, f.path);
    assert.equal(run(['-I', file, '--out', out]).status, 2, 'will not overwrite without --force');
    appendFileSync(join(out, 'nav2-map.yaml'), 'x');
    const changed = run(['-I', file, '--verify', out]);
    assert.equal(changed.status, 1);
    assert.match(changed.stderr, /changed {2}nav2-map\.yaml/);
    rmSync(join(out, 'route-poses.json'));
    assert.match(run(['-I', file, '--verify', out]).stderr, /missing {2}route-poses\.json/);
    // A damaged download is caught before anything is written.
    const broken = join(dir, 'broken.py');
    writeFileSync(broken, script.replace(/"data": ?"o\d+/, m => m.replace(/\d+$/, '1')));
    const damaged = run(['-I', broken, '--check']);
    assert.equal(damaged.status, 1);
    assert.match(damaged.stderr, /damaged/);
  });
});

test('the behaviour trees parse and use only the node types of Nav2\'s stock trees', { skip: !python && 'python3 is not installed' }, async () => {
  const pkg = await nav2Package(sampleWorld(), robot, goalRoute(), NOW);
  const probe = `import json, sys, xml.etree.ElementTree as ET
out = {}
for path in sys.argv[1:]:
    root = ET.parse(path).getroot()
    out[path.rsplit('.', 2)[-2]] = {'format': root.get('BTCPP_format'), 'main': root.get('main_tree_to_execute'), 'tags': sorted({e.tag for e in root.iter()})}
print(json.dumps(out))`;
  const dir = mkdtempSync(join(tmpdir(), 'nav2-bt-'));
  try {
    const paths = ['jazzy', 'humble'].map(d => { const p = join(dir, `navigate-route.${d}.xml`); writeFileSync(p, pkg.files.find(f => f.path === `bt/navigate-route.${d}.xml`).text); return p; });
    const res = run(['-I', '-c', probe, ...paths]);
    assert.equal(res.status, 0, res.stderr);
    const trees = JSON.parse(res.stdout);
    const common = ['BehaviorTree', 'BackUp', 'ClearEntireCostmap', 'ComputePathThroughPoses', 'FollowPath', 'GoalUpdated', 'PipelineSequence', 'RateController', 'ReactiveFallback', 'ReactiveSequence', 'RecoveryNode', 'RemovePassedGoals', 'RoundRobin', 'Sequence', 'Spin', 'Wait', 'root'];
    assert.deepEqual(trees.jazzy, { format: '4', main: 'MainTree', tags: [...common, 'ControllerSelector', 'Fallback', 'PlannerSelector', 'WouldAControllerRecoveryHelp', 'WouldAPlannerRecoveryHelp'].sort() });
    assert.deepEqual(trees.humble, { format: null, main: 'MainTree', tags: [...common].sort() });
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

// Stand-ins for rclpy, geometry_msgs and nav2_simple_commander that record what the runner sends.
const STUBS = {
  'rclpy/__init__.py': 'calls = []\ndef init(): calls.append("init")\ndef shutdown(): calls.append("shutdown")\n',
  'geometry_msgs/__init__.py': '',
  'geometry_msgs/msg.py': `class _O:\n    def __init__(self, **k): self.__dict__.update(k)\nclass PoseStamped:\n    def __init__(self):\n        self.header = _O(frame_id='', stamp=None)\n        self.pose = _O(position=_O(x=0.0, y=0.0, z=0.0), orientation=_O(x=0.0, y=0.0, z=0.0, w=1.0))\n`,
  'nav2_simple_commander/__init__.py': '',
  'nav2_simple_commander/robot_navigator.py': `import enum, json, os
class TaskResult(enum.Enum):
    UNKNOWN = 0
    SUCCEEDED = 1
    CANCELED = 2
    FAILED = 3
class _Clock:
    def now(self): return self
    def to_msg(self): return 'stamp'
class BasicNavigator:
    def __init__(self): self.log = {'calls': []}; self.polls = 0
    def get_clock(self): return _Clock()
    def _pose(self, p): return {'frame': p.header.frame_id, 'x': p.pose.position.x, 'y': p.pose.position.y, 'qz': p.pose.orientation.z, 'qw': p.pose.orientation.w}
    def setInitialPose(self, p): self.log['initial'] = self._pose(p); self.log['calls'].append('setInitialPose')
    def waitUntilNav2Active(self, navigator='bt_navigator', localizer='amcl'): self.log['calls'].append('waitUntilNav2Active:' + localizer)
    def goThroughPoses(self, poses, behavior_tree=''): self.log['calls'].append('goThroughPoses'); self.log['goals'] = [self._pose(p) for p in poses]; self.log['tree'] = behavior_tree
    def followWaypoints(self, poses): self.log['calls'].append('followWaypoints'); self.log['goals'] = [self._pose(p) for p in poses]
    def isTaskComplete(self): self.polls += 1; return self.polls > 2
    def cancelTask(self): self.log['calls'].append('cancelTask')
    def getResult(self):
        with open(os.environ['NAV2_STUB_LOG'], 'w') as f: json.dump(self.log, f)
        return TaskResult[os.environ.get('NAV2_STUB_RESULT', 'SUCCEEDED')]
`,
};

test('the runner is a dry run by default and sends the route to Nav2 only with --execute', { skip: !python && 'python3 is not installed' }, async () => {
  const pkg = await nav2Package(sampleWorld(), robot, goalRoute(), NOW), script = await nav2Script(sampleWorld(), robot, goalRoute(), NOW);
  withScript(script, (dir, file) => {
    const out = join(dir, 'pkg');
    assert.equal(run(['-I', file, '--out', out]).status, 0);
    const runner = join(out, 'run_route.py');
    // Dry run: plain python3 with no ROS installed, nothing sent.
    const dry = run(['-I', runner], { env: { PATH: process.env.PATH, ROS_DISTRO: 'humble' } });
    assert.equal(dry.status, 0, dry.stderr);
    assert.match(dry.stdout, /navigate-route\.humble\.xml/);
    assert.match(dry.stdout, /Dry run: nothing was sent/);
    const foxy = run(['-I', runner, '--distro', 'foxy']);
    assert.equal(foxy.status, 2);
    assert.match(foxy.stderr, /No packaged behaviour tree for ROS distro 'foxy'/);
    // With --execute, against the stand-ins.
    const stubs = join(dir, 'stubs');
    for (const [path, body] of Object.entries(STUBS)) { mkdirSync(join(stubs, path, '..'), { recursive: true }); writeFileSync(join(stubs, path), body); }
    const log = join(dir, 'nav.json'), env = { PATH: process.env.PATH, PYTHONPATH: stubs, NAV2_STUB_LOG: log, ROS_DISTRO: 'jazzy' };
    const live = run([runner, '--execute'], { env });
    assert.equal(live.status, 0, live.stderr + live.stdout);
    const sent = JSON.parse(readFileSync(log, 'utf8')), poses = pkg.route.poses;
    assert.deepEqual(sent.calls, ['setInitialPose', 'waitUntilNav2Active:amcl', 'goThroughPoses']);
    assert.equal(sent.tree, join(out, 'bt', 'navigate-route.jazzy.xml'));
    assert.equal(sent.goals.length, poses.length - 1, 'the start is the initial pose, not a goal');
    assert.ok(sent.goals.every(g => g.frame === 'map'));
    assert.deepEqual([sent.initial.x, sent.initial.y], [poses[0].x, poses[0].y]);
    const last = sent.goals.at(-1);
    assert.deepEqual([last.x, last.y], [16, -11.5]);
    assert.ok(Math.abs(2 * Math.atan2(last.qz, last.qw) - poses.at(-1).yaw) < 1e-9, 'yaw becomes a z-axis quaternion');
    const report = JSON.parse(readFileSync(join(out, 'run-report.json'), 'utf8'));
    assert.equal(report.result, 'SUCCEEDED');
    assert.equal(report.package, pkg.manifest.version);
    // A failed run exits 3, and the folder still verifies: the report is not one of the package's files.
    const failed = run([runner, '--execute', '--mode', 'waypoints', '--no-initial-pose'], { env: { ...env, NAV2_STUB_RESULT: 'FAILED' } });
    assert.equal(failed.status, 3);
    assert.deepEqual(JSON.parse(readFileSync(log, 'utf8')).calls, ['waitUntilNav2Active:amcl', 'followWaypoints']);
    assert.equal(run(['-I', file, '--verify', out]).status, 0);
  });
});

test('any map or robot name survives into every file without breaking it', { skip: !python && 'python3 is not installed' }, async () => {
  const hostile = `Bob's "room" ''' --> <x> \\ end\\\n`;
  const world = { ...sampleWorld(), schema: SCHEMA, name: hostile };
  const script = await nav2Script(world, { ...robot, name: hostile }, null, NOW);
  assert.match(script, /^#!\/usr\/bin\/env python3\n"""BrainSNN Nav2 site package: /);
  withScript(script, (dir, file) => {
    const out = join(dir, 'pkg'), write = run(['-I', file, '--out', out]);
    assert.equal(write.status, 0, write.stderr);
    const manifest = JSON.parse(readFileSync(join(out, 'manifest.json'), 'utf8'));
    assert.equal(manifest.site.name, hostile.slice(0, 160));
    const xml = run(['-I', '-c', 'import sys, xml.etree.ElementTree as ET\nfor p in sys.argv[1:]: ET.parse(p)', join(out, 'bt', 'navigate-route.jazzy.xml'), join(out, 'bt', 'navigate-route.humble.xml')]);
    assert.equal(xml.status, 0, xml.stderr);
  });
});

test('the Workspace offers the package, loads it on demand and caches it for offline use', () => {
  const shell = read('public/world/app.mjs');
  assert.match(shell, /data-action="nav2-export"/);
  assert.match(shell, /await import\('\.\/nav2-export\.mjs'\)/);
  assert.match(read('public/world/sw.js'), /'\.\/nav2-export\.mjs'/);
});

test('the package names the tightest point of the route, and it keeps at least the planned margin', async () => {
  for (const [id, margin] of [['cleaner', 0.1], ['vacuum', 0.05], ['amr', 0.15]]) {
    const r = { ...ROBOTS[id], margin }, world = { ...sampleWorld(), start: { x: 1.5, z: 1.2 } };
    const pkg = await nav2Package(world, r, routeWorld(world, r, { x: 16, z: 11.5 }), NOW), tight = pkg.manifest.checks.tightestPoint;
    assert.ok(tight.clearance_m >= margin - 1e-3, `${id}: ${tight.clearance_m} m >= ${margin} m`);
    assert.ok(tight.why.length >= 1, `${id}: names what is closest`);
    assert.match(pkg.files.find(f => f.path === 'README.txt').text, new RegExp(`${tight.clearance_m} m of clearance beyond the robot's corners at x ${tight.x}, y ${tight.y}`));
  }
  // A 1.4 m corridor: the tightest point is in it, at half its width less the robot's corner circle (to a grid cell).
  const corridor = { ...sampleWorld(), width: 10, depth: 4, start: { x: 1, z: 2 }, objects: [
    { id: 'top', name: 'Top wall', x: 4, z: 0, w: 2, d: 1.3 }, { id: 'bottom', name: 'Bottom wall', x: 4, z: 2.7, w: 2, d: 1.3 }] };
  const r = { ...ROBOTS.vacuum, margin: 0.05 }, pkg = await nav2Package(corridor, r, routeWorld(corridor, r, { x: 9, z: 2 }), NOW);
  const tight = pkg.manifest.checks.tightestPoint;
  // The planner grows boxes square (core.mjs blockers), so the corridor's tight stretch starts one clearance before it.
  assert.ok(tight.x >= 4 - 0.7 && tight.x <= 6 + 0.7, `in or at the mouth of the corridor (${tight.x})`);
  assert.ok(Math.abs(tight.clearance_m - (0.7 - Math.hypot(0.35, 0.35) / 2)) <= 0.06, `corridor clearance ${tight.clearance_m}`);
  assert.deepEqual(tight.why.sort(), ['Bottom wall', 'Top wall'].filter(n => tight.why.includes(n)).sort());
});

test('without AMCL the runner sends the start pose more than once, because nothing confirms it', { skip: !python && 'python3 is not installed' }, async () => {
  // Found in a real Nav2 run (tests/world/nav2_loopback_run.sh): BasicNavigator publishes the start pose once and only
  // retries for AMCL, so a pose sent before the simulator subscribed was lost and Nav2 abandoned bringup after 60 s.
  const pkg = await nav2Package(sampleWorld(), robot, goalRoute(), NOW), script = await nav2Script(sampleWorld(), robot, goalRoute(), NOW);
  assert.equal(pkg.manifest.formatTested.result.startsWith('SUCCEEDED'), true);
  assert.match(pkg.manifest.limitations.join(' '), /This package has not been run/);
  withScript(script, (dir, file) => {
    const out = join(dir, 'pkg');
    assert.equal(run(['-I', file, '--out', out]).status, 0);
    const stubs = join(dir, 'stubs');
    for (const [path, body] of Object.entries(STUBS)) { mkdirSync(join(stubs, path, '..'), { recursive: true }); writeFileSync(join(stubs, path), body); }
    const log = join(dir, 'nav.json');
    const res = run([join(out, 'run_route.py'), '--execute', '--localizer', 'robot_localization'], { env: { PATH: process.env.PATH, PYTHONPATH: stubs, NAV2_STUB_LOG: log, ROS_DISTRO: 'jazzy' } });
    assert.equal(res.status, 0, res.stderr);
    assert.deepEqual(JSON.parse(readFileSync(log, 'utf8')).calls, ['setInitialPose', 'setInitialPose', 'setInitialPose', 'waitUntilNav2Active:robot_localization', 'goThroughPoses']);
  });
});

test('verification stays bound to the original download when the folder manifest is changed', { skip: !python && 'python3 is not installed' }, async () => {
  const script = await nav2Script(sampleWorld(), robot, goalRoute(), NOW);
  withScript(script, (dir, file) => {
    const out = join(dir, 'pkg');
    assert.equal(run(['-I', file, '--out', out]).status, 0);
    const manifestPath = join(out, 'manifest.json');
    const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
    manifest.files = [];
    writeFileSync(manifestPath, JSON.stringify(manifest));
    const checked = run(['-I', file, '--verify', out]);
    assert.equal(checked.status, 1, checked.stdout + checked.stderr);
    assert.match(checked.stderr, /manifest.*original|original.*manifest/i);
  });
});

test('the runner refuses changed inputs even if the folder manifest was rehashed', { skip: !python && 'python3 is not installed' }, async () => {
  const script = await nav2Script(sampleWorld(), robot, goalRoute(), NOW);
  withScript(script, (dir, file) => {
    const out = join(dir, 'pkg');
    assert.equal(run(['-I', file, '--out', out]).status, 0);
    const path = join(out, 'route-poses.json');
    const route = JSON.parse(readFileSync(path, 'utf8'));
    route.poses.at(-1).x -= 0.1;
    writeFileSync(path, JSON.stringify(route));
    const manifestPath = join(out, 'manifest.json'), manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
    const entry = manifest.files.find(f => f.path === 'route-poses.json'), bytes = readFileSync(path);
    entry.bytes = bytes.length; entry.sha256 = createHash('sha256').update(bytes).digest('hex');
    writeFileSync(manifestPath, JSON.stringify(manifest));
    const checked = run(['-I', join(out, 'run_route.py'), '--execute']);
    assert.equal(checked.status, 2, checked.stdout + checked.stderr);
    assert.match(checked.stderr, /integrity/i);
    assert.doesNotMatch(checked.stderr, /ModuleNotFoundError|rclpy/);
  });
});

test('a supplied route must still match the current map and validated robot', async () => {
  const stale = goalRoute();
  stale.route[1] = { x: 4, z: 2.4 };
  await assert.rejects(nav2Package(sampleWorld(), robot, stale, NOW), /route.*current|current.*route/i);
  await assert.rejects(nav2Package(sampleWorld(), { ...robot, width: 0.01 }, goalRoute(), NOW), /Robot width/);
  await assert.rejects(nav2Package({ ...sampleWorld(), start: { x: 1.3, z: 1 } }, robot, goalRoute(), NOW), /route.*current|current.*route/i);
});

test('invalid execution timeouts are rejected before any ROS import', { skip: !python && 'python3 is not installed' }, async () => {
  const script = await nav2Script(sampleWorld(), robot, goalRoute(), NOW);
  withScript(script, (dir, file) => {
    const out = join(dir, 'pkg');
    assert.equal(run(['-I', file, '--out', out]).status, 0);
    for (const timeout of ['nan', 'inf', '0', '-1']) {
      const result = run(['-I', join(out, 'run_route.py'), '--timeout', timeout]);
      assert.equal(result.status, 2, timeout + result.stdout + result.stderr);
      assert.match(result.stderr, /timeout/i);
    }
  });
});

test('the execution deadline also bounds Nav2 startup and reports a timeout', { skip: !python && 'python3 is not installed' }, async () => {
  const script = await nav2Script(sampleWorld(), robot, goalRoute(), NOW);
  withScript(script, (dir, file) => {
    const out = join(dir, 'pkg');
    assert.equal(run(['-I', file, '--out', out]).status, 0);
    const stubs = join(dir, 'stubs');
    for (const [path, body] of Object.entries(STUBS)) {
      mkdirSync(join(stubs, path, '..'), { recursive: true });
      const patched = path.endsWith('robot_navigator.py')
        ? body.replace("self.log['calls'].append('waitUntilNav2Active:' + localizer)", "self.log['calls'].append('waitUntilNav2Active:' + localizer); __import__('time').sleep(60)")
        : body;
      writeFileSync(join(stubs, path), patched);
    }
    const log = join(dir, 'nav.json');
    const result = run([join(out, 'run_route.py'), '--execute', '--no-initial-pose', '--timeout', '0.2'], {
      env: { PATH: process.env.PATH, PYTHONPATH: stubs, NAV2_STUB_LOG: log, ROS_DISTRO: 'jazzy' }, timeout: 4000,
    });
    assert.equal(result.status, 3, result.stdout + result.stderr + result.error);
    assert.equal(JSON.parse(readFileSync(join(out, 'run-report.json'), 'utf8')).result, 'TIMED_OUT');
    assert.doesNotMatch(result.stdout, /Nav2 result: SUCCEEDED/);
  });
});
