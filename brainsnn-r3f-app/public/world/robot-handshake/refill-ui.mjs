import { evaluateRefill, validateRefillRun, REFILL_FRESHNESS_MS } from './refill-policy.mjs';
import { createRefillRequest, applyRefillReply, validateCaptured, REFILL_CAPTURE_WINDOW_MS, REFILL_REQUEST_LIFETIME_MS } from './refill-handoff.mjs';
import {
  refillScenarios, makeRefillRun, makeRefillReplay, benchmarkRefill,
  scoreRecordedRefill, summarizeRefillRows
} from './refill-trials.mjs';

const byId = id => document.getElementById(id);
const senses = ['sight', 'hearing', 'touch', 'smell', 'taste'];
const names = {
  sight: 'Sight', hearing: 'Hearing', touch: 'Touch', smell: 'Smell', taste: 'Taste',
  identity: 'Bay identity', seating: 'Dock contact', fill: 'Refill sample', air: 'Air change',
  ready: 'Ready', retry: 'Retry docking', hold: 'Hold', request: 'Request evidence'
};
const senseJobs = ['Visual tag', 'Notch strip', 'Dock seating', 'Air change', 'Fill sample'];
const metrics = {
  wrongBayConfirmations: 'Wrong bay confirmed', missedDockings: 'Missed dockings',
  operatorChecks: 'Review requests', incorrectReady: 'Incorrect refill approvals',
  correctReady: 'Correct refill approvals'
};
const maxFileBytes = 256 * 1024;
let run;
let lastBenchmark;
let replay = [];
let replayIndex = -1;
let replayTimer;
let importEpoch = 0;
let recordedRevealed = false;
let currentRecordId;
const ledger = [];
const viewedCaptures = new Set();
let peerEpoch = 0;
const pendingRequests = new Map();

function node(tag, text, className) {
  const el = document.createElement(tag);
  if (text !== undefined) el.textContent = text;
  if (className) el.className = className;
  return el;
}

function addCells(row, values, firstHeader = false) {
  for (const [index, value] of values.entries()) {
    const cell = node(firstHeader && index === 0 ? 'th' : 'td', value);
    if (cell.tagName === 'TH') cell.scope = 'row';
    row.append(cell);
  }
}

function stamp(time) {
  const date = new Date(time);
  return Number.isFinite(time) && Number.isFinite(date.valueOf()) ? date.toISOString() : 'Unknown';
}

function ageText(eventTime) {
  const age = (run.atMs - eventTime) / 1000;
  return age < 0 ? Math.abs(age).toFixed(1) + ' s after decision' : age.toFixed(1) + ' s before decision';
}

function reading(observation) {
  const v = observation.value;
  switch (observation.sense) {
    case 'sight':
    case 'hearing': return v.tag || 'Unreadable tag';
    case 'touch': return typeof v.seated === 'boolean' ? (v.seated ? 'Fully seated' : 'Incomplete contact') : 'Unknown contact';
    case 'smell': return Number.isFinite(v.index) && Number.isFinite(v.baseline) ? 'VOC ' + v.index + ' · baseline ' + v.baseline : 'Incomplete VOC reading';
    case 'taste': return Number.isFinite(v.conductivityUsCm) && Number.isFinite(v.tempC) ? v.conductivityUsCm + ' µS/cm · ' + v.tempC + ' °C' : 'Incomplete fluid reading';
  }
}

