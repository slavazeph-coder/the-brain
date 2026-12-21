/**
 * "Can the robot get through?" — the page (game.html). game-core.mjs holds the rules; this file draws the room
 * (the three.js room where WebGL works, the flat map elsewhere), lets the player pick and move things, runs the
 * planner on Go and shows the stars with the numbers behind them.
 *
 * Progress is a per-browser convenience (localStorage, wrapped in try/catch). Funnel events go to /api/events with
 * names the server allows (src/lib/eventSink.js); nothing about the room leaves the browser unless the player shares
 * a challenge link, which carries only the level, the moves and the route length.
 */
import { LEVELS, TOTAL_STARS, GAME_KEY, STEP, levelById, roomFor, run, score, moveObject, movesOf, readProgress, done,
  unlocked, starsTotal, encodeChallenge, decodeChallenge, apiRecipe, robotFor } from './game-core.mjs';
import { createRenderer } from './renderer.mjs';
import { createRoutePlayback, drawSpeedLines } from './game-motion.mjs';

const $ = id => document.getElementById(id);
function el(tag, attrs = {}, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(attrs)) {
    if (value === undefined || value === null || value === false) continue;
    if (key === 'text') node.textContent = value; else if (key.startsWith('on')) node.addEventListener(key.slice(2), value); else node.setAttribute(key, value === true ? '' : value);
  }
  node.append(...children.filter(Boolean));
  return node;
}
function load() { try { return readProgress(JSON.parse(localStorage.getItem(GAME_KEY) || 'null')); } catch { return readProgress(null); } }
function save() {
  if (practice) return;
  try { localStorage.setItem(GAME_KEY, JSON.stringify(progress)); } catch { /* storage may be unavailable */ }
}
// Hugging Face shows this page inside its Space (huggingface/space). Only this page may be framed by another site
// (src/server/securityHeaders.js), so in a frame, links to the rest of BrainSNN open in a new tab instead of failing
// inside the frame, and events say where the game was played.
const framed = (() => { try { return window.self !== window.top; } catch { return true; } })();
const byHuggingFace = () => new URLSearchParams(location.search).get('from') === 'huggingface'
  || [...(location.ancestorOrigins || [])].some(o => o === 'https://huggingface.co' || o.endsWith('.hf.space'));
const embed = !framed ? '' : (byHuggingFace() ? 'huggingface' : 'frame');
if (framed) {
  document.addEventListener('click', event => {
    const link = event.target.closest?.('a[href]');
    if (!link || link.target) return;
    const url = new URL(link.href, location.href);
    if (url.origin === location.origin && url.pathname === location.pathname) return;  // levels, anchors and this page
    link.target = '_blank';
    link.rel = 'noopener';
  }, true);
}
function send(event, properties = {}) {
  try {
    const body = JSON.stringify({ event, properties: embed ? { ...properties, embed } : properties, path: location.pathname });
    if (navigator.sendBeacon) navigator.sendBeacon('/api/events', new Blob([body], { type: 'application/json' }));
    else fetch('/api/events', { method: 'POST', headers: { 'content-type': 'application/json' }, body, keepalive: true }).catch(() => {});
  } catch { /* analytics must never break the game */ }
}
const metres = v => `${v.toFixed(1)} m`;
const reducedMotion = () => matchMedia?.('(prefers-reduced-motion: reduce)').matches;

let progress, index = 0, level = null, world = null, baseline = null, picked = '', last = null, playback = null, challenge = null, view = 'iso', playedWorld = null;
let practice = false;
const canvas = $('game-canvas');
let renderer;
try {
  const room3d = window.BrainSNNRoomRenderer;
  renderer = (room3d?.supported() && new URLSearchParams(location.search).get('view') !== 'map' ? room3d.create(canvas) : null) || createRenderer(canvas);
} catch { renderer = createRenderer(canvas); }
document.documentElement.dataset.renderer = renderer.kind === '3d' ? '3d' : 'map';

