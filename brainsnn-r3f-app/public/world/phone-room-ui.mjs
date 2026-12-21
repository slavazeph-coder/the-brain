import { PHONE_ROOM_INPUT, samplePhoneRoom, solvePhoneRoom, comparePhoneRooms, phoneRoomProject, restorePhoneRoomInput } from './phone-room.mjs';
import { spatialEngineHash as hash } from './spatial-engine.mjs';
import { sha256 } from './projects-sha256.mjs';
import { bindPhoneRoomSpan } from './phone-room-span.mjs';
import { samplePhoneVideo } from './phone-room-video.mjs';
import { snapPhonePoint } from './phone-room-tracks.mjs';
import { exportPhoneRoomBlender } from './phone-room-blender.mjs';
import { drawPhoneMarks, trainingFrame, points } from './phone-room-drawing.mjs';

const $=key=>document.getElementById(key);
const text=(key,value)=>{$(key).textContent=value;};
const copy=value=>structuredClone(value);
const hex=bytes=>Array.from(bytes,b=>b.toString(16).padStart(2,'0')).join('');
const source=samplePhoneRoom(),exampleReport=solvePhoneRoom(source);
const canvas=$('marks'),images=new Map(),history=[];
let doc,report,input,studio,viewer,pinned,selected,pending,drag,at=0,mode='orbit',wire=false,overlay=true,controller;
const frame=()=>doc.frames[at];
const active=f=>!f.excluded&&(f.tile?.length||f.ties||f.marks.length);
const cameraIndex=()=>report?.cameras.findIndex(c=>c.timeMs===frame().timeMs)??-1;
function notify(message,error=false){
  text('note',message);$('note').parentElement.dataset.warn=String(error);
}
function fail(error){
  if(error.name==='AbortError')return;
  notify(error.message,true);$('note').scrollIntoView({block:'nearest'});
}
const on=(id,fn)=>{$(id).onclick=async()=>{try{await fn();}catch(error){fail(error);}};};
function save(name,value,type='application/json'){
  const a=document.createElement('a');
  const raw=type==='application/json'?JSON.stringify(value):value;
  a.href=URL.createObjectURL(new Blob([raw],{type}));a.download='BrainSNN-'+name;
  a.click();setTimeout(()=>URL.revokeObjectURL(a.href),30000);
}
function cancel(){
  controller?.abort();controller=null;$('cancel').hidden=true;
}
function start(){
  cancel();controller=new AbortController();$('cancel').hidden=false;return controller.signal;
}
on('cancel',()=>{cancel();notify('Cancelled.');});
function job(data,signal){
  return new Promise((resolve,reject)=>{
    signal.throwIfAborted();
    const w=new Worker(new URL('./phone-room-worker.mjs',import.meta.url),{type:'module'});
    const timer=setTimeout(()=>finish(Error('Processing time exceeded. Use fewer marks or frames.')),25000);
    function abort(){finish(signal.reason);}
    function finish(error,value){
      clearTimeout(timer);signal.removeEventListener('abort',abort);w.terminate();
      if(error)reject(error);else resolve(value);
    }
    signal.addEventListener('abort',abort,{once:true});
    w.onmessage=({data})=>finish(data.error?Error(data.error):null,data.result);
    w.onerror=()=>finish(Error('Unable to load the room worker.'));
    w.postMessage(data);
  });
}
function field(id){return $(id).value===''?undefined:$(id).valueAsNumber;}
function controls(){
  $('size').value=doc.reference.widthM?Number((doc.reference.widthM*100).toFixed(8)):'';
  $('depth').value=doc.reference.depthM?Number((doc.reference.depthM*100).toFixed(8)):'';
  $('focal').value=doc.focalPx??'';$('ceiling').value=doc.heightM??'';
}
function params(){
  const r=copy(doc);
  r.frames=r.frames.filter(active).map(f=>{
    delete f.excluded;
    const img=images.get(f.timeMs);
    if(img?.rgba&&f.tile?.length===4){
      const centre=key=>f.tile.reduce((sum,p)=>sum+p[key],0)/4;
      f.tileRgb=sampleColour(img,centre('u'),centre('v'));
    }
    return f;
  });
  return r;
}
function sampleColour(img,u,v){
  const values=[[],[],[]];
  for(let y=Math.max(0,Math.round(v)-3);y<=Math.min(img.height-1,Math.round(v)+3);y++)
    for(let x=Math.max(0,Math.round(u)-3);x<=Math.min(img.width-1,Math.round(u)+3);x++)
      values.forEach((a,k)=>a.push(img.rgba[(y*img.width+x)*4+k]));
  return values.map(a=>a.sort((x,y)=>x-y)[a.length>>1]);
}
function selectOptions(element,options,defaultIndex=0){
  const prev=element.value;
  element.replaceChildren(...options.map(([value,label])=>new Option(label,value)));
  if(options.some(([v])=>String(v)===prev))element.value=prev;
  else element.selectedIndex=Math.min(defaultIndex,options.length-1);
}
const setSpanRoom=bindPhoneRoomSpan($,selectOptions);
function menu(){
  const labels=[...new Set([...doc.outline,...doc.frames.flatMap(f=>f.marks.map(m=>m.id))])].map(v=>[v,v]);
  for(const key of ['point','from','to'])selectOptions($(key),labels,key==='to'?1:0);
  selectOptions($('wall'),doc.outline.map((v,i)=>[i,v+' → '+doc.outline[(i+1)%doc.outline.length]]));
  const kind=$('tool').value;
  $('wall-options').hidden=!['door','window'].includes(kind);
  $('mark-options').hidden=!['repeat','top','corner'].includes(kind);
  const guides={tile:'Click the four tile corners clockwise, starting at far left. Drag to adjust.',
    corner:'Mark each floor corner clockwise. For a corner already named, use Existing point.',
    repeat:'Select the same label you marked in another view. Click its position here.',
    top:'Select a floor point in this frame. Mark the top directly above it.',
    item:'Mark two opposite floor corners of an item aligned with the tile axes.',
    door:'Choose a wall. Mark both jambs where they meet the floor.',
    window:'Choose a wall. Mark the floor directly beneath each jamb. Edit the sill in Advanced input.',
    wall:'Click a patch of wall to sample its colour.',floor:'Click a patch of floor to sample its colour.'};
  text('guide',pending?'Mark the second end or switch tools to cancel.':guides[kind]);
  $('undo').disabled=!history.length;$('remove').disabled=!selected;
  $('tile').disabled=!images.get(frame().timeMs)?.rgba;
  const f=frame();
  $('transfer').hidden=!at||!!f.excluded||!!f.tile?.length;
  text('transfer',f.ties?'Return to tile':'Use four shared points');
  $('track').disabled=at>=doc.frames.length-1||!images.get(f.timeMs)?.rgba||(!f.ties&&f.tile?.length!==4)||!!f.excluded;
}
function imageCanvas(img){
  if(!img||img.canvas)return img?.canvas;
  const c=document.createElement('canvas');c.width=img.width;c.height=img.height;
  c.getContext('2d').putImageData(new ImageData(img.rgba,img.width,img.height),0,0);
  img.canvas=c;return c;
}
// Magnify original pixels without letting labels cover the feature being placed.
function magnify(point){
  const lens=$('loupe'),img=imageCanvas(images.get(frame().timeMs));
  lens.hidden=!img||!point;
  if(lens.hidden)return;
  lens.style.left=point.u>doc.width/2?'8px':'auto';
  lens.style.right=point.u>doc.width/2?'auto':'8px';
  const ctx=lens.getContext('2d');
  ctx.fillStyle='#0b151b';ctx.fillRect(0,0,144,144);
  ctx.imageSmoothingEnabled=false;
  ctx.drawImage(img,point.u-14.4,point.v-14.4,28.8,28.8,0,0,144,144);
  ctx.beginPath();
  for(const n of [-1,1]){
    ctx.moveTo(72+n*4,72);ctx.lineTo(72+n*27,72);
    ctx.moveTo(72,72+n*4);ctx.lineTo(72,72+n*27);
  }
  ctx.lineWidth=4;ctx.strokeStyle='#07151c';ctx.stroke();
  ctx.lineWidth=2;ctx.strokeStyle='#85ffe3';ctx.stroke();
}
function draw(){
  const f=frame(),i=cameraIndex();
  magnify(drag?.point??drag?.p);
  $('raster').classList.toggle('portrait',doc.height>doc.width);
  drawPhoneMarks(canvas,imageCanvas(images.get(f.timeMs)),doc,f,overlay?report?.cameras[i]:null,report?.room,selected,pending);
}
function timeline(){
  $('scrub').max=doc.frames.length-1;$('scrub').value=at;
  $('prev').disabled=at===0;$('next').disabled=at===doc.frames.length-1;
  text('stamp',(at+1)+' / '+doc.frames.length+' · '+(frame().timeMs/1000).toFixed(2)+' s');
  text('source',doc.source.kind==='authored'&&images.size?'Authored example':images.size?doc.width+' × '+doc.height+' px':'Marks only');
  text('exclude',frame().excluded?'Include view':'Exclude view');
  $('film').replaceChildren(...doc.frames.map((f,i)=>{
    const b=document.createElement('button');b.textContent=String(i+1).padStart(2,'0');
    b.setAttribute('aria-label','Frame '+(i+1)+(f.excluded?' excluded':active(f)?' marked':' unmarked'));
    b.setAttribute('aria-pressed',String(i===at));b.dataset.used=String(!!active(f));b.onclick=()=>seek(i);return b;
  }));
  const i=cameraIndex();
  $('match').disabled=i<0||!viewer;
  if(viewer&&report){
    if(i<0&&mode==='camera')view('orbit');
    if(i>=0)viewer.frame(i);
  }
  const c=report?.cameras[i];
  text('camera-info',c?'Camera height '+c.cameraToWorld[7].toFixed(2)+' m · fit RMS '+c.rmsePx.toFixed(2)+' px · cutaway view':
    report?'No solved camera at this time.':'Mark the reference and at least three floor corners.');
  menu();draw();
}
function seek(i){
  if(!doc.frames[i])return;
  if(controller){cancel();notify('Operation cancelled after changing frames.');}
  at=i;selected=pending=drag=null;timeline();
}
function invalidate(keepDraft=false){
  cancel();report=input=studio=null;setSpanRoom(null);
  viewer?.update(null);$('empty').hidden=false;text('empty','Solve the room to inspect its geometry.');
  for(const id of ['summary','dimensions','result','warnings','accuracy','cameras','digest'])$(id).replaceChildren();
  for(const id of actions)$(id).disabled=true;
  text('review','Unsolved');if(!keepDraft)$('input').value=JSON.stringify(params(),null,2);
  notify('Marks changed. Solve again to refresh measurements and exports.');
}
const actions=['blender','world','rehearse','glb','studio','csv','download','save','pin','orbit','wire','match'];
function remember(){
  history.push({doc:copy(doc),at});if(history.length>24)history.shift();
}
function edit(fn){
  remember();fn();invalidate();timeline();
}
on('undo',()=>{
  if(!history.length)return;
  ({doc,at}=history.pop());pending=selected=drag=null;controls();invalidate();timeline();
});
for(const id of ['size','depth','focal','ceiling'])$(id).oninput=()=>{
  const n=field(id);
  if(id==='size')doc.reference.widthM=n===undefined?null:n/100;
  else if(id==='depth'){
    if(n===undefined)delete doc.reference.depthM;else doc.reference.depthM=n/100;
  }else{
    const k=id==='focal'?'focalPx':'heightM';
    if(n===undefined)delete doc[k];else doc[k]=n;
  }
  invalidate();timeline();
};
$('scrub').oninput=()=>seek($('scrub').valueAsNumber);
on('prev',()=>seek(at-1));on('next',()=>seek(at+1));
$('tool').onchange=()=>{pending=null;menu();draw();};
on('exclude',()=>edit(()=>{frame().excluded=!frame().excluded;}));