function renderEvidence() {
  const groups = senses.map((sense, index) => {
    const rows = run.observations.filter(item => item.sense === sense).sort((a, b) => b.atMs - a.atMs);
    const latest = rows.find(item => item.bay === run.targetBay);
    const details = node('details', undefined, 'sense-row');
    const summary = node('summary');
    const title = node('span');
    title.append(node('strong', names[sense]), node('small', senseJobs[index]));
    const readout = node('span', undefined, 'readout');
    readout.append(node('b', latest ? reading(latest) : 'No target-bay reading'));
    if (latest) {
      const expired = run.atMs - latest.atMs > REFILL_FRESHNESS_MS[sense];
      readout.append(node('small', latest.source + ' · ' + ageText(latest.atMs) + (expired ? ' · expired' : '')));
    }
    summary.append(title, readout);
    details.append(summary);
    if (!rows.length) details.append(node('p', 'No observations in this capture.', 'sense-record'));
    for (const item of rows) {
      const detail = node('div', undefined, 'sense-record');
      detail.append(node('b', reading(item) + ' · ' + item.bay), node('small', item.source + ' · ' + stamp(item.atMs) + ' · ' + item.id));
      const provenance = [item.instrument, item.calibration].filter(value => typeof value === 'string' && value);
      if (provenance.length) detail.append(node('small', provenance.join(' · ')));
      const receipt = Array.isArray(run.peerHandoffs) && run.peerHandoffs.find(row => row?.observationId === item.id);
      if (receipt) detail.append(node('small', 'Peer reading · requested ' + stamp(receipt.requestedAtMs) + ' · received ' + stamp(receipt.receivedAtMs)));
      details.append(detail);
    }
    return details;
  });
  byId('sense-list').replaceChildren(...groups);
  byId('observation-count').textContent = run.observations.length + (run.observations.length === 1 ? ' observation' : ' observations');
  const refs = run.references;
  const refBox = byId('reference-text');
  refBox.replaceChildren(node('p', 'All ages are evaluated at the recorded decision time.'));
  const list = node('ul');
  list.append(node('li', 'Fill reference: ' + refs.fillMin + '–' + refs.fillMax + ' µS/cm at ' + refs.referenceTempC + ' ± ' + refs.tempToleranceC + ' °C.'),
    node('li', 'Air recheck threshold: VOC index change of ' + refs.vocMaxDelta + ' points.'));
  list.append(node('li', 'Maximum ages: ' + senses.map(sense => names[sense] + ' ' + REFILL_FRESHNESS_MS[sense] / 1000 + ' s').join(', ') + '.'));
  refBox.append(list);
}

function isPosition(value) {
  return Array.isArray(value) && value.length === 3 && value.every(Number.isFinite);
}

function renderSurvey() {
  const plot = byId('survey-map');
  plot.hidden = true;
  const poseText = byId('map-pose');
  poseText.hidden = true;
  poseText.textContent = '';
  const pose = run.mapPose;
  if (run.origin !== 'recorded' || !pose || pose.source !== 'scrubber' ||
      typeof pose.frame !== 'string' || !pose.frame || typeof pose.survey !== 'string' || !pose.survey || !isPosition(pose.positionM)) return;
  const sight = run.observations.find(row => row.id === pose.observationId && row.sense === 'sight' &&
    row.source === pose.source && row.atMs === pose.atMs && row.value.tag === pose.bay &&
    row.calibration === pose.calibration);
  if (!sight || !sight.mapPose || sight.mapPose.frame !== pose.frame || sight.mapPose.survey !== pose.survey ||
      !isPosition(sight.mapPose.positionM) || sight.mapPose.positionM.some((n, i) => n !== pose.positionM[i])) return;
  const survey = run.mapSurvey;
  if (survey && (survey.frame !== pose.frame || survey.survey !== pose.survey)) return;
  poseText.hidden = false;
  poseText.textContent = 'Scrubber camera in ' + pose.frame + ' · ' + pose.positionM.map(n => n.toFixed(3)).join(', ') + ' m at ' + stamp(pose.atMs);
  if (!survey || !Array.isArray(survey.bays) || !survey.bays.length || survey.bays.length > 256 ||
      !survey.bays.some(row => row?.bay === pose.bay) ||
      !survey.bays.every(row => typeof row?.bay === 'string' && row.bay && isPosition(row.positionM))) return;
  const axes = survey.planAxes;
  if (!Array.isArray(axes) || axes.length !== 2 || axes[0] === axes[1] || !axes.every(a => ['x','y','z'].includes(a))) return;
  const indices = axes.map(axis => 'xyz'.indexOf(axis));
  const points = [...survey.bays.map(row => ({name:row.bay, position:row.positionM})), {name:'Scrubber camera', position:pose.positionM}];
  const x = points.map(p => p.position[indices[0]]), y = points.map(p => p.position[indices[1]]);
  const minX = Math.min(...x), maxX = Math.max(...x), minY = Math.min(...y), maxY = Math.max(...y);
  const midX = (minX + maxX) / 2, midY = (minY + maxY) / 2;
  const ctx = byId('survey-plot').getContext('2d');
  const scale = Math.min(440 / Math.max(.1, maxX - minX), 202 / Math.max(.1, maxY - minY));
  if (!ctx || !Number.isFinite(midX) || !Number.isFinite(midY) || !Number.isFinite(scale) || scale <= 0) return;
  ctx.clearRect(0, 0, 600, 344);
  const px = n => 308 + (n - midX) * scale, py = n => 152 - (n - midY) * scale;
  ctx.strokeStyle = '#afc2b7'; ctx.fillStyle = '#365654'; ctx.lineWidth = 1;
  ctx.font = '14px sans-serif'; ctx.textAlign = 'center';
  for (const gx of [82, 195, 308, 421, 534]) {
    ctx.beginPath(); ctx.moveTo(gx, 24); ctx.lineTo(gx, 278); ctx.stroke();
    ctx.fillText((midX + (gx - 308) / scale).toFixed(2), gx, 296);
  }
  ctx.textAlign = 'right';
  for (const gy of [38, 95, 152, 209, 266]) {
    ctx.beginPath(); ctx.moveTo(68, gy); ctx.lineTo(550, gy); ctx.stroke();
    ctx.fillText((midY + (152 - gy) / scale).toFixed(2), 61, gy + 4);
  }
  ctx.textAlign = 'left'; ctx.fillStyle = '#183d37'; ctx.fillText(axes[1] + ' (m)', 12, 18);
  ctx.fillText(axes[0] + ' (m)', 550, 296);
  points.forEach((point, i) => {
    const cx = px(x[i]), cy = py(y[i]), camera = i === points.length - 1;
    if (camera) {
      ctx.beginPath(); ctx.arc(cx, cy, 7, 0, 2 * Math.PI); ctx.lineWidth = 3; ctx.strokeStyle = '#a44728'; ctx.stroke();
    } else {
      ctx.fillStyle = '#146758'; ctx.fillRect(cx - 4, cy - 4, 8, 8);
      if (points.length <= 7) ctx.fillText(point.name.slice(0,20), Math.min(465,cx + 8), cy - 9);
    }
  });
  ctx.fillStyle = '#146758'; ctx.fillRect(80, 318, 8, 8); ctx.fillText('Surveyed dock marker', 97, 326);
  ctx.strokeStyle = '#a44728'; ctx.beginPath(); ctx.arc(328, 322, 6, 0, 2 * Math.PI); ctx.stroke();
  ctx.fillStyle = '#183d37'; ctx.fillText('Scrubber camera', 345, 326);
  const list = node('ul');
  points.forEach(point => list.append(node('li', point.name + ' · ' + point.position.map(n => n.toFixed(3)).join(', ') + ' m')));
  byId('survey-readings').replaceChildren(node('p', survey.frame + ' · survey ' + survey.survey + ' · XYZ coordinates'), list);
  plot.hidden = false;
}

