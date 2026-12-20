/**
 * Registered, Y-up RGB-D or XYZ sequences. No monocular depth guessing.
 * A sparse column represents a sampled top and an explicitly inferred solid
 * down to the floor. Neither association nor colour establishes identity.
 */
import { normalizeWorld, LIMITS } from './core.mjs';
import { SCENE_SCHEMA, validateScene } from './object-scene.mjs';
import { spatialEngineCanonical as canonical, spatialEngineHash as hash } from './spatial-engine.mjs';

const schema = 'brainsnn.site-capture-sequence.v1';
const frame = 'right-handed-y-up';
const assert = (ok, message) => { if (!ok) throw Error(message); };
const between = (x,min,max) => Number.isFinite(x) && x>=min && x<=max;
const byte = n => Number.isInteger(n) && between(n,0,255);
const rounded = x => Math.round(x*1e6)/1e6;
const fields = (x,keys) => assert(x && typeof x==='object' && !Array.isArray(x) &&
  Object.keys(x).every(k=>keys.includes(k)), 'Unexpected capture fields.');
const key = (i,j) => i+','+j;
const limits = {frames:64, samples:20000, columns:1200, bytes:1024*1024};
const byteLength = encoded => new TextEncoder().encode(encoded).length;
const inBounds = (world,x,y,z) => between(x,0,world.width)&&between(z,0,world.depth)&&between(y,-.03,20);
const checkTime = (f,previous) => assert(Number.isSafeInteger(f?.timeMs)&&f.timeMs>previous,
  'Frame times must strictly increase from 0 ms or later.');

function sourceWorld(raw) {
  assert(raw?.provenance===undefined || ['authored','observed','generated'].includes(raw.provenance),
    'Unsupported source provenance.');
  assert(raw?.floor===undefined || (Array.isArray(raw.floor)&&raw.floor.length<=128),'Invalid source bounds.');
  const world=normalizeWorld(raw);
  assert(raw.objects.every((o,i)=>o.id===world.objects[i].id &&
    [undefined,'obstacle','unknown','no-go'].includes(o.kind)), 'Supply stable IDs and known obstacle classes.');
  return world;
}

// Optical +X right, +Y down, +Z forward. A reflected transform would reverse
// handedness, and a scaled transform would silently change the depth units.
export function validateSiteCameraPose(m) {
  assert(Array.isArray(m) && m.length===16 && m.every(x=>between(x,-200,200))
    && [0,0,0,1].every((v,i)=>m[12+i]===v), 'Supply a row-major 4×4 camera-to-world matrix.');
  for (const i of [0,4,8]) for (const j of [0,4,8]) {
    const dot=m[i]*m[j]+m[i+1]*m[j+1]+m[i+2]*m[j+2];
    assert(Math.abs(dot-(i===j?1:0))<1e-5,'Camera pose must be rigid.');
  }
  const det=m[0]*(m[5]*m[10]-m[6]*m[9])-m[1]*(m[4]*m[10]-m[6]*m[8])+m[2]*(m[4]*m[9]-m[5]*m[8]);
  assert(Math.abs(det-1)<2e-5,'Camera pose must preserve handedness.');
}

// Pixel centres are at integer coordinates. Zero denotes missing optical
// depth. Colour, when supplied, is registered to the depth raster.
function readFrame(f,budget,accept) {
  if (f?.points!==undefined) {
    fields(f,['timeMs','points']);
    assert(Array.isArray(f.points) && f.points.length<=budget,'Point sample budget exceeded.');
    for (const p of f.points) {
      assert(Array.isArray(p) && [3,6].includes(p.length) && p.slice(0,3).every(Number.isFinite)
        && p.slice(3).every(byte), 'Expected XYZ in metres and optional RGB bytes.');
      accept(p[0],p[1],p[2],p.length===6?p.slice(3):null,false);
    }
    return f.points.length;
  }
  fields(f,['timeMs','width','height','fx','fy','cx','cy','cameraToWorld','depthM','rgb']);
  const {width:w,height:h,fx,fy,cx,cy,cameraToWorld:m,depthM,rgb}=f;
  assert([w,h].every(n=>Number.isSafeInteger(n)&&between(n,1,2048)) && w*h<=budget,
    'Check image size and combined pixel budget.');
  assert([fx,fy].every(n=>between(n,.01,1e6))&&between(cx,-.5,w-.5)&&between(cy,-.5,h-.5),
    'Check pinhole intrinsics.');
  validateSiteCameraPose(m);
  assert(Array.isArray(depthM)&&depthM.length===w*h && depthM.every(d=>between(d,0,200)),
    'Expected one optical depth in metres for every pixel.');
  assert(rgb===undefined || (Array.isArray(rgb)&&rgb.length===3*w*h&&rgb.every(byte)),
    'Expected three RGB bytes per pixel.');
  for (let k=0;k<depthM.length;k++) {
    const d=depthM[k];
    if (!d) continue;
    const u=(k%w-cx)*d/fx,v=(Math.floor(k/w)-cy)*d/fy;
    const axis=i=>m[i]*u+m[i+1]*v+m[i+2]*d+m[i+3];
    accept(axis(0),axis(4),axis(8),rgb?rgb.slice(3*k,3*k+3):null,true);
  }
  return w*h;
}

