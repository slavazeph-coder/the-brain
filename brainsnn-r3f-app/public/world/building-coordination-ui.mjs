// The building-scale study inside the Workspace trades tool: run it, watch the rounds in 3D, read the log,
// export what it counted, and optionally ask the configured AI reviewers to comment on the summary.
import {
  SYSTEMS, DISCIPLINES, METHODS, BUILDING_REVIEWERS, BUILDING_REVIEW_SCHEMA, runBuildingCoordination, buildingScene, buildingStateAt,
  buildingSummary, buildingIssuesCSV, buildingQuantitiesCSV, validateBuildingCritique,
} from './building-coordination.mjs';

const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fmt = n => Number(n).toLocaleString('en-US');
const km = m => `${(m / 1000).toFixed(1)} km`;
const mm = m => Math.round(m * 1000);
const count = (n, one, many = `${one}s`) => `${fmt(n)} ${n === 1 ? one : many}`;
const button = (id, label, extra = '') => `<button type="button" data-building-action="${id}" ${extra}>${label}</button>`;
const KIND = { main: 'main', feed: 'feed from the riser', branch: 'branch', drop: 'drop', riser: 'riser', collector: 'collector', fixture: 'fixture connection' };
const PART = { pipe: 'pipe length', duct: 'duct length', tray: 'tray length', 'pipe-fitting': 'fitting', 'duct-fitting': 'fitting', head: 'sprinkler head', 'diffuser-plenum': 'diffuser', fixture: 'fixture connection', hanger: 'hanger', clamp: 'riser clamp' };
const discipline = key => key === 'structure' ? 'Structure' : DISCIPLINES[key]?.label ?? key;
const pairLabel = key => key.split('|').map(discipline).join(' × ');
let rendererPromise;
async function renderer() {
  if (!window.BrainSNNTwinRenderer) { rendererPromise ||= import('./twin-renderer.js').catch(e => { rendererPromise = null; throw e; }); await rendererPromise; }
  return window.BrainSNNTwinRenderer;
}