function fieldCaptureId(capture) {
  const handoffs = Array.isArray(capture.peerHandoffs) ? capture.peerHandoffs : [];
  const peerReadings = new Set(handoffs.map(receipt => receipt?.observationId));
  const firstCutoff = handoffs[0]?.captureAtMs ?? capture.atMs;
  const originalIds = capture.observations.filter(row => !peerReadings.has(row.id)).map(row => row.id).sort();
  return JSON.stringify([capture.site,capture.targetBay,firstCutoff,originalIds]);
}

function showPending() {
  const box = byId('peer-pending');
  box.replaceChildren();
  box.hidden = pendingRequests.size === 0;
  if (box.hidden) return;
  box.append(node('strong', 'Exported requests for this capture'));
  const list = node('ul');
  for (const request of pendingRequests.values()) {
    list.append(node('li', request.source + ' · ' + names[request.sense] + ' · expires ' + stamp(request.expiresAtMs)));
  }
  box.append(list);
}

function renderPeerExchange(concealed = false) {
  const section = byId('peer-exchange');
  section.hidden = concealed || run.origin !== 'recorded';
  if (section.hidden) return;
  const options = byId('peer-options');
  options.replaceChildren();
  showPending();
  const now = Date.now();
  const availability = byId('peer-window');
  if (now < run.atMs) {
    availability.textContent = 'The capture time is ahead of this browser. Check both clocks before requesting a reading.';
    return;
  }
  const cutoff = run.peerHandoffs?.[0]?.captureAtMs ?? run.atMs;
  if (now - cutoff > REFILL_CAPTURE_WINDOW_MS) {
    availability.textContent = 'This historical capture is outside the two-minute request window. Open a current capture to request another reading.';
    return;
  }
  const needs = evaluateRefill({...run, atMs:now}).requests;
  availability.textContent = needs.length ? 'Available at ' + stamp(now) + '. Export a request and deliver its JSON to the named peer. Each request expires after ' + REFILL_REQUEST_LIFETIME_MS / 1000 + ' seconds.' :
    'No follow-up is needed at ' + stamp(now) + '.';
  for (const need of needs) {
    const row = node('li'), button = node('button','Export ' + need.source + ' ' + need.sense + ' request');
    button.type = 'button';
    button.dataset.source = need.source;
    button.dataset.sense = need.sense;
    button.addEventListener('click', () => issuePeerRequest(need));
    row.append(node('span',need.reason),button);
    options.append(row);
  }
}

