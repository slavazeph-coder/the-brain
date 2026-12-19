#!/usr/bin/env node
/** Read one bounded JSON request from stdin; compute locally and write JSON. */
import {executeOperationsTool} from '../brainsnn-r3f-app/public/world/operations-tools.mjs';
const action=process.argv[2];
const names={example:'brain_operations_example',compare:'brain_operations_compare',propose:'brain_operations_propose',rank:'brain_operations_rank',crew:'brain_operations_crew','crew-example':'brain_operations_crew_example','crew-verify':'brain_operations_crew_verify'};
const usage='Usage: node scripts/world-operations.mjs example|compare|propose|rank|crew|crew-example|crew-verify < request.json\n'+
  'Send UTF-8 JSON on stdin. Limits: 2 MiB normally; 6 MiB for crew-verify.\n'+
  'crew expects {"request":...}; crew-verify expects {"receipt":...,"request":...} (request is optional).\n'+
  'Core limits still apply: 1 MiB per crew request and 4 MiB per receipt.';
try {
  if(action==='--help'||action==='-h')process.stdout.write(usage+'\n');
  else {
    if(!names[action])throw Error(usage);
    const limitMiB=action==='crew-verify'?6:2, limitBytes=limitMiB*1024*1024, chunks=[];
    let receivedBytes=0;
    if(!process.stdin.isTTY)for await(const chunk of process.stdin){
      receivedBytes+=chunk.length;
      if(receivedBytes>limitBytes)throw Error(`Input exceeds ${limitMiB} MiB for ${action}.`);
      chunks.push(chunk);
    }
    let input;
    try { input=new TextDecoder('utf-8',{fatal:true}).decode(Buffer.concat(chunks,receivedBytes)); }
    catch { throw Error('Input must be valid UTF-8; a malformed or incomplete byte sequence was found.'); }
    let args;
    try { args=input.trim()?JSON.parse(input):{}; }
    catch { throw Error('Input must contain valid JSON.'); }
    process.stdout.write(JSON.stringify(executeOperationsTool(names[action],args),null,2)+'\n');
  }
}catch(error){process.stderr.write(String(error.message||error)+'\n');process.exitCode=1;}
