/** Translate the compiler's signed-by-content room input to editable Y-up objects.
 * A digest checks consistency, not who surveyed or approved a layout. */
import {validateScene, halfExtents, SCENE_SCHEMA} from './object-scene.mjs';
import {FINISHES, finishMaterial, replaceFurniture} from './object-finishes.mjs';
import {normalizeWorld, routeWorld, ROBOTS} from './core.mjs';

const check = (condition, reason) => {if (!condition) throw Error(reason);};
const same = (a,b) => a===b || (a && b && typeof a==='object' && typeof b==='object' &&
  Array.isArray(a)===Array.isArray(b) && Object.keys(a).length===Object.keys(b).length &&
  Object.keys(a).every(k=>Object.hasOwn(b,k)&&same(a[k],b[k])));
const unplaced = row => row.provenance==='detected-unplaced' && row.centre===undefined;
const bounded = (v,lo,hi) => Number.isFinite(v) && v>=lo && v<=hi;
const triplet = v => Array.isArray(v) && v.length===3 && v.every(Number.isFinite);
const hash = v => typeof v==='string' && /^[a-f0-9]{64}$/.test(v);
const close = (a,b) => a.length===b.length && a.every((v,i)=>Math.abs(v-b[i])<1e-7);
export const component = id => id.split('_part_')[0];
export const floorRow = c => c.scene.objects.find(o=>o.name==='floor_observed');
export const isDoor = (c,id) => !!c && (c.scene.openings??[]).some(h=>h.kind==='door' && h.doorComponentId===id);
export const isStructure = (c,id) => c && (isDoor(c,id) || floorRow(c)?.componentId===id || c.scene.walls.some(w=>w.componentId===component(id)));
export function faceFor(c,obj) {
  if (!c) return obj.id==='floor'?'top':obj.id==='wall'?'+z':null;
  const f=floorRow(c);
  if (f?.componentId===obj.id) return 'top';
  const wall=c.scene.walls.find(w=>w.componentId===component(obj.id));
  if (!wall) return null;
  const target=wall.faceCentre ?? f.centre, a=(wall.yaw_degrees??0)*Math.PI/180;
  const side=(target[2]-wall.centre[2])*Math.cos(a)-(target[0]-wall.centre[0])*Math.sin(a);
  return side<0?'-z':'+z';
}

export async function verifyRoom(c) {
  const {binding:b,scene:s,sceneCanonical:canonical}=c??{};
  check(c?.schema==='brainsnn.room-input.v1' && b?.schema==='brainsnn.room-design.draft1' &&
    s?.schema==='brainsnn.scene.v1' && s.units==='m' && typeof canonical==='string' &&
    canonical.length<=16*1024**2 && hash(b.sceneSha256) && hash(b.sourceSha256) &&
    s.cloudPointsSha256===b.sourceSha256 && s.componentGraph?.sourceSha256===b.sourceSha256 &&
    Number.isSafeInteger(b.revision) && b.revision>=0 && b.revision===s.componentGraph.revision,
    'Use a metric room-input.json from the room compiler.');
  const bytes=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(canonical));
  const sha=Array.from(new Uint8Array(bytes),v=>v.toString(16).padStart(2,'0')).join('');
  check(b.sceneSha256===sha && same(JSON.parse(canonical),s),'Room input differs from its original scene. Export it again.');
  check(Array.isArray(s.walls) && Array.isArray(s.objects) && s.walls.length+s.objects.length<=160 &&
    Array.isArray(s.unknown) && s.unknown.length<=65536 && s.unknown.every(cell=>triplet(cell) && cell[2]>0) &&
    Number.isFinite(s.floor_y) && Array.isArray(s.openings??[]) && (s.openings??[]).length<=128,'Invalid room dimensions or element budget.');
  const ids=new Set();
  for(const row of [...s.walls,...s.objects]) {
    check(typeof row.componentId==='string' && /^[0-9a-f-]{36}$/.test(row.componentId) &&
      !ids.has(row.componentId) && ((s.objects.includes(row)&&unplaced(row)) || (triplet(row.centre) && triplet(row.size) && row.size.every(x=>bounded(x,.005,100)) &&
      bounded(row.yaw_degrees??0,-360,360))),'Use a room with unique, placed metric components only.');
    ids.add(row.componentId);
  }
  check(s.objects.filter(o=>o.name==='floor_observed').length===1 && !unplaced(floorRow(c)) && !floorRow(c).yaw_degrees,'A single aligned floor is required.');
  const walls=new Set(s.walls.map(o=>o.name));
  check(walls.size===s.walls.length && (s.openings??[]).every(h=>walls.has(h.hostWall)),'Check opening hosts.');
  for(const h of s.openings??[]) if(h.kind==='door'){
    check(typeof h.doorComponentId==='string' && /^[0-9a-f-]{36}$/.test(h.doorComponentId) &&
      !ids.has(h.doorComponentId),'A door must have a distinct component ID.');
    ids.add(h.doorComponentId);
  }
  return {schema:c.schema,sceneCanonical:canonical,scene:s,binding:{schema:b.schema,
    sceneSha256:sha,sourceSha256:b.sourceSha256,revision:b.revision}};
}