const cell = (i,j) => ({i,j,h:0,count:0,nRGB:0,r:0,g:0,b:0});
function mergeCell(map,c) {
  const id=key(c.i,c.j);
  const dest=map.get(id)??cell(c.i,c.j);
  dest.h=Math.max(dest.h,c.h);
  for(const k of ['count','nRGB','r','g','b'])dest[k]+=c[k];
  map.set(id,dest);
}
function grid(world,s) {
  // Absorb any boundary sliver narrower than the World minimum.
  const count=n=>Math.max(1,Math.floor((n-.02000001)/s)+1);
  const nx=count(world.width),nz=count(world.depth);
  const extents=(i,j)=>[i*s,j*s,i+1===nx?world.width:(i+1)*s,j+1===nz?world.depth:(j+1)*s];
  return { nx,nz,extents, coord:(x,z)=>[Math.min(nx-1,Math.floor(x/s)),Math.min(nz-1,Math.floor(z/s))] };
}
function bounds(map,g) {
  let x=Infinity,z=Infinity,X=0,Z=0,h=0,count=0,n=0,r=0,green=0,b=0;
  for (const c of map.values()) {
    const [lo,near,hi,far]=g.extents(c.i,c.j);
    x=Math.min(x,lo);z=Math.min(z,near);X=Math.max(X,hi);Z=Math.max(Z,far);h=Math.max(h,c.h);
    count+=c.count;n+=c.nRGB;r+=c.r;green+=c.g;b+=c.b;
  }
  return {x,z,w:X-x,d:Z-z,h,count,rgb:n?[r,green,b].map(v=>Math.round(v/n)):null};
}
function components(cells,g) {
  // Above-floor occupancy connects in X/Z. Stacked, touching or occluded
  // objects can merge. Preserve even single-cell observations for review.
  const pending=new Map([...cells].sort((a,b)=>a[1].i-b[1].i||a[1].j-b[1].j));
  const groups=[];
  while (pending.size) {
    assert(groups.length<LIMITS.objects,'Too many separate foreground components. Crop or change cellM.');
    const first=pending.values().next().value, todo=[first],map=new Map();
    pending.delete(key(first.i,first.j));
    while(todo.length) {
      const c=todo.pop();
      map.set(key(c.i,c.j),c);
      for (const di of [-1,0,1]) for (const dj of [-1,0,1]) {
        const id=key(c.i+di,c.j+dj);
        if(pending.has(id)){todo.push(pending.get(id));pending.delete(id);}
      }
    }
    groups.push({map,box:bounds(map,g)});
  }
  return groups;
}
const shift=(a,b)=>Math.hypot((a.x+a.w/2)-(b.x+b.w/2),(a.z+a.d/2)-(b.z+b.d/2));
function envelope(a,b) {
  const x=Math.min(a.x,b.x),z=Math.min(a.z,b.z);
  return {x,z,w:Math.max(a.x+a.w,b.x+b.w)-x,d:Math.max(a.z+a.d,b.z+b.d)-z,h:Math.max(a.h,b.h)};
}

