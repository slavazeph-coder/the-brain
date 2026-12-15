import {validateScene, addObject, applyFrame, inspectPlacement, trialRecord, readTrialInputs, yawBy, MAX_SCENE_BYTES} from '../../public/world/object-scene.mjs';
import {livingRoom, robotWorkshop} from '../../public/world/object-examples.mjs';
import {mountRoomDesign} from './room-design.js';
import {mountFinishes} from './object-finish-controls.js';
import {createObjectPlan} from './object-plan.js';
import rgb from '../../public/world/examples/semantic-room/rgb-objects.json';
import desk from '../../public/world/examples/semantic-room/objects.json';

import rgbEnvelope from '../../public/world/examples/semantic-room/rgb-envelope.json';
import rgbReport from '../../public/world/examples/semantic-room/rgb-report.json';
import {readEnvelope} from '../../public/world/object-envelope.mjs';

const $ = id => document.getElementById(id);
const status = (message, warning = false) => {
  $('status').classList.toggle('warning', warning);
  $('status').textContent = message;
  if (warning) $('status').scrollIntoView({block:'nearest'});
};
const displayError = error => status(error.message, true);
const selected = () => scene.objects.find(o => o.id === active);
const option = (name, value) => new Option(name, String(value));
const point = ['x','y','z'];
let scene, active, view, exporter, sceneKey, isolated = false, pending, trial, raf, scanFile, loadEpoch = 0;
const history = [], shelf = [];
let design, finishes, original, comparing = false;
const getState = () => ({scene, original, active});
const deskHash = desk.objects[0].source.sha256;
const rgbHash = rgb.objects[0].source.sha256;

function save(name, data, type = 'application/json') {
  const blob = new Blob([type === 'application/json' ? JSON.stringify(data) : data], {type});
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 60000);
}

function work(data) {
  pending?.cancel();
  return new Promise((resolve, reject) => {
    const worker = new Worker('./vendor/object-worker.js');
    const timeout = setTimeout(() => finish(null, 'Try a smaller scan or fewer movable objects.'), 45000);
    function finish(result, error) {
      clearTimeout(timeout);
      worker.terminate();
      pending = null;
      if (error) reject(new Error(error));
      else resolve(result);
    }
    pending = {action: data.action, cancel: () => finish(null)};
    worker.onmessage = ({data}) => finish(data.value, data.error);
    worker.onerror = () => finish(null, 'The studio worker could not run. Reload the page and try again.');
    try { worker.postMessage(data); }
    catch (error) { finish(null, error.message); }
  });
}

function describeTrial() {
  const hints = {
    robot: 'The workshop arm lowers, pushes the part and returns. Requires the original workshop layout.',
    push: 'An off-centre impulse pushes the selected movable object toward +X.',
    pull: 'Choose the tray or another support. It slides toward +X as a rigid body.',
    settle: 'Gravity acts on every movable object for three seconds.',
    quake: 'Horizontal shaking lasts two seconds, followed by one second of settling.',
    zero: 'Gravity turns off. A small nudge starts one movable object drifting.',
  };
  const mode = $('mode').value;
  const needsBody = !scene.objects.some(o => !o.physics.fixed && !(mode === 'pull' && o.id === active));
  const needsTarget = mode === 'push' && selected().physics.fixed;
  const wrongScene = mode === 'robot' && !scene.objects.some(o => o.id === 'part');
  $('hint').textContent = wrongScene ? 'Choose Robot workshop in the scene menu to run the arm trial.' :
    needsTarget ? 'Enable Movable in Body or select a movable object to push.' :
    needsBody ? 'Mark another object as movable to see how it responds.' : hints[mode];
  $('strength-wrap').hidden = mode === 'settle' || mode === 'robot';
  $('run').disabled = wrongScene || needsBody || needsTarget || pending?.action === 'trial';
}

