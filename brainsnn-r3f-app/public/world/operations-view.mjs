/** Event-driven 3D replay; camera and playback never advance the simulator. */
import {createSoftwareTwinView} from './operational-twin-view.mjs';
const colors={context:'#485562',floor:'#10252e',slot:'#335363',rack:'#426477',rail:'#71838d',lift:'#dcae68',shuttle:'#75d7c1',robot:'#75d7c1',station:'#ac97cf',buffer:'#487c87',pallet:'#dfb17c'};
const at=(segments,time)=>{let lo=0,hi=segments.length-1,index=-1;while(lo<=hi){const mid=(lo+hi)>>1;if(segments[mid].startSeconds<=time){index=mid;lo=mid+1;}else hi=mid-1;}return index<0?null:segments[index];};
const position=(s,time)=>{const f=s.endSeconds>s.startSeconds?Math.max(0,Math.min(1,(time-s.startSeconds)/(s.endSeconds-s.startSeconds))):1;return s.from.map((n,i)=>n+(s.to[i]-n)*f);};
const translate=(p,base=[0,0,0],visible=true)=>[visible?1:0,0,0,0,0,visible?1:0,0,0,0,0,visible?1:0,0,p[0]-base[0],p[1]-base[1],p[2]-base[2],1];
let rendererLoad;
async function gpu(){if(!window.BrainSNNTwinRenderer){rendererLoad??=import('./twin-renderer.js').catch(error=>{rendererLoad=null;throw error;});await rendererLoad;}return window.BrainSNNTwinRenderer;}

/** Pure replay inspection used by the view and details panel. */
export function replayState(run,time){
 const states=new Map(),queues=new Map(),inventory=new Map((run?.inventory?.initialSlots??[]).map(p=>[p.palletId,{...p,position:[...p.position]}]));
 for(const r of run?.resources??[])states.set(r.id,{busy:new Set(),closed:false,blocked:new Set(),queue:0});
 for(const e of run?.events??[]){if(e.time>time)break;const s=states.get(e.resourceId);
  if(e.type==='queue-enter')queues.set(e.resourceId,(queues.get(e.resourceId)??0)+1);
  if(e.type==='queue-leave')queues.set(e.resourceId,Math.max(0,(queues.get(e.resourceId)??0)-1));
  if(e.type==='acquire'&&s)s.busy.add(e.jobId);
  if(e.type==='release'&&s){s.busy.delete(e.jobId);s.blocked.delete(e.jobId);}
  if(e.type==='closed'&&s)s.closed=true;if(e.type==='opened'&&s)s.closed=e.available===false;
  if(e.type==='blocked')for(const id of e.heldResourceIds??[e.resourceId])states.get(id)?.blocked.add(e.jobId);
  if(e.type==='unblocked')for(const id of e.heldResourceIds??[e.resourceId])states.get(id)?.blocked.delete(e.jobId);
  if(e.type==='inventory-pickup')inventory.delete(e.palletId);
  if(e.type==='inventory-store'&&e.position)inventory.set(e.palletId,{slotId:e.slotId,palletId:e.palletId,position:[...e.position]});
 }
 for(const [id,n] of queues)if(states.has(id))states.get(id).queue=n;
 for(const [pool,kind] of [['shuttle-pool','shuttle'],['lift-pool','lift'],['transfer-car','transfer']]){const group=states.get(pool),members=(run?.resources??[]).filter(r=>r.kind===kind).map(r=>states.get(r.id)).filter(Boolean);if(group&&members.length){group.busy=new Set(members.flatMap(s=>[...s.busy]));group.blocked=new Set(members.flatMap(s=>[...s.blocked]));group.closed=members.every(s=>s.closed);}}
 const arrived=(run?.jobs??[]).filter(j=>j.arrivalSeconds<=time),completed=arrived.filter(j=>j.completedSeconds!==null&&j.completedSeconds!==undefined&&j.completedSeconds<=time).length;
 return {time,arrived:arrived.length,completed,unfinished:arrived.length-completed,resources:states,queues,inventory};
}

