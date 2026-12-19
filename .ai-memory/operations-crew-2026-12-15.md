---
type: project
description: Source-bound operations checks, policy selection and engine delivery
---

# Operations Crew — December 15, 2026

The user added https://lnkd.in/p/ghfSEqxB and requested a build while the Spatial Engine/Nav2 release was in CI. The public reference is Eren Duygun's synthetic manufacturing demonstration with thirty Claude Code runs across six departments. It does not provide a verified public source/data/license release. BrainSNN independently implements the useful coordination pattern using its existing operations simulator and evidence exports; it does not reproduce the author's thirty model runs or claimed plant results.

## Actual implementation

`public/world/operations-crew.mjs` uses `createBundle`, the actual discrete-event simulator, observation comparison and existing study/table exports. Five computed checks in each of planning, procurement, production, quality, maintenance and logistics share frozen input and simulation output. The source hash covers baseline, candidates, seeds, policy, target, owner and any observation/outage inputs. Missing observations and unavailable maintenance evidence are explicit.

The default authored example compares one, two and three lifts. Selection minimizes entered equipment capital cost among alternatives meeting the throughput target in every simulated repeat without deadlock, then applies currency, total/additional capital, changed-field, lift and shuttle limits. `recommend-only` and over-policy outcomes hold. This is a local simulated selection, not an ERP/MES write, work order, purchase or equipment command. Quality observations are reported separately from that simulation-selection policy. A named owner is input metadata; authenticated hosted actors remain recorded by the project service.

Request and receipt schemas are `brainsnn.operations-crew.request.v1` and `brainsnn.operations-crew.receipt.v1`. Limits: one MiB request, four MiB receipt, three candidates, three seeds, one hundred jobs per scenario, and the existing eight-second hosted/browser worker deadline. The separate spatial-engine v1 core contract remains available.

## Delivery

- `/world/operations-crew.html`: responsive workbench, cancellable actual worker, six expandable department groups, ranked decision, actual downloads and receipt import/verification.
- Existing `POST /api/world/v1/engine/runs` and GET run routes dispatch the new schema through the same scoped credentials, retained sources, immutable idempotency intent and atomic usage ledger. Public capabilities describe the extension.
- Engine SDK 1.1 adds the new core and schema dispatch. CLI: `sample-operations`, `run`, `verify`, `export`. Original spatial exports are preserved.
- Python Engine binds each submitted request family to its exact expected receipt/engine identity. GET accepts only known pairs.
- MCP tools: `brain_operations_crew_example`, `brain_operations_crew`, `brain_operations_crew_verify`; the existing local operations CLI exposes corresponding commands.

Paid Grace remains an optional interpretation/review layer through existing paid delegation and provider controls. These thirty tasks are explicitly deterministic tool checks, with zero model calls. They do not diagnose bearing spectra, inspect solder images, import live ERP/MES systems or establish field performance.

## Validation and qualification

The Spatial Engine workflow runs core/package contracts, source-bound HTTP/ledger checks on PGlite and PostgreSQL 17, Python SDK checks, production build, existing Nav2/engine browser gates and the new strict Operations Crew desktop/phone gate. The UI's downloaded selected study must reopen through the existing simulator, and tampered receipts must fail. The release task records the final combined CI and deployment outcome; local browser installation remains unavailable, so do not infer a browser pass from worker-only tests.


Local qualification completed before the combined release: 17 crew contracts, the actual downloaded package parity/CLI/export test, 11 source-bound engine HTTP tests, 11 Python HTTP tests, 1,185 application tests, 73 analysis tests, MCP smoke, TypeScript and the production build passed. Strict OpenAPI schemas validated 24 real payload cases and rejected the malformed-request/receipt cases. Receipt verification now requires the exact artifact set and all thirty supported check IDs; an independent review reran and rejected both resealed omission/substitution attacks.

The actual compiled production server (`dist/server.cjs`, SHA-256 `43a55af43c279d1abcc55b4fbd2c65c588157a933ae0d0505e3a9b2f161c2fc1`) ran the unmodified ESM worker and returned the authored selected plan, thirty checks and seventeen artifacts. Retrieval and exact retry survived a server process restart with one processing usage entry. Only `pg.Pool` was adapted to isolated on-disk PGlite; provider keys were absent and external fetch attempts were zero.

The original Spatial Engine head passed eighteen of nineteen workflows. Its World Builder failure was Object Studio's default five-second assertion timeout while its existing forty-five-second worker was still running. The simulation-result and replay waits now use a bounded fifty-second allowance; result, physics and report assertions are preserved. Operations Crew and that correction are consolidated into PR #424 for a new complete CI run, retaining #423 ancestry. Do not infer a final merge or deployment from these local results.

The local operations CLI retains Buffer chunks, counts UTF-8 bytes and rejects invalid decoding. Its verification envelope allows six MiB while retaining one/four MiB core request/receipt limits. Six actual subprocess regressions passed, including a split multibyte owner name and a real 2,645,664-byte generated receipt/request envelope.
