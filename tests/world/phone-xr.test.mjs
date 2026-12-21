import test from 'node:test';
import assert from 'node:assert/strict';
import {startPhoneXR, supportsPhoneXR} from '../../brainsnn-r3f-app/public/world/phone-xr.mjs';
import {evaluatePhoneSpan} from '../../brainsnn-r3f-app/public/world/phone-span.mjs';

class Element extends EventTarget {
  style = {};
  children = [];
  append(node) { this.children.push(node); }
  attributes = new Map();
  setAttribute(name, value) { this.attributes.set(name, value); }
  getAttribute(name) { return this.attributes.get(name); }
  remove() { this.removed = true; }
  getContext(type, options) {
    assert.equal(type, 'webgl');
    assert.equal(options.xrCompatible, true);
    return {bindFramebuffer(){}, clearColor(){}, clear(){}};
  }
}

// Simulated WebXR API, with no camera access. The measurement validator is the production one.
function browser(t) {
  const body = new Element(), local = new EventTarget(), events = [];
  const hits = {cancel() { events.push('cancel'); }};
  const session = Object.assign(new EventTarget(), {
    domOverlayState:{type:'screen'}, visibilityState:'visible',
    updateRenderState({baseLayer}) { this.layer = baseLayer; },
    async requestReferenceSpace(type) { return type === 'viewer' ? 'viewer' : local; },
    async requestHitTestSource(options) {
      assert.deepEqual(options, {space:'viewer',entityTypes:['plane']});
      return hits;
    },
    requestAnimationFrame(callback) { this.draw = callback; return 7; },
    cancelAnimationFrame(id) { assert.equal(id, 7); this.draw = null; },
    async end() { events.push('end'); this.dispatchEvent(new Event('end')); }
  });
  const xr = {
    isSessionSupported: async mode => mode === 'immersive-ar',
    async requestSession(mode, options) {
      assert.equal(mode, 'immersive-ar');
      assert.deepEqual(options.requiredFeatures, ['local','hit-test','dom-overlay']);
      assert.equal(options.domOverlay.root, body.children[0]);
      return session;
    },
  };
  let now = 1000;
  const globals = {isSecureContext:true, document:{body,createElement:() => new Element()}, navigator:{xr},
    XRWebGLLayer:class {}, window:new EventTarget(), performance:{now:() => now}};
  for (const [key,value] of Object.entries(globals)) {
    const original = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, {value,configurable:true});
    t.after(() => original ? Object.defineProperty(globalThis,key,original) : delete globalThis[key]);
  }
  async function start() {
    await startPhoneXR({onError:error => events.push(error), onCapture:raw => events.push(raw), onClose:() => events.push('close')});
    const root = body.children[0];
    if (!root) return {};
    const [header, reticle, footer] = root.children;
    const [reset, mark, exit] = footer.children[1].children;
    return {root, hint:header.children[1], reticle, reset, mark, exit,
      change:header.children[2], status:footer.children[0], meter:footer.children[2]};
  }
  function frame(x, cameraX = 0, {lost, emulated, noHit, z = -1.5} = {}) {
    const view = {transform:{inverse:{matrix:[1,0,0,0, 0,1,0,0, 0,0,1,0, -cameraX,0,0,1]}},
      projectionMatrix:[1,0,0,0, 0,1,0,0, .1,0,-1,-1, 0,0,-.2,0]};
    session.draw(now += 50, {
      getViewerPose:() => lost ? null : {views:[view], emulatedPosition:emulated, transform:{position:{x:cameraX,y:0,z:0}}},
      getHitTestResults:source => {
        assert.equal(source,hits);
        return noHit ? [] : [{getPose:() => ({transform:{position:{x,y:0,z}}})}];
      }
    });
  }
  function hold(...params) { for (let i = 0; i < 6; i++) frame(...params); }
  return {events, local, session, xr, start, frame, hold, delay:ms => {now += ms;}};
}

test('WebXR starts from a gesture, captures four stable hits and closes before delivering evidence', async t => {
  const {start, hold, frame, session, events} = browser(t);
  assert.equal(await supportsPhoneXR(), true);
  const {reticle, mark, root} = await start();
  assert.ok(session.layer instanceof XRWebGLLayer);
  const tapped = new Event('click', {bubbles:true});
  let blocked;
  root.addEventListener('click', e => { blocked = e.cancelBubble; });
  root.dispatchEvent(tapped);
  assert.equal(blocked, true);
  frame(0);
  assert.equal(mark.disabled, true);
  assert.equal(reticle.style.left,'45%'); // Off-centre principal point
  for (const [x,eye] of [[0,0],[1,0],[0,.4],[1,.4]]) {
    hold(x,eye);
    assert.equal(mark.disabled, false);
    mark.onclick();
  }
  await Promise.resolve();
  const raw = events[2];
  assert.deepEqual(events,['cancel','end',raw,'close']);
  assert.equal(raw.source,'webxr-plane');
  assert.equal(evaluatePhoneSpan(raw).distanceM,1);
  assert.equal(root.removed,true);
  assert.equal(session.draw,null);
});

test('No mark for jitter, poor range, absent planes, stale frames or insufficient movement', async t => {
  const {start, frame, hold, delay, events} = browser(t);
  const {mark, exit} = await start();
  frame(0); frame(.02); frame(.04);
  assert.equal(mark.disabled,true);
  hold(0,0,{z:-4});
  assert.equal(mark.disabled,true);
  hold(0); frame(0,0,{noHit:true});
  assert.equal(mark.disabled,true);
  hold(0); delay(500); mark.onclick();
  assert.equal(mark.textContent,'Mark A');
  hold(0); mark.onclick(); hold(1); mark.onclick(); hold(0,.1);
  assert.equal(mark.disabled,true);
  await exit.onclick();
  assert.deepEqual(events,['cancel','end','close']);
});

