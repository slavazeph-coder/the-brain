/** Explicit part inputs -> conservative box checks -> portable native simulation input.
 * No inferred part segmentation, trained SimNet++ model or physical certification.
 */
import {validateTwin,serializeTwin,sceneInventory,componentPoses,componentRestMatrix,multiply,sha256} from './operational-twin.mjs';

export const INTERACTIVE_LIMITS=Object.freeze({parts:128,joints:32,samples:33,findings:256});
const dot=(a,b)=>a.reduce((s,v,i)=>s+v*b[i],0);
const sub=(a,b)=>a.map((v,i)=>v-b[i]);
const cross=(a,b)=>[a[1]*b[2]-a[2]*b[1],a[2]*b[0]-a[0]*b[2],a[0]*b[1]-a[1]*b[0]];
const norm=a=>Math.hypot(...a);
const point=(m,p)=>[0,1,2].map(i=>m[i]*p[0]+m[4+i]*p[1]+m[8+i]*p[2]+m[12+i]);
const f=n=>Number(n.toFixed(10));
const xml=s=>String(s).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&apos;'}[c]));
// XML must preserve nonzero ranges and dimensions; display rounding is report-only.
const numbers=a=>a.map(n=>Object.is(n,-0)?'0':String(n)).join(' ');

function box(part,poses){
  const m=multiply(poses[part.componentId],componentRestMatrix(part));
  const axes=[0,1,2].map(i=>m.slice(i*4,i*4+3));
  const corners=[];
  for(const x of [-1,1])for(const y of [-1,1])for(const z of [-1,1])corners.push(point(m,[x*part.size[0]/2,y*part.size[1]/2,z*part.size[2]/2]));
  return {id:part.componentId,centre:point(m,[0,0,0]),axes,half:part.size.map(v=>v/2),corners};
}

/** Separating-axis test of oriented proxies, including all nine cross-product axes. */
export function proxyPenetration(a,b,tolerance=.001){
  const delta=sub(b.centre,a.centre);let depth=Infinity;
  for(const candidate of [...a.axes,...b.axes,...a.axes.flatMap(x=>b.axes.map(y=>cross(x,y)))]){
    const length=norm(candidate);if(length<1e-10)continue;
    const axis=candidate.map(v=>v/length);
    const extent=p=>p.axes.reduce((s,d,i)=>s+Math.abs(dot(axis,d))*p.half[i],0);
    const overlap=extent(a)+extent(b)-Math.abs(dot(delta,axis));
    if(overlap<=tolerance)return null;
    depth=Math.min(depth,overlap);
  }
  return Number.isFinite(depth)?f(depth):null;
}

function collisions(boxes){
  const rows=[];let total=0;
  for(let i=0;i<boxes.length;i++)for(let j=i+1;j<boxes.length;j++){
    const depth=proxyPenetration(boxes[i],boxes[j]);
    if(depth!==null){total++;if(rows.length<INTERACTIVE_LIMITS.findings)rows.push({a:boxes[i].id,b:boxes[j].id,proxyDepthMeters:depth});}
  }
  return {total,rows,truncated:total>rows.length};
}

function convexHull(points){
  const rows=[...new Map(points.map(p=>[p.join(','),p])).values()].sort((a,b)=>a[0]-b[0]||a[1]-b[1]);
  const turn=(a,b,c)=>(b[0]-a[0])*(c[1]-a[1])-(b[1]-a[1])*(c[0]-a[0]);
  const half=items=>{const out=[];for(const p of items){while(out.length>1&&turn(out.at(-2),out.at(-1),p)<=0)out.pop();out.push(p);}return out;};
  return [...half(rows).slice(0,-1),...half([...rows].reverse()).slice(0,-1)];
}
function pointInside(p,polygon,tolerance=1e-8){
  return polygon.length>=3&&polygon.every((a,i)=>{const b=polygon[(i+1)%polygon.length];return (b[0]-a[0])*(p[1]-a[1])-(b[1]-a[1])*(p[0]-a[0])>=-tolerance;});
}
function contactPolygon(subject,clip){
  let polygon=subject;
  for(let i=0;i<clip.length&&polygon.length;i++){
    const a=clip[i],b=clip[(i+1)%clip.length],side=p=>(b[0]-a[0])*(p[1]-a[1])-(b[1]-a[1])*(p[0]-a[0]);
    const input=polygon;polygon=[];
    for(let j=0;j<input.length;j++){
      const p=input[j],q=input[(j+1)%input.length],sp=side(p),sq=side(q);
      if(sp>=-1e-10)polygon.push(p);
      if((sp>=0)!==(sq>=0)){const t=sp/(sp-sq);polygon.push([p[0]+t*(q[0]-p[0]),p[1]+t*(q[1]-p[1])]);}
    }
  }
  return polygon;
}
const polygonArea=poly=>Math.abs(poly.reduce((s,p,i)=>{const q=poly[(i+1)%poly.length];return s+p[0]*q[1]-q[0]*p[1];},0))/2;

