/** Calibrated, local multi-view evidence. No identity inference, live feeds, hardware commands
 * or model execution. All camera pixels/landmarks are explicit operator-supplied correspondences.
 * World coordinates: right-handed Y-up metres; camera coordinates: right/down/forward.
 */
import {digest} from './world-replay-core.mjs';
const MAX_CAMERAS=8,MAX_POINTS=133,MAX_FRAMES=600,MAX_OBSERVATIONS=24000;
const ID=/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,79}$/u,HASH=/^[a-f0-9]{64}$/u;
const encoder=new TextEncoder(),MAX_BYTES=8*1024*1024;
const check=(v,s)=>{if(!v)throw Error(s);};
const object=v=>v!==null&&typeof v==='object'&&!Array.isArray(v);
function keys(x,required,optional=[]){check(object(x)&&required.every(k=>Object.hasOwn(x,k))&&Object.keys(x).every(k=>required.includes(k)||optional.includes(k)),'Unexpected or missing fields.');}
function number(x,min,max){check(typeof x==='number'&&Number.isFinite(x)&&x>=min&&x<=max,'Numeric value outside bounds.');return x;}
function text(v,max=160){check(typeof v==='string'&&v.trim().length>0&&v.length<=max&&!/[\u0000-\u001f\u007f]/u.test(v),'Invalid text.');return v;}
function id(x){check(typeof x==='string'&&ID.test(x),'Invalid identifier.');return x;}
function hash(x){check(typeof x==='string'&&HASH.test(x),'SHA-256 required.');return x;}
function vec(x,n,min=-10000,max=10000){check(Array.isArray(x)&&x.length===n,'Vector shape mismatch.');return x.map(v=>number(v,min,max));}
const add=(a,b)=>a.map((x,i)=>x+b[i]),sub=(a,b)=>a.map((x,i)=>x-b[i]),mul=(a,s)=>a.map(x=>x*s),dot=(a,b)=>a.reduce((s,x,i)=>s+x*b[i],0);
const cross=(a,b)=>[a[1]*b[2]-a[2]*b[1],a[2]*b[0]-a[0]*b[2],a[0]*b[1]-a[1]*b[0]];
const norm=a=>Math.hypot(...a);
function unit(x){const d=norm(x);check(d>1e-10,'Degenerate vector.');return mul(x,1/d);}
function canonical(x){if(Array.isArray(x))return '['+x.map(canonical).join(',')+']';if(object(x))return '{'+Object.keys(x).sort().map(k=>JSON.stringify(k)+':'+canonical(x[k])).join(',')+'}';return JSON.stringify(x);}
function median(xs){if(!xs.length)return null;const a=[...xs].sort((x,y)=>x-y),i=Math.floor(a.length/2);return a.length%2?a[i]:(a[i-1]+a[i])/2;}
function rms(xs){return xs.length?Math.sqrt(xs.reduce((s,x)=>s+x*x,0)/xs.length):null;}
function sorted(x){return [...x].sort((a,b)=>a.id.localeCompare(b.id,'en'));}
export function cameraModel(raw){ return validateCamera(raw, false); }
function validateCamera(raw, allowPending){
  keys(raw,['id','sourceSha256','width','height','fx','fy','cx','cy','centreM','cameraToWorldRotation','offsetS','lens']);
  const w=number(raw.width,16,8192),h=number(raw.height,16,8192);check(Number.isInteger(w)&&Number.isInteger(h),'Image dimensions must be integers.');
  check(raw.lens==='undistorted-pinhole','Undistorted pinhole frames only; no guessed lens correction.');
  const pending=allowPending && raw.centreM===null && raw.cameraToWorldRotation===null;
  let R=null;
  if(!pending){
    const rotation=raw.cameraToWorldRotation;check(Array.isArray(rotation)&&rotation.length===3,'Expected 3x3 rotation.');
    R=rotation.map(r=>vec(r,3,-1,1));
    check(R.every((r,i)=>R.every((s,j)=>Math.abs(dot(r,s)-(i===j?1:0))<1e-5))&&Math.abs(dot(R[0],cross(R[1],R[2]))-1)<1e-5,'Camera rotation must be proper and orthonormal.');
  }
  return {id:id(raw.id),sourceSha256:hash(raw.sourceSha256),width:w,height:h,fx:number(raw.fx,1,100000),fy:number(raw.fy,1,100000),cx:number(raw.cx,0,w-1),cy:number(raw.cy,0,h-1),centreM:pending?null:vec(raw.centreM,3),cameraToWorldRotation:R,offsetS:number(raw.offsetS,-30,30),lens:raw.lens};
}
export function project(camera,point){
  const r=sub(point,camera.centreM),R=camera.cameraToWorldRotation;
  const x=R[0][0]*r[0]+R[1][0]*r[1]+R[2][0]*r[2],y=R[0][1]*r[0]+R[1][1]*r[1]+R[2][1]*r[2],z=R[0][2]*r[0]+R[1][2]*r[1]+R[2][2]*r[2];
  if(z<=1e-5)return null;
  const u=camera.fx*x/z+camera.cx,v=camera.fy*y/z+camera.cy;
  return {pixel:[u,v],depthM:z,inFrame:u>=0&&u<camera.width&&v>=0&&v<camera.height};
}
export function pixelRay(camera,pixel){
  const [u,v]=vec(pixel,2,0,8192);check(u<camera.width&&v<camera.height,'Pixel outside calibrated image.');
  const cam=[(u-camera.cx)/camera.fx,(v-camera.cy)/camera.fy,1],direction=unit(camera.cameraToWorldRotation.map(row=>dot(row,cam)));
  return {origin:[...camera.centreM],direction};
}
export function floorPoint(camera,pixel,floorY){
  const ray=pixelRay(camera,pixel);number(floorY,-10000,10000);
  if(Math.abs(ray.direction[1])<.05)return null;
  const t=(floorY-ray.origin[1])/ray.direction[1];
  return t>0&&t<200?add(ray.origin,mul(ray.direction,t)):null;
}
function solve3(A,b){
  const m=A.map((r,i)=>[...r,b[i]]),scale=Math.max(...A.flat().map(Math.abs));
  if(scale<1e-12)return null;
  for(let i=0;i<3;i++){
    let p=i;for(let j=i+1;j<3;j++)if(Math.abs(m[j][i])>Math.abs(m[p][i]))p=j;
    if(Math.abs(m[p][i])<scale*1e-8)return null;
    [m[i],m[p]]=[m[p],m[i]];const d=m[i][i];m[i]=m[i].map(v=>v/d);
    for(let j=0;j<3;j++)if(j!==i){const f=m[j][i];m[j]=m[j].map((v,k)=>v-f*m[i][k]);}
  }
  const x=m.map(r=>r[3]);return x.every(Number.isFinite)?x:null;
}
function rayFit(rows){
  const A=Array.from({length:3},()=>[0,0,0]),b=[0,0,0];
  for(const o of rows){const d=o.ray.direction,c=o.ray.origin;
    // Angular precision from explicit click sigma. This is a relative fit weight, not a calibrated 3D covariance.
    const focal=Math.sqrt(o.camera.fx*o.camera.fy),w=(focal/o.sigmaPx)**2;
    for(let i=0;i<3;i++)for(let j=0;j<3;j++){const v=w*((i===j?1:0)-d[i]*d[j]);A[i][j]+=v;b[i]+=v*c[j];}
  }
  return solve3(A,b);
}
function residual(o,p){const q=project(o.camera,p);return q?.inFrame?Math.hypot(q.pixel[0]-o.pixel[0],q.pixel[1]-o.pixel[1]):Infinity;}
function diverse(a,b){return norm(sub(a.ray.origin,b.ray.origin))>=.1&&norm(cross(a.ray.direction,b.ray.direction))>=Math.sin(Math.PI/180*2);}
function rowsFor(raw,cameras,time,tolerance){
  check(Array.isArray(raw)&&raw.length>=1&&raw.length<=MAX_CAMERAS,'Observation count outside bounds.');
  const seen=new Set();return raw.map(o=>{
    keys(o,['cameraId','videoTimeS','pixel','sigmaPx','frameSha256','role']);
    const camera=cameras.get(id(o.cameraId));check(camera&&!seen.has(camera.id),'Unknown or duplicate camera.');seen.add(camera.id);
    const t=number(o.videoTimeS,0,600);check(Math.abs(t-camera.offsetS-time)<=tolerance+1e-9,'Unsynchronized observation.');
    const sigmaPx=number(o.sigmaPx,.25,100);check(['fit','holdout'].includes(o.role),'Observation role required.');
    const pixel=vec(o.pixel,2,0,8192);
    check(pixel[0]<camera.width&&pixel[1]<camera.height,'Pixel outside calibrated image.');
    return {camera,pixel,sigmaPx,frameSha256:hash(o.frameSha256),role:o.role,videoTimeS:t,
      ray:camera.centreM===null?null:pixelRay(camera,pixel)};
  }).sort((a,b)=>a.camera.id.localeCompare(b.camera.id,'en'));
}
/** Pairwise hypotheses, robust reprojection agreement and independent held-out checks.
 * Unknown on insufficient geometry or contradictory observations. Floor is an explicit alternate assumption.
 */
