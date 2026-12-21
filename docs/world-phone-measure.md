# Measuring a span with only a phone

Use a phone to estimate a straight line in 3D, such as the width between two marks on a door frame. This pilot needs no tape, external laser, calibration card or Bluetooth device. Accuracy against an independent physical reference has yet to be established.

## Try it

Open **World → Capture → Measure with your phone** or go to `/world/index.html?measure=phone` on a build containing this change. You can check a length before loading a reconstruction.

1. Pick two marks you can see clearly on a flat, stationary, well-lit surface. Keep the span between 20 cm and 5 m. Avoid glass, mirrors, shiny metal, blank surfaces and obstructions. Choose well-separated marks visible in the walkthrough when you plan to scale a map.
2. Record A then B. Move sideways about 40 cm, keeping both marks in view where possible, and repeat A then B. Keep the phone 35 cm to 3 m from each mark. Finish within 90 seconds.
3. Read the average and the difference. For a rescan, improve light, change viewpoint or choose a surface with better texture. If measurements keep failing, leave that dimension unresolved.
4. To preview a scaled map, open a reconstructed walkthrough with its camera poses. Select **Match A and B on this scan**, tap those exact physical marks in the 3D view, and choose **Preview map at phone scale**. Starting a match asks before clearing an independent reference. Applying a preview asks before replacing an edited map and its undo history. Both selected points must belong to the reconstruction. The preview scales the whole reconstruction uniformly. Incorrect matching or local warping can still distort the result.

| Available input | What BrainSNN can check |
| --- | --- |
| [iPhone development app](../mobile/BrainSNNMeasure/README.md) | ARKit tracking and detected plane hits. On iPhones with scene depth, each mark must also agree with nearby high-confidence LiDAR samples. Save to Files and choose **Open phone scan (JSON)**. |
| **Start AR measurement** in a supported phone browser | WebXR plane hits, hold progress, camera motion and repeated viewpoints. Requires HTTPS, immersive AR, hit testing and a screen DOM overlay. This is a separate browser path from native ARKit. |
| **Enter two phone readings** | Type two readings from Apple Measure or another phone app in the same unit. Only length agreement is available. The readings stay labelled as typed estimates. |

### Hold steady in WebXR

Keep the dot on the mark until the bar fills and **Ready to mark** appears. Each hold needs at least six observations over at least 250 ms. The bar starts over if the hit moves more than 10 mm or the camera moves more than 20 mm from the start of the hold, a gap exceeds 100 ms or the surface disappears. A tap uses the latest individual hit. The bar shows how long the aim has held steady and whether enough samples have arrived. It cannot measure accuracy.

On the second pass, **View shift** shows how far the camera moved since the same mark on the first pass. **Angle** shows how much the viewing direction changed. The hold begins only when both conditions are met. If the angle is too small, move farther sideways. Point A and point B each use their own first-pass view. The camera image stays steady and the overlay adds no artificial movement. Tracking loss or a session interruption clears both passes. If 90 seconds elapse after the first mark, restart at A.

### Limits

The sensor paths compare the same endpoints in a shared local coordinate system. Camera position must change by at least 20 cm and the viewing direction by at least 5° at each mark. Corresponding points may differ by up to 2.5 cm. All paths require the two lengths to agree within 1% of their mean, with a 1 cm minimum and a 2.5 cm maximum threshold. These are initial rejection rules. The difference is a repeatability check, never a confidence interval.

A common error can survive both passes. For example, two readings of 1.02 m will agree even if the actual length is 1.00 m. Use independent checks for purchasing, fabrication, IFC/BIM acceptance, precise openings or robot clearances. This feature leaves the existing reference workflow and review requirements in place.

The browser parses `brainsnn.phone-span.v1` locally (16 KiB maximum). Files contain camera positions and hit coordinates in metres, local sample times, tracking labels, a random session ID and optional depth residuals. The browser calculates lengths from the four points. Imported files are untrusted and unsigned. The proof event records the source, two lengths, difference and selected reconstruction points. It omits the session ID and raw phone poses. The resulting `estimated-phone-span` proposal never populates the measured reference field.

## Check accuracy in the field

Select known distances on matte textured, low-texture and reflective surfaces. Include short openings and longer wall spans, at least two operators and multiple phone models, testing LiDAR and regular models separately. Keep ground truth from an independently checked instrument hidden from the operator. Record every attempt, including lost tracking and rescans. Use separate folders per device, OS and test condition. Record any changes to calibration policies and keep a separate set of sites for final evaluation.

Create an attempts.json manifest in each folder. The following is an example of the input format, with illustrative values.

```json
[
  {"source":"arkit-plane","referenceM":1.204,"capture":"door-01.json"},
  {"source":"arkit-plane","referenceM":1.204,"capture":null}
]
```

Use a relative path inside the folder, or null when the attempt produced no capture. Allowed sources are arkit-plane, arkit-lidar and webxr-plane. Run from the repository root.

```sh
node scripts/phone-span-check.mjs path/to/attempts.json
```

The report groups by source and compares pass one and the two-pass mean on the same accepted pairs. It shows signed bias, mean absolute error and 95th-percentile absolute error in millimetres, plus counts of accepted, rejected and missing captures. Review the rescan rate alongside these errors. The accepted subset can be easier than typical conditions. To assess improvement over a true single-pass workflow, also collect separate single-pass trials on the same spans in randomized order, including failed attempts. Test the scaled map on different distances held out of calibration.

## Engineering checks

```sh
node --test tests/world/phone*.test.mjs
sh mobile/BrainSNNMeasure/check.sh
```

The shell check requires macOS with Xcode and Node. With the World frontend built and Playwright installed, run `python3 tests/world/realtosim_browser_smoke.py`. The browser fixtures use synthetic points and authored phone captures. Physical device testing is separate.

Reference material includes [Apple ARKit tracking](https://developer.apple.com/documentation/arkit/managing-session-life-cycle-and-tracking-quality), [Apple scene depth](https://developer.apple.com/documentation/arkit/ardepthdata), [Apple Measure](https://support.apple.com/en-ca/guide/iphone/iphd8ac2cfea/ios) and [Google WebXR feature support](https://developers.google.com/ar/develop/webxr/arcore-comparison).
