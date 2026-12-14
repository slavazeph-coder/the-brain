# Check a private OpenPI π0.5 connection

The Robot Lab adapter accepts the pinned Panda LIBERO profile. One call sends two already prepared 224 × 224 RGB views, eight state values and a task prompt to the configured server. The client validates its identity announcement before sending the observation. The response must contain 5–256 finite, floating-point rows of seven values. The adapter retains the first five. These are proposals for the LIBERO simulator. Only a rollout there can measure task success.

## Verify the client on loopback

Start from the repository root with the [Robot Lab dependencies and SDK](robot-intelligence.md) and pytest installed. Use a new directory for the optional transport packages. The upstream client's package metadata requests NumPy below 2. Robot Lab pins NumPy 2.5.5. Like the Arena worker we install only the client source and the libraries needed for its wire protocol, with dependency resolution disabled for this separate directory. This tests the four client modules the adapter uses. Other OpenPI features require their own environment.

```bash
wire_root=$(mktemp -d)
export ARENA_OPENPI_REVISION=215abfb217dbac7d5f1273282331b9b1866c0479
git clone --quiet --no-checkout https://github.com/Physical-Intelligence/openpi.git "$wire_root/source"
git -C "$wire_root/source" checkout --quiet "$ARENA_OPENPI_REVISION" -- packages/openpi-client
python -m pip install --no-deps --target "$wire_root/wire" \
  websockets==15.0.1 msgpack==1.1.0 "$wire_root/source/packages/openpi-client"
export PYTHONPATH="$wire_root/wire"
BRAINSNN_REQUIRE_OPENPI_WIRE=1 python -m pytest -q tests/intelligence/test_openpi_check.py
```

The [tests](../tests/intelligence/test_openpi_check.py) exercise real loopback WebSockets, OpenPI's MessagePack/NumPy codec and the HTTP SDK. They use a synthetic policy peer and placeholder checkpoint contents. They check observation consent, connection identity, malformed replies, replay accounting, redaction and the refusal to claim a simulated success. No GPU, actual weights or external inference endpoint is involved.

## Check a loaded model

Use only a trusted, operator-controlled server. Follow the [Arena setup](../robotics/arena/docs/arena-worker.md) to verify the checkpoint, generate its manifest and run the pinned [server wrapper](../robotics/arena/workers/arena/serve_openpi.py) in a separate GPU environment. Keep that process on loopback. On the same host in the Robot Lab environment, use the manifest revision printed during setup as `ARENA_CHECKPOINT_REVISION`. The check reads every file in the local checkpoint. The manifest and new report must be outside that directory.

```bash
export ARENA_POLICY_URL=ws://127.0.0.1:8010
export ARENA_CHECKPOINT_REVISION="sha256:<replace-with-verified-64-hex-digest>"
export no_proxy=127.0.0.1
python -m robotics.intelligence.openpi_check \
  --checkpoint /models/pi05_libero \
  --manifest /models/pi05_libero.manifest.json \
  --output openpi-check.json \
  --send-synthetic
```

This command uses one inference and may advance the policy's random state. It generates a fixed task prompt, two solid-colour images and a zero state vector. It never uses a customer site, camera or task. A remote policy must use a direct `wss://` connection. Configure `ARENA_POLICY_API_KEY` only if the endpoint requires a dedicated key. The pinned WebSocket client uses `Authorization: Api-Key` for this credential. Exclude the policy host from ambient proxies.

The check verifies installed client source hashes and transport versions, hashes local checkpoint contents against the manifest, compares the configured revision with the policy metadata, and requests one action chunk. A failure returns a nonzero exit code. The JSON report includes a digest of the retained actions, response dimensions, client elapsed time and server-reported inference time. It omits endpoint addresses, credentials, raw images, prompts and action values. Keep the report with the controlled server's own run evidence.

A compatible server can announce matching metadata. The report cannot independently prove which weights executed remotely, GPU use, LIBERO completion or physical robot readiness. The [Arena evaluation](../robotics/arena/docs/arena-worker.md) remains necessary for model and task performance measurements.
