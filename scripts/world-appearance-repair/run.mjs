#!/usr/bin/env node
/* Execute the same local appearance engine as the browser, with portable PNG evidence. */
import {readFile,writeFile,mkdir,mkdtemp,lstat,rename,rm} from 'node:fs/promises';
import {dirname,resolve,extname,join} from 'node:path';
import {createHash} from 'node:crypto';
import {deflateSync} from 'node:zlib';
import {performance} from 'node:perf_hooks';
import {createAppearanceRepairContext,repairAppearance,exportAppearanceRepair} from '../../brainsnn-r3f-app/public/world/appearance-repair.mjs';

const MAX_INPUT=48*1024**2,MAX_SOURCE=64*1024**2;
const sha=bytes=>createHash('sha256').update(bytes).digest('hex');
function check(ok,message){if(!ok)throw Error(message);}
async function bounded(path,maximum){const stat=await lstat(path);check(stat.isFile()&&!stat.isSymbolicLink()&&stat.size>0&&stat.size<=maximum,'Choose a bounded regular input file.');const data=await readFile(path);check(data.length===stat.size,'Input changed while reading.');return data;}
function crc32(bytes){let crc=0xffffffff;for(const value of bytes){crc^=value;for(let i=0;i<8;i++)crc=(crc>>>1)^(0xedb88320&-(crc&1));}return (crc^0xffffffff)>>>0;}
function chunk(type,data){const name=Buffer.from(type),head=Buffer.alloc(4),tail=Buffer.alloc(4);head.writeUInt32BE(data.length);tail.writeUInt32BE(crc32(Buffer.concat([name,data])));return Buffer.concat([head,name,data,tail]);}
function png(width,height,pixels,channels=3){
  check(pixels.length===width*height*channels,'Unexpected image buffer dimensions.');
  const header=Buffer.alloc(13);header.writeUInt32BE(width);header.writeUInt32BE(height,4);header[8]=8;header[9]=channels===3?2:0;
  const rows=Buffer.alloc(height*(1+width*channels));
  for(let y=0;y<height;y++)Buffer.from(pixels.buffer,pixels.byteOffset+y*width*channels,width*channels).copy(rows,y*(1+width*channels)+1);
  return Buffer.concat([Buffer.from([137,80,78,71,13,10,26,10]),chunk('IHDR',header),chunk('IDAT',deflateSync(rows)),chunk('IEND',Buffer.alloc(0))]);
}
const json=value=>Buffer.from(JSON.stringify(value,null,2)+'\n');

async function main(){
  const args=process.argv.slice(2),options={};
  for(let i=0;i<args.length;i+=2){check(['--source','--input','--out'].includes(args[i])&&args[i+1]&&!options[args[i]],'Usage: run.mjs --source source.glb --input input.json --out new-directory');options[args[i]]=args[i+1];}
  check(Object.keys(options).length===3,'Supply --source, --input and a new --out directory.');
  const sourcePath=resolve(options['--source']),inputPath=resolve(options['--input']),out=resolve(options['--out']);
  const sourceBytes=await bounded(sourcePath,MAX_SOURCE),inputBytes=await bounded(inputPath,MAX_INPUT);
  const started=performance.now();
  const context=await createAppearanceRepairContext({sourceBytes:new Uint8Array(sourceBytes),inputBytes:new Uint8Array(inputBytes)});
  const result=await repairAppearance(context),review=await exportAppearanceRepair(context,result);
  const elapsed=performance.now()-started;
  const {width,height}=result,files=new Map();
  for(const [name,pixels] of [['original',result.originalRgb],['reprojected',result.reprojectedRgb],['repaired',result.repairedRgb]]){
    files.set(name+'.rgb',Buffer.from(pixels));files.set(name+'.png',png(width,height,pixels));
  }
  for(const [name,pixels] of [['coverage',result.coverageMask],['accepted',result.repairMask],['conflict',result.conflictMask],['support',result.supportCount]]){
    files.set(name+'.u8',Buffer.from(pixels));
    const displayed=Uint8Array.from(pixels,value=>name==='support'?Math.round(255*value/context.input.views.length):value?255:0);
    files.set(name+'.png',png(width,height,displayed,1));
  }
  // A supplied review wraps the original manifest. Always save that manifest as
  // input.json so its bytes agree with context.inputSha256 and qualify.py.
  const reviewBytes=Buffer.from(JSON.stringify(review));
  check(reviewBytes.length<=MAX_INPUT,'Saved review exceeds the 48 MiB replay limit.');
  files.set('review.json',reviewBytes);
  files.set('input.json',Buffer.from(context.inputBytes));
  files.set('source'+(['.ply','.splat','.glb'].includes(extname(sourcePath).toLowerCase())?extname(sourcePath).toLowerCase():'.bin'),sourceBytes);
  const report={schema:'brainsnn.appearance-repair-run.v1',source:context.source,inputSha256:context.inputSha256,
    width,height,summary:result.summary,diagnostics:result.diagnostics,computationMilliseconds:elapsed,
    modelExecuted:false,geometryChanged:false,artifacts:Object.fromEntries([...files].map(([name,data])=>[name,{sha256:sha(data),bytes:data.length}]))};
  check(sha(await bounded(sourcePath,MAX_SOURCE))===sha(sourceBytes)&&sha(await bounded(inputPath,MAX_INPUT))===sha(inputBytes),'An input changed during the run.');
  await mkdir(dirname(out),{recursive:true});
  const exists=await lstat(out).then(()=>true,error=>{if(error.code==='ENOENT')return false;throw error;});check(!exists,'Choose a new output directory.');
  const stage=await mkdtemp(join(dirname(out),'.appearance-run-'));
  try{for(const [name,data] of files)await writeFile(join(stage,name),data,{flag:'wx'});await writeFile(join(stage,'run.json'),json(report),{flag:'wx'});await rename(stage,out);}
  finally{await rm(stage,{recursive:true,force:true});}
  console.log(JSON.stringify({output:out,inputSha256:report.inputSha256,sourceSha256:context.source.sha256,summary:result.summary,computationMilliseconds:elapsed}));
}
main().catch(error=>{console.error('Appearance repair refused: '+error.message);process.exitCode=2;});
