#!/usr/bin/env node
/**
 * Builds the Hugging Face dataset "brainsnn-practice-rooms" (docs/huggingface.md) from the code the site runs:
 * the robot game's rooms and levels (public/world/game-core.mjs), the Workspace sample room (core.mjs) and the
 * Genesis World exporter (genesis-export.mjs). Nothing here is measured from a real building: every room is authored.
 *
 *   node scripts/huggingface/build-dataset.mjs            # writes huggingface/dataset/data and genesis
 *   node scripts/huggingface/build-dataset.mjs --check    # exits 1 if the committed files are out of date
 */
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const WORLD = join(ROOT, 'brainsnn-r3f-app', 'public', 'world');
const OUT = join(ROOT, 'huggingface', 'dataset');
// A fixed date keeps the files byte-for-byte reproducible; bump it when the rooms change on purpose.
export const DATASET_DATE = new Date('2026-12-05T00:00:00Z');

const core = await import(join(WORLD, 'core.mjs'));
const game = await import(join(WORLD, 'game-core.mjs'));
const { genesisMap, genesisScript } = await import(join(WORLD, 'genesis-export.mjs'));

// Winning moves a player can make with the arrows, in order (the browser smoke plays the same ones).
const SOLUTIONS = {
  'make-room': [['boxes', '+x +x +z +z']],
  fit: [['rolling', '+x +x +z +z']],
  'before-after': [['island', '-x -x -x']],
};
const STEP = { '+x': [game.STEP, 0], '-x': [-game.STEP, 0], '+z': [0, game.STEP], '-z': [0, -game.STEP] };
// The Workspace sample room's far corner, the goal CI drives in Genesis (tests/world/test_genesis_export.py).
const SAMPLE_GOAL = { x: 16, z: 11.5 };

const mm = v => (v == null ? null : Math.round(v * 1000) / 1000);

function play(level, steps) {
  let world = game.roomFor(level);
  for (const [id, path] of steps) {
    for (const token of path.split(' ')) {
      const [dx, dz] = STEP[token];
      const next = game.moveObject(level, world, id, dx, dz);
      if (!next.moved) throw new Error(`${level.id}: ${id} ${token} was refused (${next.reason})`);
      world = next.world;
    }
  }
  return world;
}

/** The map the Genesis file embeds. A room the robot cannot cross keeps its shape with no route and no plan. */
function mapFor(world, robot, result) {
  if (result) return genesisMap(world, robot, result, { now: DATASET_DATE });
  const w = core.normalizeWorld(world);
  return {
    schema: 'brainsnn.genesis-scene.v1', exportedAt: DATASET_DATE.toISOString(), source: 'BrainSNN Workspace',
    name: w.name, provenance: w.provenance, scaleReviewed: w.scaleReviewed, mapReviewed: w.mapReviewed,
    width: w.width, depth: w.depth, floor: w.floor || [[0, 0], [w.width, 0], [w.width, w.depth], [0, w.depth]],
    start: { x: mm(w.start.x), z: mm(w.start.z) },
    objects: w.objects.map(o => ({ id: o.id, name: o.name, kind: o.kind, x: mm(o.x), z: mm(o.z), w: mm(o.w), d: mm(o.d), h: mm(o.h) })),
    robot: { name: robot.name, width: robot.width, depth: robot.depth, speed: robot.speed, margin: robot.margin ?? 0.1 },
    route: [], plan: null,
  };
}

function row({ id, source, level = null, variant = null, world, robot, goal, outcome, stars = null, moves = {} }) {
  const result = outcome.reached ? outcome.result : null;
  const map = mapFor(world, robot, result);
  return {
    id, source, room: map.name, level, variant, moves,
    robot: map.robot, goal: { x: mm(goal.x), z: mm(goal.z) },
    reached: Boolean(result), reason: result ? null : outcome.reason,
    route_m: result ? mm(result.distance) : null,
    travel_s: result ? Math.round(result.travelSeconds * 10) / 10 : null,
    reachable_area_m2: result ? mm(result.reachableArea) : null,
    clearance_m: outcome.clearance == null ? null : mm(outcome.clearance),
    stars, objects: map.objects.length, genesis_map: map,
  };
}

