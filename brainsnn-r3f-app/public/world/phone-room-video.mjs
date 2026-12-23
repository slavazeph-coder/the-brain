// A file never leaves the browser. Width and height refer to the displayed,
// orientation-corrected image. timeMs is the requested seek time, not a
// sensor timestamp. A decoder may return repeated frames for low-rate clips.
const MAX_BYTES = 256 * 1024 * 1024;
const MAX_EDGE = 960;
const check = (condition, message) => { if (!condition) throw Error(message); };

// Read the header before exposing a blob to an HTML media element. A
// playlist with a video extension is not a local raster source.
async function checkContainer(file) {
  const b = new Uint8Array(await file.slice(0, 12).arrayBuffer());
  const ebml = b[0] === 0x1a && b[1] === 0x45 && b[2] === 0xdf && b[3] === 0xa3;
  const atom = String.fromCharCode(...b.slice(4, 8));
  check(ebml || ['ftyp', 'moov', 'mdat', 'free', 'wide'].includes(atom),
    'Choose an MP4, MOV or WebM video file.');
}

function waitFor(video, event, action, signal) {
  return new Promise((resolve, reject) => {
    signal?.throwIfAborted();
    const timer = setTimeout(failed, 12000);
    function clear() {
      clearTimeout(timer);
      video.removeEventListener(event, ready);
      video.removeEventListener('error', failed);
      signal?.removeEventListener('abort', cancelled);
    }
    function ready() { clear(); resolve(); }
    function cancelled() { clear(); reject(signal.reason); }
    function failed() {
      clear();
      reject(Error('Video decoding failed. Try a seekable MP4, MOV or WebM supported by this browser.'));
    }
    video.addEventListener(event, ready);
    video.addEventListener('error', failed);
    signal?.addEventListener('abort', cancelled, {once:true});
    try { action(); } catch (error) { clear(); reject(error); }
  });
}

// Chromium may still draw the previous frame at the seeked event. Let the
// compositor present this frame first. Paused clips may already have presented
// it, and hidden tabs throttle both callbacks, so neither can block a seek.
export function waitForPresentation(video, signal) {
  return new Promise((resolve, reject) => {
    signal?.throwIfAborted();
    let frame, paint;
    const timer = setTimeout(done, 150);
    function done() {
      clearTimeout(timer);
      if (frame !== undefined) video.cancelVideoFrameCallback(frame);
      cancelAnimationFrame(paint);
      signal?.removeEventListener('abort', done);
      if (signal?.aborted) reject(signal.reason);
      else resolve();
    }
    signal?.addEventListener('abort', done, {once:true});
    if (video.requestVideoFrameCallback && video.cancelVideoFrameCallback)
      frame = video.requestVideoFrameCallback(done);
    paint = requestAnimationFrame(() => { paint = requestAnimationFrame(done); });
  });
}

export async function samplePhoneVideo(file, {count = 8, signal} = {}) {
  signal?.throwIfAborted();
  check(file instanceof File && file.size >= 12 && file.size <= MAX_BYTES, 'Choose a local phone video up to 256 MiB.');
  check(Number.isInteger(count) && count >= 2 && count <= 16, 'Sample 2 to 16 frames.');
  await checkContainer(file);
  signal?.throwIfAborted();
  const video = document.createElement('video'), canvas = document.createElement('canvas');
  video.preload = 'auto';
  video.playsInline = true;
  video.muted = true;
  const url = URL.createObjectURL(file);
  try {
    await waitFor(video, 'loadedmetadata', () => { video.src = url; }, signal);
    const {videoWidth:sourceWidth, videoHeight:sourceHeight, duration} = video;
    check(Number.isFinite(duration) && duration >= count / 60 && duration <= 300,
      'Use a seekable video up to 5 minutes or choose fewer frames for a short clip.');
    check(sourceWidth > 0 && sourceHeight > 0 && sourceWidth * sourceHeight <= 4096 * 2304,
      'Choose a phone video up to 4K.');
    const scale = Math.min(1, MAX_EDGE / Math.max(sourceWidth, sourceHeight));
    const width = Math.round(sourceWidth * scale), height = Math.round(sourceHeight * scale);
    check(Math.min(width, height) >= 32, 'The video is too narrow to track features.');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d', {willReadFrequently:true});
    check(ctx, 'Canvas decoding is unavailable.');
    ctx.imageSmoothingQuality = 'high';
    const frames = [];
    for (let i = 0; i < count; i++) {
      const time = duration * (i + .5) / count;
      await waitFor(video, 'seeked', () => { video.currentTime = time; }, signal);
      await waitForPresentation(video, signal);
      signal?.throwIfAborted();
      check(video.videoWidth === sourceWidth && video.videoHeight === sourceHeight,
        'Use a video with the same orientation and dimensions throughout.');
      check(video.readyState >= 2, 'The requested video frame is unavailable.');
      ctx.drawImage(video, 0, 0, width, height);
      frames.push({timeMs:Math.round(time * 1000), rgba:ctx.getImageData(0, 0, width, height).data});
    }
    return {width, height, sourceWidth, sourceHeight, durationMs:Math.round(duration * 1000), frames};
  } finally {
    video.removeAttribute('src');
    video.load();
    URL.revokeObjectURL(url);
    canvas.width = canvas.height = 0;
  }
}