function showObject(id) {
  if (comparing) return;
  active = id;
  if (!$('amber').hidden && isolated && !envelopes.some(o => o.id === id)) toggleEnvelope(false);
  const o = selected();
  view.select(id);
  if (isolated) { view.isolate(id); view.focus(id); }
  $('pick').value = id;
  $('name').value = o.name;
  $('kind').textContent = {capture:'Capture', selection:'Selection', import:'Proposal', authored:'Authored'}[o.source.kind];
  $('dimensions').textContent = o.size.map(n => +n.toFixed(3)).join(' × ') + ' m · ' +
    (o.geometry.type === 'mesh' ? (o.geometry.triangles.length/3).toLocaleString() + ' triangles' : o.geometry.type);
  $('source').textContent = [o.source.ref, o.source.sha256].filter(Boolean).join(' · SHA-256 ');
  point.forEach((key,i) => { $(key).value = +o.position[i].toFixed(6); });
  $('movable').checked = !o.physics.fixed;
  for (const key of ['color','roughness','metalness']) $(key).value = o.material[key];
  for (const key of ['mass','friction','restitution']) $(key).value = o.physics[key];
  const {conflicts, supported, support} = inspectPlacement(scene, o);
  $('placement').classList.toggle('warning', !!conflicts.length);
  $('placement').textContent = conflicts.length ? 'Bounds overlap ' + conflicts.slice(0,2).join(', ') + '. Use Place on top to clear them.' :
    supported ? 'Bounds rest on a surface.' : 'No support directly below. Place on top uses ' + support + '.';
  finishes.update();
  design.update();
  describeTrial();
  if (trial) describeMotion();
}

function stop() {
  cancelAnimationFrame(raf);
  raf = 0;
  $('play').textContent = 'Replay';
}

function clearTrial() {
  if (pending?.action === 'trial') pending.cancel();
  stop();
  if (trial) view.setPoses(scene.objects.map(({id, position, rotation}) => ({id, position, rotation})));
  trial = null;
  $('playback').hidden = true;
  $('envelope-panel').hidden = !envelopeDigest;
  $('run').textContent = 'Run trial';
  describeTrial();
}

function setIsolation(enabled) {
  isolated = enabled;
  $('solo').setAttribute('aria-pressed', String(enabled));
  $('solo').textContent = enabled ? 'Show all' : 'Isolate';
  view.isolate(enabled ? active : null);
  if (enabled) view.focus(active);
  else view.resetCamera();
}

let envelopes = [], envelopeDigest;
function toggleEnvelope(visible) {
  if (!view.setEnvelopes) return;
  view.setEnvelopes(visible ? envelopes : []);
  $('amber').hidden = !visible;
  $('envelope').textContent = visible ? 'Hide estimate' : 'Show estimate';
  $('envelope').setAttribute('aria-pressed', String(visible));
  if (visible) {
    const first = envelopes[0];
    $('estimate').textContent = 'Amber shows possible volume from ' + first.viewCount + ' masks, ' +
      first.parallaxDegrees.toFixed(1) + '° of parallax and ' + first.anchorCount +
      ' anchored cells for the first estimate. It stays outside saved geometry and trials.';
    showObject(first.id);
    if (!isolated) setIsolation(true);
    $('view').scrollIntoView({block:'nearest'});
  }
}
function prepareEnvelope(digest) {
  if (!view.setEnvelopes) return;
  envelopeDigest = digest;
  $('estimate').textContent = 'Amber shows where an object could fit its camera masks. The estimate stays outside saved geometry and trials.';
  $('envelope-panel').hidden = !digest;
  $('envelope-file').value = '';
  $('sidecar').hidden = sceneKey !== 'custom';
  envelopes = digest && sceneKey === 'rgb' ? readEnvelope(rgbEnvelope, scene, digest) : [];
  $('envelope').disabled = !envelopes.length;
  toggleEnvelope(false);
}

