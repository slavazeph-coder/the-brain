// This is a local report reader. It never promotes the report to a trusted map.
import {SHA, hashBytes} from './layer-preview.mjs';
import {inspectStereoPhoto} from './stereo-photo.mjs';

const lenses = {supplied: 'Supplied lens', heuristic: 'Default lens', estimated: 'Estimated lens', recovery: 'Extra features'};
const tracks = {consistent: 'Consistent', conflicting: 'Conflict', 'insufficient-support': 'Too little evidence'};
const references = {'physical-readings': 'Entered field readings', 'synthetic-fixture': 'Authored test'};
const up = {'declared-base-up': 'declared base', 'annotated-geometry': 'marked geometry',
  'seed-camera-minus-y': 'initial camera'};
const count = (value, max = Number.MAX_SAFE_INTEGER) => Number.isSafeInteger(value) && value >= 0 && value <= max;
const valueOrNull = value => value === null || (Number.isFinite(value) && value >= 0);
const message = v => typeof v === 'string' && v.length <= 2048;
const named = (labels, key) => typeof key === 'string' && Object.hasOwn(labels, key);

export function readCheckedReport(doc) {
  if (doc?.schema !== 'brainsnn.slamer-checked.v1' || typeof doc.captureSha256 !== 'string' ||
      !SHA.test(doc.captureSha256) || !['held','review'].includes(doc.status) ||
      !Array.isArray(doc.reasons) || doc.reasons.length > 64 || !doc.reasons.every(message) ||
      !Array.isArray(doc.attempts) || !doc.attempts.length || doc.attempts.length > 4) {
    throw Error('Choose a SLAMer checked.json report with a valid capture identifier.');
  }
  const seen = new Set();
  for (const a of doc.attempts) {
    const lens = a?.intrinsicsPreparedPx;
    if (!named(lenses, a?.id) || seen.has(a.id) || !['mapped','refused'].includes(a.status) ||
        !(a.reason === null || message(a.reason)) ||
        !(lens === null || (Array.isArray(lens) && lens.length === 4 && lens.every(Number.isFinite) && lens[0] > 0 && lens[1] > 0)) ||
        !count(a.mappingFrames,60) || !count(a.mappingFramesRegistered,a.mappingFrames) ||
        !count(a.mapPoints) || !count(a.requestedViews,60) || !count(a.scoredViews,a.requestedViews) ||
        !valueOrNull(a.worstP90Px) || !(a.temporalStatus === null || named(tracks,a.temporalStatus))) {
      throw Error('Check the lens settings, frame counts and pixel errors in the report.');
    }
    seen.add(a.id);
  }
  const {selected, temporal, checks} = doc;
  if (doc.contactSheet != null && (typeof doc.contactSheet.sha256 !== 'string' || !SHA.test(doc.contactSheet.sha256))) {
    throw Error('The landmark sheet has no valid checksum.');
  }
  const chosen = doc.attempts.find(a => a.id === selected);
  if (selected !== null && chosen?.status !== 'mapped') throw Error('The selected map does not match an attempt.');
  if (temporal != null && (!named(tracks, temporal.status) || !count(temporal.checkedPairs,60) ||
      !count(temporal.conflictingPairs,temporal.checkedPairs) ||
      !count(temporal.conflictingRevisits ?? 0))) throw Error('Invalid frame pair counts.');
  if (checks != null && (!['held','passed'].includes(checks.status) ||
      !valueOrNull(checks.floorTiltDeg) || !valueOrNull(checks.spanErrorM) ||
      (checks.measurements?.referenceBasis != null && !named(references,checks.measurements.referenceBasis)))) {
    throw Error('The measurement fields are invalid.');
  }
  if (doc.status === 'review' && (!chosen || checks?.status !== 'passed' || doc.reasons.length ||
      !chosen.intrinsicsPreparedPx || chosen.mappingFrames < 3 || !chosen.mapPoints ||
      chosen.mappingFramesRegistered < .9 * chosen.mappingFrames || chosen.temporalStatus !== 'consistent' ||
      chosen.requestedViews !== 3 || chosen.scoredViews !== 3 || chosen.worstP90Px === null || chosen.worstP90Px > 10 ||
      checks.floorTiltDeg === null || checks.floorTiltDeg > 2 || checks.spanErrorM === null || checks.spanErrorM > .03 ||
      !named(references,checks.measurements?.referenceBasis) || doc.captureConsistency?.status === 'folded' ||
      temporal?.status !== 'consistent' || !temporal.checkedPairs || temporal.conflictingPairs || temporal.conflictingRevisits ||
      (doc.heldoutViews != null && (!Array.isArray(doc.heldoutViews) || doc.heldoutViews.length !== 3 ||
        doc.heldoutViews.some(v => v?.status !== 'scored' || v.score?.invalidOrBehind !== 0))))) {
    throw Error('The review status conflicts with the supplied checks.');
  }
  return doc;
}

