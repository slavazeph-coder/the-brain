import {FIELD_RECORDING_FORMATS, FIELD_RECORDING_MAX_BYTES} from './field-recording-data.mjs';

const $ = id => document.getElementById(id);
const plan = $('plan');
const context = plan.getContext('2d');
const colors = {estimated: '#69eaff', optical: '#c2b3ff', predicted: '#f1c580'};
const formatNotes = {
  pcd: 'Use a metre-based PCD with XYZ fields, in ASCII, binary or PCL binary-compressed encoding. The preview samples valid points.',
  tum: 'Use TUM pose text with seconds, XYZ in metres, and XYZW quaternions. Only TUM-compatible path exports use this format.',
  apriltag: 'Use a Spatial Toolbox diagnostics JSON with raw recordings. Optical and predicted samples remain separate.',
  brainsnn: 'Use a normalized field-recording JSON saved in a BrainSNN review ZIP.',
};
const formatSelect = $('format');
for (const format of FIELD_RECORDING_FORMATS) formatSelect.add(new Option(format.label, format.id));
formatSelect.value = 'tum';

let active = null;
let review = null;

function status(message, isError = false) {
  $('status').textContent = message;
  $('status').toggleAttribute('data-error', isError);
}

function updateIntake() {
  const format = formatSelect.value;
  const canAddCloud = format === 'tum';
  $('recording-file').accept = FIELD_RECORDING_FORMATS.find(option => option.id === format).accept;
  $('frame-label').hidden = !['pcd', 'tum'].includes(format);
  $('cloud-label').hidden = !canAddCloud;
  $('alignment-label').hidden = !canAddCloud || !$('cloud-file').files.length;
  $('format-note').textContent = formatNotes[format];
}

function lock() {
  $('cancel').hidden = !active;
  $('open').disabled = Boolean(active);
  $('example').disabled = Boolean(active);
  $('export').disabled = Boolean(active) || !review;
}

function invalidate() {
  active?.worker.terminate();
  active = null;
  review = null;
  $('review').hidden = true;
  lock();
}

function localFile(file) {
  if (!file?.size || file.size > FIELD_RECORDING_MAX_BYTES) {
    throw new Error(`Select a recording between 1 byte and ${FIELD_RECORDING_MAX_BYTES / 1024 ** 2} MiB.`);
  }
  return file;
}

function work(payload, complete) {
  const worker = new Worker(new URL('./field-recording-worker.mjs', import.meta.url), {type: 'module'});
  const job = {worker};
  active = job;
  lock();
  function done(result) {
    worker.terminate();
    if (active !== job) return;
    active = null;
    if (result.error) status(result.error, true);
    else complete(result);
    lock();
  }
  worker.onmessage = ({data}) => done(data);
  worker.onerror = () => done({error: 'The recording worker could not run.'});
  worker.postMessage(payload);
}

function openRecording(primary, companion = null, authored = false) {
  invalidate();
  status('Reading and hashing the recording…');
  work({action: 'parse', primary, companion}, result => {
    review = {...result, primaryFile: primary.file, companionFile: companion?.file, authored};
    display();
    status(authored ? 'Authored loading bay example opened.' : 'Recording opened and source bytes hashed.');
  });
}

function openExample() {
  const path = [[0, 0, 0], [2, 0, 0], [4, 1, 0], [5, 3, 0], [5, 5, 0], [3, 5, 0], [1, 4, 0]];
  const rows = path.map((position, index) => `${index} ${position.join(' ')} 0 0 0 1`);
  const points = [];
  for (let x = -2; x <= 8; x += 0.25) points.push([x, -2, 0], [x, 7, 0]);
  for (let y = -1.75; y < 7; y += 0.25) points.push([-2, y, 0], [8, y, 0]);
  for (let y = 1; y <= 3; y += 0.2) points.push([1.8, y, 1], [2.4, y, 1]);
  const header = `VERSION 0.7\nFIELDS x y z\nSIZE 4 4 4\nTYPE F F F\nCOUNT 1 1 1\nWIDTH ${points.length}\nHEIGHT 1\nPOINTS ${points.length}\nDATA ascii\n`;
  const primary = new File([rows.join('\n') + '\n'], 'loading-bay.tum');
  const cloud = new File([header, points.map(point => point.join(' ')).join('\n') + '\n'], 'loading-bay.pcd');
  openRecording({file: primary, format: 'tum', upAxis: 'z'}, {file: cloud, format: 'pcd', upAxis: 'z'}, true);
}