function compare(enabled) {
  if (enabled) {
    clearTrial();
    toggleEnvelope(false);
    if (isolated) setIsolation(false);
  }
  comparing = enabled;
  $('compare').textContent = enabled ? 'After' : 'Before';
  $('compare').setAttribute('aria-pressed', String(enabled));
  document.querySelectorAll('.workspace .panel,header .actions').forEach(panel => { panel.inert = enabled; });
  const shown = enabled ? original : scene;
  view.setScene(shown);
  view.select(enabled ? null : active);
  $('count').textContent = enabled ? 'Original' : scene.objects.length + (scene.objects.length===1?' object':' objects');
  status(enabled ? 'Original layout and lighting. Choose After to return to your edits.' : 'Proposed layout. Edits are active.');
}

function display(next, id, key, frame = false) {
  if (scene) clearTrial();
  scene = next;
  sceneKey = key;
  $('scene').value = key;
  $('pick').replaceChildren(...scene.objects.map(o => option(o.name, o.id)));
  $('count').textContent = scene.objects.length + (scene.objects.length === 1 ? ' object' : ' objects');
  const captured = scene.objects.some(o => [deskHash, rgbHash].includes(o.source.sha256));
  $('capture').hidden = !captured;
  $('method').textContent = key === 'rgb' ?
    'Four colour photos, lens calibration, a measured baseline and an up direction produced three proposals. Only 23 samples support the monitor. It covers about 3% of the monitor outline in a fifth view. The chair lacked support.' :
    key === 'desk' ? 'Four registered colour and depth views support 1,982 of 6,166 samples across four proposals. Only five samples support the book.' :
      'This edit references the Freiburg desk. Check each source before using the geometry.';
  $('undo').disabled = history.length === 0;
  $('compare').disabled = scene === original;
  $('retain-wrap').hidden = !!design.context() || scene === original;
  $('day').value = scene.lighting.day;
  for (const lamp of ['key','fill']) $(lamp).checked = scene.lighting[lamp];
  view.setScene(scene);
  prepareEnvelope(frame && key === 'rgb' ? rgbReport.sceneSha256 : null);
  if (frame || isolated) setIsolation(false);
  showObject(id);
}

function openScene(raw, key, message, context = null, originalRaw = raw) {
  const next = validateScene(raw);
  const base = originalRaw === raw ? next : validateScene(originalRaw);
  if (history.length && !window.confirm('Replace your edits? Save the scene first if you want to keep them.')) {
    $('scene').value = sceneKey;
    return false;
  }
  if (comparing) compare(false);
  history.length = 0;
  original = base;
  $('retain-original').checked = false;
  design.setContext(context);
  $('mode').value = key === 'workshop' ? 'robot' : 'push';
  display(next, next.objects[0].id, key, true);
  status(message);
  return true;
}

function commit(next, id = active, message = 'Layout updated. Trials use the latest edit.') {
  if (comparing) return;
  try {
    const clean = validateScene(next);
    if ($('mode').value === 'robot' && (scene.objects.length !== clean.objects.length ||
        clean.objects.some((o,i) => ['position','rotation','physics'].some(key =>
          JSON.stringify(o[key]) !== JSON.stringify(scene.objects[i][key]))))) {
      $('mode').value = 'push';
    }
    history.push({scene, active});
    // Bound undo memory when retaining per-vertex colour and position arrays.
    let vertices = 0;
    for (let i = history.length-1; i >= 0; i--) {
      for (const o of history[i].scene.objects) vertices += (o.geometry.vertices?.length ?? 0)/3;
      if (vertices > 450000 || history.length-i > 24) { history.splice(0,i+1); break; }
    }
    display(clean, id, sceneKey);
    status(message);
  } catch (e) { showObject(active); displayError(e); }
}
function change(patch) {
  const component = patch.material && design.component(active);
  commit({...scene, objects: scene.objects.map(o => o.id === active || (component && design.component(o.id) === component)
    ? {...o, ...patch} : o)});
}
function place(o) {
  try {
    const next = addObject(scene, o, selected());
    commit(next, next.objects.at(-1).id, 'Placed above the selected footprint. Check contact before running a trial.');
  } catch (e) { displayError(e); }
}

