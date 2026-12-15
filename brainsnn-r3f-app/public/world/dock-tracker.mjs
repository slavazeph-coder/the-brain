// Local, operator-seeded image tracking. A lost point stays lost until reseeded.
// Scores describe patch agreement, not object detection probabilities.
const R = 6, SIDE = R * 2 + 1, N = SIDE * SIDE;

function pyramid({width, height, data}) {
  const gray = new Uint8Array(width * height);
  for (let i = 0, j = 0; i < gray.length; i++, j += 4) {
    gray[i] = (77 * data[j] + 150 * data[j + 1] + 29 * data[j + 2]) >> 8;
  }
  const levels = [{width, height, pixels: gray}];
  while (levels.length < 4 && Math.min(width, height) >= 64) {
    const prev = levels.at(-1);
    width >>= 1;
    height >>= 1;
    const pixels = new Uint8Array(width * height);
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const j = y * 2 * prev.width + x * 2, k = j + prev.width;
        pixels[y * width + x] = (prev.pixels[j] + prev.pixels[j + 1] + prev.pixels[k] + prev.pixels[k + 1]) >> 2;
      }
    }
    levels.push({width, height, pixels});
  }
  return levels;
}

// A single edge has no measurable motion along the edge. Reject patches with
// a small second eigenvalue of the two-dimensional gradient structure tensor.
function template({width, height, pixels}, x, y) {
  if (x <= R || y <= R || x >= width - R - 1 || y >= height - R - 1) return null;
  const values = new Float32Array(N);
  let sum = 0, squares = 0, xx = 0, xy = 0, yy = 0, i = 0;
  for (let v = y - R; v <= y + R; v++) {
    for (let j = v * width + x - R; j <= v * width + x + R; j++) {
      const value = pixels[j], gx = pixels[j + 1] - pixels[j - 1], gy = pixels[j + width] - pixels[j - width];
      values[i++] = value;
      sum += value;
      squares += value * value;
      xx += gx * gx;
      xy += gx * gy;
      yy += gy * gy;
    }
  }
  const energy = squares - sum * sum / N;
  if (energy < N * 25 || xx + yy - Math.hypot(xx - yy, 2 * xy) < N * 32) return null;
  return {values, mean: sum / N, energy};
}

// Zero-mean normalized cross correlation tolerates exposure changes.
function score({width, height, pixels}, {values, mean, energy}, x, y) {
  if (x < R || y < R || x >= width - R || y >= height - R) return -1;
  let sum = 0, squares = 0, dot = 0, i = 0;
  for (let v = y - R; v <= y + R; v++) {
    for (let j = v * width + x - R; j <= v * width + x + R; j++) {
      const p = pixels[j];
      sum += p;
      squares += p * p;
      dot += p * values[i++];
    }
  }
  const variance = squares - sum * sum / N;
  return variance < N * 25 ? -1 : Math.min(1, (dot - mean * sum) / Math.sqrt(energy * variance));
}

function match(from, to, x, y) {
  let dx = 0, dy = 0, coarse = true;
  for (let level = from.length - 1; level >= 0; level--) {
    const u = x >> level, v = y >> level;
    const ref = template(from[level], u, v);
    dx *= 2;
    dy *= 2;
    if (!ref) continue;
    const radius = coarse ? 6 : 2;
    let best = -1, bx = 0, by = 0;
    for (let j = dy - radius; j <= dy + radius; j++) {
      for (let i = dx - radius; i <= dx + radius; i++) {
        const s = score(to[level], ref, u + i, v + j);
        if (s > best) { best = s; bx = i; by = j; }
      }
    }
    if (level === 0) {
      if (best < 0.78) return null;
      return {x: u + bx, y: v + by, score: best};
    }
    if (best >= 0.55) {
      dx = bx;
      dy = by;
      coarse = false;
    }
  }
  return null;
}

function follow(previous, current, origin, [u, v, trust], seed, sx, sy) {
  const x = Math.round(u * sx), y = Math.round(v * sy);
  const next = match(previous, current, x, y);
  if (!next) return null;
  const back = match(current, previous, next.x, next.y);
  if (!back || Math.hypot(back.x - x, back.y - y) > 1) return null;
  // Check the original appearance as well, so similar consecutive patches
  // cannot slowly walk away from the marked corner through an occlusion.
  const anchor = template(origin[0], Math.round(seed[0] * sx), Math.round(seed[1] * sy));
  if (!anchor) return null;
  const similarity = score(current[0], anchor, next.x, next.y);
  if (similarity < 0.6) return null;
  return [u + (next.x - x) / sx, v + (next.y - y) / sy, Math.min(trust, next.score, back.score, similarity)];
}

