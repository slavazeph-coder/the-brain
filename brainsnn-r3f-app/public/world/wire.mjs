/**
 * Wire a robot brain: the page. Draw wires on the robot, press Go, watch the spikes drive it.
 *
 * Everything that decides what the robot does lives in wire-core.mjs, shared with the tests and the exported
 * controllers (wire-export.mjs). This file only draws, takes taps and keeps per-browser progress (localStorage,
 * wrapped in try/catch). Funnel events go to /api/events like the robot game; analytics never break the game.
 */
import {
  NEURONS, INDEX, LEVELS, BODY, PAD_RADIUS, MAX_WIRES, CHAMPION, READY_AT, READY_BUMPS,
  canWire, cleanWires, encodeWires, decodeWires, levelById, createEpisode, stepEpisode, summary, sense, solids,
  newRoomsTest, newRoomTrial,
} from './wire-core.mjs';
import { exportBundle } from './wire-export.mjs';

const $ = id => document.getElementById(id);
const SVG = 'http://www.w3.org/2000/svg';
const STORE = 'brainsnn-wire-v1';
const TOTAL = LEVELS.length * 3;
const COLOR = { go: '#7dffb0', light: '#f4c76a', near: '#947cff', hidden: '#a9b4c2', motor: '#e9eef5', push: '#68eaff', hold: '#ff7a8a' };
const POS = {
  nearF: [200, 62], lightL: [124, 96], lightR: [276, 96], nearL: [64, 156], nearR: [336, 156],
  go: [200, 196], h1: [162, 304], h2: [238, 304], wheelL: [50, 318], wheelR: [350, 318],
};
const R = 22;
const ring = id => (id === 'go' ? COLOR.go : id.startsWith('light') ? COLOR.light : id.startsWith('near') ? COLOR.near : NEURONS[INDEX[id]].kind === 'hidden' ? COLOR.hidden : COLOR.motor);
const short = id => NEURONS[INDEX[id]].short;
const name = id => NEURONS[INDEX[id]].name;

function send(event, properties = {}) {
  try {
    const body = JSON.stringify({ event, properties, path: location.pathname });
    if (navigator.sendBeacon) navigator.sendBeacon('/api/events', new Blob([body], { type: 'application/json' }));
    else fetch('/api/events', { method: 'POST', headers: { 'content-type': 'application/json' }, body, keepalive: true }).catch(() => {});
  } catch { /* analytics must never break the game */ }
}

function loadProgress() {
  try {
    const p = JSON.parse(localStorage.getItem(STORE) || '{}');
    return { stars: p.stars || {}, brains: p.brains || {}, level: p.level || LEVELS[0].id };
  } catch { return { stars: {}, brains: {}, level: LEVELS[0].id }; }
}
function saveProgress() { try { localStorage.setItem(STORE, JSON.stringify(progress)); } catch { /* private mode */ } }

let progress = loadProgress();
let level = LEVELS[0], wires = [], pick = null, selected = -1;
let ep = null, trial = null, running = false, speed = 2, raf = 0, acc = 0, lastT = 0;
const activity = new Float64Array(NEURONS.length);
let exam = null;
const svgParts = { neurons: {}, wires: [] };

// ---------- levels and the card ----------

function starsFor(id) { return Number(progress.stars[id]) || 0; }
function totalStars() { return LEVELS.reduce((n, l) => n + starsFor(l.id), 0); }

function openLevel(id, given = null) {
  stopRun();
  level = levelById(id);
  progress.level = level.id; saveProgress();
  const at = LEVELS.indexOf(level), prev = LEVELS[at - 1];
  const saved = progress.brains[level.id] ?? (prev ? progress.brains[prev.id] : '') ?? '';
  wires = cleanWires(given ?? decodeWires(saved), level.allowed);
  pick = null; selected = -1; trial = null; ep = null;
  $('hint-text').hidden = true; $('hint').setAttribute('aria-expanded', 'false');
  $('result').replaceChildren();
  $('next').hidden = true;
  renderCard(); renderBrain(); renderStage(); syncUrl();
}