export function triangulate(rows,{floorY=null,reprojectionGatePx=6}={}){
  const fit=rows.filter(o=>o.role==='fit'),holdout=rows.filter(o=>o.role==='holdout'),gate=number(reprojectionGatePx,1,30);
  const unknown=reason=>({status:'unknown',reason,pointM:null,fitCameraIds:[],rejectedCameraIds:fit.map(o=>o.camera.id),holdout:[],medianFitPx:null});
  if(fit.length<2)return unknown('Need at least two fit cameras.');
  let best=null;
  for(let i=0;i<fit.length;i++)for(let j=i+1;j<fit.length;j++){
    if(!diverse(fit[i],fit[j]))continue;
    let p;
    if(floorY===null)p=rayFit([fit[i],fit[j]]);
    else{
      const a=floorPoint(fit[i].camera,fit[i].pixel,floorY),b=floorPoint(fit[j].camera,fit[j].pixel,floorY);
      if(a&&b){const wa=1/fit[i].sigmaPx**2,wb=1/fit[j].sigmaPx**2;p=mul(add(mul(a,wa),mul(b,wb)),1/(wa+wb));}
    }
    if(!p||!p.every(x=>Number.isFinite(x)&&Math.abs(x)<=10000))continue;
    const inliers=fit.filter(o=>residual(o,p)<=Math.max(gate,2*o.sigmaPx));const score=inliers.reduce((s,o)=>s+residual(o,p),0);
    if(!best||inliers.length>best.rows.length||inliers.length===best.rows.length&&score<best.score)best={point:p,rows:inliers,score};
  }
  // A lone pair cannot resolve equally plausible incompatible multi-camera hypotheses.
  if(!best||best.rows.length<2||best.rows.length<=fit.length/2)return unknown('Insufficient agreeing, separated fit cameras.');
  let p=best.point;
  if(floorY===null){p=rayFit(best.rows);if(!p)return unknown('Ill-conditioned multi-ray fit.');}
  else{
    const projected=best.rows.map(o=>({p:floorPoint(o.camera,o.pixel,floorY),w:1/o.sigmaPx**2}));
    if(projected.some(o=>!o.p))return unknown('Floor intersection unavailable.');
    p=mul(projected.reduce((a,o)=>add(a,mul(o.p,o.w)),[0,0,0]),1/projected.reduce((s,o)=>s+o.w,0));
  }
  const accepted=best.rows.filter(o=>residual(o,p)<=Math.max(gate,2*o.sigmaPx));
  if(accepted.length!==best.rows.length||!accepted.some((a,i)=>accepted.slice(i+1).some(b=>diverse(a,b))))return unknown('Refined point failed reprojection or baseline gate.');
  const fitResiduals=accepted.map(o=>({cameraId:o.camera.id,frameSha256:o.frameSha256,pixelError:residual(o,p)}));
  const held=holdout.map(o=>{const error=residual(o,p);return {cameraId:o.camera.id,frameSha256:o.frameSha256,pixelError:Number.isFinite(error)?error:null,withinGate:Number.isFinite(error)&&error<=gate};});
  return {status:'reconstructed-hypothesis',reason:null,pointM:p,fitCameraIds:accepted.map(o=>o.camera.id),rejectedCameraIds:fit.filter(o=>!accepted.includes(o)).map(o=>o.camera.id),fitResiduals,holdout:held,medianFitPx:median(fitResiduals.map(x=>x.pixelError)),basis:floorY===null?'multi-ray-least-squares':'explicit-floor-assumption'};
}
// Both fixed-rig replay and time-varying recovery enforce the same evidence contract.
export {canonical, median, MAX_FRAMES, MAX_OBSERVATIONS, MAX_BYTES};
export function evidenceRig(x, {allowPending=false}={}){
  keys(x,['schema','scope','authorization','roomSha256','frame','cameras','timeToleranceS','reprojectionGatePx','maxSpeedMps'],['skeleton']);
  check(x.schema==='brainsnn.multiview-evidence.v1'&&x.frame==='right-handed-y-up-local-m','Explicit metric local frame required.');
  check(['equipment','calibration-target','consented-pose-study'].includes(x.scope),'Use non-personal equipment, calibration targets or consented pose study only.');
  keys(x.authorization,['localOnly','authorizedRecording','consentedParticipants','identityTracking']);
  check(x.authorization.localOnly===true&&x.authorization.authorizedRecording===true&&x.authorization.identityTracking===false,'Authorized local, non-identity study required.');
  check(typeof x.authorization.consentedParticipants==='boolean'&&(x.scope!=='consented-pose-study'||x.authorization.consentedParticipants===true),'Consent declaration required for pose study.');
  const roomSha256=hash(x.roomSha256),tolerance=number(x.timeToleranceS,.001,.05),gate=number(x.reprojectionGatePx,1,30),speed=number(x.maxSpeedMps,.01,30);
  check(Array.isArray(x.cameras)&&x.cameras.length>=2&&x.cameras.length<=MAX_CAMERAS,'Use two to eight cameras.');
  const cameras=new Map();for(const c of x.cameras){const cam=validateCamera(c,allowPending);check(!cameras.has(cam.id),'Duplicate camera.');cameras.set(cam.id,cam);}
  let skeleton=null;
  if(x.skeleton!==undefined){
    check(x.scope==='consented-pose-study','Landmark topology only for consented pose studies.');
    keys(x.skeleton,['jointIds','edges']);check(Array.isArray(x.skeleton.jointIds)&&x.skeleton.jointIds.length>=2&&x.skeleton.jointIds.length<=MAX_POINTS,'Joint count outside bounds.');
    const joints=x.skeleton.jointIds.map(id),set=new Set(joints);check(set.size===joints.length&&Array.isArray(x.skeleton.edges)&&x.skeleton.edges.length<=256,'Invalid skeleton topology.');
    const edges=x.skeleton.edges.map(e=>{check(Array.isArray(e)&&e.length===2&&set.has(e[0])&&set.has(e[1])&&e[0]!==e[1],'Invalid skeleton edge.');return [...e];});skeleton={jointIds:joints,edges};
  }
  return {roomSha256,tolerance,gate,speed,cameras,skeleton};
}
export function evidenceRows(f,{skeleton,cameras,tolerance},last){
  keys(f,['timeS','points']);
  const t=number(f.timeS,0,300);
  check(t>last,'Frame times must increase.');
  check(Array.isArray(f.points)&&f.points.length<=MAX_POINTS,'Point budget exceeded.');
  const seen=new Set();
  const points=f.points.map(row=>{
    keys(row,['id','observations'],['floorY']);
    const name=id(row.id);
    check(!seen.has(name)&&(!skeleton||skeleton.jointIds.includes(name)),'Duplicate or unknown landmark.');
    seen.add(name);
    return {id:name,floorY:row.floorY===undefined?null:number(row.floorY,-100,100),
      observations:rowsFor(row.observations,cameras,t,tolerance)};
  });
  return {timeS:t,points};
}
export function fuseFrame(frame,{gate,speed,skeleton},previous){
  const t=frame.timeS,seen=new Set(),points=[];
  for(const {id:name,observations,floorY} of frame.points){
    seen.add(name);
    const result=triangulate(observations,{floorY,reprojectionGatePx:gate});
    const prior=previous.get(name);
    if(result.pointM&&prior&&t-prior.t<=.5&&norm(sub(result.pointM,prior.p))/(t-prior.t)>speed){
      points.push({id:name,status:'unknown',reason:'Speed continuity gate; no replacement position inferred.',pointM:null,rejectedCandidate:result});continue;
    }
    if(result.pointM)previous.set(name,{t,p:result.pointM});
    points.push({id:name,...result});
  }
  if(skeleton)for(const name of skeleton.jointIds)if(!seen.has(name))points.push({id:name,status:'unknown',reason:'No landmark observation.',pointM:null});
  return {timeS:t,points};
}
export function evidenceMetrics(out,cameraCount,total){
  const points=out.flatMap(f=>f.points),known=points.filter(p=>p.pointM),fits=known.flatMap(p=>p.fitResiduals.map(v=>v.pixelError)),held=known.flatMap(p=>p.holdout);
  return {
    coverage:{cameraCount:cameraCount,frames:out.length,observations:total,points:points.length,reconstructed:known.length,unknown:points.length-known.length},
    metrics:{medianFitReprojectionPx:median(fits),rmsFitReprojectionPx:rms(fits),fitViewCount:fits.length,holdoutViewCount:held.length,holdoutWithinGate:held.filter(o=>o.withinGate).length,holdoutUnavailable:held.filter(o=>o.pixelError===null).length,medianHoldoutReprojectionPx:median(held.filter(o=>o.pixelError!==null).map(o=>o.pixelError))},
  };
}
export async function reconstruct(raw){
  check(typeof raw==='string'&&encoder.encode(raw).length<=MAX_BYTES,'Input exceeds 8 MiB.');
  const {frames,...x}=JSON.parse(raw);
  const rig=evidenceRig(x),{roomSha256,cameras,skeleton}=rig;
  check(Array.isArray(frames)&&frames.length>=1&&frames.length<=MAX_FRAMES,'Frame budget exceeded.');
  let last=-1,total=0;const previous=new Map(),out=[];
  for(const f of frames){
    const frame=evidenceRows(f,rig,last);last=frame.timeS;
    total+=frame.points.reduce((n,row)=>n+row.observations.length,0);
    check(total<=MAX_OBSERVATIONS,'Observation budget exceeded.');
    out.push(fuseFrame(frame,rig,previous));
  }
  const report={schema:'brainsnn.multiview-report.v1',sourceSha256:await digest(raw),roomSha256,scope:x.scope,authorization:x.authorization,frame:x.frame,cameras:sorted([...cameras.values()]),skeleton,frames:out,
    ...evidenceMetrics(out,cameras.size,total),
    limits:['Operator-declared correspondences, camera calibrations and consent are not independently authenticated.','Fit reprojection is not independent accuracy. Occlusion, metric ground truth and physical safety require separate checks.','Unknown points are not reconstructed or interpolated. No automatic detection, re-identification, live surveillance or hardware control.'],
    reviewRequired:true,physicalValidated:false,modelExecutionVerified:false,hardwareCommandsAllowed:false};
  return {...report,reportSha256:await digest(canonical(report))};
}
export async function verifyReport(raw,report){const fresh=await reconstruct(raw);check(canonical(fresh)===canonical(report),'Report does not reproduce from exact source.');return fresh;}
/** Exact silhouette IoU for bounded masks from the same explicit registered frame. */
export function silhouetteIoU(a,b){
  keys(a,['width','height','frameSha256','mask']);keys(b,['width','height','frameSha256','mask']);
  const w=number(a.width,1,4096),h=number(a.height,1,4096);check(Number.isInteger(w)&&Number.isInteger(h)&&w*h<=1048576,'Mask size budget exceeded.');
  check(b.width===w&&b.height===h&&hash(a.frameSha256)===hash(b.frameSha256),'Masks must bind the same frame and resolution.');
  check(Array.isArray(a.mask)&&Array.isArray(b.mask)&&a.mask.length===w*h&&b.mask.length===w*h,'Mask shape mismatch.');
  let intersection=0,union=0;for(let i=0;i<a.mask.length;i++){const x=a.mask[i],y=b.mask[i];check((x===0||x===1)&&(y===0||y===1),'Binary mask expected.');if(x||y)union++;if(x&&y)intersection++;}
  return {intersection,union,iou:union?intersection/union:null,emptyBoth:union===0,sourceFrameSha256:a.frameSha256};
}
/** Static surface texture evidence: explicit depth-tested projected samples.
 * This is point color fusion, not GLSL rendering or a dynamic texture atlas.
 */
