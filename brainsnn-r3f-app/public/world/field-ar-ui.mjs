import {demoRoom, drawRoom} from './field-ar-room.mjs';
import {loadFieldModel, reviewFieldModel, receiveFieldModel} from './field-ar-model.mjs';
import {coordinationModelSha256} from './trade-coordination-export.mjs';
import {TRADES, routeLength} from './trade-coordination.mjs';
import {detectMarker, markerSVG} from './field-ar-marker.mjs';
import {solvePose, checkPoint, projectPoint} from './field-ar-pose.mjs';
import {drawOverlay} from './field-ar-overlay.mjs';
import {fieldSetup, lens, referenceFace, wallLayers, reviewReadings, fieldBundle} from './field-ar-review.mjs';
import {siteCamera, fitRaster, imagePixel} from './field-ar-camera.mjs';

const $ = id => document.getElementById(id);
const frame = $('frame'), ctx = frame.getContext('2d');
const raster = document.createElement('canvas');
const raw = raster.getContext('2d', {willReadFrequently:true});
const set = (id,text) => { if ($(id).textContent !== text) $(id).textContent = text; };
const value = id => $(id).valueAsNumber;
const iso = () => new Date().toISOString();
const modes = ['align','wall','clash','systems'];
const room = await demoRoom();
let base, hash, original, review, assembly, readings, setup, practice;
let state, selected, mode, reg, lastFrame, observation, marking, taps, hit;
let live = false, moving = false, animation, phase = 0, request = 0, dirty = false;
let detach = () => {};
let follow = null, deadline;
let watchEpoch = 0, watching = false, refresh;
const model = () => review.model;
const layers = () => assembly?.layers ?? (practice ? room.layers : []);
const proposal = () => review !== original;
const checkpoint = () => state === 'demo' ? {name:room.checkName,point:room.checkPoint} : setup.checkpoint;
const activeSetup = () => state === 'demo' ? {...setup,anchor:room.anchor,intrinsics:reg.camera,checkpoint:checkpoint(),
  fov:2*Math.atan(raster.width/(2*reg.camera.fx))*180/Math.PI} : setup;
const canSave = () => Boolean(reg && !live && !marking && !dirty);

