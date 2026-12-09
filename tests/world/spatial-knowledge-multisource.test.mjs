import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {buildGraph,executeQuery,answer,verifyAnswer,compileQuestion,querySchema,QUERY,MAX_BYTES} from '../../brainsnn-r3f-app/public/world/spatial-knowledge-multisource.mjs';
import {sampleWorld} from '../../brainsnn-r3f-app/public/world/core.mjs';
import * as original from '../../brainsnn-r3f-app/public/world/spatial-knowledge.mjs';
import {findToolBySlug,workspaceChapters} from '../../brainsnn-r3f-app/public/world/playground-catalog.mjs';
import {chapters} from '../../brainsnn-r3f-app/public/world/showcase-features.mjs';

const root=new URL('../../brainsnn-r3f-app/public/world/street/assets/reference/',import.meta.url);
const bytes=await readFile(new URL('municipal-massing-2025.geojson',root));
const provenanceBytes=await readFile(new URL('municipal-source-provenance.json',root));
const toronto={format:'toronto-massing',bytes,provenanceBytes};
const raw=JSON.parse(bytes);
const enc=o=>new TextEncoder().encode(JSON.stringify(o));
const map=sampleWorld();
const world={format:'world-map',bytes:enc(map)};
const graph=await buildGraph([toronto,world]);
const scope=graph.sources.find(s=>s.format==='toronto-massing').id;
const roomScope=graph.sources.find(s=>s.format==='world-map').id;
const query=(s,operation,rest={})=>({schema:QUERY,scope:s,operation,...rest});
const hash=b=>createHash('sha256').update(b).digest('hex');

test('actual Toronto source bytes, 168 massing forms and 115/53 height-source split',()=>{
  const inv=executeQuery(graph,query(scope,'inventory'));
  assert.equal(inv.total,168);assert.deepEqual(inv.counts,{'massing-form':168});
  assert.equal(inv.source.sourceSha256,hash(bytes));assert.equal(inv.source.provenanceSha256,hash(provenanceBytes));
  assert.equal(inv.source.licence,'Open Government Licence – Toronto');
  assert.ok(inv.source.limitations.some(s=>s.includes('not a deduplicated count')));
  for(const [method,count] of [['Lidar-Derived',115],['Site Plan',53]]){
    const r=executeQuery(graph,query(scope,'filter',{kind:'massing-form',field:'heightMethod',comparison:'eq',value:method}));
    assert.equal(r.matched,count);assert.equal(r.unknown,0);
  }
  const r=executeQuery(graph,query(scope,'filter',{kind:'massing-form',field:'heightM',comparison:'gt',value:20}));
  assert.equal(r.matched,5);assert.equal(r.nonMatched,163);assert.equal(r.unknown,0);
  assert.deepEqual(r.rows.map(n=>n.sourceRecordId).sort(),raw.features.filter(f=>f.properties.AVG_HEIGHT>20).map(f=>f.id).sort());
  assert.equal(Math.max(...graph.nodes.filter(n=>n.scope===scope).map(n=>n.facts.heightM.value)),41.4);
  assert.equal(Math.min(...graph.nodes.filter(n=>n.scope===scope).map(n=>n.facts.heightM.value)),2.9758);
});

test('missing roof/accessibility evidence is unknown, not false or zero',()=>{
  for(const field of ['roofType','buildingFunction','accessibleEntrance','yearBuilt']){
    const r=executeQuery(graph,query(scope,'coverage',{kind:'massing-form',field,limit:3}));
    assert.equal(r.matched,0);assert.equal(r.unknown,168);assert.equal(r.nonMatched,0);
    assert.equal(r.unknownRows.length,3);assert.equal(r.truncated,true);
  }
  const r=executeQuery(graph,query(scope,'filter',{kind:'massing-form',field:'accessibleEntrance',comparison:'eq',value:false}));
  assert.equal(r.matched,0);assert.equal(r.unknown,168);
  const vintage=executeQuery(graph,query(scope,'coverage',{kind:'massing-form',field:'heightVintageYear'}));
  assert.equal(vintage.matched,115);assert.equal(vintage.unknown,53);
});

test('bounding envelope query matches independent source coordinate census',()=>{
  const bounds=[-79.444,43.723,-79.443,43.724];
  const r=executeQuery(graph,query(scope,'bbox',{kind:'massing-form',bounds}));
  const expected=raw.features.filter(f=>{
    const p=f.geometry.type==='Polygon'?f.geometry.coordinates.flat():f.geometry.coordinates.flat(2);
    const x=p.map(v=>v[0]),y=p.map(v=>v[1]);
    return Math.min(...x)<=bounds[2]&&Math.max(...x)>=bounds[0]&&Math.min(...y)<=bounds[3]&&Math.max(...y)>=bounds[1];
  });
  assert.equal(r.matched,expected.length);
  assert.deepEqual(r.rows.map(n=>n.sourceRecordId).sort(),expected.map(f=>f.id).sort());
  assert.match(r.interpretation,/not exact polygon/);
});

test('real indoor sample keeps source-scoped room containment and unknown regions',()=>{
  const inv=executeQuery(graph,query(roomScope,'inventory'));
  assert.equal(inv.total,8);assert.deepEqual(inv.counts,{room:1,'map-object':7});
  const r=executeQuery(graph,compileQuestion(roomScope,'map-object','List unknown regions'));
  assert.equal(r.matched,1);assert.equal(r.rows[0].sourceRecordId,'unknown-1');
  const room=inv.rows.find(n=>n.kind==='room');
  const related=executeQuery(graph,query(roomScope,'related',{nodeId:room.id}));
  assert.equal(related.rows.length,7);assert.equal(related.relationshipCount,8);
  assert.ok(graph.edges.every(e=>e.from.split('/')[0]===e.to.split('/')[0]));
  assert.throws(()=>executeQuery(graph,query(scope,'describe',{nodeId:room.id})),/not in this source/);
});

