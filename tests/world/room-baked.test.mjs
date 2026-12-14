import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {bindBakedRoom} from '../../brainsnn-r3f-app/public/world/room-baked.mjs';
import {FINISHES} from '../../brainsnn-r3f-app/public/world/object-finishes.mjs';

const hash = b => createHash('sha256').update(b).digest('hex');
const json = v => Buffer.from(JSON.stringify(v));
function decode(file) {
  const bytes = Buffer.from(file);
  const end = 20 + bytes.readUInt32LE(12);
  assert.equal(bytes.length, bytes.readUInt32LE(8));
  assert.equal(bytes.length, end + 8 + bytes.readUInt32LE(end));
  return {doc:JSON.parse(bytes.subarray(20,end)), bin:bytes.subarray(end+8)};
}
function encode(doc, bin) {
  const header = json(doc), end = 20 + Math.ceil(header.length/4)*4;
  const file = Buffer.alloc(end + 8 + bin.length,32);
  [0x46546c67,2,file.length,end-20,0x4e4f534a].forEach((v,i) => file.writeUInt32LE(v,i*4));
  header.copy(file,20);
  file.writeUInt32LE(bin.length,end);
  file.writeUInt32LE(0x004e4942,end+4);
  bin.copy(file,end+8);
  return file;
}
function fixture({changeMesh,changeMap} = {}) {
  const doc = {asset:{version:'2.0'}, scene:0, scenes:[{nodes:[0,1]}], nodes:[{mesh:0},{mesh:1}],
    meshes:[], accessors:[], bufferViews:[], buffers:[], images:[], textures:[{source:0}],
    materials:[{pbrMetallicRoughness:{baseColorTexture:{index:0}}},{pbrMetallicRoughness:{}}]};
  const data = [];
  let length = 0;
  function append(bytes) {
    const index = doc.bufferViews.push({buffer:0, byteOffset:length, byteLength:bytes.length})-1;
    const padded = Buffer.alloc(Math.ceil(bytes.length/4)*4);
    bytes.copy(padded);
    data.push(padded);
    length += padded.length;
    return index;
  }
  doc.images.push({mimeType:'image/png',bufferView:append(Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMBAjdTkzwAAAAASUVORK5CYII=', 'base64'))});
  const parts = [
    {mesh:0,primitive:0,geometry:'photo-0',textured:true,sourceFaces:[3,2,0]},
    {mesh:1,primitive:0,geometry:'no-photo-coverage',textured:false,sourceFaces:[1,4]},
  ];
  for (const part of parts) {
    const count = part.sourceFaces.length*3, vertices = Buffer.alloc(count*12);
    for(let i=0;i<count;i++) {
      const [x,y]=[[-1,-1],[1,-1],[0,1]][i%3];
      vertices.writeFloatLE(x,12*i);
      vertices.writeFloatLE(y,12*i+4);
      vertices.writeFloatLE(Math.floor(i/3)+(part.textured?0:2),12*i+8);
    }
    const position = doc.accessors.push({bufferView:append(vertices),componentType:5126,count,type:'VEC3'})-1;
    const uv = doc.accessors.push({bufferView:append(Buffer.alloc(count*8)),componentType:5126,count,type:'VEC2'})-1;
    const primitive = {attributes:{POSITION:position,TEXCOORD_0:uv},material:part.mesh};
    // Indexed group with reversed order and an unindexed fallback.
    if (part.textured) {
      const indices = Buffer.from(Array.from({length:count},(_,i)=>count-1-i));
      primitive.indices = doc.accessors.push({bufferView:append(indices),componentType:5121,count,type:'SCALAR'})-1;
    }
    doc.meshes.push({name:part.geometry, primitives:[primitive]});
  }
  doc.buffers.push({byteLength:length});
  changeMesh?.(doc);
  const glb = encode(doc, Buffer.concat(data));
  const map = {schema:'brainsnn.room-baked-owners.v1',texturedGlbSha256:hash(glb),sourceGlbSha256:'c'.repeat(64),
    metricAccuracyValidated:false,physicalRobotValidated:false,
    componentByFace:['west','west','north','table',null], sideByFace:['+z','+z','-z','surface',null],parts};
  changeMap?.(map);
  const owners = json(map);
  const receipt = json({schema:'brainsnn.mesh-photo-bake.v1',inputGlb:{sha256:'c'.repeat(64)},texturedGlbSha256:hash(glb),
    metricAccuracyValidated:false,physicalRobotValidated:false,
    ownersSha256:hash(owners),triangles:5,texturedTriangles:3,untexturedTriangles:2});
  return [glb, owners, receipt];
}

test('one wall keeps its two sides of the photo coverage boundary after GLB export',async()=>{
  const files = fixture(), prior = decode(files[0]);
  const room = await bindBakedRoom(...files);
  assert.deepEqual(room.surfaces.find(s=>s.componentId==='west'),
    {componentId:'west',key:'west:+z',face:'+z',triangles:2,unobserved:1});
  const picks = new Map([['west:+z','paint-sage']]);
  const once = room.render(picks,FINISHES);
  const {doc,bin} = decode(once);
  assert.deepEqual(bin.subarray(0,prior.bin.length),prior.bin);
  assert.deepEqual(doc.materials.slice(0,2),prior.doc.materials);
  assert.equal(doc.extras.brainsnnRoomDesign.metricVerified,false);
  assert.equal(doc.extras.brainsnnRoomDesign.texturedGlbSha256,hash(files[0]));
  assert.equal(doc.materials[2].name,'paint-sage');
  const selected = [];
  for(const mesh of doc.meshes) for(const part of mesh.primitives) {
    const a = doc.accessors[part.indices];
    const offset = doc.bufferViews[a.bufferView].byteOffset;
    const indices = Array.from({length:a.count},(_,i)=>bin.readUInt32LE(offset+i*4));
    selected.push([part.material,indices,part.extras.originalLocalFaces]);
  }
  assert.deepEqual(selected,[[0,[8,7,6,5,4,3],[0,1]],[2,[2,1,0],[2]],[2,[0,1,2],[0]],[1,[3,4,5],[1]]]);
  picks.set('north:-z','paint-clay');
  const second=decode(room.render(picks,FINISHES));
  assert.equal(second.doc.materials.length,4);
  picks.delete('north:-z');
  assert.deepEqual(room.render(picks,FINISHES),once);
  assert.deepEqual(files[0],fixture()[0]);
  await assert.rejects(bindBakedRoom(once,...files.slice(1)), /hash differs/);
});

test('room finishes reject stale map, GLB and input identities',async()=>{
  const [glb,owners,receipt] = fixture();
  await assert.rejects(bindBakedRoom(glb,Buffer.concat([owners,Buffer.from(' ')]),receipt),/hash differs/);
  await assert.rejects(bindBakedRoom(glb.subarray(1),owners,receipt),/hash differs/);
  await assert.rejects(bindBakedRoom(...fixture({changeMap:m=>m.sourceGlbSha256='f'.repeat(64)})),/another mesh/);
  await assert.rejects(bindBakedRoom(glb,owners,json({})), /appearance.json/);
});

test('a fresh digest does not authorize invalid ownership, structure or index data',async()=>{
  for(const changeMap of [
    m=>m.parts[0].sourceFaces[1]=0, m=>m.parts.pop(), m=>m.parts[0].mesh=1,
    m=>m.parts[1].textured=true,m=>m.sideByFace[0]='sideways',
    m=>m.metricAccuracyValidated=true, m=>m.physicalRobotValidated=true,
    m=>m.componentByFace[4]='unclaimed',m=>m.componentByFace[0]='<img/>',
  ]) await assert.rejects(bindBakedRoom(...fixture({changeMap})));
  for(const changeMesh of [
    d=>d.nodes[1].mesh=0, d=>d.nodes[1].translation=[1,2,3],
    d=>d.accessors[2].count=500000, d=>d.accessors[2].byteOffset=4,
    d=>d.meshes[1].name='photo-0',d=>d.images[0].uri='https://invalid.example/',
  ]) await assert.rejects(bindBakedRoom(...fixture({changeMesh})));
});
test('unknown components, opposite sides, invalid finish IDs and empty drafts fail closed',async()=>{
  const room=await bindBakedRoom(...fixture());
  for(const pair of [['west:-z','paint-clay'],['missing:+z','paint-sage'],['west:+z','constructor'],['null','paint-ink']])
    assert.throws(()=>room.render(new Map([pair]),FINISHES),/Unknown finish or surface/);
  assert.throws(()=>room.render(new Map(),FINISHES),/Choose/);
});


test('tap selection uses the viewer translation and respects unassigned occluders',async()=>{
  const room=await bindBakedRoom(...fixture());
  const view={eye:[1,2,9],target:[1,2,3],fov:42},translation=[1,2,3];
  assert.equal(room.pick(view,translation,.5,.5,1),null);
  const named=await bindBakedRoom(...fixture({changeMap:m=>{
    m.componentByFace[4]='table';
    m.sideByFace[4]='top';
  }}));
  assert.equal(named.pick(view,translation,.5,.5,1),'table:top');
  assert.equal(named.pick(view,translation,.01,.99,1),null);
  assert.equal(named.pick({...view,eye:[1,2,0]},translation,.5,.5,1),'west:+z');
});


test('editing retains verified source bytes across asynchronous digest and caller mutation',async()=>{
  const files=fixture(),prior=decode(files[0]);
  const pending=bindBakedRoom(...files);
  files[0].fill(0);
  files[1].fill(0);
  const room=await pending;
  const output=decode(room.render(new Map([['west:+z','paint-sage']]),FINISHES));
  assert.deepEqual(output.bin.subarray(0,prior.bin.length),prior.bin);
});
