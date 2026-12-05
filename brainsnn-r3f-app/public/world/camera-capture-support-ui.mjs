import { evaluateCaptureSupport, parseCaptureLedger, MAX_CAPTURE_LEDGER_BYTES } from './camera-capture-support.mjs';

const verdict = {supported: 'Within tolerance', gap: 'Capture gap', unknown: 'Unknown'};
const number = value => Number(value.toPrecision(3)).toString();

export function mountCaptureSupport(panel, {getPath, showSample, download}) {
  const field = id => panel.querySelector(`[data-support-${id}]`);
  const file = field('file'), distance = field('distance'), angle = field('angle');
  const shotList = field('shots'), summary = field('summary'), ledgerStatus = field('ledger');
  const save = field('export'), remove = field('remove');
  let source = null, ledger = null, ledgerFile = null, busy = false, version = 0, dirty = true;
  let report = null;
  function controls() {
    file.disabled = distance.disabled = angle.disabled = busy || !source;
    remove.disabled = busy || !ledger;
    save.disabled = busy || !report || !ledgerFile;
    for (const button of shotList.querySelectorAll('button')) button.disabled = busy;
  }
  function shotItem(shot) {
    const item = document.createElement('li'), title = document.createElement('strong');
    title.textContent = `${shot.name || 'Shot ' + (shot.index + 1)} · ${verdict[shot.status]}`;
    item.append(title);
    const description = document.createElement('p');
    description.textContent = shot.advice;
    item.append(description);
    if (shot.worst) {
      const details = document.createElement('p'), jump = document.createElement('button');
      details.className = 'micro';
      const frameId = shot.worst.frameId;
      const label = frameId.length > 20 ? frameId.slice(0, 12) + '…' : frameId;
      details.title = frameId;
      details.textContent = `${shot.supportedSamples}/${shot.sampleCount} samples within tolerance. At ${number(shot.worst.time)} s frame ${label} is ${number(shot.worst.distance)} asset units away with a ${number(shot.worst.angleDegrees)}° direction difference.`;
      jump.type = 'button';
      jump.textContent = `View sample at ${number(shot.worst.time)} s`;
      jump.onclick = () => showSample(shot.index, shot.worst.time);
      item.append(details, jump);
    }
    return item;
  }
  function render() {
    dirty = false;
    report = null;
    shotList.replaceChildren();
    try {
      const path = source && getPath();
      if (!path) {
        summary.textContent = source ? 'Add a camera view to check its capture support.' : 'Open the scan used to register the cameras.';
      } else {
        const result = evaluateCaptureSupport(path, ledger, {
          maxDistance: distance.valueAsNumber, maxAngleDegrees: angle.valueAsNumber,
        });
        summary.textContent = result.status === 'unknown'
          ? `Capture support unknown. ${result.reason}`
          : `${verdict[result.status]} · ${result.supportedSamples} of ${result.sampleCount} path samples match a registered view within both limits.`;
        shotList.replaceChildren(...result.shots.map(shotItem));
        report = {schema:'brainsnn.camera-path-capture-support.v1', ledgerFile, path, result};
      }
    } catch (error) {
      summary.textContent = error.message;
    }
    controls();
  }
  function refresh() {
    dirty = true;
    report = null;
    if (panel.open) render();
    else controls();
  }
  panel.addEventListener('toggle', () => { if (panel.open && dirty) render(); });
  function setSource(next) {
    version++;
    source = next;
    ledger = ledgerFile = null;
    file.value = '';
    ledgerStatus.textContent = next ? 'No registered camera file attached.' : '';
    // The tour clears its previous path immediately after binding the new source.
    report = null;
    dirty = true;
    shotList.replaceChildren();
    summary.textContent = '';
    controls();
  }
  remove.onclick = () => { setSource(source); refresh(); };
  file.onchange = async () => {
    const input = file.files[0];
    file.value = '';
    if (!input || !source) return;
    const token = ++version;
    ledger = ledgerFile = null;
    refresh();
    ledgerStatus.textContent = 'Checking camera poses and source identity…';
    try {
      if (!input.size || input.size > MAX_CAPTURE_LEDGER_BYTES) throw Error('Choose a registered camera JSON file up to 1 MiB.');
      const bytes = await input.arrayBuffer();
      if (token !== version) return;
      const next = parseCaptureLedger(new TextDecoder('utf-8', {fatal:true}).decode(bytes), source);
      const hash = await crypto.subtle.digest('SHA-256', bytes);
      if (token !== version) return;
      ledger = next;
      ledgerFile = {name:input.name, bytes:input.size, sha256:Array.from(new Uint8Array(hash), n => n.toString(16).padStart(2,'0')).join('')};
      ledgerStatus.textContent = `${input.name} matches the current asset. ${next.frames.length} camera poses available.${next.syntheticFixture ? ' This file declares simulated poses.' : ''}`;
    } catch (error) {
      if (token !== version) return;
      ledgerStatus.textContent = `Camera file rejected. ${error.message}`;
    }
    refresh();
  };
  save.onclick = () => {
    if (report) download(new Blob([JSON.stringify(report, null, 2) + '\n'], {type:'application/json'}), 'shot-capture-support.json');
  };
  distance.oninput = angle.oninput = refresh;
  setSource(null);
  return {setSource, refresh, setBusy(value) { if (busy !== value) { busy = value; controls(); } }};
}
