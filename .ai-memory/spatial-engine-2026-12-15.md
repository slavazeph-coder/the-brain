---
type: project
description: Shared spatial engine, tenant API, executable SDK and release boundaries
---

# Spatial Engine 1.0 — December 15, 2026

## Product and implementation

The user authorized finishing, building and merging BrainSNN into an engine that clients can use. The linked Blur Labs post concerns RAM 3 physics-conditioned reconstruction. No public RAM 3 API or redistributable model was available; this implementation independently exposes BrainSNN's existing first-party geometry and planning code. It includes no RAM 3 inference or weights.

`public/world/spatial-engine.mjs` is the shared, synchronous core. It accepts a bounded reviewed world or point/camera reconstruction with explicit acquisition, coordinate, unit and calibration declarations. It executes existing reconstruction-map, planning and USD code and returns source/request/result hashes, explicit qualification, actual downloadable artifacts and an independently verifiable integrity receipt. Hashes are not signatures or physical validation. Unreviewed reconstruction remains review-required. Unsupported exports are reported as omitted.

`/world/engine.html` runs that same core in a bounded browser worker and opens its result in the shared Workspace. The downloadable Node SDK contains the bundled core, project HTTP client, CLI, example and OpenAPI contract. The Python `Engine` client is separate from the existing robot `Brain` SDK. See `docs/world-spatial-engine.md`.

## Hosted API

- Public `GET /api/world/v1/engine/capabilities` does not initialize the database or send credentials.
- `POST /api/world/v1/engine/runs` accepts a project, exact version, retained source IDs and an engine request. It requires `project:read` and `processing:write` plus a stable idempotency key.
- `GET /api/world/v1/engine/runs/{id}` requires `project:read` and `processing:read` and the same tenant.
- The service binds the acquisition hash to a retained source and rechecks retained inline bytes. It does not prove that a supplied reconstruction was derived from those bytes.
- An isolated Node worker enforces an eight-second execution deadline and memory bound. Requests are at most 1 MiB, receipts at most 4 MiB, complete HTTP responses at most 5 MiB; there are four admitted requests. This is a bounded synchronous API, not the native capture job queue.
- Results, the idempotency record, audit event and one processing usage increment commit together. A replay performs no additional compute. Cancellation, failed validation and worker errors do not charge processing usage. Project deletion removes engine receipt payloads, including idempotency copies.
- The UI uses explicit cloud connection/run actions, stores no API key, preserves exact mutation bytes for ambiguous retries and clears credentials/results on disconnect or page exit.

## Capability boundaries

Optional local Python depth reprojection, registered RGB-D fusion and relative-constraint extraction retain their actual native entry points. They are not advertised as newly hosted execution. No physical accuracy, new native qualification, paid provider invocation, checkout or robot dispatch is implied. Paid Grace uses its existing delegation and prepaid allowance controls.

## Verification and release

The new required Spatial Engine workflow exercises the core, executable downloaded package, PGlite and PostgreSQL 17 HTTP transactions, Python loopback client and desktop/phone browser recovery. Main release invokes the same workflow. Local core, HTTP and SDK checks have passed; the final combined CI run and deployment must be recorded by the release task. Local Chromium installation was blocked by an upstream 403, so a browser pass must come from the strict CI gate.
