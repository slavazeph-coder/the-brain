# BrainSNN Robot Lab

Can the tool reach the print, clear the barrier and hold the load? The first example compares three geometric routes, then separately simulates grip on a standard block. An optional PiPER check estimates the reach of the tool point. The service has no hardware command endpoint.

## Try five recorded runs

The [Developer platform](../brainsnn-r3f-app/public/platform/index.html) links to **Robot lab**. Reproduce an offline copy with just Python.

```bash
python scripts/robot-lab-export.py --output output/BrainSNN-Robot-Lab.html
```

Open the exported HTML. Choose a run, move the timeline and switch between 3D and top views. Compare the failed straight path with the selected detour. Save JSON preserves the original numbers for [offline Grace review](intelligence-review.md). The offline file plays existing outcomes. A private service can compute new ones.

## Run a fresh trial

After installing the dependencies below, run `python -m robotics.intelligence trial` from the repository root. It starts a temporary loopback service with an isolated account, plans the five sample transfers through the SDK and rechecks each proposal. It shuts the service down and prints a link to a new interactive recording in `output/robot-lab/trial-*/`. The same folder contains a fleet summary and a usage CSV. Each trial uses a new directory. No persistent key, payment details, private site or remote model is needed.

To use the same disposable service from a Python program, call the SDK inside this context.

```python
from robotics.intelligence.trial import local_trial

with local_trial() as brain:
    print(brain.models())
    print(brain.fleet())
```

## Start a private lab

From the repository root on Linux with Python 3.12, run the following commands. Provision once per tenant and store the printed key securely.

```bash
python3.12 -m venv .venv
source .venv/bin/activate
python -m pip install -r robotics/intelligence/requirements.txt ./sdk/python
python -m robotics.intelligence provision workshop
python -m robotics.intelligence serve
```

