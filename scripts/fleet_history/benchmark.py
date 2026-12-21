"""Reproducible local smoke benchmark for the fleet archive, using synthetic data."""
from datetime import datetime, timedelta, timezone
from pathlib import Path
from tempfile import TemporaryDirectory
from time import perf_counter

import archive


def main():
    # 100 robots travel at 1 m/s on parallel lanes, reversing at each end.
    header = dict(schema="brainsnn.fleet-history.v1", source="simulated", sourceId="lanes",
                  site="Test", floor="L1", timeZone="UTC", cellM=1, maxGapS=5, units="m",
                  layouts=[dict(id="a", zones=[dict(id="A", x=0, z=0, w=100, d=100)])])
    epoch = datetime(2026, 12, 14, 14, tzinfo=timezone.utc)
    expected = 0
    with TemporaryDirectory() as tmp:
        path = Path(tmp) / "lanes.sqlite"
        ndjson = Path(tmp) / "lanes.ndjson"
        with ndjson.open("w", encoding="utf-8") as stream:
            print(archive.compact(header), file=stream)
            for second in range(1200):
                time = (epoch + timedelta(seconds=second)).isoformat()
                for lane in range(100):
                    x = abs((second + 3 * lane) % 200 - 100)
                    row = dict(time=time, robot=f"R{lane}", x=x, z=lane, layout="a", state="moving")
                    print(archive.compact(row), file=stream)
                    if 600 <= second < 660 and 20 <= x < 40 and 10 <= lane < 20:
                        expected += 1

        with ndjson.open("rb") as stream:
            start = perf_counter()
            inserted = archive.ingest(path, stream)
            ingest_s = perf_counter() - start
        start = perf_counter()
        result = archive.query(path, ("Test", "L1", "lanes"), "2026-12-14T14:10:00Z",
                               "2026-12-14T14:11:00Z", layout="a", box=(20, 10, 40, 20), explain=True)
        query_s = perf_counter() - start
        if inserted != 120_000 or result["samples"] != expected:
            raise RuntimeError("Indexed result differs from synthetic reference count")
        print(archive.compact(dict(inserted=inserted, ingest_s=round(ingest_s, 3),
                                   count_s=round(query_s, 6), expected=expected, **result)))


if __name__ == "__main__":
    main()
