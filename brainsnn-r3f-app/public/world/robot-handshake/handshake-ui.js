/* Controls and evidence viewer for the local handshake experiment. */
import * as engine from "./handshake.js";
import { mountEvidenceReview } from "./evidence-ui.js";

const gateLabels = {
  tag: 'Tag comparison',
  senses: 'Shared environment',
  timing: 'Challenge & timing',
  credential: 'Device credential'
};
const gateDescriptions = {
  tag: 'Compare the presented tag with this run’s reference.',
  senses: 'Compare the enabled sensor channels over two seconds.',
  timing: 'Check the reply, response delay and timing variation.',
  credential: 'Check the simulated device enrollment.'
};
const statuses = {
  PASS: 'Pass', FAIL: 'Fail', INCONCLUSIVE: 'Inconclusive',
  DISABLED: 'Off', MISSING: 'Missing', FLAT: 'Flat signal'
};
const outcomes = {
  PASS: 'The pair cleared all four checks under this policy.',
  FAIL: 'At least one check failed under this policy.',
  INCONCLUSIVE: 'The available evidence is insufficient to clear this pair.'
};
const plotColors = ['#80e4cd', '#ffa379'];

function element(name, text, className) {
  const item = document.createElement(name);
  if (text !== undefined) item.textContent = text;
  if (className) item.className = className;
  return item;
}

function addOption(select, value, title) {
  const option = element('option', title);
  option.value = value;
  select.append(option);
}

function drawScope(canvas, channel) {
  const box = canvas.getBoundingClientRect();
  if (!box.width || !box.height) return;
  const scale = Math.min(window.devicePixelRatio || 1, 2);
  canvas.width = Math.round(box.width * scale);
  canvas.height = Math.round(box.height * scale);
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  ctx.scale(scale, scale);
  const w = box.width, h = box.height;
  const x1 = 1, x2 = w - 1, y1 = 4, y2 = h - 4;
  ctx.lineWidth = 1;
  ctx.strokeStyle = '#315052';
  ctx.beginPath();
  for (let i = 0; i <= 8; i++) {
    const x = x1 + (x2 - x1) * i / 8;
    ctx.moveTo(x, y1); ctx.lineTo(x, y2);
  }
  for (let i = 0; i <= 4; i++) {
    const y = y1 + (y2 - y1) * i / 4;
    ctx.moveTo(x1, y); ctx.lineTo(x2, y);
  }
  ctx.stroke();
  if (!channel) return;

  const traces = [channel.a || [], channel.b || []];
  const values = traces.flatMap(trace => Array.from(trace).filter(Number.isFinite));
  if (!values.length) return;
  const low = Math.min(...values), high = Math.max(...values);
  const span = Math.max(0.1, high - low);
  const middle = (low + high) / 2;
  const yFor = v => (h / 2) - (v - middle) / span * (y2 - y1) * 0.83;
  traces.forEach((trace, index) => {
    if (trace.length < 2) return;
    ctx.strokeStyle = plotColors[index];
    ctx.lineWidth = index ? 2.0 : 2.5;
    ctx.setLineDash(index ? [5, 4] : []);
    ctx.lineJoin = 'round';
    ctx.beginPath();
    let start = true;
    trace.forEach((value, i) => {
      if (!Number.isFinite(value)) { start = true; return; }
      const x = x1 + (x2 - x1) * i / (trace.length - 1);
      const y = yFor(value);
      if (start) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
      start = false;
    });
    ctx.stroke();
  });
  ctx.setLineDash([]);
}

