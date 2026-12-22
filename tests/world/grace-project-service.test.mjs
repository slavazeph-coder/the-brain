import { decodeHandoff } from '../../brainsnn-r3f-app/public/continuity/successor.mjs';
import { fileURLToPath } from 'node:url';
import { createWorldEngineService } from '../../brainsnn-r3f-app/src/server/worldEngineService.js';
import { createSiteCampaign, sampleSiteCampaign } from '../../brainsnn-r3f-app/public/world/site-campaign.mjs';
import { spatialEngineCanonical } from '../../brainsnn-r3f-app/public/world/spatial-engine.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { randomUUID } from 'node:crypto';
import { createWorldProjectService } from '../../brainsnn-r3f-app/src/server/worldProjectService.js';
import { createWorldGraceService } from '../../brainsnn-r3f-app/src/server/worldGraceService.js';
import { createProjectTestPool } from './helpers/project-test-pool.mjs';

const STAMP=Date.parse('2026-12-15T17:00:00Z');
const MODELS=['gemini-4-neon','gpt-6.3-astra','claude-fable-5-2'];
const deferred=()=>{let resolve;const promise=new Promise(done=>{resolve=done;});return {promise,resolve};};
function response(args, decision='approve') {
  const input=JSON.parse(args.input);
  const { principal, scope, mission, revision, rule, reason }=decodeHandoff(input.handoff);
  return {provider:args.provider,model:args.model,responseId:'test-receipt',usage:{inputTokens:10,outputTokens:10},costMicrousd:100,priceVersion:'authored-test',
    decision:{continuity:{principal, scope, mission, revision, rule, reason},input_sha256:input.input_sha256,summary:'Authored provider response; no live inference.',decisions:input.changes.map(item=>({change_id:item.id,decision,reason:'Reviewed the retained fixture record.',evidence_ids:item.evidence_ids}))}};
}
async function fixture({generate,automatic=false,models=MODELS,maxConcurrent}={}) {
  const pool=await createProjectTestPool();let clock=STAMP;
  const projects=createWorldProjectService({pool,env:{},now:()=>clock});await projects.initialize();
  const tenant=await projects.provisionTenant({name:'Grace fixture '+randomUUID()});
  const admin=await projects.provisionKey({tenant_id:tenant.id,actor_name:'Administrator',role:'admin'});
  const editor=await projects.provisionKey({tenant_id:tenant.id,actor_name:'Author',role:'editor'});
  const reviewer=await projects.provisionKey({tenant_id:tenant.id,actor_name:'Evidence reviewer',role:'reviewer'});
  const reader=await projects.provisionKey({tenant_id:tenant.id,actor_name:'Reader',role:'reader'});
  const calls=[];
  const providers={catalog:()=>models.map((id,index)=>({id,model:id,provider:['gemini','openai','anthropic'][MODELS.indexOf(id)],label:id,configured:true,availability:'unverified'})),
    upperBound:()=>({costMicrousd:100000}),generate:async args=>{calls.push(args);return generate?generate(args,calls.length):response(args);}};
  const grace=createWorldGraceService({projects:automatic?projects:{...projects,subscribeGrace:undefined},providers,env:{},now:()=>clock,...(maxConcurrent?{maxConcurrent}:{})});
  const engine=createWorldEngineService({projects, workerPath:fileURLToPath(new URL('../../brainsnn-r3f-app/scripts/spatial-engine-node-worker.mjs',import.meta.url))});
  const server=createServer((req,res)=>req.url.startsWith('/api/world/v1/engine')?engine.handle(req,res):req.url.startsWith('/api/world/v1/grace')?grace.handle(req,res):projects.handle(req,res));
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const base=`http://127.0.0.1:${server.address().port}/api/world/v1`;
  const call=async(path,{body,token=admin.token,key=randomUUID(),method=body===undefined?'GET':'POST'}={})=>{
    const res=await fetch(base+path,{method,headers:{Authorization:`Bearer ${token}`,...(body===undefined?{}:{'Content-Type':'application/json','Idempotency-Key':key})},body:body===undefined?undefined:JSON.stringify(body)});
    return {status:res.status,data:await res.json()};
  };
  const credit=async(amount=2000000,grants=MODELS,reference='settled-'+randomUUID())=>grace.store.creditPaidInvoice({tenant_id:tenant.id,reference,amount_microusd:amount,paid_until:new Date(STAMP+86400000).toISOString(),models:grants});
  const policy=async(project,overrides={})=>{
    const result=await call(`/grace/projects/${project.id}/policy`,{body:{expected_policy_version:0,enabled:true,model_ids:MODELS.slice(0,2),max_attempts:2,max_changes:8,max_run_microusd:600000,expires_at:new Date(STAMP+86400000).toISOString(),accept_anthropic_retention:false,...overrides}});
    assert.equal(result.status,200,JSON.stringify(result.data));return result.data.policy;
  };
  const run=(project,options={})=>call(`/grace/projects/${project.id}/runs`,{body:{expected_version:project.version,goal:'Review the proposed change.'},token:editor.token,...options});
  return {pool,projects,grace,tenant,admin,editor,reviewer,reader,providers,calls,call,credit,policy,run,setTime:value=>{clock=value;},close:async()=>{await grace.close();server.closeAllConnections();await new Promise(resolve=>server.close(resolve));await pool.end();}};
}
async function pending(f,{confirm=true,createChange=true,campaign=null,compute=true,wrongRobot=false}={}) {
  let r=await f.call('/projects',{body:{title:'Grace authored test',description:'Software fixture; no real-world result.'},token:f.editor.token});
  assert.equal(r.status,201,JSON.stringify(r.data));let project=r.data.project;
  const mutate=async(path,body,token=f.editor.token)=>{
    const result=await f.call(`/projects/${project.id}/${path}`,{body:{expected_version:project.version,...body},token});
    assert.ok([200,201].includes(result.status),JSON.stringify(result.data));project=result.data.project;return result.data.resource;
  };
  const source=await mutate('sources',{name:'measured-reference.txt',media_type:'text/plain',content_text:'Authored clearance fixture: 0.9 metres.'});
  const rev={source_ids:[source.id],robot:{model:'Fixture robot',width_m:0.6,margin_m:0.1},task:{kind:'cleaning',goal:'Authored route'}};
  const base=await mutate('revisions',{...rev,label:'Current',kind:'as_is'});
  if(campaign){
    const site=campaign.input.site;
    const retained=await mutate('sources',{name:'dispatch.site-campaign.json',media_type:'application/json',content_text:spatialEngineCanonical(campaign.input)});
    if(compute){
      const result=await f.call('/engine/runs',{body:{project_id:project.id,expected_version:project.version,source_ids:[retained.id],request:campaign}});
      assert.equal(result.status,201,JSON.stringify(result.data).slice(0,250));
    }
    rev.source_ids.push(retained.id);
    if(!wrongRobot)rev.robot={model:site.robot.name,width_m:site.robot.width,margin_m:site.robot.margin};
  }
  const proposed=await mutate('revisions',{...rev,label:'Proposed',kind:'proposed',parent_revision_id:base.id});
  const evidence=await mutate('evidence',{revision_id:proposed.id,source_id:source.id,kind:'measured',claim:'Authored clearance',value:0.9,unit:'m',locator:{note:'Reference'},uncertainty:0.02,status:'unreviewed'});
  if(confirm)await mutate(`evidence/${evidence.id}/review`,{decision:'confirmed',reason:'Reviewed the fixture source.'},f.reviewer.token);
  const change={base_revision_id:base.id,proposed_revision_id:proposed.id,title:'Authored change',reason:'Review a proposed route.',evidence_ids:[evidence.id]};
  if(createChange)await mutate('changes',change);
  return {project,change,evidence,source};
}

