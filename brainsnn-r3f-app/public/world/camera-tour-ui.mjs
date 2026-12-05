import { createCameraPath, parseCameraPath, serializeCameraPath, createCameraPathPlayback, refillCueLabel, MAX_CAMERA_PATH_BYTES } from './camera-path.mjs';
import { draftInspectionShots } from './camera-tour-director.mjs';
import { mountCaptureSupport } from './camera-capture-support-ui.mjs';
import { compileShotScript } from './camera-tour-script.mjs';
import { evaluateRefill } from './robot-handshake/refill-policy.mjs';
import { summarizeHandshakeEvidence, MAX_HANDSHAKE_EVIDENCE_BYTES } from './robot-handshake/evidence.js';
import { recordCameraTour } from './camera-tour-video.mjs';

/** Local appearance only. No path or imported file enters the scene compiler or planner. */
export function mountCameraTour({ root, getViewer }) {
  const $ = id => root.querySelector(`[data-tour-${id}]`);
  let source = null, transform = 'identity', placement = 'identity', translation = [0, 0, 0], frames = [], generation = 0, task = null, clip = null, lockedOrigin = null;
  let previewBlocked = false;
  const lampBlockedHint = 'Turn off the preview lamp to preview or record a source-bound camera path.';
  let blockedHint = lampBlockedHint;
  const status = message => { $('status').textContent = message; };
  const provenance = () => lockedOrigin || $('provenance').value;
  const makePath = keyframes => createCameraPath({ source, displayTransform: transform, sourcePlacement: placement, sourceTranslation: translation, provenance: provenance(), keyframes });
  const path = () => makePath(frames);
  let selected = -1;
  const cue = document.createElement('div');
  cue.className = 'tour-stage-cue';
  cue.hidden = true;
  const cueText = document.createElement('span');
  const backToShots = document.createElement('a');
  backToShots.href = '#camera-tour';
  backToShots.textContent = 'Shot editor';
  backToShots.onclick = event => {
    event.preventDefault();
    if (task) { stop(); status('Preview stopped.'); }
    root.scrollIntoView({block:'start', behavior:'instant'});
    $('shot').focus({preventScroll:true});
  };
  cue.append(cueText, backToShots);
  function showCue(text, scroll = false) {
    const canvas = getViewer()?.getCanvas();
    const stage = canvas?.closest('.viewer-stage');
    if (!stage) return;
    stage.style.position = 'relative';
    if (cue.parentNode !== stage) stage.append(cue);
    cue.hidden = false;
    cueText.textContent = text;
    if (scroll) stage.scrollIntoView({block: 'center', behavior: 'instant'});
  }
  function activeLabel(shot) {
    const parts = [shot.name || `Shot ${shot.index + 1}`];
    if (shot.note) parts.push(shot.note);
    if (shot.handshake) parts.push(`Simulated encounter · ${shot.handshake.outcome}`);
    if (shot.refill) parts.push(refillCueLabel(shot.refill), shot.refill.next);
    return parts.join(' · ');
  }
  function labelFor(index) {
    const frame = frames[index];
    return `${index + 1}. ${frame.shot?.name || 'Untitled view'} · ${frame.time.toFixed(1)} s`;
  }
  const captureSupport = mountCaptureSupport(root.querySelector('[data-tour-support]'), {
    getPath: () => frames.length ? path() : null,
    showSample(index, time) {
      if (task || !frames[index]) return;
      selected = index;
      updateEditor();
      controls();
      const playback = createCameraPathPlayback(path());
      getViewer().setView(playback.sample(time));
      showCue(`${frames[index].shot?.name || 'Shot ' + (index + 1)} · coverage sample at ${time.toFixed(2)} s`, true);
    },
    download,
  });
  function updateEditor() {
    const frame = frames[selected];
    $('editor').hidden = !frame;
    $('shot').replaceChildren(...frames.map((_, i) => new Option(labelFor(i), String(i))));
    $('shot').value = String(selected);
    $('name').value = frame?.shot?.name || '';
    $('note').value = frame?.shot?.note || '';
    const attached = frame?.shot?.handshake;
    const refill = frame?.shot?.refill;
    const summary = attached && summarizeHandshakeEvidence(attached);
    $('evidence-state').textContent = summary
      ? `Simulation ${summary.outcome} · ${summary.scenario} · ${summary.comparableChannels} comparable channels · median reply ${summary.medianDelayMs.toFixed(1)} ms · jitter ${summary.jitterMs.toFixed(1)} ms.`
      : 'No encounter attached.';
    const checks = $('checks');
    checks.hidden = !summary && !refill;
    checks.replaceChildren();
    if (summary) {
      const policy = attached.policy;
      const values = [
        ['Tag', summary.checks.tag, summary.tagSimilarity === null ? 'no comparable tag' : `${Math.round(summary.tagSimilarity * 100)}% overlap`],
        ['Senses', summary.checks.senses, `${summary.comparableChannels} comparable, ${policy.minChannels} required`],
        ['Timing', summary.checks.timing, `limits ${policy.maxDelayMs} ms delay and ${policy.maxJitterMs} ms jitter`],
        ['Registration', summary.checks.credential, 'simulated device registry'],
      ];
      for (const [label, outcome, detail] of values) {
        const item = document.createElement('li');
        item.textContent = `${label} · ${outcome} · ${detail}`;
        checks.append(item);
      }
    }
    if (refill) {
      const decision = evaluateRefill(refill);
      $('evidence-state').textContent = `${refillCueLabel({...decision, origin:refill.origin})} · ${refill.targetBay} · ${refill.observations.length} observations. ${decision.next}`;
      for (const check of decision.checks) {
        const item = document.createElement('li');
        item.textContent = `${check.key} · ${check.status} · ${check.detail}`;
        checks.append(item);
      }
    }
    cue.hidden = true;
  }
  function controls() {
    const busy = !!task, ready = !!source;
    captureSupport.setBusy(busy);
    for (const id of ['add', 'undo', 'clear', 'import', 'provenance', 'interval']) $(id).disabled = !ready || busy;
    $('provenance').disabled ||= !!lockedOrigin;
    $('example').hidden = ready;
    $('example').disabled = !!document.querySelector('[data-scan-example="reading"]')?.disabled;
    for (const id of ['draft', 'script', 'apply-script']) $(id).disabled = !ready || busy || frames.length > 0;
    for (const id of ['shot', 'name', 'note', 'evidence', 'jump', 'reframe']) $(id).disabled = !ready || busy || selected < 0;
    $('save-evidence').disabled = $('detach').disabled = !ready || busy || !(frames[selected]?.shot?.handshake || frames[selected]?.shot?.refill);
    $('add').disabled ||= frames.length >= 32;
    $('undo').disabled ||= !frames.length;
    $('clear').disabled ||= !frames.length;
    for (const id of ['play', 'export', 'video']) $(id).disabled = !ready || frames.length < 2 || busy;
    $('play').disabled ||= previewBlocked;
    $('video').disabled ||= previewBlocked;
    for (const id of ['save-video', 'save-receipt']) $(id).disabled = !clip || busy;
    $('stop').disabled = !busy;
    $('frames').textContent = frames.length
      ? `${frames.length} camera ${frames.length === 1 ? 'view' : 'views'} · ${frames.at(-1).time.toFixed(1)} seconds`
      : 'No camera views saved.';
  }
  function unlock() {
    const canvas = getViewer()?.getCanvas();
    if (canvas) { canvas.style.pointerEvents = ''; canvas.removeAttribute('aria-busy'); }
  }
  function stop() {
    generation++;
    if (task) { task.abort(); task = null; }
    cue.hidden = true; unlock(); controls();
  }
  function begin() {
    stop();
    task = new AbortController();
    const canvas = getViewer()?.getCanvas();
    if (canvas) { canvas.style.pointerEvents = 'none'; canvas.setAttribute('aria-busy', 'true'); canvas.blur(); }
    controls();
    return { controller: task, token: generation };
  }
  function download(blob, name) {
    const url = URL.createObjectURL(blob), link = document.createElement('a');
    link.href = url; link.download = name; link.click(); setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
  function replaceFrames(next, index) {
    // Validation and detachment finish before any prior work is discarded.
    const checked = next.length ? makePath(next).keyframes : [];
    generation++;
    frames = checked;
    captureSupport.refresh();
    selected = Math.min(index, frames.length - 1);
    clip = null;
    updateEditor();
    controls();
  }
  function clearViews(message) { replaceFrames([], -1); status(message); }
  $('example').onclick = () => document.querySelector('[data-scan-example="reading"]')?.click();
  function addDraft(build) {
    try {
      if (frames.length) throw Error('Clear the current path before drafting another.');
      const next = build(getViewer().getView(), Number($('interval').value));
      replaceFrames(next, 0);
      status('Shots drafted from your current framing. Preview the path and adjust any shot.');
    } catch (error) { status(error.message); }
  }
  $('draft').onclick = () => addDraft(draftInspectionShots);
  $('apply-script').onclick = () => addDraft((view, interval) => compileShotScript($('script').value, view, interval));
  $('add').onclick = () => {
    try {
      const interval = Number($('interval').value);
      if (!Number.isFinite(interval) || interval < 0.5 || interval > 15) throw Error('Choose 0.5 to 15 seconds between views.');
      const next = [...frames, { time: frames.length ? frames.at(-1).time + interval : 0, ...getViewer().getView() }];
      replaceFrames(next, next.length - 1);
      status('View saved. Preview the full move for clipping and unknown areas.');
    } catch (error) { status(error.message); }
  };
  $('undo').onclick = () => {
    replaceFrames(frames.slice(0, -1), selected);
    status('Last view removed.');
  };
  $('shot').onchange = () => {
    generation++;
    selected = Number($('shot').value);
    updateEditor();
    controls();
  };
  function editShot(field) {
    const frame = frames[selected];
    if (!frame || task) return;
    // Keep the draft input (and cursor) intact while the canonical file uses trimmed text.
    const shot = {...frame.shot, [field]: $(field).value};
    try {
      const next = frames.slice();
      next[selected] = {...frame, shot};
      const checked = makePath(next);
      generation++;
      frames = checked.keyframes;
      captureSupport.refresh();
      clip = null;
      cue.hidden = true;
      $('shot').options[selected].textContent = labelFor(selected);
      controls();
    } catch (error) { status(error.message); }
  }
  for (const id of ['name', 'note']) $(id).oninput = () => editShot(id);
  $('jump').onclick = () => {
    try {
      const frame = frames[selected];
      getViewer().setView(frame);
      const active = createCameraPathPlayback(path()).shotAt(frame.time);
      showCue(activeLabel(active), true);
      status(`Viewing ${labelFor(selected)}.`);
    } catch (error) { status(error.message); }
  };
  $('reframe').onclick = () => {
    try {
      const frame = frames[selected], next = frames.slice();
      next[selected] = {time: frame.time, ...getViewer().getView(), shot: frame.shot};
      replaceFrames(next, selected);
      status('The selected shot now uses the current camera view.');
    } catch (error) { status(error.message); }
  };
  function setEvidence(value) {
    const frame = frames[selected], next = frames.slice(), shot = {...frame.shot};
    delete shot.handshake;
    delete shot.refill;
    if (value?.schema === 'brainsnn-refill-run/v1') shot.refill = value;
    else if (value !== null) shot.handshake = value;
    next[selected] = {...frame, shot};
    replaceFrames(next, selected);
  }
  $('evidence').onchange = async () => {
    const file = $('evidence').files[0], token = ++generation;
    $('evidence').value = '';
    if (!file) return;
    try {
      if (file.size < 1 || file.size > MAX_CAMERA_PATH_BYTES) throw Error('Choose a refill run or handshake JSON file up to 1 MiB.');
      const text = await file.text();
      if (token !== generation || !source || selected < 0) return;
      const raw = JSON.parse(text);
      const refill = raw?.schema === 'brainsnn-refill-run/v1';
      if (raw === null || (!refill && file.size > MAX_HANDSHAKE_EVIDENCE_BYTES)) throw Error('Choose a valid handshake up to 64 KiB or a refill run.');
      setEvidence(raw);
      status(refill ? 'Refill observations attached to the selected shot.' : 'Simulated encounter attached to the selected shot.');
    } catch (error) {
      if (token === generation) status(`Encounter rejected: ${error.message}`);
    }
  };
  $('save-evidence').onclick = () => {
    const shot = frames[selected]?.shot;
    const evidence = shot?.refill || shot?.handshake;
    if (evidence) download(new Blob([JSON.stringify(evidence) + '\n'], {type:'application/json'}), shot.refill ? 'shot-refill-run.json' : 'shot-handshake-evidence.json');
  };
  $('detach').onclick = () => {
    setEvidence(null);
    status('Encounter removed from this shot.');
  };
  $('clear').onclick = () => clearViews('Camera views cleared.');
  $('provenance').onchange = () => clearViews('Origin changed. Save new views with this declared origin.');
  $('export').onclick = () => {
    try { download(new Blob([serializeCameraPath(path())], { type: 'application/json' }), 'appearance-camera-path.json'); status('Source-bound camera path downloaded. The asset is not embedded.'); }
    catch (error) { status(error.message); }
  };
  $('import').onchange = async () => {
    const file = $('import').files[0], token = ++generation;
    $('import').value = '';
    if (!file) return;
    try {
      if (!file.size || file.size > MAX_CAMERA_PATH_BYTES) throw Error('Use a camera-path JSON file up to 1 MiB.');
      const text = await file.text();
      if (token !== generation || !source) return;
      const checked = parseCameraPath(text, { source, displayTransform: transform, sourcePlacement: placement, sourceTranslation: translation });
      if (lockedOrigin && checked.provenance !== lockedOrigin) throw Error('This derived object variant must retain its authored origin.');
      frames = checked.keyframes; captureSupport.refresh(); selected = 0; clip = null; $('provenance').value = checked.provenance; updateEditor();
      controls(); status('Matching source and display transform verified. Declared origin is not independently verified.');
    } catch (error) { if (token === generation) status(`Path rejected: ${error.message}`); }
  };
  $('play').onclick = () => {
    if (previewBlocked) { status(blockedHint); return; }
    let playback, duration;
    try { const checked = path(); playback = createCameraPathPlayback(checked); duration = checked.duration; }
    catch (error) { status(error.message); return; }
    const { controller, token } = begin(), start = performance.now();
    let lastShotIndex = -1;
    let raf = 0;
    controller.signal.addEventListener('abort', () => cancelAnimationFrame(raf), { once: true });
    const frame = now => {
      if (controller.signal.aborted || token !== generation) return;
      try {
        const time = Math.min(duration, (now - start) / 1000);
        getViewer().setView(playback.sample(time));
        const shot = playback.shotAt(time);
        if (shot.index !== lastShotIndex) {
          showCue(activeLabel(shot), lastShotIndex === -1);
          lastShotIndex = shot.index;
          status(`Previewing ${shot.name || 'shot ' + (shot.index + 1)} at ${shot.time.toFixed(1)} of ${duration.toFixed(1)} seconds.`);
        }
        if (time < duration) raf = requestAnimationFrame(frame);
        else { task = null; unlock(); controls(); status('Preview complete. No collision or physical validation was performed.'); }
      } catch (error) { stop(); status(`Preview stopped: ${error.message}`); }
    };
    raf = requestAnimationFrame(frame);
  };
  $('video').onclick = async () => {
    if (previewBlocked) { status(blockedHint); return; }
    let checked;
    try { checked = path(); } catch (error) { status(error.message); return; }
    const { controller, token } = begin();
    try {
      const result = await recordCameraTour({ path: checked, viewer: getViewer(), signal: controller.signal,
        onProgress: fraction => { if (token === generation) status(`Recording ${(fraction * checked.duration).toFixed(1)} s. Keep this tab visible.`); } });
      if (controller.signal.aborted || token !== generation) return;
      const hash = await crypto.subtle.digest('SHA-256', await result.blob.arrayBuffer());
      if (controller.signal.aborted || token !== generation) return;
      const receipt = { ...result.receipt, displaySettings: { pointSize: document.getElementById('point-size')?.value,
        surfaceMode: document.getElementById('surface-mode')?.value, stripeFrequency: document.getElementById('stripe-frequency')?.value }, video: { bytes: result.blob.size, type: result.type,
        sha256: Array.from(new Uint8Array(hash), v => v.toString(16).padStart(2, '0')).join('') } };
      clip = { blob: result.blob, type: result.type, receipt };
      status('Recording ready. Use Download video and Download receipt. Local rendering only; no new views were generated.');
    } catch (error) { if (token === generation) status(`Recording stopped: ${error.message}`); }
    finally { if (token === generation) { task = null; unlock(); controls(); } }
  };
  $('save-video').onclick = () => { if (clip) download(clip.blob, `appearance-tour.${clip.type.includes('mp4') ? 'mp4' : 'webm'}`); };
  $('save-receipt').onclick = () => { if (clip) download(new Blob([JSON.stringify(clip.receipt, null, 2) + '\n'], { type: 'application/json' }), 'appearance-tour-receipt.json'); };
  $('stop').onclick = () => { stop(); status('Preview or recording cancelled. No partial video exported.'); };
  function suspend() {
    if (!task) return;
    stop();
    status(clip ? 'Tour stopped. Your completed video and receipt are ready to download.' : 'Tour stopped. Preview or record again when ready.');
  }
  function hidden() { if (document.hidden) suspend(); }
  document.addEventListener('visibilitychange', hidden);
  updateEditor(); controls();
  return {
    suspend,
    setPreviewBlocked(value, reason = lampBlockedHint) {
      const blocked = Boolean(value);
      const previousHint=blockedHint;
      if(blocked)blockedHint=typeof reason==='string'&&reason.length<=300?reason:lampBlockedHint;
      if (blocked === previewBlocked) {if(blocked&&source&&previousHint!==blockedHint)status(blockedHint);return;}
      previewBlocked = blocked;
      if (blocked) {
        if (task) stop();
        else controls();
        if (source) status(blockedHint);
      } else {
        controls();
        if ($('status').textContent === blockedHint) {
          const restored=blockedHint===lampBlockedHint?'Preview lamp off.':'Original appearance restored.';
          status(clip ? `${restored} Your completed video and receipt are ready to download.` : `${restored} Your saved camera views are available.`);
        }
      }
    },
    setSource(value, displayTransform = 'identity', sourcePlacement = 'identity', sourceTranslation = [0, 0, 0], declaredOrigin = 'unknown') {
      stop(); source = value ? { ...value } : null; transform = displayTransform; placement = sourcePlacement; translation = sourceTranslation.slice();
      captureSupport.setSource(source);
      lockedOrigin = source && declaredOrigin === 'authored' ? 'authored' : null;
      $('provenance').value = ['unknown', 'camera-reconstruction', 'generated', 'authored'].includes(declaredOrigin) ? declaredOrigin : 'unknown'; clearViews(source ? lockedOrigin ? 'Authored asset. Draft inspection shots or save two camera views.' : 'Choose the asset origin, then draft shots or save your first view.' : 'Open a local asset to author a camera path.');
    },
    invalidate(displayTransform) { stop(); transform = displayTransform; captureSupport.setSource(source); clearViews('Display axis changed. Save new camera views for this orientation.'); },
    cancel() { const hadClip = !!clip; stop(); clip = null; controls(); if (hadClip) status('View settings changed. Record a new video for this presentation.'); },
    destroy() { stop(); captureSupport.setSource(null); clip = null; document.removeEventListener('visibilitychange', hidden); },
  };
}