test('Tracking loss, reset and app switching discard all selections and external end closes once', async t => {
  const {start, local, session, frame, hold, events} = browser(t);
  const {mark, root} = await start();
  for (const interrupt of [() => frame(0,0,{lost:true}), () => frame(0,0,{emulated:true}),
    () => local.dispatchEvent(new Event('reset')), () => session.dispatchEvent(new Event('visibilitychange'))]) {
    hold(0); mark.onclick();
    assert.equal(mark.textContent,'Mark B');
    interrupt();
    assert.equal(mark.textContent,'Mark A');
    assert.equal(mark.disabled,true);
  }
  session.dispatchEvent(new Event('end'));
  session.dispatchEvent(new Event('end'));
  assert.deepEqual(events,['close']);
  assert.equal(root.removed,true);
});

test('A wrong endpoint asks for a new pass without accepting an estimate', async t => {
  const {start, hold, events} = browser(t);
  const {mark, hint, exit} = await start();
  for (const [x,camera] of [[0,0],[1,0],[0,.4],[.85,.4]]) { hold(x,camera); mark.onclick(); }
  assert.match(hint.textContent,/endpoints moved/);
  assert.equal(mark.textContent,'Mark A');
  assert.equal(mark.disabled,true);
  await exit.onclick();
  assert.deepEqual(events,['cancel','end','close']);
});

test('Failure after opening an unsupported overlay ends the session', async t => {
  const {session,start,events} = browser(t);
  session.domOverlayState = null;
  const {root} = await start();
  assert.deepEqual(events,['end',events[1],'close']);
  assert.match(events[1].message,/full-screen/);
  assert.equal(root.removed,true);
});

test('Browser support and permission failures cleanly return control to the caller', async t => {
  const {xr,start,events} = browser(t);
  xr.isSessionSupported = async () => { throw Error('Blocked'); };
  xr.requestSession = async () => { throw new DOMException('Rejected','NotAllowedError'); };
  assert.equal(await supportsPhoneXR(),false);
  const {root} = await start();
  assert.equal(root.removed,true);
  assert.deepEqual(events,[events[0],'close']);
  assert.match(events[0].message,/Allow immersive AR/);
});

test('hold meter needs six observations over 250 ms and restarts on camera or hit drift', async t => {
  const {start, frame, hold, delay} = browser(t);
  const {mark, meter, status, exit} = await start();
  const percent = () => Number(meter.getAttribute('aria-valuenow'));
  assert.equal(meter.getAttribute('role'),'progressbar');
  assert.equal(percent(),0);
  frame(0);
  for (let i=1; i<=4; i++) {
    frame(0);
    assert.equal(percent(),i*20);
    assert.equal(mark.disabled,true);
  }
  frame(0);
  assert.equal(percent(),100);
  assert.equal(mark.disabled,false);
  frame(0,.021);  // Same plane hit, but phone moved.
  assert.equal(percent(),0);
  assert.equal(mark.disabled,true);
  assert.match(status.textContent,/Slow down/);
  hold(0,.021);
  frame(.011,.021);
  assert.equal(mark.disabled,true);
  assert.equal(percent(),0);
  hold(.011,.021);
  delay(51);
  frame(.011,.021);
  assert.equal(percent(),0);
  assert.equal(mark.disabled,true);
  // Time alone cannot fill the bar at 10 frames/second.
  for (let i=0; i<4; i++) {delay(50); frame(.011,.021);}
  assert.equal(mark.disabled,true);
  assert.equal(percent(),80);
  frame(.011,.021);
  assert.equal(percent(),100);
  frame(.011,.021,{noHit:true});
  assert.equal(percent(),0);
  assert.equal(mark.disabled,true);
  await exit.onclick();
});

test('second pass checks viewing angle at each mark before accepting a hold', async t => {
  const {start, hold, events} = browser(t);
  const {mark, meter, change} = await start();
  const at = (x, cameraX) => hold(x,cameraX,{z:-2.8});
  at(0,0);
  mark.onclick();
  at(1,.15);
  mark.onclick();
  assert.equal(change.hidden,true);
  at(0,.21);
  assert.equal(mark.disabled,true);
  assert.equal(change.hidden,false);
  assert.match(change.textContent,/21 \/ 20 cm · Angle 4.2 \/ 5°/);
  assert.equal(meter.getAttribute('aria-valuenow'),'0');
  at(0,.4);
  assert.equal(mark.disabled,false);
  mark.onclick();
  assert.equal(change.hidden,true);
  at(1,.35); // Check B against its own first pass, not the first observation of A.
  assert.equal(mark.disabled,true);
  at(1,.6);
  assert.equal(mark.disabled,false);
  mark.onclick();
  await Promise.resolve();
  const result = evaluatePhoneSpan(events[2]);
  assert.equal(result.distanceM,1);
  assert.equal(result.metricVerified,false);
});

test('freshness is checked at tap time and an expired second pass discards the first', async t => {
  const {start, hold, delay, frame, events} = browser(t);
  const {mark, hint, meter, change, exit} = await start();
  hold(0);
  delay(101);
  mark.onclick();
  assert.equal(mark.textContent,'Mark A');
  assert.equal(meter.getAttribute('aria-valuenow'),'0');
  hold(0); mark.onclick();
  hold(1); mark.onclick();
  hold(0,.4);
  assert.equal(change.hidden,false);
  delay(90001);
  frame(0,.4);
  assert.match(hint.textContent,/Time expired/);
  assert.equal(mark.disabled,true);
  assert.equal(change.hidden,true);
  assert.equal(meter.getAttribute('aria-valuenow'),'0');
  await exit.onclick();
  assert.deepEqual(events,['cancel','end','close']);
});