test('paid delegation is server-derived, admin-only and tenant-scoped',async()=>{
  const f=await fixture();try{
    const {project}=await pending(f);
    const unpaid=await f.call(`/grace/projects/${project.id}`);assert.equal(unpaid.data.account.paid,false);
    await f.policy(project);
    assert.equal((await f.run(project)).status,402);assert.equal(f.calls.length,0);
    const editorPolicy=await f.call(`/grace/projects/${project.id}/policy`,{body:{},token:f.editor.token});assert.equal(editorPolicy.status,403);
    assert.equal((await f.run(project,{token:f.reader.token})).status,403);
    assert.equal((await f.run(project,{body:{expected_version:project.version,goal:'Run',paid:true}})).status,422);
    await f.credit(2000000,[MODELS[2]]);
    assert.equal((await f.run(project)).status,503);assert.equal(f.calls.length,0);
    const other=await f.projects.provisionTenant({name:'Other workspace'});
    const key=await f.projects.provisionKey({tenant_id:other.id,actor_name:'Other admin',role:'admin'});
    assert.equal((await f.call(`/grace/projects/${project.id}`,{token:key.token})).status,404);
  }finally{await f.close();}
});

test('Grace applies an AI review atomically, records usage, and replays without billing again',async()=>{
  const f=await fixture();try{
    const {project}=await pending(f);await f.credit();await f.policy(project);
    const key=randomUUID(),r=await f.run(project,{key});assert.equal(r.status,200,JSON.stringify(r.data));
    assert.equal(r.data.run.status,'complete');assert.equal(r.data.run.receipt.human_required,false);
    assert.equal(r.data.run.receipt.human_approval,false);assert.equal(r.data.run.receipt.hardware_commands,false);
    const current=(await f.call(`/projects/${project.id}`)).data.project;
    assert.equal(current.changes[0].status,'approved');const decision=current.changes[0].decisions[0];
    assert.equal(decision.actor_name,'Grace');assert.equal(decision.actor_kind,'ai');assert.equal(decision.attestation,'delegated-ai-review');
    assert.equal(decision.physical_validated,false);assert.notEqual(decision.actor_id,f.editor.key.actor_id);
    assert.equal(decision.delegation.run_id,r.data.run.id);assert.equal(current.events.at(-1).actor_kind,'ai');
    const replay=await f.run(project,{key});assert.equal(replay.data.replayed,true);assert.equal(replay.data.run.id,r.data.run.id);assert.equal(f.calls.length,1);
    assert.equal((await f.run(project,{key,body:{expected_version:project.version,goal:'Different task'}})).status,409);
    const state=(await f.call(`/grace/projects/${project.id}`)).data;
    assert.equal(state.account.spent_microusd,100);assert.equal(state.account.reserved_microusd,0);assert.equal(state.account.remaining_microusd,1999900);
  }finally{await f.close();}
});