function mount(root, getTag) {
  let result = null;
  let runCount = 0;
  root.classList.add('robot-handshake');
  root.innerHTML = `
    <header class="rh-header">
      <div><div class="rh-overline">Robot communication</div><h2>Handshake bench</h2></div>
      <span class="rh-badge" data-ui="badge" data-state="ready">Ready</span>
    </header>
    <div class="rh-body">
      <div class="rh-actions">
        <label class="rh-scenario"><span>Encounter</span><select data-ui="scenario"></select></label>
        <button type="button" class="rh-run" data-ui="run"><span aria-hidden="true">▶</span> Run handshake</button>
      </div>

      <section class="rh-scope" aria-label="Paired synthetic sensor traces">
        <div class="rh-scope-head">
          <span class="rh-scope-title">Signal monitor</span>
          <label><span class="rh-visually-hidden">Signal to display</span><select data-ui="channel"></select></label>
        </div>
        <div class="rh-devices">
          <span><i class="rh-key rh-key-a" aria-hidden="true"></i>Robot A <small>challenger</small></span>
          <span><i class="rh-key rh-key-b" aria-hidden="true"></i>Robot B <small>responder</small></span>
        </div>
        <div class="rh-scope-plot">
          <canvas data-ui="scope" aria-label="Signal samples from robots A and B" role="img"></canvas>
          <p class="rh-empty" data-ui="empty">Run the handshake to capture traces</p>
        </div>
        <div class="rh-axis" data-ui="axis" aria-hidden="true"><span>0 s</span><span>1 s</span><span>2 s</span></div>
        <div class="rh-scope-foot"><span data-ui="signal">Synthetic readings</span><span data-ui="correlation">r &nbsp; —</span></div>
      </section>

      <div class="rh-section-title"><h3>Verification checks</h3><small data-ui="count">Awaiting run</small></div>
      <div class="rh-gates" data-ui="gates"></div>
      <p class="rh-verdict" data-ui="verdict" aria-live="polite">Run a simulated encounter to inspect the evidence.</p>

      <div class="rh-registration">
        <p><strong>Enrolled tag</strong><span data-ui="registered"></span></p>
        <button type="button" class="rh-enroll" data-ui="enroll">Enroll current tag</button>
      </div>
      <details class="rh-policy">
        <summary>Policy &amp; sensor settings</summary>
        <div class="rh-policy-inner">
          <div class="rh-sliders" data-ui="sliders"></div>
          <fieldset class="rh-senses"><legend>Enabled senses</legend><div data-ui="senses"></div></fieldset>
          <p class="rh-note">Each comparable channel must meet the threshold. Missing or flat signals supply no correlation evidence. Taste uses a simulated contact probe.</p>
        </div>
      </details>
      <details class="rh-evidence" data-ui="extra" hidden>
        <summary>Inspect this run</summary>
        <div class="rh-policy-inner">
          <p class="rh-sense-heading">Channel correlation</p>
          <ul class="rh-scores" data-ui="scores"></ul>
          <dl class="rh-record" data-ui="record"></dl>
        </div>
      </details>
      <details class="rh-policy rh-comparison" data-ui="comparison"></details>
    </div>`;
  const ui = Object.fromEntries(Array.from(root.querySelectorAll('[data-ui]'), item => [item.dataset.ui, item]));
  const captureEvidence = mountEvidenceReview(ui.comparison);
  engine.scenarios.forEach(scenario => addOption(ui.scenario, scenario.id, scenario.label));
  addOption(ui.channel, 'timing', 'Call & response');
  engine.channels.forEach(channel => addOption(ui.channel, channel.id, channel.label));
  ui.scenario.value = 'nominal';
  ui.channel.value = 'timing';

  const gateRows = {};
  for (const [key, title] of Object.entries(gateLabels)) {
    const row = element('div', undefined, 'rh-gate');
    const light = element('i', undefined, 'rh-marker');
    light.setAttribute('aria-hidden', 'true');
    const info = element('div', undefined, 'rh-gate-info');
    const label = element('strong', title);
    const reason = element('p', gateDescriptions[key]);
    const status = element('span', 'Pending', 'rh-gate-state');
    info.append(label, reason);
    row.append(light, info, status);
    ui.gates.append(row);
    gateRows[key] = {row, reason, status};
  }
  const sliders = {};
  function addSlider(key, name, min, max, step, unit) {
    const label = element('label', undefined, 'rh-slider');
    const caption = element('span', name);
    const value = element('strong');
    const input = element('input');
    input.type = 'range'; input.min = min; input.max = max; input.step = step;
    input.value = engine.defaults[key];
    input.setAttribute('aria-label', name);
    const update = () => {
      value.textContent = (step < 1 ? Number(input.value).toFixed(2) : input.value) + unit;
      input.setAttribute('aria-valuetext', value.textContent);
    };
    update();
    input.addEventListener('input', () => { update(); invalidate(); });
    label.append(caption, value, input); ui.sliders.append(label); sliders[key] = input;
  }
  addSlider('minCorrelation', 'Minimum correlation', 0, 1, 0.01, '');
  addSlider('maxJitterMs', 'Maximum jitter', 1, 120, 1, ' ms');
  addSlider('maxDelayMs', 'Maximum median delay', 5, 500, 5, ' ms');
  addSlider('minChannels', 'Minimum passing channels', 1, engine.channels.length, 1, '');
  const toggles = engine.channels.map(channel => {
    const label = element('label', undefined, 'rh-sense');
    const box = element('input');
    box.type = 'checkbox'; box.value = channel.id;
    box.checked = engine.defaults.enabledChannels.includes(channel.id);
    box.addEventListener('change', invalidate);
    const name = element('span', channel.label);
    label.append(box, name); ui.senses.append(label);
    return box;
  });

  function showTiming() {
    drawScope(ui.scope, null);
    ui.empty.hidden = Boolean(result);
    if (!result) ui.empty.textContent = 'Run the handshake to capture pulses';
    const data = result?.timing;
    const anchor = data ? Math.max(1, ...data.receivedMs, ...data.sentMs) : 2000;
    const maxTime = Math.ceil(anchor / 250) * 250;
    Array.from(ui.axis.children).forEach((label, i) => {
      label.textContent = Number((i * maxTime / 2000).toFixed(3)) + ' s';
    });
    ui.signal.textContent = data ? 'Median delay ' + data.medianDelayMs.toFixed(1) + ' ms' : 'Synthetic pulse times';
    ui.correlation.textContent = data ? 'Jitter ' + data.jitterMs.toFixed(1) + ' ms' : 'Jitter —';
    ui.scope.setAttribute('aria-label', data
      ? data.sentMs.length + ' challenge pulses and replies. ' + ui.signal.textContent + '. ' + ui.correlation.textContent
      : 'Awaiting paired pulse timings.');
    if (!data) return;
    const box = ui.scope.getBoundingClientRect();
    const ctx = ui.scope.getContext('2d');
    if (!ctx || !box.width || !box.height) return;
    [data.sentMs, data.receivedMs].forEach((series, index) => {
      const baseY = box.height * (index ? .83 : .40);
      const peakY = baseY - box.height * .23;
      ctx.beginPath();
      ctx.moveTo(1, baseY);
      series.forEach(value => {
        const x = 2 + (box.width - 8) * value / maxTime;
        ctx.lineTo(x, baseY); ctx.lineTo(x, peakY);
        ctx.lineTo(x + 4, peakY); ctx.lineTo(x + 4, baseY);
      });
      ctx.lineTo(box.width - 1, baseY);
      ctx.strokeStyle = plotColors[index]; ctx.lineWidth = 2;
      ctx.setLineDash(index ? [5, 2] : []); ctx.stroke();
    });
    ctx.setLineDash([]);
  }
  function showScope() {
    if (ui.channel.value === 'timing') { showTiming(); return; }
    Array.from(ui.axis.children).forEach((label, i) => { label.textContent = i + ' s'; });
    const ch = result?.channels.find(item => item.id === ui.channel.value);
    const hasA = ch?.a?.some(Number.isFinite), hasB = ch?.b?.some(Number.isFinite);
    const visible = ch && ch.status !== 'DISABLED' && (hasA || hasB);
    drawScope(ui.scope, visible ? ch : null);
    ui.empty.hidden = Boolean(visible);
    if (!visible) ui.empty.textContent = ch
      ? (ch.status === 'DISABLED' ? 'Channel disabled for this run' : 'No readings available for this channel')
      : 'Run the handshake to capture traces';
    const r = ch?.correlation;
    ui.signal.textContent = ch ?
      (ch.status === 'DISABLED' ? 'Channel disabled' : (ch.signal || 'Synthetic readings')) :
      'Synthetic readings';
    ui.correlation.textContent = Number.isFinite(r) ? 'r  ' + r.toFixed(3) : 'r  —';
    ui.scope.setAttribute('aria-label', visible
      ? [ch.label, hasA ? 'Robot A recorded' : 'Robot A missing', hasB ? 'Robot B recorded' : 'Robot B missing',
         Number.isFinite(r) ? 'Correlation ' + r.toFixed(3) : statuses[ch.status]].join('. ')
      : ui.empty.textContent);
  }

  function snapshotTag() {
    const tag = getTag();
    if (!tag) return null;
    return {...tag, params:{...tag.params}, descriptor: Array.from(tag.descriptor || [])};
  }
  let enrolledTag = snapshotTag();
  function updateRegistration() {
    ui.registered.textContent = enrolledTag ? enrolledTag.preset + ' · seed ' + enrolledTag.seed : 'No local reference';
  }
  function invalidate(message) {
    result = null;
    ui.badge.textContent = 'Ready';
    ui.badge.dataset.state = 'ready';
    ui.count.textContent = 'Awaiting run';
    ui.verdict.textContent = typeof message === 'string' ? message :
      (runCount ? 'Settings changed. Run again to refresh the evidence.' : 'Run a simulated encounter to inspect the evidence.');
    ui.verdict.dataset.state = 'ready';
    for (const [key, row] of Object.entries(gateRows)) {
      row.row.dataset.state = 'ready';
      row.reason.textContent = gateDescriptions[key];
      row.status.textContent = 'Pending';
    }
    ui.extra.hidden = true; ui.extra.open = false;
    ui.scores.replaceChildren(); ui.record.replaceChildren();
    showScope();
  }
  function settings() {
    const current = Object.fromEntries(Object.entries(sliders).map(([key, input]) => [key, Number(input.value)]));
    current.enabledChannels = toggles.filter(box => box.checked).map(box => box.value);
    return current;
  }
  function addRecord(name, value) {
    ui.record.append(element('dt', name), element('dd', value));
  }
  function renderRun() {
    const state = result.outcome.toLowerCase();
    ui.badge.textContent = statuses[result.outcome] || result.outcome;
    ui.badge.dataset.state = state; ui.verdict.dataset.state = state;
    ui.verdict.textContent = outcomes[result.outcome];
    ui.count.textContent = 'Run ' + String(runCount).padStart(2, '0');
    for (const [key, gate] of Object.entries(result.checks)) {
      const row = gateRows[key];
      row.row.dataset.state = gate.status.toLowerCase();
      row.reason.textContent = gate.detail;
      if (key === 'senses') row.reason.textContent += ' Minimum r ' + result.settings.minCorrelation.toFixed(2) + '.';
      if (key === 'timing') row.reason.textContent += ' Delay ' + result.timing.medianDelayMs.toFixed(1) +
        ' ms · jitter ' + result.timing.jitterMs.toFixed(1) + ' ms.';
      row.status.textContent = statuses[gate.status] || gate.status;
    }
    ui.scores.replaceChildren();
    result.channels.forEach(channel => {
      const item = element('li');
      const value = Number.isFinite(channel.correlation) ? channel.correlation.toFixed(3) : '—';
      item.append(element('span', channel.label), element('code', value), element('span', statuses[channel.status] || channel.status));
      ui.scores.append(item);
    });
    ui.record.replaceChildren();
    addRecord('Enrolled reference seed', String(result.tag.enrolledSeed ?? 'None'));
    addRecord('Presented tag seed', String(result.tag.presentedSeed ?? 'None'));
    addRecord('Issued challenge', result.challenge.issued);
    addRecord('Returned challenge', result.challenge.returned);
    addRecord('Repeatable sensor seed', String(result.sampleSeed));
    addRecord('Timing jitter', result.timing.jitterMs.toFixed(1) + ' ms');
    addRecord('Median response delay', result.timing.medianDelayMs.toFixed(1) + ' ms');
    ui.extra.hidden = false;
    showScope();
  }
  function run() {
    const tag = getTag();
    const selected = ui.channel.value;
    const current = settings();
    if (selected !== 'timing' && !current.enabledChannels.includes(selected) && current.enabledChannels.length) {
      ui.channel.value = current.enabledChannels[0];
    }
    result = engine.run({tag, enrolledTag, scenario: ui.scenario.value, settings: current, sampleSeed: 42});
    runCount++;
    renderRun();
    captureEvidence(result, runCount);
    root.dispatchEvent(new CustomEvent('handshake-result', {detail:{outcome:result.outcome, scenario:result.scenario}}));
  }
  ui.run.addEventListener('click', run);
  ui.enroll.addEventListener('click', () => {
    enrolledTag = snapshotTag();
    updateRegistration();
    invalidate('Current tag enrolled. Run again to check the pair.');
  });
  ui.scenario.addEventListener('change', () => {
    if (['jitter','delayed','stale'].includes(ui.scenario.value)) ui.channel.value = 'timing';
    if (['divergent','missing'].includes(ui.scenario.value)) ui.channel.value = ui.scenario.value === 'missing' ? 'hearing' : 'vision';
    invalidate();
  });
  ui.channel.addEventListener('change', showScope);
  if (typeof ResizeObserver === 'function') new ResizeObserver(showScope).observe(ui.scope);
  else window.addEventListener('resize', showScope);
  updateRegistration();
  run();
  return { invalidate, run };
}
export { mount as mountHandshakePanel };
