#!/usr/bin/env node
/** Read one bounded JSON request from stdin; compute locally and write JSON. */
import {executeOperationsTool} from '../brainsnn-r3f-app/public/world/operations-tools.mjs';
const action=process.argv[2];
const names={example:'brain_operations_example',compare:'brain_operations_compare',propose:'brain_operations_propose',rank:'brain_operations_rank'};
try {
  if(!names[action])throw Error('Usage: node scripts/world-operations.mjs example|compare|propose|rank < request.json');
  let input='';
  if(!process.stdin.isTTY)for await(const chunk of process.stdin){input+=chunk; if(input.length>2*1024*1024)throw Error('Request exceeds 2 MiB.');}
  const args=input.trim()?JSON.parse(input):{};
  process.stdout.write(JSON.stringify(executeOperationsTool(names[action],args),null,2)+'\n');
}catch(error){process.stderr.write(String(error.message||error)+'\n');process.exitCode=1;}
