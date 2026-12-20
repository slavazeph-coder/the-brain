/** Rectified floor estimates from corresponding image points. A low
 * reprojection residual does not establish physical accuracy. */
import { spatialEngineCanonical as canonical, spatialEngineHash as hash } from './spatial-engine.mjs';
import { normalizeWorld } from './core.mjs';
import { solvePhonePose, projectPhonePoint, phoneFloorPoint, phoneHeight } from './phone-room-pose.mjs';

export const PHONE_ROOM_INPUT='brainsnn.phone-room.v1', PHONE_ROOM_REPORT='brainsnn.phone-room.report.v1';
const check=(ok,msg)=>{if(!ok)throw Error(msg);};
const num=(n,lo,hi,name)=>{check(Number.isFinite(n)&&n>=lo&&n<=hi,'Check '+name+' ('+lo+' to '+hi+').');return n;};
const list=(a,lo,hi,name)=>{check(Array.isArray(a)&&a.length>=lo&&a.length<=hi,'Use '+lo+'–'+hi+' '+name+'.');return a;};
const round=n=>Math.round(n*1e6)/1e6;
const distance=(a,b)=>Math.hypot(a.x-b.x,a.z-b.z);
function median(values){
  const s=[...values].sort((a,b)=>a-b);
  return (s[s.length>>1]+s[(s.length-1)>>1])/2;
}
const keys=(o,allowed,label)=>check(o&&typeof o==='object'&&!Array.isArray(o)&&Object.keys(o).every(k=>allowed.split(' ').includes(k)),'Unexpected '+label+' fields.');
const sha=s=>typeof s==='string'&&/^[a-f0-9]{64}$/.test(s);
const id=s=>typeof s==='string'&&/^[A-Za-z][A-Za-z0-9_-]{0,39}$/.test(s);
const title=s=>typeof s==='string'&&s.trim().length&&s.length<=80&&!/[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/u.test(s);
const color=s=>typeof s==='string'&&/^#[0-9a-fA-F]{6}$/.test(s);
function validate(value,editing=false){
  const raw=canonical(value);
  check(new TextEncoder().encode(raw).length<=1048576,'Use an input up to 1 MiB.');
  const r=JSON.parse(raw);
  keys(r,'schema name width height focalPx reference frames source outline objects openings checks heightM thicknessM colors','room');
  check(r.schema===PHONE_ROOM_INPUT&&title(r.name),'Use a named phone room v1 input.');
  keys(r.source,'kind sha256','source');
  check(['authored','video','marks'].includes(r.source.kind)&&(r.source.sha256===undefined||sha(r.source.sha256))&&
    (r.source.kind!=='video'||sha(r.source.sha256)),'Provide the original video digest.');
  keys(r.reference,'widthM depthM toleranceM','reference');
  const {widthM,depthM=widthM,toleranceM=0}=r.reference;
  num(widthM,.04,20,'reference width');num(depthM,.04,20,'reference depth');
  num(toleranceM,0,Math.min(widthM,depthM)/4,'reference tolerance');
  for(const dim of [r.width,r.height])check(Number.isInteger(dim)&&dim>=32&&dim<=16384,'Check frame dimensions.');
  const corners=list(r.outline,3,32,'floor vertices');
  check(corners.every(id)&&new Set(corners).size===corners.length,'Use unique floor corner labels.');
  let previous=-1;
  for(const f of list(r.frames,1,64,'marked views')){
    keys(f,'timeMs tile marks ties pixelsSha256 tileRgb'+(editing?' excluded':''),'frame');
    if(f.excluded!==undefined)check(f.excluded===true,'Invalid exclusion flag.');
    check(Number.isSafeInteger(f.timeMs)&&f.timeMs>previous&&f.timeMs<=86400000,'Frame times must increase from zero or later.');
    previous=f.timeMs;
    check((f.pixelsSha256===undefined||sha(f.pixelsSha256))&&(r.source.kind!=='video'||sha(f.pixelsSha256)),'Missing decoded frame digest.');
    if(f.tileRgb!==undefined)for(const b of list(f.tileRgb,3,3,'colour channels'))num(b,0,255,'tile colour');
    function point(p){num(p.u,0,r.width-1,'horizontal pixel');num(p.v,0,r.height-1,'vertical pixel');}
    if(f.ties!==undefined)check(!f.tile&&list(f.ties,4,4,'tie labels').every(id)&&new Set(f.ties).size===4,'Transfer from four distinct floor labels.');
    else for(const p of list(f.tile,editing&&(f.excluded||!f.marks?.length)?0:4,4,'tile corners')){keys(p,'u v','corner');point(p);}
    const labels=new Set();
    for(const p of list(f.marks,0,96,'landmarks per view')){
      keys(p,'u v id top','landmark');
      check(id(p.id)&&!labels.has(p.id),'Use each landmark label once per frame.');
      point(p);labels.add(p.id);
      if(p.top!==undefined){keys(p.top,'u v','top');point(p.top);}
    }
  }
  list(r.objects??[],0,32,'items');list(r.openings??[],0,24,'openings');list(r.checks??[],0,32,'checks');
  if(r.colors!==undefined){keys(r.colors,'wall floor','colour');check(Object.values(r.colors).every(color),'Use six-digit hex colours.');}
  return r;
}
// Inactive frames are editor data. Bind them to the active observations
// separately so they cannot alter camera fits or a verified report.
export function restorePhoneRoomInput(input,editor){
  const active=validate(input);
  if(editor===undefined)return active;
  keys(editor,'frames sha256','editor');
  const extra=list(editor.frames,1,63,'inactive views');
  check(hash({sourceSha256:hash(active),frames:extra})===editor.sha256,'Saved editor frames differ from this project.');
  for(const f of extra)check(f?.excluded===true||(!f?.marks?.length&&!f?.tile?.length&&!f?.ties),
    'A marked editor view must be excluded from the solve.');
  const frames=[...active.frames,...extra].sort((a,b)=>a?.timeMs-b?.timeMs);
  return validate({...active,frames},true);
}
export function phoneRoomProject(input,report,frames=[]){
  if(!frames.length)return {input,report};
  const editor={frames,sha256:hash({sourceSha256:hash(input),frames})};
  restorePhoneRoomInput(input,editor);
  return {input,report,editor};
}
function combine(a){
  const x=median(a.map(p=>p.x)),z=median(a.map(p=>p.z));
  const h=a.filter(p=>p.heightM!=null).map(p=>p.heightM);
  return {x:round(x),z:round(z),count:a.length,...(h.length?{heightM:round(median(h))}:{}),
    spreadM:round(Math.max(...a.map(p=>Math.hypot(p.x-x,p.z-z))))};
}
function controls(r,f,previous){
  if(f.ties)return f.ties.map(label=>{
    const m=f.marks.find(p=>p.id===label);
    check(m&&previous.has(label),'Each transferred view needs four previously located, visible floor marks.');
    const {x,z}=combine(previous.get(label));return {x,z,u:m.u,v:m.v};
  });
  const {widthM:w,depthM:d=w}=r.reference;
  return [[0,0],[w,0],[w,d],[0,d]].map(([x,z],i)=>({x,z,...f.tile[i]}));
}
function luminance(rgb){
  const lin=rgb.map(b=>b<=10.31475?b/3294.6:((b/255+.055)/1.055)**2.4);
  return .2126*lin[0]+.7152*lin[1]+.0722*lin[2];
}

// Infer one lens from direct tile views with sufficient perspective. Transferred
// scale depends on the lens itself. Fit and validate *every* frame again with
// the common lens, including views that could not determine it independently.
function sharedFocal(r,warnings){
  if(r.focalPx!=null||r.frames.length===1)return r.focalPx;
  const estimates=[],tiles=r.frames.filter(f=>!f.ties);
  let failure;
  for(const f of tiles){
    try{
      const pose=solvePhonePose({width:r.width,height:r.height,points:controls(r,f)});
      estimates.push(pose.focalPx);
    }catch(e){failure??=Error('Frame '+f.timeMs+' ms · '+e.message);}
  }
  if(!estimates.length&&failure)throw failure;
  if(failure)warnings.push('Only '+estimates.length+' of '+tiles.length+' tile views could estimate the shared focal length.');
  return estimates.length?median(estimates):null;
}

function views(r,warnings){
  const seen=new Map(),cameras=[],anchors=[];
  const first=r.frames.find(f=>!f.ties&&f.tileRgb&&luminance(f.tileRgb)>.002);
  const focal=sharedFocal(r,warnings),estimated=r.focalPx==null;
  function solve(f,points,focalPx,output){
    try{
      const p=solvePhonePose({width:r.width,height:r.height,focalPx,points});
      check(p.maxErrorPx<=Math.max(5,Math.hypot(r.width,r.height)*.012),'Poor reference fit. Check corner order and focal length.');
      for(const mark of f.marks){
        const foot=phoneFloorPoint(p,mark);
        check(Math.max(Math.abs(foot.x),Math.abs(foot.z))<=120,'Floor point too far from the tile. Check the horizon.');
        const height=mark.top?phoneHeight(p,foot,mark.top):null;
        if(height)check(height.errorPx<=Math.max(6,r.height*.02)&&height.heightM>.01&&height.heightM<=20,
          'Place the top directly above '+mark.id+'.');
        if(!output.has(mark.id))output.set(mark.id,[]);
        output.get(mark.id).push({...foot,...height,timeMs:f.timeMs});
      }
      return p;
    }catch(e){throw Error('Frame '+f.timeMs+' ms · '+e.message);}
  }
  for(const f of r.frames){
    const points=controls(r,f,seen);
    anchors.push(points);cameras.push(solve(f,points,focal,seen));
  }
  check(seen.size<=160,'Use up to 160 different landmarks.');
  // Preserve disagreement before refinement. Never let a bad match move a camera.
  const before=new Map([...seen].map(([k,s])=>[k,combine(s)]));
  if([...before.values()].some(p=>p.spreadM>.08))warnings.push('A floor label moved over 8 cm between views. Inspect its marks.');
  if(estimated)warnings.push('Focal length inferred from perspective. Compare against camera calibration.');
  // A near-camera mismatch can be small in metres but large in pixels. Test
  // it once against the original poses so a refit cannot hide the mismatch.
  const sharedMarks=r.frames.map((f,i)=>f.marks.filter(m=>{
    const initial=before.get(m.id);
    if(f.ties?.includes(m.id)||initial.count<2||initial.spreadM>.08)return false;
    const p=projectPhonePoint(cameras[i],initial);
    return Math.hypot(p.u-m.u,p.v-m.v)<=4;
  }));
  // Alternate shared floor positions and camera fits at a fixed focal length.
  // Freeze transferred controls so a later view cannot redefine scale.
  let samples=seen;
  if(cameras.length>1)for(let pass=0;pass<3;pass++){
    const next=new Map();
    r.frames.forEach((f,i)=>{
      const points=[...anchors[i]];
      for(const m of sharedMarks[i]){
        const {x,z}=combine(samples.get(m.id));
        if(points.some(p=>Math.hypot(p.x-x,p.z-z)<=1e-5||Math.hypot(p.u-m.u,p.v-m.v)<=.25))continue;
        points.push({x,z,u:m.u,v:m.v});
      }
      cameras[i]=solve(f,points,focal,next);
    });
    samples=next;
  }
  const landmarks=[...samples].map(([label,a])=>({id:label,...combine(a),initialSpreadM:before.get(label).spreadM,
    observations:a.map(p=>({timeMs:p.timeMs,x:round(p.x),z:round(p.z),...(p.heightM==null?{}:{heightM:round(p.heightM),verticalErrorPx:round(p.errorPx)})}))}));
  const lookup=new Map(landmarks.map(l=>[l.id,l]));
  const results=cameras.map((p,i)=>{
    const f=r.frames[i],lum=f.tileRgb?luminance(f.tileRgb):0;
    const exposure=first&&!f.ties&&lum>.002?Math.log2(lum/luminance(first.tileRgb)):null;
    let maxMarkErrorPx=0;
    for(const m of f.marks){
      const pixel=projectPhonePoint(p,lookup.get(m.id));
      maxMarkErrorPx=Math.max(maxMarkErrorPx,Math.hypot(pixel.u-m.u,pixel.v-m.v));
    }
    if(maxMarkErrorPx>4)warnings.push('Frame '+f.timeMs+' ms has a floor disagreement over 4 px.');
    if(p.ambiguityDeg>3)warnings.push('Frame '+f.timeMs+' ms has an ambiguous floor pose.');
    if(f.ties)warnings.push('Frame '+f.timeMs+' ms uses transferred scale. Check drift independently.');
    return {timeMs:f.timeMs,width:r.width,height:r.height,focalPx:round(p.focalPx),cameraToWorld:p.cameraToWorld.map(n=>Math.round(n*1e10)/1e10),
      focalSource:estimated?'estimated':'supplied',control:f.ties?'transferred':'tile',rmsePx:round(p.rmsePx),maxErrorPx:round(p.maxErrorPx),
      maxMarkErrorPx:round(maxMarkErrorPx),exposureStops:exposure==null?0:round(Math.max(-4,Math.min(4,exposure))),
      exposureBasis:exposure==null?'assumed':'tile-luminance'};
  });
  return {cameras:results,landmarks,lookup};
}
function inFloor(p,outline){
  let inside=false;
  for(let i=0;i<outline.length;i++){
    const a=outline[i],b=outline[(i+1)%outline.length];
    if(Math.abs(distance(a,p)+distance(b,p)-distance(a,b))<1e-8)return true;
    if((a.z>p.z)!==(b.z>p.z)&&p.x<(b.x-a.x)*(p.z-a.z)/(b.z-a.z)+a.x)inside=!inside;
  }
  return inside;
}
function shape(r,lookup,warnings){
  const dimensions=[],ids=new Set(['wall','room','reference']);
  const get=k=>{check(lookup.has(k),'Mark floor point '+k+' in at least one frame.');return lookup.get(k);};
  const {widthM,depthM=widthM,toleranceM}=r.reference;
  const relative=toleranceM===undefined?null:toleranceM/Math.min(widthM,depthM);
  function add(id,valueM,basis,labels=[],series=[],vertical=false){
    const scaleComponentM=basis==='estimated'&&relative!=null?round(relative*valueM):null;
    const spreadM=series.length>1?round(Math.max(...series.map(v=>Math.abs(v-valueM)))):null;
    const frames=[...new Set(labels.flatMap(k=>get(k).observations.filter(o=>!vertical||o.heightM!=null).map(o=>o.timeMs)))].sort((a,b)=>a-b);
    dimensions.push({id,valueM:round(valueM),basis,labels,frames,spreadM,scaleComponentM});
    return round(valueM);
  }
  function length(key,a,b,fn=distance){
    const one=get(a),two=get(b),series=[];
    for(const p of one.observations){
      const q=two.observations.find(o=>o.timeMs===p.timeMs);
      if(q)series.push(fn(p,q));
    }
    return add(key,fn(one,two),'estimated',[a,b],series);
  }
  function height(key,labels,entered,defaultM,sill=0){
    const relevant=labels.filter(k=>get(k).heightM!=null);
    const series=relevant.flatMap(k=>get(k).observations.filter(p=>p.heightM!=null).map(p=>p.heightM-sill));
    if(entered!==undefined)return add(key,num(entered,.02,20,key),'entered');
    if(!series.length)return add(key,defaultM,'assumed');
    const h=num(median(series),.02,20,key);
    if(Math.max(...series)-Math.min(...series)>.08)warnings.push('Height estimates disagree for '+key+'.');
    return add(key,h,'estimated',relevant,series,true);
  }
  add('reference.width',widthM,'reference');
  add('reference.depth',depthM,r.reference.depthM===undefined?'assumed':'reference');
  const heightM=num(height('room.height',r.outline,r.heightM,2.7),.5,20,'ceiling');
  const thicknessM=add('wall.thickness',num(r.thicknessM??.12,.02,1,'wall thickness'),r.thicknessM===undefined?'assumed':'entered');
  const outline=r.outline.map(k=>{const {x,z}=get(k);return {x,z};});
  let twiceArea=0;
  const walls=outline.map((a,i)=>{
    const j=(i+1)%outline.length,b=outline[j];
    const size=length('wall.'+i+'.length',r.outline[i],r.outline[j]);
    check(size>=.1,'Wall spans must be at least 10 cm.');
    twiceArea+=a.x*b.z-b.x*a.z;
    return {a,b,size};
  });
  check(Math.abs(twiceArea)>.5,'Trace a floor larger than 0.25 m².');
  check(twiceArea>0,'Trace the room clockwise in the floor plan.');
  function pair(o){
    check(id(o.id)&&!ids.has(o.id)&&o.from!==o.to,'Check unique item labels and two distinct endpoints.');
    ids.add(o.id);return [get(o.from),get(o.to)];
  }
  const objects=(r.objects??[]).map(o=>{
    keys(o,'id name from to color heightM','item');
    check(title(o.name)&&(o.color===undefined||color(o.color)),'Name every item and check its colour.');
    const [a,b]=pair(o),x=Math.min(a.x,b.x),z=Math.min(a.z,b.z);
    const w=length(o.id+'.width',o.from,o.to,(p,q)=>Math.abs(p.x-q.x));
    const d=length(o.id+'.depth',o.from,o.to,(p,q)=>Math.abs(p.z-q.z));
    const h=height(o.id+'.height',[o.from,o.to],o.heightM,.9);
    check(w>=.02&&d>=.02&&h<=heightM,'Check the footprint and height of '+o.name+'.');
    check([a,b,{x:a.x,z:b.z},{x:b.x,z:a.z}].every(p=>inFloor(p,outline)),'Place '+o.name+' on the marked floor.');
    check(!walls.some(({a,b})=>{
      const clip=(a,b,min,max)=>b===a?(a>min&&a<max?[-1,2]:[1,0]):[(min-a)/(b-a),(max-a)/(b-a)].sort((u,v)=>u-v);
      const [l,r]=clip(a.x,b.x,x+1e-7,x+w-1e-7),[t,v]=clip(a.z,b.z,z+1e-7,z+d-1e-7);
      return Math.max(l,t,0)<Math.min(r,v,1);
    }),'Object '+o.id+' crosses a wall.');
    return {id:o.id,name:o.name,x,z,w,d,h,color:o.color??'#b48355',basis:dimensions.at(-1).basis};
  });
  const openings=[];
  for(const o of r.openings??[]){
    keys(o,'id kind from to wall sillM heightM','opening');
    check(['door','window'].includes(o.kind)&&Number.isInteger(o.wall)&&walls[o.wall],'Choose a wall for each door or window.');
    const [p,q]=pair(o),{a,b,size}=walls[o.wall];
    const along=t=>((t.x-a.x)*(b.x-a.x)+(t.z-a.z)*(b.z-a.z))/distance(a,b);
    const offsetM=round(Math.min(along(p),along(q)));
    const width=length(o.id+'.width',o.from,o.to,(u,v)=>Math.abs(along(v)-along(u)));
    const miss=Math.max(...[p,q].map(t=>Math.abs((t.x-a.x)*(b.z-a.z)-(t.z-a.z)*(b.x-a.x))/size));
    check(miss<=.12&&offsetM>=.01&&width>=.05&&offsetM+width<=size-.01,'Keep both jambs of '+o.id+' on the selected wall and clear of its corners.');
    if(miss>.04)warnings.push('Opening '+o.id+' snapped to the wall by '+Math.round(miss*1000)+' mm.');
    const sill=o.kind==='door'?0:.9;
    const sillM=add(o.id+'.sill',num(o.sillM??sill,0,heightM,'sill'),o.sillM===undefined?'assumed':'entered');
    const h=height(o.id+'.height',[o.from,o.to],o.heightM,o.kind==='door'?2.1:1.2,sillM);
    check(sillM+h<=heightM-.01&&(!sillM||sillM>=.01),'Opening '+o.id+' exceeds its wall.');
    check(!openings.some(x=>x.wall===o.wall&&offsetM<x.offsetM+x.widthM+.01&&x.offsetM<offsetM+width+.01),'Openings overlap or have too little wall between them.');
    openings.push({id:o.id,kind:o.kind,wall:o.wall,offsetM,widthM:width,heightM:h,sillM,basis:dimensions.at(-1).basis});
  }
  const room={name:r.name,outline,heightM,thicknessM,objects,openings,colors:{floor:'#b4a592',wall:'#dae2de',...r.colors}};
  return {room,dimensions,areaM2:round(twiceArea/2),perimeterM:round(walls.reduce((s,w)=>s+w.size,0))};
}

function candidate(room){
  const xs=room.outline.map(p=>p.x),zs=room.outline.map(p=>p.z),x0=Math.min(...xs),z0=Math.min(...zs);
  const width=Math.max(1,round(Math.max(...xs)-x0)),depth=Math.max(1,round(Math.max(...zs)-z0));
  const world=normalizeWorld({schema:'brainsnn.world.v1',name:room.name,width,depth,provenance:'generated',
    floor:room.outline.map(p=>[round(p.x-x0),round(p.z-z0)]),
    objects:room.objects.map(o=>({id:o.id,name:o.name,w:o.w,d:o.d,h:o.h,x:round(o.x-x0),z:round(o.z-z0),kind:'obstacle'})),
    geometrySource:{kind:'phone-room',name:room.name,warnings:['Estimated room. Unseen space, surfaces, openings and equipment require review.']},
    start:{x:width/2,z:depth/2},mapReviewed:false,scaleReviewed:false});
  return {world,worldOrigin:{x:x0,z:z0}};
}
export function solvePhoneRoom(value){
  const r=validate(value),warnings=[];
  const {cameras,landmarks,lookup}=views(r,warnings);
  const result=shape(r,lookup,warnings);
  const checks=(r.checks??[]).map(c=>{
    keys(c,'from to distanceM toleranceM','distance check');
    check(c.from!==c.to&&lookup.has(c.from)&&lookup.has(c.to),'Pick two different marked check points.');
    num(c.distanceM,.01,120,'check length');num(c.toleranceM,.0001,2,'check tolerance');
    const estimatedM=round(distance(lookup.get(c.from),lookup.get(c.to))),errorM=round(estimatedM-c.distanceM);
    return {...c,estimatedM,errorM,withinTolerance:Math.abs(errorM)<=c.toleranceM};
  });
  if(!checks.length)warnings.push('No independent distance supplied. Verify the scale against a second measurement.');
  const tileLabels=new Set();
  for(const f of r.frames)if(!f.ties)for(const m of f.marks){
    if(f.tile.some(p=>Math.hypot(p.u-m.u,p.v-m.v)<=.25))tileLabels.add(m.id);
  }
  if(checks.some(c=>tileLabels.has(c.from)&&tileLabels.has(c.to)))
    warnings.push('A distance check repeats the reference tile. Check scale against a separately measured span.');
  if(checks.some(c=>!c.withinTolerance))warnings.push('An independent check is outside tolerance. Recheck the reference and lens.');
  if(cameras.length===1)warnings.push('One view only. Add a second viewpoint for repeatability.');
  if(r.outline.some(k=>lookup.get(k).count===1))warnings.push('Some corners were marked just once.');
  if(result.dimensions.some(d=>d.basis==='assumed'))warnings.push('Replace assumed dimensions before relying on the geometry.');
  const report={schema:PHONE_ROOM_REPORT,sourceSha256:hash(r),source:r.source,...result,...candidate(result.room),landmarks,cameras,checks,
    warnings,simulationOnly:true,physicalValidated:false,hardwareCommands:false,paidModelCalls:0};
  return {...report,reportSha256:hash(report)};
}
export function verifyPhoneRoom(report,input){
  const actual=solvePhoneRoom(input);
  check(hash(report)===hash(actual),'Recomputed room differs from this report.');
  return {valid:true,recomputed:true,reportSha256:actual.reportSha256,authenticatesAuthor:false};
}
export function comparePhoneRooms(before,after){
  for(const report of [before,after]){
    const {reportSha256,...rest}=report;
    check(rest.schema===PHONE_ROOM_REPORT&&hash(rest)===reportSha256,'Check the room revision digest.');
  }
  const index=r=>new Map(r.dimensions.map(d=>[d.id,d]));
  const a=index(before),b=index(after);
  return [...new Set([...a.keys(),...b.keys()])].map(id=>{
    const from=a.get(id),to=b.get(id);
    return {id,from:from??null,to:to??null,deltaM:from&&to?round(to.valueM-from.valueM):null,
      state:!from?'added':!to?'removed':hash(from)===hash(to)?'unchanged':'changed'};
  });
}

// An open-front training bay viewed from a moving camera. The visible
// rectangle is the floor to trace. No recorded footage or real client data.
export function samplePhoneRoom(){
  const width=960,height=640,focalPx=600;
  const coords={A:[-2.5,-2.5,2.75],B:[3.5,-2.5,2.75],C:[3.5,1.7],D:[-2.5,1.7],
    J1:[-1.95,-2.5,2.1],J2:[-.95,-2.5],W1:[.65,-2.5,2.2],W2:[2.55,-2.5],
    T1:[1.1,-1.35,1.05],T2:[2.25,-.55]};
  const frames=[-.05,.16,.36,.56,.76].map((x,i)=>{
    const a=.37+i*.01,c=Math.cos(a),s=Math.sin(a);
    const cameraToWorld=[1,0,0,x,0,-c,-s,2.85,0,s,-c,5.8-i*.06,0,0,0,1];
    const pt=(x,z,y=0)=>{
      const {u,v}=projectPhonePoint({width,height,focalPx,cameraToWorld},{x,y,z});
      return {u:round(u),v:round(v)};
    };
    return {timeMs:250+i*500,tile:[pt(0,0),pt(.6,0),pt(.6,.6),pt(0,.6)],
      marks:Object.entries(coords).map(([id,[x,z,h]])=>({id,...pt(x,z),...(h?{top:pt(x,z,h)}:{})})),
      tileRgb:[166+i*2,157+i*2,130+i*2]};
  });
  return {schema:PHONE_ROOM_INPUT,source:{kind:'authored'},name:'Linen room',width,height,focalPx,
    reference:{widthM:.6,toleranceM:.002},frames,outline:['A','B','C','D'],
    openings:[{id:'entry',kind:'door',wall:0,from:'J1',to:'J2'},{id:'daylight',kind:'window',wall:0,from:'W1',to:'W2',sillM:.95}],
    objects:[{id:'cart',name:'Supply cart',from:'T1',to:'T2',color:'#af784a'}],
    checks:[{from:'A',to:'B',distanceM:6,toleranceM:.03}]};
}
