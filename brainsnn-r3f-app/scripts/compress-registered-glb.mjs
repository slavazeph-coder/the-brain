#!/usr/bin/env node
/** Lossless EXT_meshopt_compression delivery derivative for static self-contained GLB.
 * Original GLB remains the canonical input for sensor and evidence hashes.
 */
import {MeshoptEncoder,MeshoptDecoder} from 'meshoptimizer';
import {createHash} from 'node:crypto';
import {mkdir,readFile,writeFile,rm,lstat} from 'node:fs/promises';
import {join,resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {parseArgs} from 'node:util';

const EXT='EXT_meshopt_compression',MAX=50*1024**2,ALIGN=n=>Math.ceil(n/4)*4;
const sha=bytes=>createHash('sha256').update(bytes).digest('hex');
const integer=n=>Number.isSafeInteger(n)&&n>=0;
const types={SCALAR:1,VEC2:2,VEC3:3,VEC4:4};
const components={5120:1,5121:1,5122:2,5123:2,5125:4,5126:4};

export function unpack(raw){
  const b=Buffer.from(raw);
  if(b.length<28||b.length>MAX||b.readUInt32LE(0)!==0x46546c67||b.readUInt32LE(4)!==2||b.readUInt32LE(8)!==b.length)
    throw Error('Expected a bounded GLB 2.0.');
  const n=b.readUInt32LE(12),offset=20+n;
  if(n%4||offset+8>b.length||b.readUInt32LE(16)!==0x4e4f534a||b.readUInt32LE(offset+4)!==0x004e4942||
     offset+8+b.readUInt32LE(offset)!==b.length)throw Error('Expected one JSON chunk and one BIN chunk.');
  const doc=JSON.parse(b.subarray(20,offset).toString('utf8'));
  if(doc.asset?.version!=='2.0'||!Array.isArray(doc.buffers)||!Array.isArray(doc.bufferViews)||!Array.isArray(doc.accessors))
    throw Error('Invalid GLB document.');
  return {doc,bin:b.subarray(offset+8)};
}

export function pack(doc,bin){
  const json=Buffer.from(JSON.stringify(doc)),j=Buffer.alloc(ALIGN(json.length),32),data=Buffer.alloc(ALIGN(bin.length));
  json.copy(j);Buffer.from(bin).copy(data);
  const header=Buffer.alloc(20),bhead=Buffer.alloc(8);
  header.writeUInt32LE(0x46546c67);header.writeUInt32LE(2,4);header.writeUInt32LE(28+j.length+data.length,8);
  header.writeUInt32LE(j.length,12);header.writeUInt32LE(0x4e4f534a,16);
  bhead.writeUInt32LE(data.length);bhead.writeUInt32LE(0x004e4942,4);
  return Buffer.concat([header,j,bhead,data]);
}

function bounds(view,bin,limit){
  const o=view.byteOffset??0,n=view.byteLength;
  if(view.buffer!==0||!integer(o)||!integer(n)||n<1||o+n>limit||o+n>bin.length)throw Error('Invalid source buffer view.');
  return bin.subarray(o,o+n);
}

function layout(view,accessors,bytes){
  if(accessors.length!==1||![34962,34963].includes(view.target))return null;
  const a=accessors[0],count=a.count;
  if(a.sparse||(a.byteOffset??0)!==0||!integer(count)||count<1||count>600000)return null;
  const stride=(view.byteStride??((components[a.componentType]??0)*(types[a.type]??0)));
  if(!integer(stride)||stride*count!==bytes.length)return null;
  if(view.target===34963){
    if(a.type!=='SCALAR'||![5123,5125].includes(a.componentType)||![2,4].includes(stride))return null;
    // INDICES preserves byte order, including original triangle index ordering.
    return {stride,count,mode:'INDICES'};
  }
  if(stride<4||stride>256||stride%4)return null;
  return {stride,count,mode:'ATTRIBUTES'};
}

export async function compressGlb(raw){
  const {doc,bin}=unpack(raw);
  if(doc.buffers.length!==1||doc.buffers[0].uri!==undefined||!integer(doc.buffers[0].byteLength)||
     doc.buffers[0].byteLength>bin.length||doc.buffers[0].byteLength<bin.length-3||
     doc.animations?.length||doc.skins?.length||
     doc.extensionsUsed?.includes(EXT)||doc.extensionsRequired?.includes(EXT)||
     doc.bufferViews.length>8192||doc.accessors.length>8192||
     doc.images?.some(image=>image.uri!==undefined)||doc.bufferViews.some(v=>v.extensions))
    throw Error('Use an uncompressed, static, self-contained registered visual GLB.');
  await Promise.all([MeshoptEncoder.ready,MeshoptDecoder.ready]);
  if(!MeshoptEncoder.supported||!MeshoptDecoder.supported)throw Error('Meshoptimizer runtime unavailable.');
  const originalViews=doc.bufferViews.map(v=>bounds(v,bin,doc.buffers[0].byteLength));
  const chunks=[],checks=[];let cursor=0,fallback=0,compressed=0;
  const add=bytes=>{
    const offset=cursor,aligned=ALIGN(bytes.length);
    chunks.push(Buffer.from(bytes));if(aligned>bytes.length)chunks.push(Buffer.alloc(aligned-bytes.length));
    cursor+=aligned;return offset;
  };
  for(let i=0;i<doc.bufferViews.length;i++){
    const view=doc.bufferViews[i],bytes=originalViews[i],refs=doc.accessors.filter(a=>a.bufferView===i);
    const candidate=doc.images?.some(im=>im.bufferView===i)?null:layout(view,refs,bytes);
    if(candidate){
      const {stride,count,mode}=candidate;
      const encoded=MeshoptEncoder.encodeGltfBuffer(new Uint8Array(bytes),count,stride,mode,0);
      const decoded=new Uint8Array(bytes.length);
      MeshoptDecoder.decodeGltfBuffer(decoded,count,stride,encoded,mode,'NONE');
      if(!Buffer.from(decoded).equals(bytes))throw Error('Meshopt round-trip differs from canonical view.');
      // Retain small or incompressible views without bloating the delivery.
      if(encoded.byteLength+180<bytes.length){
        const offset=add(encoded),fallbackOffset=fallback;fallback+=ALIGN(bytes.length);compressed++;
        doc.bufferViews[i]={...view,buffer:1,byteOffset:fallbackOffset,
          extensions:{[EXT]:{buffer:0,byteOffset:offset,byteLength:encoded.byteLength,byteStride:stride,count,mode,filter:'NONE'}}};
        checks.push({index:i,sourceSha256:sha(bytes),decodedSha256:sha(decoded),sourceBytes:bytes.length,compressedBytes:encoded.byteLength});
        continue;
      }
    }
    doc.bufferViews[i]={...view,buffer:0,byteOffset:add(bytes)};
  }
  if(!compressed)return {status:'no-benefit',data:null,checks:[]};
  doc.buffers=[{byteLength:cursor},{byteLength:fallback,extensions:{[EXT]:{fallback:true}}}];
  doc.extensionsUsed=[...new Set([...(doc.extensionsUsed??[]),EXT])];
  doc.extensionsRequired=[...new Set([...(doc.extensionsRequired??[]),EXT])];
  const result=pack(doc,Buffer.concat(chunks));
  if(result.length>=raw.length)return {status:'no-benefit',data:null,checks:[]};
  // Re-open final GLB and verify every view (including untouched texture bytes).
  const output=unpack(result);
  for(let i=0;i<output.doc.bufferViews.length;i++){
    const v=output.doc.bufferViews[i],ext=v.extensions?.[EXT];
    let bytes;
    if(ext){
      bytes=new Uint8Array(v.byteLength);
      MeshoptDecoder.decodeGltfBuffer(bytes,ext.count,ext.byteStride,output.bin.subarray(ext.byteOffset,ext.byteOffset+ext.byteLength),ext.mode,ext.filter);
    }else bytes=bounds(v,output.bin,output.doc.buffers[0].byteLength);
    if(!Buffer.from(bytes).equals(originalViews[i]))throw Error('Published view differs from canonical source.');
  }
  return {status:'compressed',data:result,checks};
}

export async function exportDelivery(mesh,out){
  const info=await lstat(mesh);
  if(!info.isFile()||info.isSymbolicLink()||info.size>MAX)throw Error('Choose a regular bounded GLB file.');
  const source=await readFile(mesh);
  const result=await compressGlb(source);
  const receipt={schema:'brainsnn.meshopt-delivery.v1',status:result.status,
    sourceGlbSha256:sha(source),sourceBytes:source.length,deliveryGlbSha256:result.data?sha(result.data):null,
    deliveryBytes:result.data?.length??null,compressedViews:result.checks,
    exactDecodedBufferViews:true,canonicalGeometryChanged:false,metricVerified:false,
    interpretation:'Delivery derivative only. Sensor and measurement receipts remain bound to the original GLB.'};
  await mkdir(out,{recursive:false,mode:0o700});
  try{
    if(result.data)await writeFile(join(out,'textured-meshopt.glb'),result.data,{flag:'wx'});
    await writeFile(join(out,'meshopt-delivery.json'),JSON.stringify(receipt,null,2)+'\n',{flag:'wx'});
  }catch(e){await rm(out,{recursive:true,force:true});throw e;}
  return receipt;
}
async function main(){
  const {values}=parseArgs({options:{mesh:{type:'string'},out:{type:'string'}}});
  if(!values.mesh||!values.out)throw Error('Supply --mesh canonical.glb --out new-delivery-directory.');
  console.log(JSON.stringify(await exportDelivery(resolve(values.mesh),resolve(values.out)),null,2));
}
if(process.argv[1]&&import.meta.url===pathToFileURL(resolve(process.argv[1])).href)
  main().catch(error=>{console.error(error.message);process.exitCode=1;});