function updateShelf(index) {
  $('shelf').replaceChildren(...shelf.map((o,i) => option(o.name, i)));
  $('shelf').selectedIndex = index;
  $('library').hidden = !shelf.length;
  $('help-shelf').hidden = !!shelf.length;
}
function keep(objects) {
  // Share the scene mesh budget with the shelf to bound memory across many imports.
  const all = shelf.concat(objects);
  if (all.length > 160 || all.reduce((n,o) => n+(o.geometry.vertices?.length ?? 0)/3, 0) > 150000 ||
    all.reduce((n,o) => n+(o.geometry.triangles?.length ?? 0)/3, 0) > 240000) throw Error('The shelf is full. Forget a few objects first.');
  const index = shelf.length;
  shelf.push(...objects);
  updateShelf(index);
  status('Kept ' + objects.length + ' on the shelf for this tab. Switch scenes to reuse your selection.');
}

function describeMotion() {
  const info = trial.result.report.objects.find(o => o.id === active);
  $('motion').textContent = selected().name + ' · final displacement ' + info.displacementM.toFixed(3) +
    ' m · tilt change ' + info.tiltDeg.toFixed(1) + '° · ' + info.contacts + ' distinct contacts · ' + info.proxy + ' collider';
}
function seek(index) {
  const {fps, frames} = trial.result;
  view.setPoses(frames[index]);
  $('timeline').value = index;
  $('time').textContent = (index/fps).toFixed(2) + ' s';
}
function play() {
  const {frames, fps} = trial.result;
  const last = frames.length - 1;
  const current = +$('timeline').value;
  const start = performance.now() - 1000*(current === last ? 0 : current)/fps;
  $('play').textContent = 'Pause';
  function tick(now) {
    const index = Math.max(0,Math.min(last, Math.floor((now-start)*fps/1000)));
    seek(index);
    if (index === last) stop();
    else raf = requestAnimationFrame(tick);
  }
  raf = requestAnimationFrame(tick);
}
async function runTrial(replay = false) {
  clearTrial();
  toggleEnvelope(false);
  $('envelope-panel').hidden = true;
  if (isolated) setIsolation(false);
  const mode = $('mode').value;
  if (mode === 'robot') {
    if (!scene.objects.some(o => o.id === 'part')) return status('Choose the original robot workshop.', true);
    showObject('part');
  }
  const options = {mode, strength: mode === 'robot' || mode === 'settle' ? 1 : +$('strength').value, selectedId: active};
  $('run').disabled = true;
  $('run').textContent = 'Solving…';
  status(replay ? 'Recomputing from saved inputs…' : 'Computing three seconds of motion…');
  try {
    const result = await work({action:'trial', scene, options});
    if (!result) return;
    trial = {result, options};
    const {report, frames} = result;
    $('result').textContent = report.moved + ' moved ≥1 cm · ' + report.toppled + ' tilted ≥60° · ' + report.contactPairs + ' contact pairs';
    if (mode === 'robot') {
      const {contact, firstContactSeconds} = report.trial;
      $('result').textContent += contact ? ' · Pad contact at ' + firstContactSeconds.toFixed(2) + ' s' : ' · No pad contact';
    }
    $('timeline').max = frames.length - 1;
    $('playback').hidden = false;
    describeMotion();
    status((replay ? 'Recomputed from saved inputs. ' : 'Trial preview. ') +
      'Exports use the edited layout until you keep a frame.');
    $('view').scrollIntoView({block:'nearest'});
    seek(0);
    if (matchMedia('(prefers-reduced-motion: reduce)').matches) seek(frames.length - 1);
    else play();
  } catch (e) { $('envelope-panel').hidden = !envelopeDigest; displayError(e); }
  finally { $('run').textContent = 'Run trial'; describeTrial(); }
}