function cuts(s,row) {
  const [L,H]=row.size;
  const holes=(s.openings??[]).filter(h=>h.hostWall===row.name).map(h=>{
    const x=h.offsetMeters,y=h.sillMeters,w=h.widthMeters,v=h.heightMeters;
    check(bounded(x,0,L) && bounded(y,0,H) && bounded(w,.005,L) && bounded(v,.005,H) &&
      x+w<=L+1e-8 && y+v<=H+1e-8 && (!h.hostComponentId || h.hostComponentId===row.componentId),
      'An opening exceeds the host wall.');
    return {x,y,end:x+w,top:y+v};
  });
  const xs=[...new Set([0,L,...holes.flatMap(h=>[h.x,h.end])])].sort((a,b)=>a-b);
  const pieces=[];
  for(let i=1;i<xs.length;i++){
    const a=xs[i-1],b=xs[i];let y=0;
    if(b-a<1e-8) continue;
    for(const hole of holes.filter(h=>h.x<b && h.end>a).sort((u,v)=>u.y-v.y)){
      check(y<=hole.y+1e-8,'Overlapping wall openings.');
      if(hole.y>y+1e-8) pieces.push([a,b,y,hole.y]);
      y=hole.top;
    }
    if(y<H-1e-8) pieces.push([a,b,y,H]);
  }
  check(pieces.length,'No wall face remains.');
  return pieces;
}

export function roomScene(c) {
  const {scene:s,binding}=c,objects=[];
  const append=(row,id,position,size,name,color)=>{
    const yaw=-(row.yaw_degrees??0)*Math.PI/360;
    objects.push({id,position:[position[0],position[1]-s.floor_y,position[2]],size,
      name:String(name).slice(0,100),rotation:[0,Math.sin(yaw),0,Math.cos(yaw)],
      geometry:{type:'box'},material:{color,metalness:0,roughness:.8},
      physics:{fixed:true,mass:5,friction:.55,restitution:.05},
      source:{kind:'import',ref:row.name,sha256:binding.sourceSha256}});
    check(objects.length<=160,'This room needs more than 160 parts. Split it into smaller spaces.');
  };
  for(const row of s.objects) {
    if(unplaced(row))continue;
    const floor=row.name==='floor_observed';
    append(row,row.componentId,row.centre,row.size,floor?'Floor':row.label||row.name,
      floor?'#bbb4a7':/sofa/i.test(row.label)?'#dad4c5':'#ae8260');
  }
  for(const wall of s.walls){
    const strips=cuts(s,wall),yaw=(wall.yaw_degrees??0)*Math.PI/180;
    const [L,H,T]=wall.size,[cx,cy,cz]=wall.centre;
    strips.forEach(([a,b,y,t],i)=>{
      const mid=(a+b-L)/2,id=wall.componentId+(strips.length>1?'_part_'+i:'');
      append(wall,id,[cx+mid*Math.cos(yaw),cy+(y+t-H)/2,cz+mid*Math.sin(yaw)],
        [b-a,t-y,T],wall.label==='wall'?wall.name:wall.label||wall.name,'#e9e1cf');
    });
    for(const h of s.openings??[]){
      if(h.kind!=='door' || h.hostWall!==wall.name)continue;
      const mid=h.offsetMeters+(h.widthMeters-L)/2;
      const y=cy+h.sillMeters+(h.heightMeters-H)/2;
      append({...wall,name:'door_'+h.id},h.doorComponentId,[cx+mid*Math.cos(yaw),y,cz+mid*Math.sin(yaw)],
        [h.widthMeters,h.heightMeters,Math.min(.05,T)],'Closed door '+h.id,'#8d654a');
    }
  }
  return validateScene({schema:SCENE_SCHEMA,units:'m',frame:'right-handed-y-up',title:'Room design · revision '+binding.revision,objects});
}

