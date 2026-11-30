# Validate a delivery bay on two visits

Use this local benchmark before relying on a fixed camera's *occupied candidate* flag. The reference is a reviewer's judgement of what is visible in each original frame. An unknown detector result never asserts that a bay or route is clear.

## Gather the visits

1. Record two separate visits to the same marked bay with the camera in the same position, crop and orientation. Include deliveries, visible empty periods and occasions when the bay is obscured. Sample the visits by a predetermined interval rather than selecting frames based on detections. Label at least 100 distinct **scorable** frames across both visits. Include both occupied and empty examples in visit one. In visit two, include at least 10 occupied and 20 empty examples so a single error changes recall by at most 10 percentage points and false-positive rate by at most 5.
2. Run the [local detector](../../robotics/site_camera_detector/) on each recording. Save the two observation bundles as `first.json` and `later.json`. Use different visit IDs and each recording's capture start in UTC. Keep the same camera ID, fixed view ID, output dimensions, detector weights, provider, extraction threshold and nominal sampling interval. The frame-count caps may differ when visits have different lengths. Set these before inspecting the results. The second visit must begin after the last frame used from the first. Each bundle can contain up to 128 frames and 24 MiB of evidence.
3. In the Work Schedule camera panel, open `first.json`, draw the bay on a frame, choose the object classes that define occupancy and export `bay.json`. Keep this original zone for both annotation forms. A moved, zoomed or re-aimed camera requires a new view ID, registration and calibration. The software cannot establish camera stability from the IDs alone.

## Label and freeze

Run from the repository root with Node 22 or newer. Every output command creates a new file. Preserve the originals when rerunning.

```sh
node scripts/world-site-camera/benchmark.mjs annotate --evidence first.json --zone bay.json --out first-review.html
```

Open the standalone HTML locally. It displays the original JPEG and outlines the registered bay. The reviewer can label the frames without seeing the detector's output. Enter the reviewer and capture origin, then choose **Occupied**, **Empty** or **Unscorable** for every frame. Treat an object outside the ground footprint as outside the bay. Give each unscorable frame a reason, such as “parked vehicle hides the bay.” Download the JSON and save it as `first-labels.json`. Partial downloads can be resumed in the same form.

```sh
node scripts/world-site-camera/benchmark.mjs calibrate --evidence first.json --zone bay.json --labels first-labels.json --out frozen.json
```

The full registration, including its anchor rule, is frozen. Both visits use that same rule. Existing v1 zones use the box bottom center. An explicitly registered v2 box-center zone keeps its anchor in the frozen setup and held-out report.

The calibration command takes only the first visit. It evaluates the extraction floor, the original zone threshold and a 0.05-spaced grid through 1.0. Among thresholds achieving 90% recall, it selects the lowest false-positive rate, then the highest recall and highest threshold. If none reaches 90%, it prioritizes recall first, false positives second and the highest threshold last. The frozen JSON records every trial, the selected threshold, the verified zone, the detector settings, the first visit’s sampling interval and frame cap, the first-visit frame hashes and a checksum.

## Score a later visit

Keep the second visit out of threshold and zone selection. Use the same original `bay.json` when creating its annotation sheet. Save the completed labels as `later-labels.json`.

```sh
node scripts/world-site-camera/benchmark.mjs annotate --evidence later.json --zone bay.json --out later-review.html
node scripts/world-site-camera/benchmark.mjs score --evidence later.json --frozen frozen.json --labels later-labels.json --out score.json
node scripts/world-site-camera/benchmark.mjs export-zone --frozen frozen.json --out calibrated-bay.json
```

The exported zone can be opened in the camera panel to use the chosen threshold. The scorer reports per-frame truth, candidate or unknown, each visit’s nominal sampling interval and frame cap, excluded frames with reasons, coverage and counts for each error type. Score exits with 0 for a passing field benchmark, 2 for a completed illustrative, insufficient-data or missed-target result, and 1 for an input or execution error.

| Held-out measure | Calculation | Acceptance criterion |
| --- | --- | --- |
| Occupied recall | Flagged occupied reference frames divided by all occupied reference frames | At least 90% |
| False-positive rate on empty frames | Flagged empty reference frames divided by all empty reference frames | At most 5% |
| Scorable coverage | Occupied and empty reference frames divided by all frames, per visit | Report coverage and all reasons for exclusions |

An unknown detector output on an occupied reference frame counts as a miss. An unknown output on a visible, manually labelled empty frame counts as unflagged in the benchmark. Obscured reference frames stay in the report with their detector output and are excluded from the two rates. A missing denominator yields a null rate. Authored footage always scores as illustrative. A passing rate describes the held-out footage of this bay and viewpoint. Operational clearance, site-wide performance, physical robot access and survey accuracy require different evidence.

The input checks reject repeated visit IDs, identical original source hashes, identical encoded JPEGs within or across visits, incompatible detector settings, a changed nominal sampling interval and altered frozen setups. A hash binds specific bytes. It cannot detect an independently re-encoded near-duplicate or verify who labelled a file. Keep the original recordings, field notes, labels and the preselected sampling interval. If you change the setup after scoring, collect a new held-out visit.

### Label format

The annotation tool creates `brainsnn.site-camera-labels.v1` with the camera, view and visit IDs, the evidence file checksum, original source checksum, zone checksum, reviewer and capture kind. Each input frame has one such entry.

```json
{
  "id": "frame-0001",
  "imageSha256": "<SHA-256 from the observation bundle>",
  "capturedAtUtc": "2026-11-29T15:00:00.000Z",
  "truth": "unscorable",
  "reason": "The parked trailer obscures the delivery bay."
}
```

A reproducible [public parking-space check](./public-parking-proxy.md) tested this procedure on 128 externally labelled frames. Its held-out false-positive rate was 67.9%.
