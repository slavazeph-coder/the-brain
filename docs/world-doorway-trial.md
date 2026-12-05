# Check one doorway from two phone walkthroughs

Open [Check a doorway across two walks](https://www.brainsnn.com/world/?open=check-a-doorway-across-two-walks) to compare clear opening width, clear opening height and clear approach width. Take a separate video in each direction. BrainSNN estimates one camera trajectory per video, triangulates the marked endpoints across views, and sets the metric scale with one field reading. Each of the three other readings must agree with the reconstruction within **3 cm in both walks**. A camera-only trial can run on a CPU with COLMAP.

## Collect the field evidence

1. Keep the doorway open at a fixed position. Record two separate MOV or MP4 originals on the same phone. Walk in, stop recording, turn around and start a second recording. Move sideways near the opening to see both jambs, finished floor, soffit and approach from several distinct positions. Save the unchanged originals. Avoid playback reversals or re-encodes of one recording.
2. Choose four spans whose endpoints can be identified on **both** walks. Use one identifiable span for calibration. Withhold the clear width between the jambs, the height between the finished floor and soffit, and the narrowest approach width between two opposing surfaces at the same height. The approach endpoints must lie on geometry expected in the BIM, such as walls or cabinet faces. Mark the same physical endpoints on both takes, even when left and right change on screen. Use tape or a laser to record the four distances in metres, instrument, date and uncertainty. Keep the three check values out of geometry editing and camera reconstruction.
3. In the field form, select both originals, enter the readings, and save the field record. Transfer both originals and the JSON. The record binds their file sizes and SHA-256 hashes. Independent recording, endpoint correspondence and the field readings remain operator declarations.

## Run the camera-only trial

Install the [comparison worker’s CPU dependencies](world-reconstruction-comparison.md), including pinned PyCOLMAP 4.2.1, PyAV, Pillow, NumPy, SciPy and OpenCV. The commands below run from the repository root. Choose fresh output directories.

```bash
trial=robotics.world_worker.doorway_trial
python -m "$trial" prepare --forward /data/walk-in.mov --reverse /data/walk-out.mov \
  --field-record /data/doorway-field-record.json --out trial/cases
python -m http.server 8000 --bind 127.0.0.1 --directory trial/cases
```

Keep that server running while annotating. Open the [forward worksheet](http://127.0.0.1:8000/forward/challenge/control/annotate.html) and the [reverse worksheet](http://127.0.0.1:8000/reverse/challenge/control/annotate.html). The prepared images retain the orientation and pixel coordinates expected by the scorer. Mark every endpoint in at least two separated frames of each take. Prefer three or more well-spaced views. Export each completed worksheet. Save the forward download as `/data/forward.json` and the reverse download as `/data/reverse.json`, or substitute their locations below. In another shell, from the repository root, run:

```bash
trial=robotics.world_worker.doorway_trial
python -m "$trial" run --camera-only --cases trial/cases --out trial/camera-runs \
  --forward-marks /data/forward.json --reverse-marks /data/reverse.json
python -m "$trial" assess --cases trial/cases --run-dir trial/camera-runs \
  --out trial/camera-assessment
```

The report is `trial/camera-assessment/doorway-trial.json`. Open it in [Reconstruction and route checks](https://www.brainsnn.com/world/qualification.html) to review the six held-out estimates, their field readings, residuals, triangulation support, camera coverage, and agreement between the two takes. The 3 cm target applies separately to every reading in each take. If the calibration reading or a held-out reading has uncertainty above 3 cm, that comparison cannot pass. The worker reports its numerical error separately. Each passing walk also needs at least 30 of 32 registered camera poses and consistent turns across the registered sequence. A failed or unavailable check must remain in the result. Assessment exits 0 for passed, 2 for failed and 3 for inconclusive. Invalid input exits 1. The report covers the measured opening and these two views. General survey accuracy, the rest of the BIM, and a robot’s physical clearance require separate evidence.

## Compile IFC and test a simulated route

The full experiment adds COLMAP and VGGT on upright control frames, plus a VGGT orientation check for each take. Supply the local pinned VGGT source and checkpoint, a CUDA-compatible worker, headless Blender, IfcOpenShell and a measured robot profile. When the field record includes the robot profile, omit `--robot`. Otherwise supply a JSON object with `id`, `radiusM`, `marginM` and `heightM`.

```bash
trial=robotics.world_worker.doorway_trial
python -m "$trial" run --cases trial/cases --out trial/full-runs \
  --forward-marks /data/forward.json --reverse-marks /data/reverse.json \
  --robot /data/measured-cart.json --opening entry --approach 0.50 \
  --vggt-source /models/vggt --vggt-checkpoint /models/vggt-commercial/model.safetensors
python -m "$trial" compile --cases trial/cases --run-dir trial/full-runs --out trial/automatic
python -m "$trial" assess --cases trial/cases --run-dir trial/full-runs \
  --builds trial/automatic --out trial/full-assessment
```

The BIM check reopens IFC solids for three checks. It reads the width and height of the named opening and measures the approach at the section identified by the two triangulated approach marks. The measured gap comes from opposing IFC surfaces. The marks select those surfaces, and the held-out tape or laser result is used only for scoring. A missing boundary, a solid containing the section midpoint, or a boundary more than 15 cm from its mark leaves approach width unavailable. The dimensional pass target remains 3 cm for each reading. Keep the first automatic assessment, including missing openings and blocked crossings. For an assisted result, have a reviewer identify each host and derive its opening from geometry with the held-out numbers withheld. Save a [source-bound review](world-bim-review.md) at `trial/reviews/<take>/<control|tagged>/<colmap|vggt>.json`. Compile again with `--reviews trial/reviews` to a fresh destination and assess separately.

The default map requires observed near-floor samples in every quadrant of each free cell. To evaluate a level patch spanning nine sampled cells, select `--floor-support sample-neighborhood` during a separate compile. The saved report identifies which policy was used. The offline crossing must sweep only free cells on the observed map. It must refuse the same directed crossing twice more, first with the observed aperture cells made occupied and then with those cells made unknown. The report retains the changed cells and PGM digests, and leaves the original map alone. A live ROS 2/Nav2 planner, a dynamics simulator and a physical robot require separate trials.

To hand the same three maps to a ROS 2 operator, export them from a passing static check. Use `--direction -1` for the reverse walk.

```bash
arm=trial/automatic/forward/control/colmap
python -m robotics.world_worker.doorway_route_controls \
  --scene "$arm/scene/scene.json" --map "$arm/nav2" --robot /data/measured-cart.json \
  --opening entry --approach .50 --direction 1 --out trial/nav2-controls
```

The export includes PGM/YAML pairs and `route-controls.json`. Configure the Nav2 costmap to preserve unknown space and the planner to refuse unknown cells before replaying the same start, goal and footprint. The command itself does not start ROS 2.

## Review a split wall

When the compiler models each jamb as part of a different wall, generate a separate IFC4 candidate with the observed opening.

```bash
python -m robotics.world_worker.doorway_assembly \
  --case trial/cases/forward/challenge/control --run trial/full-runs/forward/control \
  --build trial/automatic/forward/control/colmap --out trial/forward-assembly
```

The fit uses triangulated jamb and floor-to-soffit endpoints, the calibrated cloud, observed returns on both piers and across the header, and a check for contradictory points in the aperture. The three withheld values stay outside the fit. Two compatible flanks and sufficient surface evidence produce `candidate.ifc`; otherwise `assembly.json` records the reason for abstaining. A triangulated sill below its host base may move up by at most 1 cm when both the base and observed sill are also within 1 cm of the estimated floor plane. The report preserves the camera-derived endpoints, raw elevations and applied offset. The modeled soffit stays at its observed elevation. Larger discrepancies leave the candidate unmodeled. The worker verifies the exported IFC wall, opening, void relation, units, world position, and net wall volume. Review it as a local replacement for the two named flanks. Appending it over the original flanks duplicates wall geometry.

For a doorway fully contained in one wall, run `python -m robotics.world_worker.doorway_proposal --help`. The operator can inspect the proposed host and dimensions before confirming an opening.

## Rehearse without physical field evidence

The checked-in fixture renders two independent virtual walks through an authored opening. It exercises CPU reconstruction, Blender, IFC, and the map checks. The known projected image coordinates and simulated dimensions make this a software test. Real phone inference, measured survey accuracy and physical robot trials must be recorded separately.

```bash
python -m robotics.world_worker.doorway_fixture render trial/rendered-source
for take in forward reverse; do
  python -m robotics.world_worker.doorway_fixture run trial/rendered-source "trial/example-$take" --take "$take"
  python -m robotics.world_worker.doorway_assembly --case "trial/example-$take/case" \
    --run "trial/example-$take/run" --build "trial/example-$take/build" \
    --out "trial/example-$take/assembly"
done
```

A missing or conflicting wall surface can cause abstention even when the original virtual doorway exists. Inspect the run report and the source hashes before interpreting the dimensions.
