import {sha256} from './projects-sha256.mjs';
import {plan,review,validate,MAX_BYTES} from './warehouse-core.mjs';

export const fingerprint=value=>Array.from(sha256(new TextEncoder().encode(JSON.stringify(value))),b=>b.toString(16).padStart(2,'0')).join('');
const schema='brainsnn.warehouse-review/v1';
export const MAX_INCIDENTS=128;

// Retain only the accepted-ledger position and mismatch category. Rejected
// input strings never enter this record. Replay verifies context, not the
// provenance of a reported attempt or a physical pick.
export function reviewIncidents(route,scans,incidents) {
  review(route,scans);
  if(!Array.isArray(incidents)||incidents.length>MAX_INCIDENTS)throw Error('Keep at most 128 rejected-scan incidents.');
  let prior=0;
  const cache=new Map();
  return incidents.map((event,index)=>{
    if(!event||typeof event!=='object'||Array.isArray(event)||Object.keys(event).sort().join(',')!=='afterScan,kind'||
      !Number.isSafeInteger(event.afterScan)||event.afterScan<prior||event.afterScan>scans.length||
      !['location-mismatch','product-mismatch'].includes(event.kind))throw Error('Invalid rejected-scan incident.');
    prior=event.afterScan;
    if(!cache.has(prior))cache.set(prior,review(route,scans.slice(0,prior)));
    const state=cache.get(prior),expected=state.located?'product-mismatch':'location-mismatch';
    if(state.visit.pack||event.kind!==expected)throw Error('Rejected-scan incident does not match the replayed pick step.');
    return {number:index+1,afterScan:prior,kind:event.kind,bin:state.visit.bin,sku:state.visit.sku,units:state.units};
  });
}

export function recordRejection(route,scans,incidents,input) {
  reviewIncidents(route,scans,incidents);
  const state=review(route,scans);
  if(state.visit.pack||typeof input!=='string'||input===state.expected)throw Error('Only a rejected code at an active pick step can be recorded.');
  if(incidents.length>=MAX_INCIDENTS)throw Error('History full: this rejected attempt was not retained. Export and reset the review before recording more.');
  return [...incidents,{afterScan:scans.length,kind:state.located?'product-mismatch':'location-mismatch'}];
}

export function packet(data,orderId,closures,scans,incidents) {
  if(!Array.isArray(closures)||closures.length>1200)throw Error('Invalid route closures.');
  const route=plan(data,orderId,closures);
  review(route,scans);
  const content={schema,data,orderId,closures,scans,route};
  if(incidents!==undefined){
    reviewIncidents(route,scans,incidents);
    content.incidents=incidents.map(({afterScan,kind})=>({afterScan,kind}));
  }
  const file={...content,sha256:fingerprint(content)};
  if(new TextEncoder().encode(JSON.stringify(file)).length>MAX_BYTES) throw Error('This route file exceeds 2 MiB.');
  return file;
}

export function openFile(input) {
  if(typeof input!=='string')throw Error('Open a JSON text file.');
  if(new TextEncoder().encode(input).length>MAX_BYTES) throw Error('Maximum file size is 2 MiB.');
  const parsed=JSON.parse(input);
  if(parsed?.schema!==schema) {
    validate(parsed);
    return {data:parsed,orderId:parsed.orders[0]?.id,closures:[],scans:[],incidents:[]};
  }
  const {data,orderId,closures,scans}=parsed;
  if(!Array.isArray(closures)||closures.length>1200||!Array.isArray(scans)) throw Error('Invalid route file.');
  const incidents=Object.hasOwn(parsed,'incidents')?parsed.incidents:undefined;
  const rebuilt=packet(data,orderId,closures,scans,incidents);
  if(rebuilt.sha256!==parsed.sha256 || fingerprint(rebuilt.route)!==fingerprint(parsed.route)) throw Error('The snapshot, route or scan history changed. Re-export the route.');
  return {data,orderId,closures,scans,incidents:incidents??[]};
}

// Opaque fragment for a signed-in picker. It holds no order data, session keys
// or permissions. Resolve against the recipient's own fresh feed and re-plan.
export function pickerKey(data,orderId) {
  const order=data.orders.find(o=>o.id===orderId);
  if(!order)throw Error('This transfer is unavailable.');
  return fingerprint([data.site,data.revision,data.start,data.finish,data.nodes,data.edges,order,
    order.lines.map(l=>data.bins.find(b=>b.id===l.bin)),plan(data,orderId)]);
}
export function linkedOrder(data,hash) {
  const match=/^#pick=([a-f0-9]{64})\.([a-f0-9]{64})$/.exec(hash);
  const order=match&&data.orders.find(o=>fingerprint(o.id)===match[1]);
  if(!order||pickerKey(data,order.id)!==match[2])throw Error('The linked order or route changed. Request a fresh link.');
  return order.id;
}
