"""CPU-only process and evidence contracts; these never execute a reconstruction model."""
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import subprocess
import sys
import signal
import time

import pytest

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "scripts/world-4danything"))
spec = importlib.util.spec_from_file_location("research_runner_contract", ROOT / "scripts/world-4danything/run_research_clip.py")
runner = importlib.util.module_from_spec(spec)
spec.loader.exec_module(runner)


def _running(pid):
    """True while the process exists and is not a zombie. A process can be reaped between
    any two reads of /proc, so a vanished entry at any point counts as stopped."""
    try:
        state = Path(f"/proc/{pid}/stat").read_text().rsplit(") ", 1)[1]
    except (FileNotFoundError, ProcessLookupError):
        return False
    return not state.startswith("Z ")


def git(folder, *args):
    return subprocess.check_output(["git", "-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid",
                                    "-C", str(folder), *args], stderr=subprocess.DEVNULL, text=True).strip()


@pytest.fixture
def checkout(tmp_path, monkeypatch):
    module = tmp_path / "module"
    module.mkdir()
    git(module, "init", "-q")
    (module / "module.py").write_text("VALUE = 1\n")
    git(module, "add", ".")
    git(module, "commit", "-qm", "Authored fixture")
    upstream = tmp_path / "upstream"
    upstream.mkdir()
    git(upstream, "init", "-q")
    (upstream / "main.py").write_text("VALUE = 1\n")
    (upstream / ".gitignore").write_text("ignored.py\ncheckpoints/\n")
    git(upstream, "add", ".")
    git(upstream, "commit", "-qm", "Authored source")
    git(upstream, "-c", "protocol.file.allow=always", "submodule", "add", "-q", str(module), "third_party/module")
    git(upstream, "commit", "-qam", "Pinned fixture submodule")
    monkeypatch.setattr(runner, "PIN", git(upstream, "rev-parse", "HEAD"))
    return upstream


def test_checkout_tracks_submodules_and_rejects_ignored_shadow_code(checkout):
    receipt = runner.verify_checkout(checkout)
    assert len(receipt["submodules"]) == 1
    (checkout / "ignored.py").write_text("raise RuntimeError('shadow')\n")
    with pytest.raises(ValueError, match="Untracked importable"):
        runner.verify_checkout(checkout)
    (checkout / "ignored.py").unlink()
    (checkout / "third_party/module/module.py").write_text("VALUE = 2\n")
    with pytest.raises(ValueError, match="must be clean"):
        runner.verify_checkout(checkout)


def test_checkout_rejects_changed_pin_and_missing_submodule(checkout, monkeypatch):
    monkeypatch.setattr(runner, "PIN", "0" * 40)
    with pytest.raises(ValueError, match="Pin the reviewed"):
        runner.verify_checkout(checkout)
    monkeypatch.setattr(runner, "PIN", git(checkout, "rev-parse", "HEAD"))
    git(checkout, "submodule", "deinit", "-f", "--all")
    with pytest.raises(ValueError, match="initialized"):
        runner.verify_checkout(checkout)


def test_command_captures_bounded_log_and_exit(tmp_path):
    log = tmp_path / "ok.log"
    result = runner.command([sys.executable, "-c", "print('authored output')"], tmp_path, 5, log_path=log)
    assert result["completed"] and result["exitCode"] == 0
    assert result["logSha256"] == hashlib.sha256(log.read_bytes()).hexdigest()
    with pytest.raises(runner.CommandFailure, match="unsuccessfully") as failure:
        runner.command([sys.executable, "-c", "raise SystemExit(7)"], tmp_path, 5, log_path=tmp_path / "fail.log")
    assert failure.value.report["exitCode"] == 7
    assert not failure.value.report["completed"]


@pytest.mark.parametrize("error", [FileNotFoundError, ProcessLookupError])
def test_stopped_process_accepts_reaping_during_proc_read(monkeypatch, error):
    def reaped(_):
        raise error("authored reaping race")
    monkeypatch.setattr(Path, "read_text", reaped)
    assert not _running(123)


def test_stopped_process_rejects_running_worker(monkeypatch):
    monkeypatch.setattr(Path, "read_text", lambda _: "123 (worker) S 1 2 3")
    assert _running(123)


