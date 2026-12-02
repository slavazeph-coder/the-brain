/** Local design overlays on an immutable building snapshot. Checks use conservative
 * world-axis-aligned envelopes; they do not infer fittings, sizing or building codes. */
import {sha256} from './operational-twin.mjs';
import {currentInventory,validatePrior} from './asbuilt-core.mjs';

export const COORDINATION_SCHEMA='brainsnn.trade-coordination.v1';
export const TRADES={hvac:{label:'HVAC',color:'#f2ae59'},water:{label:'Water',color:'#58b9ef'},drainage:{label:'Drainage',color:'#aa8a67'},power:{label:'Power',color:'#df7fba'},lighting:{label:'Lighting',color:'#e3d965'},gas:{label:'Gas',color:'#b2a0ef'},pool:{label:'Pool',color:'#5ed0bf'},fire:{label:'Fire protection',color:'#ef7974'}};
export const LIMITS={obstacles:512,routes:48,points:25,segments:384,bytes:2*1024*1024,search:16000};
const EPS=1e-7;
const fail=message=>{throw Error(message);};
const text=(v,max=160,empty=false)=>{if(typeof v!=='string'||v.length>max||(!empty&&!v.trim())||/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/u.test(v))fail('Use bounded plain text.');return v;};
const number=(v,min,max)=>{if(typeof v!=='number'||!Number.isFinite(v)||v<min||v>max)fail(`Use a finite number from ${min} to ${max}.`);return v;};
const point=v=>{if(!Array.isArray(v)||v.length!==3)fail('Use an X, Y, Z point in metres.');return v.map(n=>number(n,-1e7,1e7));};
const id=v=>{if(typeof v!=='string'||!/^[a-zA-Z0-9_$.-]{1,80}$/.test(v))fail('Use a short unique identifier.');return v;};
const hash=v=>{if(typeof v!=='string'||!/^[a-f0-9]{64}$/.test(v))fail('An exact source SHA-256 is required.');return v;};
const list=(v,max)=>{if(!Array.isArray(v)||v.length>max)fail(`Use at most ${max} items.`);return v;};
const equal=(a,b)=>Array.isArray(a)&&Array.isArray(b)&&a.length===3&&b.length===3&&a.every((n,i)=>Math.abs(n-b[i])<EPS);
const distance=(a,b)=>Math.hypot(...a.map((n,i)=>n-b[i]));
const box=v=>{if(!v)fail('Supply model bounds.');const min=point(v.min),max=point(v.max);if(max.some((n,i)=>n<=min[i]))fail('Bounds need a positive size on every axis.');return {min,max};};
const unique=rows=>new Set(rows.map(r=>r.id)).size===rows.length;
const expand=(b,amount)=>({min:b.min.map((v,i)=>v-(Array.isArray(amount)?amount[i]:amount)),max:b.max.map((v,i)=>v+(Array.isArray(amount)?amount[i]:amount))});
const overlaps=(a,b)=>a.min.every((v,i)=>Math.min(a.max[i],b.max[i])-Math.max(v,b.min[i])>EPS);
const contained=(a,b)=>a.min.every((v,i)=>v>=b.min[i]-EPS&&a.max[i]<=b.max[i]+EPS);
const midpoint=(a,b)=>a.map((v,i)=>(v+b[i])/2);
const intersectionPoint=(a,b)=>a.min.map((v,i)=>(Math.max(v,b.min[i])+Math.min(a.max[i],b.max[i]))/2);
export const routeLength=route=>route.points.slice(1).reduce((sum,p,i)=>sum+distance(route.points[i],p),0);

