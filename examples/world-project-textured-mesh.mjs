#!/usr/bin/env node
/** Private, metered textured mesh acceptance; Node 22+. No automatic retries. */
import {createHash,randomUUID} from 'node:crypto';
import {mkdir,readFile,writeFile,rename,stat} from 'node:fs/promises';
import {resolve,join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {parseArgs} from 'node:util';
import {createProjectsClient} from '../brainsnn-r3f-app/public/world/projects-client.mjs';
const ENGINE='registered-visual-mesh',ID=/^[a-f0-9]{32}$/,SHA=/^[a-f0-9]{64}$/;
const hash=b=>createHash('sha256').update(b).digest('hex');
const sleep=ms=>new Promise(r=>setTimeout(r,ms));

export async function preflight(client){
  const status=await client.status(),me=await client.me();
  if(!status.available)throw Error('Durable project storage unavailable.');
  if(!me.scopes.includes('processing:read')||!me.scopes.includes('processing:write'))throw Error('Require processing:read and processing:write.');
  const caps=await client.processingRequest('/capabilities');
  if(caps.access_mode!=='tenant'||caps.owner_id!==me.tenant.id||caps.idempotency?.supported!==true)throw Error('Dedicated tenant processing not verified.');
  if(!caps.engines?.some(e=>e.id===ENGINE&&e.available===true&&e.input_kinds?.includes('cloud')))throw Error('Registered mesh engine is not granted on this worker.');
  const usage=await client.usage();
  return {workspace:me.tenant.id,storageConfigured:status.object_storage?.configured===true,
    chunkBytes:Math.min(caps.limits?.chunk_bytes??0,4*1024**2),retentionSeconds:caps.limits?.retention_seconds,billing:usage.billing??null};
}
export function validateCloud(bytes){
  if(!bytes.length||bytes.length>16*1024**2)throw Error('Cloud must be a bounded 16 MiB JSON handoff.');
  const c=JSON.parse(bytes.toString('utf8'));
  if(c.version!==1||c.kind!=='colmap-sparse-point-cloud'||c.units!=='m'||c.coordinateFrame!=='right-handed-y-up'||c.sourceFrame==='survey-scan'||
     c.scale?.source!=='user-measured'||c.scale?.selfReported!==true||!Number.isFinite(c.scale?.metresPerUnit)||c.scale.metresPerUnit<=0||
     !Array.isArray(c.points)||!c.points.length||c.points.length>50000)
    throw Error('Use the original camera reconstruction handoff with a user-measured distance.');
  return c;
}
async function save(path,value){
  const tmp=path+'.'+randomUUID()+'.tmp';
  await writeFile(tmp,JSON.stringify(value,null,2)+'\n',{mode:0o600,flag:'wx'});
  await rename(tmp,path);
}
export async function run(client,{sourceJob,cloudPath,out,consent=false,timeoutMs=3600000}){
  if(consent!==true)throw Error('Explicit --consent is required to upload and start metered processing.');
  if(!ID.test(sourceJob))throw Error('Provide a completed source job ID.');
  if((await stat(cloudPath)).size>16*1024**2)throw Error('Cloud exceeds 16 MiB.');
  const bytes=await readFile(cloudPath);validateCloud(bytes);
  const ready=await preflight(client),chunk=ready.chunkBytes;
  if(!Number.isSafeInteger(chunk)||chunk<1)throw Error('Invalid worker chunk budget.');
  const parent=await client.processingRequest('/jobs/'+sourceJob);
  if(parent.id!==sourceJob||parent.status!=='complete'||!['colmap-sparse','colmap-dense-cpu','mapanything-apache','lingbot-map-stream'].includes(parent.engine))
    throw Error('Use a completed camera reconstruction owned by this workspace.');
  await mkdir(out,{recursive:true,mode:0o700});
  const journal=join(out,'intent.json');
  const intent={schema:'brainsnn.mesh-api-intent.v1',workspace:ready.workspace,sourceJob,cloudSha256:hash(bytes),cloudBytes:bytes.length,
    uploadKey:randomUUID(),jobKey:randomUUID(),startKey:randomUUID()};
  let state;
  try{state=JSON.parse(await readFile(journal,'utf8'));}
  catch(e){if(e.code!=='ENOENT')throw e;await writeFile(journal,JSON.stringify(intent,null,2)+'\n',{flag:'wx',mode:0o600});state=intent;}
  for(const k of ['schema','workspace','sourceJob','cloudSha256','cloudBytes'])if(state[k]!==intent[k])throw Error('Run directory belongs to a different source, cloud or tenant.');
  const post=(p,body,idempotencyKey)=>client.processingRequest(p,{method:'POST',body,idempotencyKey});
  if(!state.uploadId){
    const u=await post('/uploads',{name:'brainsnn-point-cloud.json',kind:'cloud',size:bytes.length},state.uploadKey);
    if(!ID.test(u.id)||u.size!==bytes.length)throw Error('Invalid upload receipt.');
    state.uploadId=u.id;await save(journal,state);
  }
  if(!ID.test(state.uploadId))throw Error('Invalid saved upload ID.');
  let upload=await client.processingRequest('/uploads/'+state.uploadId);
  if(upload.id!==state.uploadId||upload.size!==bytes.length||!Number.isSafeInteger(upload.offset)||upload.offset<0||upload.offset>bytes.length)throw Error('Upload receipt differs from intent.');
  while(upload.offset<bytes.length){
    const end=Math.min(bytes.length,upload.offset+chunk);
    upload=await client.processingRequest('/uploads/'+state.uploadId+'?offset='+upload.offset,{method:'PUT',raw:true,body:bytes.subarray(upload.offset,end)});
    if(upload.offset!==end)throw Error('Upload offset changed unexpectedly; inspect the same upload.');
  }
  if(!state.jobId){
    const j=await post('/jobs',{engine:ENGINE,upload_ids:[state.uploadId],source_job:sourceJob,consent:true},state.jobKey);
    if(!ID.test(j.id))throw Error('Invalid job receipt.');
    state.jobId=j.id;await save(journal,state);
  }
  if(!ID.test(state.jobId))throw Error('Invalid saved job ID.');
  let job=await client.processingRequest('/jobs/'+state.jobId);
  if(job.id!==state.jobId||job.engine!==ENGINE)throw Error('Saved job differs from intended mesh engine.');
  if(job.status==='prepared')job=await post('/jobs/'+state.jobId+'/start',{},state.startKey);
  const deadline=Date.now()+timeoutMs;
  while(['queued','running','prepared'].includes(job.status)){
    if(Date.now()>=deadline)throw Error('Poll deadline reached. Preserve this run directory and resume the same job.');
    await sleep(3000);job=await client.processingRequest('/jobs/'+state.jobId);
  }
  if(job.status!=='complete')throw Error('Mesh job ended as '+job.status+': '+String(job.error||'').slice(0,200));
  const outputs=['textured.glb','mesh-sensors.json','appearance.json','mesh-camera-views.json','mesh-quality.json','visual-mesh.json','textured-obj.zip'];
  const planNames=['floorplan-preview.json','floorplan-preview.png'];
  const plans=planNames.filter(name=>job.artifacts?.some(a=>a.name===name));
  if(plans.length===1)throw Error('Incomplete orthographic preview artifact pair.');
  outputs.push(...plans);
  const hasPhoto=job.artifacts?.some(a=>a.name==='orthophoto-preview.png');
  if(hasPhoto&&!plans.length)throw Error('Texture preview has no matching coordinate receipt.');
  if(hasPhoto)outputs.push('orthophoto-preview.png');
  const assets={};
  for(const name of outputs){
    const index=job.artifacts?.findIndex(a=>a.name===name)??-1;
    if(index<0)throw Error('Missing artifact: '+name);
    const a=job.artifacts[index];
    if(!SHA.test(a.sha256)||!Number.isSafeInteger(a.size)||a.size<1)throw Error('Invalid artifact receipt: '+name);
    if(a.size>64*1024**2)throw Error('Artifact exceeds SDK 64 MiB bound: '+name+'. Use authenticated streaming download (1 GiB bridge cap).');
    const path=join(out,name);
    try{const data=await readFile(path);if(data.length!==a.size||hash(data)!==a.sha256)throw Error('Existing output is not the exact worker artifact: '+name);}
    catch(e){
      if(e.code!=='ENOENT')throw e;
      const ticket=await post('/jobs/'+state.jobId+'/ticket',{artifact:index});
      const data=Buffer.from(await client.processingDownload(ticket.url,{sha256:a.sha256,expectedBytes:a.size,maxBytes:64*1024**2}));
      await writeFile(path,data,{mode:0o600,flag:'wx'});
    }
    assets[name]={sha256:a.sha256,bytes:a.size};
  }
  const parse=async n=>JSON.parse(await readFile(join(out,n),'utf8'));
  const [appearance,sensors,views,quality,receipt]=await Promise.all(['appearance.json','mesh-sensors.json','mesh-camera-views.json','mesh-quality.json','visual-mesh.json'].map(parse));
  const meshSha=assets['textured.glb'].sha256;
  if(appearance.texturedGlbSha256!==meshSha||sensors.source?.sha256!==meshSha||views.sourceGlbSha256!==meshSha||
    receipt.visualGlbSha256!==meshSha||receipt.sourceJob!==sourceJob||
    receipt.artifacts?.find(a=>a.name==='mesh-quality.json')?.sha256!==assets['mesh-quality.json'].sha256||
    quality.schema!=='brainsnn.visual-quality.v1'||!Number.isFinite(quality.measuredMeshAreaFraction)||quality.measuredMeshAreaFraction<0||quality.measuredMeshAreaFraction>1||
    quality.metricAccuracyVerified!==false||quality.physicalRobotValidated!==false||quality.roomCompletenessVerified!==false||sensors.synthetic!==true)
    throw Error('Artifact family, source identity or qualification flags do not match.');
  if(plans.length){
    const plan=await parse('floorplan-preview.json');
    if(plan.schema!=='brainsnn.mesh-orthographic.v1'||plan.sourceGlb?.sha256!==meshSha||
      plan.image?.sha256!==assets['floorplan-preview.png'].sha256||plan.image?.bytes!==assets['floorplan-preview.png'].bytes||
      plan.metricVerified!==false||plan.collisionValidated!==false)
      throw Error('Orthographic preview does not match the accepted mesh and PNG.');
    if(Boolean(plan.orthophoto)!==Boolean(hasPhoto)||hasPhoto&&(plan.orthophoto.sha256!==assets['orthophoto-preview.png'].sha256||plan.orthophoto.bytes!==assets['orthophoto-preview.png'].bytes))
      throw Error('Mesh-texture preview does not match the coordinate receipt.');
  }
  const report={schema:'brainsnn.mesh-api-acceptance.v1',jobId:state.jobId,sourceJob,workspace:ready.workspace,assets,
    coverage:quality.measuredMeshAreaFraction,coverageStatus:quality.status,billingBefore:ready.billing,billingAfter:(await client.usage()).billing??null,
    metricVerified:false,physicalRobotValidated:false,durableRetentionRequired:true,retentionSeconds:ready.retentionSeconds};
  await save(join(out,'acceptance.json'),report);return report;
}
async function main(){
  const {values}=parseArgs({options:{'source-job':{type:'string'},cloud:{type:'string'},out:{type:'string'},consent:{type:'boolean'},preflight:{type:'boolean'}}});
  const apiKey=process.env.WORLD_PROJECT_API_KEY,baseUrl=process.env.WORLD_PROJECT_API_URL;
  if(!apiKey||!baseUrl)throw Error('Set WORLD_PROJECT_API_KEY and WORLD_PROJECT_API_URL privately.');
  const client=createProjectsClient({apiKey,baseUrl});
  try{
    if(values.preflight){console.log(JSON.stringify(await preflight(client),null,2));return;}
    if(!values['source-job']||!values.cloud||!values.out)throw Error('Supply --source-job ID --cloud measured.json --out private-run --consent, or --preflight.');
    const result=await run(client,{sourceJob:values['source-job'],cloudPath:resolve(values.cloud),out:resolve(values.out),consent:values.consent});
    console.log(JSON.stringify(result,null,2));if(result.coverageStatus!=='target-met')process.exitCode=3;
  }finally{client.clearApiKey();}
}
if(process.argv[1]&&import.meta.url===pathToFileURL(resolve(process.argv[1])).href)
  main().catch(e=>{console.error(String(e.message).slice(0,400));process.exitCode=1;});
