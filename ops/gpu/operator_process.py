"""Bounded local operator subprocesses; not a hostile-code or multi-tenant sandbox."""
import hashlib
import os
from pathlib import Path
import resource
import selectors
import signal
import stat
import subprocess
import threading
import time


def require(condition, message):
    if not condition:
        raise ValueError(message)


class CommandFailure(RuntimeError):
    def __init__(self, reason, report):
        super().__init__(reason)
        self.report = report


def artifact_budget(root, *, max_file_bytes=512 * 1024**2, max_total_bytes=8 * 1024**3, max_files=2048):
    """Reject linked/special artifacts and monitor a finite local job tree."""
    total = count = directories = 0
    for directory, dirs, files in os.walk(root, followlinks=False):
        directories += len(dirs)
        require(directories + count <= max_files, "Job artifacts exceed the bounded output budget.")
        for name in dirs:
            require(not (Path(directory) / name).is_symlink(), "Linked output directories are not supported.")
        for name in files:
            entry = (Path(directory) / name).lstat()
            require(stat.S_ISREG(entry.st_mode), "Only regular output files are supported.")
            require(entry.st_size <= max_file_bytes, "A job artifact exceeds its file budget.")
            total += entry.st_size
            count += 1
            require(total <= max_total_bytes and count + directories <= max_files,
                    "Job artifacts exceed the bounded output budget.")
    return {"files": count, "directories": directories, "bytes": total}


def _live_group_members(group):
    """Linux procfs snapshot of live members of our original session/process group.

    A successful wait for the leader does not wait for its orphaned workers.
    Read each stat once, since the kernel may reap a task during enumeration.
    This is a bounded operator cleanup check, not a hostile-code sandbox.
    """
    require(Path("/proc/self/stat").is_file(), "Linux procfs is required for group cleanup.")
    members = []
    with os.scandir("/proc") as entries:
        for entry in entries:
            if not entry.name.isdecimal():
                continue
            try:
                fields = (Path(entry.path) / "stat").read_text().rsplit(") ", 1)[1].split()
            except (FileNotFoundError, ProcessLookupError, PermissionError):
                continue
            # stat fields after comm: state, ppid, pgrp, session.
            if int(fields[2]) == group and int(fields[3]) == group and fields[0] not in ("Z", "X"):
                members.append(int(entry.name))
    return members


def _stop_group(process):
    # A child may exit before its workers. Signal the owned group and verify
    # non-zombie descendants actually stopped before returning success.
    try:
        os.killpg(process.pid, signal.SIGKILL)
    except ProcessLookupError:
        pass
    process.wait(timeout=5)
    deadline = time.monotonic() + 2
    while True:
        members = _live_group_members(process.pid)
        if not members:
            return
        if time.monotonic() >= deadline:
            raise TimeoutError("Owned process-group cleanup could not be verified.")
        time.sleep(0.01)


def _child_limits(max_file_bytes):
    resource.setrlimit(resource.RLIMIT_FSIZE, (max_file_bytes, max_file_bytes))


def command(args, cwd, timeout, env=None, *, log_path, artifact_root=None, **limits):
    """Keep owned children cancellable on operator SIGTERM/SIGHUP, then restore handlers."""
    require(threading.current_thread() is threading.main_thread(),
            "Run operator commands on the main thread for signal-safe cancellation.")
    signals = (signal.SIGTERM, signal.SIGHUP)
    previous = {number: signal.getsignal(number) for number in signals}
    cancelling = False
    def cancel(number, _frame):
        nonlocal cancelling
        if cancelling:
            return
        cancelling = True
        raise SystemExit(128 + number)
    try:
        for number in signals:
            signal.signal(number, cancel)
        return _command(args, cwd, timeout, env, log_path=log_path, artifact_root=artifact_root, **limits)
    finally:
        for number, handler in previous.items():
            signal.signal(number, handler)