function chooseFile(file) {
  scanFile = file;
  $('scan').hidden = !file || /\.json$/i.test(file.name);
  $('scan').disabled = $('scan').hidden;
  $('load').disabled = $('collect').disabled = !file;
  $('file-status').textContent = '';
}
function dialog(file) {
  $('file').value = '';
  $('incoming').hidden = !file;
  if (file) $('incoming').textContent = 'From Arrange a room · ' + file.name;
  chooseFile(file);
  $('open').showModal();
}
async function readFile(event) {
  event.preventDefault();
  const epoch = ++loadEpoch;
  const file = scanFile;
  if (!file) return;
  $('file-status').textContent = 'Preparing objects…';
  $('load').disabled = $('collect').disabled = $('file').disabled = true;
  try {
    let raw, message, digest, context, base;
    if (/\.json$/i.test(file.name)) {
      if (file.size > MAX_SCENE_BYTES) throw Error('Scene files must be at most 32 MiB.');
      const bytes = await file.arrayBuffer();
      raw = JSON.parse(new TextDecoder().decode(bytes));
      if (raw?.schema === 'brainsnn.object-scene.v1' && Array.isArray(raw.objects) &&
          raw.objects.some(o => o?.source?.kind === 'capture')) {
        const hash = await crypto.subtle.digest('SHA-256', bytes);
        digest = Array.from(new Uint8Array(hash), b => b.toString(16).padStart(2,'0')).join('');
      }
      if (raw?.schema === 'brainsnn.object-trial.v1') {
        const {scene: saved, options} = await readTrialInputs(raw);
        if (epoch !== loadEpoch) return;
        if (event.submitter === $('collect')) keep(saved.objects);
        else if (openScene(saved, 'custom', 'Trial inputs loaded.')) {
          $('mode').value = options.mode;
          $('strength').value = options.strength;
          $('strength-value').textContent = options.strength.toFixed(1) + '×';
          showObject(options.selectedId);
          void runTrial(true);
        }
        $('open').close();
        return;
      }
      const converted = await design.importScene(raw, bytes);
      if (epoch !== loadEpoch) return;
      if (converted) {
        ({scene: raw, context, original: base} = converted);
        digest = null;
      } else if (raw?.schema === 'brainsnn.object-scene.v1' && raw.comparisonSource) {
        base = raw.comparisonSource;
      }
      message = context ? 'Room loaded. Select a wall or floor to try a finish. Check measurements independently.' :
        'Scene loaded. Source IDs are supplied by the file. Check collision shapes before simulating.';
    } else {
      const result = await work({action:'scan', file, options:{metresPerUnit: +$('scale').value, gap: +$('gap').value}});
      if (!result) return;
      raw = result.scene;
      const {objectCount, surfacePoints, totalPoints, floorDetected, largestRegionPoints} = result.report;
      message = objectCount + ' proposals from ' + surfacePoints.toLocaleString() + ' of ' + totalPoints.toLocaleString() +
        ' samples. ' + (floorDetected ? 'Floor estimated.' : 'No floor detected.') + ' Review scale and grouping.';
      if (largestRegionPoints > .9*surfacePoints && !/\.brainobject$/i.test(file.name))
        message += ' One region contains over 90% of the points. Try a smaller gap or select objects in Arrange a room.';
    }
    if (epoch !== loadEpoch) return;
    const clean = validateScene(raw);
    if (event.submitter === $('collect')) keep(clean.objects);
    else if (openScene(clean, 'custom', message, context, base) && digest) prepareEnvelope(digest);
    $('open').close();
  } catch (e) {
    if (epoch === loadEpoch) $('file-status').textContent = e.message;
  } finally {
    if (epoch === loadEpoch) $('load').disabled = $('collect').disabled = $('file').disabled = false;
  }
}

function example(key) {
  if (key === 'rgb') {
    openScene(rgb, key, 'Four calibrated photos · Inspect three partial meshes. Compare with Desk · RGB-D to see what depth adds.');
  } else if (key === 'desk') {
    openScene(desk, key, 'Real RGB-D capture · inspect four partial shapes. Enable Movable in Body to test one.');
  } else {
    openScene(key === 'workshop' ? robotWorkshop() : livingRoom(), key,
      'Practice scene · Select an object to edit it, or run a trial to see what moves.');
  }
}

