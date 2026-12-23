import test from 'node:test';
import assert from 'node:assert/strict';
import {createProjectsClient} from '../../brainsnn-r3f-app/public/world/projects-client.mjs';
import {graceControls,graceDefaultModels,gracePolicyBody,renderGraceProject} from '../../brainsnn-r3f-app/public/world/grace-project-ui.mjs';

const token='bsk_grace_test_only_not_a_real_credential_123456';
const now=Date.parse('2030-01-01T12:00:00Z');
const models=[
  {id:'gemini-test',model:'gemini-test',provider:'gemini',label:'Gemini catalog model',configured:true,availability:'unverified'},
  {id:'fable-test',model:'fable-test',provider:'anthropic',label:'Fable catalog model',configured:false,availability:'unverified',retentionDisclosure:'Explicit retention consent required.'},
  {id:'openai-test',model:'openai-test',provider:'openai',label:'OpenAI catalog model',configured:true,availability:'unverified'},
];
const me={actor:{id:'a1',role:'admin'},scopes:['project:read','project:write','keys:manage']};
const policy={version:2,enabled:true,model_ids:['gemini-test','openai-test'],max_attempts:2,max_changes:4,max_run_microusd:1000000,expires_at:'2030-02-01T12:00:00Z',accept_anthropic_retention:false};
const view={account:{paid:true,remaining_microusd:4000000,spent_microusd:1000000,reserved_microusd:0,paid_until:'2030-02-01T12:00:00Z',models:['gemini-test','openai-test']},policy,models,runs:[]};
function form(overrides={}) {
  const data=new FormData();
  for(const [key,value] of Object.entries({enabled:'on',model_ids:['gemini-test','openai-test'],max_attempts:'2',max_changes:'4',max_run_usd:'1.25',expires_at:'2030-01-31T12:00:00Z',...overrides})) {
    for(const item of Array.isArray(value)?value:[value])data.append(key,item);
  }
  return data;
}

test('Grace SDK uses tenant-authenticated routes, separate policy version and a 110-second run deadline',async t=>{
  const calls=[],delays=[],original=globalThis.setTimeout;
  t.mock.method(globalThis,'setTimeout',(callback,delay,...rest)=>{delays.push(delay);return original(callback,delay,...rest);});
  const client=createProjectsClient({apiKey:token,fetchImpl:async(url,options)=>{calls.push({url,options});return Response.json(url.endsWith('/runs')?{run:{id:'r1',receipt:{human_required:false}}}:view);}});
  await client.getGrace('project_1');
  const body=gracePolicyBody(form(),view,{now});
  await client.setGracePolicy('project_1',body);
  const result=await client.runGrace('project_1',{expected_version:7,goal:'Review pending changes.'});
  assert.equal(result.run.receipt.human_required,false);
  assert.deepEqual(calls.map(call=>call.url),['/api/world/v1/grace/projects/project_1','/api/world/v1/grace/projects/project_1/policy','/api/world/v1/grace/projects/project_1/runs']);
  assert.deepEqual(delays,[30000,30000,110000]);
  for(const {url,options} of calls){
    assert.equal(options.headers.Authorization,`Bearer ${token}`);
    assert.equal(options.credentials,'omit');assert.equal(options.redirect,'error');assert.equal(options.cache,'no-store');
    assert.ok(!url.includes(token));assert.ok(!(options.body || '').includes(token));
  }
  assert.equal(calls[0].options.headers['Idempotency-Key'],undefined);
  assert.equal(JSON.parse(calls[1].options.body).expected_policy_version,2);
  assert.equal(JSON.parse(calls[2].options.body).expected_version,7);
  assert.match(calls[2].options.headers['Idempotency-Key'],/^[A-Za-z0-9:_-]{16,128}$/);
});

test('ambiguous Grace requests retry only explicitly with the original body and idempotency key',async()=>{
  for(const action of ['runGrace','setGracePolicy']){
    const calls=[],body=action==='runGrace'?{expected_version:9,goal:'Original goal'}:gracePolicyBody(form(),view,{now});
    const client=createProjectsClient({apiKey:token,fetchImpl:async(url,options)=>{
      calls.push({url,options});if(calls.length===1)throw Error(`transport ${token}`);return Response.json({run:{id:'same-run'},policy});
    }});
    const prepared=client.prepareMutation(action,['p1',body]);
    await assert.rejects(prepared.run(),error=>error.code==='network_error'&&error.idempotencyKey===prepared.idempotencyKey&&!error.message.includes(token));
    assert.equal(calls.length,1);
    body.goal='Different intent';body.model_ids=['fable-test'];
    await prepared.run();
    assert.equal(calls.length,2);assert.equal(calls[0].options.body,calls[1].options.body);
    assert.equal(calls[0].options.headers['Idempotency-Key'],calls[1].options.headers['Idempotency-Key']);
    assert.notEqual(calls[0].options.headers['X-Request-Id'],calls[1].options.headers['X-Request-Id']);
  }
});

