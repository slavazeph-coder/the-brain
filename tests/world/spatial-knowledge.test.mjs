import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {buildGraph,queryGraph,querySchema,reviewSemanticAdvice,sha256,verifySourceBundle,verifyQueryReceipt} from '../../brainsnn-r3f-app/public/world/spatial-knowledge.mjs';
const query=(operation,fields={})=>({schema:'brainsnn.spatial-query.v1',operation,...fields});
const map={schema:'brainsnn.world.v1',name:'Authored room',provenance:'authored',width:10,depth:8,scaleReviewed:true,mapReviewed:true,objects:[{id:'cabinet',x:1,z:2,w:2,d:1,h:2,kind:'obstacle'},{id:'blind',x:5,z:5,w:1,d:1,h:0,kind:'unknown'}]};
const source=JSON.stringify(map);
test('graph binds exact map, source-scoped identities, hierarchy, and unknown regions',async()=>{
  const g=await buildGraph('world-map',source);
  assert.equal(g.sourceSha256,await sha256(source));assert.equal(g.nodes.length,3);assert.equal(g.relationships.length,2);
  const u=g.nodes.find(n=>n.type==='UnknownArea');assert.equal(u.attributes.heightM.value,null);
  assert.equal(u.attributes.heightM.basis,'unknown');
  const q=await queryGraph(g,query('count',{filters:[{attribute:'heightM',operator:'gt',value:1}]}));
  assert.deepEqual(q.counts,{candidates:3,matched:1,excluded:0,unknown:2});
  assert.equal(q.rows.length,0);assert.equal(q.matchedIds.length,1);
  assert.equal(q.hardwareCommandsAllowed,false);assert.equal(q.reviewRequired,true);
  const again=await queryGraph(g,query('count',{filters:[{attribute:'heightM',operator:'gt',value:1}]}));assert.deepEqual(q,again);
  const changed=await buildGraph('world-map',source+' ');assert.notEqual(changed.graphSha256,g.graphSha256);
});
test('query uses local rectangle centres and rejects frame mismatch or unsupported query',async()=>{
  const g=await buildGraph('world-map',source);
  const q=await queryGraph(g,query('near',{near:{frame:'local-xz-m',x:2,z:2.5,radiusM:1}}));
  assert.equal(q.counts.matched,1);assert.equal(q.counts.unknown,1);assert.equal(q.rows[0].distanceM,0);
  await assert.rejects(queryGraph(g,query('near',{near:{frame:'wgs84-lonlat',lon:0,lat:0,radiusM:5}})));
  await assert.rejects(queryGraph(g,query('list',{cypher:'MATCH (n) DETACH DELETE n'})));
  await assert.rejects(queryGraph(g,query('count',{filters:[{attribute:'heightM',operator:'gt',value:'3'}]})));
  await assert.rejects(queryGraph({...g,scope:'tampered'},query('count')),/digest mismatch/);
  assert.ok(querySchema().readOnly);
});
test('actual Toronto municipal source retained, all features counted, unknown roofs not guessed',async()=>{
  const raw=await readFile(new URL('../../brainsnn-r3f-app/public/world/street/assets/reference/municipal-massing-2025.geojson',import.meta.url),'utf8');
  const actual=JSON.parse(raw),g=await buildGraph('toronto-massing-2025',raw);
  assert.equal(actual.features.length,168);assert.equal(g.nodes.length,168);assert.equal(g.frame,'wgs84-lonlat');
  const expected=actual.features.filter(f=>typeof f.properties.AVG_HEIGHT==='number'&&f.properties.AVG_HEIGHT>20).length;
  const q=await queryGraph(g,query('count',{type:'BuildingReference',filters:[{attribute:'heightM',operator:'gt',value:20}]}));
  assert.equal(q.counts.matched,expected);assert.equal(q.counts.candidates,168);
  assert.equal(q.counts.matched+q.counts.unknown+q.counts.excluded,168);
  const unknown=await queryGraph(g,query('count',{type:'BuildingReference',filters:[{attribute:'roofTypeCode',operator:'eq',value:'flat'}]}));
  assert.deepEqual(unknown.counts,{candidates:168,matched:0,excluded:0,unknown:168});
  assert.match(g.attribution,/Open Government Licence/);
  const near=await queryGraph(g,query('near',{type:'BuildingReference',near:{frame:'wgs84-lonlat',lon:-79.443862,lat:43.7234276,radiusM:100},limit:2}));
  assert.ok(near.counts.matched>2);assert.equal(near.rows.length,2);assert.ok(near.truncated);assert.ok(near.rows.every(r=>r.distanceM<=100));
  assert.ok(near.rows[0].distanceM<=near.rows[1].distanceM);
  assert.equal(g.nodes.find(n=>n.sourceId==='toronto-massing-2025-127793').attributes.heightM.value,22.05);
  console.log('Toronto feature qualification:',JSON.stringify({features:g.nodes.length,tallerThan20:q.counts,near100m:near.counts,roofTypeCoverage:unknown.counts}));
});
test('reject out-of-bounds, duplicate IDs, malformed polygons, generated review misclaims',async()=>{
  await assert.rejects(buildGraph('world-map',JSON.stringify({...map,objects:[map.objects[0],map.objects[0]]})),/Duplicate/);
  await assert.rejects(buildGraph('world-map',JSON.stringify({...map,objects:[{...map.objects[0],x:99}]})));
  const g=await buildGraph('world-map',JSON.stringify({...map,provenance:'generated'}));
  assert.equal(g.nodes.find(n=>n.type==='World').attributes.reviewStatus.value,'review-required');
  await assert.rejects(buildGraph('toronto-massing-2025',JSON.stringify({type:'FeatureCollection',features:[{type:'Feature',id:'test',properties:{source_release:'2025',as_built_verified:false},geometry:{type:'Polygon',coordinates:[[[0,0],[1,0],[1,1],[0,1]]]}}]})),/Unclosed/);
  await assert.rejects(buildGraph('citygml-2-building-subset','<!DOCTYPE CityModel [<!ENTITY bad SYSTEM "file:///etc/passwd">]><CityModel/>'),/DTD/);
});
test('dual-speed advice is anchored to a fresh frame and never changes the graph or commands hardware',async()=>{
  const g=await buildGraph('world-map',source),now=100000;
  const frame={schema:'brainsnn.perception-frame.v1',graphSha256:g.graphSha256,frameSha256:'a'.repeat(64),capturedAtMs:now-100,visibleSourceIds:['object:cabinet']};
  const advice={schema:'brainsnn.semantic-advice.v1',graphSha256:g.graphSha256,frameSha256:frame.frameSha256,model:'authored test fixture; no model executed',observations:[{sourceId:'object:cabinet',description:'Possibly a storage cabinet',suggestedReview:'Confirm label visually'},{sourceId:null,description:'Unidentified item',suggestedReview:'Request additional view'}]};
  const before=structuredClone(g),r=await reviewSemanticAdvice(g,frame,advice,{nowMs:now});
  assert.equal(r.observations.length,2);assert.equal(r.observations[0].basis,'model-hypothesis-unverified');assert.equal(r.modelExecutionVerified,false);
  assert.equal(r.hardwareCommandsAllowed,false);assert.equal(r.geometryChanged,false);assert.deepEqual(g,before);
  await assert.rejects(reviewSemanticAdvice(g,{...frame,capturedAtMs:now-31000},advice,{nowMs:now}),/stale/);
  await assert.rejects(reviewSemanticAdvice(g,frame,{...advice,graphSha256:'b'.repeat(64)},{nowMs:now}),/mismatched/);
  await assert.rejects(reviewSemanticAdvice(g,frame,{...advice,observations:[{...advice.observations[0],sourceId:'object:blind'}]},{nowMs:now}),/not anchored/);
  await assert.rejects(reviewSemanticAdvice(g,frame,{...advice,observations:[{...advice.observations[0],x:10,velocity:1}]},{nowMs:now}),/fields/);
  await assert.rejects(reviewSemanticAdvice(g,frame,{...advice,command:'move'},{nowMs:now}),/fields/);
});

test('graph and query receipt replay from exact source, not a rehashed fabricated result',async()=>{
  const graph=await buildGraph('world-map',source),bundle={schema:'brainsnn.spatial-source-bundle.v1',sourceText:source,graph};
  assert.deepEqual(await verifySourceBundle(bundle),graph);
  const receipt=await queryGraph(graph,query('count'));
  assert.deepEqual(await verifyQueryReceipt(bundle,receipt),receipt);
  await assert.rejects(verifySourceBundle({...bundle,sourceText:source+' '}),/does not reproduce/);
  await assert.rejects(verifyQueryReceipt(bundle,{...receipt,counts:{...receipt.counts,matched:200}}),/does not reproduce/);
});
