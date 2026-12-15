/** Operator-local camera review. No message bridge, network requests or storage. */
import {authoredRecovery, createRecoveryStream, recoverMultiview, recoveryRig, verifyRecovery} from './multiview-recovery.mjs';
import {MAX_BYTES,MAX_FRAMES} from './multiview-evidence.mjs';

const $ = id => document.getElementById('recovery-' + id);
const fmt = (n,d=2) => Number.isFinite(n) ? n.toFixed(d) : '—';
const colors = {reference:'#97cce0', witness:'#b8a7f6', recovered:'#8de7c1',
  stable:'#9ce7fa', excluded:'#f5c579', missing:'#9ba8bc'};
const element = (tag, text) => {
  const node = document.createElement(tag);
  node.textContent = text;
  return node;
};

// Decoding spans chunks, including partial UTF-8 sequences. Cancel when the source
// changes, including while read() is still waiting for the next observation.
async function* readLines(stream, signal) {
  const reader = stream.getReader(), decoder = new TextDecoder('utf-8', {fatal:true});
  const cancel = () => { void reader.cancel().catch(() => {}); };
  let pending = '', size = 0;
  signal.addEventListener('abort', cancel, {once:true});
  try {
    while (true) {
      signal.throwIfAborted();
      const {done, value} = await reader.read();
      signal.throwIfAborted();
      if (!done && (!(value instanceof Uint8Array) || (size += value.byteLength) > MAX_BYTES))
        throw Error('Supply UTF-8 byte chunks up to 8 MiB in total.');
      pending += done ? decoder.decode() : decoder.decode(value,{stream:true});
      const rows = pending.split('\n');
      pending = done ? '' : rows.pop();
      for (const row of rows) {
        signal.throwIfAborted();
        if (row.trim()) yield JSON.parse(row);
      }
      if (done) break;
    }
  } finally {
    signal.removeEventListener('abort',cancel);
    cancel();
    reader.releaseLock();
  }
}

function plot(frame, edges) {
  const canvas = $('plot'), ctx = canvas.getContext('2d');
  const w = canvas.clientWidth, h = canvas.clientHeight, ratio = Math.min(2, devicePixelRatio || 1);
  canvas.width = Math.round(w * ratio);
  canvas.height = Math.round(h * ratio);
  if (!frame || w<2 || h<2) return;
  ctx.setTransform(ratio,0,0,ratio,0,0);
  ctx.font = '12px system-ui';
  ctx.strokeStyle = '#233746';
  for (let i=1;i<8;i++) {
    ctx.beginPath();
    ctx.moveTo(w*i/8,0); ctx.lineTo(w*i/8,h);
    ctx.moveTo(0,h*i/8); ctx.lineTo(w,h*i/8);
    ctx.stroke();
  }
  const known = new Map(frame.points.filter(p=>p.pointM).map(p=>[p.id,p.pointM]));
  const located = frame.cameras.filter(c=>c.centreM!==null);
  const all = [...located.map(c=>c.centreM),...known.values()];
  if (!all.length) return;
  const xs = all.map(p=>p[0]), zs = all.map(p=>p[2]);
  const x0 = Math.min(...xs), z0 = Math.min(...zs);
  const dx = Math.max(...xs)-x0, dz = Math.max(...zs)-z0;
  const scale = Math.max(1,Math.min(w-55,h-62))/Math.max(1,dx,dz);
  const xy = p => [w/2+(p[0]-x0-dx/2)*scale, h/2+(p[2]-z0-dz/2)*scale];
  ctx.strokeStyle = '#6fabbd';
  for (const [a,b] of edges) {
    if (!known.has(a)||!known.has(b)) continue;
    ctx.beginPath(); ctx.moveTo(...xy(known.get(a))); ctx.lineTo(...xy(known.get(b))); ctx.stroke();
  }
  ctx.fillStyle = '#f6bc65';
  for (const p of known.values()) {
    ctx.beginPath(); ctx.arc(...xy(p),3,0,2*Math.PI); ctx.fill();
  }
  // Only contributing cameras receive a line to the centre of their fitted points.
  for (const camera of located) {
    const points = frame.points.filter(p=>p.pointM && p.fitCameraIds.includes(camera.id));
    if (!points.length) continue;
    const centre = [0,1,2].map(k=>points.reduce((sum,p)=>sum+p.pointM[k],0)/points.length);
    ctx.strokeStyle = '#31546a';
    ctx.beginPath();
    ctx.moveTo(...xy(camera.centreM));
    ctx.lineTo(...xy(centre));
    ctx.stroke();
  }
  for (const camera of located) {
    const [x,y] = xy(camera.centreM);
    const state = frame.diagnostics.find(d=>d.cameraId===camera.id)?.state;
    ctx.fillStyle = ctx.strokeStyle = colors[state] ?? '#d6d9e1';
    ctx.beginPath(); ctx.arc(x,y,5,0,2*Math.PI);
    if (state==='missing' || state==='excluded') ctx.stroke();
    else ctx.fill();
    ctx.textAlign = x>w/2 ? 'right' : 'left';
    ctx.fillText(camera.id,x+(x>w/2?-9:9),y-9,w*.43);
  }
}

