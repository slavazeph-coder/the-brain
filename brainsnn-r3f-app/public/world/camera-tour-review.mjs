import { createCameraPathPlayback, validateCameraPath, refillCueLabel } from './camera-path.mjs';
import { CAMERA_TOUR_VIDEO } from './camera-tour-video.mjs';
import { hashSourceFile } from './projects-client.mjs';

const receiptKind = 'brainsnn-appearance-camera-path-receipt';
// Receipts may include indented raw traces for all 32 frames and duplicate cue summaries.
const maxReceiptBytes = 12 * 1024 * 1024;

function sameCue(expected, actual) {
  if (typeof expected !== 'object' || expected === null) return expected === actual;
  if (!actual || typeof actual !== 'object' || Array.isArray(actual) !== Array.isArray(expected)) return false;
  const keys = Object.keys(expected);
  return keys.length === Object.keys(actual).length &&
    keys.every(key => Object.hasOwn(actual, key) && sameCue(expected[key], actual[key]));
}

async function checkBytes(file, reference, label, signal) {
  if (!file || !Number.isSafeInteger(file.size) || file.size < 1 || file.size > CAMERA_TOUR_VIDEO.maxBytes) {
    throw Error(label + ' must be a nonempty local file up to 64 MiB.');
  }
  if (!/^[a-f0-9]{64}$/.test(reference?.sha256) || reference.bytes !== file.size ||
      await hashSourceFile(file, { signal }) !== reference.sha256) {
    throw Error(label + ' differs from the file identified in this receipt.');
  }
}

export async function checkTourFiles(receiptFile, videoFile, assetFile, signal) {
  if (!receiptFile || receiptFile.size < 1 || receiptFile.size > maxReceiptBytes) {
    throw Error('Choose a recording receipt up to 12 MiB.');
  }
  let receipt;
  try { receipt = JSON.parse(await receiptFile.text()); }
  catch { throw Error('The recording receipt must be valid JSON.'); }
  if (receipt?.kind !== receiptKind || receipt.version !== 1 || receipt.recording?.method !== 'local-appearance-canvas') {
    throw Error('Choose the JSON from Download receipt in the camera studio.');
  }
  const path = validateCameraPath({...receipt, kind: 'brainsnn-appearance-camera-path'});
  if (receipt.recording.bytes !== receipt.video?.bytes || path.duration !== receipt.recording.requestedPathSeconds) {
    throw Error('The recording information in this receipt is inconsistent.');
  }
  const playback = createCameraPathPlayback(path);
  const shots = path.keyframes.filter(frame => frame.shot).map(frame => playback.shotAt(frame.time));
  if (!sameCue(shots, receipt.recording.shotCues ?? [])) {
    throw Error('The exported cues differ from the shots and recalculated robot evidence.');
  }
  await checkBytes(videoFile, receipt.video, 'Video', signal);
  if (assetFile) await checkBytes(assetFile, path.source, 'Original asset', signal);
  return { shots, source: path.source.name, assetChecked: Boolean(assetFile) };
}

export function mountTourFileReview(root) {
  const files = root.querySelectorAll('input[type=file]');
  const button = root.querySelector('button');
  const message = root.querySelector('[role=status]');
  const list = root.querySelector('ol');
  let pending;
  function reset() {
    pending?.abort();
    pending = null;
    list.replaceChildren();
    message.textContent = '';
    button.disabled = !files[0].files.length || !files[1].files.length;
  }
  for (const input of files) input.addEventListener('change', reset);
  button.addEventListener('click', async () => {
    reset();
    const controller = new AbortController();
    pending = controller;
    button.disabled = true;
    message.textContent = 'Checking file hashes and shot evidence…';
    try {
      const result = await checkTourFiles(files[0].files[0], files[1].files[0], files[2].files[0], controller.signal);
      if (controller.signal.aborted) return;
      message.textContent = result.assetChecked ? 'Video and original asset match the receipt.' :
        'Video matches the receipt. Original asset unchecked.';
      for (const cue of result.shots) {
        const item = document.createElement('li');
        const title = cue.name || 'Shot ' + (cue.index + 1);
        item.textContent = cue.time + ' s · ' + title;
        if (cue.handshake) item.textContent += ' · Simulated ' + cue.handshake.outcome +
          ' · ' + cue.handshake.jitterMs.toFixed(1) + ' ms jitter';
        if (cue.refill) item.textContent += ' · ' + refillCueLabel(cue.refill) + ' · ' + cue.refill.next;
        list.append(item);
      }
    } catch (error) {
      if (!controller.signal.aborted) message.textContent = error.message;
    } finally {
      if (pending === controller) { pending = null; button.disabled = false; }
    }
  });
  reset();
}

if (typeof document !== 'undefined') {
  const root = document.getElementById('tour-file-review');
  if (root) mountTourFileReview(root);
}