test('known billed failure falls back only within the paid provider delegation',async()=>{
  const f=await fixture({generate:async(args,index)=>{
    if(index===1)throw Object.assign(new Error('Authored failed response'),{code:'INVALID_DECISION',requestSent:true,costUncertain:false,costMicrousd:50});
    return response(args);
  }});try{
    const {project}=await pending(f);await f.credit(2000000,MODELS.slice(0,2));await f.policy(project);
    const r=await f.run(project);assert.equal(r.data.run.status,'complete');assert.equal(r.data.run.charged_microusd,150);
    assert.deepEqual(f.calls.map(item=>item.provider),['gemini','openai']);
    assert.equal(JSON.parse(f.calls[0].input).handoff,JSON.parse(f.calls[1].input).handoff);
    assert.equal(r.data.run.receipt.handoff,JSON.parse(f.calls[1].input).handoff);
    const proof = r.data.run.receipt.attempts.at(-1).continuity;
    assert.deepEqual(proof,{ok:true,principal:'Grace',reasons:[],executionAllowed:false});assert.equal(r.data.run.uncertain_microusd,0);
    assert.equal(r.data.run.receipt.human_required,false);
  }finally{await f.close();}
});

test('bounded deferral and unsupported physical verification escalate without changing the project',async()=>{
  for(const verdict of ['defer','verified']){
    const f=await fixture({generate:async args=>response(args,verdict)});try{
      const {project}=await pending(f);await f.credit();await f.policy(project);
      const r=await f.run(project);assert.equal(r.data.run.status,'escalated',JSON.stringify(r.data));assert.equal(r.data.run.receipt.human_required,true);
      assert.equal(f.calls.length,2);assert.equal(r.data.run.charged_microusd,200);assert.equal(r.data.run.uncertain_microusd,0);
      const current=(await f.call(`/projects/${project.id}`)).data.project;assert.equal(current.version,project.version);assert.equal(current.changes[0].status,'pending');
    }finally{await f.close();}
  }
});

