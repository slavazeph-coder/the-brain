# Loading dock replay

Open **Robotics → Replay a loading dock** in the BrainSNN workspace, or use the **Dock replay** tab in Industrial planning. The direct workspace link is `/world/?open=dock-replay`. Delivery bay review links to the same tool. It operates locally and leaves existing schedule decisions, geometry, equipment and robot routes untouched.

[Erik Kokalj’s example](https://lnkd.in/p/g36RZuZq) inspired this workflow. The illustration, model points and code here are independently authored. **Load example** generates a 16-second manoeuvre, projects 3D landmarks into a single camera, adds pixel noise, outliers and missing observations, then fits the poses from those pixels. Only the illustrated camera uses the authored trajectory. Select the pallet and seek to 5.1 s to inspect a missing observation. Compare the bay totals after the forklift backs away.

## Use an authorized clip

1. Choose **Use a local clip**. Select a short, upright, lens-corrected video up to 128 MiB from a fixed camera. Work with one continuous shot and strong detail. Choose up to 30 seconds at 1–10 samples per second. Shorter sample intervals can help with faster motion.
2. Enter the camera view ID. Define a rectangle on the floor in metres. Facing the doors, start at the near left corner with X right, Y toward the doors, Z up. Add any bay areas using their centre X, width and inward depth from the back wall. Only the declared areas count toward bay time. Door symbols illustrate the layout. They do not detect shutter or container state.
3. Mark six or more known, well-spaced surveyed points with at least two above the floor. Use the guided eight corners if available or enter measured XYZ for each point. Check the pixel fit and visually review projected bay outlines. Save the calibration. Reuse it only when the mounting, zoom, crop, resolution, lens correction and view ID match.
4. In **Objects**, select a forklift, a pallet or both. Enter the actual length, width and height. The forklift length includes forks and the pallet height includes the load. Use the rotating reference to identify landmarks on the first selected frame. Mark at least four clear points with spread in both floor directions. Skip invisible corners. These models assume the illustrated proportions, a level floor and upright rigid bodies.
5. Choose **Track clip**. The local tracker compares small patches at multiple resolutions, checks the reverse match and original appearance and drops weak matches. A turn, uniform texture, repeated pattern or occlusion can lose a point or cause drift. A lost point stays missing until a new clip is marked. Use shorter segments or a trained detector for harder cases.
6. Scrub or play the clip. The graphs and 3D scene use the same observations. The camera shows the original point and its fitted reprojection before smoothing. Height is estimated for the pallet only. The displayed ground speed and travel use horizontal displacement of the filtered base centre. They exclude vertical travel.

## Use detections instead

For a trained local model follow the [RF-DETR adapter guide](../scripts/world-dock/README.md). Select **Download detector setup** to supply geometry and calibration. The detector path requires custom warehouse weights. The supplied example and built-in tracker work without weights or a hosted service.

For another detector, download the example's **Observations JSON** to inspect the format. Use its field structure with your own data and `origin` set to `detector`. Include the original file's lowercase SHA-256 in `videoSha256` and the checkpoint name and lowercase SHA-256 in `detector.name` and `detector.sha256`. The UI checks clip identity when attaching video. Imported model identity and calibration remain operator declarations.

| Field | Meaning |
| --- | --- |
| `schema`, `viewId`, `width`, `height` | `brainsnn.dock-observations.v1`, stable fixed-view identifier, source pixels |
| `controls`, optional `holdouts` | Distinct [X,Y,Z,u,v] rows in metres and source pixels. Use separate surveyed points for checks. |
| `dock` | Width, depth, and bays with id, centre x, width and depth, in metres |
| `tracks` | Stable id, kind, length, width, height and model. Local [x,y,z] landmarks relative to the base centre, +X forward, +Y left. Use 15 points for a forklift or 7 for a pallet. |
| `frames` | Strictly increasing clip times `t` in seconds and an `observations` array. Each observation has a track id and ordered `keypoints` matching its model. Each point is [u,v,score] or null. Use an empty observations array when nothing is visible. |

Limits are 8 MiB, 1–8 tracks and 2–1,200 samples over at most five minutes. Preserve missing samples. Each distinct asset needs its own stable ID. Use **Import observations** and optionally attach the exact original clip for overlay review. Previously exported observation files contain no video. Keep the original separately.

## Reading the results

The normalized linear pinhole fit rejects degenerate controls and requires calibration RMS at most 4 px. Independent points, when provided, must be within 6 px RMS. An in-sample fit alone cannot establish scale or field accuracy. For each object a robust pair search and iterative reprojection refinement estimate X, Y, yaw and optionally pallet lift. The workflow ignores scores below 0.25 and requires at least four inliers, a majority of eligible points and spatial spread. The inlier tolerance is image width divided by 160, bounded to 3–10 px.

An alpha-beta filter smooths motion. Rejected observations, abrupt jumps above 12 m/s and sample intervals above 1.01 s break continuity. These are tracking heuristics. The system reports no speed or travel across a break. Bay duration counts only observed intervals whose endpoints share a bay. Low-speed time uses a 0.1 m/s threshold. Motion noise, sparse sampling and model errors can bias all statistics. A missing asset means unknown.

- **Observations JSON** keeps the input for replay. **Analysis JSON** references its compact JSON bytes by SHA-256 and includes camera fit, raw and smoothed samples, gap reasons and metrics.
- **Motion CSV** includes all samples with explicit status and blank unavailable values.
- After independently reviewing the scale of a site recording, export the 4D tracks and import the registered file in **World Replay**. The fixed camera is the reference pose. The conversion maps [X,Y,Z] to [X,Z,−Y] and moves object anchors to their box centres. Segments stay separate across loss of contact. The example is ineligible.

Before operational use, compare against a separate authorized recording with surveyed checkpoints and independently labelled asset identities, positions, lift heights and bay intervals. Report missed coverage alongside error and measure end-to-end throughput on the target device. No included test establishes field accuracy, physical clearance or real-time inference performance.

## Reproduce the checks

Run from the repository root. The browser check uses Playwright, Chromium and FFmpeg with libvpx. The detector conversion tests use NumPy and FFmpeg for their generated video.

```sh
node --test tests/world/dock-*.test.mjs tests/world/industrial-planning.test.mjs tests/world/operations-simulator.test.mjs
python -B scripts/world-dock/test_detect.py -v
python tests/world/dock_browser_smoke.py
```
