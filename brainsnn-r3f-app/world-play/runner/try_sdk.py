"""Self-contained, temporary local HTTP replay. This process cannot dispatch a robot."""
from argparse import ArgumentParser
import json
import hashlib
from pathlib import Path
from secrets import token_hex
from tempfile import TemporaryDirectory
from threading import Thread
from brainsnn import Client
from edge_api import Service
from run_trace import capture, save


def run(raw, output=None, project=None):
    token = token_hex(32)
    with TemporaryDirectory() as folder, Service(token, folder, 0) as api:
        worker = Thread(target=api.serve_forever, kwargs={'poll_interval': .05})
        worker.start()
        try:
            client = Client(token=token, port=api.server_port)
            meta = client.validate(raw)
            print(f"Offline only | {meta['model']} | {meta['goals']} goal(s) | {meta['distance_m']:.2f} m")
            job = client.replay(raw, key=token_hex(16))
            result = client.wait(job['id'])
            print(f"{result['status']} | {result['last_seq']} events | {result['sha256']}")
            if result['status'] != 'completed':
                raise RuntimeError(result['error'] or result['status'])
            record = capture(client, result['id'], raw)
            if project is not None:
                record['project'] = project
            coverage = 'Partial trace' if record['partial'] else 'Complete event history'
            print(f"{coverage} | {len(record['positions'])} retained samples | final position {record['positions'][-1]['x']:.2f}, {record['positions'][-1]['z']:.2f} m")
            if output:
                save(output, record)
                print(f"Open {output} from API & SDK → Open trace.")
            return record
        finally:
            api.shutdown()
            worker.join()


def offline_input(path):
    """Unwrap only a simulation mission from a route project. Never stage it."""
    if path.stat().st_size > 32 * 1024**2:
        raise ValueError("Project exceeds 32 MiB")
    raw = path.read_bytes()
    doc = json.loads(raw)
    if not isinstance(doc, dict) or doc.get("schema") != "brainsnn.route-project.v1":
        return raw, None
    r = doc.get("replay")
    if not r:
        raise ValueError("No offline replay. Resolve route issues and export again.")
    if (doc.get("motionAuthorized") is not False or r["projectId"] != doc["id"]
            or r["revision"] != doc["versions"][-1]["n"]):
        raise ValueError("Project or revision mismatch")
    raw = r["mission_json"].encode("utf-8")
    if hashlib.sha256(raw).hexdigest() != r["sha256"]:
        raise ValueError("Project mission SHA-256 mismatch")
    mission = json.loads(raw)
    if mission.get("source") != "game" or mission.get("motionAuthorized") is not False:
        raise ValueError("A portable project must be simulation only")
    if not isinstance(r["projectId"], str) or not 1 <= len(r["projectId"]) <= 160 or type(r["revision"]) is not int:
        raise ValueError("Invalid replay reference")
    return raw, {"id": r["projectId"], "revision": r["revision"]}


if __name__ == '__main__':
    parser=ArgumentParser(description=__doc__)
    parser.add_argument('mission',type=Path,nargs='?',default=Path(__file__).with_name('delivery.json'))
    parser.add_argument('--trace',type=Path,help='New trace file to inspect back in the game')
    args=parser.parse_args()
    try:
        raw, project = offline_input(args.mission)
    except (ValueError, KeyError, TypeError, AttributeError, RecursionError, IndexError, OSError) as exc:
        parser.error(f"Invalid offline input. {exc}")
    run(raw, args.trace, project)
