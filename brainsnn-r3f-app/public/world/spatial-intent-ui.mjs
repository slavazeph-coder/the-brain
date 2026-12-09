import {readSpace,onSpace,USE_SPACE_EVENT} from './space.mjs';
import {normalizeWorld,clone,ROBOTS} from './core.mjs';
import {cabinetExampleWorlds,cabinetCart,cabinetGoal} from './cabinet-placement.mjs';
import {createRenderer} from './renderer.mjs';
import {INTENT_SCHEMA,PREVIEW_SCHEMA,MAX_INTENT_BYTES,MAX_NOTES_BYTES,MAX_SPATIAL_NOTES,spatialSourceSHA,spatialRobot,validateSpatialIntent,previewSpatialIntent,verifySpatialPreview,createSpatialAgentContext,emptySpatialNotes,verifySpatialNotes} from './spatial-intent.mjs';

const $=id=>document.getElementById('intent-'+id),svg=$('map'),model=$('model');
let world=null,sourceHash=null,robot=null,sketch=[],receipt=null,generation=0,loading=0,drawing=false,pointer=null,fromWorkspace=false,view=null,notes=null,projectionFrame=0,sending=false;
try{view=createRenderer(model,{wheelZoom:false});}catch{model.hidden=true;}
const status=s=>{$('status').textContent=s;};
function embeddedWorkspace(){try{return parent!==window&&parent.location.origin===location.origin&&parent.document.getElementById('studio-workbench-frame')?.contentWindow===window;}catch{return false;}}
function bridge(){try{return embeddedWorkspace()?parent.brainsnnWorkspace:null;}catch{return null;}}
function node(tag,attrs){const n=document.createElementNS('http://www.w3.org/2000/svg',tag);for(const [k,v] of Object.entries(attrs))n.setAttribute(k,String(v));return n;}
function selected(){return world?.objects.find(o=>o.id===$('object').value);}
function coords(prefix){return {x:$(prefix+'x').valueAsNumber,z:$(prefix+'z').valueAsNumber};}
function setPoint(p){$('x').value=String(Math.round(p.x*10000)/10000);$('z').value=String(Math.round(p.z*10000)/10000);}
function invalidate(){generation++;receipt=null;$('save-note').disabled=true;$('export-map').disabled=true;$('export').disabled=true;$('export-draft').disabled=true;$('apply').disabled=true;$('outcome').hidden=true;$('outcome').textContent='';}
function updateProjection(){
  if(projectionFrame)cancelAnimationFrame(projectionFrame);
  projectionFrame=requestAnimationFrame(()=>{
    projectionFrame=0;
    const overlay=$('projection');overlay.replaceChildren();
    if(!view||!world||model.hidden)return;
    const {width,height}=model.getBoundingClientRect();
    if(width<=0||height<=0)return;
    overlay.setAttribute('viewBox','0 0 '+width+' '+height);
    const project=p=>view.screenPoint(p.x,p.y??.03,p.z);
    const line=sketch.map(project).filter(Boolean);
    if(line.length>1)overlay.append(node('polyline',{points:line.map(p=>p.x+','+p.y).join(' '),fill:'none',stroke:'#f5e398','stroke-width':3,'stroke-linejoin':'round','stroke-linecap':'round'}));
    const anchor=receipt?.anchor??(sketch.length?{...sketch.at(-1),y:.03}:null);
    if(anchor){const p=project(anchor);if(p)overlay.append(node('circle',{cx:p.x,cy:p.y,r:6,fill:'#ffbd78',stroke:'#fff','stroke-width':1.5}));}
  });
}
function notesKey(){return 'brainsnn.spatial-notes.v1:'+sourceHash;}
function renderNotes(){
  $('notes').replaceChildren();
  for(const note of notes?.notes??[]){
    const item=document.createElement('li'),text=document.createElement('span'),controls=document.createElement('div');
    text.textContent=note.intent.instruction+' · '+(note.anchor.objectId??('X '+note.anchor.x.toFixed(2)+' / Z '+note.anchor.z.toFixed(2)+' m'));
    const open=document.createElement('button'),remove=document.createElement('button');
    open.textContent='Open';remove.textContent='Remove';
    open.onclick=()=>{invalidate();setDraft(note.intent);$('gx').value=String(note.goal.x);$('gz').value=String(note.goal.z);show(note);};
    remove.onclick=()=>{notes={...notes,notes:notes.notes.filter(n=>n.previewSha256!==note.previewSha256)};persistNotes();renderNotes();};
    controls.append(open,remove);item.append(text,controls);$('notes').append(item);
  }
  $('export-notes').disabled=!notes?.notes.length;
}
function persistNotes(){
  try{localStorage.setItem(notesKey(),JSON.stringify(notes));status('Annotations saved on this device for this map revision.');}
  catch{status('Annotations retained for this session only; browser storage is unavailable. Export them to keep a copy.');}
}
async function loadNotes(source,hash,ticket){
  let restored=emptySpatialNotes(hash),warning=null;
  try{const saved=localStorage.getItem('brainsnn.spatial-notes.v1:'+hash);if(saved)restored=await verifySpatialNotes(source,JSON.parse(saved));}
  catch{warning='Saved annotations could not be verified or browser storage is unavailable.';}
  if(ticket!==loading)return;
  notes=restored;renderNotes();if(warning)status(warning);
}
function render(){
  if(!world)return;
  svg.setAttribute('viewBox','-.2 -.2 '+(world.width+.4)+' '+(world.depth+.4));
  svg.replaceChildren(node('rect',{width:world.width,height:world.depth,class:'floor'}));
  for(const o of world.objects){
    const n=node('rect',{x:o.x,y:o.z,width:o.w,height:o.d,class:'intent-object '+(o.kind==='obstacle'?'': 'unknown ')+(o.id===$('object').value?'selected':''),'data-object-id':o.id});
    const title=node('title',{});title.textContent=o.name;n.append(title);svg.append(n);
  }
  const c=receipt?.candidate?.objects.find(o=>o.id===receipt.intent.action.objectId);
  if(c)svg.append(node('rect',{x:c.x,y:c.z,width:c.w,height:c.d,class:'intent-candidate'}));
  for(const [kind,path] of [['before',receipt?.comparison?.before?.result?.route],['after',receipt?.comparison?.after?.result?.route],['sketch',sketch]])if(path?.length)svg.append(node('polyline',{class:'intent-'+kind,points:path.map(p=>p.x+','+p.z).join(' ')}));
  for(const p of [world.start,coords('g'),coords('')])if(Number.isFinite(p.x)&&Number.isFinite(p.z)&&p.x>=0&&p.x<=world.width&&p.z>=0&&p.z<=world.depth)svg.append(node('circle',{cx:p.x,cy:p.z,r:Math.max(.065,Math.min(world.width,world.depth)*.012),class:'marker','pointer-events':'none'}));
  view?.setWorld(receipt?.candidate??world);view?.setRobot(robot);view?.setSelected(receipt?.intent.action.objectId??$('object').value);
  view?.setGhost(receipt?.comparison?.before?.result?.route??null);view?.setResult(receipt?.comparison?.after?.result??null);updateProjection();
}
function syncAction(){
  const action=$('action').value;
  $('object').disabled=action==='note-location'||action==='add-box';
  $('new-box').hidden=action!=='add-box';$('new-box').disabled=action!=='add-box';
  $('x').disabled=$('z').disabled=action==='note-object';
  const o=selected();
  if(['move-object','note-object'].includes(action)&&o)setPoint({x:o.x+o.w/2,z:o.z+o.d/2});
}
async function setSource(input,profile,goal,active,ticket=++loading){
  if(ticket!==loading)return;
  invalidate();world=null;sourceHash=null;sketch=[];fromWorkspace=false;notes=null;$('context').disabled=true;renderNotes();
  const next=normalizeWorld(input), envelope=spatialRobot(profile),hash=await spatialSourceSHA(next);
  if(ticket!==loading)return;
  world=next;robot=envelope;sourceHash=hash;fromWorkspace=active;
  $('object').replaceChildren(...world.objects.map(o=>{const option=document.createElement('option');option.value=o.id;option.textContent=o.name+' · '+o.id;return option;}));
  if(world.objects.some(o=>o.id==='service-cabinet'))$('object').value='service-cabinet';
  else if(world.objects.some(o=>o.kind==='obstacle'))$('object').value=world.objects.find(o=>o.kind==='obstacle').id;
  $('action').value=selected()?'move-object':'note-location';
  $('gx').value=String(goal?.x??world.width/2);$('gz').value=String(goal?.z??world.depth/2);
  for(const [id,max] of [['x',world.width],['gx',world.width],['z',world.depth],['gz',world.depth],['width',world.width],['depth',world.depth]])$(id).max=String(max);
  setPoint({x:world.width/2,z:world.depth/2});syncAction();
  $('text').value=active||!world.objects.some(o=>o.id==='service-cabinet')?'':'Move the cabinet to a new location and test the cart route.';
  $('source').textContent=world.name+' · '+world.provenance+' · '+(world.scaleReviewed&&world.mapReviewed?'reviewed map':'review needed')+' · SHA-256 '+hash;
  $('robot').textContent=robot.width+' × '+robot.depth+' m · margin '+robot.margin+' m · '+robot.speed+' m/s';
  $('apply').hidden=!active;
  $('context').disabled=false;status('Mark an object or location and preview an instruction.');render();await loadNotes(next,hash,ticket);
}
async function practice(){
  const ticket=++loading;const cases=await cabinetExampleWorlds();if(ticket===loading)await setSource(cases.wall,cabinetCart,cabinetGoal,false,ticket);
}
async function current(){
  if(embeddedWorkspace()){
    const source=bridge()?.spatialIntentSource(window);
    if(!source)throw Error('The Workspace map is not ready yet.');
    await setSource(source.world,source.robot,source.goal,true);
    return;
  }
  const space=readSpace();
  if(!space)throw Error('Open a space in World Builder first.');
  // An explicit tab snapshot is review-only: no parent mutation authority.
  await setSource(space.world,{...ROBOTS.cleaner,margin:.1},null,false);
  status('Loaded the active space snapshot for review. Open inside the Workspace to apply a proposal.');
}
async function makeDraft(){
  if(!world||!sourceHash)throw Error('Choose a map first.');
  const kind=$('action').value,a={kind};
  if(kind==='add-box')Object.assign(a,{objectId:$('new-id').value,name:$('new-name').value,width:$('width').valueAsNumber,depth:$('depth').valueAsNumber,height:$('height').valueAsNumber});
  else if(kind!=='note-location')a.objectId=$('object').value;
  if(kind!=='note-object')a.target=coords('');
  return validateSpatialIntent({schema:INTENT_SCHEMA,sourceSha256:sourceHash,instruction:$('text').value,action:a,sketch:clone(sketch)},world);
}
function summarize(outcome){return outcome.status==='routed'?outcome.result.distance.toFixed(2)+' m planned route':outcome.reason;}
function show(next){
  receipt=next;const c=next.comparison;
  $('outcome').textContent=c?'Original: '+summarize(c.before)+'\nProposal: '+summarize(c.after)+(c.deltaMeters===null?'':'\nDistance change: '+c.deltaMeters.toFixed(2)+' m')+'\nHypothetical geometry only; not physical clearance.':
    'Annotation anchored at X '+next.anchor.x.toFixed(2)+', Y '+next.anchor.y.toFixed(2)+', Z '+next.anchor.z.toFixed(2)+' m'+(next.anchor.objectId?' · '+next.anchor.objectId:'')+'.';
  $('outcome').hidden=false;$('export').disabled=false;$('export-draft').disabled=false;
  $('apply').disabled=!fromWorkspace||!next.candidate;$('export-map').disabled=!next.candidate;$('save-note').disabled=!!next.candidate;
  status('Preview ready. Review the geometry and export the source-bound receipt.');render();
}
async function preview(){
  const g=++generation;receipt=null;$('save-note').disabled=true;$('export-map').disabled=true;$('apply').disabled=true;$('export').disabled=true;$('export-draft').disabled=true;$('outcome').hidden=true;
  const source=world,profile=robot,goal=coords('g');
  try{const draft=await makeDraft();const next=await previewSpatialIntent(source,draft,profile,goal);if(g===generation)show(next);}
  catch(e){if(g===generation){status(e.message);render();}}
}
function save(name,data){const url=URL.createObjectURL(new Blob([JSON.stringify(data,null,2)],{type:'application/json'}));const a=document.createElement('a');a.href=url;a.download=name;a.click();setTimeout(()=>URL.revokeObjectURL(url),60000);}
function setDraft(d){$('action').value=d.action.kind;if(d.action.kind==='add-box'){for(const [id,value] of [['new-id',d.action.objectId],['new-name',d.action.name],['width',d.action.width],['depth',d.action.depth],['height',d.action.height]])$(id).value=String(value);}else if(d.action.objectId)$('object').value=d.action.objectId;syncAction();if(d.action.target)setPoint(d.action.target);$('text').value=d.instruction;sketch=clone(d.sketch);}
function handle(fn){return async()=>{try{await fn();}catch(e){status(e.message);}};}
$('example').onclick=handle(practice);
$('current').onclick=handle(current);
$('current').hidden=!embeddedWorkspace()&&!readSpace();
document.addEventListener(USE_SPACE_EVENT,handle(current));
const stopSpace=onSpace(space=>{$('current').hidden=!embeddedWorkspace()&&!space;});
window.addEventListener('pagehide',stopSpace,{once:true});
$('map-file').onchange=handle(async()=>{const file=$('map-file').files[0];if(!file)return;if(file.size>2*1024*1024)throw Error('Map exceeds 2 MiB.');const ticket=++loading;const input=JSON.parse(await file.text());if(ticket!==loading)return;await setSource(input,{...ROBOTS.cleaner,margin:.1},null,false,ticket);});
$('action').onchange=()=>{invalidate();syncAction();render();};
$('object').onchange=()=>{invalidate();syncAction();render();};
for(const id of ['x','z','gx','gz','text','new-id','new-name','width','depth','height'])$(id).oninput=()=>{invalidate();render();};
$('sketch').onclick=()=>{drawing=!drawing;$('sketch').setAttribute('aria-pressed',String(drawing));svg.classList.toggle('drawing',drawing);status(drawing?'Draw on the map. The final point sets the target centre.':'Select an object from the map or list.');};
$('clear').onclick=()=>{sketch=[];invalidate();render();};
function position(e){const matrix=svg.getScreenCTM();if(!matrix)return null;const p=svg.createSVGPoint();p.x=e.clientX;p.y=e.clientY;const v=p.matrixTransform(matrix.inverse());if(v.x<0||v.x>world.width||v.y<0||v.y>world.depth)return null;return{x:v.x,z:v.y};}
svg.addEventListener('pointerdown',e=>{
  if(sending||!world||!e.isPrimary)return;
  if(!drawing){const id=e.target.closest?.('[data-object-id]')?.dataset.objectId;if(id&&['move-object','note-object'].includes($('action').value)){$('object').value=id;invalidate();syncAction();render();}return;}
  const p=position(e);if(!p)return;e.preventDefault();pointer=e.pointerId;svg.setPointerCapture(pointer);sketch=[p];invalidate();if($('action').value!=='note-object')setPoint(p);render();
});
svg.addEventListener('pointermove',e=>{if(pointer!==e.pointerId||!world)return;const p=position(e);if(!p)return;if(sketch.length<256)sketch.push(p);else sketch[255]=p;if($('action').value!=='note-object')setPoint(p);render();});
for(const type of ['pointerup','pointercancel','lostpointercapture'])svg.addEventListener(type,e=>{if(pointer===e.pointerId)pointer=null;});
model.addEventListener('click',e=>{if(sending||!view||!world||!['move-object','note-object'].includes($('action').value))return;const id=view.pick(e.clientX,e.clientY);if(id&&world.objects.some(o=>o.id===id)){$('object').value=id;invalidate();syncAction();render();}});
for(const event of ['pointermove','pointerup','keydown'])model.addEventListener(event,updateProjection);
let projectionResize=null;
if(typeof ResizeObserver==='function'){projectionResize=new ResizeObserver(updateProjection);projectionResize.observe(model);}
$('preview').onclick=handle(preview);
$('context').onclick=handle(async()=>{
  if(!world)throw Error('Choose a map first.');
  const g=generation,source=world,profile=robot,goal=coords('g');
  const context=await createSpatialAgentContext(source,profile,goal);if(g===generation)save('spatial-agent-context.json',context);
});
$('save-note').onclick=handle(async()=>{
  if(!receipt||receipt.candidate||!world)throw Error('Preview an annotation first.');
  const g=generation,source=world,entry=receipt;
  const existing=notes??emptySpatialNotes(sourceHash);
  if(existing.notes.some(n=>n.previewSha256===entry.previewSha256)){status('This annotation is already saved.');return;}
  if(existing.notes.length>=MAX_SPATIAL_NOTES)throw Error('Export or remove an annotation before saving another.');
  const next=await verifySpatialNotes(source,{...existing,notes:[...existing.notes,entry]});
  if(g!==generation||source!==world||notes!==existing&&notes!==null)return;
  notes=next;persistNotes();renderNotes();
});
$('export-notes').onclick=()=>{if(notes?.notes.length)save('spatial-notes.json',notes);};
$('import-notes').onchange=handle(async()=>{
  const f=$('import-notes').files[0];if(!f||!world)return;
  if(f.size>MAX_NOTES_BYTES)throw Error('Notes exceed the size limit.');
  const ticket=loading,source=world,previous=notes;
  const next=await verifySpatialNotes(source,JSON.parse(await f.text()));
  if(ticket!==loading||source!==world||previous!==notes)return;
  if(previous?.notes.length&&!window.confirm('Replace saved annotations for this map with the imported journal?'))return;
  notes=next;persistNotes();renderNotes();
});
$('export-draft').onclick=handle(async()=>{if(receipt)save('spatial-intent.json',receipt.intent);});
$('export').onclick=()=>{if(receipt)save('spatial-intent-preview.json',receipt);};
$('export-map').onclick=()=>{if(receipt?.candidate)save('spatial-proposal-unreviewed.world.json',receipt.candidate);};
$('import').onchange=handle(async()=>{
  const f=$('import').files[0];if(!f)return;if(f.size>2*1024*1024)throw Error('Receipt exceeds 2 MiB.');
  if(!world)throw Error('Choose the matching source map first.');
  invalidate();const g=generation;const source=world;const raw=JSON.parse(await f.text());if(g!==generation)return;
  if(raw.schema===PREVIEW_SCHEMA){const next=await verifySpatialPreview(source,raw);if(g!==generation)return;if(fromWorkspace&&JSON.stringify(next.robot)!==JSON.stringify(robot))throw Error('This receipt uses another robot envelope. Import the draft and preview again with the active robot.');setDraft(next.intent);$('gx').value=String(next.goal.x);$('gz').value=String(next.goal.z);robot=spatialRobot(next.robot);$('robot').textContent=robot.width+' × '+robot.depth+' m · margin '+robot.margin+' m · '+robot.speed+' m/s';show(next);}
  else{if(f.size>MAX_INTENT_BYTES)throw Error('Draft exceeds 64 KiB.');const draft=await validateSpatialIntent(raw,source);if(g!==generation)return;invalidate();setDraft(draft);status('Agent draft loaded. Preview it before applying or exporting.');render();}
});
$('apply').onclick=handle(async()=>{if(!receipt||!fromWorkspace)throw Error('Use the current workspace source first.');const send=bridge()?.applySpatialIntent;if(!send)throw Error('Open World Builder to review this proposal.');if(sending)return;const proposed=receipt;sending=true;const controls=[...document.querySelectorAll('input,select,textarea,button')];const prior=controls.map(c=>c.disabled);for(const c of controls)c.disabled=true;try{await send(window,proposed);status('Proposed map sent for separate geometry review.');}catch(e){throw e;}finally{sending=false;controls.forEach((c,i)=>{c.disabled=prior[i];});}});
window.addEventListener('pagehide',()=>{view?.destroy();projectionResize?.disconnect();cancelAnimationFrame(projectionFrame);},{once:true});
// The doorway can load this iframe before app.mjs adopts it and publishes the live bridge.
async function initialSource(){
  if(!embeddedWorkspace()){await practice();return;}
  const ticket=++loading;
  status('Waiting for the active Workspace map…');
  // Do not hold the iframe load event: the parent doorway waits for that event.
  // A deliberate example/import/reload takes precedence over this initial request.
  const deadline=performance.now()+15000;
  while(ticket===loading&&performance.now()<deadline){
    const source=bridge()?.spatialIntentSource(window);
    if(source){await setSource(source.world,source.robot,source.goal,true,ticket);return;}
    await new Promise(resolve=>setTimeout(resolve,100));
  }
  if(ticket===loading)status('Workspace map not ready. Use Current workspace to retry. No practice map was substituted.');
}
void initialSource().catch(e=>status(e.message));
