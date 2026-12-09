# 4D replay, sensor alignment and environmental context

This workbench completes the first timestamp-bound geometric replay interface at
`/world/?open=world-replay`. It is not SimForge or Dash2Sim's reconstruction
system, a neural renderer, or a closed-loop driving simulator.

## Sources and license boundaries

- [ROADWork4D reader and conventions](https://github.com/anuragxel/roadwork4d-dataset/tree/3a532b5a7427cf7d35e789e7968773b52bf30e46), MIT code, ODC-BY data according to the upstream README.
  No upstream code, video, model or dataset is vendored. The local JSON importer
  follows the released core fields. Data/source media and third-party map
  redistribution rights require review. The test fixture is authored, not a
  real dataset scene.
- [Dash2Sim paper](https://arxiv.org/abs/2606.07366) and [project](https://www.cs.cmu.edu/~dash2sim/).
- [SimForge Neural Recon announcement](https://lnkd.in/p/dJteHtp2): separate road
  layer, pose refinement, sensor anchoring and clock offsets are design
  inspiration. No proprietary assets/code or reported performance imported.
- [Ai2 Vernier](https://allenai.org/blog/weather-downscaling) and
  [model card](https://huggingface.co/allenai/vernier): 100 m forecast
  downscaling, 1–48 h leads, ensemble uncertainty. The OlmoEarth Artifact
  License restricts model use; do not bundle or use restricted weights for
  commercial, military, surveillance, extractive or unauthorized workloads.
  No model execution, forecast retrieval or checkpoint distribution is included.
  The generic grid contract is independent of Vernier.

## Replay

The browser accepts a bounded set of local ROADWork4D core JSONs (manifest,
frames, tracks, ego_trajectory, lanes, and optional buildings) or explicit
metric registered replay JSON. It converts ENU [east,north,up] into right-handed
Y-up [east,up,-north], preserves source frame times, confidence, dimensions and
IDs, and retains original UTF-8 text plus hashes in the exported audit bundle.
No pickle or remote assets are accepted.

The authored work-zone example is explicitly not reconstructed footage. Play,
pause, seek and choose ego/chase/overhead cameras. Interpolation is display-only,
heading uses the shortest angular arc, and missing intervals remain unknown.
The Canvas perspective view clips at the near plane, keeps a separate lane
reference layer, sorts faces, bounds rendering load, and records actual
requestAnimationFrame intervals. Camera smoothing affects the viewer only.
Reduced-motion settings disable camera transitions. No promised 60 FPS or
mobile/GPU performance without the actual qualification results.

Dynamic track time offsets generate separate revision-bound hypothetical
receipts. Baseline samples remain unchanged. Retiming is not an interactive
actor model or safety assessment; no collision, behavioral or physical
qualification. Lane-centre residuals describe nearest reference polyline
distance, not lane occupancy; a deterministic budgeted sample is explicitly
reported for large inputs.

## Calibration and view-support

`brainsnn.reference-alignment.v1`: explicit metric source/reference tie-point
pairs, distinct source digests, at least three non-collinear fit points and two
non-overlapping holdout points. Fit yaw and translation only, with no scale
change or assumed correspondences; report before/after residuals separately
on both sets. A held-out error measurement is not physical calibration proof.

`brainsnn.sensor-clock-audit.v1`: matched monotonic time pairs, constant median
offset and residual distribution. An explicit assumed speed illustrates
distance associated with time offset; drift and rig motion require separate
qualification. The authored fixture demonstrates 30 ms at 15 m/s = 0.45 m.

Camera-to-nearest-ego-sample distance is a source-support diagnostic, not a
visibility/lens/rendering accuracy benchmark. Actual neural 4D training,
LiDAR/camera extrinsics, lens distortion, continuous pose/clock drift fitting,
occlusion-aware novel views and photorealistic closed-loop evaluation remain
separate jobs.

## Environmental context

`brainsnn.environment-grid.v1` is provider-neutral, no vendor model required.
Each grid has provider, provenance, license declaration, explicit UTC issued
and valid times, metric grid spacing, registration SHA-256, and up to 64 ensemble
members of temperature, dew point and east/north wind. Missing members stay
unknown. Nearest cell only; out-of-grid returns unknown. Calculate wind speed
per member before averaging, and report ensemble p10/p90, not guaranteed
confidence intervals or gust predictions. Exact grid source and receipt hashes
are retained. The grid must declare the baseline scene registration. Relative
replay time does not establish absolute forecast/event-time alignment.

License declarations are informational and do not grant rights. Authored
study conditions are not forecasts. No weather-based commands, hazard
thresholds, indoor flow, icing or operational forecast decisions are made.
A commercial licensed weather source and independent validation are required
before operational use.

## Qualification

The Node contracts cover timestamp gaps, wraparound, actual coordinate
conversion, source refusal, separate scenario digests, alignment residuals,
clock offsets, weather uncertainty, mismatch and tamper rejection.
Browser qualification exercises actual Canvas pixels, playback, camera
selection, retiming, downloads and environmental context in Chromium and
WebKit at 1360 and 390 px. The dedicated workflow reports timing on its hosted
runner, not on the user's GB10 or a physical robot. Existing World Builder
tests remain mandatory.

XIO AI Solutions' NVIDIA Inception membership is company-confirmed, not an
endorsement or certification. No GPU qualification or deployment is claimed.
