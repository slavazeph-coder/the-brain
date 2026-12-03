"""Operator-run, noncommercial 4DAnything research pipeline.

Use a trusted, separately installed pinned upstream checkout and licensed local
weights. No HTTP endpoint, package installation, checkpoint download or public billing.
The process group, log and output budgets below are not a hostile-code sandbox.
"""
import argparse
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile

from convert_preview import PIN, MIB, digest, convert, require

MAX_VIDEO = 512 * MIB
MAX_LOG_BYTES = 4 * MIB
MAX_ARTIFACT_BYTES = 8 * 1024 * MIB
MAX_ARTIFACT_FILES = 2048
MAX_ARTIFACT_FILE_BYTES = 512 * MIB
MAX_CHECKPOINT_BYTES = 8 * 1024 * MIB
CHECKPOINTS = ("ss.pt", "slat.pt", "decoder.pt")
CODE_SUFFIXES = {".py", ".pyw", ".pth", ".so", ".pyd"}


# Shared process controls are standard-library-only and do not load a model.
sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "ops/gpu"))
from operator_process import CommandFailure, command as bounded_command, artifact_budget as bounded_artifacts


def artifact_budget(root):
    return bounded_artifacts(root, max_file_bytes=MAX_ARTIFACT_FILE_BYTES,
                             max_total_bytes=MAX_ARTIFACT_BYTES, max_files=MAX_ARTIFACT_FILES)


def command(args, cwd, timeout, env=None, *, log_path, artifact_root=None):
    return bounded_command(args, cwd, timeout, env, log_path=log_path, artifact_root=artifact_root,
                           max_log_bytes=MAX_LOG_BYTES, max_file_bytes=MAX_ARTIFACT_FILE_BYTES,
                           max_total_bytes=MAX_ARTIFACT_BYTES, max_files=MAX_ARTIFACT_FILES)


def verify_checkout(upstream):
    """Check tracked code and nested submodules, plus untracked importable code."""
    upstream = Path(upstream)
    def git(directory, *args):
        result = subprocess.run(["git", "-c", "core.fsmonitor=false", "-C", str(directory), *args],
                                check=True, capture_output=True, timeout=30)
        require(len(result.stdout) <= 4 * MIB, "Upstream checkout inventory is too large.")
        return result.stdout.decode("utf-8")
    require(git(upstream, "rev-parse", "HEAD").strip() == PIN,
            "Pin the reviewed upstream revision before running.")
    rows = git(upstream, "submodule", "status", "--recursive").splitlines()
    require(rows and all(line.startswith(" ") for line in rows),
            "Upstream submodules must be initialized at their pinned revisions.")
    modules = []
    for line in rows:
        fields = line.strip().split()
        require(len(fields) >= 2 and len(fields[0]) == 40, "Invalid submodule inventory.")
        relative = Path(fields[1])
        require(not relative.is_absolute() and ".." not in relative.parts, "Invalid submodule location.")
        modules.append({"path": relative.as_posix(), "revision": fields[0]})
    for folder in (upstream, *(upstream / row["path"] for row in modules)):
        require(not folder.is_symlink(), "Use a real upstream checkout directory.")
        require(not git(folder, "status", "--porcelain=v1", "--untracked-files=no",
                        "--ignore-submodules=none").strip(), "Tracked upstream files and submodules must be clean.")
        # Includes ignored code, since an ignored shadow module can still be imported.
        untracked = git(folder, "ls-files", "--others", "-z").split("\0")
        for name in filter(None, untracked):
            relative = Path(name)
            in_weights = relative.parts[0] == "checkpoints"
            importable = relative.suffix.lower() in CODE_SUFFIXES or (
                relative.suffix.lower() == ".pyc" and "__pycache__" not in relative.parts)
            require(in_weights or not importable,
                    "Untracked importable upstream code is unsupported: " + name)
    return {"revision": PIN, "submodules": modules}


def checkpoint_inventory(upstream):
    rows = []
    for name in CHECKPOINTS:
        relative = "checkpoints/4danything/" + name
        path = upstream / relative
        rows.append({"path": relative, "sha256": digest(path, MAX_CHECKPOINT_BYTES),
                     "bytes": path.stat().st_size})
    return rows


def child_environment():
    # Preserve the operator's existing runtime/cache locations without forwarding API tokens.
    names = ("PATH", "HOME", "LANG", "LC_ALL", "TZ", "LD_LIBRARY_PATH", "CUDA_HOME",
             "CUDA_VISIBLE_DEVICES", "NVIDIA_VISIBLE_DEVICES", "NVIDIA_DRIVER_CAPABILITIES",
             "HF_HOME", "HF_HUB_CACHE", "TRANSFORMERS_CACHE", "XDG_CACHE_HOME", "TORCH_HOME")
    env = {name: os.environ[name] for name in names if name in os.environ}
    env.update(HF_HUB_OFFLINE="1", TRANSFORMERS_OFFLINE="1", HF_DATASETS_OFFLINE="1",
               HF_HUB_DISABLE_TELEMETRY="1", PYTHONDONTWRITEBYTECODE="1")
    return env