def test_command_kills_descendants_at_deadline(tmp_path):
    code = ("import subprocess,sys,time; "
            "child=subprocess.Popen([sys.executable,'-c','import time; time.sleep(30)']); "
            "print(child.pid,flush=True); time.sleep(30)")
    log = tmp_path / "timeout.log"
    with pytest.raises(runner.CommandFailure, match="deadline") as failure:
        runner.command([sys.executable, "-c", code], tmp_path, 0.3, log_path=log)
    assert failure.value.report["elapsedSeconds"] < 3
    pid = int(log.read_text().strip())
    # A killed orphan may briefly remain a zombie pending init reaping; it cannot run.
    assert not _running(pid)


def test_command_stops_orphan_workers_after_parent_exit(tmp_path):
    code = ("import subprocess,sys; "
            "child=subprocess.Popen([sys.executable,'-c','import time; time.sleep(30)']); "
            "print(child.pid,flush=True)")
    log = tmp_path / "orphan.log"
    report = runner.command([sys.executable, "-c", code], tmp_path, 5, log_path=log)
    assert report["completed"] and report["elapsedSeconds"] < 3
    pid = int(log.read_text().strip())
    assert not _running(pid)


def test_command_stops_silent_orphan_before_return(tmp_path):
    pidfile = tmp_path / "worker.pid"
    child = ("import os, pathlib, sys, time; "
             "os.close(1); os.close(2); pathlib.Path(sys.argv[1]).write_text(str(os.getpid())); "
             "time.sleep(30)")
    code = ("import pathlib, subprocess, sys, time; "
            "p=subprocess.Popen([sys.executable,'-c',sys.argv[1],sys.argv[2]]); "
            "path=pathlib.Path(sys.argv[2]); "
            "deadline=time.monotonic()+2; "
            "exec('while not path.exists() and time.monotonic()<deadline:\\n time.sleep(.005)'); "
            "assert path.exists(); print(p.pid,flush=True)")
    log = tmp_path / "silent-orphan.log"
    report = runner.command([sys.executable, "-c", code, child, str(pidfile)], tmp_path, 5, log_path=log)
    assert report["completed"] and report["elapsedSeconds"] < 3
    assert not _running(int(pidfile.read_text()))


def test_artifacts_keep_being_monitored_after_child_closes_both_output_streams(tmp_path, monkeypatch):
    artifacts = tmp_path / "artifacts"
    artifacts.mkdir()
    monkeypatch.setattr(runner, "MAX_ARTIFACT_BYTES", 6)
    code = ("import os,time; from pathlib import Path; os.close(1); os.close(2); "
            "[(Path(str(i)).write_bytes(b'1234'),time.sleep(.1)) for i in range(20)]")
    with pytest.raises(runner.CommandFailure, match="output budget") as failure:
        runner.command([sys.executable, "-c", code], artifacts, 5,
                       log_path=tmp_path / "silent.log", artifact_root=artifacts)
    assert failure.value.report["elapsedSeconds"] < 1.5
    assert len(list(artifacts.iterdir())) < 10


