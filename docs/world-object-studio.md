# Object Studio

[Open Object Studio](https://www.brainsnn.com/world/objects.html) in World Builder under **Edit a 3D scene**. Choose the living room, robot workshop or one of two reconstructions of the same desk. All editing and physics run on the device. **Save scene** keeps a file you can reopen.

## Try the workflow

1. Choose **Living room**. The vermilion vase starts selected. Drag to orbit, pinch or scroll to zoom, and select a mesh or pick its name. **Isolate** lets you inspect the underside. The arrow keys orbit, F focuses and 0 refits the scene when the canvas has focus. If WebGL is unavailable, the plan view shows projected bounds and supports selection and motion review.
2. Move the daylight control toward Night. Toggle the sun and lamp separately. Edit the selected object's tint, metalness or roughness. When a captured mesh has vertex colours, the tint multiplies those colours. Reflections and light use a studio lighting model. The original photographic shadows can remain visible in captured RGB.
3. Select **Push object** and run a trial. Scrub the three seconds, select another object to inspect its displacement and contacts, then return to editing or keep the visible frame as an undoable edit. **Save trial** includes the inputs, input digest, frame sequence and report. Open that JSON to rerun the experiment. On import only checked inputs enter the solver. Supplied outcomes are ignored.
4. Choose **Keep** to place an object on the tab's shelf. Switch rooms, select a destination surface and choose **Place here**. Position is in metres, Y points up. Placement uses the highest overlapping box and may put a part above a shelf or an overhead obstruction. Check the result. The source mesh and original source reference stay with each copy. **Save selected object** creates a one-object scene you can load into another shelf.
5. Open the original **Robot workshop** and run **Robot push**. The simulated arm lowers its open fingers, pushes the part, lifts and returns. Only contact forces move the part. This exercise is tied to the authored arrangement, dimensions and physical inputs. Editing those requires reopening the original example to use the arm trial. Other trials work on edited layouts. The example has no connection to a real device.
6. **Export GLB** writes one node per scene object with transforms, base colour, roughness, metalness and any retained vertex colours. Node extras carry IDs, source references, dimensions and physics inputs. Scene extras preserve preview lighting settings. A conventional glTF reader sees editable meshes. Physics, replay and studio lights need a compatible consumer. Export always uses the editable layout, so keep a trial frame before exporting it.

## Edit a room and compare designs

Open [Plan a room](https://www.brainsnn.com/world/objects.html#design) for an authored room or choose **Open a file** and load a compiler-generated `room-input.json`. The room input carries the original scene, its canonical bytes, revision and hashes. Use a saved studio scene to continue editing. A raw compiler `scene.json` by itself lacks the required binding.

1. **Select a finish target.** Choose Wall or Floor for quick access. Select another surface directly in 3D or from the object list. Switch the wall side between local +Z and −Z. A wall divided around an opening shares a finish across the matching face on every piece. Each wall has one active finish side. Changing sides returns the previous one to its base material. Visible vertex colours stay in the source mesh.
2. **Try a material.** Choose paint, wood, stone, porcelain, carpet, concrete or epoxy. Pattern repeats are based on model metres. At 1× the boards are 18 cm wide and the tiles are 60 cm square. The preview applies the selected scale and angle in the surface plane. Colours, grain, joints and lighting are illustrative. A swatch changes no geometry, friction or thickness. **Restore finish** returns to the saved tint. The fallback plan view only shows a representative colour.
3. **Move, remove or replace an item.** The catalogue includes a compact table, lounge chair and two-seat sofa. Replacements retain the object's ID and the bottom elevation of an upright object. The new geometry and mass are authored estimates. Inspect collisions and other supported items after every change. Previously hidden floor remains unknown to planning. A selected object in a multi-part authored example can be just one component, such as a tabletop.
4. **Compare Before and After.** Before temporarily displays the opened source with original lights and objects. Editing and export are paused during comparison. Undo steps backwards through recent edits. For ordinary studio scenes, select **Include the original** before saving to retain removed geometry for future comparisons. Otherwise the saved scene becomes the baseline on reopening. Metric room saves always retain their input for draft verification. Keep source files private and check the 32 MiB scene limit.
5. **Save or export.** The GLB keeps the selected swatch details in node extras, with embedded patterns on UV-mapped geometry. An ordinary GLB reader can show the chosen materials. It cannot recover the original baseline, certify a physical route or apply a design draft. Keep the JSON scene for continued editing. The compiler accepts a narrower set of named room finishes and furniture operations.

## Import a capture

| What you have | What to do |
| --- | --- |
| Ordered photos or a video | Run the [local photo workflow](world-photo-objects.md) with a scale reference. Choose geometry clustering, saved image masks or a local Mask R-CNN model. Open its objects.json file. This processing needs a configured local Python environment. |
| A registered metric worker job | Convert its [camera masks and cloud](world-object-scene-capture.md). Supply the original job to replay the visibility and membership tests. |
| A PLY or SPLAT | Open the file here or select **Open Object Studio** in **Arrange a room**. The viewer sends the original scan to the new tab through a temporary same-origin channel. Set metres per unit and a grouping gap. [Scan grouping](world-object-decompose.md) uses visible positions and colour. |
| A reviewed group in the scan editor | Export its .brainobject and open it as a mesh or add it to the shelf. Select this route for boundaries you want to control manually. |

**Desk · four photos** and **Desk · RGB-D** are derived from the [same licensed TUM recording](../brainsnn-r3f-app/public/world/examples/semantic-room/README.md). The RGB experiment uses four views, supplied intrinsics, a baseline and an up vector. It retained a desk, a small monitor fragment and a book proposal. Depth-assisted fusion separately supported a chair. The RGB monitor fragment covers only about 3% of the reference monitor pixels in a reserved photograph. These results do not measure cross-site accuracy.

**Missing coverage** can show a separate [mask envelope](world-object-envelope.md) in amber. It estimates where volume could exist given the masks. It cannot resolve hidden surfaces or determine occupancy. Use a matching envelope with the original scene bytes. Editing or simulating removes the overlay. Its geometry stays out of the shelf, exports and collision checks.

## Bounds and evidence

A scene uses `brainsnn.object-scene.v1`, right-handed Y-up metres and up to 160 objects. Object rotations use quaternion order X, Y, Z, W. Local mesh coordinates lie within half of the declared dimensions about the centre. The combined source-mesh budget is 150,000 vertices and 240,000 triangles. JSON imports are capped at 32 MiB. Preserve the original capture, calibration and receipts. A file digest binds bytes and cannot authenticate who made them.

The fixed-step Cannon solver runs at 180 Hz and samples playback at 30 fps. It reports final displacement, angular tilt, distinct contact pairs and first contacts. Moved means at least 1 cm final displacement. The tilt count excludes spherical colliders and uses a 60° threshold. The solver uses boxes for meshes, spheres for round balls and 12-sided cylinders for round upright cylinder geometry. Mass, friction and bounce are editable estimates. Collisions can be missed at high speed. The solver refuses deep starting overlaps and excessive contact loads. Adjust body positions or use fewer objects when it refuses.

A push applies an offset impulse. The earthquake applies horizontal acceleration over two seconds. Zero gravity includes an initial nudge. Pulling a support moves it as a rigid body. The simulation has no flexible cloth, certified contact models, hardware commands or robot clearance approvals. No model fills unseen areas of a captured mesh or estimates physically measured optical properties.

This is an independent BrainSNN implementation informed by [Hanyang Kong's SceneSmith demonstration](https://www.linkedin.com/posts/hyokong_3dreconstruction-computervision-embodiedai-ugcPost-7537575686987792384-hJFr/). It includes original authored rooms, the existing first-party mapper, detector integration and a local simulation editor. No performance comparison with SceneSmith was run.

## Run checks

Use the app's lockfile and Node 22.6 or newer. The browser smoke requires Python Playwright with Chromium. The two capture guides list the additional native dependencies.

```sh
cd brainsnn-r3f-app
npm ci
npm run build
node --test src/world/object-*.test.js ../tests/world/object-*.test.mjs ../tests/world/photo-objects.test.mjs
cd ..
python tests/world/object_studio_browser_smoke.py
python tests/world/object_finishes_browser_smoke.py
python -m pytest -q tests/world/test_semantic_object*.py tests/world/test_slamer_photo_objects.py
```
