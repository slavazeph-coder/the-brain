# Robot plan evidence and usage

The [ledger](../robotics/intelligence/ledger.py) keeps scene revisions, proposal receipts, operator reports and estimated usage in one private SQLite file. Any client with the current tenant key can read and append records across that tenant. Sites do not have separate access controls. Keep different customers in separate tenants.

## Run a local pilot

From the repository root on a trusted Linux host, install the service dependencies and create a private directory. The first command that provisions a tenant returns its credential once. Capture it directly in a secret manager or a temporary shell variable. Use that credential as the Bearer token for the private API.

```bash
python -m pip install -r robotics/intelligence/requirements.txt
install -d -m 700 "$HOME/.local/share/brainsnn-intelligence"
BRAINSNN_API_KEY="$(python -m robotics.intelligence provision workshop --cap-microusd 1000000)"
python -m robotics.intelligence serve --price-microusd 1000
```

This example sets a lifetime test budget of US$1.00 and assigns US$0.001 to each committed proposal. Both amounts default to zero. A free proposal still appears in usage. These figures are operator estimates. Default usage reports are estimates. They do not initiate a payment or issue a tax invoice. [Optional Stripe Checkout](intelligence-billing.md) can add prepaid credits when configured. A billing hold pauses new proposals, with `billing_review_required` in the usage response.

Use `python -m robotics.intelligence rotate workshop` to replace the active credential, or `python -m robotics.intelligence revoke workshop` to disable it. Rotation can restore access after revocation. Keep the new credential private. These operations invalidate outstanding reservations and leave all settled usage and history intact. A request already sent to a remote provider may finish there.

For direct operator access, instantiate `Ledger(path)` against the same local file. Call `set_cap("workshop", expected_cap_microusd=1000000, cap_microusd=2000000)` to change a budget. The update must match the current cap and cover all spent and reserved amounts. Call `close()` when done. Administrative operations require local database access.

## Retry and accounting rules

- Supply a fresh `Idempotency-Key` for each new site revision, proposal and report. Keep it unchanged on retries. Each tenant has a separate key namespace for each of these three operations. Keys accept 1–128 letters, digits, dots, underscores, colons or hyphens.
- Create a site with `expected_revision=0`. To change it, supply its latest revision. A repeated write returns the original receipt, which can have `current=false`. A proposal must target the latest site revision, even on a retry.
- The ledger reserves the full configured price before calling the engine. The engine runs outside the database lock. The ledger checks the credential, site revision and ten-minute reservation again before committing. A failed final observation check rolls back the transaction. Server clocks must be accurate.
- A returned negative result, such as a blocked route, counts as one completed proposal. Engine exceptions and rejected transactions have zero settled cost. A lost HTTP response can still correspond to a committed record. Retry the same request and key to retrieve that record without a second charge. A reused key with changed inputs returns `409 idempotency_conflict`. An identical request already running returns `409 plan_pending`. An exhausted budget returns `429 budget_exceeded`.
- After a process interruption, a reservation expires automatically. An expired attempt cannot settle or cancel a replacement. The accounting guarantee covers the local ledger only. A retry may repeat external inference if a provider responded before a local interruption.
- `GET /v1/usage` returns lifetime totals, active reservations and the top 100 model and robot labels by estimated spend, with truncation flags. `GET /v1/usage.csv?after=0&limit=1000` returns a page in settlement order. Continue with the last row's tenant-local sequence until only the header remains. One US dollar equals 1,000,000 micro-USD. Prices, caps and sequence cursors use nonnegative integers up to 2⁵³−1.

## Compare recent plans across sites

Use `brain.fleet()` or `GET /v1/fleet?limit=50` for one tenant snapshot. Each group describes a site, current revision, robot profile and requested model. A profile may represent many devices. The endpoint counts settled plans once, including a retried plan only once. It reads newest first, stopping at the requested limit (1–100, default 50) or 8 MiB of stored results. Check `truncated` for older plans outside the window. The window includes outdated plans in `scanned_plans`. They count towards `stale_excluded` and contribute nothing to the groups.

- `simulation` counts the service's original pass or failure when it performed a check. A changed scene observation or a proposal awaiting a LIBERO rollout counts as `unchecked`.
- `operator_reported` keeps the latest valid status per plan per declared source among its newest 16 reports. One plan may contribute to each of the simulation, operator and field categories. Never add the three as separate trials. Missing entries have no qualifying report within the window. Check `plans_with_truncated_reports` in each group for plans with more than 16 reports. A declared field success remains unverified.
- `robot.record()` fetches the original plan before submitting a report. It checks the site, robot, revision, model and receipt digests. Reports can still be attached to an older revision and inspected in site history.

## Evidence and retention

`GET /v1/sites/{site_id}/history` lists the latest 20 proposals by default, up to 100. Each entry includes the number of reports, the three most recent reports and whether its scene revision is current. Late reports are attached to the original proposal. A claimed field result remains operator-reported. It cannot verify physical execution. Historical plans are available through `GET /v1/plans/{plan_id}`.

The database stores a SHA-256 digest of the validated request. It does not retain a separate copy of the request body. Full scene revisions, result data and report text are retained, including any inputs echoed in those fields. A credential is generated from 32 random bytes. Only its digest and the digests of idempotency keys are stored. Keep credentials out of scene and report data.

Digest inputs are UTF-8 JSON, sorted by object key with compact separators, literal Unicode and finite numbers. The ledger limits nesting to 32 levels and 200,000 values, with separate byte caps of 2 MiB for a scene, 8 MiB for a request, 4 MiB for a result and 16 KiB for a report. The HTTP layer can impose tighter limits.

The database file must have owner-only permissions. SQL triggers reject ordinary updates and deletions of evidence. Digest checks detect changed scene, result or report text when loaded. A person with administrative access to the database can alter the file and hashes. For sensitive sites, use encrypted local storage, protected backups and an explicit retention policy. There is no automatic evidence deletion or replicated failover. Keep this service private.

Run the [transaction and concurrency tests](../tests/intelligence/test_ledger.py) with `python -m pytest -q tests/intelligence/test_ledger.py`.