function element(tag, text, style) {
  const node = document.createElement(tag);
  node.textContent = text;
  if (style) node.className = style;
  return node;
}

function reading(name, label, total, filled) {
  const row = element('div', '', 'reading');
  const line = element('div', '', 'row');
  line.append(element('span',name), element('strong',label));
  row.append(line);
  if (total) {
    const bar = element('progress','',filled < total ? 'incomplete' : '');
    bar.max = total;
    bar.value = filled;
    bar.setAttribute('aria-hidden','true');
    row.append(bar);
  }
  return row;
}

function attempt(a, selected) {
  const card = element('article', '', selected ? 'selected' : '');
  const header = element('div', '', 'row');
  header.append(element('h3', lenses[a.id]));
  if (selected) header.append(element('span','Selected','tag'));
  card.append(header);
  if (a.status === 'refused') card.append(element('p', a.reason || 'The mapper declined this setting.', 'refusal'));
  if (a.mappingFrames || a.requestedViews) {
    card.append(reading('Cameras placed', a.mappingFramesRegistered + ' / ' + a.mappingFrames, a.mappingFrames, a.mappingFramesRegistered),
      reading('Held-out views scored', a.scoredViews + ' / ' + a.requestedViews, a.requestedViews, a.scoredViews),
      reading('Worst P90', a.worstP90Px == null ? 'Unscored' : a.worstP90Px.toFixed(2) + ' px'));
  }
  if (a.intrinsicsPreparedPx) {
    const [fx,fy,cx,cy] = a.intrinsicsPreparedPx.map(n => n.toFixed(2));
    const info = element('details','');
    info.append(element('summary','Lens and tracking'), element('p','Focal lengths ' + fx + ', ' + fy + ' px. Optical centre ' + cx + ', ' + cy + ' px.'),
      element('p', a.mapPoints.toLocaleString() + ' map points · ' + (tracks[a.temporalStatus] || 'Tracking unavailable')));
    card.append(info);
  }
  return card;
}

function metric(label, value) {
  const item = element('div','');
  item.append(element('dt',label), element('dd',value));
  return item;
}