on('transfer',()=>{
  const f=frame();
  if(f.ties){
    edit(()=>{delete f.ties;f.tile=[];$('tool').value='tile';});
    return;
  }
  const previous=new Set(doc.frames.slice(0,at).filter(active).flatMap(v=>v.marks.map(p=>p.id)));
  const ties=f.marks.filter(p=>previous.has(p.id)).slice(0,4).map(p=>p.id);
  if(ties.length!==4)throw Error('Mark four shared floor points in clockwise order using Existing point.');
  edit(()=>{delete f.tile;delete f.tileRgb;f.ties=ties;});
  notify('Using '+ties.join(', ')+' to transfer scale. Review the order and check drift.');
});
function imagePoint(event){
  const rect=canvas.getBoundingClientRect(),s=Math.min(rect.width/doc.width,rect.height/doc.height);
  return {u:(event.clientX-rect.left-rect.width/2)/s+doc.width/2,
    v:(event.clientY-rect.top-rect.height/2)/s+doc.height/2,s};
}
function clamp({u,v}){
  return {u:Math.min(doc.width-1,Math.max(0,u)),v:Math.min(doc.height-1,Math.max(0,v))};
}
function snap(p){
  const img=images.get(frame().timeMs);
  const xy=clamp(p);
  return img?.rgba&&$('snap').checked?clamp(snapPhonePoint(img,xy)):xy;
}
function mark(pixel){
  const f=frame(),kind=$('tool').value,all=doc.frames.flatMap(f=>f.marks.map(m=>m.id));
  if(f.excluded)return notify('Include this view first.',true);
  if(['floor','wall'].includes(kind)){
    const img=images.get(f.timeMs);
    if(!img?.rgba)return notify('Open a video to sample colours.',true);
    const rgb=sampleColour(img,pixel.u,pixel.v);
    return edit(()=>{doc.colors={...doc.colors,[kind]:'#'+hex(rgb)};});
  }
  const p=snap(pixel);
  const set=m=>{f.marks.push(m);selected=m;};
  const nextId=prefix=>{let n=1;while(all.includes(prefix+n)||[...(doc.objects??[]),...(doc.openings??[])].some(r=>r.id===prefix+n))n++;return prefix+n;};
  if(kind==='tile'){
    if(!f.tile||f.tile.length===4)return notify('Drag a tile mark to move it. Remove a corner before replacing it.',true);
    edit(()=>{f.tile.push(p);selected=p;if(f.tile.length===4)$('tool').value=doc.outline.length?'repeat':'corner';});
  }else if(kind==='corner'){
    if(doc.outline.length>=32)return notify('Use at most 32 corners.',true);
    const id=nextId('P');
    edit(()=>{doc.outline.push(id);set({id,...p});});
    $('point').value=id;
  }else if(kind==='repeat'||kind==='top'){
    const id=$('point').value;
    if(!id)return notify('Mark a floor point first.',true);
    const m=f.marks.find(m=>m.id===id);
    if(kind==='top'&&!m)return notify('First locate this point in the current view.',true);
    edit(()=>{
      if(kind==='top'){m.top=p;selected=p;}
      else if(m){Object.assign(m,p);selected=m;}
      else set({id,...p});
    });
  }else{
    if(kind!=='item'&&!$('wall').value)return notify('Mark the perimeter first.',true);
    if(!pending){pending=p;menu();draw();return;}
    const id=nextId(kind),from=id+'a',to=id+'b';
    edit(()=>{
      set({id:from,...pending});set({id:to,...p});pending=null;
      if(kind==='item')(doc.objects??=[]).push({id,from,to,name:'Item '+(doc.objects.length+1)});
      else (doc.openings??=[]).push({id,kind,from,to,wall:Number($('wall').value)});
    });
  }
}
canvas.onpointerdown=e=>{
  if(e.button!==0||drag)return;
  const p=imagePoint(e);
  if(p.u<0||p.v<0||p.u>=doc.width||p.v>=doc.height)return;
  const hit=points(frame()).map(({p:q})=>({q,d:Math.hypot(q.u-p.u,q.v-p.v)*p.s})).sort((a,b)=>a.d-b.d)[0];
  selected=hit?.d<=10?hit.q:null;
  if(selected){
    const parent=frame().marks.find(m=>m===selected||m.top===selected);
    if(parent)$('point').value=parent.id;
  }
  canvas.setPointerCapture(e.pointerId);
  drag={id:e.pointerId,p,point:selected,moved:false};menu();draw();
};
canvas.onpointermove=e=>{
  if(!drag||drag.id!==e.pointerId)return;
  if(!drag.point){drag.p=clamp(imagePoint(e));magnify(drag.p);return;}
  const p=imagePoint(e);
  if(!drag.moved&&Math.hypot(p.u-drag.p.u,p.v-drag.p.v)*p.s<3)return;
  if(!drag.moved){remember();invalidate();drag.moved=true;}
  Object.assign(drag.point,clamp(p));draw();
};
canvas.onpointercancel=()=>{
  const moved=drag?.moved;drag=null;magnify(null);
  if(moved){$('input').value=JSON.stringify(params(),null,2);timeline();}
};
canvas.onpointerup=e=>{
  if(!drag||e.pointerId!==drag.id)return;
  const d=drag;drag=null;magnify(null);
  try{
    if(!d.point)mark(d.p);
    else if(d.moved){
      Object.assign(d.point,snap(imagePoint(e)));invalidate();timeline();
    }
  }catch(error){fail(error);}
};
canvas.onkeydown=e=>{
  const dir={ArrowLeft:[-1,0],ArrowRight:[1,0],ArrowUp:[0,-1],ArrowDown:[0,1]}[e.key];
  if(dir&&selected){
    e.preventDefault();const step=e.shiftKey ? .25 : 1;
    edit(()=>Object.assign(selected,clamp({u:selected.u+step*dir[0],v:selected.v+step*dir[1]})));
  }
};
on('remove',()=>{
  if(!selected)return;
  const f=frame();
  const m=f.marks.find(m=>m.top===selected);
  const label=selected.id;
  if(label&&doc.outline.includes(label)&&doc.openings?.length&&!doc.frames.some(g=>g!==f&&g.marks.some(h=>h.id===label)))
    return notify('Remove attached openings in Advanced input before changing wall numbering.',true);
  edit(()=>{
    if(m)delete m.top;
    else if(f.tile?.includes(selected))f.tile.splice(f.tile.indexOf(selected),1);
    else{
      if(f.ties?.includes(label)){delete f.ties;f.tile=[];}
      f.marks=f.marks.filter(h=>h!==selected);
      if(!doc.frames.some(g=>g.marks.some(h=>h.id===label))){
        doc.outline=doc.outline.filter(id=>id!==label);
        for(const k of ['objects','openings','checks'])if(doc[k])doc[k]=doc[k].filter(o=>o.from!==label&&o.to!==label);
      }
    }
    selected=null;
  });
});
const raster=img=>({width:img.width,height:img.height,rgba:img.rgba});
on('tile',async()=>{
  const signal=start();
  try{
    const result=await job({action:'detect',image:raster(images.get(frame().timeMs))},signal);
    signal.throwIfAborted();
    if(!result.length)throw Error('No isolated tile found. Mark its four corners clockwise.');
    edit(()=>{frame().tile=result;delete frame().ties;selected=pending=null;$('tool').value='corner';});
    notify('Proposed a high-contrast rectangle. Make sure it is the reference and adjust the corners.');
  }finally{if(!signal.aborted)cancel();}
});
on('track',async()=>{
  const signal=start();
  let count=0,reason='';
  try{
    const proposed=[];
    let current=copy(frame());
    for(let i=at+1;i<doc.frames.length;i++){
      const target=doc.frames[i];
      if(active(target)||target.excluded){reason='Stopped before an occupied or excluded view.';break;}
      notify('Tracking into frame '+(i+1)+'…');
      const a=images.get(current.timeMs),b=images.get(target.timeMs);
      const rows=points(current);
      const tracked=await job({action:'track',from:raster(a),to:raster(b),points:rows.map(({p})=>({u:p.u,v:p.v}))},signal);
      signal.throwIfAborted();
      if(!tracked.every(t=>t.ok)){
        reason='Could not verify '+rows[tracked.findIndex(t=>!t.ok)].label+' in frame '+(i+1)+'. Mark that view manually.';break;
      }
      rows.forEach(({p},i)=>Object.assign(p,clamp(tracked[i])));
      current.timeMs=target.timeMs;current.pixelsSha256=target.pixelsSha256;
      proposed.push(copy(current));count++;
    }
    if(count)edit(()=>{doc.frames.splice(at+1,count,...proposed);at+=count;selected=pending=null;});
    notify('Suggested '+count+' more views. '+(count?'Inspect each mark before solving. ':'')+reason,!count);
  }finally{if(!signal.aborted)cancel();}
});
function columns(id,rows){
  $(id).replaceChildren(...rows.map(row=>{
    const tr=document.createElement('tr');
    row.forEach(v=>{const td=document.createElement('td');td.textContent=v;td.dataset.basis=String(v);tr.append(td);});
    return tr;
  }));
}
function table(){
  const changes=new Map((pinned?comparePhoneRooms(pinned,report):[]).map(c=>[c.id,c]));
  const rows=report.dimensions.map(d=>{
    const change=changes.get(d.id);
    return [d.id,d.valueM.toFixed(3),d.basis,d.frames.length||'—',
      d.spreadM==null?'—':(d.spreadM*1000).toFixed(1)+' mm',!change?'—':change.state==='added'?'New':(change.deltaM*1000).toFixed(1)+' mm'];
  });
  for(const c of changes.values())if(c.state==='removed')rows.push([c.id,'—','—','—','—','Removed']);
  columns('dimensions',rows);$('unpin').hidden=!pinned;
}
function results(){
  const stats=[['Floor area',report.areaM2.toFixed(2)+' m²'],['Ceiling',report.room.heightM.toFixed(2)+' m'],['Solved views',report.cameras.length+' / '+doc.frames.length]];
  $('summary').replaceChildren(...stats.map(([k,v])=>{
    const group=document.createElement('div'),dt=document.createElement('dt'),dd=document.createElement('dd');
    dt.textContent=k;dd.textContent=v;group.append(dt,dd);return group;
  }));
  text('review','Review required');
  const checks=report.checks,failed=checks.some(c=>!c.withinTolerance);
  text('accuracy',failed?'Check failed':checks.length?'Within entered tolerance':'Scale unchecked');
  $('accuracy').classList.toggle('bad',failed);
  $('result').replaceChildren(...checks.map(c=>{
    const row=document.createElement('li');row.className=c.withinTolerance?'good':'bad';
    row.textContent=c.from+' → '+c.to+' · estimate '+c.estimatedM.toFixed(3)+' m · supplied '+c.distanceM+' m · difference '+(c.errorM*1000).toFixed(1)+' mm';
    return row;
  }));
  text('warnings',report.warnings.join(' '));
  text('digest','Report SHA-256 · '+report.reportSha256+' · Integrity checks bind the marks. They cannot prove the source or physical dimensions.');
  columns('cameras',report.cameras.map(c=>[c.timeMs+' ms',c.cameraToWorld[7].toFixed(3)+' m',c.focalPx.toFixed(1)+' px',
    c.rmsePx.toFixed(2)+' px',c.maxMarkErrorPx.toFixed(2)+' px',c.exposureBasis==='assumed'?'—':c.exposureStops.toFixed(2)+' EV']));
  table();for(const id of actions)$(id).disabled=false;
  $('glb').disabled=$('orbit').disabled=$('wire').disabled=!viewer;
  $('empty').hidden=!!viewer;
  if(viewer)viewer.update(report,studio,Math.max(0,cameraIndex()));
  else text('empty','3D preview needs WebGL 2. Measurements, Studio and Blender remain available.');
  timeline();
}

