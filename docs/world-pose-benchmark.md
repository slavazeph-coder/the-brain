# Synthetic pose benchmark

How quickly does a wrist become trackable after a linen cart passes in front of it?
Use one synthetic worker, a fixed camera and the same motion under different clothing
or lighting. Freeze the landmark mapping, scoring thresholds and viewpoint before
comparing runs. Score each rendered clip separately.

## Run the example

From the repository root, choose a fresh directory for the inputs.

```sh
python scripts/world_pose_benchmark.py --example /tmp/pose-example
python scripts/world_pose_benchmark.py /tmp/pose-example/capture.json /tmp/pose-example/pose.json /tmp/pose-example/labels.json
python scripts/world_pose_benchmark_test.py -v
```

The six-frame example uses authored predictions. Nine of ten visible wrist observations
meet the threshold. Two hidden samples are excluded. The first correct left wrist
prediction arrives 100 ms after it becomes visible. These numbers check the scoring
logic only. The example does not run a model. The scorer needs only Python's standard
library. The optional bridge test uses NumPy to create a BREATH-shaped fixture.

## Evaluate a rendered clip

Run the [local decoder and RTMW pose runner](world-native-multiview.md) on a permitted,
single-subject synthetic video. Keep their recording authorization and model review
checks in place. Keep the video, receipts and model assets outside the repository.
Supply both native receipts and a separate set of reference labels.

```sh
python scripts/world_pose_benchmark.py capture/receipt.json pose/receipt.json labels.json
```

The command emits one JSON report on stdout. The pose receipt must use
`brainsnn.native-rtmw.v1` with strict checkpoint loading, or the explicitly authored
fixture schema. The renderer or an independent reviewer supplies labels, never the
model being evaluated. Use the example's `labels.json` as a template.

| Label field | Required value |
| --- | --- |
| `schema` | `brainsnn.synthetic-pose-labels.v1` |
| `singleSubject`, `syntheticOnly` | Both true |
| `cameraId`, `sourceSha256` | Copy from the native capture receipt |
| `captureSha256` | Lowercase SHA-256 of the exact capture receipt bytes |
| `jointMap` | One-to-one map of source names to zero-based RTMW indices 0–132. Verify the correspondence against the rig and model metadata. The example uses wrist indices 9 and 10. |
| `minPoseScore`, `pckFraction` | Predeclare values in (0, 1] and (0, 0.2] respectively |
| `frames` | One entry per captured frame in receipt order, including frames with no visible joints |

Each frame copies `index`, `frameSha256` and `videoTimeS` exactly from the decoder.
Set `personScalePx` to an independently measured full-body reference length in pixels,
bounded by the longer image edge. Use the same convention even during occlusion.
For every mapped joint, set `joints[name]` to a visible pixel pair `[x, y]`
(top left origin, x right, y down), `"occluded"` for an in-frame hidden joint or
`"outside"` for an out-of-frame joint. Omitting a difficult label rejects the run.

## Bind the Blender crossing automatically

For the [Blender crossing](world-human-render.md), decode the unmodified
`render/clip.mp4` with the local native decoder. Keep `receipt.json` beside its
numbered JPEGs. Use the same motion JSON that produced the video. Run the first
command before scoring and choose a new label filename. Run the second after
RTMW inference on that capture.

```sh
python scripts/world_pose_bind.py capture/receipt.json render/projection.json motion.json labels.json
python scripts/world_pose_benchmark.py capture/receipt.json pose/receipt.json labels.json --motion motion.json
```

The binder checks the declared video digest, actual motion and decoded frame
digests, image dimensions, source indices and frame times. A strided decode uses
`sourceIndex` to pick the corresponding render frame. The renderer's hand markers
serve as wrist proxies at RTMW indices 9 and 10. Visibility comes from the
renderer's ray tests. Inspect the rig placement before interpreting pixel errors.
The default minimum response is 0.4 and the PCK radius is 10% of the projected
body height. Set `--min-score` and `--pck-fraction` before a comparison. Binding
uses no model predictions and does not measure accuracy on its own.

## Project motion from a synthetic rig

For fixed, undistorted pinhole renders, the [motion bridge](world-human-native.md)
can supply joint positions. Use the exact track rendered in the video, including the
same actor position, orientation and scale. Select the projection from the renderer,
independently of the pose estimates. A model's target trajectory can differ from its
solved motion. Check several frames against the render before scoring.

```sh
python scripts/world_pose_benchmark.py capture/receipt.json pose/receipt.json labels.json --motion motion.json
```

Add three label fields. Set `motionSha256` to the SHA-256 of the motion file bytes,
`motionStartFrame` to the zero-based sample at the first decoded timestamp and
`projectionPx` to a 3 × 4 row-major matrix mapping clip-space metres
`[x, y, z, 1]` to `[u*w, v*w, w]` with positive depth in front. Use the bridge's
`jointsM` coordinates, including its origin and axis convention. Names in `jointMap`
must appear in `jointNames`. Replace visible pixel pairs with `"visible"` and retain
independent `"occluded"` and `"outside"` annotations. The benchmark selects the
nearest sample at `videoTimeS * rateHz` relative to the start, rounding ties up.
Use direct pixel labels for moving cameras, lens distortion, retiming or interpolated motion.

## Interpret the report

- `pck` is the fraction of visible joints within `personScalePx * pckFraction` of their
  reference pixel. Out-of-frame predictions and raw SimCC scores below the minimum
  count as misses and appear in `withheld`. The mean pixel error uses only retained
  predictions. Empty denominators produce null.
- Each occluded-to-visible transition starts a recovery window. The first correct
  observation in that visible run determines the delay, including zero for immediate
  recovery. A new occlusion, exit or clip end closes any unresolved window as
  `unrecovered`. Median and worst delays include successful recoveries only.
- Each JSON input is limited to 16 MiB. Captures require 2–300 frames of consistent
  dimensions, 16–1920 pixels per side, at most 2,073,600 pixels per frame. Frame
  times must start at zero, strictly increase and stay within one day.
- Hashes bind the supplied files to one another. They do not prove an inference ran,
  establish label quality or independently authenticate the video. Reports are
  simulation-only. Never substitute them for [field validation](world-native-multiview-validation.md),
  measure a person's health from them, or use them to authorize robot movement.
