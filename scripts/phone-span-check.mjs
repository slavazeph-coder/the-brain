#!/usr/bin/env node
/** Offline comparison on matched attempts. Keep failed attempts in the denominator. */
import {readFileSync, realpathSync, statSync} from 'node:fs';
import {dirname, isAbsolute, relative, resolve, sep} from 'node:path';
import {evaluatePhoneSpan, PHONE_MAX_BYTES, PHONE_SOURCES} from '../brainsnn-r3f-app/public/world/phone-span.mjs';

function readJSON(path,limit) {
  const file=statSync(path);
  if(!file.isFile()||file.size>limit)throw Error(`Expected a JSON file up to ${limit} bytes: ${path}`);
  return JSON.parse(readFileSync(path,'utf8'));
}

function statistics(errors) {
  if(!errors.length)return null;
  const absolute=errors.map(Math.abs).sort((a,b)=>a-b);
  const mm=metres=>Math.round(metres*10000)/10;
  const mean=values=>values.reduce((a,b)=>a+b,0)/values.length;
  return {biasMm:mm(mean(errors)),maeMm:mm(mean(absolute)),p95AbsoluteMm:mm(absolute[Math.ceil(.95*errors.length)-1])};
}

function compare(manifest) {
  const folder=dirname(realpathSync(manifest)),rows=readJSON(manifest,1024*1024);
  if(!Array.isArray(rows)||!rows.length)throw Error('Expected a nonempty JSON array of attempts.');
  const groups=new Map(),seen=new Set();
  for(const [index,row] of rows.entries()) {
    const {source,referenceM,capture}=row??{},label=`Attempt ${index+1}`;
    if(!PHONE_SOURCES.includes(source)||!Number.isFinite(referenceM)||referenceM<.2||referenceM>5)
      throw Error(`${label}: specify a source and an independent referenceM from 0.2 to 5 metres.`);
    if(!groups.has(source))groups.set(source,{attempted:0,noCapture:0,rejected:[],first:[],average:[]});
    const group=groups.get(source);
    group.attempted++;
    if(capture===null){group.noCapture++;continue;}
    if(typeof capture!=='string'||!capture.trim()||isAbsolute(capture))throw Error(`${label}: use a relative capture filename or null.`);
    const file=realpathSync(resolve(folder,capture)),local=relative(folder,file);
    if(isAbsolute(local)||local==='..'||local.startsWith('..'+sep))throw Error(`${label}: capture outside manifest folder.`);
    const input=readJSON(file,PHONE_MAX_BYTES);
    if(input?.source!==source)throw Error(`${label}: source does not match capture.`);
    let measured;
    try { measured=evaluatePhoneSpan(input); }
    catch(error){group.rejected.push({attempt:index+1,reason:error.message});continue;}
    const key=input.sessionId.toLowerCase()+'/'+input.passes[0].a.time;
    if(seen.has(key))throw Error(`${label}: duplicate capture.`);
    seen.add(key);
    group.first.push(measured.lengthsM[0]-referenceM);
    group.average.push(measured.distanceM-referenceM);
  }
  return {metricVerified:false,comparison:'Accepted pairs only. Errors are estimate minus supplied reference.',
    groups:Array.from(groups,([source,g])=>({source,attempted:g.attempted,accepted:g.first.length,
      rescans:g.noCapture+g.rejected.length,noCapture:g.noCapture,rejected:g.rejected,
      passOne:statistics(g.first),twoPassMean:statistics(g.average)}))};
}

try {
  if(process.argv.length!==3)throw Error('Usage: node scripts/phone-span-check.mjs path/to/attempts.json');
  console.log(JSON.stringify(compare(process.argv[2]),null,2));
} catch(error) {
  console.error(error.message);
  process.exitCode=1;
}