def _command(args, cwd, timeout, env=None, *, log_path, artifact_root=None,
            max_log_bytes=4 * 1024**2, max_file_bytes=512 * 1024**2,
            max_total_bytes=8 * 1024**3, max_files=2048):
    """Run one fixed command with a group deadline and a bounded combined log."""
    require(os.name == "posix", "The research runner requires a Linux/POSIX operator environment.")
    require(type(timeout) in (int, float) and 0 < timeout <= 3600, "Invalid command deadline.")
    started = time.monotonic()
    log_path = Path(log_path)
    report = {"log": "logs/" + log_path.name, "timeoutSeconds": timeout,
              "completed": False, "exitCode": None}
    process = None
    group_stopped = False
    failure = None
    log_bytes = 0
    created_log = False
    peak_observed_rss = None
    try:
        with log_path.open("xb") as log, selectors.DefaultSelector() as selector:
            created_log = True
            # Defer termination only across child creation, so the owned group is
            # registered before a pending signal can unwind this Python frame.
            spawn_mask = signal.pthread_sigmask(signal.SIG_BLOCK, {signal.SIGTERM, signal.SIGHUP, signal.SIGINT})
            try:
                process = subprocess.Popen([str(x) for x in args], cwd=cwd, env=env,
                                           stdin=subprocess.DEVNULL, stdout=subprocess.PIPE,
                                           stderr=subprocess.STDOUT, start_new_session=True,
                                           preexec_fn=lambda: (_child_limits(max_file_bytes), signal.pthread_sigmask(signal.SIG_SETMASK, spawn_mask)))
            finally:
                signal.pthread_sigmask(signal.SIG_SETMASK, spawn_mask)
            selector.register(process.stdout, selectors.EVENT_READ)
            next_budget = started
            # Pipe EOF does not imply process completion: a silent child can still
            # write artifacts. Keep checking its budget and deadline until it exits.
            while selector.get_map() or process.poll() is None:
                now = time.monotonic()
                try:
                    status = Path(f"/proc/{process.pid}/status").read_text()
                    rss = next((int(line.split()[1]) * 1024 for line in status.splitlines() if line.startswith("VmRSS:")), None)
                    if rss is not None:
                        peak_observed_rss = max(peak_observed_rss or 0, rss)
                except (OSError, ValueError):
                    pass
                if now - started >= timeout:
                    raise TimeoutError("Stage exceeded its wall-clock deadline.")
                if artifact_root is not None and now >= next_budget:
                    artifact_budget(artifact_root, max_file_bytes=max_file_bytes, max_total_bytes=max_total_bytes, max_files=max_files)
                    next_budget = now + 0.25
                # Detached work within this process group must not outlive its leader.
                if process.poll() is not None and not group_stopped:
                    _stop_group(process)
                    group_stopped = True
                for key, _ in selector.select(min(0.1, max(0, timeout - (now - started)))):
                    chunk = os.read(key.fileobj.fileno(), 65536)
                    if not chunk:
                        selector.unregister(key.fileobj)
                        continue
                    remaining = max_log_bytes - log_bytes
                    log.write(chunk[:remaining])
                    log_bytes += min(len(chunk), remaining)
                    if len(chunk) > remaining:
                        raise ValueError("Stage output exceeded its bounded log budget.")
            process.wait(timeout=max(0.01, timeout - (time.monotonic() - started)))
            require(process.returncode == 0, "Upstream stage exited unsuccessfully.")
            if artifact_root is not None:
                artifact_budget(artifact_root, max_file_bytes=max_file_bytes, max_total_bytes=max_total_bytes, max_files=max_files)
            report["completed"] = True
    except BaseException as error:
        failure = error
    finally:
        if process is not None:
            try:
                if not group_stopped:
                    _stop_group(process)
            except BaseException as cleanup_error:
                report["completed"] = False
                report["cleanupFailure"] = str(cleanup_error)
                if failure is None:
                    failure = cleanup_error
            finally:
                if process.stdout is not None:
                    process.stdout.close()
                report["exitCode"] = process.returncode
        report["elapsedSeconds"] = round(time.monotonic() - started, 6)
        report["peakObservedProcessRssBytes"] = peak_observed_rss
        if created_log and log_path.is_file():
            report["logBytes"] = log_path.stat().st_size
            with log_path.open("rb") as handle:
                report["logSha256"] = hashlib.sha256(handle.read(max_log_bytes)).hexdigest()
    if failure is not None:
        report["failureType"] = type(failure).__name__
        if isinstance(failure, (KeyboardInterrupt, SystemExit)):
            failure.report = report
            raise failure
        raise CommandFailure(str(failure), report) from failure
    return report