function bindControls() {
  $('compare').onclick = () => compare(!comparing);
  $('envelope').onclick = () => toggleEnvelope($('amber').hidden);
  $('envelope-file').onchange = async e => {
    const file = e.target.files[0], expected = scene;
    toggleEnvelope(false);
    envelopes = [];
    $('envelope').disabled = true;
    if (!file) return;
    try {
      if (file.size > MAX_SCENE_BYTES) throw Error('Mask envelopes must be at most 32 MiB.');
      const parsed = JSON.parse(await file.text());
      if (file !== $('envelope-file').files[0] || scene !== expected || trial || pending) return;
      envelopes = readEnvelope(parsed, scene, envelopeDigest);
      if (!envelopes.length) throw Error('No object had enough independent mask evidence.');
      $('envelope').disabled = false;
      toggleEnvelope(true);
    } catch (e) { displayError(e); }
  };
  let exposure = 0;
  $('next-photo').onclick = () => {
    exposure = (exposure + 1) % 4;
    $('exposure').src = './examples/semantic-room/view-' + exposure + '.jpg';
    $('next-photo').textContent = 'Photo ' + (exposure + 1) + ' of 4 →';
  };
  $('scene').onchange = e => example(e.target.value);
  $('pick').onchange = e => showObject(e.target.value);
  $('undo').onclick = () => {
    const old = history.pop();
    display(old.scene, old.active, sceneKey);
    status('Previous edit restored.');
  };
  $('solo').onclick = () => setIsolation(!isolated);
  $('focus').onclick = () => view.focus(active);
  $('reset').onclick = () => setIsolation(false);
  $('name').onchange = e => change({name:e.target.value.trim()});
  point.forEach((key,i) => {
    $(key).onchange = e => {
      const position = [...selected().position];
      position[i] = e.target.valueAsNumber;
      change({position});
    };
  });
  for (const key of ['color','roughness','metalness']) {
    $(key).onchange = e => change({material:{...selected().material, [key]:key === 'color' ? e.target.value : e.target.valueAsNumber}});
  }
  for (const key of ['mass','friction','restitution']) {
    $(key).onchange = e => change({physics:{...selected().physics, [key]:e.target.valueAsNumber}});
  }
  $('movable').onchange = e => change({physics:{...selected().physics, fixed:!e.target.checked}});
  $('cw').onclick = () => change({rotation:yawBy(selected().rotation, -15)});
  $('ccw').onclick = () => change({rotation:yawBy(selected().rotation, 15)});
  $('snap').onclick = () => {
    const [x,,z] = selected().position;
    change({position:[x, inspectPlacement(scene, selected()).y, z]});
  };
  $('remove').onclick = () => {
    const objects = scene.objects.filter(o => o.id !== active);
    const lighting = {...scene.lighting};
    if (lighting.fillObject === active) delete lighting.fillObject;
    commit({...scene, objects, lighting}, objects[0].id);
  };
  $('copy').onclick = () => place({...selected(), name:selected().name.slice(0,95) + ' copy'});
  $('keep').onclick = () => { try { keep([selected()]); } catch (e) { displayError(e); } };
  $('forget').onclick = () => { shelf.splice(+$('shelf').value, 1); updateShelf(0); };
  $('place').onclick = () => place(shelf[+$('shelf').value]);
  const lights = () => ({...scene.lighting, day:+$('day').value, key:$('key').checked, fill:$('fill').checked});
  $('day').oninput = () => view.setLighting(lights());
  for (const key of ['day','key','fill']) $(key).onchange = () => commit({...scene, lighting:lights()}, active, 'Lighting updated.');
  $('mode').onchange = () => {
    clearTrial();
    const tray = scene.objects.find(o => o.id === 'tray');
    if ($('mode').value === 'robot' && scene.objects.some(o => o.id === 'part')) showObject('part');
    if ($('mode').value === 'pull' && tray) showObject(tray.id);
    if ($('mode').value === 'push' && selected().physics.fixed) {
      const movable = scene.objects.find(o => !o.physics.fixed);
      if (movable) showObject(movable.id);
    }
    status('Trial settings updated.');
  };
  $('strength').oninput = e => {
    clearTrial();
    $('strength-value').textContent = Number(e.target.value).toFixed(1) + '×';
  };
  $('run').onclick = () => runTrial();
  $('timeline').oninput = e => { stop(); seek(+e.target.value); };
  $('play').onclick = () => raf ? stop() : play();
  $('restore').onclick = () => { clearTrial(); status('Restored the original layout.'); };
  $('apply').onclick = () => {
    try { commit(applyFrame(scene, trial.result.frames[+$('timeline').value]), active, 'Trial frame kept as an edit.'); }
    catch (e) { displayError(e); }
  };
  $('save').onclick = () => {
    const roomDesign = design.context();
    const output = roomDesign ? {...scene,roomDesign} : $('retain-original').checked && scene!==original ?
      {...scene,comparisonSource:original} : scene;
    if (new Blob([JSON.stringify(output)]).size > MAX_SCENE_BYTES) {
      return status('This scene exceeds the 32 MiB reopen limit. Omit the original or reduce the mesh count and save again.',true);
    }
    save('brainsnn-scene.json',output);
  };
  $('asset').onclick = () => save('brainsnn-object.json', validateScene({...scene, title:selected().name,
    lighting:undefined, objects:[selected()]}));
  $('report').onclick = async () => {
    try { save('brainsnn-trial.json', await trialRecord(scene, trial.options, trial.result)); }
    catch (e) { displayError(e); }
  };
  $('glb').onclick = async () => {
    $('glb').disabled = true;
    try { save('brainsnn-scene.glb', await exporter(scene), 'model/gltf-binary'); }
    catch (e) { displayError(e); }
    finally { $('glb').disabled = false; }
  };
  $('import').onclick = () => {
    if (pending?.action === 'trial') clearTrial();
    if (trial) stop();
    dialog();
  };
  $('close').onclick = () => $('open').close();
  $('open').onclose = () => {
    loadEpoch++;
    if (pending?.action === 'scan') pending.cancel();
    scanFile = null;
    $('file').disabled = false;
  };
  $('file').onchange = () => { $('incoming').hidden = true; chooseFile($('file').files[0]); };
  $('open-form').onsubmit = readFile;
}

