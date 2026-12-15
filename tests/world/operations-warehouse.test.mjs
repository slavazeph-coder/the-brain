import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {validate,plan,review,suggest,directions} from '../../brainsnn-r3f-app/public/world/warehouse-core.mjs';
import {sample} from '../../brainsnn-r3f-app/public/world/warehouse-sample.mjs';
import {packet,openFile,pickerKey,fingerprint,linkedOrder} from '../../brainsnn-r3f-app/public/world/warehouse-session.mjs';
import {sceneData,routePose} from '../../brainsnn-r3f-app/public/world/warehouse-view.mjs';
import {siteTools} from '../../brainsnn-r3f-app/public/world/playground-catalog.mjs';
import {isWorkbenchPage} from '../../brainsnn-r3f-app/public/world/studio.mjs';

test('warehouse is a registered Industrial planning mode with local shell resources',()=>{
  const entry=siteTools.find(t=>t.slug==='warehouse-picking');
  assert.equal(entry.target,'/world/industrial-planning.html?mode=warehouse');
  assert.ok(isWorkbenchPage(entry.target));
  assert.ok(!isWorkbenchPage(entry.target+'&url=external'));
  const shell=readFileSync(new URL('../../brainsnn-r3f-app/public/world/sw.js',import.meta.url),'utf8');
  for (const asset of ['warehouse-core.mjs','warehouse-view.mjs','warehouse-sample.mjs','warehouse-session.mjs','warehouse-ui.mjs','warehouse.css','vendor/warehouse-3d.js']) {
    assert.ok(shell.includes("'./"+asset+"'"));
  }
});

// Independent all-pairs shortest paths + every permutation. No production
// distance functions and no dependency on the planner's chosen order.
function exhaustive(d,order,blocked=[]) {
  const node=id=>d.nodes.findIndex(n=>n.id===id);
  const V=d.nodes.length;
  const m=d.nodes.map((_,i)=>d.nodes.map((_,j)=>i===j?0:Infinity));
  for (const e of d.edges) if(!e.closed&&!blocked.includes(e.id)) {
    const a=node(e.a),b=node(e.b),p=d.nodes[a],q=d.nodes[b];
    m[a][b]=Math.abs(p.x-q.x)+Math.abs(p.z-q.z);
    if(!e.oneWay)m[b][a]=m[a][b];
  }
  for(let k=0;k<V;k++)for(let i=0;i<V;i++)for(let j=0;j<V;j++)m[i][j]=Math.min(m[i][j],m[i][k]+m[k][j]);
  let count=0,best=Infinity;
  function walk(v,left,cost){
    if(!left.length){best=Math.min(cost+m[v][node(d.finish)],best);count++;return;}
    left.forEach((t,i)=>walk(t,left.filter((_,j)=>j!==i),cost+m[v][t]));
  }
  walk(node(d.start),order.lines.map(l=>node(d.bins.find(b=>b.id===l.bin).node)),0);
  return {count,best};
}

test('six picks, four zones, all 720 stop orders including packing and a blocked crossing',()=>{
  const d=sample(), order=d.orders[0];
  for(const blocked of [[],['North · A–B']]){
    const route=plan(d,order.id,blocked);
    const {best,count}=exhaustive(d,order,blocked);
    assert.equal(count,720); assert.equal(route.distance,best);
    assert.equal(best,blocked.length?120:115);
    if(!blocked.length)assert.equal(route.listed,200);
    assert.equal(route.visits.length,7);assert.equal(route.visits.at(-1).pack,true);
    assert.equal(new Set(route.visits.slice(0,6).map(v=>v.zone)).size,4);
    assert.equal(route.path[0],d.start);assert.equal(route.path.at(-1),d.finish);
    assert.equal(route.visits.reduce((s,v)=>s+v.distance,0),best);
    assert.deepEqual(plan(d,order.id,blocked),route);
    route.edges.forEach((id,i)=>{
      assert.ok(!blocked.includes(id));
      const {a,b}=d.edges.find(e=>e.id===id);
      assert.deepEqual([a,b].sort(),route.path.slice(i,i+2).sort());
    });
  }
});

test('unknown, disconnected and one-way links never become shortcuts',()=>{
  const d=sample(), o=d.orders[0];
  assert.throws(()=>plan(d,o.id,['bogus']),/Unknown/);
  d.edges.find(e=>e.a==='Dispatch').closed=true;
  assert.throws(()=>plan(d,o.id),/No complete route/);
  const a=sample();
  Object.assign(a.edges[0],{oneWay:true,a:'West',b:'Dispatch'});
  assert.throws(()=>plan(a,o.id),/No complete route/);
  const b=sample();b.edges.find(e=>e.id==='Centre · C–D').oneWay=true;
  assert.equal(plan(b,o.id).distance,exhaustive(b,o).best);
});

