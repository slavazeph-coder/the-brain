# Dimensional inspection from original survey points

Open **Measure a walkthrough** from World Builder, or `/world/?open=survey-review`,
then use **Dimensional inspection**. **Try the authored inspection** opens six
native feature fits and four tolerance decisions. Its downloadable example contains
the original cloud, frozen reference, job and report. It is authored software
evidence, not a physical scanner accuracy result.

This workflow adds feature measurements to the existing point-picking, section,
DXF and registered-camera review tools. A local Python job reads the original
source; the browser prepares regions and reviews its report. No hosted worker,
paid model, model weights or scanner connection is required by this implementation.

## Supported measurements

| Feature or measurement | Native calculation | Limits that remain visible |
| --- | --- | --- |
| Plane | Orthogonal least-squares plane on all finite selected returns | Two independent in-plane directions and an identifiable normal are required. |
| Circular edge | Orthogonal circle fit including distance from its plane | Short arcs, poor angular coverage and ill-conditioned fits are rejected. |
| Cylinder surface | Five-parameter orthogonal radial fit with three PCA initializations | Angular coverage, occupied angular bins, axial span and numerical conditioning must pass. |
| Diameter | Twice a fitted circle or cylinder radius | A rejected feature leaves its dependent result indeterminate. |
| Center-to-center distance | Euclidean distance between two fitted circle centers | A cylinder axis has no unique center along its length, so cylinder-center distance is not offered. |
| Axis / normal angle | Undirected acute angle, computed with `atan2` | Reported in degrees, in the range 0–90; it cannot determine a directed rotation. |
| Parallel-plane separation | Centroid separation projected on the aligned normal bisector | Nonparallelism must meet the declared gate, at most one degree. |

Every finite decoded source row inside a closed axis-aligned region participates
in its fit. The operator chooses the region; the kernel does not trim outliers or
claim automatic object recognition. RMS, P95 and maximum residual, selected row
count, span, angular support, conditioning and numerical resolution are reported.
These describe the fit and are not estimates of the measurement's uncertainty.
For a plane or circle, the normalized gap between its two smallest covariance
eigenvalues must be at least 0.1 (normal condition number at most 10). This fixed
software acceptance gate prevents isotropic point volumes from defining an
arbitrary normal; it is not a calibrated angular uncertainty.

## Operator workflow

1. Open the original metric JSON or PLY in Survey review. For PLY, declare its
   source axis and metres per source unit. Confirm registration and units in the
   inspection form. An incorrect declaration cannot be repaired by a successful fit.
2. Identify the drawing or inspection plan, its revision and SHA-256. You can
   fingerprint a local reference file and supply its path for native verification.
   Transcribe the nominal values and tolerances from that frozen reference.
3. Save named plane, circle or cylinder regions. Enter bounds in displayed metres,
   right-handed Y-up coordinates, or derive padded bounds from picked preview
   points. Picking selects a region only: the native fit reopens the original file.
4. Save each dimension, its nominal value, lower and upper tolerance offsets, and
   supplied expanded uncertainty with coverage factor and basis. A blank uncertainty
   keeps the decision indeterminate. Save or clear unfinished editor drafts before
   exporting a job; the job uses the named entries in the saved lists.
5. Download the native job JSON, run it locally and import the generated report.
   If you change the job outside the browser, open the saved job before importing
   its report. Editing a frozen source, reference or setting clears the active result.
6. Inspect the feature residuals and each decision, add review notes, and download
   the source-bound draft. The existing full Survey review JSON also includes this
   inspection. **Prepare Grace advisory summary** exports aggregate counts and
   fingerprints only; it does not call Grace or authorize physical commands.

The browser verifies file identity, source axes and units, source-frame ancestry,
canonical manifest/settings/report hashes, source-row ranges, reported quality
gates, geometric measurement arithmetic and uncertainty interval decisions. It
does not rerun the full native fit on the browser's reduced display. Hashes establish
internal binding, not an independent signature or certification.

## Native execution and replay

Use a Python environment with the pinned dependencies:

```bash
python -m pip install -r scripts/requirements-dimensional-inspection.txt
python robotics/world_worker/dimensional_inspection.py \
  --manifest /path/to/inspection-manifest.json \
  --out /path/to/new-inspection-report.json
python robotics/world_worker/dimensional_inspection.py \
  --replay /path/to/inspection-report.json \
  --out /path/to/new-replay-receipt.json
```

Relative source and reference paths resolve beside the manifest or report. Use
`--base-dir /path/to/source-bundle` when the record is stored elsewhere. Output
paths must be new: publication is atomic and refuses to overwrite an existing
record. Reports retain declared paths rather than embedding a temporary execution
directory, so an entire relative-path bundle can move without changing its digest.

Replay verifies the frozen manifest and report, reopens the original source, fits
the declared regions again and requires the same report digest. The report records
the Python, NumPy and SciPy versions. Exact replay requires the producer's numerical
environment; a fresh computation on another environment can be reviewed as a new
report but must not be described as an exact reproduction if its digest differs.