const $ = id => document.getElementById(id);
function show(doc) {
  const {temporal, checks, selected} = doc;
  const held = doc.status === 'held';
  $('outcome').dataset.held = held;
  $('verdict').textContent = held ? 'Map on hold' : 'Ready for simulation review';
  $('basis').textContent = references[checks?.measurements?.referenceBasis] || 'No reference';
  $('reasons').replaceChildren(...doc.reasons.map(reason => element('li',reason)));
  const recapture = doc.doorwayReview?.recapture;
  if (doc.route?.status === 'held' && Array.isArray(recapture)) {
    for (const item of recapture.slice(0, 6)) if (message(item)) $('reasons').append(element('li',item));
  }
  $('export').textContent = message(doc.exportError) ? 'Export failed. ' + doc.exportError : '';
  const replay = !held && !doc.exportError && doc.route?.status === 'static-replay' && doc.routeControls?.status === 'passed';
  $('route').textContent = replay ? 'The static doorway simulation passed its controls. Physical clearance remains unverified.'
    : doc.route?.status === 'held' ? 'Simulated route on hold. ' + (message(doc.route.reason) ? doc.route.reason : '')
    : 'No checked route is available.';
  if (!replay && doc.route?.reason === 'missing-reviewed-opening') {
    $('route').textContent = 'Simulated route on hold. A reviewed opening is required.';
    if (message(doc.doorwayReview?.status)) $('route').textContent += ' Doorway check returned ' + doc.doorwayReview.status + '.';
  }
  $('attempts').replaceChildren(...doc.attempts.map(a => attempt(a,a.id === selected)));
  $('metrics').replaceChildren(metric('Selected setting',lenses[selected] || 'None'),
    metric('Adjacent pairs checked',temporal ? String(temporal.checkedPairs) : 'Unavailable'),
    metric('Floor tilt',checks?.floorTiltDeg == null ? 'Unknown' : checks.floorTiltDeg.toFixed(2) + '°'),
    metric('Max span error',checks?.spanErrorM == null ? 'Unknown' : (checks.spanErrorM * 100).toFixed(2) + ' cm'));
  $('tracking').textContent = temporal
    ? tracks[temporal.status] + ' · ' + temporal.conflictingPairs + ' adjacent conflicts' +
      (temporal.conflictingRevisits == null ? '' : ' · ' + temporal.conflictingRevisits + ' possible revisit conflicts') +
      '. Similar views alone cannot identify a room.'
    : 'No frame pair comparison is available.';
  const floor = checks?.floorReference;
  $('scale').textContent = (named(up, floor) ? 'Tilt is relative to the ' + up[floor] + '. ' : '') +
    (checks?.measurements?.referenceBasis === 'synthetic-fixture'
      ? 'The dimensions are from an authored test. They do not establish real room accuracy.'
      : checks?.spanErrorM == null ? 'No independent span comparison was recorded. Treat scale as unverified.'
        : 'One reference sets scale. Agreement with a separate entered length cannot establish survey accuracy.');
  const support = checks?.support;
  $('support').textContent = count(support?.wallCount) && Array.isArray(support.objects)
    ? support.wallCount + ' wall candidates · ' + support.objects.length + ' object candidates. Unseen areas may still contain obstacles.' : '';
  if (checks?.sourcePlyName === 'points.ply' && checks.rejectedDenseFloor) {
    $('support').textContent += ' The dense cloud lacked floor support. The checks used sparse landmarks.';
  }
  $('digest').textContent = doc.captureSha256;
  if (doc.contactSheet) {
    $('overlay').hidden = false;
    $('tracks').onchange = e => openSheet(e.target.files[0], doc.contactSheet.sha256);
  }
  $('report').hidden = false;
  $('guide').open = false;
  $('clear').hidden = false;
}

let generation = 0;
function clearSheet() {
  $('tracks').value = '';
  $('sheet').hidden = true;
  $('sheet').width = $('sheet').height = 1;
  $('overlay-status').textContent = '';
}
async function openSheet(file, expected) {
  const token = ++generation;
  clearSheet();
  if (!file) return;
  let bitmap;
  try {
    await inspectStereoPhoto(file);
    const bytes = await file.arrayBuffer();
    if (await hashBytes(bytes) !== expected) throw Error('Choose the tracks.jpg matching this report.');
    bitmap = await createImageBitmap(new Blob([bytes], {type:'image/jpeg'}));
    if (token !== generation) return;
    const sheet = $('sheet');
    sheet.width = bitmap.width;
    sheet.height = bitmap.height;
    sheet.getContext('2d').drawImage(bitmap, 0, 0);
    sheet.hidden = false;
    $('overlay-status').textContent = 'Image checksum matches the report. Compare tracked and projected landmarks.';
  } catch (e) {
    if (token === generation) $('overlay-status').textContent = e.message;
  } finally {
    bitmap?.close();
  }
}
async function openFiles(files) {
  const token = ++generation;
  clearSheet();
  $('overlay').hidden = true;
  $('tracks').onchange = null;
  $('file').value = '';
  $('report').hidden = $('clear').hidden = true;
  $('guide').open = true;
  for (const id of ['note','verdict','reasons','export','route','basis','attempts','metrics','scale','tracking','support','digest']) $(id).replaceChildren();
  if (!files.length) return;
  try {
    if (files.length !== 1 || files[0].size > 2 * 1024 ** 2) throw Error('Choose one checked.json up to 2 MiB.');
    const raw = await files[0].text();
    if (token !== generation) return;
    show(readCheckedReport(JSON.parse(raw)));
  } catch (e) {
    if (token === generation) $('note').textContent = e instanceof SyntaxError ? 'This file is not valid JSON.' : e.message;
  }
}
if (typeof document !== 'undefined') {
  $('file').onchange = e => openFiles([...e.target.files]);
  $('clear').onclick = () => { openFiles([]); $('file').focus(); };
  $('drop').ondragover = e => { e.preventDefault(); $('drop').classList.add('active'); };
  $('drop').ondragleave = () => $('drop').classList.remove('active');
  $('drop').ondrop = e => {
    e.preventDefault();
    $('drop').classList.remove('active');
    openFiles([...e.dataTransfer.files]);
  };
}
