# BrainSNN World

The mission workspace within BrainSNN for site planning, a playable robot simulator, route comparisons, Grace review drafts and a robot-side SDK. The game loads directly. Use **Projects** to start with an imported site, an incident example or a previous layout.

## A complete project

1. Open **Projects** and choose **Harbour Road**, or use `?demo=harbour`. This fictional XIO Connect example uses a 9 × 15 m crop of the warehouse around incident EX-3. Its coordinates, load envelope and checkout positions are documented in [harbour.mjs](../public/world/play/harbour.mjs). The crop excludes other possible routes and traffic. The scenario is independent of XIO Connect's live data.
2. In **Review**, choose **Show a fix**. Compare the blocked aisle with staging the pallet in lane C. Apply the change as another revision. **Run mission** plays the three selected stops and final zone. **Build** edits the same layout. Select any movable object to lock or unlock it.
3. Use **Test** to run the five deterministic conditions on explicit goals. Untriggered conditions stay visible. **Projects → Cargo drill** (`?demo=cargo`) demonstrates a simulated moving obstacle. When the crate blocks the route, **Show a fix** freezes its position and tries a single existing crate, pallet or case in 25 cm steps, up to 1 m. Bounded search can return unresolved. Its proposals run from a fresh start on simulation copies. They never move physical objects.
4. **Review** compares game evidence, the test suite and a linked SDK trace. **Site report** prints a decision sheet or downloads a JSON record. Inspect the [reported arrivals and final stop](runner/API.md#reported-arrivals-and-final-stop) to locate a missed goal even when the path offset is zero. Parking and handoff always remain unverified. The objective here is zone entry only. The Grace form prepares a local draft with task and source fields. On BrainSNN.com choose **Review in Grace** to send the visible fields to signed-in XIO Connect for review. If the browser blocks the window or no receiver responds, use **Add manual draft**. No approval or saving happens during transfer.
5. **Projects → Test my site** accepts a scale-reviewed World v1 map, a game layout, a route mission, a previous route project or a World Projects v2 export with one embedded map, compatible snapshot or offline mission on its current as-is revision. Project imports check the file and source SHA-256 checksums. They check consistency, not origin. Externally stored sources must be exported as reviewed maps first. World Projects imports are simulation copies. Confirm the pad and robot profile when prompted. For phone capture, open World Builder, process the files, propose a map and review its scale and obstacles. **Map options → Play this map** sends a simulation copy directly to a new tab. No footage or service keys travel with it.

Each project starts in IndexedDB on the device. **Team projects** accepts an operator-issued World Projects API key. The key stays in memory. Use an editor key to explicitly add a route as a private source in an existing or new project. Team snapshots include history, simulation results and draft details but exclude floor photos. They are limited to 512 KiB. Saving checks the project version and never promotes a route into a measured revision. Reopening makes an authored simulation copy. Disconnect before handing the device to anyone else. The last open ID and legacy world saves are kept in local storage. One project holds its starting revision plus 20 recent changes, six game summaries per revision, most recent scenario set, draft and trace summary per revision, and the most recently attached trace for local playback. Use **Projects → Export project** before clearing browser data. Portable files contain the layouts, any attached drawing, prior results and draft details. Treat these files as private. Full trace samples remain separate. Opening an exported project creates an authored copy, retains old verdicts as imported history and requires fresh local tests. Older saved worlds are under **Projects → Saved layouts**.

### What travels with the review

A returned SDK recording is identified separately from its mission. The report labels a matching tagged trace as `project-revision` or `portable-parent` for the immediate imported parent. A legacy file without a project tag remains inspectable as `mission-only`. Its mission bytes cannot establish the payload, test conditions or project revision. The recording digest covers UTF-8 `JSON.stringify` of the parsed trace. It identifies changes in the supplied data without authenticating the recorder.

Saving a Grace draft keeps a local copy of the evidence it was based on, separate from your edits. If the evidence changes, the draft form and site reports show a fresh suggestion. Expand **Earlier draft** to inspect your previous text, owner and due date before saving the replacement. In a downloaded site report, `reviewDraftStatus` is `suggested`, `saved` or `refresh-required`. The last status means the report uses a current suggestion and the saved draft is historical. Review in Grace sends only the visible fields. No action is approved by opening the form.

Portable and team copies retain the immediate parent and one historical source reference where available. This includes the original map and World export digests and task text. The source is unverified on import. Reopening a map that required a destination decision asks for confirmation again. Imported drafts remain historical. Run `python3 tests/world/route_draft_browser_smoke.py` from the repository root with Playwright Chromium to exercise this flow on desktop and phone.

## Play

Use the website’s **Robot missions** link or open `/world/play/index.html` after starting the app with `npm run dev`. Practice levels keep their original challenges. **Continue in robot missions** moves the current layout, locked objects, destination and robot dimensions into a new project. **Projects → World Builder** makes the edited floor the current map in this tab after confirmation.

**Projects → Living room** opens the authored furniture challenge. Set the 80 cm gap and compare Pip with Rover. Test the compact table to see whether the route opens. A matching Room Design draft can be imported. Unknown floor remains blocked. In **Review → Robot Lab**, compare the five recorded tabletop trajectories after a delivery. The optional challenge score belongs to that arrival. Uploaded trajectories are playback only.

1. Run First Delivery. The dashed preview is a conservative grid route. The robot replans locally during play, so distance actually travelled may differ.
2. Tap stars or the floor to add stops. Drag an object to move it. Select the robot card to compare the three footprints or plan the order of all stars. A mission awards its collected stars only when the robot reaches the pad.
3. Drop a surprise crate while driving. Sensor view shows simulated returns and footprint clearance. Closing the only path can force a stop even when the route was clear at the beginning.
4. Endless Shift builds more layouts from reproducible seeds. Every third shift adds unexpected cargo. Each generated floor has a route through all three stars on the planning grid before dynamic changes.
5. Edit the current layout in Build, import a reviewed map or trace a floor plan image. A matching 13 × 8 m warehouse has an isometric display. Other sizes, survey maps, custom robots and image tracing use the scaled map. Trace walls manually. Only entered geometry affects the robot. Drawings and authored layouts are simulation-only.

The default is 2× playback. Use 1×, 2×, 4× or 8×, subject to available processing time. The speed control multiplies playback only. Progress and saved worlds live in this browser. Game layout exports include any floor plan image. Mission JSON contains planning geometry and an explicit stop list, without the image or incidental star pickups. The post-run log records the simulation trace and separate controller episodes. None of these downloads authorizes motion.

## Realism and repeatable tests

- The industrial warehouse and three robot bodies use pre-rendered Blender geometry. The synthetic forward view uses a depth buffer and procedural textures computed from the map, robot pose, simplified geometry and dropped obstacles. It is an illustration. The onboard view and the simulated depth sensor operate separately. A custom profile uses an approximate camera height. Tap the video icon or press V to toggle it.
- Conditions change the controller’s simulated longitudinal and angular acceleration limits. Illustrative base masses are 85 kg for Rover or a custom profile, 14 kg for Pip and 205 kg for Atlas. Added load is a percentage of the base mass. Linear acceleration in m/s² is capped by the smaller of the mass ratio times 1 m/s² and the selected effective traction coefficient times 9.81. The yaw limit scales proportionally. The log reports an idealized braking distance of speed squared divided by twice that limit. It excludes latency, wheel slip, slope and actuator dynamics. These settings never change a physical robot profile.
- A front-depth outage lasts up to 3.5 seconds from its trigger. The odometry option introduces a seeded random walk. **API & SDK → Test 5 scenarios** reruns the exported goals in a worker, ignoring game-only pickups. The five fixed cases are dry, 80% payload on very low grip, front depth loss, pose drift and an unannounced crate. Review each result and the minimum simulated footprint gap. A short or full lane may prevent a fault from triggering. A single seed cannot estimate reliability.
- For programmatic experiments call `simulate(mission, trial, onTick)` from `../public/world/play/lab.mjs`. The optional callback receives a sample each 0.1 simulated seconds. Run `node runner/scenarios.mjs runner/delivery.json > trials.json` for a machine-readable report. The offline HTTP service separately validates the exact route and replays its points. On hardware the local Nav2 stack chooses its own path.

## Website and SDK

The game and existing site use the same map normalizer, footprint planner, occupancy controller and geometry helpers. The game passes its own simulation body to the shared controller. `scripts/build-play-sdk.mjs` creates the API contract and archive during dev and production builds. It packages the same simulation sources and robot runner. The web server never imports the robot-side service.

## Robot handoff

A routable project contains an exact offline mission and digest when its export preflight passes. Both `python3 try_sdk.py route-project-R2.json --trace run.json` and `node scenarios.mjs route-project-R2.json` accept it. Use your actual filename. A blocked project can still be exchanged and edited. Python returns the project and revision on a portable replay. A trace imported from **API & SDK** must match the current mission bytes, plus the project and revision for tagged files. Example traces stay read-only. The original mission-only interface remains supported. A trace hash does not attest the producer, the trace or a safe physical run.

Open **API & SDK**. Download the mission JSON and Robot SDK. Run `python3 try_sdk.py mission.json --trace trip.json` from its directory, then open the trace from the same panel. [API.md](runner/API.md) describes the authenticated loopback service. Start with the included offline replay. The physical integration is for ROS 2 Jazzy / Nav2 mobile robots. The guide in [runner/README.md](runner/README.md) defines the required operator review, transform, localization, action server, supervisor and independent drive protections. Live navigation has not been tested on a ROS graph or physical hardware.

For a survey, import an observed, scale-reviewed and map-reviewed World v1 map directly. Select a goal, explicit stops and an appropriate profile. Moving obstacles or changing the start turns it into a game copy. The operator independently verifies source, geometry, active site map, robot dimensions, limits and goals before any live task. Survey fields are claims and cannot authenticate a site. The robot follows its commissioned navigation stack. The browser does not command motors.

## Tests and assets

Run these from the world-play directory with Node 22+ and Python 3.10+.

```sh
node --test check*.mjs runner/node-sdk/test.mjs
node runner/node-sdk/smoke.mjs runner runner/delivery.json
(cd runner && python3 -B -m unittest)
```

The tests check all 18 stars, blocked routes, replanning, procedural level feasibility, map review, custom profiles, JSON round trips, Python replay and refusal of authored game missions in live mode. Python tests cover monitored execution, faults and mocked Nav2 transport.

Blender 4.3 source files for the stage, props and robots are in `models/`. Runtime artwork is pre-rendered and camera-aligned. The stage script needs the Barlow Condensed Bold font path adjusted for the local machine. In that directory use `blender -b -P stage.py -- 100 52`, `blender -b -P robots.py -- rover,pip,atlas 01234567p`, and `blender -b -P render.py -- crate stack cargo rack plant barrels barrier cone`. Encode the resulting transparent frames as WebP. Inter and Space Grotesk font licenses and the Lucide icon license are alongside the assets.


Rebuild the SDK with `node scripts/build-play-sdk.mjs` from the app directory. The industrial models use `models/industrial.py` with arguments `100 48` and `models/fieldbots.py`. Encode the transparent stage and portraits as WebP. For each robot, combine the 16 numbered 384 px frames in row-major order on a 4 × 4 transparent sheet. The camera uses a 2.6 metre orthographic span and 36 degree elevation.

This package has only been tested in simulation, in a browser, through local HTTP and against mocked navigation responses. The loopback Python server is intended for controlled integration. Real localization, map registration, safety controls, connectivity, Linux service management and the specific vehicle require separate commissioning.

## Lost Signal

Open Projects → Lost Signal or /world/play/index.html?demo=signal. Select the deck from simulated rise and beacon pairs, test a departure time and inspect the nearest approach. The five puzzles share Rover's actual simulation and use scripted crossing envelopes scored separately from the controller. The clear floor starts a new authored project after the crossing. The real-world height and route are unverified. Score, recording review and map comparisons confer no hardware permissions.

Run node --test check-signal.mjs and python check_signal.py with NumPy and SciPy here. See [the offline SDK](runner/README.md) for scan, motion and session import formats. The source recordings are not bundled.
