/** Portable native-episode review. Metrics are recomputed from retained observations. */
import {verifyEpisodeSpatial} from './embodied-site.mjs';
export const EPISODE_SCHEMA='brainsnn-embodied-episode/v1',STUDY_SCHEMA='brainsnn-embodied-study/v1';
export const DEFAULT_TASK=Object.freeze({id:'compliant-grasp',seed:7,durationS:4,controlDtS:.02,massKg:.08,frictionBefore:.8,frictionAfter:.35,disturbanceAtS:2,maxGripN:8,visionEnabled:true,forceLimitN:8,minObjectHeightM:.055,split:'development'});
const object=x=>x!==null&&typeof x==='object'&&!Array.isArray(x);
const ensure=(yes,message)=>{if(!yes)throw Error(message);};
const num=(x,lo,hi,name)=>{ensure(typeof x==='number'&&Number.isFinite(x)&&x>=lo&&x<=hi,`${name} is outside its finite bounds.`);return x;};
const integer=(x,lo,hi,name)=>{num(x,lo,hi,name);ensure(Number.isInteger(x),`${name} must be an integer.`);return x;};
const vector=(x,n,lo,hi,name)=>{ensure(Array.isArray(x)&&x.length===n,`${name} requires ${n} values.`);x.forEach(v=>num(v,lo,hi,name));};
export function equivalent(a,b){if(typeof a==='number'&&typeof b==='number')return Number.isFinite(a)&&Number.isFinite(b)&&Math.abs(a-b)<=1e-8+1e-8*Math.max(Math.abs(a),Math.abs(b));if(Array.isArray(a)&&Array.isArray(b))return a.length===b.length&&a.every((v,i)=>equivalent(v,b[i]));if(object(a)&&object(b))return Object.keys(a).length===Object.keys(b).length&&Object.keys(a).every(k=>Object.hasOwn(b,k)&&equivalent(a[k],b[k]));return a===b;}
const stable=x=>Array.isArray(x)?x.map(stable):object(x)?Object.fromEntries(Object.keys(x).sort().map(k=>[k,stable(x[k])])):x;
function bounded(x,depth=0){ensure(depth<=12,'Metadata nesting exceeds limit.');if(x===null||typeof x==='boolean')return;if(typeof x==='number'){num(x,-1e15,1e15,'metadata');return;}if(typeof x==='string'){ensure(x.length<=8192&&!x.includes('\0'),'Metadata string exceeds limit.');return;}if(Array.isArray(x)){ensure(x.length<=4096,'Metadata array exceeds limit.');x.forEach(v=>bounded(v,depth+1));return;}ensure(object(x)&&Object.keys(x).length<=128,'Invalid metadata.');for(const [k,v]of Object.entries(x)){ensure(k.length<=128&&!['__proto__','constructor','prototype'].includes(k),'Invalid metadata key.');bounded(v,depth+1);}}
export function normalizeTask(input={}){
  ensure(object(input),'Task must be an object.');ensure(Object.keys(input).every(k=>Object.hasOwn(DEFAULT_TASK,k)),'Unknown task parameter.');const c={...DEFAULT_TASK,...input};
  ensure(c.id==='compliant-grasp','Unsupported physical task.');integer(c.seed,0,2147483647,'seed');
  for(const [k,lo,hi]of[['durationS',.5,10],['controlDtS',.005,.05],['massKg',.03,.3],['frictionBefore',.05,1.5],['frictionAfter',.05,1.5],['maxGripN',.1,12],['forceLimitN',.1,30],['minObjectHeightM',.03,.09]])num(c[k],lo,hi,k);
  num(c.disturbanceAtS,.1,c.durationS,'disturbanceAtS');const steps=c.durationS/c.controlDtS;ensure(Math.abs(steps-Math.round(steps))<1e-8&&Math.round(steps)+1<=2001,'Duration must contain bounded whole control intervals.');
  ensure(typeof c.visionEnabled==='boolean'&&['development','held-out'].includes(c.split),'Invalid task vision or split.');return c;
}
export function computeMetrics(frames,task,runtime,completed){
  const empty={frameCount:0,durationS:0,contactFraction:0,bilateralContactFraction:0,peakNormalForceN:0,peakGripN:0,normalImpulseNs:0,slipDistanceM:0,forceLimitViolations:0,neuralSpikeCount:0,controlUpdates:0,finalObjectHeightM:null,minimumObjectHeightM:null,heldAfterRelease:false,dropped:false,postReleaseSamples:0,maxObservationAgeS:0};if(!frames.length)return empty;
  let contact=0,bilateral=0,spikes=0,violations=0,impulse=0,distance=0,age=0,peakForce=0,peakGrip=0;const release=(runtime.supportWithdrawalS??[.7,.9])[1],after=[];
  for(let i=0;i<frames.length;i++){
    const row=frames[i],force=row.observation.normalForceN;peakForce=Math.max(peakForce,...force);peakGrip=Math.max(peakGrip,row.action.gripN);spikes+=row.neural.spikes.length;
    if(i){const dt=row.tS-frames[i-1].tS,active=force.map(x=>x>=.01);contact+=Number(active.some(Boolean));bilateral+=Number(active.every(Boolean));violations+=Number(Math.max(...force)>task.forceLimitN);impulse+=force.reduce((a,b)=>a+b,0)*dt;distance+=row.observation.slipMps.reduce((a,b)=>a+Math.abs(b),0)/2*dt;age=Math.max(age,row.tS-row.neural.observedAtS);}
    if(row.tS>=release-1e-9)after.push(row);
  }
  const heights=frames.map(f=>f.observation.objectPositionM[2]),dropped=after.some(f=>f.observation.objectPositionM[2]<task.minObjectHeightM),held=Boolean(completed&&after.length&&!dropped&&frames.at(-1).observation.normalForceN.every(x=>x>=.01));
  return{frameCount:frames.length,durationS:frames.at(-1).tS,contactFraction:frames.length>1?contact/(frames.length-1):0,bilateralContactFraction:frames.length>1?bilateral/(frames.length-1):0,peakNormalForceN:peakForce,peakGripN:peakGrip,normalImpulseNs:impulse,slipDistanceM:distance,forceLimitViolations:violations,neuralSpikeCount:spikes,controlUpdates:frames.length-1,finalObjectHeightM:heights.at(-1),minimumObjectHeightM:Math.min(...heights),heldAfterRelease:held,dropped,postReleaseSamples:after.length,maxObservationAgeS:age};
}
function observation(obs){
  ensure(object(obs),'Invalid observation.');num(obs.tS,0,10.000001,'observation time');for(const k of['normalForceN','shearForceN'])vector(obs[k],2,0,10000,k);vector(obs.slipMps,2,-100,100,'slipMps');
  ensure(Array.isArray(obs.jointPositionRad)&&obs.jointPositionRad.length>=1&&obs.jointPositionRad.length<=64,'Invalid joint state.');obs.jointPositionRad.forEach(x=>num(x,-100,100,'joint position'));
  ensure(Array.isArray(obs.taxelPositionsM)&&obs.taxelPositionsM.length===2,'Expected two tactile positions.');obs.taxelPositionsM.forEach(x=>vector(x,3,-100,100,'taxel position'));vector(obs.objectPositionM,3,-100,100,'object position');vector(obs.objectVelocityMps,3,-100,100,'object velocity');ensure(typeof obs.objectVisible==='boolean','Invalid vision validity.');integer(obs.contactCount,0,100000,'contact count');
  if(obs.frameId!==undefined)ensure(obs.frameId==='embodied-fixture-z-up','Observation coordinate frame differs.');
  if(obs.fingerPointsM!==undefined){ensure(Array.isArray(obs.fingerPointsM)&&obs.fingerPointsM.length===2,'Invalid finger geometry.');obs.fingerPointsM.forEach(points=>{ensure(Array.isArray(points)&&points.length>=2&&points.length<=64,'Invalid finger samples.');points.forEach(p=>vector(p,3,-100,100,'finger point'));});}
  if(obs.objectQuaternionWxyz!==undefined){vector(obs.objectQuaternionWxyz,4,-1.0001,1.0001,'object quaternion');ensure(Math.abs(Math.hypot(...obs.objectQuaternionWxyz)-1)<1e-4,'Invalid object rotation.');}
  if(obs.geometry!==undefined){
    ensure(object(obs.geometry)&&equivalent(Object.keys(obs.geometry),['pads']),'Unsupported observation geometry.');
    const pads=obs.geometry.pads;ensure(Array.isArray(pads)&&pads.length===2,'Expected two native pad poses.');
    pads.forEach((pad,i)=>{ensure(object(pad)&&equivalent(Object.keys(pad).sort(),['side','positionM','quaternionWxyz','sizeM'].sort())&&pad.side===['left','right'][i],'Invalid native pad identity.');vector(pad.positionM,3,-100,100,'pad position');vector(pad.sizeM,3,.0001,10,'pad size');vector(pad.quaternionWxyz,4,-1.0001,1.0001,'pad quaternion');ensure(Math.abs(Math.hypot(...pad.quaternionWxyz)-1)<1e-4,'Invalid pad rotation.');});
  }
  if(obs.supportPositionM!==undefined)vector(obs.supportPositionM,3,-100,100,'support position');bounded(obs);
}
export function validateEpisode(value){
  ensure(object(value)&&value.schema===EPISODE_SCHEMA&&value.origin==='simulated','Unsupported embodied episode.');
  ensure(Object.keys(value).every(k=>['schema','origin','runtime','task','controller','frames','metrics','evidence','status','failure','initialObservation','siteBinding'].includes(k)),'Unknown episode field.');
  const task=normalizeTask(value.task),r=value.runtime,c=value.controller;ensure(object(r)&&['mujoco','sorosimpp'].includes(r.engine),'Unsupported physics source.');ensure(r.frameId==='embodied-fixture-z-up'&&r.units==='metres','Unsupported frame or units.');
  for(const k of['physicsExecuted','policyExecuted'])ensure(typeof r[k]==='boolean','Execution flags must be explicit.');
  for(const k of['biological','physicalRobot','calibratedHardware'])if(Object.hasOwn(r,k))ensure(r[k]===false,'Runtime makes an unsupported qualification claim.');
  ensure(['completed','failed'].includes(value.status),'Invalid episode status.');const done=value.status==='completed';if(done)ensure(value.failure===null&&r.physicsExecuted&&r.policyExecuted,'Completed trial requires both physics and policy execution.');else ensure(object(value.failure)&&['stage','type','message'].every(k=>typeof value.failure[k]==='string'&&value.failure[k].length>0&&value.failure[k].length<=500),'Failure details are missing.');
  if(r.physicsExecuted){ensure(typeof r.version==='string'&&r.version&&/^[a-f0-9]{64}$/.test(r.modelSha256??''),'Native runtime identity is missing.');num(r.integrationDtS,1e-6,.05,'integrationDtS');}
  if(r.supportWithdrawalS!==undefined){vector(r.supportWithdrawalS,2,0,10,'support withdrawal');ensure(r.supportWithdrawalS[0]<r.supportWithdrawalS[1],'Invalid support withdrawal interval.');}
  if(r.objectSizeM!==undefined)vector(r.objectSizeM,3,.0001,10,'object size');
  ensure(object(c)&&['feedback','snn','cl-sdk'].includes(c.kind)&&['none','no-touch','no-proprioception','no-vision'].includes(c.ablation),'Unsupported controller.');
  ensure(c.biological===false,'Portable trials cannot assert biological execution.');
  const expected={physics:r.physicsExecuted?'native-simulation':'not-executed',biological:false,physicalRobot:false,controllerLearning:c.kind==='cl-sdk'?'sdk-control-only':'fixed-rule-adaptation'};ensure(equivalent(value.evidence,expected),'Unsupported biological, hardware or learning claim.');
  const frames=value.frames;ensure(Array.isArray(frames)&&frames.length<=2001,'Frame count exceeds limit.');if(done)ensure(frames.length===Math.round(task.durationS/task.controlDtS)+1,'Completed trial does not span its duration.');
  for(let i=0;i<frames.length;i++){
    const f=frames[i];ensure(object(f)&&Object.keys(f).every(k=>['seq','tS','observation','neural','action','spatial'].includes(k)),'Invalid frame.');ensure(f.seq===i,'Frame sequence is not contiguous.');num(f.tS,0,task.durationS+1e-7,'frame clock');ensure(Math.abs(f.tS-i*task.controlDtS)<1e-7,'Frame clock differs from the control interval.');observation(f.observation);ensure(Math.abs(f.tS-f.observation.tS)<1e-8,'Observation clock differs.');
    ensure(object(f.action)&&Object.keys(f.action).length===1,'Invalid action.');num(f.action.gripN,0,task.maxGripN,'grip command');const n=f.neural,previous=i?frames[i-1].tS:0;ensure(object(n)&&n.kind===c.kind,'Neural source differs.');num(n.observedAtS,0,f.tS,'observation clock');ensure(Math.abs(n.observedAtS-previous)<1e-8,'Action must consume the preceding observation.');ensure(Array.isArray(n.spikes)&&n.spikes.length<=2048,'Neural event count exceeds limit.');
    for(const s of n.spikes){ensure(object(s),'Invalid neural event.');integer(s.channel,0,1023,'spike channel');num(s.tMs,previous*1000-1e-6,f.tS*1000+1e-6,'spike time');ensure(['increase','decrease','sensory-on','sensory-off','recorded'].includes(s.polarity),'Invalid spike polarity.');}bounded(f);
  }
  ensure(equivalent(value.metrics,computeMetrics(frames,task,r,done)),'Episode metrics differ from the recorded trace.');bounded(r);bounded(c);if(value.siteBinding!==undefined)bounded(value.siteBinding);verifyEpisodeSpatial(value);return value;
}
export function compareEpisodes(episodes){
  const groups=new Map();episodes.forEach((e,i)=>{const key=JSON.stringify(stable({task:e.task,engine:e.runtime.engine,modelSha256:e.runtime.modelSha256??null,ablation:e.controller.ablation}));const g=groups.get(key)??{};ensure(!Object.hasOwn(g,e.controller.kind),'Duplicate controller in a matched trial.');g[e.controller.kind]=i;groups.set(key,g);});
  return[...groups.values()].filter(g=>g.feedback!==undefined&&g.snn!==undefined).map(g=>{const a=episodes[g.feedback],b=episodes[g.snn],complete=a.status==='completed'&&b.status==='completed';return{feedbackIndex:g.feedback,snnIndex:g.snn,comparable:complete,reason:complete?null:'A matched execution failed; no performance delta is claimed.',heldDifference:complete?Number(b.metrics.heldAfterRelease)-Number(a.metrics.heldAfterRelease):null,peakForceDifferenceN:complete?b.metrics.peakNormalForceN-a.metrics.peakNormalForceN:null,slipDistanceDifferenceM:complete?b.metrics.slipDistanceM-a.metrics.slipDistanceM:null};});
}
export function makeStudy(episodes){return{schema:STUDY_SCHEMA,origin:'simulated',protocol:{id:'matched-grasp/v1',description:'Same task, model, seed and ablation; fixed controller parameters.'},episodes,pairs:compareEpisodes(episodes)};}
export function validateRecord(value){if(value?.schema===EPISODE_SCHEMA){validateEpisode(value);return makeStudy([value]);}ensure(object(value)&&value.schema===STUDY_SCHEMA&&value.origin==='simulated','Open a native embodied episode or study.');ensure(equivalent(Object.keys(value).sort(),['schema','origin','protocol','episodes','pairs'].sort()),'Unknown study field.');ensure(Array.isArray(value.episodes)&&value.episodes.length>=1&&value.episodes.length<=48,'Invalid study size.');value.episodes.forEach(validateEpisode);ensure(equivalent(value.pairs,compareEpisodes(value.episodes)),'Comparison differs from its episodes.');bounded(value.protocol);return value;}
function canonicalModelBundle(bundle){
  ensure(object(bundle)&&Object.values(bundle).every(value=>typeof value==='string'),'Model bundle must map source names to text.');
  // Python canonical_bytes uses ensure_ascii=True and Unicode code-point key
  // order. JS default sorting uses UTF-16 units, and JSON.stringify keeps most
  // Unicode literal; both would change the digest of an otherwise equal bundle.
  const quote=value=>JSON.stringify(value).replace(/[\u007f-\uffff]/g,char=>'\\u'+char.charCodeAt(0).toString(16).padStart(4,'0'));
  const compare=(a,b)=>{const x=Array.from(a,letter=>letter.codePointAt(0)),y=Array.from(b,letter=>letter.codePointAt(0));for(let i=0;i<Math.min(x.length,y.length);i++)if(x[i]!==y[i])return x[i]-y[i];return x.length-y.length;};
  return'{'+Object.keys(bundle).sort(compare).map(key=>quote(key)+':'+quote(bundle[key])).join(',')+'}';
}
const digestText=async text=>Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(text))),value=>value.toString(16).padStart(2,'0')).join('');
export async function verifyRecord(value){
  const record=validateRecord(value);
  for(const episode of record.episodes){
    const r=episode.runtime;
    if(Object.hasOwn(r,'modelXml')){ensure(typeof r.modelXml==='string','Retained physics source must be text.');ensure(await digestText(r.modelXml)===r.modelSha256,'Physics model hash differs from its retained source.');}
    if(Object.hasOwn(r,'modelBundle'))ensure(await digestText(canonicalModelBundle(r.modelBundle))===r.modelSha256,'Physics model hash differs from its retained bundle.');
  }
  return record;
}