function renderLevels() {
  if (practice) {
    $('game-total').textContent = `${progress.stars[level.id] || 0} of 3 stars`;
    return;
  }
  $('game-levels').replaceChildren(...LEVELS.map((l, i) => {
    const open = i === index || unlocked(progress, i) || challenge?.level.id === l.id, stars = progress.stars[l.id] || 0;
    const label = `Level ${i + 1}: ${l.title}${l.unscored ? '' : `, ${stars} of 3 stars`}${open ? '' : ' (locked)'}`;
    return el('li', {}, el('button', { type: 'button', text: String(i + 1), 'aria-label': label, title: label, disabled: !open,
      class: done(progress, l) ? 'is-done' : '', 'aria-current': i === index ? 'step' : undefined, onclick: () => showLevel(i) }));
  }));
  $('game-total').textContent = `${starsTotal(progress)} of ${TOTAL_STARS} stars`;
}
function showStars(count, pop = false) {
  const box = $('game-stars');
  box.replaceChildren(...[0, 1, 2].map(i => el('span', { class: `${i < count ? 'on' : ''}${pop && i < count ? ' pop' : ''}`, text: '★' })));
  box.setAttribute('aria-label', `${count} of 3 stars`);
  if (pop) setTimeout(() => box.querySelectorAll('.pop').forEach(s => s.classList.remove('pop')), 320);
}
const motionPreference = matchMedia('(prefers-reduced-motion: reduce)');
let follow = new URLSearchParams(location.search).get('camera') === 'follow' && !motionPreference.matches;
function refreshFollow() {
  $('follow').hidden = !renderer.setMotion || !!level?.unscored || motionPreference.matches;
  $('follow').setAttribute('aria-pressed', String(follow));
}
function stopAnimation() {
  if (!playback) return;
  cancelAnimationFrame(playback.frame);
  playback = null;
  renderer.setMotion?.(null);
  $('route-playback').hidden = $('motion-lines').hidden = true;
  $('hint').hidden = false;
}
function endPlayback() {
  if (!playback) return;
  const {outcome} = playback;
  const restoreFocus = $('route-playback').contains(document.activeElement);
  stopAnimation();
  renderer.setCursor(1);
  finish(outcome);
  if (restoreFocus) $('go').focus({preventScroll: true});
}
function paintPlayback() {
  const pose = playback.route.sample(playback.elapsed / playback.duration);
  pose.follow = follow;
  if (renderer.setMotion) renderer.setMotion(pose);
  else renderer.setCursor(pose.cursor);
  $('motion-lines').hidden = !follow;
  if (follow) drawSpeedLines($('motion-lines'), pose);
  $('route-progress').style.transform = 'scaleX(' + pose.progress + ')';
  const reading = metres(pose.distanceM) + ' / ' + metres(playback.route.length);
  if ($('route-distance').textContent !== reading) $('route-distance').textContent = reading;
}
function step(now) {
  if (!playback || playback.paused) return;
  playback.elapsed = Math.max(0, now - playback.began);
  if (playback.elapsed >= playback.duration || motionPreference.matches) return endPlayback();
  paintPlayback();
  playback.frame = requestAnimationFrame(step);
}
function pausePlayback() {
  if (!playback) return;
  playback.paused = !playback.paused;
  if (playback.paused) cancelAnimationFrame(playback.frame);
  else {
    playback.began = performance.now() - playback.elapsed;
    playback.frame = requestAnimationFrame(step);
  }
  $('route-pause').textContent = playback.paused ? 'Resume' : 'Pause';
}
$('route-pause').onclick = pausePlayback;
$('route-end').onclick = endPlayback;
document.addEventListener('visibilitychange', () => {
  if (document.hidden && playback && !playback.paused) pausePlayback();
});
motionPreference.addEventListener('change', () => {
  if (motionPreference.matches) { follow = false; endPlayback(); }
  refreshFollow();
});
function chooseFollow(value) {
  follow = value && !motionPreference.matches && !!renderer.setMotion;
  if (follow && view === 'top') {
    view = 'iso'; renderer.setMode(view); $('above').setAttribute('aria-pressed', 'false');
  }
  refreshFollow();
  if (playback) paintPlayback();
  else if (!picked && !level.unscored) $('hint').textContent = follow ? 'Press Go to follow the robot.' : 'Press Go to see the whole route.';
}
$('follow').onclick = () => chooseFollow(!follow);

