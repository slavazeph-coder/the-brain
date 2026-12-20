/** Editable Object Studio solids in the original camera solve's Y-up frame.
 * Structural parts are static estimates. Every aperture is an actual void. */
import { normalizeWorld } from './core.mjs';
import { SCENE_SCHEMA, validateScene } from './object-scene.mjs';
import { spatialEngineCanonical, spatialEngineHash } from './spatial-engine.mjs';

const check=(ok,message)=>{if(!ok)throw Error(message);};
const between=(n,lo,hi)=>Number.isFinite(n)&&n>=lo&&n<=hi;
const orient=(a,b,c)=>(b.x-a.x)*(c.z-a.z)-(b.z-a.z)*(c.x-a.x);
const epsilon=1e-10;

// Ear clipping retains concavities and boundary vertices used by adjacent
// panels. A vertex on a proposed diagonal also prevents cutting that ear.
function triangulate(path) {
  const ring=path.map((_,i)=>i), triangles=[];
  while(ring.length>2){
    const n=ring.length;
    const ear=ring.findIndex((b,i)=>{
      const a=ring[(i+n-1)%n], c=ring[(i+1)%n];
      if(orient(path[a],path[b],path[c])<=epsilon)return false;
      return !ring.some(k=>k!==a&&k!==b&&k!==c&&
        orient(path[a],path[b],path[k])>=-epsilon&&
        orient(path[b],path[c],path[k])>=-epsilon&&
        orient(path[c],path[a],path[k])>=-epsilon);
    });
    check(ear>=0,'Check the floor winding, wall joins and corner positions.');
    triangles.push([ring[(ear+n-1)%n],ring[ear],ring[(ear+1)%n]]);
    ring.splice(ear,1);
  }
  return triangles;
}

function solid(path,lo,hi) {
  const xs=path.map(p=>p.x),zs=path.map(p=>p.z),n=path.length;
  const [left,right,back,front]=[Math.min(...xs),Math.max(...xs),Math.min(...zs),Math.max(...zs)];
  const position=[(left+right)/2,(lo+hi)/2,(back+front)/2];
  const vertices=[lo,hi].flatMap(y=>path.flatMap(p=>[p.x-position[0],y-position[1],p.z-position[2]]));
  const triangles=[];
  // Positive XZ winding points down in a right-handed Y-up frame.
  for(const [a,b,c] of triangulate(path))triangles.push(a,b,c,n+c,n+b,n+a);
  for(let i=0;i<n;i++) {
    const j=(i+1)%n;
    triangles.push(i,i+n,j+n, i,j+n,j);
  }
  return {position,size:[right-left,hi-lo,front-back],geometry:{type:'mesh',vertices,triangles}};
}

function wallPieces({outline,openings,heightM,thicknessM},emit) {
  const n=outline.length;
  const edges=outline.map((p,i)=>{
    const q=outline[(i+1)%n],x=q.x-p.x,z=q.z-p.z,length=Math.hypot(x,z);
    check(length>=.099999,'Invalid wall span.');
    return {p,length,x:x/length,z:z/length};
  });
  // Maintain the measured inside line. Joins on the outside face meet at
  // the intersection of the offset walls, bounded at acute corners.
  function miter(i,axis) {
    const a=edges[(i+n-1)%n],b=edges[i];
    const shift=thicknessM*((a.z+b.z)*axis.x-(a.x+b.x)*axis.z)/Math.max(1e-8,1+a.x*b.x+a.z*b.z);
    return Math.abs(shift)<=4*thicknessM?shift:0;
  }
  for(const [i,axis] of edges.entries()){
    const {p,x,z,length}=axis;
    const cuts=openings.filter(o=>o.wall===i).sort((a,b)=>a.offsetM-b.offsetM);
    let start=miter(i,axis),end=length+miter((i+1)%n,axis);
    const last=cuts.at(-1);
    if(start>=(cuts[0]?.offsetM??length)-1e-6 ||
       end<=(last?last.offsetM+last.widthM:0)+1e-6 || end<=start+1e-6) {
      start=0;end=length;
    }
    let segment=0;
    const point=(u,t)=>({x:p.x+x*u+z*t,z:p.z+z*u-x*t});
    function panel(a,b,lo,hi,part){
      const path=[point(a,0),point(a===0?start:a,thicknessM),
        point(b===length?end:b,thicknessM),point(b,0)];
      emit('wall-'+i+'-'+segment++, 'Wall '+(i+1)+' / '+part,solid(path,lo,hi));
    }
    let at=0;
    for(const o of cuts) {
      const {offsetM:a,widthM:w,sillM:s,heightM:h}=o;
      const b=a+w;
      check(between(a,at+.00999,length)&&between(w,.05,length)&&b<=length-.00999&&
        (s===0||between(s,.01,heightM))&&between(h,.02,heightM)&&s+h<=heightM-.00999,
        'Check opening bounds, headers and spacing.');
      panel(at,a,0,heightM,'Panel');
      if(s>0)panel(a,b,0,s,'Sill '+o.id);
      panel(a,b,s+h,heightM,'Header '+o.id);
      at=b;
    }
    panel(at,length,0,heightM,'Panel');
  }
}

