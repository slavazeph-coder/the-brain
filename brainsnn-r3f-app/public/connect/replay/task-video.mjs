import { seek } from '../../world/dock-tracker.mjs';
import { sha256 } from '../../world/projects-sha256.mjs';

const MiB = 1024 * 1024;
const maxSamples = 121;
export const motionThreshold = 0.005;
const decodeError = 'Could not decode the video. For iPhone footage, try Safari or an H.264 copy (Most Compatible).';
const check = (ok, message) => { if (!ok) throw Error(message); };
// Sample at bin centers. Seeking to the first or final presentation time
// can stall a WebKit HEVC decode even if its metadata reports a valid time.
const sampleTime = (index, duration, count) => (index + 0.5) * duration / count;

// Each interval measures image change, including camera motion. Subtract
// the frame's mean brightness to suppress uniform auto-exposure shifts.
function centered(gray) {
  let sum = 0, squares = 0;
  for (const value of gray) { sum += value; squares += value * value; }
  const mean = sum / gray.length;
  check(squares / gray.length - mean * mean >= 25,
    'A sampled frame is blank or has too little contrast. Trim the clip or record in better light.');
  return { gray, mean };
}

// Uniformly spaced luma samples. A pause is only a review cue. Never infer
// what moved, a physical distance, a task completion or a verified handoff.
export function reviewTaskFrames(frames, durationSec, {includeMotion = false, sampleWidth} = {}) {
  check(Number.isFinite(durationSec) && durationSec >= 2 && durationSec <= 180,
    'Use a clip of 2–180 seconds showing one complete task.');
  check(Array.isArray(frames) && frames.length >= 3 && frames.length <= maxSamples,
    'Could not read enough video samples.');
  const motion = [], motionGrid = [];
  // Only the in-tab room lesson needs spatial descriptors. Count brightening
  // and darkening changes in 4×4 cells, discarding appearance and luma.
  if (includeMotion) check(Number.isInteger(sampleWidth) && sampleWidth > 0 &&
    frames[0]?.length % sampleWidth === 0, 'Check the sampled image width.');
  let previous;
  for (const pixels of frames) {
    check(pixels instanceof Uint8Array && pixels.length && pixels.length === frames[0].length,
      'The size of the video changed during capture.');
    const current = centered(pixels);
    if (previous) {
      let changed = 0;
      const shift = current.mean - previous.mean;
      const grid = includeMotion ? Array(32).fill(0) : null;
      for (let i = 0; i < pixels.length; i++) {
        const delta = pixels[i] - previous.gray[i] - shift;
        if (Math.abs(delta) < 15) continue;
        changed++;
        if (grid) {
          const x = Math.floor(4 * (i % sampleWidth) / sampleWidth);
          const y = Math.floor(4 * Math.floor(i / sampleWidth) / (pixels.length / sampleWidth));
          grid[y * 4 + x + (delta < 0 ? 16 : 0)]++;
        }
      }
      motion.push(changed / pixels.length);
      if (grid) motionGrid.push(grid.map(n => changed ? n / changed : 0));
    }
    previous = current;
  }
  const moving = motion.map(fraction => fraction >= motionThreshold);
  check(moving.some((value, i) => value && moving[i + 1]),
    'No sustained motion found. Record a continuous view of the task with movement clearly visible.');

  const phases = [];
  const step = durationSec / frames.length;
  const edge = i => i === 0 ? 0 : i === moving.length ? durationSec : sampleTime(i, durationSec, frames.length);
  for (let i = 0; i < moving.length; i++) {
    const kind = moving[i] ? 'motion' : 'pause';
    if (phases.at(-1)?.kind !== kind) phases.push({kind, startSec: edge(i)});
    phases.at(-1).endSec = edge(i + 1);
  }
  const span = p => p.endSec - p.startSec;
  // Ignore partial holds at the clip edges and one-sample stops. A single
  // jump cut on either side is also insufficient to suggest a handoff.
  const minRun = 2 * step - 1e-6;
  const candidate = phases.filter((p, i) => p.kind === 'pause' && i && i + 1 < phases.length &&
    span(p) >= Math.max(0.75 - 1e-6, minRun) &&
    span(phases[i - 1]) >= minRun && span(phases[i + 1]) >= minRun)
    .sort((a, b) => span(b) - span(a))[0];
  return {
    ...(includeMotion ? {motion, motionGrid} : {}),
    durationSec, sampleCount: frames.length, motionFraction: moving.filter(Boolean).length / moving.length,
    phases, handoffSec: candidate ? (candidate.startSec + candidate.endSec) / 2 : null,
    reviewRequired: true,
  };
}

function openVideo(video, url, signal) {
  return new Promise((resolve, reject) => {
    signal?.throwIfAborted();
    const timer = setTimeout(failed, 12000);
    function clear() {
      clearTimeout(timer);
      video.removeEventListener('loadedmetadata', ready);
      video.removeEventListener('resize', ready);
      video.removeEventListener('loadeddata', ready);
      video.removeEventListener('error', failed);
      signal?.removeEventListener('abort', cancel);
    }
    function ready() {
      // WebKit may publish metadata before it reports the display size.
      if (!video.videoWidth || !video.videoHeight || Number.isNaN(video.duration)) return;
      clear(); resolve();
    }
    function failed() { clear(); reject(Error(decodeError)); }
    function cancel() { clear(); reject(signal.reason); }
    video.addEventListener('loadedmetadata', ready);
    video.addEventListener('resize', ready);
    video.addEventListener('loadeddata', ready);
    video.addEventListener('error', failed);
    signal?.addEventListener('abort', cancel, {once:true});
    video.src = url;
  });
}

