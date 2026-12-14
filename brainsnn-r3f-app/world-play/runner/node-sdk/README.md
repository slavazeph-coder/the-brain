# BrainSNN Edge for Node.js

Use a Node.js 20+ process on the same computer as the Python edge service. The SDK validates game exports, replays them in software and reads telemetry. A separate review queue accepts eligible surveys. The HTTP service has no route to arm hardware or start real motion.

The SDK uses built-in Node modules. No install or build step is required. The examples below run from the directory containing `edge_api.py`, `sample.json` and `node-sdk/`.

## Try it offline

```sh
node --test node-sdk/test.mjs
node node-sdk/smoke.mjs
```

The smoke test starts a private Python service on an ephemeral loopback port, replays the sample and checks its events, tests staging and cancellation with a synthetic fixture and removes the temporary inbox. It never uses your operator token or starts a dispatch process.

## Replay an export

On a Unix host with Python 3 and Node.js, start an isolated test service and run the example from the same shell.

```sh
export BRAINSNN_STATE="$(mktemp -d)"
export BRAINSNN_TOKEN="$(python3 -c 'import secrets; print(secrets.token_urlsafe(32))')"
python3 -B edge_api.py &
edge_pid=$!
# Once the local service prints its listening address, run the example.
node node-sdk/example.mjs sample.json
# To use your game export, replace sample.json with the path to the exported file.
kill "$edge_pid"
unset BRAINSNN_TOKEN BRAINSNN_STATE
```

The private state directory retains the test history. For routine use, point both local processes at the intended private inbox and provide a freshly generated secret through their environment. Keep tokens out of browser code, logs and source control. Only connect to a trusted local service. The client connects directly to `127.0.0.1:8765` and follows no redirects. Use `new Client({port: 8766})` if the Python service uses a different port.

## Use from an ES module

Save this beside `edge_api.py` as `replay.mjs` and run it with the local service active and its token set. TypeScript users get declarations from `index.d.mts` with NodeNext module resolution.

```js
import {readFile} from 'node:fs/promises'
import {Client} from './node-sdk/index.mjs'

const api = new Client()
const bytes = await readFile('sample.json')
const check = await api.validate(bytes)
console.log(check.model, check.goals, check.distance_m)

const job = await api.replay(bytes, {key: 'run-1'})
const result = await api.wait(job.id, {timeoutMs: 60000})
console.log(job.id, result.status, result.error)

let after = 0
while (after < result.last_seq) {
  const page = await api.events(job.id, {after})
  if (page.truncated) console.warn('Some earlier events have expired')
  for (const e of page.events) console.log(e.seq, e.event, e.xy)
  after = page.next
}
```

Pass the original UTF-8 bytes as a Buffer or Uint8Array up to 2 MiB. The SDK checks the returned SHA-256 against those exact bytes. Parsing and reformatting JSON can change the digest. For a retry, reuse the same bytes, action and key. Choose a fresh key for each independent job. Keys allow 1–80 letters, digits, dots, underscores or hyphens. Deduplication only lasts while the job remains in service history.

## Interface

| Method | Result |
| --- | --- |
| `health()` | Service version and `liveDispatch: false` |
| `validate(bytes)` | Digest, model, goal count, distance in metres, source and staging eligibility |
| `replay(bytes, {key})` | Software replay job |
| `stage(bytes, {key})` | Reviewed rectangular survey queued for local review. Game exports are ineligible |
| `job(id)` | Current job status, timestamps in Unix seconds and latest sequence |
| `events(id, {after})` | Up to 100 events after the given sequence. Start at zero and resume with `next`. The default live view covers up to 512 events per job. Python capture can access longer history (see API.md) |
| `wait(id, {pollMs, timeoutMs})` | Poll through queued, running and cancelling. Return on staged, completed, cancelled or failed. Inspect `status` and `error` |
| `cancel(id)` | Request cancellation. Check the returned status and poll if still cancelling |

Every method accepts `signal` and `timeoutMs` in its options. Individual requests default to 5 seconds. Waiting defaults to 30 seconds with a 150 ms poll interval. Waiting retries a busy status read (HTTP 503) within that deadline. The client never automatically repeats a submission.

An abort or timeout ends the client operation. A job can continue on the service. Check its ID or retry with the same key if the response was lost. HTTP cancellation cannot substitute for a physical emergency stop. A staged job still requires the separate on-site review and dispatch procedure described in the runner documentation.

Invalid local arguments raise `TypeError`. Other failures raise `ApiError` with a `code` of `HTTP`, `NETWORK`, `TIMEOUT`, `ABORTED`, `PROTOCOL` or `DIGEST`. For HTTP errors check `status` and `message`. A 401 indicates a credential error, a 409 indicates a conflict and a 422 indicates an invalid or ineligible mission.
