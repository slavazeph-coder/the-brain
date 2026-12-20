import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { randomUUID } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { Readable } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { createWorldProjectService } from '../../brainsnn-r3f-app/src/server/worldProjectService.js';
import { ProjectError } from '../../brainsnn-r3f-app/src/server/worldProjectStore.js';
import { createWorldEngineService, executeSpatialEngine } from '../../brainsnn-r3f-app/src/server/worldEngineService.js';
import { sampleSpatialEngineRequest, spatialEngineCanonical } from '../../brainsnn-r3f-app/public/world/spatial-engine.mjs';
import { sampleOperationsCrewRequest, verifyOperationsCrewReceipt } from '../../brainsnn-r3f-app/public/world/operations-crew.mjs';
import { prepareSiteCampaignProject, sampleSiteCampaign, siteCampaignCapabilities, verifySiteCampaign } from '../../brainsnn-r3f-app/public/world/site-campaign.mjs';
import { createProjectsClient } from '../../brainsnn-r3f-app/public/world/projects-client.mjs';
import { createProjectTestPool } from './helpers/project-test-pool.mjs';

const workerPath = fileURLToPath(new URL('../../brainsnn-r3f-app/scripts/spatial-engine-node-worker.mjs', import.meta.url));
async function fixture(options = {}) {
  const pool = await createProjectTestPool();
  const projects = createWorldProjectService({ pool, env: {} });
  const tenant = await projects.provisionTenant({ name: 'Engine test ' + randomUUID() });
  const admin = await projects.provisionKey({ tenant_id: tenant.id, actor_name: 'Engine owner', role: 'admin' });
  const reader = await projects.provisionKey({ tenant_id: tenant.id, actor_name: 'Reader', role: 'reader' });
  let calls = 0;
  const engine = createWorldEngineService({ projects, workerPath,
    executor: async (...args) => { calls++; return options.executor ? options.executor(...args) : executeSpatialEngine(...args); },
    env: { RAILWAY_GIT_COMMIT_SHA: 'a'.repeat(40) } });
  const server = createServer((req, res) => req.url.startsWith('/api/world/v1/engine') ? engine.handle(req, res) : projects.handle(req, res));
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}/api/world/v1`;
  const call = async (path, { body, token = admin.token, key = randomUUID(), method = body === undefined ? 'GET' : 'POST', headers = {} } = {}) => {
    const res = await fetch(base + path, { method, headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(body === undefined ? {} : { 'Content-Type': 'application/json', 'Idempotency-Key': key }), ...headers },
    body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: res.status, data: await res.json(), headers: res.headers };
  };
  const input = async (request = sampleSpatialEngineRequest()) => {
    let result = await call('/projects', { body: { title: 'Engine source project', description: 'Authored geometry fixture.' } });
    const project = result.data.project;
    result = await call(`/projects/${project.id}/sources`, { body: { expected_version: project.version,
      name: 'engine-input.json', media_type: 'application/json', content_text: spatialEngineCanonical(request.input) } });
    assert.equal(result.status, 201, JSON.stringify(result.data));
    return { project: result.data.project, source: result.data.resource,
      body: { project_id: project.id, expected_version: result.data.project.version, source_ids: [result.data.resource.id], request } };
  };
  return { pool, projects, tenant, admin, reader, base, call, input, calls: () => calls,
    close: async () => { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); await pool.end(); } };
}

test('public engine discovery never authenticates or initializes project storage', async () => {
  const service = createWorldEngineService({ projects: { authenticate: () => { throw Error('must not authenticate'); }, runIdempotent() {} }, env: {} });
  let body, status;
  const res = { setHeader() {}, removeListener() {}, end: text => { body = JSON.parse(text); status = res.statusCode; } };
  await service.handle({ url: '/capabilities', method: 'GET', removeListener() {} }, res);
  assert.equal(status, 200); assert.equal(body.hosted.project_storage_configured, false);
  assert.deepEqual(body.site_campaign, siteCampaignCapabilities());
  assert.equal(body.hosted.paid_model_calls, false); assert.equal(body.hosted.hardware_commands, false);
  await service.handle({ url: '/capabilities?paid=true', method: 'GET', removeListener() {} }, res);
  assert.equal(status, 400); assert.equal(body.error.code, 'unsupported-query');
});

test('a real Node worker executes, persists and retrieves a source-bound engine result', async () => {
  const f = await fixture(); try {
    const { project, body } = await f.input();
    const result = await f.call('/engine/runs', { body });
    assert.equal(result.status, 201, JSON.stringify(result.data));
    const run = result.data.run;
    assert.match(run.id, /^engrun_[a-f0-9]{24}$/); assert.equal(run.project_id, project.id);
    assert.equal(run.project_version, project.version); assert.equal(run.source_revision, 'a'.repeat(40));
    assert.equal(run.result.schema, 'brainsnn.spatial-engine.receipt.v1'); assert.equal(run.result.status, 'ready');
    assert.ok(run.result.artifacts.some(item => item.name.endsWith('.usda')));
    assert.deepEqual((await f.call('/engine/runs/' + run.id, { token: f.reader.token })).data.run, run);
    assert.equal((await f.call('/usage')).data.billing.processing_jobs_started, 1);
    assert.equal((await f.call('/projects/' + project.id)).data.project.version, project.version, 'computing does not assert a new project baseline');
  } finally { await f.close(); }
});

test('the hosted engine runs the real operations crew and replays one source-bound decision', async () => {
  const f = await fixture(); try {
    const request = sampleOperationsCrewRequest(), { body } = await f.input(request);
    const key = 'operations-crew-hosted-once';
    const first = await f.call('/engine/runs', { body, key });
    assert.equal(first.status, 201, JSON.stringify(first.data));
    const result = first.data.run.result;
    assert.equal(result.schema, 'brainsnn.operations-crew.receipt.v1');
    assert.equal(result.execution, 'deterministic-tools');
    assert.equal(result.tasks.length, 30);
    assert.equal(verifyOperationsCrewReceipt(result, { request }).valid, true);
    const replay = await f.call('/engine/runs', { body, key });
    assert.equal(replay.data.replayed, true);
    assert.deepEqual(replay.data.run, first.data.run);
    assert.deepEqual((await f.call('/engine/runs/' + first.data.run.id)).data.run, first.data.run);
    assert.equal(f.calls(), 1);
    assert.equal((await f.call('/usage')).data.billing.processing_jobs_started, 1);
  } finally { await f.close(); }
});

test('retained dispatch inputs run once across concurrent retries and replay through a read-only project key', async () => {
  const f = await fixture(); try {
    const request = sampleSiteCampaign(), { body, source, project } = await f.input(request);
    const key = randomUUID();
    const attempts = await Promise.all([f.call('/engine/runs', { body, key }), f.call('/engine/runs', { body, key })]);
    const [first, replay] = attempts.sort((a,b) => Number(a.data.replayed) - Number(b.data.replayed));
    assert.equal(first.status, 201, JSON.stringify(first.data));
    assert.equal(replay.status, 201);
    assert.equal(first.data.replayed, false);
    assert.equal(replay.data.replayed, true);
    assert.equal(replay.headers.get('idempotency-replayed'), 'true');
    const { run } = first.data;
    assert.deepEqual(replay.data.run, run);
    assert.equal(run.sources[0].id, source.id);
    assert.equal(run.sources[0].sha256, run.result.inputSha256);
    assert.equal(run.project_version, project.version);
    assert.equal(run.result.schema, 'brainsnn.site-campaign.receipt.v1');
    assert.equal(run.result.policyCount, 32);
    assert.equal(run.result.trialCount, 4096);
    assert.equal(run.result.status, 'ready');
    assert.equal(run.result.paidModelCalls, 0);
    assert.equal(run.result.hardwareCommands, false);
    const retained = await f.call('/engine/runs/' + run.id, { token: f.reader.token });
    assert.equal(retained.status, 200);
    assert.deepEqual(retained.data.run, run);
    assert.equal(verifySiteCampaign(retained.data.run.result, { request }).recomputed, true);
    const changed = structuredClone(body);
    changed.request.input.settings.trips++;
    assert.equal((await f.call('/engine/runs', { body: changed, key })).data.error.code, 'idempotency-conflict');
    assert.equal(f.calls(), 1);
    assert.equal((await f.call('/usage')).data.billing.processing_jobs_started, 1);
  } finally { await f.close(); }
});

test('campaign source mismatch and worker rejection leave the retry key and compute allowance available', async () => {
  const f = await fixture(); try {
    const { body } = await f.input(sampleSiteCampaign());
    const key = randomUUID();
    assert.equal((await f.call('/engine/runs', { token: f.reader.token, body, key })).status, 403);
    const changed = structuredClone(body);
    changed.request.acquisition.source.sha256 = '0'.repeat(64);
    const stale = await f.call('/engine/runs', { body: changed, key });
    assert.equal(stale.status, 422);
    assert.equal(stale.data.error.code, 'engine-source-mismatch');
    assert.equal(f.calls(), 0, 'the project source must match before starting any worker');
    // With the original retained digest but changed settings, the worker
    // must independently reject the body before a receipt or charge commits.
    const altered = structuredClone(body);
    altered.request.input.settings.seed++;
    const invalid = await f.call('/engine/runs', { body: altered, key });
    assert.equal(invalid.status, 422);
    assert.equal(invalid.data.error.code, 'engine-invalid-input');
    assert.equal(f.calls(), 1);
    assert.equal((await f.call('/usage')).data.billing.processing_jobs_started, 0);
    const valid = await f.call('/engine/runs', { body, key });
    assert.equal(valid.status, 201, JSON.stringify(valid.data));
    assert.equal(valid.data.replayed, false);
    assert.equal(f.calls(), 2);
    assert.equal((await f.call('/usage')).data.billing.processing_jobs_started, 1);
  } finally { await f.close(); }
});

test('idempotent SDK retries execute and meter once; changed intent conflicts', async () => {
  const f = await fixture(); try {
    const { body } = await f.input();
    const client = createProjectsClient({ baseUrl: f.base, apiKey: f.admin.token, maxResponseBytes: 5 * 1024 * 1024 });
    const intent = client.prepareMutation('runEngine', [body]);
    const [first, second] = await Promise.all([intent.run(), intent.run()]);
    assert.equal(first.run.id, second.run.id); assert.equal(f.calls(), 1);
    assert.equal(second.replayed, true); assert.deepEqual((await client.getEngineRun(first.run.id)).run, first.run);
    const changed = await f.call('/engine/runs', { body: { ...body, expected_version: body.expected_version + 1 }, key: intent.idempotencyKey });
    assert.equal(changed.status, 409); assert.equal(changed.data.error.code, 'idempotency-conflict');
    assert.equal((await f.call('/usage')).data.billing.processing_jobs_started, 1);
  } finally { await f.close(); }
});

test('scope, source ownership, hash and project-version checks precede compute', async () => {
  const f = await fixture(); try {
    const { body } = await f.input();
    assert.equal((await f.call('/engine/runs', { body, token: f.reader.token })).status, 403);
    assert.equal((await f.call('/engine/runs', { body: { ...body, expected_version: 1 } })).status, 409);
    assert.equal((await f.call('/engine/runs', { body: { ...body, source_ids: ['src_1234567890'] } })).status, 404);
    const changed = structuredClone(body); changed.request.acquisition.source.sha256 = '0'.repeat(64);
    assert.equal((await f.call('/engine/runs', { body: changed })).data.error.code, 'engine-source-mismatch');
    assert.equal((await f.call('/engine/runs', { body: { ...body, paid: true } })).status, 422);
    assert.equal(f.calls(), 0);
  } finally { await f.close(); }
});

test('bounded JSON and literal project IDs are checked before ledger fingerprinting', async () => {
  const f = await fixture(); try {
    const { body } = await f.input();
    const key = randomUUID();
    const deep = '{"nested":'.repeat(6000) + '0' + '}'.repeat(6000);
    const nonfinite = JSON.stringify({ ...body, request: { ...body.request,
      robot: { ...body.request.robot, width: null } } }).replace('"width":null', '"width":1e999');
    const cases = [
      { name: 'deep JSON', raw: JSON.stringify({ ...body, request: null }).replace('"request":null', '"request":' + deep), status: 413, code: 'budget_exceeded' },
      { name: 'nonfinite JSON number', raw: nonfinite, status: 400, code: 'invalid_request' },
      { name: 'array project ID', raw: JSON.stringify({ ...body, project_id: [body.project_id] }), status: 422, code: 'engine-invalid-request' },
      { name: 'object project ID', raw: JSON.stringify({ ...body, project_id: { id: body.project_id } }), status: 422, code: 'engine-invalid-request' },
    ];
    for (const item of cases) {
      const response = await fetch(f.base + '/engine/runs', { method: 'POST', headers: {
        Authorization: `Bearer ${f.admin.token}`, 'Content-Type': 'application/json', 'Idempotency-Key': key,
      }, body: item.raw });
      const data = await response.json();
      assert.equal(response.status, item.status, `${item.name}: ${JSON.stringify(data)}`);
      assert.equal(data.error.code, item.code, item.name);
    }
    assert.equal(f.calls(), 0);
    const ledger = await f.pool.query('SELECT count(*) AS n FROM brainsnn_world_idempotency WHERE tenant_id=$1 AND request_key=$2', [f.tenant.id, key]);
    assert.equal(Number(ledger.rows[0].n), 0);
    assert.equal((await f.call('/usage')).data.billing.processing_jobs_started, 0);
  } finally { await f.close(); }
});

test('disconnect during credential recheck starts neither execution nor a ledger transaction', { timeout: 2000 }, async () => {
  let releaseAuthentication, reachedAuthentication;
  const gate = new Promise(resolve => { releaseAuthentication = resolve; });
  const reached = new Promise(resolve => { reachedAuthentication = resolve; });
  let authentications = 0, ledgerCalls = 0, executions = 0, responseWrites = 0;
  const principal = { tenant_id: 'tenant_12345678', key_id: 'key_12345678' };
  const service = createWorldEngineService({ env: {}, projects: {
    async authenticate() {
      if (++authentications === 2) { reachedAuthentication(); await gate; }
      return principal;
    },
    runIdempotent() { ledgerCalls++; throw Error('Disconnected requests must not enter the ledger.'); },
  }, executor: async () => { executions++; throw Error('Disconnected requests must not execute.'); } });
  const req = Readable.from([Buffer.from(JSON.stringify({ project_id: 'proj_12345678', expected_version: 1,
    source_ids: ['src_12345678'], request: sampleSpatialEngineRequest() }))]);
  Object.assign(req, { method: 'POST', url: '/runs', aborted: false,
    headers: { 'content-type': 'application/json', 'idempotency-key': randomUUID() } });
  const res = Object.assign(new EventEmitter(), { destroyed: false, setHeader() {}, end() { responseWrites++; } });
  const handled = service.handle(req, res);
  await reached;
  res.destroyed = true;
  res.emit('close');
  releaseAuthentication();
  await handled;
  assert.equal(authentications, 2);
  assert.equal(ledgerCalls, 0);
  assert.equal(executions, 0);
  assert.equal(responseWrites, 0);
  assert.equal(res.listenerCount('close'), 0);
  assert.equal(req.listenerCount('aborted'), 0);
});

test('another tenant cannot read or execute a project run', async () => {
  const f = await fixture(); try {
    const { body } = await f.input();
    const own = await f.call('/engine/runs', { body }); assert.equal(own.status, 201);
    const tenant = await f.projects.provisionTenant({ name: 'Other engine tenant' });
    const other = await f.projects.provisionKey({ tenant_id: tenant.id, actor_name: 'Other owner', role: 'admin' });
    assert.equal((await f.call('/engine/runs/' + own.data.run.id, { token: other.token })).status, 404);
    assert.equal((await f.call('/engine/runs', { body, token: other.token })).status, 404);
    assert.equal(f.calls(), 1);
  } finally { await f.close(); }
});

test('project deletion erases derived engine data and prevents saved-key replay', async () => {
  const f = await fixture(); try {
    const { project, body } = await f.input(), key = randomUUID();
    const result = await f.call('/engine/runs', { body, key }); assert.equal(result.status, 201);
    assert.equal((await f.call(`/projects/${project.id}/delete`, { body: { confirm_title: project.title } })).status, 200);
    assert.equal((await f.call('/engine/runs/' + result.data.run.id)).status, 404);
    assert.equal((await f.call('/engine/runs', { body, key })).status, 404);
    const count = await f.pool.query("SELECT count(*) AS n FROM brainsnn_world_idempotency WHERE tenant_id=$1 AND response->>'kind'='spatial-engine-run'", [f.tenant.id]);
    assert.equal(Number(count.rows[0].n), 0);
  } finally { await f.close(); }
});

test('invalid stored bytes fail before compute and failed workers leave no charged job', async () => {
  const f = await fixture({ executor: async () => { throw new ProjectError(504, 'engine-compute-timeout', 'Authored timeout.'); } }); try {
    const { body, source } = await f.input();
    assert.equal((await f.call('/engine/runs', { body })).status, 504);
    assert.equal((await f.call('/usage')).data.billing.processing_jobs_started, 0);
    await f.pool.query("UPDATE brainsnn_world_sources SET data_base64='dGFtcGVyZWQ=' WHERE tenant_id=$1 AND id=$2", [f.tenant.id, source.id]);
    assert.equal((await f.call('/engine/runs', { body })).data.error.code, 'source-integrity-failed');
    assert.equal(f.calls(), 1);
  } finally { await f.close(); }
});

test('actual worker deadlines and cancellation terminate bounded compute', async () => {
  await assert.rejects(executeSpatialEngine(sampleSpatialEngineRequest(), { workerPath, timeoutMs: 1 }), { code: 'engine-compute-timeout' });
  const controller = new AbortController(); controller.abort();
  await assert.rejects(executeSpatialEngine(sampleSpatialEngineRequest(), { workerPath, signal: controller.signal }), { code: 'engine-cancelled' });
});

test('the campaign client recovers lost source and job responses using one pair of request keys', async () => {
  const f=await fixture();
  try {
    const client=createProjectsClient({baseUrl:f.base,apiKey:f.admin.token});
    const project=(await f.call('/projects',{body:{title:'Plant test',description:'Local authored fixture'}})).data.project;
    const lost=new Set(['addSource','runEngine']);
    const flaky={getProject:client.getProject,prepareMutation(method,args){
      const mutation=client.prepareMutation(method,args);
      return {async run(options){
        const saved=await mutation.run(options);
        if(lost.delete(method))throw Error('Lost '+method);
        return saved;
      }};
    }};
    const request=sampleSiteCampaign(),intent=prepareSiteCampaignProject(flaky,project.id,request);
    await assert.rejects(intent.run(),/Lost addSource/);
    await assert.rejects(intent.run(),/Lost runEngine/);
    const [a,b]=await Promise.all([intent.run(),intent.run()]);
    assert.equal(a.run.id,b.run.id);
    assert.match(a.source.name,/^dispatch-.*\.site-campaign\.json$/);
    assert.equal(a.run.result.trialCount,4096);
    assert.equal((await client.getProject(project.id)).project.sources.length,1);
    assert.equal((await f.call('/usage')).data.billing.processing_jobs_started,1);
    const again=await prepareSiteCampaignProject(client,project.id,request).run();
    assert.equal(again.source.id,a.source.id);
    assert.equal((await client.getProject(project.id)).project.sources.length,1);
  } finally {await f.close();}
});