export function buildingStudyMarkup() {
  return `<section class="building-study" data-building-study aria-labelledby="building-study-title">
  <div class="building-intro"><div><p class="eyebrow">BUILDING-SCALE STUDY</p><h3 id="building-study-title">Watch five trades coordinate an 8-storey building.</h3>
    <p>Five specialists lay out ductwork, sprinklers, water, drainage and cable trays on their own, the way separate consultants do. A reviewer finds every clash, the trade with lower priority moves, and the rounds repeat until the ceiling voids are clear.</p></div>
    <ul class="building-honesty" aria-label="What this study is"><li>Synthetic building</li><li>Rule-based specialists</li><li>Every count from the geometry</li></ul></div>
  <div class="building-run">${button('run', 'Run the 8-storey study', 'class="primary"')}<p data-building-status role="status" aria-live="polite">Runs on this device in a few seconds. Nothing is uploaded.</p></div>
  <div data-building-results hidden>
    <div class="building-stats" data-building-stats></div>
    <div class="building-layout">
      <div class="building-scene">
        <div class="building-tools">
          <label class="building-round">Round <input data-building-round type="range" min="1" max="1" value="1" step="1"></label>${button('play', 'Play the rounds')}
          <label>Storey <select data-building-level><option value="">All 8 storeys</option></select></label>${button('whole', 'Whole building')}${button('plan', 'Plan view')}
        </div>
        <p class="building-round-label" data-building-round-label aria-live="polite"></p>
        <div class="building-stage" data-building-stage aria-label="Synthetic building services in 3D"></div>
        <fieldset class="building-filters"><legend>Show</legend>${Object.entries(SYSTEMS).map(([key, s]) => `<label><input type="checkbox" data-building-system="${key}" checked><i style="background:${s.color}"></i>${esc(s.label)}</label>`).join('')}
          <label><input type="checkbox" data-building-toggle="structure" checked><i style="background:#5d6e82"></i>Structure</label><label><input type="checkbox" data-building-toggle="hangers" checked><i style="background:#9aabbc"></i>Hangers</label><label><input type="checkbox" data-building-toggle="clashes" checked><i style="background:#ff8a80"></i>Clashes</label></fieldset>
        <label class="building-cut">Section cut from the south face · <span data-building-cut-label>none</span><input data-building-cut type="range" min="0" max="32" step="1" value="32"></label>
        <p class="building-pick" data-building-pick aria-live="polite">Select a red clash marker or any part in the view to see what it is and who moved it.</p>
      </div>
      <div class="building-side">
        <h4>Coordination log</h4><ol class="building-log" data-building-log></ol>
        <h4>Reviewer rule checks</h4><ul class="building-checks" data-building-checks></ul>
      </div>
    </div>
    <details class="building-quantities"><summary>Quantities by system</summary><div class="building-table" tabindex="0" role="region" aria-label="Quantities by system, scrolls sideways"><table><thead><tr><th scope="col">System</th><th scope="col">Length</th><th scope="col">Straight lengths</th><th scope="col">Hangers</th></tr></thead><tbody data-building-quantities></tbody></table></div><p class="trade-hint" data-building-definition></p></details>
    <div class="building-export"><h4>Take the study with you</h4><div class="trade-buttons">${button('summary', 'Summary (JSON)')}${button('issues', 'Every clash, every round (CSV)')}${button('quantities', 'Quantities (CSV)')}${button('model', 'Full model (JSON)')}</div></div>
    <section class="building-ai" aria-labelledby="building-ai-title"><h4 id="building-ai-title">Ask AI reviewers to comment (optional)</h4>
      <p class="trade-hint" data-building-ai-availability>Checking whether an AI reviewer is configured on this site…</p>
      <label class="trade-check"><input type="checkbox" data-building-consent> Send this study's summary (counts, rule checks and open clashes, about 3 KB, nothing from your workspace) to the AI provider configured on this site.</label>
      <div class="building-passcode" data-building-passcode hidden><label>Owner passcode<input type="password" data-building-passcode-input autocomplete="current-password"></label>${button('connect', 'Connect owner session')}</div>
      <div class="trade-buttons">${button('ai', 'Ask the three AI reviewers')}</div>
      <div data-building-ai-results></div>
    </section>
    <p class="trade-hint building-note">This is a synthetic 8-storey office made for this demo, coordinated by rule-based specialists and a rule-based reviewer. Every number is counted from the geometry in the view. Pipes are sized from a pipe-schedule table and ducts from an air-speed limit: there is no hydraulic, structural or code-compliance calculation. Clashes are tested on box envelopes, so a round pipe counts as its bounding square. It is not a design for a real building.</p>
  </div>
</section>`;
}

