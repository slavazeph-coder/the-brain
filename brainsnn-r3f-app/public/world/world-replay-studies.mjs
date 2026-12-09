/** Review-only reconstruction diagnostics and counterfactual playback. */
import {digest,validateScene,frameAt,targetCamera} from './world-replay-core.mjs';
const ok=(x,msg)=>{if(!x)throw Error(msg);};
const num=(x,min,max)=>{ok(typeof x==='number'&&Number.isFinite(x)&&x>=min&&x<=max,'Numeric bound exceeded.');return x;};
const vec=x=>{ok(Array.isArray(x)&&x.length===3,'Expected 3D point.');return x.map(v=>num(v,-1e6,1e6));};
const sha=x=>{ok(typeof x==='string'&&/^[0-9a-f]{64}$/u.test(x),'SHA-256 required.');return x;};
const plain=x=>x!==null&&typeof x==='object'&&!Array.isArray(x);
function keys(x,required){ok(plain(x)&&required.every(k=>Object.hasOwn(x,k))&&Object.keys(x).every(k=>required.includes(k)),'Unexpected fields.');}
function canonical(x){if(Array.isArray(x))return '['+x.map(canonical).join(',')+']';if(plain(x))return '{'+Object.keys(x).sort().map(k=>JSON.stringify(k)+':'+canonical(x[k])).join(',')+'}';return JSON.stringify(x);}
export async function sceneHash(scene){return digest(canonical(validateScene(scene)));}
function sub(a,b){return a.map((v,i)=>v-b[i]);}
function add(a,b){return a.map((v,i)=>v+b[i]);}
function mean(points){return points[0].map((_,i)=>points.reduce((s,p)=>s+p[i],0)/points.length);}
function median(v){const a=[...v].sort((x,y)=>x-y),i=Math.floor(a.length/2);return a.length%2?a[i]:(a[i-1]+a[i])/2;}
function stats(values){return {count:values.length,rmsM:Math.sqrt(values.reduce((s,v)=>s+v*v,0)/values.length),medianM:median(values),maxM:Math.max(...values)};}
function rotate([x,y,z],yaw){return [Math.cos(yaw)*x+Math.sin(yaw)*z,y,-Math.sin(yaw)*x+Math.cos(yaw)*z];}
/** Fit a metric yaw/translation transform on explicit pairs, report held-out residuals.
 * No scale fit, no arbitrary correspondence matching, no assertion of survey calibration.
 */
