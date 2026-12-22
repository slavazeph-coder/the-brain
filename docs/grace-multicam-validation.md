# Grace multi-camera tracking

The hotel adds a three-camera exercise to [Replay](https://www.brainsnn.com/connect/replay/#multicam-trial). Grace compares the same agreed route and considers camera evidence before proposing a revised review. The exercise is separate from the site's simulated shift forecast and the reviewed operator-reported outcome.

## Implementation and evidence boundaries

- The tracker fits a pixel-to-metric-floor homography from input control pairs and evaluates independent held-out controls. A separate equidistant fisheye adapter inverts the lens, rotates camera rays and intersects the floor. Known metric scale, pose and timing must be supplied.
- Timestamp offsets and a bounded arrival window select only one source frame per camera per tick. Detections arriving too late are rejected. Same-class floor contacts are fused through mutual nearest candidates, one per camera, with geometric and optional appearance checks. Near-tied associations are marked ambiguous. Temporal one-to-one assignment uses causal motion, velocity smoothing and an elapsed-track penalty. It never assigns earlier missing data or makes a future observation available in the past.
- Identity F1 is evaluated separately from tracking using global one-to-one identity matching. Position RMSE uses per-timestamp matched samples. Counts include identity switches after an observation gap, missing reference samples and extra predicted samples. The warehouse evaluation uses anonymous synthetic class tracks and does not recognize any real individual.
- Hotel inputs are authored image contacts derived from a planned path with known geometry, per-camera clock offsets, bounded pixel noise, two crossing assets, overlapping fields of view and a scripted dropout. There is no real-camera feed or detector inference in this hotel exercise. The actual public warehouse run below consumes archived detector contacts and independent benchmark ground truth.

## Hotel result

Default 0.5 m/s robot, 61 time ticks, three cameras. Result is one observed simulated pickup-to-handoff traversal; it cannot represent completion of the 24-delivery forecast.

| Condition | Matched samples | IDF1 | Switches | Position RMSE | Handoff |
| --- | ---: | ---: | ---: | ---: | --- |
| Overlapping handoff | 122/122 | 100% | 0 | 0.008 m | 57.96 s, complete |
| Outage and late frame | 110/122 | 48.3% | 2 | 0.007 m | Hold, original identity unconfirmed |

The clean exercise records three camera source additions along the same target track. The dropout removes 15 frames and makes one further frame arrive with an incompatible clock; 34 ticks lack the original identity, so no complete traversal or elapsed completion time is recorded. Each report contains the plan ID, original campaign receipt, calibration and synchronization summaries, matched positions, evaluation counts, explicit findings and a reproducible digest. It is review evidence only. The current plan reconstructs the report independently before accepting a hotel review. A downloaded file's digest establishes content integrity without establishing authorship.

The completion gate requires an uninterrupted original pickup-to-handoff identity, a cross-camera handoff, no dropped late frames or unresolved associations, IDF1 ≥ 80%, zero identity switches, matched position RMSE ≤ 0.5 m and held-out calibration error ≤ 0.1 m. An outage or ambiguity requires Grace's further review. XIO Connect receives the bounded evidence file for comparison. It is not a command, approval or a physical result.

## Public warehouse validation

This is an independent run against [Erik Kokalj's Warehouse Digital Twin benchmark v3.0.0](https://github.com/Erol444/warehouse-digital-twin/releases/tag/v3.0.0) and the [synthetic warehouse dataset](https://huggingface.co/datasets/erik-kokalj/warehouse-fisheye-360), CC BY 4.0. The open repository contains no blanket software license. We implemented our own tracker and projection; no upstream source, video, model weights, archived tracks or descriptors are included in BrainSNN. Public archived detector results are used solely for this evaluation. The reference benchmark's published performance used a different pipeline and a broader camera set; these numbers are not a replication of its tracker.

Use the full continuous 120-second Shift 03, every tenth 30 Hz source frame (3 Hz, 360 time ticks). The initial overlapping pair is F19/F35 in receiving, selected in the dataset card. The archived equidistant intrinsics, camera poses and registered static-mount metric transform supply the calibration. The tracker independently projects each estimated detector floor contact to the common floor. The independent reference is sampled at the same time ticks from the 6 Hz ground truth and restricted to the geometric union of selected views, inside 400 px of the fisheye center. Occluded actors in that region still count as missed. Match evaluation uses a 1 m metric gate. Development baseline and final results were measured on the same synthetic shift. The second overlap F31/F15 is a separate view selection on the same shift with the final settings fixed; it is not an independently filmed site.

| Configuration | Overall IDF1 | ID switches | Matched RMSE | Forklift IDF1 | Gate |
| --- | ---: | ---: | ---: | ---: | --- |
| F19/F35 initial geometry-only development snapshot | 55.20% | 81 | 0.262 m | 34.55% | Hold |
| F19/F35 final (elapsed-track penalty, smoothed velocity) | 53.59% | 64 | 0.261 m | 39.74% | Hold |
| F19/F35 optional synthetic appearance ablation | 48.86% | 90 | 0.261 m | 39.74% | Hold |
| F31/F15 separate overlap, final geometry-only settings | 50.64% | 81 | 0.318 m | 38.29% | Hold |
| F19/F35/F31/F15 four-view stress, final geometry-only settings | 30.16% | 237 | 0.225 m | 18.20% | Hold |

The final two-view run matched 3,762 of 4,161 reference positions, with 399 missed and 608 extra predictions: precision 86.09%, recall 90.41%. It recorded 122 cross-camera handoffs and 33 ambiguous ticks. The revised motion logic reduced switches and improved forklift identity F1 while overall identity F1 declined. Optional archived descriptors on synthetic people and the four-camera stress increased identity errors. All external runs fail the identity review gate. Coverage and projection can be useful while identity continuity still needs more work; no autonomous field outcome inference is qualified by these measurements. Time outside the camera union can cause legitimate track termination, multiple detections can correspond to one asset, and geometric overlap alone cannot establish identity.

Evidence is in [`multicam-warehouse-validation-2026-12-22.json`](evidence/multicam-warehouse-validation-2026-12-22.json). Archive SHA-256:

- `camera-lab-30hz.zip` — `e23978a4a3808e8f70da0498f90ea0a404928dcd551c3916725cd2dbb9bd2550`
- `labbenchmark.zip` — `51d34be1af7be210a80b53210779d5a4e7f6702e038892b7c1179fb24fb248a8`

Reproduce the final geometry-only runs from the repository root with the two archives stored locally:

```bash
node scripts/world-multicam-warehouse-benchmark.mjs /path/camera-lab-30hz.zip /path/labbenchmark.zip
node scripts/world-multicam-warehouse-benchmark.mjs /path/camera-lab-30hz.zip /path/labbenchmark.zip --cameras=31,15
node scripts/world-multicam-warehouse-benchmark.mjs /path/camera-lab-30hz.zip /path/labbenchmark.zip --cameras=19,35,31,15
# Optional synthetic-only descriptor ablation; Python with NumPy required.
node scripts/world-multicam-warehouse-benchmark.mjs /path/camera-lab-30hz.zip /path/labbenchmark.zip --synthetic-appearance
```

The optional synthetic descriptor ablation reads the archive's feature vectors locally, runs no recognition model and is disabled by default. Inference, capture, synchronization network delay, actual camera accuracy and physical site validation remain unmeasured. These commands do not invoke cloud inference or upload data. The resulting report includes local association wall time separately from full inference throughput.

## Operator-local contacts adapter

`node scripts/world-multicam-track.mjs reviewed-contacts.json > tracks.json` accepts a bounded JSON file with `schema: "brainsnn.multicam.contacts.v1"`, `source: "operator-reported"` or `"simulation"`, `units: "m"`, `frame: "right-handed-y-up-local-m"`, `metricScaleReviewed: true` and `trial` containing `cameras`, `frames`, `tickCount`, `periodMs`, and optional numeric tracking settings. Camera definitions include `id`, `clockOffsetMs`, and `calibration`; frames contain `camera`, `timestampMs`, `arrivedAtMs` and `detections` of `kind`, `uv`, `confidence`, optionally non-person appearance descriptors. The operator calibrates the camera and produces contacts using their authorized detector; this tool processes evidence without camera access or external calls. It refuses person appearance vectors on operator-reported data. `trackMulticam` validates bounded camera and frame counts and rejects out-of-window frames.

Output `brainsnn.multicam.tracks.v1` holds common-floor contact trajectories, contributing camera IDs, per-tick gaps and ambiguities, input integrity hash and calibration source declarations. It is explicitly unverified. Additional measured object dimensions, pose and ego trajectory are needed for `brainsnn.registered-replay-input.v1` in World Replay; the adapter does not invent them. Connect real observations to the corresponding project review only after confirming measurement quality, permissions and site context.

Focused verification: `node --test tests/world/grace-multicam-tracking.test.mjs tests/world/grace-tracking-feedback.test.mjs`.
