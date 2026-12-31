"""Private 4090 inference for Grace. No download, external service or training."""
import argparse
import functools
import hashlib
import http.client
import json
import os
from pathlib import Path
import re
import shutil
import socket
import subprocess
import sys
from tempfile import TemporaryDirectory
import threading
import time

import semantic

SAM = "facebook/sam3.1"
QWEN = "Qwen/Qwen4-35B-A3B"
# Exact published LFS sizes and SHA-256 at the revisions in models-4090.md.
SAM_PT = "sam3.1_multiplex.pt"
FIRST = "UD-Q4_K_M/Qwen4-35B-A3B-UD-Q4_K_M-00001-of-00002.gguf"
SECOND = FIRST.replace("00001-of", "00002-of")
VISION = "mmproj-F16.gguf"
FILES = {
    SAM_PT: (3502755717, "0567debeec80ba4ac6369540c6c248025283cb3ff2b92827509e57e2b3541cb6"),
    FIRST: (23664328800, "d37d19099ff3c2eebc58c0bea9e0919fb4a1a4697d61e6081660762489b5f433"),
    SECOND: (11520258240, "419b93856e79a6f2338160d98d3b6b75042c57786af92c3010405b7b808dc4b4"),
    VISION: (899283200, "3805de49141d2695d7d399ec67766b9f9d9b5f7b00050c1f3e78b3793be77ac6"),
}
GPU = threading.Lock()
_warmed = None


class _Unavailable(ValueError):
    """Safe, fixed diagnostic for a preflight failure."""


def _check(ok, message):
    if not ok:
        raise _Unavailable(message)


def _env():
    # Keep credentials, proxy settings and llama-server overrides out of children.
    keep = {"PATH", "HOME", "LANG", "TMPDIR", "CUDA_VISIBLE_DEVICES", "LD_LIBRARY_PATH", "CUDA_HOME"}
    return {**{k: v for k, v in os.environ.items() if k in keep},
            "HF_HUB_OFFLINE": "1", "HF_HUB_DISABLE_TELEMETRY": "1", "PYTHONNOUSERSITE": "1"}


def _signature(file):
    stat = file.stat()
    return stat.st_dev, stat.st_ino, stat.st_size, stat.st_mtime_ns, stat.st_ctime_ns


@functools.lru_cache(maxsize=8)
def _digest(file, signature):
    with file.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def _artifacts():
    root = Path(os.environ.get("GRACE_MODEL_DIR", ""))
    _check(root.is_absolute(), "Set GRACE_MODEL_DIR to the local weights directory.")
    signatures = []
    for name, (size, sha) in FILES.items():
        file = root / name
        label = "SAM 3.1" if name == SAM_PT else "Qwen 4 vision" if name == VISION else "Qwen 4"
        try:
            signature = _signature(file)
            valid = file.is_file() and signature[2] == size and _digest(file, signature) == sha
        except OSError:
            valid = False
        _check(valid, f"Missing or mismatched {label} weights.")
        signatures.append(signature)
    return root, tuple(signatures)


def _instances(model, directory, count):
    # Use the 3.1 model API directly. Its multiplex init_state does not take
    # the generic session wrapper's offload_state_to_cpu argument.
    state = model.init_state(resource_path=str(directory), offload_video_to_cpu=True,
                             async_loading_frames=False)
    semantic.require(state["num_frames"] == count)
    model.add_prompt(inference_state=state, frame_idx=0, text_str="pallet")
    items, ids, seen = [], {}, set()
    for index, out in model.propagate_in_video(inference_state=state, start_frame_idx=0,
                                                reverse=False, is_last_batch=True):
        semantic.require(index in range(count) and index not in seen)
        seen.add(index)
        for obj, score, coords in zip(out["out_obj_ids"], out["out_probs"], out["out_boxes_xywh"], strict=True):
            # Upstream may start at ID zero. Remap once for this session, never by row position.
            track = ids.setdefault(int(obj), len(ids) + 1)
            semantic.require(track <= 255)
            items.append({"track_id": track, "frame_id": int(index), "score": float(score),
                          "bbox_xywh": [float(x) for x in coords]})
    semantic.require(len(seen) == count)
    return {"object": "vid.segment.masks", "items": items}


def _sam_child():
    """Isolate SAM's CUDA context, autocast and transient masks to this one process."""
    import torch
    from sam3.model_builder import build_sam3_predictor

    checkpoint, directory, count, output = json.load(sys.stdin)
    semantic.require(torch.cuda.is_available() and "4090" in torch.cuda.get_device_name(0))
    predictor = build_sam3_predictor(checkpoint_path=checkpoint, version="sam3.1",
                                     use_fa3=False, compile=False, async_loading_frames=False)
    with torch.inference_mode():
        result = _instances(predictor.model, directory, count)
    with open(output, "x", encoding="utf-8") as stream:
        json.dump(result, stream, allow_nan=False)