// Bound decoding on the phone to at most 121 small frames. Hash the original
// bytes in chunks. Only a failed local range read needs a buffered copy.
export async function analyzeTaskVideo(file, {signal, onProgress, includeMotion = false} = {}) {
  signal?.throwIfAborted();
  check(file instanceof Blob && file.size >= 12 && file.size <= 128 * MiB,
    'Choose a local video up to 128 MiB.');
  const bytes = new Uint8Array(await file.slice(0, 12).arrayBuffer());
  signal?.throwIfAborted();
  const atom = String.fromCharCode(...bytes.slice(4, 8));
  const webm = [0x1a, 0x45, 0xdf, 0xa3].every((b, i) => b === bytes[i]);
  check(webm || ['ftyp', 'moov', 'mdat', 'wide', 'free'].includes(atom),
    'Choose a local MP4, MOV or WebM video.');

  const video = document.createElement('video'), canvas = document.createElement('canvas');
  video.preload = 'auto';
  video.playsInline = true;
  video.muted = true;
  // WebKit can fire seeked and report readyState 4 for a detached video
  // while drawing fully transparent frames. Keep it mounted during sampling.
  video.style.cssText = 'position:fixed;top:0;left:0;width:1px;height:1px;opacity:0;pointer-events:none';
  video.setAttribute('aria-hidden', 'true');
  let url = URL.createObjectURL(file);
  try {
    document.body.append(video);
    await openVideo(video, url, signal);
    const {duration, videoWidth: width, videoHeight: height} = video;
    check(Number.isFinite(duration) && duration >= 2 && duration <= 180,
      'Use a clip of 2–180 seconds showing one complete task.');
    check([width, height].every(n => n >= 32 && n <= 8192), 'Use video with 32–8192 pixels per side.');
    const scale = Math.min(1, 128 / Math.max(width, height));
    canvas.width = Math.max(1, Math.round(width * scale));
    canvas.height = Math.max(1, Math.round(height * scale));
    const ctx = canvas.getContext('2d', {willReadFrequently:true});
    check(ctx, 'This browser cannot read local video frames.');
    ctx.imageSmoothingQuality = 'high';
    const count = Math.min(maxSamples, 1 + Math.ceil(4 * duration));
    const frames = new Array(count);
    // WebKit can advance to the next keyframe on each small forward seek,
    // then repeat a near-end frame long enough to fake a handoff. Alternate
    // between the two halves, keeping the samples in chronological order.
    // Keep the final bin last. Some HEVC decoders stop responding to a
    // backward seek after presenting the clip's last frame.
    const split = Math.floor(count / 2);
    let reopened = false;
    for (let i = 0; i < count; i++) {
      const index = i === count - 1 ? i : Math.floor(i / 2) + (i % 2) * split;
      const t = sampleTime(index, duration, count);
      try {
        await seek(video, t, signal);
      } catch (error) {
        // WebKit sometimes reports MEDIA_ERR_NETWORK while reading the last
        // range of a large local MOV. Reopen the same immutable file once,
        // then retry that sample. Never silently drop a frame or a cancel.
        signal?.throwIfAborted();
        if (reopened || video.error?.code !== 2) throw error;
        reopened = true;
        const localCopy = new Blob([await file.arrayBuffer()], {type:file.type});
        signal?.throwIfAborted();
        URL.revokeObjectURL(url);
        url = URL.createObjectURL(localCopy);
        await openVideo(video, url, signal);
        await seek(video, t, signal);
      }
      signal?.throwIfAborted();
      check(video.readyState >= 2 && !video.error, decodeError);
      check(video.videoWidth === width && video.videoHeight === height,
        'Use a video with the same orientation and dimensions throughout.');
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
      const {data} = ctx.getImageData(0, 0, canvas.width, canvas.height);
      check(data.some((value, j) => j % 4 === 3 && value > 0), decodeError);
      const gray = new Uint8Array(data.length / 4);
      for (let j = 0, k = 0; j < gray.length; j++, k += 4) {
        gray[j] = (77 * data[k] + 150 * data[k+1] + 29 * data[k+2]) >> 8;
      }
      frames[index] = gray;
      onProgress?.(0.8 * (i + 1) / count);
    }
    signal?.throwIfAborted();
    const review = reviewTaskFrames(frames, duration, {includeMotion, sampleWidth: canvas.width});
    const digest = sha256.create();
    for (let i = 0; i < file.size; i += MiB) {
      const chunk = await file.slice(i, i + MiB).arrayBuffer();
      signal?.throwIfAborted();
      digest.update(new Uint8Array(chunk));
      onProgress?.(0.8 + 0.2 * ((i + chunk.byteLength) / file.size));
      signal?.throwIfAborted();
    }
    const hex = Array.from(digest.digest(), b => b.toString(16).padStart(2, '0')).join('');
    return {...review, width, height, sha256: hex};
  } finally {
    video.removeAttribute('src');
    video.load();
    video.remove();
    URL.revokeObjectURL(url);
    canvas.width = canvas.height = 0;
  }
}
