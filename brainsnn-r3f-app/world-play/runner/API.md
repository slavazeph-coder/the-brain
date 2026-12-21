# BrainSNN Edge API and Python SDK

A robot-side application can validate the exact file exported by the game, replay a plan in virtual time, inspect telemetry and request cancellation. A surveyed mission can also enter a local review inbox. **Game missions stay offline. The HTTP service has no route to authorize or start physical motion.** A separate on-site operator process can dispatch reviewed goals to ROS 2 Jazzy / Nav2.

[OpenAPI 3.1](openapi.json) · [Robot setup and local review](README.md) · [Python client](brainsnn.py) · [Runnable example](example.py)

## Try it with one command

Run `python3 try_sdk.py mission.json --trace first-run.json` for your exported mission. Omit `mission.json` to replay the bundled sample instead. The tool uses a temporary service, random port and throwaway credential. The trace can be opened in BrainSNN World under **API & SDK → Open trace**.

## Run a game mission

Use Linux with Python 3.10+ in the unpacked runner directory. Offline operation uses the standard library. No ROS installation, network access or robot is required. Run the following in one shell so the service and example inherit the same token.

```sh
umask 077
export BRAINSNN_TOKEN="$(python3 -c 'import secrets; print(secrets.token_hex(32))')"
python3 edge_api.py &
edge_pid=$!
```

Once the listening address appears, run the included First Delivery export or substitute an unmodified file downloaded from the game.

```sh
python3 example.py delivery.json
python3 example.py sample.json --key multi-goal-01
python3 -m unittest -q
```

The example prints the validation result, replay key, job and ordered events. Each run gets a new key unless you supply one. The second example visits two goals. To finish the offline session, stop the service and discard the token.

```sh
kill -TERM "$edge_pid"
wait "$edge_pid"
unset BRAINSNN_TOKEN
```

For an alternate port use `--port 18765` with both commands and `Client(port=18765)` in Python. State defaults to `~/.local/state/brainsnn-edge`. Set `BRAINSNN_STATE` to a private, operator-owned local folder with mode 0700 before starting the API and operator tools to override it. Use one directory, service and operator per robot. The same service can retain jobs across restarts. Rotation of the bearer token does not erase state.

## Embed in a Python application

Copy `brainsnn.py` beside your application or add the runner directory to your module search path. Run with the same securely provisioned `BRAINSNN_TOKEN` as the local service.

```python
from pathlib import Path
from brainsnn import Client

api = Client()
raw = Path("delivery.json").read_bytes()
plan = api.validate(raw)
print(plan["distance_m"], plan["goals"], plan["sha256"])

# Persist the key with your task before the first submission.
job = api.replay(raw, key="work-order-481-attempt-1")
result = api.wait(job["id"], timeout=60)
cursor = 0
while cursor < result["last_seq"]:
    page = api.events(job["id"], after=cursor, history=True)
    if page["truncated"]:
        print("Gap in local telemetry")
    for event in page["events"]:
        if event["event"] == "arrived":
            print(event["goal"], event["xy"])
    cursor = page["next"]
print(result["status"], result["error"])
```

`api.health()` checks the HTTP service. `api.status(id)` returns the latest job snapshot. `api.wait(id)` polls until the job is terminal or awaiting local review. A wait timeout leaves the job running. Poll `api.events(id, after=cursor)` during long missions to archive all updates. Call `api.cancel(id)` for a software stop request, then verify the outcome. `BrainSNNError.status` contains the HTTP error code. Socket and timeout exceptions can leave the outcome unknown. Look up the job or retry the same bytes with the original key.

## HTTP contract

Use a native application on the same machine. The base URL is `http://127.0.0.1:8765`. Each request needs the exact numeric loopback host and port plus `Authorization: Bearer <token>`. Use a random token of 32–128 ASCII letters, digits, underscores or hyphens. Store it outside the game, source tree and URLs. Requests with an Origin header are refused. No CORS, redirects, remote listeners or proxy configuration are needed.

| Method | Path | Request | Success |
| --- | --- | --- | --- |
| GET | `/v1/health` | Empty | 200 with `ok`, `version` and `liveDispatch: false` |
| POST | `/v1/missions/validate` | Original mission bytes | 200 with SHA-256, model, goal count, distance, provenance, staging eligibility and `motionAuthorized: false` |
| POST | `/v1/replays` | Mission bytes and key | 202 queued offline replay |
| POST | `/v1/stages` | Survey bytes and key | 202 staged for local review |
| GET | `/v1/jobs/{id}` | Empty | 200 job snapshot |
| GET | `/v1/jobs/{id}/events?after=0` | Empty | 200 with `events`, `next`, `truncated` |
| POST | `/v1/jobs/{id}/cancel` | Empty | 200 job snapshot |

