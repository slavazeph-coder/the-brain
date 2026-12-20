# BrainSNN operations crew

The operations crew compares bounded equipment scenarios, runs a fixed set of
specialist checks and records a policy decision. It uses BrainSNN's existing
operations simulator through the same local engine package and private project
API as the spatial engine. Its request and receipt have their own schemas.

Execution is deterministic: six specialists each perform five defined checks.
These are thirty software checks with retained evidence. The request chooses
equipment alternatives and a decision policy. The crew runs the supported simulations, evaluates their
results against that policy and exports reviewable files. It makes no paid model
call, sends no message, places no order and issues no equipment command.

## Supported scope

The crew accepts the existing `brainsnn.operations-scenario/v1` warehouse or
service-delivery templates. The warehouse model represents pallet shuttle
storage, shared tracks, finite buffers, lifts, handling and an entry/exit
station. The delivery template reuses those resources for a bounded authored
delivery operation. Neither template is a general manufacturing process graph.

Every comparison retains one baseline, one to three candidate scenarios and one
to three distinct random seeds. The same demand and reporting window are used
for the paired baseline/candidate simulations. Candidates retain their declared
equipment, geometry, costs, closures and parameter-source records. Their results
are simulated operational outcomes, not measured production throughput.

| Limit | Crew contract |
| --- | --- |
| Entire request | 1 MiB of UTF-8 JSON; the hosted envelope must also fit within 1 MiB |
| Candidate scenarios | 1–3 |
| Distinct seeds | 1–3 integers between 0 and 2,147,483,647 |
| Jobs per scenario | At most 100 |
| Observation CSV | At most 128 KiB and 500 rows |
| Engine receipt | At most 4 MiB |
| Hosted response | At most 5 MiB |

The existing scenario limits on lanes, levels, storage positions, equipment,
service times and closures also apply. See [the operations simulator
guide](world-operations.md) for the modelling rules and their physical limits.

## The thirty specialist checks

Every receipt contains the following fixed checks. Each has its own identifier,
status, finding, typed metrics and references to retained input, simulation or
observation hashes. The specialists share the actual simulator results.

| Specialist | Five checks |
| --- | --- |
| Planning | Same workload and horizon; target in every repeat; range across repeats; unfinished work; policy decision. |
| Procurement | Entered equipment capital cost; incremental cost; policy currency; cost and change limits; non-dominated cost/throughput/backlog alternatives. |
| Production | Paired throughput change; accumulated resource waiting; productive and blocked occupancy; completed-job lead times; simulated nonprogress. |
| Quality | Declared parameter provenance; observation coverage; paired timing errors; calibration-data reuse; observed completion and unfinished work. |
| Maintenance | Entered resource closures; outage experiment binding; outage throughput impact; outage backlog impact; outage nonprogress. |
| Logistics | Job conservation; loaded travel; empty repositioning; finite-buffer pressure; reviewed-space footprint fit. |

`computed` means the named check produced its metrics. `blocked` records a
failed target, policy, coverage or progress condition. `unavailable` means the
request does not supply the evidence or experiment needed for that check.
These states are retained even when another check succeeds.

Resource waiting and occupancy are descriptive pressure measures. Lead-time
statistics cover completed jobs and are accompanied by unfinished counts. The
range across seeds describes the chosen repeats; it is not a statistical
confidence interval. The cost/throughput comparison considers only the supplied
alternatives and entered equipment costs.

## How selection works

A candidate meets the target only when its minimum throughput across all
requested seeds reaches the target and none of those runs deadlocks. Its policy
check then evaluates the currency, total capital cost, additional capital cost,
number of changed fields, allowed change paths and absolute lift/shuttle count
changes. Among eligible alternatives, the lowest entered equipment cost ranks
first; throughput, unfinished work and original order resolve the remaining
ties.

The supported change paths cover rack dimensions and movement type, fleet
counts, travel speeds, service times, buffers, entered equipment costs, closure
intervals and reviewed-space offsets. The capability descriptor and OpenAPI
contract list each allowed path. Demand, inventory and the reporting horizon
must match across the baseline and every candidate. No currency conversion is
performed.

| Receipt status | Meaning |
| --- | --- |
| `selected` | At least one candidate meets the target and policy, and the policy mode is `select-within-limits`. Its ID is recorded as the selected simulated configuration. |
| `hold` | A target-feasible candidate exceeds the policy, or policy mode is `recommend-only`. An eligible recommendation can be recorded without selecting it. |
| `no_feasible_option` | No supplied candidate meets the target in every repeat without deadlock. |

**Selection covers the entered simulation target, currency, capital and change
policy.** Observed-data quality is reported separately and does not become an
automatic field qualification gate. A receipt can select a simulated option
while observation checks or reviewed-site fit remain unavailable. The named
owner is retained with the decision. The crew does not authenticate that person’s
identity or contact them; hosted project access records the authenticated actor separately.