async function solve(next=null,expected=null,editor=undefined){
  const signal=start(),request=next??params();
  try{
    if(!next&&pending)throw Error('Finish both ends of the feature first.');
    notify('Fitting cameras and checking dimensions…');
    const result=await job({action:'solve',input:request},signal);
    signal.throwIfAborted();
    if(expected&&hash(result.report)!==hash(expected))throw Error('The report does not match its input. The previous project is unchanged.');
    if(next){
      const restored=restorePhoneRoomInput(next,editor);
      const same=next.source.kind==='video'&&next.source.sha256===doc?.source.sha256&&
        next.width===doc.width&&next.height===doc.height&&restored.frames.every(f=>images.get(f.timeMs)?.digest===f.pixelsSha256);
      if(!same)images.clear();
      if(next.source.kind==='authored'&&next.width===source.width&&next.height===source.height&&
        restored.frames.every(f=>source.frames.some(s=>s.timeMs===f.timeMs))&&next.name===source.name){
        for(const c of exampleReport.cameras)images.set(c.timeMs,{canvas:trainingFrame(source,c)});
      }
      doc=restored;at=0;history.length=0;selected=pending=drag=pinned=null;controls();
    }
    input=request;({report,studio}=result);setSpanRoom(report);
    $('input').value=JSON.stringify(request,null,2);
    results();
    notify((expected?'Verified by reconstructing the saved marks. ':'')+
      (input.source.kind==='authored'?'Authored example. ':'')+studio.objects.length+' editable parts · '+report.cameras.length+' camera views. '+
      (report.checks.some(c=>!c.withinTolerance)?'Check the scale discrepancy below.':'Review the dimensions before using the model.'));
  }finally{if(!signal.aborted)cancel();}
}
on('solve',()=>solve());
on('example',()=>solve(copy(source)));
$('input').oninput=()=>{
  invalidate(true);draw();
  notify('JSON draft. Use Apply JSON to solve the edits, or Solve room to discard them.');
};
on('apply',()=>solve(JSON.parse($('input').value)));
on('check',()=>{
  const from=$('from').value,to=$('to').value,distanceM=field('known'),toleranceM=field('tolerance')/100;
  if(!from||from===to||!(distanceM>=.01&&distanceM<=120)||!(toleranceM>=.0001&&toleranceM<=2))throw Error('Choose two distinct points and enter a positive check length and tolerance.');
  edit(()=>{(doc.checks??=[]).push({from,to,distanceM,toleranceM});});return solve();
});
on('clear-checks',()=>{edit(()=>{doc.checks=[];});return solve();});
on('pin',()=>{pinned=report;table();notify('Comparison saved in this tab. Change an input and solve again.');});
on('unpin',()=>{pinned=null;$('unpin').hidden=true;if(report)table();});
function view(next=mode,lines=wire){
  mode=next;wire=lines;viewer?.view(mode,wire);
  for(const [key,active] of [['orbit',mode==='orbit'],['match',mode==='camera'],['wire',wire],['overlay',overlay]])
    $(key).setAttribute('aria-pressed',String(active));
}
on('orbit',()=>view('orbit'));on('match',()=>view('camera'));
on('wire',()=>view(mode,!wire));on('overlay',()=>{overlay=!overlay;$('overlay').setAttribute('aria-pressed',String(overlay));draw();});
on('save',()=>{
  const frames=doc.frames.filter(f=>!active(f)).map(f=>{
    const inactive=copy(f);if(!inactive.excluded)delete inactive.excluded;
    return inactive;
  });
  save('Phone-Room.json',phoneRoomProject(input,report,frames));
});
on('download',()=>save('Phone-Marks.json',input));
on('world',()=>save('Room-World.json',report.world));
on('studio',()=>save('Room-Studio.json',studio));
on('blender',()=>save('Room.py',exportPhoneRoomBlender(report),'text/x-python'));
on('glb',async()=>{const r=report;const glb=await viewer.glb();if(r===report)save('Room.glb',glb,'model/gltf-binary');});
on('csv',()=>save('Room-Dimensions.csv',['id,value_m,basis,view_count,spread_m,scale_component_m',
  ...report.dimensions.map(d=>[d.id,d.valueM,d.basis,d.frames.length,d.spreadM,d.scaleComponentM].join(','))].join('\n')+'\n','text/csv'));