export function seek(video, t, signal) {
  signal?.throwIfAborted();
  if (!video.seeking && video.readyState >= 2 && video.currentTime === t) return;
  return new Promise((resolve, reject) => {
    const events = ['seeked', 'loadeddata', 'canplay', 'error', 'abort', 'emptied'];
    let pendingFrame;
    const timer = setTimeout(() => finish(Error('Timed out waiting for a decoded frame.')), 8000);
    function finish(error) {
      clearTimeout(timer);
      if (pendingFrame !== undefined) video.cancelVideoFrameCallback(pendingFrame);
      signal?.removeEventListener('abort', cancel);
      for (const event of events) video.removeEventListener(event, check);
      if (error !== undefined) reject(error);
      else resolve();
    }
    function cancel() { finish(signal.reason); }
    function check(event) {
      if (video.error || ['error', 'abort', 'emptied'].includes(event.type)) return finish(Error('Video could not be decoded.'));
      if (pendingFrame !== undefined || video.seeking || video.readyState < 2) return;
      if (Math.abs(video.currentTime - t) > 0.025) return finish(Error('Video moved during tracking.'));
      finish();
    }
    signal?.addEventListener('abort', cancel, {once: true});
    for (const event of events) video.addEventListener(event, check);
    try {
      // In Chromium, seeked can fire while drawImage still sees the previous
      // decoded picture. Wait for presentation as well where available.
      pendingFrame = video.requestVideoFrameCallback?.(() => {
        pendingFrame = undefined;
        check({type: 'presented'});
      });
      video.currentTime = t;
    } catch (error) { finish(error); }
  });
}

/** Sample one fixed view, in source pixels and absolute clip seconds.
 * The caller supplies a loaded video and owns its URL. Only three image
 * pyramids are retained, regardless of the duration of the clip.
 */
export async function trackClip(video, seeds, {startSeconds, endSeconds, hz, signal, onFrame} = {}) {
  signal?.throwIfAborted();
  const {videoWidth: w, videoHeight: h, duration, currentSrc} = video ?? {};
  if (!video?.readyState || video.error || !Number.isFinite(duration) || ![w, h].every(v => Number.isInteger(v) && v >= 32 && v <= 8192)) {
    throw Error('Load a video with finite duration and 32–8192 pixels per side.');
  }
  const span = endSeconds - startSeconds;
  if (![startSeconds, endSeconds, hz].every(Number.isFinite) || startSeconds < 0 || endSeconds > duration ||
      span <= 0 || span > 30 + 1e-8 || hz < 1 || hz > 10) throw Error('Select up to 30 seconds within this video at 1–10 Hz.');
  const valid = p => Array.isArray(p) && p.length === 3 && p.every(Number.isFinite) &&
    p[0] >= 0 && p[0] < w && p[1] >= 0 && p[1] < h && p[2] > 0 && p[2] <= 1;
  if (!Array.isArray(seeds) || seeds.length < 1 || seeds.length > 2 || new Set(seeds.map(s => s?.id)).size !== seeds.length ||
      ![...seeds].every(s => typeof s?.id === 'string' && s.id.trim() && Array.isArray(s.keypoints) && s.keypoints.length <= 15 &&
        s.keypoints.some(valid) && [...s.keypoints].every(p => p === null || valid(p)))) {
    throw Error('Mark visible keypoints in the first frame for one or two distinct objects.');
  }

  const scale = Math.min(1, 1280 / Math.max(w, h));
  const canvas = document.createElement('canvas');
  const width = canvas.width = Math.round(w * scale), height = canvas.height = Math.round(h * scale);
  const ctx = canvas.getContext('2d', {willReadFrequently: true});
  if (!ctx) throw Error('Cannot read local video frames in this browser.');
  video.pause();
  const frames = [];
  let previous, origin;
  // A metadata-only player can finish a no-op seek to zero without ever
  // decoding its first image. Force a real seek, then read time zero below.
  if (startSeconds === 0) await seek(video, Math.min(0.001, duration / 2), signal);
  for (let i = 0; i <= Math.floor(span * hz + 1e-8); i++) {
    // Seeking to duration itself can return an ended player with no image.
    const t = i === 0 ? startSeconds : Math.min(startSeconds + i / hz, endSeconds, duration - 0.001);
    // Some decoders truncate an exact frame boundary (e.g. 4.1 s) into
    // the previous frame. Nudge grid samples by 0.1 ms. Keep
    // the operator's initial frame and reported sampling grid unchanged.
    await seek(video, i ? t + 1e-4 : t, signal);
    signal?.throwIfAborted();
    if (video.error || !video.paused || currentSrc !== video.currentSrc || w !== video.videoWidth || h !== video.videoHeight) {
      throw Error('Video changed during tracking.');
    }
    ctx.clearRect(0, 0, width, height);
    ctx.drawImage(video, 0, 0, width, height);
    const image = ctx.getImageData(0, 0, width, height);
    const centre = (height >> 1) * width + (width >> 1);
    if (!image.data[4 * centre + 3]) throw Error('No image at the selected video time.');
    const current = pyramid(image);
    origin ??= current;
    const observations = seeds.map(({id, keypoints}, k) => ({
      id, keypoints: keypoints.map((seed, j) => {
        if (!i) return seed && [...seed];
        const last = frames[i - 1].observations[k].keypoints[j];
        return last && follow(previous, current, origin, last, seed, width / w, height / h);
      })
    }));
    const frame = {t, observations};
    frames.push(frame);
    previous = current;
    await onFrame?.(frame);
    signal?.throwIfAborted();
  }
  return frames;
}
