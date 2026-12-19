# Site Rehearsal

Open [Site Rehearsal](https://www.brainsnn.com/world/site-rehearsal.html) from Robotics or the Spatial Engine. It branches a World locally. The supplied floor, process drawing and sensor log can be inspected together. No device, paid model or external process-control service is called.

## Try the example

1. Start with **East pump hall**. Select V-101 on sheet P-101 or in the 3D view. Close the valve. The one outlet loses its source path.
2. Select V-102 and open the bypass. Follow T-201 onto sheet P-201 to see the path to OUT-201. The moving dots indicate directed paths. The model has no pressure, throughput or valve safety semantics.
3. Select **Add delivery pallet**. A 1.3 × 2 m obstacle at (6, 7.6) changes the grid route from 11.24 m to 15.07 m. Use **Clear** to undo the overlay. Walk mode is a free inspection camera. Playback duration is illustrative.
4. Scrub the sensor timeline. The authored log has 17 of 21 fully aligned ticks and a three-tick camera blackout. Inspect the paired position errors, annotations, terrain coverage and compression error.
5. Save and reopen the run. A mismatch between the report and a fresh simulation fails verification. Compare a separately retained original input to detect a complete substitution. Neither check authenticates the author.

## Using your site

Use the Workspace space bar or open a World v1 map, a checked Spatial Engine receipt, a Site Rehearsal request or the saved pair of input and report. An engine receipt supplies its World and, when available, route goal and robot envelope. Without a route the initial robot is the cleaning robot preset. Confirm its dimensions, margin and goal before interpreting results. A World without a network or sensor log starts without those overlays. Use the input editor or download the example input for a complete specimen.

- The input schema is `brainsnn.site-rehearsal.v1`. The canonical input limit is 1 MiB. The browser accepts JSON files up to 4 MiB. Each world has at most 128 objects including at most 16 temporary additions. Stable unique IDs are required. The original and branch use the same grid planner and treat unknown areas as blocked. Generated or unreviewed floors keep their review gates. Pipe centerlines are drawings. Model every clearance restriction as floor geometry.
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

The SDK exports the rehearsal, drawing, sensor, registration, map comparison and asset functions. The local stdio MCP server provides `brain_site_rehearsal`. Omit `requestJson` for the fictional example. Supplying JSON returns the input and report to the calling client, so check what that client shares before supplying real site data. The public read-only XIO Connect demo at `/mcp` is a separate service. The [hosted engine](world-spatial-engine.md) retains its existing operation contract. The new rehearsal schema runs locally. [Grace](grace-first-client-activation.md) remains bound to funded and delegated projects.

## Reference coverage

These are independently implemented workflows. No model weights, third-party software, field qualification or reported benchmark scores have been imported from the posts.

| Public references | Implementation and boundary |
| --- | --- |
| [Proxima-1](https://lnkd.in/p/g7eTGPE5), [scene](https://lnkd.in/p/gKEU_fwG), [assets](https://lnkd.in/p/g9GzuKVA), [relighting](https://lnkd.in/p/g6nAdFxT) | Separate editable proxies, material presets, lighting, GLB and XML. Input requires a map or labelled points. Automatic single-video object reconstruction is outside this release. |
| [Plant diagrams](https://lnkd.in/p/g2-fNFzf) | Walk, X-ray, select equipment, change valves and trace connections between sheets. |
| [Field rescans](https://lnkd.in/p/g24wGA3Q) and [metric maps](https://lnkd.in/p/gh38E2Xr) | Group supplied points, align control pairs, check residuals and flag changes for review. |
| [HumanCOIN](https://lnkd.in/p/gSUudKpS) and [foot placement](https://lnkd.in/p/gyqy7kzK) | Align declared markers to events and report missing terrain cells. No intention inference or learned walking policy. |
| [Ariadne](https://lnkd.in/p/dvpcnBen) | A reversible byte format for approximate scalar-field samples with measured reconstruction error. No learned geometry tokenizer. |
| [Physical comparison](https://lnkd.in/p/gK-vfjEg) | Compare static rigid-box thresholds with supplied trial results. |
| [Camera dropouts](https://lnkd.in/p/gATytPV3) and [pose replay](https://lnkd.in/p/gTKHDXti) | Inspect synchronized timestamps, gaps and paired trajectory error. No new SLAM or action model. |
| [Route replanning](https://lnkd.in/p/gFrEW9qu) | Compare route availability, length and causes after temporary obstacles. |

[One additional reference](https://lnkd.in/p/g4FWQTNF) could not be read. No requirement was inferred from its identifier.