Upload UTF-8 JSON using `Content-Type: application/json` and `Content-Length`, from 1 byte to 2 MiB. Omit both transfer and content encoding. Preserve whitespace and line endings. Re-serializing a document can change its SHA-256 and invalidate an independent review.

```sh
printf 'Authorization: Bearer %s\n' "$BRAINSNN_TOKEN" | curl --noproxy '*' --fail-with-body http://127.0.0.1:8765/v1/missions/validate \
  -H @- \
  -H 'Content-Type: application/json' --data-binary @delivery.json
```

For replay and staging, send `Idempotency-Key` with 1–80 letters, digits, dots, underscores or hyphens. Retrying the same key, operation and bytes returns the existing job with 200, even after completion. A different operation or valid file using a retained key yields 409. Keys expire with their jobs. Keep an application ledger if retries may outlive local history.

Errors have the form `{"error":"message"}`. Common responses are 400 malformed request, 401 missing or incorrect token, 403 invalid host or origin, 404 missing job or route, 408 timeout, 409 conflict or busy runner, 413 oversized mission, 415 media type, 422 invalid mission and 503 busy validator or unavailable storage. Invalid protocol replies use `BrainSNNError.status = None`. A broken connection or 5xx response may follow a committed request.

### Telemetry and limits

A job includes a 32-character lowercase hexadecimal `id`, `kind` (`replay` or `stage`), `status`, `sha256`, `model`, `goals`, `created_at`, `updated_at`, `last_seq` and nullable `error`. Timestamps are Unix seconds. Replays progress from `queued` to `running`. A survey stays `staged` until local dispatch or cancellation. The operator claims the job as `running` before local preflight, so this state alone says nothing about movement. Active cancellation requests set `cancelling`. Terminal states are `completed`, `cancelled` and `failed`.

Events have a per-job `seq` starting at 1, wall-clock `epoch` and `event` name. The stream includes state transitions, `checking`, `dispatch`, `pose`, `arrived`, `action_cancel` when applicable and `complete` on success. Goal numbers start at 1. The pose field `remaining_m` is straight-line distance to the current goal. Preview positions transform game `(x,z)` to map `(x,-z)` in metres. Physical jobs use the approved site transform. Heading is in radians. Offline runner events include accelerated `virtual_s`. The replay assumes constant speed, instantaneous turns and exact poses. It has no load handling, sensing or stopping dynamics.

* Each page has at most 100 events. Pass `next` back as `after` until caught up. The default live view shows the most recent 512 events. To retrieve up to 4,096 events per job, set the HTTP request header `BrainSNN-Event-View: history` or use Python `api.events(id, after=cursor, history=True)` on each page. Both views read the same private job history. A true `truncated` indicates a lost interval before the first returned event.
* SQLite retains 64 jobs, evicting the oldest terminal record first. Up to eight surveys may wait. One active replay or locally claimed survey occupies the runner. A cancelled staging entry cannot be dispatched. A retry on a terminal job returns the existing outcome.
* Mission v1 requires reviewed scale and map, ordered reachable goals and a collision-free swept footprint. Limits include 128 goals, 20,000 route points, 128 objects, 256 floor vertices and a geometry work budget. Legs must have distinct endpoints and nominal travel under 180 seconds each. Total nominal travel may not exceed 1,200 seconds. Offline playback also has a 45-second wall-clock budget.
* At most eight HTTP handlers and two mission validators run concurrently. Sockets have 4-second idle and 12-second connection limits. Excess connections can close without a response. API restart marks interrupted offline jobs failed. It never launches or resumes a physical mission.

## Compare the plan with returned positions

```sh
python3 example.py delivery.json --trace delivery-trace.json
python3 run_trace.py "$JOB_ID" mission.json trace.json
```

The first command runs a new offline job. The second collects retained events from an existing terminal job, including a locally dispatched survey when position data exists. Use the original bytes for that job. The Python helper `run_trace.capture(api, job_id, data)` returns the same record in memory. Both commands read the history view automatically. Older services may supply only their live window. When the beginning is missing, the trace carries `partial: true`. History expires with its job. Trace output includes the complete mission and the available positions. Keep it private.

The `pose` and `arrived` events include map coordinates in `xy`, transformed BrainSNN metres in `world_xz`, and the localization timestamp in `pose_stamp_s`. Offline timestamps are virtual seconds. Pose events are sampled approximately twice per second. The display connects samples and computes the shortest distance to any segment of the original route at each sample, without assuming that Nav2 followed the preview. It cannot detect activity between samples or certify route order. The browser accepts read-only traces of up to 5 MiB and 4,096 samples with up to 17 goals. A partial trace is labelled. The SHA-256 digest binds the mission, and does not authenticate the recorded positions. The trace viewer never imports a review or changes the current board.

