// The Hugging Face dataset and Space (docs/huggingface.md): the committed files are what the generator makes from the
// code the site runs, every row is consistent, and the Space frames the one page the server lets Hugging Face frame.
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import test from 'node:test';

const root = new URL('../../', import.meta.url);
const read = path => readFileSync(new URL(path, root), 'utf8');
const { build, buildRows, DATASET_DATE } = await import(new URL('scripts/huggingface/build-dataset.mjs', root));
const { FRAMEABLE_PAGES, contentSecurityPolicyFor } = await import(new URL('brainsnn-r3f-app/src/server/securityHeaders.js', root));

const frontMatter = text => {
  const match = text.match(/^---\n([\s\S]*?)\n---\n/);
  assert.ok(match, 'the card starts with YAML front matter');
  return match[1];
};

test('the committed dataset files are exactly what the generator makes', async () => {
  const { stale, files } = await build({ check: true });
  assert.deepEqual(stale, [], 'run node scripts/huggingface/build-dataset.mjs and commit the result');
  assert.ok(files['data/rooms.jsonl'].endsWith('\n'));
  assert.equal(DATASET_DATE.toISOString(), '2026-12-05T00:00:00.000Z', 'a fixed date keeps the files reproducible');
});

test('every row is consistent: a route when it was reached, none when it was not', () => {
  const rows = buildRows();
  assert.equal(rows.length, 12);
  assert.equal(new Set(rows.map(r => r.id)).size, rows.length, 'ids are unique');
  for (const r of rows) {
    const map = r.genesis_map;
    assert.equal(map.schema, 'brainsnn.genesis-scene.v1', r.id);
    assert.equal(map.provenance, 'authored', `${r.id}: the rooms are authored, not captured`);
    assert.equal(map.objects.length, r.objects, r.id);
    assert.deepEqual(map.robot, r.robot, r.id);
    if (r.reached) {
      assert.equal(r.reason, null, r.id);
      assert.ok(map.route.length > 2, r.id);
      assert.deepEqual(map.route[0], map.start, `${r.id}: the route starts at the start`);
      assert.deepEqual(map.route.at(-1), r.goal, `${r.id}: the route ends at the goal`);
      assert.equal(map.plan.distance, r.route_m, r.id);
    } else {
      assert.ok(r.reason, `${r.id}: an unreachable room says why`);
      assert.deepEqual(map.route, [], r.id);
      assert.equal(map.plan, null, r.id);
      assert.equal(r.route_m, null, r.id);
    }
  }
  const byId = Object.fromEntries(rows.map(r => [r.id, r]));
  assert.ok(byId['game-make-room-start'].route_m > byId['game-make-room-solved'].route_m, 'moving the boxes shortens the route');
  assert.equal(byId['game-fit-start'].reached, false);
  assert.equal(byId['game-fit-solved'].reached, true);
  assert.equal(byId['workspace-sample-forklift'].reached, false, 'the forklift does not fit through the start');
});

test('the dataset card lists every row, points at the data file and says the rooms are authored', () => {
  const card = read('huggingface/dataset/README.md'), yaml = frontMatter(card);
  assert.match(yaml, /^license: mit$/m);
  assert.match(yaml, /path: data\/rooms\.jsonl$/m);
  for (const r of buildRows()) assert.match(card, new RegExp(`^\\| \`${r.id}\` \\|`, 'm'), `${r.id} is in the Rows table`);
  assert.match(card, /authored, not captured/);
  assert.match(card, /python genesis\/run_room\.py game-first-start/);
});

test('the Genesis runner reads its room from the dataset instead of embedding one', () => {
  const runner = read('huggingface/dataset/genesis/run_room.py');
  assert.match(runner, /^MAP = _room_map\(\)$/m);
  assert.doesNotMatch(runner, /MAP = json\.loads\(r'''/, 'no embedded map');
  assert.doesNotMatch(runner, /brainsnn-[a-z0-9-]+-genesis\.py/, 'no download file name left over');
  assert.match(runner, /has no route to drive/);
  assert.match(runner, /python run_room\.py ROOM_ID --strict/);
});

test('the Space is a static page that frames the one page Hugging Face may frame', () => {
  const yaml = frontMatter(read('huggingface/space/README.md'));
  assert.match(yaml, /^sdk: static$/m);
  assert.match(yaml, /^app_file: index\.html$/m);
  assert.ok(existsSync(new URL('huggingface/space/index.html', root)));
  const page = read('huggingface/space/index.html');
  const frames = [...page.matchAll(/<iframe src="([^"]+)"/g)].map(m => m[1]);
  assert.deepEqual(frames, ['https://www.brainsnn.com/world/game.html?from=huggingface']);
  const path = new URL(frames[0]).pathname;
  assert.ok(Object.hasOwn(FRAMEABLE_PAGES, path), `${path} must be frameable, or the Space shows an error`);
  // huggingface.co frames the Space's static app on *.hf.space, which frames the game: both must be allowed.
  const ancestors = contentSecurityPolicyFor(path).match(/frame-ancestors ([^;]+)/)[1].split(' ');
  for (const origin of ["'self'", 'https://huggingface.co', 'https://*.hf.space']) assert.ok(ancestors.includes(origin), origin);
  assert.ok(new URL('https://slavazeph-brainsnn-robot-game.static.hf.space').hostname.endsWith('.hf.space'));
  assert.match(page, /https:\/\/huggingface\.co\/datasets\/slavazeph\/brainsnn-practice-rooms/);
});

test('the framed game opens links to the rest of the site in a new tab and tags its events', () => {
  const shell = read('brainsnn-r3f-app/public/world/game.mjs');
  assert.match(shell, /window\.self !== window\.top/);
  assert.match(shell, /link\.target = '_blank'/);
  assert.match(shell, /link\.rel = 'noopener'/);
  assert.match(shell, /embed \? \{ \.\.\.properties, embed \} : properties/);
});
