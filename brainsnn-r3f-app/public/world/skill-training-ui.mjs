import { SKILL_BODIES, SKILL_TRAINING_DEFAULTS, SKILL_TRAINING_LIMITS } from './skill-training-data.mjs';

const get = id => document.getElementById('skill-' + id);
const form = get('training-form');
const sourceBody = get('source-body');
const transferBody = get('transfer-body');
const seed = get('seed');
const episodes = get('episodes');
const status = get('status');
const train = get('start');
const cancel = get('cancel');
const progressPanel = get('progress-panel');
const progress = get('progress');
const results = get('results');
const replay = get('replay');
const caseSelect = get('case');
const play = get('play');
const canvas = get('trace');
const context = canvas.getContext('2d');
const bodyById = new Map(SKILL_BODIES.map(body => [body.id, body]));

let activeJob = null;
let latestReport = null;
let replayFrame = null;

const percent = value => new Intl.NumberFormat(undefined, { style: 'percent', maximumFractionDigits: 1 }).format(value);
const bodyLabel = id => bodyById.get(id)?.label ?? id;

function showTransferBody() {
  transferBody.textContent = SKILL_BODIES.find(body => body.id !== sourceBody.value).label;
}

function stopAnimation() {
  if (replayFrame !== null) cancelAnimationFrame(replayFrame);
  replayFrame = null;
  play.textContent = 'Play comparison';
}

function stopJob() {
  if (activeJob) {
    activeJob.worker.terminate();
    clearTimeout(activeJob.deadline);
    activeJob = null;
  }
  progressPanel.hidden = true;
  cancel.hidden = true;
  train.disabled = false;
}

function discardResult() {
  stopJob();
  stopAnimation();
  latestReport = null;
  results.hidden = true;
}

function drawTrace(caseData, throughStep = Infinity) {
  if (!latestReport || !caseData || !context) return;
  const { arena } = latestReport;
  const cell = Math.min((canvas.width - 40) / arena.width, (canvas.height - 40) / arena.height);
  const xOffset = (canvas.width - cell * arena.width) / 2;
  const yOffset = (canvas.height - cell * arena.height) / 2;
  const px = x => xOffset + x * cell;
  const py = y => yOffset + y * cell;
  context.clearRect(0, 0, canvas.width, canvas.height);
  context.fillStyle = '#101e2b';
  context.fillRect(xOffset, yOffset, cell * arena.width, cell * arena.height);
  context.strokeStyle = '#273a4d';
  context.lineWidth = 1;
  context.beginPath();
  for (let x = 0; x <= arena.width; x++) {
    context.moveTo(px(x), yOffset);
    context.lineTo(px(x), py(arena.height));
  }
  for (let y = 0; y <= arena.height; y++) {
    context.moveTo(xOffset, py(y));
    context.lineTo(px(arena.width), py(y));
  }
  context.stroke();
  context.fillStyle = '#4a6178';
  for (const obstacle of arena.obstacles) {
    context.fillRect(px(obstacle.x) + 1, py(obstacle.y) + 1, cell - 2, cell - 2);
  }
  context.strokeStyle = '#beabff';
  context.lineWidth = 3;
  context.strokeRect(px(arena.dock.x) + 3, py(arena.dock.y) + 3, cell - 6, cell - 6);
  function direction(x, y, heading, color, length) {
    const angle = heading * Math.PI / 2;
    context.strokeStyle = color;
    context.beginPath();
    context.moveTo(px(x), py(y));
    context.lineTo(px(x) + Math.sin(angle) * length, py(y) - Math.cos(angle) * length);
    context.stroke();
  }
  direction(arena.dock.x + .5, arena.dock.y + .5, arena.dock.heading, '#beabff', cell * .33);

  function plot(trace, color, dash) {
    const visible = trace.filter(point => point.step <= throughStep);
    if (!visible.length) return;
    context.strokeStyle = color;
    context.lineWidth = 3;
    context.lineJoin = 'round';
    context.setLineDash(dash);
    context.beginPath();
    for (const [index, point] of visible.entries()) {
      const x = px(point.x + .5);
      const y = py(point.y + .5);
      if (index) context.lineTo(x, y);
      else context.moveTo(x, y);
    }
    context.stroke();
    context.setLineDash([]);
    const last = visible.at(-1);
    context.fillStyle = color;
    context.beginPath();
    context.arc(px(last.x + .5), py(last.y + .5), Math.max(2, Math.min(5, cell / 5)), 0, 2 * Math.PI);
    context.fill();
    direction(last.x + .5, last.y + .5, last.heading, color, cell * .33);
  }

  plot(caseData.baseline.trace, '#9cabc3', [6, 4]);
  plot(caseData.trained.trace, '#7ee8ee', []);
}

function selection() {
  return latestReport?.heldOut.cases.find(row => String(row.id) === caseSelect.value);
}

function showSelectedCase() {
  stopAnimation();
  const row = selection();
  if (!row) return;
  drawTrace(row);
  const describe = run => (run.success ? ' docked after ' : ' missed the dock after ') +
    run.steps + ' steps (' + run.durationS.toFixed(2) + ' simulated seconds) and ' +
    run.collisions + (run.collisions === 1 ? ' blocked move.' : ' blocked moves.');
  get('trace-result').textContent = 'Baseline controller' + describe(row.baseline) + ' Trained policy' + describe(row.trained);
}