on('rehearse',()=>{
  sessionStorage.setItem('brainsnn.phone-room.pending',JSON.stringify({input,report}));
  location.assign('./site-rehearsal.html#phone-room');
});
async function videoDigest(file,signal){
  const bytes=sha256.create();
  for(let i=0;i<file.size;i+=1024*1024){
    signal.throwIfAborted();
    bytes.update(new Uint8Array(await file.slice(i,i+1024*1024).arrayBuffer()));
  }
  return hex(bytes.digest());
}
function load(id,callback){
  $(id).onchange=async e=>{
    const f=e.target.files[0];e.target.value='';if(!f)return;
    const signal=start();
    try{await callback(f,signal);}
    catch(error){if(!signal.aborted)fail(error);}
    finally{if(!signal.aborted)cancel();}
  };
}
load('file',async(file,signal)=>{
  if(file.size>6*1024*1024)throw Error('Open a compact project up to 6 MiB.');
  const bundle=JSON.parse(await file.text());signal.throwIfAborted();
  const submitted=bundle?.input??bundle;
  if(submitted?.schema!==PHONE_ROOM_INPUT||(bundle?.input&&!bundle.report))throw Error('Choose a phone room input or saved project.');
  try{await solve(submitted,bundle.report,bundle.editor);}
  catch(error){fail(error);}
});
load('video',async(file,signal)=>{
  notify('Sampling eight frames locally. Your video stays on this device.');
  const clip=await samplePhoneVideo(file,{count:8,signal});
  const digest=await videoDigest(file,signal);
  const reattach=doc.source.kind==='video'&&doc.source.sha256===digest;
  const frames=[],cache=new Map();
  for(const {rgba,timeMs} of clip.frames){
    const pixelHash=hex(sha256(new Uint8Array(rgba.buffer,rgba.byteOffset,rgba.byteLength)));
    cache.set(timeMs,{timeMs,rgba,digest:pixelHash,width:clip.width,height:clip.height});
    const previous=reattach&&doc.frames.find(f=>f.timeMs===timeMs);
    frames.push(previous||{timeMs,pixelsSha256:pixelHash,tile:[],marks:[]});
  }
  signal.throwIfAborted();
  if(reattach&&(!doc.frames.every(f=>cache.get(f.timeMs)?.digest===f.pixelsSha256)||doc.width!==clip.width||doc.height!==clip.height))
    throw Error('This decoder produced different pixels. The saved marks and report remain unchanged.');
  if(reattach)doc.frames=frames;
  else{
    doc={schema:PHONE_ROOM_INPUT,source:{kind:'video',sha256:digest},name:'Phone walkthrough',width:clip.width,height:clip.height,
      reference:{widthM:null},frames,outline:[],objects:[],openings:[],checks:[]};
    pinned=null;$('known').value='';
  }
  images.clear();for(const [t,img] of cache)images.set(t,img);
  history.length=0;at=0;selected=pending=drag=null;
  $('tool').value='tile';controls();invalidate();timeline();
  if(reattach){try{await solve();}catch(error){fail(error);}}
  else notify('Enter the reference width, then mark its four corners. Focal length is in '+clip.width+' × '+clip.height+' px.');
});

await solve(copy(source));
new ResizeObserver(()=>draw()).observe(canvas);
try{
  const {roomViewer}=await import('./vendor/phone-room-3d.js');
  viewer=roomViewer($('viewer'));if(report)results();
}catch{ text('empty','WebGL preview unavailable. You can still measure and export the room.'); }