export function normalizeCoordination(value){
  if(value?.schema!==COORDINATION_SCHEMA)fail('Open a BrainSNN trade coordination model.');
  if(new TextEncoder().encode(JSON.stringify(value)).length>LIMITS.bytes)fail('Coordination model exceeds 2 MiB.');
  const source=value.source;
  if(!source||!['authored','world-map','compiled-scene','ifc'].includes(source.kind)||source.units!=='m'||source.coordinateFrame!=='right-handed-y-up')fail('Use a metric Y-up building snapshot.');
  const bounds=box(value.bounds);
  if(bounds.max.some((v,i)=>v-bounds.min[i]>300))fail('Use a building slice no larger than 300 m on each axis.');
  const obstacles=list(value.obstacles,LIMITS.obstacles).map(o=>({id:id(o.id),name:text(o.name),...box(o),...(o.ifcGlobalId?{ifcGlobalId:/^[0-3][0-9A-Za-z_$]{21}$/.test(o.ifcGlobalId)?o.ifcGlobalId:fail('Invalid original IFC GlobalId.')}:{})}));
  const routes=list(value.routes,LIMITS.routes).map(r=>{
    if(!Object.hasOwn(TRADES,r.trade))fail('Choose a supported trade.');
    const points=list(r.points,LIMITS.points).map(point);
    if(points.length<2||points.some((p,i)=>i>0&&distance(p,points[i-1])<.001))fail('Use two or more route points, at least 1 mm apart.');
    if(typeof r.locked!=='boolean')fail('Declare whether a route is locked.');
    return {id:id(r.id),name:text(r.name),trade:r.trade,points,width:number(r.width,.01,3),height:number(r.height,.01,3),clearance:number(r.clearance,0,3),locked:r.locked,unitCost:r.unitCost===null?null:number(r.unitCost,0,1e7)};
  });
  if(!unique([...obstacles,...routes]))fail('Route and model component identifiers must be unique.');
  if(routes.reduce((sum,r)=>sum+r.points.length-1,0)>LIMITS.segments)fail('Use at most 384 route segments.');
  if(!/^[A-Z]{3}$/.test(value.currency))fail('Use a three-letter currency such as CAD.');
  const review=value.review??{};
  return {schema:COORDINATION_SCHEMA,name:text(value.name),source:{kind:source.kind,name:text(source.name),sha256:hash(source.sha256),revision:number(source.revision??0,0,1e6),units:'m',coordinateFrame:'right-handed-y-up',scaleStatus:text(source.scaleStatus,240)},bounds,obstacles,routes,currency:value.currency,review:{jurisdiction:text(review.jurisdiction??'',160,true),codeEdition:text(review.codeEdition??'',240,true),reviewer:text(review.reviewer??'',160,true),notes:text(review.notes??'',3000,true)}};
}

/** End caps and diagonal segments intentionally use conservative AABBs. */
export function routeSegments(route){
  return route.points.slice(1).map((end,i)=>{
    const start=route.points[i],half=[route.width/2,route.height/2,route.width/2];
    return {index:i,start,end,min:start.map((v,k)=>Math.min(v,end[k])-half[k]),max:start.map((v,k)=>Math.max(v,end[k])+half[k])};
  });
}

