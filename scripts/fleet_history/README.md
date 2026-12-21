# Local fleet history archive

Keep large robot histories in a local SQLite database and send a short interval to [Fleet History](../../brainsnn-r3f-app/public/world/fleet-history.html) for review. The command line runs offline with Python 3.9+ and a SQLite build with R-tree support. Store telemetry and the database outside the repository.

## Try a small recording

From the repository root, run these commands in a POSIX shell. They create a temporary directory, add three authored positions and count the two positions in a 2 m × 2 m box.

```sh
work=$(mktemp -d)
python3 scripts/fleet_history/archive.py ingest "$work/fleet.sqlite" - <<'NDJSON'
{"schema":"brainsnn.fleet-history.v1","source":"authored","sourceId":"demo","site":"West","floor":"L1","timeZone":"America/Toronto","units":"m","cellM":1,"maxGapS":5,"layouts":[{"id":"A","zones":[{"id":"Dock","x":0,"z":0,"w":2,"d":2}]}]}
{"robot":"R1","layout":"A","time":"2026-12-14T14:00:00Z","x":1,"z":1,"state":"moving"}
{"robot":"R1","layout":"A","time":"2026-12-14T14:00:01Z","x":2,"z":1,"state":"moving"}
{"robot":"R1","layout":"A","time":"2026-12-14T14:00:02Z","x":1,"z":1,"state":"waiting"}
NDJSON

python3 scripts/fleet_history/archive.py count "$work/fleet.sqlite" \
  --site West --floor L1 --source-id demo --layout A --box 0 0 2 2 \
  --start 2026-12-14T14:00:00Z --stop 2026-12-14T14:01:00Z --explain

python3 scripts/fleet_history/archive.py export "$work/fleet.sqlite" \
  --site West --floor L1 --source-id demo \
  --start 2026-12-14T14:00:00Z --stop 2026-12-14T14:01:00Z > "$work/window.json"
echo "$work/window.json"
```

In Fleet History choose **Open fleet JSON** and select the exported file. It includes all three samples, so the trip out of the box and back accounts for 2 m of travel.

## Add your data

Replace the final `-` on the ingest command with a UTF-8 NDJSON file path. Use the [fleet-history v1 format](../../brainsnn-r3f-app/public/world/fleet-history.mjs). Put all fields except `samples` on the first line (up to 1 MiB), then one sample object per line (up to 4 KiB each). Both limits include line endings. Specify positions in metres in one consistent floor coordinate system. Use ISO timestamps with seconds, up to three decimal places and an explicit offset. The local year and UTC year must both be in 2000–2099.

Each ingest streams one file into a single transaction. Split longer inputs into files with identical headers to bound write-lock and rollback costs. The combination of site, floor and source ID identifies a recording. Use a fresh source ID for a different recording or changed header. Repeating an identical robot observation at the same instant is harmless. Conflicting observations, including layout changes at the same instant, roll back that file. Missing state means `unknown`.

## Interpret a query

- `count` counts individual sample positions. A faster sampling rate can increase the count for the same visit. Time and box ranges include the lower bound and exclude the upper bound. Box arguments are `xmin zmin xmax zmax`. These edges differ from the browser’s inclusive zone boundaries.
- `--explain` includes SQLite’s query plan. The R-tree narrows candidates by layout, time and position. The query rechecks the original coordinates and millisecond timestamps to remove false positives from rounded index bounds.
- `export` reads the full time interval across all layouts for one recording. A spatial crop or a single-layout filter could join unrelated points across an excursion or a layout change. Apply those filters in the browser after import. No intervals extend beyond the supplied samples. For precise window edges include neighboring observations and pass ISO timestamps to the JavaScript module with `analyzeFleetHistory(bundle, {from, to})`.
- Exports fail on empty windows or above 100,000 observations or 16 MiB. Try a shorter interval if needed. The browser also checks time zone support, polygon geometry and limits on grid size, overlap and analysis work. Test a small interval with the intended layout before a large import.

## Verify locally

```sh
python3 -B -m unittest discover -s tests/world -p test_fleet_history_archive.py
python3 -B scripts/fleet_history/benchmark.py
```

With Node installed the tests also pass an export through the browser analysis module. The benchmark generates 100 synthetic robots at 1 Hz for 20 minutes in a temporary directory. It checks one minute of indexed results against a count computed during generation and prints the query plan and local timings. Results depend on the workload, hardware and SQLite build.