export function buildRows() {
  const rows = [];
  for (const level of game.LEVELS.filter(l => !l.unscored)) {
    const start = game.roomFor(level), robot = game.robotFor(level);
    const baseline = game.run(level, start);
    const variants = [['start', start, baseline]];
    if (SOLUTIONS[level.id]) {
      const solved = play(level, SOLUTIONS[level.id]);
      variants.push(['solved', solved, game.run(level, solved)]);
    }
    for (const [variant, world, outcome] of variants) {
      rows.push(row({
        id: `game-${level.id}-${variant}`, source: 'robot-game', level: level.id, variant, world, robot, goal: level.goal, outcome,
        stars: game.score(level, outcome, baseline).stars, moves: game.movesOf(level, world),
      }));
    }
  }
  const sample = core.sampleWorld();
  for (const [key, spec] of Object.entries(core.ROBOTS)) {
    const robot = { ...spec, margin: 0.1 };
    let outcome;
    try { outcome = { reached: true, result: core.routeWorld(sample, robot, SAMPLE_GOAL) }; }
    catch (error) { outcome = { reached: false, reason: error.message }; }
    rows.push(row({ id: `workspace-sample-${key}`, source: 'workspace-sample', world: sample, robot, goal: SAMPLE_GOAL, outcome }));
  }
  return rows;
}

/** One Genesis runner for every row: the exporter's own Python file, with the embedded map swapped for a row lookup. */
export function buildRunner(rows) {
  const first = rows.find(r => r.reached && r.source === 'workspace-sample');
  const script = genesisScript(core.sampleWorld(), first.robot, null, { now: DATASET_DATE });
  const lines = script.split('\n');
  const mapLine = lines.findIndex(l => l.startsWith("MAP = json.loads(r'''"));
  const docEnd = lines.findIndex((l, i) => i > 1 && l.startsWith('"""'));
  if (mapLine < 0 || docEnd < 0) throw new Error('the Genesis export changed shape; update buildRunner');
  const fileName = script.match(/python (brainsnn-[a-z0-9-]+-genesis\.py)/)[1];
  // The exporter's header names one room and ends with its "Route:" line; the usage text after it is shared.
  const routeLine = lines.findIndex(l => l.startsWith('Route: '));
  if (routeLine < 0 || routeLine > docEnd) throw new Error('the Genesis export header changed shape; update buildRunner');
  const usage = lines.slice(routeLine + 1, docEnd).join('\n').replaceAll(`python ${fileName}`, 'python run_room.py ROOM_ID');
  const loader = String.raw`def _room_map():
    # The first argument names a row of data/rooms.jsonl; the rest are this file's own options.
    import os
    if len(sys.argv) < 2 or sys.argv[1].startswith('-'):
        sys.exit('usage: python run_room.py ROOM_ID [--cpu] [--strict] [--video run.mp4] [--help]  (ids: the "id" column of data/rooms.jsonl)')
    room_id = sys.argv.pop(1)
    path = os.environ.get('BRAINSNN_ROOMS') or os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'data', 'rooms.jsonl')
    with open(path, encoding='utf-8') as rows:
        for line in rows:
            row = json.loads(line)
            if row['id'] == room_id:
                if not row['genesis_map']['route']:
                    sys.exit('%s has no route to drive: %s' % (room_id, row['reason']))
                return row['genesis_map']
    sys.exit('no row %r in %s' % (room_id, path))


MAP = _room_map()`;
  return [
    lines[0],
    `"""Run any room of the BrainSNN practice-rooms dataset in Genesis World.

Each row of data/rooms.jsonl carries the map BrainSNN's Workspace would embed in its "physics test for Genesis
World" download: the floor, every object as a box, the robot's size and speed, and BrainSNN's planned route. This
file is that download's own Python, reading the map from the dataset instead of from a string in the file.
${usage}`,
    ...lines.slice(docEnd, mapLine),
    loader,
    ...lines.slice(mapLine + 1),
  ].join('\n').replaceAll(fileName, 'run_room.py');
}

export async function build({ check = false } = {}) {
  const rows = buildRows();
  const files = {
    'data/rooms.jsonl': rows.map(r => JSON.stringify(r)).join('\n') + '\n',
    'genesis/run_room.py': buildRunner(rows),
  };
  const stale = [];
  for (const [name, text] of Object.entries(files)) {
    const path = join(OUT, name);
    if (check) {
      const current = await readFile(path, 'utf8').catch(() => null);
      if (current !== text) stale.push(name);
    } else {
      await mkdir(dirname(path), { recursive: true });
      await writeFile(path, text);
    }
  }
  return { rows, files, stale };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const check = process.argv.includes('--check');
  const { rows, files, stale } = await build({ check });
  if (check && stale.length) {
    console.error(`out of date: ${stale.join(', ')}. Run node scripts/huggingface/build-dataset.mjs`);
    process.exit(1);
  }
  for (const r of rows) console.log(`${r.id.padEnd(30)} ${r.reached ? `${r.route_m.toFixed(1)} m` : 'no route'}${r.stars == null ? '' : `, ${r.stars} stars`}`);
  console.log(Object.entries(files).map(([n, t]) => `${n} ${t.length} bytes`).join('\n'));
}