export function checkCoordination(input){
  const model=normalizeCoordination(input),issues=[],segments=new Map(model.routes.map(r=>[r.id,routeSegments(r)]));
  const issue=(route,other,kind,a,b,otherType)=>({id:`${kind}:${route.id}:${other.id}`,kind,routeId:route.id,otherId:other.id,otherType,trade:route.trade,...(other.trade?{otherTrade:other.trade}:{}),point:b?intersectionPoint(kind==='clearance'?expand(a,Math.max(route.clearance,other.clearance??0)):a,b):midpoint(a.start,a.end),message:kind==='outside-bounds'?`${route.name} extends beyond the review volume.`:`${route.name} ${kind==='clearance'?'has insufficient entered clearance from':'intersects the envelope of'} ${other.name}.`,status:'open'});
  const compare=(route,other,boxes,otherType)=>{
    let soft=null,hard=null;
    for(const a of segments.get(route.id))for(const b of boxes){
      if(overlaps(a,b)){hard=issue(route,other,'hard-clash',a,b,otherType);break;}
      if(!soft&&overlaps(expand(a,Math.max(route.clearance,other.clearance??0)),b))soft=issue(route,other,'clearance',a,b,otherType);
    }
    if(hard||soft)issues.push(hard??soft);
  };
  for(let i=0;i<model.routes.length;i++){
    const route=model.routes[i],parts=segments.get(route.id);
    const outside=parts.find(p=>!contained(expand(p,route.clearance),model.bounds));
    if(outside)issues.push(issue(route,{id:'review-volume'},'outside-bounds',outside,null,'boundary'));
    for(const obstacle of model.obstacles)compare(route,obstacle,[obstacle],'obstacle');
    for(const other of model.routes.slice(i+1))compare(route,other,segments.get(other.id),'route');
    let self=null;
    for(let a=0;a<parts.length-1;a++){
      const u=parts[a].end.map((v,k)=>v-parts[a].start[k]),v=parts[a+1].end.map((n,k)=>n-parts[a+1].start[k]);
      const cross=[u[1]*v[2]-u[2]*v[1],u[2]*v[0]-u[0]*v[2],u[0]*v[1]-u[1]*v[0]];
      if(u.reduce((sum,n,k)=>sum+n*v[k],0)<0&&Math.hypot(...cross)<EPS*Math.hypot(...u)*Math.hypot(...v))self=issue(route,route,'self-clash',parts[a],parts[a+1],'route');
    }
    for(let a=0;a<parts.length;a++)for(let b=a+2;b<parts.length;b++)if(overlaps(parts[a],parts[b]))self=issue(route,route,'self-clash',parts[a],parts[b],'route');
    if(self)issues.push(self);
  }
  const routes=model.routes.map(r=>({id:r.id,trade:r.trade,length:routeLength(r),bends:r.points.length-2,unitCost:r.unitCost,totalCost:r.unitCost===null?null:routeLength(r)*r.unitCost}));
  const hardClashes=issues.filter(i=>['hard-clash','self-clash'].includes(i.kind)).length,clearanceIssues=issues.filter(i=>i.kind==='clearance').length;
  const checks=[
    {id:'geometry',status:issues.length?'fail':model.routes.length?'pass':'needs-review',message:issues.length?`${issues.length} open envelope or clearance issues.`:model.routes.length?'No conflicts found in the represented envelopes.':'Add trade routes before checking geometry.'},
    {id:'dimensions',status:'needs-review',message:`Verify building dimensions, openings and omitted services. Scale: ${model.source.scaleStatus}.`},
    {id:'system-design',status:'needs-review',message:'Review capacities, pressure losses, sizing, electrical protection, drainage fall, fire coverage, fittings and maintenance access.'},
    {id:'building-codes',status:'needs-review',message:model.review.jurisdiction&&model.review.codeEdition?`Review ${model.review.codeEdition} for ${model.review.jurisdiction} with a qualified designer.`:'Enter jurisdiction and applicable code editions for the designer’s review.'},
  ];
  return {schema:'brainsnn.trade-review.v1',issues,routes,checks,totals:{hardClashes,clearanceIssues,openIssues:issues.length,routeLength:routes.reduce((s,r)=>s+r.length,0),pricedTotal:routes.reduce((s,r)=>s+(r.totalCost??0),0),unpricedRoutes:routes.filter(r=>r.totalCost===null).length},codeCompliance:'not-assessed',sourceSha256:model.source.sha256};
}

