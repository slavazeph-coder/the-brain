import test from 'node:test';
import assert from 'node:assert/strict';
import {validateCloud,preflight,run} from '../../examples/world-project-textured-mesh.mjs';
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


test('customer acceptance resumes a completed job, verifies every artifact, and rejects foreign coverage receipts',async t=>{
  const {mkdtemp,writeFile,readFile,rm}=await import('node:fs/promises');
  const {tmpdir}=await import('node:os');
  const {join}=await import('node:path');
  const {createHash}=await import('node:crypto');
  const digest=x=>createHash('sha256').update(x).digest('hex');
  const dir=await mkdtemp(join(tmpdir(),'mesh-api-acceptance-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const cloudPath=join(dir,'cloud.json'),out=join(dir,'run');
  const sourceJob='a'.repeat(32),uploadId='b'.repeat(32),jobId='c'.repeat(32);
  const mesh=Buffer.from('authored test bytes; not an actual GLB');
  const sha=digest(mesh);
  const quality=Buffer.from(JSON.stringify({schema:'brainsnn.visual-quality.v1',measuredMeshAreaFraction:.81,status:'target-met',
    metricAccuracyVerified:false,physicalRobotValidated:false,roomCompletenessVerified:false}));
  const artifacts={
    'textured.glb':mesh,
    'mesh-sensors.json':Buffer.from(JSON.stringify({source:{sha256:sha},synthetic:true})),
    'appearance.json':Buffer.from(JSON.stringify({texturedGlbSha256:sha})),
    'mesh-camera-views.json':Buffer.from(JSON.stringify({sourceGlbSha256:sha})),
    'mesh-quality.json':quality,
    'visual-mesh.json':Buffer.from(JSON.stringify({visualGlbSha256:sha,sourceJob,artifacts:[{name:'mesh-quality.json',sha256:digest(quality)}]})),
    'textured-obj.zip':Buffer.from('authored test export bytes')
  };
  const manifest=Object.entries(artifacts).map(([name,bytes])=>({name,sha256:digest(bytes),size:bytes.length}));
  const payload=Buffer.from(JSON.stringify(cloud));await writeFile(cloudPath,payload);
  let uploaded=0,created=0,started=0,downloads=0,uploadCreated=0;
  const job=()=>({id:jobId,engine:'registered-visual-mesh',status:started?'complete':'prepared',artifacts:manifest});
  const client={
    status:async()=>({available:true,object_storage:{configured:true}}),
    me:async()=>({tenant:{id:'tenant-a'},scopes:['processing:read','processing:write','project:read']}),
    usage:async()=>({billing:{processing_jobs_started:started}}),
    processingRequest:async(path,options={})=>{
      const method=options.method||'GET';
      if(path==='/capabilities')return {access_mode:'tenant',owner_id:'tenant-a',idempotency:{supported:true},
        limits:{chunk_bytes:64,retention_seconds:86400},engines:[{id:'registered-visual-mesh',available:true,input_kinds:['cloud']}]};
      if(path==='/jobs/'+sourceJob)return {id:sourceJob,status:'complete',engine:'colmap-sparse'};
      if(path==='/uploads'&&method==='POST'){uploadCreated++;assert.ok(options.idempotencyKey);return {id:uploadId,size:payload.length,offset:uploaded};}
      if(path==='/uploads/'+uploadId)return {id:uploadId,size:payload.length,offset:uploaded};
      if(path.startsWith('/uploads/'+uploadId+'?offset=')){
        assert.equal(Number(path.split('=')[1]),uploaded);
        assert.deepEqual(Buffer.from(options.body),payload.subarray(uploaded,uploaded+options.body.length));
        uploaded+=options.body.length;return {id:uploadId,size:payload.length,offset:uploaded};
      }
      if(path==='/jobs'&&method==='POST'){
        created++;assert.ok(options.idempotencyKey);
        assert.deepEqual(options.body,{engine:'registered-visual-mesh',upload_ids:[uploadId],source_job:sourceJob,consent:true});return job();
      }
      if(path==='/jobs/'+jobId)return job();
      if(path==='/jobs/'+jobId+'/start'){started++;assert.ok(options.idempotencyKey);return job();}
      if(path==='/jobs/'+jobId+'/ticket')return {url:String(options.body.artifact)};
      throw Error('Unexpected request '+path);
    },
    processingDownload:async(ticket,options)=>{
      downloads++;const item=manifest[Number(ticket)];assert.equal(item.sha256,options.sha256);assert.equal(item.size,options.expectedBytes);
      return artifacts[item.name];
    }
  };
  const args={sourceJob,cloudPath,out,consent:true};
  const first=await run(client,args);
  assert.equal(first.coverage,.81);
  assert.equal(first.billingBefore.processing_jobs_started,0);
  assert.equal(first.billingAfter.processing_jobs_started,1);
  assert.equal(first.metricVerified,false);
  assert.equal(Object.keys(first.assets).length,7);
  await run(client,args);
  assert.deepEqual({uploadCreated,created,started,downloads},{uploadCreated:1,created:1,started:1,downloads:7});
  const journal=JSON.parse(await readFile(join(out,'intent.json'),'utf8'));
  assert.equal(journal.cloudSha256,digest(payload));assert.equal(journal.jobId,jobId);
  await writeFile(join(out,'mesh-quality.json'),'tampered');
  await assert.rejects(run(client,args),/not the exact worker artifact/);
  await writeFile(cloudPath,JSON.stringify({...cloud,points:[[1,0,1,0,0,0]]}));
  await assert.rejects(run(client,args),/different source, cloud or tenant/);
});