function present(report) {
  latestReport = report;
  const { heldOut, training } = report;
  get('summary').textContent = training.episodes.toLocaleString() + ' training episodes. In held-out trials, the fixed baseline docked in ' +
    heldOut.baseline.successes + ' of ' + heldOut.baseline.episodes + ' trials and the trained policy docked in ' +
    heldOut.trained.successes + ' of ' + heldOut.trained.episodes + '.';
  const rows = heldOut.byBody.map(body => {
    const row = document.createElement('tr');
    const label = document.createElement('th');
    label.scope = 'row';
    label.textContent = bodyLabel(body.bodyId) + (body.independentOfTrainingBody ? ' · transfer' : ' · training body');
    row.append(label);
    for (const value of [
      body.baseline.successes + ' / ' + body.baseline.episodes,
      body.trained.successes + ' / ' + body.trained.episodes,
      body.baseline.collisions,
      body.trained.collisions,
    ]) {
      row.insertCell().textContent = value;
    }
    return row;
  });
  get('body-results').replaceChildren(...rows);
  const { trainingBodyId, transferBodyId } = report.receipt.split;
  get('qualification').textContent = 'Trained on ' + bodyLabel(trainingBodyId) +
    '. The same policy was evaluated on the transfer body, ' + bodyLabel(transferBodyId) +
    '. The profiles use different command response and step timing in the same cell-based arena.';
  const cases = heldOut.cases.map((row, index) => new Option(
    bodyLabel(row.bodyId) + ' · Trial ' + (index + 1) +
    (row.condition === 'reduced-response' ? ' · Reduced response' : ' · Normal response'),
    row.id,
  ));
  caseSelect.replaceChildren(...cases);
  replay.hidden = !cases.length || !context;
  if (!replay.hidden) showSelectedCase();
  results.hidden = false;
}

function fail(job, message) {
  if (job !== activeJob) return;
  discardResult();
  status.textContent = message;
}

form.addEventListener('submit', event => {
  event.preventDefault();
  discardResult();
  try {
    const settings = { seed: seed.valueAsNumber, episodes: episodes.valueAsNumber, trainingBodyId: sourceBody.value };
    const worker = new Worker(new URL('./skill-training-worker.mjs', import.meta.url), { type: 'module' });
    const job = { worker, deadline: null };
    activeJob = job;
    job.deadline = setTimeout(() => fail(job, 'Training timed out. Try fewer episodes.'), 120_000);
    worker.onmessage = ({ data }) => {
      if (activeJob !== job) return;
      if (data.type === 'error') {
        fail(job, data.error);
      } else if (data.type === 'progress') {
        const { completed, total, trainingSuccessRate } = data.progress;
        progress.max = total;
        progress.value = completed;
        get('progress-label').textContent = completed.toLocaleString() + ' of ' + total.toLocaleString() +
          ' training episodes · ' + percent(trainingSuccessRate) + ' docked';
        if (completed === total) status.textContent = 'Evaluating held-out starts…';
      } else if (data.type === 'result') {
        stopJob();
        try {
          present(data.report);
          status.textContent = 'Training and held-out evaluation complete.';
        } catch {
          discardResult();
          status.textContent = 'The local workbench could not open this training report. Reload to try again.';
        }
      }
    };
    worker.onerror = () => fail(job, 'The local training worker stopped before it could finish.');
    worker.postMessage({ settings });
    train.disabled = true;
    cancel.hidden = false;
    progress.max = settings.episodes;
    progress.value = 0;
    get('progress-label').textContent = 'Training progress';
    progressPanel.hidden = false;
    status.textContent = 'Training on this device…';
  } catch {
    discardResult();
    status.textContent = 'Could not start the local training worker.';
  }
});

form.addEventListener('input', event => {
  if (event.target === sourceBody) showTransferBody();
  discardResult();
  status.textContent = 'Settings changed. Train and evaluate to use the current settings.';
});

cancel.addEventListener('click', () => {
  discardResult();
  status.textContent = 'Training canceled.';
});

caseSelect.addEventListener('change', showSelectedCase);

play.addEventListener('click', () => {
  const row = selection();
  if (!row) return;
  if (replayFrame !== null) {
    showSelectedCase();
    return;
  }
  const steps = Math.max(row.baseline.steps, row.trained.steps);
  play.textContent = 'Stop replay';
  const started = performance.now();
  function draw(now) {
    const step = Math.min(steps, Math.floor((now - started) / 70));
    drawTrace(row, step);
    if (step < steps) replayFrame = requestAnimationFrame(draw);
    else stopAnimation();
  }
  replayFrame = requestAnimationFrame(draw);
});

get('download').addEventListener('click', () => {
  if (!latestReport) return;
  const bytes = JSON.stringify(latestReport, null, 2) + '\n';
  const url = URL.createObjectURL(new Blob([bytes], { type: 'application/json' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = 'robot-skill-simulation-report.json';
  link.hidden = true;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1_000);
});

window.addEventListener('pagehide', () => {
  discardResult();
  status.textContent = 'Choose settings and start a simulation run.';
});

seed.value = SKILL_TRAINING_DEFAULTS.seed;
episodes.value = SKILL_TRAINING_DEFAULTS.episodes;
if (Number.isInteger(SKILL_TRAINING_LIMITS.minEpisodes)) episodes.min = SKILL_TRAINING_LIMITS.minEpisodes;
if (Number.isInteger(SKILL_TRAINING_LIMITS.maxEpisodes)) episodes.max = SKILL_TRAINING_LIMITS.maxEpisodes;
sourceBody.replaceChildren(...SKILL_BODIES.map(body => new Option(body.label, body.id)));
sourceBody.value = SKILL_TRAINING_DEFAULTS.trainingBodyId;
showTransferBody();
train.disabled = false;
status.textContent = 'Choose settings and start a simulation run.';