// Only authored games carry moves, using the existing bounded challenge format.
// The fragment stays in the browser. A plain link is enough for non-game pages.
function updateRoomLink() {
  const link = $('play-room');
  if (!link) return;
  link.href = '/world/play/index.html' + (level.unscored ? '' : '#room=' + encodeChallenge(level, world, 0));
  link.textContent = level.unscored ? 'Play robot missions' : 'Try this room in robot missions';
}
function showLevel(i, { moves = {}, quiet = false } = {}) {
  stopAnimation(); drop();
  index = i; level = LEVELS[i]; last = null;
  refreshFollow();
  $('level-count').textContent = practice ? 'Practice room' : `Level ${i + 1} of ${LEVELS.length}`;
  $('level-title').textContent = level.title;
  $('level-say').textContent = level.say;
  $('result').replaceChildren();
  $('challenge').hidden = !(challenge && challenge.level.id === level.id);
  $('next').hidden = true;
  $('go').disabled = false;
  $('object-picker').disabled = false;
  const extra = $('extra');
  if (level.unscored) {
    progress.opened[level.id] = true; save();
    $('game-stars').hidden = true; $('go').hidden = true; $('reset').hidden = true;
    extra.hidden = false; extra.replaceChildren(...(level.id === 'own-room' ? ownRoomPanel() : forRealPanel()));
    $('next').hidden = i >= LEVELS.length - 1;
    $('hint').textContent = 'Turn the room to look around.';
    if (!quiet) send('robot_game_level_opened', { level: level.id });
  } else {
    $('game-stars').hidden = false; $('go').hidden = false; $('reset').hidden = false; extra.hidden = true; extra.replaceChildren();
    world = roomFor(level, moves); baseline = run(level, roomFor(level));
    renderer.setRobot(robotFor(level));
    renderer.setWorld(world); renderer.setMarks({ goal: level.goal }); renderer.setResult(null); renderer.setSelected('');
    showStars(progress.stars[level.id] || 0);
    $('hint').textContent = follow ? 'Press Go to follow the robot.' : level.movable.length ? 'Choose an object or tap it in the room.' : 'Press Go.';
    $('next').hidden = practice || !((progress.stars[level.id] || 0) > 0 && i < LEVELS.length - 1);
  }
  updateRoomLink();
  renderObjectChoices();
  renderLevels();
  if (!practice && challenge?.level.id !== level.id) history.replaceState(null, '', `#level=${level.id}`);
}

