import {normalizeCapture,analyzeFrame,driftCheck,summarizeWindow} from '../../brainsnn-r3f-app/public/world/touch-core.mjs';
import {health} from '../../brainsnn-r3f-app/public/world/touch-evidence.mjs';
import {normalizePose,transformPoint} from '../../brainsnn-r3f-app/public/world/robot-frames.mjs';
import {createHash} from 'node:crypto';
const check=(ok,msg)=>{if(!ok)throw Error(msg);};
const id=v=>typeof v==='string'&&/^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,127}$/.test(v)&&!v.includes('..');
const number=(v,lo,hi)=>Number.isFinite(v)&&v>=lo&&v<=hi;
const vec=v=>Array.isArray(v)&&v.length===3&&v.every(x=>number(x,-10000,10000));
export const digest=v=>createHash('sha256').update(JSON.stringify(v)).digest('hex');
const quantile=(a,q)=>a.length?[...a].sort((x,y)=>x-y)[Math.max(0,Math.ceil(a.length*q)-1)]:null;
const dist=(a,b)=>Math.hypot(...a.map((v,i)=>v-b[i]));
const mean=a=>a.length?a.reduce((s,v)=>s+v,0)/a.length:null;
function validateGroundTruth(c,t){
 check(t?.schema==='brainsnn-touch-bench-truth/v1'&&t.captureSha256===digest(c)&&t.origin===c.origin&&t.robotId===c.profile.robotId&&t.frameId===c.profile.frameId&&t.clockId===c.clockId&&id(t.referenceId)&&id(t.instrumentId)&&id(t.protocolId),'Ground truth must match exact capture, origin, body frame, clock and declared instrument.');
 check(Array.isArray(t.rows)&&t.rows.length>0&&t.rows.length<=10000,'Require 1–10000 independently labeled frames.');
 const bySeq=new Map(c.frames.map(f=>[f.seq,f])),seen=new Set();
 for(const row of t.rows){
  check(Number.isSafeInteger(row.seq)&&bySeq.has(row.seq)&&!seen.has(row.seq),'Unknown or duplicate truth sequence.');seen.add(row.seq);
  check(row.tMs===bySeq.get(row.seq).tMs&&Array.isArray(row.contacts)&&row.contacts.length<=8,'Truth frame clock mismatch or too many contacts.');
  for(const a of row.contacts)check(vec(a.xyzM)&&number(a.forceN,0.000001,10000),'Truth contacts require body-frame position and measured force.');
  check(row.latency===undefined||(row.latency?.clockId===c.clockId&&id(row.latency.referenceId)&&row.latency.acquiredMs===row.tMs&&number(row.latency.displayedMs,row.tMs,row.tMs+60000)),'Latency needs matching clock, instrument reference and monotonic acquisition/display times.');
 }
 return bySeq;
}
// Exhaustive bounded assignment for <=8 independent ground-truth contact groups.
// Find minimum total centroid distance; do not match arbitrary taxels to truth by label.
function match(a,b){
 if(a.length!==b.length||a.length>8)return null;
 let best=null,score=Infinity;
 function visit(i,used,pairs,sum){if(sum>=score)return;if(i===a.length){score=sum;best=pairs;return;}for(let j=0;j<b.length;j++)if(!(used&(1<<j))){const e=dist(a[i].centroidM,b[j].xyzM);visit(i+1,used|(1<<j),[...pairs,{positionErrorM:e,forceErrorN:Math.abs(a[i].forceN-b[j].forceN)}],sum+e);}}
 visit(0,0,[],0);return best;
}
export function qualifyBench(raw,truth,targets){
 const c=normalizeCapture(raw),frames=validateGroundTruth(c,truth);
 check(targets&&number(targets.centroidP95M,0.0001,1)&&number(targets.forceP95N,0.0001,1000)&&number(targets.latencyP95Ms,1,10000)&&number(targets.minCoverage,0,1)&&number(targets.minCountAccuracy,0,1)&&Number.isInteger(targets.minTruthFrames)&&targets.minTruthFrames>=3&&targets.minTruthFrames<=10000,'Specify bounded engineering targets before scoring.');
 const drift=driftCheck(c.profile,c.unloaded),position=[],force=[],latency=[],rows=[];let complete=0,countCorrect=0,unknown=0;
 for(const t of truth.rows){const a=analyzeFrame(c.profile,frames.get(t.seq),drift);const usable=a.unknown===0&&drift.every(v=>v===true);if(!usable)unknown++;else complete++;const correct=usable&&a.contacts.length===t.contacts.length;if(correct)countCorrect++;
  const paired=correct?match(a.contacts,t.contacts):null;
  if(paired)for(const x of paired){position.push(x.positionErrorM);force.push(x.forceErrorN);}
  if(t.latency)latency.push(t.latency.displayedMs-t.latency.acquiredMs);
  rows.push({seq:t.seq,usable,countCorrect:correct,actualCount:a.contacts.length,truthCount:t.contacts.length,paired,latencyMs:t.latency?t.latency.displayedMs-t.latency.acquiredMs:null});
 }
 const metrics={truthFrames:rows.length,coverage:complete/rows.length,countAccuracy:countCorrect/rows.length,unknownFrames:unknown,matchedContacts:position.length,centroidP95M:quantile(position,.95),forceP95N:quantile(force,.95),latencyP95Ms:quantile(latency,.95),latencySamples:latency.length};
 const pass=metrics.truthFrames>=targets.minTruthFrames&&metrics.coverage>=targets.minCoverage&&metrics.countAccuracy>=targets.minCountAccuracy&&metrics.matchedContacts>=targets.minTruthFrames&&metrics.centroidP95M<=targets.centroidP95M&&metrics.forceP95N<=targets.forceP95N&&metrics.latencySamples>=targets.minTruthFrames&&metrics.latencyP95Ms<=targets.latencyP95Ms;
 return {schema:'brainsnn-touch-bench-report/v1',origin:c.origin,captureSha256:digest(c),truthSha256:digest(truth),referenceId:truth.referenceId,protocolId:truth.protocolId,targets,metrics,health:health(c),rows,meetsDeclaredTargets:pass,physicalQualification:c.origin==='recorded'?'operator-declared evidence; independent audit still required':'simulation-only',dispatchAllowed:false};
}
// Rigid registration uses independently surveyed check points, not just the fitted pose.
// A declared transform and its residual cannot certify a mesh or a robot pose.
export function reviewRegistration(raw,registration){
 const c=normalizeCapture(raw),r=registration;
 check(r?.schema==='brainsnn-touch-registration/v1'&&r.origin===c.origin&&r.robotId===c.profile.robotId&&r.profileId===c.profile.id&&r.captureSha256===digest(c)&&id(r.meshSha256)&&/^[a-f0-9]{64}$/.test(r.meshSha256)&&id(r.referenceId)&&number(r.maxResidualM,.0001,1),'Registration must bind capture/profile/mesh and declared target.');
 check(r.pose?.childFrameId===c.profile.frameId&&r.pose?.frameId!==c.profile.frameId&&Array.isArray(r.checkPoints)&&r.checkPoints.length>=3&&r.checkPoints.length<=128,'Named body-to-mesh pose and independent check points required.');
 const pose=normalizePose(r.pose),seen=new Set(),points=r.checkPoints.map(x=>{check(id(x.id)&&!seen.has(x.id)&&vec(x.bodyM)&&vec(x.meshM),'Invalid or duplicate independent check point.');seen.add(x.id);const q=transformPoint(pose,x.bodyM);return {...x,residualM:dist([q.x,q.y,q.z],x.meshM)};});
 const a=points[0].bodyM;let noncollinear=false;for(let i=1;i<points.length;i++)for(let j=i+1;j<points.length;j++){const u=points[i].bodyM.map((x,k)=>x-a[k]),v=points[j].bodyM.map((x,k)=>x-a[k]);if(Math.hypot(u[1]*v[2]-u[2]*v[1],u[2]*v[0]-u[0]*v[2],u[0]*v[1]-u[1]*v[0])>1e-8)noncollinear=true;}
 check(noncollinear,'Independent check points must be noncollinear.');
 const residuals=points.map(x=>x.residualM),taxels=c.profile.taxels.map(t=>{const q=transformPoint(pose,t.xyzM);return {id:t.id,meshM:[q.x,q.y,q.z]};});
 return {schema:'brainsnn-touch-registration-review/v1',origin:c.origin,referenceId:r.referenceId,meshSha256:r.meshSha256,frameId:pose.frameId,bodyFrame:pose.childFrameId,points,maxResidualM:Math.max(...residuals),rmsResidualM:Math.sqrt(mean(residuals.map(x=>x*x))),meetsDeclaredTarget:Math.max(...residuals)<=r.maxResidualM,taxels,physicalQualification:'Survey and mesh identity require independent review.',dispatchAllowed:false};
}
// Baseline classifier for independently labeled fixed-protocol force windows.
// Train/validation/test are grouped by physical specimen/session; no random frame leakage.
export function evaluateDataset(manifest,loadCapture){
 check(manifest?.schema==='brainsnn-touch-dataset/v1'&&['recorded','simulated'].includes(manifest.origin)&&id(manifest.protocolId)&&id(manifest.labelReferenceId)&&Array.isArray(manifest.examples)&&manifest.examples.length>=9&&manifest.examples.length<=1000,'Invalid dataset or insufficient examples.');
 const groups=new Map(),seen=new Set(),captureSplits=new Map(),cache=new Map(),examples=[],rejected=[];
 for(const e of manifest.examples){
  check(id(e.id)&&!seen.has(e.id)&&id(e.group)&&id(e.label)&&id(e.labelReference)&&['train','validation','test'].includes(e.split)&&typeof e.capture==='string'&&/^[A-Za-z0-9_-]+\.json$/.test(e.capture)&&/^[a-f0-9]{64}$/.test(e.captureSha256),'Invalid example identity, path, split or source digest.');seen.add(e.id);
  check(!groups.has(e.group)||groups.get(e.group)===e.split,'Specimen/session leakage across splits.');groups.set(e.group,e.split);
  check(!captureSplits.has(e.captureSha256)||captureSplits.get(e.captureSha256)===e.split,'Capture leakage across splits.');captureSplits.set(e.captureSha256,e.split);
  let c=cache.get(e.capture);if(!c){c=normalizeCapture(loadCapture(e.capture));cache.set(e.capture,c);}check(c.origin===manifest.origin&&digest(c)===e.captureSha256,'Capture digest or origin mismatch.');
  try{const f=summarizeWindow(c,e.start,e.end);check(f.baselineChecked,'Unloaded calibration check missing or failed.');examples.push({...e,profileId:f.profileId,features:[f.meanN,f.peakN,f.rmsRateNps],durationMs:f.durationMs,rateHz:f.rateHz});}catch(err){rejected.push({id:e.id,split:e.split,label:e.label,reason:String(err.message)});}
 }
 const train=examples.filter(e=>e.split==='train'),validation=examples.filter(e=>e.split==='validation'),test=examples.filter(e=>e.split==='test');check(train.length>=3&&validation.length>=3&&test.length>=3,'Need at least three usable examples per split.');
 const labels=[...new Set(train.map(e=>e.label))].sort();check(labels.length>=2&&labels.every(l=>[train,validation,test].every(s=>s.some(e=>e.label===l)))&&examples.every(e=>labels.includes(e.label)),'Each learned label must appear in every split.');
 const profile=train[0].profileId,rate=train[0].rateHz,duration=train[0].durationMs;check(examples.every(e=>e.profileId===profile&&Math.abs(e.rateHz-rate)<=rate*.1&&Math.abs(e.durationMs-duration)<=duration*.1),'Mixing calibration profiles or acquisition protocols is unsupported.');
 const mu=[0,1,2].map(i=>mean(train.map(e=>e.features[i]))),sd=mu.map((m,i)=>Math.max(1e-6,Math.sqrt(mean(train.map(e=>(e.features[i]-m)**2)))));const z=x=>x.map((v,i)=>(v-mu[i])/sd[i]);
 const centers=labels.map(label=>({label,center:[0,1,2].map(i=>mean(train.filter(e=>e.label===label).map(e=>z(e.features)[i])))}));
 const predict=(e,max,margin)=>{const a=centers.map(c=>({label:c.label,d:dist(z(e.features),c.center)})).sort((a,b)=>a.d-b.d);return a[0].d<=max&&a[1].d-a[0].d>=margin?a[0].label:null;};
 const score=(items,max,margin,split)=>{const rows=items.map(e=>({id:e.id,label:e.label,prediction:predict(e,max,margin)}));for(const e of rejected.filter(e=>e.split===split))rows.push({id:e.id,label:e.label,prediction:null});const accepted=rows.filter(e=>e.prediction!==null),correct=accepted.filter(e=>e.label===e.prediction).length;return {rows,coverage:accepted.length/rows.length,accuracyAll:correct/rows.length,accuracyAccepted:accepted.length?correct/accepted.length:null,falseAccepted:accepted.length-correct};};
 const candidates=[];for(const max of [.5,1,2,4])for(const margin of [.1,.5,1]){const s=score(validation,max,margin,'validation');candidates.push({max,margin,coverage:s.coverage,accuracyAll:s.accuracyAll,falseAccepted:s.falseAccepted});}
 candidates.sort((a,b)=>b.accuracyAll-a.accuracyAll||a.falseAccepted-b.falseAccepted||b.coverage-a.coverage||a.max-b.max||b.margin-a.margin);const choice=candidates[0];
 return {schema:'brainsnn-touch-dataset-report/v1',origin:manifest.origin,protocolId:manifest.protocolId,labelReferenceId:manifest.labelReferenceId,manifestSha256:digest(manifest),model:{type:'standardized-nearest-centroid-with-abstention',profileId:profile,labels,mean:mu,scale:sd,centers,maxDistance:choice.max,minMargin:choice.margin},validation:score(validation,choice.max,choice.margin,'validation'),heldOut:score(test,choice.max,choice.margin,'test'),rejected,qualification:'Force-pattern reference baseline, not a validated material, shear, slip, texture or stiffness classifier. Labels and physical independence require external audit.',dispatchAllowed:false};
}
