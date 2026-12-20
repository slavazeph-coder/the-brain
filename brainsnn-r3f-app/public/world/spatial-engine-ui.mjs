import { sampleSpatialEngineRequest, spatialEngineCapabilities, spatialEngineHash, spatialEngineCanonical,
  verifySpatialEngineReceipt } from './spatial-engine.mjs';
import { createProjectsClient } from './projects-client.mjs';
import { readSpace, writeSpace, USE_SPACE_EVENT } from './space.mjs';

const $ = id => document.getElementById(id);
let result = null, busy = false, worker = null, workerTimer, cloud = null, intent = null, controller = null;
const initial = sampleSpatialEngineRequest();
$('engine-request').value = JSON.stringify(initial, null, 2);
$('engine-version').textContent = `Version ${spatialEngineCapabilities().engine.version} · Local + project API`;
function notice(message, state = '') { $('engine-status').textContent = message; $('engine-status').dataset.state = state; }
function setBusy(value) {
  busy = value;
  for (const id of ['engine-example', 'engine-space', 'engine-file', 'engine-local', 'engine-request', 'engine-input-download']) $(id).disabled = value;
  $('engine-cloud-run').disabled = value || !cloud;
  $('engine-retry').disabled = value; $('engine-disconnect').disabled = value;
  $('engine-key').disabled = value; $('engine-project').disabled = value;
  $('engine-connect').querySelector('button[type=submit]').disabled = value;
  $('engine-cancel').hidden = !value;
  $('engine-main').setAttribute('aria-busy', String(value));
}
function download(name, content, type = 'application/json') {
  const url = URL.createObjectURL(new Blob([content], { type }));
  const link = document.createElement('a'); link.href = url; link.download = name; link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
function readRequest() {
  const raw = $('engine-request').value;
  if (new TextEncoder().encode(raw).length > 1024 * 1024) throw Error('Choose an engine request up to 1 MiB.');
  try { return JSON.parse(raw); } catch { throw Error('The engine request must be valid JSON.'); }
}
function clearResult() {
  result = null; $('engine-receipt').disabled = true; $('engine-open-world').disabled = true;
  $('engine-stages').replaceChildren(); $('engine-artifacts').replaceChildren(); $('engine-metrics').replaceChildren();
  $('engine-qualification').textContent = 'Field accuracy and physical robot performance require their own evidence.';
  draw(null);
}
function clearConnection() {
  cloud?.client.clearApiKey(); cloud = null; intent = null;
  $('engine-key').value = ''; $('engine-project').value = '';
  $('engine-request').value = JSON.stringify(sampleSpatialEngineRequest(), null, 2);
  $('engine-connection').textContent = 'Disconnected. Credentials stay in page memory.';
  $('engine-disconnect').hidden = true; $('engine-retry').hidden = true; clearResult();
}
function worldRequest(world, name) {
  const request = sampleSpatialEngineRequest();
  request.input = { kind: 'world', world };
  request.acquisition.source = { name, kind: 'input-json', sha256: spatialEngineHash(request.input) };
  request.acquisition.calibration = { basis: world.provenance === 'authored' ? 'authored' : 'operator-supplied',
    description: 'Imported World snapshot. Review flags and metric coordinates are caller declarations; field accuracy is not independently verified.' };
  delete request.goal; // A different map has its own extent; use bounded coverage by default.
  return request;
}
function load(value) {
  if (busy) return;
  $('engine-request').value = JSON.stringify(value, null, 2);
  intent = null; $('engine-retry').hidden = true;
  clearResult(); notice('Input loaded. Run locally or in your connected project.');
}
function useSpace() {
  const space = readSpace();
  if (!space) return notice('Open a map in the Workspace first, or use the example.', 'error');
  load(worldRequest(space.world, space.name || 'Workspace map'));
}
function draw(receipt) {
  const canvas = $('engine-map'), ctx = canvas.getContext('2d');
  ctx.clearRect(0, 0, canvas.width, canvas.height); ctx.fillStyle = '#070c14'; ctx.fillRect(0, 0, canvas.width, canvas.height);
  if (!receipt?.world) { ctx.fillStyle = '#8b9bb1'; ctx.font = '24px sans-serif'; ctx.textAlign = 'center'; ctx.fillText('Your map and route will appear here', canvas.width / 2, canvas.height / 2); return; }
  const world = receipt.world, pad = 44, scale = Math.min((canvas.width - 2 * pad) / world.width, (canvas.height - 2 * pad) / world.depth);
  const ox = (canvas.width - world.width * scale) / 2, oy = (canvas.height - world.depth * scale) / 2;
  const floor = world.floor || [[0, 0], [world.width, 0], [world.width, world.depth], [0, world.depth]];
  ctx.fillStyle = '#493723'; ctx.fillRect(ox, oy, world.width * scale, world.depth * scale);
  ctx.beginPath(); floor.forEach(([x, z], index) => { if (index) ctx.lineTo(ox + x * scale, oy + z * scale); else ctx.moveTo(ox + x * scale, oy + z * scale); }); ctx.closePath();
  ctx.fillStyle = '#070c14'; ctx.fill(); ctx.strokeStyle = '#52647a'; ctx.lineWidth = 2; ctx.stroke();
  ctx.save(); ctx.clip();
  ctx.strokeStyle = '#172434'; ctx.lineWidth = 1;
  for (let x = 1; x < world.width; x++) { ctx.beginPath(); ctx.moveTo(ox + x * scale, oy); ctx.lineTo(ox + x * scale, oy + world.depth * scale); ctx.stroke(); }
  for (let z = 1; z < world.depth; z++) { ctx.beginPath(); ctx.moveTo(ox, oy + z * scale); ctx.lineTo(ox + world.width * scale, oy + z * scale); ctx.stroke(); }
  ctx.restore();
  for (const object of world.objects) {
    ctx.fillStyle = object.kind === 'unknown' ? '#654b2c' : object.kind === 'no-go' ? '#713b49' : '#344d66';
    ctx.fillRect(ox + object.x * scale, oy + object.z * scale, object.w * scale, object.d * scale);
  }
  if (receipt.route?.route?.length) {
    ctx.strokeStyle = '#8fffe3'; ctx.lineWidth = 3; ctx.beginPath();
    receipt.route.route.forEach((point, index) => { const x = ox + point.x * scale, y = oy + point.z * scale; if (index) ctx.lineTo(x, y); else ctx.moveTo(x, y); }); ctx.stroke();
  }
  ctx.fillStyle = '#c6b1ff'; ctx.beginPath(); ctx.arc(ox + world.start.x * scale, oy + world.start.z * scale, 7, 0, 2 * Math.PI); ctx.fill();
}
function render(receipt, request, runId = null) {
  verifySpatialEngineReceipt(receipt, { request }); result = receipt;
  const labels = { ready: 'Route and exports prepared', review_required: 'Geometry prepared; review is needed', route_blocked: 'Geometry prepared; route is blocked' };
  notice(`${labels[receipt.status] || receipt.status}${runId ? ' · saved run ' + runId : ' · local run'}.`, receipt.status === 'ready' ? 'success' : '');
  const metrics = [['Objects', receipt.world.objects.length], ['Route', receipt.route ? `${receipt.route.distance.toFixed(1)} m` : 'Pending'], ['Files', receipt.artifacts.length]];
  $('engine-metrics').replaceChildren(...metrics.map(([name, value]) => { const div = document.createElement('div'), strong = document.createElement('strong'), span = document.createElement('span'); strong.textContent = value; span.textContent = name; div.append(strong, span); return div; }));
  $('engine-stages').replaceChildren(...receipt.stages.map(stage => { const li = document.createElement('li'), b = document.createElement('b'), span = document.createElement('span'); b.textContent = stage.id; span.textContent = stage.status; li.append(b, span); return li; }));
  $('engine-artifacts').replaceChildren(...receipt.artifacts.map(artifact => { const button = document.createElement('button'), name = document.createElement('span'), size = document.createElement('small'); button.type = 'button'; name.textContent = artifact.name; size.textContent = `${(artifact.bytes / 1024).toFixed(1)} KiB`; button.append(name, size); button.addEventListener('click', () => download(artifact.name, artifact.content, artifact.mediaType)); return button; }));
  $('engine-qualification').textContent = [receipt.reason, 'Computed from the supplied geometry. Review flags remain attributed input declarations; physical accuracy and robot execution are not verified. Brown areas are unknown or outside the supplied floor.', ...(receipt.manifest.omittedExports || []).map(value => typeof value === 'string' ? value : `${value.type || value.format || value.export || value.name || 'Export'}: ${value.reason || 'unavailable'}`)].filter(Boolean).join(' ');
  $('engine-receipt').disabled = false; $('engine-open-world').disabled = false; draw(receipt);
}
async function localRun() {
  if (busy) return;
  let request; try { request = readRequest(); } catch (error) { return notice(error.message, 'error'); }
  clearResult(); setBusy(true); notice('Preparing geometry and checking the route locally…');
  try {
    const receipt = await new Promise((resolve, reject) => {
      worker = new Worker('./spatial-engine-worker.mjs', { type: 'module' });
      worker.onmessage = event => event.data.error ? reject(Error(event.data.error.message)) : resolve(event.data.result);
      worker.onerror = () => reject(Error('The local engine could not load. Reload this page and try again.'));
      workerTimer = setTimeout(() => { worker?.terminate(); reject(Error('This run exceeded the local 8-second limit. Reduce the input and retry.')); }, 8000);
      controller = new AbortController(); controller.signal.addEventListener('abort', () => { worker?.terminate(); reject(Error('Local run cancelled.')); }, { once: true });
      worker.postMessage(request);
    });
    render(receipt, request);
  } catch (error) { notice(error.message, 'error'); }
  finally { clearTimeout(workerTimer); worker?.terminate(); worker = null; controller = null; setBusy(false); }
}

async function runCloud(retry = false) {
  if (busy || !cloud) return;
  const connected = cloud;
  try {
    if (!retry || !intent) intent = { request: readRequest(), projectId: connected.projectId, sourceMutation: null, runMutation: null };
    const currentIntent = intent;
    clearResult(); setBusy(true); controller = new AbortController(); const signal = controller.signal;
    notice(retry ? 'Retrying the saved request with its original keys…' : 'Binding the request to retained project evidence…');
    if (!currentIntent.runMutation) {
      let { project } = await connected.client.getProject(currentIntent.projectId, { signal });
      let source = project.sources.find(row => row.sha256 === currentIntent.request.acquisition?.source?.sha256);
      if (!source && currentIntent.request.acquisition?.source?.kind === 'input-json') {
        const content = spatialEngineCanonical(currentIntent.request.input);
        if (spatialEngineHash(currentIntent.request.input) !== currentIntent.request.acquisition.source.sha256) throw Error('The input hash has changed. Reload the World file or correct its acquisition record.');
        if (new TextEncoder().encode(content).length > 512 * 1024) throw Error('Retain this larger input through the project source-upload API before running it.');
        currentIntent.sourceMutation ||= connected.client.prepareMutation('addSource', [project.id, { expected_version: project.version,
          name: 'spatial-engine-input.json', media_type: 'application/json', content_text: content }]);
      }
      if (currentIntent.sourceMutation) {
        const saved = await currentIntent.sourceMutation.run({ signal }); project = saved.project;
        source = project.sources.find(row => row.id === saved.resource.id);
      }
      if (!source) throw Error('Retain the original acquisition source in this project first. Its SHA-256 must match the request.');
      currentIntent.runMutation = connected.client.prepareMutation('runEngine', [{ project_id: project.id, expected_version: project.version,
        source_ids: [source.id], request: currentIntent.request }]);
    }
    const response = await currentIntent.runMutation.run({ signal });
    $('engine-request').value = JSON.stringify(currentIntent.request, null, 2);
    render(response.run.result, currentIntent.request, response.run.id);
    intent = null; $('engine-retry').hidden = true;
  } catch (error) {
    const stale = error.code === 'stale-version';
    if (stale) intent = null;
    notice(stale ? `${error.message} Use Run in project to prepare a fresh request.` : error.message, 'error');
    $('engine-retry').hidden = !intent;
  } finally { controller = null; setBusy(false); }
}

$('engine-example').addEventListener('click', () => load(sampleSpatialEngineRequest()));
$('engine-space').addEventListener('click', useSpace); document.addEventListener(USE_SPACE_EVENT, useSpace);
$('engine-file').addEventListener('change', async event => {
  const file = event.target.files?.[0]; if (!file) return;
  try { if (file.size > 1024 * 1024) throw Error('Choose a JSON file up to 1 MiB.'); const value = JSON.parse(await file.text()); load(value.schema === 'brainsnn.world.v1' ? worldRequest(value, file.name + ' · normalized input') : value); }
  catch (error) { notice(error.message, 'error'); } finally { event.target.value = ''; }
});
$('engine-local').addEventListener('click', localRun);
$('engine-request').addEventListener('input', clearResult);
$('engine-cancel').addEventListener('click', () => controller?.abort());
$('engine-input-download').addEventListener('click', () => { try { download('brainsnn-engine-request.json', JSON.stringify(readRequest(), null, 2)); } catch (error) { notice(error.message, 'error'); } });
$('engine-receipt').addEventListener('click', () => { if (result) download('brainsnn-engine-receipt.json', JSON.stringify(result, null, 2)); });
$('engine-open-world').addEventListener('click', () => { if (result && writeSpace(result.world)) window.location.assign('/world/'); else notice('Browser storage is unavailable. Download the world artifact and open it in the Workspace.', 'error'); });
$('engine-connect').addEventListener('submit', async event => {
  event.preventDefault(); if (busy) return;
  const projectId = $('engine-project').value.trim(), apiKey = $('engine-key').value.trim(); setBusy(true);
  // Carry local input into the first connection, but never carry one project's
  // geometry into a replacement connection where Run would retain it again.
  const reconnecting = !!cloud;
  if (reconnecting) $('engine-request').value = JSON.stringify(sampleSpatialEngineRequest(), null, 2);
  cloud?.client.clearApiKey(); cloud = null; intent = null; clearResult(); $('engine-retry').hidden = true;
  notice(reconnecting ? 'Previous project input and results cleared. Connecting…' : 'Connecting to the project…');
  controller = new AbortController();
  try {
    const client = createProjectsClient({ apiKey, maxResponseBytes: 5 * 1024 * 1024 });
    const [identity, state] = await Promise.all([client.me({ signal: controller.signal }), client.getProject(projectId, { signal: controller.signal })]);
    cloud = { client, projectId }; intent = null; $('engine-key').value = ''; $('engine-retry').hidden = true;
    $('engine-connection').textContent = `Connected as ${identity.actor.name} · ${state.project.title}. Project input and results will be retained when you run.`;
    $('engine-disconnect').hidden = false;
    notice(reconnecting ? 'Connected. Previous project input and results were cleared.' : 'Connected. Your local input is ready to run in this project.');
  } catch (error) { clearConnection(); notice(error.message, 'error'); }
  finally { controller = null; setBusy(false); }
});
$('engine-disconnect').addEventListener('click', () => { clearConnection(); setBusy(false); notice('Disconnected. Project results and credentials were cleared.'); });
$('engine-cloud-run').addEventListener('click', () => runCloud()); $('engine-retry').addEventListener('click', () => runCloud(true));
window.addEventListener('pagehide', () => { controller?.abort(); worker?.terminate(); clearTimeout(workerTimer); clearConnection(); });
draw(null);