export function exportPhoneRoomScene(report) {
  const {reportSha256,...body}=JSON.parse(spatialEngineCanonical(report));
  const {room,sourceSha256}=body;
  check(body.schema==='brainsnn.phone-room.report.v1'&&room&&
    typeof sourceSha256==='string'&&/^[a-f0-9]{64}$/.test(sourceSha256)&&
    spatialEngineHash(body)===reportSha256,'Use an intact phone room report.');
  const {outline,objects:items,openings,colors}=room;
  check(Array.isArray(outline)&&between(outline.length,3,32)&&
    outline.every(p=>between(p?.x,-200,200)&&between(p.z,-200,200))&&
    Array.isArray(openings)&&openings.length<=24&&
    openings.every(o=>Number.isInteger(o?.wall)&&o.wall>=0&&o.wall<outline.length&&['door','window'].includes(o.kind))&&
    Array.isArray(items)&&items.length<=32&&between(room.heightM,.5,20)&&between(room.thicknessM,.02,1),
    'Invalid room bounds or geometry counts.');
  // Reuse the site planner's simple-polygon test. The temporary translation
  // is only for validation. All editable objects use the original coordinates.
  const x0=Math.min(...outline.map(p=>p.x)), z0=Math.min(...outline.map(p=>p.z));
  normalizeWorld({schema:'brainsnn.world.v1',width:80,depth:80,objects:[],
    floor:outline.map(p=>[p.x-x0,p.z-z0])});
  const objects=[];
  function add(id,name,shape,color,roughness,note){
    objects.push({id,name,...shape,rotation:[0,0,0,1],material:{color,roughness,metalness:0},
      physics:{fixed:true,mass:1,friction:.5,restitution:0},
      source:{kind:'import',sha256:sourceSha256,ref:'Unreviewed phone room / '+note+' / illustrative contact settings'}});
  }
  add('floor','Floor',solid(outline,-.05,0),colors.floor,.56,'estimated floor / assumed 5 cm slab');
  wallPieces(room,(id,name,shape)=>add(id,name,shape,colors.wall,.82,'estimated wall / check height and thickness'));
  for(const {id,name,x,z,w,d,h,color,basis} of items) {
    check(typeof id==='string'&&/^[A-Za-z][A-Za-z0-9_-]{0,39}$/.test(id)&&
      [x,z].every(v=>between(v,-200,200))&&between(w,.02,80)&&between(d,.02,80)&&between(h,.02,room.heightM),
      'Invalid item dimensions or identity.');
    add('item-'+id,name,{position:[x+w/2,h/2,z+d/2],size:[w,h,d],geometry:{type:'box'}},
      color,.65,'estimated footprint / '+basis+' height');
  }
  return validateScene({schema:SCENE_SCHEMA,units:'m',frame:'right-handed-y-up',title:room.name,objects});
}
