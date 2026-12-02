import test from 'node:test';
import assert from 'node:assert/strict';
import {compressGlb,pack,unpack} from '../../brainsnn-r3f-app/scripts/compress-registered-glb.mjs';

function fixture(){
  const count=3000,positions=Buffer.alloc(count*12),indices=Buffer.alloc(count*2),texture=Buffer.from([1,2,3,4,5,6,7,8]);
  for(let i=0;i<count;i++){
    positions.writeFloatLE((i%3)*.5,i*12);positions.writeFloatLE(1,i*12+4);positions.writeFloatLE(Math.floor(i/3)*.01,i*12+8);
    indices.writeUInt16LE(i,i*2);
  }
  const bin=Buffer.concat([positions,indices,texture]);
  const doc={asset:{version:'2.0'},buffers:[{byteLength:bin.length}],
    bufferViews:[{buffer:0,byteLength:positions.length,target:34962},
      {buffer:0,byteOffset:positions.length,byteLength:indices.length,target:34963},
      {buffer:0,byteOffset:positions.length+indices.length,byteLength:texture.length}],
    accessors:[{bufferView:0,componentType:5126,count,type:'VEC3'},{bufferView:1,componentType:5123,count,type:'SCALAR'}],
    images:[{bufferView:2,mimeType:'image/png'}]};
  return {raw:pack(doc,bin),texture};
}
test('lossless Meshopt delivery verifies every geometry and unchanged image buffer view',async()=>{
  const {raw,texture}=fixture();
  const r=await compressGlb(raw);
  assert.equal(r.status,'compressed');assert.ok(r.data.length<raw.length);
  assert.ok(r.checks.length>=1);
  assert.ok(r.checks.every(c=>c.sourceSha256===c.decodedSha256));
  const {doc,bin}=unpack(r.data);
  assert.ok(doc.extensionsRequired.includes('EXT_meshopt_compression'));
  assert.equal(doc.buffers[1].extensions.EXT_meshopt_compression.fallback,true);
  const v=doc.bufferViews[2];
  assert.deepEqual(bin.subarray(v.byteOffset,v.byteOffset+v.byteLength),texture);
  assert.deepEqual(doc.accessors,unpack(raw).doc.accessors);
});
test('refuses URI based and already compressed input',async()=>{
  const {raw}=fixture();const first=await compressGlb(raw);
  await assert.rejects(compressGlb(first.data),/uncompressed/);
  const {doc,bin}=unpack(raw);doc.images[0].uri='https://invalid.example/x.png';
  await assert.rejects(compressGlb(pack(doc,bin)),/self-contained/);
});