export async function readRoom(raw) {
  if (raw?.schema==='brainsnn.scene.v1') throw Error('Use the compiler’s room-input.json for this scene. It binds the edit to the original revision.');
  if (raw?.schema!=='brainsnn.room-input.v1' && !raw?.roomDesign) return null;
  const context=await verifyRoom(raw.roomDesign??raw),original=roomScene(context);
  const scene=raw.roomDesign?validateScene(raw):original;
  return {scene,context,original};
}

export function roomDraft(c,scene) {
  const source=roomScene(c),byId=new Map(scene.objects.map(o=>[o.id,o])),edits=[],walls=new Map();
  const rows=new Map(c.scene.objects.map(o=>[o.componentId,o]));
  for(const before of source.objects){
    const id=before.id,o=byId.get(id),key=component(id),face=faceFor(c,before);
    byId.delete(id);
    if(isDoor(c,id)){
      check(same(o,before),'Keep the original closed door in the design. Save free edits as a studio scene.');
      continue;
    }
    if (face) {
      check(o && same(o.geometry,before.geometry) && close(o.position,before.position) && close(o.rotation,before.rotation)
        && same(o.size,before.size),'Keep the source structure fixed. Save free edits as a studio scene.');
      const m=o.material;
      if(walls.has(key)){
        check(same(walls.get(key),m),'Apply the same finish to all parts of the wall.');continue;
      }
      walls.set(key,m);
      if(!m.finish){check(same(m,before.material),'Select a named wall or floor finish for the compiler.');continue;}
      check(face==='top'?m.face==='top':['+z','-z'].includes(m.face),'Select one face of this component.');
      check(Object.hasOwn(FINISHES,m.finish) && m.angle<=180,'Choose a supported finish and an angle up to 180°.');
      const expected=finishMaterial(m.finish,m.face,m.scale,m.angle);
      check(['color','metalness','roughness'].every(k=>m[k]===expected[k]) &&
        (!m.substrate || same(m.substrate,before.material)), 'Save custom surface tints as a studio scene or reset the finish.');
      edits.push({op:'finish',componentId:face==='top'?'floor':key,face:m.face,materialId:m.finish,scale:m.scale,angle:m.angle});
      continue;
    }
    const movable=rows.get(id).kind==='separated'||rows.get(id).provenance==='detected';
    if(!o){check(movable,'Only placed furniture may be removed.');edits.push({op:'hide',componentId:id});continue;}
    const ref=o.assetId?replaceFurniture(before,o.assetId):before;
    check(same(o.size,ref.size) && same(o.geometry,ref.geometry) && same(o.material,ref.material),
      'Save custom furniture geometry or tints using Save scene. The compiler accepts catalogue replacements.');
    if(o.assetId){check(movable,'Fixed component.');edits.push({op:'replace',componentId:id,assetId:o.assetId,sizeMeters:o.size});}
    if(!close(o.position,ref.position)||!close(o.rotation,ref.rotation)){
      const [x,y,z,w]=o.rotation,translationMeters=o.position.map((v,i)=>+(v-ref.position[i]).toFixed(9));
      check(movable && Math.abs(x)+Math.abs(z)<1e-7 && translationMeters.every(v=>Math.abs(v)<=100),'Use planar rotation and translations within 100 m.');
      edits.push({op:'move',componentId:id,translationMeters,yawDegrees:-2*Math.atan2(y,w)*180/Math.PI || 0});
    }
  }
  check(!byId.size,'Save additional objects in a studio scene. The compiler only edits existing components.');
  check(edits.length<=32,'Use no more than 32 compiler operations at a time.');
  return {...c.binding,edits};
}