Open [the local lab](http://127.0.0.1:8765/lab/) and select **Connect API**. Enter the printed key. Simulate creates the sample site only if it is absent. A recheck runs against the saved revision. The service stores its database under the operator's home directory. Use `--db PATH` before the command to select another private file. The optional SDK connects to this service with a separate key from the public World Projects API.

In a second shell, activate the environment. To exercise the complete [SDK example](../examples/robot_lab.py), read the key without echoing it.

```bash
source .venv/bin/activate
read -rs BRAINSNN_API_KEY
export BRAINSNN_API_KEY
python examples/robot_lab.py
```

## Plan and check a transfer

```python
from brainsnn import Brain
import os

brain = Brain(api_key=os.environ["BRAINSNN_API_KEY"])
robot = brain.connect(robot="tabletop", environment="print-cell")
site = robot.save_scene({
    "bounds": [0.6, 0.4, 0.4], "radius": 0.02,
    "pick": [0.15, 0.2, 0.04], "place": [0.45, 0.2, 0.04],
    "obstacles": [[0.25, 0.11, 0, 0.30, 0.29, 0.18]],
}, expected_revision=0)
plan = robot.plan("Move the print to the tray", revision=site["revision"],
                  start=[0.12, 0.10, 0.22], model="auto", controller="adaptive")
print(plan["result"]["reason"], plan["result"]["candidates"])
check = robot.simulate(plan)
print(check["passed"], check["recomputed"])
```

The service recognizes a small set of task labels. It uses the registered pick and place points. There is no free-form language understanding on the tabletop profile. The workspace uses metres, positive Z up and obstacles as min XYZ followed by max XYZ. Radius is the half-width of a conservative tool and payload cube.

An accepted candidate has one row per 50 ms of simulated time. A row holds XYZ and a grip state of 0 for open or 1 for closed. An obstructed route returns no actions. A failed grip or reach check can retain the geometric trajectory to explain the failure. Read the combined verdict and each underlying check. A returned trajectory never authorizes movement.

- [The planner](intelligence-planner.md) checks continuous clearance and speed. Auto evaluates direct, lift and detour. Select `learned` to test the [trained classifier](intelligence-learned.md) instead. Use `model="replay"` with `actions=[...]` to check another planner's proposal in the same frame.
- [The grip screen](intelligence-grasp.md) uses the existing native two-finger MuJoCo fixture. Set `controller` to `adaptive`, `fixed`, `feedback` or `snn`. Change `mass_kg` and `friction` to test the standard block. This is a separate four-second experiment with no path acceleration or print-specific geometry.
- To replan after a change of starting position, pass `reuse_grasp_from=plan["plan_id"]` with the original site revision, robot, grip controller, mass and friction. The service verifies fixture, source, model, task and engine version against an original trial, then reruns path checks. A failed grip stays failed. Reuse is explicit and recorded. The ordinary plan and simulation recheck always run a fresh grip trial when a path is available.
- For a [PiPER position check](intelligence-piper.md), use `brain.connect(robot="piper", environment="print-cell")` and supply `base_m=[0,0,0]` in the plan. The result includes `reach` for paths with actions. This model excludes PiPER-H, orientation, link collisions and physical calibration.
- For a [mobile route](intelligence-mobile.md), use a separate site with `robot="mobile"`. Save a grid or a BrainSNN Nav2 export. Call `robot.plan("navigate", revision=1, start=[0.75,1.25], goal=[2.75,1.25], radius_m=0.15)`. Unknown and occupied cells block travel. The [doorway recovery workflow](intelligence-doorway.md) can generate an IFC candidate without changing occupancy.

For the base PiPER, [compare independently recorded tool positions and interventions](intelligence-field.md) to the exact saved simulation using a calibrated frame. The offline check rejects PiPER-H and unsupported tools. It cannot dispatch motion or verify real-world task completion.

## Observations and site memory

A tabletop caller can attach an upright RGB PNG or JPEG as `frame` bytes. Provide a rectified overhead view of the entire work surface with one compact red pick marker and one compact blue place marker. The lower-left corner is the origin. Use 32 to 1024 pixels on each side and match the surface aspect ratio within 2%. The local check rejects ambiguous marks. If either centre differs from the stored XY position by more than half the envelope radius or 10 mm, whichever is smaller, the service returns `scene_changed` without actions. It also abstains if a pixel exceeds that tolerance. It does not detect new obstacles, infer depth, or calibrate a camera.

Frames require `captured_at_ms` from the acquisition clock in Unix milliseconds. The default maximum age is 3 seconds. `max_age_ms` accepts 1 to 30,000. Keep clocks synchronized. The service checks the declared time before inference and before persistence, including retries. A recorded result can be inspected later. Its old camera observation is never reused as proof of current visibility.

When a site changes, save the reviewed replacement against its current revision. Older plans remain inspectable. An outdated revision cannot be used for a new proposal or recheck. `robot.history()` includes the recent attempts and reported outcomes at the site across profiles. `robot.record(plan, status="failed", source="field", notes="...")` records an operator statement. Attach an evidence SHA-256 when available. Neither receipt hashes nor an operator's report prove physical performance. Use `brain.fleet()` for a [bounded view across sites](intelligence-ledger.md). Its simulation counts stay separate from operator reports, and it flags truncated data and excluded revisions.

## API and model providers

[OpenAPI](http://127.0.0.1:8765/openapi.json) is served locally. The CLI binds to loopback. All private requests require a bearer credential. Send a unique, stable `Idempotency-Key` on each mutation and use bounded JSON with a content length. The SDK supplies a key by default. Set it explicitly for retries across process restarts. An SDK transport error exposes the original key as `BrainError.idempotency_key`.

| Endpoint | Operation |
|---|---|
| GET /v1/health | Public service identity |
| GET /v1/models | Model and profile configuration, usage rate |
| POST or GET /v1/sites/{site_id} | Compare-and-swap revision or read a scene |
| GET /v1/sites/{site_id}/history | Proposals, freshness and outcome history |
| POST /v1/plans | Obtain a model-specific simulation receipt |
| GET /v1/plans/{plan_id} | Retrieve original result with current revision status |
| POST /v1/plans/{plan_id}/simulate | Check the stored path using its result SHA-256. No peer call or new usage charge. Empty paths return the original refusal. |
| POST /v1/plans/{plan_id}/outcomes | Append a reported result |
| GET /v1/fleet | Compare recent proposals across current site revisions, grouped by site, profile and model |
| GET /v1/usage or /v1/usage.csv | Read totals or paginated estimates |
| POST /v1/signup/start and /v1/signup/verify | Optional email verification and key issuance or replacement |
| POST /v1/billing/checkout | Optional authenticated one-time prepaid Checkout session |
| POST /v1/billing/webhook | Optional signed Stripe delivery |
| POST /v1/policy | Optional stateless geometry service with its own operator secret |

**Hybrid.** A second instance with `BRAINSNN_WORKER_TOKEN` enables the policy route for a dedicated operator credential of at least 32 characters. On the calling instance set `BRAINSNN_PEER_URL` and `BRAINSNN_PEER_TOKEN`. Use a distinct port and database for a local pair. The client accepts HTTPS origins or HTTP loopback. Keep the service private. Requests require `model="hybrid", share_geometry=True`. The peer receives geometry, start position and a nonce. Images, task text and project credentials stay local. The caller checks the response binding and independently tests the returned path. There is no automatic cloud fallback. The policy worker is unmetered and intended for a trusted backend.

**OpenPI.** The Panda LIBERO adapter reuses [Arena's existing pinned policy client](../robotics/arena/docs/arena-runtime-protocol.md) and metadata verification. Install the pinned OpenPI client in the service environment only when using this adapter. Keep the GPU server separate. Set `ARENA_CHECKPOINT_REVISION`, `ARENA_OPENPI_REVISION`, `ARENA_POLICY_URL` and optional `ARENA_POLICY_API_KEY` per Arena configuration. Use `robot="panda-libero"` with `{"kind":"libero","episode":"trial-1"}` as the site record. Supply `model="pi05"`, a task, two already-processed 224 × 224 RGB images as `agentview` and `wrist`, eight state values in the Arena order, the capture timestamp and explicit `share_observation=True`. The adapter exposes five seven-value LIBERO rows with `requires_libero_rollout`. These are a separate action space. A successful response has no tabletop verdict. The [OpenPI tests](intelligence-openpi.md) exercised the pinned client on a local WebSocket connection to a synthetic policy. A real model run requires the checkpoint and a compatible GPU.

## Accounts and hosting

The CLI starts with a zero plan rate. Email registration and Stripe payments are disabled by default. The lab displays the controls only when the service advertises them. The public recordings have no account access.

- [Email signup](intelligence-signup.md) issues a personal API key through a verified email challenge. In the service, select **Connect API** and **Get or replace an API key**. Store the key before connecting. Verifying a new code replaces the previous key for that account.
- [Optional Stripe Checkout](intelligence-billing.md) adds credit to the authenticated account only after a matching signed paid event. Test and live modes require separate databases. Test delivery and refunds before enabling live mode. No live transactions were made during development.
- [Fleet summary](intelligence-ledger.md) shows recent plans for current site revisions, grouping the simulation decisions separately from reports. Select **Refresh usage** after a payment. A billing hold pauses new plans. Each account has one key across all of its sites. World Projects credentials remain separate.

For a private HTTPS pilot, set `BRAINSNN_LAB_ORIGIN` to a canonical lower-case HTTPS origin such as `https://lab.example.com`, with no path, port or trailing slash. Use a dedicated host and a local reverse proxy forwarding to the loopback service. The proxy must preserve the canonical Host and overwrite forwarded headers with the actual client IP and HTTPS scheme. Only loopback is trusted. Set request and storage limits and keep the ledger on a persistent private volume. Validate access roles, monitoring, retention, deletion, backups and provider delivery separately before offering public access. The operator must configure external services. Running the trial never activates these endpoints.

## What was measured

| Test | Result |
|---|---|
| 352 synthetic geometry cases | Auto found 299 paths. The trained selector found 292. These exclude grasp and hardware. |
| 24 simulated grip stress cases | Fixed held 18, adaptive 17, original feedback and spiking controllers 4 each. |
| Simulated PiPER workshop route | 57 of 57 positions met a 1 mm solver tolerance. |
| Two authored doorway passes | One reviewable opening. Neither crossing was approved. |
| [Local HTTP benchmark](qualification/intelligence/loopback.json) | In 50 paired warm requests on one x86-64 CPU host, full planning with grip simulation took 189.33 ms median and 351.78 ms p95. Replanning with the verified original grip result took 10.76 ms median and 21.71 ms p95. |

The benchmark includes Python SDK serialization, localhost HTTP, validation, SQLite and result checks. It repeatedly uses one fixed scene and start position with new request IDs. It excludes camera processing, public network transit, GPU inference and hardware. It cannot establish a commercial latency advantage.

```bash
python -m pip install pytest==9.2.0 playwright==1.62.0
python -m playwright install chromium
python -m pytest -q tests/intelligence
python tests/intelligence/browser_smoke.py
python -m robotics.intelligence.benchmark --output output/loopback.json
(cd brainsnn-r3f-app/mcp-server && npm ci && npm run smoke -- --native-robot)
```

Generate new demonstration records with `python -m robotics.intelligence.examples` only when intentionally replacing the five original runs. Doorway tracking has a separate Python environment described in its guide.