function activeTrack() {
  return review?.primary.recording.tracks[Number($('track').value)];
}

const units = (value, suffix) => Number.isFinite(value) ? `${value.toLocaleString(undefined, {maximumFractionDigits: 3})}${suffix}` : '—';

function display() {
  const tracks = review.primary.recording.tracks;
  const selector = $('track');
  selector.replaceChildren(...tracks.map((track, index) => new Option(track.label, index)));
  $('track-label').hidden = !tracks.length;
  $('scrubber').hidden = !tracks.length;
  $('sources').replaceChildren(...[review.primary, review.companion].filter(Boolean).map(({source}) => {
    const item = document.createElement('li');
    item.textContent = `${source.name} · ${source.bytes.toLocaleString()} bytes · SHA-256 ${source.sha256}`;
    return item;
  }));
  $('review-note').textContent = review.authored
    ? 'Example coordinates and paths are authored.'
    : review.companion
      ? 'The overlay uses the frame you declared. Registration and scale have no independent check.'
      : 'Distances use the source-declared frame and scale. Track statistics describe the supplied samples.';
  $('review').hidden = false;
  selectTrack();
}

function selectTrack() {
  const track = activeTrack();
  const summary = review.primary.summaries[Number($('track').value)];
  const count = review.primary.recording.points.length + (review.companion?.recording.points.length || 0);
  const cloud = review.companion?.recording || review.primary.recording;
  const metrics = [['Preview points', count.toLocaleString()]];
  if (Number.isFinite(cloud.source.pointCount)) {
    metrics.push(['Source rows', cloud.source.pointCount.toLocaleString()], ['Invalid source points skipped', cloud.source.skippedInvalidPointCount.toLocaleString()]);
  }
  if (track && summary) {
    $('sample').max = String(track.samples.length - 1);
    $('sample').value = $('sample').max;
    metrics.push(['Samples', summary.sampleCount], ['Track segments', summary.segmentCount],
      ['Elapsed time', units(summary.durationS, ' s')], ['Path length', units(summary.distanceM, ' m')],
      ['Peak sample speed', units(summary.peakSpeedMps, ' m/s')], ['Optical samples', summary.countsByKind.optical],
      ['Predicted samples', summary.countsByKind.predicted]);
  }
  $('metrics').replaceChildren(...metrics.map(([label, value]) => {
    const row = document.createElement('div');
    const title = document.createElement('dt');
    const datum = document.createElement('dd');
    title.textContent = label;
    datum.textContent = value;
    row.append(title, datum);
    return row;
  }));
  updateSample();
}

function updateSample() {
  const samples = activeTrack()?.samples;
  const sample = samples?.[Number($('sample').value)];
  if (sample) $('sample-note').textContent = `${units(sample.timeS - samples[0].timeS, ' s elapsed')} · ${sample.kind} · XYZ ${sample.position.map(p => units(p, ' m')).join(', ')}`;
  draw();
}

