# Pallet moves with Grace

Open `/pallet-study.html` in BrainSNN or XIO Connect. Record one normal-speed cycle from outside the route, or open a video that plays on the device. Review pickup, completed drop and empty return. Confirm actual one-way distance and loaded pallet mass. Grace starts a local motion scan after the clip opens. Play the video or edit the marks to take over. Auto-label move starts another scan over the selected interval. The 3D warehouse and forklift meshes are illustrative. This is a planning tool, with no authority over a vehicle, controller or purchase.

Grace compares the full set locally. Try “260 moves in 8 hours”, “2 Seegrid”, “Try 350 moves with 3 AGILOX” or “best fleet”. Prices, shift assumptions and working speeds are editable. Confirm nominal ratings using the links in the methodology. One synchronized pause, one shared central zone and one charger are modeled. Work is available at the start, and all trucks begin charged. Each shift is independent. The model does not account for pedestrian traffic, surveyed travel paths, arrivals, turning envelopes or recovery between shifts.

Annual operating savings equal avoided payroll after manual fallback, supervision and the recoverable share of freed hours, less annual equipment running costs. Three-year net deducts setup and purchase once. Payback uses simple months at constant savings. Values are before financing, tax, resale and unentered site costs. Validate every assumption before relying on it. A partial fleet can free staff time, but Grace holds the recommendation when no fleet can meet demand or make a positive three-year net.

**Save study** writes a local `brainsnn.grace.pallet.v1` JSON file (v2 when a reviewed action timeline is attached) with the reviewed timings, numeric assumptions and selected fleet. **Open study** on either site recalculates every result. Treat imports as unverified. The study excludes the video, filename, free text and commands. See [read-only PalletYard benchmark](./realvirtual.md) for a separate optional cross-check.

From the app root with Node 22+, run `node --test scripts/pallet-study/*.test.mjs`. For browser coverage install Playwright, Chromium and ffmpeg. Point PALLET_URL at the running app and optionally PALLET_PEER at the second app. Set CAPTURE_BROWSER=1 and CHROMIUM_PATH for a custom browser. Run both directions with the same modules under public/pallet-study in both repositories.

## Label a move

Use a fixed side view of one dominant moving vehicle and include both stationary handling periods. For clips from three seconds to one hour, Grace samples up to 121 low-resolution frames. It estimates the foreground over time, tracks a moving region and proposes pickup, loaded travel, intermediate waits, drop and empty return from displacement and dwell. These scores describe the signal. They cannot verify an object class, contact, weight or physical safety. A short stop can disappear at low sample rates. Multiple vehicles, camera motion or an ambiguous turnaround may require manual marks.

Check the suggested times against the clip, add or remove waits, and confirm the distance and loaded mass. Use manual marks to discard the proposal. For recognition using [SAM 3.1 and Qwen 4](semantic.md), connect the site first, open the model panel and preview frames. Either this workflow or the separate CLI can send reduced images to VLM Run after explicit opt-in. A matching digest establishes which video the imported proposals refer to. It does not authenticate the labeler's claims.

## Connect learning across devices