/** Drive the robot along its route, then score. */
function go() {
  if (!level || level.unscored || playback) return;
  drop();
  const outcome = run(level, world); last = outcome;
  if (!outcome.reached) {
    renderer.setResult(null);
    finish(outcome);
    canvas.parentElement.classList.remove('game-shake'); void canvas.parentElement.offsetWidth; canvas.parentElement.classList.add('game-shake');
    return;
  }
  $('go').disabled = true;
  $('object-picker').disabled = true;
  $('hint').textContent = 'Trying the route…';
  renderer.setResult(outcome.result);
  if (reducedMotion()) { renderer.setCursor(1); finish(outcome); return; }
  playback = {
    route: createRoutePlayback(outcome.result.route), outcome, paused: false, elapsed: 0,
    duration: Math.min(4200, 700 + outcome.metres * 180), began: performance.now(),
  };
  if (matchMedia('(max-width: 860px)').matches) canvas.parentElement.scrollIntoView({block: 'nearest', behavior: 'instant'});
  $('route-playback').hidden = false;
  $('hint').hidden = true;
  $('route-pause').textContent = 'Pause';
  paintPlayback();
  playback.frame = requestAnimationFrame(step);
}
function finish(outcome) {
  $('go').disabled = false;
  $('object-picker').disabled = false;
  $('hint').textContent = level.movable.length ? 'Choose an object to try a different route.' : 'Route complete.';
  const result = score(level, outcome, baseline), before = progress.stars[level.id] || 0;
  if (result.stars > before) progress.stars[level.id] = result.stars;
  if (outcome.reached && (!progress.best[level.id] || outcome.metres < progress.best[level.id])) progress.best[level.id] = outcome.metres;
  save();
  if (outcome.reached) playedWorld = world;
  showStars(Math.max(result.stars, before), result.stars > 0);
  showResult(outcome, result);
  renderLevels();
  $('next').hidden = practice || !(Math.max(result.stars, before) > 0 && index < LEVELS.length - 1);
  send('robot_game_run', { level: level.id, reached: outcome.reached, stars: result.stars, metres: outcome.reached ? Math.round(outcome.metres * 10) / 10 : 0 });
  if (result.stars > 0 && before === 0) send('robot_game_level_completed', { level: level.id, stars: result.stars });
}

function showResult(outcome, result) {
  const box = $('result'), parts = [el('ul', {}, ...result.lines.map(line => el('li', { class: line.ok ? 'ok' : '', text: line.text })))];
  if (!outcome.reached) {
    parts.push(el('p', { class: 'game-note', text: level.id === 'fit' ? 'The robot is too wide for the gap. Move the rolling shelf and try again.' : 'Something is in the way. Move it and try again.' }));
  } else {
    parts.push(el('p', { class: 'game-note', text: `On the way it kept ${Math.round(outcome.clearance * 100)} cm from everything.` }));
    if (level.stars.kind === 'shorter' && baseline?.reached) parts.push(el('p', { class: 'game-note', text: `Before: ${metres(baseline.metres)}. Now: ${metres(outcome.metres)}.` }));
    if (level.stars.kind === 'area' && baseline?.reached) parts.push(compareCard(outcome));
    if (challenge?.level.id === level.id && challenge.metres) parts.push(el('p', { class: 'game-note', text: outcome.metres < challenge.metres - 0.05 ? `You beat your friend: ${metres(outcome.metres)} against ${metres(challenge.metres)}.` : `Your friend did it in ${metres(challenge.metres)}. You: ${metres(outcome.metres)}.` }));
    parts.push(el('div', { class: 'game-share' }, el('button', { type: 'button', class: 'game-plain', text: 'Challenge a friend', onclick: () => share(outcome) })));
    parts.push(forWorkDetails(outcome));
  }
  box.replaceChildren(...parts);
}
function compareCard(outcome) {
  const moved = Object.keys(movesOf(level, world)).map(id => world.objects.find(o => o.id === id)?.name).filter(Boolean);
  return el('div', {},
    el('div', { class: 'game-compare' },
      el('div', {}, el('span', { text: 'Before' }), el('strong', { text: `${baseline.area.toFixed(1)} m²` }), el('span', { text: 'floor to clean' })),
      el('div', {}, el('span', { text: 'After' }), el('strong', { text: `${outcome.area.toFixed(1)} m²` }), el('span', { text: 'floor to clean' }))),
    el('p', { class: 'game-note', text: moved.length ? `You moved: ${moved.join(', ')}. Press From above to see the floor plan.` : 'Nothing moved yet.' }));
}
function forWorkDetails(outcome) {
  const robot = outcome.robot, details = el('details', {}, el('summary', { text: 'For work: the numbers' }),
    el('dl', {},
      el('dt', { text: 'Robot' }), el('dd', { text: `${robot.name}, ${robot.width} × ${robot.depth} m` }),
      el('dt', { text: 'Route' }), el('dd', { text: `${outcome.metres.toFixed(2)} m, ${outcome.result.turns} turns` }),
      el('dt', { text: 'Closest point' }), el('dd', { text: `${Math.round(outcome.clearance * 100)} cm from any object or wall` }),
      el('dt', { text: 'Floor it can reach' }), el('dd', { text: `${outcome.area.toFixed(1)} m²` }),
      el('dt', { text: 'Planner' }), el('dd', { text: outcome.result.algorithm })),
    el('p', { class: 'game-note', text: 'For a real site this room comes out as GLB, OpenUSD, IFC, DXF, a Nav2 map and a Genesis World physics test.' }),
    // One space: this exact room (the level and your moves, as in a challenge link) opens in the Workspace, where every
    // other tool can use it.
    el('a', { href: `/world/?room=${encodeChallenge(level, world, outcome.metres)}`, class: 'game-link', 'data-link': 'workspace', text: 'Open this room in the Workspace' }),
    practice
      ? el('a', { href: '/companies/', class: 'game-link', text: 'See it for work', 'data-link': 'companies' })
      : el('a', { href: '#level=for-real', class: 'game-link', text: 'See it for work', onclick: event => { event.preventDefault(); showLevel(LEVELS.findIndex(l => l.id === 'for-real')); } }));
  details.addEventListener('toggle', () => { if (details.open) send('robot_game_for_work_opened', { level: level.id }); });
  return details;
}