function renderCard() {
  const at = LEVELS.indexOf(level);
  $('levels').replaceChildren(...LEVELS.map((l, i) => {
    const li = document.createElement('li'), b = document.createElement('button');
    b.type = 'button'; b.textContent = String(i + 1);
    const n = starsFor(l.id);
    if (n) { b.classList.add('is-done'); const s = document.createElement('small'); s.textContent = '★'.repeat(n); b.append(s); }
    b.setAttribute('aria-label', `Level ${i + 1}: ${l.title}${n ? `, ${n} of 3 stars` : ''}`);
    if (l === level) b.setAttribute('aria-current', 'step');
    b.addEventListener('click', () => openLevel(l.id));
    li.append(b); return li;
  }));
  $('level-count').textContent = `Level ${at + 1} of ${LEVELS.length}`;
  $('level-title').textContent = level.title;
  $('level-say').textContent = level.say;
  $('level-goal').textContent = level.goal;
  $('par').textContent = String(level.par);
  $('hint-text').textContent = level.hint;
  showStars(starsFor(level.id), false);
  $('total').textContent = `${totalStars()} of ${TOTAL} stars`;
}

function showStars(n, pop) {
  const spans = [...$('stars').children];
  spans.forEach((s, i) => {
    s.classList.toggle('on', i < n);
    if (pop && i < n) { s.classList.add('pop'); setTimeout(() => s.classList.remove('pop'), 300 + i * 120); }
  });
  $('stars').setAttribute('aria-label', n ? `${n} of 3 stars` : 'No stars yet');
}

// ---------- the brain editor ----------

function el(tag, attrs = {}, parent = null) {
  const e = document.createElementNS(SVG, tag);
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, String(v));
  if (parent) parent.append(e);
  return e;
}

function icon(id, g, x, y) {
  const p = (d, extra = {}) => el('path', { d, class: 'icon', ...extra }, g);
  if (id === 'go') p(`M${x + 3} ${y - 11} L${x - 6} ${y + 2} H${x + 1} L${x - 3} ${y + 11} L${x + 7} ${y - 3} H${x}Z`);
  else if (id.startsWith('light')) {
    el('circle', { cx: x, cy: y, r: 4.5, class: 'icon' }, g);
    for (let k = 0; k < 8; k += 1) {
      const a = (k * Math.PI) / 4, c = Math.cos(a), s = Math.sin(a);
      p(`M${x + c * 8} ${y + s * 8} L${x + c * 11} ${y + s * 11}`);
    }
  } else if (id.startsWith('near')) {
    const turn = { nearL: -40, nearF: 0, nearR: 40 }[id] - 90, a = (turn * Math.PI) / 180;
    for (const r of [4, 8, 12]) {
      const a0 = a - 0.6, a1 = a + 0.6;
      p(`M${x + Math.cos(a0) * r} ${y + Math.sin(a0) * r} A${r} ${r} 0 0 1 ${x + Math.cos(a1) * r} ${y + Math.sin(a1) * r}`);
    }
  } else if (id.startsWith('h')) {
    p(`M${x - 8} ${y} H${x + 8} M${x} ${y - 8} V${y + 8}`);
  } else {
    el('rect', { x: x - 6, y: y - 11, width: 12, height: 22, rx: 3, class: 'icon' }, g);
    p(`M${x - 6} ${y - 4} H${x + 6} M${x - 6} ${y + 4} H${x + 6}`);
  }
}

// Bow each wire away from the middle of the body, so it clears the helpers. A pair of opposite wires between the
// same two helpers bows to either side instead.
function wireGeometry(w) {
  const [x0, y0] = POS[w.from], [x1, y1] = POS[w.to];
  const dx = x1 - x0, dy = y1 - y0, len = Math.hypot(dx, dy) || 1, ux = dx / len, uy = dy / len;
  const cx = (x0 + x1) / 2, cy = (y0 + y1) / 2, bend = 20;
  let side = Math.hypot(cx - uy * bend - 200, cy + ux * bend - 218) >= Math.hypot(cx + uy * bend - 200, cy - ux * bend - 218) ? 1 : -1;
  if (wires.some(o => o.from === w.to && o.to === w.from)) side = 1;
  const mx = cx - uy * bend * side, my = cy + ux * bend * side;
  // Start and end on the circles, aimed along the curve.
  const sx = mx - x0, sy = my - y0, sl = Math.hypot(sx, sy) || 1, ex = x1 - mx, ey = y1 - my, el2 = Math.hypot(ex, ey) || 1;
  const a = [x0 + (sx / sl) * (R + 3), y0 + (sy / sl) * (R + 3)];
  const gap = R + 9, b = [x1 - (ex / el2) * gap, y1 - (ey / el2) * gap];
  return { d: `M${a[0].toFixed(1)} ${a[1].toFixed(1)} Q${mx.toFixed(1)} ${my.toFixed(1)} ${b[0].toFixed(1)} ${b[1].toFixed(1)}`, end: b, dir: [ex / el2, ey / el2] };
}

