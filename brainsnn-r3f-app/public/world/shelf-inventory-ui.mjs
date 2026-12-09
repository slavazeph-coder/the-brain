import {
  INVENTORY_LIMITS, addShelf, addSighting, addSource, bindSource, createInventory, createInventoryFromWorld,
  inventoryPlanningHold, lookupSku, parseInventory, reviewSighting,
} from './shelf-inventory-data.mjs';
import { detectShelfBarcodes, supportsBarcodeDetection } from './shelf-barcode.mjs';
import { renderShelfPanorama, panoramaPointAt } from './shelf-panorama.mjs';
import { planShelfVisit } from './shelf-route.mjs';
import { readSpace, onSpace, USE_SPACE_EVENT } from './space.mjs';

const el = id => document.getElementById(id);
const val = id => el(id).value;
const num = id => el(id).valueAsNumber;
const clip = el('clip'), still = el('still');
const canScan = supportsBarcodeDetection();
let inventory = createInventory({ name: 'Store', widthM: 12, depthM: 8 });
const files = new Map();
let sourceId = '', shelfId = '', displayedId = '', openId = '', objectUrl = '', route = null;
let panoramaView = null;
let operation = 0, scanEpoch = 0, rowsShown = 40, dirty = false;

function message(value, error = false) {
  el('status').textContent = value;
  el('status').classList.toggle('error', error);
}
function on(id, event, handler) {
  el(id).addEventListener(event, async e => {
    if (event === 'submit') e.preventDefault();
    try { await handler(e); } catch (error) { message(error.message || 'The operation failed.', true); }
  });
}
function optionList(control, rows, value, empty) {
  control.replaceChildren(...(rows.length ? rows.map(([name, id]) => new Option(name, id)) : [new Option(empty, '')]));
  control.value = value;
}
function currentSource() { return inventory.sources.find(s => s.sha256 === sourceId); }
function media() { return currentSource()?.kind === 'video' ? clip : still; }
function ready() {
  if (!files.has(sourceId) || displayedId !== sourceId) return false;
  return media() === clip ? clip.readyState >= 2 && !clip.seeking && clip.paused : still.complete && still.naturalWidth > 0;
}
function time() { return media() === clip ? clip.currentTime : 0; }
function clearSuggestions() { scanEpoch++; el('suggestions').replaceChildren(); }
function clearPoint() {
  el('frame-u').value = ''; el('frame-v').value = ''; openId = ''; clearPanorama();
  el('reticle').hidden = true; clearSuggestions();
}
function setPoint(u, v) {
  clearPanorama();
  el('frame-u').value = u; el('frame-v').value = v; drawPoint();
}
function drawPoint() {
  const mark = el('reticle'), u = num('frame-u'), v = num('frame-v');
  mark.hidden = !ready() || !(u >= 0 && u <= 1 && v >= 0 && v <= 1);
  if (mark.hidden) return;
  const m = media().getBoundingClientRect(), stage = el('source-view').getBoundingClientRect();
  mark.style.left = (m.left - stage.left - el('source-view').clientLeft + u * m.width) + 'px';
  mark.style.top = (m.top - stage.top - el('source-view').clientTop + v * m.height) + 'px';
}
function switchMedia() {
  clearPoint(); displayedId = '';
  clip.pause(); clip.removeAttribute('src'); clip.load(); still.removeAttribute('src');
  if (objectUrl) URL.revokeObjectURL(objectUrl);
  objectUrl = '';
  const source = currentSource(), file = files.get(sourceId);
  clip.hidden = still.hidden = el('playback').hidden = true;
  el('preview-empty').hidden = !!file;
  el('reattach').hidden = !source || !!file;
  const download = el('save-source');
  download.hidden = !file; download.removeAttribute('href');
  if (source) el('source-summary').textContent = (file ? 'Attached' : 'Original file required') + ' · SHA-256 ' + source.sha256;
  else el('source-summary').textContent = 'Choose a frame from your own recording.';
  if (source && file) {
    objectUrl = URL.createObjectURL(file); displayedId = sourceId;
    download.href = objectUrl; download.download = source.name;
    const target = media(); target.hidden = false; target.src = objectUrl;
    el('playback').hidden = target !== clip;
  }
  updateControls();
}
function canReview(s) {
  return s.id === openId && ready() && s.sourceSha256 === sourceId && Math.abs(s.timeS - time()) <= 0.003;
}
function updateControls() {
  const record = inventory.sightings.find(s => s.id === openId);
  const reviewing = Boolean(record && canReview(record));
  el('active-review').hidden = !reviewing;
  if (reviewing) {
    const shelf = inventory.shelves.find(s => s.id === record.shelfId);
    el('review-label').textContent = record.sku + ' · ' + shelf.label + ' · ' + record.review;
    el('accept-open').disabled = record.review === 'accepted';
    el('reject-open').disabled = record.review === 'rejected';
  }
  el('add-sighting').disabled = !ready() || !shelfId;
  el('scan').disabled = !ready() || !canScan;
  el('pan-render').disabled = !ready();
  if (!ready()) clearPanorama();
  el('evidence-list').querySelectorAll('[data-review]').forEach(button => {
    const sighting = inventory.sightings.find(s => s.id === button.dataset.id);
    button.disabled = !sighting || !canReview(sighting);
  });
  drawPoint();
}
function clearRoute() { route = null; el('visit-result').textContent = ''; }
function paintMap() {
  const canvas = el('map-base'), ctx = canvas.getContext('2d'), plan = el('plan');
  const pxPerMetre = Math.min(plan.clientWidth / inventory.widthM, plan.clientHeight / inventory.depthM);
  for (const layer of [canvas, el('map-pins')]) {
    const w = inventory.widthM * pxPerMetre, h = inventory.depthM * pxPerMetre;
    layer.style.width = w + 'px'; layer.style.height = h + 'px';
    layer.style.left = (plan.clientWidth - w) / 2 + 'px'; layer.style.top = (plan.clientHeight - h) / 2 + 'px';
  }
  const rect = canvas.getBoundingClientRect();
  if (!ctx || !rect.width || !rect.height) return;
  const scale = Math.min(devicePixelRatio || 1, 2);
  canvas.width = Math.round(rect.width * scale); canvas.height = Math.round(rect.height * scale);
  const x = m => m * canvas.width / inventory.widthM, z = m => m * canvas.height / inventory.depthM;
  ctx.fillStyle='#17302c'; ctx.fillRect(0,0,canvas.width,canvas.height);
  ctx.strokeStyle='#25473c'; ctx.lineWidth=scale;
  const gridStep = 10 ** Math.floor(Math.log10(Math.max(inventory.widthM,inventory.depthM)/6));
  ctx.beginPath();
  for (let mx=0;mx<=inventory.widthM;mx+=gridStep) {ctx.moveTo(x(mx),0);ctx.lineTo(x(mx),canvas.height);}
  for (let mz=0;mz<=inventory.depthM;mz+=gridStep) {ctx.moveTo(0,z(mz));ctx.lineTo(canvas.width,z(mz));}
  ctx.stroke();
  const world = inventory.world;
  if (world?.floor?.length) {
    ctx.beginPath(); world.floor.forEach(([mx,mz], i) => i ? ctx.lineTo(x(mx), z(mz)) : ctx.moveTo(x(mx), z(mz)));
    ctx.closePath(); ctx.strokeStyle = '#8ab4a3'; ctx.lineWidth = 3 * scale; ctx.stroke();
  }
  for (const rect of world?.objects || []) {
    ctx.fillStyle = rect.kind === 'unknown' ? '#675a46' : rect.kind === 'no-go' ? '#7d4745' : '#42605d';
    ctx.fillRect(x(rect.x), z(rect.z), x(rect.w), z(rect.d));
  }
  if (world?.start) {
    ctx.beginPath(); ctx.arc(x(world.start.x), z(world.start.z), 4 * scale, 0, Math.PI * 2); ctx.fillStyle = '#addbea'; ctx.fill();
  }
  if (route) {
    ctx.beginPath(); route.forEach((p,i) => i ? ctx.lineTo(x(p.x), z(p.z)) : ctx.moveTo(x(p.x), z(p.z)));
    ctx.strokeStyle = '#f6d57a'; ctx.lineWidth = 3 * scale; ctx.stroke();
  }
}
function nextId() {
  return Array.from(crypto.getRandomValues(new Uint8Array(16)), byte => byte.toString(16).padStart(2,'0')).join('');
}
function shelfText(s) { return s.label + ' (X ' + s.xM + ', Z ' + s.zM + ' m)'; }
function lookup() {
  const query = val('sku-query').trim(), result = lookupSku(inventory, query);
  let text = 'Enter a product code to locate its reviewed shelf.';
  if (query) {
    if (result.status === 'located') text = 'Located · ' + shelfText(result.shelves[0]);
    else if (result.status === 'conflict') text = 'Multiple reviewed shelves · ' + result.shelves.map(shelfText).join(' / ') + '. Select a destination shelf for the simulated visit.';
    else if (result.status === 'pending') text = 'Pending review · Open the sighting below to verify this product.';
    else text = 'No reviewed location for ' + query + '.';
  }
  el('lookup-result').textContent = text;
  const selector = el('visit-destination'), previous = selector.value;
  el('destination-label').hidden = result.status !== 'conflict';
  if (result.status === 'conflict') {
    optionList(selector, [['Choose one of the reviewed shelves', ''], ...result.shelves.map(s => [shelfText(s), s.id])],
      result.shelves.some(s => s.id === previous) ? previous : '', '');
  } else selector.replaceChildren();
  for (const pin of el('map-pins').children) pin.classList.toggle('target', result.shelves.some(s => s.id === pin.dataset.shelf));
}
function pinList() {
  const pins = inventory.shelves.map((s,i) => {
    const b = document.createElement('button'); b.type = 'button'; b.className = 'pin';
    b.classList.toggle('selected', s.id === shelfId); b.dataset.shelf = s.id;
    b.textContent = i + 1; b.title = shelfText(s); b.setAttribute('aria-label', 'Select ' + b.title);
    b.setAttribute('aria-pressed', String(s.id === shelfId));
    b.style.left = (s.xM / inventory.widthM * 100) + '%'; b.style.top = (s.zM / inventory.depthM * 100) + '%';
    b.addEventListener('click', () => { selectShelf(s.id); message('Selected ' + shelfText(s) + '.'); });
    return b;
  });
  el('map-pins').replaceChildren(...pins);
}
function selectShelf(id) { shelfId = id; el('shelf-select').value = id; pinList(); lookup(); updateControls(); }
function evidenceList() {
  const list = el('evidence-list'), sources = new Map(inventory.sources.map(s=>[s.sha256,s.name]));
  const shelves = new Map(inventory.shelves.map((s,i)=>[s.id,(i+1) + '. ' + s.label]));
  list.replaceChildren(); el('record-count').textContent = String(inventory.sightings.length);
  if (!inventory.sightings.length) {
    const li = document.createElement('li'); li.textContent = 'No product sightings recorded.'; list.append(li);
  }
  for (const s of inventory.sightings.slice(-rowsShown).reverse()) {
    const li = document.createElement('li'), title = document.createElement('strong'), detail = document.createElement('p'), actions = document.createElement('div');
    title.textContent = s.sku + ' · ' + shelves.get(s.shelfId) + ' · ' + s.review;
    detail.textContent = sources.get(s.sourceSha256) + ' · ' + s.timeS.toFixed(3) + ' s · image (' + s.u.toFixed(3) + ', ' + s.v.toFixed(3) + ') · ' + Math.round(s.confidence * 100) + '% observer confidence';
    actions.className = 'actions';
    const button = (label, event, review = false) => {
      const b = document.createElement('button'); b.type = 'button'; b.textContent = label;
      if (review) { b.dataset.review = '1'; b.dataset.id = s.id; b.disabled = !canReview(s); }
      b.addEventListener('click', () => { try { event(); } catch (e) { message(e.message,true); } }); actions.append(b);
    };
    button('Open frame', () => openFrame(s));
    for (const [state,label] of [['accepted','Accept'],['rejected','Reject']]) {
      if (state === s.review) continue;
      button(label, () => { if (!canReview(s)) throw Error('Open the recorded frame before reviewing.'); change(reviewSighting(inventory, s.id, state)); message(s.sku + ' marked ' + state + '.'); }, true);
    }
    li.append(title, detail, actions); list.append(li);
  }
  if (inventory.sightings.length > rowsShown) {
    const li=document.createElement('li'), more=document.createElement('button');more.textContent='Show more sightings';more.onclick=()=>{rowsShown+=40;evidenceList();};li.append(more);list.append(li);
  }
}
function render() {
  el('plan-heading').textContent = inventory.name;
  el('plan-size').textContent = inventory.widthM + ' × ' + inventory.depthM + ' m';
  const observed = new Set(inventory.sightings.filter(s => s.review === 'accepted').map(s => s.shelfId));
  el('plan-summary').textContent = observed.size + ' of ' + inventory.shelves.length + ' shelves have an accepted sighting.';
  const pending = new Set(inventory.sightings.filter(s => s.review === 'pending').map(s => s.shelfId));
  el('shelf-legend').replaceChildren(...inventory.shelves.map((s,i) => {
    const item = document.createElement('li');
    const state = observed.has(s.id) ? 'reviewed' : pending.has(s.id) ? 'pending' : 'no reviewed sightings';
    item.textContent = (i + 1) + '. ' + s.label + ' · ' + state;
    return item;
  }));
  optionList(el('shelf-select'), inventory.shelves.map((s,i) => [(i+1) + '. ' + s.label,s.id]), shelfId, 'Place a shelf first');
  optionList(el('source-media'), inventory.sources.map(s => [s.name,s.sha256]), sourceId, 'Choose a local source');
  const codes = new Set(inventory.sightings.map(s=>s.sku));
  el('known-skus').replaceChildren(...Array.from(codes, sku=>new Option(sku,sku)));
  pinList(); lookup(); evidenceList(); paintMap(); updateControls();
  const hold = inventoryPlanningHold(inventory);
  el('visit-note').textContent = hold || 'The blue dot marks the map start. The cart measures 0.35 × 0.35 m with a 0.10 m planning margin.';
  el('visit-form').hidden = !!hold;
  for (const id of ['shelf-x','visit-x']) el(id).max = inventory.widthM;
  for (const id of ['shelf-z','visit-z']) el(id).max = inventory.depthM;
  el('export-review').disabled = false;
}
function change(next) { inventory = next; dirty = true; clearRoute(); render(); }
function replace(next) {
  operation++; files.clear(); dirty = false; inventory = next; rowsShown = 40;
  sourceId = next.sources[0]?.sha256 || ''; shelfId = next.shelves[0]?.id || '';
  for(const id of ['sku-query','sku','shelf-name','shelf-x','shelf-z','visit-x','visit-z']) el(id).value='';
  clearRoute(); switchMedia(); render();
}
function mayReplace() { return !dirty || confirm('Replace the current inventory? Download its JSON first to keep your changes.'); }
async function example() {
  if (!mayReplace()) return;
  const epoch = ++operation, response = await fetch('./fixtures/shelf-inventory-example.svg');
  if (!response.ok) throw Error('The shelf example could not be opened.');
  const file = new File([await response.blob()], 'shelf-inventory-example.svg', {type:'image/svg+xml'}), source = await bindSource(file);
  if (epoch !== operation) return;
  let plan = createInventoryFromWorld({ schema:'brainsnn.world.v1', name:'Example grocery aisle', width:12, depth:8, provenance:'authored', mapReviewed:true, scaleReviewed:true,
    start:{x:1,z:1}, objects:[{id:'rack',name:'Dry goods shelving',x:3,z:2,w:3,d:1},{id:'cooler',name:'Cooler',x:8,z:4,w:2,d:1}] });
  plan = addSource(plan,source);
  plan = addShelf(plan,{id:'dry',label:'Dry goods',xM:4,zM:2.5});
  plan = addShelf(plan,{id:'chilled',label:'Chilled goods',xM:9,zM:4.5});
  plan = addSighting(plan,{id:'oats',sku:'OAT-01',shelfId:'dry',sourceSha256:source.sha256,u:.245,v:.54,timeS:0,confidence:.95});
  plan = reviewSighting(plan,'oats','accepted');
  plan = addSighting(plan,{id:'tea',sku:'TEA-02',shelfId:'dry',sourceSha256:source.sha256,u:.76,v:.54,timeS:0,confidence:.8});
  replace(plan); files.set(sourceId,file); el('sku-query').value = 'OAT-01';
  switchMedia(); render(); message('Authored example loaded. The plan and shelf illustration are available for review.');
}
on('example','click',example);
on('new-plan','submit',()=>{ const plan = createInventory({name:val('plan-name'),widthM:num('width'),depthM:num('depth')});if(mayReplace()){replace(plan);el('add-shelf').open=true;message('Plan created. Place a shelf and attach a source.');} });
async function loadJson(id, max, parse) {
  const file=el(id).files[0];el(id).value='';if(!file || !mayReplace())return;
  if (file.size>max) throw Error('The JSON file exceeds the import limit.');
  const epoch=++operation, next=parse(await file.text());if(epoch!==operation)return;
  replace(next);message(next.sources.length ? 'Inventory opened. Reattach its original source to review a frame.' : 'Map opened. Place shelves using its local coordinates.');
}
on('import-review','change',()=>loadJson('import-review', INVENTORY_LIMITS.jsonBytes, parseInventory));
on('world-file','change',()=>loadJson('world-file',2*1024**2,createInventoryFromWorld));
// "Use my space": the map open in the Workspace (live inside its tool frame, else this tab's space, else the map saved
// in this browser; space.mjs). Shown whenever there is one, in the Workspace frame or on this page alone.
const syncSpace = () => { el('workspace-map').hidden = !readSpace(); };
syncSpace(); onSpace(syncSpace);
on('workspace-map','click', () => {
  const space = readSpace();
  if (!space) throw Error('No space is open yet. Open a map in the Workspace, then try again.');
  const next = createInventoryFromWorld(space.world);
  if (mayReplace()) { replace(next); message(`Your space opened: ${space.name}.`); }
});
// The button lives in the collapsed "New plan or saved inventory" section: open it so the person sees what happened.
document.addEventListener(USE_SPACE_EVENT, () => { el('project-tools').open = true; el('workspace-map').click(); el('workspace-map').scrollIntoView({block:'center'}); });
on('export-review','click',()=>{
  const data=new Blob([JSON.stringify(inventory,null,2)],{type:'application/json'}),url=URL.createObjectURL(data),a=document.createElement('a');
  a.href=url;a.download='shelf-inventory.json';a.click();setTimeout(()=>URL.revokeObjectURL(url),10000);dirty=false;message('Inventory JSON downloaded. Keep the original media alongside it.');
});
async function attach(id, reattach) {
  const file=el(id).files[0]; el(id).value=''; if(!file)return;
  const epoch=++operation, expected=currentSource();message('Checking source file…');
  const source=await bindSource(file);if(epoch!==operation)return;
  if(reattach && (expected?.sha256!==source.sha256 || expected.kind!==source.kind || expected.size!==source.size)) throw Error('Source mismatch. Choose the original file for this recording.');
  const next=addSource(inventory,source);files.set(source.sha256,file);sourceId=source.sha256;
  dirty ||= next!==inventory;inventory=next;switchMedia();render();message('Source verified and attached.');
}
on('source-file','change',()=>attach('source-file',false));on('reattach-file','change',()=>attach('reattach-file',true));
on('source-media','change',()=>{operation++;sourceId=val('source-media');switchMedia();});
on('shelf-select','change',()=>selectShelf(val('shelf-select')));
on('shelf-form','submit',()=>{
  const id=nextId(), next=addShelf(inventory,{id,label:val('shelf-name'),xM:num('shelf-x'),zM:num('shelf-z')});
  shelfId=id;change(next);el('shelf-name').value='';message('Shelf placed on the plan.');
});
on('add-shelf','toggle',()=>{ if(el('add-shelf').open)el('visit').open=false; });
on('visit','toggle',()=>{ if(el('visit').open)el('add-shelf').open=false; });
on('map-pins','click',e=>{
  if(e.target.closest('button'))return;
  const visit=el('visit').open && !el('visit-form').hidden; if(!visit)el('add-shelf').open=true;
  const rect=el('map-pins').getBoundingClientRect(),prefix=visit?'visit-':'shelf-';
  el(prefix+'x').value=((e.clientX-rect.left)/rect.width*inventory.widthM).toFixed(3);
  el(prefix+'z').value=((e.clientY-rect.top)/rect.height*inventory.depthM).toFixed(3);
  clearRoute();paintMap();
});
on('sku-query','input',()=>{el('visit-destination').value='';clearRoute();lookup();paintMap();});
on('visit-destination','change',()=>{clearRoute();paintMap();});
for(const id of ['visit-x','visit-z'])on(id,'input',()=>{clearRoute();paintMap();});
on('visit-form','submit',()=>{
  clearRoute();paintMap();
  try { const result=planShelfVisit(inventory,val('sku-query'),{x:num('visit-x'),z:num('visit-z')},val('visit-destination') || undefined);
    route=result.route;el('visit-result').textContent='Simulated travel ' + result.distanceM.toFixed(2) + ' m · endpoint ' + result.shelfDistanceM.toFixed(2) + ' m from ' + result.shelf.label + '.';paintMap();
  } catch(e){el('visit-result').textContent=e.message;}
});
on('sighting-form','submit',()=>{
  if(!ready())throw Error('Pause on a decoded frame or open a photograph first.');
  const id=nextId(), code=val('sku'), next=addSighting(inventory,{id,sku:code,shelfId,sourceSha256:sourceId,timeS:time(),u:num('frame-u'),v:num('frame-v'),confidence:num('confidence')/100});
  openId=id;el('visit-destination').value='';el('sku-query').value=code;change(next);message(code + ' saved for review.');
});
function showRecordFrame(s) {
  if (s.sourceSha256!==sourceId || !files.has(sourceId)) return;
  const mark=()=>{openId=s.id;setPoint(s.u,s.v);updateControls();};
  if(media()===still){mark();return;}
  if(clip.readyState<1 || !Number.isFinite(clip.duration))return;
  if(s.timeS>=clip.duration){openId='';updateControls();message('The sighting time falls outside the decoded video.',true);return;}
  clip.pause(); if(Math.abs(clip.currentTime-s.timeS)>.001)clip.currentTime=s.timeS;
  mark();
}
function openFrame(s) {
  operation++; const changed=sourceId!==s.sourceSha256;sourceId=s.sourceSha256;
  if(changed)switchMedia();selectShelf(s.shelfId);
  el('source-media').value=sourceId;el('sku').value=s.sku;el('confidence').value=Math.round(s.confidence*100);
  el('source-view').scrollIntoView({block:'center'});clearSuggestions();
  if(!files.has(sourceId)){message('Reattach the selected original to open this frame.');el('reattach-file').focus();return;}
  openId=s.id;
  showRecordFrame(s); message('Review the marked frame for '+s.sku+'.');
}
function loaded() {
  const s=inventory.sightings.find(row=>row.id===openId);
  if(s)showRecordFrame(s); updateControls();
}
still.onload=loaded;clip.addEventListener('loadedmetadata',loaded);clip.addEventListener('loadeddata',loaded);
for(const target of [clip,still]) {
  target.addEventListener('error',()=>{ if(target===media() && target.hasAttribute('src')) {clearPoint();updateControls();message('The file is attached, but this browser could not decode the media.',true);} });
  target.addEventListener('click',e=>{ if(target===clip)clip.pause(); if(!ready())return;
    const r=target.getBoundingClientRect();openId='';setPoint((e.clientX-r.left)/r.width,(e.clientY-r.top)/r.height);updateControls();
  });
}
on('play','click',async()=>{ if(clip.paused){clearPoint();await clip.play();}else clip.pause(); });
on('seek','click',()=>{const t=num('clip-time');if(!Number.isFinite(t)||t<0||t>=clip.duration)throw Error('Choose a time inside the clip.');clip.pause();clearPoint();clip.currentTime=t;});
clip.addEventListener('timeupdate',()=>{if(document.activeElement!==el('clip-time'))el('clip-time').value=clip.currentTime.toFixed(3);});
for(const event of ['play','pause','seeking','seeked','ended'])clip.addEventListener(event,()=>{el('play').textContent=clip.paused?'Play':'Pause';updateControls();});
for(const id of ['frame-u','frame-v'])on(id,'input',()=>{openId='';clearPanorama();updateControls();});
function clearPanorama() {
  panoramaView = null;
  el('pan-result').hidden = true;
}
on('panorama','toggle',()=>{ if (!el('panorama').open) clearPanorama(); });
on('pan-fov','change',clearPanorama);
on('pan-render','click',()=>{
  clearPanorama();
  if (!ready()) throw Error('Open a decoded still or pause on a frame first.');
  const u = num('frame-u'), v = num('frame-v');
  const center = {u:Number.isFinite(u) ? u : .5, v:Number.isFinite(v) ? v : .5, fovDeg:Number(val('pan-fov'))};
  const result = renderShelfPanorama(media(), el('pan-view'), center);
  panoramaView = { ...center, ...result, sourceId, timeS:time() };
  el('pan-result').hidden = false;
  el('pan-angles').textContent = 'Relative yaw ' + result.yawDeg.toFixed(1) + '° · pitch ' + result.pitchDeg.toFixed(1) + '° · field of view ' + result.fovDeg + '°.';
});
on('pan-view', 'click', e => {
  if (!panoramaView || !ready() || panoramaView.sourceId !== sourceId || Math.abs(time()-panoramaView.timeS) > .001) return;
  const canvas = el('pan-view'), rect = canvas.getBoundingClientRect();
  const px = (e.clientX-rect.left-canvas.clientLeft) / canvas.clientWidth;
  const py = (e.clientY-rect.top-canvas.clientTop) / canvas.clientHeight;
  if (px < 0 || px > 1 || py < 0 || py > 1) return;
  const spot = panoramaPointAt(panoramaView, px, py, canvas.width, canvas.height);
  openId = ''; setPoint(spot.u, spot.v); updateControls();
  message('Product marked on the original stitched frame.');
});
on('scan','click',async()=>{
  if(!ready())throw Error('Pause on a decoded frame first.');
  clearSuggestions();const epoch=scanEpoch, at=time(), expected=sourceId;
  const stillCurrent=()=>epoch===scanEpoch && expected===sourceId && ready() && Math.abs(time()-at)<=.001;
  const u=num('frame-u'), v=num('frame-v');
  const point=(u>=0 && u<=1 && v>=0 && v<=1) ? {u,v} : undefined;
  const hits=await detectShelfBarcodes(media(), point);if(!stillCurrent())return;
  if(!hits.length){el('suggestions').textContent='No barcode decoded. Enter the printed SKU manually.';return;}
  el('suggestions').textContent='Select a code to use it for the pending sighting.';
  for(const hit of hits){const b=document.createElement('button');b.type='button';b.textContent=hit.sku;
    b.onclick=()=>{if(!stillCurrent())return;openId='';el('sku').value=hit.sku;setPoint(hit.u,hit.v);updateControls();};el('suggestions').append(b);}
});
for (const [id, state] of [['accept-open','accepted'],['reject-open','rejected']]) {
  on(id, 'click', () => {
    const sighting = inventory.sightings.find(s => s.id === openId);
    if (!sighting || !canReview(sighting)) throw Error('Reopen the original frame to review this sighting.');
    change(reviewSighting(inventory, sighting.id, state));
    message(sighting.sku + ' marked ' + state + '.');
  });
}
new ResizeObserver(()=>{drawPoint();paintMap();}).observe(el('plan'));
new ResizeObserver(drawPoint).observe(el('source-view'));
example().catch(e=>{render();message(e.message,true);});
