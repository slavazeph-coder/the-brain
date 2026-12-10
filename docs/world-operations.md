# Configure and simulate an operation

Operations mode connects editable equipment to a repeatable, time-based study inside the existing Industrial planning page. It preserves the previous factory layout, capacity, relocation and material-flow workbench.

Open **World Builder → Robotics → Operations simulator**, `/world/?open=operations-simulator`, or `/world/industrial-planning.html?mode=operations`. The original `/world/industrial-planning.html` opens Factory layout by default. Both modes use the same workspace and reviewed space reference.

## What the implementation does

The warehouse template generates storage positions, lanes, cross aisles, transfer buffers, lift stops, shuttles and lifts from metric parameters. A second authored service-delivery template reuses the same resource engine for a dispatch station, delivery vehicles, shared corridors and elevators. Its geometry remains a regular template; it is not a reconstruction of an actual hospital or hotel.

The editor exposes lanes, levels, depth, two-way or four-way movement, vehicle and lift counts, service times, finite buffer capacities, initial inventory, job arrivals and a reporting window. Editing a field rebuilds the geometric preview and clears results from the previous input. Invalid or unreachable configurations are rejected instead of acquiring favorable results.

The simulator uses deterministic event ordering and a seeded demand stream generated independently of layout and scheduling. Compared configurations retain the same arrival stream, job count, job types and reporting window. Storage destinations can change with the configured storage geometry; the demand comparison does not assert that different rack configurations represent identical measured SKU assignments.

Resource acquisition, queueing, handoffs, loaded and empty movement, closures, completion and unfinished work are retained in the run. Finite buffers and occupied resources constrain progress. A run ending with work in progress reports it explicitly. A condition with no possible progress is reported; jobs are not silently marked complete.

The 3D view replays retained positions and events. Camera movement, scrubbing and playback speed do not rerun or change the simulator. The existing local Three renderer is used when available; the software 3D projection uses the same geometry and poses when WebGL is unavailable. The view identifies its renderer. Selecting equipment displays its utilization and waiting statistics; waiting and unavailable resources receive scene overlays.

## Run an experiment

1. Choose **Pallet shuttle warehouse** or **Service robot deliveries**.
2. Enter the geometry, equipment and workload. The examples are authored assumptions.
3. Select **Keep as baseline** to retain the baseline equipment and geometry.
4. Change the equipment or geometry, then select **Run comparison**.
5. Inspect completed work, unfinished work, throughput, lead times, queues and equipment use. Replay either the baseline or the current configuration.
6. Download the full study, inputs, or metrics/resources/jobs/events CSV tables.

The operating-window field is displayed in **minutes**. The saved schema and all event timestamps use **seconds**; spatial dimensions use **metres**. Throughput is completed jobs divided by the declared reporting window. It is not completed jobs divided by the time of the last completed job. Completion-time percentiles describe completed jobs and must be read alongside unfinished work.

Both configurations use the current workload, including initial inventory and reporting horizon. Changing demand in the editor applies that workload to the retained baseline equipment and the current alternative. The saved study retains both exact inputs; the comparison API rejects independently supplied inputs with different demands or horizons. Input edits and cancelled workers invalidate previous results; an earlier asynchronous run cannot replace the current scenario.

## Bounds and modelling assumptions

`brainsnn.operations-scenario/v1` is a bounded planning model:

| Input | Supported range |
|---|---|
| Lanes | 1–8 |
| Levels | 1–6 |
| Positions per lane | 1–20, with at most 600 total positions |
| Shuttles / vehicles | 1–16 |
| Lifts | 0–4; upper levels require a lift |
| Buffer capacity | 1–20 items per buffer |
| Jobs | 1–300 |
| Reporting horizon | 1–86,400 seconds |
| Declared resource closures | Up to 40 |
| Comparison seeds | 1–5 distinct seeds through the review interface |
| Ranked alternatives | 1–12 |
| Observation rows | 1–5,000, within 2 MiB of UTF-8 data |
| Saved study | 8 MiB maximum; retained scenario inputs have a 2 MiB limit |

The resource and movement rules are explicit abstractions. They do not establish real machine dynamics, continuous collision avoidance, vehicle turning envelopes, safety separation, rack structural capacity or electrical/hydraulic performance. A two-way model requires its declared transfer carrier for lateral transfers; a four-way model permits the corresponding direct horizontal movement. Manufacturer-specific mechanical constraints require matching input models and independent validation.

The service preset is a reusable operational example, not live robot control. This work does not issue hardware commands or authorize deployments. Charging, automatic failure-rate estimation and arbitrary facility process graphs are not inferred from a scan.

## Evidence and reviewed-space binding

The running comparison bundle retains normalized baseline and candidate input bytes, seeds, source SHA-256, report SHA-256, complete repeated results and a bounded Grace handoff. **Download study** saves the compact `brainsnn.operations-study/v1` record: exact input bytes, hashes, engine version and handoff. It reproduces large event traces when opened instead of duplicating them in the file. Opening requires the same simulation engine version, reruns the original inputs and verifies the reproduced report hash and handoff. Changed report hashes, inputs or handoff flags are rejected. The hashes bind a study to its retained data; they are not external attestation.

