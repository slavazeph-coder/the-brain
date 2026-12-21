# Fleet history

Open [Fleet history](../brainsnn-r3f-app/public/world/fleet-history.html) at `/world/fleet-history.html` on the app server. Load the authored warehouse or open a local JSON file. Select a floor, layout, zone and time window. Download the report to retain its filters, provenance, coverage and warnings.

The module runs in a browser or Node. It reads positions already expressed in the floor's metre coordinate frame. A phone scan needs a common origin, axis orientation and scale with the robot positions before importing zones. Source labels are supplied by the file. Every report sets `metricVerified` and `hardwareCommands` to false.

## Reproduce the Monday example

Run from the repository root in a Node ES module.

```js
import {createFleetIndex, fleetExample} from './brainsnn-r3f-app/public/world/fleet-history.mjs';

const index = createFleetIndex(fleetExample('L1'));
const monday = {layout:'before', compareLayout:'after', weekday:1, startHour:9, endHour:10};
const report = index.query(monday);
console.table(report.zones);
console.log(report.summary, report.comparison, report.chargers);
console.log(index.query({...monday, zone:'Aisle-B'}).summary);
```

In this authored example two Monday shifts per layout fall in the 09:00–10:00 window in Toronto. Aisle B on the first layout recorded 236 robot-seconds of waiting, up to six simultaneous robots and 140 seconds with at least two present. Across the floor, travel fell from 414 to 360 m and explicit waiting from 248 to 90 robot-seconds. Observed time also changed from 1,222 to 956 robot-seconds. Compare similar workloads, robot counts and coverage before drawing conclusions from raw totals.

## File format

Each bundle describes one site, one floor and one source. The browser also accepts a JSON object with a single `floors` key containing 1–12 bundles, each with a distinct floor ID at the same site. Pass a single bundle to the index. This complete example records a two-second wait and a one-metre move.

```json
{
  "schema": "brainsnn.fleet-history.v1",
  "source": "authored",
  "sourceId": "example-1",
  "site": "West",
  "floor": "L1",
  "units": "m",
  "timeZone": "America/Toronto",
  "cellM": 1,
  "maxGapS": 5,
  "layouts": [{
    "id": "v1",
    "zones": [
      {"id": "A", "x": 0, "z": 0, "w": 3, "d": 4},
      {"id": "B", "polygon": [[3,0], [6,0], [5,4], [3,4]]}
    ],
    "chargers": [{"id": "East", "x": 5, "z": 2}]
  }],
  "samples": [
    {"robot": "R1", "layout": "v1", "time": "2026-12-14T14:00:00Z", "x": 1, "z": 1, "state": "waiting"},
    {"robot": "R1", "layout": "v1", "time": "2026-12-14T14:00:02Z", "x": 1, "z": 1, "state": "moving"},
    {"robot": "R1", "layout": "v1", "time": "2026-12-14T14:00:03Z", "x": 2, "z": 1, "state": "needs-charge"}
  ]
}
```

- Choose `authored`, `simulated` or `recorded` as the source and identify the run with `sourceId`. IDs are trimmed strings of 1–96 characters without control characters. Unknown fields fail validation.
- Use a distinct layout ID for each version. Rectangle coordinates give the minimum x and z with positive width and depth. Simple polygons use 3–64 vertices without repeating the first vertex. Chargers are optional candidate points.
- Samples can arrive in any order. Use an ISO date and time in 2000–2099 with seconds, up to three fractional digits and an explicit `Z` or signed hour and minute offset. Matching repeats for the same robot at the same instant collapse. A conflicting position, state or layout rejects the bundle.
- State is optional and defaults to `unknown`. Other values are `moving`, `working`, `waiting`, `idle`, `needs-charge` and `charging`. Include all states along the track. Removing intermediate positions before indexing can join unrelated observations.

## Queries and interpretation

Use `createFleetIndex(bundle)` once for multiple queries or `analyzeFleetHistory(bundle, filters)` for one report. Filters default to the first layout with all zones and times. Optional `site` and `floor` must match the bundle.

