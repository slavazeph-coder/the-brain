"""Local, append-only NDJSON archive for BrainSNN Fleet History. See README.md."""
import argparse
from contextlib import closing
from datetime import datetime, timezone
import json
import math
from pathlib import Path
import re
import sqlite3
import sys

MAX_SAMPLES = 100_000
MAX_BYTES = 16 * 1024 * 1024
STATES = {"moving", "waiting", "charging", "idle", "working", "needs-charge", "unknown"}
EPOCH = datetime(1970, 1, 1, tzinfo=timezone.utc)

# The integer layout key is unique across all sites, floors and source records.
# The time index supports bounded whole-track exports without scanning other days.
SCHEMA = """
CREATE TABLE IF NOT EXISTS sources(
    id INTEGER PRIMARY KEY, site TEXT NOT NULL, floor TEXT NOT NULL,
    source_id TEXT NOT NULL, header TEXT NOT NULL,
    UNIQUE(site, floor, source_id));
CREATE TABLE IF NOT EXISTS layouts(
    id INTEGER PRIMARY KEY, source INTEGER NOT NULL REFERENCES sources(id),
    name TEXT NOT NULL, UNIQUE(source, name));
CREATE TABLE IF NOT EXISTS observations(
    id INTEGER PRIMARY KEY, layout INTEGER NOT NULL REFERENCES layouts(id),
    source INTEGER NOT NULL REFERENCES sources(id),
    t INTEGER NOT NULL, robot TEXT NOT NULL, x REAL NOT NULL, z REAL NOT NULL,
    state TEXT NOT NULL, UNIQUE(source, t, robot));
CREATE VIRTUAL TABLE IF NOT EXISTS spatial USING rtree(
    id, layout_lo, layout_hi, time_lo, time_hi, x_lo, x_hi, z_lo, z_hi);
CREATE TRIGGER IF NOT EXISTS index_observation AFTER INSERT ON observations BEGIN
    INSERT INTO spatial VALUES(new.id, new.layout, new.layout, new.t, new.t,
                               new.x, new.x, new.z, new.z);
END;
"""

# The R-tree stores outward-rounded bounds. Recheck each candidate against its
# original coordinates and integer milliseconds to preserve half-open intervals.
COUNT_SQL = """
SELECT count(*) FROM spatial AS s CROSS JOIN observations AS o ON o.id=s.id
WHERE s.layout_lo<=:key AND s.layout_hi>=:key AND o.layout=:key
  AND s.time_lo<:stop AND s.time_hi>=:start AND o.t>=:start AND o.t<:stop
  AND s.x_lo<:right AND s.x_hi>=:left AND o.x>=:left AND o.x<:right
  AND s.z_lo<:back AND s.z_hi>=:front AND o.z>=:front AND o.z<:back
"""


def timestamp(value):
    if not isinstance(value, str) or not re.fullmatch(
        r"20[0-9]{2}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}"
        r"(?:\.[0-9]{1,3})?(?:Z|[+-](?:[01][0-9]|2[0-3]):[0-5][0-9])", value
    ):
        raise ValueError("Expected ISO time in 2000–2099 with seconds and UTC offset")
    when = datetime.fromisoformat(value.replace("Z", "+00:00")).astimezone(timezone.utc)
    if not 2000 <= when.year <= 2099:
        raise ValueError("Expected a UTC instant in 2000–2099")
    delta = when - EPOCH
    return (delta.days * 86400 + delta.seconds) * 1000 + delta.microseconds // 1000


def compact(obj):
    return json.dumps(obj, sort_keys=True, ensure_ascii=False, allow_nan=False, separators=(",", ":"))


def identifier(name):
    if (not isinstance(name, str) or not name or len(name.encode("utf-16-le")) > 192
            or name.strip() != name or re.search(r"[\x00-\x1f\x7f]", name)):
        raise ValueError("Invalid or missing identifier")
    return name


def coordinate(x):
    if type(x) not in (int, float) or not -1_000_000 <= x <= 1_000_000:
        raise ValueError("Expected finite coordinates in metres")
    return x


def unique_fields(pairs):
    record = dict(pairs)
    if len(record) != len(pairs):
        raise ValueError("Duplicate JSON field")
    return record


def record(data, limit):
    if not data or len(data) > limit:
        raise ValueError(f"Expected an NDJSON line of at most {limit} bytes")
    value = json.loads(data.decode("utf-8"), object_pairs_hook=unique_fields)
    if not isinstance(value, dict):
        raise ValueError("Expected a JSON object")
    return value


