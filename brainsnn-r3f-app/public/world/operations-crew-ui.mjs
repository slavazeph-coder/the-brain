import { sampleOperationsCrewRequest, operationsCrewCapabilities, validateOperationsCrewRequest } from './operations-crew.mjs';
import { spatialEngineHash } from './spatial-engine.mjs';

const $ = id => document.getElementById(id);
const MAX_REQUEST_BYTES = 1024 * 1024, MAX_RECEIPT_BYTES = 4 * 1024 * 1024, MAX_WORKER_MS = 8000;
const departments = ['planning', 'procurement', 'production', 'quality', 'maintenance', 'logistics'];
const title = value => String(value).replace(/([a-z])([A-Z])/g, '$1 $2').replace(/[_-]/g, ' ').replace(/^./, first => first.toUpperCase());
const number = (value, places = 1) => typeof value === 'number' && Number.isFinite(value)
  ? new Intl.NumberFormat('en', { maximumFractionDigits: places }).format(value) : '—';
const money = (value, currency) => `${currency} ${number(value, 0)}`;
const node = (tag, text, className) => {
  const element = document.createElement(tag);
  if (text !== undefined) element.textContent = String(text);
  if (className) element.className = className;
  return element;
};
let worker = null, workerTimer = null, generation = 0, receipt = null, busy = false;
const objectUrls = new Set();

