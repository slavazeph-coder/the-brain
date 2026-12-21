import { trackClip } from '../../world/dock-tracker.mjs';

const hz = 5;
const seconds = t => t.toFixed(1) + ' s';

// The fixed camera and a small textured mark are essential. Treat the first
// missing observation as final. No extrapolation or automatic reacquisition.
// Require motion on both sides of a pause so that partial waits at the edges
// of the recording are not offered as whole clearance delays.
export function reviewCartTrack(frames, width, height) {
  if (!frames?.length || ![width, height].every(n => Number.isInteger(n) && n >= 32 && n <= 8192)) {
    return { samples: [], lostAt: 0, pauses: [] };
  }
  const tolerance = 2 * Math.max(1, Math.max(width, height) / 1280);
  const moved = (a, b) => Math.hypot(a.x - b.x, a.y - b.y) > tolerance;
  const samples = [], pauses = [];
  let first = 0;
  for (const frame of frames) {
    const index = samples.length;
    const point = frame?.observations?.find(o => o?.id === 'cart')?.keypoints?.[0];
    const t = frame?.t;
    if (!Number.isFinite(t) || Math.abs(t - index / hz) > 0.002 ||
        !Array.isArray(point) || point.length !== 3 || !point.every(Number.isFinite) ||
        point[0] < 0 || point[0] >= width || point[1] < 0 || point[1] >= height || point[2] < 0.6 || point[2] > 1) {
      return { samples, lostAt: index / hz, pauses: [] };
    }
    const [x, y] = point;
    const sample = { t, x, y };
    samples.push(sample);
    const anchor = samples[first];
    if (!moved(sample, anchor)) continue;
    const previous = samples[index - 1];
    const duration = previous.t - anchor.t;
    if (first && duration >= 1 - 1e-6 && moved(samples[first - 1], anchor) && moved(previous, sample)) {
      pauses.push({ first, last: index - 1, duration: Math.round(duration * 10) / 10 });
    }
    first = index;
  }
  return { samples, lostAt: null, pauses };
}

const instructions = 'Tap a distinct corner on the cart in the first frame, or set the mark with the arrow keys.';
const template = `
  <p>Use a steady, fixed camera and an empty corridor. Include the cart moving before and after a stop. No people or personal details. The video stays in this tab.</p>
  <div class="clip-actions">
    <label data-file>Local MP4, MOV or WebM · 1–30 seconds · up to 128 MiB
      <input type="file" accept="video/mp4,video/quicktime,video/webm">
    </label>
    <button type="button" data-action="reset" hidden>Remove clip</button>
  </div>
  <p role="status"></p>
  <div data-stage hidden>
    <div class="clip-screen">
      <video muted playsinline preload="auto" disablepictureinpicture></video>
      <canvas tabindex="0" aria-label="Cart marker. Tap the first frame or use the arrow keys. Hold Shift for larger steps."></canvas>
    </div>
    <div class="clip-actions">
      <button type="button" data-action="track" disabled>Track cart</button>
      <button type="button" data-action="retry" hidden>Mark again</button>
      <span data-time></span>
    </div>
    <input type="range" min="0" step="1" value="0" aria-label="Review cart samples" hidden>
    <p>Five samples per second. The line shows motion in the image only. A pause could be a stop for another reason. This cannot measure distance or confirm a route is clear.</p>
    <div data-review hidden>
      <label>Possible wait <select aria-label="Choose a pause"></select></label>
      <label><input type="checkbox"> I checked that the full pause shows a wait for clearance.</label>
      <button type="button" data-action="apply" disabled>Use wait estimate</button>
    </div>
  </div>`;