def validate_layout(layout):
    # Keep the wire format strict. The browser checks polygon topology and work budgets.
    if not isinstance(layout, dict) or layout.keys() - {"id", "zones", "chargers"}:
        raise ValueError("Expected layout object")
    for key, minimum, maximum in (("zones", 1, 128), ("chargers", 0, 64)):
        items = layout.get(key, [])
        if not isinstance(items, list) or not minimum <= len(items) <= maximum:
            raise ValueError(f"Expected {minimum}–{maximum} {key}")
        seen = set()
        for item in items:
            if not isinstance(item, dict) or identifier(item.get("id")) in seen:
                raise ValueError(f"Expected unique IDs for {key}")
            seen.add(item["id"])
            if key == "zones" and item.keys() == {"id", "polygon"}:
                points = item["polygon"]
                if not isinstance(points, list) or not 3 <= len(points) <= 64:
                    raise ValueError("Expected 3–64 polygon points")
                for p in points:
                    if not isinstance(p, list) or len(p) != 2:
                        raise ValueError("Expected [x, z] point")
                    coordinate(p[0])
                    coordinate(p[1])
            elif key == "zones" and item.keys() == {"id", "x", "z", "w", "d"}:
                for axis, span in (("x", "w"), ("z", "d")):
                    if coordinate(item[span]) < .001:
                        raise ValueError("Invalid zone dimensions")
                    coordinate(coordinate(item[axis]) + item[span])
            elif key == "chargers" and item.keys() == {"id", "x", "z"}:
                coordinate(item["x"])
                coordinate(item["z"])
            else:
                raise ValueError(f"Unexpected fields for {key}")


def load_header(db, meta):
    keys = {"schema", "units", "source", "site", "floor", "sourceId", "layouts", "timeZone", "cellM", "maxGapS"}
    if (meta.keys() != keys or meta.get("schema") != "brainsnn.fleet-history.v1" or meta.get("units") != "m"
            or meta.get("source") not in ("authored", "simulated", "recorded")
            or not re.fullmatch(r"[A-Za-z][A-Za-z0-9_+/\-]*", identifier(meta["timeZone"]))
            or not 0.25 <= coordinate(meta["cellM"]) <= 100
            or not 0.1 <= coordinate(meta["maxGapS"]) <= 60
            or not isinstance(meta.get("layouts"), list)
            or not 1 <= len(meta["layouts"]) <= 12):
        raise ValueError("Expected a fleet-history header without samples")
    identity = tuple(identifier(meta.get(k)) for k in ("site", "floor", "sourceId"))
    payload = compact(meta)
    row = db.execute("SELECT id,header FROM sources WHERE site=? AND floor=? AND source_id=?", identity).fetchone()
    if row:
        source, previous = row
        if previous != payload:
            raise ValueError("Source metadata changed. Use a fresh sourceId for a different recording.")
    else:
        source = db.execute("INSERT INTO sources(site,floor,source_id,header) VALUES(?,?,?,?)",
                            (*identity, payload)).lastrowid
        for layout in meta["layouts"]:
            validate_layout(layout)
            db.execute("INSERT INTO layouts(source,name) VALUES(?,?)", (source, identifier(layout.get("id"))))
    return source, dict(db.execute("SELECT name,id FROM layouts WHERE source=?", (source,)))


def ingest(path, stream):
    """A transaction covers one file. Do not retain samples or the stream in Python memory."""
    with closing(sqlite3.connect(path)) as db, db:
        db.execute("PRAGMA foreign_keys=ON")
        db.executescript(SCHEMA)
        db.execute("BEGIN IMMEDIATE")
        source, layouts = load_header(db, record(stream.readline(1_048_577), 1_048_576))
        count = 0
        lines = 0
        while line := stream.readline(4097):
            lines += 1
            try:
                item = record(line, 4096)
                if item.keys() - {"time", "layout", "robot", "x", "z", "state"}:
                    raise ValueError("Unexpected sample fields")
                layout = identifier(item.get("layout"))
                if layout not in layouts:
                    raise ValueError("Unknown layout")
                if "state" in item and (not isinstance(item["state"], str) or item["state"] not in STATES):
                    raise ValueError("Unrecognized state")
                args = (source, timestamp(item.get("time")), identifier(item.get("robot")), layouts[layout],
                        coordinate(item.get("x")), coordinate(item.get("z")), item.get("state", "unknown"))
                inserted = db.execute(
                    "INSERT INTO observations(source,t,robot,layout,x,z,state) VALUES(?,?,?,?,?,?,?) "
                    "ON CONFLICT(source,t,robot) DO NOTHING", args)
                if not inserted.rowcount:
                    existing = db.execute("SELECT layout,x,z,state FROM observations "
                                          "WHERE source=? AND t=? AND robot=?", args[:3]).fetchone()
                    if existing != args[3:]:
                        raise ValueError("Conflicting samples for the same robot and instant")
                    continue
            except (ValueError, sqlite3.IntegrityError) as exc:
                raise ValueError(f"Line {lines + 1}: {exc}") from exc
            count += 1
        if not lines:
            raise ValueError("No samples supplied")
    return count