**Use reviewed space** binds the operational template to an existing rectangular, reviewed metric World map. The binding retains the normalized source map and its digest. Its conservative equipment footprint must fit within the floor without overlapping declared or unknown object envelopes. This is a footprint check, not a swept-volume traffic check. The template does not infer equipment timings, inventory, customer demand or permissible equipment relocation from the map.

Parameter sources distinguish `assumed`, `manufacturer` and `measured` entries. Authored examples remain labelled authored. Changing a sourced operating parameter must not preserve a measured claim for a different value.

## Import observed performance and service timings

Open **Save a study or compare observed performance** and supply a source reference. Completed-job observations use:

```csv
job_id,arrival_seconds,completed_seconds
job-0001,18,140
job-0002,36,175
```

For unfinished observations, leave `completed_seconds` empty and optionally supply a `status` column containing `queued`, `active`, `blocked` or `unfinished`. Every timestamp is relative to the study start and must fit the reporting window. Job IDs are unique; duplicate rows, invalid timestamps and contradictory completion statuses are rejected.

The comparison reports matched jobs, missing and extra records, paired completion errors and lead-time errors. Missing work remains visible. The observation reference is operator supplied; selecting “Independent validation” is not proof that a third party verified the data.

Direct service-timing calibration uses:

```csv
resource_id,service_seconds
station:exit,14
station:exit,16
handling:load,5
handling:transfer,8
```

Supported calibration categories are exit-station service, loading, transfer handling and transfer-car service. The entered samples update the matching parameter to their mean and retain source identity, sample count, raw source digest and canonical parsed-data digest. Travel speeds are not fitted from unrelated completion timestamps. Calibration changes produce a new scenario and require a new run. Use separate observations for subsequent validation; reusing a calibration reference or retained source is rejected as independent validation, including routine changes to line endings, column order, row order or numeric representation. Operator labels and distinct files alone do not establish independence.

Neither calibration nor an observation comparison automatically sets `physicalValidated` to true. Predictive qualification requires measured geometry, representative demand and equipment timing, an independently held-out operating period, and review of errors and unmodelled conditions.

## Grace, agents and reproducible command-line use

The page's local Grace panel recognizes a bounded set of commands and runs the actual comparison. Examples include:

- “Compare one lift against two.”
- “Compare two shuttles against four.”
- “Use four-way shuttles.”
- “What happens if lift-1 is unavailable for 600 seconds?”

The explanation uses returned metrics and identifies entered assumptions. This local command interpreter does not claim a remote language model or ElevenLabs voice connection.

The existing stdio MCP server exposes `brain_operations_example`, `brain_operations_compare`, `brain_operations_propose` and `brain_operations_rank` through the same pure operations tool module. `scripts/world-operations.mjs` provides command-line access. Compare/propose responses include retained input and report hashes, computed summaries and a handoff with hardware commands disabled. Full event traces can be requested when needed.

Ranking compares repeated simulated throughput, unfinished work and entered equipment cost within one currency. Without a target, it ranks minimum throughput across seeds before mean throughput. With a positive target, an option qualifies only when every simulated seed reaches that rate without deadlock, and the lowest entered equipment cost ranks first among qualifying options. The table exposes mean and minimum throughput, target status and tradeoffs. Each option retains a compact reproducible study; **Inspect** reopens its full result in the worker. This bounded search does not establish global optimality or guarantee a real site's performance.

## Verification

Run the focused contracts and preserve the previous factory study:

```bash
node --test tests/world/operations-*.test.mjs tests/world/industrial-planning.test.mjs
```

Build the deployable application before browser qualification, then run:

```bash
python tests/world/operations_browser_smoke.py --out output/playwright/world/operations
python tests/world/industrial_planning_browser_smoke.py
```

The default operations browser gate requires Chromium and WebKit at desktop and phone widths. It exercises immediate geometry changes, same-demand equipment comparison, event replay and queue details, unchanged results during playback, source-bound download/reopen, forged-result rejection, valid and invalid observation imports, service-time calibration, equipment ranking, Grace commands, the delivery preset and workspace navigation. It retains screenshots and a qualification report describing the actual browsers run. A missing browser is a failure, not a skipped success.

The dedicated `World operations simulation qualification` workflow runs these focused checks in addition to the existing repository gates. Local synthetic tests and screenshots demonstrate software behavior, not real warehouse throughput.

## Reference and reuse

The product workflow was informed by [Sehoon Park's December 9, 2026 pallet-shuttle configurator post](https://www.linkedin.com/posts/sehoon-park-93898859_warehouseautomation-shuttlesystem-intralogistics-activity-7536320445806096384-95nf). The author describes changing rack dimensions, shuttle type and lift count to inspect bottlenecks and throughput. No source code, measured throughput data or manufacturer model was imported from that post.

The implementation reuses BrainSNN's existing reviewed-map, immutable-study, worker cancellation, shared workspace, Three/software renderer and industrial-planning conventions. The warehouse equipment model and simulation are first-party code. The pre-existing factory optimizer and its finite-batch evaluator remain available in Factory layout mode.
