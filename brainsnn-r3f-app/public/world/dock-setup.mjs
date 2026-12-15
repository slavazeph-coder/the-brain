import {calibrate, project} from './dock-fit.mjs';
import {drawDock, landmarkNames, modelPoints, viewMatrix} from './dock-view.mjs';

const schema = 'brainsnn.dock-camera/v1';
const kinds = ['forklift', 'pallet'];
const check = (condition, message) => { if (!condition) throw Error(message); };
const validId = s => typeof s === 'string' && /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,63}$/.test(s);
const between = (n, min, max) => Number.isFinite(n) && n >= min && n <= max;
const pixel = (u, v, video) => u >= 0 && v >= 0 && u < video.videoWidth && v < video.videoHeight && Number.isFinite(u) && Number.isFinite(v);
const numeric = (name, title, value = '') =>
  `<label>${title}<input data-ds="${name}" type="number" step="any" value="${value}"></label>`;

function validateDock({width, depth, bays}) {
  check(between(width, 3, 100) && between(depth, 3, 100), 'Set dock width and depth between 3 and 100 m.');
  check(Array.isArray(bays) && bays.length <= 12, 'Use up to 12 bays.');
  const clean = [];
  for (const bay of bays) {
    const {id, x, width:w, depth:d} = bay ?? {};
    check(validId(id) && clean.every(b => b.id !== id), 'Give each bay a unique ID.');
    check(between(w, .5, width) && between(d, .5, depth) && between(x, w/2, width-w/2),
      'Keep each bay inside the dock with at least 0.5 m width and depth.');
    check(clean.every(b => Math.abs(b.x-x) >= (b.width+w)/2 - 1e-9), 'Check overlapping bays.');
    clean.push({id, x, width:w, depth:d});
  }
  return {width, depth, bays:clean};
}

function validateCamera(controls, video) {
  check(Array.isArray(controls) && between(controls.length, 6, 64), 'Mark 6–64 fixed points.');
  check(controls.every(p => Array.isArray(p) && p.length === 5 && p.slice(0,3).every(x => between(x,-200,200)) && pixel(p[3],p[4],video)),
    'Check control coordinates and video dimensions.');
  check(new Set(controls.map(p => p.slice(0,3).join(','))).size === controls.length &&
    new Set(controls.map(p => p.slice(3).join(','))).size === controls.length, 'Each control needs a distinct position and pixel.');
  check(controls.filter(p => p[2] > 0).length >= 2, 'Include at least two points above the floor.');
  const {rmsPx,centre} = calibrate(controls);
  check(centre[2] > 0, 'Use an elevated camera. Recheck the position and height of each mark.');
  check(rmsPx <= 4, `${rmsPx.toFixed(2)} px RMS error. Check the marks and coordinates to reach 4 px or less.`);
  return rmsPx;
}

