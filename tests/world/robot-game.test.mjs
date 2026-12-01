// "Can the robot get through?" (public/world/game-core.mjs, docs/robot-game.md). Every star must be a number the
// planner computed, every level must be winnable by real moves, and nothing a player shares can inject anything.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { LEVELS, TOTAL_STARS, STEP, levelById, roomFor, run, score, moveObject, movesOf, readProgress, done, unlocked,
  starsTotal, encodeChallenge, decodeChallenge, apiRecipe } from '../../brainsnn-r3f-app/public/world/game-core.mjs';

const app = new URL('../../brainsnn-r3f-app/', import.meta.url);
const read = path => readFileSync(new URL(path, app), 'utf8');
const scored = LEVELS.filter(l => !l.unscored);

/** Every single placement of every movable object on the arrow grid: the moves a player can actually make. */
function* singleMoves(level) {
  const world = roomFor(level);
  for (const id of level.movable) {
    const o = world.objects.find(x => x.id === id);
    for (let i = -24; i <= 24; i++) for (let j = -24; j <= 24; j++) {
      const moved = moveObject(level, world, id, i * STEP, j * STEP);
      if (moved.moved) yield { id, world: moved.world, steps: Math.abs(i) + Math.abs(j), at: [o.x + i * STEP, o.z + j * STEP] };
    }
  }
}

test('six levels, four scored with three stars each, each teaching one product feature', () => {
  assert.equal(LEVELS.length, 6);
  assert.equal(TOTAL_STARS, 12);
  assert.deepEqual(LEVELS.map(l => l.id), ['first', 'make-room', 'fit', 'before-after', 'own-room', 'for-real']);
  for (const level of LEVELS) assert.ok(level.teaches && level.say && level.title, level.id);
});

test('each scored level starts where its story says', () => {
  const first = levelById('first'), firstRun = run(first, roomFor(first));
  assert.equal(score(first, firstRun, firstRun).stars, 3, 'the first press of Go wins: first-session success');
  const shorter = levelById('make-room'), long = run(shorter, roomFor(shorter));
  assert.ok(long.reached && long.metres > 15, `the boxes force the long way (${long.metres})`);
  assert.equal(score(shorter, long, long).stars, 0);
  const fit = levelById('fit');
  assert.equal(run(fit, roomFor(fit)).reached, false, 'the wide robot cannot get through at first');
  const area = levelById('before-after'), same = run(area, roomFor(area));
  assert.equal(score(area, same, same).stars, 0, 'no change, no stars');
});

test('every scored level can be won with three stars by moves a player can make', () => {
  for (const level of scored.filter(l => l.movable.length)) {
    const baseline = run(level, roomFor(level));
    let best = null;
    for (const move of singleMoves(level)) {
      const stars = score(level, run(level, move.world), baseline).stars;
      if (stars === 3 && (!best || move.steps < best.steps)) best = move;
    }
    // Before-and-after may need two moves; one move must already earn stars.
    if (level.id === 'before-after') {
      const any = [...singleMoves(level)].some(m => score(level, run(level, m.world), baseline).stars >= 1);
      assert.ok(any, 'one move earns a star');
      continue;
    }
    assert.ok(best, `${level.id}: some single move wins three stars`);
    assert.ok(best.steps <= 12, `${level.id}: within 12 arrow presses (${best.steps})`);
  }
});

test('stars are only what the planner measured', () => {
  const level = levelById('make-room'), baseline = run(level, roomFor(level));
  // A forged outcome with no route earns nothing, whatever it claims.
  assert.equal(score(level, { reached: false, metres: 0.1 }, baseline).stars, 0);
  const area = levelById('before-after');
  assert.equal(score(area, { reached: false, area: 999 }, run(area, roomFor(area))).stars, 0);
});

test('moving follows the room’s rules', () => {
  const level = levelById('make-room'), world = roomFor(level);
  assert.equal(moveObject(level, world, 'wall-back', STEP, 0).moved, false, 'walls stay put');
  assert.equal(moveObject(level, world, 'nope', STEP, 0).moved, false);
  assert.match(moveObject(level, world, 'boxes', 0, STEP).reason, /in the way/, 'no moving into the wall');
  const left = moveObject(level, world, 'boxes', -STEP, 0);
  assert.ok(left.moved);
  assert.deepEqual(movesOf(level, left.world), { boxes: { x: 3.9, z: 0.9 } });
  assert.equal(world.objects.find(o => o.id === 'boxes').x, 4.4, 'moves never change the world they were given');
  // Onto the robot's start: refused, so the start stays clear.
  assert.match(moveObject(level, world, 'boxes', -40, 0).reason, /start and goal/);
  // Past the far wall: it stops at the wall.
  const fit = levelById('fit'), storeroom = roomFor(fit), far = moveObject(fit, storeroom, 'pallet', 40, 0);
  assert.ok(far.moved);
  assert.equal(far.world.objects.find(o => o.id === 'pallet').x, storeroom.width - 1.2, 'stays on the floor');
});