function alertUser(message='') {
  $('alert').hidden = !message;
  set('alert',message);
}
function safely(fn) {
  return async (...args) => {
    alertUser();
    try { await fn(...args); }
    catch (e) { alertUser(e.message || 'Unable to open that file.'); }
  };
}
function download(name, data, type) {
  const url = URL.createObjectURL(new Blob([data], {type}));
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  link.click();
  setTimeout(()=>URL.revokeObjectURL(url),30000);
}
const jsonFile = async file => {
  if (file.size > 256*1024) throw Error('Use a setup or readings file smaller than 256 KiB.');
  return JSON.parse(await file.text());
};
function newIntent() {
  detach();
  return ++request;
}
function choose(button,input,handler) {
  $(button).onclick = () => $(input).click();
  $(input).onchange = safely(async e => {
    const file = e.target.files[0];
    e.target.value = '';
    if (file) await handler(file, newIntent());
  });
}
function listButton(text,id) {
  const button = document.createElement('button');
  button.textContent = text;
  button.onclick = () => select(id);
  button.setAttribute('aria-pressed',String(id === selected));
  return button;
}
function defaults() {
  return {schema:'brainsnn.field-setup.v1',modelSha256:hash,
    anchor:{center:[0,1.7,.005],size:.16,yaw:0}, fov:65,tolerance:25,checkpoint:null};
}
function resetModel(input,example=false) {
  const checked = reviewFieldModel(input);
  if (!checked.model.obstacles.length && !checked.model.routes.length) throw Error('Choose a model with components.');
  stopCamera();
  endWatch();
  original = review = checked;
  base = checked.model;
  hash = coordinationModelSha256(base);
  practice = example;
  assembly = null;
  readings = [];
  dirty = !example;
  setup = defaults();
  $('notes').value = $('schedule').value = '';
  $('pan').value = '.5';
  $('setup').open = !example;
  $('trade').replaceChildren(new Option('All services','all'),...Array.from(new Set(base.routes.map(r=>r.trade)),
    k=>new Option(TRADES[k].label,k)));
  set('source',(example?'Practice model · ':'') + base.name);
  set('revision','Revision '+base.source.revision+' · '+hash.slice(0,10));
  fillSettings();
  if (example) renderPractice();
  else clear('idle');
  chooseMode('align');
}
function fillSettings() {
  const {anchor:a,checkpoint:c} = setup;
  $('calibrated').checked = Boolean(setup.intrinsics);
  for (const [id,k] of Object.entries({iw:'width',ih:'height',fx:'fx',fy:'fy',cx:'cx',cy:'cy'}))
    $(id).value = setup.intrinsics?.[k] ?? '';
  syncLens();
  $('reference').value = a.height ? 'rectangle':'marker';
  $('height').disabled = $('height-wrap').hidden = !a.height;
  for (const [id,v] of Object.entries({size:a.size,height:a.height??2,yaw:a.yaw,fov:setup.fov,
    tolerance:setup.tolerance,feature:c?.name??''})) $(id).value = v;
  ['x','y','z'].forEach((k,i)=>{
    $('a'+k).value = a.center[i];
    $('p'+k).value = c?.point[i]??'';
  });
  set('setup-note',dirty?'Enter the reference location and lens angle, then apply setup before capturing.':'');
}
function syncLens() {
  const use = $('calibrated').checked;
  $('intrinsics').disabled = $('intrinsics').hidden = !use;
  $('fov').disabled = use;
}
function readSettings() {
  const coords = prefix => ['x','y','z'].map(k=>value(prefix+k));
  const intrinsics = $('calibrated').checked ? {
    width:value('iw'),height:value('ih'),fx:value('fx'),fy:value('fy'),cx:value('cx'),cy:value('cy')
  } : null;
  const marker = $('reference').value === 'marker';
  const name = $('feature').value.trim(), point = coords('p');
  return fieldSetup({schema:'brainsnn.field-setup.v1',modelSha256:hash,anchor:{center:coords('a'),size:value('size'),
    yaw:value('yaw'),...(marker?{}:{height:value('height')})},intrinsics,fov:intrinsics?65:value('fov'),tolerance:value('tolerance'),
    checkpoint:name||point.some(Number.isFinite)?{name,point}:null},hash);
}
function setupChanged() {
  newIntent();
  syncLens();
  dirty = true;
  if (live) clear('idle');
  if (state !== 'demo') {
    reg = observation = marking = null;
    if (lastFrame) state = 'photo';
  }
  $('height').disabled = $('height-wrap').hidden = $('reference').value === 'marker';
  set('setup-note','Changes pending. Apply setup to use these values.');
  update();
}
function useSetup(next) {
  newIntent();
  if (live) clear('idle');
  setup = next;
  dirty = false;
  fillSettings();
  set('setup-note','Saved in this tab. Use Save setup to keep the coordinates.');
  if (state !== 'demo' && lastFrame) solveStill();
  else update();
}
function requireSetup() {
  if (dirty) {
    $('setup').open = true;
    $('setup').scrollIntoView({block:'center'});
    throw Error('Apply camera and site coordinates first.');
  }
}
function controls() {
  $('camera').disabled = live;
  $('pan-wrap').hidden = state !== 'demo';
  $('stop').hidden = !live && (!lastFrame || state==='demo');
  set('stop',live?'Stop':'Clear view');
  $('freeze').hidden = !live;
  $('freeze').disabled = !live || !lastFrame || !(reg || (setup.anchor.height && state === 'searching'));
  $('follow').hidden = live || state!=='manual' || !setup.anchor.height || !reg || lastFrame?.kind!=='camera' || dirty || Boolean(marking);
  $('corners').hidden = live || state==='lost' || !lastFrame || state === 'demo' || dirty;
  set('corners',marking==='corners'?'Restart corners':'Mark corners');
  $('check').disabled = !reg || live || !checkpoint() || dirty;
  set('check',marking==='check'?'Cancel':'Mark point');
  $('image').disabled = $('save').disabled = !canSave();
  $('tracking').dataset.state = state;
  set('tracking',{demo:'Practice view',tracking:follow?'Tracking corners':'Tracking marker',frozen:'Frozen frame',photo:'Site photo',manual:'Manual fit',
    idle:'No image',lost:'Tracking lost',error:'Camera unavailable',searching:setup.anchor.height?'Frame a reference':'Looking for marker'}[state]);
  set('fit',reg ? reg.pose.rmsPx.toFixed(2)+' px corner fit'+(state!=='demo'&&!setup.intrinsics?' · Lens estimated':'')+(reg.pose.ambiguityDeg>8?' · Tilt uncertain, check another point':'') : '');
  set('landmark',checkpoint()?.name || 'Enter a known point in Camera and site coordinates, then check it on a still image.');
  const threshold = setup.tolerance;
  const high = observation?.errorMm > threshold;
  $('offset').dataset.high = String(high);
  set('offset',observation ? observation.errorMm.toFixed(1)+' mm estimated · '+observation.errorPx.toFixed(1)+' px · '+
    (high?'over ':'within ')+threshold+' mm' : 'No check yet');
  let hint = 'Select an element in the view or use the list.';
  if (state === 'demo') hint = 'Practice room · Drag Viewpoint to move. Try Wall layers or Clashes to see inside.';
  if (state==='demo' && !reg) hint = 'Marker lost. Move the viewpoint to recover the practice overlay.';
  else if (dirty) hint = 'Apply your site coordinates before adding a photo or starting the camera.';
  else if (marking === 'corners') hint = 'Tap the '+['top left','top right','bottom right','bottom left'][taps.length]+' reference corner as seen from the front.';
  else if (marking === 'check') hint = 'Tap the actual feature on the plain image. '+checkpoint().name+'.';
  else if (live && follow) hint = 'Move slowly. Four-corner tracking ends after 10 seconds or on the first lost corner.';
  else if (state === 'manual' && !$('follow').hidden) hint = 'Hold the same camera position. Use Track corners for up to 10 seconds of gentle movement.';
  else if (state === 'lost' && setup.anchor.height) hint = 'Overlay hidden. Start the camera and freeze a new reference.';
  else if (state === 'lost') hint = 'Overlay hidden. Bring the complete marker into view and hold still.';
  else if (state === 'searching') hint = setup.anchor.height?'Freeze the image, then mark the four reference corners.':'Show the whole printed square and its white border. Move closer if needed.';
  else if (live) hint = 'Keep the marker in view. Freeze before checking a point or saving.';
  else if (lastFrame && !reg) hint = 'Use Mark corners to align the reference manually.';
  else if (!lastFrame) hint = 'Choose a photo or start the camera after checking the site coordinates.';
  set('guide',hint);
}
function dot(p,color) {
  const radius = Math.max(4,raster.width/170);
  ctx.beginPath(); ctx.arc(p[0],p[1],radius,0,Math.PI*2);
  ctx.fillStyle = color; ctx.fill();
  ctx.strokeStyle = '#101722'; ctx.lineWidth = 2; ctx.stroke();
}
function paint() {
  if (frame.width !== raster.width || frame.height !== raster.height) {
    frame.width = raster.width; frame.height = raster.height;
  }
  $('placeholder').hidden = Boolean(lastFrame);
  ctx.clearRect(0,0,frame.width,frame.height);
  if (lastFrame) ctx.drawImage(raster,0,0);
  hit = null;
  const opacity = value('opacity');
  const on = Boolean(reg && !marking && opacity>0);
  frame.dataset.overlay = on?'on':'off';
  if (on) {
    hit = drawOverlay(ctx,{model:model(),issues:review.issues,layers:layers(),mode,selectedId:selected,
      trade:mode==='systems'?$('trade').value:'all',wallFace:assembly?.face,opacity,reveal:value('reveal'),phase,pose:reg.pose,
      camera:reg.camera,anchor:reg.anchor,routeId:review.proposal?.routeId,proposed:proposal()});
    if (mode==='align') for (const p of reg.corners) dot(p,'#6cf3ee');
    if (observation) {
      const predicted = projectPoint(checkpoint().point,reg.pose,reg.camera);
      if (predicted) {
        ctx.beginPath();ctx.moveTo(...observation.pixel);ctx.lineTo(predicted[0],predicted[1]);
        ctx.lineWidth = 3;ctx.strokeStyle = '#ffe387';ctx.stroke();
        dot(predicted,'#71e2fc');dot(observation.pixel,'#ffae63');
      }
    }
  } else if (marking==='corners') taps.forEach(p=>dot(p,'#65efeb'));
  $('omitted').hidden = !hit?.omitted;
  if (hit?.omitted) set('omitted',hit.omitted+' additional pins in the review.');
}
function update() { controls(); paint(); }
function solve(camera,anchor,corners,method,confidence=null) {
  return {camera,anchor,corners,method,confidence,pose:solvePose(corners,camera,anchor)};
}
function detect(camera,anchor) {
  const marker = detectMarker(raw.getImageData(0,0,raster.width,raster.height));
  if (!marker) return null;
  return solve(camera,anchor,marker.corners,'square',marker.confidence);
}
function renderPractice() {
  raster.width = innerWidth<640 ? 960:1280;
  raster.height = innerWidth<640 ? 720:800;
  const {camera} = drawRoom(raw,room,value('pan'));
  state = 'demo';
  lastFrame = {kind:'authored',phase:value('pan')};
  marking = observation = null;
  reg = detect(camera,room.anchor);
  if (!reg) { update(); throw Error('The reference was not found in this practice view.'); }
}
function stopCamera() {
  site.stop();
  clearTimeout(deadline);
  follow = null;
  live = false;
}
function clear(next) {
  stopCamera();
  lastFrame = reg = marking = observation = null;
  state = next;
  raster.width = 1280; raster.height = 800;
  update();
}
function solveStill() {
  observation = reg = marking = null;
  state = 'photo';
  if (!setup.anchor.height) {
    try { reg = detect(lens(raster.width,raster.height,setup.fov,setup.intrinsics),setup.anchor); }
    catch (e) { alertUser(e.message); }
  }
  if (!reg) { marking = 'corners'; taps = []; }
  update();
}
function lostReference() {
  clear('lost');
}
const site = siteCamera({
  onFrame(video) {
    fitRaster(video,raster);
    lastFrame = {kind:'camera',capturedAt:iso()};
    const wasTracking = reg || state==='lost';
    reg = null;
    if (follow) {
      const result = follow(raw.getImageData(0,0,raster.width,raster.height));
      if (!result) return lostReference();
      const camera = lens(raster.width,raster.height,setup.fov,setup.intrinsics);
      try { reg = solve(camera,setup.anchor,result.corners,'tracked-rectangle',result.confidence); }
      catch { return lostReference(); }
    } else if (!setup.anchor.height) {
      const camera = lens(raster.width,raster.height,setup.fov,setup.intrinsics);
      try { reg = detect(camera,setup.anchor); }
      catch { /* A bad fit withdraws the overlay immediately. */ }
    }
    state = reg?'tracking':wasTracking?'lost':'searching';
    update();
  },
  onStall() { if (follow) return lostReference(); reg = null; state = 'lost'; update(); },
  onError(e) { clear('error'); alertUser(e.name==='NotAllowedError'?'Camera permission denied. Choose a site photo or allow camera access.':e.message); }
});
function describePanel() {
  const {obstacles,routes} = model();
  const items = [...obstacles,...routes,...(mode==='wall'?layers():[])];
  const active = items.find(o=>o.id===selected);
  $('use-box').hidden = mode !== 'align' || practice || !obstacles.includes(active);
  $('template').disabled = !routes.length || proposal();
  $('pick').replaceChildren(...items.map(o=>new Option(o.name,o.id)));
  $('pick').value = selected;
  set('detail',active?.trade ? TRADES[active.trade].label+' · '+routeLength(active).toFixed(2)+' m · '+
    Math.round(active.width*1000)+' × '+Math.round(active.height*1000)+' mm'+(active.locked?' · Locked':'') :
    active?.detail ?? (active ? active.max.map((v,i)=>(v-active.min[i]).toFixed(3)).join(' × ')+' m · envelope'+(active.ifcGlobalId?' · IFC '+active.ifcGlobalId:'') : 'Select an element.'));
  set('intro',{
    align:'Match the four cyan corners to a known reference. Check a second feature before relying on the view.',
    wall:layers().length ? (assembly?'Entered finishes · '+assembly.unassignedMm.toFixed(1)+' mm unassigned.':'Practice assembly · Slide to uncover the framing and insulation.') :
      'Select a wall box and enter a layer schedule. An envelope alone cannot reveal concealed materials.',
    clash:routes.length ? 'Check service envelopes against the building and other trades. Select a conflict to review the affected route.' :
      'This model contains building envelopes only. Add services in Trade coordination first.',
    systems:routes.length?'Dashes follow the order of the design points. Use recorded readings to review specific services.':
      'Open a saved trade review with service routes.'
  }[mode]);
  $('reveal').disabled = !layers().length;
  $('layers').replaceChildren(...layers().map(l=>{
    const b = listButton(l.name,l.id);
    b.style.setProperty('--layer',l.color);
    return b;
  }));
  const count = review.issues.length;
  set('total',count+' open '+(count===1?'issue':'issues'));
  $('reroute').disabled = !proposal() && (!active?.trade || active.locked || active.trade==='drainage' ||
    !review.issues.some(i=>[i.routeId,i.otherId].includes(selected)));
  set('reroute',proposal()?'Restore design':'Preview reroute');
  const note = practice && review.proposal?.routeId===room.routeId
    ? 'Supply duct drops '+Math.round((base.routes[0].points[0][1]-Math.min(...review.proposal.points.map(p=>p[1])))*1000)+' mm. ':'';
  set('change',proposal()?original.issues.length+' → '+count+' issues · '+note+'Preview only. Review fittings and clearance.':
    !count && routes.length?'No clashes found in the supplied envelopes.':active?.locked?'Choose the other route to reroute a locked crossing.':'');
  const list = review.issues.slice(0,100).map(i=>listButton(i.message,i.routeId));
  $('issues').replaceChildren(...list);
  if (count>100) $('issues').append('First 100 shown. Save the review for the full list.');
  $('motion').disabled = !routes.length;
  $('readings').disabled = !routes.length || proposal();
  $('watch').hidden = typeof window.showOpenFilePicker!=='function' || !routes.length || proposal();
  showReadings();
  set('source',(practice?'Practice model · ':'')+base.name+(proposal()?' · Proposed reroute':''));
}
function showReadings() {
  const samples = readings.filter(r=>r.routeId===selected);
  set('telemetry',proposal()?'Recorded values do not apply to a proposed route.':samples.length
    ? samples.slice(0,3).map(r=>r.metric+' · '+r.value+' '+r.unit+' · '+r.time+' · '+r.source+
      (watching && Date.now()-Date.parse(r.time)>60000?' · Over 1 min old':'')).join('\n')
    : 'No recorded values for this selection. Flow is illustrative.');
}
function endWatch() {
  ++watchEpoch;
  clearTimeout(refresh);
  watching = false;
  $('watch-state').hidden = true;
  set('watch','Follow file');
}
// A local, explicitly selected file is the only input to this stream. No
// background handles, network connections or stored permissions in the app.
$('watch').onclick = safely(async()=>{
  if (watching) { endWatch(); showReadings(); return; }
  const turn = ++watchEpoch;
  let handle;
  try {
    [handle] = await window.showOpenFilePicker({multiple:false,types:[
      {description:'Service readings',accept:{'application/json':['.json']}}
    ]});
  } catch (e) { if (e.name==='AbortError') return; throw e; }
  if (turn!==watchEpoch) return;
  watching = true;
  $('watch-state').hidden = false;
  set('watch','Stop following');
  async function readSource() {
    if (turn!==watchEpoch) return;
    try {
      const data = await jsonFile(await handle.getFile());
      if (turn!==watchEpoch) return;
      readings = reviewReadings(data,base);
      set('watch-state','Reading local file every 3 seconds · Last read '+new Date().toLocaleTimeString());
      showReadings();
      refresh = setTimeout(readSource,3000);
    } catch (e) {
      if (turn!==watchEpoch) return;
      endWatch(); readings = []; showReadings(); alertUser(e.message);
    }
  }
  await readSource();
});
function select(id) { selected = id; describePanel(); paint(); }
function chooseMode(next) {
  if (next!=='systems') endWatch();
  mode = next;
  moving = false;
  cancelAnimationFrame(animation);
  phase = 0;
  set('motion','Play flow');
  const index = modes.indexOf(mode);
  set('title',['Alignment','Wall assembly','Clash review','Service routes'][index]);
  for (const name of modes) {
    $(name+'-panel').hidden = name!==mode;
    document.querySelector('[data-mode="'+name+'"]').setAttribute('aria-pressed',String(name===mode));
  }
  const {obstacles,routes} = model();
  const route = mode==='clash'? review.issues[0]?.routeId ?? review.proposal?.routeId :
    routes.find(r=>$('trade').value==='all'||r.trade===$('trade').value)?.id;
  selected = (mode==='align'||mode==='wall'?obstacles[0]?.id:route) ?? routes[0]?.id ?? obstacles[0]?.id;
  describePanel();
  update();
}
for (const b of document.querySelectorAll('[data-mode]')) b.onclick = ()=>chooseMode(b.dataset.mode);
$('trade').onchange = () => chooseMode('systems');
$('pick').onchange = () => select($('pick').value);
$('opacity').oninput = $('reveal').oninput = paint;
$('pan').oninput = safely(()=>{renderPractice();update();});
$('motion').onclick = () => {
  moving = !moving;
  set('motion',moving?'Pause flow':'Play flow');
  cancelAnimationFrame(animation);
  const start = performance.now() - phase*1000;
  function tick(time) {
    if (!moving) return;
    phase = (time-start)/1000;
    if (!live) paint();
    animation = requestAnimationFrame(tick);
  }
  if (moving) animation = requestAnimationFrame(tick);
};
$('reroute').onclick = safely(()=>{
  if (proposal()) review = original;
  else {
    const candidate = reviewFieldModel(base,selected);
    if (candidate.proposal.status!=='proposal') throw Error(candidate.proposal.reason || 'No clear route within the search budget.');
    review = candidate;
  }
  chooseMode('clash');
});
$('apply-layers').onclick = safely(()=>{
  assembly = wallLayers(base,selected,$('face').value,$('schedule').value);
  select(assembly.layers.at(-1).id);
});
$('clear-layers').onclick = () => {assembly = null;chooseMode('wall');};
$('demo').onclick = safely(()=>{newIntent();resetModel(room.model,true);});
$('camera').onclick = safely(()=>{
  newIntent();requireSetup();
  clear('searching');
  live = true;
  chooseMode('align');
  return site.start();
});
$('follow').onclick = safely(async()=>{
  const stamp = newIntent();
  const {createTracker} = await import('./field-ar-tracker.mjs');
  if (stamp!==request || $('follow').hidden) return;
  const tracker = createTracker(raw.getImageData(0,0,raster.width,raster.height),reg.corners);
  clear('searching');
  follow = tracker;
  live = true;
  deadline = setTimeout(lostReference,10000);
  update();
  await site.start();
});
$('freeze').onclick = () => {
  if ($('freeze').disabled) return;
  newIntent();
  stopCamera();
  if (reg) {state = 'frozen'; update();}
  else solveStill();
};
$('stop').onclick = () => {newIntent();clear('idle');};
$('corners').onclick = () => {
  reg = observation = null;
  taps = [];
  marking = 'corners';
  state = 'photo';
  alertUser();
  update();
};
$('check').onclick = () => {
  marking = marking==='check'?null:'check';
  observation = null;
  update();
  frame.scrollIntoView({block:'center'});
};
frame.onclick = safely(e=>{
  const pixel = imagePixel(e.clientX,e.clientY,frame.getBoundingClientRect(),frame.width,frame.height);
  if (!pixel) return;
  if (!marking) {
    const id = hit?.pick(...pixel);
    if (id) select(id);
    return;
  }
  if (marking==='check') {
    observation = {...checkPoint(checkpoint().point,pixel,reg.pose,reg.camera),point:checkpoint().point,pixel};
    marking = null;
  } else {
    taps.push(pixel);
    if (taps.length===4) {
      const corners = taps;
      taps = [];
      try {
        reg = solve(lens(raster.width,raster.height,setup.fov,setup.intrinsics),setup.anchor,corners,'manual');
        state = 'manual'; marking = null;
      } finally { update(); }
    }
  }
  update();
});
$('use-face').onclick = safely(()=>{
  const anchor = referenceFace(base.obstacles.find(o=>o.id===selected),$('front').value);
  $('reference').value = 'rectangle';
  $('size').value = anchor.size;
  $('height').value = anchor.height;
  $('yaw').value = anchor.yaw;
  ['ax','ay','az'].forEach((key,i)=>$(key).value=anchor.center[i]);
  setupChanged();
  $('setup-link').click();
  set('setup-note','Check this box face against the actual feature before applying. A rotated or irregular element may not fill its bounds.');
});
$('template').onclick = () => {
  const data = {schema:'brainsnn.field-readings.v1',modelSha256:hash,readings:base.routes.map(r=>({
    routeId:r.id,time:'',source:'',metric:'',value:null,unit:''
  }))};
  download('service-readings.json',JSON.stringify(data,null,2),'application/json');
};
$('setup-link').onclick = () => {
  $('setup').open = true;
  $('setup').scrollIntoView({block:'center'});
};
$('settings').oninput = e => {if (e.target.type !== 'file') setupChanged();};
$('settings').onsubmit = safely(e=>{e.preventDefault();useSetup(readSettings());});
$('save-setup').onclick = safely(()=>{
  useSetup(readSettings());
  download('field-setup.json',JSON.stringify(setup,null,2),'application/json');
});
$('print').onclick = safely(()=>{
  const width = $('reference').value==='marker'?value('size')*1000:160;
  download('BrainSNN-marker.svg',markerSVG(width),'image/svg+xml');
});
choose('model','model-file',async (file,stamp)=>{
  const input = await loadFieldModel(file);
  if (stamp===request) resetModel(input);
});
choose('photo','photo-file',async (file,stamp)=>{
  requireSetup();
  if (!['image/jpeg','image/webp','image/png'].includes(file.type) || file.size > 24*1024*1024)
    throw Error('Choose a JPEG, PNG or WebP photo up to 24 MiB.');
  const photo = await createImageBitmap(file,{imageOrientation:'from-image'});
  try {
    if (stamp!==request || dirty) return;
    clear('idle');
    fitRaster(photo,raster,1920);
    lastFrame = {kind:'photo',name:file.name};
    chooseMode('align');
    solveStill();
  } finally { photo.close(); }
});
choose('open-setup','setup-file',async (file,stamp)=>{
  const data = await jsonFile(file);
  if (stamp===request) useSetup(fieldSetup(data,hash));
});
choose('readings','reading-file',async (file,stamp)=>{
  endWatch();
  const load = watchEpoch;
  const data = await jsonFile(file);
  if (stamp===request && load===watchEpoch) {readings = reviewReadings(data,base);describePanel();}
});
function png(canvas) {
  return new Promise((resolve,reject)=>canvas.toBlob(blob=>blob?resolve(blob):reject(Error('Unable to save image.')),'image/png'));
}
function markedImage() {
  const copy = document.createElement('canvas');
  copy.width = frame.width;
  const px = Math.max(13,Math.round(frame.width/57));
  copy.height = frame.height+px*3.6;
  const pen = copy.getContext('2d');
  pen.drawImage(frame,0,0);
  pen.fillStyle = '#10151d'; pen.fillRect(0,frame.height,copy.width,copy.height);
  pen.fillStyle = '#dfeff9'; pen.font = px+'px sans-serif';
  pen.fillText('BrainSNN · '+$('source').textContent+' · '+$('title').textContent+' · '+hash.slice(0,10),px,frame.height+px*1.4,frame.width-2*px);
  pen.fillStyle = '#84e9ee';
  pen.fillText($('tracking').textContent+' · '+$('offset').textContent+' · Review only',px,frame.height+px*2.9,frame.width-2*px);
  return png(copy);
}
$('image').onclick = safely(async()=>{
  if (canSave()) download('field-overlay.png',await markedImage(),'image/png');
});
$('save').onclick = safely(async()=>{
  if (!canSave()) return;
  const snapshot = {base,model:model(),setup:activeSetup(),review:{
    createdAt:iso(),frame:lastFrame,practiceModel:practice,...reg,observation,notes:$('notes').value,
    mode,selected,opacity:value('opacity'),reveal:value('reveal'),phase,
    trade:mode==='systems'?$('trade').value:'all',wallLayers:layers(),assembly,readings:proposal()?[]:readings,
  }};
  const [a,b] = await Promise.all([png(raster),markedImage()]);
  const bundle = await fieldBundle({...snapshot,original:await a.arrayBuffer(),marked:await b.arrayBuffer()});
  download('BrainSNN-field-review.zip',bundle,'application/zip');
});
function suspend() {
  ++request;
  endWatch();
  if (live) clear('idle');
  if (moving) $('motion').click();
}
window.addEventListener('pagehide',suspend);
document.addEventListener('visibilitychange',()=>{ if(document.hidden) suspend(); });
resetModel(room.model,true);
detach = receiveFieldModel((input,error)=>{
  if (error) alertUser(error.message);
  else {
    try { resetModel(input); }
    catch (e) { alertUser(e.message); }
  }
});
