import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {worldToSpatialSource} from '../../brainsnn-r3f-app/public/world/spatial-review-map.mjs';

const base=()=>({schema:'brainsnn.world.v1',name:'Authored yard',width:10,depth:8,provenance:'authored',objects:[{id:'bay',name:'Bay',x:2,z:3,w:2,d:1,h:4,kind:'obstacle'}]});
const value=result=>JSON.parse(new TextDecoder().decode(result.bytes));
test('map bridge retains exact source and footprint without mutating the workspace',async()=>{
  const map=base(),before=JSON.stringify(map),result=await worldToSpatialSource(map),layer=value(result);
  assert.equal(JSON.stringify(map),before);assert.equal(result.worldKey,before);
  assert.equal(layer.brainsnnSource.worldSha256,createHash('sha256').update(before).digest('hex'));
  assert.deepEqual(layer.brainsnnSource.world,map);
  assert.deepEqual(layer.features[1].geometry.coordinates,[[[2,3],[4,3],[4,4],[2,4],[2,3]]]);
  assert.equal(layer.features[1].properties.heightM,4);assert.equal(layer.features[1].properties.baseM,0);
  assert.equal(layer.features[0].properties.role,'mask');
});
test('concave polygon floors retain the actual boundary rather than replacing it with an extent',async()=>{
  const map={...base(),floor:[[0,0],[8,0],[8,2],[3,2],[3,7],[0,7]]},layer=value(await worldToSpatialSource(map));
  assert.deepEqual(layer.features[0].geometry.coordinates[0],[...map.floor,[0,0]]);
});
test('unknown, restricted and missing heights cannot become known blocking prisms',async()=>{
  for(const kind of ['unknown','no-go','nogo']){const map=base();map.objects[0].kind=kind;const f=value(await worldToSpatialSource(map)).features[1];assert.equal(f.properties.baseM,null);assert.equal(f.properties.heightM,null);}
  const map=base();delete map.objects[0].h;assert.equal(value(await worldToSpatialSource(map)).features[1].properties.heightM,null);
});
test('invalid footprint metadata fails before a spatial source is produced',async()=>{
  for(const patch of [{w:0},{d:-1},{x:NaN},{h:0},{yaw:.2}]){const map=base();Object.assign(map.objects[0],patch);await assert.rejects(worldToSpatialSource(map));}
  const duplicate=base();duplicate.objects.push({...duplicate.objects[0]});await assert.rejects(worldToSpatialSource(duplicate),/unique/);
  await assert.rejects(worldToSpatialSource({...base(),floor:[[0,0],[1,0],[2,Infinity]]}));
});
