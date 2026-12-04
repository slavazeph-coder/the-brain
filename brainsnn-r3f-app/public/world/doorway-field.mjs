import {hashSourceFile, MAX_PROJECT_OBJECT_BYTES} from './projects-client.mjs';

const SPANS = [
  ['calibration', 'Calibration span', 'Endpoints of a separate measured feature'],
  ['check_1', 'Clear opening width', 'Left and right jamb at the same height'],
  ['check_2', 'Clear opening height', 'Finished floor and underside of the head jamb'],
  ['check_3', 'Clear approach width', 'Two opposing surfaces at the same height across the narrowest approach'],
];
const form = document.querySelector('#field-form');
const field = name => form.elements.namedItem(name);
const submit = document.querySelector('#prepare');
const status = document.querySelector('#status');
const result = document.querySelector('#result');
const download = document.querySelector('#download');
const fileHashes = new WeakMap();
let active = null;
let objectURL = null;

// This template is populated exclusively with the four fixed descriptions above.
for (const [id, title, example] of SPANS) {
  const section = document.createElement('section');
  section.className = 'reading';
  section.innerHTML = `<h3>${title}</h3>
    <label>Endpoint description<input name="${id}-label" maxlength="120" placeholder="${example}" required></label>
    <div class="pair">
      <label>Distance (m)<input name="${id}-distance" type="number" min=".001" max="200" step="any" required></label>
      <label>Uncertainty (mm)<input name="${id}-uncertainty" type="number" min="0" max="10000" step="any" required></label>
    </div>
    <details><summary>Different instrument or date</summary>
      <div class="fields">
        <label>Method<select name="${id}-method"><option value="">Use shared method</option><option value="tape">Tape measure</option><option value="laser">Laser measure</option></select></label>
        <label>Instrument<input name="${id}-instrument" maxlength="160" placeholder="Use shared instrument"></label>
        <label>Measurement date<input name="${id}-date" type="date"></label>
      </div>
    </details>`;
  document.querySelector('#readings').append(section);
}

function clearResult() {
  if (objectURL) URL.revokeObjectURL(objectURL);
  objectURL = null;
  download.removeAttribute('href');
  result.hidden = true;
}

function invalidate() {
  active?.abort();
  active = null;
  submit.disabled = false;
  status.textContent = '';
  clearResult();
}
// Native validation runs before submit. Keep the first error visible in the
// embedded mobile form even when the browser dismisses its validation bubble.
form.addEventListener('invalid', event => {
  const input = event.target;
  if (input !== form.querySelector('input:invalid, select:invalid')) return;
  const label = Array.from(input.labels?.[0]?.childNodes || [])
    .find(node => node.nodeType === Node.TEXT_NODE && node.textContent.trim());
  status.textContent = [label?.textContent.trim(), input.validationMessage].filter(Boolean).join('. ');
}, true);
form.addEventListener('input', invalidate);
form.addEventListener('change', invalidate);
field('includeRobot').addEventListener('change', () => {
  const box = document.querySelector('#robot-fields');
  box.hidden = !field('includeRobot').checked;
  for (const input of box.querySelectorAll('input')) input.disabled = box.hidden;
});

function readings() {
  return SPANS.map(([id, title]) => {
    const label = field(id + '-label').value.trim();
    const instrument = field(id + '-instrument').value.trim() || field('instrument').value.trim();
    const measuredOn = field(id + '-date').value || field('measuredOn').value;
    if (!label || !instrument || !/^\d{4}-\d{2}-\d{2}$/.test(measuredOn)) {
      throw new Error(`Enter the endpoints, instrument and actual date for ${title.toLowerCase()}.`);
    }
    return {id, role: id === 'calibration' ? 'calibration' : 'held-out', label,
      distanceMeters: field(id + '-distance').valueAsNumber,
      uncertaintyMeters: field(id + '-uncertainty').valueAsNumber / 1000,
      method: field(id + '-method').value || field('method').value, instrument, measuredOn};
  });
}

async function source(file, take, signal) {
  if (!/\.(mov|mp4)$/i.test(file.name) || /[/\\\u0000-\u001f]/.test(file.name) ||
      file.name.length > 255 || !file.size || file.size > MAX_PROJECT_OBJECT_BYTES) {
    throw new Error('Choose a nonempty MOV or MP4 file of up to 2 GiB for each walk.');
  }
  let sha256 = fileHashes.get(file);
  if (!sha256) {
    sha256 = await hashSourceFile(file, {signal, onProgress: ({completedBytes, totalBytes}) => {
      status.textContent = `Checking the ${take} recording… ${Math.round(100 * completedBytes / totalBytes)}%`;
    }});
    fileHashes.set(file, sha256);
  }
  return {name: file.name, bytes: file.size, sha256};
}

form.addEventListener('submit', async event => {
  event.preventDefault();
  invalidate();
  if (!form.reportValidity()) return;
  const current = new AbortController();
  active = current;
  submit.disabled = true;
  try {
    const record = {schema: 'brainsnn.doorway-field-record.v1', takes: {}, readings: readings(),
      independentTakesDeclared: field('independent').checked, withheldReadingsDeclared: field('withheld').checked};
    if (field('includeRobot').checked) {
      record.robot = {id: field('robotId').value, radiusM: field('radiusM').valueAsNumber,
        heightM: field('heightM').valueAsNumber, marginM: field('marginM').valueAsNumber};
    }
    for (const [take, description] of [['forward', 'walk-in'], ['reverse', 'walk-out']]) {
      record.takes[take] = await source(field(take).files[0], description, current.signal);
      if (current.signal.aborted) return;
    }
    if (record.takes.forward.sha256 === record.takes.reverse.sha256) {
      throw new Error('Both recordings contain the same bytes. Choose the separately filmed walk out.');
    }
    const blob = new Blob([JSON.stringify(record, null, 2) + '\n'], {type: 'application/json'});
    objectURL = URL.createObjectURL(blob);
    download.href = objectURL;
    result.hidden = false;
    status.textContent = 'Two distinct file hashes and four operator readings recorded.';
    download.focus();
  } catch (error) {
    if (!current.signal.aborted) status.textContent = error.message || 'The field record could not be prepared.';
  } finally {
    if (active === current) {
      active = null;
      submit.disabled = false;
    }
  }
});
submit.disabled = false;
