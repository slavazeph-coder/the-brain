# Source-conditioned appearance repair

This release adds a deterministic appearance preview to the existing Gaussian viewer. It uses supplied RGB, depth and registered cameras to repair the supported pixels of a degraded target rendering. It retains original rendering where evidence is missing, contradictory or insufficient. It does not modify the open source geometry, calibration, dimensions, physical properties or the viewer's source-evidence capture pipeline.

## Research fit and implementation boundary

The owner's December 9 link resolves to [Tanushree Banerjee's GeoFix announcement](https://www.linkedin.com/posts/tanushreebanerjee1_check-out-our-latest-work-geofix-which-activity-7536421980460388352-Stj7). The primary references are the [official project](https://tanushreebanerjee.github.io/geofix/) and [paper, version 2](https://arxiv.org/html/2612.08438v2), revised December 8, 2026.

GeoFix combines source-view reprojection with a trained geometric-latent render refiner. The official project advertised **Code (coming soon)** when inspected for this release, with no linked implementation or checkpoint. BrainSNN does not execute GeoFix, its learned blending network, DA3 or a latent diffusion model here. No upstream implementation or model weights were copied. This is a first-party deterministic baseline inspired by the source-conditioning and geometric-consistency problem. Its output is not evidence for the authors' published performance claims.

## Input contract

`brainsnn-r3f-app/public/world/appearance-repair.mjs` runs in both a browser module worker and Node. It exports:

```js
const context = await createAppearanceRepairContext({ sourceBytes, inputBytes });
const result = await repairAppearance(context);
const review = await exportAppearanceRepair(context, result);
```

`sourceBytes` must be the exact original asset. Its declared filename is descriptive; identity is the SHA-256 and byte count, so renaming a file cannot change whether its bytes match. Source binding does not independently establish that the submitted images, geometry, depth or poses were registered correctly.

`inputBytes` contains a UTF-8 JSON manifest with this shape:

```json
{
  "schema": "brainsnn.appearance-repair.v1",
  "source": { "name": "scene.ply", "sha256": "<64 lowercase hex characters>", "bytes": 1234 },
  "provenance": {
    "kind": "provided",
    "description": "Description of the actual recording and rendering.",
    "poseSource": "How these camera poses were registered.",
    "scaleBasis": "How source units were established."
  },
  "conventions": {
    "cameraAxes": "camera-x-right-y-down-z-forward",
    "poseConvention": "camera-to-world",
    "depthConvention": "camera-z",
    "depthUnits": "source-units",
    "colorSpace": "srgb8"
  },
  "target": {
    "id": "heldout-render", "width": 1, "height": 1,
    "fx": 1, "fy": 1, "cx": 0, "cy": 0,
    "worldFromCamera": [[1,0,0,0],[0,1,0,0],[0,0,1,0],[0,0,0,1]],
    "rgb": [0,0,0]
  },
  "views": [{
    "id": "source-view", "width": 1, "height": 1,
    "fx": 1, "fy": 1, "cx": 0, "cy": 0,
    "worldFromCamera": [[1,0,0,0.1],[0,1,0,0],[0,0,1,0],[0,0,0,1]],
    "rgb": [100,100,100], "depth": [2]
  }],
  "settings": { "relativeDepthTolerance": 0.08, "colorDisagreementThreshold": 0.12, "minViews": 1 }
}
```

The illustrative source digest and byte count above must be replaced with the actual asset identity. `provenance.kind` is `authored` or `provided`; the latter is a producer declaration, not verified field evidence. The target RGB is the degraded rendering, never the withheld photograph used for evaluation. Ground truth belongs in a separate qualification manifest.

Camera poses are row-major nested 4×4 matrices with a proper orthonormal rotation and homogeneous bottom row. Pixels have integer-centre coordinates: a source sample `(u,v,d)` is `((u-cx)d/fx,(v-cy)d/fy,d)` in its optical frame. Depth is optical camera Z in the declared source units, not ray length. A depth value must be positive and finite; `null` means unknown. Zero, negative or nonfinite depth is rejected. RGB has exactly three integer values from 0 through 255 per pixel.

Camera IDs must be distinct. No source may have the target's pose; repeated source poses cannot count as separate support. These checks prevent declared target/source reuse and repeated-camera inflation, but cannot establish the authenticity of a capture or that different IDs correspond to independently acquired images. Different source resolutions and intrinsics are supported.

Bounds are eight source views, 262,144 target pixels, 1,048,576 source pixels in total, 4,096 pixels per image dimension, 48 MiB input/review JSON and 64 MiB original asset. Duplicate JSON keys, including escaped aliases, unknown schema fields, invalid UTF-8 and invalid camera matrices are rejected. Optional settings use the example defaults. The depth tolerance must be greater than zero and at most 0.5; the linear-color disagreement threshold is from zero through one; `minViews` is between one and the number of supplied views.

## Actual algorithm

1. Sort views by stable ID, so input list order cannot change floating-point accumulation or tie-breaking.
2. Project each source RGB-D sample into the target camera. Keep the nearest camera-Z proposal per target pixel per source. Both projection and backward sampling use nearest pixel centres; the implementation does not interpolate across depth edges.
3. Examine those depth proposals from nearest to farthest. A proposal is contradicted if another available source depth sees farther than its camera-Z position by more than the configured relative tolerance. Missing or out-of-frame depth supplies no contradiction and no positive support.
4. Keep the nearest noncontradicted proposal with actual support. A source supports it only when its own depth and the back-projected point agree within the relative tolerance. A nearer occluding surface cannot contribute background color. If every proposal fails, preserve the target pixel; there is no fallback that silently invents geometry.
5. Blend the visible source RGB values in **linear sRGB**. Weights decrease with depth mismatch and magnification. The magnification estimate is the projected area of a pixel on the local source image plane; no surface normal is inferred.
6. If visible sources disagree by more than the configured maximum per-channel range in linear sRGB, mark a conflict and withhold the change. Otherwise replace the target pixel only when `minViews` is met. There is no hole filling, inpainting or learned completion.

A per-source z-buffer keeps only one proposal at a target pixel. If that foreground proposal is subsequently contradicted, a farther layer from the same source is not recoverable from this input representation. The result may conservatively remain a hole. Sparse sampling, supplied depth errors, reflective surfaces, differing exposure and incorrect calibration remain limitations.

## Output semantics

`originalRgb`, `reprojectedRgb` and `repairedRgb` are three-channel `Uint8Array` buffers. The first is the target input exactly; the second is a diagnostic blend of available observed colors, black where unavailable; the third substitutes only accepted pixels. A black diagnostic pixel alone never means empty space.

| Buffer | Meaning |
| --- | --- |
| `supportCount` | Number of distinct supplied source cameras passing the depth test. |
| `coverageMask` | Enough geometric support to meet `minViews`, including any color conflicts. |
| `conflictMask` | Visible source colors disagree beyond the threshold. |
| `repairMask` | Actual accepted replacement: coverage and no conflict. Use this for accepted-pixel metrics. |
| `dominantSourceIndex` | One-based index into `diagnostics.sourceViewOrder`; zero means unavailable. |
| `targetDepth` | Chosen source-derived camera-Z proposal; zero means unavailable. It does not replace source geometry. |
| `colorDisagreement` | Maximum per-channel visible-color range in linear sRGB. |
| `magnification` | Blended local image-plane area estimate, not a surface-normal measurement. |
| `confidence` | Uncalibrated display score from support fraction, color agreement and magnification. Zero for withheld pixels. |

The final four numeric maps are `Float32Array`; count and mask buffers are `Uint8Array`. `summary` reports actual observed, covered, repaired, conflicting, insufficient and unobserved pixel counts. `diagnostics` explicitly records `geometryModified: false`, `learnedModelExecuted: false`, `metricAccuracyVerified: false`, `physicalRobotValidated: false` and `sourceRegistrationVerified: false`.

## Exact identity, saving and replay

The context owns its input and source buffers synchronously before hashing, so caller mutation during an asynchronous digest cannot change the work. Its validated manifest is frozen. `context.inputBytes` is a separate copy of the original manifest, useful when saving a ZIP. Mutating this public copy cannot alter the private work.

`inputSha256` identifies the exact original manifest bytes. Separate `cameraSha256` and `rasterSha256` identify the normalized camera declarations and source rasters with sorted source IDs. RGB hashes use raw uint8 bytes. Input depth hashes use float64 little-endian values, with zero reserved for unknown. Output floating maps use float32 little-endian bytes. Reordering source views therefore changes the original manifest hash but preserves normalized identities and output rasters.

`exportAppearanceRepair` checks all displayed buffers and metadata against the trusted result before saving. It snapshots them before asynchronous checks. Its `brainsnn.appearance-repair-review.v1` document retains the original `inputJson`, original input identity and a receipt containing output raster hashes, summary, diagnostics and result digest. It does not embed a second set of unverifiable output pixels. Reopening that review through `createAppearanceRepairContext` requires the original asset, recomputes the result, and rejects any mismatching receipt. A valid reopened context has `replayVerified: true`.

Keep the original asset, original input and saved review together. At the maximum input size, review wrapper overhead can exceed the same 48 MiB bound; reducing raster size leaves room for the review. The worker must retain its own context and result when posting copies to the UI; transferring and detaching its retained output buffers makes later verification impossible.

## Evidence and checks

The authored example is a plane with two displaced pinhole cameras. It deliberately includes degraded target color, a missing-depth region and a source-color conflict. Its separately returned `groundTruthRgb` is excluded from inference input and can support a real withheld-pixel comparison. This demonstrates actual reprojection and repair, not a real-room result.

Run focused kernel checks with:

```sh
node --test tests/world/appearance-repair.test.mjs
```

They cover linear-light blending, order independence, depth contradiction, occlusion, unknown holes, differing intrinsics, rotated cameras, invalid matrices, target leakage, repeated poses, duplicate JSON keys, source mismatch, input mutation during hashing, output tampering and exact saved-review replay. The registered mesh/RGB-D preparation, native CLI and withheld-image qualification workflow are documented in [the operator workflow](../scripts/world-appearance-repair/README.md). Those records must continue to distinguish authored, provided and independently verified field evidence.
