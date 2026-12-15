import {sha256} from './projects-sha256.mjs';
import {plan,review,validate,MAX_BYTES} from './warehouse-core.mjs';

export const fingerprint=value=>Array.from(sha256(new TextEncoder().encode(JSON.stringify(value))),b=>b.toString(16).padStart(2,'0')).join('');
const schema='brainsnn.warehouse-review/v1';
export function packet(data,orderId,closures,scans) {
  const route=plan(data,orderId,closures);
  review(route,scans);
  const content={schema,data,orderId,closures,scans,route};
  const file={...content,sha256:fingerprint(content)};
  if(new TextEncoder().encode(JSON.stringify(file)).length>MAX_BYTES) throw Error('This route file exceeds 2 MiB.');
  return file;
}

export function openFile(input) {
  if(new TextEncoder().encode(input).length>MAX_BYTES) throw Error('Maximum file size is 2 MiB.');
  const parsed=JSON.parse(input);
  if(parsed?.schema!==schema) {
    validate(parsed);
    return {data:parsed,orderId:parsed.orders[0]?.id,closures:[],scans:[]};
  }
  const {data,orderId,closures,scans}=parsed;
  if(!Array.isArray(closures)||closures.length>1200||!Array.isArray(scans)) throw Error('Invalid route file.');
  const rebuilt=packet(data,orderId,closures,scans);
  if(rebuilt.sha256!==parsed.sha256 || fingerprint(rebuilt.route)!==fingerprint(parsed.route)) throw Error('The snapshot, route or scan history changed. Re-export the route.');
  return {data,orderId,closures,scans};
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