function renderBrain() {
  const svg = $('brain');
  svg.replaceChildren();
  el('text', { x: 200, y: 24, class: 'front', 'text-anchor': 'middle' }, svg).textContent = 'FRONT';
  el('path', { d: 'M192 32 L200 26 L208 32', fill: 'none', stroke: '#a9b4c2', 'stroke-width': 2 }, svg);
  el('circle', { cx: 200, cy: 218, r: 176, class: 'body' }, svg);
  for (const x of [50, 350]) el('rect', { x: x - 17, y: 270, width: 34, height: 96, rx: 10, class: 'tyre' }, svg);

  const wireLayer = el('g', {}, svg), nodeLayer = el('g', {}, svg);
  svgParts.wires = wires.map((w, i) => {
    const geo = wireGeometry(w), kind = w.weight > 0 ? 'push' : 'hold', width = 1.5 + 1.6 * Math.abs(w.weight);
    const g = el('g', {}, wireLayer);
    if (i === selected) el('path', { d: geo.d, class: 'halo', 'stroke-width': width + 10 }, g);
    const line = el('path', { d: geo.d, class: `wire ${kind}`, 'stroke-width': width, 'stroke-opacity': 0.75 }, g);
    const [ex, ey] = geo.end, [ux, uy] = geo.dir;
    let end;
    if (kind === 'push') end = el('circle', { cx: ex + ux * 5, cy: ey + uy * 5, r: 3 + 1.6 * Math.abs(w.weight), class: 'end push' }, g);
    else end = el('path', { d: `M${ex + ux * 5 - uy * 9} ${ey + uy * 5 + ux * 9} L${ex + ux * 5 + uy * 9} ${ey + uy * 5 - ux * 9}`, class: 'end hold' }, g);
    const hit = el('path', { d: geo.d, class: 'hit' }, g);
    el('title', {}, hit).textContent = `${name(w.from)} to ${name(w.to)}: ${kind === 'push' ? 'push' : 'hold back'} ${Math.abs(w.weight)}`;
    hit.addEventListener('click', e => { e.stopPropagation(); selectWire(i); });
    return { line, end, from: INDEX[w.from] };
  });

  svgParts.neurons = {};
  for (const n of NEURONS) {
    const [x, y] = POS[n.id], locked = !level.allowed.includes(n.id);
    const g = el('g', { class: 'neuron', role: 'button', tabindex: locked ? -1 : 0, 'aria-label': `${n.name}. ${locked ? 'Not in this level.' : n.says}`, 'data-id': n.id }, nodeLayer);
    if (locked) { g.classList.add('is-locked'); g.setAttribute('aria-disabled', 'true'); }
    if (pick === n.id) g.classList.add('is-picked');
    if (pick && !locked && canWire(pick, n.id)) g.classList.add('can-take');
    g.style.setProperty('--glow', ring(n.id));
    const glow = el('circle', { cx: x, cy: y, r: R + 7, class: 'glow' }, g);
    el('circle', { cx: x, cy: y, r: R, class: 'core', stroke: ring(n.id) }, g);
    icon(n.id, g, x, y);
    const below = n.kind === 'motor' ? y + R + 44 : y + R + 16;
    el('text', { x, y: below }, g).textContent = n.short;
    el('title', {}, g).textContent = `${n.name}: ${n.says}`;
    g.addEventListener('click', e => { e.stopPropagation(); tapNeuron(n.id); });
    g.addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); tapNeuron(n.id); } });
    svgParts.neurons[n.id] = { glow, index: INDEX[n.id] };
  }
  svg.onclick = () => { if (pick || selected >= 0) { pick = null; selected = -1; renderBrain(); } };

  $('wire-count').textContent = `${wires.length} ${wires.length === 1 ? 'wire' : 'wires'}`;
  renderWireList(); renderEditor(); renderHelp();
}

function renderHelp() {
  let text;
  if (pick) text = `${name(pick)} picked. Now tap where the wire goes${level.allowed.includes('h1') ? ': a wheel or a helper' : ': a wheel'}.`;
  else if (selected >= 0) text = 'Change the wire below, or tap another neuron to start a new wire.';
  else if (!wires.length) text = 'Tap a sense or Always on, then tap a wheel to wire them.';
  else text = 'Tap a wire to change it. Tap a sense, then a wheel, to add one.';
  $('brain-help').textContent = text;
}