export function fuseSurfaceColor(point,normal,views,{depthToleranceM=.05}={}){
  point=vec(point,3);normal=unit(vec(normal,3,-1,1));number(depthToleranceM,.001,.2);
  check(Array.isArray(views)&&views.length<=MAX_CAMERAS,'View budget exceeded.');
  const accepted=[],rejected=[],seen=new Set();
  for(const view of views){
    keys(view,['camera','frameSha256','pixel','rgb','depthM']);
    const c=cameraModel(view.camera);check(!seen.has(c.id),'Duplicate texture camera.');seen.add(c.id);
    const p=project(c,point),toward=unit(sub(c.centreM,point)),angle=dot(toward,normal),depth=number(view.depthM,.001,200),rgb=vec(view.rgb,3,0,255),pixel=vec(view.pixel,2,0,8192);hash(view.frameSha256);
    if(!p?.inFrame||Math.hypot(pixel[0]-p.pixel[0],pixel[1]-p.pixel[1])>1||Math.abs(depth-p.depthM)>depthToleranceM||angle<=.1){rejected.push(c.id);continue;}
    const weight=angle/(p.depthM**2);
    accepted.push({cameraId:c.id,frameSha256:view.frameSha256,rgb,weight});
  }
  if(!accepted.length)return {rgb:null,accepted,rejected,basis:'unknown-no-visible-sample'};
  const denom=accepted.reduce((s,o)=>s+o.weight,0),rgb=[0,1,2].map(i=>accepted.reduce((s,o)=>s+o.rgb[i]*o.weight,0)/denom);
  return {rgb,accepted,rejected,basis:'depth-gated-supplied-pixel-color; not authenticated texture'};
}
