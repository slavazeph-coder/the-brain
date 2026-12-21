import {evaluatePhoneSpan} from './phone-span.mjs';

// Browsers can advertise immersive AR but still deny required features at launch.
export async function supportsPhoneXR() {
  try {
    return !!(globalThis.isSecureContext && globalThis.XRWebGLLayer && globalThis.crypto?.randomUUID &&
      await globalThis.navigator?.xr?.isSessionSupported('immersive-ar'));
  } catch { return false; }
}

const xyz = ({transform: {position: {x, y, z}}}) => [x, y, z];
const distance = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);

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
  const card = 'position:absolute;left:50%;transform:translateX(-50%);width:min(92%,440px);background:#0b1321ed;border-radius:16px;padding:12px;box-sizing:border-box;';
  const header = add(root, 'div', '', card + 'top:max(12px,env(safe-area-inset-top));');
  const step = add(header, 'strong', '', 'color:#86fae9;font-size:14px;');
  const hint = add(header, 'div', '', 'margin-top:4px;');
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
  root.addEventListener('beforexrselect', event => event.preventDefault());
  for (const name of ['click','keydown']) root.addEventListener(name, event => event.stopPropagation());
  return {root, step, hint, reticle, status, reset, mark, close};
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
    function aim(message, sample = null) {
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
        'Move sideways at least 20 cm. Aim at the same first corner.', 'Stay to the side. Mark the same second corner.'][n];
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
      if (closed || !current || session.visibilityState !== 'visible' || performance.now() - lastFrame > 150) {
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
      if (samples.length >= 2 && distance(camera, samples[samples.length - 2].camera) < .2)
        return aim('Move the phone sideways at least 20 cm.');
      // Wait for a short stable interval, but always keep an actual individual hit.
      const now = performance.now();
      if (!anchor || now - lastFrame > 150 || distance(anchor.point, point) > .012) {
        aim('Hold still until the ring turns green.');
        anchor = {point, time};
      }
      lastFrame = now;
      if (time - anchor.time >= 100) aim('Ready to mark', {point, camera, time:time/1000, tracking:'normal', depthResidualM:null});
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
