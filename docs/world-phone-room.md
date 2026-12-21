# Phone to Room

[Open the editor](https://www.brainsnn.com/world/phone-room.html) from the Spatial Engine or Site Rehearsal. The starting room is an authored exercise with five views, a 60 cm tile and one independent check. The clip workflow processes frames in the browser. It does not send the clip to a server, invoke a paid model or drive hardware.

## Capture and solve

1. Measure a rectangular reference on a flat floor. Prefer a large, distinct rectangle. Record its width and depth, plus separate checks across the room and near the farthest opening. Use one lens without zoom or cuts. Avoid strong lens distortion, steep grazing angles, moving objects and changing stabilization crops.
2. Open a short, seekable MP4, MOV or WebM that the browser can decode. The editor samples eight views, up to 960 pixels on the long side. The limits are 256 MiB and five minutes. Slow, short motion between views helps. Seek times represent requested positions in the clip. The original pixels stay outside the saved project.
3. Enter the width in centimetres and depth if different. A blank depth assumes a square. Supply focal length in displayed image pixels if calibrated. Otherwise include an oblique view with both sets of parallel edges converging. The fit assumes square pixels, a centred principal point, one lens and negligible distortion.
4. Try **Find tile** or mark four corners clockwise from the far left. Keep the first corner on the same physical corner across views. The detector can select the wrong rectangle. Check that every side spans at least eight pixels. Drag to refine a mark, turn off **Snap** if it picks the wrong edge, or use the arrows for one pixel and Shift with an arrow for a quarter pixel.
5. Mark the perimeter clockwise with **Floor corner**. Use **Existing point** for repeat observations. Set **Top above point** for the ceiling or an object height. For an opening, select a wall and mark the floor directly below each jamb. For an item, mark the opposite corners of a rectangular footprint parallel to the reference edges.
6. **Track forward** proposes positions until a point loses agreement, a view is excluded or an existing annotation would be overwritten. Inspect the proposed views. Exclude incomplete frames or adjust them manually. When the reference disappears, mark four previously located floor points clockwise around a convex area and select **Use four shared points**. A transferred view can accumulate drift.
7. **Solve room**, switch between orbit and the matched camera, and inspect overlay alignment at each timestamp. Supply two labels and an independent length in metres under **Check an independent length**. Set the allowed error in centimetres. Check several directions and distances. Pin a version with **Compare against this version**, correct a mark or size, then solve again to see the changes.
8. Save the project before leaving. It retains the active marks, source and frame digests, inputs and the report. Excluded and unmarked views are preserved separately for editing. Only the active views feed the solve and geometry exports. Reopen the project first, then open the same video to restore the pixels. A different file opens as a new project. A different pixel digest for the same file prevents automatic reattachment.

## Compare a phone measurement

After solving, choose **Measure with your phone**. The [phone measurement tool](world-phone-measure.md) opens in another tab. Capture two passes across the same two floor marks, such as the bases of the left and right door jambs. Use **Save phone JSON** or save a capture from the iPhone app. Return to **Compare a phone measurement**, open the JSON and pick the two matching floor labels. The example doorway uses **J1** and **J2**.

The panel recalculates the mean 3D length and the difference between passes from the four recorded hits. It compares this mean with the straight line between the selected X/Z positions. A phone mean of 0.90 m across J1 and J2 in the 1.00 m example doorway reads **10.0 cm shorter**. Recheck the endpoints and scale if the readings differ. A close match can still hide a shared error.

Use a level floor. The panel asks for a rescan if the endpoints differ in height by more than 2.5 cm in either pass. This is a screening rule. It cannot establish whether the marks refer to the same physical points. The editor accepts only two-pass phone JSON, and keeps the comparison in this tab until a new solve, edit or reset. The known tile still defines scale. Phone estimates stay out of independent checks, saved projects, exports and review decisions.

## Reading the result

A known rectangle defines X and Z in metres. Y is up. The solver estimates a camera pose per view and refines it against repeated floor marks. The shared focal estimate uses eligible perspectives. Vertical estimates use the top and foot on the same upright. Check lengths are held out of fitting. Reprojection RMS measures image fit. It cannot detect a consistently wrong reference. A good check in one area can still hide an error elsewhere.

The record labels reference sizes, inferred measurements, entered overrides and assumptions separately. Spread is the largest deviation of a repeated observation from the reported dimension. Blank spread means there were too few paired observations. Optional `reference.toleranceM` estimates a scale contribution only. Neither value is a bound on total error. The colour tool samples a small patch and relative exposure uses tile luminance where available.

Defaults are 2.7 m ceiling, 0.12 m wall thickness, 2.1 m door height, 0.9 m window sill, 1.2 m window height and 0.9 m item height. Replace them using marks or the advanced input. A box is a footprint proxy. The workflow does not recover hidden surfaces or detailed equipment meshes.

## Export and replay

- **Blender script** exports Python with embedded room data. Inspect it and run it in Blender's Scripting workspace. It creates a separate metric scene with editable parts, openings and an animated camera. The camera can hide the intervening wall for a cutaway. The geometry is retained. Save a new .blend file. The script does not include the clip.
- **Model GLB** and **Object Studio** preserve separate parts. **World JSON** carries the translated floor and obstacle footprints. **Review in Site Rehearsal** transfers the project once in the same tab and recomputes it before loading the map. The rehearsal retains the active marked input and room report digest, then recomputes the dimension evidence, independent checks and room-to-World origin on every replay. Save the rehearsal to preserve this connection; you can also open a Phone Room project directly in Site Rehearsal. Video pixels and inactive editor views stay in the original room project and recording. The map remains generated and unreviewed. Door openings are visual geometry, not automatically authorized travel.
- [Engine SDK](https://www.brainsnn.com/world/BrainSNN-Engine-SDK.zip) 1.4 accepts `brainsnn.phone-room.v1` marked input up to 1 MiB, 64 views and 32 perimeter corners. The [CLI and JavaScript examples](../brainsnn-r3f-app/engine-sdk/README.md) cover solving, comparing, verifying and exporting. The local `brain_phone_room` tool takes marked observations. A replay checks the computation. Keep the original video and independent measurements to establish provenance and scale.

## Implementation and testing

The workflow was inspired by [André Lindenberg's post](https://lnkd.in/p/gJ_wFw7T) about [blender-anything](https://github.com/TiElixir/blender-anything). It uses BrainSNN's own camera, geometry, World and export code. No third-party plugin installation is required.

Run `node --test tests/world/phone-room*.test.mjs tests/world/spatial-engine-package.test.mjs` from the repository root. With Blender installed the native test also checks the generated scene. Build the app, install Playwright Chromium, then run `node tests/world/phone-room-browser-smoke.mjs` to exercise the production renderer and synthetic video on desktop and mobile. Real field accuracy requires separate site trials against independent references.
