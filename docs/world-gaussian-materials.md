# Gaussian material and light review

BrainSNN's Gaussian viewer can review explicit surface normals and PBR material
parameters against the exact original Gaussian source. The light comparison is
an independent direct-light Lambert/GGX implementation. It does not infer
materials from photographs or execute Reason2Relight.

## Reference and implementation boundary

The supplied [LinkedIn reference](https://lnkd.in/p/gi5muecb) resolves to Matthias
Niessner's December 2, 2026 announcement of **Reason2Relight: Relighting Gaussian
Scenes with VLM Priors**. See the [official project](https://jonathsch.github.io/reason2relight/)
and [paper](https://arxiv.org/abs/2612.02417).

The useful representation is a fixed Gaussian source with separate albedo,
roughness, metallicity and surface normals, and proposals organized by material
part and view. The paper's complete method also prepares/refines planar
geometry, segments and audits materials, obtains VLM and diffusion priors,
optimizes a material field across views, and path-traces lighting. Its project
page explicitly says **Code (coming soon)** as reviewed December 3, 2026; no
implementation package or export format is linked. BrainSNN's source, fixtures,
schema, fusion and shader are independent implementations.

The existing source RGB remains a baked DC appearance preview. It is **never
silently substituted for linear albedo**. Source covariance/quaternion axes are
also never promoted into supplied or measured surface normals. This review
requires both attributes explicitly in a sidecar. Geometry and camera positions
are unchanged.

## Try the authored room

The material viewer provides an authored room with matte floor/plaster, painted
and metallic panels. Its source DC colours deliberately differ from the supplied
linear albedos. All normals and baseline material values are manually authored.

The example has three manually authored observation fixtures. A and B agree;
their accepted roughness estimates fuse to 0.42 with equal weights. C conflicts
with A/B, so selecting it alongside them withholds those estimates and retains
the baseline materials. The evidence hash in these fixtures points to the
authored source, not a photographed view. No segmentation, material model or
image-analysis service runs when trying the example.

The committed pair is available for local import:

- [authored-material-room.ply](../examples/gaussian-materials/authored-material-room.ply)
- [authored-material-room.materials.json](../examples/gaussian-materials/authored-material-room.materials.json)

## Source and sidecar contract

`gaussian-material-data.mjs` exposes:

```js
const context = await createGaussianMaterialContext({buffer, name, parsed});
const bundle = await loadGaussianMaterials(context, sidecarBytes);
const review = reviewGaussianMaterials(bundle, {acceptedProposalIds: []});
const output = await exportGaussianMaterialReview(bundle, review, {lighting});
```

`buffer` is the exact original Gaussian PLY or 32-byte-record SPLAT source.
`parsed`, when supplied, must exactly match the existing parser's original
retained positions, appearance and source row IDs. Source edits or row
substitutions fail. The source is snapshotted before hashing and parsing;
subsequent caller mutations do not change the binding.

The material source has at most 200,000 rows, and the viewer retains at most
100,000. Every source row and every sidecar/proposal row is checked, including
rows outside the displayed subset. Gaussian PLY must contain complete Gaussian
properties. Nonfinite properties, zero rotation quaternions, incomplete records,
and log scales outside the viewer's unclamped supported range are rejected.
Point clouds without Gaussian parameters are not admitted to this layer.

The sidecar schema is `brainsnn.gaussian-materials.v1`. Required top-level fields:

| Field | Contract |
| --- | --- |
| `source` | Exact SHA-256, byte length and original row count: `{sha256, bytes, totalRows}` |
| `conventions` | `coordinateFrame: "source"`, `normalConvention: "outward-unit"`, `albedoColorSpace: "linear-srgb"`, `roughnessConvention: "perceptual-ggx"` |
| `parts` | Unique `{id, label}` material parts |
| `provenance` | Unique `{id, kind, description}` declarations; optional declared `evidenceSha256` |
| `materials` | Baseline material rows |
| `proposals` | Explicit view/proposal records awaiting selection |

An optional bounded `name` supplies a display label. Unknown fields and duplicate
JSON keys are rejected. IDs are bounded ASCII identifiers. The source filename is
descriptive; only bytes/hash/count establish binding. Renaming an archive entry
to `source.ply` or `source.splat` preserves that binding.

Each material row contains:

```json
{
  "sourceRow": 0,
  "partId": "floor",
  "normal": [0, 1, 0],
  "albedo": [0.3, 0.22, 0.13],
  "roughness": 0.82,
  "metallic": 0,
  "normalProvenanceId": "authored-normal",
  "materialProvenanceId": "authored-material"
}
```

`sourceRow` is the zero-based row of the original source, not the displayed-row
number. Rows need not be sorted, but IDs cannot repeat within a baseline or
proposal. Normals must be supplied with length within 0.001 of one; shading
normalizes them. Albedo channels, perceptual roughness and metallicity must lie
in [0, 1]. Normal provenance is separate from material provenance.

Provenance kinds are `authored`, `provided` or `estimated`. These describe the
declaration in the imported file, not an authenticated measurement. Estimated
material values belong in proposals and cannot enter the default baseline.
Supplied normal estimates remain explicitly classified as estimated. No file can
promote itself to physically validated or model-executed status.

## Material proposals, fusion and conflicts

A proposal contains `{id, viewId, label, evidenceSha256, rows}`. Its rows use the
same material fields plus a `confidence` weight in (0, 1]. The declared evidence
digest records the supplied reference; this layer does not possess or verify the
referenced camera image. A source row may appear at most once per view, even if a
view has several proposals. This prevents duplicated same-view records from
inflating their fusion weight.

No proposal is accepted by default. The review receives explicit proposal IDs.
For each original source row, selected observations are compared before fusion:

- Different part IDs conflict.
- A roughness or metallicity range above 0.25 conflicts.
- An albedo-channel range above 0.25 conflicts.
- A pair of supplied normals separated by more than 30 degrees conflicts.

These are transparent review thresholds chosen for this independent tool; they
are not learned calibration or the paper's optimization objective. Conflicting
observations are withheld. Their original baseline remains, or the row remains
unknown if it has no baseline. Accepted consistent observations replace that
row's baseline using a confidence-weighted mean. The summed normal is normalized.
Albedo is fused in the declared linear space.

Coverage codes in the renderer buffers are 0 = unknown, 1 = baseline and
2 = accepted consistent proposal. Unknown rows are visibly distinguished in
material views. The original appearance mode remains available separately.
Diagnostics count coverage, holes, accepted rows, conflicts and estimated normals
over **all source rows**, as well as coverage in the actual retained preview.
Conflict row IDs are listed up to 1,000, with an explicit truncation flag.

This is bounded evidence review and deterministic fusion. It does not register
different scenes, establish camera visibility, split masks, recover albedo,
infer material values, or reproduce the paper's affine optimization.

## Direct-light convention

All material/light calculations are linear RGB. Directions point from the
surface toward the light and camera. Supplied normals are one-sided: negative
normal/view or normal/light cosine contributes no direct term. No automatic
normal sign flip or covariance-derived normal is used.

The scalar reference functions `evaluateDirectGGX` and `displayDirectGGX` are
independent of the WebGL renderer. They use:

```text
r = max(perceptualRoughness, 0.045)
alpha = r²
F0 = (1 - metallic) * 0.04 + metallic * linearAlbedo
F = F0 + (1 - F0) * (1 - V·H)⁵
D = alpha² / (π * ((N·H)² * (alpha² - 1) + 1)²)
G1(x) = 2x / (x + sqrt(alpha² + (1 - alpha²) * x²))
diffuse = (1 - F) * (1 - metallic) * linearAlbedo / π
specular = D * G1(N·V) * G1(N·L) * F / max(4(N·V)(N·L), 1e-8)
direct = (diffuse + specular) * lightColour * intensity * max(N·L, 0)
```

The optional ambient slider adds a **constant diffuse fill**,
`ambient * linearAlbedo * (1 - metallic)`. It is not an environment map or
indirect-light solution. Display clamps the final linear channels to [0, 1] and
applies the sRGB transfer function. This convention is recorded in the receipt.
The preview does not calculate shadow rays, reflections, occlusion, transmission
or multi-bounce light. Material and normal accuracy depend on the supplied input.

## Review export and reopening

The UI bundles the exact source, original sidecar, reviewed sidecar and receipt.
`brainsnn.gaussian-material-review.v1` retains the original input document,
selected proposal IDs, derived material rows, declarations and diagnostics.
Reopening it revalidates the source and every input record, recomputes fusion and
checks every exported derived row and diagnostic. Changing a derived row without
a corresponding reproducible input fails. Authored/provided/estimated provenance
is preserved. The saved selection is available as `savedAcceptedProposalIds`;
the caller must explicitly reapply it to review those estimates.

The receipt binds the reviewed sidecar bytes, original input sidecar bytes,
source bytes, retained source-row ledger and the selected lighting configuration.
Modified renderer buffers cannot be exported as their old review. Hashes provide
byte consistency, not publisher identity or material measurement accuracy.
Source changes, object edits or incompatible display transforms invalidate the
material review in the integrated viewer.

## Resource bounds

| Resource | Limit |
| --- | --- |
| Original source | 64 MiB; 200,000 rows |
| Retained render subset | 100,000 rows |
| Input or reviewed material sidecar | 64 MiB; JSON nesting at most 32 levels |
| Baseline and proposal rows combined | 400,000 records |
| Material parts / provenance records | 512 / 256 |
| Proposals | 32 |
| Intensity / constant diffuse fill | 0–32 / 0–1 |

The reviewed sidecar includes input and derived data, so large inputs can exceed
its export bound even when the input alone fits. The export reports this and
requires a smaller material record set. These are ceilings, not a promise that
every phone can process maximum-sized inputs. The integrated worker can be
terminated when inputs change or the review closes.

## Verification

```sh
node --test tests/world/gaussian-material-data.test.mjs
```

The core tests exercise independent normal-incidence BRDF values, reciprocity,
incident-radiance scaling, back-facing cases, roughness floor and display
transfer; exact byte/row binding; source and sidecar mutation; omitted-display
rows; explicit selection; view duplication; conflict withholding; holes; and
reopening a tampered or valid derived review. The browser integration separately
tests the actual shader/worker/UI, cancellation, exports and source invalidation.