// Only mutual nearest assignments with a margin over competing matches are
// reused. A close tie creates a new candidate, preserving both older guards.
function associate(tracks,groups,s) {
  const forTrack=new Map(),forGroup=new Map();
  function offer(map,item,match,cost) {
    const row=map.get(item)??{best:Infinity,next:Infinity};
    if(cost<row.best){row.next=row.best;row.best=cost;row.match=match;}
    else row.next=Math.min(row.next,cost);
    map.set(item,row);
  }
  for(const t of tracks)for(const group of groups) {
    const a=t.last,b=group.box;
    const distance=shift(a,b),range=t.seen?Math.max(.8,4*s):Math.max(.22,2*s);
    if(distance>range)continue;
    const shape=Math.abs(a.w-b.w)+Math.abs(a.d-b.d)+Math.abs(a.h-b.h);
    if(shape>Math.max(.6,5*s,.4*(a.w+a.d+a.h)))continue;
    const color=a.rgb&&b.rgb?Math.hypot(...a.rgb.map((x,i)=>x-b.rgb[i])):0;
    if(color>95)continue;
    const cost=distance/range+shape*.6+color/170;
    offer(forTrack,t,group,cost);offer(forGroup,group,t,cost);
  }
  const unique=row=>row.next-row.best>.08;
  return groups.map(group=>{
    const a=forGroup.get(group);
    if(!a)return {match:null,ambiguous:false};
    const b=forTrack.get(a.match);
    if(unique(a)&&unique(b)&&b.match===group)return {match:a.match,ambiguous:false};
    return {match:null,ambiguous:true};
  });
}
function appearance(rgb) {
  const [r,g,b]=rgb||[136,151,169];
  const color='#'+[r,g,b].map(n=>n.toString(16).padStart(2,'0')).join('');
  const family=!rgb?'unclassified':r>1.2*g&&g>1.25*b?'wood-like':
    Math.max(r,g,b)-Math.min(r,g,b)<24?'neutral':'painted';
  return {color,family,roughness:family==='wood-like' ? .7 : .6,metalness:0,
    basis:rgb?'mean-sample-rgb':'default-colour',hypothesis:true,physicalValidated:false};
}

// Cap output independently of the input budget. Rebin fused columns only
// inside each track so two nearby objects never share an exported mesh.
function meshes(world,tracks,cellM) {
  let scale=1, maps, g;
  do {
    g=grid(world,cellM*scale);
    maps=tracks.map(t=>{
      if(scale===1)return t.map;
      const map=new Map();
      for(const c of t.map.values()){
        const [i,j]=g.coord(c.i*cellM+1e-8,c.j*cellM+1e-8);
        mergeCell(map,{...c,i,j});
      }
      return map;
    });
    if(maps.reduce((n,map)=>n+map.size,0)<=limits.columns)break;
    scale*=2;
  }while(true);
  return maps.map(map=>{
    const vertices=[],triangles=[],index=new Map();
    const vertex=p=>{
      const v=p.map(rounded),k=v.join(',');
      if(!index.has(k)){index.set(k,vertices.length/3);vertices.push(...v);}
      return index.get(k);
    };
    const quad=points=>{
      const [a,b,c,d]=points.map(vertex);
      triangles.push(a,b,c,a,c,d);
    };
    const roof=c=>{
      const [x,z,X,Z]=g.extents(c.i,c.j);
      return [[x,c.h,z],[x,c.h,Z],[X,c.h,Z],[X,c.h,z]];
    };
    const lower=([x,,z],y)=>[x,y,z];
    for(const c of map.values())quad(roof(c));
    const topTriangles=triangles.length/3;
    for(const c of map.values()){
      const corners=roof(c);
      quad(corners.slice().reverse().map(p=>lower(p,0)));
      [[-1,0],[0,1],[1,0],[0,-1]].forEach(([di,dj],k)=>{
        const neighbour=map.get(key(c.i+di,c.j+dj))?.h??0;
        if(rounded(neighbour)>=rounded(c.h))return;
        const p=corners[k],q=corners[(k+1)%4];
        quad([q,p,lower(p,neighbour),lower(q,neighbour)]);
      });
    }
    return {vertices,triangles,cellM:rounded(cellM*scale),topTriangles,
      inferredTriangles:triangles.length/3-topTriangles,frame,units:'m'};
  });
}

/** Append later observations to frames and rerun against the same base map.
 * Registered frame evidence is partitioned by persistent track. Reacquiring a
 * moved object restarts its surface while retaining the entire swept envelope. */
