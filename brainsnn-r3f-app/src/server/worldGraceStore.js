import { canonical, digest, iso, json, newId, ProjectError } from './worldProjectStore.js';

const fail = (status, code, message) => { throw new ProjectError(status, code, message); };
const integer = (value, maximum = 1_000_000_000_000) => Number.isSafeInteger(value) && value >= 0 && value <= maximum;
const id = value => typeof value === 'string' && /^[a-z][a-z0-9_-]{7,63}$/.test(value);
const MODEL = /^[A-Za-z0-9][A-Za-z0-9._-]{0,100}$/;
const SCHEMA = [
  `CREATE TABLE IF NOT EXISTS brainsnn_grace_accounts (
    tenant_id TEXT PRIMARY KEY REFERENCES brainsnn_world_tenants(id), enabled BOOLEAN NOT NULL DEFAULT FALSE,
    credit_microusd BIGINT NOT NULL DEFAULT 0, spent_microusd BIGINT NOT NULL DEFAULT 0,
    reserved_microusd BIGINT NOT NULL DEFAULT 0, models JSONB NOT NULL, paid_until TIMESTAMPTZ NOT NULL,
    CHECK (credit_microusd >= 0 AND spent_microusd >= 0 AND reserved_microusd >= 0))`,
  `CREATE TABLE IF NOT EXISTS brainsnn_grace_payments (
    reference TEXT PRIMARY KEY, tenant_id TEXT NOT NULL REFERENCES brainsnn_world_tenants(id),
    amount_microusd BIGINT NOT NULL CHECK (amount_microusd > 0), fingerprint TEXT NOT NULL,
    source TEXT NOT NULL, recorded_at TIMESTAMPTZ NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS brainsnn_grace_policies (
    tenant_id TEXT NOT NULL, project_id TEXT NOT NULL, version INTEGER NOT NULL,
    payload JSONB NOT NULL, updated_at TIMESTAMPTZ NOT NULL,
    PRIMARY KEY(tenant_id,project_id), FOREIGN KEY(tenant_id,project_id)
      REFERENCES brainsnn_world_projects(tenant_id,id) ON DELETE CASCADE)`,
  `CREATE TABLE IF NOT EXISTS brainsnn_grace_runs (
    tenant_id TEXT NOT NULL, project_id TEXT NOT NULL, id TEXT NOT NULL, actor_id TEXT NOT NULL,
    request_key TEXT NOT NULL, fingerprint TEXT NOT NULL, project_version INTEGER NOT NULL,
    policy_version INTEGER NOT NULL, status TEXT NOT NULL, reservation_microusd BIGINT NOT NULL,
    charged_microusd BIGINT NOT NULL DEFAULT 0, uncertain_microusd BIGINT NOT NULL DEFAULT 0,
    payload JSONB NOT NULL, created_at TIMESTAMPTZ NOT NULL, updated_at TIMESTAMPTZ NOT NULL,
    PRIMARY KEY(tenant_id,id), UNIQUE(tenant_id,actor_id,request_key),
    FOREIGN KEY(tenant_id,project_id) REFERENCES brainsnn_world_projects(tenant_id,id) ON DELETE CASCADE)`,
];

export const graceFingerprint = value => digest(canonical(value));
export function publicGraceRun(row) {
  if (!row) return null;
  return { id: row.id, project_id: row.project_id, project_version: row.project_version,
    policy_version: row.policy_version, status: row.status, actor_kind: 'ai', actor_name: 'Grace',
    reservation_microusd: Number(row.reservation_microusd), charged_microusd: Number(row.charged_microusd),
    uncertain_microusd: Number(row.uncertain_microusd), receipt: json(row.payload),
    created_at: iso(row.created_at), updated_at: iso(row.updated_at) };
}