function renderWireList() {
  $('wire-list').replaceChildren(...wires.map((w, i) => {
    const li = document.createElement('li'), b = document.createElement('button');
    b.type = 'button';
    const kind = w.weight > 0 ? 'push' : 'hold';
    const left = document.createElement('span'); left.textContent = `${short(w.from)} → ${short(w.to)}`;
    const right = document.createElement('span'); right.className = kind; right.textContent = `${kind === 'push' ? 'push' : 'hold back'} ${Math.abs(w.weight)}`;
    b.append(left, right);
    b.setAttribute('aria-label', `${name(w.from)} to ${name(w.to)}, ${right.textContent}. Edit.`);
    if (i === selected) b.setAttribute('aria-current', 'true');
    b.addEventListener('click', () => selectWire(i));
    li.append(b); return li;
  }));
}

function renderEditor() {
  const w = wires[selected];
  $('editor').hidden = !w;
  if (!w) return;
  $('editor-title').textContent = `${name(w.from)} → ${name(w.to)}`;
  $('ed-push').setAttribute('aria-pressed', String(w.weight > 0));
  $('ed-hold').setAttribute('aria-pressed', String(w.weight < 0));
  for (const b of $('editor').querySelectorAll('[data-strength]')) b.setAttribute('aria-pressed', String(Number(b.dataset.strength) === Math.abs(w.weight)));
}

function tapNeuron(id) {
  if (!level.allowed.includes(id)) { $('brain-help').textContent = `${name(id)} is not in this level yet.`; return; }
  const n = NEURONS[INDEX[id]];
  if (!pick) {
    if (n.kind === 'motor') { $('brain-help').textContent = 'Wheels only take wires. Tap a sense first, then this wheel.'; return; }
    pick = id; selected = -1; renderBrain(); return;
  }
  if (pick === id) { pick = null; renderBrain(); return; }
  if (canWire(pick, id)) {
    const at = wires.findIndex(w => w.from === pick && w.to === id);
    if (at >= 0) { selected = at; pick = null; renderBrain(); return; }
    if (wires.length >= MAX_WIRES) { $('brain-help').textContent = `That is ${MAX_WIRES} wires, the most this brain holds. Remove one first.`; return; }
    wires.push({ from: pick, to: id, weight: 2 });
    selected = wires.length - 1; pick = null;
    brainChanged();
    return;
  }
  pick = n.kind === 'motor' ? null : id; selected = -1; renderBrain();
}

function selectWire(i) { selected = i; pick = null; renderBrain(); }

function editWire(change) {
  const w = wires[selected];
  if (!w) return;
  if (change === 'remove') { wires.splice(selected, 1); selected = -1; }
  else if (change === 'push') w.weight = Math.abs(w.weight);
  else if (change === 'hold') w.weight = -Math.abs(w.weight);
  else w.weight = Math.sign(w.weight) * change;
  brainChanged();
}

function brainChanged() {
  wires = cleanWires(wires, level.allowed);
  if (selected >= wires.length) selected = -1;
  progress.brains[level.id] = encodeWires(wires); saveProgress();
  if (running || ep) { stopRun(); ep = null; }
  exam = null; renderExam();
  renderBrain(); renderStage(); syncUrl();
}

function setBrain(list) { wires = cleanWires(list, level.allowed); selected = -1; pick = null; brainChanged(); }

function updateActivity(spikes) {
  for (let i = 0; i < activity.length; i += 1) activity[i] = activity[i] * 0.7 + Math.min(1, spikes[i] / 2) * 0.3;
}
function paintActivity() {
  for (const part of Object.values(svgParts.neurons)) part.glow.style.opacity = String(Math.min(0.85, activity[part.index] * 1.2));
  for (const w of svgParts.wires) {
    const a = activity[w.from];
    w.line.setAttribute('stroke-opacity', String(0.35 + 0.65 * Math.min(1, a * 1.4)));
  }
}

// ---------- the room ----------

function fit(canvas, room, maxCss = null) {
  const dpr = Math.min(2, window.devicePixelRatio || 1), cssW = canvas.clientWidth || 600;
  let cssH = cssW * (room.h / room.w);
  if (maxCss && cssH > maxCss) cssH = maxCss;
  const w = Math.round(cssW * dpr), h = Math.round(cssH * dpr);
  if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; }
  if (!maxCss) canvas.style.height = `${cssH}px`;
  const pad = 10 * dpr, s = Math.min((w - 2 * pad) / room.w, (h - 2 * pad) / room.h);
  return { ctx: canvas.getContext('2d'), s, ox: (w - room.w * s) / 2, oy: (h - room.h * s) / 2, dpr };
}

