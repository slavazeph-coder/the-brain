#!/usr/bin/env node
import {readFileSync,writeFileSync,statSync} from 'node:fs';
import {dirname,resolve,join} from 'node:path';
import {qualifyBench,reviewRegistration,evaluateDataset} from './qualification.mjs';
const read=path=>{if(statSync(path).size>8*1024*1024)throw Error('Input exceeds 8 MiB: '+path);return JSON.parse(readFileSync(path,'utf8'));};
const [kind,...args]=process.argv.slice(2);
try{
 let result,out;
 if(kind==='bench'&&args.length===4){const [capture,truth,targets,output]=args;result=qualifyBench(read(capture),read(truth),read(targets));out=output;}
 else if(kind==='registration'&&args.length===3){const [capture,registration,output]=args;result=reviewRegistration(read(capture),read(registration));out=output;}
 else if(kind==='dataset'&&args.length===2){const [manifest,output]=args;result=evaluateDataset(read(manifest),name=>read(join(dirname(resolve(manifest)),name)));out=output;}
 else throw Error('Usage: qualify.mjs bench CAPTURE TRUTH TARGETS OUTPUT | registration CAPTURE REGISTRATION OUTPUT | dataset MANIFEST OUTPUT');
 writeFileSync(out,JSON.stringify(result,null,2)+'\n',{flag:'wx'});console.log('Wrote review-only report: '+out);
}catch(e){console.error(e.message);process.exitCode=1;}
