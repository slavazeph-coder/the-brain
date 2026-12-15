#!/usr/bin/env node
import { readFile } from 'node:fs/promises';
import { createWorldProjectService } from '../src/server/worldProjectService.js';
import { createWorldGraceStore } from '../src/server/worldGraceStore.js';

const help=`Manage paid Grace access using the private project database.

  node scripts/world-grace-admin.mjs credit SETTLED_INVOICE.json
  node scripts/world-grace-admin.mjs hold TENANT_ID
  node scripts/world-grace-admin.mjs reconcile RECONCILIATION.json

credit JSON: {tenant_id,reference,amount_microusd,paid_until,models}
  Record a verified settled invoice and the model allowance purchased, in USD
  millionths. A repeated identical reference is harmless. It is not a payment.
reconcile JSON: {tenant_id,run_id,actual_microusd,reference}
  Use verified provider billing records. For a completed run, actual_microusd is
  the charge for its uncertain attempts only, excluding already-settled usage.
  For an interrupted running task, wait for its execution deadline and verify
  all provider usage before reconciling its entire unsettled reservation.
hold immediately disables subsequent paid calls and AI review application.

WORLD_PROJECT_DATABASE_URL (or DATABASE_URL) must identify the target database.
No HTTP route can create credit; no provider credentials are printed.
`;
let projects;
try {
  const [command,file,...extra]=process.argv.slice(2);
  if(!command||command==='--help'||command==='-h')process.stdout.write(help);
  else {
    if(extra.length||!file||!['credit','hold','reconcile'].includes(command))throw Error('Use the command shown by --help.');
    if(!process.env.WORLD_PROJECT_DATABASE_URL&&!process.env.DATABASE_URL)throw Error('Set WORLD_PROJECT_DATABASE_URL privately.');
    let input;
    if(command!=='hold'){
      const content=await readFile(file);if(content.length>8192)throw Error('Use a JSON record smaller than 8 KiB.');
      input=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(content));
      const fields=command==='credit'?['tenant_id','reference','amount_microusd','paid_until','models']:['tenant_id','run_id','actual_microusd','reference'];
      if(!input||Array.isArray(input)||Object.keys(input).length!==fields.length||fields.some(key=>!Object.hasOwn(input,key)))throw Error('Use the exact JSON fields shown by --help.');
    }
    projects=createWorldProjectService();const grace=createWorldGraceStore({projects});
    const result=command==='credit'?await grace.creditPaidInvoice(input):command==='hold'?await grace.holdAccount(file):await grace.reconcile(input.tenant_id,input.run_id,input.actual_microusd,input.reference);
    process.stdout.write(JSON.stringify(result,null,2)+'\n');
  }
}catch(error){
  const safe=error?.status&&error?.code?error.message:/^(Use |Set WORLD_PROJECT)/.test(error?.message||'')?error.message:'Grace administration failed. Check the private database and the bounded JSON input.';
  process.stderr.write(safe+'\n');process.exitCode=1;
}finally{if(projects)await projects.close();}