export async function fitReferenceAlignment(input){
  keys(input,['schema','sourceSha256','referenceSha256','fit','holdout']);
  ok(input.schema==='brainsnn.reference-alignment.v1','Unsupported alignment request.');
  sha(input.sourceSha256);sha(input.referenceSha256);ok(input.sourceSha256!==input.referenceSha256,'Independent source and reference hashes required.');
  function pairs(a,min){ok(Array.isArray(a)&&a.length>=min&&a.length<=512,'Insufficient or excessive tie points.');return a.map(p=>{keys(p,['id','source','reference']);ok(typeof p.id==='string'&&/^[A-Za-z0-9_.:-]{1,80}$/u.test(p.id),'Invalid tie-point ID.');return {id:p.id,source:vec(p.source),reference:vec(p.reference)};});}
  const fit=pairs(input.fit,3),holdout=pairs(input.holdout,2),all=[...fit,...holdout];
  ok(new Set(all.map(p=>p.id)).size===all.length,'Fit and held-out identities overlap.');
  ok(new Set(all.map(p=>canonical(p.source))).size===all.length&&new Set(all.map(p=>canonical(p.reference))).size===all.length,'Repeated source/reference coordinate across fit and holdout.');
  const cs=mean(fit.map(p=>p.source)),cr=mean(fit.map(p=>p.reference));
  let a=0,b=0,variance=0,xx=0,zz=0,xz=0;
  for(const pair of fit){const p=sub(pair.source,cs),q=sub(pair.reference,cr);a+=p[0]*q[0]+p[2]*q[2];b+=p[2]*q[0]-p[0]*q[2];variance+=p[0]**2+p[2]**2;xx+=p[0]**2;zz+=p[2]**2;xz+=p[0]*p[2];}
  ok(variance>1e-4&&xx*zz-xz*xz>1e-8*variance*variance&&Math.hypot(a,b)>1e-5,'Degenerate horizontal tie points.');
  const yaw=Math.atan2(b,a),translation=sub(cr,rotate(cs,yaw));
  const residuals=(rows,transformed)=>stats(rows.map(p=>Math.hypot(...sub(transformed?add(rotate(p.source,yaw),translation):p.source,p.reference))));
  const result={schema:'brainsnn.reference-alignment-report.v1',sourceSha256:input.sourceSha256,referenceSha256:input.referenceSha256,requestSha256:await digest(canonical(input)),
    transform:{kind:'yaw-translation',yawRad:yaw,translationM:translation,scale:1},fit:{before:residuals(fit,false),after:residuals(fit,true)},
    holdout:{before:residuals(holdout,false),after:residuals(holdout,true)},reviewRequired:true,sourceGeometryChanged:false,physicalValidated:false};
  return {...result,receiptSha256:await digest(canonical(result))};
}
export async function auditClockPairs(input){
  keys(input,['schema','sourceSha256','referenceSha256','pairs','speedMps']);
  ok(input.schema==='brainsnn.sensor-clock-audit.v1','Unsupported clock request.');sha(input.sourceSha256);sha(input.referenceSha256);
  ok(input.sourceSha256!==input.referenceSha256,'Distinct clock sources required.');
  ok(Array.isArray(input.pairs)&&input.pairs.length>=3&&input.pairs.length<=4096,'Clock pair count outside bounds.');
  const speed=num(input.speedMps,0,100);
  const times=input.pairs.map(p=>{keys(p,['sensorS','referenceS']);return [num(p.sensorS,0,1e10),num(p.referenceS,0,1e10)];});
  ok(times.every((v,i)=>i===0||(v[0]>times[i-1][0]&&v[1]>times[i-1][1])),'Clock pairs must be ordered and unique.');
  const offsets=times.map(([s,r])=>r-s),offset=median(offsets),residual=offsets.map(x=>Math.abs(x-offset));
  const result={schema:'brainsnn.sensor-clock-report.v1',requestSha256:await digest(canonical(input)),sourceSha256:input.sourceSha256,referenceSha256:input.referenceSha256,
    pairs:times.length,referenceMinusSensorMs:offset*1000,medianResidualMs:median(residual)*1000,maxResidualMs:Math.max(...residual)*1000,assumedSpeedMps:speed,
    offsetDistanceIllustrationM:Math.abs(offset)*speed,model:'constant-offset-only; drift not corrected',reviewRequired:true,sourceGeometryChanged:false,physicalValidated:false};
  return {...result,receiptSha256:await digest(canonical(result))};
}
/** Retiming is a hypothetical visualization layer. Original samples, IDs and source hashes remain unmodified. */
export async function variantFrom(source,request){
  const scene=validateScene(source);
  keys(request,['schema','sceneSha256','trackId','offsetS']);
  ok(request.schema==='brainsnn.replay-variant.v1'&&request.sceneSha256===await sceneHash(scene),'Wrong source scene revision.');
  const tr=scene.tracks.find(t=>t.id===request.trackId);
  ok(tr?.kind==='dynamic','Only a dynamic track may be retimed.');
  const offset=num(request.offsetS,-5,5),samples=tr.samples.map(s=>({...s,t:s.t+offset})).filter(s=>s.t>=0&&s.t<=scene.duration);
  ok(samples.length>0,'Variant has no in-range observations.');
  // Revalidate but preserve source provenance; the wrapper, never the source, is the scenario identity.
  const modified=validateScene({...scene,tracks:scene.tracks.map(t=>t.id===tr.id?{...t,samples}:t)});
  const record={schema:'brainsnn.replay-variant-receipt.v1',sourceSceneSha256:request.sceneSha256,request:structuredClone(request),
    variantSceneSha256:await sceneHash(modified),omittedSamples:tr.samples.length-samples.length,provenance:'counterfactual-retiming',
    reviewRequired:true,sourceGeometryChanged:false,closedLoopExecuted:false,physicalValidated:false,hardwareCommandsAllowed:false};
  return {scene:modified,receipt:{...record,receiptSha256:await digest(canonical(record))}};
}
/** Novel-view distance is an evidence-support diagnostic, not photorealistic quality. */
export function viewSupport(scene,frame,mode,limitM=2){
  const target=targetCamera(frame,mode);if(!target)return {status:'unknown',nearestEgoSampleM:null};
  num(limitM,.01,50);
  const nearest=Math.min(...scene.ego.map(p=>Math.hypot(...sub(p.position,target.eye))));
  return {status:nearest<=limitM?'near-recorded-trajectory':'outside-near-trajectory',nearestEgoSampleM:nearest,limitM,
    basis:'ego-position-distance-only; no view coverage, lens or visibility qualification'};
}
/** A deterministic authored diagnostic fixture, not evidence from an actual sensor rig. */
export async function authoredDiagnostics(){
  const sourceSha256=await digest('authored source points'),referenceSha256=await digest('authored reference points'),yaw=.12,translation=[.4,.05,-.2];
  const make=(id,p)=>({id,source:p,reference:add(rotate(p,yaw),translation)});
  const alignment=await fitReferenceAlignment({schema:'brainsnn.reference-alignment.v1',sourceSha256,referenceSha256,fit:[make('a',[0,0,0]),make('b',[4,0,0]),make('c',[0,0,3]),make('d',[4,0,3])],holdout:[make('e',[2,1,2]),make('f',[6,0,4])]});
  const clock=await auditClockPairs({schema:'brainsnn.sensor-clock-audit.v1',sourceSha256,referenceSha256,speedMps:15,pairs:[{sensorS:1,referenceS:1.03},{sensorS:2,referenceS:2.03},{sensorS:3,referenceS:3.03}]});
  return {basis:'authored mathematical fixture; no actual rig calibration',alignment,clock};
}