export function attachClip(host, onPatch) {
  host.innerHTML = template;
  const find = selector => host.querySelector(selector);
  const button = action => find('[data-action="' + action + '"]');
  const input = find('[type=file]'), stage = find('[data-stage]'), canvas = find('canvas');
  const timeline = find('[type=range]'), review = find('[data-review]');
  const select = find('select'), confirm = find('[type=checkbox]'), status = find('[role=status]');
  let video = find('video');
  let controller, url, point, track, mode;
  const message = text => { status.textContent = text; };

  function reset() {
    controller?.abort();
    controller = null;
    if (url) {
      video.pause();
      video.removeAttribute('src');
      video.load();
      URL.revokeObjectURL(url);
      url = null;
    }
    mode = 'empty';
    point = track = null;
    canvas.width = 0;
    find('[data-file]').hidden = false;
    stage.hidden = button('reset').hidden = timeline.hidden = review.hidden = true;
    input.value = '';
    select.replaceChildren();
    message('');
  }

  function draw(samples, index) {
    const ctx = canvas.getContext('2d');
    const { videoWidth: width, videoHeight: height } = video;
    const unit = width / Math.max(1, canvas.getBoundingClientRect().width);
    ctx.setTransform(canvas.width / width, 0, 0, canvas.height / height, 0, 0);
    ctx.clearRect(0, 0, width, height);
    if (!samples.length) return;
    ctx.beginPath();
    for (const sample of samples) ctx.lineTo(sample.x, sample.y);
    ctx.lineWidth = 4 * unit;
    ctx.strokeStyle = '#051116';
    ctx.stroke();
    ctx.lineWidth = 2 * unit;
    ctx.strokeStyle = '#73ebd3';
    ctx.stroke();
    const p = samples[index];
    if (!p) return;
    ctx.beginPath();
    ctx.arc(p.x, p.y, 9 * unit, 0, 2 * Math.PI);
    ctx.lineWidth = 5 * unit;
    ctx.strokeStyle = '#051116';
    ctx.stroke();
    ctx.lineWidth = 3 * unit;
    ctx.strokeStyle = '#f4f8fa';
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(p.x, p.y, 2 * unit, 0, 2 * Math.PI);
    ctx.fillStyle = '#73ebd3';
    ctx.fill();
  }

  function mark(x, y) {
    if (mode !== 'mark') return;
    point = { x: Math.max(0, Math.min(video.videoWidth - 1, x)), y: Math.max(0, Math.min(video.videoHeight - 1, y)) };
    draw([point], 0);
    button('track').disabled = false;
    message('Check the mark on the cart before tracking.');
  }
  canvas.onclick = event => {
    const box = canvas.getBoundingClientRect();
    mark((event.clientX - box.left) * video.videoWidth / box.width, (event.clientY - box.top) * video.videoHeight / box.height);
  };
  canvas.onkeydown = event => {
    if (mode !== 'mark' || !['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(event.key)) return;
    event.preventDefault();
    const step = event.shiftKey ? Math.max(5, Math.round(video.videoWidth / 30)) : 1;
    mark((point?.x ?? video.videoWidth / 2) + step * ((event.key === 'ArrowRight') - (event.key === 'ArrowLeft')),
      (point?.y ?? video.videoHeight / 2) + step * ((event.key === 'ArrowDown') - (event.key === 'ArrowUp')));
  };

  function prepare() {
    point = track = null;
    stage.hidden = button('track').hidden = false;
    review.hidden = timeline.hidden = button('retry').hidden = true;
    button('track').disabled = true;
    mode = 'mark';
    find('[data-time]').textContent = seconds(0);
    draw([], 0);
    message(instructions);
  }

  function failed(text) {
    const wasTracking = mode === 'tracking' || mode === 'review';
    reset();
    message(text);
    if (wasTracking) onPatch({ cart: 'unknown' });
  }

  input.onchange = async () => {
    const file = input.files?.[0];
    if (!file) return;
    reset();
    if (file.size > 128 * 1024 * 1024 || !file.size) return message('Use a video up to 128 MiB.');
    controller = new AbortController();
    const { signal } = controller;
    // Only allow local video containers, never playlists pointing to other URLs.
    let header;
    try {
      header = new Uint8Array(await file.slice(0, 12).arrayBuffer());
    } catch {
      if (!signal.aborted) failed('Could not read the selected video.');
      return;
    }
    if (signal.aborted) return;
    const iso = String.fromCharCode(...header.slice(4, 8)) === 'ftyp';
    const webm = [0x1a, 0x45, 0xdf, 0xa3].every((byte, i) => header[i] === byte);
    if (!iso && !webm) return failed('Could not decode this clip. Use a local MP4, MOV or WebM.');
    // A new media element prevents late decode events from a previous file.
    const next = video.cloneNode(false);
    video.replaceWith(next);
    video = next;
    video.muted = true;
    url = URL.createObjectURL(file);
    find('[data-file]').hidden = true;
    button('reset').hidden = false;
    mode = 'loading';
    message('Opening the first frame…');
    const timer = setTimeout(() => failed('Could not load the clip. Try a shorter video.'), 15000);
    signal.addEventListener('abort', () => clearTimeout(timer), { once: true });
    video.addEventListener('error', () => failed('Could not decode this clip. Try a browser-compatible video.'), { signal });
    video.addEventListener('loadeddata', () => {
      clearTimeout(timer);
      if (!(video.duration >= 1 && video.duration <= 30) ||
          ![video.videoWidth, video.videoHeight].every(n => n >= 32 && n <= 8192)) {
        return failed('Use a clip of 1–30 seconds, 32–8192 pixels on each side.');
      }
      const scale = Math.min(1, 1280 / Math.max(video.videoWidth, video.videoHeight));
      canvas.width = Math.round(video.videoWidth * scale);
      canvas.height = Math.round(video.videoHeight * scale);
      prepare();
    }, { once: true, signal });
    video.src = url;
  };

  function show(index) {
    const sample = track.samples[index];
    const t = sample ? sample.t : track.lostAt;
    timeline.value = index;
    timeline.setAttribute('aria-valuetext', seconds(t));
    video.currentTime = Math.min(t, video.duration - 0.001);
    find('[data-time]').textContent = seconds(t) + (sample ? '' : ' · track lost');
    draw(track.samples, index);
  }

  function choosePause() {
    const pause = track.pauses[select.selectedIndex];
    confirm.checked = false;
    button('apply').disabled = true;
    button('apply').textContent = 'Use ' + seconds(pause.duration) + ' as the estimated wait';
    show(pause.first);
  }

  button('track').onclick = async () => {
    if (mode !== 'mark' || !point) return;
    const { signal } = controller;
    const samples = [];
    mode = 'tracking';
    button('track').disabled = true;
    message('Tracking locally. Remove the clip to cancel.');
    try {
      const frames = await trackClip(video, [{ id: 'cart', keypoints: [[point.x, point.y, 1]] }], {
        startSeconds: 0, endSeconds: video.duration, hz, signal,
        onFrame(frame) {
          const p = frame.observations[0].keypoints[0];
          if (p) samples.push({ x: p[0], y: p[1] });
          draw(samples, p ? samples.length - 1 : -1);
          find('[data-time]').textContent = seconds(frame.t) + ' / ' + seconds(video.duration);
          if (!p && mode === 'tracking') {
            mode = 'lost';
            message('Lost the mark at ' + seconds(frame.t) + '. Grace is holding the plan.');
            onPatch({ cart: 'unknown' });
          }
        },
      });
      if (signal.aborted) return;
      track = reviewCartTrack(frames, video.videoWidth, video.videoHeight);
      const lost = track.lostAt !== null;
      if (lost && mode !== 'lost') onPatch({ cart: 'unknown' });
      if (signal.aborted) return;
      mode = 'review';
      button('track').hidden = true;
      button('retry').hidden = timeline.hidden = false;
      timeline.max = String(track.samples.length - (lost ? 0 : 1));
      show(Number(timeline.max));
      if (lost) return message('Lost the mark at ' + seconds(track.lostAt) + '. The cart position is unknown. Mark a clearer corner and try again.');
      if (!track.pauses.length) return message('No complete pause of at least one second. Review the path or mark another corner.');
      message('Review the marked pause and scrub the video to check it. Applying a wait estimate never clears the cart.');
      review.hidden = false;
      select.replaceChildren(...track.pauses.map(({ first, last, duration }) =>
        new Option(seconds(track.samples[first].t) + ' – ' + seconds(track.samples[last].t) + ' (' + seconds(duration) + ')')));
      choosePause();
    } catch {
      if (!signal.aborted) failed('Tracking stopped. Confirm the obstruction before continuing.');
    }
  };
  timeline.oninput = () => show(timeline.valueAsNumber);
  select.onchange = choosePause;
  confirm.onchange = () => { button('apply').disabled = !confirm.checked; };
  button('apply').onclick = () => {
    if (!confirm.checked || !track || track.lostAt !== null || mode !== 'review') return;
    const { duration } = track.pauses[select.selectedIndex];
    confirm.checked = false;
    button('apply').disabled = true;
    message('Applied the estimated wait to this simulation. The cart status has not changed.');
    onPatch({ clearanceSeconds: duration });
  };
  button('retry').onclick = () => {
    button('retry').hidden = timeline.hidden = review.hidden = true;
    if (!video.seeking && video.currentTime === 0) return prepare();
    video.addEventListener('seeked', prepare, { once: true, signal: controller.signal });
    video.currentTime = 0;
  };
  button('reset').onclick = reset;
  window.addEventListener('pagehide', reset);
  return { reset };
}
