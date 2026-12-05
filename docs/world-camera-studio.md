# Local appearance camera studio

Open https://www.brainsnn.com/world/splat.html. Load an owned local PLY, SPLAT or self-contained GLB, choose its declared origin, save two or more views, preview the move, then record. When ready, use the separate Download video and Download receipt buttons. The original asset is never rewritten or sent to a provider. This is an appearance presentation tool, separate from the compiler, BIM measurements, floor fitting, occupancy and robot planner.

## What ships

- At most 32 keyframes and 60 seconds, with 0.5 to 15 seconds between saved views.
- JSON path import/export bound to exact source SHA-256, name, byte count, placement and display orientation. Load the matching asset before reopening its path. A change of asset, axis or declared origin clears the current path.
- Linear eye/target/FOV interpolation, with a full-segment analytic rejection if the look vector approaches zero. This prevents a camera orientation singularity; it does not test path collisions. Add an intermediate view when opposing camera directions are rejected.
- Local MP4 or WebM recording, selected from the browser's actual encoder support. The 1280 by 720 output letterboxes the real preview and permanently labels declared origin, scale and source hash. A separate receipt includes the video hash, dimensions, requested path duration, elapsed recording time and rendered frame count.
- Cancellation on asset reset, hidden tab, graphics context loss, resize and Stop. No partial recording is downloaded. The recorder caps output at 64 MiB and releases stream tracks and listeners on failure.

Where supported, a WebCodecs VP8 encoder renders each requested camera frame into a local WebM file with explicit timestamps. Other capable browsers record the local canvas in real time. Before offering the download, the studio decodes the video to check that all named shots and the endpoint appear. If none is available, the viewer reports that limitation and offers no video; path JSON and replay remain available. Encoder frame rate and container duration are not certified by the product receipt. Browser regression tests separately probe emitted containers with FFprobe whenever the browser advertises encoding support, and check the explicit unavailable state otherwise. A source hash establishes file identity, not the truth of its declared origin or scale. Origin defaults to unknown; choosing “camera reconstruction” is a user declaration.

## Direct and review a robot handoff

Open **Record a walk through the scene** in World Builder. Choose the bundled reading room or open a local scan, then use **Draft inspection shots**. To set your own sequence, enter one instruction per line under the shot list and choose **Draft from shot list**.

```text
Wide 2s | Reading room
Approach 2s | Cart bay
Detail 3s | Handoff check
Hold 1s | Review
```

Each line moves from the previous camera pose toward the requested framing over its duration. A hold stays at the same pose. Edit the shot name and reviewer note, or move the camera and choose **Use current camera view**.

1. Open **Robot handshake lab**. Run **Irregular reply timing**. Under **Replay & compare policies**, choose the 80 ms jitter budget to compare verdicts using the same eight pulses and sensor traces.
2. Use **Download run evidence**. In the camera studio, select the detail shot and attach the JSON. The shot editor recomputes the result using the recorded policy and shows the individual checks.
3. Preview the camera path, then record. Download the video, its receipt and the camera path. The path preserves the evidence and can be reopened against the original asset. On the bundled reading-room example, reopen the same example first.
4. Under **Check an exported video**, select the original video and recording receipt. The browser recomputes the video hash and the shot results. An optional copy of the original asset also checks its hash. Re-encoded or edited videos have different bytes.

A shot also accepts a five-sense refill run. In **Refill Bay**, choose **Export evidence** after a scenario or after opening a recorded run. Attach the JSON to a selected shot. The editor recomputes the advisory decision at the run’s original timestamp, then lists the bay, contact, fill and air checks. Recording captions identify simulated and recorded refill runs. The raw observations and their original reference frame travel with the path.

Each shot holds one encounter. Attaching another replaces the previous attachment. The author chooses the shot placement. A camera keyframe supplies an authored viewpoint, even when a recorded run includes a surveyed pose. The handshake lab generates all of its sensor readings, timing and device registration.

