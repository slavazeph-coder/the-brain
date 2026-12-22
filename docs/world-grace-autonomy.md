# Paid Grace autonomy for project changes

Grace reviews pending, evidence-backed project changes under a workspace
administrator's standing delegation. It resolves ordinary approvals and
rejections, attempts bounded recovery when a model cannot finish, and creates a
visible exception when authoritative evidence, current permission or a valid
decision is unavailable. A person handles that exception when it cannot be
resolved through the permitted automated path.

This is a delegated **AI review**. Receipts identify `actor_kind: ai`,
`actor_name: Grace`, `human_approval: false` and `hardware_commands: false`.
Grace cannot mark a change implemented or physically verified. This server path
does not import a robot driver, dispatch actuator commands, provision a cloud
robot account or invoke Adamo inference. The separate
[cloud policy and edge guard](world-cloud-policy.md) describes that package's
authored replay, ownership checks and unconnected optional account adapter.

## Actual server flow

The implementation is in
[`worldGraceService.js`](../brainsnn-r3f-app/src/server/worldGraceService.js),
[`worldGraceStore.js`](../brainsnn-r3f-app/src/server/worldGraceStore.js), and
[`graceProviders.js`](../brainsnn-r3f-app/src/server/graceProviders.js). It shares
the existing [private project API](world-project-platform.md), named project
credentials and PostgreSQL transactions.

1. A committed project mutation can trigger Grace automatically when the project
   has an enabled, unexpired delegation and its workspace has paid access. The
   explicit run endpoint uses the same checks. The completed user mutation does
   not depend on a model response.
2. The service reads the current project version and a bounded batch of pending
   changes, their base/proposed revisions, attached and relevant contextual
   evidence, component identities, latest evidence reviews, latest physical
   trial per involved revision, and source metadata.
   It hashes the exact review input. Original media is not sent through this
   text-only provider boundary.
3. Deterministic checks require the current baseline, a proposed revision,
   independently reviewable authorship, confirmed evidence tied to the relevant
   revisions and retained sources. Missing authoritative evidence produces a
   zero-inference exception. Grace never creates a measurement or confirms
   missing evidence to clear that exception.
4. Eligible models must appear in the server catalog, the workspace's paid model
   allowance and the project's delegated list. Anthropic additionally requires
   the project's explicit retention acceptance. A browser-supplied `paid` flag,
   model credential or wallet balance cannot grant access.
5. Before any provider request, one PostgreSQL transaction reserves the
   conservative cost of **every permitted attempt**. It checks the current key,
   account, project/policy versions, per-run budget, available prepaid allowance
   and active-run limits. Tenant locking prevents parallel requests from spending
   the same allowance.
6. Each attempt rechecks authority and its persisted run status. Providers receive
   the bounded text and a strict JSON decision schema. Models can only propose
   `approve`, `reject` or `defer` for the supplied changes and evidence IDs. The
   adapter and the service independently validate the response.
7. A complete, valid review is applied atomically through the existing project
   review rules after another authority/version check. Its audit record identifies
   Grace and the delegation, model and run. A changed or revoked project prevents
   application while preserving provider usage already incurred.
8. Actual validated usage settles the wallet. Unused reservation is released;
   uncertain usage stays reserved for operator reconciliation. The status API
   exposes the run and its exception or applied review.

Automatic work coalesces mutations received during a review and checks the latest
snapshot after the in-flight run finishes. Successfully applied batches can drain
later pending changes under the same standing policy and remaining paid allowance.
An escalated or unknown result does not automatically create another paid retry;
a new committed event or an explicit same-key request is required. The durable
run ledger survives restarts; the in-process observer queue does not claim to be
a persistent fleet scheduler.

The standing policy bounds each run to 1–3 attempts, 1–8 changes, an explicit USD
budget and a delegation lasting at most 90 days. Large input batches can be
reduced to fit the provider boundary. Recovery uses the permitted model order;
when fewer models than attempts are selected, a later attempt can use the same
model again. Each such attempt has its own allowance and usage record.

Current limits are two active runs per workspace, one active run per project,
and four admitted runs per service process. Limits apply in addition to existing
project API quotas. No model output can expand any of these permissions.

