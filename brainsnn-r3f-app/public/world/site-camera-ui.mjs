import {
  MAX_CAMERA_EVIDENCE_BYTES, WALDO_CLASSES, cameraBoxAnchor, evaluateCameraZone, parseCameraEvidence,
  registerCameraZone, validateCameraZone,
} from './site-camera-zones.mjs';
import {sha256} from './operational-twin.mjs';
import {mountCameraProcessing} from './site-camera-processing.mjs';

const exampleBundle = new URL('./fixtures/site-camera-example.json', import.meta.url);
const exampleZone = new URL('./fixtures/site-camera-zone.json', import.meta.url);
const maxZoneBytes = 32 * 1024;
const svgNamespace = 'http://www.w3.org/2000/svg';
const percent = score => (score * 100).toFixed(1) + '%';
const svg = (tag, attributes) => {
  const node = document.createElementNS(svgNamespace, tag);
  for (const [key, value] of Object.entries(attributes)) node.setAttribute(key, String(value));
  return node;
};
const friendly = {LightVehicle:'Light vehicle', UPole:'Utility pole', Gastank:'Storage tank', Digger:'Excavator', Solarpanels:'Solar panels'};
const label = name => friendly[name] ?? name;

export function mountSiteCamera({host, baseline, download, isCurrent, onDraft, onInvalidateDraft, cameraMode, loadExample}) {
  const root = document.createElement('details');
  root.className = 'site-camera';
  root.dataset.siteCamera = '';
  root.open = cameraMode;
  root.innerHTML = `<summary>Review a delivery bay</summary>
    <p>Check a fixed camera frame against a work area before deciding whether to hold a delivery.</p>
    <p><a href="/world/?open=dock-replay" target="_blank" rel="noopener">Track forklifts and pallets in 3D</a> using a calibrated camera and a local clip.</p>
    <div class="ws-files"><label>Camera observations JSON<input type="file" data-sc-file="bundle" accept=".json,application/json"></label>
      <button type="button" data-sc-action="example">Open authored bay example</button></div>
    <div data-sc-processing></div>
    <output class="sc-message" data-sc-message role="status" aria-live="polite"></output>
    <div data-sc-body hidden>
      <div class="sc-frame-info"><label>Camera frame<select data-sc-frame></select></label><p data-sc-source></p></div>
      <figure class="sc-figure">
        <div class="sc-frame-box"><img alt="Fixed camera frame used for this review" data-sc-image><svg data-sc-overlay aria-hidden="true" preserveAspectRatio="none"></svg></div>
        <figcaption data-sc-caption></figcaption>
      </figure>
      <details class="sc-detections"><summary>Frame evidence</summary><p data-sc-model></p>
        <ul data-sc-detections></ul><button type="button" data-sc-action="observations">Download observations JSON</button></details>
      <details data-sc-setup><summary>Set up the camera zone</summary>
        <p>Use one fixed view. After the camera moves, give the capture a new view ID and draw the zone again.</p>
        <div class="ws-files"><label>Saved camera zone<input type="file" accept=".json,application/json" data-sc-file="zone"></label>
          <button type="button" data-sc-action="draw">Draw a new zone</button>
          <button type="button" data-sc-action="edit-zone" hidden>Edit this zone</button>
          <button type="button" data-sc-action="export-zone" disabled>Download zone</button></div>
        <div class="sc-editor" data-sc-editor hidden>
          <div class="ws-grid"><label>Scheduled work area<select data-sc-area></select></label>
            <label>Minimum detection score<input type="number" data-sc-threshold min="0" max="1" step="any" value="0.5" required></label></div>
          <label>Point tested against the zone<select data-sc-anchor>
            <option value="bottom-center">Bottom centre of the box</option><option value="box-center">Centre of the box</option></select></label>
          <p>A detection counts when this point falls inside the outline. Check the choice against labelled frames from this camera.</p>
          <fieldset><legend>Object classes to flag</legend><div class="sc-classes" data-sc-classes></div></fieldset>
          <p>Tap at least three corners on the frame, in order around the bay.</p>
          <div class="sc-corners"><label>Horizontal (%)<input data-sc-point-x type="number" min="0" max="100" step="any"></label>
            <label>Vertical (%)<input data-sc-point-y type="number" min="0" max="100" step="any"></label>
            <button type="button" data-sc-action="point">Add corner</button></div>
          <output data-sc-points></output><div class="sc-actions">
            <button type="button" data-sc-action="undo">Undo corner</button>
            <button type="button" data-sc-action="save-zone">Save zone in this session</button>
            <button type="button" data-sc-action="cancel">Cancel drawing</button></div>
        </div>
      </details>
      <div class="sc-result"><strong data-sc-outcome></strong><p data-sc-explanation></p><p data-sc-anchor-readout hidden></p></div>
      <div data-sc-review hidden>
        <div class="ws-grid"><label>Linked activity<select data-sc-activity></select></label>
          <label>Reviewer name<input data-sc-reviewer type="text" maxlength="80" autocomplete="off"></label></div>
        <div class="sc-actions"><button type="button" data-sc-action="accept">Confirm sighting</button><button type="button" data-sc-action="dismiss">Dismiss sighting</button></div>
        <p data-sc-decision></p>
        <div class="sc-actions" data-sc-after-review hidden><button type="button" data-sc-action="receipt">Download review receipt</button>
          <button type="button" data-sc-action="draft-hold">Draft simulated hold</button>
          <button type="button" data-sc-action="draft-report">Draft field report</button>
          <button type="button" data-sc-action="route" hidden>Compare delivery routes on map</button>
          <a href="/world/index.html?bayRoute=1" target="_blank" rel="noopener" data-sc-map-link hidden>Open map to import this receipt</a>
          <button type="button" data-sc-action="reconsider">Review again</button></div>
      </div>
    </div>`;
  host.replaceChildren(root);
  const query = selector => root.querySelector(selector);
  const control = key => query(`[data-sc-action="${key}"]`);
  const node = key => query(`[data-sc-${key}]`);
  const areas = new Set(baseline.activities.map(activity => activity.zone));
  node('area').replaceChildren(...Array.from(areas, name => new Option(name, name)));
  for (const name of WALDO_CLASSES) {
    const wrapper = document.createElement('label');
    const input = document.createElement('input');
    input.type = 'checkbox';
    input.value = name;
    wrapper.append(input, document.createTextNode(label(name)));
    node('classes').append(wrapper);
  }

  const controller = new AbortController();
  const live = () => !controller.signal.aborted && isCurrent();
  let bundle = null, zone = null, result = null, receipt = null, draftPoints = null;
  let loading = false, reading = 0, reviewVersion = 0;
  const frame = () => bundle?.frames[Number(node('frame').value) || 0];

  function message(text, error = false) {
    node('message').textContent = text;
    node('message').classList.toggle('error', error);
  }

  function forgetReview() {
    receipt = null;
    reviewVersion++;
    onInvalidateDraft();
    node('decision').textContent = '';
    node('after-review').hidden = true;
  }

  function drawOverlay() {
    const overlay = node('overlay'), current = frame();
    overlay.replaceChildren();
    if (!current) return;
    const {width, height} = current.image;
    overlay.setAttribute('viewBox', `0 0 ${width} ${height}`);
    const vertices = draftPoints ?? zone?.polygon ?? [];
    const points = vertices.map(([x, y]) => `${x * width},${y * height}`).join(' ');
    if (vertices.length > 1) overlay.append(svg(draftPoints ? 'polyline' : 'polygon', {points, class:'sc-outline'}));
    for (const detection of current.detections) {
      const [left, top, right, bottom] = detection.box;
      const matched = result?.matches.includes(detection) ?? false;
      const box = svg('rect', {x:left * width, y:top * height, width:(right-left)*width, height:(bottom-top)*height,
        'data-sc-box':'','data-matched':matched});
      const title = svg('title',{});
      title.textContent = `${label(detection.label)} · ${percent(detection.score)}`;
      box.append(title);
      overlay.append(box);
      if (matched) {
        const [x, y] = cameraBoxAnchor(detection.box, zone.anchor);
        overlay.append(svg('circle', {class:'sc-hit', cx:x*width, cy:y*height, r:Math.max(width,height)/170}));
      }
    }
    if (draftPoints) for (const [x,y] of vertices) {
      overlay.append(svg('circle',{class:'sc-corner',cx:x*width,cy:y*height,r:Math.max(width,height)/130}));
    }
    overlay.classList.toggle('sc-drawing', Boolean(draftPoints));
  }

  function render() {
    node('body').hidden = !bundle;
    if (!bundle) return;
    const current = frame();
    const authored = bundle.source.kind === 'authored';
    const image = node('image');
    if (image.dataset.sha !== current.image.sha256) {
      image.src = 'data:image/jpeg;base64,' + current.image.base64;
      image.dataset.sha = current.image.sha256;
    }
    node('source').textContent = `${authored ? 'Authored example' : 'Camera observation'} · ${bundle.cameraId} / ${bundle.viewId} · ${bundle.visitId}`;
    const sampling = bundle.source.kind === 'video'
      ? ` · Requested sample interval ${bundle.sampling.intervalSeconds} s, up to ${bundle.sampling.maxFrames} frames` : '';
    node('caption').textContent = `${current.capturedAtUtc} · ${bundle.source.name} · ${current.detections.length} detection(s)${sampling}`;
    node('editor').hidden = !draftPoints;
    node('frame').disabled = Boolean(draftPoints);
    control('draw').disabled = Boolean(draftPoints);
    control('edit-zone').hidden = !zone || Boolean(draftPoints);
    control('export-zone').disabled = !zone || Boolean(draftPoints);
    if (draftPoints) {
      node('points').textContent = `${draftPoints.length} of 32 corners` + (draftPoints.length ? ' · ' +
        draftPoints.map(([x,y])=>`(${(100*x).toFixed(1)}%, ${(100*y).toFixed(1)}%)`).join(' ') : '');
      control('undo').disabled = !draftPoints.length;
      control('save-zone').disabled = draftPoints.length < 3;
    }
    result = zone && !draftPoints ? evaluateCameraZone(bundle, current.id, zone) : null;
    const anchorReadout = node('anchor-readout');
    anchorReadout.hidden = !result;
    anchorReadout.dataset.anchor = result ? (zone.anchor ?? 'bottom-center') : '';
    if (result) anchorReadout.textContent = 'Zone uses the ' + (zone.anchor === 'box-center' ? 'centre' : 'bottom centre') + ' of each detection box.';
    drawOverlay();
    const candidate = result?.status === 'occupied-candidate';
    const matching = new Set(result?.matches);
    if (node('detections').parentElement.open) {
      node('detections').replaceChildren(...current.detections.map(detection=>{
        const item = document.createElement('li');
        item.textContent = label(detection.label) + ' · ' + percent(detection.score) + (matching.has(detection) ? ' · in zone' : '');
        return item;
      }));
      node('model').textContent = authored ? 'Authored boxes for this rehearsal.' :
        bundle.model.id + ' · ' + bundle.model.variant + ' · ' + bundle.model.provider;
    }
    const outcome = node('outcome');
    outcome.dataset.state = result?.status ?? 'unregistered';
    outcome.textContent = candidate ? 'Possible occupancy' : result ? 'Occupancy unknown' : 'Set up a camera zone';
    const first = result?.matches[0];
    node('explanation').textContent = candidate
      ? `${zone.zoneName} · ${label(first.label)} ${percent(first.score)}${matching.size > 1 ? ' and ' + (matching.size-1) + ' more in zone' : ''}. Review the image before using this sighting.`
      : result ? `${zone.zoneName} · No qualifying detection in the zone. The frame cannot establish clearance.`
      : 'Draw a zone for a scheduled work area or import a saved zone for this camera view.';
    node('review').hidden = !candidate;
    renderReviewControls();
  }

  function workspaceRoute() {
    try {
      for (const owner of [window, window.parent]) if (typeof owner.brainsnnWorkspace?.compareDeliveryBay === 'function') return owner.brainsnnWorkspace.compareDeliveryBay;
    } catch { /* Standalone and cross-origin workbenches use the receipt file. */ }
    return null;
  }

  function renderReviewControls() {
    control('accept').disabled = control('dismiss').disabled = !node('reviewer').value.trim() || !node('activity').value || Boolean(receipt);
    node('after-review').hidden = !receipt;
    control('draft-hold').disabled = receipt?.decision !== 'confirmed';
    control('draft-report').disabled = bundle?.source.kind === 'authored' || receipt?.decision !== 'confirmed';
    const routeAvailable = receipt?.decision === 'confirmed';
    const workspace = routeAvailable && workspaceRoute();
    control('route').hidden = !workspace;
    node('map-link').hidden = !routeAvailable || !!workspace;
  }

  function linkActivities() {
    node('activity').replaceChildren(...baseline.activities.filter(a=>a.zone === zone?.zoneName)
      .map(a=>new Option(a.name, a.id)));
  }

  function checkArea(verified) {
    if (!areas.has(verified.zoneName)) throw Error('This zone has no matching work area on the open schedule.');
    return verified;
  }

  function install(data, registered = null) {
    forgetReview();
    bundle = data;
    zone = registered;
    draftPoints = null;
    node('reviewer').value = '';
    node('frame').replaceChildren(...data.frames.map((item, i) => new Option(`${i+1} · ${item.capturedAtUtc}`, String(i))));
    node('frame').value = '0';
    node('setup').open = !zone;
    linkActivities();
    render();
  }

  async function readFile(file, limit) {
    if (file.size > limit) throw Error(`File exceeds the ${Math.round(limit / 1024)} KiB limit.`);
    return new TextDecoder('utf-8',{fatal:true}).decode(await file.arrayBuffer());
  }

  let stopProcessing;
  function mountProcessing() {
    stopProcessing?.();
    stopProcessing = mountCameraProcessing({host:node('processing'), onEvidence:text=>load('worker',text)});
  }

  async function load(kind, file) {
    if (kind !== 'worker') mountProcessing();
    const ticket = ++reading;
    const previousZone = zone;
    forgetReview();
    if (kind !== 'zone') {
      bundle = null;
      node('frame').replaceChildren();
      node('image').removeAttribute('src');
      delete node('image').dataset.sha;
    }
    zone = null;
    draftPoints = null;
    result = null;
    loading = true;
    linkActivities();
    render();
    message('Checking the camera evidence…');
    try {
      if (kind === 'zone') {
        if (!bundle) throw Error('Open a camera observations file first.');
        const fixed = checkArea(validateCameraZone(JSON.parse(await readFile(file, maxZoneBytes)), bundle));
        if (!live() || ticket !== reading) return;
        zone = fixed;
        node('setup').open = false;
        linkActivities();
      } else {
        let source, preset;
        if (kind === 'example') {
          const responses = await Promise.all([exampleBundle, exampleZone].map(url=>fetch(url, {signal:controller.signal})));
          if (responses.some(r=>!r.ok)) throw Error('Could not load the authored bay example.');
          [source, preset] = await Promise.all(responses.map(r=>r.text()));
        } else source = kind === 'worker' ? file : await readFile(file, MAX_CAMERA_EVIDENCE_BYTES);
        const parsed = await parseCameraEvidence(source);
        if (!live() || ticket !== reading) return;
        let fixed = null;
        if (preset && areas.has(JSON.parse(preset).zoneName)) {
          fixed = checkArea(validateCameraZone(JSON.parse(preset), parsed));
        } else if (!preset && previousZone) {
          // A saved calibration is reusable across visits only to its registered fixed view.
          try { fixed = checkArea(validateCameraZone(previousZone, parsed)); } catch { /* Require a new registration. */ }
        }
        install(parsed, fixed);
      }
      message(kind === 'example' ? 'Authored frames and labelled boxes. This example supports simulated holds.'
        : kind === 'zone' ? 'Camera registration opened.' : 'Frame hashes checked. Inspect the camera view and work area.');
    } catch (error) {
      if (live() && ticket === reading) message(error.message, true);
      if (kind === 'worker') throw error;
    } finally {
      if (live() && ticket === reading) { loading = false; render(); }
    }
  }

  function beginDrawing(editExisting) {
    stopProcessing?.cancelPending?.();
    forgetReview();
    node('frame').value = '0';
    node('setup').open = true;
    draftPoints = editExisting ? zone.polygon.map(point=>[...point]) : [];
    if (zone) node('area').value = zone.zoneName;
    node('threshold').min = bundle.model.minScore;
    node('threshold').value = zone?.threshold ?? Math.max(0.5, bundle.model.minScore);
    node('anchor').value = zone?.anchor ?? 'bottom-center';
    for (const input of node('classes').querySelectorAll('input')) input.checked = (zone?.classes ?? ['Truck']).includes(input.value);
    message(editExisting ? 'Check the existing corners on the first frame. Save to register your settings to this view.' :
      'Draw the boundary on the first frame or add corners by percentage. Top left is 0%, 0%.');
    render();
  }

  function addCorner(x, y) {
    if (!draftPoints) return;
    if (draftPoints.length >= 32) throw Error('Use up to 32 corners.');
    if (![x,y].every(n=>Number.isFinite(n) && n >= 0 && n <= 1)) throw Error('Enter two coordinates from 0 to 100 percent.');
    draftPoints.push([x, y]);
    render();
  }

  async function decide(decision) {
    if (receipt || result?.status !== 'occupied-candidate') return;
    const reviewer = node('reviewer').value.trim();
    if (!reviewer || /[\u0000-\u001f\u007f]/u.test(reviewer)) throw Error('Enter a reviewer name.');
    const activity = baseline.activities.find(a=>a.id === node('activity').value && a.zone === zone.zoneName);
    if (!activity) throw Error('Choose an activity in this work area.');
    const version = ++reviewVersion;
    const checkedFrame = frame();
    const data = {schema:'brainsnn.site-camera-review.v1', decision, reviewer, reviewedAtUtc:new Date().toISOString(),
      activityId:activity.id, activityName:activity.name, sceneBinding:baseline.binding,
      cameraId:bundle.cameraId, viewId:bundle.viewId, visitId:bundle.visitId, source:bundle.source,
      sampling:bundle.sampling, model:bundle.model,
      frame:checkedFrame, zone, candidate:{status:result.status,matches:result.matches}};
    data.scheduleSha256 = await sha256(JSON.stringify(baseline));
    const receiptSha256 = await sha256(JSON.stringify(data));
    if (!live() || version !== reviewVersion) return;
    receipt = {...data, receiptSha256};
    node('decision').textContent = decision === 'confirmed'
      ? 'Sighting confirmed for this frame. Keep the receipt with the schedule replay to retain the image and its review.'
      : 'Sighting dismissed. The schedule is unchanged.';
    render();
  }

  root.addEventListener('click', async event => {
    if (!live()) return;
    const key = event.target.closest('[data-sc-action]')?.dataset.scAction;
    if (!key) return;
    try {
      if (key === 'example') { await load('example'); return; }
      if (!bundle || loading) return;
      if (key === 'draw' || (key === 'edit-zone' && zone)) beginDrawing(key === 'edit-zone');
      else if (key === 'point') addCorner(node('point-x').valueAsNumber/100, node('point-y').valueAsNumber/100);
      else if (key === 'undo') { draftPoints.pop(); render(); }
      else if (key === 'cancel') { draftPoints = null; render(); message('Drawing cancelled.'); }
      else if (key === 'save-zone') {
        const classes = Array.from(node('classes').querySelectorAll('input:checked'), input=>input.value);
        const fixed = registerCameraZone(bundle, frame().id, {zoneName:node('area').value, polygon:draftPoints,
          classes, threshold:node('threshold').valueAsNumber, anchor:node('anchor').value});
        zone = checkArea(fixed);
        draftPoints = null;
        linkActivities();
        render();
        message('Zone registered to this camera view. Download the zone to reuse it.');
      } else if (key === 'export-zone' && zone) download('site-camera-zone.json', JSON.stringify(zone), 'application/json');
      else if (key === 'observations') download('site-camera-observations.json', JSON.stringify(bundle), 'application/json');
      else if (key === 'accept' || key === 'dismiss') await decide(key === 'accept' ? 'confirmed' : 'dismissed');
      else if (key === 'receipt' && receipt) download('site-camera-review-' + receipt.receiptSha256.slice(0,12) + '.json', JSON.stringify(receipt), 'application/json');
      else if (key === 'route' && receipt?.decision === 'confirmed') {
        const open = workspaceRoute();
        if (open) await open(receipt);
      }
      else if (key === 'reconsider' && receipt) { forgetReview(); renderReviewControls(); }
      else if ((key === 'draft-hold' || key === 'draft-report') && receipt?.decision === 'confirmed') {
        if (key === 'draft-report' && bundle.source.kind === 'authored') throw Error('Authored examples support simulation only.');
        onDraft(key === 'draft-hold' ? 'hold' : 'observe', receipt);
        message('Event form prepared. Review its time and details, then choose Record event.');
      }
    } catch (error) { if (live()) message(error.message, true); }
  }, {signal:controller.signal});
  query('.sc-detections').addEventListener('toggle',()=>{ if (live() && bundle) render(); }, {signal:controller.signal});

  node('overlay').addEventListener('click', event=>{
    if (!live() || !draftPoints || loading) return;
    try {
      const rect = node('overlay').getBoundingClientRect();
      addCorner((event.clientX-rect.left)/rect.width, (event.clientY-rect.top)/rect.height);
    } catch (error) { message(error.message,true); }
  }, {signal:controller.signal});
  root.addEventListener('change', event=>{
    if (!live()) return;
    const input = event.target;
    if (input.dataset.scFile && input.files?.length) {
      const file = input.files[0]; input.value = ''; void load(input.dataset.scFile, file);
    } else if (input === node('frame') || input === node('activity')) {
      stopProcessing?.cancelPending?.();
      forgetReview(); render();
    }
  }, {signal:controller.signal});
  node('reviewer').addEventListener('input', ()=>{ if (live()) { forgetReview(); renderReviewControls(); } }, {signal:controller.signal});

  if (loadExample) void load('example').then(()=>{
    if (live() && bundle) root.scrollIntoView({block:'start'});
  });
  else mountProcessing();
  return () => { reading++; reviewVersion++; stopProcessing?.(); controller.abort(); root.remove(); };
}
