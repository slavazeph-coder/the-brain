import {evaluatePhoneSpan} from './phone-span.mjs';

// Browsers can advertise immersive AR but still deny required features at launch.
export async function supportsPhoneXR() {
  try {
    return !!(globalThis.isSecureContext && globalThis.XRWebGLLayer && globalThis.crypto?.randomUUID &&
      await globalThis.navigator?.xr?.isSessionSupported('immersive-ar'));
  } catch { return false; }
}

// Live capture thresholds, shared in intent with the native phone companion.
// A steady hold is a precondition for taking a sample, never an accuracy rating.
const HOLD_MS = 250, HOLD_FRAMES = 6, MAX_GAP_MS = 100;
const MAX_HIT_DRIFT = .010, MAX_CAMERA_DRIFT = .020;
const MIN_SHIFT = .20, MIN_ANGLE = Math.PI / 36;
const xyz = ({transform: {position: {x, y, z}}}) => [x, y, z];
const distance = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);

// Use the same pair of observation rays as evaluatePhoneSpan. Moving directly
// towards a mark can pass the translation threshold without adding parallax.
function viewChange(first, camera, point, range) {
  const shift = distance(first.camera, camera);
  const oldRange = distance(first.point, first.camera);
  const cosine = first.point.reduce((sum, v, i) =>
    sum + (v - first.camera[i]) / oldRange * ((point[i] - camera[i]) / range), 0);
  const degrees = Math.acos(Math.max(-1, Math.min(1, cosine))) * 180 / Math.PI;
  const enough = shift >= MIN_SHIFT && cosine <= Math.cos(MIN_ANGLE);
  // Round down to avoid displaying a passed threshold before it is reached.
  return {enough, text: `View shift ${Math.floor(shift * 100)} / 20 cm · Angle ${Math.floor(degrees * 10) / 10} / 5°`};
}

// A viewer-space ray is along -Z, which can project slightly off the screen centre.
// Match the indicator to the actual hit in a single full-screen phone viewport.
function project(view, point) {
  const mul = (m, v) => [0,1,2,3].map(i => m[i]*v[0] + m[i+4]*v[1] + m[i+8]*v[2] + m[i+12]*v[3]);
  const [x, y, , w] = mul(view.projectionMatrix, mul(view.transform.inverse.matrix, [...point, 1]));
  if (!(w > 0 && Math.abs(x) <= w && Math.abs(y) <= w)) return null;
  return [50 * (1 + x/w), 50 * (1 - y/w)];
}

function makeOverlay() {
  function add(parent, tag, text, css) {
    const node = document.createElement(tag);
    node.textContent = text;
    node.style.cssText = css;
    parent.append(node);
    return node;
  }
  const root = add(document.body, 'div', '', 'position:fixed;inset:0;visibility:hidden;color:white;font:16px/1.4 system-ui;text-align:center;');
  const card = 'position:absolute;left:50%;transform:translateX(-50%);width:min(92%,440px);background:#0b1321ed;border-radius:16px;padding:clamp(6px,10vh - 22px,12px) 12px;box-sizing:border-box;';
  const header = add(root, 'div', '', card + 'top:max(12px,env(safe-area-inset-top));');
  const step = add(header, 'strong', '', 'color:#86fae9;font-size:14px;');
  const hint = add(header, 'div', '', 'margin-top:4px;');
  const view = add(header, 'div', '', 'font-size:14px;font-variant-numeric:tabular-nums;margin-top:4px;');
  view.hidden = true;
  const reticle = add(root, 'div', '', 'position:absolute;top:50%;left:50%;transform:translate(-50%,-50%);width:30px;height:30px;border:2px solid;border-radius:50%;display:grid;place-items:center;box-shadow:0 0 2px black;');
  add(reticle, 'span', '', 'background:currentColor;width:5px;height:5px;border-radius:50%;box-shadow:0 0 2px black;');
  const footer = add(root, 'div', '', card + 'bottom:max(12px,env(safe-area-inset-bottom));');
  const status = add(footer, 'div', 'Finding a surface…', 'font-size:14px;margin-bottom:10px;');
  status.setAttribute('role', 'status');
  const row = add(footer, 'div', '', 'display:flex;gap:8px;');
  function button(name, primary = false) {
    const b = add(row, 'button', name, 'font:600 15px system-ui;min-height:48px;padding:8px;border:0;border-radius:12px;' +
      (primary ? 'flex:2;background:#86fae9;color:#0b1321;' : 'flex:1;background:#253043;color:white;'));
    b.type = 'button';
    return b;
  }
  const reset = button('Restart'), mark = button('Mark A', true), close = button('Exit');
  const meter = add(footer, 'div', '', 'margin-top:10px;height:5px;background:#364860;border-radius:5px;overflow:hidden;');
  meter.setAttribute('role', 'progressbar');
  meter.setAttribute('aria-label', 'Steady hold before marking');
  const fill = add(meter, 'div', '', 'height:100%;background:#86fae9;transform-origin:left;transform:scaleX(0);');
  let previous;
  function hold(fraction) {
    const pct = Math.floor(100 * Math.min(1, fraction));
    if (pct === previous) return;
    previous = pct;
    meter.setAttribute('aria-valuenow', String(pct));
    fill.style.transform = `scaleX(${pct / 100})`;
  }
  root.addEventListener('beforexrselect', event => event.preventDefault());
  for (const name of ['click','keydown']) root.addEventListener(name, event => event.stopPropagation());
  return {root, step, hint, view, reticle, status, reset, mark, close, hold};
}