export function estimateFinishes(c,scene,waste=0,unitPrice=null) {
  check(bounded(waste,0,100) && (unitPrice===null||bounded(unitPrice,0,1e6)),'Check the waste and CAD per square metre.');
  const rows=new Map();
  for(const o of scene.objects){
    const face=faceFor(c,o);
    if(!face || !o.material.finish)continue;
    const id=component(o.id),key=id+'/'+o.material.finish;
    const row=rows.get(key)??{componentId:id,materialId:o.material.finish,areaM2:0};
    row.areaM2+=o.size[0]*o.size[face==='top'?2:1];rows.set(key,row);
  }
  const area=[...rows.values()].reduce((sum,row)=>sum+row.areaM2,0),order=area*(1+waste/100);
  return {schema:'brainsnn.finish-estimate.v1',binding:c?.binding??null,items:[...rows.values()],areaM2:area,
    wastePercent:waste,allowanceM2:order,blendedRateCADPerM2:unitPrice,materialsCAD:unitPrice===null?null:order*unitPrice,
    unknownCellCount:c?.scene.unknown.length??null,scope:'Modelled finishes, floor envelope including unseen areas. Excludes labour, coats and tax.',purchaseReady:false};
}

/** Only fixed, explicit commands. No inferred intent, cloud request or robot action. */
export function designBrief(c,scene,brief) {
  const clauses=brief.trim().toLowerCase().split(/\s*(?:,|\band\b|\n)\s*/);
  check(brief.length<=250 && clauses.length<=6,'Use up to six short edits.');
  let result=scene;
  for(const clause of clauses){
    const finish=clause.match(/^(?:paint |use )?(?:the )?(walls?|floor)(?: in)? ([a-z ]+)$/);
    const move=clause.match(/^move (?:the )?([a-z0-9_-]+) (\d{1,3}) cm (left|right|forward|back)$/);
    const swap=clause.match(/^replace (?:the )?([a-z0-9_-]+) with (?:a )?([a-z -]+)$/);
    check(finish||move||swap,'Try “walls sage, floor oak, move table 24 cm forward”.');
    const target=finish?null:(move||swap)[1], ids=result.objects.filter(o=>finish?
      (finish[1]==='floor'?faceFor(c,o)==='top':['+z','-z'].includes(faceFor(c,o))):
      (o.name.toLowerCase()===target||o.id===target)).map(o=>o.id);
    check(ids.length && (finish || ids.length===1),'Use a unique object name and a room with a known floor and walls.');
    result={...result, objects:result.objects.map(o=>{
      if(!ids.includes(o.id))return o;
      if(finish){
        const key=Object.keys(FINISHES).find(k=>FINISHES[k].label.toLowerCase()===finish[2]);
        check(key,'Choose a listed finish.');
        return {...o,material:{...finishMaterial(key,faceFor(c,o)),substrate:o.material.substrate??{
          color:o.material.color,metalness:o.material.metalness,roughness:o.material.roughness}}};
      }
      check(!faceFor(c,o) && !isDoor(c,o.id),'Keep floor, walls and doors fixed.');
      if(swap)return replaceFurniture(o,swap[2].replaceAll(' ','-'));
      const distance=Number(move[2])/100,dir=move[3],position=[...o.position];
      check(distance>0&&distance<=5,'Use a move from 1 to 500 cm.');
      position[dir==='left'||dir==='right'?0:2]+=distance*(['left','back'].includes(dir)?-1:1);
      return {...o,position};
    })};
  }
  return validateScene(result);
}