export function mountBuildingStudy({ root, getToken = () => null }) {
  const q = s => root.querySelector(s), abort = new AbortController(), signal = abort.signal;
  let result = null, runs = null, round = 1, view = null, viewEpoch = 0, active = false, disposed = false, busy = false, worker = null;
  let filter = { systems: new Set(Object.keys(SYSTEMS)), level: null, structure: true, hangers: true, clashes: true, cut: null };
  let playing = null, ownerToken = null, api = null, plan2d = null;
  const scenes = new Map(), states = new Map();
  const say = (message, error = false) => { const el = q('[data-building-status]'); el.textContent = message; el.classList.toggle('error', error); };
  const download = (name, data, type) => { const url = URL.createObjectURL(new Blob([data], { type })), a = document.createElement('a'); a.href = url; a.download = name; a.click(); setTimeout(() => URL.revokeObjectURL(url), 1500); };

  function stateAt(n) { if (!states.has(n)) states.set(n, buildingStateAt(result, n)); return states.get(n); }
  function sceneAt(n) { if (!scenes.has(n)) scenes.set(n, buildingScene(result.building, stateAt(n))); return scenes.get(n); }
  const levelName = i => i === null || i === undefined ? 'All storeys' : result.building.levels[i].name;

  async function compute() {
    try {
      worker = new Worker(new URL('./building-coordination-worker.mjs', import.meta.url), { type: 'module' });
      const reply = await new Promise((resolve, reject) => {
        worker.onmessage = e => resolve(e.data); worker.onerror = e => { e.preventDefault?.(); reject(Error('worker-failed')); };
        signal.addEventListener('abort', () => reject(new DOMException('Cancelled', 'AbortError')), { once: true });
        worker.postMessage({});
      });
      if (!reply.ok) throw Error(reply.message);
      return reply;
    } catch (error) {
      if (error.name === 'AbortError') throw error;
      if (error.message !== 'worker-failed' && !(error instanceof TypeError)) throw error;
      // No module workers: run on this thread after the status has painted.
      await new Promise(r => setTimeout(r, 30));
      const started = performance.now(), value = runBuildingCoordination();
      return { ok: true, result: value, ms: Math.round(performance.now() - started) };
    } finally { worker?.terminate(); worker = null; }
  }

  async function run() {
    if (busy) return;
    busy = true; lock(); say('Five specialists are designing their systems; the reviewer is checking every ceiling void…');
    try {
      const reply = await compute();
      if (disposed) return;
      result = reply.result; scenes.clear(); states.clear(); runs = null;
      round = result.rounds.length; q('[data-building-results]').hidden = false;
      renderText();
      say(result.clean
        ? `Done in ${(reply.ms / 1000).toFixed(1)} s. ${count(result.conflicts.raised, 'clash', 'clashes')} found and resolved in ${count(result.iterations, 'round')}. Scrub the rounds to watch it happen.`
        : `Stopped at the round limit with ${count(result.conflicts.open, 'clash', 'clashes')} open. They are listed below and need a person.`);
      await drawView();
    } catch (error) { if (!disposed && error.name !== 'AbortError') say(error.message || 'The study could not run.', true); }
    finally { busy = false; lock(); }
  }

  function lock() {
    for (const b of root.querySelectorAll('[data-building-action]')) {
      const a = b.dataset.buildingAction;
      b.disabled = busy && a !== 'play' || !result && a !== 'run' && a !== 'connect';
      if (a === 'ai') b.disabled ||= !api?.available || !q('[data-building-consent]').checked;
    }
    q('[data-building-action="run"]').textContent = result ? 'Run the study again' : 'Run the 8-storey study';
  }

  function renderText() {
    const r = result, qn = r.quantities;
    const tile = (value, label) => `<span><b>${value}</b>${label}</span>`;
    q('[data-building-stats]').innerHTML = [
      tile(fmt(r.iterations), r.iterations === 1 ? 'round of fixes' : 'rounds of fixes'),
      tile(fmt(r.conflicts.raised), `clashes found · ${fmt(r.conflicts.resolved)} resolved · ${fmt(r.conflicts.open)} open`),
      tile(fmt(qn.components), 'components drawn and counted'),
      tile(km(qn.lengths.total), `pipe ${km(qn.lengths.pipe)} · duct ${km(qn.lengths.duct)} · tray ${km(qn.lengths.tray)}`),
      tile(fmt(qn.terminals.heads), 'sprinkler heads'),
      tile(fmt(qn.terminals.diffusers), 'supply diffusers'),
      tile(fmt(qn.hangers), 'hangers and riser clamps'),
      tile(fmt(qn.fittings.total), 'elbows, tees and reducers'),
    ].join('');
    const slider = q('[data-building-round]'); slider.max = String(r.rounds.length); slider.value = String(round);
    const sel = q('[data-building-level]');
    sel.innerHTML = `<option value="">All 8 storeys</option>${r.building.levels.map(L => `<option value="${L.index}">${esc(L.name)} · ${esc(L.type.replace('-', ' '))}</option>`).join('')}`;
    sel.value = filter.level === null ? '' : String(filter.level);
    q('[data-building-log]').innerHTML = r.rounds.map((entry, i) => logEntry(entry, i)).join('');
    q('[data-building-checks]').innerHTML = r.checks.map(c => `<li class="${c.passed ? 'pass' : 'fail'}"><b>${c.passed ? 'Pass' : 'Fail'}</b> ${esc(c.label)}<small>${esc(c.detail)}</small></li>`).join('');
    q('[data-building-quantities]').innerHTML = Object.entries(qn.systems).map(([k, s]) => `<tr><th scope="row"><i style="background:${SYSTEMS[k].color}"></i>${esc(SYSTEMS[k].label)}</th><td>${fmt(Math.round(s.length))} m</td><td>${fmt(s.segments)}</td><td>${fmt(s.hangers)}</td></tr>`).join('');
    q('[data-building-definition]').textContent = `A component here is one of: ${qn.componentsDefinition.charAt(0).toLowerCase()}${qn.componentsDefinition.slice(1)} ${fmt(qn.segments)} lengths + ${fmt(qn.fittings.total)} fittings + ${fmt(qn.terminals.heads + qn.terminals.diffusers + qn.terminals.fixtures)} terminals + ${fmt(qn.hangers)} hangers = ${fmt(qn.components)}.`;
    roundLabel(); lock();
  }

  function logEntry(entry, i) {
    const last = i === result.rounds.length - 1, f = entry.found;
    const top = (o, label, n = 3) => Object.entries(o).sort((a, b) => b[1] - a[1]).slice(0, n).map(([k, v]) => `${label(k)} ${fmt(v)}`).join(', ');
    if (!f.total) return `<li><b>Round ${entry.round} · Reviewer:</b> no clashes${i ? '. The ceiling voids are clear.' : '.'}</li>`;
    if (last) return `<li class="open"><b>Round ${entry.round} · Reviewer:</b> ${count(f.total, 'clash', 'clashes')} still open at the round limit. These need a person: ${top(f.byPair, pairLabel)}.</li>`;
    const head = `<b>Round ${entry.round} · Reviewer:</b> ${count(f.total, 'clash', 'clashes')} (${fmt(f.hard)} overlapping, ${fmt(f.clearance)} too close). Most between ${top(f.byPair, pairLabel)}.`;
    const moved = entry.fixed ? `<br><b>Specialists:</b> ${count(entry.fixed, 'element')} moved: ${top(entry.fixes.byDiscipline, k => DISCIPLINES[k].specialist, 5)}. How: ${top(entry.fixes.byMethod, k => METHODS[k].toLowerCase(), 4)}.` : '';
    const left = entry.unresolved ? ` ${count(entry.unresolved, 'clash', 'clashes')} waited for the next round.` : '';
    return `<li>${head}${moved}${left}</li>`;
  }

  function roundLabel() {
    const n = result.rounds.length, entry = result.rounds[round - 1], total = entry.found.total;
    const text = round === 1 ? `Round 1 · the specialists' first designs, before any coordination · ${count(total, 'clash', 'clashes')}`
      : round === n ? `Final model after ${count(result.iterations, 'round')} · ${total ? `${count(total, 'clash', 'clashes')} open` : 'no clashes'}`
        : `Start of round ${round} · after ${count(round - 1, 'round')} of fixes · ${count(total, 'clash', 'clashes')}`;
    q('[data-building-round-label]').textContent = text;
    q('[data-building-round]').setAttribute('aria-valuetext', text);
  }

  function nameOf(id) {
    const run = runs?.get(id);
    if (run) {
      const s = run.sizes[0], size = SYSTEMS[run.sys].shape === 'round' ? `Ø ${mm(s[0])} mm` : `${mm(s[0])} × ${mm(s[1])} mm`;
      return `${run.kind === 'riser' ? 'Riser' : levelName(run.level)} · ${SYSTEMS[run.sys].label} ${KIND[run.kind] ?? run.kind} (${size})`;
    }
    return result.structure.find(s => s.id === id)?.label ?? id;
  }
  function movesFor(id) {
    const out = [];
    for (const entry of result.rounds) for (const m of entry.moves) if (m.run === id) out.push(`round ${entry.round}: ${METHODS[m.method].toLowerCase()}`);
    return out;
  }
  function pick(selection) {
    if (!result) return;
    const out = q('[data-building-pick]');
    if (selection.type === 'issue') {
      const is = selection.issue, gap = is.gap < 0 ? `overlap ${mm(-is.gap)} mm` : `${mm(is.gap)} mm apart, closer than its clearance`;
      let fate = 'Still open in the final model.';
      for (const entry of result.rounds.slice(round - 1)) {
        const move = entry.moves.find(m => (m.run === is.a && m.against === is.b) || (m.run === is.b && m.against === is.a));
        if (move) { fate = `Fixed in round ${entry.round}: the ${DISCIPLINES[move.discipline].specialist.toLowerCase()} ${METHODS[move.method].toLowerCase()} (${nameOf(move.run)}).`; break; }
        const next = result.rounds[entry.round];
        if (next && !next.issues.some(i => i.key === is.key)) { fate = `Cleared in round ${entry.round} by another move nearby.`; break; }
      }
      out.innerHTML = `<b>${esc(levelName(is.level))} · ${is.hard ? 'Overlap' : 'Too close'}:</b> ${esc(nameOf(is.a))} and ${esc(nameOf(is.b))}, ${esc(gap)}. ${esc(fate)}`;
      view?.highlight?.([is.a, is.b]); view?.focus?.(is.at);
    } else {
      const moves = movesFor(selection.id);
      out.innerHTML = `<b>${esc(PART[selection.part] ?? 'Part')}</b> of ${esc(nameOf(selection.id))}. ${moves.length ? `Moved in ${esc(moves.join('; '))}.` : 'Not moved during coordination.'}`;
      view?.highlight?.([selection.id]);
    }
  }

  function clearView() { viewEpoch++; view?.dispose?.(); view = null; plan2d = null; q('[data-building-stage]').replaceChildren(); }
  async function drawView() {
    if (!result || !active) return;
    clearView(); const stamp = viewEpoch;
    let module = null;
    try { module = await renderer(); } catch { /* the plan drawing below needs no WebGL */ }
    if (disposed || !active || stamp !== viewEpoch) return;
    try {
      if (!module?.createBuilding) throw Error('no-renderer');
      view = module.createBuilding(q('[data-building-stage]'), { building: result.building, structure: result.structure, systems: SYSTEMS, onSelect: pick });
    } catch {
      view = planView(q('[data-building-stage]'));
      if (filter.level === null) { filter.level = 1; q('[data-building-level]').value = '1'; }
      q('[data-building-pick]').textContent = 'This browser cannot draw 3D here, so the view shows one storey in plan. The log, checks and exports are complete.';
    }
    view.setFilter({ ...filter, systems: [...filter.systems] });
    show();
  }
  function show() {
    if (!view || !result) return;
    runs = new Map(stateAt(round).map(r => [r.id, r]));
    view.show(sceneAt(round), result.rounds[round - 1].issues);
    stamp();
  }
  // What the view drew, on the stage element: lets anyone (and the browser smoke) check drawn = counted.
  function stamp() {
    const st = view?.stats?.(), stage = q('[data-building-stage]');
    if (st?.components === undefined) { delete stage.dataset.drawn; delete stage.dataset.clashes; return; }
    stage.dataset.drawn = String(st.components); stage.dataset.clashes = String(st.clashes);
  }

  // A plan drawing of one storey, used when WebGL is unavailable.
  function planView(stage) {
    const canvas = document.createElement('canvas'); canvas.setAttribute('role', 'img'); stage.append(canvas);
    let data = null, issues = [], f = { ...filter }, lit = new Set();
    const ctx = canvas.getContext('2d');
    function paint() {
      const r = stage.getBoundingClientRect(), dpr = Math.min(devicePixelRatio || 1, 2);
      canvas.width = Math.max(1, r.width * dpr); canvas.height = Math.max(1, r.height * dpr);
      const b = result.building, L = f.level ?? 1, pad = 16 * dpr, s = Math.min((canvas.width - 2 * pad) / 64, (canvas.height - 2 * pad) / 32);
      const X = x => pad + x * s, Z = z => pad + z * s;
      ctx.fillStyle = '#101b2a'; ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.strokeStyle = '#cfe9ff55'; ctx.lineWidth = dpr; ctx.strokeRect(X(0), Z(0), 64 * s, 32 * s);
      if (f.structure) for (const st of result.structure) if (st.level === L && st.type !== 'beam') { ctx.fillStyle = st.type === 'equipment' ? '#8fa6bd' : '#5d6e82'; ctx.fillRect(X(st.min[0]), Z(st.min[2]), (st.max[0] - st.min[0]) * s, (st.max[2] - st.min[2]) * s); }
      if (!data) return;
      const on = x => x.level === L && f.systems.has(x.sys);
      for (const seg of data.segments) if (on(seg) && seg.axis !== 1) { ctx.strokeStyle = lit.has(seg.id) ? '#68eaff' : SYSTEMS[seg.sys].color; ctx.lineWidth = Math.max(dpr, seg.w * s); ctx.beginPath(); ctx.moveTo(X(seg.a[0]), Z(seg.a[2])); ctx.lineTo(X(seg.b[0]), Z(seg.b[2])); ctx.stroke(); }
      for (const t of data.terminals) if (on(t)) { ctx.fillStyle = t.type === 'head' ? '#ff6b5e' : '#e9eef3'; const w = t.type === 'diffuser' ? .6 * s : Math.max(2 * dpr, .12 * s); ctx.fillRect(X(t.at[0]) - w / 2, Z(t.at[2]) - w / 2, w, w); }
      if (f.clashes) for (const is of issues) if (is.level === L) { ctx.strokeStyle = is.hard ? '#ff8a80' : '#f2c14e'; ctx.lineWidth = 2 * dpr; ctx.beginPath(); ctx.arc(X(is.at[0]), Z(is.at[2]), Math.max(4 * dpr, .35 * s), 0, Math.PI * 2); ctx.stroke(); }
      canvas.setAttribute('aria-label', `Plan of ${b.levels[L].name}: services, heads, diffusers and ${issues.filter(i => i.level === L).length} clash markers.`);
    }
    const observer = new ResizeObserver(paint); observer.observe(stage);
    return { show(d, i) { data = d; issues = i; paint(); }, setFilter(n) { f = { ...f, ...n, systems: new Set(n.systems ?? f.systems) }; if (f.level === null) f.level = 1; paint(); },
      highlight(ids) { lit = new Set(ids); paint(); }, reset() {}, plan() {}, focus() {}, stats: () => ({}), dispose() { observer.disconnect(); canvas.remove(); } };
  }

  function setRound(n) { round = Math.max(1, Math.min(result.rounds.length, n)); q('[data-building-round]').value = String(round); roundLabel(); show(); }
  function stopPlay() { if (playing) { clearInterval(playing); playing = null; } const b = q('[data-building-action="play"]'); b.textContent = 'Play the rounds'; b.setAttribute('aria-pressed', 'false'); }
  function play() {
    if (playing) return stopPlay();
    const b = q('[data-building-action="play"]'); b.textContent = 'Stop'; b.setAttribute('aria-pressed', 'true');
    setRound(1);
    playing = setInterval(() => { if (round >= result.rounds.length) return stopPlay(); setRound(round + 1); }, 1600);
  }
  function setFilter(next) { filter = { ...filter, ...next }; view?.setFilter({ ...filter, systems: [...filter.systems] }); stamp(); }

  async function checkAvailability() {
    try {
      const response = await fetch('/api/world/trade-review/status', { cache: 'no-store', signal });
      api = response.ok ? await response.json() : { available: false };
    } catch { api = { available: false }; }
    if (disposed) return;
    q('[data-building-ai-availability]').textContent = api.available
      ? `An AI reviewer is configured here (${api.model || 'configured model'}). Three reviewers each read the same summary once: three calls. An owner session is required. They comment; they cannot change the model or its counts.`
      : 'No AI reviewer is configured on this site. The study above is complete without one: it never used AI.';
    lock();
  }
  async function connect() {
    const input = q('[data-building-passcode-input]'), passcode = input.value;
    if (!passcode) throw Error('Enter the owner passcode for this site.');
    const response = await fetch('/api/world/session', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ passcode }), signal });
    const body = await response.json().catch(() => ({})); input.value = '';
    if (!response.ok || body.kind !== 'owner' || !body.token) throw Error(body.detail || 'An owner session is required for AI review.');
    ownerToken = body.token; q('[data-building-passcode]').hidden = true; say('Owner session connected for this tab.');
  }
  async function review() {
    if (!q('[data-building-consent]').checked) throw Error('Tick the box to allow sending the summary first.');
    const token = ownerToken || await getToken();
    if (!token) { q('[data-building-passcode]').hidden = false; throw Error('Connect an owner session to ask the AI reviewers.'); }
    busy = true; lock(); say('Three AI reviewers are reading the summary…');
    try {
      const response = await fetch('/api/world/trade-review/building', { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` }, body: JSON.stringify({ consent: true }), signal });
      const body = await response.json().catch(() => ({}));
      if (!response.ok) throw Error(body.detail || 'The AI reviewers could not run.');
      const report = body.report;
      if (report?.schema !== BUILDING_REVIEW_SCHEMA || !Array.isArray(report.reviews)) throw Error('The AI review came back in an unexpected shape. Nothing was changed.');
      const reviews = report.reviews.map(r => ({ ...r, output: validateBuildingCritique(report.summary, r.output) }));
      const mine = buildingSummary(result), same = mine.conflicts.raised === report.summary.conflicts.raised && mine.quantities.components === report.summary.quantities.components;
      q('[data-building-ai-results]').innerHTML = `${same ? '' : '<p class="trade-hint">The server ran its own copy of the study and its counts differ slightly from this device. The reviewers read the server copy.</p>'}${reviews.map(r => `<article class="building-review"><h5>${esc(BUILDING_REVIEWERS[r.role]?.label ?? r.role)} <small>${esc(r.model)}</small></h5><p>${esc(r.output.summary)}</p>${r.output.findings.length ? `<ul>${r.output.findings.map(x => `<li class="${x.severity}"><b>${esc(x.severity)}</b> ${esc(x.message)}</li>`).join('')}</ul>` : ''}</article>`).join('')}<p class="trade-hint">Advisory comments. The reviewers read the same summary, did not see each other's answers and did not change the model or any count.</p>`;
      say('AI review complete. Read the comments under the study.');
    } finally { busy = false; lock(); }
  }

  const attempt = fn => Promise.resolve().then(fn).catch(e => { if (!disposed && e.name !== 'AbortError') say(e.message, true); });
  root.addEventListener('click', event => {
    const a = event.target.closest('[data-building-action]')?.dataset.buildingAction;
    if (!a) return;
    if (a === 'run') void attempt(run);
    else if (a === 'play') play();
    else if (a === 'whole') view?.reset();
    else if (a === 'plan') view?.plan();
    else if (a === 'summary') download('building-study-summary.json', JSON.stringify(buildingSummary(result), null, 2), 'application/json');
    else if (a === 'issues') download('building-study-clashes.csv', buildingIssuesCSV(result), 'text/csv');
    else if (a === 'quantities') download('building-study-quantities.csv', buildingQuantitiesCSV(result), 'text/csv');
    else if (a === 'model') download('building-study-model.json', JSON.stringify({ schema: result.schema, study: result.study, building: result.building, structure: result.structure, final: result.final, quantities: result.quantities, checks: result.checks }), 'application/json');
    else if (a === 'connect') void attempt(connect);
    else if (a === 'ai') void attempt(review);
  }, { signal });
  root.addEventListener('input', event => {
    const t = event.target;
    if (t.matches('[data-building-round]')) { stopPlay(); setRound(Number(t.value)); }
    else if (t.matches('[data-building-cut]')) { const v = Number(t.value); q('[data-building-cut-label]').textContent = v >= 32 ? 'none' : `${32 - v} m removed`; setFilter({ cut: v >= 32 ? null : v }); }
  }, { signal });
  root.addEventListener('change', event => {
    const t = event.target;
    if (t.matches('[data-building-level]')) setFilter({ level: t.value === '' ? null : Number(t.value) });
    else if (t.matches('[data-building-system]')) { const s = new Set(filter.systems); t.checked ? s.add(t.dataset.buildingSystem) : s.delete(t.dataset.buildingSystem); setFilter({ systems: s }); }
    else if (t.matches('[data-building-toggle]')) setFilter({ [t.dataset.buildingToggle]: t.checked });
    else if (t.matches('[data-building-consent]')) lock();
  }, { signal });
  lock();

  return {
    open() { if (active) return; active = true; if (!api) void checkAvailability(); if (result) void drawView(); },
    suspend() { active = false; stopPlay(); clearView(); },
    dispose() { disposed = true; active = false; stopPlay(); worker?.terminate(); abort.abort(); clearView(); },
    /** For tests: what the view drew. */
    stats: () => view?.stats?.() ?? null,
  };
}