function checkSupport(relation,byBox,twin){
  const child=byBox.get(relation.componentId),support=byBox.get(relation.supportComponentId);
  // Tilted proxy faces are deliberately unknown: a footprint alone cannot prove their contact patch.
  const upright=b=>Math.abs(dot(b.axes[1],[0,1,0]))>1-1e-8;
  if(!upright(child)||!upright(support))return {...relation,status:'unknown',reason:'Tilted supports require a native contact test.'};
  const childBottom=Math.min(...child.corners.map(p=>p[1])),supportTop=Math.max(...support.corners.map(p=>p[1]));
  const gap=childBottom-supportTop;
  const footprint=convexHull(support.corners.map(p=>[p[0],p[2]]));
  const contact=contactPolygon(convexHull(child.corners.map(p=>[p[0],p[2]])),footprint),area=polygonArea(contact);
  const descendants=new Set([child.id]);let changed=true;
  while(changed){changed=false;for(const a of twin.assets)if(descendants.has(a.parentComponentId)&&!descendants.has(a.componentId)){descendants.add(a.componentId);changed=true;}}
  const massParts=[...descendants].map(id=>({box:byBox.get(id),mass:twin.physics?.parts.find(p=>p.componentId===id)?.mass.value}));
  if(massParts.some(p=>!p.box||!(p.mass>0)))return {...relation,status:'unknown',gapMeters:f(gap),reason:'Assembly mass or bounded geometry is missing.'};
  const mass=massParts.reduce((s,p)=>s+p.mass,0),com=[0,1,2].map(i=>massParts.reduce((s,p)=>s+p.mass*p.box.centre[i],0)/mass);
  const inside=area>1e-10&&pointInside([com[0],com[2]],contact);
  return {...relation,status:Math.abs(gap)<=.005&&inside?'proxy-supported':'review-required',gapMeters:f(gap),contactAreaSquareMeters:f(area),assemblyMassKg:f(mass),uniformProxyCenterOfMass:com.map(f),centerAboveSupport:pointInside([com[0],com[2]],footprint),centerAboveContact:inside,
    reason:Math.abs(gap)>.005?'Declared support has a gap or penetration.':!inside?'Assembly centre of mass projects outside the actual proxy contact polygon.':'Box contact and uniform-mass footprint check only; dynamics remain untested.'};
}

export async function reviewInteractiveScene(twin,scene,sceneSha,{samples=17}={}){
  // Own both inputs before the document-hash awaits inside validateTwin.
  scene=structuredClone(scene);twin=structuredClone(twin);
  twin=await validateTwin(twin,scene,sceneSha);
  if(!Number.isInteger(samples)||samples<3||samples>INTERACTIVE_LIMITS.samples)throw Error('Use 3 to 33 joint samples.');
  const parts=sceneInventory(scene).filter(p=>p.centre&&p.size);
  if(parts.length>INTERACTIVE_LIMITS.parts||twin.joints.length>INTERACTIVE_LIMITS.joints)throw Error('Interactive review is bounded to 128 component proxies and 32 joints.');
  const records=new Map((twin.physics?.parts??[]).map(p=>[p.componentId,p]));
  const boundedIds=new Set(parts.map(p=>p.componentId));
  const missing=[];
  if(!twin.physics?.scaleEvidence)missing.push({componentId:null,field:'scaleEvidence'});
  const byAsset=new Map(twin.assets.map(a=>[a.componentId,a]));
  function moving(id){let next=id;while(next){if(records.get(next)?.mode!=='fixed')return true;next=byAsset.get(next)?.parentComponentId;}return false;}
  for(const p of parts){
    const parent=byAsset.get(p.componentId).parentComponentId;
    if(parent&&!boundedIds.has(parent))missing.push({componentId:p.componentId,field:'boundedAssemblyParent'});
    const record=records.get(p.componentId);
    if(!record){missing.push({componentId:p.componentId,field:'physicalRecord'});continue;}
    for(const name of ['friction','material',...(moving(p.componentId)?['mass']:[])])if(record[name].value===null)missing.push({componentId:p.componentId,field:name});
    if(record.mode==='free'&&!twin.physics.supports.some(s=>s.componentId===p.componentId))missing.push({componentId:p.componentId,field:'declaredSupport'});
  }
  const poses=componentPoses(twin),boxes=parts.map(p=>box(p,poses)),byBox=new Map(boxes.map(b=>[b.id,b]));
  const rest=collisions(boxes),supports=(twin.physics?.supports??[]).map(s=>checkSupport(s,byBox,twin));
  const sweeps=twin.joints.map(j=>{
    const samplesAt=[...new Set([j.home,...Array.from({length:samples},(_,i)=>j.min+i*(j.max-j.min)/(samples-1))])].sort((a,b)=>a-b);
    const rows=samplesAt.map(value=>{const transforms=componentPoses(twin,{[j.id]:value});const c=collisions(parts.map(p=>box(p,transforms)));return {value:f(value),collisions:c.total,pairs:c.rows,truncated:c.truncated};});
    return {jointId:j.id,unit:j.unit,otherJoints:'home',samples:rows,collidingSamples:rows.filter(r=>r.collisions).length};
  });
  return {schema:'brainsnn.interactive-scene-review.v1',source:{...twin.source},overlaySha256:await sha256(serializeTwin(twin)),
    method:'oriented-box SAT and uniform-density proxy support; individual joints sampled with others at home',
    partCount:parts.length,jointCount:twin.joints.length,missing,rest,supports,sweeps,
    exportReady:parts.length>0&&missing.length===0,
    proxyReviewClear:missing.length===0&&rest.total===0&&supports.every(s=>s.status==='proxy-supported')&&sweeps.every(s=>s.collidingSamples===0),
    continuousSweepValidated:false,dynamicsExecuted:false,physicalRobotValidated:false,metricVerified:false};
}

