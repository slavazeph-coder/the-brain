import { Worker } from 'node:worker_threads';
import { resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import { spatialEngineCapabilities, spatialEngineCanonical, SpatialEngineError } from '../../public/world/spatial-engine.mjs';
import { siteCampaignCapabilities } from '../../public/world/site-campaign.mjs';
import { operationsCrewCapabilities } from '../../public/world/operations-crew.mjs';
import { ProjectError, digest, newId, json } from './worldProjectStore.js';

export const ENGINE_HTTP_LIMITS = Object.freeze({ requestBytes: 1024 * 1024,
  responseBytes: 5 * 1024 * 1024, computeMs: 8000, bodyMs: 15000, concurrent: 4 });
const PREFIX = '/api/world/v1/engine';
const ID = /^[a-z][a-z0-9_-]{7,63}$/;
const KEY = /^[A-Za-z0-9:_-]{16,128}$/;
const plain = value => value && typeof value === 'object' && !Array.isArray(value) && Object.getPrototypeOf(value) === Object.prototype;
const fail = (status, code, message) => { throw new ProjectError(status, code, message); };

async function bodyJSON(req) {
  if (!/^application\/json(?:\s*;\s*charset=utf-8)?$/i.test(String(req.headers['content-type'] || '')) || req.headers['content-encoding'])
    fail(415, 'engine-json-required', 'Send uncompressed application/json.');
  const length = req.headers['content-length'];
  if (length !== undefined && (!/^\d+$/.test(length) || Number(length) > ENGINE_HTTP_LIMITS.requestBytes))
    fail(413, 'engine-body-limit', 'Engine requests must fit within 1 MiB.');
  const chunks = []; let count = 0, timer;
  const timeout = new Promise((_, reject) => { timer = setTimeout(() => {
    reject(new ProjectError(408, 'engine-body-timeout', 'The engine request body took too long.'));
    req.destroy();
  }, ENGINE_HTTP_LIMITS.bodyMs); timer.unref?.(); });
  try {
    return await Promise.race([timeout, (async () => {
      for await (const chunk of req) {
        count += chunk.length;
        if (count > ENGINE_HTTP_LIMITS.requestBytes) fail(413, 'engine-body-limit', 'Engine requests must fit within 1 MiB.');
        chunks.push(chunk);
      }
      let body;
      try { body = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks))); }
      catch { fail(400, 'invalid-json', 'Send a valid UTF-8 JSON object.'); }
      if (!plain(body)) fail(422, 'engine-invalid-request', 'Send an engine request object.');
      return body;
    })()]);
  } finally { clearTimeout(timer); }
}

/** CPU work runs outside the HTTP event loop, with a fixed deadline and memory bound. */
export function executeSpatialEngine(request, { signal = undefined, workerPath = resolve('scripts/spatial-engine-node-worker.mjs'),
  timeoutMs = ENGINE_HTTP_LIMITS.computeMs } = {}) {
  return new Promise((resolveResult, reject) => {
    if (signal?.aborted) return reject(new ProjectError(499, 'engine-cancelled', 'The engine request was cancelled.'));
    const worker = new Worker(workerPath, { workerData: request,
      resourceLimits: { maxOldGenerationSizeMb: 128, stackSizeMb: 4 } });
    let settled = false, timer;
    const finish = async (error, result) => {
      if (settled) return;
      settled = true; clearTimeout(timer); signal?.removeEventListener('abort', cancel);
      try { await worker.terminate(); } catch { /* Worker may already have exited. */ }
      if (error) reject(error); else resolveResult(result);
    };
    const cancel = () => finish(new ProjectError(499, 'engine-cancelled', 'The engine request was cancelled.'));
    signal?.addEventListener('abort', cancel, { once: true });
    timer = setTimeout(() => finish(new ProjectError(504, 'engine-compute-timeout', 'The bounded engine run exceeded its execution deadline.')), timeoutMs);
    timer.unref?.();
    worker.once('message', message => {
      if (message?.error) {
        const error = message.error;
        return finish(new ProjectError(Number.isInteger(error.status) && error.status >= 400 && error.status <= 599 ? error.status : 422,
          typeof error.code === 'string' ? error.code : 'engine-invalid-input', String(error.message).slice(0, 400)));
      }
      if (!message?.result) return finish(new ProjectError(503, 'engine-worker-failed', 'The engine worker returned no result.'));
      finish(null, message.result);
    });
    worker.once('error', () => finish(new ProjectError(503, 'engine-worker-failed', 'The engine worker could not complete the run.')));
    worker.once('exit', () => { if (!settled) finish(new ProjectError(503, 'engine-worker-failed', 'The engine worker exited before returning a result.')); });
    if (signal?.aborted) cancel();
  });
}

