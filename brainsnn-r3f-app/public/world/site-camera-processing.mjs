// Process raw media through an explicitly configured World worker. Local observation-file import is separate.
import { WorkerClient } from './worker-client.mjs';
import { createLayerJobRunner } from './layer-job-client.mjs';
import { hashSourceFile } from './projects-client.mjs';

const ENGINE = 'site-camera-detection';
const MAX_REPORT = 24 * 1024 ** 2;
const ID = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/;

export function cameraRequest({cameraId, viewId, visitId, captureStartUtc, intervalSeconds, maxFrames}) {
  if (![cameraId, viewId, visitId].every(id => typeof id === 'string' && ID.test(id))) {
    throw Error('Use a camera, view and visit ID of 1 to 64 letters, digits, dots, dashes or underscores. Start each with a letter or digit.');
  }
  const time = new Date(captureStartUtc);
  const canonical = typeof captureStartUtc === 'string' && captureStartUtc.includes('.')
    ? captureStartUtc : String(captureStartUtc).replace(/Z$/, '.000Z');
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/.test(captureStartUtc) ||
      !Number.isFinite(time.getTime()) || time.toISOString() !== canonical) {
    throw Error('Enter the original recording start in UTC, including the date and seconds.');
  }
  if (!Number.isFinite(intervalSeconds) || intervalSeconds < 0.001 || intervalSeconds > 86400 ||
      !Number.isInteger(maxFrames) || maxFrames < 1 || maxFrames > 128) {
    throw Error('Use a sample interval from 0.001 to 86,400 seconds and a frame count from 1 to 128.');
  }
  return {schema:'brainsnn.site-camera-request.v1', cameraId, viewId, visitId,
    captureStartUtc:time.toISOString(), intervalSeconds, maxFrames};
}

export function verifyReturnedCapture(report, request, sourceHash, kind) {
  if (report?.schema !== 'brainsnn.site-camera-observations.v1' || report.source?.kind !== kind ||
      report.source.sha256 !== sourceHash || report.cameraId !== request.cameraId ||
      report.viewId !== request.viewId || report.visitId !== request.visitId ||
      report.source.captureStartUtc !== request.captureStartUtc ||
      report.sampling?.intervalSeconds !== request.intervalSeconds || report.sampling?.maxFrames !== request.maxFrames ||
      report.model?.id !== 'MirilAI/WALDO41-YOLOv26' || !Array.isArray(report.frames) ||
      !report.frames.length || report.frames.length > request.maxFrames) {
    throw Error('The worker result does not match this recording, camera view, visit or detector request.');
  }
}

