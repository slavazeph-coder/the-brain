# Work schedules in World Builder

Open **Renovation → Check a work schedule** in World Builder, or open `/world/facility.html?schedule=1`. The same schedule controls are available under **Work schedule** in a compiled scene’s Space Workbench.

The integrated [construction planning controls](world-construction-planning.md)
add dependency critical-path analysis, numeric resource constraints, explicit
construction/removal roles, quantity accounting, reviewed quantity reports and
saved scenario comparisons. These inputs remain separate from the immutable
baseline and existing event journal.

## Try the doorway rehearsal

1. Choose **Open doorway schedule example**. Select the opening in the plan and choose **Show in 3D**.
2. Select **Simulate doorway closure**. The pump delivery is blocked, installation waits for the delivery, and the independent electrical inspection can continue. Tap the square on the 3D view to see the activity, reason and source.
3. Release the hold. Delivery can resume. Installation still requires an explicit delivery completion. Use **Previous step** to return to the closure.
4. Export the replay JSON. Open it with the same model and point cloud to restore the journal. A different serialization of the same scene has a different source hash and cannot resume this journal.

The bundled example contains 2,240 authored point samples. Its doorway, dimensions, crews, programme and events were created for this software rehearsal. Field status begins **unknown** for every activity.

## Use a site schedule

Open the original compiler `scene.json` and matching `arena-cloud.json`. Import a planner CSV with this header.

```csv
id,name,start,finish,predecessors,crew,equipment,zone,componentIds
```

Use stable activity IDs, inclusive dates in `YYYY-MM-DD` format and `|` between multiple IDs. An activity may reference several components and a component may serve several activities. Use the template and inventory in the workbench to find the actual IDs. Each row requires an activity, a work area and at least one component in this scene. Schedule import supports up to 512 activities and 1 MiB. It rejects cycles, unknown predecessors and out-of-scene components. The original dates are frozen. A dated plan revision can update the forecast.

**Record an event** accepts a simulated hold affecting a component, activity, crew, piece of equipment or work area. Each hold has a time, source and reason. Release each overlapping hold separately. Successors need an explicit simulated completion for each predecessor. A row marked working means the scenario permits work in its calendar window. The field column requires a separate report and a review decision. These are locally entered records with a source or evidence locator. The local reviewer field has no identity authentication. Dates and events use UTC.

Use the time control or previous/next buttons to replay the journal. The compact marker at a shared component shows the highest-priority activity status. Inspect the other linked activities in the same panel. An opening with insufficient information for a valid position stays available in the inventory. Markers identify referenced locations and remain visible through other geometry. They do not establish line of sight or physical access.

## Review a delivery bay

Open **Renovation → Check a delivery bay**. The authored example has one truck inside the delivery zone, one empty frame and one truck outside. Only the first frame proposes an occupied bay. For your own job, open the compiled scene and matching cloud, import your schedule and define the camera polygon for its work area. [Camera review and field qualification](world-site-camera.md)

## Handoffs

- **Replay JSON** includes the immutable baseline, scene identity, ordered events and an integrity checksum. It can restore the session on the same source. Local changes must be exported to keep them across reopening. The bounded journal supports 2,048 events and a 4 MiB export. Hashes can detect accidental changes, and do not verify the authority of the person entering data.
- **Transition JSON** lists derived changes within a chosen UTC window for downstream project controls. Calendar changes and journal events have separate causes. At a shared timestamp, UTC midnight is evaluated first and events follow in recorded order. A large job can be split into shorter windows. Each report is capped at one million activity and reference evaluations and 4 MiB. The event log remains the importable source.
- **IFC4 baseline** is an optional local handoff for a World Builder job that already produced an original IFC and a matching `building-handoff.json`. From the checkout, run the following command with Python, IfcOpenShell and Node 22.6 or newer available.

```sh
python robotics/scene_compiler/work_schedule_ifc.py \
  --scene scene.json --handoff building-handoff.json --ifc scene.ifc \
  --replay work-schedule-replay.json --out scheduled.ifc
```

Use a new output filename. The writer reopens the separate IFC and checks every original entity, the baseline schedule, task dates, finish-to-start dependencies and component assignments. A referenced doorway is an existing element used by the work. This assignment does not say the crew built the doorway. Field reports and scenario changes travel in the journal. For Rhino, the schedule component IDs join to the existing object user strings. There is no native Rhino time simulation in this release.

The planning extension provides bounded deterministic resource leveling for
explicitly entered capacities and task demands. It uses calendar days; there is
no work-calendar engine, individual worker tracking, live safety interlock,
verified site occupancy or robot dispatch. Validate delays and access on a real
job with a planner-reviewed schedule and independently recorded site events.
This layer supplies no new physical measurements.

## Check the implementation

```sh
node --test tests/world/work-schedule*.test.mjs
python -m pytest -q tests/world/test_work_schedule_ifc.py
cd brainsnn-r3f-app
npm run build
cd ..
WORLD_BROWSERS=chromium,webkit python tests/world/work_schedule_browser_smoke.py
```

To regenerate the example inputs, run `python tests/world/work_schedule_fixture.py --output-dir brainsnn-r3f-app/public/world/fixtures` from the checkout root.
