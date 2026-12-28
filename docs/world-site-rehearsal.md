# Site Rehearsal

Open [Site Rehearsal](https://www.brainsnn.com/world/site-rehearsal.html) from Robotics or the Spatial Engine. It branches a World locally. The supplied floor, process drawing and sensor log can be inspected together. No device, paid model or external process-control service is called.

## Try the example

1. Start with **East pump hall**. Select V-101 on sheet P-101 or in the 3D view. Close the valve. The one outlet loses its source path.
2. Select V-102 and open the bypass. Follow T-201 onto sheet P-201 to see the path to OUT-201. The moving dots indicate directed paths. The model has no pressure, throughput or valve safety semantics.
3. Select **Add delivery pallet**. A 1.3 × 2 m obstacle at (6, 7.6) changes the grid route from 11.24 m to 15.07 m. Use **Clear** to undo the overlay. Walk mode is a free inspection camera. Playback duration is illustrative.
4. Scrub the sensor timeline. The authored log has 17 of 21 fully aligned ticks and a three-tick camera blackout. Inspect the paired position errors, annotations, terrain coverage and compression error.
5. Save and reopen the run. A mismatch between the report and a fresh simulation fails verification. Compare a separately retained original input to detect a complete substitution. Neither check authenticates the author.

## Using your site

[Phone to Room](world-phone-room.md) can pass a generated floor and obstacles to this page. You can also open its saved project or marked input directly. The rehearsal retains the active marks and room report digest. Each run reconstructs the room, checks that its floor matches the rehearsal's original map, and exposes the dimension basis, independent checks, source digests and room-to-World origin. Saved rehearsals preserve this evidence for replay. Video pixels and inactive editor views remain outside the rehearsal. Review the plan and scale separately. The Blender walls, doors and camera animation remain in the room export.

Use the Workspace space bar or open a World v1 map, a checked Spatial Engine receipt, a Site Rehearsal request or the saved pair of input and report. An engine receipt supplies its World and, when available, route goal and robot envelope. Without a route the initial robot is the cleaning robot preset. Confirm its dimensions, margin and goal before interpreting results. A World without a network or sensor log starts without those overlays. Use the input editor or download the example input for a complete specimen.

- The input schema is `brainsnn.site-rehearsal.v1`. The canonical input limit is 1 MiB. The browser accepts JSON files up to 4 MiB. Each world has at most 128 objects including at most 16 temporary additions. Stable unique IDs are required. The original and branch use the same grid planner and treat unknown areas as blocked. Generated or unreviewed floors keep their review gates. Pipe centerlines are drawings. Model every clearance restriction as floor geometry.
- Optional `phoneRoom` contains `{input, reportSha256}` from a solved Phone Room. Its marked input counts toward the same 1 MiB request limit. A changed source, stale report digest or different original floor is rejected. Temporary additions and goal edits remain separate scenario changes. To replace the source floor, send a new solved room or explicitly open a separate World. Rehearsals without this optional field keep their existing saved format and report digest.
- `network` is a supplied directed graph of typed tags on named sheets with optional links to obstacle IDs. An entry in `closed` disables the valve. The list replaces the network defaults. Selecting a tag changes the traced neighborhood. Only graph reachability is calculated. A scanned P&ID needs transcription to the graph format.
- `sensors` accepts timestamps, offsets, freshness limits, IMU readings, paired positions in a common frame, event markers and optional terrain samples. Missing views remain missing. The timelines are diagnostic, independent of the robot animation. Marker offsets are supplied observations. The 16-bit quantizer measures storage and error for one gyro channel.
- **Compare JSON** accepts another World in the same frame and on the same floor or an object such as `{"points":[[2,0,3,"bin"],[3,1,4,"bin"]]}`. XYZ coordinates are Y-up in metres with one supplied instance label per object. Up to 10,000 labelled points produce bounding boxes while preserving the original obstacles. Optional `registration.fit` rows contain scan X/Z and map X/Z. A similarity fit applies yaw, positive scale and translation. Y uses that scale with a common floor datum. Supply disjoint `registration.check` rows for held-out error. This assumes gravity alignment. It cannot establish calibrated physical accuracy. Same-ID map changes and missing items are candidates for review. The old run stays active until a replacement is explicitly opened. Candidate map and scale review are always reopened.
- The GLB export contains visible scene geometry and named equipment. The Object Studio JSON and static MuJoCo XML describe all box proxies on reviewed rectangular floors, including fixed unknown and no-go guards. Materials, mass, friction and restitution come from declarations or presets. Use the SDK's `sweepSiteTilt` with a declared movable object to compare quasi-static uniform-box limits against independently supplied trial outcomes. No liquid, impact or motion after slip is simulated.

## Integration

Download [the engine SDK](https://www.brainsnn.com/world/BrainSNN-Engine-SDK.zip) and use Node 22.6 or later from its extracted directory.

```sh
node cli.mjs sample-site input.json
node cli.mjs rehearse input.json result.json
node cli.mjs verify-site result.json input.json
```

The SDK exports the rehearsal, drawing, sensor, registration, map comparison and asset functions. The local stdio MCP server provides `brain_site_rehearsal`. Omit `requestJson` for the fictional example. Supplying JSON returns the input and report to the calling client, so check what that client shares before supplying real site data. The public read-only XIO Connect demo at `/mcp` is a separate service. The [hosted engine](world-spatial-engine.md) accepts the route-only campaign request. The full rehearsal runs locally. [Grace](grace-first-client-activation.md) remains bound to funded and delegated projects.

## Simulation lab

Select **Add delivery pallet** and then **Run campaign**. The pump hall example compares 32 alternatives under 128 matched sets of delays. That is 4,096 simulated shift trials. Select **Table** for CSV or save the SDK input and receipt separately for replay. Each candidate preserves at least the input clearance margin and never exceeds the requested speed. Waiting assumes independent confirmation that an obstacle has cleared. The input world, temporary items and route gates remain unchanged.

For a Phone Room, the campaign retains `input.site.phoneRoom` with the active marks and room report digest. Every run recomputes that source and its original floor before comparing policies. The receipt includes the source identifiers, translated origin, independent check outcomes, solved view count and number of assumed dimensions. Editing the base floor or retaining a stale room digest fails. Temporary additions stay separate. A changed room source clears the previous local campaign and project-save intent. The generated floor still returns `review_required`. Existing campaigns without a Phone Room keep their original format and receipt digest.

The time target applies to the 95th percentile across simulated shifts. Each shift repeats one-way trips, with handling time covering reset. Delay and handling distributions are illustrative. The same seeded sequence applies to each policy. A blocked shift disqualifies the policy. Ties favour more on-time shifts, then a route independent of clearance, more margin and less speed. The engine returns `conditional` when the preferred policy requires waiting. It returns `no_fit` if none meets the target and `review_required` when the floor is ineligible for planning.

### Capture and update a floor

**Depth capture** accepts `brainsnn.site-capture-sequence.v1` with `units` set to `m`, `frame` set to `right-handed-y-up`, a declared `source`, optional `cellM` (0.03–0.5 m), and 1–64 frames. Each frame has an increasing integer `timeMs` and either unlabelled `points` such as `[[2,0.55,3,255,100,90]]` (optional RGB bytes) or a calibrated depth raster. Download **Sequence** after **Try example** for a complete raster fixture. The fixed left optical frame uses X right, Y down and Z forward. Supply row-major camera-to-world poses, optical-axis depths in metres with zero for missing data and optional co-registered colour. Pixel centres use integer coordinates.

**Import calibrated stereo video** accepts a local, seekable MP4 or WebM with rectified left and right frames side by side. Replace the demonstration calibration with the actual per-eye intrinsics, baseline and fixed left camera pose. The browser samples 1–8 times near the centres of equal time intervals. Timestamps describe the requested seek positions. Patch matching estimates sparse depth. Featureless areas, occlusions and compression can lose matches. No camera pose or scale is recovered from an ordinary monocular clip. The video stays local.

Select a track on the plan to inspect its latest mesh. Touching and stacked items can merge. Floor-supported columns infer sides and bases. Colour provides a tentative appearance only. **OBJ** and **Studio** contain editable last sightings. **Candidate map** retains previous obstacles and swept bounds, including any temporary obstacles in the displayed branch. Removed or missing detections never clear a guard. Review both map and scale before planning. The SDK can stream frames into bounded windows, archive each window and carry its candidate map into the next. A new ID may appear after rollover when a prior swept box has no unique match.

### Load and recording checks

**Payload** uses the current planned path. Set speed, braking and acceleration, then replace the sample container, liquid and support properties. It models a rectangular tank using one linear surface mode per axis, friction and tipping limits, a circular cantilever, Archard sliding wear and cycle-based cumulative fatigue. Values beyond the model's limits are extrapolations. Results are for screening only. There is no computational fluid dynamics solver, post-spill behaviour, structural certification or validated failure forecast.

**Robot logs** generates an offline ROS 2 `nav_msgs/msg/Path` in the map frame with horizontal coordinates X and −Z, and timestamps relative to the start. Use **Example log** for the schema. Real recordings must be independently aligned and bound to the specific plan, robot, map and frame. The SDK can convert fields and units explicitly. The planner assumes constant translation and instantaneous turns in place. A synthetic match demonstrates the comparison software. Brand labels are operator declarations. No vendor API, live connection, command or qualification is implied.

### Save a campaign for Grace

1. Run a local campaign. Expand **Save a metered run for Grace** and use a project key with project read/write and processing permissions. This explicit action retains the complete route input, including any Phone Room marks and reference measurements, and uses one engine job. Video pixels are excluded. The room binding is checked before upload. The hosted run recomputes it again. Use **Retry same job** after a lost response. The existing 1 MiB campaign bound includes the marks. Larger inputs over 512 KiB need prior source upload of the canonical request input with a filename ending in `.site-campaign.json`.
2. Open Projects and create a proposed revision. Select that campaign source plus separate field sources. Use the same model name, width and margin as the campaign input. Attach independently confirmed evidence to the proposed change. The campaign is planning context only. The operator must check that this is the relevant floor, task and goal.
3. A funded, enabled [Grace delegation](world-grace-autonomy.md) can review the change automatically. The server checks the project, tenant, source digest, hosted result, processing read scope and robot description. A missing, conflicting or unresolved run stops before paid inference. The provider receives the usual project review text and a compact summary without the campaign geometry or recordings. Grace cannot turn a simulation into confirmation or issue robot commands. The AI receipt records the run ID and simulation summary.

## Reference coverage

These are independently implemented workflows. No model weights, third-party software, field qualification or reported benchmark scores have been imported from the posts.

| Public references | Implementation and boundary |
| --- | --- |
| [Proxima-1](https://lnkd.in/p/g7eTGPE5), [scene](https://lnkd.in/p/gKEU_fwG), [assets](https://lnkd.in/p/g9GzuKVA), [relighting](https://lnkd.in/p/g6nAdFxT) | Separate editable proxies, material presets, lighting, GLB and XML. Use a map, labelled or unlabelled points, registered RGB-D or a calibrated stereo clip. A single uncalibrated camera cannot supply metric depth here. |
| [Plant diagrams](https://lnkd.in/p/g2-fNFzf) | Walk, X-ray, select equipment, change valves and trace connections between sheets. |
| [Field rescans](https://lnkd.in/p/g24wGA3Q) and [metric maps](https://lnkd.in/p/gh38E2Xr) | Group supplied points, align control pairs, check residuals and flag changes for review. |
| [HumanCOIN](https://lnkd.in/p/gSUudKpS) and [foot placement](https://lnkd.in/p/gyqy7kzK) | Align declared markers to events and report missing terrain cells. No intention inference or learned walking policy. |
| [Ariadne](https://lnkd.in/p/dvpcnBen) | A reversible byte format for approximate scalar-field samples with measured reconstruction error. No learned geometry tokenizer. |
| [Physical comparison](https://lnkd.in/p/gK-vfjEg) | Compare static rigid-box thresholds with supplied trials and simulate route-dependent tank and support loads. |
| [Camera dropouts](https://lnkd.in/p/gATytPV3) and [pose replay](https://lnkd.in/p/gTKHDXti) | Inspect synchronized timestamps, gaps and paired trajectory error. No new SLAM or action model. |
| [Route replanning](https://lnkd.in/p/gFrEW9qu) | Compare route availability, length and causes after temporary obstacles. |

[One additional reference](https://lnkd.in/p/g4FWQTNF) could not be read. No requirement was inferred from its identifier.