export function reconstructSiteCapture(base,value) {
  const encoded=canonical(value);
  assert(byteLength(encoded)<=limits.bytes,'Use a capture sequence up to 1 MiB.');
  const input=JSON.parse(encoded), world=sourceWorld(JSON.parse(canonical(base)));
  fields(input,['schema','units','frame','source','frames','cellM']);
  assert(input.schema===schema && input.units==='m' && input.frame===frame &&
    ['authored-example','registered','stereo-estimate'].includes(input.source),'Use a registered or authored Y-up site capture sequence in metres.');
  const {frames,cellM:s=.12}=input;
  assert(Array.isArray(frames)&&between(frames.length,1,limits.frames),'Supply 1 to 64 frames.');
  assert(between(s,.03,.5),'Use cellM between .03 and .5 metres.');
  const sourceSha256=hash({world,input});
  const tracks=world.objects.filter(o=>o.kind==='obstacle').map(o=>({
    id:o.id,prior:true,seen:0,last:o,anchor:o,guard:o,map:new Map(),
  }));
  const used=new Set(world.objects.map(o=>o.id));
  const g=grid(world,s), timeline=[];
  let previous=-1,budget=limits.samples,serial=0;
  for(const f of frames) {
    checkTime(f,previous);
    previous=f.timeMs;
    const cells=new Map();
    let floor=0,outside=0,foreground=0;
    const total=readFrame(f,budget,(x,y,z,rgb,fromImage)=>{
      if(!inBounds(world,x,y,z)) {
        assert(fromImage,'Registered XYZ outside map bounds.');
        outside++;return;
      }
      if(y<=.03){floor++;return;}
      foreground++;
      const [i,j]=g.coord(x,z),c=cell(i,j);
      c.h=y;c.count=1;
      if(rgb){c.nRGB=1;[c.r,c.g,c.b]=rgb;}
      mergeCell(cells,c);
    });
    budget-=total;
    const groups=components(cells,g);
    const links=associate(tracks,groups,s);
    const observations=[];
    groups.forEach(({map,box},i)=>{
      const {match,ambiguous}=links[i];
      let t=match;
      if(!t){
        assert(used.size<LIMITS.objects,'Tracking exceeds 128 World objects. No candidate was discarded.');
        let id;
        do{id='capture-'+(++serial);}while(used.has(id));
        used.add(id);
        t={id,prior:false,seen:0,anchor:box,guard:box,map:new Map(),ambiguous};
        tracks.push(t);
      }
      const displacement=shift(t.anchor,box);
      const moved=displacement>Math.max(.05,s*1.25);
      if(moved){t.anchor=box;t.map.clear();t.moved=true;}
      for(const c of map.values())mergeCell(t.map,c);
      t.guard=envelope(t.guard,box);
      t.last=box;t.seen++;t.timeMs=f.timeMs;
      observations.push({id:t.id,displacementM:rounded(displacement),status:moved?'moved':
        match?'retained':'added',ambiguous,samples:box.count});
    });
    timeline.push({timeMs:f.timeMs,observations,foreground,floor,outside,
      missingDepth:total-foreground-floor-outside,
      missing:tracks.filter(t=>t.seen&&t.timeMs!==f.timeMs).map(t=>t.id)});
  }
  const visible=tracks.filter(t=>t.seen);
  const geometry=meshes(world,visible,s);
  const objects=visible.map((t,i)=>{
    const box=bounds(t.map,g);
    return {id:t.id,material:appearance(box.rgb),mesh:geometry[i],guard:t.guard,
      lastSeenMs:t.timeMs,observedFrames:t.seen,ambiguous:t.ambiguous===true,
      support:box.count<3||t.map.size<2?'sparse':'multi-cell',status:t.timeMs!==previous?'missing':
        t.moved?'moved':t.prior?'retained':'added'};
  });
  const added=visible.filter(t=>!t.prior);
  const known=new Map(visible.filter(t=>t.prior).map(t=>[t.id,t]));
  const obstacles=world.objects.map(o=>known.has(o.id)?{...o,...known.get(o.id).guard}:o);
  for(const t of added)obstacles.push({id:t.id,...t.guard,kind:'obstacle',name:'Capture '+t.id,
    note:'Unreviewed envelope of registered samples, including older positions.'});
  const warnings=new Set(['Review scale, coverage, missing objects and every proposed correspondence before planning.',
    ...(world.geometrySource?.warnings||[])]);
  const candidate=normalizeWorld({...world,objects:obstacles,scaleReviewed:false,mapReviewed:false,
    provenance:input.source==='authored-example'&&world.provenance!=='generated'?'authored':world.provenance,
    geometrySource:{kind:'site-capture-sequence',name:sourceSha256,warnings:[...warnings]}});
  const changes={added:added.map(t=>t.id),moved:visible.filter(t=>t.moved).map(t=>t.id),
    missing:timeline.at(-1).missing,retained:objects.filter(o=>o.status==='retained').map(o=>o.id),
    unobserved:tracks.filter(t=>!t.seen).map(t=>t.id),removalsApproved:false};
  const output={schema:'brainsnn.site-capture-report.v1',sourceSha256,source:input.source,
    world:candidate,objects,changes,frames:timeline,cellM:s,
    limitations:[
      ...(input.source==='stereo-estimate'?['Depth is estimated from a declared fixed stereo rig. Calibration and scale are unverified.']:[]),
      'Registered depth or XYZ required. The fixed floor band excludes points up to 3 cm above the datum.',
      'Connected columns may join touching or stacked items. Identity and material are hypotheses.',
      'Top faces approximate maximum sampled heights. Walls, undersides and unseen volume are inferred.',
      'Mesh exports represent last sightings. The candidate World preserves prior obstacles and swept bounds.',
    ],simulationOnly:true,physicalValidated:false,hardwareCommands:false,paidModelCalls:0};
  return {...output,reportSha256:hash(output)};
}