1. In [XIO Connect](https://www.xioai.co/pallet-study.html#workspace), sign in. Enter a short site code such as `dock-east` and select **Connect site**. A new code creates a separate private history within the account. Other accounts using the same code cannot see it.
2. On another XIO device use the same sign-in and site. For BrainSNN, choose **Link BrainSNN** in XIO. Copy the one-time code before changing tabs. Open [BrainSNN](https://www.brainsnn.com/pallet-study.html#workspace), paste the code and connect. The code expires after five minutes and grants access to the site's history, including changes, deletion and permitted model requests. Treat it as private.
3. Connect before capturing a run. Approve only verified real observations. **Share earlier local approvals** requires a separate confirmation for the entire local history. Review that list before connecting and remove unrelated entries first. Transfer keeps local copies and skips existing fingerprints. Local and shared deletion are independent.
4. Visible connected pages check for changes every 15 seconds and on return. Labeling reads the latest approved runs. To check immediately, use **Refresh history**. If a write conflicts, review the refreshed history before retrying. The server never silently overwrites another browser’s edits.
5. **Disconnect** returns this tab to local mode. Tab reloads also require reconnecting. BrainSNN grants expire after eight hours at most. The XIO owner can revoke all links and pending codes for a site. Clearing history deletes shared approvals at that site. Existing exports and cost snapshots stay unchanged.

XIO PostgreSQL is the source of truth. Each site stores up to 500 timings and original proposals, distance and mass, the approval date assigned by the server and a content fingerprint. No media, site imagery, API key, payroll or quote is stored in these records. The browser re-fits Grace’s timing model using the current approved sample on each read. New labels exclude the same clip. On connection loss the shared view does not silently use local history. An operator must attest to provenance. A supplied fingerprint cannot prove a real event occurred.

## Learn from field observations

Using a move in the planner does not store a training observation. Approve run requires a second confirmation for a real, normal-speed observation. When disconnected the IndexedDB history is per browser and origin, with one record per clip fingerprint and a cap of 500. It stores the dates, route distance, mass, reviewed timings, original suggestions and a local content fingerprint. It contains no video, names, payroll, price or site text. Other people using the same browser profile can see or change this data. Use a separate browser profile for each site or customer.

Each approval updates the median manual cycle for exactly matching distance and load. After three observations, Use learned cycle copies that median into a new cost comparison. These snapshots stay fixed. The correction model is separate for each labeling method. For pickup end, drop start and drop end, it learns the median signed error as a fraction of cycle length. It discounts small samples by n/(n+2) and caps the adjustment at 8% of the cycle. It scores each later run using earlier observations only. A boundary adjustment requires two scored comparisons, mean improvement over 0.05 seconds, and preserved ordering. The same video is excluded when it is analyzed again. This is timing calibration, with no update to foundation model weights or physical controllers.

Remove mistaken approvals in Learning history or clear the current history. Future estimates rebuild from the remaining records. Export approved timings excludes local identifiers. Files already exported must be handled separately. Open study cannot grant approval. Synthetic simulations and the [Blender generator](blender.md) never feed the learner. Original Blender MP4s carry a marker that blocks use in financial comparisons and approval, but editing or transcoding can remove that marker. The operator remains responsible for identifying real observations.

## Replay paired synthetic shifts

Run 8, 100, 500 or 1,000 shifts per fleet or ask Grace “Run 100 synthetic shifts”. The same seed and same inputs reproduce the same batch. Explore shifts in 3D opens an independent replay. Worst case selects the largest manual shortfall, then the lowest three-year net. Export a complete cycle with Save Blender input. Equally weighted stress cases illustrate sensitivity, not incident probabilities. A time-compressed clip must never supply a payroll baseline.

## Additional checks

Run `python3 -B scripts/pallet-study/test_semantic.py -v` for the offline gateway contract. Set BLENDER_DATASET=1 for the actual Blender render, and run the motion and approval browser tests with MOTION_WEBKIT=1 for a WebKit pass. The suite uses generated fixtures in isolated browser contexts. Before making field claims, compare suggestions with independently marked real videos, including occlusions, loading failures and queues.

## Scene studio

Open `/pallet-study.html#studio` on either product. For the full flow use **Record a move**, review the marks and choose **Use this move**. Grace builds an editable scene in parallel with the separate learning review. A SAM + Qwen track can guide the load outline if the sampled region agrees with moving pixels. **Build from video** and **Use camera** in the studio are geometry-only shortcuts. Set the one-way route first. They leave shift costs, timing and learning unchanged. Use **Edit shift & costs** for actual mass, staffing, wage, cycle and quotes.

The browser samples 25 frames at up to 320 pixels on the long edge. Use a steady side view and one vehicle going out and back. Grace isolates movement against a temporal background and looks for the part of the load still visible at drop. The proposal uses silhouette extrusion and measured route scale. Only visible contours and colour are image evidence. Perspective, depth, hidden faces, object roles, lift height, vehicle spacing and motion between samples are hypotheses. Uniform patches may be clutter. With ambiguous motion use **Trace object** twice on the frame to bound an object, then set the role and size. Use **Mark floor** before editing. Enter the measured aisle width and tap the near pickup, near drop, far drop and far pickup corners of a rectangular floor area. The correction applies to floor positions. A single view cannot establish true 3D dimensions.

Select a mesh in 3D or from the list. Drag to orbit, pinch to zoom, or use arrows, +, −, F and Home. Change the camera, light, position, dimensions, role or colour. If two surfaces blend into one outline, select **Inferred template** and enter measured dimensions. Switch back to **Video outline** to inspect the captured contour. Both choices preserve the original profile in the scene file. **Update object** translates its whole track. Converting to a rack or obstacle fixes it at the entered location. Edits are reversible for 20 steps. Example replay time is illustrative. **Save scene** transfers the labeled geometry, poses, lighting, screening settings and baseline study to **Open scene** on either site. Treat these files as private. Labels may reveal site details. The reference frame, raw clip, site credentials, training history and imported solver output are excluded. **Reset scene** releases the frame and clears edits. **Save study** remains the original baseline format.

**Export to Blender** creates a Python script. Review it in Blender 4.3+ under Scripting, then run it to create a new scene with individual meshes, provenance, materials, lights, three cameras and motion keyframes. Save as a new .blend. Only run scripts you trust.

### Reading the screen

The original shift comparison stays available as a baseline. The studio re-runs the 12 fleets with the scene route length, shared cost inputs and physical assumptions. It uses a centred route, a common illustrative vehicle envelope and fixed racks and obstacles at all heights. Classify background patches to make them affect clearance. Eight screening calculations cover nominal kg, load moment, insertion alignment and support, straight braking, turn traction, lateral load stability and sweep. The eight stress cases vary assumptions individually from the current screen. Use **Undo** to go back. A hold removes all automated deliveries from the affected comparison.

Grace includes waits only after three matching, approved action timelines from the active history. It clips each wait total to 120 seconds and divides the sum by the number of timelines plus two. The resulting extra pickup delay estimates sensitivity to observed waiting. The cause of a wait remains unknown. Removing an approval recomputes the estimate. Neither visual edits nor synthetic trials can approve a run. No hardware, safety or procurement decision follows from a screen.

### Offline fork contact

**Replay fork contact with LitchiSim** includes three saved CPU experiments. For another case select one loaded pallet, check the settings and fork friction, and use **Save test input**. The browser screen and offline simulation have separate scopes. The local runner uses LitchiCore's actual LitchiSim NewtonRigidSolver with XPBD, two kinematic 10 cm tines and one free uniform block. The 0.70 m outside support width, flat underside, assumed centre and 1.5 m/s² braking pulse in the truck frame are illustrative. A run ends early after a 25 cm fall. There are no pockets, restraints, steering, operator controls or vehicle dynamics in this test. The load-to-fork coefficient is distinct from floor friction.

From the app root on Linux with Python 3.12 and Git, use an isolated environment. The first run compiles Warp kernels. Use a new output filename for each run.

```sh
git clone --filter=blob:none --sparse https://github.com/Litchi-AI/LitchiCore.git
git -C LitchiCore sparse-checkout set LitchiSim/src
git -C LitchiCore checkout edfae2ceba0ac092fd81e6f2723383331cd1badc
python3 -m venv .venv-contact
.venv-contact/bin/python -m pip install newton==1.9.0 warp-lang==1.20.1 trimesh==5.2.6 numpy==2.6.0 scipy==1.18.1
export PYTHONPATH="$PWD/LitchiCore/LitchiSim/src"
export LITCHI_PYTHON="$PWD/.venv-contact/bin/python"
"$LITCHI_PYTHON" scripts/pallet-study/litchi_pallet.py Grace-Fork-Test.json result.json
node --test scripts/pallet-study/twin.test.mjs
```

Use **Read result** with the same test settings. Reports contain displacement and tilt samples at 120 Hz. The three included examples show every sixth sample and the last tick. Peak values use the full replay. A matching parameter set does not authenticate an imported report. All results remain unverified and excluded from learning and ranking. The CPU path was tested. The optional CUDA path requires compatible hardware.

Use `BLENDER_MESH=1` for headless scene creation and `CAPTURE_BROWSER=1` for the mobile reconstruction and mesh tests. With both products running, set PALLET_URL and PALLET_PEER and run studio-browser.test.mjs to verify the video-to-scene handoff. See also the [SceneAnything research](https://research.nvidia.com/labs/rtr/project/sceneanything/) and [LitchiCore source](https://github.com/Litchi-AI/LitchiCore). The local browser implementation is independently written for pallet moves. It does not invoke NVIDIA models or reconstruct arbitrary multiview environments.
