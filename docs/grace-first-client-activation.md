# First-client activation (operator runbook)

No commands here are authorization to spend. Use a disposable environment for all rehearsal. The offline helpers in scripts/grace-activation.mjs accept an explicit environment; never print that environment. Readiness reports configuration only, never account entitlement. The estimator assumes supplied token ceilings include system/schema overhead and reasoning, and uses the maximum cache/input rate. It is a planning estimate, not the authoritative reservation; the existing provider upperBound and transactional service remain authoritative.

## Offline checks
Run the diagnostic from the `brainsnn-r3f-app` directory in the server environment. It checks the existing settings with network transport disabled. It does not open a database or send requests.

```sh
node scripts/grace-activation.mjs readiness
```

A model needs `configured: true`, `priceConfigured: true` and a null `configurationError` for this configuration check to pass. A valid credential format does not establish account access. If the same model ID is pinned to multiple providers, correct those pins before estimating or delegating.

For an offline estimate, supply the **ordered eligible model list** after applying account permissions, configuration and retention consent. The planner checks every ID and cycles through the list in the same order as the service. A three-attempt plan with models A and B budgets A, B, then A. The helper accepts a catalog even without credentials, so repeat the plan if eligibility changes.

```sh
node --input-type=module - <<'JS'
import { estimate } from './scripts/grace-activation.mjs';
console.log(estimate({
  inputTokens: 20000, outputTokens: 2048, attempts: 3, runs: 10,
  modelIds: ['gemini-4-neon', 'gpt-6.3-astra'],
}, process.env));
JS
```

Use the configured model IDs for your own deployment. Each attempt rounds its full cost up once to the next integer microUSD. The planner does not inspect a client account or create an allowance.

## Onboarding gates
1. Identify tenant, project, named owner and scoped credentials. Confirm customer agreement, data classification, provider retention terms and permitted model IDs. No original media crosses the existing text-only boundary.
2. Run offline readiness; check configured and priceConfigured separately. Missing credentials or reviewed pricing block that provider. Do not claim live access.
3. Rehearse with isolated PGlite/PostgreSQL and fake transports using existing grace-project-service, grace-providers, grace-project-client and browser smoke tests. No production database or keys.
4. Separately obtain written authorization for a capped live qualification: exact model pin, synthetic non-client input, strict schema, max tokens, one attempt, recorded usage and price version. Stop on timeout or unknown usage; reconcile before retry. This toolkit does not implement or execute a live probe.
5. Verify settled payment outside BrainSNN, confirm account is not held, and record via existing world-grace-admin.mjs credit. Use a private record, not these examples. Verify account via authenticated GET /api/world/v1/grace/projects/{projectId}.
6. Owner reviews and explicitly enables policy with current expected_policy_version, expiry <=90 days and no later than paid entitlement, budget, models and retention consent. Automatic reviews may start after enabling; do not enable during rehearsal. Record approval and first run receipt. Use stable Idempotency-Key and exact prepared body.
7. Monitor allowance, uncertain charges and exceptions. Hold account or disable delegation on incident. No physical implementation or human approval is implied.

## Illustrative prepaid templates (USD provider allowance, not sale prices)
| Tier | amount_microusd | max_run_microusd | max_attempts | max_changes |
|---|---:|---:|---:|---:|
| Pilot | 10000000 | 250000 | 1 | 2 |
| Team | 50000000 | 500000 | 2 | 4 |
| Extended | 200000000 | 1000000 | 3 | 8 |

Credit record fields: tenant_id, reference (globally unique verified settlement), amount_microusd, paid_until, models. Policy fields: expected_policy_version, enabled (false for draft), model_ids, max_attempts, max_changes, max_run_microusd, expires_at, accept_anthropic_retention (false until explicitly accepted). Populate dates and IDs at activation; no automatic renewal or credit. Start with a single qualified model. Never use example amounts as evidence of payment.

## Reconciliation
Use existing hold and reconcile commands documented in world-grace-autonomy.md. Match tenant/run/provider request evidence and invoice; preserve uncertain reservations. Finished runs: actual_microusd is uncertain usage only; interrupted running runs: total unsettled charge, only after execution deadline. Require independent evidence and operator review; zero requires evidence too. Preserve stable reconciliation reference; reject conflicts, never replay uncertain requests. Escalate amounts exceeding hold instead of fabricating a lower charge.

## Billing integration proposal (not wired)
Use hosted checkout with server-created order mapping tenant, currency, purchased allowance, model grant and expiry. Stripe is a candidate, not a requirement. Verify webhook raw-body signature, timestamp, environment and settled payment via processor API; do not trust browser redirects or metadata alone. Use stable processor payment identity (not webhook delivery ID) as globally unique credit reference. Persist an inbox/outbox for delivery and audit only, not a second balance. Invoke the existing verified-credit transaction with exact immutable record; retry safely after crash, including after credit but before inbox acknowledgement. Conflicting records, held tenants, out-of-order events, refunds, disputes, currency mismatches and partial settlement go to operator review; do not auto-resume held accounts. Refund handling needs explicit ledger semantics before automation. Never credit taxes or fees as model allowance unless contract explicitly says so. No customer checkout or webhook is enabled here.

## Acceptance
Existing isolated E2E suite must pass plus offline activation tests. Before billing implementation ships, add signed/invalid/replayed webhook, concurrent duplicate payment, crash recovery, cross-tenant mapping, refund/dispute and hold tests. Live provider qualification and authenticated production metering remain outstanding; green fixtures do not satisfy them.
