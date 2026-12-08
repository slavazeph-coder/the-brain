# BrainSNN-Spatial: research protocol for active, evidence-grounded object recovery

**Status:** implementation and preregistration draft, not a submitted paper. Author
and affiliation to be confirmed by the actual contributors. Freeze protocol and
IP/data permissions before external publication.

## Research question

Does high-resolution, budgeted object discovery followed by source-bound
cross-view association and active evidence requests recover more small objects
and reduce incorrect scene assertions than passive single-frame detection?
The primary comparison is at matched observation and compute budgets. Sight
plus touch is a separate physical study; do not infer five-sense performance
from visual experiments.

### Related work

- X. Ren et al., *Splagent: 3DGS-Guided Agentic Discovery and Reconstruction of
  Compositional Indoor Scenes*, arXiv:2612.03734 (2026),
  https://arxiv.org/abs/2612.03734. Compare small-object recovery and source
  verification; no implementation/weights are imported.
- P. Skalski, *Introducing Object Detection V2 in Roboflow Playground*
  (December 3, 2026), https://roboflow.com/blog/introducing-object-detection-v2-in-roboflow-playground .
  RF-ODv2 reports crowded/small-object results; its private test data and
  equal-use-case aggregation are not our data or scoring protocol.
- K. Gu et al., *ConceptGraphs: Open-Vocabulary 3D Scene Graphs for Perception
  and Planning*, https://concept-graphs.github.io/ .
- Add literature on SAHI/sliced inference (Akyon et al., arXiv:2202.06934),
  3D Gaussian Splatting, multiview instance fusion, active perception and
  uncertainty calibration before claiming novelty. Tiling alone is not novel.

## Proposed contribution and ablations

1. A common observation ledger linking exact full-resolution rasters, crop
   transforms, mask pixels and cross-view metric point membership. Preserve
   disagreement rather than letting one detector silently rewrite the scene.
2. A budgeted review policy (full image, uniform tiles, coverage/texture
   prioritization, then targeted new views). Each request states what evidence
   is missing. Compare uniform and adaptive with the same maximum calls,
   input-pixel budget, detector weights and resolution. Log actual usage too.
3. Independently verify whether original source geometry supports each object,
   record unresolved instances, and measure task-level outcomes under identical
   sensing budgets. Future vision-touch trials should separately ablate touch.
4. An auditable evaluation protocol with explicit incomplete observations and
   negative controls, not a claim that all geometry is reconstructed.

## Freeze a dataset and test plan

Collect 10–20 **consented** indoor sites (pilot scale, not a required sample size)
including workshops, retail shelving, building services and controlled rooms.
Keep physical site/specimen/session groups entirely within train, validation
or test. Capture originals with calibration, timestamps and exact hashes.
Obtain independent human-reviewed instance masks and tight pixel boxes, 3D
object bounds/pose from measured references, object IDs across visits, and
known empty regions. Do not use model proposals as ground truth. Keep the
held-out real labels private until evaluation; record annotator disagreement.
Sample tiny/occluded/crowded and ordinary scenes, include false-object negatives.
Publish only rights-cleared data; redact identities, patient/client information,
addresses and other sensitive details. Establish a consent and retention plan.

Predeclare label vocabularies, input budgets, confidence thresholds, splits,
matching/abstention criteria and primary outcomes before examining test results.
Run the same detector (pinned checkpoint or versioned local endpoint) and fixed
test images on full-frame, uniform, and adaptive conditions. Compare separately
to specialist detector baselines, VLM-only and VLM-assisted systems using a
fixed provider/model, prompt, allowed labels, image resizing and effort.
Measure p50/p95 wall time, device/GPU memory, input pixels, calls and actual
cost; repeat trials per scene. Avoid using an API model with private client
imagery unless processing rights and consent are established.

## Metrics

Primary: AP50 and AP75 (101-point interpolated macro AP over classes with
ground truth); recall/precision/false positives at IoU .50. Report tiny
(min box dimension <1% of corresponding image axis), small (1–3%),
medium (3–10%), large (>=10%), density <=50, 51–100, 101–400, >400.
Also report recall by visibility/occlusion, duplicate/error rate, confidence
calibration and unresolved coverage. For 3D: matched object recall, 3D IoU,
centroid error, dimension error, multiview identity switches, geometry coverage.
For active perception: matched call/time/pixel budget, success vs observation
budget, abstention and incorrect action recommendations. For physical trials:
independent task completion, interventions and collisions, never inferred from
2D boxes or synthetic scripts. Use paired site-level bootstrap intervals
and publish raw per-scene denominators, not only pooled scores.

## Evidence available before this study

Integrated #388 (cebe0624ba18) passed seven workflows. RGB-D #392
(f5349b3d862c) passed four workflows; the authored 2,048-pose stress test
used 6,144 fit and 256 withheld constraints, normalized held-out p95 3.0363
to 0.5081, about 604 ms on its CI runner. This is graph capacity, not image
inference or physical accuracy. Native tactile fixture, residual policy
study, source-bound masks and camera ledgers are separate software evidence.
The new 441-marker fixture tests actual crop geometry and metrics against
authored truth with a toy detector; no real-world score or model superiority
is established. Record actual outputs after CI. Real annotated capture
benchmark and qualified touch remain outstanding.

## Release and publication gates

- Complete independent tests and exact source/version manifests.
- Run real-data detector/3D experiments and equal-budget comparisons;
  report negative and failed results. Verify model/dataset licenses.
- Record reproducible environment, commands, seed, manifests, metrics,
  and annotated sample cards; optionally release a consented subset on
  Hugging Face with appropriate licenses. Do not publish private RF-ODv2.
- Review IP filing/public-disclosure timing, author contributions and
  institutional/consent requirements. Prepare a preprint for human approval,
  then use arXiv submission/endorsement as applicable; verify current
  IEEE RA-L or IROS author guidelines before a formal submission.
No submission, model comparison or peer-review acceptance is claimed.

## Manuscript and reproducibility

The [manuscript draft](brainsnn-spatial-manuscript.md) records the proposed method, explicit unresolved experiments and claims ledger. The authored fixture includes matched nine-call uniform/coverage runs in addition to the one-pass versus complete-crop comparison. These are implementation checks, not evidence of superiority on RF-ODv2 or real environments.