const snapshot=(name,kind,sourceName,sourceSha256,obstacles,bounds,revision=0,scaleStatus='User-entered; independent review required')=>normalizeCoordination({schema:COORDINATION_SCHEMA,name,source:{kind,name:sourceName,sha256:sourceSha256,revision,units:'m',coordinateFrame:'right-handed-y-up',scaleStatus},bounds,obstacles,routes:[],currency:'CAD',review:{}});
export async function coordinationFromWorld(world,{height=3}={}){
  world=structuredClone(world);
  if(world?.schema!=='brainsnn.world.v1'||!Array.isArray(world.objects))fail('Open a floor map in the shared workspace first.');
  number(world.width,1,300);number(world.depth,1,300);number(height,1,30);
  if(world.floor)fail('Polygon floor maps need a compiled building slice or IFC; a rectangular extent must not replace the original boundary.');
  const obstacles=world.objects.map(o=>({id:o.id,name:o.name,min:[o.x,0,o.z],max:[o.x+o.w,['unknown','no-go','nogo'].includes(o.kind)?height:o.h,o.z+o.d]}));
  return snapshot(world.name+' · trade review','world-map',world.name,await sha256(JSON.stringify(world)),obstacles,{min:[0,0,0],max:[world.width,height,world.depth]},0,world.provenance==='authored'?'Authored example dimensions':world.provenance==='generated'?'Generated; unverified':world.scaleReviewed?'User reviewed; no independent verification retained':'User-entered; unverified');
}
function enclosing(obstacles){
  if(!obstacles.length)fail('The source needs represented building components.');
  const min=[0,1,2].map(i=>Math.min(...obstacles.map(o=>o.min[i]))),max=[0,1,2].map(i=>Math.max(...obstacles.map(o=>o.max[i])));
  return {min,max:max.map((n,i)=>Math.max(n,min[i]+.1))};
}
export function coordinationFromScene(scene,sourceSha256){
  const obstacles=currentInventory(scene,sourceSha256).filter(p=>p.min&&p.kind!=='opening').map(p=>({id:p.componentId,name:p.label,min:p.min,max:p.max}));
  // The compiler's shallow unknown-space display volumes do not establish free
  // space above them. Refuse incomplete coverage until the original model has
  // been reviewed; a building AABB cannot erase unknown cells.
  if(!Array.isArray(scene.unknown)||scene.unknown.length)fail('This compiled scene has unknown or unrecorded space. Review coverage and supply a complete model slice before coordinating services.');
  return snapshot(String(scene.source||'Compiled building').slice(0,120)+' · trade review','compiled-scene','scene.json',sourceSha256,obstacles,enclosing(obstacles),scene.componentGraph.revision,'Source-declared metric scale; independently verify');
}
export function coordinationFromIFC(input,name='building.ifc'){
  const prior=validatePrior(input);
  if(prior.skipped?.length)fail(`${prior.skipped.length} IFC elements have no preview geometry. Prepare a complete bounded model slice before coordination.`);
  if(prior.elements.some(e=>e.provenance==='unknown'))fail('This IFC contains unobserved space. Review coverage and provide a complete model slice before coordination.');
  const obstacles=prior.elements.filter(e=>e.ifcClass!=='IfcOpeningElement').map(e=>({id:e.globalId,name:e.name,min:e.min,max:e.max,ifcGlobalId:e.globalId}));
  return snapshot(name.slice(0,120)+' · trade review','ifc',name,prior.sourceSha256,obstacles,enclosing(obstacles),0,'Declared IFC units; geometry and openings require review');
}
export async function coordinationExample(){
  const obstacles=[{id:'beam-1',name:'Cross beam',min:[4.5,2.2,1],max:[5.1,2.8,6]}];
  const base=snapshot('Shared service bay · example','authored','Authored coordination example',await sha256(JSON.stringify(obstacles)),obstacles,{min:[0,0,0],max:[10,4,8]},0,'Authored example dimensions');
  base.routes=[
    {id:'duct-1',name:'Supply duct',trade:'hvac',points:[[1,2.5,3],[9,2.5,3]],width:.4,height:.3,clearance:.1,locked:false,unitCost:null},
    {id:'water-1',name:'Cold water',trade:'water',points:[[3,2.5,1],[3,2.5,7]],width:.08,height:.08,clearance:.1,locked:false,unitCost:null},
    {id:'power-1',name:'Cable tray',trade:'power',points:[[1,3.2,5],[9,3.2,5]],width:.2,height:.1,clearance:.1,locked:true,unitCost:null},
  ];
  return normalizeCoordination(base);
}

/** Bounded rectilinear search. All candidates are checked against every blocker.
 * Search coordinates are a bounded subset of obstacle faces; failure is explicitly
 * "no proposal within budget", never proof that no constructible route exists. */