test('unknown provider outcomes retain spend, block deletion, and reconcile idempotently',async()=>{
  const f=await fixture({generate:async()=>{throw Object.assign(new Error('Authored timeout'),{code:'PROVIDER_TIMEOUT',requestSent:true,costUncertain:true});}});try{
    const {project}=await pending(f);await f.credit();await f.policy(project);const key=randomUUID();
    const r=await f.run(project,{key});assert.equal(r.data.run.status,'escalated');assert.equal(r.data.run.uncertain_microusd,200000);
    let state=(await f.call(`/grace/projects/${project.id}`)).data;assert.equal(state.account.reserved_microusd,200000);assert.equal(state.account.spent_microusd,0);
    assert.equal((await f.run(project,{key})).data.replayed,true);assert.equal(f.calls.length,2);
    const deletion=await f.call(`/projects/${project.id}/delete`,{body:{confirm_title:project.title}});assert.equal(deletion.status,409);assert.equal(deletion.data.error.code,'grace-accounting-active');
    await f.grace.store.reconcile(f.tenant.id,r.data.run.id,250,'provider-invoice-verified');
    await f.grace.store.reconcile(f.tenant.id,r.data.run.id,250,'provider-invoice-verified');
    state=(await f.call(`/grace/projects/${project.id}`)).data;assert.equal(state.account.reserved_microusd,0);assert.equal(state.account.spent_microusd,250);
    await assert.rejects(f.grace.store.reconcile(f.tenant.id,r.data.run.id,251,'provider-invoice-verified'),{code:'grace-reconciliation-conflict'});
  }finally{await f.close();}
});

test('evidence mutation or key revocation during inference prevents application but preserves actual usage',async()=>{
  for(const alteration of ['evidence','key','payment','policy']){
    const entered=deferred(),release=deferred();
    const f=await fixture({generate:async args=>{entered.resolve();await release.promise;return response(args);}});try{
      const {project}=await pending(f);await f.credit();await f.policy(project);
      const work=f.run(project);await entered.promise;
      if(alteration==='evidence'){
        const r=await f.call(`/projects/${project.id}/sources`,{token:f.editor.token,body:{expected_version:project.version,name:'new.txt',media_type:'text/plain',content_text:'Changed record'}});assert.equal(r.status,201);
      }else if(alteration==='key')await f.pool.query('UPDATE brainsnn_world_keys SET revoked_at=$2 WHERE id=$1',[f.editor.key.id,new Date(STAMP).toISOString()]);
      else if(alteration==='payment')await f.grace.store.holdAccount(f.tenant.id);
      else await f.policy(project,{expected_policy_version:1,enabled:false});
      release.resolve();const r=await work;assert.equal(r.data.run.status,'escalated',JSON.stringify(r.data));assert.equal(r.data.run.charged_microusd,100);
      assert.equal(r.data.run.receipt.human_required,true);assert.equal((await f.call(`/projects/${project.id}`)).data.project.changes[0].status,'pending');
    }finally{release.resolve();await f.close();}
  }
});

test('parallel and duplicate runs cannot overspend one prepaid allowance',async()=>{
  const entered=deferred(),release=deferred();
  const f=await fixture({generate:async args=>{entered.resolve();await release.promise;return response(args);}});try{
    const first=(await pending(f)).project,second=(await pending(f)).project;await f.credit(100000);await f.policy(first,{max_attempts:1});await f.policy(second,{max_attempts:1});
    const key=randomUUID(),work=f.run(first,{key});await entered.promise;
    const duplicate=await f.run(first,{key});assert.equal(duplicate.data.replayed,true);assert.equal(duplicate.data.run.status,'running');
    const other=await f.run(second);assert.equal(other.status,402);assert.equal(f.calls.length,1);
    const deletion=await f.call(`/projects/${first.id}/delete`,{body:{confirm_title:first.title}});assert.equal(deletion.status,409);
    release.resolve();assert.equal((await work).data.run.status,'complete');
    const state=(await f.call(`/grace/projects/${first.id}`)).data;assert.equal(state.account.spent_microusd,100);assert.equal(state.account.reserved_microusd,0);
  }finally{release.resolve();await f.close();}
});

test('missing confirmed evidence creates a visible exception without spending or inventing a measurement',async()=>{
  const f=await fixture();try{
    const {project}=await pending(f,{confirm:false});await f.credit();await f.policy(project);
    const r=await f.run(project);assert.equal(r.data.run.status,'escalated');assert.equal(r.data.run.receipt.escalation_code,'grace-evidence-required');
    assert.equal(r.data.run.charged_microusd,0);assert.equal(f.calls.length,0);
    const state=(await f.call(`/grace/projects/${project.id}`)).data;assert.equal(state.runs.length,1);assert.equal(state.runs[0].receipt.blockers[0].code,'evidence-needs-validation');
    assert.equal((await f.call(`/projects/${project.id}`)).data.project.evidence[0].status,'unreviewed');
  }finally{await f.close();}
});