def query(path, identity, start, stop, *, layout=None, box=None, explain=False):
    """Spatial lookups return counts only. Only complete time slices can become tracks."""
    start, stop = timestamp(start), timestamp(stop)
    if start >= stop:
        raise ValueError("Start must precede stop")
    with closing(sqlite3.connect(Path(path).resolve().as_uri() + "?mode=ro", uri=True)) as db:
        db.execute("BEGIN")
        row = db.execute("SELECT id,header FROM sources WHERE site=? AND floor=? AND source_id=?", identity).fetchone()
        if not row:
            raise ValueError("No matching site, floor and sourceId")
        source, header = row
        if layout is not None or box is not None:
            key = db.execute("SELECT id FROM layouts WHERE source=? AND name=?", (source, layout)).fetchone()
            if not key or box is None:
                raise ValueError("Supply a known layout and bounding box")
            left, front, right, back = box
            if not all(map(math.isfinite, box)) or left >= right or front >= back:
                raise ValueError("Invalid bounding box")
            params = dict(key=key[0], start=start, stop=stop, left=left, front=front, right=right, back=back)
            result = {"samples": db.execute(COUNT_SQL, params).fetchone()[0]}
            if explain:
                result["plan"] = [r[3] for r in db.execute("EXPLAIN QUERY PLAN " + COUNT_SQL, params)]
            return result

        # Use the (source, t, robot) index. Keep layout changes that break tracks.
        bundle = json.loads(header)
        samples = bundle["samples"] = []
        size = len(compact(bundle).encode())
        layouts = dict(db.execute("SELECT id,name FROM layouts WHERE source=?", (source,)))
        cursor = db.execute(
            "SELECT layout,t,robot,x,z,state FROM observations WHERE source=? AND t>=? AND t<? ORDER BY t,robot",
            (source, start, stop))
        for key, t, robot, x, z, state in cursor:
            stamp = datetime.fromtimestamp(t // 1000, timezone.utc).replace(microsecond=t % 1000 * 1000)
            sample = dict(layout=layouts[key], robot=robot, x=x, z=z, time=stamp.isoformat(timespec="milliseconds")[:-6] + "Z")
            if state != "unknown":
                sample["state"] = state
            size += len(compact(sample).encode()) + bool(samples)
            if len(samples) >= MAX_SAMPLES or size + 1 > MAX_BYTES:
                raise ValueError("Browser limit exceeded. Export a shorter time window.")
            samples.append(sample)
        if not samples:
            raise ValueError("No samples in that interval")
        return bundle


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest="operation", required=True)
    write = commands.add_parser("ingest")
    write.add_argument("db")
    write.add_argument("ndjson", type=argparse.FileType("rb"))
    count = commands.add_parser("count")
    for read in (commands.add_parser("export"), count):
        read.add_argument("db")
        for flag in ("site", "floor", "source-id", "start", "stop"):
            read.add_argument("--" + flag, required=True)
    count.add_argument("--layout", required=True)
    count.add_argument("--box", type=float, nargs=4, required=True, metavar=("XMIN", "ZMIN", "XMAX", "ZMAX"))
    count.add_argument("--explain", action="store_true")
    args = parser.parse_args()
    try:
        if args.operation == "ingest":
            result = {"inserted": ingest(args.db, args.ndjson)}
        else:
            result = query(args.db, (args.site, args.floor, args.source_id), args.start, args.stop,
                           layout=getattr(args, "layout", None), box=getattr(args, "box", None),
                           explain=getattr(args, "explain", False))
        sys.stdout.buffer.write(compact(result).encode("utf-8") + b"\n")
    except (ValueError, OSError, sqlite3.Error, RecursionError) as exc:
        parser.error(str(exc))


if __name__ == "__main__":
    main()