function notice(message, state = 'idle') {
  $('crew-status').textContent = message;
  $('crew-status').dataset.state = state;
}
function setBusy(value) {
  busy = value;
  for (const id of ['crew-run', 'crew-example', 'crew-file', 'crew-request', 'crew-bind', 'crew-save-request']) $(id).disabled = value;
  $('crew-cancel').hidden = !value;
  document.querySelector('.crew-output').setAttribute('aria-busy', String(value));
}
function stopWorker() {
  clearTimeout(workerTimer); workerTimer = null;
  worker?.terminate(); worker = null;
  setBusy(false);
}
function clearResult() {
  receipt = null;
  $('crew-result').hidden = true; $('crew-empty').hidden = false;
  $('crew-receipt').disabled = true;
  for (const id of ['crew-kpis', 'crew-departments', 'crew-artifacts', 'crew-hashes']) $(id).replaceChildren();
  $('crew-ranking').querySelector('tbody').replaceChildren();
}
function invalidate() {
  generation++;
  stopWorker(); clearResult();
}
function parseJson(text, maximum = MAX_REQUEST_BYTES) {
  if (new TextEncoder().encode(text).length > maximum)
    throw Error(maximum === MAX_REQUEST_BYTES ? 'Requests are limited to 1 MiB.' : 'Open JSON up to 4 MiB.');
  try { return JSON.parse(text); } catch { throw Error('The file or request must be valid JSON.'); }
}
function readRequest() { return validateOperationsCrewRequest(parseJson($('crew-request').value)); }
function summary(request) {
  const input = request.input;
  $('crew-input-summary').textContent = `${input.baseline.name} · ${input.candidates.length} alternatives · ${input.seeds.length} frozen workload${input.seeds.length === 1 ? '' : 's'} · ${input.baseline.demand.jobs} jobs each. Target: ${number(input.target.minimumThroughputPerHour)} completed jobs/hour.`;
}
function loadRequest(value, message = 'Input loaded. Run the 30 checks to compare its alternatives.') {
  const request = validateOperationsCrewRequest(value);
  invalidate();
  $('crew-request').value = JSON.stringify(request, null, 2);
  summary(request); notice(message);
}
function download(name, content, mediaType = 'application/json') {
  const url = URL.createObjectURL(new Blob([content], { type: mediaType }));
  objectUrls.add(url);
  const link = node('a'); link.href = url; link.download = name; document.body.append(link); link.click(); link.remove();
  setTimeout(() => { URL.revokeObjectURL(url); objectUrls.delete(url); }, 1000);
}
function artifactButton(artifact, label = artifact.name) {
  const button = node('button'); button.type = 'button'; button.dataset.artifact = artifact.name;
  button.append(node('span', label), node('small', `${number(artifact.bytes / 1024)} KiB ↓`));
  button.addEventListener('click', () => { if (receipt) download(artifact.name, artifact.content, artifact.mediaType); });
  return button;
}
function metricValue(value) {
  if (value === null) return 'Unavailable';
  if (typeof value === 'number') return number(value, 4);
  if (typeof value === 'boolean') return value ? 'Yes' : 'No';
  if (typeof value === 'string') return value;
  if (Array.isArray(value)) return value.map(metricValue).join(' · ');
  return Object.entries(value).map(([key, item]) => `${title(key)}: ${metricValue(item)}`).join('; ');
}
function taskRow(task) {
  const li = node('li', undefined, 'crew-task'); li.dataset.task = task.id;
  const heading = node('div', undefined, 'crew-task-heading'), badge = node('span', task.status, 'crew-badge'); badge.dataset.state = task.status;
  heading.append(node('h3', task.title), badge);
  li.append(heading, node('p', task.finding));
  const detail = node('details'), metrics = node('dl', undefined, 'crew-task-metrics');
  detail.append(node('summary', 'Metrics and evidence'));
  for (const [key, value] of Object.entries(task.metrics || {})) {
    const row = node('div'); row.append(node('dt', title(key)), node('dd', metricValue(value))); metrics.append(row);
  }
  if (metrics.children.length) detail.append(metrics);
  const refs = node('ul', undefined, 'crew-evidence');
  for (const reference of task.evidenceRefs) refs.append(node('li', reference));
  if (refs.children.length) detail.append(refs);
  li.append(detail);
  return li;
}
function renderDepartments(result) {
  const counts = result.tasks.reduce((all, task) => { all[task.status] = (all[task.status] || 0) + 1; return all; }, {});
  $('crew-checks-count').textContent = `${result.tasks.length} checks · ${counts.computed || 0} computed · ${counts.blocked || 0} blocked · ${counts.unavailable || 0} unavailable`;
  $('crew-departments').replaceChildren(...departments.map(department => {
    const tasks = result.tasks.filter(task => task.department === department);
    const details = node('details', undefined, 'crew-department'); details.dataset.department = department;
    const heading = node('summary'), computed = tasks.filter(task => task.status === 'computed').length;
    heading.append(node('strong', title(department)), node('small', `${tasks.length} checks · ${computed} computed · ${tasks.length - computed} blocked or unavailable`));
    const list = node('ol', undefined, 'crew-task-list'); list.append(...tasks.map(taskRow));
    details.append(heading, list); return details;
  }));
}
function renderRanking(result) {
  const head = node('tr');
  for (const label of ['Alternative', 'Min. jobs/h', 'Mean jobs/h', 'Capital', 'Unfinished', 'Eligible']) head.append(node('th', label));
  $('crew-ranking').querySelector('thead').replaceChildren(head);
  $('crew-ranking').querySelector('tbody').replaceChildren(...result.ranking.map((candidate, index) => {
    const row = node('tr'); row.dataset.candidate = candidate.candidateId; row.dataset.selected = String(candidate.selected);
    const identity = node('td'); identity.append(node('span', `${index + 1}. ${candidate.name}`, 'crew-rank-name'));
    const reasons = candidate.selected ? ['Selected'] : [!candidate.meetsTarget && 'Below throughput target', ...candidate.policyBlockers].filter(Boolean);
    if (reasons.length) identity.append(node('span', reasons.join(' · '), 'crew-rank-note'));
    row.append(identity, node('td', number(candidate.minimumThroughputPerHour)), node('td', number(candidate.meanThroughputPerHour)),
      node('td', money(candidate.capitalCost, candidate.currency)), node('td', number(candidate.maximumUnfinished, 0)), node('td', candidate.eligible ? 'Yes' : 'No'));
    return row;
  }));
  $('crew-ranking-note').textContent = 'Minimum and mean across the same frozen workloads. Eligibility includes the entered policy limits.';
}
function renderArtifacts(result) {
  const selected = result.ranking.find(row => row.selected);
  const selectedStudy = selected && result.artifacts.find(artifact => {
    if (!artifact.name.endsWith('.study.json')) return false;
    try { return JSON.parse(artifact.content).reportSha256 === selected.reportSha256; } catch { return false; }
  });
  const children = [];
  if (selectedStudy) children.push(artifactButton(selectedStudy, `Download selected study · ${selected.name}`));
  const others = result.artifacts.filter(artifact => artifact !== selectedStudy);
  const more = node('details', undefined, 'crew-artifact-more');
  more.append(node('summary', `${selectedStudy ? 'Other' : 'All'} ${others.length} exported files and their byte sizes`));
  const list = node('div', undefined, 'crew-artifact-list'); list.append(...others.map(artifact => artifactButton(artifact))); more.append(list); children.push(more);
  $('crew-artifacts').replaceChildren(...children);
  $('crew-receipt').disabled = false;
  const hashes = [['Input SHA-256', result.inputSha256], ['Request SHA-256', result.requestSha256], ['Result SHA-256', result.resultSha256], ['Receipt ID', result.receiptId]];
  $('crew-hashes').replaceChildren(...hashes.flatMap(([label, value]) => value ? [node('dt', label), node('dd', value)] : []));
}
function render(result, reopened) {
  receipt = result;
  $('crew-empty').hidden = true; $('crew-result').hidden = false;
  const selected = result.ranking.find(row => row.selected);
  const labels = { selected: selected ? `Selected: ${selected.name}` : 'Plan selected', hold: 'Recommendation held for review', no_feasible_option: 'No alternative meets the limits' };
  $('crew-decision-title').textContent = labels[result.status] || title(result.status);
  $('crew-decision-reason').textContent = result.decision.reason;
  document.querySelector('.crew-decision').dataset.state = result.status === 'selected' ? 'selected' : 'blocked';
  const metrics = selected
    ? [['Minimum throughput', `${number(selected.minimumThroughputPerHour)} jobs/h`], ['Entered capital', money(selected.capitalCost, selected.currency)], ['Unfinished, maximum', number(selected.maximumUnfinished, 0)]]
    : [['Alternatives', result.ranking.length], ['Eligible', result.ranking.filter(row => row.eligible).length], ['Checks', result.tasks.length]];
  $('crew-kpis').replaceChildren(...metrics.map(([label, value]) => { const item = node('div'); item.append(node('dt', label), node('dd', value)); return item; }));
  $('crew-qualification').textContent = `Decision owner: ${result.decision.owner.name}. Computed from authored or operator-declared assumptions. These checks do not establish physical accuracy, supplier quotes or live maintenance condition. No purchase, schedule or robot command was sent.`;
  renderRanking(result); renderDepartments(result); renderArtifacts(result);
  notice(reopened ? 'Receipt verified. Hashes and source binding match; the simulation was not rerun.' : `30 checks completed locally. ${labels[result.status] || title(result.status)}.`, 'success');
}
function startWorker(type, text) {
  invalidate();
  const ticket = generation;
  setBusy(true);
  notice(type === 'run' ? 'Simulating shared workloads and computing 30 specialist checks…' : 'Checking receipt hashes and source binding…', 'busy');
  try {
    worker = new Worker(new URL('./operations-crew-browser-worker.mjs', import.meta.url), { type: 'module' });
    workerTimer = setTimeout(() => {
      if (ticket !== generation) return;
      invalidate(); notice('The local eight-second limit was reached. Reduce the number of jobs, alternatives or seeds and retry.', 'error');
    }, MAX_WORKER_MS);
    worker.onerror = event => {
      event.preventDefault();
      if (ticket !== generation) return;
      invalidate(); notice('The local worker could not finish. Reload the page and try again.', 'error');
    };
    worker.onmessage = ({ data }) => {
      if (ticket !== generation || data.id !== ticket) return;
      stopWorker();
      if (!data.ok) { clearResult(); notice(data.error, 'error'); return; }
      try {
        const request = validateOperationsCrewRequest(data.receipt.request);
        $('crew-request').value = JSON.stringify(request, null, 2); summary(request);
        render(data.receipt, type === 'verify');
      } catch (error) { clearResult(); notice(error.message, 'error'); }
    };
    worker.postMessage({ id: ticket, type, text });
  } catch (error) { invalidate(); notice(error.message, 'error'); }
}

