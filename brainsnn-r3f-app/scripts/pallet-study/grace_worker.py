"""Outbound, single-site 4090 worker. Only sampled pixels and numeric contact inputs."""
import argparse
import base64
import getpass
import http.client
import json
import os
from pathlib import Path
import re
import subprocess
import sys
import tempfile
import time

import litchi_pallet
import local_models
from semantic import media, numeric, require

HOST = "www.xioai.co"
GPU = "NVIDIA GeForce RTX 4090"
SOLVER = "LitchiSim/Newton XPBD"
SAMPLE = {"schema": "grace.fork-test.v1", "parameters": {
    "loadKg": 800, "speedMps": 1.4, "depthM": 1, "loadCenterM": .6,
    "cgHeightM": .55, "offsetMm": 0, "yawDeg": 0, "forkFriction": .4, "lengthM": 1.2, "widthM": 1
}}


def contact(data):
    # The separate interpreter avoids conflicts between PyTorch and the Newton stack.
    litchi_pallet.validate(data)
    require(set(data) == {"schema", "parameters"})
    python = Path(os.environ.get("LITCHI_PYTHON", sys.executable))
    require(python.is_absolute() and python.is_file(), "Check LITCHI_PYTHON.")
    env = {k: v for k, v in os.environ.items() if k in
           {"PATH", "HOME", "LD_LIBRARY_PATH", "CUDA_HOME", "CUDA_VISIBLE_DEVICES", "TMPDIR"}}
    if os.environ.get("LITCHI_SRC"):
        env["PYTHONPATH"] = os.environ["LITCHI_SRC"]
    env["PYTHONNOUSERSITE"] = "1"
    with tempfile.TemporaryDirectory(prefix="grace-xpbd-") as tmp:
        source, target = Path(tmp) / "input.json", Path(tmp) / "result.json"
        source.write_text(json.dumps(data, allow_nan=False))
        subprocess.run([python, Path(litchi_pallet.__file__).resolve(), source, target,
                        "--device", "cuda:0", "--require-4090"], env=env, timeout=480, check=True,
                       stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        report = json.loads(target.read_bytes())
        require(report["schema"] == "grace.fork-result.v1" and report["device"] == "cuda:0"
                and report["solver"] == SOLVER and report["parameters"] == data["parameters"]
                and 0 < len(report["samples"]) <= 291)
        return report


def preflight():
    state = local_models.status()
    issues = list(state["issues"])
    if not state["ready"] or state["device"] != GPU:
        issues.append("SAM 3.1 and Qwen 4 require successful RTX 4090 vision warmups.")
    try:
        baseline = contact(SAMPLE)
        require(len(baseline["samples"]) == 202 and baseline["samples"][-1][3] > -.25)
    except Exception:
        issues.append("LitchiSim CUDA contact check failed. Check LITCHI_PYTHON, LITCHI_SRC and cuda:0.")
    if issues:
        raise RuntimeError(" ".join(issues))
    return {"gpu": GPU, "device": "cuda:0", "solver": SOLVER, "sam": state["sam"], "qwen": state["qwen"]}


def recognize(data):
    require(type(data) is dict and data.keys() == {"frames", "durationSec"})
    frames, duration = data["frames"], data["durationSec"]
    require(numeric(duration) and 4 <= duration <= 300 and round(duration, 1) == duration)
    require(type(frames) is list and 8 <= len(frames) <= 60)
    with tempfile.TemporaryDirectory(prefix="grace-frames-") as directory:
        work = Path(directory)
        times, paths, total = [], [], 0
        for idx, frame in enumerate(frames):
            require(type(frame) is dict and frame.keys() == {"jpeg", "timeSec"})
            t = frame["timeSec"]
            require(numeric(t) and (times[-1] < t if times else t == 0) and t < duration)
            raw = base64.b64decode(frame["jpeg"], validate=True)
            total += len(raw)
            require(len(raw) <= 65536 and total <= 3 * 1024 ** 2 and raw.startswith(b"\xff\xd8")
                    and raw.endswith(b"\xff\xd9"))
            path = work / f"frame-{idx:03d}.jpg"
            path.write_bytes(raw)
            paths.append(path)
            times.append(t)
        clip = work / "samples.mp4"
        media(["ffmpeg", "-v", "error", "-nostdin", "-xerror", "-f", "image2", "-c:v", "mjpeg",
               "-max_pixels", "262144", "-framerate", "4", "-i", str(work / "frame-%03d.jpg"),
               "-an", "-map_metadata", "-1", "-c:v", "libx264", "-pix_fmt", "yuv420p",
               "-threads", "2", "-crf", "19", str(clip)])
        actions, tracks = local_models.suggest(times, paths, clip, duration)
        return {"actions": actions, "tracks": tracks}


def call(key, body):
    require(re.fullmatch(r"[\w-]{32}", key, re.ASCII))
    # No redirects, wrappers, cookies, auth in URLs or open ingress.
    conn = http.client.HTTPSConnection(HOST, timeout=25)
    try:
        conn.request("POST", "/api/pallet-study", json.dumps(body, allow_nan=False).encode(),
                     {"Content-Type": "application/json", "Authorization": "PalletWorker " + key})
        res = conn.getresponse()
        if res.status == 409:
            return {"ok": False}  # Client cancelled a running job.
        if res.status != 200:
            raise RuntimeError(f"XIO returned HTTP {res.status}. Verify this deployment and pair again.")
        payload = res.read(4456449)
        require(len(payload) <= 4456448)
        return json.loads(payload)
    finally:
        conn.close()


def handle(token, job):
    require(type(job) is dict and job.keys() == {"kind", "id", "input"}
            and re.fullmatch(r"[\w-]{32}", job["id"], re.ASCII))
    try:
        run = {"contact": contact, "labels": recognize}[job["kind"]]
        result = run(job["input"])
        json.dumps(result, allow_nan=False)
    except Exception:
        # Never pass source data, remote messages, stack traces or paths to a browser.
        call(token, {"op": "failed", "id": job["id"]})
        print("Job declined. Check the input, CUDA memory and local runtime.", flush=True)
        return
    reply = call(token, {"op": "finish", "id": job["id"], "result": result})
    print("Result accepted." if reply.get("ok") else "Result rejected or cancelled.", flush=True)


def serve(hardware):
    if not sys.stdin.isatty():
        raise RuntimeError("Pair at a private interactive terminal.")
    print("In XIO Connect choose Connect learning, connect the site and select Pair 4090.")
    code = getpass.getpass("One-use worker code (hidden): ").strip()
    token = call(code, {"op": "pair", "hardware": hardware})["token"]
    print("Worker paired. Ctrl+C to disconnect.", flush=True)
    try:
        while True:
            job = call(token, {"op": "pull"})["job"]
            if job:
                handle(token, job)
                del job
            else:
                time.sleep(5)
    finally:
        try:
            call(token, {"op": "leave"})
        except Exception:
            pass


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--check", action="store_true", help="Run all three GPU warmups and exit before pairing")
    args = parser.parse_args()
    os.umask(0o077)
    try:
        hardware = preflight()
        print(json.dumps(hardware), flush=True)
        if not args.check:
            serve(hardware)
    except KeyboardInterrupt:
        return 130
    except RuntimeError as exc:
        print(str(exc), file=sys.stderr)
        return 1
    except Exception:
        print("Worker unavailable. Check the network and pair again.", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
