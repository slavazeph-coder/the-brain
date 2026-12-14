# Review a Robot Lab simulation with Grace

Choose **Save JSON** in Robot Lab and pass the complete file text to `brain_robot_review`. The tool reports whether the simulated path cleared the obstacles and whether the virtual gripper held the block. Both must pass for the combined result to pass.

For a collision, inspect `motion.failed_step` and `motion.obstacle_index` (both count from zero). For a lost grip, a clear path can still appear in the recording. Inspect `grasp.dropped`, `grasp.slip_mm` and `grasp.peak_force_n`. The review omits movement commands and sets `dispatchAllowed` and `physicalValidated` to false.

## Call the local MCP tool

With the BrainSNN stdio client connected, send the original JSON as a string. The tool accepts up to 512 KiB and takes no path, URL or key.

```js
const result = await client.callTool({
  name: 'brain_robot_review',
  arguments: { recordJson: originalExportText, recomputeNative: true },
});
if (result.isError) throw Error(result.content[0].text);
const review = JSON.parse(result.content[0].text);
console.log(review.reason, review.motion, review.grasp);
```

The default mode uses the Python standard library. It verifies the scene, normalized API request, result and action hashes. It rebuilds the local planner's candidates, selected motion, collision check and combined decision. For the learned model it checks the weights digest and replans with the recorded strategy. The grip values remain recorded measurements, marked `grasp.recomputed: false`. Keep the original JSON text because a browser that parses and serializes the export again may silently turn a value like `0.0` into `0`, changing its digest.

Set `recomputeNative` to true to rerun the MuJoCo grip fixture and, for learned plans, the neural selector. The reviewer requires the same strategy and the exact grip summary, including source, model and trace digests. A missing runtime, changed code or floating-point drift across hosts can prevent exact reproduction. Review fails instead of silently switching to recorded metrics.

The MuJoCo contact sensor uses a fixed scalar evaluation order for the small vector products in shear and slip. Different OpenBLAS kernels previously gave the same verdict with different trace hashes. All five recordings were regenerated after correcting this. The test suite replays them with both the host defaults and a baseline x86-64 kernel on x86-64. All 144 grip study outcomes stayed the same. Previous exports retain their original readings and are expected to fail native validation against the changed simulation source.

Both modes cover the local tabletop form, including blocked routes, with the five planner choices and four grip controllers. The tool rejects extra fields, duplicate keys, unrecognized profiles, peer requests, images and altered simulation claims. It runs one isolated Python process at a time with a 15-second deadline. The review uses no service connection or database.

An internally consistent export can still come from an unknown author. The tool cannot authenticate an issuer, confirm that the site revision remains current, or verify the timestamp, plan ID, stated price or measured latency against a live service. It makes no hardware approval.

## Run the checks

From the repository root on Linux or macOS, install the pinned runtime in a virtual environment and launch the MCP server with that environment on PATH. Python isolated mode excludes user-site installations. Standard review also works without the native packages.

```bash
python3 -m venv .venv
source .venv/bin/activate
python -m pip install -r robotics/embodied/requirements-physics.txt pytest==9.2.0
python -m pytest -q tests/intelligence/test_review.py
cd brainsnn-r3f-app/mcp-server
npm ci --no-audit --no-fund
npm run smoke
npm run smoke -- --native-robot
```

For a local export, the equivalent command from the repository root reads stdin.

```bash
python -m robotics.intelligence.review --native < brainsnn-tabletop.json
```

## App-only builds

The Railway app build includes Python 3 and a standard-library zip application for
ordinary route review. It can reproduce route decisions and check the recorded
grip summary. Native grasp replay requires the full checkout and its physics
environment. Asking for native replay never falls back to the portable reviewer.

After changing a packaged Python source or the learned weights, rebuild the
archive from the repository root. The parity test checks every file and verifies
the five recordings from a directory outside the checkout.

```bash
python brainsnn-r3f-app/mcp-server/package_reviewer.py
python -m pytest -q tests/intelligence/test_review.py
```
