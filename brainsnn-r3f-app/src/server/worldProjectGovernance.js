/**
 * Workspace governance for the World Projects API: the audit log and project deletion (docs/enterprise-readiness.md).
 *
 * Audit log: every credential change (security events) and every project change (project events) in one newest-first
 * list. The API takes no query parameters, so older pages are paths: GET /audit, then GET /audit/pages/{next}.
 * Readable with audit:read, or keys:manage (admins who already manage credentials).
 *
 * Deletion: POST /projects/{id}/delete with the project's exact title. Needs project:delete, which only keys issued
 * after this change carry: existing admin keys never gain a destructive permission silently. The database rows go in
 * one transaction; the project's large-source objects are deleted after it commits, and the outcome of that is its
 * own audit entry. The deletion record itself stays in the audit log. Processing jobs live on the worker, not here.
 */
import { ProjectError, bad, iso, json } from './worldProjectStore.js';

export const AUDIT_PAGE = 100;
const CURSOR = /^[A-Za-z0-9_-]{8,200}$/;
const ACTIVE_UPLOADS = ['uploading', 'ready', 'verifying'];
// Project events carry the actor's name and role in the payload. Credential events carry only the actor's ID; their
// `role` is the role of the key issued, so it stays in the detail and the actor comes from the actors table.
const PROJECT_ENVELOPE = new Set(['id', 'type', 'actor_id', 'actor_name', 'role', 'at', 'resource_id']);
const SECURITY_ENVELOPE = new Set(['id', 'type', 'actor_id', 'at']);

export function encodeCursor(at, id) { return Buffer.from(`${at}|${id}`).toString('base64url'); }

export function decodeCursor(value) {
  if (!CURSOR.test(value)) bad('This audit page cursor is not valid.', 'invalid-cursor');
  const [at, id, extra] = Buffer.from(value, 'base64url').toString('utf8').split('|');
  if (extra !== undefined || !id || !/^[a-z]+_[a-z0-9_-]+$/.test(id) || !Number.isFinite(Date.parse(at))) bad('This audit page cursor is not valid.', 'invalid-cursor');
  return { at: new Date(at).toISOString(), id };
}

/** One audit entry, the same shape for credential and project events. */
export function auditEntry(row) {
  const payload = json(row.payload);
  const project = row.category === 'project';
  const envelope = project ? PROJECT_ENVELOPE : SECURITY_ENVELOPE;
  const detail = Object.fromEntries(Object.entries(payload).filter(([key]) => !envelope.has(key)));
  return {
    id: payload.id, at: iso(row.created_at), category: row.category, type: payload.type,
    actor: { id: payload.actor_id ?? null, name: (project ? payload.actor_name : null) ?? row.actor_name ?? null, role: (project ? payload.role : null) ?? row.actor_role ?? null },
    project_id: row.project_id ?? detail.project_id ?? null, resource_id: (project ? payload.resource_id : null) ?? null, detail,
  };
}

