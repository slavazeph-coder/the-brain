# Grace autonomy — 2026-12-15

User direction: finish and merge the outstanding BrainSNN work; Grace handles routine review with latest Gemini, Fable and OpenAI when clients pay; human intervention is the last resort. The Adamo cloud-inference post inspired the cloud-policy package, not a claim of live robot deployment.

## Integrated implementation

- Consolidated original PR heads #409 (neural recording/Universal Brain research), #418 (dock replay), and #420 (wire controller) with history preserved. Controller exports stop on unknown sensor coverage by default; no-return-clear behavior requires an explicit qualified sensor policy.
- Included subsequently opened PR #421: 3D warehouse picking, route/closure/slotting review, barcode progress and an optional read-only Odoo viewer. All four industrial modes preserve their state. Odoo mapping IDs reject booleans/floats and malformed optional equipment is omitted without hiding valid inventory. No Odoo inventory writes were added.
- PR #422's automated review found stale LaserScan acquisition could appear fresh on delivery. The generated ROS node now checks integer header timestamps, acquisition and arrival ages, replay ordering and clock watermarks; the regression failed before the correction and passed afterwards.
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
- The initial combined head passed Grace CI including PostgreSQL17 and real Chromium UI checks in run49612515430. Final warehouse/controller changes still require their exact-head combined CI; do not substitute the earlier result for that gate.
- Actual paid activation still requires the production project database, provider keys with model access, recorded settled client allowance and the owner's delegation. Real robot operation still requires an authenticated and qualified local controller, observed readiness and actual field validation.

Operator/API documentation: `docs/world-grace-autonomy.md`, `docs/world-cloud-policy.md`.


## First-client activation toolkit

The offline readiness command and planning helper in `brainsnn-r3f-app/scripts/grace-activation.mjs` use the Grace catalog with transport disabled. Supply eligible model IDs in policy order. The service rotates through that list on fallback, so a three-attempt plan with A and B must include A, B, A. All IDs are verified even when the attempt cap is shorter. Decimal rates use the same six-place integer representation with one rounding per attempt as the provider boundary. The tool cannot confirm provider access, issue credit or enable a policy. See `docs/grace-first-client-activation.md` for rehearsal and reconciliation.

## CRUMB continuity, December 22

See [Grace continuity](../docs/world-grace-autonomy.md#crumb-continuity-in-delegated-reviews).
The paid path records a versioned handoff before calling providers and checks each
proposal against it. Keep review matching separate from execution and from final
authority checks. Replay and MCP use a fictional 24-load exercise with simulated
provider replies. The optional local GGUF test measures route retention.
