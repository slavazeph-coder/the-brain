import {checkActions,exactKeys,tenth} from './labels.mjs';

// No footage, filenames, free text, user identities, prices or truck commands.
const recordKeys=['id','approvedAt','version','source','distanceM','loadKg','seconds','dropSec','method','observed','suggested'];
const dbName='grace-pallet-learning-v1';
const between=(v,min,max)=>Number.isFinite(v) && v>=min && v<=max;
const median=values=>{
  const a=[...values].sort((x,y)=>x-y);
  return a.length ? (a[Math.floor((a.length-1)/2)]+a[Math.floor(a.length/2)])/2 : null;
};
function verify(run) {
  if (!exactKeys(run,recordKeys) || run.version!==1 || run.source!=='operator-confirmed-video' ||
      typeof run.id!=='string'|| !/^[a-f0-9]{64}$/.test(run.id) || !Number.isSafeInteger(run.approvedAt) ||
      !between(run.approvedAt,1,8640000000000000) || !between(run.distanceM,1,1000) ||
      !Number.isInteger(run.loadKg) || !between(run.loadKg,1,10000) ||
      !between(run.seconds,1,3600) || !between(run.dropSec,0.1,run.seconds-0.0999)) throw new Error('Invalid observation');
  if(run.method==='manual' && run.observed===null && run.suggested===null) return run;
  if(!['motion','sam-qwen'].includes(run.method)) throw new Error('Unknown labeling method');
  checkActions(run.observed,0,run.seconds,run.dropSec);
  checkActions(run.suggested,0,run.seconds);
  return run;
}
function relative(actions,offset) {
  return actions.map(a=>({...a,startSec:tenth(a.startSec-offset),endSec:tenth(a.endSec-offset)}));
}

// This path is only reached from a fresh local clip, after a separate approval.
// An unverified saved study never has access to the pending clip identity.
export function observation(ticket,confirmed,now=Date.now()){
  if(confirmed!==true || ticket?.source!=='capture' || ticket.evidence?.source!=='local-video' ||
      ticket.evidence.reviewed!==true) throw new Error('Confirm this real recording before learning.');
  const {startSec,dropSec,endSec,annotation,durationSec}=ticket.evidence;
  if(![startSec,dropSec,endSec,durationSec].every(Number.isFinite) || startSec<0 ||
      !(startSec<dropSec && dropSec<endSec && endSec<=durationSec)) throw new Error('Invalid video timing.');
  return verify({
    id:ticket.id, version:1, source:'operator-confirmed-video',approvedAt:now,
    distanceM:ticket.distanceM, loadKg:ticket.loadKg,
    seconds:tenth(endSec-startSec),dropSec:tenth(dropSec-startSec),
    method:annotation?.method??'manual',
    observed:annotation?relative(annotation.actions,startSec):null,
    suggested:annotation?relative(ticket.suggested,startSec):null,
  });
}
export function cohort(runs,settings,exclude) {
  return runs.filter(r=>r.id!==exclude && r.distanceM===settings.distanceM && r.loadKg===settings.loadKg);
}
export function cycleEstimate(runs){
  if(!runs.length)return null;
  const value=median(runs.map(r=>r.seconds));
  return {seconds:tenth(value),deviation:tenth(median(runs.map(r=>Math.abs(r.seconds-value)))),count:runs.length};
}

function boundaries(actions) {
  return ['pickup','drop','return'].map((label,i)=>{
    const a=actions.find(a=>a.label===label);
    return i===0?a.endSec:a.startSec;
  });
}
// Prequential validation: for each approved run, predict with strictly earlier
// runs, then score against that operator's correction and update the estimator.
// Shrink the median residual toward zero and cap shifts at 8% of the cycle.
function estimate(values) {
  const v=median(values)??0;
  return Math.max(-.08, Math.min(.08, v*values.length/(values.length+2)));
}
export function learn(runs,method) {
  const samples=runs.filter(r=>r.method===method && r.observed && r.suggested)
    .sort((a,b)=>a.approvedAt-b.approvedAt || a.id.localeCompare(b.id));
  const residuals=[[],[],[]];
  const raw=[0,0,0], fitted=[0,0,0];
  for(const r of samples) {
    const truth=boundaries(r.observed);
    const proposal=boundaries(r.suggested);
    for(let j=0;j<3;j++){
      const error=truth[j]-proposal[j];
      if(residuals[j].length) {
        raw[j]+=Math.abs(error);
        fitted[j]+=Math.abs(error-estimate(residuals[j])*r.seconds);
      }
      residuals[j].push(error/r.seconds);
    }
  }
  const tested=Math.max(0,samples.length-1);
  const bias=residuals.map((r,j)=>tested>=2 && fitted[j]+.05*tested<raw[j]?estimate(r):0);
  const mae=values=>tested ? tenth(values.reduce((a,b)=>a+b,0)/(3*tested)) : null;
  return {count:samples.length,tested,bias,rawMAE:mae(raw),trialMAE:mae(fitted)};
}

export function adjust(actions,model){
  const start=actions[0].startSec, end=actions.at(-1).endSec;
  const result=checkActions(actions,start,end);
  const splits=[0,result.findIndex(a=>a.label==='drop')-1,result.findIndex(a=>a.label==='drop')];
  for (let j=0;j<splits.length;j++) {
    const left=result[splits[j]],right=result[splits[j]+1];
    const t=tenth(left.endSec+model.bias[j]*(end-start));
    if(t>left.startSec && t<right.endSec) left.endSec=right.startSec=t;
  }
  return checkActions(result,start,end);
}

// Each write is a single transaction. The fingerprint is unique across tabs.
// Models are derived on demand, so revocation removes the run's influence.
async function transact(mode,operation) {
  const db=await new Promise((resolve,reject)=>{
    const open=indexedDB.open(dbName,1);
    open.onupgradeneeded=()=>open.result.createObjectStore('runs',{keyPath:'id'});
    open.onerror=()=>reject(open.error);
    open.onsuccess=()=>resolve(open.result);
  });
  try {
    return await new Promise((resolve,reject)=>{
      const tx=db.transaction('runs',mode);
      let result;
      tx.oncomplete=()=>resolve(result);
      tx.onabort=()=>reject(tx.error??new Error('Could not save approvals on this device.'));
      operation(tx.objectStore('runs'),value=>{result=value;});
    });
  } finally {db.close();}
}
export async function readApprovals() {
  const records=await transact('readonly',(store,done)=>{
    const request=store.getAll();
    request.onsuccess=()=>done(request.result);
  });
  return records.map(verify).sort((a,b)=>a.approvedAt-b.approvedAt);
}
export async function approve(ticket,confirmed) {
  const run=observation(ticket,confirmed);
  const outcome=await transact('readwrite',(store,done)=>{
    const existing=store.getKey(run.id);
    existing.onsuccess=()=>{
      if(existing.result!==undefined) return done('duplicate');
      const n=store.count();
      n.onsuccess=()=>{
        if(n.result>=500)return done('full');
        store.add(run);done('added');
      };
    };
  });
  if(outcome==='duplicate') throw new Error('Already approved. Remove the earlier run to replace its corrections.');
  if(outcome==='full') throw new Error('This browser has 500 approved runs. Remove old runs to continue.');
  return run;
}
export async function revoke(id) {
  if(typeof id!=='string' || !/^[a-f0-9]{64}$/.test(id))throw new Error('Invalid run');
  await transact('readwrite',s=>s.delete(id));
}
export async function forgetAll(){
  await transact('readwrite',s=>s.clear());
}