### Reported arrivals and final stop

The review checks the reported goal numbers in order, starting at 1. Each goal needs a single `arrived: true` within 0.25 m of that goal before the next leg begins. Arrival times must advance, the last sample must be the final arrival and the job must be complete. A partial trace leaves order unknown. An issue links to the first inconsistent sample or, for a missing final event, the last available sample. A zero path offset alone cannot satisfy these checks.

The exporter includes the runner's `job_id`. It does not synthesize motion or delivery evidence. Old traces still open. An external recorder may supply the following optional evidence in the same trace. The viewer treats all of it as unverified, including offline examples.

- Each sample in the final dwell must include finite `speed_mps` and `heading_error_rad` values. For at least one second ending at arrival, reported position must stay within 0.10 m, absolute heading error within 0.10 rad and absolute speed within 0.05 m/s. Adjacent samples must advance by at most 0.60 s and the displacement between them must also respect the speed limit.
- The final arrival may carry one `ack` object in the entire trace. Its `job_id` must match the 32 lowercase hexadecimal characters in the trace's job ID. Its `sha256` must match the mission digest. Its `goal` and `stamp` must match that sample. It must have `confirmed: true` and `source` equal to `station`, `recipient` or `payload`.

These limits are local review settings. They do not alter controller tolerances. A matching report cannot confirm a delivery, verify parking, authenticate a recorder or authorize motion. The site report and Grace draft preserve this distinction.

For a locally claimed survey, a stop counts as cancelled only when the software stop was requested and the action reports cancellation. Aborts, timeouts, unknown results and interlock faults remain failures. The recorded status cannot establish standstill. Check independent protection and the on-site logs.

## Move from a surveyed site to Nav2

1. Export a reviewed, observed rectangular survey. Check its measured geometry, obstacles, scale and loaded robot profile independently. A provenance flag alone cannot establish where a file came from.
2. A local application may queue the exact bytes for operator review. No review, robot credentials, stop path or movement commands are accepted by the HTTP API.

```python
from brainsnn import Client
from pathlib import Path

api = Client()
data = Path("survey-mission.json").read_bytes()
if api.validate(data)["stageable"]:
    pending = api.stage(data, key="survey-481-01")
    print(pending["id"], pending["sha256"])
```

3. The operator uses the returned job ID on the robot computer. The export creates a new private file and refuses overwrite. Independently compare the printed hash and file against the approved survey.

```sh
python3 local_dispatch.py "$JOB_ID" --export "$HOME/survey-for-review.json"
sha256sum "$HOME/survey-for-review.json"
```

4. Follow the [runner commissioning and review guide](README.md) for the local review, site map binding, map-frame headings, speed and footprint, localization, independent interlock and protective stop. Test with a simulated ROS graph first. Keep review files outside the inbox and inaccessible to untrusted senders. The following on-site command is for a commissioned installation only.

```sh
python3 local_dispatch.py "$JOB_ID" --live --robot unit07 --site warehouseA \
  --review /etc/brainsnn/reviews/run07.json
```

The operator process rechecks the staged bytes, binds the local approval to that digest and invokes the existing runner. It sends one [NavigateToPose](https://api.nav2.org/actions/jazzy/navigatetopose.html) goal at a time. Nav2 chooses and replans the actual path. Dispatch consumes the pending job even if preflight fails. Running `runner.py` independently bypasses job tracking. Never run both dispatch paths concurrently.

The operator process can outlive HTTP service shutdown. An accepted cancellation for a running job latches a local `$BRAINSNN_STATE/<id>.stop` file, observed by the runner. SIGINT, SIGTERM or SIGHUP sent to the operator process also request a stop. Neither the API nor an action result guarantees physical standstill. For uncertain motion use the independent site stop immediately and verify the robot is stationary. An unconfirmed action cancellation is a failure. If the operator process crashes, the job can remain active and block new work. Have the operator isolate the drives, verify standstill and inspect the process, supervisor and logs before controlled recovery. No automatic recovery clears this lock.

**Integration limits.** This is a local reference service for an isolated, trusted Linux host. Its [Python HTTP server](https://docs.python.org/3/library/http.server.html) is unsuitable for public deployment. Do not expose or forward the port. Protect the state directory, credentials and local system accounts. The API has a single shared role, no TLS and no tamper-proof audit log. A compromised host, stalled filesystem or failed network can delay telemetry and cancellation. Use independent protective systems and review the [Nav2 Collision Monitor limitations](https://docs.nav2.org/jazzy/configuration_and_development/configuration_guide/core_servers/collision_monitor/configuring_collision_monitor_node/). The included tests use loopback HTTP, virtual playback and mocked robot actions. No physical vehicle has been qualified.