export function mountCameraProcessing({host, onEvidence}) {
  const panel = document.createElement('details');
  panel.innerHTML = `<summary>Process a photo or video</summary>
    <form data-sc-process-form>
      <p>Send a fixed-camera recording to a configured World worker. Use the same camera and view IDs until the framing changes.</p>
      <fieldset><label>Recording <input name="media" type="file" accept=".jpg,.jpeg,.png,.webp,.mp4,.mov,.webm" required></label>
        <label>Camera ID <input name="cameraId" placeholder="north-yard" maxlength="64" required></label>
        <label>Fixed view ID <input name="viewId" placeholder="bay-facing-west" maxlength="64" required></label>
        <label>Visit ID <input name="visitId" placeholder="morning-deliveries" maxlength="64" required></label>
        <label>Recording start (UTC) <input name="clock" type="datetime-local" step="1" required></label>
        <label>Seconds between frames <input name="interval" type="number" min=".001" max="86400" step="any" value="2" required></label>
        <label>Maximum frames <input name="count" type="number" min="1" max="128" value="50" required></label>
        <label>Processing connection <select name="connection"><option value="site">BrainSNN owner session</option><option value="private">My private World worker</option></select></label>
        <label data-sc-worker-url hidden>Worker URL <input name="endpoint" type="url" placeholder="https://worker.example.com" autocomplete="off"></label>
        <label><span data-sc-credential-label>Owner passcode</span> <input name="credential" type="password" required autocomplete="off"></label>
        <label><input name="consent" type="checkbox" required> Send this recording and its capture details to this worker.</label>
        <button type="submit">Run detector</button>
      </fieldset>
      <button type="button" data-sc-cancel-job hidden>Cancel processing</button>
      <p role="status" aria-live="polite" data-sc-job-status></p>
      <button type="button" data-sc-save-output hidden>Save observations JSON</button>
    </form>`;
  host.replaceChildren(panel);
  const form = panel.querySelector('form'), fields = form.elements;
  const get = name => fields.namedItem(name);
  const message = form.querySelector('[data-sc-job-status]'), cancel = form.querySelector('[data-sc-cancel-job]');
  const save = form.querySelector('[data-sc-save-output]');
  let disposed = false, controller = null, last = null;
  const status = text => { if (!disposed) message.textContent = text; };
  get('connection').onchange = () => {
    const own = get('connection').value === 'private';
    form.querySelector('[data-sc-worker-url]').hidden = !own;
    get('endpoint').required = own;
    get('credential').value = '';
    form.querySelector('[data-sc-credential-label]').textContent = own ? 'Worker access token' : 'Owner passcode';
  };
  async function connect() {
    const signal = controller.signal;
    let client;
    if (get('connection').value === 'private') {
      client = new WorkerClient(get('endpoint').value.trim(), get('credential').value);
    } else {
      const res = await fetch('/api/world/session', {method:'POST', credentials:'same-origin', cache:'no-store', redirect:'error',
        signal, headers:{'Content-Type':'application/json'}, body:JSON.stringify({passcode:get('credential').value})});
      if (!res.ok) throw Error('The owner connection failed. Check the passcode or select your private worker.');
      const session = await res.json();
      if (session.kind !== 'owner') throw Error('Use an owner session for camera processing.');
      client = new WorkerClient(location.origin + '/api/world/worker', session.token);
    }
    const caps = await client.capabilities(signal);
    if (!caps.engines?.some(item => item.id === ENGINE && item.available)) {
      throw Error('This worker does not advertise the site-camera detector. Use a configured worker or import its observations JSON.');
    }
    return {client, caps};
  }
  const runner = createLayerJobRunner({getConnection:connect, onStatus:status,
    onComplete:(job, client) => ({job, client})});
  const cancelPending = () => { if (controller) {controller.abort(); void runner.cancel();} };
  cancel.onclick = cancelPending;
  save.onclick = () => {
    if (!last) return;
    const url = URL.createObjectURL(new Blob([last], {type:'application/json'}));
    const a = document.createElement('a'); a.href = url; a.download = 'site-camera-observations.json'; a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };
  form.onsubmit = async event => {
    event.preventDefault();
    if (disposed || controller || !form.reportValidity()) return;
    const run = new AbortController();
    controller = run;
    const signal = run.signal;
    const timeout = setTimeout(() => {run.abort(); void runner.cancel();}, 15 * 60 * 1000);
    cancel.hidden = false; save.hidden = true; last = null;
    try {
      const file = get('media').files[0], ext = file.name.split('.').pop().toLowerCase();
      const kind = ['mp4','mov','webm'].includes(ext) ? 'video' : 'image';
      if (kind === 'image' && !['jpg','jpeg','png','webp'].includes(ext)) throw Error('Choose a supported JPG, PNG, WebP, MP4, MOV or WebM recording.');
      const clock = get('clock').value;
      const request = cameraRequest({cameraId:get('cameraId').value.trim(), viewId:get('viewId').value.trim(),
        visitId:get('visitId').value.trim(), captureStartUtc:clock + (clock.length === 16 ? ':00Z' : 'Z'),
        intervalSeconds:get('interval').valueAsNumber, maxFrames:get('count').valueAsNumber});
      form.querySelector('fieldset').disabled = true;
      status('Checking the selected recording…');
      const sourceHash = await hashSourceFile(file, {signal});
      const options = new File([JSON.stringify(request)], 'site-camera-options.json', {type:'application/json'});
      const {job, client} = await runner.run({engine:ENGINE, inputs:[{file, kind}, {file:options, kind:'site-camera-options'}]});
      signal.throwIfAborted();
      const index = job.artifacts.findIndex(a => a.name === 'site-camera-observations.json' && a.kind === 'observations');
      if (index < 0 || job.artifacts[index].size > MAX_REPORT) throw Error('The worker did not return a bounded observation file.');
      status('Verifying the recording, frames and detector result…');
      const bytes = await client.previewArtifact(job, index, signal);
      const text = new TextDecoder('utf-8',{fatal:true}).decode(bytes);
      verifyReturnedCapture(JSON.parse(text), request, sourceHash, kind);
      signal.throwIfAborted();
      await onEvidence(text);
      signal.throwIfAborted();
      last = text; save.hidden = false;
      status('Camera observations are ready for review.');
    } catch (error) {
      status(signal.aborted ? 'Processing stopped.' : error.message);
    } finally {
      clearTimeout(timeout);
      if (!disposed) {form.querySelector('fieldset').disabled = false; get('credential').value = ''; cancel.hidden = true;}
      controller = null;
    }
  };
  const dispose = () => {disposed = true; controller?.abort(); runner.dispose(); last = null; panel.remove();};
  dispose.cancelPending = cancelPending;
  return dispose;
}