export function verifySiteCapture(report,base,capture) {
  const actual=reconstructSiteCapture(base,capture);
  assert(hash(actual)===hash(report),'Capture report differs from reconstructed evidence.');
  return {valid:true,recomputed:true,reportSha256:actual.reportSha256,authenticatesAuthor:false};
}

/**
 * Feed registered frames in timestamp order, e.g. for await (const f of feed)
 * publish(stream.push(f)). Each report can be replayed from snapshot(). Keep
 * the returned checkpoint as evidence before continuing on its candidate map.
 * Guards and the timestamp watermark survive rollover. Surface reconstruction
 * and identity matching restart from the map, so uncertain matches can split.
 */
export function createSiteCaptureStream(base,options={}) {
  const config=JSON.parse(canonical(options));
  fields(config,['cellM','source']);
  const {cellM=.12,source='registered'}=config;
  assert(between(cellM,.03,.5),'Use cellM between .03 and .5 metres.');
  assert(['registered','authored-example','stereo-estimate'].includes(source),'Unsupported capture source.');
  const initial={schema,units:'m',frame,cellM,source,frames:[]};
  const overhead=byteLength(canonical(initial));
  const empty=world=>({world,sequence:initial,report:null,samples:0,bytes:overhead});
  let state=empty(sourceWorld(JSON.parse(canonical(base)))),previous=-1;
  function snapshot() {
    const {world,sequence,report}=state;
    return structuredClone({world,sequence,report});
  }
  function checkpoint() {
    const closed=snapshot();
    if(state.report)state=empty(state.report.world);
    return closed;
  }
  function push(value) {
    const encoded=canonical(value),f=JSON.parse(encoded);
    checkTime(f,previous);
    const {world,sequence}=state;
    const count=Array.isArray(f.points) ? f.points.length :
      Number.isInteger(f.width)&&Number.isInteger(f.height) ? f.width*f.height : 0;
    const size=byteLength(encoded),n=sequence.frames.length;
    const samples=state.samples+count,bytes=state.bytes+size+(n?1:0);
    if(n&&(n>=limits.frames||samples>limits.samples||bytes>limits.bytes)) {
      // Require a successful retry on the next base before asking callers
      // to close this window. Invalid data never induces a rollover.
      reconstructSiteCapture(state.report.world,{...initial,frames:[f]});
      throw Object.assign(Error('Capture window full. Save checkpoint() and retry this frame.'),
        {code:'capture_window_full'});
    }
    const next={...sequence,frames:[...sequence.frames,f]};
    const report=reconstructSiteCapture(world,next);
    const detached=structuredClone(report);
    state={world,sequence:next,report,samples,bytes};
    previous=f.timeMs;
    return detached;
  }
  return {push,snapshot,checkpoint};
}