## Request and source identity

Use `brainsnn.operations-crew.request.v1` with operation `compare-and-review`:

| Field | Meaning |
| --- | --- |
| `input.baseline` | The existing normalized operations scenario used as the baseline. |
| `input.candidates` | The bounded alternatives to simulate and review. |
| `input.seeds` | The distinct seeds shared by the paired simulations. |
| `input.target.minimumThroughputPerHour` | The declared simulated-throughput target. |
| `input.policy` | Selection mode, currency, cost limits and permitted parameter changes. |
| `input.owner` | The named owner recorded with the decision; recording a name sends no notification. |
| `input.observations` | Optional candidate/seed-specific completed-job observations and a declared reference. |
| `input.outage` | Optional candidate/resource-specific closure interval to simulate. |
| `acquisition.source` | A name, `kind: "input-json"` and the SHA-256 of canonical `request.input`. |

The input source uses the same canonical JSON function as the spatial engine:
`spatialEngineCanonical(request.input)`. Retain exactly those UTF-8 bytes, without
an added newline. `spatialEngineHash(request.input)` computes their SHA-256.
Ordinary Python JSON serialization does not substitute for this JavaScript
canonicalization, especially for numeric formatting.

The local engine verifies the input digest. Hosted execution additionally checks
that it matches a retained source listed in the same private project. Hashes
bind the calculation to supplied bytes; they do not authenticate a factory,
equipment specification, measured observation or financial estimate.

## Run locally

From the repository root with Node 22.6 or newer:

```js
import {
  sampleOperationsCrewRequest,
  runOperationsCrew,
  verifyOperationsCrewReceipt,
} from './brainsnn-r3f-app/public/world/operations-crew.mjs';

const request = sampleOperationsCrewRequest();
const receipt = runOperationsCrew(request);
verifyOperationsCrewReceipt(receipt, { request });
console.log(receipt.status, receipt.decision, receipt.artifacts);
```

The example is explicitly authored. It requires no project credential and makes
no network request. Use the verifier before relying on downloaded artifact
bytes. Verification establishes internal consistency with the request and
receipt; it does not establish real-site accuracy.

To save a request and its exact canonical input source for a later project run:

```sh
node --input-type=module - <<'JS'
import { writeFile } from 'node:fs/promises';
import { sampleOperationsCrewRequest } from './brainsnn-r3f-app/public/world/operations-crew.mjs';
import { spatialEngineCanonical } from './brainsnn-r3f-app/public/world/spatial-engine.mjs';

const request = sampleOperationsCrewRequest();
await writeFile('operations-request.json', JSON.stringify(request, null, 2), { flag: 'wx' });
await writeFile('operations-source.json', spatialEngineCanonical(request.input), { flag: 'wx' });
JS
```

The command creates new files and refuses to overwrite existing ones. Retain
`operations-source.json` as the project source; submit the full request from
`operations-request.json` through the engine endpoint.

The local operations CLI also accepts `crew-example`, `crew` and `crew-verify`.
The verification command accepts a UTF-8 JSON envelope up to 6 MiB containing
`receipt` and optional `request`; the separate 4 MiB receipt and 1 MiB request
limits still apply. Invalid UTF-8 is rejected.

## Retained results and exported artifacts

The receipt retains the validated original `request`, ranking, decision,
30 checks, optional observation/outage reports, qualifications, evidence
references and artifact bytes. Its `inputSha256`, `requestSha256`,
`resultSha256`, `manifestSha256` and `receiptSha256` bind those components. The
`crew_` receipt identifier derives from the receipt digest.

| Artifact | Contents |
| --- | --- |
| `candidate-N.study.json` | A compact reproducible study for that baseline/candidate pair, with its source and report hashes. Reopening uses the existing simulator and checks the reproduced report. |
| `candidate-N.metrics.csv` | Per-seed baseline and candidate metrics, including completed and unfinished work. |
| `candidate-N.resources.csv` | Per-resource capacity, occupancy, queue and availability results from the simulated runs. |
| `candidate-N.jobs.csv` | Per-job baseline and candidate outcomes. |
| `outage.study.json`, `outage.metrics.csv`, `outage.resources.csv`, `outage.jobs.csv` | The same outputs for a requested candidate-versus-outage experiment. These files exist only when the request includes that experiment. |
| `observations.json` | The supplied observations, matched/missing/extra records and timing-error report, when observations are supplied. |
| `decision.json` | The exact decision, ranking and qualification record. |

Every artifact carries its media type, byte count and SHA-256, with the same
identity retained in the manifest. The default authored example has three
candidates and an outage experiment, producing 17 files. Adding observation
evidence produces an additional file. Full event traces remain reproducible
through the compact studies; they are not duplicated in the crew receipt.