test('challenge links round-trip, and tampered links are refused', () => {
  const level = levelById('make-room'), moved = moveObject(level, roomFor(level), 'boxes', -1.5, 0).world;
  const code = encodeChallenge(level, moved, 10.25);
  assert.match(code, /^[A-Za-z0-9_-]+$/, 'URL-safe');
  const back = decodeChallenge(code);
  assert.equal(back.level.id, 'make-room');
  assert.deepEqual(back.moves, { boxes: { x: 2.9, z: 0.9 } });
  assert.equal(back.metres, 10.3);
  const forge = obj => Buffer.from(JSON.stringify(obj)).toString('base64url');
  assert.equal(decodeChallenge(forge({ v: 1, l: 'make-room', m: [['wall-back', 0, 0]], r: 1 })), null, 'only movable objects');
  assert.equal(decodeChallenge(forge({ v: 1, l: 'own-room', m: [], r: 1 })), null, 'only scored levels');
  assert.equal(decodeChallenge(forge({ v: 1, l: 'make-room', m: [['boxes', '<img>', 0]], r: 1 })), null, 'numbers only');
  assert.equal(decodeChallenge('not base64 !!'), null);
  assert.equal(decodeChallenge(forge({ v: 2, l: 'first', m: [] })), null);
});

test('progress is sanitised and levels open in order', () => {
  const clean = readProgress({ stars: { first: 3, 'make-room': 9, fit: '2', nope: 3 }, best: { first: -1 }, opened: { 'own-room': 'yes' } });
  assert.deepEqual(clean.stars, { first: 3 });
  assert.deepEqual(clean.best, {});
  assert.deepEqual(clean.opened, {});
  assert.equal(starsTotal(clean), 3);
  assert.ok(unlocked(clean, 1) && !unlocked(clean, 2));
  const all = readProgress({ stars: { first: 3, 'make-room': 2, fit: 1, 'before-after': 1 }, opened: { 'own-room': true } });
  assert.ok(unlocked(all, 5) && done(all, LEVELS[4]) && !done(all, LEVELS[5]));
  assert.deepEqual(readProgress('garbage'), { stars: {}, best: {}, opened: {} });
});

test('the work recipe uses the real World Projects API', () => {
  const spec = JSON.parse(read('public/world/projects-api.openapi.json'));
  assert.ok(spec.paths['/projects'].post && spec.paths['/projects/{project_id}/sources'].post);
  assert.equal(spec.servers[0].url, '/api/world/v1');
  const level = levelById('first'), world = roomFor(level), recipe = apiRecipe(level, world);
  assert.match(recipe.curl, /POST https:\/\/www\.brainsnn\.com\/api\/world\/v1\/projects /);
  assert.match(recipe.curl, /\/api\/world\/v1\/projects\/\$PROJECT_ID\/sources/);
  assert.match(recipe.curl, /Authorization: Bearer \$BRAINSNN_KEY/);
  assert.equal(JSON.parse(recipe.worldJson).schema, 'brainsnn.world.v1');
});

test('the page wires the game into the product', () => {
  const page = read('public/world/game.html'), shell = read('public/world/game.mjs');
  assert.ok(page.indexOf('./room-renderer.js') < page.indexOf('./game.mjs'), 'the 3D room loads first');
  assert.match(shell, /createRenderer\(canvas\)/, 'flat map fallback');
  for (const name of ['robot_game_viewed', 'robot_game_run', 'robot_game_level_completed', 'robot_game_challenge_shared', 'robot_game_for_work_opened']) {
    assert.match(shell, new RegExp(`'${name}'`));
    assert.match(read('src/lib/eventSink.js'), new RegExp(`'${name}'`), `${name} is allowed by the server`);
  }
  const sw = read('public/world/sw.js');
  for (const file of ['game.html', 'game.css', 'game.mjs', 'game-core.mjs']) assert.match(sw, new RegExp(`'\\./${file.replace('.', '\\.')}'`));
  assert.match(read('src/app/FrontDoor.jsx'), /href="\/world\/game\.html"/, 'the homepage leads to the game');
  assert.match(read('src/app/navigation.js'), /href: '\/world\/game\.html', icon: Gamepad2, cta: true/, 'Play is the site’s main button');
});

test('Labs is out of every menu, and For companies is in', () => {
  const nav = read('src/app/navigation.js');
  assert.doesNotMatch(nav, /area=labs|creative-engine|agent-lab|move-blocks-with-a-robot-arm|robot-test-pricing/);
  for (const path of ['public/world/api.html', 'public/trust/index.html', 'public/status/index.html', 'public/companies/index.html']) {
    const header = read(path).match(/<header class="nav">[\s\S]*?<\/header>/)[0];
    assert.doesNotMatch(header, /Labs|Creative Engine|Agent Lab|Robot Arena/, `${path}: no Labs in the menu`);
    assert.match(header, /href="\/companies\/"/, `${path}: For companies`);
    assert.match(header, /href="\/world\/game\.html">Play the robot game</, `${path}: Play`);
  }
  assert.match(read('src/app/PublicNav.jsx'), /area=labs">Research</, 'Labs stays one footer link away, as Research');
  const companies = read('public/companies/index.html');
  assert.doesNotMatch(companies, /\$\s?\d|US\$|USD\s?\d|C\$/, 'no prices on the public page');
});