function drawRoom(canvas, room, view = {}) {
  const { ctx, s, ox, oy, dpr } = fit(canvas, room, view.maxCss);
  const X = x => ox + x * s, Y = y => oy + y * s;
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  ctx.fillStyle = '#0b1118'; ctx.fillRect(X(0), Y(0), room.w * s, room.h * s);
  ctx.strokeStyle = '#152030'; ctx.lineWidth = 1;
  for (let x = 0.5; x < room.w; x += 0.5) { ctx.beginPath(); ctx.moveTo(X(x), Y(0)); ctx.lineTo(X(x), Y(room.h)); ctx.stroke(); }
  for (let y = 0.5; y < room.h; y += 0.5) { ctx.beginPath(); ctx.moveTo(X(0), Y(y)); ctx.lineTo(X(room.w), Y(y)); ctx.stroke(); }
  // The charger and its light.
  const lx = X(room.lamp.x), ly = Y(room.lamp.y);
  const glow = ctx.createRadialGradient(lx, ly, 0, lx, ly, 1.4 * s);
  glow.addColorStop(0, 'rgba(244,199,106,.42)'); glow.addColorStop(1, 'rgba(244,199,106,0)');
  ctx.fillStyle = glow; ctx.fillRect(X(0), Y(0), room.w * s, room.h * s);
  ctx.setLineDash([6 * dpr, 5 * dpr]); ctx.strokeStyle = '#7dffb0'; ctx.lineWidth = 2 * dpr;
  ctx.beginPath(); ctx.arc(lx, ly, PAD_RADIUS * s, 0, Math.PI * 2); ctx.stroke(); ctx.setLineDash([]);
  ctx.fillStyle = '#f4c76a'; ctx.beginPath(); ctx.arc(lx, ly, 0.06 * s, 0, Math.PI * 2); ctx.fill();
  // Boxes and walls.
  for (const b of room.boxes || []) {
    ctx.fillStyle = b.dropped ? '#8a5a2b' : '#2a3644';
    ctx.fillRect(X(b.x0), Y(b.y0), (b.x1 - b.x0) * s, (b.y1 - b.y0) * s);
    ctx.strokeStyle = b.dropped ? '#f4a45a' : '#3f5064'; ctx.lineWidth = 1.5 * dpr;
    ctx.strokeRect(X(b.x0), Y(b.y0), (b.x1 - b.x0) * s, (b.y1 - b.y0) * s);
  }
  ctx.strokeStyle = '#4a5d73'; ctx.lineWidth = 3 * dpr; ctx.strokeRect(X(0), Y(0), room.w * s, room.h * s);
  // Start marker.
  ctx.strokeStyle = 'rgba(233,238,245,.35)'; ctx.lineWidth = 1.5 * dpr;
  ctx.beginPath(); ctx.arc(X(room.start.x), Y(room.start.y), BODY.radius * s, 0, Math.PI * 2); ctx.stroke();
  // Trail.
  const path = view.path || (view.ep ? view.ep.frames.map(f => [f.x, f.y]) : []);
  if (path.length > 1) {
    ctx.strokeStyle = view.trailColor || 'rgba(104,234,255,.55)'; ctx.lineWidth = (view.mini ? 1.5 : 2.5) * dpr; ctx.lineJoin = 'round';
    ctx.beginPath(); path.forEach(([x, y], i) => (i ? ctx.lineTo(X(x), Y(y)) : ctx.moveTo(X(x), Y(y)))); ctx.stroke();
  }
  if (view.mini) return;
  // The robot, its wall rays and its eyes.
  const pose = view.ep ? view.ep.pose : room.start;
  const now = view.ep?.last || null;
  const look = now ? { senses: now.senses, rays: now.rays } : sense(room, solids(room), pose);
  for (const [id, a] of Object.entries(BODY.nearAngles)) {
    const th = pose.th + (a * Math.PI) / 180, len = look.rays[id], k = look.senses[id];
    ctx.strokeStyle = k > 0 ? `rgba(148,124,255,${0.35 + 0.65 * k})` : 'rgba(148,124,255,.18)';
    ctx.lineWidth = (1 + 2 * k) * dpr;
    ctx.beginPath(); ctx.moveTo(X(pose.x), Y(pose.y)); ctx.lineTo(X(pose.x + Math.cos(th) * len), Y(pose.y + Math.sin(th) * len)); ctx.stroke();
  }
  const rx = X(pose.x), ry = Y(pose.y), rr = BODY.radius * s, c = Math.cos(pose.th), sn = Math.sin(pose.th);
  const cmd = now?.cmd || { left: 0, right: 0 };
  for (const [side, val] of [[1, cmd.left], [-1, cmd.right]]) {  // the robot's left is (sin, -cos) with y down
    const wx = rx + sn * side * rr * 0.95, wy = ry - c * side * rr * 0.95;
    ctx.save(); ctx.translate(wx, wy); ctx.rotate(pose.th);
    ctx.fillStyle = `rgba(104,234,255,${0.25 + 0.75 * val})`; ctx.fillRect(-rr * 0.45, -rr * 0.16, rr * 0.9, rr * 0.32);
    ctx.restore();
  }
  ctx.fillStyle = view.ep?.touching ? '#ff7a8a' : '#dfe9f3';
  ctx.beginPath(); ctx.arc(rx, ry, rr, 0, Math.PI * 2); ctx.fill();
  ctx.fillStyle = '#0b1118';
  ctx.beginPath(); ctx.moveTo(rx + c * rr * 0.85, ry + sn * rr * 0.85); ctx.lineTo(rx + c * rr * 0.2 - sn * rr * 0.35, ry + sn * rr * 0.2 + c * rr * 0.35); ctx.lineTo(rx + c * rr * 0.2 + sn * rr * 0.35, ry + sn * rr * 0.2 - c * rr * 0.35); ctx.closePath(); ctx.fill();
  for (const [id, a] of Object.entries(BODY.eyeAngles)) {
    const th = pose.th + (a * Math.PI) / 180, k = look.senses[id];
    ctx.fillStyle = `rgba(244,199,106,${0.3 + 0.7 * k})`;
    ctx.beginPath(); ctx.arc(rx + Math.cos(th) * rr * 0.7, ry + Math.sin(th) * rr * 0.7, rr * 0.2, 0, Math.PI * 2); ctx.fill();
  }
}

