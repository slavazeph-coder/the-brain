import {recommendedSurveyDenoiseRadius, validateSurveyDenoise} from './survey-denoise.mjs';

/** Give the worker its own copy. Terminate immediately on cancel, even during a CPU-bound pass. */
export function startSurveyDenoise(cloud, {
  consent, radiusM = recommendedSurveyDenoiseRadius(cloud), minNeighbors = 2, sourceSha256 = null,
  sourceIndices = null, onProgress = () => {},
} = {}) {
  const options = {consent, radiusM, minNeighbors, sourceSha256, sourceIndices};
  validateSurveyDenoise(cloud, options);
  const worker = new Worker(new URL('./survey-denoise-worker.mjs', import.meta.url), {type: 'module'});
  let settled = false, rejectJob;
  function close() {
    settled = true;
    worker.onmessage = worker.onmessageerror = worker.onerror = null;
    worker.terminate();
  }
  const result = new Promise((resolve, reject) => {
    rejectJob = reject;
    const fail = message => { close(); reject(new Error(message)); };
    worker.onmessage = ({data}) => {
      if (data.progress) { onProgress(data.progress); return; }
      if (data.result) { close(); resolve(data.result); return; }
      fail(data.error || 'Local denoising returned an invalid result.');
    };
    worker.onerror = () => fail('The local denoising worker could not run.');
    worker.onmessageerror = () => fail('The local denoising worker could not return its result.');
    try { worker.postMessage({cloud, options}); }
    catch (error) { fail(error.message || 'Could not copy the cloud to the local worker.'); }
  });
  return {result, cancel() {
    if (settled) return;
    close();
    rejectJob(new DOMException('Local denoising cancelled.', 'AbortError'));
  }};
}
