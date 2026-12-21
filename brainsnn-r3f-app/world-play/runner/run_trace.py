"""Return a read-only job trace to the game, bound to the original mission bytes."""
from argparse import ArgumentParser
from hashlib import sha256
from pathlib import Path
import json
import os

from brainsnn import Client

MAX_CAPTURE_EVENTS = 4096


def capture(api, job_id, data):
    status = api.status(job_id)
    if status["sha256"] != sha256(data).hexdigest():
        raise ValueError("Wrong file. Supply the original mission bytes for this job.")
    if status["status"] not in ("completed", "cancelled", "failed"):
        raise ValueError("Wait for a terminal job before capturing a trace.")
    last = status["last_seq"]
    if type(last) is not int or not 0 <= last < 10**12:
        raise ValueError("Invalid job event count")
    cursor, positions, partial = max(0, last - MAX_CAPTURE_EVENTS), [], last > MAX_CAPTURE_EVENTS
    while cursor < last:
        page = api.events(job_id, after=cursor, history=True)
        partial |= page["truncated"]
        if not page["events"] or not cursor < page["next"] <= last:
            raise ValueError("Missing events")
        for event in page["events"]:
            if event["event"] not in ("pose", "arrived"):
                continue
            if "world_xz" not in event:
                raise ValueError("Trace requires a job run with world position telemetry")
            x, z = event["world_xz"]
            positions.append(dict(x=x, z=z, goal=event["goal"], stamp=event["pose_stamp_s"],
                                  arrived=event["event"]=="arrived"))
        cursor = page["next"]
    if not positions:
        raise ValueError("No location samples were reported")
    return dict(schema="brainsnn.robot-trace.v1", job_id=job_id, mission_json=data.decode("utf-8"),
                sha256=status["sha256"], status=status["status"], partial=partial,
                mode="offline" if status["kind"]=="replay" else "nav2", positions=positions)


def save(path, trace):
    fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600)
    with os.fdopen(fd, 'w', encoding='utf-8') as f:
        json.dump(trace, f, allow_nan=False, ensure_ascii=False, separators=(',', ':'))


if __name__ == '__main__':
    parser = ArgumentParser(description=__doc__)
    parser.add_argument('job_id')
    parser.add_argument('mission', type=Path)
    parser.add_argument('output', type=Path)
    parser.add_argument('--port', type=int, default=8765)
    a = parser.parse_args()
    save(a.output, capture(Client(port=a.port), a.job_id, a.mission.read_bytes()))