async function issuePeerRequest(need) {
  const epoch = ++peerEpoch, capture = run;
  const clock = Date.now();
  const status = byId('peer-status');
  try {
    const index = evaluateRefill({...capture, atMs:clock}).requests.findIndex(item =>
      item.sense === need.sense && item.source === need.source);
    if (index < 0) throw Error('The required follow-up has changed. Choose a current request.');
    const request = await createRefillRequest(capture,index,clock,crypto.randomUUID());
    if (epoch !== peerEpoch || capture !== run) return;
    for (const [id,old] of pendingRequests) if (old.expiresAtMs < clock) pendingRequests.delete(id);
    pendingRequests.set(request.id,request);
    download('brainsnn-refill-request-' + request.source + '-' + request.sense + '.json',request);
    status.textContent = 'Exported request ' + request.id + '. Open its reply when the peer returns a measured observation.';
  } catch (error) {
    if (epoch !== peerEpoch || capture !== run) return;
    status.textContent = error.message;
  }
  renderPeerExchange();
}

async function openPeerFiles(event) {
  const files = Array.from(event.target.files ?? []);
  event.target.value = '';
  if (!files.length) return;
  const epoch = ++peerEpoch, capture = run;
  const status = byId('peer-status');
  try {
    if (files.length > 2) throw Error('Choose one reply, or one matching request and reply.');
    if (files.some(file => file.size > maxFileBytes)) throw Error('Each exchange file must be 256 KiB or less.');
    const entries = await Promise.all(files.map(async file => JSON.parse(await file.text())));
    if (epoch !== peerEpoch || capture !== run) return;
    const reply = entries.find(entry => entry?.schema === 'brainsnn-refill-reply/v1');
    const saved = entries.find(entry => entry?.schema === 'brainsnn-refill-request/v1');
    if (!reply || (entries.length === 2 && !saved)) throw Error('Choose one reply, or choose its request and reply together.');
    const request = saved ?? pendingRequests.get(reply.requestId);
    if (!request) throw Error('Open the saved request and its reply together on the original evidence.');
    const updated = await applyRefillReply(capture,request,reply,Date.now());
    if (epoch !== peerEpoch || capture !== run) return;
    pendingRequests.clear();
    recordedRevealed = true;
    viewedCaptures.add(currentRecordId);
    renderRun(updated);
    status.textContent = 'Added ' + reply.observation.id + ' from ' + request.source + '. The review now uses receipt time. Export the updated evidence to keep the new reading.';
  } catch (error) {
    if (epoch !== peerEpoch || capture !== run) return;
    status.textContent = error instanceof SyntaxError ? 'Could not read exchange JSON. The original evidence remains open.' : error.message;
  }
}

function renderRun(nextRun, concealed = false) {
  run = nextRun;
  const result = evaluateRefill(run);
  byId('blind-review').hidden = !concealed;
  byId('review-grid').hidden = concealed;
  byId('target-bay').textContent = run.targetBay;
  byId('origin').textContent = run.origin === 'recorded' ? 'Recorded evidence' : 'Simulation';
  byId('decision-state').textContent = names[result.status] || result.status;
  byId('decision-state').dataset.status = result.status;
  byId('decision-next').textContent = result.next;
  byId('checks').replaceChildren(...result.checks.map(check => {
    const row = node('div');
    row.append(node('dt', (names[check.key] || check.key) + ' · ' + check.status), node('dd', check.detail));
    return row;
  }));
  byId('request-box').hidden = result.requests.length === 0;
  byId('requests').replaceChildren(...result.requests.map(request =>
    node('li', request.source + ' · ' + (names[request.sense] || request.sense) + ' — ' + request.reason)));
  byId('run-time').textContent = stamp(run.atMs);
  byId('run-time').dateTime = stamp(run.atMs);
  renderSurvey();
  renderEvidence();
  renderPeerExchange(concealed);
  byId('score-recorded').disabled = run.origin !== 'recorded' || !currentRecordId || ledger.some(row => row.captureId === currentRecordId);
}