`verifyOperationsCrewReceipt` checks the retained request, content hashes,
artifact bytes, the exact required artifact set and thirty supported check IDs,
check evidence references and policy calculations. It returns
`recomputed: false`: verification does not execute the simulator again or
authenticate who supplied the inputs. No receipt hash establishes purchase,
maintenance or hardware authority.

## Run in a private project

The crew uses the existing engine routes:

```text
GET  /api/world/v1/engine/capabilities
POST /api/world/v1/engine/runs
GET  /api/world/v1/engine/runs/{run_id}
```

Capability discovery is public and adds an `operations_crew` descriptor. A run
uses the same four-field envelope as a spatial request:

```js
{
  project_id: project.id,
  expected_version: project.version,
  source_ids: [retainedSource.id],
  request: operationsRequest,
}
```

The POST requires `project:read` and `processing:write`; retrieval requires
`project:read` and `processing:read`. Retaining a new source uses the existing
project source API and its write scope. The current project version is required
for a fresh run. Keep the original body and `Idempotency-Key` after an uncertain
response; explicitly retrying that same intent retrieves the committed result
without another engine usage charge. A stale-version conflict requires a newly
prepared request against the refreshed project.

The HTTP wrapper remains `{kind: "spatial-engine-run", run, replayed?}` for both
engine families. Dispatch uses `request.schema`; the operations result inside
`run.result` has schema `brainsnn.operations-crew.receipt.v1` and engine identity
`{id: "brainsnn-operations-crew", version: "1.0.0"}`. Successful runs count once
as `processing_jobs_started` in the existing usage ledger. The operation does
not spend a prepaid model allowance or create an external-action entitlement.

## Python client

Use `Engine` with a provisioned `bsk_` project credential. The separate `Brain`
robot client and its `bsnn_` credentials retain their existing interface.
Prepare the request and canonical source bytes with the JavaScript helper, and
retain the source through the project API before this call:

```python
import json
import os
from brainsnn import Engine

with open('operations-request.json', encoding='utf-8') as stream:
    request = json.load(stream)

with Engine(api_key=os.environ['WORLD_PROJECT_API_KEY']) as engine:
    pending = engine.prepare_run(
        os.environ['WORLD_PROJECT_ID'],
        expected_version=int(os.environ['WORLD_PROJECT_VERSION']),
        source_ids=[os.environ['WORLD_SOURCE_ID']],
        request=request,
    )
    response = pending.run()
    saved = engine.get_run(response['run']['id'])
    print(saved['run']['result']['status'])
```

`prepare_run` freezes the serialized request, idempotency key and expected
receipt identity. Editing the original dictionary cannot change an explicit
retry. The client rejects a spatial receipt returned for an operations request,
or an operations receipt returned for a spatial request. Retrieval accepts only
the known schema, engine ID and engine version combinations. It does not rerun
the JavaScript integrity verifier; use that verifier for artifact verification.

## Evidence and action boundaries

Completed-job observations, when provided, are compared with a specified
candidate and seed through the existing observation validator. Missing or
unmatched records and timing errors remain visible. A reference supplied by an
operator is not proof of independent validation. Without observations, the
four observation-dependent quality checks remain unavailable. Simulated
throughput does not substitute for measured performance.

An optional outage supplies an explicit candidate, resource and closure
interval for another simulated comparison. Without an outage request, no
outage result is inferred. This does not estimate equipment failure rates or
prove real recovery behavior.

The decision can select an eligible simulated alternative within a declared
policy, retain a recommendation for review, or report that no feasible option
was found among the supplied candidates. Selection grants no dispatch,
purchase, maintenance or deployment authority. Changing equipment, demand,
policy or evidence produces a new request and requires a new calculation.

Paid Grace remains the existing project delegation path, with its own provider
configuration, tenant entitlement, prepaid allowance and review policy. The
operations crew does not call Grace automatically or claim that a human has
reviewed its receipt. The existing escalation rules govern any separately
requested delegated review.

This implementation uses BrainSNN's existing simulator and first-party checks.
No vendor agent implementation, vendor model weights or vendor license was
imported to create the crew. The count of specialist checks describes this
implementation; it does not establish parity with another product's internal
agents or manufacturing coverage.

## Contract and verification

The full request/receipt alternatives are in
[`spatial-engine.openapi.json`](../brainsnn-r3f-app/public/world/spatial-engine.openapi.json).
The existing spatial request remains a separate strict branch of that contract.

The Python transport and receipt-family checks run over real loopback HTTP:

```sh
python -m unittest tests.world.test_spatial_engine_sdk -v
```

These checks verify software contracts. A successful software run or selected
candidate does not establish field accuracy, independent site qualification,
equipment safety or authority to act on the real operation.
