# Design a room from a capture

Use the [furnished room](https://www.brainsnn.com/world/objects.html#design) to try a proposal immediately. The dimensions and furniture in that example were authored. No camera, account or model service is required.

## From walkthrough to proposal

1. Start with overlapping views from a [phone walkthrough](world-slamer-v2.md). Include the floor and a measured reference. Check registration, scale and gravity before using dimensions. For early visual review, open the point cloud or the resulting objects file in [Object Studio](world-object-studio.md). A collection of candidate meshes alone does not establish a floor or a room boundary.
2. For a room with known scale, use the [scene compiler](world-room-design-compiler.md) worker's `room-input.json`. Open the file in Object Studio. The browser checks the source and revision digests. It displays placed components as boxes, splits walls around openings and retains unplaced observations in the source. A digest identifies content. It cannot establish survey accuracy or permission to use a recording.
3. Select a wall, floor or object. Apply swatches, change lighting, move a piece of furniture, replace it with a catalogue model or remove it. The Grace brief accepts a short list of explicit local commands. Try **Walls sage, floor oak, move table 24 cm forward** or **Replace sofa with lounge chair**. Forward increases Z. Review edits before applying. The brief sends no request to a hosted assistant.
4. Compare the original and proposal. Save the scene to reopen both, save the textured GLB for viewing or download a room draft for [reproducible compilation](world-room-design-compiler.md). The compiler accepts named finishes, catalogue replacements, planar rotations, translations and removals. Save custom meshes and colours as a studio scene. The original evidence remains unchanged.
5. Enter a waste percentage and an optional blended material rate in CAD per square metre. The estimate covers selected wall faces less openings and the modelled floor envelope including unseen floor. The example brief covers 25.92 m² of walls and 22.68 m² of floor. At 10% waste and CAD 20/m², the illustrative material amount is CAD 1,069.20 before labour, additional coats and tax. Verify quantities on site before buying.
6. Choose a robot, review scale and obstacles and compare two paths between the same positions. The planner blocks the whole wall footprint, unknown cells and areas previously occupied by moved or removed objects. Obstacles use conservative axis-aligned bounds. Large sets of unseen cells may be combined, blocking extra space. Unplaced detections prevent routing. Edits invalidate the review. A preview never issues a command or establishes clearance.

For photo textures, use the [registered mesh workflow](world-registered-mesh.md) with `--room-surfaces`. Open the textured GLB and matching ownership and appearance files in [Arrange a room scan](https://www.brainsnn.com/world/splat.html). Select individual surfaces to change finishes over the original lighting and texture. This viewer preserves source geometry. Use Object Studio for a layout change.

## Check cameras

Open [Recover camera alignment](https://www.brainsnn.com/world/multiview-lab.html#recovery) for synchronized keypoints from live observations or an earlier recording. Supply calibrated lenses and at least two stable reference cameras. A monitored view can start without its pose when enough noncoplanar correspondences are visible. Reserve a separate camera for independent reprojection checks. Camera recovery outputs a reviewed track and diagnostic report. It does not update the room's source calibration or move a robot. See [the evidence contract and mapped CSV conversion](world-multiview-evidence.md).

## What was exercised

- A local [CaryX AI Everyday Manipulation 3D EM1-0005](https://huggingface.co/datasets/CaryxAI/everyday-manipulation-3d-raw) replay ([CC BY 4.0](https://creativecommons.org/licenses/by/4.0/)) used 32 sampled frames from an iPhone 12 Pro tabletop clip. The mapper registered all 32 and recovered 1,212 sparse and 6,250 stereo points. Only one of three withheld views could be scored. Object extraction used a phone-derived scale and up direction, produced 22 regions and found no floor. Editing two regions, saving and reloading produced identical GLB bytes in Chromium. No original recording is included.
- A separate authored 14,467-point room passed through the Blender worker, browser-compatible draft and Python compiler. The oak and sage example for that fixture covered 18.72 m² and 12.72 m² respectively. A separate native photo bake exercised mobile surface picking, undo and mismatched file rejection.
- The four-camera simulation covers an unknown pose, a 26 cm shift, interruption and return. The mapped CSV fixture contains 1,121 rows. These controlled checks leave native vendor export compatibility, live physical rig drift, site dimensions and physical robot clearance unverified.

To rerun the integration checks, install the app and its browser prerequisites and build the production assets. From the repository root run the following commands.

```sh
node --test tests/world/room-*.test.mjs tests/world/object-*.test.mjs tests/world/multiview*.test.mjs
python -m unittest tests.scene_compiler.test_room_design
python tests/world/room_design_browser_smoke.py
python tests/world/object_finishes_browser_smoke.py
python tests/world/multiview_recovery_browser_smoke.py
```
