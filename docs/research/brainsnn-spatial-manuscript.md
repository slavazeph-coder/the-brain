# BrainSNN-Spatial: Budgeted, Evidence-Grounded Object Recovery for Embodied Spatial Intelligence

**Internal manuscript draft — December 8, 2026. Not submitted.**  
Proposed affiliation: XIO AI Solutions Inc. Confirm author list and contributions before dissemination.

## Abstract (draft — results intentionally incomplete)

Object-centric spatial systems must recover small and partially occluded objects while preserving the measurement provenance required by downstream robotic tasks. We investigate a budgeted multiview perception architecture that retains source-bound image detections and separates observed geometry from unverified proposals. The proposed workflow combines full-frame and overlapping native-resolution object inference, mask-level duplicate reconciliation, calibrated multiview association, and explicit requests for additional evidence when source geometry is insufficient. We introduce a paired evaluation protocol stratified by object size, scene density, and visibility, with fixed observation budgets and held-out physical sites. Initial implementation checks exercise an authored dense marker fixture and synthetic pose-graph refinement. **Results for independent real-scene object recovery and task-level comparisons remain to be measured.** We will report detection accuracy, 3D identity and placement accuracy, observation cost, and failure/abstention rates without treating reconstructed appearance as verified physical geometry.

## 1. Introduction

Small instances occupy a limited part of a camera image and may be undersampled by whole-image inference. Recent systems recover compositional assets by inspecting calibrated close-ups and verifying their placement against source observations. Our question is whether a unified evidence ledger and an explicit observation budget can improve both object recovery and the correctness of decisions made using the resulting inventory. Native-resolution crops and open-vocabulary recognition alone are not new. The research claim must rest on the validated coupling of budgeted discovery, multiview source evidence, and active requests for unresolved objects.

## 2. Related work

- Ren et al., Splagent, arXiv:2612.03734, 2026.
- Akyon et al., Slicing Aided Hyper Inference and Fine-tuning for Small Object Detection, arXiv:2202.06934.
- ConceptGraphs, open-vocabulary 3D scene graphs for perception and planning.
- Skalski, RF-ODv2, Roboflow, 2026. This is external context and private evaluation, not a data source.
- Complete the review of multiview instance association, 3D Gaussian Splatting, active perception, scene memory, calibration and embodied manipulation before claiming novelty.

## 3. Method

Input: retained registered camera ledger; exact images with hashes, image sizes, camera poses and intrinsics; selected object vocabulary and fixed inference budget. Run a full image inference followed by overlapping source-resolution windows. The fixed-budget coverage schedule prioritizes uncovered image regions with texture as a tie-breaker. Retain original coordinates, scores, mask pixels and crop IDs. Suppress same-class duplicates by mask overlap, preserve edge fragments and cross-label conflicts.

The 3D stage projects source cloud points into the retained views using calibrated poses and visibility screening. Require distinct viewpoints, shared visible points and unambiguous associations. The bounded fusion implementation may reject dense sets rather than truncate them silently. Source-point membership and observed bounds are reviewable; incomplete geometry remains incomplete. Unassociated masks produce requests for a new independent view or reviewed depth. This request list is advisory; there is no autonomous physical movement.

The broader spatial stack supplies review-only pose-refinement and multisensory evidence interfaces. For this paper, use visual evidence as the initial study; independently measured touch is an additional ablation, not an assumption.

## 4. Evaluation

Primary comparison: one-pass specialist detector; same detector with uniform and coverage-prioritized crops at equal maximum calls and pixels; optional VLM-assisted review at documented token and time budgets. Predeclare all thresholds. Split by physical site/session/specimen, freeze held-out labels, and retain empty frames and misses.

| Outcome | Baseline | Proposed | Status |
|---|---|---|---|
| Real-scene AP50/AP75 | Pending | Pending | Not run |
| Tiny-object recall | Pending | Pending | Not run |
| Dense-scene precision and duplicate rate | Pending | Pending | Not run |
| 3D instance recall and bounding-box IoU | Pending | Pending | Not run |
| Correct decisions at matched observation budget | Pending | Pending | Not run |
| Physical vision-plus-touch trial | Pending | Pending | Not run |

Report paired site-level uncertainty intervals, latency and resource usage, failure cases, annotation provenance, and all exclusion rules. No numerical placeholder is a measured result.

## 5. Preliminary implementation verification

At exact prior commit cebe0624ba18, all seven recorded GitHub workflows passed. At f5349b3d862c, all four recorded workflows passed including a synthetic 2,048-node stress case with 6,144 fit and 256 holdout constraints. The normalized holdout p95 fell from 3.0363 to 0.5081. That benchmark measures a fixed synthetic pose graph, not real-image reconstruction. The new dense marker fixture tests coordinate recovery, mask deduplication, source binding and AP scoring. Its outputs must be read from the exact CI artifact before any numerical result is added. These checks are not real-model or physical task evaluation.

## 6. Limitations and ethics

No external Splagent or LoopMap implementation/weights were imported. No RF-ODv2 dataset access was obtained. The small-object operator uses the existing pinned specialist detector adapter; real checkpoint inference and comparison remain to be run. Scores from different crop scales may be miscalibrated. Overlapping or missing source geometry, occlusion, incorrect labels and bad poses can all prevent valid association. Real sensor commissioning and physical safety require separate validation. Obtain consent and rights to all recordings, and redact identifying/private details. Publish only authorized data/code after IP and license review.

## 7. Reproducibility and publication checklist

- Freeze experimental protocol, source versions, scene split, ground-truth manifests and budget.
- Obtain independent real-scene masks and surveyed 3D references; collect qualified tactile recordings if included.
- Run complete held-out experiments and publish metrics and failure records.
- Review related work, novelty, authorship, IP, data consent, licenses and competing interests.
- Obtain human approval of final manuscript; submit to arXiv (endorsement if required), then target the appropriate peer-reviewed venue following its live guidelines.

See the separate [research protocol](brainsnn-spatial-study.md). No paper has been submitted or accepted.