def test_operator_sigterm_kills_owned_child_group(tmp_path):
    pid_file = tmp_path / "child.pid"
    child_code = "import os,time; from pathlib import Path; Path('child.pid').write_text(str(os.getpid())); time.sleep(30)"
    operator = ("import sys; from pathlib import Path; "
                "sys.path.insert(0,sys.argv[1]); from operator_process import command; "
                "command([sys.executable,'-c',sys.argv[3]],Path(sys.argv[2]),30,log_path=Path(sys.argv[2])/'operator.log')")
    process = subprocess.Popen([sys.executable, "-c", operator, str(ROOT / "ops/gpu"), str(tmp_path), child_code],
                               stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    child_pid = None
    try:
        deadline = time.monotonic() + 5
        while not pid_file.exists() and time.monotonic() < deadline:
            time.sleep(.02)
        assert pid_file.exists(), "The authored child did not start."
        child_pid = int(pid_file.read_text())
        process.send_signal(signal.SIGTERM)
        assert process.wait(timeout=5) == 128 + signal.SIGTERM
        assert not _running(child_pid)
    finally:
        if process.poll() is None:
            process.kill()
            process.wait(timeout=5)
        if child_pid is not None:
            try:
                os.killpg(child_pid, signal.SIGKILL)
            except ProcessLookupError:
                pass


def test_signal_handler_is_restored_after_command(tmp_path):
    before = signal.getsignal(signal.SIGTERM)
    runner.command([sys.executable, "-c", "pass"], tmp_path, 5, log_path=tmp_path / "restore.log")
    assert signal.getsignal(signal.SIGTERM) == before


def test_command_stops_unbounded_stdout(tmp_path, monkeypatch):
    monkeypatch.setattr(runner, "MAX_LOG_BYTES", 1024)
    log = tmp_path / "volume.log"
    with pytest.raises(runner.CommandFailure, match="log budget") as failure:
        runner.command([sys.executable, "-c", "print('x'*100000)"], tmp_path, 5, log_path=log)
    assert log.stat().st_size == 1024
    assert failure.value.report["logBytes"] == 1024


def test_artifact_budget_rejects_links_and_total(tmp_path, monkeypatch):
    (tmp_path / "one").write_bytes(b"1234")
    (tmp_path / "link").symlink_to(tmp_path / "one")
    with pytest.raises(ValueError, match="regular"):
        runner.artifact_budget(tmp_path)
    (tmp_path / "link").unlink()
    monkeypatch.setattr(runner, "MAX_ARTIFACT_BYTES", 3)
    with pytest.raises(ValueError, match="output budget"):
        runner.artifact_budget(tmp_path)


def test_child_file_size_limit_applies_before_disk_can_grow(tmp_path, monkeypatch):
    monkeypatch.setattr(runner, "MAX_ARTIFACT_FILE_BYTES", 1024)
    target = tmp_path / "large.bin"
    with pytest.raises(runner.CommandFailure, match="unsuccessfully"):
        runner.command([sys.executable, "-c", "from pathlib import Path; Path('large.bin').write_bytes(b'x'*8192)"],
                       tmp_path, 5, log_path=tmp_path / "disk.log")
    assert target.stat().st_size <= 1024


def test_empty_directory_count_is_bounded(tmp_path, monkeypatch):
    for name in ("a", "b", "c"):
        (tmp_path / name).mkdir()
    monkeypatch.setattr(runner, "MAX_ARTIFACT_FILES", 2)
    with pytest.raises(ValueError, match="output budget"):
        runner.artifact_budget(tmp_path)


def test_environment_does_not_forward_tokens_or_python_import_path(monkeypatch):
    monkeypatch.setenv("HF_TOKEN", "authored-test-value")
    monkeypatch.setenv("OPENAI_API_KEY", "authored-test-value")
    monkeypatch.setenv("PYTHONPATH", "/authored/shadow")
    monkeypatch.setenv("CUDA_VISIBLE_DEVICES", "1")
    env = runner.child_environment()
    assert not {"HF_TOKEN", "OPENAI_API_KEY", "PYTHONPATH"}.intersection(env)
    assert env["CUDA_VISIBLE_DEVICES"] == "1"
    assert env["HF_HUB_OFFLINE"] == env["TRANSFORMERS_OFFLINE"] == "1"


def test_checkpoint_receipt_and_no_pickle_loading(tmp_path):
    folder = tmp_path / "checkpoints/4danything"
    folder.mkdir(parents=True)
    for name in runner.CHECKPOINTS:
        (folder / name).write_bytes(("This is not a pickle: " + name).encode())
    rows = runner.checkpoint_inventory(tmp_path)
    assert len(rows) == 3 and all(len(row["sha256"]) == 64 for row in rows)
    (folder / "decoder.pt").unlink()
    (folder / "decoder.pt").symlink_to(folder / "ss.pt")
    with pytest.raises(ValueError):
        runner.checkpoint_inventory(tmp_path)


def configure_authored_run(tmp_path, monkeypatch, *, tamper=False, fail_stage=None):
    source = tmp_path / "capture.mp4"
    source.write_bytes(b"authored orchestration fixture; not a video")
    upstream = tmp_path / "upstream"
    upstream.mkdir()
    checkpoint = upstream / "checkpoints/4danything"
    checkpoint.mkdir(parents=True)
    for name in runner.CHECKPOINTS:
        (checkpoint / name).write_bytes(name.encode())
    monkeypatch.setattr(runner, "verify_checkout", lambda _: {"revision": runner.PIN, "submodules": []})
    calls = []
    def fake_command(args, cwd, timeout, env=None, *, log_path, artifact_root=None):
        calls.append([str(v) for v in args])
        name = log_path.stem
        text = json.dumps({"cudaPreflightExecuted": True, "probeResult": 1240, "memoryBytes": 24 * 1024**3}) if name == "01-cuda-preflight" else "Authored fake process output"
        log_path.write_text(text + "\n")
        report = {"completed": name != fail_stage, "exitCode": 0 if name != fail_stage else 7, "log": "logs/" + log_path.name}
        if name == fail_stage:
            raise runner.CommandFailure("Authored failed process", report)
        if name == "02-extract":
            folder = Path(args[-1]).parent
            for i in range(2):
                (folder / f"{i:04d}.png").write_bytes(f"authored image {i}".encode())
        if name == "03-precompute":
            (artifact_root / "clip").mkdir()
        if name == "04-infer" and tamper:
            (checkpoint / "ss.pt").write_bytes(b"changed")
        return report
    def fake_convert(clip, out, *, fps, space):
        out.mkdir()
        (out / "export_meta.json").write_text("{}")
        return {"metadataSha256": hashlib.sha256(b"{}").hexdigest()}
    monkeypatch.setattr(runner, "command", fake_command)
    monkeypatch.setattr(runner, "convert", fake_convert)
    return source, upstream, calls


def test_orchestration_publishes_only_final_receipt_and_records_limits(tmp_path, monkeypatch):
    source, upstream, calls = configure_authored_run(tmp_path, monkeypatch)
    output = tmp_path / "job"
    receipt = runner.run(source, upstream, Path(sys.executable), output, frames=2, research_consent=True)
    assert receipt["status"] == "completed"
    assert receipt["inferenceProcessCompleted"]
    assert not receipt["sourceModelIdentityVerified"]
    assert not receipt["networkIsolationVerified"]
    assert not receipt["dedicatedTenantIsolationVerified"]
    assert len(receipt["selectedCheckpoints"]) == 3
    assert len(receipt["sampledFrames"]) == 2
    assert calls[0][1] == "-I" and calls[2][1] == "-I"
    assert source.read_bytes() == b"authored orchestration fixture; not a video"
    assert not list(output.glob(".working-*"))
    assert not (output / "failure.json").exists()
    assert (output / "run.json").is_file()
    with pytest.raises(ValueError, match="new job directory"):
        runner.run(source, upstream, Path(sys.executable), output, frames=2, research_consent=True)


def test_changed_checkpoint_never_publishes_success(tmp_path, monkeypatch):
    source, upstream, _ = configure_authored_run(tmp_path, monkeypatch, tamper=True)
    output = tmp_path / "failed"
    with pytest.raises(ValueError, match="checkpoints changed"):
        runner.run(source, upstream, Path(sys.executable), output, research_consent=True)
    assert not (output / "run.json").exists()
    failure = json.loads((output / "failure.json").read_text())
    assert failure["status"] == "failed" and failure["stage"] == "verify-output"
    assert failure["inferenceProcessCompleted"] and not failure["previewVerified"]
    assert not (output / "clip").exists()
    assert len(list((output / "logs").iterdir())) == 4


def test_failed_process_retains_diagnostics_and_cleans_working_copy(tmp_path, monkeypatch):
    source, upstream, _ = configure_authored_run(tmp_path, monkeypatch, fail_stage="03-precompute")
    output = tmp_path / "failed"
    with pytest.raises(runner.CommandFailure, match="Authored failed"):
        runner.run(source, upstream, Path(sys.executable), output, research_consent=True)
    failure = json.loads((output / "failure.json").read_text())
    assert failure["stage"] == "03-precompute"
    assert not failure["inferenceProcessCompleted"]
    assert failure["commands"][-1]["exitCode"] == 7
    assert not list(output.glob(".working-*")) and not (output / "run.json").exists()
    assert source.is_file()


@pytest.mark.parametrize("fps,frames", [(True, 2), (8, True), (1.1, 16), (8, 33), (0, 16)])
def test_sampling_bounds_reject_wrong_numeric_types(tmp_path, fps, frames):
    with pytest.raises(ValueError, match="32 frames"):
        runner.frame_command(tmp_path / "source.mp4", tmp_path, fps, frames)