export function proposeReroute(input,routeId,{maxVisited=LIMITS.search}={}){
  const model=normalizeCoordination(input),route=model.routes.find(r=>r.id===routeId);
  if(!route)fail('Select a route.');
  if(route.locked)fail('Unlock the route before requesting a proposal.');
  if(route.trade==='drainage')fail('Drainage routes need a reviewed continuous fall. Edit the points with your designer; automatic level rerouting is disabled.');
  number(maxVisited,1,LIMITS.search);
  const half=[route.width/2,route.height/2,route.width/2],margin=half.map(v=>v+route.clearance),limit={min:model.bounds.min.map((v,i)=>v+margin[i]),max:model.bounds.max.map((v,i)=>v-margin[i])};
  const start=route.points[0],end=route.points.at(-1);
  const blockers=[...model.obstacles.map(o=>expand(o,margin)),...model.routes.filter(r=>r.id!==routeId).flatMap(r=>routeSegments(r).map(s=>expand(s,half.map(v=>v+Math.max(route.clearance,r.clearance)))))];
  const pointBox=p=>({min:p,max:p});
  const edgeBox=(a,b)=>({min:a.map((v,i)=>Math.min(v,b[i])-EPS),max:a.map((v,i)=>Math.max(v,b[i])+EPS)});
  const blocked=(a,b)=>!contained(pointBox(a),limit)||!contained(pointBox(b),limit)||blockers.some(o=>overlaps(edgeBox(a,b),o));
  const result=(status,points=[],visited=0,reason='')=>({schema:'brainsnn.trade-proposal.v1',routeId,sourceModel:JSON.stringify(model),status,points,visited,reason,method:'bounded-rectilinear-search',endpointsPreserved:points.length?equal(points[0],start)&&equal(points.at(-1),end):true});
  if(blocked(start,start)||blocked(end,end))return result('unresolved',[],0,'An endpoint is blocked or its clearance extends outside the review volume. Move it explicitly before rerouting.');
  const directOrders=[[0,1,2],[0,2,1],[1,0,2],[1,2,0],[2,0,1],[2,1,0]];
  const candidates=[];
  for(const order of directOrders){let at=[...start];const path=[at];for(const axis of order){const next=[...at];next[axis]=end[axis];if(!equal(at,next)){path.push(next);at=next;}}if(path.slice(1).every((p,i)=>!blocked(path[i],p)))candidates.push(path);}
  const finish=(points,visited)=>{
    const changed=normalizeCoordination({...model,routes:model.routes.map(r=>r.id===routeId?{...r,points}:r)});
    const conflicts=checkCoordination(changed).issues.filter(i=>i.routeId===routeId||i.otherType==='route'&&i.otherId===routeId);
    if(conflicts.length)return result('unresolved',[],visited,'The candidate failed the complete envelope recheck.');
    return result('proposal',points,visited,'Endpoints preserved. Review fittings, system performance and access before accepting.');
  };
  for(const candidate of candidates.sort((a,b)=>a.length-b.length)){const completed=finish(candidate,0);if(completed.status==='proposal')return completed;}
  const near=[...blockers].sort((a,b)=>distance(midpoint(a.min,a.max),midpoint(start,end))-distance(midpoint(b.min,b.max),midpoint(start,end))).slice(0,20);
  const coords=[0,1,2].map(i=>[...new Set([limit.min[i],limit.max[i],start[i],end[i],...near.flatMap(b=>[b.min[i]-.002,b.max[i]+.002])].filter(v=>v>=limit.min[i]&&v<=limit.max[i]))].sort((a,b)=>a-b));
  // Prefer a single offset plane to a sequence of tiny steps. A centreline can
  // clear every other object while thick, non-adjacent elbows still overlap.
  // These candidates receive the complete self/envelope recheck before selection.
  const offsets=[];
  for(let axis=0;axis<3;axis++)for(const value of coords[axis])for(const order of directOrders){
    let at=[...start];const path=[at],up=[...start];up[axis]=value;if(!equal(at,up)){path.push(up);at=up;}
    for(const direction of order.filter(k=>k!==axis)){const next=[...at];next[direction]=end[direction];if(!equal(at,next)){path.push(next);at=next;}}
    if(!equal(at,end))path.push([...end]);
    if(path.length>1&&path.slice(1).every((p,i)=>!blocked(path[i],p)))offsets.push(path);
  }
  offsets.sort((a,b)=>routeLength({points:a})-routeLength({points:b})||a.length-b.length);
  for(const candidate of offsets){const completed=finish(candidate,0);if(completed.status==='proposal')return completed;}
  const index=p=>p.map((n,i)=>coords[i].indexOf(n)),key=indices=>indices.join(','),pos=indices=>indices.map((n,i)=>coords[i][n]);
  const initial=index(start),endKey=key(index(end)),initialKey=key(initial),cost=new Map([[initialKey,0]]),parents=new Map(),heap=[];
  const push=node=>{heap.push(node);let i=heap.length-1;while(i){const p=(i-1)>>1;if(heap[p].f<=node.f)break;heap[i]=heap[p];i=p;}heap[i]=node;};
  const pop=()=>{const first=heap[0],last=heap.pop();if(heap.length){let i=0;while(2*i+1<heap.length){let child=2*i+1;if(child+1<heap.length&&heap[child+1].f<heap[child].f)child++;if(heap[child].f>=last.f)break;heap[i]=heap[child];i=child;}heap[i]=last;}return first;};
  const heuristic=p=>p.reduce((s,v,i)=>s+Math.abs(v-end[i]),0);
  push({indices:initial,key:initialKey,g:0,f:heuristic(start)});let visited=0;
  while(heap.length&&visited<maxVisited){
    const node=pop();if(node.g!==cost.get(node.key))continue;visited++;
    if(node.key===endKey){const path=[];let at=node.key;while(at){path.push(pos(at.split(',').map(Number)));at=parents.get(at);}path.reverse();
      const simple=[path[0]];for(let i=1;i<path.length-1;i++){const a=simple.at(-1),b=path[i],c=path[i+1],sameAxis=[0,1,2].some(k=>[0,1,2].every(j=>j===k||Math.abs(a[j]-b[j])<EPS&&Math.abs(b[j]-c[j])<EPS));if(!sameAxis)simple.push(b);}simple.push(path.at(-1));
      if(simple.length>LIMITS.points)return result('unresolved',[],visited,'Candidate needs too many bends for this bounded tool.');return finish(simple,visited);
    }
    const from=pos(node.indices);
    for(let axis=0;axis<3;axis++)for(const step of [-1,1]){const next=[...node.indices];next[axis]+=step;if(next[axis]<0||next[axis]>=coords[axis].length)continue;const to=pos(next),nextKey=key(next),g=node.g+distance(from,to);if(g>=(cost.get(nextKey)??Infinity)-EPS||blocked(from,to))continue;cost.set(nextKey,g);parents.set(nextKey,node.key);push({indices:next,key:nextKey,g,f:g+heuristic(to)});}
  }
  return result('unresolved',[],visited,visited>=maxVisited?'Search budget reached. Change the route or review a smaller model slice.':'No clear candidate was found on the bounded search grid. Review the constraints manually.');
}