export function mountSetup(host, {onRun}) {
  const form = document.createElement('fieldset');
  form.className = 'ds-setup';
  form.innerHTML = `
    <legend>Set up a fixed camera</legend>
    <p>Use a stationary, lens-corrected view. Choose a short clip with sharp, visible corners. Processing stays in this browser.</p>
    <div class="ds-row">
      <label>Local video · up to 128 MiB<input data-ds="file" type="file" accept="video/*"></label>
      <label>View ID<input data-ds="id" maxlength="64" placeholder="dock-west-01" autocomplete="off"></label>
      <span data-ds="info"></span>
    </div>
    <div data-ds="workspace" hidden>
      <div class="ds-fields">
        ${numeric('start','Start (s)',0)}${numeric('end','End (s)')}${numeric('hz','Samples/s', 8)}
      </div>
      <p>Choose up to 30 seconds at 1–10 samples/s. A new start clears moving object marks.</p>
      <div class="ds-layout">
        <div class="ds-stage">
          <strong data-ds="prompt"></strong>
          <canvas data-ds="frame" aria-label="Paused video. Tap a point or enter its pixel coordinates below."></canvas>
          <div class="ds-row">
            <button type="button" data-ds="undo">Undo mark</button>
            <button type="button" data-ds="clear">Clear marks</button>
            <details><summary>Enter pixel</summary><div class="ds-row">
              ${numeric('u','U (px)')}${numeric('v','V (px)')}<button type="button" data-ds="add">Mark</button>
            </div></details>
          </div>
        </div>
        <div class="ds-side">
          <div class="ds-row ds-switch">
            <button type="button" data-ds="camera">1 · Camera</button>
            <button type="button" data-ds="objects">2 · Objects</button>
          </div>
          <div data-ds="calibration">
            <p>Facing the bay doors, X runs right, Y runs toward the doors and Z runs up. Start at the near left floor corner. All measurements use metres.</p>
            <div class="ds-fields">${numeric('width','Width',12)}${numeric('depth','Depth',8)}${numeric('height','High marks',3)}</div>
            <details><summary data-ds="bay-count">Bay areas</summary>
              <p>Measure the centre X from the left. Each bay starts at the back wall.</p>
              <div data-ds="bays"></div>
              <button type="button" data-ds="add-bay">Add bay</button>
            </details>
            <p>Set the coordinates, then tap the matching point. Use at least six points at different heights, including two above the floor.</p>
            <label>Suggested marks<select data-ds="guide"><option value="auto">Eight corners</option><option value="custom">Custom coordinates</option></select></label>
            <div class="ds-fields">${numeric('x','X')}${numeric('y','Y')}${numeric('z','Z')}</div>
            <p data-ds="error" role="status"></p>
            <details><summary>Review marks</summary><ol data-ds="points"></ol></details>
            <div class="ds-row">
              <button type="button" data-ds="save">Save calibration</button>
              <button type="button" data-ds="load">Load calibration</button>
              <input hidden data-ds="json" type="file" accept=".json,application/json">
            </div>
            <p>Reuse a camera file only with the same view ID, mounting, zoom and crop. Check the saved points against the new frame.</p>
          </div>
          <div data-ds="marking" hidden>
            <p>Enable the objects to track. Enter measured dimensions in metres, including forks and load where applicable.</p>
            <div class="ds-row">
              <label><input type="checkbox" data-ds="forklift" checked> Forklift</label>
              <label><input type="checkbox" data-ds="pallet"> Pallet</label>
            </div>
            <label>Object to mark<select data-ds="kind"></select></label>
            ${kinds.map((kind,i) => `<div class="ds-fields" data-ds="${kind}-size">
              ${numeric(kind+'-length','Length',i?1.2:3.5)}
              ${numeric(kind+'-width','Width',i?1:1.2)}
              ${numeric(kind+'-height','Height',i?1.1:2.2)}
            </div>`).join('')}
            <p>Mark at least four spread-out corners per object. Left and right follow the driver facing the forks. Skip hidden points.</p>
            <label>Landmark<select data-ds="name"></select></label>
            <canvas data-ds="reference" width="960" height="540" aria-label="Model and selected landmark"></canvas>
            <div class="ds-row">
              <button type="button" data-ds="next">Next point</button>
              <button type="button" data-ds="rotate">Turn model</button>
            </div>
            <p data-ds="counts"></p>
            <button type="button" data-ds="run" class="ds-primary">Track clip</button>
            <p>Using an offline detector? Save the camera and enabled model dimensions. No object marks are needed for this file.</p>
            <button type="button" data-ds="detector">Download detector setup</button>
          </div>
        </div>
      </div>
    </div>
    <output data-ds="message" role="status"></output>`;
  host.replaceChildren(form);
  const el = key => form.querySelector(`[data-ds="${key}"]`);
  const num = key => el(key).valueAsNumber;
  const notify = text => { el('message').textContent = text; };
  const kind = () => el('kind').value;
  const enabled = () => kinds.filter(k => el(k).checked);
  const frame = el('frame');
  let video, file, url, controls = [], marks = {}, moving = false, disposed = false, turn = 0;
  const reset = k => { marks[k] = {points:landmarkNames(k).map(() => null), history:[]}; };
  const release = () => {
    if (!video) return;
    video.onloadeddata = video.onerror = video.onseeked = null;
    video.removeAttribute('src');
    video.load();
    URL.revokeObjectURL(url);
    video = file = url = null;
  };
  function action(key, fn) {
    el(key).onclick = async () => {
      if (form.disabled) return;
      notify('');
      try { await fn(); } catch (error) { notify(error.message); }
    };
  }
  function addBay(bay) {
    const row = document.createElement('div');
    row.className = 'ds-bay';
    row.innerHTML = `<label>Bay ID<input maxlength="64"></label>${numeric('bay-x','Centre X')}${numeric('bay-w','Width')}${numeric('bay-d','Depth')}
      <button type="button">Remove</button>`;
    const values = [bay.id,bay.x,bay.width,bay.depth];
    row.querySelectorAll('input').forEach((input,i) => { input.value = values[i]; });
    row.querySelector('button').onclick = () => { row.remove(); updateBays(); };
    el('bays').append(row);
    updateBays();
  }
  function updateBays() {
    const n = el('bays').childElementCount;
    el('add-bay').disabled = n >= 12;
    el('bay-count').textContent = `Bay areas (${n})`;
  }
  action('add-bay', () => addBay({id:'bay-'+(el('bays').childElementCount+1), x:num('width')/2, width:3, depth:2}));
  function cameraData() {
    const viewId = el('id').value.trim();
    check(validId(viewId), 'Start the view ID with a letter or digit. Use letters, digits, dot, underscore, colon or hyphen.');
    const bays = [...el('bays').children].map(row => {
      const [id,x,w,d] = row.querySelectorAll('input');
      return {id:id.value.trim(), x:x.valueAsNumber, width:w.valueAsNumber, depth:d.valueAsNumber};
    });
    const dock = validateDock({width:num('width'), depth:num('depth'), bays});
    validateCamera(controls, video);
    return {viewId,dock,controls:structuredClone(controls)};
  }
  function download(name) {
    const tracks = enabled().map(track);
    check(tracks.length, 'Enable at least one object.');
    const data = {schema, ...cameraData(), width:video.videoWidth, height:video.videoHeight, tracks};
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([JSON.stringify(data)], {type:'application/json'}));
    a.download = name;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  }
  action('save', () => download('brainsnn-dock-camera.json'));
  action('detector', () => download('brainsnn-dock-detector.json'));
  action('load', () => el('json').click());
  el('json').onchange = async () => {
    const saved = el('json').files[0];
    el('json').value = '';
    if (!saved || form.disabled) return;
    form.disabled = true;
    try {
      check(saved.size <= 65536, 'Camera file exceeds 64 KiB.');
      const data = JSON.parse(await saved.text());
      if (disposed) return;
      check(data?.schema === schema && validId(data.viewId), 'Choose a saved dock camera file.');
      check(data.viewId === el('id').value.trim(), 'Enter the matching view ID before loading its camera file.');
      check(data.width === video.videoWidth && data.height === video.videoHeight, 'Camera file uses a different image size.');
      const dock = validateDock(data.dock ?? {});
      validateCamera(data.controls,video);
      const tracks = data.tracks;
      check(Array.isArray(tracks) && between(tracks.length,1,2) && new Set(tracks.map(t => t?.kind)).size === tracks.length &&
        tracks.every(t => kinds.includes(t?.kind) && [t.length,t.width,t.height].every(n => between(n,.05,15))),
        'Check the enabled objects and dimensions in the saved setup.');
      for (const k of kinds) {
        const model = tracks.find(t => t.kind === k);
        el(k).checked = Boolean(model);
        if (model) for (const key of ['length','width','height']) el(k+'-'+key).value = model[key];
        reset(k);
      }
      el('width').value = dock.width;
      el('depth').value = dock.depth;
      el('bays').replaceChildren();
      dock.bays.forEach(addBay);
      updateBays();
      controls = data.controls;
      el('guide').value = 'custom';
      refreshCamera();
      notify('Check all marks and object dimensions before using this camera.');
    } catch (error) { notify(error.message); }
    finally { form.disabled = false; }
  };

  function dot(ctx, x, y, colour, number, size) {
    ctx.beginPath();
    ctx.arc(x,y,size,0,2*Math.PI);
    ctx.lineWidth = size*.4;
    ctx.strokeStyle = '#101720';
    ctx.fillStyle = colour;
    ctx.stroke();
    ctx.fill();
    if (number) {
      ctx.font = 'bold '+(size*2.6)+'px sans-serif';
      ctx.strokeText(number,x+size*1.4,y);
      ctx.fillText(number,x+size*1.4,y);
    }
  }
  function paint() {
    if (!video || video.readyState < 2 || video.seeking) return;
    const ctx = frame.getContext('2d');
    ctx.drawImage(video,0,0,frame.width,frame.height);
    const size = frame.width / Math.max(240, frame.clientWidth) * 4;
    if (!moving) controls.forEach(([, , ,u,v],i) => dot(ctx,u,v,'#68eaff',i+1,size));
    else enabled().forEach(k => marks[k].points.forEach((p,i) => {
      if (p) dot(ctx,p[0],p[1],k==='forklift'?'#ffbf48':'#4bf3c3',i+1,size);
    }));
  }
  function refreshCamera() {
    const n = controls.length;
    const guided = el('guide').value === 'auto' && n < 8;
    const corner = ['near left','near right','far right','far left'][n%4];
    if (guided) {
      el('x').value = [1,2].includes(n%4) ? num('width') : 0;
      el('y').value = n%4 >= 2 ? num('depth') : 0;
      el('z').value = n < 4 ? 0 : num('height');
    }
    el('prompt').textContent = guided ? `Mark ${n+1} · ${corner} ${n<4?'floor corner':'high point'}` : `${n} marked · Enter XYZ, then tap the frame`;
    el('points').replaceChildren(...controls.map(p => {
      const item = document.createElement('li');
      item.textContent = p.slice(0,3).join(', ')+' m → '+p.slice(3).map(v => v.toFixed(1)).join(', ')+' px';
      return item;
    }));
    el('width').disabled = el('depth').disabled = el('id').disabled = n > 0;
    el('undo').disabled = el('clear').disabled = !n;
    try { el('error').textContent = `${n} points · ${validateCamera(controls,video).toFixed(2)} px RMS error`; }
    catch (error) { el('error').textContent = n < 6 ? `${n} of 6 required points` : error.message; }
    paint();
  }
  for (const key of ['guide','width','depth','height']) el(key).oninput = refreshCamera;
  for (const key of ['x','y','z']) el(key).oninput = () => { el('guide').value = 'custom'; refreshCamera(); };
  function track(k) {
    const [length,width,height] = ['length','width','height'].map(a => num(k+'-'+a));
    check([length,width,height].every(v => between(v,.05,15)), 'Use object dimensions between 0.05 and 15 m.');
    return {id:k+'-1',kind:k,length,width,height,model:modelPoints(k,length,width,height)};
  }
  function reference() {
    const canvas = el('reference');
    const ctx = canvas.getContext('2d');
    let t;
    try { t = track(kind()); } catch { ctx.clearRect(0,0,960,540); return; }
    const angle = -Math.PI*.75 + turn*Math.PI/2;
    const r = 2.2*Math.hypot(t.length,t.width,t.height), h = t.height/2;
    const matrix = viewMatrix([r*Math.cos(angle),r*Math.sin(angle),h+r*.56],[0,0,h],1040);
    const camera = p => project(matrix,p);
    drawDock(ctx,{dock:null,tracks:[t],poses:[{x:0,y:0,z:0,yaw:0}],trails:[[]],project:camera,labels:false});
    const uv = camera(t.model[el('name').selectedIndex]);
    if (uv) dot(ctx,...uv,'#ff4575',null,15);
  }
  function refreshObject(index = 0) {
    const k = kind(), names = landmarkNames(k);
    kinds.forEach(name => { el(name+'-size').hidden = name !== k; });
    el('name').replaceChildren(...names.map((name,i) => new Option(`${marks[k].points[i]?'✓ ':''}${i+1} · ${name}`,i)));
    el('name').selectedIndex = index;
    el('prompt').textContent = `Mark ${k} · ${names[index]}`;
    el('counts').textContent = enabled().map(a => `${a} · ${marks[a].points.filter(Boolean).length} marked`).join('  /  ');
    el('undo').disabled = el('clear').disabled = !marks[k].history.length;
    reference();
    paint();
  }
  function choose(k) {
    const list = enabled();
    el('kind').replaceChildren(...list.map(id => new Option(id==='forklift'?'Forklift':'Pallet',id)));
    el('kind').value = list.includes(k) ? k : list[0];
    refreshObject();
  }
  function mode(objects) {
    moving = objects;
    el('calibration').hidden = objects;
    el('marking').hidden = !objects;
    el('camera').setAttribute('aria-pressed',String(!objects));
    el('objects').setAttribute('aria-pressed',String(objects));
    if (objects) choose(kind()); else refreshCamera();
  }
  action('camera', () => mode(false));
  action('objects', () => { cameraData(); mode(true); });
  for (const k of kinds) {
    el(k).onchange = () => {
      if (!enabled().length) el(k).checked = true;
      choose(k);
    };
    el(k+'-size').oninput = reference;
  }
  el('kind').onchange = () => refreshObject();
  el('name').onchange = () => refreshObject(el('name').selectedIndex);
  action('rotate', () => { turn++; reference(); });
  action('next', () => refreshObject((el('name').selectedIndex+1)%el('name').length));
  action('undo', () => {
    if (!moving) { controls.pop(); refreshCamera(); return; }
    const state = marks[kind()], {index,previous} = state.history.pop();
    state.points[index] = previous;
    refreshObject(index);
  });
  action('clear', () => {
    if (!moving) { controls = []; refreshCamera(); }
    else { reset(kind()); refreshObject(); }
  });
  function mark(u,v) {
    check(video && !video.seeking && video.readyState >= 2, 'Wait for the video frame.');
    check(pixel(u,v,video), 'Choose a pixel inside the frame.');
    if (!moving) {
      check(validId(el('id').value.trim()), 'Enter a view ID before marking points.');
      check(between(num('width'),3,100) && between(num('depth'),3,100), 'Set dock width and depth between 3 and 100 m.');
      check(controls.length < 64, 'Use at most 64 controls.');
      const xyz = ['x','y','z'].map(num);
      check(xyz.every(n => between(n,-200,200)), 'Enter X, Y and Z in metres between −200 and 200.');
      check(!controls.some(p => xyz.every((v,i) => p[i]===v) || (p[3]===u && p[4]===v)), 'Use a new coordinate and pixel for each point.');
      controls.push([...xyz,u,v]);
      refreshCamera();
    } else {
      const state = marks[kind()], index = el('name').selectedIndex;
      check(!state.points.some((p,i) => p && i !== index && p[0]===u && p[1]===v), 'This pixel is already marked.');
      state.history.push({index, previous:state.points[index]});
      state.points[index] = [u,v,1];
      refreshObject((index+1)%state.points.length);
    }
    el('u').value = el('v').value = '';
  }
  action('add', () => mark(num('u'),num('v')));
  frame.onclick = event => {
    if (form.disabled) return;
    notify('');
    const rect = frame.getBoundingClientRect();
    try { mark((event.clientX-rect.left)*frame.width/rect.width,(event.clientY-rect.top)*frame.height/rect.height); }
    catch (error) { notify(error.message); }
  };
  el('file').onchange = () => {
    const selected = el('file').files[0];
    if (!selected || form.disabled) return;
    release();
    el('workspace').hidden = true;
    el('info').textContent = '';
    el('id').disabled = false;
    if (selected.size > 128*1024*1024) { notify('Choose a video up to 128 MiB.'); return; }
    notify('Opening video…');
    file = selected;
    url = URL.createObjectURL(file);
    video = document.createElement('video');
    video.muted = video.playsInline = true;
    video.preload = 'auto';
    video.onerror = () => { notify('This video could not be decoded.'); el('workspace').hidden = true; release(); };
    video.onloadeddata = () => {
      const {videoWidth:w,videoHeight:h,duration} = video;
      if (!between(w,64,4096) || !between(h,64,4096) || w*h > 4096*2160 || !Number.isFinite(duration) || duration <= 0) {
        notify('Use a seekable video with 64–4096 pixels per side and up to 4096 × 2160 pixels total.');
        release();
        return;
      }
      frame.width = w; frame.height = h;
      el('start').value = 0;
      el('end').value = Math.min(10,duration);
      el('info').textContent = `${w} × ${h} · ${duration.toFixed(2)} s`;
      el('workspace').hidden = false;
      controls = [];
      kinds.forEach(reset);
      el('bays').replaceChildren();
      updateBays();
      el('guide').value = 'auto';
      mode(false);
      notify('');
    };
    video.onseeked = () => { if (!form.disabled) paint(); };
    video.src = url;
  };
  el('start').onchange = () => {
    const t = num('start');
    if (!video || !between(t,0,video.duration) || t===video.duration) { notify('Choose a start within the clip.'); return; }
    kinds.forEach(reset);
    if (moving) refreshObject();
    video.currentTime = t;
    if (num('end') <= t || num('end') > t+30) el('end').value = Math.min(t+10,video.duration);
    notify('Moving object marks cleared for the new start.');
  };
  action('run', async () => {
    const startSeconds = num('start'), endSeconds = num('end'), hz = num('hz');
    check(video && !video.seeking && video.readyState >= 2 && Math.abs(video.currentTime-startSeconds) < .01, 'Wait for the selected start frame.');
    check(between(startSeconds,0,video.duration) && between(endSeconds,startSeconds,video.duration) && endSeconds > startSeconds && endSeconds-startSeconds <= 30,
      'Select an interval inside the clip, up to 30 seconds.');
    check(Number.isInteger(hz) && between(hz,1,10), 'Use 1–10 whole samples per second.');
    check((endSeconds-startSeconds)*hz >= 1-1e-8 && endSeconds <= 86400, 'Include at least two samples within the first 24 hours.');
    const tracks = enabled().map(track);
    check(tracks.length, 'Enable at least one object.');
    const seeds = tracks.map(({id,kind}) => {
      const keypoints = structuredClone(marks[kind].points);
      check(keypoints.filter(Boolean).length >= 4, `Mark at least four visible points on the ${kind}.`);
      return {id,keypoints};
    });
    const args = {file,video,startSeconds,endSeconds,hz,...cameraData(),tracks,seeds};
    form.disabled = true;
    try { await onRun(args); }
    finally {
      form.disabled = false;
      if (video && !disposed) video.currentTime = startSeconds;
    }
  });
  return {dispose() { disposed = true; release(); form.remove(); }};
}