/** Reuses project ownership, retained sources, SQL idempotency and monthly usage. */
export function createWorldEngineService({ projects = null, env = process.env, now = Date.now,
  executor = executeSpatialEngine, workerPath = undefined, maxConcurrent = ENGINE_HTTP_LIMITS.concurrent } = {}) {
  if (!projects?.authenticate || !projects?.runIdempotent) throw new TypeError('The engine requires the durable project service.');
  let active = 0;
  const sourceRevision = /^[a-f0-9]{40}$/.test(env.RAILWAY_GIT_COMMIT_SHA || '') ? env.RAILWAY_GIT_COMMIT_SHA : null;
  async function handle(req, res) {
    const requestId = randomUUID();
    res.setHeader('X-Request-Id', requestId); res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    let admitted = false; const controller = new AbortController();
    const cancel = () => controller.abort();
    const send = (status, value) => {
      if (res.headersSent || res.destroyed) return;
      const encoded = JSON.stringify(value);
      if (Buffer.byteLength(encoded) > ENGINE_HTTP_LIMITS.responseBytes) fail(413, 'engine-result-limit', 'The engine result exceeds its response limit.');
      res.statusCode = status; res.setHeader('Content-Type', 'application/json; charset=utf-8'); res.end(encoded);
    };
    try {
      const url = new URL(req.url, 'http://engine.local');
      const path = url.pathname.startsWith(PREFIX) ? url.pathname.slice(PREFIX.length) || '/' : url.pathname;
      if (url.search) fail(400, 'unsupported-query', 'The engine does not accept query parameters.');
      if (req.method === 'GET' && path === '/capabilities') return send(200, {
        ...spatialEngineCapabilities(), operations_crew: operationsCrewCapabilities(), site_campaign: siteCampaignCapabilities(), source_revision: sourceRevision,
        hosted: { execution: 'bounded-synchronous', credentials: 'named-project-key', durable_receipts: true,
          project_storage_configured: env.WORLD_PROJECTS_ENABLED !== '0' && !!(env.WORLD_PROJECT_DATABASE_URL || env.DATABASE_URL),
          limits: ENGINE_HTTP_LIMITS, paid_model_calls: false, hardware_commands: false },
      });
      const match = /^\/runs\/(engrun_[a-f0-9]{24})$/.exec(path);
      if (!(req.method === 'POST' && path === '/runs') && !(req.method === 'GET' && match))
        fail(404, 'engine-not-found', 'Use a documented engine capabilities or run endpoint.');
      if (active >= maxConcurrent) fail(429, 'engine-busy', 'The engine is processing other requests. Retry shortly.');
      active++; admitted = true;
      req.once('aborted', cancel); res.once('close', cancel);
      if (req.aborted || res.destroyed) controller.abort();
      let principal = await projects.authenticate(req, { scopes: ['project:read', req.method === 'POST' ? 'processing:write' : 'processing:read'] });
      if (match) {
        const found = await projects.store.pool.query(`SELECT response FROM brainsnn_world_idempotency
          WHERE tenant_id=$1 AND response->'run'->>'id'=$2 AND response->>'kind'='spatial-engine-run' LIMIT 1`,
        [principal.tenant_id, match[1]]);
        if (!found.rows.length) fail(404, 'engine-run-not-found', 'This engine run was not found.');
        const receipt = json(found.rows[0].response);
        // Deleting the project also removes access to its historical outputs.
        await projects.store.project(projects.store.pool, principal, receipt.run.project_id);
        return send(200, receipt);
      }
      const key = req.headers['idempotency-key'];
      if (typeof key !== 'string' || !KEY.test(key)) fail(400, 'idempotency-key-required', 'Use a stable Idempotency-Key of 16–128 safe characters.');
      const body = await bodyJSON(req);
      // Fingerprinting in the shared SQL ledger is recursive. Reject pathological
      // JSON here, before it reaches that serializer or any database transaction.
      try { spatialEngineCanonical(body); }
      catch (error) {
        if (error instanceof SpatialEngineError) fail(error.status, error.code, error.message);
        throw error;
      }
      if (Object.keys(body).length !== 4 || !['project_id', 'expected_version', 'source_ids', 'request'].every(field => Object.hasOwn(body, field)) ||
        typeof body.project_id !== 'string' || !ID.test(body.project_id) || !Number.isSafeInteger(body.expected_version) || body.expected_version < 1 ||
        !Array.isArray(body.source_ids) || !body.source_ids.length || body.source_ids.length > 12 ||
        new Set(body.source_ids).size !== body.source_ids.length || body.source_ids.some(id => typeof id !== 'string' || !ID.test(id)) || !plain(body.request))
        fail(422, 'engine-invalid-request', 'Provide a project, current version, retained source IDs and one engine request.');
      principal = await projects.authenticate(req, { scopes: ['project:read', 'processing:write'], meter: false });
      if (controller.signal.aborted) fail(499, 'engine-cancelled', 'The engine request was cancelled.');
      const outcome = await projects.runIdempotent(principal, key, PREFIX + '/runs', body, async client => {
        const project = await projects.store.project(client, principal, body.project_id, true);
        if (project.version !== body.expected_version) fail(409, 'stale-version', 'Reload the project before running the engine.');
        const sources = [];
        for (const id of body.source_ids) {
          const row = (await client.query('SELECT id,sha256,bytes,storage_kind,data_base64 FROM brainsnn_world_sources WHERE tenant_id=$1 AND project_id=$2 AND id=$3',
            [principal.tenant_id, body.project_id, id])).rows[0];
          if (!row) fail(404, 'source-not-found', 'An engine source was not found in this project.');
          if (row.storage_kind === 'inline') {
            const bytes = Buffer.from(row.data_base64 || '', 'base64');
            if (bytes.length !== Number(row.bytes) || bytes.toString('base64') !== row.data_base64 || digest(bytes) !== row.sha256)
              fail(503, 'source-integrity-failed', 'A retained input failed its byte integrity check.');
          }
          sources.push({ id: row.id, sha256: row.sha256, bytes: Number(row.bytes), storage: row.storage_kind });
        }
        if (!sources.some(source => source.sha256 === body.request.acquisition?.source?.sha256))
          fail(422, 'engine-source-mismatch', 'The engine acquisition hash must match a retained source in this project.');
        if (controller.signal.aborted) fail(499, 'engine-cancelled', 'The engine request was cancelled.');
        const result = await executor(body.request, { signal: controller.signal, workerPath });
        if (controller.signal.aborted) fail(499, 'engine-cancelled', 'The engine request was cancelled.');
        const activeKey = await client.query('SELECT id FROM brainsnn_world_keys WHERE tenant_id=$1 AND id=$2 AND revoked_at IS NULL AND expires_at>$3',
          [principal.tenant_id, principal.key_id, projects.store.time()]);
        if (!activeKey.rows.length) fail(401, 'invalid-api-key', 'The project credential expired or was revoked during execution.');
        const run = { id: newId('engrun'), project_id: project.id, project_version: project.version,
          source_ids: body.source_ids, sources, created_at: new Date(now()).toISOString(), source_revision: sourceRevision,
          source_binding: 'retained-source-hashes; derivation and physical accuracy are not independently verified', result };
        const response = { kind: 'spatial-engine-run', run };
        if (Buffer.byteLength(JSON.stringify(response)) > ENGINE_HTTP_LIMITS.responseBytes) fail(413, 'engine-result-limit', 'The engine result exceeds its response limit.');
        // The usage row and idempotent result commit together; a replay adds no compute usage.
        await projects.store.addUsage(client, principal.tenant_id, 'processing_jobs_started', 1);
        await projects.store.securityEvent(client, principal.tenant_id, principal.actor_id, 'engine.completed', {
          run_id: run.id, project_id: project.id, project_version: project.version,
          source_ids: body.source_ids, engine: result.engine, status: result.status,
          request_sha256: result.requestSha256, physical_validated: false,
        });
        return { status: 201, body: response };
      });
      if (outcome.replay) res.setHeader('Idempotency-Replayed', 'true');
      return send(outcome.status, { ...outcome.body, replayed: !!outcome.replay });
    } catch (error) {
      const known = error instanceof ProjectError;
      if (error?.code === 'engine-busy') res.setHeader('Retry-After', '2');
      return send(known ? error.status : 503, { error: { code: known ? error.code : 'engine-unavailable',
        message: known ? error.message : 'The engine is unavailable. Retry the exact request with the same Idempotency-Key.', request_id: requestId } });
    } finally {
      req.removeListener('aborted', cancel); res.removeListener('close', cancel);
      if (admitted) active--;
    }
  }
  return { handle };
}