async function share(outcome) {
  const url = `${location.origin}${location.pathname}#c=${encodeChallenge(level, world, outcome.metres)}`;
  const text = `I got the robot to ${level.goalName} in ${metres(outcome.metres)}. Can you beat it?`;
  send('robot_game_challenge_shared', { level: level.id });
  try { if (navigator.share) { await navigator.share({ title: 'Can the robot get through?', text, url }); return; } } catch { /* fall back to the link */ }
  const input = el('input', { type: 'text', readonly: true, value: url, 'aria-label': 'Challenge link' });
  const row = $('result').querySelector('.game-share');
  row.replaceChildren(input, el('span', { class: 'game-note', text: 'Link copied. Send it to a friend.' }));
  try { await navigator.clipboard?.writeText(url); } catch { row.lastChild.textContent = 'Copy this link and send it to a friend.'; }
  input.select();
}

function ownRoomPanel() {
  return [
    el('a', { class: 'game-big', href: '/world/?open=walk', 'data-link': 'walk', text: 'Film a room with your phone' }),
    el('a', { class: 'game-link', href: '/world/?open=add-photos-or-a-walkthrough', 'data-link': 'capture', text: 'Add photos or a video instead' }),
    el('p', { class: 'game-note', text: 'Use phone estimates for a preview. Check critical dimensions independently. Your video stays on your device until you choose to send it.' }),
  ];
}
function forRealPanel() {
  const shown = playedWorld || roomFor(LEVELS[0]), recipe = apiRecipe(level, shown, location.origin.startsWith('http') ? location.origin : undefined);
  const dev = el('details', {}, el('summary', { text: 'For developers: send this room to BrainSNN' }),
    el('p', { class: 'game-note', text: 'Two calls with your key: make a project, then save this room in it. The sandbox runs every call without a key.' }),
    el('pre', { text: recipe.curl }), el('pre', { text: recipe.worldJson }),
    el('a', { class: 'game-link', href: '/world/?open=developer-platform', 'data-link': 'sandbox', text: 'Try every call in the sandbox' }),
    el('a', { class: 'game-link', href: '/world/api.html', 'data-link': 'api-guide', text: 'Read the guide' }));
  dev.addEventListener('toggle', () => { if (dev.open) send('robot_game_for_work_opened', { level: 'for-real', part: 'developers' }); });
  return [
    el('p', { class: 'game-note', text: 'Companies send BrainSNN a phone video of a real building. We check its size and send back the room as files their robots and design tools use: the same room, robot and route you just played with.' }),
    el('a', { class: 'game-big', href: '/companies/', 'data-link': 'companies', text: 'See what companies get' }),
    el('a', { class: 'game-link', href: '/world/?open=site-pilot', 'data-link': 'pilot', text: 'Ask us to check a site' }),
    dev,
  ];
}