function stageRoom() { return trial ? (ep?.room || trial.room) : (ep?.room || level.room); }

function renderStage() {
  drawRoom($('room'), stageRoom(), { ep });
  const t = ep ? ep.t : 0, bumps = ep ? ep.bumps : 0;
  $('clock').textContent = `${t.toFixed(1)} s`;
  $('bumps').textContent = `${bumps} ${bumps === 1 ? 'bump' : 'bumps'}`;
  const cmd = ep?.last?.cmd || { left: 0, right: 0 };
  $('meter-l').style.height = `${2 + 24 * cmd.left}px`; $('meter-r').style.height = `${2 + 24 * cmd.right}px`;
  $('stage-title').textContent = trial ? `Test room ${trial.seed}` : `Level ${LEVELS.indexOf(level) + 1}: ${level.title}`;
  $('back-to-level').hidden = !trial;
  if (!trial && !ep) $('stage-say').textContent = 'Purple lines are the wall senses. Yellow dots are the eyes. The dashed ring is the charger.';
}

// ---------- running ----------

function startRun() {
  stopRun();
  if (trial) ep = createEpisode(trial.room, cleanWires(wires), { ...trial.options });
  else ep = createEpisode(level.room, cleanWires(wires, level.allowed), { limit: level.limit });
  activity.fill(0);
  running = true; acc = 0; lastT = performance.now();
  $('go').textContent = 'Stop'; $('go').classList.add('is-running');
  $('result').replaceChildren(); $('next').hidden = true;
  $('stage-say').textContent = trial ? `Senses jitter. The ${trial.options.mismatch < 0 ? 'left' : 'right'} wheel is ${Math.round(Math.abs(trial.options.mismatch) * 100)}% weaker.` : '';
  send('wire_brain_run', { level: trial ? 'test' : level.id, wires: wires.length });
  raf = requestAnimationFrame(tick);
}

function stopRun() {
  running = false; cancelAnimationFrame(raf);
  $('go').textContent = 'Go'; $('go').classList.remove('is-running');
}

function tick(now) {
  if (!running || !ep) return;
  const dt = Math.min(0.1, (now - lastT) / 1000); lastT = now;
  acc += dt * speed;
  let n = 0;
  while (acc >= BODY.control && !ep.outcome && n < 80) { stepEpisode(ep); updateActivity(ep.last.spikes); acc -= BODY.control; n += 1; }
  renderStage(); paintActivity();
  if (ep.outcome) { finish(); return; }
  raf = requestAnimationFrame(tick);
}