// The checksum detects accidental edits only. Check against the original
// evidence with verifySiteCapture before accepting a third-party report.
export function exportSiteCaptureScene(value) {
  const {reportSha256,...r}=JSON.parse(canonical(value));
  assert(r.schema==='brainsnn.site-capture-report.v1' && hash(r)===reportSha256,
    'Invalid capture report digest.');
  assert(Array.isArray(r.objects)&&r.objects.length>0&&r.objects.length<=LIMITS.objects,
    'No captured objects to export.');
  const validId=id=>typeof id==='string' && /^[A-Za-z0-9_-]{1,80}$/.test(id);
  const used=new Set(r.objects.map(o=>o.id).filter(validId));
  const objects=r.objects.map((o,index)=>{
    const {vertices,triangles}=o.mesh;
    const min=[Infinity,Infinity,Infinity],max=min.map(()=>-Infinity);
    vertices.forEach((v,i)=>{
      assert(Number.isFinite(v),'Invalid mesh coordinate.');
      const j=i%3;
      min[j]=Math.min(min[j],v);max[j]=Math.max(max[j],v);
    });
    const position=min.map((a,i)=>(a+max[i])*.5);
    const {color,metalness,roughness}=o.material;
    let id=o.id;
    if(!validId(id)){
      let serial=index;
      do{id='track-'+(++serial);}while(used.has(id));
      used.add(id);
    }
    return {id,name:'Capture '+(index+1)+' / '+o.status,
      size:min.map((a,i)=>Math.max(.005,max[i]-a)),position,rotation:[0,0,0,1],
      geometry:{type:'mesh',vertices:vertices.map((v,i)=>v-position[i%3]),triangles},
      material:{color,metalness,roughness},physics:{fixed:true,mass:1,friction:.5,restitution:0},
      source:{kind:'capture',sha256:r.sourceSha256,
        ref:'Unreviewed '+r.source+' / '+o.status+' / inferred walls and underside / illustrative contact properties'}};
  });
  return validateScene({schema:SCENE_SCHEMA,title:'Capture / last sightings and inferred surfaces',
    units:'m',frame,objects});
}

export function exportSiteCaptureOBJ(report) {
  const scene=exportSiteCaptureScene(report);
  const lines=['# BrainSNN capture / unreviewed, metres, Y-up. Inferred walls and bases.'];
  let base=1;
  for(const o of scene.objects){
    const {vertices,triangles}=o.geometry;
    lines.push('o '+o.id,'# appearance estimate '+o.material.color);
    for(let i=0;i<vertices.length;i+=3)
      lines.push('v '+o.position.map((p,j)=>rounded(p+vertices[i+j])).join(' '));
    for(let i=0;i<triangles.length;i+=3)
      lines.push('f '+triangles.slice(i,i+3).map(v=>base+v).join(' '));
    base+=vertices.length/3;
  }
  return lines.join('\n')+'\n';
}

/** Authored downward-facing camera. One stepped object moves, a second
 * leaves the image, and a third comes into view. Depth has no instance IDs. */
export function sampleSiteCapture(base) {
  const world=sourceWorld(JSON.parse(canonical(base)));
  const width=26,height=16;
  const pitch=Math.min(.095,world.width/50,world.depth/42);
  const fx=2/pitch;
  const tx=world.width*.5,tz=world.depth*.7;
  const frames=[0,1,2].map(k=>{
    const depthM=[],rgb=[];
    for(let v=0;v<height;v++)for(let u=0;u<width;u++) {
      const top=u>=3+2*k&&u<9+2*k&&v>=4&&v<10;
      const rear=u>=18&&u<=22&&v>1&&v<=5&&k<2;
      const front=u>=19&&u<=24&&v>=10&&v<=14&&k>0;
      depthM.push(top?(v<=6?1.85:2):rear?2.1:front?2.25:3);
      rgb.push(...(top?[180,115,55]:rear?[90,110,160]:front?[155,158,162]:[72,72,72]));
    }
    return {timeMs:k*500,width,height,fx,fy:fx,cx:12.5,cy:7.5,
      cameraToWorld:[1,0,0,tx,0,0,-1,3,0,1,0,tz,0,0,0,1],depthM,rgb};
  });
  return {schema,units:'m',frame,source:'authored-example',cellM:Math.max(.03,pitch*1.2),frames};
}