| Filter | Meaning |
| --- | --- |
| `layout`, `compareLayout` | Select two distinct versions to report the second minus the first. Omit the second for a single layout. |
| `zone` | Restrict all metrics to this zone ID. It must exist in both layouts when comparing. |
| `from`, `to` | Absolute ISO instants, inclusive start and exclusive end. |
| `weekday`, `startHour`, `endHour` | Use the site's IANA time zone, with Sunday 0 through Saturday 6. Start at 0–23 and end at 1–24, exclusive. Split overnight windows at midnight. Repeated hours include both occurrences. |

The index links consecutive observations of each robot before applying filters. A layout change, a gap exceeding `maxGapS` or the last sample ends coverage. Gap counts and `gapS` describe full skipped intervals whose start matches the query. An observation interval is clipped to the time window, so a report may include observed time even with zero sample starts inside the window. Travel uses straight segments at constant speed. The starting state and position determine the whole interval's attribution, which can misplace distance near zone boundaries.

| Report field | Interpretation |
| --- | --- |
| `summary.observedS`, `zones[].dwellS`, `cells[].dwellS` | Robot-seconds of coverage. Each heatmap cell uses its lower x and z coordinates and side length `cellM`. |
| `waitingS`, `stationaryS` | Explicit waiting and separately inferred slow motion at up to 0.05 m/s in unknown states. A stopped robot may be working. |
| `zones[].peakRobots`, `zones[].congestionS` | Peak concurrent occupancy and elapsed seconds with two or more present. Simultaneous departures and arrivals are grouped. Co-presence alone cannot establish a blockage. |
| `comparison.distanceDeltaM`, `distanceDeltaPercent` | Differences require observed intervals in both versions. Percentage also requires a positive baseline. Missing results are null. |
| `chargers[].meanDistanceM` | Mean straight-line distance from starts of continuous `needs-charge` runs, lowest first. Null indicates no starts. Check actual routing, capacity, clearance and power independently. |

A spatial grid limits exact point-in-polygon tests at ingestion. Shared edges and overlapping zones may count a sample multiple times across zones. Floor and heatmap totals count it once. Layout and zone lists are time sorted. Queries use binary search with a gap-length lookback and build local weekday and hour lists on first use. `indexStats.candidateSamples` counts rows examined after selection for both layouts, excluding index construction. Check `indexStats` for duplicate samples, layout changes and overlaps.

## Limits and checks

For larger recordings, use the [local SQLite archive](../scripts/fleet_history/README.md) to export a time slice. Include observations just outside the requested window and clip with `from` and `to` in the module to preserve intervals at the edges.

Limit files to 16 MiB before parsing. The module also checks compact JSON size and allows 1–100,000 samples, 1–12 layouts, 1–128 zones per layout and up to 64 chargers per layout. Coordinates are bounded to ±1,000,000 m. Choose `cellM` from 0.25–100 and `maxGapS` from 0.1–60. The index rejects workloads above 500,000 grid entries, 12 million polygon edge tests or 500,000 zone assignments. Use a smaller time range, simpler geometry or larger cells as appropriate.

Run `node --test tests/world/fleet-history.test.mjs` to check the example, spatial membership, time clipping, daylight saving transitions, duplicate handling, gaps and validation.

## Replay one robot

Open **Replay a robot** under the heatmap. Select a robot and a continuous run,
then press **Play** for 1× replay or drag the time slider. The marker follows
the selected layout. Comparisons remain in the report. The arrow shows the
direction between successive positions. Speed is average travel over that
interval. Positions between observations are interpolated. A short trail
fades as the robot stops. With reduced motion, use the slider to step through
the same positions manually.

A missing interval, a layout switch or a filter that excludes part of the
track splits the replay. Zone selection follows the same sample-start rule as
the report. The marker can cross the zone edge before the next observation.
Use `createFleetIndex(bundle).queryReplay(filters)` to get `{report, intervals}`
in local JavaScript. The standard report and downloaded JSON omit these
per-robot intervals. The bundled tracks are authored examples.
