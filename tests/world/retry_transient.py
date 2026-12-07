"""Run one browser smoke, and run it once more only when it failed because something was slow or hung, not wrong.

    python tests/world/retry_transient.py [--hang-after SECONDS] tests/world/some_browser_smoke.py [args ...]

CI (.github/workflows/world-builder-checks.yml) runs every browser smoke through this, because Railway deploys main
only when every World Builder run passes: one slow CI machine used to hold production back. A second attempt is
made only when the first one:

- hit a Playwright timeout ("Timeout 30000ms exceeded"), or an expect() whose element never appeared
  ("element(s) not found");
- lost the browser or its connection (a closed target, a DevTools protocol error, a reset or dropped connection);
- or ran past --hang-after seconds. Its whole process group is stopped first, so no server it started is left
  holding a port.

Anything else fails at once: above all an assertion that saw a wrong value, a Python error, or a refused connection
(a server that is down stays down). The decision reads only the last error the smoke printed, not earlier log lines.
Every retry is announced as a GitHub warning and in the job summary, with the first attempt's error, so a smoke
that keeps needing one stands out instead of hiding.
"""
import argparse
import os
import re
import signal
import subprocess
import sys
import threading
from collections import deque

# A line that starts a Python exception report: "AssertionError: ...", "playwright._impl._errors.TimeoutError: ...".
EXCEPTION = re.compile(r'^(?:[A-Za-z_][\w.]*\.)?[A-Z]\w*(?:Error|Exception|Exit)\b')
TRANSIENT = [
    (re.compile(r'Timeout \d+ms exceeded'), 'a Playwright wait timed out'),
    (re.compile(r'element\(s\) not found'), 'an element never appeared'),
    (re.compile(r'Target page, context or browser has been closed|Target closed|Browser has been closed|'
                r'browser has disconnected|Protocol error \('), 'the browser connection was lost'),
    (re.compile(r'net::ERR_(?:CONNECTION_RESET|CONNECTION_CLOSED|CONNECTION_ABORTED|EMPTY_RESPONSE|TIMED_OUT|'
                r'NETWORK_CHANGED|INCOMPLETE_CHUNKED_ENCODING)'), 'a connection dropped'),
]
TAIL_LINES = 400


def last_error(lines):
    """The last exception report the smoke printed (its first line to the end of the output), else the last 40 lines."""
    lines = [line.rstrip('\n') for line in lines]
    for index in range(len(lines) - 1, -1, -1):
        if EXCEPTION.match(lines[index]):
            return lines[index:]
    return lines[-40:]


def transient_reason(lines, hung=False):
    """Why a failed attempt may be tried again, or None when it must fail now."""
    if hung:
        return 'it hung'
    block = '\n'.join(last_error(lines))
    for pattern, reason in TRANSIENT:
        if pattern.search(block):
            return reason
    return None


def headline(lines):
    """One line that says what went wrong, for the warning."""
    for line in last_error(lines):
        if line.strip():
            return line.strip()[:300]
    return 'no error text'


def annotate(text):
    """GitHub workflow commands need %, CR and LF escaped."""
    return text.replace('%', '%25').replace('\r', '%0D').replace('\n', '%0A')


def stop_group(process):
    for sig in (signal.SIGTERM, signal.SIGKILL):
        try:
            os.killpg(process.pid, sig)
        except ProcessLookupError:
            return
        try:
            process.wait(timeout=10)
        except subprocess.TimeoutExpired:
            continue


def attempt(command, hang_after):
    """Run the smoke once, streaming its output. Returns (exit code, last output lines, hung)."""
    process = subprocess.Popen(command, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, start_new_session=True,
                               text=True, errors='replace', bufsize=1, env={**os.environ, 'PYTHONUNBUFFERED': '1'})
    tail = deque(maxlen=TAIL_LINES)

    def pump():
        for line in process.stdout:
            sys.stdout.write(line)
            sys.stdout.flush()
            tail.append(line)

    reader = threading.Thread(target=pump, daemon=True)
    reader.start()
    hung = False
    try:
        process.wait(timeout=hang_after)
    except subprocess.TimeoutExpired:
        hung = True
        print(f'\n[retry_transient] still running after {hang_after:g} s: stopping it', flush=True)
        stop_group(process)
    reader.join(timeout=10)
    try:  # whatever the smoke started and left behind (a server, a browser) goes with it
        os.killpg(process.pid, signal.SIGKILL)
    except (ProcessLookupError, PermissionError):
        pass
    return (124 if hung else process.returncode), list(tail), hung


def summary(text):
    path = os.environ.get('GITHUB_STEP_SUMMARY')
    if path:
        with open(path, 'a', encoding='utf-8') as out:
            out.write(text + '\n')


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__.split('\n\n')[0])
    parser.add_argument('--hang-after', type=float, default=None, help='stop and retry an attempt that runs this long')
    parser.add_argument('smoke', help='the smoke script')
    parser.add_argument('args', nargs=argparse.REMAINDER, help='its arguments')
    options = parser.parse_args(argv)
    command = [sys.executable, options.smoke, *options.args]
    name = os.path.basename(options.smoke)

    code, lines, hung = attempt(command, options.hang_after)
    if code == 0:
        return 0
    reason = transient_reason(lines, hung)
    if reason is None:
        return code
    first = headline(lines) if not hung else f'still running after {options.hang_after:g} s'
    print(f'::warning title=Smoke retried: {annotate(name)}::'
          + annotate(f'{name} failed because {reason}, so it runs once more. First attempt: {first}'), flush=True)
    code, lines, hung = attempt(command, options.hang_after)
    outcome = 'passed on the second attempt' if code == 0 else 'failed again'
    summary(f'- `{name}` was retried because {reason} and {outcome}. First attempt: {first}')
    if code:
        print(f'[retry_transient] {name} failed again after a retry; this is not a one-off.', flush=True)
    return code


if __name__ == '__main__':
    sys.exit(main())