## Reviewed model IDs and prices

The default catalog was reviewed on **2026-12-15**. These are fixed server model
IDs; the service does not discover a new model or follow a floating `latest`
alias during a paid request. Review a new ID, capabilities, privacy terms and
prices before changing the server pin and the relevant tenant/policy grants.

| Provider | Reviewed default model | Standard input USD / 1M tokens | Standard output USD / 1M tokens | Cached input USD / 1M tokens |
| --- | --- | ---: | ---: | ---: |
| Google Gemini | [`gemini-4-neon`](https://aistudio.google.com/docs/models/gemini-4-neon) | 3.00 | 15.00 | 0.15 |
| Anthropic | [`claude-fable-5-2`](https://platform.claude.com/docs/en/models/fable-5-2/overview) | 8.00 | 40.00 | 0.20 |
| OpenAI | [`gpt-6.3-astra`](https://developers.openai.com/api/docs/models/gpt-6.3-astra) | 8.00 | 40.00 | 0.40 |

One microUSD is USD 0.000001. A price of USD 8 per million tokens is therefore
8 microUSD per token; `amount_microusd: 10000000` is a USD 10 allowance. Arithmetic
uses exact scaled rates and rounds the total request charge up once to a whole
microUSD. The catalog's `priceVersion` is `2026-12-15-standard-v1`.

Hidden reasoning is billed: Gemini output accounting adds reported candidate
and thought tokens; Anthropic and OpenAI output counters already include their
thinking/reasoning tokens. Cached reads and cache-write tiers are reconciled from
their separate counters. Fable cache writes cost USD 10 / 1M for five minutes or
USD 16 / 1M for one hour. Astra cache writes cost USD 10 / 1M for 30 minutes or
USD 20 / 1M for 12 hours under the short-context standard tariff. The reviewed
model pages above document these rates. This implementation's bounded input stays
below Astra's 272,000-token long-context threshold.

The adapter requests no tools, external search, original media, batch processing
or fast inference tier. Fable uses native structured JSON output with adaptive
thinking; it does not force a tool choice or send unsupported sampling settings.
OpenAI requests `store:false` and disables prompt caching using explicit mode
without breakpoints, as described in the
[Responses API](https://developers.openai.com/api/reference/resources/responses/methods/create).
Gemini may report its provider-managed implicit cache hits.

Fable 5.2's published terms require **30-day data retention** unless Anthropic
expressly authorizes another arrangement. The project form requires separate
acceptance before selecting it. `store:false` and disabled prompt caching are not
claims of zero provider retention. Each catalog entry includes its disclosure;
deployment must match the client's accepted provider agreement.

`configured: true` means that a server credential has been configured.
`availability: unverified` explicitly means the account's live model access has
not been established by this catalog. An API key, a passing mock test or a listed
model does not demonstrate paid account access, successful inference or latency.

## Server configuration

Production requires the existing private PostgreSQL project database. Set
`WORLD_PROJECT_DATABASE_URL` or the existing `DATABASE_URL` fallback privately;
`WORLD_PROJECTS_ENABLED=0` disables the underlying project service. There is no
in-memory wallet or entitlement fallback.

| Environment variable | Meaning |
| --- | --- |
| `GEMINI_API_KEY` | Google provider key; `GOOGLE_API_KEY` is accepted as a fallback. |
| `ANTHROPIC_API_KEY` | Anthropic provider key. |
| `ANTHROPIC_WORKSPACE_ID` | Optional server workspace header for accounts requiring it; omit when unused. |
| `OPENAI_API_KEY` | OpenAI provider key. |
| `GRACE_GEMINI_MODEL` | Approved Gemini model pin; defaults to `gemini-4-neon`. |
| `GRACE_ANTHROPIC_MODEL` | Approved Anthropic model pin; defaults to `claude-fable-5-2`. |
| `GRACE_OPENAI_MODEL` | Approved OpenAI model pin; defaults to `gpt-6.3-astra`. |
| `GRACE_MODEL_PRICES_JSON` | Optional explicitly reviewed price schedules for server pins. |

Keep these variables in the server's secret configuration. Never prefix them with
`VITE_`, put them in project records, or send them from the browser. The adapter
uses fixed HTTPS provider hosts, server-only authentication headers, no redirects,
bounded request/response bodies and a 25-second request deadline. It has no global
automatic HTTP retry.

An unknown model pin fails closed until a reviewed price schedule is supplied.
`GRACE_MODEL_PRICES_JSON` is keyed by `provider:model`, where provider is `gemini`,
`anthropic` or `openai`. Each entry requires `reviewed: true`, a `reviewed_at` date,
a `priceVersion` string, and all five nonnegative rates below. Input and output
rates must be positive. For illustration, an explicit review of the existing
Astra model has this shape:

```json
{
  "openai:gpt-6.3-astra": {
    "reviewed": true,
    "reviewed_at": "2026-12-15",
    "priceVersion": "2026-12-15-operator-review-v1",
    "priceMicrousdPerInputToken": 8,
    "priceMicrousdPerOutputToken": 40,
    "priceMicrousdPerCachedInputToken": 0.4,
    "priceMicrousdPerCacheWriteInputToken": 10,
    "priceMicrousdPerLongCacheWriteInputToken": 20
  }
}
```

The built-in models do not need this override. Supplying prices does not verify
a new model's schema support, privacy terms or account entitlement. The native
request contract and local fixtures must also be reviewed for that pin.

## Credit only an actually settled client payment

Use [`world-grace-admin.mjs`](../brainsnn-r3f-app/scripts/world-grace-admin.mjs)
from an authorized operator environment attached to the production project
database. The command records an already verified settled invoice and the USD
model allowance purchased. It does not collect a payment, create an invoice,
charge a card or verify a payment processor itself. **This change adds no customer
billing webhook.**

Create a private JSON record with the exact fields below, replacing every example
identifier, reference, date and amount with the client's verified settlement.
The example grants USD 10 in provider allowance; it is not an actual payment.

```json
{
  "tenant_id": "tenant_replace_with_real_id",
  "reference": "settled-invoice-example-2026-001",
  "amount_microusd": 10000000,
  "paid_until": "2027-01-15T00:00:00.000Z",
  "models": ["gemini-4-neon", "claude-fable-5-2", "gpt-6.3-astra"]
}
```

From `brainsnn-r3f-app/`, with the target database variable already configured:

```bash
node scripts/world-grace-admin.mjs credit /private/settled-invoice.json
```

The settled reference is globally unique. Repeating the identical record cannot
add allowance twice; conflicting details are rejected. Credit enables the paid
account, adds the purchased allowance, sets the explicit model list and preserves
the later of the existing and supplied paid expiry. A client-facing HTTP route
cannot create credit. A new credit operation can re-enable an account previously
held by the operator, so confirm that resumption is intended.

## Owner delegation and run endpoints

An existing workspace administrator with `project:read`, `project:write` and
`keys:manage` delegates the project's AI review authority. The owner chooses the
paid models, their order, the per-run budget, batch/attempt limits, expiry and
provider retention acceptance. The UI's default model selection is Gemini and
OpenAI; adding Fable requires its separate acceptance.

| Method and path | Purpose |
| --- | --- |
| `GET /api/world/v1/grace/projects/{projectId}` | Read account, delegation, catalog and the 20 most recent runs. |
| `POST /api/world/v1/grace/projects/{projectId}/policy` | Admin-only, versioned delegation update. |
| `POST /api/world/v1/grace/projects/{projectId}/runs` | Request a bounded review with project read/write permission. |

Use the existing project bearer credential and a stable `Idempotency-Key` for
mutations. The policy version is independent from the project version. A first
policy uses `expected_policy_version: 0`; later edits use its current version.
For example, this delegates at most USD 1 per run and permits three attempts:

```json
{
  "expected_policy_version": 0,
  "enabled": true,
  "model_ids": ["gemini-4-neon", "claude-fable-5-2", "gpt-6.3-astra"],
  "max_attempts": 3,
  "max_changes": 8,
  "max_run_microusd": 1000000,
  "expires_at": "2027-01-15T00:00:00.000Z",
  "accept_anthropic_retention": true
}
```

Retention acceptance is an owner decision; the example's `true` does not supply
that consent. A run body has exactly `expected_version` and `goal`:

```json
{"expected_version": 12, "goal": "Review pending changes against their confirmed source evidence."}
```

The SDK exposes `getGrace`, `setGracePolicy` and `runGrace` through
[`projects-client.mjs`](../brainsnn-r3f-app/public/world/projects-client.mjs).
Use `prepareMutation` to preserve the exact body and key if a network result is
ambiguous. Reading the current status or explicitly retrying that same prepared
request observes the existing run; it does not authorize another set of paid
attempts. A changed body requires a new intent and key. Stale-version conflicts
are shown to the caller without silently refreshing authority.

## Holds, timeouts and reconciliation

Reservations are an allowance hold, not a declaration that the provider billed
the maximum. `charged_microusd` records validated actual usage;
`uncertain_microusd` identifies usage that must remain held. Missing or malformed
usage, a timeout, a network failure or an untrusted response identity cannot be
treated as a free request. A known billed refusal, truncation or invalid decision
still settles its actual usage.

The adapter sends each native HTTP attempt once. A service-level fallback is a
separate attempt within the already reserved plan, and may itself incur cost.
Idempotency prevents a client retry or a service restart from silently launching
the same run again. An interrupted process leaves its reservation durable; it
does not replay uncertain provider calls on startup. A successful later fallback
can complete the review while an earlier uncertain charge remains held.

To stop further paid calls and AI review application for a workspace:

```bash
node scripts/world-grace-admin.mjs hold tenant_replace_with_real_id
```

A hold does not erase an in-flight provider charge. Settling already incurred
usage remains necessary. Disabling the project's policy similarly removes its
review delegation.

Every running receipt has an `execution_deadline` set to **180 seconds after the
run begins**. The service reserves 30 seconds of remaining execution time before
starting another provider call; its native adapter deadline is 25 seconds.
Persisted run status and deadline checks fence later attempts and application.
Operator reconciliation of an interrupted `running` task is rejected before its
execution deadline. After that deadline, inspect the provider billing records
before releasing its hold. Expiry alone never proves the charge was zero.

For a finished run, `actual_microusd` below is the verified charge for its
**uncertain attempts only**, excluding usage already in `charged_microusd`. For
an interrupted running run, it is the verified total charge against the whole
unsettled reservation. The value must fit the held allowance.

```json
{
  "tenant_id": "tenant_replace_with_real_id",
  "run_id": "grun_replace_with_real_id",
  "actual_microusd": 1234,
  "reference": "verified-provider-invoice-example-001"
}
```

```bash
node scripts/world-grace-admin.mjs reconcile /private/provider-reconciliation.json
```

Reconciliation settles that actual amount and releases the rest of the held
allowance. Repeating identical reconciliation details is harmless; conflicting
details are rejected. The reconciliation record cannot apply a review from an
interrupted worker. A project with a running run or unresolved usage cannot be
deleted, preserving the records needed to settle the account.

## Validation and activation

The isolated [Grace workflow](../.github/workflows/grace-autonomy.yml) runs native
provider protocol tests, the authenticated service/ledger tests on both PGlite
and a disposable PostgreSQL service, SDK/UI contracts, the 45 cloud-policy
Python tests, and a real Chromium browser fixture. The browser gate covers paid
access, Fable opt-in, policy saves, review receipts, project refresh, visible human
exceptions, same-key retry, mobile layout and disconnect cancellation. Provider
transports are fixtures; no live external provider key or paid inference is used.
PostgreSQL coverage exercises the multi-connection reservation and authority
paths that PGlite serializes through one connection.

Local commands from the repository root, after installing app dependencies:

```bash
npm ci --prefix brainsnn-r3f-app --no-audit --no-fund
node --test tests/world/grace-providers.test.mjs tests/world/grace-project-client.test.mjs
node --test tests/world/grace-project-service.test.mjs
python -m unittest discover -s tests/cloud_policy -p 'test_*.py' -v
```

The browser fixture starts its own local HTTP server and requires only a
Playwright Chromium shell, with no app build or paid provider account:

```bash
npm exec --prefix brainsnn-r3f-app -- playwright install --with-deps chromium --only-shell
node tests/world/grace-browser-smoke.mjs
```

Set `WORLD_PROJECT_TEST_DATABASE_URL` to a **disposable** PostgreSQL database to
run the same service tests against PostgreSQL; otherwise the helper uses PGlite.
These tests create tenants and project records. Never point this test variable
at production.

Live activation requires the production database and named client credentials,
an actually settled payment recorded by the operator, the owner's current
project delegation and privacy acceptance, and valid production provider keys
with access to the selected models. Source code, fixtures and a green CI run do
not establish those production conditions or demonstrate a physical robot result.

## CRUMB continuity in delegated reviews

The project service remains authoritative. For each model-backed review,
Grace builds one CRUMB v1.4 handoff from the project ID, record version,
evidence and goal digest, ordered pending change IDs, policy version and expiry.
The server stores the handoff with the reservation before sending any model
request. It uses the same record across the bounded fallback sequence, and
includes the added input and schema when calculating the reservation.

Each reply must return the handoff's principal, scope, mission, revision, rule
and reason. The service takes model identity from the verified provider
adapter, the evidence digest from the response, and steps from its actual
change decisions. It evaluates those values against the saved handoff and
current delegation, then checks the individual decisions and their supporting
evidence. An incompatible attempt is billed for its real usage and cannot apply
changes. Further attempts remain subject to the original policy and budget.
An unresolved result escalates. The review receipt and project UI show each
returned proposal's continuity result separately from final application.

A match alone grants no authority. The transaction rechecks the stored handoff,
project version, key, policy, account and provider before applying a review.
After an interruption, retrieve the existing receipt by its original request
key. Never recover paid work by replaying an old command. Interrupted billing
still requires reconciliation. The public hotel file cannot initiate a paid
review or authorize a task.

### Hotel exercise and local models

In the fictional public MCP replay, call `replay_hotel` with
`{"successor":{"model":"anthropic","robot":"keenon","route":"detour"}}`.
The conventional plan status describes the original plan. Inspect
`continuity.acceptedForReview` separately. A shortcut, an incompatible
profile, a fault or a changed exercise returns no handoff. Only the original
hotel exercise is supported. The named provider replies and robot profiles in
the browser and MCP are simulated. There is no new tool on a private link.

For the optional CPU test, install `node-llama-cpp@3.22.4` in a separate
working folder, supply at least two different local GGUF files and run from
that folder. No new application dependency or hosted account is needed.

```sh
node /path/to/the-brain/tests/world/hotel-model-continuity.mjs *.gguf > results.json
```

Each model gets a fresh context and a single delegated choice, the middle
step of the decoded route. Output grammar allows direct, detour or hold.
Grace independently checks each proposal on the simulated floor. The script
compares model and profile transfers using the recorded outputs. It fails
on an incorrect gate result or fewer than two qualifying models. The exercise
tests route retention only. It cannot establish general reasoning, real
manufacturer capabilities, clearance, field readiness or safety.

The shared module in `public/continuity/successor.mjs` is a byte-identical
copy of XioAISolutions/crumb-format's `continuity/successor.mjs` at
`66be2cb5ad782723fb5849af9aa902bb0dcf2ea4`. Keep the MIT license alongside
it. Refresh the matching XIO Connect module and hotel fixtures together.

[Recorded hotel trial, December 22](grace-hotel-model-results.json) used these
Q4_K_M GGUF files on CPU. Full file fingerprints and individual checks are in
the receipt. Each input was tested once per model in an independent context.
The small examples in the prompt and route grammar constrain this task.

| File | Model | Clear | After closure |
| --- | --- | --- | --- |
| qwen.gguf | Qwen2.5 0.5B Instruct | direct | direct, rejected |
| smol.gguf | SmolLM2 360M Instruct | direct | direct, rejected |
| qwen15.gguf | Qwen2.5 1.5B Instruct | direct | detour |
| smol17.gguf | SmolLM2 1.7B Instruct | direct | detour |

Across 12 directional model pairs and three simulated profile switches, the
36 combinations reused eight model responses. All old handoffs failed after
the cart arrived. With the new handoff, 12 combinations qualified for review,
12 failed the simulated equipment limits, and another 12 retained the closed
route on an otherwise compatible profile. No external action was taken.