function stopReplay(message = '', clear = false) {
  clearTimeout(replayTimer);
  replayTimer = undefined;
  byId('play-replay').textContent = 'Play 10-second replay';
  if (message) byId('replay-status').textContent = message;
  if (clear) {
    replay = [];
    replayIndex = -1;
    byId('run-history').replaceChildren();
    byId('replay-box').hidden = true;
  }
}

function newSelection() {
  ++importEpoch;
  ++peerEpoch;
  pendingRequests.clear();
  byId('peer-status').textContent = '';
  stopReplay('', true);
  byId('file-status').textContent = '';
  byId('field-status').textContent = '';
  byId('field-note').value = '';
  byId('field-form').reset();
  currentRecordId = undefined;
  recordedRevealed = false;
}

function showFrame(index) {
  const frame = replay[index];
  replayIndex = index;
  renderRun(frame.run);
  byId('run-history').replaceChildren(...replay.map((step, i) => {
    const li = node('li'), button = node('button', step.offsetMs / 1000 + ' s · ' + step.label);
    button.type = 'button';
    if (i === index) li.setAttribute('aria-current', 'step');
    button.addEventListener('click', () => {
      stopReplay('Paused at ' + step.offsetMs / 1000 + ' s');
      showFrame(i);
    });
    li.append(button);
    return li;
  }));
}

function playReplay() {
  if (replayTimer !== undefined) {
    stopReplay('Stopped at ' + replay[replayIndex].offsetMs / 1000 + ' s');
    return;
  }
  newSelection();
  byId('scenario').value = '';
  replay = makeRefillReplay(1);
  byId('replay-box').hidden = false;
  byId('play-replay').textContent = 'Stop replay';
  const started = performance.now();
  function step(index) {
    showFrame(index);
    const last = index === replay.length - 1;
    byId('replay-status').textContent = (last ? 'Complete · ' : '') + replay[index].offsetMs / 1000 + ' s / 10 s';
    if (last) { stopReplay(); return; }
    replayTimer = setTimeout(() => step(index + 1), Math.max(0, replay[index + 1].offsetMs - (performance.now() - started)));
  }
  step(0);
}

function download(filename, content) {
  const options = {type: 'application/json'};
  let blob = new Blob([JSON.stringify(content, null, 2) + '\n'], options);
  if (content.schema === 'brainsnn-refill-run/v1' && blob.size > maxFileBytes) {
    blob = new Blob([JSON.stringify(content)], options);
    if (blob.size > maxFileBytes) {
      byId('file-status').textContent = 'The annotated evidence exceeds 256 KiB. Shorten the note to export this capture.';
      return;
    }
  }
  const url = URL.createObjectURL(blob);
  const anchor = node('a');
  anchor.href = url;
  anchor.download = filename;
  document.body.append(anchor);
  anchor.click();
  anchor.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}

async function openFile(event) {
  const file = event.target.files?.[0];
  if (!file) return;
  const epoch = ++importEpoch;
  ++peerEpoch;
  event.target.value = '';
  try {
    if (file.size > maxFileBytes) throw Error('Choose a JSON file of 256 KiB or less.');
    const candidate = validateRefillRun(JSON.parse(await file.text()));
    if (candidate.origin === 'recorded' && candidate.peerHandoffs !== undefined) validateCaptured(candidate);
    if (epoch !== importEpoch) return;
    newSelection();
    byId('scenario').value = '';
    // Reimporting the same observations with a new annotation still refers to one capture.
    currentRecordId = fieldCaptureId(candidate);
    recordedRevealed = viewedCaptures.has(currentRecordId);
    renderRun(candidate, candidate.origin === 'recorded' && !recordedRevealed);
    byId('field-note').value = typeof candidate.annotation === 'string' ? candidate.annotation.slice(0,1000) : '';
    byId('file-status').textContent = 'Opened ' + file.name + ' · ' + (candidate.origin === 'recorded' ? 'recorded file' : 'simulated file');
  } catch (error) {
    if (epoch === importEpoch) byId('file-status').textContent = error instanceof SyntaxError ? 'Could not read JSON. The previous encounter is still open.' : error.message;
  }
}