test('shelf code, product and unit count are distinct checks and replay never picks',()=>{
  const d=sample(), route=plan(d,d.orders[1].id), original=structuredClone(d), log=[];
  const {nodes}=sceneData(d);
  for(const [index,v] of route.visits.entries()){
    const state=review(route,log);
    assert.equal(state.index,index);
    if(v.pack)break;
    assert.throws(()=>review(route,[...log,v.barcode]),/location/);
    assert.throws(()=>review(route,[...log,'WRONG']),/location/);
    log.push(v.locationCode);
    assert.throws(()=>review(route,[...log,v.locationCode]),/Product/);
    for(let unit=0;unit<v.qty;unit++){
      assert.equal(review(route,log).units,unit);
      log.push(v.barcode);
    }
  }
  assert.equal(review(route,log).visit.pack,true);
  assert.throws(()=>review(route,[...log,'EXTRA']),/All picks/);
  const pose=routePose(route,nodes,route.distance);
  assert.equal(pose.z,nodes.get(d.finish).z);assert.equal(pose.x,nodes.get(d.finish).x);
  assert.deepEqual(d,original);
});

test('route files carry verified progress, reject tampering and re-plan on open',()=>{
  const d=sample(), o=d.orders[0].id, first=plan(d,o).visits[0];
  const file=packet(d,o,[],[first.locationCode]);
  const restored=openFile(JSON.stringify(file));
  assert.deepEqual(restored.scans,[first.locationCode]);
  assert.equal(review(plan(restored.data,restored.orderId),restored.scans).expected,first.barcode);
  for(const change of [v=>v.route.distance=1,v=>v.data.revision='new',v=>v.scans.push('FAKE'),v=>v.closures.push('North · A–B')]){
    const clone=structuredClone(file);change(clone);
    assert.throws(()=>openFile(JSON.stringify(clone)));
  }
  assert.throws(()=>openFile('x'.repeat(2097153)),/2 MiB/);
});

test('duplicate faces, nonfinite values, missing items, over-reservation and oversized orders fail',()=>{
  for (const fault of [v=>v.nodes[0].x=NaN,v=>v.bins[2].reserved=100,v=>v.bins[1].side='left',
    v=>v.bins[1].barcode=v.bins[2].barcode,v=>v.orders[0].lines.push(...v.orders[0].lines),
    v=>v.orders[0].lines[0].qty=10001,v=>v.bins[0].capacity=0,v=>v.equipment[1].status='typo']){
    const d=sample();fault(d);assert.throws(()=>validate(d));
  }
  const d=sample();d.orders[0].lines[0].sku='OTHER';
  assert.throws(()=>plan(d,d.orders[0].id),/Stock has changed/);
});

test('slotting accounts for demand, size, reservations, order holds and inaccessible slots',()=>{
  const d=sample(), original=structuredClone(d), picks=suggest(d);
  assert.deepEqual(picks[0],{from:'D-14',to:'A-01',moves:75,saving:2625,sku:'PT-1261'});
  assert.equal(new Set(picks.map(b=>b.to)).size,picks.length);
  assert.equal(new Set(picks.map(b=>b.from)).size,picks.length);
  assert.deepEqual(d,original);
  d.bins.find(b=>b.id==='A-01').capacity=1;
  d.bins.find(b=>b.id==='D-14').reserved=1;
  d.bins.find(b=>b.id==='B-03').group='cold';
  assert.ok(suggest(d).every(p=>p.from!=='D-14'&&!['A-01','B-03'].includes(p.to)));
  assert.deepEqual(suggest(d,[d.edges[0].id]),[]);
});

test('consecutive straight segments are consolidated and same-node faces need no trip',()=>{
  const d=sample();
  const {nodes}=validate(d);
  assert.deepEqual(directions(['Dispatch','West','A0','A1','A2'],nodes),['Head north 4 m','Right east 4 m','Left north 5 m']);
  d.orders[0].lines=['A-03','A-04'].map(bin=>({bin,sku:d.bins.find(b=>b.id===bin).sku,qty:1}));
  assert.equal(plan(d,d.orders[0].id).visits[1].distance,0);
});

test('a picker link selects exactly one order and refuses modified geometry or stock',()=>{
  const d=sample(),order=d.orders[1];
  const hash='#pick='+fingerprint(order.id)+'.'+pickerKey(d,order.id);
  assert.equal(linkedOrder(d,hash),order.id);
  d.equipment[0].status='idle';
  assert.equal(linkedOrder(d,hash),order.id);
  assert.throws(()=>linkedOrder(d,hash.slice(0,-1)));
  d.bins.find(b=>b.id===order.lines[0].bin).qty+=1;
  assert.throws(()=>linkedOrder(d,hash));
  d.nodes[0].z++;
  assert.throws(()=>linkedOrder(d,hash));
  assert.throws(()=>linkedOrder({...d,orders:[]},hash));
});
