import {recommendedSurveyDenoiseRadius} from './survey-denoise.mjs';
import {startSurveyDenoise} from './survey-denoise-client.mjs';

const stageLabels = {indexing: 'Indexing source points', screening: 'Checking nearby points', reporting: 'Binding the preview to its source'};

function downloadJson(name, value) {
  const url = URL.createObjectURL(new Blob([JSON.stringify(value, null, 2)], {type: 'application/json'}));
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30_000);
}

/** The parent owns raw measurement/slicing. A preview request only changes the displayed point layer. */
export function mountSurveyDenoise(root, {onPreview, onStatus = () => {}}) {
  root.innerHTML = `
    <h2>Denoise a copy</h2>
    <p>Screen for isolated returns on this device. The original remains available for measurements and sections. Compare both views before using the preview because thin or sparsely scanned features can look like outliers.</p>
    <form>
      <fieldset aria-label="Denoising settings">
        <label>Search radius (m) <input name="radius" type="number" min="0.01" max="2" step="any" value="0.08" required></label>
        <label>Minimum nearby points <input name="neighbors" type="number" min="1" max="8" step="1" value="2" required></label>
        <label><input name="consent" type="checkbox"> Allow local processing of this copy</label>
      </fieldset>
      <button type="submit" data-run>Denoise a copy</button>
      <button type="button" data-cancel hidden>Cancel denoising</button>
    </form>
    <progress max="100" value="0" aria-label="Local denoising progress" hidden></progress>
    <p role="status" data-denoise-status>Open a metric point cloud to use this tool.</p>
    <div data-denoise-actions>
      <button type="button" data-preview aria-pressed="false" hidden>Preview filtered points</button>
      <button type="button" data-download-cloud hidden>Download filtered cloud</button>
      <button type="button" data-download-report hidden>Download denoising report</button>
    </div>`;
  const q = selector => root.querySelector(selector);
  const form = q('form'), fieldset = q('fieldset'), consent = q('[name="consent"]');
  const radius = q('[name="radius"]'), neighbors = q('[name="neighbors"]');
  const run = q('[data-run]'), cancel = q('[data-cancel]'), progress = q('progress');
  const status = q('[data-denoise-status]'), preview = q('[data-preview]');
  const saveCloud = q('[data-download-cloud]'), saveReport = q('[data-download-report]');
  let source = null, result = null, job = null, previewShown = false, lastStage = null;

  function announce(message) {
    status.textContent = message;
    onStatus(message);
  }

  function render() {
    fieldset.disabled = !source || !!job;
    run.disabled = !source || !!job || !consent.checked;
    cancel.hidden = progress.hidden = !job;
    preview.hidden = saveCloud.hidden = !result?.cloud;
    saveReport.hidden = !result?.report;
    preview.setAttribute('aria-pressed', String(previewShown));
    preview.textContent = previewShown ? 'Show original points' : 'Preview filtered points';
  }

  function discardPreview() {
    if (previewShown) onPreview(null);
    previewShown = false;
    result = null;
  }

  function stop() {
    const pending = job;
    job = null;
    pending?.cancel();
  }

  function clear() {
    stop();
    discardPreview();
    source = null;
    consent.checked = false;
    status.textContent = 'Open a metric point cloud to use this tool.';
    render();
  }

  function setSource(cloud, sourceSha256 = null, sourceIndices = null) {
    clear();
    source = {cloud, sourceSha256, sourceIndices};
    radius.value = String(recommendedSurveyDenoiseRadius(cloud));
    neighbors.value = '2';
    status.textContent = `${cloud.points.length.toLocaleString()} source points available.`;
    render();
  }

  form.addEventListener('submit', async event => {
    event.preventDefault();
    if (!source || job || !consent.checked) return;
    discardPreview();
    progress.value = 0;
    lastStage = null;
    let pending;
    try {
      pending = startSurveyDenoise(source.cloud, {consent: true, sourceSha256: source.sourceSha256,
        sourceIndices: source.sourceIndices,
        radiusM: radius.valueAsNumber, minNeighbors: neighbors.valueAsNumber, onProgress(update) {
          if (job !== pending) return;
          progress.value = update.percent;
          if (update.stage !== lastStage && stageLabels[update.stage]) {
            lastStage = update.stage;
            status.textContent = `${stageLabels[update.stage]}…`;
          }
        },
      });
      job = pending;
      render();
      status.textContent = 'Starting local denoising…';
      const screened = await pending.result;
      if (job !== pending) return;
      result = screened;
      const report = result.report;
      if (report.status === 'held') {
        announce('Every point had insufficient nearby support at this radius. The original is available and no filtered cloud was created.');
      } else {
        const count = report.removedPoints.toLocaleString();
        const total = report.inputPoints.toLocaleString();
        const budgetNote = report.retainedByBudget ? ` Kept ${report.retainedByBudget.toLocaleString()} additional points with unresolved support.` : '';
        announce(`Preview ready. ${count} isolated ${report.removedPoints === 1 ? 'return' : 'returns'} withheld from ${total} source points.${budgetNote}`);
      }
    } catch (error) {
      if (!pending || job === pending) announce(error.message || 'Local denoising failed.');
    } finally {
      if (job === pending) job = null;
      render();
    }
  });

  cancel.addEventListener('click', () => {
    if (!job) return;
    stop();
    announce('Denoising cancelled. The original cloud is available.');
    render();
    run.focus();
  });

  form.addEventListener('input', event => {
    if (event.target !== consent && result) {
      discardPreview();
      status.textContent = 'Settings changed. Run denoising again to compare a new preview.';
    }
    render();
  });

  preview.addEventListener('click', () => {
    if (!result?.cloud) return;
    onPreview(previewShown ? null : result.cloud);
    previewShown = !previewShown;
    render();
  });
  saveCloud.addEventListener('click', () => {
    if (result?.cloud) downloadJson('survey-filtered-preview.cloud.json', result.cloud);
  });
  saveReport.addEventListener('click', () => {
    if (result?.report) downloadJson('survey-denoising-report.json', result.report);
  });

  render();
  return {setSource, clear, destroy() {clear(); root.replaceChildren();}};
}
