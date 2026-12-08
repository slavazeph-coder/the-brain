/** Timestamp-faithful 4D presentation; interpolated poses are NOT new measurements.
 * No robot controls, no reconstruction claim and no collision-certified planner.
 */
export const SCHEMA='brainsnn.world-replay.v1';
export const UPSTREAM='https://github.com/anuragxel/roadwork4d-dataset/tree/3a532b5a7427cf7d35e789e7968773b52bf30e46';
const MAX_BYTES=24*1024*1024, MAX_SAMPLES=120000, MAX_TRACKS=1024, MAX_DURATION=300;
const HASH=/^[a-f0-9]{64}$/u, ID=/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/u;
const enc=new TextEncoder();
const check=(ok,msg)=>{if(!ok)throw Error(msg);};
const object=x=>x!==null&&typeof x==='object'&&!Array.isArray(x);
function number(x,lo=-1e6,hi=1e6){check(typeof x==='number'&&Number.isFinite(x)&&x>=lo&&x<=hi,'Invalid finite numeric value.');return x;}
function text(x,max=200){check(typeof x==='string'&&x.trim()&&x.length<=max&&!/[\u0000-\u001f\u007f]/u.test(x),'Invalid text.');return x;}
function id(x){check(typeof x==='string'&&ID.test(x),'Invalid ID.');return x;}
function vector(x,n,lo=-1e6,hi=1e6){check(Array.isArray(x)&&x.length===n,'Invalid vector.');return x.map(v=>number(v,lo,hi));}
function read(raw){check(typeof raw==='string'&&enc.encode(raw).length<=MAX_BYTES,'Input exceeds 24 MiB.');const data=JSON.parse(raw);check(object(data),'Expected JSON object.');return data;}
const wrap=x=>x>=-Math.PI&&x<=Math.PI?x:Math.atan2(Math.sin(x),Math.cos(x));
const mix=(a,b,f)=>a+(b-a)*f;
const lerp=(a,b,f)=>a.map((v,i)=>mix(v,b[i],f));
const dot=(a,b)=>a.reduce((s,v,i)=>s+v*b[i],0);
const add=(a,b)=>a.map((v,i)=>v+b[i]);
const scale=(a,k)=>a.map(v=>v*k);
export async function digest(x){return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',typeof x==='string'?enc.encode(x):x)),v=>v.toString(16).padStart(2,'0')).join('');}
export function enuToWorld(v){const [east,north,up]=vector(v,3);return [east,up,-north];}
export function enuYawToWorld(yaw){return wrap(number(yaw,-1000,1000));}
function sample(row){
  check(object(row),'Invalid sample.');
  return {t:number(row.t,0,MAX_DURATION),position:vector(row.position,3),heading:wrap(number(row.heading,-1000,1000)),
    size:vector(row.size,3,.001,100),confidence:row.confidence===null||row.confidence===undefined?null:number(row.confidence,0,1)};
}
function sequence(rows){
  check(Array.isArray(rows)&&rows.length>0&&rows.length<=MAX_SAMPLES,'Invalid sequence.');
  const out=rows.map(sample);for(let i=1;i<out.length;i++)check(out[i].t>out[i-1].t,'Timestamps must be strictly increasing.');
  return out;
}
function lane(row){check(Array.isArray(row)&&row.length>=2&&row.length<=10000,'Invalid lane polyline.');return row.map(v=>vector(v,3));}
function footprint(row){
  check(object(row)&&Array.isArray(row.ring)&&row.ring.length>=3&&row.ring.length<=10000,'Invalid reference footprint.');
  return {ring:row.ring.map(v=>vector(v,3)),height:number(row.height,.01,1000)};
}
export function validateScene(input){
  check(object(input)&&input.schema===SCHEMA,'Expected BrainSNN 4D scene.');
  const duration=number(input.duration,.001,MAX_DURATION),gap=number(input.maxGapS,.01,2);
  check(['authored','roadwork4d-recovered','registered-source'].includes(input.provenance),'Unknown scene provenance.');
  check(input.frame==='right-handed-y-up-local-m','Expected explicit local metric frame.');
  const ego=sequence(input.ego);check(ego.length>=2&&ego[0].t===0&&Math.abs(ego.at(-1).t-duration)<1e-6,'Ego must define the replay duration.');
  check(Array.isArray(input.tracks)&&input.tracks.length<=MAX_TRACKS,'Track budget exceeded.');
  const ids=new Set(),tracks=input.tracks.map(tr=>{
    check(object(tr),'Invalid track.');
    const key=id(tr.id);check(!ids.has(key),'Duplicate track ID.');ids.add(key);
    check(['static','dynamic','unknown'].includes(tr.kind),'Invalid track kind.');
    const samples=sequence(tr.samples);check(samples.at(-1).t<=duration+1e-6,'Track outside ego timeline.');
    return {id:key,category:text(tr.category,80),kind:tr.kind,samples};
  });
  check(ego.length+tracks.reduce((s,tr)=>s+tr.samples.length,0)<=MAX_SAMPLES,'Sample budget exceeded.');
  check(Array.isArray(input.lanes)&&input.lanes.length<=512&&Array.isArray(input.buildings)&&input.buildings.length<=512,'Map context budget exceeded.');
  const lanes=input.lanes.map(lane),buildings=input.buildings.map(footprint);
  check(lanes.reduce((s,v)=>s+v.length,0)+buildings.reduce((s,v)=>s+v.ring.length,0)<=50000,'Map vertex budget exceeded.');
  check(Array.isArray(input.sources)&&input.sources.length>=1&&input.sources.length<=8,'Source inventory required.');
  const names=new Set(),sources=input.sources.map(s=>{
    check(object(s),'Invalid source.');const name=id(s.name);check(!names.has(name)&&HASH.test(s.sha256)&&Number.isSafeInteger(s.bytes)&&s.bytes>0,'Invalid source inventory.');names.add(name);
    return {name,sha256:s.sha256,bytes:s.bytes};
  });
  const origin=input.origin===null?null:{lat:number(input.origin?.lat,-90,90),lon:number(input.origin?.lon,-180,180),basis:'source-declared-ENU-origin'};
  return {schema:SCHEMA,name:text(input.name),frame:input.frame,provenance:input.provenance,origin,duration,maxGapS:gap,ego,tracks,lanes,buildings,sources,
    sourceGeometryChanged:false,physicalValidated:false,hardwareCommandsAllowed:false};
}
/** Import only named JSON core files from a locally acquired ROADWork4D snippet.
 * No pickle/weights/media downloads, arbitrary imports or source execution.
 * Original ENU up is retained; zeroing altitude or projecting boxes to ground would falsify measurements.
 */
export async function importRoadwork(files){
  const required=['manifest.json','frames.json','tracks.json','ego_trajectory.json','lanes.json'];
  const allowed=new Set([...required,'buildings.json']);
  check(object(files)&&required.every(k=>typeof files[k]==='string')&&Object.keys(files).every(k=>allowed.has(k)),'Select ROADWork4D core JSON files only.');
  const total=Object.values(files).reduce((s,v)=>s+enc.encode(v).length,0);check(total<=MAX_BYTES,'Core input exceeds 24 MiB.');
  const manifest=read(files['manifest.json']),frames=read(files['frames.json']).frames,instances=read(files['tracks.json']).instances,egoRows=read(files['ego_trajectory.json']).frames;
  check(Array.isArray(frames)&&frames.length>1&&frames.length<=2000&&frames.length===manifest.n_frames,'Frame census mismatch.');
  check(Array.isArray(egoRows)&&egoRows.length>=2&&egoRows.length<=4000&&object(instances),'Invalid ego or track metadata.');
  check(Object.keys(instances).length<=MAX_TRACKS,'Track metadata budget exceeded.');
  const start=number(egoRows[0].timestamp_s,0,1e6),end=number(egoRows.at(-1).timestamp_s,start+0.001,start+MAX_DURATION);
  const duration=end-start,egoSize=[manifest.ego_vehicle?.length_m,manifest.ego_vehicle?.height_m,manifest.ego_vehicle?.width_m];
  const ego=egoRows.map(row=>({t:number(row.timestamp_s,start,end)-start,position:enuToWorld(row.position_enu),heading:enuYawToWorld(row.heading_rad),size:egoSize,confidence:null}));
  const tracks=new Map();let count=ego.length,previous=-Infinity;
  for(let i=0;i<frames.length;i++){
    const row=frames[i];check(row.frame_id===i,'Unexpected source frame ID.');
    const timestamp=number(row.timestamp_s,start-1e-6,end+1e-6);
    check(timestamp>previous,'Nonmonotonic scene frame time.');previous=timestamp;
    check(Array.isArray(row.annotations)&&row.annotations.length<=MAX_TRACKS,'Frame annotation budget exceeded.');
    const seen=new Set();
    for(const ann of row.annotations){
      check(Number.isSafeInteger(ann.instance_id)&&ann.instance_id>=0,'Invalid instance ID.');
      const key=String(ann.instance_id);check(!seen.has(key),'Duplicate annotation in frame.');seen.add(key);
      const m=instances[key];check(object(m)&&['static','dynamic'].includes(m.kind),'Annotation missing supported track metadata.');
      let tr=tracks.get(key);if(!tr){tr={id:'roadwork:'+key,category:text(m.category,80),kind:m.kind,samples:[]};tracks.set(key,tr);}
      const [length,width,height]=vector(ann.size_lwh,3,.001,100);
      tr.samples.push({t:Math.max(0,Math.min(duration,timestamp-start)),position:enuToWorld(ann.translation_enu),heading:enuYawToWorld(ann.yaw_enu),size:[length,height,width],confidence:number(ann.confidence,0,1)});
      check(++count<=MAX_SAMPLES,'Sample budget exceeded.');
    }
  }
  const laneRows=read(files['lanes.json']).lanes;check(Array.isArray(laneRows)&&laneRows.length<=512,'Lane count exceeded.');
  const lanes=laneRows.map(l=>{check(Array.isArray(l.centerline_enu),'Invalid lane.');return l.centerline_enu.map(v=>{const [x,y]=vector(v,2);return [x,0,-y];});});
  const bRows=files['buildings.json']===undefined?[]:read(files['buildings.json']).buildings;
  check(Array.isArray(bRows)&&bRows.length<=512,'Building context count exceeded.');
  const buildings=bRows.map(b=>({height:b.height_m,ring:b.footprint_enu.map(v=>{const [x,y]=vector(v,2);return [x,0,-y];})}));
  const sources=await Promise.all(Object.keys(files).sort().map(async name=>({name,bytes:enc.encode(files[name]).length,sha256:await digest(files[name])})));
  const fps=number(manifest.source_fps,1,60);
  return validateScene({schema:SCHEMA,name:'ROADWork4D local snippet',frame:'right-handed-y-up-local-m',provenance:'roadwork4d-recovered',origin:manifest.projection_origin,duration,
    maxGapS:Math.min(2,1.51/fps),ego,tracks:[...tracks.values()],lanes,buildings,sources});
}
/** Registered-camera poses from existing reconstruction evidence. Explicit time is mandatory;
 * never infer metric scale from a monocular camera or infer frame times from an array index.
 */
export async function importRegistered(raw){
  const data=read(raw);check(data.schema==='brainsnn.registered-replay-input.v1'&&data.metricScaleReviewed===true&&data.units==='m'&&data.frame==='right-handed-y-up-local-m','Reviewed metric registered trajectory required.');
  const sha=await digest(raw);
  return validateScene({...data,schema:SCHEMA,provenance:'registered-source',sources:[{name:'registered.json',sha256:sha,bytes:enc.encode(raw).length}]});
}
export async function authoredExample(){
  const duration=18,ego=[],tracks=[],lanes=[],buildings=[];
  const route=t=>[t*3.1,1.45,-2.5*Math.tanh((t-7)/1.5)];
  for(let i=0;i<=90;i++){const t=i/5,p=route(t),q=route(t+.01);ego.push({t,position:p,heading:Math.atan2(-(q[2]-p[2]),q[0]-p[0]),size:[4.6,1.45,1.8],confidence:null});}
  for(let i=0;i<10;i++)tracks.push({id:'cone-'+i,category:'cone',kind:'static',samples:Array.from({length:91},(_,j)=>({t:j/5,position:[14+i*2.6,.35,1.4],heading:0,size:[.42,.7,.42],confidence:null}))});
  tracks.push({id:'vehicle-1',category:'vehicle',kind:'dynamic',samples:Array.from({length:91},(_,i)=>({t:i/5,position:[10+i*.59,.8,-3.6],heading:0,size:[4.5,1.6,1.8],confidence:null}))});
  tracks.push({id:'cart-1',category:'work cart',kind:'dynamic',samples:Array.from({length:91},(_,i)=>({t:i/5,position:[34,.65,6-i*.027],heading:Math.PI/2,size:[1.6,1.3,.8],confidence:null})).filter(s=>!(s.t>7&&s.t<8))});
  for(const z of [-7,-3.5,0,3.5,7])lanes.push([[-15,0,z],[75,0,z]]);
  for(let i=0;i<7;i++)for(const z of [-19,12])buildings.push({ring:[[i*10-8,0,z],[i*10,0,z],[i*10,0,z+7],[i*10-8,0,z+7]],height:6+(i%3)*2});
  const draft={schema:SCHEMA,name:'Authored work-zone replay (not recovered footage)',frame:'right-handed-y-up-local-m',provenance:'authored',origin:null,duration,maxGapS:.31,ego,tracks,lanes,buildings};
  const raw=JSON.stringify(draft);
  return validateScene({...draft,sources:[{name:'authored-scene.json',sha256:await digest(raw),bytes:enc.encode(raw).length}]});
}
/** At exact samples return exact source data. No pose outside a track or across a missing interval. */
export function atTime(rows,time,maxGapS){
  if(!rows.length||time<rows[0].t-1e-9||time>rows.at(-1).t+1e-9)return null;
  let lo=0,hi=rows.length-1;
  while(lo<hi){const m=(lo+hi)>>1;if(rows[m].t<time-1e-9)lo=m+1;else hi=m;}
  const right=rows[lo];
  if(Math.abs(right.t-time)<=1e-9)return {...right,basis:'source-sample'};
  if(lo===0)return null;const left=rows[lo-1],dt=right.t-left.t;
  if(dt>maxGapS+1e-9)return null;
  const f=(time-left.t)/dt;
  return {t:time,position:lerp(left.position,right.position,f),heading:wrap(left.heading+wrap(right.heading-left.heading)*f),
    size:lerp(left.size,right.size,f),confidence:null,basis:'display-interpolation'};
}
export function frameAt(scene,t){
  t=Math.max(0,Math.min(scene.duration,number(t,0,MAX_DURATION)));
  const ego=atTime(scene.ego,t,scene.maxGapS),objects=[],unknown=[];
  for(const tr of scene.tracks){
    const state=atTime(tr.samples,t,scene.maxGapS);
    if(state)objects.push({id:tr.id,category:tr.category,kind:tr.kind,...state});else if(t>=tr.samples[0].t&&t<=tr.samples.at(-1).t)unknown.push(tr.id);
  }
  return {t,ego,objects,unknownTrackIds:unknown,physicalValidated:false,hardwareCommandsAllowed:false};
}
function pointSegment(p,a,b){
  const dx=b[0]-a[0],dz=b[2]-a[2],d=dx*dx+dz*dz,f=d?Math.max(0,Math.min(1,((p[0]-a[0])*dx+(p[2]-a[2])*dz)/d)):0;
  return Math.hypot(p[0]-a[0]-f*dx,p[2]-a[2]-f*dz);
}
export function laneCentreDistance(position,lanes){
  let best=Infinity;
  for(const points of lanes)for(let i=1;i<points.length;i++)best=Math.min(best,pointSegment(position,points[i-1],points[i]));
  return Number.isFinite(best)?best:null;
}
function percentile(values,p){if(!values.length)return null;const v=[...values].sort((a,b)=>a-b);return v[Math.min(v.length-1,Math.ceil(p*v.length)-1)];}
export function auditScene(scene){
  const gaps=scene.ego.slice(1).map((p,i)=>p.t-scene.ego[i].t);
  const segments=scene.lanes.reduce((sum,row)=>sum+row.length-1,0),budget=2000000;
  const stride=Math.max(1,Math.ceil(scene.ego.length*Math.max(1,segments)/budget));
  const sampled=scene.ego.filter((_,i)=>i%stride===0||i===scene.ego.length-1);
  const dist=sampled.map(e=>laneCentreDistance(e.position,scene.lanes)).filter(x=>x!==null);
  let missingIntervals=0,sourceSamples=0;for(const tr of scene.tracks){sourceSamples+=tr.samples.length;for(let i=1;i<tr.samples.length;i++)if(tr.samples[i].t-tr.samples[i-1].t>scene.maxGapS+1e-9)missingIntervals++;}
  let distance=0;for(let i=1;i<scene.ego.length;i++)distance+=Math.hypot(...scene.ego[i].position.map((v,j)=>v-scene.ego[i-1].position[j]));
  return {schema:'brainsnn.replay-audit.v1',durationS:scene.duration,egoSamples:scene.ego.length,trackCount:scene.tracks.length,objectSamples:sourceSamples,
    egoGapCount:gaps.filter(x=>x>scene.maxGapS+1e-9).length,missingTrackIntervals:missingIntervals,egoDistanceM:distance,
    laneCentreDistanceM:{sampleCount:dist.length,eligibleEgoSamples:scene.ego.length,sampleStride:stride,p50:percentile(dist,.5),p95:percentile(dist,.95),max:dist.length?Math.max(...dist):null},
    sourceProvenance:scene.provenance,sources:scene.sources,limits:['Lane-centre distance is not lane occupancy or safety.','No continuous collision, closed-loop simulator, physical or novel-view qualification.','Interpolation is display-only; no synthesized measurements.'],physicalValidated:false,hardwareCommandsAllowed:false};
}
/** Separate camera rig: critically damped-like exponential following. Never modifies replay coordinates. */
export function targetCamera(frame,mode){
  if(!frame?.ego)return null;
  const p=frame.ego.position,f=[Math.cos(frame.ego.heading),0,-Math.sin(frame.ego.heading)];
  const base=[p[0],Math.max(0,p[1]),p[2]];
  if(mode==='ego')return {eye:add(base,[0,.8,0]),target:add(add(base,scale(f,20)),[0,.1,0])};
  if(mode==='overhead')return {eye:add(base,[0,36,8]),target:add(base,scale(f,5))};
  return {eye:add(add(base,scale(f,-13)),[0,6.5,0]),target:add(add(base,scale(f,9)),[0,.25,0])};
}
export function smoothCamera(previous,target,dt,halfLife=.14){
  if(!target)return null;
  if(!previous||dt<0||dt>.25)return {eye:[...target.eye],target:[...target.target]};
  const a=1-Math.exp(-Math.LN2*dt/number(halfLife,.01,2));
  return {eye:lerp(previous.eye,target.eye,a),target:lerp(previous.target,target.target,a)};
}
export function frameTiming(samples){
  const intervals=samples.filter(v=>Number.isFinite(v)&&v>0);
  const average=intervals.length?intervals.reduce((s,v)=>s+v,0)/intervals.length:null;
  return {count:intervals.length,meanFps:average?1000/average:null,p95IntervalMs:percentile(intervals,.95),over33Ms:intervals.filter(v=>v>33.34).length,over1000Ms:intervals.filter(v=>v>=1000).length};
}