// Picking and moving things.
function renderObjectChoices() {
  const buttons = (level.movable || []).map(id => {
    const object = world.objects.find(item => item.id === id);
    return el('button', { type: 'button', class: 'game-plain', text: object.name, 'data-object': id,
      'aria-pressed': 'false', onclick: event => {
        pick(picked === id ? '' : id);
        if (picked && event.detail > 0 && matchMedia('(max-width: 860px)').matches) {
          $('pad').scrollIntoView({ block: 'nearest' });
        }
      } });
  });
  $('object-choices').replaceChildren(...buttons);
  $('object-picker').hidden = !buttons.length;
}
function syncObjectChoice() {
  for (const button of $('object-choices').children) {
    button.setAttribute('aria-pressed', String(button.dataset.object === picked));
  }
}
function pick(id) {
  if (!level?.movable?.length || playback) return;
  if (!id) { drop(); $('hint').textContent = 'Choose an object or press Go.'; return; }
  if (!level.movable.includes(id)) { $('hint').textContent = 'That object stays in place.'; return; }
  picked = id; renderer.setSelected(id);
  syncObjectChoice();
  $('picked-name').textContent = world.objects.find(o => o.id === id)?.name || 'it';
  $('pad').hidden = false; $('hint').textContent = 'Use the arrow keys or the arrows on screen.';
}
function drop() {
  picked = ''; renderer?.setSelected(''); $('pad').hidden = true;
  syncObjectChoice();
}
const WANT = { up: [0, -1], down: [0, 1], left: [-1, 0], right: [1, 0] };
/** The map step that moves the picked thing in the direction the player sees on screen. */
function stepFor(direction) {
  const o = world.objects.find(x => x.id === picked), cx = o.x + o.w / 2, cz = o.z + o.d / 2, [wx, wy] = WANT[direction];
  const base = renderer.screenPoint?.(cx, 0, cz);
  if (!base) return { up: [0, -STEP], down: [0, STEP], left: [-STEP, 0], right: [STEP, 0] }[direction];
  let best = null, bestDot = -Infinity;
  for (const [dx, dz] of [[STEP, 0], [-STEP, 0], [0, STEP], [0, -STEP]]) {
    const p = renderer.screenPoint(cx + dx, 0, cz + dz), vx = p.x - base.x, vy = p.y - base.y, len = Math.hypot(vx, vy) || 1;
    const dot = (vx * wx + vy * wy) / len;
    if (dot > bestDot) { bestDot = dot; best = [dx, dz]; }
  }
  return best;
}
function move(direction) {
  if (!picked || playback) return;
  const [dx, dz] = stepFor(direction);
  nudge(dx, dz);
}
function nudge(dx, dz) {
  if (!picked || playback) return false;
  const outcome = moveObject(level, world, picked, dx, dz);
  if (!outcome.moved) {
    $('hint').textContent = outcome.reason;
    $('pad').classList.remove('game-shake'); void $('pad').offsetWidth; $('pad').classList.add('game-shake');
    return false;
  }
  world = outcome.world; last = null;
  updateRoomLink();
  renderer.setWorld(world); renderer.setResult(null); renderer.setSelected(picked);
  $('result').replaceChildren(el('p', { class: 'game-note', text: 'The room changed. Press Go to try it.' }));
  return true;
}

