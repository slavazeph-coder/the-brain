# Recorded Depth Anything 3 example

This directory contains a **two-artifact visual subset** of an actual BrainSNN
native DA3 Small CPU run:

- `reconstruction.ply`: 14,736 internally screened coloured points.
- `reconstruction.json`: the unchanged native reconstruction receipt, including
  source/model identity, camera viewpoints, filtering counts and output bindings.

Open it through [World Builder](https://www.brainsnn.com/world/?da3Example=1), or
the **Try the DA3 reconstruction example** button under Capture → Process
capture. Opening the example downloads these recorded files. It does not run
DA3, upload a user capture or establish measured scale.

## Attribution and license

The input photographs are `000.png` and `010.png` from the official
[Depth Anything 3 SOH example](https://github.com/ByteDance-Seed/Depth-Anything-3/tree/3d835ec1a5802d64a8b8b15f817a1ab54809bfe4/assets/examples/SOH),
published by the Depth Anything 3 authors / ByteDance-Seed at source revision
`3d835ec1a5802d64a8b8b15f817a1ab54809bfe4`. The upstream source repository publishes
an [Apache-2.0 license](https://github.com/ByteDance-Seed/Depth-Anything-3/blob/3d835ec1a5802d64a8b8b15f817a1ab54809bfe4/LICENSE).
The pinned [DA3-SMALL checkpoint](https://huggingface.co/depth-anything/DA3-SMALL/tree/e08cab65ca0ec38e7826075418411ab90cab4da3)
is also listed as Apache 2.0. This directory distributes derived reconstruction
outputs, not the original photographs, upstream code or model weights. The
BrainSNN adapter performed image preparation, inference, confidence/cross-view
filtering, coordinate conversion and bounded point export.

| Input | SHA-256 |
|---|---|
| `000.png` | `ea78c3b872b1e8b27de48cadf1d4a692cd42ddf5f72fcab78e2be2937935fb79` |
| `010.png` | `c91a69d4e050e75e3760fbacda18a452b9abcf3065e6d6bd940b4a99d48f7982` |

| Recorded artifact | SHA-256 |
|---|---|
| `reconstruction.ply` | `c5ae7b9cd9d4b09721b67c0a7b5090b9e994ab2f27db5ba490efe32c92619f37` |
| `reconstruction.json` | `de8e6d5a4ace1e781cf903838ece7e978a0560e4df602c82d9a9d77b0c44cf2d` |

## Scope of this subset

The two files are copied unchanged from the qualified native job. The JSON
therefore retains references and hashes for other native outputs that are
**not included here**: the numeric depth archive, camera ledger, comparison
cameras and private prepared/processed camera images. Those references do not
make this directory a complete portable job. Use the full private job directory
for consumers which need original camera rasters or numeric depth.

The result has arbitrary scale and Y-up viewer coordinates. Camera poses and
depth are model predictions; confidence and cross-view agreement are internal
checks. No independent geometry reference, survey certification, robot-clearance
qualification, sky segmentation, Gaussian splatting or production model service
is established by this example.

For installation, output conventions and exact execution evidence, see
[the native DA3 runbook](https://github.com/slavazeph-coder/the-brain/blob/main/docs/world-depth-anything3.md).
