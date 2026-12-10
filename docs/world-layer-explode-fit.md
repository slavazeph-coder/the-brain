# Layer Explode fit and native release status

Reviewed December 10, 2026. BrainSNN source revision:
`bbd006651ebdb0905b4615bd649390c128d31262`.
This is a source review and integration recommendation. It does not add or
execute the external model or import the external application.

## Release verified

[PR #399](https://github.com/slavazeph-coder/the-brain/pull/399) supplies the native
SAM 2.1, RTMW, LiDAR fiducial calibration, moving texture export, agent review
and reference qualification path. [PR #401](https://github.com/slavazeph-coder/the-brain/pull/401)
adds source-conditioned appearance repair and reproduces native texture atlases
from their retained inputs during qualification. Both are in the reviewed main
revision above.

All five push workflows on that revision succeeded. The separate
[live deployment verification](https://github.com/slavazeph-coder/the-brain/actions/runs/48465391629)
compared the deployed public files with the exact revision and passed 18 of 18
live browser checks. A fresh independent comparison also matched nine selected
live files, including the multi-view workbench, evidence/sync engines, catalog,
service worker, native-intelligence and appearance-repair modules.

The [live multi-view workbench](https://www.brainsnn.com/world/?open=multiview-lab)
loads inside the Workspace. These results establish the website release, not
field reconstruction quality or a deployed GPU/model service. The exact native
execution and remaining physical gates are recorded in
[native validation](world-native-multiview-validation.md).

## Exact reference

The owner's [Paolo Tosolini post](https://www.linkedin.com/posts/tosolini_i-built-a-small-open-source-tool-around-nano-activity-7536686893971705857-Q4tn)
links through `https://lnkd.in/eNdRNfUm` to
[Layer Explode for Nano Banana 3](https://github.com/paolotosolini/nano-banana-3-layer-explode).
Inspected upstream revision: `66b497f75a4ff8d1f760fe51be269ced727a1795`.
Its [MIT license](https://github.com/paolotosolini/nano-banana-3-layer-explode/blob/66b497f75a4ff8d1f760fe51be269ced727a1795/LICENSE)
permits adaptation with its copyright and license notice retained.

The tool asks Google's image model for foreground cutouts and a completed
background, then presents those images as separated planes or panorama shells.
Its viewer supports parallax, visibility, ordering and relative depth edits;
its export contains image layers and metadata. The application server runs
locally, but the image inference calls Google's API.

The important source files are the
[provider](https://github.com/paolotosolini/nano-banana-3-layer-explode/blob/66b497f75a4ff8d1f760fe51be269ced727a1795/server/pipeline/nanoBanana.ts),
[flat renderer](https://github.com/paolotosolini/nano-banana-3-layer-explode/blob/66b497f75a4ff8d1f760fe51be269ced727a1795/src/viewer/FlatRenderer.ts),
[sphere renderer](https://github.com/paolotosolini/nano-banana-3-layer-explode/blob/66b497f75a4ff8d1f760fe51be269ced727a1795/src/viewer/SphereRenderer.ts)
and [layer types](https://github.com/paolotosolini/nano-banana-3-layer-explode/blob/66b497f75a4ff8d1f760fe51be269ced727a1795/shared/layers.ts).
Their depths and radii control visual separation; they do not carry calibrated
metres, measured surface depth or camera extrinsics.

Google's [current model documentation](https://docs.cloud.google.com/gemini/platform/models/gemini/nano-banana-3)
confirms native RGBA/layer decomposition. It also bills each generated raster
layer as an output image. A single request returning several layers is not a
single-image charge. The upstream app's fixed-ratio panorama wrapping should
be evaluated against the current API's custom-size/ratio support before reuse.

## Fit with the six native capabilities

The following is an engineering recommendation based on the inspected source.

| Capability | Useful addition | Qualification boundary |
| --- | --- | --- |
| Automatic SAM 2.1 | Inspect retained RGB and SAM masks as selectable image layers. | Still-image cutouts do not add temporal tracking or camera-to-camera object correspondence. |
| Actual RTMW | Show source-frame pose overlays beside selected layers. | This external tool supplies no pose model or reference landmark accuracy. |
| Dynamic texture fusion | Review appearance alternatives and presentation-only completion alongside the observed atlas. | Generated background pixels cannot count as captured texture coverage or independent reference images. |
| LiDAR camera calibration | Show camera photographs/panoramas alongside the registered scene. | Relative layer spacing must not change camera calibration, source depth or geometry. |
| Nemotron and Grace | A future typed presentation job could request or explain a layer preview. | Existing native advisory receipts do not authorize image upload or establish a working generation service. |
| Real multi-camera qualification | Give a reviewer a clearer view of retained observations and masks. | Generated layers cannot qualify captured-source authenticity, held-out geometry or physical accuracy. |

## Recommended implementation order

### 1. Inspect observed layers in the existing workbench

Use the existing asset viewer and retained source-frame identity. Build cutouts
from actual source pixels and native masks. Leave regions hidden by a cutout
unknown unless another registered observation supplies them. The upstream flat
renderer, panorama renderer, parallax input and layer controls are suitable
components to evaluate for adaptation with the MIT notice.

Keep the layer preview attached to the original asset and frame. Selecting a
layer can highlight its existing mask and source camera. For calibrated scenes,
keep the registered mesh and depth as the geometry authority. A flat inspection
card or concentric panorama shell does not replace those surfaces.

This would help users inspect segmentation, explain a space to a client, and
prepare a presentation from a photo when a measured scan is not available.

### 2. Add an optional generated appearance variant

Wrap any image provider in BrainSNN's existing authorized job/artifact flow.
Retain the original image and a separate generated output. Store the exact
source/frame digest, provider/model identifier, request settings, prompt digest,
generation time, output digests and the declared generated regions.

Use plain product labels such as "Captured view" and "Generated preview".
Compare against the original before accepting a presentation edit. Preserve
generated provenance through subsequent exports and edits. The relevant
BrainSNN integration point is [appearance repair](world-appearance-repair.md),
whose observed reprojection and conflict/unsupported-pixel behavior already
have reproducible receipts.

For a renovation example, the captured furniture mask could be inspected and
hidden in a preview. A completed wall behind it would remain a generated design
illustration. Its appearance would not create a measured wall or reveal hidden
services. Quantities and robot clearances would continue to use reviewed metric
geometry and explicit source measurements.

### 3. Qualify on retained inputs before promotion

An implementation should verify these behaviors with real output artifacts:

- Layer imports bind the exact source frame, dimensions and projection; a
  changed source invalidates saved previews.
- Mask cutouts preserve their source pixels and alpha, including overlaps and
  empty masks; hiding a layer cannot create evidence of empty space.
- Generated results validate count, dimensions, alpha and output identity.
  Prompted pixel alignment is not assumed to be independently established.
- Cache keys include the full source digest, provider/model, settings and
  prompt/pipeline version. A changed request cannot reuse an incompatible result.
- Generated pixels and relative layer depths remain excluded from metric
  exports, collision geometry and field-qualification reference inputs.
- Phone/desktop, keyboard, reduced-motion, resource disposal and panorama seam
  behavior are checked in the existing browser release gates.

These are proposed acceptance criteria. No Layer Explode integration or paid
model execution was performed for this review.

## Adaptation details that need attention

The inspected provider requests exact source placement but only requires at
least two returned images. It does not independently establish that every
requested object has the correct layer or that its pixels stayed registered.
The [cache](https://github.com/paolotosolini/nano-banana-3-layer-explode/blob/66b497f75a4ff8d1f760fe51be269ced727a1795/server/cache.ts)
uses an upload/pipeline-version key; BrainSNN needs the fuller provenance above.
The upstream local cache/recent-results server also needs BrainSNN's existing
project authorization before it could serve shared hosted artifacts.

The app's code license does not supply local model weights. Cloud inference
configuration and actual output qualification remain separate from adapting
the viewer. This reference can improve image exploration and presentation; it
does not supply the missing synchronized field recordings, physical reference
measurements, GPU performance data or live Nemotron endpoint.