function para(text, cls = '') { const p = document.createElement('p'); p.textContent = text; if (cls) p.className = cls; return p; }

function finish() {
  stopRun();
  if (trial) {
    const s = summary(ep);
    $('stage-say').textContent = s.reached ? `Reached the charger in ${s.time_s.toFixed(1)} s with ${s.bumps} ${s.bumps === 1 ? 'bump' : 'bumps'}.` : `Did not make it: ${outcomeWords(s)}`;
    return;
  }
  const s = summary(ep, level), out = [];
  if (s.reached) {
    out.push(para(`Charged! ${s.time_s.toFixed(1)} s, ${s.bumps} ${s.bumps === 1 ? 'bump' : 'bumps'}, ${s.wires} ${s.wires === 1 ? 'wire' : 'wires'}.`));
    if (s.bumps) out.push(para(`It touched something ${s.bumps === 1 ? 'once' : `${s.bumps} times`}. Stronger wall wires turn it away sooner.`, 'tip'));
    if (s.wires > level.par) out.push(para(`Can you do it with ${level.par} wires or fewer?`, 'tip'));
    const best = Math.max(starsFor(level.id), s.starCount);
    const gained = best > starsFor(level.id);
    progress.stars[level.id] = best; saveProgress();
    showStars(s.starCount, true);
    if (gained || s.starCount) send('wire_brain_level_completed', { level: level.id, stars: s.starCount, wires: s.wires, bumps: s.bumps });
    $('next').hidden = LEVELS.indexOf(level) === LEVELS.length - 1;
    renderCard(); showStars(s.starCount, true);
  } else {
    out.push(para(outcomeWords(s)));
    showStars(0, false);
  }
  $('result').replaceChildren(...out);
}

function outcomeWords(s) {
  const toWheel = wires.some(w => NEURONS[INDEX[w.to]].kind === 'motor');
  if (s.outcome === 'still') return toWheel ? 'The robot did not move. Its wheel neurons are too quiet: try a stronger push wire.' : 'The robot did not move. Its wheels get no spikes. Wire something to a wheel.';
  if (s.outcome === 'stuck') return level.allowed.includes('nearL') || trial ? 'It got stuck against something. Wall senses can turn it away before it hits.' : 'It got stuck. Check which way each wire turns it.';
  return 'Out of time. If it went round in circles, give both wheels the same push.';
}

// ---------- new rooms ----------

function renderExam() {
  const list = $('exam-rooms');
  if (!exam) { list.replaceChildren(); $('exam-say').textContent = ''; return; }
  const r = exam;
  const say = $('exam-say');
  say.replaceChildren();
  const strong = document.createElement('span');
  if (r.ready) { strong.className = 'ready'; strong.textContent = `Robot-ready: ${r.passed} of ${r.of} rooms, ${r.bumps} ${r.bumps === 1 ? 'bump' : 'bumps'}.`; }
  else strong.textContent = `${r.passed} of ${r.of} rooms, ${r.bumps} ${r.bumps === 1 ? 'bump' : 'bumps'}. Ready needs ${READY_AT} rooms and ${READY_BUMPS} bumps or fewer.`;
  say.append(strong);
  list.replaceChildren(...r.rooms.map(room => {
    const li = document.createElement('li'), b = document.createElement('button'), c = document.createElement('canvas'), cap = document.createElement('span');
    b.type = 'button';
    cap.className = room.reached ? 'ok' : 'no';
    cap.textContent = room.reached ? `✓ ${room.time_s.toFixed(0)} s${room.bumps ? `, ${room.bumps} bump${room.bumps === 1 ? '' : 's'}` : ''}` : `✗ ${room.outcome === 'timeout' ? 'out of time' : room.outcome}`;
    b.append(c, cap);
    b.setAttribute('aria-label', `Watch test room ${room.seed}: ${cap.textContent}`);
    b.addEventListener('click', () => watchTrial(room.seed));
    li.append(b);
    requestAnimationFrame(() => drawRoom(c, room.room, { path: room.path, mini: true, maxCss: 110, trailColor: room.reached ? 'rgba(125,255,176,.85)' : 'rgba(255,122,138,.85)' }));
    return li;
  }));
}

function runExam() {
  stopRun();
  const result = newRoomsTest(cleanWires(wires), undefined, { paths: true });
  exam = result; renderExam();
  send('wire_brain_tested', { level: level.id, passed: result.passed, bumps: result.bumps, ready: result.ready, wires: wires.length });
}

