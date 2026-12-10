# Construction planning in the linked work schedule

This extends **Renovation → Check a work schedule** at
`/world/facility.html?schedule=1`. It uses the same source model, activity CSV,
event journal, component selection and 3D review as the existing
[Work Schedule](world-work-schedule.md). Planning data is a separate versioned
sidecar; importing it does not rewrite the frozen schedule or source geometry.

## What the new reference contributes

The [reference supplied on December 10, 2026](https://lnkd.in/p/eM9Zkvzb)
resolves to a Kristijan Vilibić post crediting Thien Do Lam. It demonstrates a
construction dashboard connecting a 3D building, programme dates, activities,
quantities, resource summaries and comparison views. It is useful workflow
inspiration. We did not find a linked source release, model weights, evaluation
dataset or API establishing an integration that BrainSNN could reproduce.

The BrainSNN implementation adds a deterministic planning calculation to its
existing model and evidence review. The authored example demonstrates software
behaviour; its dates, crews, quantities and field notes are not a completed
construction project or an independently measured progress benchmark.

### Try the authored fit-out

1. Choose **Open doorway schedule example**, then **Try authored fit-out plan**.
2. Inspect the five activities and the resource conflict in the baseline
   forecast. The dependency finish is December 7, 2026.
3. Select **One crew sequence**. The declared capacity moves the forecast finish
   to December 9. **Two parallel crews** restores December 7 by explicitly
   increasing capacity; it does not assume an extra crew has been hired.
4. Turn on **Show planned phases in 3D** and move the phase date. The new plinth
   appears at its planned start, the cabinet disappears after its removal
   interval, and the access doorway remains. Choose **Model** in the shared
   viewer to inspect the planned envelopes without the retained source points.
5. Open **Quantities and declared rates** to inspect the separate construction
   and removal quantities. Every rate in this example is illustrative.
6. Use **Record quantity report** under **Accepted field quantities**, then
   review that exact report in the event journal. Until accepted, the field
   amount remains unknown. Use **Save planning replay** to keep the entire
   schedule, planning declarations and selected alternative.

## Distinguish five uses of a model element

| Link role | Meaning | Date-driven construction visibility |
| --- | --- | --- |
| Construction output | This activity constructs or installs this component. | Appears as work progresses through the planned interval. |
| Demolition input | This activity removes this component. | Remains until the planned removal interval. |
| Context | The component provides location or surrounding context. | Retained. |
| Access | Work uses the component for access, such as a delivery doorway. | Retained. |
| Inspection target | The component is inspected by this activity. | Retained. |

Legacy activity/component links default to **context**. A crew delivering a pump
through a doorway does not thereby construct the doorway. Quantities require an
explicit construction or demolition owner. Reusing a component for delivery,
installation and inspection must not count the same physical scope three times.

The phase view changes display state only. The compiler scene, component IDs,
cloud and original IFC remain the source of the review.

## Scheduling semantics

The calculation uses **inclusive UTC calendar days** and finish-to-start
dependencies. A task starting and finishing on the same date lasts one day; a
zero-lag successor begins the following day. This release does not interpret
weekends, shifts, holiday calendars or other dependency types.

The original planner dates remain visible. Critical-path analysis derives an
earliest-date dependency forecast: root activities retain their supplied start
dates, while successor starts are recalculated from their predecessors. An
imported gap before a successor is not automatically a mandatory constraint.
Use a scenario's explicit **not before** date or a dated journal reschedule when
that release date must be preserved.

Forward and backward passes calculate task windows, total float and the
dependency critical path. A three-day task followed by parallel two-day and
five-day branches, then a one-day finish, takes nine days. The shorter branch
has three days of float. Shortening the five-day branch to two days permits a
six-day dependency forecast, with both branches critical.

An active hold without a known release leaves the affected forecast and its
successors unresolved. A scenario may supply a dated release assumption. The
assumption is retained in the replay; it is not a field release event. Historical
cursors only use the journal prefix available at that time.

## Numeric resource constraints

Crew and equipment names are labels until the planner enters numeric capacity
and demand. Each resource has its own unit and source, and each task assignment
declares the number of units it needs. Missing declarations remain visible as
coverage gaps.

The report mode identifies demand above the entered daily capacity. Resource
leveling uses a deterministic, non-preemptive scheduling heuristic: work keeps
its dependencies and duration, and moves to an available interval. This is a
feasible plan for the declared inputs, not an optimization claim or a prediction
of worker productivity. Total float and criticality remain explicitly based on
the dependency calculation; resource delay is a separate value.

## Quantities, rates and reviewed progress

A quantity line identifies its task, component, construction/removal role,
quantity kind, unit, amount, basis and source. Totals keep incompatible units and
construction/removal scopes separate. Proxy bounding-box volume is not a
measured building quantity. Enter a quantity from an identified takeoff or other
reviewed source.

An optional unit rate has an explicit currency and source. Entered rates produce
a subtotal only for priced lines; unpriced scope remains unpriced. Currencies
are not silently converted or added together. These figures do not imply that
labour, taxes, waste or every project cost is included.

Planned quantity progress comes from the schedule. Field quantity progress
requires a separate amount tied to an existing observation in the event
journal. The observation must identify the exact quantity, component, lifecycle
role, kind, unit, scope amount and reported amount. An accepted generic activity note does
not approve a number attached later. The quantity source must match the
observation source. Editing a bound quantity or amount invalidates that
attachment and requires a fresh report and review. Changing a construction
quantity into a demolition quantity cannot reuse its old acceptance.

A numeric report counts as accepted only when its review is accepted at the
current cursor. The latest report for that quantity controls its value; a new
unreviewed report makes the quantity unknown until reviewed. A report about a
different quantity does not erase prior evidence. An unreviewed, rejected or
future observation does not become accepted progress. The local review workflow
does not authenticate the reviewer or independently prove the truth of a report.

## Compare, save and reopen

Named scenarios retain duration changes, explicit release dates, resource
capacity changes and leveling choices. Their results can be compared against
the dependency forecast without rewriting the imported baseline.

The planning replay includes the source-bound schedule replay, planning inputs,
selected scenario and time cursor. Import validates the original scene binding
and journal and recomputes the derived report. A cached report with edited
figures cannot override the calculation. Checksums establish integrity of the
supplied inputs, not the authority of their author or physical truth.

The replay also binds the selected event count. Previous/next stepping can
therefore distinguish a report and its review even when both share a timestamp;
the full journal is retained and validated while only the chosen prefix is
visible.

Keep the original compiler scene and its matching cloud with your replay.
Re-serializing a scene changes its exact-file hash and requires a new review.
Export local edits before leaving the workbench.

### Bounded calculation

The sidecar accepts up to 8,192 component links, 128 resource definitions, 4,096
resource assignments, 4,096 quantities, 8,192 quantity observations and 16 named
scenarios, within the existing 512-activity schedule limit. The elapsed-day
horizon is at most 3,660 days. Calculation and scenario comparison share a
two-million-evaluation work budget. The sidecar is bounded at 4 MiB and a
planning replay, derived report or comparison at 8 MiB. Oversized inputs are
refused with a message rather than silently truncated.

## IFC4 handoff

The optional local writer preserves the existing baseline-only command and adds
an independently checked planning replay:

```sh
python robotics/scene_compiler/work_schedule_ifc.py \
  --scene scene.json --handoff building-handoff.json --ifc scene.ifc \
  --replay work-schedule-replay.json --planning construction-planning.json \
  --out scheduled-with-scenario.ifc
```

The writer imports and recomputes the planning replay through the same core,
checks that it matches the supplied schedule and scene, and writes a separate
planned schedule beside the original baseline. Unresolved forecasts cannot be
exported as a fully dated plan. Reopening the output verifies every original
entity, the task dates and dependencies, and the distinct product/input roles.
Existing output files are never overwritten.

Construction output uses `IfcRelAssignsToProduct`; demolition and contextual
inputs use `IfcRelAssignsToProcess`. These follow
[IfcOpenShell's product relationship](https://docs.ifcopenshell.org/autoapi/ifcopenshell/api/sequence/assign_product/index.html)
and [process relationship](https://docs.ifcopenshell.org/autoapi/ifcopenshell/api/sequence/assign_process/index.html)
semantics. Planned dates and simulated progress do not populate actual task
fields. IFC deliberately leaves consistency of task time values to applications;
the writer therefore checks its own results against the source planning replay.
See [buildingSMART IfcTaskTime](https://standards.buildingsmart.org/IFC/RELEASE/IFC4/ADD2_TC1/HTML/schema/ifcdatetimeresource/lexical/ifctasktime.htm).

The legacy IFC baseline keeps its original timestamp convention. The new
planned schedule uses midnight UTC starts and an exclusive next-midnight finish
so its elapsed duration is an exact number of calendar days. Task metadata
retains the inclusive finish date used in the browser.

When resource leveling delays any task, dependency-only criticality and float
are retained in explicitly named BrainSNN properties. Standard IFC early/late,
float and critical fields are left unset for that planned schedule, because
receiving applications would otherwise interpret them as applying to the
resource-constrained dates. Forecasts without resource delays can carry their
dependency CPM values in the standard task-time fields.

The planning replay remains the detailed source for resource assumptions,
quantity provenance, field reports and scenario comparisons. This handoff does
not claim a receiving application's native resource optimizer or progress
measurement has been run.

## Verification

```sh
node --test tests/world/work-schedule*.test.mjs
python -m pytest -q tests/world/test_work_schedule_ifc.py
cd brainsnn-r3f-app
npm run build
cd ..
WORLD_BROWSERS=chromium,webkit python tests/world/work_schedule_plan_browser_smoke.py
WORLD_BROWSERS=chromium,webkit python tests/world/work_schedule_browser_smoke.py
```

The focused construction-planning CI job runs these scheduling contracts,
native IFC readback and the actual browser forms on desktop and phone. The
complete World Builder release workflow remains required, and live verification
compares the delivered planning modules byte-for-byte with the release commit.
