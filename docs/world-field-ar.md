# BIM field view

Open [BIM field view](https://www.brainsnn.com/world/field-ar.html) directly or choose **Review a building → Align BIM with a site view** in World Builder. Use the top-level page if the browser restricts camera access in an embedded tool. Files, marker detection and registration stay on the device. A camera requires HTTPS or localhost, explicit permission and a browser that exposes camera capture.

## Practice without a camera

1. Move **Viewpoint**. The room is a drawing in perspective. The app detects the marker in those pixels and fits a fresh pose. The drawing supplies its own calibrated lens.
2. Choose **Mark point**. On the plain picture, tap the upper right corner of the black window frame. The blue point shows the prediction and the orange point shows the tap. Change the viewpoint to clear the check.
3. Open **Wall layers** and slide **Peel back finish**. Select the board, insulation or stud layer to read the practice specification.
4. Under **Clashes**, select the supply duct and **Preview reroute**. The crossing with the sprinkler main disappears after the planner drops the middle section by 282 mm. The geometry check runs again on the modified copy. Use **Restore design** to compare.
5. Open **Systems**, choose HVAC and play the dashes. They follow design point order. No airflow or pressure has been measured.
6. Save a review ZIP before switching models. Closing the tab discards this view.

## Prepare a site review

- In [Trade coordination](https://www.brainsnn.com/world/?open=trade-coordination), apply edits and choose **Open current design in AR**. Only the current committed design is copied to the new tab. The handoff expires in 30 seconds. A changed source or pending edit blocks it. Alternatively open an IFC slice, metric compiled scene, World map, trade model, design package or saved coordination JSON (16 MiB input limit).
- The existing coordinator supplies metre-based, right-handed Y-up **bounding boxes** and explicit routes. Opening raw IFC preserves supported element IDs and does not derive concealed layers or pipe centerlines. Prepare a bounded model with geometry for all required elements. Use Trade coordination for authored routes. Validate scale, origin and orientation against site control.
- For a square, use **Get marker**. Print the A4 SVG at actual size. The default black edge is 160 mm. The generator supports 60–170 mm. Measure the black square after printing and enter the measured width in metres. Mount flat on a vertical surface, arrow up. Enter the centre in model coordinates. Zero yaw faces +Z. Positive yaw turns toward +X. Show one complete marker with white space all around it. Avoid glare. Use a close unobstructed view. Each deployment uses the same pattern, so the code cannot identify a particular wall.
- For a window, door or other **known vertical rectangle**, enter its width, height, centre and yaw. On an imported model, selecting a box in Align and choosing **Use face as reference** fills these fields. Verify that the actual rectangle matches the axis-aligned box. The face of a bounding box can differ from an as-built opening. Confirm any rotation.
- Set the horizontal field of view for this lens, orientation and crop. The initial 65° assumes a centred pinhole with square pixels. For calibrated views, expand **Calibrated image** and enter the source resolution, focal lengths and principal point in pixels. Calibration scales with the image, and a different aspect ratio is rejected. Use undistorted images. Wide-angle distortion, stabilisation and autofocus changes can affect the result.
- Enter a **separate** clearly visible control point with known coordinates and your review threshold. The starting 25 mm is a display preference. Apply setup before capturing. Save the setup if you will revisit. Coordinates bind to the hash of the original model revision. Camera calibration still has to match the device and crop on return.

## Align and inspect

With the square, use **Start camera**. The app requests video only and estimates a pose from the same pixels it displays. Pose requires four visible corners, correct orientation, adequate projected size and a bounded projection residual. The overlay disappears on a missing marker, invalid fit or stalled feed. It can reacquire on a fresh square. Freeze stops the camera. Stop clears its image. The app releases camera tracks on page hide. The maximum live raster edge is 1,280 pixels.

For a rectangle, freeze and tap the four corners in order starting at upper left, then upper right, lower right and lower left. Tap as viewed from the front. Keep the framing still and choose **Track corners** for a short camera movement. This is a local texture tracker. It checks the patches against the initial view and in reverse. It withdraws the overlay when a corner, the correct resolution or a pose is lost. It stops after ten seconds. Reacquire from a new freeze. Large movement while restarting the camera, repetitive trim and low contrast can prevent tracking.

You can also add a JPEG, PNG or WebP (24 MiB, 50 MP, resized to 1,920 pixels on the longest side). Check lens orientation and crop again. The app can detect a printed square or accept four manual corners. A photograph uses a fixed pose.

**Check alignment** uses an independent tap on a still image. Its estimated offset is the distance in the image plane at the predicted depth, computed separately for X and Y from pixel residuals and focal lengths. It is insensitive to some depth errors. A low corner residual alone cannot establish scale or accuracy. Competing tilt estimates, a bad reference size or a misidentified point can give a convincing but wrong overlay. Review several locations and distances independently. Never use the display to locate concealed hazards, authorize drilling, certify tolerances or approve construction.

## Walls, routes and readings

For an imported axis-aligned wall, select its envelope, choose the facing direction and enter one layer per line in **Wall layers**, back to front. Example input follows.

```text
Gypsum board, 12.5
Mineral wool, 90
Gypsum finish, 12.5
```

Thickness is in millimetres. Up to twelve layers fit within one selected wall at a time. Unassigned depth stays explicit. Patterned lines illustrate materials, without establishing stud spacing or actual installation. The practice wall has separately authored overlapping framing and insulation.

The overlay is an X-ray review without real occlusion. Above 120 visible pieces the renderer uses wireframes to reduce fill cost. Up to 32 issue pins are drawn. The inspector lists the first 100 issues. All model issues are retained in the ZIP. Rerouting preserves the endpoints, rechecks model envelopes, and excludes locked and drainage routes. A geometrically clear proposal still needs review for capacity, fall, fittings, access and compliance.

In **Systems** download **Get template** for the current model. Populate only the routes with real samples and delete unused rows. The header is `brainsnn.field-readings.v1` with the exact model SHA-256. Each row needs a routeId, UTC time ending in Z, source, metric, numeric value and unit. Use **Load readings** for an offline snapshot. Where supported, **Follow file** rereads a user-selected local JSON file every three seconds while Systems is open. A site adapter can update that file. Samples over a minute old are marked while following. The latest three for a selected route are shown. Invalid updates stop following. Readings are operator-supplied, unauthenticated and excluded from proposed layouts.

## Review package and tests

**Save review ZIP** includes a plain raster, a marked PNG, the displayed model, setup and a review with full camera transform, observed and predicted error information, model issues, source and file hashes. A proposed route includes the original model separately. Setup always refers to that original revision. When supported, it includes coordination IFC and BCF issue viewpoints referring to that IFC. Large issue sets or unsupported exchange data are identified in review.json. Unpack and open the original model and setup to repeat the alignment. The ZIP can contain identifiable site images, rates, notes and service readings. A digest detects changes, without authenticating the author.

Use Node 22.6+, Python Playwright and a built app.

```sh
cd brainsnn-r3f-app
npm ci
npm run build
cd ..
node --test tests/world/field-ar-*.test.mjs
python tests/world/field_ar_camera_smoke.py
python tests/world/field_ar_handoff_smoke.py
```

Camera tests use synthetic streams, repeatable raster motion and deliberate tracking failures. Actual site registration, sustained device performance and measurement accuracy require a separately authorized field trial. This implementation was inspired by [Greg Tran’s BIM-to-AR prototype](https://www.linkedin.com/posts/gregorytran_augmentedreality-bim-digitaltwin-ugcPost-7538272818871021568-w9rj/). The practice room, marker and tracking code are original.
