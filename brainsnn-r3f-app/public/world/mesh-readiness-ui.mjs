const form = document.querySelector('#mesh-form');
const fileInput = document.querySelector('#mesh-file');
const floorInput = document.querySelector('#mesh-floor');
const runButton = document.querySelector('#mesh-screen');
const exampleButton = document.querySelector('#mesh-example');
const cancelButton = document.querySelector('#mesh-cancel');
const downloadButton = document.querySelector('#mesh-download');
const status = document.querySelector('#mesh-status');
const result = document.querySelector('#mesh-result');
const issueDetails = document.querySelector('#mesh-face-issues');

let currentJob = null;
let currentReport = null;

function clearResult() {
  if (currentJob) {
    currentJob.worker.terminate();
    clearTimeout(currentJob.timeout);
    currentJob = null;
  }
  currentReport = null;
  result.hidden = true;
  cancelButton.hidden = true;
  runButton.disabled = !fileInput.files.length;
}

function displayNumber(value, digits, unit = '') {
  return value === null ? '—' : value.toFixed(digits) + unit;
}

function renderReport(report, preview) {
  const { topology, triangleQuality: shape } = report;
  document.querySelector('#mesh-outcome').textContent = report.status === 'review-needed'
    ? 'Review flagged geometry'
    : 'No surface screening flags';
  document.querySelector('#mesh-source').textContent = report.source.name + ' · ' + (
    report.source.provenance === 'authored-example' ? 'Authored example' : 'Local source'
  );
  document.querySelector('#mesh-triangles').setAttribute('d', preview.general);
  document.querySelector('#mesh-flags').setAttribute('d', preview.flagged);
  const measurements = [
    ['Triangles', topology.triangles],
    ['Boundary edges', topology.boundaryEdges],
    ['Non-manifold edges', topology.nonManifoldEdges],
    ['Winding conflicts', topology.windingConflicts],
    ['Zero-area faces', topology.degenerateTriangles],
    ['Duplicate faces', topology.duplicateTriangles],
    ['Faces below quality floor', shape.belowFloor],
    ['Minimum triangle quality', displayNumber(shape.minimum, 3)],
    ['Minimum face angle', displayNumber(shape.minAngleDegrees, 2, '°')],
    ['Sharp edges ≥ ' + topology.sharpDegrees + '°', topology.sharpEdges],
    ['95th-percentile adjacent-face angle', displayNumber(topology.faceAngleP95Degrees, 2, '°')],
  ];
  const metrics = measurements.map(([label, value]) => {
    const row = document.createElement('div');
    const term = document.createElement('dt');
    const definition = document.createElement('dd');
    term.textContent = label;
    definition.textContent = value.toLocaleString();
    row.append(term, definition);
    return row;
  });
  document.querySelector('#mesh-metrics').replaceChildren(...metrics);
  const faceRows = report.examples.map(example => {
    const row = document.createElement('tr');
    for (const value of [
      example.face, example.objLine, example.issue,
      displayNumber(example.quality, 3), displayNumber(example.minAngleDegrees, 2, '°'),
    ]) {
      row.insertCell().textContent = value;
    }
    return row;
  });
  document.querySelector('#mesh-face-rows').replaceChildren(...faceRows);
  issueDetails.hidden = !faceRows.length;
  issueDetails.open = Boolean(faceRows.length);
  result.hidden = false;
}

function fail(job, message) {
  if (job !== currentJob) return;
  clearResult();
  status.textContent = message;
}

form.addEventListener('submit', event => {
  event.preventDefault();
  const file = event.submitter === exampleButton ? null : fileInput.files[0];
  if (event.submitter !== exampleButton && !file) return;
  clearResult();
  try {
    const worker = new Worker(new URL('./mesh-readiness-worker.mjs', import.meta.url), { type: 'module' });
    const job = { worker, timeout: null };
    currentJob = job;
    job.timeout = setTimeout(() => fail(job, 'Screening timed out. Try a smaller mesh.'), 45_000);
    worker.onmessage = ({ data }) => {
      if (job !== currentJob) return;
      if (data.error) {
        fail(job, data.error);
        return;
      }
      clearResult();
      currentReport = data.result.report;
      renderReport(currentReport, data.result.preview);
      status.textContent = 'Surface screening complete.';
    };
    worker.onerror = () => fail(job, 'The local mesh worker could not complete the screening.');
    worker.postMessage({ file, qualityFloor: floorInput.valueAsNumber });
    cancelButton.hidden = false;
    status.textContent = 'Screening mesh…';
  } catch {
    clearResult();
    status.textContent = 'Could not start the local mesh worker.';
  }
});

fileInput.addEventListener('change', () => {
  clearResult();
  status.textContent = fileInput.files.length ? 'Mesh selected. Run the screening to see its findings.' : 'Choose a triangulated OBJ.';
});

floorInput.addEventListener('input', () => {
  clearResult();
  status.textContent = 'Run the screening to apply the current quality floor.';
});

cancelButton.addEventListener('click', () => {
  clearResult();
  status.textContent = 'Screening canceled.';
});

downloadButton.addEventListener('click', () => {
  if (!currentReport) return;
  const bytes = JSON.stringify(currentReport, null, 2) + '\n';
  const url = URL.createObjectURL(new Blob([bytes], { type: 'application/json' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = 'mesh-readiness.json';
  link.hidden = true;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1_000);
});

window.addEventListener('pagehide', clearResult);
