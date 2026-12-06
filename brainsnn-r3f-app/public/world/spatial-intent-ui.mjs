import {normalizeWorld,clone,ROBOTS} from './core.mjs';
import {cabinetExampleWorlds,cabinetCart,cabinetGoal} from './cabinet-placement.mjs';
import {createRenderer} from './renderer.mjs';
import {INTENT_SCHEMA,PREVIEW_SCHEMA,MAX_INTENT_BYTES,spatialSourceSHA,spatialRobot,validateSpatialIntent,previewSpatialIntent,verifySpatialPreview} from './spatial-intent.mjs';

const $=id=>document.getElementById('intent-'+id),svg=$('map'),model=$('model');
let world=null,sourceHash=null,robot=null,sketch=[],receipt=null,generation=0,loading=0,drawing=false,pointer=null,fromWorkspace=false,view=null;
try{view=createRenderer(model,{wheelZoom:false});}catch{model.hidden=true;}
const status=s=>{$('status').textContent=s;};
function bridge(){try{return parent!==window&&parent.location.origin===location.origin?parent.brainsnnWorkspace:null;}catch{return null;}}
function node(tag,attrs){const n=document.createElementNS('http://www.w3.org/2000/svg',tag);for(const [k,v] of Object.entries(attrs))n.setAttribute(k,String(v));return n;}
function selected(){return world?.objects.find(o=>o.id===$('object').value);}
function coords(prefix){return {x:$(prefix+'x').valueAsNumber,z:$(prefix+'z').valueAsNumber};}
function setPoint(p){$('x').value=String(Math.round(p.x*10000)/10000);$('z').value=String(Math.round(p.z*10000)/10000);}
function invalidate(){generation++;receipt=null;$('export').disabled=true;$('export-draft').disabled=true;$('apply').disabled=true;$('outcome').hidden=true;$('outcome').textContent='';}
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
  view?.setWorld(receipt?.candidate??world);view?.setRobot(robot);view?.setSelected($('object').value);
  view?.setGhost(receipt?.comparison?.before?.result?.route??null);view?.setResult(receipt?.comparison?.after?.result??null);
}
function syncAction(){
  const action=$('action').value;
  $('object').disabled=action==='note-location';
  $('x').disabled=$('z').disabled=action==='note-object';
  const o=selected();
  if(action!=='note-location'&&o)setPoint({x:o.x+o.w/2,z:o.z+o.d/2});
}
async function setSource(input,profile,goal,active){
  const ticket=++loading;invalidate();world=null;sourceHash=null;sketch=[];fromWorkspace=false;
  const next=normalizeWorld(input), envelope=spatialRobot(profile),hash=await spatialSourceSHA(next);
  if(ticket!==loading)return;
  world=next;robot=envelope;sourceHash=hash;fromWorkspace=active;
  $('object').replaceChildren(...world.objects.map(o=>{const option=document.createElement('option');option.value=o.id;option.textContent=o.name+' · '+o.id;return option;}));
  if(world.objects.some(o=>o.id==='service-cabinet'))$('object').value='service-cabinet';
  else if(world.objects.some(o=>o.kind==='obstacle'))$('object').value=world.objects.find(o=>o.kind==='obstacle').id;
  $('action').value=selected()?'move-object':'note-location';
  $('gx').value=String(goal?.x??world.width/2);$('gz').value=String(goal?.z??world.depth/2);
  for(const [id,max] of [['x',world.width],['gx',world.width],['z',world.depth],['gz',world.depth]])$(id).max=String(max);
  setPoint({x:world.width/2,z:world.depth/2});syncAction();
  $('text').value=active?'':'Move the cabinet to a new location and test the cart route.';
  $('source').textContent=world.name+' · '+world.provenance+' · '+(world.scaleReviewed&&world.mapReviewed?'reviewed map':'review needed')+' · SHA-256 '+hash;
  $('robot').textContent=robot.width+' × '+robot.depth+' m · margin '+robot.margin+' m · '+robot.speed+' m/s';
  $('apply').hidden=!active;
  status('Mark an object or location and preview an instruction.');render();
}
async function practice(){
  const cases=await cabinetExampleWorlds();await setSource(cases.wall,cabinetCart,cabinetGoal,false);
}
async function current(){
  const source=bridge()?.spatialIntentSource(window);
  if(!source)throw Error('Open this tool from World Builder to use the active map.');
  await setSource(source.world,source.robot,source.goal,true);
}
async function makeDraft(){
  if(!world||!sourceHash)throw Error('Choose a map first.');
  const kind=$('action').value,a={kind};
  if(kind!=='note-location')a.objectId=$('object').value;
  if(kind!=='note-object')a.target=coords('');
  return validateSpatialIntent({schema:INTENT_SCHEMA,sourceSha256:sourceHash,instruction:$('text').value,action:a,sketch:clone(sketch)},world);
}
function summarize(outcome){return outcome.status==='routed'?outcome.result.distance.toFixed(2)+' m planned route':outcome.reason;}
function show(next){
  receipt=next;const c=next.comparison;
  $('outcome').textContent=c?'Original: '+summarize(c.before)+'\nProposal: '+summarize(c.after)+(c.deltaMeters===null?'':'\nDistance change: '+c.deltaMeters.toFixed(2)+' m')+'\nHypothetical geometry only; not physical clearance.':
    'Annotation anchored at X '+next.anchor.x.toFixed(2)+', Y '+next.anchor.y.toFixed(2)+', Z '+next.anchor.z.toFixed(2)+' m'+(next.anchor.objectId?' · '+next.anchor.objectId:'')+'.';
  $('outcome').hidden=false;$('export').disabled=false;$('export-draft').disabled=false;
  $('apply').disabled=!fromWorkspace||!next.candidate;
  status('Preview ready. Review the geometry and export the source-bound receipt.');render();
}
async function preview(){
  const g=++generation;receipt=null;$('apply').disabled=true;$('export').disabled=true;$('export-draft').disabled=true;$('outcome').hidden=true;
  const source=world,profile=robot,goal=coords('g');
  try{const draft=await makeDraft();const next=await previewSpatialIntent(source,draft,profile,goal);if(g===generation)show(next);}
  catch(e){if(g===generation){status(e.message);render();}}
}
function save(name,data){const url=URL.createObjectURL(new Blob([JSON.stringify(data,null,2)],{type:'application/json'}));const a=document.createElement('a');a.href=url;a.download=name;a.click();setTimeout(()=>URL.revokeObjectURL(url),60000);}
function setDraft(d){$('action').value=d.action.kind;if(d.action.objectId)$('object').value=d.action.objectId;syncAction();if(d.action.target)setPoint(d.action.target);$('text').value=d.instruction;sketch=clone(d.sketch);}
function handle(fn){return async()=>{try{await fn();}catch(e){status(e.message);}};}
$('example').onclick=handle(practice);
$('current').onclick=handle(current);
$('current').hidden=!bridge()?.spatialIntentSource;
$('map-file').onchange=handle(async()=>{const file=$('map-file').files[0];if(!file)return;if(file.size>2*1024*1024)throw Error('Map exceeds 2 MiB.');const ticket=++loading;const input=JSON.parse(await file.text());if(ticket!==loading)return;await setSource(input,{...ROBOTS.cleaner,margin:.1},null,false);});
$('action').onchange=()=>{invalidate();syncAction();render();};
$('object').onchange=()=>{invalidate();syncAction();render();};
for(const id of ['x','z','gx','gz','text'])$(id).oninput=()=>{invalidate();render();};
$('sketch').onclick=()=>{drawing=!drawing;$('sketch').setAttribute('aria-pressed',String(drawing));svg.classList.toggle('drawing',drawing);status(drawing?'Draw on the map. The final point sets the target centre.':'Select an object from the map or list.');};
$('clear').onclick=()=>{sketch=[];invalidate();render();};
function position(e){const matrix=svg.getScreenCTM();if(!matrix)return null;const p=svg.createSVGPoint();p.x=e.clientX;p.y=e.clientY;const v=p.matrixTransform(matrix.inverse());if(v.x<0||v.z<0||v.x>world.width||v.y<0||v.y>world.depth)return null;return{x:v.x,z:v.y};}
svg.addEventListener('pointerdown',e=>{
  if(!world||!e.isPrimary)return;
  if(!drawing){const id=e.target.closest?.('[data-object-id]')?.dataset.objectId;if(id&&$('action').value!=='note-location'){$('object').value=id;invalidate();syncAction();render();}return;}
  const p=position(e);if(!p)return;e.preventDefault();pointer=e.pointerId;svg.setPointerCapture(pointer);sketch=[p];invalidate();if($('action').value!=='note-object')setPoint(p);render();
});
svg.addEventListener('pointermove',e=>{if(pointer!==e.pointerId||!world)return;const p=position(e);if(!p)return;if(sketch.length<256)sketch.push(p);else sketch[255]=p;if($('action').value!=='note-object')setPoint(p);render();});
for(const type of ['pointerup','pointercancel','lostpointercapture'])svg.addEventListener(type,e=>{if(pointer===e.pointerId)pointer=null;});
model.addEventListener('click',e=>{if(!view||$('action').value==='note-location')return;const id=view.pick(e.clientX,e.clientY);if(id&&world.objects.some(o=>o.id===id)){$('object').value=id;invalidate();syncAction();render();}});
$('preview').onclick=handle(preview);
$('export-draft').onclick=handle(async()=>{if(receipt)save('spatial-intent.json',receipt.intent);});
$('export').onclick=()=>{if(receipt)save('spatial-intent-preview.json',receipt);};
$('import').onchange=handle(async()=>{
  const f=$('import').files[0];if(!f)return;if(f.size>2*1024*1024)throw Error('Receipt exceeds 2 MiB.');
  if(!world)throw Error('Choose the matching source map first.');
  const g=++generation;const source=world;const raw=JSON.parse(await f.text());if(g!==generation)return;
  if(raw.schema===PREVIEW_SCHEMA){const next=await verifySpatialPreview(source,raw);if(g!==generation)return;setDraft(next.intent);$('gx').value=String(next.goal.x);$('gz').value=String(next.goal.z);robot=spatialRobot(next.robot);$('robot').textContent=robot.width+' × '+robot.depth+' m · margin '+robot.margin+' m · '+robot.speed+' m/s';show(next);}
  else{if(f.size>MAX_INTENT_BYTES)throw Error('Draft exceeds 64 KiB.');const draft=await validateSpatialIntent(raw,source);if(g!==generation)return;invalidate();setDraft(draft);status('Agent draft loaded. Preview it before applying or exporting.');render();}
});
$('apply').onclick=handle(async()=>{if(!receipt||!fromWorkspace)throw Error('Use the current workspace source first.');const send=bridge()?.applySpatialIntent;if(!send)throw Error('Open World Builder to review this proposal.');const proposed=receipt;$('apply').disabled=true;try{await send(window,proposed);status('Proposed map sent for separate geometry review.');}catch(e){if(receipt===proposed)$('apply').disabled=false;throw e;}});
window.addEventListener('pagehide',()=>view?.destroy(),{once:true});
try{if(!$('current').hidden)await current();else await practice();}catch(e){status(e.message);}