export function mountRecovery({authorized, metric, download, read}) {
  let control = new AbortController(), candidate = null, bundle = null, timer = 0;
  let current = null, edges = [];
  const message = text => { $('status').textContent = text; };
  function pause() {
    clearTimeout(timer);
    timer = 0;
    $('play').textContent = 'Play frames';
  }
  function reset(all = false) {
    control.abort();
    control = new AbortController();
    pause();
    bundle = current = null;
    edges = [];
    $('save').disabled = $('play').disabled = $('scrub').disabled = true;
    $('scrub').value = $('scrub').max = '0';
    $('stop').hidden = true;
    $('run').disabled = false;
    $('results').hidden = true;
    $('views').replaceChildren();
    $('jump').replaceChildren();
    $('events').hidden = true;
    $('metrics').replaceChildren();
    $('time').textContent = $('coverage').textContent = $('note').textContent = '';
    plot(null, []);
    if (all) {
      candidate = null;
      $('settings').hidden = true;
      $('refs').replaceChildren();
      $('input').value = '';
      message('Local camera review cleared.');
    }
    return control.signal;
  }
  function display(frame, index) {
    current = frame;
    $('results').hidden = false;
    $('scrub').value = String(index);
    if (!$('events').hidden) {
      $('jump').value = String(index);
      if ($('jump').selectedIndex<0) $('jump').value='';
    }
    $('time').textContent = (index+1)+' · '+fmt(frame.timeS,3)+' s';
    const n = frame.points.filter(p=>p.pointM).length;
    $('coverage').textContent = n+' reconstructed points · '+(frame.points.length-n)+' unknown. Lines mark contributing views. Hollow circles indicate unavailable views.';
    $('views').replaceChildren(...frame.diagnostics.map(d=>{
      const el = document.createElement('div');
      el.dataset.state = d.state;
      el.append(element('b', d.cameraId+' · '+d.state));
      if (Number.isFinite(d.beforePx) || Number.isFinite(d.afterPx))
        el.append(element('p','Before '+fmt(d.beforePx)+' px · After '+fmt(d.afterPx)+' px'));
      if (d.state==='recovered') {
        const drift = !d.initial && Number.isFinite(d.shiftM) && Number.isFinite(d.turnDeg)
          ? fmt(d.shiftM*100,1)+' cm · '+fmt(d.turnDeg,1)+'° · ' : '';
        el.append(element('p',drift+d.fitCount+' fit · '+d.checkCount+' checks'));
      }
      if (d.reason) el.append(element('p',d.reason));
      return el;
    }));
    plot(frame,edges);
  }
  function showReport({sourceText,report}, label) {
    bundle = {sourceText,report};
    edges = report.skeleton?.edges ?? [];
    const r = report.recovery, m = report.metrics;
    $('metrics').replaceChildren(
      metric('Pose corrections', r.corrections),
      metric('Excluded / missing views', r.excludedCameraFrames+' / '+r.missingCameraFrames),
      metric('Reconstructed / unknown', report.coverage.reconstructed+' / '+report.coverage.unknown),
      metric('Held-out within gate', m.holdoutViewCount ? m.holdoutWithinGate+' / '+m.holdoutViewCount : 'None')
    );
    $('note').textContent = (report.measurementSource ? 'CSV input. Group hashes identify rows in the measurements file, not recording frames. ' : '')+
      (m.holdoutViewCount ? '' : 'No independent camera checks were available. ')+
      'Review these estimates before use. The original calibration remains unchanged. The download contains the observations and the report.';
    $('stop').hidden = true;
    $('run').disabled = false;
    $('save').disabled = false;
    $('scrub').max = String(report.frames.length-1);
    $('scrub').disabled = $('play').disabled = report.frames.length<2;
    // Group consecutive events of the same type by camera. Never silently
    // skip rejected frames during playback, even for long dropouts.
    const events = [new Option('Jump to a camera change…','')];
    const lastStates = new Map();
    report.frames.forEach((f,i)=>{
      const changes = [];
      for (const d of f.diagnostics) {
        if (d.state==='recovered'||(['missing','excluded'].includes(d.state) && lastStates.get(d.cameraId)!==d.state))
          changes.push(d.cameraId+' '+d.state);
        lastStates.set(d.cameraId,d.state);
      }
      if (changes.length) events.push(new Option(fmt(f.timeS,3)+' s · '+changes.join(', '),String(i)));
    });
    $('jump').replaceChildren(...events);
    $('events').hidden = events.length===1;
    // Land on the first proposed correction.
    const first = report.frames.findIndex(f=>f.diagnostics.some(d=>d.state==='recovered'));
    const index = Math.max(0,first);
    display(report.frames[index],index);
    const initialized = r.initializations ? ' · Initial poses solved '+r.initializations : '';
    message(label+' · '+report.frames.length+' frames reviewed'+initialized+' · '+r.corrections+' pose corrections.');
  }
  function presentRig(header, refs = null) {
    if (!Array.isArray(header?.cameras) || header.cameras.length<3 || header.cameras.length>8)
      throw Error('Choose a rig with three to eight cameras.');
    const {frames, ...rig} = header;
    recoveryRig(rig);
    const cameras = header.cameras;
    const hasPose = c=>c.centreM!==null && c.cameraToWorldRotation!==null;
    if (frames !== undefined && (!Array.isArray(frames) || !frames.length || frames.length>MAX_FRAMES))
      throw Error('Expected one to '+MAX_FRAMES+' frames.');
    const held = new Set();
    for (const f of frames ?? []) {
      if (!Array.isArray(f?.points)) throw Error('Missing points in frame.');
      for (const p of f.points) {
        if (!Array.isArray(p?.observations)) throw Error('Missing camera observations.');
        for (const o of p.observations) if (o?.role==='holdout') held.add(o.cameraId);
      }
    }
    const chosen = refs ?? cameras.filter(c=>hasPose(c) && !held.has(c.id)).slice(0,2).map(c=>c.id);
    $('refs').replaceChildren(...cameras.map(c=>{
      const label = document.createElement('label'), box = document.createElement('input');
      box.type = 'checkbox';
      box.value = c.id;
      box.checked = chosen.includes(c.id);
      box.disabled = Boolean(refs) || held.has(c.id) || !hasPose(c);
      label.append(box,c.id+(!hasPose(c)?' (awaiting pose)':held.has(c.id)?' (held out)':''));
      return label;
    }));
    $('settings').hidden = false;
    $('run').hidden = Boolean(refs);
    edges = header.skeleton?.edges ?? [];
  }
  async function processStream(stream, ids, signal, external) {
    let session, count = 0;
    try {
      for await (const row of readLines(stream,signal)) {
        if (!session) {
          if (Object.hasOwn(row,'frames')) throw Error('The first line must contain only the camera rig and study header.');
          session = createRecoveryStream(row,ids);
          if (external) presentRig(row,ids);
          edges = row.skeleton?.edges ?? [];
          $('stop').hidden = false;
          continue;
        }
        const frame = session.push(row);
        $('scrub').max = String(count);
        display(frame,count++);
        message('Reviewing frame '+count+' from the local stream…');
        if (count%12===0) await new Promise(resolve=>setTimeout(resolve,0));
      }
      if (!session || !count) throw Error('Expected a header and at least one frame.');
      return await session.finish();
    } finally {
      session?.close();
    }
  }
  async function run(stream, ids) {
    const external = Boolean(stream);
    if (!external && !candidate) return;
    if ((external || !candidate.authored) && !authorized.checked) throw Error('Authorize local evidence before review.');
    const signal = reset(external);
    $('run').disabled = true;
    $('stop').hidden = false;
    $('settings').hidden = false;
    $('run').hidden = external;
    message('Checking the local camera rig…');
    try {
      const refs = external ? ids : [...$('refs').querySelectorAll('input:checked')].map(b=>b.value);
      const label = external ? 'Local stream' : candidate.authored ? 'Authored example' : 'Local evidence';
      const result = (external || candidate.file)
        ? await processStream(stream ?? candidate.file.stream(),refs,signal,external)
        : {sourceText:candidate.raw, report:await recoverMultiview(candidate.raw,refs)};
      signal.throwIfAborted();
      showReport(result,label);
      return result.report;
    } catch (e) {
      if (!signal.aborted) {
        reset(external);
        message('Recovery rejected. '+e.message);
      }
      if (external) throw e;
    }
  }
  async function load({file,raw,authored = false,initial = false}) {
    const signal = reset(true);
    message('Reading camera data…');
    try {
      if (!authored && !authorized.checked) throw Error('Authorization required.');
      let header;
      if (file && /\.(ndjson|jsonl)$/i.test(file.name)) {
        if (!file.size || file.size>MAX_BYTES) throw Error('Choose a stream up to 8 MiB.');
        for await (const row of readLines(file.stream(), signal)) { header = row; break; }
        if (header?.frames !== undefined) throw Error('Omit frames from the first line of an NDJSON stream.');
      } else {
        if (authored && !raw) {
          const demo = await authoredRecovery();
          if (initial) {
            const camera = demo.cameras.find(c=>c.id==='cam-c');
            camera.centreM = camera.cameraToWorldRotation = null;
          }
          raw = JSON.stringify(demo);
        }
        raw ??= await read(file,MAX_BYTES);
        header = JSON.parse(raw);
        if (!Array.isArray(header?.frames)) throw Error('Choose an evidence JSON file with frames.');
        file = null;
      }
      signal.throwIfAborted();
      presentRig(header);
      candidate = {file, raw, authored};
      message('Confirm the fixed views before running recovery.');
      if (authored) await run();
    } catch(e) {
      if (!signal.aborted) message('Source rejected. '+e.message);
    }
  }
  $('refs').onchange = () => {
    reset();
    message('Reference cameras changed. Run recovery to update the result.');
  };
  $('demo').onclick = () => load({authored:true});
  $('calibrate').onclick = () => load({authored:true,initial:true});
  $('input').onchange = () => load({file:$('input').files[0]});
  $('run').onclick = () => run();
  $('stop').onclick = () => {
    reset(!candidate);
    message('Input stopped. No partial report retained.');
  };
  $('save').onclick = async () => {
    if (!bundle) return;
    const active = bundle;
    try {
      await verifyRecovery(active.sourceText, active.report);
      if (bundle===active) download('brainsnn-camera-recovery.json', active);
    } catch(e) {
      if (bundle===active) message('Export rejected. '+e.message);
    }
  };
  const show = i => display(bundle.report.frames[i],i);
  $('scrub').oninput = () => {pause(); if (bundle) show(Number($('scrub').value));};
  $('jump').onchange = () => {
    pause();
    if (bundle && $('jump').value!=='') show(Number($('jump').value));
  };
  $('play').onclick = () => {
    if (timer) return pause();
    if (!bundle) return;
    const frames = bundle.report.frames;
    let i = Number($('scrub').value);
    if (i===frames.length-1) i = 0;
    $('play').textContent = 'Pause';
    const next = () => {
      show(i);
      if (++i>=frames.length) return pause();
      const dt = (frames[i].timeS-frames[i-1].timeS)*1000;
      timer = setTimeout(next,Math.min(1500,Math.max(80,dt)));
    };
    next();
  };
  function auth() {
    $('input').disabled = !authorized.checked;
    if (!authorized.checked) reset(true);
  }
  authorized.addEventListener('change',auth);
  $('input').disabled = !authorized.checked;
  const resize = new ResizeObserver(()=>{if (current) plot(current,edges);});
  resize.observe($('plot'));
  document.addEventListener('visibilitychange',()=>{if(document.hidden)pause();});
  window.addEventListener('pagehide',()=>{reset(true);resize.disconnect();},{once:true});
  return {
    load, clear:()=>reset(true),
    feed:(stream,refs)=>{
      if (!(stream instanceof ReadableStream)) throw Error('A local byte stream is required.');
      return run(stream, [...refs]);
    }
  };
}
