// All label sources are proposals. Only a reviewed, complete out-and-back cycle enters a study.
export const names = Object.freeze({pickup:'Pick up', loaded:'Carry', wait:'Wait', drop:'Set down', return:'Return'});
export const tenth = n => Math.round(n * 10) / 10;
const inRange = (v,a,b) => Number.isFinite(v) && v>=a && v<=b;
function requireValid(ok,message='Invalid pallet labels.') {
  if (!ok) throw new Error(message);
}
export function exactKeys(o,keys) {
  return o && typeof o==='object' && !Array.isArray(o) && Object.keys(o).length===keys.length &&
    keys.every(k=>Object.hasOwn(o,k));
}
export function checkActions(actions,start,end,drop) {
  requireValid(Array.isArray(actions) && actions.length>=4 && actions.length<=32);
  let cursor=start;
  for (const a of actions) {
    requireValid(exactKeys(a,['label','startSec','endSec','confidence']) &&
      typeof a.label==='string' && Object.hasOwn(names,a.label) && inRange(a.confidence,0,1));
    requireValid(a.startSec===cursor && a.endSec>cursor && a.endSec<=end &&
      Number.isFinite(a.endSec) && tenth(a.endSec)===a.endSec, 'Keep the action times in order, in tenths of a second.');
    cursor=a.endSec;
  }
  const sequence=actions.map(a=>a.label).join(' ');
  requireValid(cursor===end && /^pickup loaded(?: wait loaded)*(?: wait)? drop return(?: wait return)*$/.test(sequence),
    'Include pickup, loaded travel, drop and return. Place waits within travel or immediately before set-down.');
  if(drop!==undefined) requireValid(actions.find(a=>a.label==='drop').endSec===drop,'Check the drop time.');
  return actions.map(a=>({...a}));
}

export function readTimeline(timeline, marks) {
  requireValid(exactKeys(timeline,['method','actions']) && ['motion','sam-qwen'].includes(timeline.method));
  return {method:timeline.method, actions:checkActions(timeline.actions,marks.startSec,marks.endSec,marks.dropSec)};
}

async function digest(buffer) {
  const bytes = await crypto.subtle.digest('SHA-256',buffer);
  return Array.from(new Uint8Array(bytes), b=>b.toString(16).padStart(2,'0')).join('');
}
// Content identity for local deduplication, independent of filename and bounded in memory.
export async function clipKey(file,signal,onSource) {
  const marker='freebrainsnn.pallet.synthetic.v1';
  const synthetic=file.size>=marker.length && await file.slice(-marker.length).text()===marker;
  onSource?.(synthetic);
  if(synthetic)return 'synthetic';
  const parts=[];
  for (let i=0;i<file.size;i+=8*1024*1024) {
    if(signal?.aborted)return null;
    parts.push(await digest(await file.slice(i,i+8*1024*1024).arrayBuffer()));
  }
  return digest(new TextEncoder().encode(parts.join('')));
}
export async function importSemantic(data,file,durationSec) {
  requireValid(exactKeys(data,['schema','method','sha256','durationSec','actions','tracks']) &&
    data.schema==='brainsnn.pallet.labels.v1' && data.method==='sam-qwen' &&
    typeof data.sha256==='string' && /^[a-f0-9]{64}$/.test(data.sha256) &&
    inRange(durationSec,4,300) && data.durationSec===durationSec && file?.size>0 && file.size<=250*1024**2,
    'Choose a matching SAM + Qwen label file for one complete move (4–300 s, up to 250 MiB).');
  const actions=checkActions(data.actions,0,durationSec);
  requireValid(Array.isArray(data.tracks) && data.tracks.length>=3 && data.tracks.length<=120);
  let previous=-1;
  const tracks=data.tracks.map(box=>{
    requireValid(exactKeys(box,['timeSec','x','y','w','h']) && inRange(box.timeSec,0,durationSec) &&
      box.timeSec>previous && [box.x,box.y,box.w,box.h].every(v=>inRange(v,0,1)) &&
      box.w>0 && box.h>0 && box.x+box.w<=1.000001 && box.y+box.h<=1.000001);
    previous=box.timeSec;
    return {...box};
  });
  const spread=values=>Math.max(...values)-Math.min(...values);
  requireValid(Math.max(spread(tracks.map(b=>b.x+b.w/2)),spread(tracks.map(b=>b.y+b.h/2)))>=.02999,
    'A moving pallet track is required.');
  requireValid(await digest(await file.arrayBuffer())===data.sha256,'The labels belong to a different video.');
  return {method:data.method,actions,tracks};
}

export function segments(actions){
  return actions.map(a=>a.label+' '+a.startSec+'–'+a.endSec+'s').join(' · ');
}