test('a standing paid delegation runs automatically after a normal proposed change',async()=>{
  const entered=deferred();const f=await fixture({automatic:true,generate:async args=>{entered.resolve();return response(args);}});try{
    const {project,change}=await pending(f,{createChange:false});await f.credit();await f.policy(project);
    const created=await f.call(`/projects/${project.id}/changes`,{body:{expected_version:project.version,...change},token:f.editor.token});assert.equal(created.status,201);
    await entered.promise;await f.grace.close();
    const state=(await f.call(`/grace/projects/${project.id}`)).data;
    assert.equal(state.runs[0].status,'complete');assert.equal(state.runs[0].receipt.human_required,false);assert.equal(f.calls.length,1);
    assert.equal((await f.call(`/projects/${project.id}`)).data.project.changes[0].status,'approved');
  }finally{await f.close();}
});

test('payment references are immutable and expiry prevents paid calls',async()=>{
  const f=await fixture();try{
    const {project}=await pending(f);const reference='invoice-'+randomUUID();await f.credit(2000000,MODELS,reference);
    assert.equal((await f.credit(2000000,MODELS,reference)).replayed,true);
    await assert.rejects(f.credit(3000000,MODELS,reference),{code:'grace-payment-conflict'});await f.policy(project);
    f.setTime(STAMP+86400001);const r=await f.run(project);assert.equal(r.status,409);assert.equal(f.calls.length,0);
  }finally{await f.close();}
});

test('an interrupted run cannot be reconciled early and a fenced worker cannot spend its released allowance',async()=>{
  const entered=deferred(),release=deferred();
  const f=await fixture({generate:async args=>{entered.resolve();await release.promise;return response(args,'defer');}});try{
    const {project}=await pending(f);await f.credit();await f.policy(project);
    const work=f.run(project);await entered.promise;
    const active=(await f.call(`/grace/projects/${project.id}`)).data.runs[0];
    await assert.rejects(f.grace.store.reconcile(f.tenant.id,active.id,100,'verified-provider-receipt'),{code:'grace-run-active'});
    f.setTime(STAMP+180001);
    await f.grace.store.reconcile(f.tenant.id,active.id,100,'verified-provider-receipt');
    release.resolve();const result=await work;assert.equal(result.data.run.status,'escalated');assert.equal(f.calls.length,1);
    const state=(await f.call(`/grace/projects/${project.id}`)).data;
    assert.equal(state.account.spent_microusd,100);assert.equal(state.account.reserved_microusd,0);
    assert.equal((await f.call(`/projects/${project.id}`)).data.project.changes[0].status,'pending');
  }finally{release.resolve();await f.close();}
});

test('interrupted zero-cost record checks recover without charging or leaving the project locked',async()=>{
  for(const createChange of [false,true]){
    const f=await fixture();try{
      const {project}=await pending(f,{confirm:false,createChange});await f.credit();await f.policy(project);
      const finish=f.grace.store.finish;
      f.grace.store.finish=async()=>{throw new Error('Authored worker interruption before writing its record-check receipt.');};
      const interrupted=await f.run(project);f.grace.store.finish=finish;
      assert.equal(interrupted.status,503);assert.equal(f.calls.length,0);
      const active=(await f.call(`/grace/projects/${project.id}`)).data.runs[0];
      assert.equal(active.status,'running');assert.equal(active.reservation_microusd,0);
      assert.equal((await f.run(project)).data.error.code,'grace-run-active');
      assert.equal((await f.call(`/projects/${project.id}/delete`,{body:{confirm_title:project.title}})).data.error.code,'grace-accounting-active');
      await assert.rejects(f.grace.store.reconcile(f.tenant.id,active.id,0,'verified-zero-cost-interruption'),{code:'grace-run-active'});
      f.setTime(STAMP+180001);
      await assert.rejects(f.grace.store.reconcile(f.tenant.id,active.id,1,'verified-zero-cost-interruption'),{code:'grace-reconciliation-invalid'});
      const recovered=await f.grace.store.reconcile(f.tenant.id,active.id,0,'verified-zero-cost-interruption');
      assert.equal(recovered.status,'escalated');assert.equal(recovered.charged_microusd,0);
      assert.equal(recovered.receipt.escalation_code,'grace-interrupted-reconciled');
      assert.equal((await f.grace.store.reconcile(f.tenant.id,active.id,0,'verified-zero-cost-interruption')).id,active.id);
      const state=(await f.call(`/grace/projects/${project.id}`)).data;
      assert.equal(state.account.spent_microusd,0);assert.equal(state.account.reserved_microusd,0);
      assert.equal(state.account.remaining_microusd,2000000);
      const retried=await f.run(project);assert.equal(retried.status,200);assert.notEqual(retried.data.run.status,'running');
      assert.equal(f.calls.length,0);
      await assert.rejects(f.grace.store.reconcile(f.tenant.id,retried.data.run.id,0,'already-settled-zero-cost'),{code:'grace-reconciliation-invalid'});
      const deleted=await f.call(`/projects/${project.id}/delete`,{body:{confirm_title:project.title}});
      assert.equal(deleted.status,200,JSON.stringify(deleted.data));
    }finally{await f.close();}
  }
});

