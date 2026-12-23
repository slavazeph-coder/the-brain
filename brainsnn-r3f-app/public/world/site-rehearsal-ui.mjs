import { attachSiteLab } from './site-lab-ui.mjs';
import { readSpace, USE_SPACE_EVENT } from './space.mjs';
import { runSiteRehearsal, sampleSiteRehearsal, rehearsalFromWorld, rehearsalFromPhoneRoom, verifySiteRehearsal,
  registerSiteAnchors, alignSitePoints, compareSiteMaps } from './site-rehearsal.mjs';
import { processDiagramSVG } from './process-network.mjs';
import { segmentSitePoints, exportSiteMJCF, sweepSiteTilt } from './site-assets.mjs';

const $ = id => document.getElementById(id);
const put = (id, value) => { $(id).textContent = value; };
const metres = n => Number.isFinite(n) ? n.toFixed(2) + ' m' : '—';
const write = (id, value) => {
  const p=document.createElement('p');
  p.textContent=value;
  $(id).append(p);
};
let input, report, selected, viewer, candidate, loadId=0, compareId=0;
const view = { xray:false, isolate:false, light:'day' };
let paused=matchMedia('(prefers-reduced-motion: reduce)').matches;
function notify(message, failed=false) {
  put('notice',message);
  $('notice').dataset.state=failed?'error':'ok';
  if(failed)$('notice').scrollIntoView({block:'nearest'});
}
const act = fn => async event => {
  try { await fn(event); }
  catch(error) { notify(error.message + ' The previous run is unchanged.',true); }
};
const click = (id,fn) => $(id).addEventListener('click',act(fn));
function save(name,data,type='application/json') {
  const file=new Blob([type==='application/json'?JSON.stringify(data):data],{type});
  const link=document.createElement('a');
  link.href=URL.createObjectURL(file);link.download='BrainSNN-'+name;
  link.click();
  setTimeout(()=>URL.revokeObjectURL(link.href),30000);
}
async function read(file) {
  if(file.size>4*1024*1024)throw Error('Open a file up to 4 MiB.');
  return JSON.parse(await file.text());
}
function changeView(reset=false) {
  viewer?.update(input,report,{...view,selected,reset});
  if(reset)camera('orbit');
}
function camera(mode) {
  viewer?.mode(mode);
  $('pad').hidden=mode!=='walk';
  for(const id of ['orbit','walk'])$(id).setAttribute('aria-pressed',String(id===mode));
  put('gesture',mode==='walk'?'Free camera · Drag to look · Arrow keys to move':'Drag to orbit · Tap to select');
}
function drawSheet(sheet) {
  const p=report.process;
  $('sheets').replaceChildren();
  for(const name of p.sheets) {
    const b=document.createElement('button');
    b.textContent=name;b.setAttribute('aria-pressed',String(name===sheet));
    b.onclick=()=>drawSheet(name);
    $('sheets').append(b);
  }
  // Only the validated network serializer emits markup. Imported strings use textContent.
  $('diagram').innerHTML=processDiagramSVG(input.network,p,sheet);
  const svg=$('diagram').firstElementChild;
  svg.style.minWidth=(svg.viewBox.baseVal.width<=470?0:svg.viewBox.baseVal.width*.89)+'px';
  svg.style.maxWidth=Math.max(760,svg.viewBox.baseVal.width)+'px';
  const tag=Array.from(svg.querySelectorAll('[data-tag]')).find(e=>e.dataset.tag===p.selected);
  if(tag) {
    const box=tag.getBoundingClientRect(), host=$('diagram').getBoundingClientRect();
    $('diagram').scrollLeft+=(box.left+box.width/2)-(host.left+host.width/2);
  }
}
function equipment() {
  const p=report.process, nodes=input.network?.nodes||[];
  const links=new Set(nodes.map(n=>n.objectId));
  const options=[...nodes.map(n=>[n.tag,n.label]),...report.world.objects.filter(o=>!links.has(o.id)).map(o=>[o.id,o.name])];
  $('asset').replaceChildren(...options.map(([id,name])=>new Option(id+' · '+name,id)));
  if(!options.some(([id])=>id===selected))selected=p?.selected??options[0]?.[0];
  $('asset').disabled=$('focus').disabled=!selected;
  $('asset').value=selected??'';
  const node=nodes.find(n=>n.tag===selected);
  const object=report.world.objects.find(o=>o.id===(node?.objectId??selected));
  const closed=p?.closed.includes(selected);
  put('state',node?.type==='valve'?closed?'Closed':'Open':node?.type||object?.kind||'Empty');
  $('state').dataset.warn=String(Boolean(closed));
  put('detail',node?[node.sheet,node.type,p.reachable.includes(selected)?'Connected to source':'No source path'].join(' · '):
    object?[object.w,object.d,object.h].map(n=>n.toFixed(2)).join(' × ')+' m':'No equipment in this World.');
  $('toggle-valve').hidden=node?.type!=='valve';
  put('toggle-valve',(closed?'Open ':'Close ')+selected);
  $('drawing').hidden=!p;
  $('diagram').replaceChildren();$('sheets').replaceChildren();put('path','');
  put('flow',p?p.reachableOutlets.length+' of '+(p.reachableOutlets.length+p.isolatedOutlets.length)+' outlets connected':'No process network supplied.');
  if(p) {
    drawSheet(nodes.find(n=>n.tag===p.selected).sheet);
    put('path',p.paths.map(row=>row.tags.join(' → ')).join('  /  ')||'All outlet paths are interrupted.');
  }
}
function playhead() {
  const s=report.sensors;
  if(!s)return;
  const t=s.alignment[Number($('tick').value)];
  const cameras=s.cameras.map((c,i)=>c.id+' '+(t.cameraFrameIndices[i]??'gap'));
  put('playhead',t.timeMs+' ms · '+cameras.join(' · ')+' · IMU '+(t.imuSampleIndex??'gap'));
}
function capture() {
  const s=report.sensors;
  for(const id of ['timeline','metrics','playhead'])$(id).replaceChildren();
  $('tick').hidden=!s;
  if(!s){write('metrics','No time series supplied for this run.');return;}
  $('tick').max=s.alignment.length-1;
  $('tick').disabled=s.alignment.length<2;
  for(const t of s.alignment) {
    const bar=document.createElement('span');
    const frames=t.cameraFrameIndices.filter(i=>i!==null).length;
    bar.className=!frames?'gap':frames<s.cameras.length||t.imuSampleIndex===null?'partial':'';
    bar.title=t.timeMs+' ms · '+frames+' cameras';
    $('timeline').append(bar);
  }
  playhead();
  const {timeline:t,trajectory:r,compression:c}=s;
  write('metrics',t.alignedTicks+' of '+t.ticks+' ticks aligned. '+(t.blackouts.length?'Camera gaps at '+t.blackouts.map(b=>b.startMs+'–'+b.endMs+' ms').join(', ')+'.':'No camera blackouts.'));
  if(r.pairs)write('metrics','Position RMSE '+(1000*r.rmseM).toFixed(1)+' mm across '+r.pairs+' supplied pairs.');
  if(s.markers.length)write('metrics',s.markers.map(m=>m.kind+' '+(m.offsetMs>0?'+':'')+m.offsetMs+' ms').join(' · '));
  if(s.patches.length)write('metrics','Foot patches · '+s.patches.map(p=>p.known_count+'/49 cells').join(' · '));
  if(c)write('metrics','Gyro Y · '+c.rawBytes+' → '+c.encodedBytes+' bytes. Peak error '+c.maxError.toExponential(2)+' rad/s.');
}
function landmarkText(r) {
  return r?'Planar scale ×'+r.scale.toFixed(4)+' · check RMSE '+(r.checkCount?(1000*r.checkRMSE).toFixed(1)+' mm ('+r.checkCount+' held out)':'unavailable')+'.':'No control landmarks supplied.';
}
function phoneRoomEvidence() {
  const room=report.phoneRoom;
  $('phone-room-evidence').hidden=!room;
  for(const id of ['phone-room-source','phone-room-origin','phone-room-checks','phone-room-dimensions','phone-room-warnings'])$(id).replaceChildren();
  if(!room)return;
  const label=room.source.kind==='authored'?'Authored example':room.source.kind==='video'?'Marked video':'Marked observations';
  put('phone-room-source',label+' · '+room.viewCount+' solved views · '+room.landmarkCount+' floor labels. Active marks are retained in this run; video pixels remain in the original recording.');
  put('phone-room-origin','World X/Z = room X/Z minus ('+room.worldOrigin.x+', '+room.worldOrigin.z+') m. The supplied reference still defines scale.');
  if(!room.checks.length)write('phone-room-checks','No independent length supplied.');
  for(const c of room.checks)write('phone-room-checks',c.from+' → '+c.to+' · estimate '+c.estimatedM.toFixed(3)+' m · supplied '+c.distanceM+' m · difference '+(c.errorM*1000).toFixed(1)+' mm · '+(c.withinTolerance?'within entered tolerance':'outside entered tolerance'));
  for(const d of room.dimensions)write('phone-room-dimensions',d.id+' · '+d.valueM.toFixed(3)+' m · '+d.basis+' · '+d.frames.length+' views'+(d.spreadM==null?'':' · spread '+(d.spreadM*1000).toFixed(1)+' mm'));
  put('phone-room-warnings',room.warnings.join(' '));
}
function assets() {
  const a=report.assets;
  $('scene').disabled=$('xml').disabled=!a;
  put('assets',a?a.objects.length+' separate collision boxes. Contact properties are declared or illustrative.':'Box exports need a reviewed rectangular floor with at least one object.');
  $('tilt').replaceChildren();
  if(!a)return;
  const i=a.objects.findIndex(o=>!o.physics.fixed);
  if(i<0)return;
  const objectId=report.world.objects[i].id;
  try {
    const r=sweepSiteTilt(report.world,input.attributes,{objectId});
    write('tilt',objectId+' · static box on an incline. Sliding threshold '+r.slideAngleDeg.toFixed(1)+'°, tipping threshold '+r.tipAngleDeg.toFixed(1)+'°. No liquid dynamics.');
  }catch(error){write('tilt',error.message);}
}
function clearCandidate(){
  compareId++;candidate=null;$('candidate').hidden=true;put('comparison','');
}
function run(next,message,reset=false,choice) {
  const checked=runSiteRehearsal(next);
  input=next;report=checked;selected=choice??report.process?.selected;
  loadId++;
  if(reset) {
    clearCandidate();
    $('tick').value=0;
    $('px').value=Math.min(6,Math.max(0,input.world.width-1.3));
    $('pz').value=Math.min(7.6,Math.max(0,input.world.depth-2));
    view.isolate=false;$('isolate').setAttribute('aria-pressed','false');
  }
  const {world:w,baseline,current,decision,deltaM}=report;
  put('world-name',w.name);
  put('dimensions',w.width+' × '+w.depth+' m · '+w.provenance);
  put('route-state',({baseline:'Baseline',blocked:'Blocked',unchanged:'Unchanged',reroute:'Reroute',review_required:'Review required'})[decision]);
  $('route-state').dataset.warn=String(current.status!=='planned');
  put('why',report.why);
  put('before',metres(baseline.distance));put('after',metres(current.distance));
  put('delta',(deltaM>0?'+':'')+metres(deltaM));
  $('clear').disabled=!input.additions.length;
  $('block').disabled=input.additions.length>=16;
  $('gx').value=input.goal.x;$('gz').value=input.goal.z;
  put('alignment',landmarkText(report.registration));
  $('request').value=JSON.stringify(input,null,2);
  put('digest','Result SHA-256 · '+report.reportSha256+' · Verification checks reproducibility only.');
  equipment();capture();assets();phoneRoomEvidence();changeView(reset);lab.bind(input,report,reset);notify(message);
}
function select(id) {
  const isTag=input.network?.nodes.some(n=>n.tag===id);
  run(isTag?{...input,selected:id}:input,'Inspecting '+id+'.',false,id);
}
function example() {
  run(sampleSiteRehearsal(),'Authored example · Close V-101, open bypass V-102, then add a delivery pallet to test the route.',true);
}
function open(value) {
  if(value?.input?.schema==='brainsnn.phone-room.v1'||value?.schema==='brainsnn.phone-room.v1') {
    run(rehearsalFromPhoneRoom(value.input??value,value.report),'Phone to Room · Recomputed the marks and retained their dimension evidence. The floor remains unreviewed.',true);
  }else if(value?.input||value?.report) {
    verifySiteRehearsal(value.report,value.input);
    run(value.input,'Verified by recomputing the full saved run. The author is unverified.',true);
  }else if(value?.schema==='brainsnn.site-rehearsal.v1')run(value,'Rehearsal loaded locally.',true);
  else run(rehearsalFromWorld(value),'Loaded the supplied map. Review its dimensions and goal.',true);
}
$('asset').onchange=act(()=>select($('asset').value));
$('tick').oninput=playhead;
for(const event of ['click','keydown'])$('diagram').addEventListener(event,act(e=>{
  if(event==='keydown'&&!['Enter',' '].includes(e.key))return;
  const node=e.target.closest('[data-tag]');
  if(node){e.preventDefault();select(node.dataset.tag);}
}));
click('toggle-valve',()=>{
  const list=new Set(report.process.closed);
  if(list.has(selected))list.delete(selected);else list.add(selected);
  run({...input,closed:[...list]},'Simulated valve change. Check the outlet count.');
});
click('block',()=>{
  let n=1;
  while(report.world.objects.some(o=>o.id==='delivery-'+n))n++;
  const item={id:'delivery-'+n,name:'Delivery pallet',x:$('px').valueAsNumber,z:$('pz').valueAsNumber,w:1.3,d:2,h:1.2};
  if(input.additions.some(o=>o.x===item.x&&o.z===item.z))throw Error('Move the pallet position before adding another.');
  run({...input,additions:[...input.additions,item]},'Temporary obstacle added. The source floor is unchanged.');
});
click('clear',()=>{
  const temporary=new Set(input.additions.map(o=>o.id));
  const attributes=Object.fromEntries(Object.entries(input.attributes??{}).filter(([id])=>!temporary.has(id)));
  run({...input,additions:[],attributes},'Temporary obstacles cleared.');
});
click('target',()=>run({...input,goal:{x:$('gx').valueAsNumber,z:$('gz').valueAsNumber}},'Goal updated.'));
click('reset',example);
click('apply',()=>open(JSON.parse($('request').value)));
click('save',()=>save('Rehearsal.json',{input,report}));
click('replay',()=>{
  // Send the active route only, not the rehearsal's process network, sensor data or recordings.
  const {schema,world,robot,goal,additions}=input;
  const route=JSON.stringify({schema,world,robot,goal,additions});
  if(route.length>1048576)throw Error('This map is too large for the tab. Choose Save run, then open the file in Grace’s simulation.');
  try {
    sessionStorage.setItem('brainsnn.replay.site.v1',route);
  } catch {
    throw Error('Tab storage is unavailable. Choose Save run, then open that file in Grace’s simulation.');
  }
  const page=window.frameElement ? window.parent : window;
  page.location.assign('/connect/replay/#site-rehearsal');
});
click('source',()=>save('Rehearsal-Input.json',input));
click('scene',()=>save('Site-Assets.json',report.assets));
click('xml',()=>save('Site.xml',exportSiteMJCF(report.world,input.attributes),'application/xml'));
click('glb',async()=>save('Site.glb',await viewer.glb(),'model/gltf-binary'));
click('candidate',()=>save('Unreviewed-Map.json',candidate));
$('open').onchange=act(async e=>{
  const file=e.target.files[0];e.target.value='';
  if(!file)return;
  const ticket=++loadId;
  const data=await read(file);
  if(ticket===loadId)open(data);
});
document.addEventListener(USE_SPACE_EVENT,act(()=>open(readSpace()?.world)));
$('rescan').onchange=act(async e=>{
  const file=e.target.files[0];e.target.value='';
  if(!file)return;
  clearCandidate();
  const ticket=compareId;
  const data=await read(file);
  if(ticket!==compareId)return;
  let result=data, description='';
  if(data?.points) {
    const pts=data.registration?alignSitePoints(data.points,data.registration):data.points;
    result=segmentSitePoints(input.world,pts).world;
    description=data.registration?landmarkText(registerSiteAnchors(data.registration)):'Points use the supplied map frame.';
  }
  const changes=compareSiteMaps(input.world,result);
  candidate={...result,mapReviewed:false,scaleReviewed:false};
  put('comparison',changes.added.length+' added, '+changes.changed.length+' changed, '+changes.missing.length+' missing. '+description+' Review the candidate before using it.');
  $('candidate').hidden=false;
});
for(const id of ['orbit','walk'])click(id,()=>camera(id));
for(const b of document.querySelectorAll('[data-step]'))b.onclick=()=>viewer?.step('Arrow'+b.dataset.step);
click('focus',()=>viewer?.focus(selected));
for(const id of ['dusk','xray','isolate'])click(id,()=>{
  const on=$(id).getAttribute('aria-pressed')!=='true';
  $(id).setAttribute('aria-pressed',String(on));
  if(id==='dusk')view.light=on?'dusk':'day';else view[id]=on;
  changeView();
});
function motion(){viewer?.pause(paused);put('pause',paused?'Play':'Pause');}
click('pause',()=>{paused=!paused;motion();});
const lab=attachSiteLab({save,read});
if(location.hash==='#phone-room'){
  try{
    const key='brainsnn.phone-room.pending';
    const saved=JSON.parse(sessionStorage.getItem(key));
    sessionStorage.removeItem(key);
    if(!saved?.input||!saved.report)throw Error('Reopen the project in Phone to Room to send a new map.');
    run(rehearsalFromPhoneRoom(saved.input,saved.report),'Phone to Room · Recomputed the marks and retained their dimension evidence. Check dimensions, obstacles and goal before relying on the floor plan.',true);
  }catch(error){
    example();
    notify('Showing the example. Phone room could not load. '+error.message,true);
  }
}else example();
try{
  const {createSiteViewer}=await import('./vendor/site-rehearsal-3d.js');
  viewer=createSiteViewer($('viewer'),act(select));
  motion();changeView(true);$('glb').disabled=false;
}catch{
  $('viewer-error').hidden=false;
  put('viewer-error','3D needs WebGL 2 and the renderer bundle. The diagram, route checks and JSON exports remain available.');
  for(const id of ['orbit','walk','pause','xray','isolate','dusk','focus'])$(id).disabled=true;
}
