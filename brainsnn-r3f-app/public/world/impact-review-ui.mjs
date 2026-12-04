const $ = id => document.getElementById('impact-' + id);
const number = new Intl.NumberFormat('en', { maximumSignificantDigits: 5 });
const metres = value => number.format(value * 1000) + ' mm';
const seconds = value => number.format(value) + ' s';
const canvas = $('canvas');
let session;
let playback;

function status(text, error = false) {
  $('status').textContent = text;
  $('status').toggleAttribute('data-error', error);
}

function stopPlayback() {
  clearInterval(playback);
  playback = null;
  $('play').textContent = 'Play frames';
}

function controls() {
  const validFiles = Boolean($('reference').files[0] && $('candidate').files[0]);
  $('open').disabled = !validFiles;
  $('clear').disabled = !session && !$('reference').files[0] && !$('candidate').files[0];
  $('cancel').hidden = !session?.busy;
  $('export').disabled = !session?.report || Boolean(session?.busy);
}

function reset() {
  stopPlayback();
  if (session) {
    clearTimeout(session.deadline);
    session.worker.terminate();
  }
  session = null;
  $('review').hidden = true;
  controls();
}

function fail(message) {
  reset();
  status(message, true);
}

function run(sessionAtStart, payload) {
  clearTimeout(sessionAtStart.deadline);
  sessionAtStart.deadline = setTimeout(() => {
    if (session === sessionAtStart) fail('The local comparison timed out. Try a smaller pair of runs.');
  }, 45000);
  sessionAtStart.busy = payload.action;
  controls();
  sessionAtStart.worker.postMessage(payload);
}

function open(example) {
  reset();
  try {
    const worker = new Worker(new URL('./impact-review-worker.mjs', import.meta.url), { type: 'module' });
    const current = { worker, wanted: 0 };
    session = current;
    worker.onmessage = ({ data }) => {
      if (session !== current) return;
      clearTimeout(current.deadline);
      current.busy = null;
      if (data.error) return fail(data.error);
      if (data.action === 'opened') {
        Object.assign(current, { report: data.report, layout: data.layout, frame: data.frame });
        showReport(data.names);
        showFrame();
        status(data.report.evidence === 'authored-example'
          ? 'Authored comparison opened. Both source files are available in the ZIP.'
          : 'Compared both local runs. The ZIP retains their original bytes.');
      } else if (data.action === 'frame') {
        if (data.frame.index === current.wanted) {
          current.frame = data.frame;
          showFrame();
        }
      } else if (data.action === 'exported') {
        download(data.bundle);
        status('Comparison ZIP prepared with both source files and their hashes.');
      }
      controls();
      if (current.frame.index !== current.wanted) run(current, { action: 'frame', index: current.wanted });
    };
    worker.onerror = () => { if (session === current) fail('The local comparison worker could not finish.'); };
    status('Checking source hashes, mesh correspondence and recorded frames…');
    run(current, { action: 'open', example, reference: $('reference').files[0], candidate: $('candidate').files[0] });
  } catch {
    fail('Could not start the local comparison worker.');
  }
}

function setFrame(index) {
  if (!session?.report || !Number.isSafeInteger(index) || index < 0 || index >= session.report.frameCount) return;
  session.wanted = index;
  $('frame').value = index;
  showFrame(index);
  if (!session.busy && session.frame.index !== index) run(session, { action: 'frame', index });
}

function addSource(label, text) {
  const dt = document.createElement('dt');
  const dd = document.createElement('dd');
  dt.textContent = label;
  dd.textContent = text;
  $('sources').append(dt, dd);
}

function showReport(names) {
  const { report, layout } = session;
  $('case').textContent = report.caseId;
  const provenance = report.evidence === 'authored-example' ? 'Authored example' : 'Imported comparison';
  $('summary').textContent = [provenance, report.frameCount + ' matched frames',
    number.format(report.nodeCount) + ' nodes', number.format(report.triangleCount) + ' triangles',
    metres(report.rmsM) + ' overall RMS'].join(' · ');
  $('frame').max = report.frameCount - 1;
  $('frame').value = 0;
  $('frame').disabled = report.frameCount < 2;
  $('play').disabled = report.frameCount < 2;
  $('goto-peak').disabled = report.peak.hotspotNodeId === null;
  $('preview-note').textContent = number.format(layout.count) + ' nodes and ' + number.format(layout.triangles.length)
    + ' triangles shown. Displacements use their supplied scale. Error statistics include every matched node.';
  $('peak').textContent = report.peak.hotspotNodeId === null ? 'Both runs have identical displacements at every matched frame.'
    : 'Largest difference across the run: ' + metres(report.peak.maxM) + ' at node ' + report.peak.hotspotNodeId
      + ', ' + seconds(report.peak.timeS) + '.';
  $('sources').replaceChildren();
  addSource('Declared coordinate frame', report.frameId);
  for (const [role, name, source] of [['Reference', names[0], report.reference], ['Candidate', names[1], report.candidate]]) {
    addSource(role, source.label + ' · ' + source.sourceType + ' · ' + name);
    addSource(role + ' SHA-256', source.sha256);
  }
  $('limits').replaceChildren(...report.limits.map(text => {
    const li = document.createElement('li');
    li.textContent = text;
    return li;
  }));
  $('review').hidden = false;
}