$('crew-example').addEventListener('click', () => loadRequest(sampleOperationsCrewRequest(), 'Authored warehouse loaded. Run its 30 checks.'));
$('crew-request').addEventListener('input', () => {
  invalidate(); $('crew-input-summary').textContent = 'Request edited. Bind the changed input, then run the checks.';
  notice('Input changed. Previous findings and downloads were cleared.');
});
$('crew-bind').addEventListener('click', () => {
  try {
    const request = parseJson($('crew-request').value);
    request.acquisition = { source: { kind: 'input-json', name: 'Edited local operations request', sha256: spatialEngineHash(request.input) } };
    loadRequest(request, 'Edited input bound as a new local request. Run its checks to compute a new result.');
  } catch (error) { invalidate(); notice(error.message, 'error'); }
});
$('crew-run').addEventListener('click', () => {
  if (busy) return;
  try { startWorker('run', JSON.stringify(readRequest())); } catch (error) { invalidate(); notice(error.message, 'error'); }
});
$('crew-cancel').addEventListener('click', () => { invalidate(); notice('Run cancelled. Its worker stopped and its results were discarded.'); });
$('crew-save-request').addEventListener('click', () => {
  try { download('brainsnn-operations-crew-request.json', JSON.stringify(readRequest(), null, 2) + '\n'); }
  catch (error) { notice(error.message, 'error'); }
});
$('crew-receipt').addEventListener('click', () => { if (receipt) download('brainsnn-operations-crew-receipt.json', JSON.stringify(receipt) + '\n'); });
$('crew-file').addEventListener('change', async () => {
  const file = $('crew-file').files?.[0]; $('crew-file').value = '';
  if (!file) return;
  invalidate(); const ticket = generation;
  try {
    if (file.size > MAX_RECEIPT_BYTES) throw Error('Open JSON up to 4 MiB.');
    const text = await file.text();
    if (ticket !== generation) return;
    const value = parseJson(text, MAX_RECEIPT_BYTES);
    if (value?.schema === 'brainsnn.operations-crew.receipt.v1') startWorker('verify', text);
    else {
      if (new TextEncoder().encode(text).length > MAX_REQUEST_BYTES) throw Error('Requests are limited to 1 MiB.');
      loadRequest(value);
    }
  } catch (error) { if (ticket === generation) notice(error.message, 'error'); }
});
window.addEventListener('pagehide', () => {
  generation++; clearTimeout(workerTimer); worker?.terminate(); worker = null;
  for (const url of objectUrls) URL.revokeObjectURL(url);
  objectUrls.clear();
});

try {
  const capabilities = operationsCrewCapabilities();
  $('crew-version').textContent = `Engine ${capabilities.engine.version} · six departments · 30 checks`;
  $('crew-developer-code').textContent = `import { runOperationsCrew, sampleOperationsCrewRequest,\n  verifyOperationsCrewReceipt } from './operations-crew.mjs';\n\nconst request = sampleOperationsCrewRequest();\nconst receipt = await runOperationsCrew(request);\nverifyOperationsCrewReceipt(receipt, { request });`;
  loadRequest(sampleOperationsCrewRequest(), 'Authored warehouse ready. Run 30 checks to compare its alternatives.');
} catch (error) { notice(error.message, 'error'); }