export function acceptReroute(input,proposal){
  const model=normalizeCoordination(input);
  if(proposal?.status!=='proposal'||proposal.sourceModel!==JSON.stringify(model))fail('This proposal belongs to an older model. Run the check again.');
  const route=model.routes.find(r=>r.id===proposal.routeId);
  if(route?.trade==='drainage')fail('Drainage proposals require a reviewed continuous fall and must be edited manually.');
  if(!route||route.locked||!equal(route.points[0],proposal.points?.[0]??[])||!equal(route.points.at(-1),proposal.points?.at(-1)??[]))fail('Proposal must preserve the selected route and both endpoints.');
  const next=normalizeCoordination({...model,routes:model.routes.map(r=>r.id===route.id?{...r,points:proposal.points}:r)});
  if(checkCoordination(next).issues.some(i=>i.routeId===route.id||i.otherType==='route'&&i.otherId===route.id))fail('Proposal has conflicts. Check the current model again.');
  return next;
}

export function coordinationParts(input,{proposal=null}={}){
  const model=normalizeCoordination(input),parts=model.obstacles.map(o=>({componentId:`obstacle:${o.id}`,label:o.name,sourceName:o.name,centre:midpoint(o.min,o.max),size:o.max.map((v,i)=>v-o.min[i]),yaw:0,floor:false,color:'#657b91'}));
  const routes=proposal?.status==='proposal'?model.routes.map(r=>r.id===proposal.routeId?{...r,points:proposal.points}:r):model.routes;
  for(const route of routes)for(const segment of routeSegments(route))parts.push({componentId:`route:${route.id}:${segment.index}`,routeId:route.id,label:route.name,sourceName:route.name,centre:midpoint(segment.min,segment.max),size:segment.max.map((v,i)=>v-segment.min[i]),yaw:0,floor:false,color:TRADES[route.trade].color});
  const centre=midpoint(model.bounds.min,model.bounds.max),span=Math.max(...model.bounds.max.map((n,i)=>n-model.bounds.min[i]),1);
  return {parts,frame:{min:model.bounds.min,max:model.bounds.max,centre,span}};
}