/** Shares the project's PostgreSQL transaction/tenant lock. No in-memory wallet fallback. */
export function createWorldGraceStore({ projects, now = Date.now }) {
  let ready;
  const base = () => projects.store;
  const time = () => new Date(now()).toISOString();
  async function initialize() {
    await projects.initialize();
    if (!ready) ready = base().transaction(async client => {
      await client.query("SELECT pg_advisory_xact_lock(hashtext('brainsnn.grace-migrations'), hashtext(current_schema()::text))");
      for (const sql of SCHEMA) await client.query(sql);
    }).catch(error => { ready = null; throw error; });
    return ready;
  }
  async function account(client, tenantId, requirePaid = false) {
    const row = (await client.query('SELECT * FROM brainsnn_grace_accounts WHERE tenant_id=$1', [tenantId])).rows[0];
    const value = row ? { enabled: row.enabled, models: json(row.models), paid_until: iso(row.paid_until),
      credit_microusd: Number(row.credit_microusd), spent_microusd: Number(row.spent_microusd),
      reserved_microusd: Number(row.reserved_microusd) } : { enabled: false, models: [], paid_until: null,
      credit_microusd: 0, spent_microusd: 0, reserved_microusd: 0 };
    value.remaining_microusd = value.credit_microusd - value.spent_microusd - value.reserved_microusd;
    value.paid = value.enabled && Date.parse(value.paid_until) > now() && value.credit_microusd > 0;
    if (requirePaid && !value.paid) fail(402, 'grace-payment-required', 'Paid Grace model access is not active for this workspace.');
    return value;
  }
  async function policy(client, principal, projectId) {
    await base().project(client, principal, projectId);
    const row = (await client.query('SELECT * FROM brainsnn_grace_policies WHERE tenant_id=$1 AND project_id=$2', [principal.tenant_id, projectId])).rows[0];
    return row ? { ...json(row.payload), version: row.version, updated_at: iso(row.updated_at) } : null;
  }
  async function putPolicy(client, principal, projectId, payload, expectedVersion) {
    const prior = await policy(client, principal, projectId);
    if (!Number.isSafeInteger(expectedVersion) || expectedVersion !== (prior?.version || 0)) fail(409, 'grace-policy-changed', 'Grace settings changed. Reload before saving them.');
    const version = expectedVersion + 1;
    await client.query(`INSERT INTO brainsnn_grace_policies(tenant_id,project_id,version,payload,updated_at) VALUES($1,$2,$3,$4::jsonb,$5)
      ON CONFLICT(tenant_id,project_id) DO UPDATE SET version=$3,payload=$4::jsonb,updated_at=$5`,
    [principal.tenant_id, projectId, version, JSON.stringify({ ...payload, delegated_by: principal.actor_id }), time()]);
    await base().securityEvent(client, principal.tenant_id, principal.actor_id, 'grace.policy-configured', { project_id: projectId, version, enabled: payload.enabled });
    return { ...payload, delegated_by: principal.actor_id, version, updated_at: time() };
  }
  async function findRun(client, principal, requestKey, fingerprint) {
    const row = (await client.query('SELECT * FROM brainsnn_grace_runs WHERE tenant_id=$1 AND actor_id=$2 AND request_key=$3', [principal.tenant_id, principal.actor_id, requestKey])).rows[0];
    if (row && row.fingerprint !== fingerprint) fail(409, 'grace-idempotency-conflict', 'This request key already belongs to another Grace task.');
    return row;
  }
  async function currentAuthority(client, principal) {
    await base().tenant(client, principal.tenant_id, true);
    const active = (await client.query('SELECT id FROM brainsnn_world_keys WHERE tenant_id=$1 AND id=$2 AND actor_id=$3 AND revoked_at IS NULL AND expires_at>$4', [principal.tenant_id, principal.key_id, principal.actor_id, time()])).rows.length;
    if (!active) fail(401, 'invalid-api-key', 'This project credential was revoked or expired.');
  }
  async function begin(principal, spec) {
    await initialize();
    return base().transaction(async client => {
      await currentAuthority(client, principal);
      const prior = await findRun(client, principal, spec.requestKey, spec.fingerprint);
      if (prior) return { row: prior, replayed: true };
      const acc = await account(client, principal.tenant_id, true);
      const p = await policy(client, principal, spec.projectId);
      const project = await base().project(client, principal, spec.projectId);
      if (!p?.enabled || p.version !== spec.policyVersion || Date.parse(p.expires_at) <= now()) fail(409, 'grace-policy-inactive', 'Grace delegation has expired or changed.');
      if (project.version !== spec.projectVersion) fail(409, 'stale-version', 'The project changed. Reload before starting Grace.');
      if (!integer(spec.reservation) || spec.reservation === 0 && spec.models.length !== 0 || spec.reservation > p.max_run_microusd) fail(402, 'grace-run-budget', 'This task exceeds the delegated per-run budget.');
      if (acc.remaining_microusd < spec.reservation) fail(402, 'grace-budget-exhausted', 'There is not enough prepaid model allowance for this task.');
      if (spec.models.some(model => !acc.models.includes(model) || !p.model_ids.includes(model))) fail(403, 'grace-model-forbidden', 'A selected model is outside this workspace’s paid delegation.');
      const active = (await client.query("SELECT project_id FROM brainsnn_grace_runs WHERE tenant_id=$1 AND status='running'", [principal.tenant_id])).rows;
      if (active.length >= 2 || active.some(row => row.project_id === spec.projectId)) fail(409, 'grace-run-active', 'Grace already has an active task for this project, or this workspace is busy.');
      const total = Number((await client.query('SELECT count(*) AS n FROM brainsnn_grace_runs WHERE tenant_id=$1', [principal.tenant_id])).rows[0].n);
      if (total >= 10000) fail(429, 'grace-history-limit', 'The workspace reached its retained Grace run limit.');
      const runId = newId('grun');
      await client.query('UPDATE brainsnn_grace_accounts SET reserved_microusd=reserved_microusd+$2 WHERE tenant_id=$1', [principal.tenant_id, spec.reservation]);
      const row = (await client.query(`INSERT INTO brainsnn_grace_runs(tenant_id,project_id,id,actor_id,request_key,fingerprint,project_version,policy_version,status,reservation_microusd,payload,created_at,updated_at)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8,'running',$9,$10::jsonb,$11,$11) RETURNING *`,
      [principal.tenant_id, spec.projectId, runId, principal.actor_id, spec.requestKey, spec.fingerprint, spec.projectVersion, spec.policyVersion,
        spec.reservation, JSON.stringify({ schema: 'brainsnn.grace-run.v1', trigger: spec.trigger, goal: spec.goal,
          ...(spec.handoff ? { handoff: spec.handoff } : {}),
          execution_deadline: new Date(now()+180000).toISOString(), attempts: [], hardware_commands: false, human_approval: false }), time()])).rows[0];
      return { row, replayed: false };
    });
  }
  async function check(principal, row) {
    return base().transaction(async client => {
      await currentAuthority(client, principal);
      const fresh=(await client.query('SELECT status,payload FROM brainsnn_grace_runs WHERE tenant_id=$1 AND id=$2',[principal.tenant_id,row.id])).rows[0];
      if (!fresh || fresh.status!=='running') fail(409,'grace-run-fenced','This Grace run has already been settled or interrupted.');
      if (Date.parse(json(fresh.payload).execution_deadline)<=now()) fail(409,'grace-run-expired','This Grace run exceeded its execution deadline.');
      const acc = await account(client, principal.tenant_id, true);
      const p = await policy(client, principal, row.project_id);
      const project = await base().project(client, principal, row.project_id);
      if (!p?.enabled || p.version !== row.policy_version || Date.parse(p.expires_at) <= now()) fail(409, 'grace-policy-inactive', 'Grace delegation has expired or changed.');
      if (project.version !== row.project_version) fail(409, 'stale-version', 'Project evidence changed during the Grace task.');
      return { account: acc, policy: p, handoff: json(fresh.payload).handoff };
    });
  }
  async function finish(principal, row, { charged = 0, uncertain = 0, receipt, status, apply }) {
    if (!integer(charged) || !integer(uncertain) || charged + uncertain > Number(row.reservation_microusd)) fail(503, 'grace-cost-invalid', 'Provider accounting requires reconciliation.');
    return base().transaction(async client => {
      await base().tenant(client, principal.tenant_id, true);
      const fresh = (await client.query('SELECT * FROM brainsnn_grace_runs WHERE tenant_id=$1 AND id=$2 FOR UPDATE', [principal.tenant_id, row.id])).rows[0];
      if (!fresh || fresh.status !== 'running') return publicGraceRun(fresh);
      let applied;
      if (apply) {
        if (Date.parse(json(fresh.payload).execution_deadline)<=now()) fail(409,'grace-run-expired','Grace stopped at its execution deadline.');
        await currentAuthority(client, principal);
        const acc = await account(client, principal.tenant_id, true);
        const p = await policy(client, principal, row.project_id);
        const project = await base().project(client, principal, row.project_id);
        if (!p?.enabled || p.version !== row.policy_version || Date.parse(p.expires_at) <= now() || project.version !== row.project_version) fail(409, 'grace-authority-changed', 'Grace stopped because the project or its delegation changed.');
        applied = await apply(client, { account: acc, policy: p, project, handoff: json(fresh.payload).handoff });
      }
      const payload = { ...json(fresh.payload), ...receipt, ...(applied ? { applied } : {}), hardware_commands: false, human_approval: false, physical_validated: false };
      await client.query('UPDATE brainsnn_grace_accounts SET reserved_microusd=reserved_microusd-$2+$3,spent_microusd=spent_microusd+$4 WHERE tenant_id=$1',
        [principal.tenant_id, Number(row.reservation_microusd), uncertain, charged]);
      const result = (await client.query(`UPDATE brainsnn_grace_runs SET status=$3,charged_microusd=$4,uncertain_microusd=$5,payload=$6::jsonb,updated_at=$7
        WHERE tenant_id=$1 AND id=$2 RETURNING *`, [principal.tenant_id, row.id, status, charged, uncertain, JSON.stringify(payload), time()])).rows[0];
      await base().securityEvent(client, principal.tenant_id, principal.actor_id, 'grace.run-finished', { project_id: row.project_id, run_id: row.id, status, actor_kind: 'ai', charged_microusd: charged, uncertain_microusd: uncertain });
      return publicGraceRun(result);
    });
  }
  async function view(principal, projectId) {
    await initialize();
    return base().transaction(async client => {
      const delegation = await policy(client, principal, projectId);
      const runs = (await client.query('SELECT * FROM brainsnn_grace_runs WHERE tenant_id=$1 AND project_id=$2 ORDER BY created_at DESC,id DESC LIMIT 20', [principal.tenant_id, projectId])).rows.map(publicGraceRun);
      return { account: await account(client, principal.tenant_id), policy: delegation, runs };
    });
  }
  // Operator-only functions: no browser endpoint can claim a payment or credit its own wallet.
  async function creditPaidInvoice(input) {
    await initialize();
    const { tenant_id, reference, amount_microusd, paid_until, models } = input || {};
    if (!id(tenant_id) || typeof reference !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9_.:/-]{5,160}$/.test(reference)
      || !integer(amount_microusd, 1_000_000_000) || amount_microusd < 1
      || typeof paid_until !== 'string' || !Number.isFinite(Date.parse(paid_until)) || Date.parse(paid_until) <= now() || Date.parse(paid_until) > now() + 366 * 86400000
      || !Array.isArray(models) || !models.length || models.length > 12 || new Set(models).size !== models.length || models.some(model => !MODEL.test(model)))
      fail(422, 'invalid-grace-payment', 'Use a settled payment reference, positive USD allowance, future expiry and explicit model IDs.');
    const fingerprint = graceFingerprint(input);
    return base().transaction(async client => {
      await base().tenant(client, tenant_id, true);
      const prior = (await client.query('SELECT * FROM brainsnn_grace_payments WHERE reference=$1', [reference])).rows[0];
      if (prior) { if (prior.fingerprint !== fingerprint) fail(409, 'grace-payment-conflict', 'This payment reference has already been recorded with different details.'); return { replayed: true, account: await account(client, tenant_id) }; }
      const acc = await account(client, tenant_id);
      if (!integer(acc.credit_microusd + amount_microusd)) fail(422, 'grace-credit-limit', 'The lifetime allowance exceeds the supported limit.');
      const expiry = new Date(Math.max(Date.parse(paid_until), Date.parse(acc.paid_until) || 0)).toISOString();
      await client.query(`INSERT INTO brainsnn_grace_accounts(tenant_id,enabled,credit_microusd,models,paid_until) VALUES($1,TRUE,$2,$3::jsonb,$4)
        ON CONFLICT(tenant_id) DO UPDATE SET enabled=TRUE,credit_microusd=brainsnn_grace_accounts.credit_microusd+$2,models=$3::jsonb,paid_until=$4`,
      [tenant_id, amount_microusd, JSON.stringify(models), expiry]);
      await client.query("INSERT INTO brainsnn_grace_payments(reference,tenant_id,amount_microusd,fingerprint,source,recorded_at) VALUES($1,$2,$3,$4,'operator-recorded-settled-payment',$5)", [reference, tenant_id, amount_microusd, fingerprint, time()]);
      await base().securityEvent(client, tenant_id, 'operator-billing', 'grace.payment-recorded', { reference, amount_microusd, models, paid_until: expiry });
      return { replayed: false, account: await account(client, tenant_id) };
    });
  }
  async function holdAccount(tenantId) {
    await initialize();
    return base().transaction(async client => {
      await base().tenant(client, tenantId, true);
      await client.query('UPDATE brainsnn_grace_accounts SET enabled=FALSE WHERE tenant_id=$1', [tenantId]);
      await base().securityEvent(client, tenantId, 'operator-billing', 'grace.account-held', {});
      return account(client, tenantId);
    });
  }
  async function reconcile(tenantId, runId, actualMicrousd, reference) {
    await initialize();
    if (!id(runId) || !integer(actualMicrousd) || typeof reference !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9_.:/-]{5,160}$/.test(reference)) fail(422, 'invalid-reconciliation', 'Use the run ID, exact provider charge and reconciliation reference.');
    return base().transaction(async client => {
      await base().tenant(client, tenantId, true);
      const row = (await client.query('SELECT * FROM brainsnn_grace_runs WHERE tenant_id=$1 AND id=$2 FOR UPDATE', [tenantId, runId])).rows[0];
      if (!row) fail(404, 'grace-run-not-found', 'The Grace run was not found.');
      const payload = json(row.payload);
      if (payload.reconciliation) { if (payload.reconciliation.reference !== reference || payload.reconciliation.actual_microusd !== actualMicrousd) fail(409, 'grace-reconciliation-conflict', 'This run was already reconciled.'); return publicGraceRun(row); }
      if (row.status==='running' && (!payload.execution_deadline || Date.parse(payload.execution_deadline)>now())) fail(409,'grace-run-active','Wait for the run’s execution deadline before reconciling an interrupted worker.');
      // An interrupted process keeps its entire reservation until the provider's receipt is checked.
      const held = row.status === 'running' ? Number(row.reservation_microusd) : Number(row.uncertain_microusd);
      // Record-only preflight runs can be interrupted with no reservation. Once
      // expired, settle those at zero; a finished zero-hold run has nothing to reconcile.
      if (!integer(held) || actualMicrousd > held || held === 0 && row.status !== 'running') fail(422, 'grace-reconciliation-invalid', 'The charge must fit this run’s unsettled allowance.');
      await client.query('UPDATE brainsnn_grace_accounts SET reserved_microusd=reserved_microusd-$2,spent_microusd=spent_microusd+$3 WHERE tenant_id=$1', [tenantId, held, actualMicrousd]);
      payload.reconciliation = { reference, actual_microusd: actualMicrousd, at: time(), actor: 'operator-billing' };
      if (row.status==='running') Object.assign(payload,{human_required:true,escalation_code:'grace-interrupted-reconciled',decisions:[],summary:'The interrupted run was reconciled against provider billing. Its AI review was not applied.'});
      const result = (await client.query("UPDATE brainsnn_grace_runs SET status='escalated',charged_microusd=charged_microusd+$3,uncertain_microusd=0,payload=$4::jsonb,updated_at=$5 WHERE tenant_id=$1 AND id=$2 RETURNING *", [tenantId, runId, actualMicrousd, JSON.stringify(payload), time()])).rows[0];
      return publicGraceRun(result);
    });
  }
  return { initialize, account, policy, putPolicy, findRun, currentAuthority, begin, check, finish, view, creditPaidInvoice, holdAccount, reconcile };
}