export async function exportInteractiveMJCF(twin,scene,sceneSha){
  scene=structuredClone(scene);twin=structuredClone(twin);
  twin=await validateTwin(twin,scene,sceneSha);const review=await reviewInteractiveScene(twin,scene,sceneSha);
  if(!review.exportReady)throw Error(`Complete ${review.missing.length} missing physical inputs before exporting.`);
  const parts=sceneInventory(scene).filter(p=>p.centre&&p.size),byPart=new Map(parts.map(p=>[p.componentId,p]));
  const records=new Map(twin.physics.parts.map(p=>[p.componentId,p])),assets=new Map(twin.assets.map(a=>[a.componentId,a]));
  const joints=new Map(twin.joints.map(j=>[j.componentId,j]));
  // Body frames remain aligned to the rest world; only geoms carry compiler yaw.
  // This exactly preserves operational-twin's world-rest joint composition, including nonzero home.
  function body(p,depth){
    const record=records.get(p.componentId),parent=byPart.get(assets.get(p.componentId).parentComponentId),j=joints.get(p.componentId),indent='  '.repeat(depth);
    const position=parent?sub(p.centre,parent.centre):p.centre;
    const lines=[`${indent}<body name="part_${p.componentId}" pos="${numbers(position)}">`];
    if(record.mode==='free')lines.push(`${indent}  <freejoint name="free_${p.componentId}"/>`);
    if(j)lines.push(`${indent}  <joint name="joint_${xml(j.id)}" type="${j.type==='revolute'?'hinge':'slide'}" axis="${numbers(j.axis.map(v=>v/norm(j.axis)))}" pos="${numbers(sub(j.originMeters,p.centre))}" limited="true" range="${numbers([j.min-j.home,j.max-j.home])}" ref="0"/>`);
    const angle=p.yaw*Math.PI/360;
    lines.push(`${indent}  <geom name="proxy_${p.componentId}" type="box" size="${numbers(p.size.map(v=>v/2))}" quat="${numbers([Math.cos(angle),0,Math.sin(angle),0])}" friction="${numbers(record.friction.value)}" condim="6"${record.mass.value===null?' mass="0"':` mass="${numbers([record.mass.value])}"`}/>`);
    for(const child of parts.filter(q=>assets.get(q.componentId).parentComponentId===p.componentId))lines.push(body(child,depth+1));
    lines.push(`${indent}</body>`);return lines.join('\n');
  }
  const xmlText=`<mujoco model="BrainSNN_operator_proxy_scene">\n  <compiler angle="degree" inertiafromgeom="true" fusestatic="false"/>\n  <option timestep="0.002" gravity="0 -9.81 0"><flag filterparent="disable"/></option>\n  <worldbody>\n${parts.filter(p=>!assets.get(p.componentId).parentComponentId).map(p=>body(p,2)).join('\n')}\n  </worldbody>\n</mujoco>\n`;
  const sceneJson=JSON.stringify(scene),overlayJson=serializeTwin(twin);
  return {schema:'brainsnn.interactive-mjcf-pack.v1',source:{...twin.source},sceneJson,canonicalSceneSha256:await sha256(sceneJson),overlayJson,overlaySha256:await sha256(overlayJson),xml:xmlText,xmlSha256:await sha256(xmlText),review,
    geometry:'oriented-box proxies from supplied component bounds',inertia:'uniform box inertia computed by MuJoCo from explicitly entered mass',material:'retained evidence label; no inferred rendering or contact parameters',
    sourceBytes:'sceneJson preserves parsed scene content; source.sceneSha256 refers to original imported bytes, which may have different JSON whitespace',
    physicalRobotValidated:false,metricVerified:false,dynamicsExecuted:false};
}
