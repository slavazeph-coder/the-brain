"""The CI retry rule for browser smokes (retry_transient.py): slow or hung runs get one more try, wrong ones do not."""
import os
import subprocess
import sys
import textwrap
from pathlib import Path

HERE = Path(__file__).resolve().parent
WRAPPER = HERE / 'retry_transient.py'
sys.path.insert(0, str(HERE))
import retry_transient  # noqa: E402

PLAYWRIGHT_TIMEOUT = '''Traceback (most recent call last):
  File "/w/tests/world/site_processing_browser_smoke.py", line 79, in check
    page.wait_for_function("window.done")
playwright._impl._errors.TimeoutError: Page.wait_for_function: Timeout 30000ms exceeded.'''
NEVER_APPEARED = '''Traceback (most recent call last):
  File "/w/tests/world/forma_fixtures_browser_smoke.py", line 31, in verify_glb
AssertionError: Locator expected to contain text 'service-cabinet.glb'
Actual value: None
Error: element(s) not found
Call log:
  - Expect "to_contain_text" locator("#viewer-status") with timeout 30000ms'''
WRONG_VALUE = '''Traceback (most recent call last):
  File "/w/tests/world/robot_setup_browser_smoke.py", line 30, in open_world
AssertionError: Locator expected to contain text 'Your space is open: Studio 01'
Actual value: Sample loaded. Explore the world or bring your own capture.
Call log:
  - Expect "to_contain_text" locator("#status") with timeout 5000ms
    13 × locator resolved to <div id="status">Sample loaded.</div>'''
BODY_GONE = '''Traceback (most recent call last):
  File "/w/tests/world/unified_workspace_browser_smoke.py", line 448, in hosted_semantic_flow
playwright._impl._errors.Error: Response.json: Protocol error (Network.getResponseBody): No data found for resource with given identifier'''
REFUSED = 'playwright._impl._errors.Error: Page.goto: net::ERR_CONNECTION_REFUSED at http://127.0.0.1:8765/world/index.html'


def test_only_slow_or_lost_runs_count_as_transient():
    lines = lambda text: text.splitlines()
    assert retry_transient.transient_reason(lines(PLAYWRIGHT_TIMEOUT)) == 'a Playwright wait timed out'
    assert retry_transient.transient_reason(lines(NEVER_APPEARED)) == 'an element never appeared'
    assert retry_transient.transient_reason(lines(BODY_GONE)) == 'the browser connection was lost'
    assert retry_transient.transient_reason(lines(WRONG_VALUE)) is None, 'a wrong value is a real failure'
    assert retry_transient.transient_reason(lines(REFUSED)) is None, 'a server that is down stays down'
    assert retry_transient.transient_reason(['KeyError: missing']) is None
    assert retry_transient.transient_reason([], hung=True) == 'it hung'


def test_only_the_last_error_decides():
    # A timeout logged earlier and handled must not excuse the real failure at the end.
    earlier = 'note: retrying after Timeout 5000ms exceeded once\nAll good so far\n'
    assert retry_transient.transient_reason((earlier + WRONG_VALUE).splitlines()) is None
    assert retry_transient.headline(WRONG_VALUE.splitlines()).startswith("AssertionError: Locator expected")
    assert retry_transient.annotate('50%\nnext') == '50%25%0Anext'


def smoke(tmp_path, body):
    """A fake smoke that counts its runs in runs.txt."""
    script = tmp_path / 'fake_browser_smoke.py'
    script.write_text(textwrap.dedent('''\
        import sys, time, subprocess
        from pathlib import Path
        runs = Path(__file__).with_name('runs.txt')
        n = int(runs.read_text()) + 1 if runs.exists() else 1
        runs.write_text(str(n))
        ''') + textwrap.dedent(body))
    return script


def run(tmp_path, script, *args, hang_after=None):
    summary = tmp_path / 'summary.md'
    command = [sys.executable, str(WRAPPER)] + (['--hang-after', str(hang_after)] if hang_after else []) + [str(script), *args]
    done = subprocess.run(command, capture_output=True, text=True, timeout=120,
                          env={**os.environ, 'GITHUB_STEP_SUMMARY': str(summary)})
    runs = int((tmp_path / 'runs.txt').read_text())
    return done, runs, summary.read_text() if summary.exists() else ''


def test_a_pass_runs_once_and_keeps_its_arguments(tmp_path):
    script = smoke(tmp_path, 'print("args", sys.argv[1:]); print("PASS")\n')
    done, runs, notes = run(tmp_path, script, '--out', 'x y')
    assert (done.returncode, runs, notes) == (0, 1, '')
    assert "args ['--out', 'x y']" in done.stdout and 'PASS' in done.stdout


def test_a_timeout_gets_one_more_try_and_says_so(tmp_path):
    script = smoke(tmp_path, f'''
        if n == 1:
            print({PLAYWRIGHT_TIMEOUT!r}); sys.exit(1)
        print("PASS on run", n)
        ''')
    done, runs, notes = run(tmp_path, script)
    assert (done.returncode, runs) == (0, 2)
    assert '::warning title=Smoke retried: fake_browser_smoke.py::' in done.stdout
    assert 'Timeout 30000ms exceeded' in done.stdout.split('::warning')[1]
    assert 'retried because a Playwright wait timed out and passed on the second attempt' in notes


def test_a_wrong_value_fails_at_once(tmp_path):
    script = smoke(tmp_path, f'print({WRONG_VALUE!r}); sys.exit(1)\n')
    done, runs, notes = run(tmp_path, script)
    assert (done.returncode, runs, notes) == (1, 1, '')
    assert '::warning' not in done.stdout


def test_a_second_timeout_fails_and_is_reported(tmp_path):
    script = smoke(tmp_path, f'print({NEVER_APPEARED!r}); sys.exit(3)\n')
    done, runs, notes = run(tmp_path, script)
    assert (done.returncode, runs) == (3, 2)
    assert 'failed again' in notes and 'failed again after a retry' in done.stdout


def test_a_hang_is_stopped_with_everything_it_started_then_retried(tmp_path):
    child = tmp_path / 'child.pid'
    script = smoke(tmp_path, f'''
        if n == 1:
            server = subprocess.Popen([sys.executable, '-c', 'import time; time.sleep(60)'])
            Path({str(child)!r}).write_text(str(server.pid))
            print("started a server, now hanging", flush=True)
            time.sleep(60)
        print("PASS")
        ''')
    done, runs, notes = run(tmp_path, script, hang_after=2)
    assert (done.returncode, runs) == (0, 2)
    assert 'still running after 2 s' in done.stdout and 'retried because it hung' in notes
    pid = int(child.read_text())
    alive = Path(f'/proc/{pid}').exists() and 'Z' not in Path(f'/proc/{pid}/stat').read_text().split()[2]
    assert not alive, 'the hung attempt left its server running'