Michael Rubloff’s [Splat Walkthrough](https://github.com/michaelrubloff/splat-walkthrough) inspired the shot direction and review workflow. BrainSNN uses its existing local renderer and adds a connection to its simulated robot evidence.

## Check a shot against the original capture

In **Capture support**, load the camera ledger produced with the same scan. The studio accepts a native `brainsnn.camera-frames.v1` cloud ledger or a `brainsnn.mesh-camera-views.v1` mesh ledger. The asset hash must match. Inspect the position limit in asset units and the viewing direction limit in degrees. A sample passes when one recorded camera meets both limits. The studio samples between keyframes, so a move can leave the recorded area even when both ends are supported.

Each shot reports its sample count, the closest match under the two limits and the time to revisit. Jump to a weak sample before recording or take an additional camera pass at the suggested position and direction. Download the report to keep the path, tolerances and ledger digest together. Sharpness, occlusion and what a shelf label says still need visual review. A missing ledger or a declared synthetic capture leaves support unknown.

On five known poses from the synthetic Redwood Living Room 1 RGB-D benchmark, holding its reference viewpoint passed four of four sampled poses. A four-unit departure passed three of eight and the final hold passed zero of one. The asset contained 20,898 points. These counts use a one-unit position limit and a 35° direction limit. [Redwood example and pinned input](../scripts/world-mesh-fusion/README.md)

The pose comparison also ran on TUM’s physical Freiburg1 XYZ motion-capture trajectory. Every twelfth pose served as a reference (250). At limits of 0.05 m and 5°, all 2,750 omitted poses had a match. Translating each omitted pose 2 m sideways or reversing its look direction gave zero matches in either case. The sequence spans about 30 seconds. These checks exercise nearby poses on the same trajectory and controlled departures. They measure neither image detail nor building dimensions. Run `node scripts/world-mesh-cameras/qualify-shot-coverage.mjs /path/to/groundtruth.txt` to reproduce the comparison. [TUM trajectory](https://webshare.cvg.cit.tum.de/g/rgbd/dataset/freiburg1/rgbd_dataset_freiburg1_xyz-groundtruth.txt)

## Coordinate contract

Path cameras are camera-to-world, right-handed Y-up with RUB local axes, forward local -Z and quaternion order XYZW. FOV is vertical degrees. Eye and target use arbitrary displayed-asset units, never verified metres.

PLY/SPLAT retain their source coordinates. GLB display translates the imported bounding-box minimum to the origin. The exported `sourceTranslation` records that exact translation before the optional 180-degree X rotation (`flip-y-z`). Displayed positions are `R * (sourcePosition + sourceTranslation)`. Display placement does not alter original source bytes. Path imports require matching placement and orientation. Canvas aspect and displayed material/point settings affect presentation; video receipts record them, and paths do not promise pixel-identical rendering on another device.

## Reference and implementation choice

The [linked post](https://www.linkedin.com/posts/matthieulorrain_what-if-a-single-image-could-become-a-ugcPost-7527357936172556288-JoTY/) demonstrates World Labs Atlas/Viewfinder. Its [official workflow](https://docs.atlas.worldlabs.ai/using-video-footage) uses extracted still images and can invent uncaptured areas. [Camera documentation](https://docs.atlas.worldlabs.ai/cameras-and-posed-images) describes explicit camera frames and scale calibration. We adopted a useful local presentation workflow, with independently implemented camera paths and the existing first-party renderer. No Atlas output, model, credentials or generation call was used.

Atlas generation remains unconnected. Its [November 10 terms](https://docs.atlas.worldlabs.ai/terms-of-service) restrict competitive replication/benchmarking using the service or outputs and distinguish output rights by access tier. Confirm applicable terms for a proposed provider integration before implementing it. Local studio execution has no provider fee.

The existing Gaussian preview samples up to 100,000 points and renders DC colour without higher-order view-dependent shading. It is not equivalent to Atlas generation or a full Spark renderer. SPZ/KSPLAT remain unsupported: export uncompressed PLY/SPLAT first. [Spark](https://github.com/sparkjsdev/spark) and [Niantic SPZ](https://github.com/nianticlabs/spz) are separate MIT-licensed future candidates, not dependencies added by this release.

## Validation and remaining work

Run the contracts with `cd brainsnn-r3f-app && npm run test:world`. Run the actual renderer/encoding checks against a running server with `WORLD_URL=http://127.0.0.1:4180/world/index.html node tests/world/visual-browser-smoke.mjs` from the repository root. Install the matching Playwright Chromium/WebKit and FFmpeg first. The directed walkthrough test runs the lab-to-shot handoff in Chromium and WebKit at desktop and phone widths. Use `python tests/world/directed_walkthrough_browser_smoke.py` from the repository root. The browser regression uses authored fixtures. A separate Chromium check opened Stanford’s original `bun_zipper.ply` (3,033,195 bytes, SHA-256 `b1acc63bece78444aa2e15bdcc72371a201279b98c6f5d4b74c993d02f0566fe`). The point viewer displayed its 35,947 vertices. A four-second directed path with an attached simulated encounter replayed against the same file. [Stanford 3D Scanning Repository](https://graphics.stanford.edu/data/3Dscanrep/)

Target-device performance, actual iPhone recording, independent metric/survey accuracy and physical robot validation remain separate unexecuted qualifications for this layer. A camera move can pass through a wall. A generated visual surface cannot become measured BIM or a collision map through this studio.

Highest-impact next experiment: load the corrected reference-capture asset and its existing independent-measurement report, save a 10-second path through observed viewpoints, record on an actual iPhone and desktop, and compare source/video receipts and the unchanged IFC/route exports. Success means both recordings play, all labels remain readable, source and existing export hashes are unchanged, and no path is presented as a physical robot trial. Estimated effort: half a developer day; provider cost: $0; main blocker: access to the intended phone and corrected capture bundle. Metric validation still requires held-out independently measured dimensions and its own acceptance criteria.