def _sam(root, frames, *, probe=False):
    with TemporaryDirectory(prefix="grace-sam-") as temp:
        directory = Path(temp).resolve()
        output = directory / "boxes.json"
        # Pass the same pixels to both models. The upstream image-folder loader
        # sorts numeric stems, scales to [0,1] and preserves frame indices.
        for i, frame in enumerate(frames):
            (directory / f"{i}.jpg").symlink_to(frame.resolve())
        subprocess.run([sys.executable, "-c", "import local_models; local_models._sam_child()"],
                       cwd=Path(__file__).resolve().parent, env=_env(), timeout=600 if probe else 150, check=True,
                       input=json.dumps([str(root / SAM_PT), str(directory), len(frames), str(output)]).encode(),
                       stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        semantic.require(output.stat().st_size <= semantic.MAX_REPLY)
        return json.loads(output.read_bytes())


class _PrivateSocket(http.client.HTTPConnection):
    def __init__(self, path, timeout):
        super().__init__("localhost", timeout=timeout)
        self.path = path

    def connect(self):
        self.sock = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
        self.sock.settimeout(self.timeout)
        self.sock.connect(self.path)


def _request(path, route, task=None, *, timeout=5):
    conn = _PrivateSocket(path, timeout)
    try:
        body = json.dumps(task, allow_nan=False).encode() if task else None
        conn.request("POST" if task else "GET", route, body, {"Content-Type": "application/json"})
        reply = conn.getresponse()
        if task is None and reply.status == 503:
            return None
        semantic.require(reply.status == 200)
        raw = reply.read(semantic.MAX_REPLY + 1)
        semantic.require(len(raw) <= semantic.MAX_REPLY)
        return json.loads(raw)
    finally:
        conn.close()


def _qwen(root, server, task, *, probe=False):
    # Never attach to an already-running endpoint. The Unix socket and model
    # context live only for this request. No TCP listener or external URLs.
    with TemporaryDirectory(prefix="grace-vlm-") as temp:
        path = str(Path(temp).resolve() / "qwen.sock")
        args = [server, "--offline", "--host", path, "--no-ui", "--log-disable",
                "--model", str(root / FIRST), "--mmproj", str(root / VISION), "--alias", QWEN,
                "--device", "CUDA0", "--mmproj-device", "CUDA0", "--fit", "on",
                "--fit-target", "3072", "--parallel", "1", "--ctx-size", "24576",
                "--image-max-tokens", "196", "--reasoning-budget", "0"]
        proc = subprocess.Popen(args, stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL,
                                stderr=subprocess.DEVNULL, env=_env())
        try:
            deadline = time.monotonic() + (300 if probe else 90)
            while True:
                semantic.require(proc.poll() is None and time.monotonic() < deadline)
                try:
                    if _request(path, "/health") == {"status": "ok"}:
                        break
                except (FileNotFoundError, ConnectionRefusedError, TimeoutError):
                    pass
                time.sleep(.25)
            semantic.require(_request(path, "/props")["modalities"]["vision"] is True)
            payload = {**task, "model": QWEN, "chat_template_kwargs": {"enable_thinking": False}}
            response = _request(path, "/v1/chat/completions", payload, timeout=600 if probe else 230)
            choice = response["choices"][0]
            semantic.require(choice["finish_reason"] == "stop")
            return json.loads(choice["message"]["content"])
        finally:
            if proc.poll() is None:
                proc.terminate()
                try:
                    proc.wait(timeout=10)
                except subprocess.TimeoutExpired:
                    proc.kill()
                    proc.wait()


def _device(server):
    devices = subprocess.run([server, "--list-devices"], env=_env(), check=True, timeout=20,
                             capture_output=True, stdin=subprocess.DEVNULL).stdout.decode()
    _check(re.search(r"^\s*CUDA0:\s+NVIDIA (?:GeForce )?RTX 4090\s+\(", devices, re.M),
           "llama-server cannot see an RTX 4090 as CUDA0.")
    return "NVIDIA GeForce RTX 4090"


def _warmup(root, server):
    """Exercise both native vision paths on generated pixels, without customer data."""
    with TemporaryDirectory(prefix="grace-warm-") as folder:
        work = Path(folder)
        test = work / "probe.mp4"
        semantic.media(["ffmpeg", "-v", "error", "-f", "lavfi", "-i", "color=blue:s=192x128:r=4:d=4",
                        "-threads", "1", "-pix_fmt", "yuv420p", "-c:v", "libx264", str(test)])
        _, seconds, times, frames, _ = semantic.prepare(test, work, [])
        try:
            masks = _sam(root, frames, probe=True)
            semantic.require(not any(item["score"] >= .5 for item in masks["items"]))
        except Exception:
            raise _Unavailable("SAM 3.1 CUDA video warmup failed. Check the pinned environment.") from None
        try:
            result = _qwen(root, server, semantic.qwen_request(times, frames, seconds, []), probe=True)
            semantic.require(result == {"actions": []})
        except Exception:
            raise _Unavailable("Qwen 4 vision warmup failed or invented actions on a blank clip.") from None


def _runtime(*, startup=False):
    global _warmed
    server = shutil.which("llama-server")
    _check(server is not None, "Install the CUDA llama-server binary on PATH.")
    _check(shutil.which("ffmpeg") and shutil.which("ffprobe"), "Install FFmpeg and ffprobe.")
    device = _device(server)
    root = Path(os.environ.get("GRACE_MODEL_DIR", ""))
    # A changed model requires a fresh preflight before accepting another job.
    # Never start a cold warmup or hash 40 GB while a browser awaits a reply.
    _check(root.is_absolute(), "Set GRACE_MODEL_DIR to the local weights directory.")
    weights = _artifacts()[1] if startup else tuple(_signature(root / file) for file in FILES)
    signature = (root, server, _signature(Path(server)), os.environ.get("CUDA_VISIBLE_DEVICES"), weights)
    if signature != _warmed:
        _check(startup, "Models changed. Restart the worker to recheck them.")
        _warmup(root, server)
        _warmed = signature
    return root, server, device


def status():
    """Readiness for a single serial worker. Successfully warmed files are cached in-process."""
    data = {"ready": False, "device": None, "sam": SAM, "qwen": QWEN, "issues": []}
    with GPU:
        try:
            _, _, data["device"] = _runtime(startup=True)
            data["ready"] = True
        except _Unavailable as error:
            data["issues"].append(str(error))
        except Exception:
            data["issues"].append("Check CUDA, the local model files and FFmpeg.")
    return data


def _checked_cycle(response, duration, tracks, times):
    rows = semantic.checked_actions(response, duration)
    # A distant stationary stack or a track first seen during empty return
    # cannot support the proposed pickup, carry and release.
    gap = max(b - a for a, b in zip(times, times[1:]))
    visible = [box["timeSec"] for box in tracks]
    pickup = rows[0]["endSec"]
    drop = next(row["startSec"] for row in rows if row["label"] == "drop")
    semantic.require(all(row["confidence"] >= .5 for row in rows),
                     "A phase is uncertain. Review the cycle manually.")
    semantic.require(all(any(abs(t - edge) <= 2 * gap for t in visible) for edge in (pickup, drop))
                     and any(pickup <= t <= drop for t in visible),
                     "Missing pallet evidence near pickup, carry or release.")
    return rows


def suggest(times, frames, reduced, duration):
    """Takes reduced local JPEGs. The transport MP4 argument is unused for local inference."""
    semantic.require(4 <= duration <= 300 and 3 <= len(times) == len(frames) <= 120)
    semantic.require(all(semantic.numeric(t) and 0 <= t < duration for t in times)
                     and all(a < b for a, b in zip(times, times[1:])))
    with GPU:
        root, server, _ = _runtime()
        try:
            masks = _sam(root, frames)
        except Exception:
            raise ValueError("SAM 3.1 failed to track the supplied frames.") from None
        tracks = semantic.pallet_boxes(masks, times, reject_ambiguous=True)
        try:
            response = _qwen(root, server, semantic.qwen_request(times, frames, duration, tracks))
        except Exception:
            raise ValueError("Qwen 4 could not label the supplied frames.") from None
        return _checked_cycle(response, duration, tracks, times), tracks


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__, allow_abbrev=False)
    parser.add_argument("video", nargs="?", type=Path)
    parser.add_argument("--output", type=Path)
    parser.add_argument("--check", action="store_true")
    args = parser.parse_args(argv)
    if args.check:
        semantic.require(not args.video and not args.output, "Use --check alone.")
        state = status()
        print(json.dumps(state))
        return 0 if state["ready"] else 1
    semantic.require(args.video and args.output and args.output.suffix == ".json" and
                     args.output.parent.is_dir() and not args.output.exists() and not args.output.is_symlink(),
                     "Select one clip and a new --output labels.json.")
    with TemporaryDirectory(prefix="grace-pallet-") as folder:
        digest, duration, times, frames, reduced = semantic.prepare(args.video, Path(folder), [])
        state = status()
        if not state["ready"]:
            raise _Unavailable(" ".join(state["issues"]))
        actions, tracks = suggest(times, frames, reduced, duration)
        labels = {"schema": "brainsnn.pallet.labels.v1", "method": "sam-qwen", "sha256": digest,
                  "durationSec": duration, "actions": actions, "tracks": tracks}
        with os.fdopen(os.open(args.output, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600), "w") as stream:
            json.dump(labels, stream, allow_nan=False, separators=(",", ":"))
    print("Local proposal saved. Review timestamps and boxes against the original before approval.")
    return 0


if __name__ == "__main__":
    try:
        sys.exit(main())
    except ValueError as error:
        sys.exit(str(error))
    except Exception:
        sys.exit("Local inference failed. Check the input video, output path and --check status.")