/** Call directly from a user gesture. The immersive session owns no camera frames or uploads. */
export async function startPhoneXR({onCapture, onError, onClose}) {
  let ui, session, hits, frameId, closed = false;
  const lifetime = new AbortController(), options = {signal: lifetime.signal};
  async function finish({error, capture, ended = false} = {}) {
    if (closed) return;
    closed = true;
    lifetime.abort();
    if (session && !ended) {
      try {
        if (frameId != null) session.cancelAnimationFrame(frameId);
        hits?.cancel();
      } catch { /* A system interruption can invalidate the hit source first. */ }
      try { await session.end(); } catch { /* The system may have already ended AR. */ }
    }
    ui?.root.remove();
    try {
      if (error) onError(error);
      else if (capture) onCapture(capture);
    } finally { onClose(); }
  }

  try {
    if (!globalThis.isSecureContext || !globalThis.navigator?.xr || !globalThis.XRWebGLLayer || !globalThis.crypto?.randomUUID)
      throw Error('Use a secure browser with immersive AR support or import a phone capture.');
    ui = makeOverlay();
    session = await navigator.xr.requestSession('immersive-ar', {
      requiredFeatures: ['local', 'hit-test', 'dom-overlay'], domOverlay: {root: ui.root}
    });
    session.addEventListener('end', () => finish({ended:true}), options);
    window.addEventListener('pagehide', () => finish(), options);
    if (session.domOverlayState?.type !== 'screen') throw Error('Use a phone with a full-screen AR view.');
    const canvas = document.createElement('canvas');
    const gl = canvas.getContext('webgl', {xrCompatible:true, alpha:true});
    if (!gl) throw Error('AR graphics are unavailable. Close other camera apps and retry.');
    canvas.addEventListener('webglcontextlost', () => finish({error:Error('AR graphics stopped. Retry the scan.')}), options);
    const layer = new XRWebGLLayer(session, gl, {alpha:true});
    session.updateRenderState({baseLayer:layer});
    const [local, viewer] = await Promise.all(['local','viewer'].map(space => session.requestReferenceSpace(space)));
    if (closed) return;
    hits = await session.requestHitTestSource({space:viewer, entityTypes:['plane']});
    if (closed) return;

    const sessionId = crypto.randomUUID();
    const samples = [];
    let anchor, current, lastFrame;
    function showChange(change) {
      ui.view.hidden = !change;
      if (change) {
        if (ui.view.textContent !== change.text) ui.view.textContent = change.text;
        ui.view.style.color = change.enough ? '#86fae9' : '#ffcc77';
      }
    }
    function aim(message, sample = null, change = null) {
      showChange(change);
      ui.hold(sample ? 1 : 0);
      current = sample;
      if (!sample) anchor = null;
      ui.mark.disabled = !sample;
      ui.mark.style.opacity = sample ? '1' : '.55';
      ui.reticle.style.color = sample ? '#86fae9' : '#fff';
      if (ui.status.textContent !== message) ui.status.textContent = message;
    }
    function step(reason = '') {
      const n = samples.length;
      ui.step.textContent = `Pass ${n < 2 ? 1 : 2} of 2 · Point ${n % 2 ? 'B' : 'A'}`;
      ui.hint.textContent = reason || ['Aim at the first corner on a flat surface.', 'Aim at the other end.',
        'Step sideways. Aim at the same first corner.', 'Stay to the side. Aim at the second corner.'][n];
      ui.mark.textContent = n % 2 ? 'Mark B' : 'Mark A';
      aim('Scan the surface slowly.');
    }
    function restart(reason) { samples.length = 0; step(reason); }
    const lost = () => restart('Tracking changed. Scan the surface and start again at A.');
    local.addEventListener('reset', lost, options);
    session.addEventListener('visibilitychange', lost, options);
    ui.reset.onclick = () => restart();
    ui.close.onclick = () => finish();
    ui.mark.onclick = () => {
      if (closed || !current || session.visibilityState !== 'visible' || performance.now() - lastFrame > MAX_GAP_MS) {
        aim('Hold still until the ring turns green.');
        return;
      }
      samples.push(current);
      if (samples.length < 4) return step();
      const [a, b, secondA, secondB] = samples;
      const capture = {schema:'brainsnn.phone-span.v1', source:'webxr-plane', sessionId,
        units:'m', metricVerified:false, passes:[{a, b}, {a:secondA, b:secondB}]};
      try { evaluatePhoneSpan(capture); }
      catch (error) { restart(error.message + ' Start again at A.'); return; }
      finish({capture});
    };

    function update(time, frame) {
      if (session.visibilityState !== 'visible') return lost();
      const pose = frame.getViewerPose(local);
      if (!pose || pose.emulatedPosition) return lost();
      if (pose.views.length !== 1) throw Error('Use a single phone camera view for measuring.');
      const pointPose = frame.getHitTestResults(hits)[0]?.getPose(local);
      if (!pointPose || pointPose.emulatedPosition) return aim('Scan a well-lit, textured surface.');
      const point = xyz(pointPose), camera = xyz(pose), position = project(pose.views[0], point);
      if (!position) return aim('Bring the surface into view.');
      ui.reticle.style.left = position[0] + '%';
      ui.reticle.style.top = position[1] + '%';
      const range = distance(camera, point);
      if (!(range >= .35 && range <= 3)) return aim('Keep the phone 35 cm to 3 m from the target.');
      if (!Number.isFinite(time) || time < 0 || (samples.length && time/1000 <= samples.at(-1).time)) return lost();
      if (samples.length && time / 1000 - samples[0].time > 90)
        return restart('Time expired. Start again at A.');
      const change = samples.length >= 2 ? viewChange(samples[samples.length - 2], camera, point, range) : null;
      if (change && !change.enough) return aim('Move farther sideways for a new angle.', null, change);
      // Both clocks guard against queued/stale observations. No smoothed or
      // synthetic points enter the capture. Every mark is the latest live hit.
      const now = performance.now();
      const gap = !anchor || now - lastFrame > MAX_GAP_MS ||
        time <= anchor.lastTime || time - anchor.lastTime > MAX_GAP_MS;
      const moving = !gap && distance(anchor.camera, camera) > MAX_CAMERA_DRIFT;
      if (gap || moving || distance(anchor.point, point) > MAX_HIT_DRIFT) {
        aim(moving ? 'Slow down and hold the phone still.' : 'Keep the dot steady until the bar fills.', null, change);
        anchor = {point, camera, time, lastTime:time, count:1};
      } else {
        anchor.count++;
        anchor.lastTime = time;
        const progress = Math.min((time - anchor.time) / HOLD_MS, (anchor.count - 1) / (HOLD_FRAMES - 1));
        if (progress < 1) {
          showChange(change);
          ui.hold(progress);
        } else aim('Ready to mark', {point, camera, time:time/1000, tracking:'normal', depthResidualM:null}, change);
      }
      lastFrame = now;
    }
    function draw(time, frame) {
      if (closed) return;
      try {
        gl.bindFramebuffer(gl.FRAMEBUFFER, layer.framebuffer);
        gl.clearColor(0,0,0,0);
        gl.clear(gl.COLOR_BUFFER_BIT);
        update(time, frame);
        frameId = session.requestAnimationFrame(draw);
      } catch (error) { finish({error}); }
    }
    step();
    ui.root.style.visibility = 'visible';
    frameId = session.requestAnimationFrame(draw);
  } catch (error) {
    if (error.name === 'NotSupportedError') error = Error('This browser needs AR plane detection and screen controls. Import a phone capture instead.');
    if (error.name === 'NotAllowedError' || error.name === 'SecurityError') error = Error('Allow immersive AR in your browser to scan with this phone.');
    await finish({error});
  }
}