function showFrame(index = session.frame.index) {
  const { report, frame } = session;
  const stats = report.frames[index];
  $('frame-label').textContent = (index + 1) + ' / ' + report.frameCount + ' · ' + seconds(stats.timeS);
  $('frame').setAttribute('aria-valuetext', $('frame-label').textContent);
  $('rms').textContent = metres(stats.rmsM);
  $('p95').textContent = metres(stats.p95M);
  $('max').textContent = metres(stats.maxM);
  $('hotspot').textContent = stats.hotspotNodeId ?? 'None';
  canvas.setAttribute('aria-label', 'Projected reference and candidate geometry at ' + seconds(stats.timeS)
    + '. Maximum displacement difference ' + metres(stats.maxM)
    + (stats.hotspotNodeId === null ? '.' : ' at node ' + stats.hotspotNodeId + '.'));
  canvas.setAttribute('aria-busy', String(frame.index !== index));
  if (frame.index === index) draw();
  else canvas.getContext('2d').clearRect(0, 0, canvas.width, canvas.height);
}

function project(point, view) {
  const [x, y, z] = point;
  if (view === 'xy') return [x, -y];
  if (view === 'xz') return [x, -z];
  if (view === 'yz') return [y, -z];
  return [(x - z) * Math.SQRT1_2, (x + z) / Math.sqrt(6) - y * Math.sqrt(2 / 3)];
}

function draw() {
  if (!session?.frame || session.frame.index !== session.wanted || $('review').hidden) return;
  const { layout, frame } = session;
  const { width, height } = canvas.getBoundingClientRect();
  if (!width || !height) return;
  const ratio = Math.min(window.devicePixelRatio || 1, 2);
  canvas.width = Math.ceil(width * ratio);
  canvas.height = Math.ceil(height * ratio);
  const ctx = canvas.getContext('2d');
  ctx.scale(ratio, ratio);
  const view = $('view').value;
  const corners = [];
  for (const x of [layout.min[0], layout.max[0]]) for (const y of [layout.min[1], layout.max[1]]) {
    for (const z of [layout.min[2], layout.max[2]]) corners.push(project([x, y, z], view));
  }
  const xs = corners.map(point => point[0]);
  const ys = corners.map(point => point[1]);
  const left = Math.min(...xs), right = Math.max(...xs), top = Math.min(...ys), bottom = Math.max(...ys);
  const scale = Math.min(right > left ? (width - 44) / (right - left) : Infinity,
    bottom > top ? (height - 44) / (bottom - top) : Infinity);
  const fit = Number.isFinite(scale) ? scale : 1;
  function screen(point) {
    const [x, y] = project(point, view);
    return [width / 2 + (x - (left + right) / 2) * fit, height / 2 + (y - (top + bottom) / 2) * fit];
  }
  function geometry(points, colour, dashed) {
    const xy = points.map(screen);
    ctx.strokeStyle = ctx.fillStyle = colour;
    ctx.lineWidth = dashed ? 1.3 : 1.65;
    ctx.setLineDash(dashed ? [5, 4] : []);
    ctx.beginPath();
    for (const [a, b, c] of layout.triangles) {
      ctx.moveTo(...xy[a]); ctx.lineTo(...xy[b]); ctx.lineTo(...xy[c]); ctx.closePath();
    }
    ctx.stroke();
    ctx.setLineDash([]);
    const radius = layout.triangles.length ? 1.3 : 2.5;
    for (const [x, y] of xy) {
      if (dashed) ctx.strokeRect(x - radius, y - radius, 2 * radius, 2 * radius);
      else ctx.fillRect(x - radius, y - radius, 2 * radius, 2 * radius);
    }
  }
  geometry(frame.reference, '#84e2e6', false);
  geometry(frame.candidate, '#f7a86a', true);
  if (frame.hotspot) {
    const a = screen(frame.hotspot.reference);
    const b = screen(frame.hotspot.candidate);
    ctx.strokeStyle = '#ffed9a';
    ctx.lineWidth = 2.5;
    ctx.beginPath(); ctx.moveTo(...a); ctx.lineTo(...b); ctx.stroke();
    ctx.beginPath(); ctx.arc(...b, 6, 0, 2 * Math.PI); ctx.stroke();
  }
}

function download(bundle) {
  const url = URL.createObjectURL(bundle);
  const link = document.createElement('a');
  link.href = url;
  link.download = 'impact-comparison.zip';
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

$('example').addEventListener('click', () => open(true));
$('form').addEventListener('submit', event => { event.preventDefault(); open(false); });
for (const id of ['reference', 'candidate']) $(id).addEventListener('change', () => {
  reset();
  status('Select both result files and choose Compare files.');
});
$('clear').addEventListener('click', () => {
  $('form').reset();
  reset();
  status('Comparison cleared.');
});
$('cancel').addEventListener('click', () => { reset(); status('Comparison canceled.'); });
$('frame').addEventListener('input', () => { stopPlayback(); setFrame($('frame').valueAsNumber); });
$('goto-peak').addEventListener('click', () => {
  stopPlayback();
  setFrame(session.report.frames.findIndex(frame => frame.timeS === session.report.peak.timeS));
});
$('play').addEventListener('click', () => {
  if (playback) return stopPlayback();
  if (session.wanted === session.report.frameCount - 1) setFrame(0);
  $('play').textContent = 'Pause';
  playback = setInterval(() => {
    if (!session || session.wanted >= session.report.frameCount - 1) return stopPlayback();
    if (!session.busy) setFrame(session.wanted + 1);
  }, 250);
});
$('view').addEventListener('change', draw);
$('export').addEventListener('click', () => {
  if (!session?.report || session.busy) return;
  stopPlayback();
  status('Preparing the source files and comparison report…');
  run(session, { action: 'export' });
});
new ResizeObserver(draw).observe(canvas);
window.addEventListener('pagehide', reset);
