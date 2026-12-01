import test from 'node:test';
import assert from 'node:assert/strict';
import {validateCloud,preflight} from '../../examples/world-project-textured-mesh.mjs';
const cloud={version:1,kind:'colmap-sparse-point-cloud',units:'m',coordinateFrame:'right-handed-y-up',
  sourceFrame:'colmap',scale:{source:'user-measured',selfReported:true,metresPerUnit:1},points:[[0,0,1,0,0,0]]};
test('mesh quickstart requires a measured native cloud',()=>{
  assert.equal(validateCloud(Buffer.from(JSON.stringify(cloud))).units,'m');
  for(const change of [{units:'arbitrary'},{sourceFrame:'survey-scan'},{scale:{source:'estimated'}}])
    assert.throws(()=>validateCloud(Buffer.from(JSON.stringify({...cloud,...change}))),/user-measured/);
});
test('mesh preflight refuses missing grant, mismatched owner and unavailable durable storage',async()=>{
  const fixture={status:async()=>({available:true,object_storage:{configured:true}}),
    me:async()=>({tenant:{id:'tenant-a'},scopes:['processing:read','processing:write']}),
    usage:async()=>({billing:{processing_jobs_started:0}}),
    processingRequest:async()=>({access_mode:'tenant',owner_id:'tenant-a',idempotency:{supported:true},
      limits:{chunk_bytes:4194304,retention_seconds:86400},engines:[{id:'registered-visual-mesh',available:true,input_kinds:['cloud']}]})};
  assert.equal((await preflight(fixture)).storageConfigured,true);
  await assert.rejects(preflight({...fixture,status:async()=>({available:false})}),/storage unavailable/);
  await assert.rejects(preflight({...fixture,processingRequest:async()=>({...await fixture.processingRequest(),owner_id:'foreign'})}),/tenant processing/);
  await assert.rejects(preflight({...fixture,processingRequest:async()=>({...await fixture.processingRequest(),engines:[]})}),/not granted/);
});
