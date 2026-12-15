# Grace autonomy — 2026-12-15

User direction: finish and merge the outstanding BrainSNN work; Grace handles routine review with latest Gemini, Fable and OpenAI when clients pay; human intervention is the last resort. The Adamo cloud-inference post inspired the cloud-policy package, not a claim of live robot deployment.

## Integrated implementation

- Consolidated original PR heads #409 (neural recording/Universal Brain research), #418 (dock replay), and #420 (wire controller) with history preserved. Controller exports stop on unknown sensor coverage by default; no-return-clear behavior requires an explicit qualified sensor policy.
- Saved projects expose Grace as their first tab. Same-origin SDK and OpenAPI support `/api/world/v1/grace/projects/:project_id`, `/policy` and `/runs`. Credentials stay in the existing authenticated client; UI fields cannot fund a wallet.
- `worldGraceService.js` uses an admin standing policy, 1–3 provider attempts, bounded change batches and a per-run cap. Committed changes queue automatic review; updates coalesce and later batches follow only successful applied reviews. Current baseline, component/evidence context, latest relevant physical trials and exact input digest constrain the decision.
- `worldGraceStore.js` reserves all attempts under the PostgreSQL tenant lock, retains idempotent receipts, rechecks key/account/policy/project authority and settles actual known charges. Unknown usage retains its reservation. Active runs have a 180-second deadline; provider dispatch needs 30 seconds remaining. Operator reconciliation fences interrupted workers and cannot release an active run early. Project deletion rejects unsettled Grace usage.
- Grace's actor is AI with `delegated-ai-review`; approvals/rejections do not mark implementation, physical validation, certification or human approval. Missing authoritative evidence is an exception, never fabricated data.
- Provider pins reviewed December15: Gemini `gemini-4-neon`, Anthropic `claude-fable-5-2`, OpenAI `gpt-6.3-astra`. Native JSON APIs; fixed hosts; bounded bodies/timeouts; response identity, schema and usage checks. Fable retention requires explicit policy consent. New model pins require reviewed versioned prices. Configuration is not proof of live access.
- `scripts/world-grace-admin.mjs` records verified settled invoice allowance, holds accounts and reconciles actual provider receipts. It has no browser credit endpoint or new billing webhook. No payment, credential or paid account was created by this work.
- `robotics/cloud_policy/` supplies first-party immutable bindings, edge candidate checks, lease/heartbeat/freshness fencing, bounded recovery and an offline replay. The optional Adamo account adapter is not interposed into real control automatically; no production robot route exists.

## Validation and deployment boundary

- Dedicated tests cover native provider contracts, real PostgreSQL-compatible HTTP project flow, paid and forbidden access, idempotency, concurrent spend, stale/revoked authority, bounded fallback, unknown charge holds, reconciliation fences, automatic queueing, context contradictions, SDK/UI escaping and current receipts.
- Cloud policy suite has45 tests. The authored replay emits six candidates and two successful recovery attempts before escalating; it makes no live inference request or hardware call.
- Existing suite assertions remain intact. The required Grace CI workflow additionally exercises disposable PostgreSQL17 and the actual Chromium UI fixture. Local Chromium is unavailable and its official download is blocked; browser qualification depends on CI.
- Actual paid activation still requires the production project database, provider keys with model access, recorded settled client allowance and the owner's delegation. Real robot operation still requires an authenticated and qualified local controller, observed readiness and actual field validation.

Operator/API documentation: `docs/world-grace-autonomy.md`, `docs/world-cloud-policy.md`.
