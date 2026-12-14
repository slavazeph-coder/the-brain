# Recover a doorway for review

Two surfaces can look like separate walls when a phone scan has few matches above an opening. The [SLAMer](world-slamer-v2.md) doorway trial now searches the original frames for stronger support in that case. It can return a separate IFC opening for review, or explain what to film again. The original model, occupancy map, scores and blocked routes stay intact.

## Measured result

I ran the two existing 32-frame authored videos through SLAMer with image-estimated focal length, Blender 4.3.2, IfcOpenShell 0.9.0 and the default four-quadrant map. [The run summary](qualification/intelligence/doorway.json) retains source hashes, coverage counts, refused outcomes and the separate IFC readback.

| Authored walk | Original support | Additional evidence | Review result |
| --- | --- | --- | --- |
| Forward | 24 of 30 header cells and 19 of 20 second-pier cells | 8,240 accepted five-view tracks. All 70 required surface cells now have at least two spatially distinct returns. | One IFC wall with one verified void relation. Candidate width 1.11578 m and height 2.09108 m. |
| Reverse | 25 of 30 header cells and 19 of 20 second-pier cells | A point in the aperture conflicts with the opening. The retry was vetoed. | No replacement IFC. Inspect the obstruction and film the header and second jamb again. |

The authored dimensions are 1.12 m and 2.10 m. Forward absolute errors are 4.22 mm and 8.92 mm. The fixture provides projected pixel landmarks and a calibration span. Those numbers describe one simulated candidate. Real phone accuracy and automatic landmark detection remain untested.

The pair result was **insufficient evidence**. Both original scenes still had zero IFC openings and zero grid cells marked free. The planner refused both crossings. A better recording must show the threshold and floor on both approaches. Keep unknown space blocked.

## Run on a phone capture

Follow the [two-walk protocol](world-doorway-trial.md) for collecting, preparing and annotating the two original videos. Mark the same two jambs, floor and soffit across views. Use a separate span to calibrate. Reserve the three field distances for scoring. The camera and map workflow uses the existing robot profile.

Install the [CPU requirements](../robotics/world_worker/requirements-slamer.txt), [IFC dependency](../robotics/world_worker/requirements-asbuilt.txt) and Blender. Use empty output paths. If the field form already contains the robot profile, omit the robot argument.

```bash
trial=robotics.world_worker.doorway_trial
python -m "$trial" run --slamer-v2 --slamer-estimate-focal \
    --cases trial/cases --out trial/runs --robot /data/robot.json \
    --forward-marks /data/forward.json --reverse-marks /data/reverse.json
python -m "$trial" compile --cases trial/cases --run-dir trial/runs --out trial/builds
python -m "$trial" assess --cases trial/cases --run-dir trial/runs \
    --builds trial/builds --out trial/assessment
```

The unreviewed SLAMer compile writes `trial/builds/opening-review.json` and a separate `opening-review/` under each completed `<take>/control/slamer-v2/`. Review the reasons in `assembly.json`. A single host uses the existing operator-review path. A split host can produce a local replacement in `candidate.ifc`. Adding that subset over the original walls would duplicate geometry.

The two recommendations are compared independently. Different source videos, matching evidence types and width and height differences of at most 3 cm are required to advance to operator review. A candidate never approves passage. Assessment continues to score the original exported geometry and map.

## Reproduce the authored check

Run with FFmpeg on PATH. The following commands use generated inputs only. Each `fixture-result.json` contains the original route and a separate `openingReview` summary. The retained pair report used those same two prepared cases and runs through the two-arm compiler with synthetic provenance preserved.

```bash
fixture=robotics.world_worker.doorway_fixture
python -m "$fixture" render trial/rendered
for take in forward reverse; do
    python -m "$fixture" run trial/rendered "trial/$take" \
        --take "$take" --engine slamer-v2 --slamer-estimate-focal
done
python -m pytest -q tests/world/test_doorway*.py tests/world/test_camera_scene.py tests/world/test_route_memory.py
```

The standalone command `python -m robotics.world_worker.doorway_assembly` accepts `--recover-tracks` for an existing unreviewed SLAMer video build. Its exit code is 3 on abstention. Omitting the option reproduces the original support check.

## How the check works

The jamb plane selects which corners to follow, including corners inside the presumed opening. Each window needs five consecutive registered rasters with distinct hashes and at least 25 cm between the end cameras at the calibrated scale. Bidirectional Lucas–Kanade flow rejects poor matches. Endpoints determine depth by triangulation. All views must have positive depth and less than 0.7 pixel reprojection error. The end rays must be at least 5 degrees from parallel or antiparallel.

The second check appends those observations to the original cloud for this fit only. It requires two returns per surface cell after centimetre voxel deduplication. Every raw return can veto the aperture, including coincident samples. Missing evidence, inconsistent poses, and visible obstructions cannot be fixed by projecting synthetic points. The tests include an independently translated textured panel covering the opening, missing views, altered files and a disagreement in a middle frame.

The review records source and tracker hashes and preserves accepted observations in `tracks.npy`. Open it with `numpy.load(path, allow_pickle=False)`. Each row contains the zero-based prepared start index, world XYZ in metres and five prepared pixel pairs in chronological order. Overlapping tracks may reuse features. The reconstruction shares the original poses and calibration, so independent survey and physical robot checks are still needed.