The JSON input, its hash and subsequent parsing refer to one bounded byte snapshot.
The native reader operates on a hashed source snapshot. Original source, reference
and manifest bytes are checked again before publishing the result. Replacing an
input during the job is a refusal, not a silently updated evidence identity.

### Original scan formats and coordinate handling

The CLI supports metric BrainSNN JSON, PLY, LAS, LAZ and E57 through the existing
native survey readers. It does not perform the survey preview's thinning. JSON
points already in canonical metres/Y-up remain unchanged: historical `fromSource`
scale or axis metadata is retained as ancestry and is never reapplied. PLY/LAS/E57
use the explicit input unit and axis declarations. Z-up input maps to `[x, z, -y]`.
E57 station poses are applied by the source reader before region selection.

For JSON, PLY and LAS/LAZ, source-row identifiers refer to original decoded row
ordinals. The E57 reader filters invalid returns: its identifiers are explicitly
**decoded-valid-return ordinals**, with `rawPointIdsAvailable: false`. They are not
presented as raw E57 record indices. Reports include ranges, an ordinal hash and a
selected-coordinate hash; a small preview is retained separately from fit evidence.

The browser currently opens metric JSON and PLY directly. LAS/LAZ/E57 inspection
jobs run from the CLI; direct import of those formats into this browser panel is
not claimed. RIAAT and raw scanner transport are not supported by this addition.

Limits are 32 features, 64 dimensions, 100,000 selected returns per region and
250,000 selected returns across regions. Oversized selections are refused without
sampling. Source snapshots are bounded at 16 GiB; metric JSON is bounded at 128 MiB;
reports and browser imports are bounded at 16 MiB. Use smaller deliberate regions
for dense scans. Large-coordinate subtraction and fitting use Float64 locally.

## Tolerance decisions and supplied uncertainty

The allowed interval is `nominal + [lowerTolerance, upperTolerance]`. For supplied
expanded uncertainty `U`, the measured interval is `[measured − U, measured + U]`.
The complete measured interval inside the allowed interval passes. A wholly
disjoint interval fails. Partial overlap, missing uncertainty, unavailable geometry
or rejected fit quality is indeterminate. Boundaries are inclusive.

The native manifest also accepts a standard-uncertainty component budget with an
explicit independence declaration, combined by root-sum-square and multiplied by
the declared coverage factor. Correlated or unspecified dependencies are not
silently treated as independent. Neither fit residuals nor a manufacturer headline
accuracy automatically populate an uncertainty budget. An entered budget's validity
remains the operator's responsibility.

The report and draft always retain `physicalValidated: false` and `certified: false`.
Even an operator-marked reviewed record does not change these flags. A pass means
the declared mathematical decision passed for the supplied data and uncertainty;
it does not establish manufacturing, lift, installation or survey certification.

## Repeat scans

Import a previous report with a different original source SHA-256 and the same
frozen reference, regions, dimensions and fit settings. Confirm that both scans
are registered to the same physical frame before comparing them. Each change is
current minus previous. The two expanded uncertainty bounds are summed
conservatively; an interval spanning zero cannot establish a change. This operation
does not perform registration or validate its physical accuracy.

## Authored qualification and research fit

Generate the checked example by executing the actual kernel:

```bash
python scripts/world-dimensional-inspection/make_example.py --out /new/example-directory
python -m pytest tests/world/test_dimensional_inspection.py -q
node --test tests/world/dimensional-inspection.test.mjs
python tests/world/dimensional_inspection_browser_smoke.py
```

The example contains two cylinder surfaces, two circular edges and two planes. It
has two passing declared dimensions, a deliberately failing two-degree axis angle,
and an indeterminate plane separation with no supplied uncertainty. Browser checks
exercise actual form export, native execution and replay, receipt import, changed
settings and source bytes, tampered reports, repeat-frame confirmation and review
downloads in desktop and phone layouts. Native tests cover real format decoding,
high-coordinate precision, rejected degeneracies, uncertainty boundaries and
changed inputs. These authored tests cannot qualify a field scan.

The Kraken reference motivates a useful export-to-inspection path. Its public
[subsea LiDAR datasheet](https://www.krakenrobotics.com/wp-content/uploads/2025/09/Subsea_LiDAR_Kraken_Flyer_Letter.pdf)
lists LAS and E57 among deliverables. This implementation can process supported
registered exports with operator-declared units and frame. It does not connect to
Kraken hardware, decode RIAAT, perform subsea refraction correction, or inherit
Kraken's project-specific accuracy claims.

The new [AgentReconArena bridge](world-agent-recon-arena.md) provides input staging,
local geometry diagnostics, supplied-log accounting and static GLB packaging.
[AgentReconArena](https://arxiv.org/abs/2612.15179) evaluates broader reconstruction
properties; a five-centimetre local geometry threshold cannot establish bore or
assembly tolerance. Keep reconstruction benchmark scores, source inspection
decisions and physical qualification as distinct records. Official arena evaluation
remains unavailable until the upstream evaluator is released and a permitted
dataset run is executed.