function drawBenchmark() {
  const field = byId('bench-seed');
  if (!field.reportValidity()) return;
  const seed = Number(field.value);
  if (!Number.isInteger(seed) || seed < 1 || seed > 2147483647) return;
  const result = benchmarkRefill(seed, 30);
  lastBenchmark = {schema:'brainsnn-refill-paired-trials/v1',origin:'simulated',seed,...result};
  byId('bench-summary').replaceChildren(...Object.entries(metrics).map(([key,label]) => {
    const row = node('tr');
    addCells(row,[label,result.summary.camera[key],result.summary.multisense[key]],true);
    return row;
  }));
  byId('bench-rows').replaceChildren(...result.rows.map(trial => {
    const row = node('tr'), truth = trial.reference;
    const target = truth.actualBay + ' · ' + (truth.seated ? 'seated' : 'unseated') + ' · fill ' + (truth.fillInRange ? 'in range' : 'out of range');
    addCells(row,[trial.trial,trial.label,target,trial.camera.status,trial.multisense.status],true);
    return row;
  }));
  byId('benchmark-results').hidden = false;
  byId('bench-status').textContent = result.count + ' paired simulations · seed ' + seed + '. Review requests are model outputs. Operator visits require field observations.';
}

function recordOutcome(event) {
  event.preventDefault();
  if (run.origin !== 'recorded' || !currentRecordId || ledger.some(row => row.captureId === currentRecordId)) return;
  const reference = {actualBay:byId('actual-bay').value.trim(),seated:byId('actual-seat').value === 'yes',fillInRange:byId('actual-fill').value === 'yes'};
  if (!reference.actualBay) { byId('field-status').textContent = 'Enter the actual bay ID.'; return; }
  try {
    const cameraVisits = byId('camera-visits'), multisenseVisits = byId('multisense-visits');
    if (cameraVisits.value !== '' || multisenseVisits.value !== '') {
      if (cameraVisits.value === '' || multisenseVisits.value === '') throw Error('Enter both observed visit counts, or leave both blank.');
      reference.operatorTrips = {camera: cameraVisits.valueAsNumber, multisense: multisenseVisits.valueAsNumber};
    }
    const scored = scoreRecordedRefill(run,reference,ledger.length + 1);
    ledger.push({...scored,captureId:currentRecordId,decisionRevealedBeforeScoring:recordedRevealed,annotation:byId('field-note').value,run});
    viewedCaptures.add(currentRecordId);
    renderRun(run);
    byId('field-ledger').append(node('li', 'Trial ' + scored.trial + ' · ' + reference.actualBay + ' · camera ' + scored.camera.status + ' · shared senses ' + scored.multisense.status));
    byId('field-status').textContent = 'Scored ' + (recordedRevealed ? 'after viewing the decision.' : 'with a blinded reference.') + ' Export this session’s field ledger to keep it.';
    byId('export-ledger').disabled = false;
  } catch (error) { byId('field-status').textContent = error.message; }
}

for (const item of refillScenarios) byId('scenario').append(new Option(item.label,item.id));
byId('scenario').addEventListener('change', () => {
  newSelection();
  renderRun(makeRefillRun(byId('scenario').value, 1));
});
byId('play-replay').addEventListener('click', playReplay);
byId('run-file').addEventListener('change', openFile);
byId('export-run').addEventListener('click', () => {
  const evidence = {...run};
  const annotation = byId('field-note').value.trim();
  if (annotation) evidence.annotation = annotation;
  else delete evidence.annotation;
  download('brainsnn-refill-evidence.json',evidence);
});
byId('peer-refresh').addEventListener('click', () => renderPeerExchange());
byId('peer-files').addEventListener('change', openPeerFiles);
byId('run-benchmark').addEventListener('click', drawBenchmark);
byId('export-simulated-ledger').addEventListener('click', () => { if (lastBenchmark) download('brainsnn-refill-paired-trials.json',lastBenchmark); });
byId('ground-truth-link').addEventListener('click', () => { byId('field-trials').open = true; byId('actual-bay').focus(); });
byId('reveal-record').addEventListener('click', () => { recordedRevealed = true; viewedCaptures.add(currentRecordId); renderRun(run); });
byId('field-form').addEventListener('submit', recordOutcome);
byId('export-ledger').addEventListener('click', () => download('brainsnn-refill-field-ledger.json',{schema:'brainsnn-refill-ledger/v1',origin:'recorded',rows:ledger,summary:summarizeRefillRows(ledger)}));
renderRun(makeRefillRun(byId('scenario').value,1));