// The viewer sends the original local file over an ephemeral same-origin channel.
// The receiving tab still requires an explicit scale and import action.
function receiveScan() {
  const id = location.hash.slice(1);
  if (!/^scan-[0-9a-f-]{36}$/.test(id) || !window.BroadcastChannel) return;
  window.history.replaceState(null, '', location.pathname);
  const channel = new BroadcastChannel(id);
  const timeout = setTimeout(() => {
    channel.close();
    status('The viewer connection expired. Use Open a file to select your scan.', true);
  }, 15000);
  channel.onmessage = ({data}) => {
    if (!(data instanceof File)) return;
    clearTimeout(timeout);
    channel.close();
    dialog(data);
  };
  channel.postMessage('ready');
}

async function start() {
  const renderer = await import('./object-renderer.js');
  exporter = renderer.exportObjectGLB;
  try {
    view = renderer.createObjectRenderer($('view'), {onSelect:showObject});
  } catch {
    view = createObjectPlan($('view'), {onSelect:showObject});
    $('gesture').textContent = 'Plan view · WebGL unavailable · Showing object bounds';
    document.querySelector('.light').hidden = true;
  }
  design = mountRoomDesign({root:$('room-design'),getState,openScene,commit,save,status,showObject});
  finishes = mountFinishes({getState,design,commit,showObject});
  bindControls();
  example(['#desk', '#rgb', '#workshop'].includes(location.hash) ? location.hash.slice(1) : 'living');
  receiveScan();
}
start().catch(displayError);