test('Grace cancellation and explicit timeout stop observation without automatic paid retries',async()=>{
  let calls=0,lastSignal;
  const client=createProjectsClient({apiKey:token,fetchImpl:async(_url,options)=>{calls++;lastSignal=options.signal;return new Promise(()=>{});}});
  const prepared=client.prepareMutation('runGrace',['p1',{expected_version:1,goal:'Review.'}]);
  await assert.rejects(prepared.run({timeoutMs:5}),error=>error.code==='timeout'&&error.idempotencyKey===prepared.idempotencyKey);
  assert.equal(calls,1);assert.equal(lastSignal.aborted,true);
  const controller=new AbortController(),pending=prepared.run({signal:controller.signal});controller.abort();
  await assert.rejects(pending,{code:'aborted'});assert.equal(calls,2);assert.equal(lastSignal.aborted,true);
  client.clearApiKey();await assert.rejects(client.getGrace('p1'),{code:'missing_api_key'});assert.equal(calls,2);
});

test('Grace IDs cannot select other routes and conflicts never silently refresh authority',async()=>{
  let calls=0;
  const client=createProjectsClient({apiKey:token,fetchImpl:async()=>{calls++;return Response.json({error:{code:'stale-version',message:'Reload the current record.'}},{status:409});}});
  for(const id of ['../keys','x/runs','x?paid=true','https://other.example']){
    assert.throws(()=>client.getGrace(id),{code:'invalid_identifier'});
    assert.throws(()=>client.runGrace(id,{expected_version:1,goal:'Review'}),{code:'invalid_identifier'});
  }
  assert.equal(calls,0);
  await assert.rejects(client.runGrace('p1',{expected_version:1,goal:'Review'}),{status:409,code:'stale-version'});assert.equal(calls,1);
});

test('delegation form is bounded, versioned and excludes all browser-provided funding flags',()=>{
  const data=form({paid:'true',credit_microusd:'999999999',account:'forged'}),body=gracePolicyBody(data,view,{now});
  assert.deepEqual(body,{expected_policy_version:2,enabled:true,model_ids:['gemini-test','openai-test'],max_attempts:2,max_changes:4,max_run_microusd:1250000,expires_at:'2030-01-31T12:00:00.000Z',accept_anthropic_retention:false});
  assert.equal(gracePolicyBody(form(),{models},{now}).expected_policy_version,0);
  for(const override of [{max_run_usd:'0'},{max_run_usd:'10.01'},{max_attempts:'4'},{max_changes:'9'},{expires_at:'2029-01-01T00:00:00Z'},{expires_at:'2030-05-01T00:00:00Z'},{model_ids:[]},{model_ids:['unlisted']}])assert.throws(()=>gracePolicyBody(form(override),view,{now}));
});

test('new delegation selects Gemini and OpenAI; Anthropic requires separate explicit consent',()=>{
  assert.deepEqual(graceDefaultModels(models),['gemini-test','openai-test']);
  assert.throws(()=>gracePolicyBody(form({model_ids:['fable-test']}),view,{now}),/retention/);
  assert.equal(gracePolicyBody(form({model_ids:['fable-test'],accept_anthropic_retention:'on'}),view,{now}).accept_anthropic_retention,true);
  const html=renderGraceProject({view:{...view,policy:null},me,status:'ready',now});
  assert.match(html,/value="gemini-test" checked/);assert.match(html,/value="openai-test" checked/);
  assert.doesNotMatch(html,/value="fable-test" checked/);assert.doesNotMatch(html,/name="accept_anthropic_retention" checked/);
});

test('run controls reflect paid entitlement, policy expiry and outstanding review while policy editing needs admin scope',()=>{
  assert.deepEqual(graceControls({view,me,now}),{active:true,running:false,manage:true,run:true});
  assert.equal(graceControls({view:{...view,account:{...view.account,paid:false}},me,now}).run,false);
  assert.equal(graceControls({view:{...view,policy:{...policy,expires_at:'2029-01-01T00:00:00Z'}},me,now}).run,false);
  assert.equal(graceControls({view:{...view,runs:[{status:'running'}]},me,now}).run,false);
  assert.equal(graceControls({view,me,retry:true,now}).run,false);
  assert.equal(graceControls({view,me,status:'error',now}).manage,false);
  const reviewer={...me,actor:{role:'reviewer'}};
  assert.equal(graceControls({view,me:reviewer,now}).manage,false);assert.equal(graceControls({view,me:reviewer,now}).run,true);
  assert.equal(graceControls({view,me:{...me,scopes:['project:read','project:write']},now}).manage,false);
});

test('provider details, exceptions and direct run.receipt render as escaped AI records',()=>{
  const malicious='<img src=x onerror="alert(1)">',receipt={summary:malicious,human_required:true,escalation_code:'evidence-needed',qualification:'No physical verification',blockers:[{code:malicious,change_id:'c1'}],attempts:[{provider:'gemini',model:malicious,state:'failed',continuity:{ok:false,reasons:[malicious]}}],decisions:[{change_id:'c1',decision:'defer',reason:malicious}]};
  const html=renderGraceProject({view:{...view,models:[{...models[0],label:malicious}],runs:[{id:'r1',status:'escalated',project_version:5,policy_version:2,receipt}]},me,status:'ready',now});
  assert.ok(!html.includes(malicious));assert.match(html,/&lt;img src=x onerror=&quot;alert\(1\)&quot;&gt;/);
  assert.match(html,/Handoff · /);assert.match(html,/handoff rejected/);assert.match(html,/Human exception queue/);assert.match(html,/Human exception/);assert.match(html,/AI review receipts/);assert.match(html,/availability unverified/);
  assert.match(html,/No physical verification/);assert.match(html,/1 provider attempt/);assert.match(html,/1 AI decision/);
  assert.doesNotMatch(html,/<input[^>]+name="(?:paid|credit_microusd|account)"/);
});