test('an invalid billed error amount remains fully reserved',async()=>{
  const f=await fixture({generate:async()=>{throw Object.assign(new Error('Authored impossible usage'),{requestSent:true,costUncertain:false,costMicrousd:-1});}});try{
    const {project}=await pending(f);await f.credit();await f.policy(project,{max_attempts:1});
    const r=await f.run(project);assert.equal(r.data.run.uncertain_microusd,100000);assert.equal(r.data.run.charged_microusd,0);
  }finally{await f.close();}
});

test('automatic review queues a changed snapshot behind a stale in-flight run', {timeout:20000},async()=>{
  const firstEntered=deferred(),release=deferred(),secondEntered=deferred();
  const f=await fixture({automatic:true,generate:async(args,index)=>{if(index===1){firstEntered.resolve();await release.promise;}else secondEntered.resolve();return response(args);}});
  try{
    const {project}=await pending(f);await f.credit();await f.policy(project);await firstEntered.promise;
    const modified=await f.call(`/projects/${project.id}/sources`,{body:{expected_version:project.version,name:'additional.txt',media_type:'text/plain',content_text:'Additional retained record.'},token:f.editor.token});assert.equal(modified.status,201);
    release.resolve();await secondEntered.promise;await f.grace.close();
    assert.equal(f.calls.length,2);
    assert.equal((await f.call(`/projects/${project.id}`)).data.project.changes[0].status,'approved');
    const state=(await f.call(`/grace/projects/${project.id}`)).data;
    assert.deepEqual(state.runs.map(row=>row.status).sort(),['complete','escalated']);assert.equal(state.account.spent_microusd,200);
  }finally{release.resolve();await f.close();}
});

test('automatic review drains later bounded batches without another human action', {timeout:20000},async()=>{
  const secondEntered=deferred();const f=await fixture({automatic:true,generate:async(args,index)=>{if(index===2)secondEntered.resolve();return response(args);}});
  try{
    let {project,change}=await pending(f);
    const second=await f.call(`/projects/${project.id}/changes`,{body:{expected_version:project.version,...change,title:'Second bounded proposal'},token:f.editor.token});assert.equal(second.status,201);project=second.data.project;
    await f.credit();await f.policy(project,{max_changes:1});await secondEntered.promise;await f.grace.close();
    assert.equal(f.calls.length,2);assert.deepEqual((await f.call(`/projects/${project.id}`)).data.project.changes.map(item=>item.status),['approved','approved']);
  }finally{await f.close();}
});

test('Grace binds the actual tenant campaign to a paid proposal without sending the map or calling a model twice',async()=>{
  const f=await fixture();try{
    const campaign=sampleSiteCampaign();
    const {project}=await pending(f,{campaign});
    await f.policy(project);
    assert.equal((await f.run(project)).status,402);
    assert.equal(f.calls.length,0);
    await f.credit();
    const key=randomUUID();
    const first=await f.run(project,{key});
    assert.equal(first.status,200,JSON.stringify(first.data).slice(0,300));
    assert.equal(first.data.run.status,'complete');
    const payload=JSON.parse(f.calls[0].input);
    assert.equal(payload.dispatch_simulations[0].scenarios,4096);
    assert.equal(payload.dispatch_simulations[0].simulation_only,true);
    assert.equal(payload.dispatch_simulations[0].physical_verified,false);
    assert.deepEqual(first.data.run.receipt.dispatch_simulations,payload.dispatch_simulations);
    assert.ok(!f.calls[0].input.includes('East pump hall'));
    assert.equal((await f.run(project,{key})).data.replayed,true);
    assert.equal(f.calls.length,1);
  }finally{await f.close();}
});