let downAt = null;
canvas.addEventListener('pointerdown', event => { downAt = { x: event.clientX, y: event.clientY }; });
canvas.addEventListener('pointerup', event => {
  if (!downAt || Math.hypot(event.clientX - downAt.x, event.clientY - downAt.y) > 6) return;
  pick(renderer.pick(event.clientX, event.clientY));
});
$('pad').addEventListener('click', event => { const direction = event.target.closest('[data-move]')?.dataset.move; if (direction) move(direction); });
$('drop').onclick = () => { drop(); $('hint').textContent = 'Press Go to try it.'; $('go').focus(); };
window.addEventListener('keydown', event => {
  if (!picked || !(event.target === canvas || $('object-picker').contains(event.target) || $('pad').contains(event.target))) return;
  const direction = { ArrowUp: 'up', ArrowDown: 'down', ArrowLeft: 'left', ArrowRight: 'right' }[event.key];
  if (direction) { event.preventDefault(); event.stopPropagation(); move(direction); }
  else if (event.key === 'Escape') {
    const selected = $('object-choices').querySelector('[aria-pressed="true"]');
    drop();
    $('hint').textContent = 'Choose an object or press Go.';
    selected?.focus();
  }
}, true);
$('go').onclick = go;
$('reset').onclick = () => { send('robot_game_reset', { level: level.id }); showLevel(index); };
$('next').onclick = () => { if (index < LEVELS.length - 1) showLevel(index + 1); };
$('turn').onclick = () => { if (follow) chooseFollow(false); const v = renderer.getView?.(); renderer.setView({ yaw: (v?.yaw ?? -0.55) + 0.6 }); };
$('above').onclick = () => { if (follow) chooseFollow(false); view = view === 'top' ? 'iso' : 'top'; renderer.setMode(view); $('above').setAttribute('aria-pressed', String(view === 'top')); };
document.addEventListener('click', event => { const link = event.target.closest?.('a[data-link]'); if (link) send('robot_game_link_opened', { to: link.dataset.link, level: level?.id || '' }); });

// A shared challenge takes precedence over a practice link or saved level.
function start() {
  const hash = new URLSearchParams(location.hash.slice(1));
  const shared = hash.get('c') ? decodeChallenge(hash.get('c')) : null;
  challenge = shared;
  practice = !challenge && new URLSearchParams(location.search).get('practice') === 'make-room';
  progress = practice ? readProgress(null) : load();
  playedWorld = null;
  $('level-nav').hidden = practice;
  $('practice-links').hidden = !practice;
  if (shared) {
    const i = LEVELS.indexOf(shared.level), note = $('challenge');
    note.replaceChildren(el('span', { text: shared.metres ? `A friend got the robot to ${shared.level.goalName} in ${metres(shared.metres)}. Can you beat it?` : 'A friend sent you this room. Can you get the robot through?' }),
      Object.keys(shared.moves).length ? el('button', { type: 'button', class: 'game-plain', text: 'See their room', onclick: () => showLevel(i, { moves: shared.moves }) }) : null);
    showLevel(i, { quiet: true });
    send('robot_game_challenge_opened', { level: shared.level.id });
  } else if (practice) {
    showLevel(LEVELS.indexOf(levelById('make-room')), { quiet: true });
  } else {
    const asked = levelById(hash.get('level')), askedIndex = asked ? LEVELS.indexOf(asked) : -1;
    const next = LEVELS.findIndex((l, i) => unlocked(progress, i) && !done(progress, l));
    showLevel(askedIndex >= 0 && unlocked(progress, askedIndex) ? askedIndex : Math.max(0, next), { quiet: true });
  }
  send('robot_game_viewed', { level: level.id, returning: starsTotal(progress) > 0, renderer: renderer.kind === '3d' ? '3d' : 'map' });
}
start();
window.addEventListener('hashchange', () => {
  const target = new URLSearchParams(location.hash.slice(1));
  if (!location.hash || target.has('c') || target.has('level')) start();
});
// For tests and support: where an object's middle is on screen, in page coordinates.
function screenOf(id) {
  const o = world?.objects.find(x => x.id === id), p = o && renderer.screenPoint?.(o.x + o.w / 2, o.h / 2, o.z + o.d / 2);
  if (!p) return null;
  const r = canvas.getBoundingClientRect();
  return { x: r.left + p.x, y: r.top + p.y };
}
window.brainsnnGame = Object.freeze({ get level() { return level?.id; }, get world() { return world; }, get picked() { return picked; }, screenOf, nudge, showLevel: id => showLevel(LEVELS.findIndex(l => l.id === id)) });