// The planner accepts only reviewed maps. Keep the source frame independent
// of moved objects and include every unknown cell, even after a removal.
export function proposalMap(c,scene,start,reviewed=false) {
  check(c && typeof reviewed==='boolean','Open a compiler room first.');
  check(!c.scene.objects.some(unplaced),'Resolve unplaced detections before reviewing routes.');
  const draft=roomDraft(c,scene),f=floorRow(c);
  const [width,,depth]=f.size,x0=f.centre[0]-width/2,z0=f.centre[2]-depth/2;
  const objects=[];
  const put=(name,x,z,w,d,kind='obstacle')=>{
    const a=Math.max(0,x-x0),b=Math.max(0,z-z0),u=Math.min(width,x-x0+w),v=Math.min(depth,z-z0+d);
    if (u<=a || v<=b) return;
    const W=Math.max(.02,u-a),D=Math.max(.02,v-b);
    objects.push({id:'room-'+objects.length,kind,name,x:Math.min(a,width-W),z:Math.min(b,depth-D),w:W,d:D});
  };
  // Keep the entire wall footprint blocked, including reference doors.
  for(const wall of c.scene.walls){
    const yaw=(wall.yaw_degrees??0)*Math.PI/180,s=Math.abs(Math.sin(yaw)),k=Math.abs(Math.cos(yaw));
    const [L,,T]=wall.size,w=k*L+s*T,d=s*L+k*T;
    put(wall.name,wall.centre[0]-w/2,wall.centre[2]-d/2,w,d);
  }
  for(const o of scene.objects){
    if(isStructure(c,o.id))continue;
    const [w,,d]=halfExtents(o);
    put(o.name,o.position[0]-w,o.position[2]-d,2*w,2*d);
  }
  // An object in the source can conceal obstacles. Its footprint remains
  // unavailable on a hypothetical layout until reviewed on a new capture.
  const moved=new Set(draft.edits.filter(e=>e.op!=='finish').map(e=>e.componentId));
  for(const o of roomScene(c).objects.filter(o=>moved.has(o.id))){
    const [w,,d]=halfExtents(o);
    put('Former footprint',o.position[0]-w,o.position[2]-d,2*w,2*d,'unknown');
  }
  const unseen=c.scene.unknown;
  // Group adjacent cells conservatively when a scan exceeds the object budget.
  // A group can block extra space. It never shrinks a cell.
  const budget=128-objects.length;
  check(budget>=0&&(!unseen.length||budget>0),'Too many obstacles for this planner. Review a smaller room.');
  const stride=Math.max(1,Math.ceil(unseen.length/Math.max(1,budget)));
  for(let i=0;i<unseen.length;i+=stride){
    let x=Infinity,z=Infinity,u=-Infinity,v=-Infinity;
    for(let j=i;j<Math.min(i+stride,unseen.length);j++){
      const [a,b,k]=unseen[j];x=Math.min(x,a);z=Math.min(z,b);u=Math.max(u,a+k);v=Math.max(v,b+k);
    }
    put('Unseen floor',x,z,u-x,v-z,'unknown');
  }
  return normalizeWorld({schema:'brainsnn.world.v1',width,depth,objects,start,provenance:'authored',
    name:'Proposed room layout',scaleReviewed:reviewed,mapReviewed:reviewed,
    geometrySource:{kind:'room-design',name:c.binding.sceneSha256,warnings:[
      'Simulation proposal only. Entire wall footprints and unseen floor are blocked.',
      'Unknown cells may be grouped into larger blocked regions. Check the actual layout on site.']}});
}

export function compareRoutes(c,scene,{start,goal,robot,reviewed}) {
  check(Object.hasOwn(ROBOTS,robot),'Select a robot.');
  check(reviewed===true,'Review the map, start, goal and scale for simulation first.');
  function run(state) {
    const world=proposalMap(c,state,start,reviewed);
    try {return {world,result:routeWorld(world,ROBOTS[robot],goal)};}
    catch(error){return {world,reason:error.message};}
  }
  return {schema:'brainsnn.room-routes.v1',binding:c.binding,robot,start,goal,
    original:run(roomScene(c)),proposed:run(scene),simulationOnly:true,physicalRobotValidated:false};
}