export function createWorldProjectGovernance({ store, objectStore, scope, runIdempotent, shape, text, identifier }) {
  // The store is null when project storage is not configured; nothing here runs then (authentication fails first).
  const pool = { query: (...args) => store.pool.query(...args) };

  function canReadAudit(principal) {
    if (!principal.scopes.includes('audit:read') && !principal.scopes.includes('keys:manage')) {
      throw new ProjectError(403, 'forbidden', 'This credential requires audit:read.');
    }
  }

  async function auditPage(principal, cursor) {
    const after = cursor ? decodeCursor(cursor) : null;
    const rows = (await pool.query(`SELECT e.id,e.created_at,e.payload,e.project_id,e.category,a.name AS actor_name,a.role AS actor_role FROM (
        SELECT id,created_at,payload,NULL::text AS project_id,'security' AS category FROM brainsnn_world_security_events WHERE tenant_id=$1
        UNION ALL
        SELECT id,created_at,payload,project_id,'project' AS category FROM brainsnn_world_events WHERE tenant_id=$1
      ) e LEFT JOIN brainsnn_world_actors a ON a.tenant_id=$1 AND a.id=e.payload->>'actor_id'
      WHERE $2::timestamptz IS NULL OR e.created_at<$2::timestamptz OR (e.created_at=$2::timestamptz AND e.id<$3)
      ORDER BY e.created_at DESC,e.id DESC LIMIT $4`, [principal.tenant_id, after?.at ?? null, after?.id ?? '', AUDIT_PAGE + 1])).rows;
    const entries = rows.slice(0, AUDIT_PAGE).map(auditEntry);
    const last = entries[entries.length - 1];
    return { entries, next: rows.length > AUDIT_PAGE ? encodeCursor(last.at, last.id) : null, page_size: AUDIT_PAGE };
  }

  /** Every object key this project's sources and uploads hold, refusing any outside the tenant's prefix. */
  async function objectKeys(client, principal, projectId) {
    const keys = new Set();
    const parts = await client.query('SELECT object_key FROM brainsnn_world_source_parts WHERE tenant_id=$1 AND project_id=$2', [principal.tenant_id, projectId]);
    for (const row of parts.rows) keys.add(row.object_key);
    const sources = await client.query("SELECT object_manifest FROM brainsnn_world_sources WHERE tenant_id=$1 AND project_id=$2 AND storage_kind='object'", [principal.tenant_id, projectId]);
    for (const row of sources.rows) for (const part of json(row.object_manifest)?.parts || []) if (typeof part.key === 'string') keys.add(part.key);
    const prefix = `tenant/${principal.tenant_id}/`;
    for (const key of keys) if (!key.startsWith(prefix)) throw new ProjectError(503, 'source-integrity-failed', 'A stored object is outside this workspace; deletion stopped.');
    return [...keys];
  }

  async function deleteProject(principal, projectId, body, requestKey, path) {
    scope(principal, 'project:delete');
    shape(body, ['confirm_title'], ['confirm_title']);
    const confirmation = text(body.confirm_title, 'confirmation title', 160);
    let pending = [];
    const result = await runIdempotent(principal, requestKey, path, body, async client => {
      const project = await store.project(client, principal, projectId, true);
      if (confirmation !== project.title) throw new ProjectError(422, 'confirmation-mismatch', 'Type the project title exactly to delete it.');
      const open = await client.query('SELECT count(*) AS n FROM brainsnn_world_source_uploads WHERE tenant_id=$1 AND project_id=$2 AND status = ANY($3::text[])', [principal.tenant_id, projectId, ACTIVE_UPLOADS]);
      if (Number(open.rows[0].n)) throw new ProjectError(409, 'uploads-active', 'Finish or abort this project\'s open uploads before deleting it.');
      const grace = await client.query("SELECT to_regclass('brainsnn_grace_runs') AS name");
      if (grace.rows[0]?.name) {
        const unsettled = await client.query("SELECT id FROM brainsnn_grace_runs WHERE tenant_id=$1 AND project_id=$2 AND (status='running' OR uncertain_microusd>0) LIMIT 1", [principal.tenant_id, projectId]);
        if (unsettled.rows.length) throw new ProjectError(409, 'grace-accounting-active', 'Finish or reconcile this project’s pending Grace usage before deleting it.');
      }
      const keys = await objectKeys(client, principal, projectId);
      const count = async table => (await client.query(`DELETE FROM ${table} WHERE tenant_id=$1 AND project_id=$2 RETURNING 1`, [principal.tenant_id, projectId])).rows.length;
      await count('brainsnn_world_source_parts');
      await count('brainsnn_world_source_uploads');
      const sources = await count('brainsnn_world_sources');
      const records = await count('brainsnn_world_records');
      const events = await count('brainsnn_world_events');
      // Engine receipts retain derived geometry in the shared request ledger.
      // Erase them with the project, including same-key replay access.
      await client.query("DELETE FROM brainsnn_world_idempotency WHERE tenant_id=$1 AND response->>'kind'='spatial-engine-run' AND response->'run'->>'project_id'=$2", [principal.tenant_id, projectId]);
      await client.query('DELETE FROM brainsnn_world_projects WHERE tenant_id=$1 AND id=$2', [principal.tenant_id, projectId]);
      const deleted = { project_id: projectId, title: project.title, sources, records, events, stored_objects: keys.length, deleted_at: store.time() };
      await store.securityEvent(client, principal.tenant_id, principal.actor_id, 'project.deleted', deleted);
      pending = keys;
      return { status: 200, body: { deleted } };
    });
    // After the commit: large-source bytes. A failure leaves an audit entry naming what remains, never a silent orphan.
    if (pending.length) {
      let removed = 0; const failed = [];
      for (const key of pending) {
        try { if (!objectStore) throw new Error('object storage is not configured'); await objectStore.delete(key); removed++; }
        catch { failed.push(key); }
      }
      await store.securityEvent(pool, principal.tenant_id, principal.actor_id, 'project.objects-deleted', { project_id: projectId, removed, failed: failed.length, ...(failed.length ? { failed_keys: failed.slice(0, 50) } : {}) });
    }
    return result;
  }

  /** Returns a result for governance paths, or null to let the project router continue. */
  async function route(method, path, principal, body, requestKey) {
    if (path === '/audit' || path.startsWith('/audit/')) {
      if (method !== 'GET') throw new ProjectError(405, 'method-not-allowed', 'The audit log is read-only.');
      canReadAudit(principal);
      if (path === '/audit') return { status: 200, body: await auditPage(principal, null) };
      const page = path.match(/^\/audit\/pages\/([^/]+)$/);
      if (!page) throw new ProjectError(404, 'not-found', 'This audit endpoint was not found.');
      return { status: 200, body: await auditPage(principal, page[1]) };
    }
    const deletion = method === 'POST' && path.match(/^\/projects\/([a-z0-9_-]+)\/delete$/);
    if (deletion) return deleteProject(principal, identifier(deletion[1], 'project'), body, requestKey, path);
    return null;
  }

  return { route, auditPage };
}