def frame_command(source, folder, fps, frames):
    # Fixed local inputs/outputs; decode only the bounded sampled clip.
    require(type(frames) is int and 2 <= frames <= 32 and type(fps) is int and 1 <= fps <= 30,
            "Choose 2–32 frames at 1–30 sampled FPS.")
    return ["ffmpeg", "-nostdin", "-v", "error", "-i", str(source), "-map", "0:v:0", "-an",
            "-vf", f"fps={fps},scale=854:854:force_original_aspect_ratio=decrease:force_divisible_by=2",
            "-frames:v", str(frames), "-start_number", "0", str(folder / "%04d.png")]


CUDA_PREFLIGHT = """
import json, pathlib, sys, torch, anything4d
expected = (pathlib.Path(sys.argv[1]) / 'anything4d').resolve()
if [pathlib.Path(p).resolve() for p in anything4d.__path__] != [expected]:
    raise RuntimeError('The Python environment must import the pinned editable anything4d checkout.')
if not torch.cuda.is_available():
    raise RuntimeError('Real CUDA is required; no CPU fallback.')
p = torch.cuda.get_device_properties(0)
free, total = torch.cuda.mem_get_info(0)
# Visibility alone is not a compute check. This operation really executes on CUDA.
x = torch.arange(16, dtype=torch.int64, device='cuda:0')
result = int((x*x).sum().item())
torch.cuda.synchronize(0)
if result != 1240:
    raise RuntimeError('The CUDA preflight did not match the CPU reference.')
print(json.dumps({'device':p.name, 'memoryBytes':p.total_memory,
                  'freeMemoryBytesBeforeProbe':free, 'cuda':torch.version.cuda,
                  'torch':str(torch.__version__), 'python':sys.version.split()[0],
                  'cudaPreflightExecuted':True, 'probeResult':result}))
"""