test('generated map flags never become reviewed; no-go and identical room/object names survive',async()=>{
  const w={...map,provenance:'generated',objects:[{id:'room',name:'Room-named object',x:1,z:1,w:1,d:1,h:1,kind:'no-go'}]};
  const g=await buildGraph([{format:'world-map',bytes:enc(w)}]);
  const s=g.sources[0].id,inv=executeQuery(g,query(s,'inventory'));
  assert.equal(inv.total,2);assert.notEqual(inv.rows[0].id,inv.rows[1].id);
  assert.equal(inv.rows.find(n=>n.kind==='room').facts.mapReviewed.value,false);
  assert.equal(executeQuery(g,compileQuestion(s,'map-object','List no-go regions')).matched,1);
});

test('deterministic graph ordering and exact-source replay; tampering and source edits refused',async()=>{
  const q=compileQuestion(scope,'massing-form','How many forms are taller than 20 m?');
  const receipt=await answer(graph,q);
  assert.equal(receipt.result.matched,5);
  assert.deepEqual(await answer(await buildGraph([world,toronto]),q),receipt);
  assert.equal((await verifyAnswer([toronto,world],receipt)).integrityValid,true);
  const tampered=structuredClone(receipt);tampered.result.matched=6;
  await assert.rejects(verifyAnswer([toronto,world],tampered),/differs/);
  await assert.rejects(verifyAnswer([toronto,{...world,bytes:enc({...map,name:'Edited'})}],receipt),/differs/);
  await assert.rejects(verifyAnswer([{...toronto,bytes:Buffer.concat([bytes,Buffer.from('\n')])},world],receipt),/exact source scope/);
});

test('rejects arbitrary code, type confusion, cross-scope IDs and unsupported prose',()=>{
  const q=query(scope,'filter',{kind:'massing-form',field:'heightM',comparison:'gt',value:20});
  for(const bad of [{...q,cypher:'MATCH (n) DETACH DELETE n'},{...q,operation:'__proto__'},{...q,value:'20'},{...q,field:'__proto__'},{...q,limit:101},{...q,scope:'other-tenant'},{...q,kind:'building'},{...q,comparison:'regex'}]){
    assert.throws(()=>executeQuery(graph,bad));
  }
  assert.throws(()=>compileQuestion(scope,'massing-form','How many buildings are taller than 20 m?'),/record type/);
  assert.throws(()=>compileQuestion(scope,'massing-form','Which roofs can support solar panels?'),/Unsupported question/);
  assert.equal(querySchema().arbitraryCode,false);
});

test('invalid source IDs, CRS, geometry, duplicate snapshots and byte budgets fail closed',async()=>{
  const copy=structuredClone(raw);copy.features[1].id=copy.features[0].id;
  await assert.rejects(buildGraph([{...toronto,bytes:enc(copy)}]),/Duplicate municipal/);
  const bad=structuredClone(raw);bad.features[0].geometry.coordinates[0][0][0]=500;
  await assert.rejects(buildGraph([{...toronto,bytes:enc(bad)}]),/Invalid geographic/);
  const meta=JSON.parse(provenanceBytes);meta.layers[0].delivered_crs='EPSG:3857';
  await assert.rejects(buildGraph([{...toronto,provenanceBytes:enc(meta)}]),/metadata does not match/);
  await assert.rejects(buildGraph([world,world]),/Duplicate source/);
  await assert.rejects(buildGraph([{...world,bytes:new Uint8Array(MAX_BYTES+1)}]),/16 MiB/);
  const malformed={...map,objects:[{...map.objects[0],x:1000}]};
  await assert.rejects(buildGraph([{...world,bytes:enc(malformed)}]),/Invalid map envelope/);
});

test('multi-source graph snapshots all bytes before asynchronous hashing',async()=>{
  const mutable=Uint8Array.from(world.bytes);
  const pending=buildGraph([toronto,{...world,bytes:mutable}]);
  mutable.fill(32);
  const result=await pending;
  assert.deepEqual(result,graph);
});

test('receipt verification snapshots the received answer before replay',async()=>{
  const q=compileQuestion(scope,'massing-form','How many forms are taller than 20 m?');
  const receipt=await answer(graph,q);
  const pending=verifyAnswer([toronto,world],receipt);
  receipt.result.matched=999;
  assert.equal((await pending).integrityValid,true);
});

test('original single-source graph and semantic-advice API stay compatible',async()=>{
  const text=JSON.stringify({schema:'brainsnn.world.v1',name:'Existing room',provenance:'authored',width:10,depth:8,objects:[]});
  const g=await original.buildGraph('world-map',text);
  const receipt=await original.queryGraph(g,{schema:original.QUERY_SCHEMA,operation:'count'});
  assert.equal(receipt.counts.matched,1);
  assert.equal(typeof original.reviewSemanticAdvice,'function');
  assert.equal(typeof original.verifySourceBundle,'function');
  assert.equal(typeof original.verifyQueryReceipt,'function');
  const tools=workspaceChapters(chapters);
  assert.equal(findToolBySlug(tools,'ask-the-space').feature,findToolBySlug(tools,'spatial-knowledge').feature);
});