function draw() {
  if (!review || !context) return;
  const {width, height} = plan.getBoundingClientRect();
  if (!width || !height) return;
  const ratio = Math.min(devicePixelRatio || 1, 2);
  plan.width = Math.round(width * ratio);
  plan.height = Math.round(height * ratio);
  context.setTransform(ratio, 0, 0, ratio, 0, 0);
  context.fillStyle = '#08131d';
  context.fillRect(0, 0, width, height);
  const pointSets = [review.primary.recording.points, review.companion?.recording.points || []];
  const samples = activeTrack()?.samples || [];
  let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
  function extend([x, , z]) {
    minX = Math.min(minX, x); maxX = Math.max(maxX, x);
    minZ = Math.min(minZ, z); maxZ = Math.max(maxZ, z);
  }
  for (const points of pointSets) for (const point of points) extend(point);
  for (const sample of samples) extend(sample.position);
  if (!Number.isFinite(minX)) return;
  const scale = Math.min((width - 32) / Math.max(maxX - minX, 0.01), (height - 32) / Math.max(maxZ - minZ, 0.01));
  const cx = (maxX + minX) / 2, cz = (maxZ + minZ) / 2;
  const project = ([x, , z]) => [width / 2 + (x - cx) * scale, height / 2 + (z - cz) * scale];
  context.fillStyle = '#8da5be';
  for (const points of pointSets) {
    const stride = Math.max(1, Math.ceil(points.length / 24000));
    for (let index = 0; index < points.length; index += stride) context.fillRect(...project(points[index]), 1.6, 1.6);
  }
  const last = Number($('sample').value);
  context.lineWidth = 2;
  for (const [kind, color] of Object.entries(colors)) {
    context.strokeStyle = color;
    context.setLineDash(kind === 'predicted' ? [4, 4] : []);
    context.beginPath();
    for (let index = 1; index <= last && index < samples.length; index += 1) {
      const previous = samples[index - 1];
      const current = samples[index];
      const segmentKind = previous.kind === 'predicted' ? 'predicted' : current.kind;
      if (current.breakBefore || current.timeS <= previous.timeS || segmentKind !== kind) continue;
      context.moveTo(...project(previous.position));
      context.lineTo(...project(current.position));
    }
    context.stroke();
  }
  const selected = samples[last];
  if (selected) {
    context.fillStyle = colors[selected.kind];
    context.beginPath();
    context.arc(...project(selected.position), 5, 0, 2 * Math.PI);
    context.fill();
  }
}

for (const field of ['format', 'axis', 'recording-file', 'cloud-file', 'alignment']) $(field).addEventListener('change', () => {
  if (field === 'format' || field === 'cloud-file' || field === 'axis' || field === 'recording-file') $('alignment').checked = false;
  if (field === 'format') {
    $('recording-file').value = '';
    $('cloud-file').value = '';
    $('axis').value = '';
  }
  invalidate();
  updateIntake();
  status('Recording inputs changed. Open the file to review them.');
});
$('recording-form').addEventListener('submit', event => {
  event.preventDefault();
  const format = formatSelect.value;
  const upAxis = $('axis').value;
  try {
    const file = localFile($('recording-file').files[0]);
    if (['pcd', 'tum'].includes(format) && !upAxis) throw new Error('Choose the source up axis.');
    const cloud = format === 'tum' ? $('cloud-file').files[0] : null;
    if (cloud && !$('alignment').checked) throw new Error('Confirm the shared frame or remove the companion cloud.');
    openRecording({file, format, upAxis}, cloud ? {file: localFile(cloud), format: 'pcd', upAxis} : null);
  } catch (error) { status(error.message, true); }
});
$('example').addEventListener('click', openExample);
$('clear').addEventListener('click', () => {
  invalidate();
  $('recording-form').reset();
  formatSelect.value = 'tum';
  updateIntake();
  status('Review cleared. Open an example or recording.');
});
$('cancel').addEventListener('click', () => { invalidate(); status('Recording operation cancelled.'); });
$('track').addEventListener('change', selectTrack);
$('sample').addEventListener('input', updateSample);
$('export').addEventListener('click', () => {
  if (!review || active) return;
  status('Checking original bytes and preparing the ZIP…');
  work({action: 'export', ...review}, ({bundle}) => {
    const url = URL.createObjectURL(bundle);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = 'field-recording-review.zip';
    anchor.click();
    setTimeout(() => URL.revokeObjectURL(url), 1500);
    status('Saved the exact sources, normalized recordings and review.');
  });
});
new ResizeObserver(draw).observe(plan);
updateIntake();
lock();