def run(source, upstream, python, out, *, fps=8, frames=16, prompt=None, research_consent=False):
    require(research_consent is True,
            "Explicit noncommercial research and upstream weight/input rights confirmation required.")
    source = Path(source).absolute()
    upstream = Path(upstream).absolute()
    out = Path(out).absolute()
    python = Path(python)
    require(source.suffix.lower() in (".mp4", ".mov", ".avi", ".mkv", ".webm"), "Use a supported local video.")
    require(not out.exists() and not out.is_symlink(), "Use a new job directory.")
    require(prompt is None or (isinstance(prompt, str) and 0 < len(prompt.strip()) <= 128
                              and not any(ord(c) < 32 for c in prompt)), "Use a short optional object prompt.")
    require(python.is_absolute() and python.is_file() and os.access(python, os.X_OK),
            "Choose an absolute Python executable in the trusted upstream environment.")
    frame_command(source, out, fps, frames)
    checkout = verify_checkout(upstream)
    weights = checkpoint_inventory(upstream)
    source_sha = digest(source, MAX_VIDEO)
    env = child_environment()
    out.parent.mkdir(parents=True, exist_ok=True)
    out.mkdir(mode=0o700)  # Exclusive ownership; failures retain bounded diagnostics here.
    logs = out / "logs"
    logs.mkdir(mode=0o700)
    commands = []
    phase = "staging"
    try:
        with tempfile.TemporaryDirectory(dir=out, prefix=".working-") as scratch:
            stage = Path(scratch)
            local = stage / ("source" + source.suffix.lower())
            shutil.copyfile(source, local)
            require(digest(local, MAX_VIDEO) == source_sha and digest(source, MAX_VIDEO) == source_sha,
                    "Source changed during staging.")
            def execute(name, args, cwd, timeout):
                nonlocal phase
                phase = name
                try:
                    record = command(args, cwd, timeout, env, log_path=logs / (name + ".log"), artifact_root=stage)
                except BaseException as error:
                    if hasattr(error, "report"):
                        commands.append({"stage": name, **error.report})
                    raise
                commands.append({"stage": name, **record})
                return record
            execute("01-cuda-preflight", [python, "-I", "-c", CUDA_PREFLIGHT, upstream], upstream, 60)
            probe = (logs / "01-cuda-preflight.log").read_text().strip().splitlines()[-1]
            hardware = json.loads(probe)
            require(isinstance(hardware, dict) and hardware.get("cudaPreflightExecuted") is True
                    and hardware.get("probeResult") == 1240, "Invalid actual CUDA preflight result.")
            require(type(hardware.get("memoryBytes")) is int and hardware["memoryBytes"] >= 23 * 1024**3,
                    "Upstream documents a 24 GB class GPU minimum; no CPU fallback.")
            folder = stage / "sampled"
            folder.mkdir()
            execute("02-extract", frame_command(local, folder, fps, frames), stage, 120)
            samples = sorted(folder.glob("*.png"))
            require(2 <= len(samples) <= frames
                    and [f.name for f in samples] == [f"{i:04d}.png" for i in range(len(samples))],
                    "Expected a consecutive bounded sequence of sampled video frames.")
            sample_receipts = [{"name": f.name, "sha256": digest(f, 8 * MIB)} for f in samples]
            clip = stage / "clip"
            args = [python, "-I", "inference/precompute.py", "--input", folder, "--out", clip,
                    "--num-frames", str(len(samples)), "--long-side", "854", "--pointmap-model", "vggt_omega"]
            if prompt:
                args.extend(["--prompt", prompt])
            execute("03-precompute", args, upstream, 1800)
            execute("04-infer", [python, "-I", "inference/infer.py", "--out", clip], upstream, 3600)
            phase = "verify-output"
            require(verify_checkout(upstream) == checkout, "Upstream source changed during execution.")
            require(checkpoint_inventory(upstream) == weights, "Selected checkpoints changed during execution.")
            require(digest(local, MAX_VIDEO) == source_sha, "Staged source video changed during execution.")
            require(all(digest(folder / s["name"], 8 * MIB) == s["sha256"] for s in sample_receipts),
                    "Sampled source frames changed.")
            object_preview = convert(clip, stage / "object-preview", fps=fps, space="object")
            camera_preview = convert(clip, stage / "camera-preview", fps=fps, space="camera")
            local.unlink()
            budget = artifact_budget(stage)
            receipt = {"schema": "brainsnn.4danything.research-run.v1", "status": "completed",
                       "upstreamRevision": PIN, "sourceCheckout": checkout,
                       "sourceVideoSha256": source_sha, "sampledFps": fps, "sampledFrames": sample_receipts,
                       "timingBasis": "ffmpeg resampled clip; not original sensor timestamps",
                       "hardware": hardware, "selectedCheckpoints": weights,
                       "checkpointScope": "Three selected 4DAnything checkpoints; auxiliary weights are not inventoried.",
                       "sourceModelIdentityVerified": False, "networkIsolationVerified": False,
                       "dedicatedTenantIsolationVerified": False, "inferenceProcessCompleted": True,
                       "metricVerified": False, "commercialUseAuthorized": False,
                       "nativeMetadataPaths": "Original upstream metadata retains temporary execution paths; use this receipt's relative artifact paths.",
                       "artifacts": {"sampled": "sampled/", "native": "clip/", "objectPreview": "object-preview/", "cameraPreview": "camera-preview/"},
                       "artifactBudget": budget, "commands": commands,
                       "objectPreviewMetadataSha256": object_preview["metadataSha256"],
                       "cameraPreviewMetadataSha256": camera_preview["metadataSha256"]}
            # The final receipt is written last. Intermediate artifacts alone never mean success.
            phase = "publish"
            for name in ("sampled", "clip", "object-preview", "camera-preview"):
                os.rename(stage / name, out / name)
            with (out / "run.json").open("x") as handle:
                json.dump(receipt, handle, indent=2, allow_nan=False)
                handle.write("\n")
        return receipt
    except BaseException as error:
        failure = {"schema": "brainsnn.4danything.research-run.v1", "status": "failed",
                   "stage": phase, "failureType": type(error).__name__, "message": str(error)[:1000],
                   "upstreamRevision": PIN, "sourceVideoSha256": source_sha, "selectedCheckpoints": weights,
                   "commands": commands, "inferenceProcessCompleted": any(row["stage"] == "04-infer" and row["completed"] for row in commands),
                   "previewVerified": False, "metricVerified": False}
        with (out / "failure.json").open("x") as handle:
            json.dump(failure, handle, indent=2, allow_nan=False)
            handle.write("\n")
        raise


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--source", type=Path, required=True)
    parser.add_argument("--upstream", type=Path, required=True)
    parser.add_argument("--python", type=Path, required=True, help="Absolute Python executable in the trusted upstream environment")
    parser.add_argument("--out", type=Path, required=True)
    parser.add_argument("--fps", type=int, default=8)
    parser.add_argument("--frames", type=int, default=16)
    parser.add_argument("--prompt")
    parser.add_argument("--confirm-noncommercial-research-rights", action="store_true")
    args = parser.parse_args()
    print(json.dumps(run(args.source, args.upstream, args.python, args.out,
                         fps=args.fps, frames=args.frames, prompt=args.prompt,
                         research_consent=args.confirm_noncommercial_research_rights), indent=2))