function watchTrial(seed) {
  stopRun();
  trial = newRoomTrial(seed); ep = null;
  renderStage(); startRun();
  $('room').scrollIntoView({ behavior: 'smooth', block: 'nearest' });
}

function backToLevel() { stopRun(); trial = null; ep = null; renderStage(); }

// ---------- export and share ----------

function shareLink() {
  const url = new URL('/world/wire.html', location.origin);
  url.searchParams.set('level', level.id);
  return `${url.href}#brain=${encodeWires(wires)}`;
}
function syncUrl() {
  try { history.replaceState(null, '', `${location.pathname}?level=${level.id}${wires.length ? `#brain=${encodeWires(wires)}` : ''}`); } catch { /* sandboxed frames */ }
}

function download(file) {
  const results = { level: level.id, stars: starsFor(level.id) };
  if (exam) results.new_rooms = { passed: exam.passed, of: exam.of, bumps: exam.bumps, ready: exam.ready };
  const text = exportBundle(wires, results)[file];
  const blob = new Blob([text], { type: file.endsWith('.json') ? 'application/json' : 'text/plain' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob); a.download = file;
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 4000);
  const run = file.endsWith('.ino') ? 'Open it in the Arduino IDE and upload. The Serial Monitor shows the self-test.' : file.endsWith('.json') ? 'Any language can rebuild the brain from it. The selftest block has the numbers to match.' : file.includes('ros2') ? 'Put it beside wired_brain.py and run it with python3.' : 'Run python3 wired_brain.py to check it matches this game.';
  $('export-say').textContent = `Saved ${file}. ${run}`;
  send('wire_brain_exported', { file, level: level.id, wires: wires.length, ready: exam ? exam.ready : 'untested' });
}

async function copyShare() {
  const link = shareLink();
  try { await navigator.clipboard.writeText(link); $('export-say').textContent = 'Link copied. Anyone who opens it gets this brain.'; }
  catch { $('export-say').textContent = link; }
}

// ---------- start ----------

function start() {
  // Read the hash by hand: URLSearchParams would turn the code's "+" into a space.
  const params = new URLSearchParams(location.search), found = location.hash.match(/(?:^#|&)brain=([^&]*)/);
  let shared = '';
  try { shared = found ? decodeURIComponent(found[1]) : ''; } catch { shared = ''; }
  const id = params.get('level') && LEVELS.some(l => l.id === params.get('level')) ? params.get('level') : progress.level;
  openLevel(id, shared ? decodeWires(shared) : null);
  if (shared) brainChanged();

  $('go').addEventListener('click', () => (running ? stopRun() : startRun()));
  $('reset').addEventListener('click', () => { stopRun(); ep = null; activity.fill(0); paintActivity(); renderStage(); $('result').replaceChildren(); });
  $('next').addEventListener('click', () => { const at = LEVELS.indexOf(level); if (at < LEVELS.length - 1) openLevel(LEVELS[at + 1].id); });
  $('hint').addEventListener('click', () => { const open = $('hint-text').hidden; $('hint-text').hidden = !open; $('hint').setAttribute('aria-expanded', String(open)); });
  $('ed-push').addEventListener('click', () => editWire('push'));
  $('ed-hold').addEventListener('click', () => editWire('hold'));
  $('ed-remove').addEventListener('click', () => editWire('remove'));
  for (const b of $('editor').querySelectorAll('[data-strength]')) b.addEventListener('click', () => editWire(Number(b.dataset.strength)));
  for (const b of document.querySelectorAll('[data-speed]')) {
    b.addEventListener('click', () => {
      speed = Number(b.dataset.speed);
      for (const o of document.querySelectorAll('[data-speed]')) o.setAttribute('aria-pressed', String(o === b));
    });
  }
  $('exam-run').addEventListener('click', runExam);
  $('back-to-level').addEventListener('click', backToLevel);
  $('champion').addEventListener('click', () => setBrain(decodeWires(CHAMPION)));
  for (const b of document.querySelectorAll('[data-file]')) b.addEventListener('click', () => download(b.dataset.file));
  $('share').addEventListener('click', copyShare);
  document.addEventListener('keydown', e => { if (e.key === 'Escape' && (pick || selected >= 0)) { pick = null; selected = -1; renderBrain(); } });
  let resizeRaf = 0;
  new ResizeObserver(() => { cancelAnimationFrame(resizeRaf); resizeRaf = requestAnimationFrame(renderStage); }).observe($('room'));
  send('wire_brain_viewed', { level: level.id, returning: totalStars() > 0, shared: Boolean(shared) });
}

start();