/** Adapt compiled metre-space envelopes to both existing renderer contracts. */
export function displayParts(compiled,palletIds=[]){
 const toWorld=p=>p.map((v,i)=>v+(compiled?.space?.origin?.[i]??0));
 const parts=(compiled?.geometry??[]).map(g=>({componentId:g.id,centre:toWorld(g.position),size:g.size,yaw:0,color:colors[g.kind]??'#526e80',floor:g.kind==='floor'}));
 if(compiled?.space){const w=compiled.space.world;parts.push({componentId:'context-floor',centre:[w.width/2,-.22,w.depth/2],size:[w.width,.1,w.depth],yaw:0,floor:true});for(const o of w.objects)parts.push({componentId:'context:'+o.id,centre:[o.x+o.w/2,o.h/2,o.z+o.d/2],size:[o.w,o.h,o.d],yaw:0,color:colors.context});}
 for(const id of palletIds)parts.push({componentId:'cargo:'+id,centre:toWorld([0,.3,0]),size:[.7,.45,.85],yaw:0,color:colors.pallet});
 if(!parts.length)parts.push({componentId:'empty-floor',centre:[0,-.1,0],size:[10,.2,10],yaw:0,floor:true});
 return parts;
}

export function createOperationsView(container,{labels=null,onSelect=()=>{},onRenderer=()=>{},onFrame=()=>{}}={}){
 let renderer=null,kind='loading',epoch=0,disposed=false,compiled=null,run=null,time=0,selected=null,parts=[],resourceSegments=new Map(),jobSegments=new Map(),pallets=new Map(),geometryByResource=new Map(),arrivalPositions=new Map(),lastState=null;
 const renderEpoch=()=>++epoch;
 const toWorld=p=>p.map((v,i)=>v+(compiled?.space?.origin?.[i]??0));
 function index(){resourceSegments=new Map();jobSegments=new Map();pallets=new Map();geometryByResource=new Map();arrivalPositions=new Map((run?.events??[]).filter(e=>e.type==='arrival'&&e.position).map(e=>[e.jobId,e.position]));
  for(const g of compiled?.geometry??[])if(g.resourceId&&!geometryByResource.has(g.resourceId))geometryByResource.set(g.resourceId,g);
  for(const s of run?.segments??[]){if(!resourceSegments.has(s.resourceId))resourceSegments.set(s.resourceId,[]);resourceSegments.get(s.resourceId).push(s);if(s.loaded){if(!jobSegments.has(s.jobId))jobSegments.set(s.jobId,[]);jobSegments.get(s.jobId).push(s);}}
  for(const list of [...resourceSegments.values(),...jobSegments.values()])list.sort((a,b)=>a.startSeconds-b.startSeconds||a.endSeconds-b.endSeconds);
  for(const p of run?.inventory?.initialSlots??[])pallets.set(p.palletId,p);
  for(const j of run?.jobs??[])if(j.palletId&&!pallets.has(j.palletId))pallets.set(j.palletId,{palletId:j.palletId,position:[0,0,0]});
 }
 function makeParts(){parts=displayParts(compiled,[...pallets.keys()]);}

 async function setScene(value,nextRun=null){const ticket=renderEpoch(),camera=renderer?.getView();compiled=value;run=nextRun;time=0;index();makeParts();renderer?.dispose();renderer=null;container.replaceChildren();labels?.replaceChildren();
  let module;try{module=await gpu();}catch{/* Existing software projection keeps the same 3D coordinates. */}
  if(disposed||ticket!==epoch)return;
  const options={parts,onView:()=>{if(lastState)badges(lastState);},onSelect:id=>{const g=compiled.geometry.find(x=>x.id===id);if(g?.resourceId)onSelect(g.resourceId);else if((run?.resources??[]).some(r=>r.id===id))onSelect(id);}};
  try{if(!module)throw Error('WebGL unavailable');renderer=module.create(container,options);kind='webgl';}catch{renderer?.dispose();container.replaceChildren();renderer=createSoftwareTwinView(container,options);kind='software';}
  if(camera)renderer.setView(camera);container.dataset.renderer=kind;container.dataset.geometryCount=String(compiled.geometry.length);onRenderer(kind);seek(0);if(selected)select(selected);
 }
 function resourceGeometry(id){const found=geometryByResource.get(id);if(found)return found;const kind=id==='lift-pool'?'lift':id==='shuttle-pool'?'shuttle':id==='transfer-car'?'transfer':null;if(!kind)return null;const members=(compiled?.geometry??[]).filter(g=>g.kind===kind);if(!members.length)return null;return {id:null,label:id==='lift-pool'?'Lift fleet':id==='transfer-car'?'Lane transfer fleet':'Vehicle fleet',position:[0,1,2].map(i=>members.reduce((n,g)=>n+g.position[i],0)/members.length)};}
 function badges(state){if(!labels||!renderer)return;const nodes=[];
  for(const [id,s] of state.resources){if(!s.queue&&!s.closed&&!s.blocked.size)continue;const g=resourceGeometry(id);if(!g)continue;const path=resourceSegments.get(id),motion=path&&at(path,time);const point=renderer.projectPoint(toWorld(motion?position(motion,time):g.position));if(!point)continue;const el=document.createElement('span');el.className='ops-queue-tag'+(s.closed?' is-closed':'');el.style.left=`${point.x*100}%`;el.style.top=`${point.y*100}%`;el.textContent=s.closed?`${g.label??id} · unavailable`:`${g.label??id} · ${s.queue} waiting${s.blocked.size?' · blocked':''}`;nodes.push(el);if(nodes.length>=24)break;}
  labels.replaceChildren(...nodes);
 }
 function seek(value){time=Math.max(0,Math.min(run?.horizonSeconds??Infinity,Number(value)||0));if(!renderer)return;const matrices={};
  for(const g of compiled.geometry){const segments=resourceSegments.get(g.resourceId??g.id),s=segments&&at(segments,time);if(s&&['shuttle','robot','lift','transfer-car','transfer','vehicle'].includes(g.kind))matrices[g.id]=translate(position(s,time),g.position);}
  lastState=replayState(run,time);
  const cargo=new Map([...lastState.inventory].map(([id,p])=>[id,p.position]));
  for(const j of run?.jobs??[]){if(j.arrivalSeconds>time||!j.palletId)continue;const segments=jobSegments.get(j.id)??[],s=at(segments,time);const finished=j.completedSeconds!==null&&j.completedSeconds!==undefined&&j.completedSeconds<=time;
   if(s&&!finished)cargo.set(j.palletId,position(s,time));
   else if(!s&&!finished&&['store','deliver'].includes(j.type)){const from=arrivalPositions.get(j.id)??segments[0]?.from;if(from)cargo.set(j.palletId,from);}
   if(finished&&['retrieve','deliver'].includes(j.type))cargo.delete(j.palletId);
  }
  for(const id of pallets.keys()){const p=cargo.get(id);matrices['cargo:'+id]=translate(p?[p[0],p[1]+.3,p[2]]:[0,-.3,0],[0,.3,0],Boolean(p));}
  renderer.pose(matrices);badges(lastState);container.dataset.time=String(time);container.dataset.completed=String(lastState.completed);onFrame(lastState);
 }
 function select(id){selected=id;const geometry=compiled?.geometry.find(g=>g.resourceId===id||g.id===id);renderer?.select(geometry?.id??id);}
 return {setScene,seek,select,reset(){renderer?.reset();if(lastState)badges(lastState);},zoom(factor){if(!renderer)return;const v=renderer.getView();renderer.setView({...v,zoom:Math.max(.25,Math.min(12,v.zoom*factor))});if(lastState)badges(lastState);},getState(){return {renderer:kind,time,selected,geometryCount:compiled?.geometry.length??0};},dispose(){disposed=true;epoch++;renderer?.dispose();labels?.replaceChildren();}};
}
