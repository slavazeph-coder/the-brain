import test from 'node:test';
import assert from 'node:assert/strict';
import {sample} from '../../brainsnn-r3f-app/public/world/warehouse-sample.mjs';
import {plan,review} from '../../brainsnn-r3f-app/public/world/warehouse-core.mjs';
import {packet,openFile,fingerprint,recordRejection,reviewIncidents,MAX_INCIDENTS} from '../../brainsnn-r3f-app/public/world/warehouse-session.mjs';

function fixture(){const data=sample(),orderId=data.orders[0].id,route=plan(data,orderId);return {data,orderId,route,first:route.visits[0]};}
test('Rejected attempts retain only category and accepted-ledger position, replay across devices',()=>{
  const {data,orderId,route,first}=fixture();
  const privateLocation='PRIVATE WRONG LOCATION',privateProduct='PRIVATE WRONG PRODUCT';
  let history=recordRejection(route,[],[],privateLocation);
  const scans=[first.locationCode];
  history=recordRejection(route,scans,history,privateProduct);
  assert.deepEqual(history,[{afterScan:0,kind:'location-mismatch'},{afterScan:1,kind:'product-mismatch'}]);
  assert.equal(review(route,scans).expected,first.barcode);
  const doc=packet(data,orderId,[],scans,history),raw=JSON.stringify(doc),restored=openFile(raw);
  assert(!raw.includes(privateLocation)&&!raw.includes(privateProduct));
  assert.deepEqual(restored.scans,scans);
  assert.deepEqual(restored.incidents,history);
  const rows=reviewIncidents(plan(restored.data,restored.orderId,restored.closures),restored.scans,restored.incidents);
  assert.equal(rows[0].bin,first.bin);assert.equal(rows[1].sku,first.sku);
  assert.equal(rows[1].units,0);
  scans.push(first.barcode);
  assert.equal(reviewIncidents(route,scans,history).length,2);
});
test('Legacy route files retain their exact digest and reopen with empty incident history',()=>{
  const {data,orderId,route,first}=fixture(),scans=[first.locationCode];
  const content={schema:'brainsnn.warehouse-review/v1',data,orderId,closures:[],scans,route};
  const legacy=packet(data,orderId,[],scans);
  assert.equal(legacy.sha256,fingerprint(content));
  assert(!Object.hasOwn(legacy,'incidents'));
  assert.deepEqual(openFile(JSON.stringify(legacy)).incidents,[]);
  assert.deepEqual(openFile(JSON.stringify(data)).incidents,[]);
});
test('Incident tampering is rejected and resealed impossible contexts still fail replay',()=>{
  const {data,orderId,first}=fixture(),scans=[first.locationCode];
  const history=[{afterScan:0,kind:'location-mismatch'},{afterScan:1,kind:'product-mismatch'}];
  const file=packet(data,orderId,[],scans,history);
  for(const change of [v=>v.incidents.pop(),v=>delete v.incidents,v=>v.data.revision='changed',v=>v.route.distance=1]){
    const next=structuredClone(file);change(next);assert.throws(()=>openFile(JSON.stringify(next)));
  }
  const next=structuredClone(file);next.incidents[1].kind='location-mismatch';
  const {sha256,...content}=next;next.sha256=fingerprint(content);
  assert.throws(()=>openFile(JSON.stringify(next)),/replayed pick step/);
});
test('Malformed incidents, private extra fields, wrong phases and ordering fail closed',()=>{
  const {data,orderId,first}=fixture(),scans=[first.locationCode];
  const bad=[null,{},'events',[null],[[]],[{afterScan:0,kind:'unknown'}],
    [{afterScan:0,kind:'product-mismatch'}],[{afterScan:1,kind:'location-mismatch'}],
    [{afterScan:-1,kind:'location-mismatch'}],[{afterScan:2,kind:'location-mismatch'}],
    [{afterScan:.5,kind:'location-mismatch'}],[{afterScan:false,kind:'location-mismatch'}],
    [{afterScan:0,kind:'location-mismatch',input:'never retain'}],
    [{afterScan:1,kind:'product-mismatch'},{afterScan:0,kind:'location-mismatch'}],
    Array.from({length:MAX_INCIDENTS+1},()=>({afterScan:0,kind:'location-mismatch'}))];
  for(const history of bad)assert.throws(()=>packet(data,orderId,[],scans,history));
  assert.throws(()=>packet(data,orderId,null,scans,[]));
  assert.throws(()=>packet(data,orderId,[],['WRONG'],[]));
  for(const input of [null,{},[],42])assert.throws(()=>openFile(input));
  assert.throws(()=>openFile('é'.repeat(1048577)),/2 MiB/);
  assert.throws(()=>packet({...data,note:'x'.repeat(2097152)},orderId,[],scans,[]),/2 MiB/);
});
test('A matching code, completed pick or full history cannot create a rejection',()=>{
  const {route,first}=fixture();
  assert.throws(()=>recordRejection(route,[],[],first.locationCode),/rejected code/);
  const full=Array.from({length:MAX_INCIDENTS},()=>({afterScan:0,kind:'location-mismatch'}));
  assert.equal(reviewIncidents(route,[],full).length,MAX_INCIDENTS);
  assert.throws(()=>recordRejection(route,[],full,'wrong'),/not retained/);
  assert.equal(full.length,MAX_INCIDENTS);
  const scans=[];
  for(const visit of route.visits.filter(v=>!v.pack)){scans.push(visit.locationCode,...Array(visit.qty).fill(visit.barcode));}
  assert.throws(()=>recordRejection(route,scans,[],'wrong'),/active pick step/);
  assert.throws(()=>reviewIncidents(route,scans,[{afterScan:scans.length,kind:'location-mismatch'}]),/replayed pick step/);
});