test('mismatched robot, unsupported target and uploaded campaign without execution escalate before inference',async()=>{
  const f=await fixture();try{
    await f.credit();
    const sample=sampleSiteCampaign();
    for(const [options,code] of [
      [{compute:false},'retained-campaign-required'],
      [{wrongRobot:true},'campaign-robot-mismatch'],
      [{campaign:createSiteCampaign(sample.input.site,{targetMinutes:1})},'campaign-unresolved']
    ]){
      const {project}=await pending(f,{campaign:sample,...options});
      await f.policy(project);
      const result=await f.run(project);
      assert.equal(result.data.run.status,'escalated');
      assert.ok(result.data.run.receipt.blockers.some(b=>b.code===code));
    }
    assert.equal(f.calls.length,0);
  }finally{await f.close();}
});

test('delegated Grace automatically checks the hosted campaign for the proposed revision',{timeout:20000},async()=>{
  const entered=deferred();const f=await fixture({automatic:true,generate:async args=>{entered.resolve();return response(args);}});try{
    const {project,change}=await pending(f,{createChange:false,campaign:sampleSiteCampaign()});await f.credit();await f.policy(project);
    const created=await f.call(`/projects/${project.id}/changes`,{body:{expected_version:project.version,...change},token:f.editor.token});assert.equal(created.status,201);
    await entered.promise;await f.grace.close();
    const state=(await f.call(`/grace/projects/${project.id}`)).data;
    assert.equal(state.runs[0].status,'complete');assert.equal(state.runs[0].receipt.human_required,false);assert.equal(f.calls.length,1);
    assert.equal(state.runs[0].receipt.dispatch_simulations[0].scenarios,4096);
    assert.equal((await f.call(`/projects/${project.id}`)).data.project.changes[0].status,'approved');
  }finally{await f.close();}
});

test('Grace rejects a successor that loses the rule, identity or action and retains its bill',async()=>{
  for (const fault of ['rule','provider','model','step','absent']) {
    const f=await fixture({generate:async(args,index)=>{
      if(index===1) return response(args,'defer');
      const result=response(args);
      if(fault==='rule') result.decision.continuity.rule='superseded';
      if(fault==='provider') result.provider='gemini';
      if(fault==='model') result.model=MODELS[2];
      if(fault==='step') result.decision.decisions[0].change_id='dispatch';
      if(fault==='absent') delete result.decision.continuity;
      return result;
    }});
    try {
      const {project}=await pending(f);await f.credit();await f.policy(project);
      const key=randomUUID(), {data:{run}}=await f.run(project,{key});
      assert.equal(run.status,'escalated',fault);
      assert.equal(run.charged_microusd,200);
      assert.equal(run.receipt.escalation_code,'grace-continuity-rejected');
      assert.equal(run.receipt.attempts.at(-1).continuity.ok,false);
      assert.equal((await f.run(project,{key})).data.run.receipt.handoff,run.receipt.handoff);
      assert.equal(f.calls.length,2);
      assert.equal((await f.call('/projects/'+project.id)).data.project.changes[0].status,'pending');
    } finally { await f.close(); }
  }
});

test('a replaced durable handoff cannot be applied even after a valid response',async()=>{
  const entered=deferred(),release=deferred();
  const f=await fixture({generate:async args=>{ entered.resolve();await release.promise;return response(args); }});
  try {
    const {project}=await pending(f);await f.credit();await f.policy(project);
    const pendingRun=f.run(project);await entered.promise;
    const state=(await f.call('/grace/projects/'+project.id)).data;
    const run=state.runs[0];
    assert.equal(decodeHandoff(run.receipt.handoff).revision,project.version);
    await f.pool.query("UPDATE brainsnn_grace_runs SET payload=payload - 'handoff' WHERE id=$1",[run.id]);
    release.resolve();
    const result=(await pendingRun).data.run;
    assert.equal(result.receipt.escalation_code,'grace-handoff-changed');
    assert.equal(result.charged_microusd,100);
    assert.equal((await f.call('/projects/'+project.id)).data.project.changes[0].status,'pending');
  } finally {release.resolve();await f.close();}
});
