"""Exercise the live local coordinator and worker process with instrument-shaped test inputs."""
import json
import stat
from pathlib import Path
from queue import Queue, Empty
import subprocess
import sys
from tempfile import TemporaryDirectory
from threading import Thread
import time
import unittest

ROOT = Path(__file__).resolve().parents[2]
TOOLS = ROOT / 'scripts/world-refill'


class RefillExchangeTest(unittest.TestCase):
    def test_dock_reply_resolves_a_requested_fill_observation(self):
        with TemporaryDirectory() as temp:
            folder = Path(temp)
            bay = 'bay-2'
            now = time.time_ns() // 1_000_000

            def event(sense, value, timestamp):
                return dict(id='test-' + sense, source='scrubber' if sense == 'sight' else 'dock',
                            sense=sense, bay=bay, atMs=timestamp, instrument='fixture-' + sense,
                            calibration='test-cal', value=value)

            run = dict(schema='brainsnn-refill-run/v1', origin='recorded', targetBay=bay, atMs=now,
                       site='test-site', referenceId='test-reference',
                       references=dict(vocMaxDelta=30, fillMin=200, fillMax=300, referenceTempC=20, tempToleranceC=1),
                       observations=[event('sight', {'tag':bay}, now), event('touch', {'seated':True}, now)])
            original = folder / 'original.json'
            original.write_text(json.dumps(run))
            result = folder / 'updated.json'
            cmd = ['node', str(TOOLS/'peer_exchange.mjs'), '--run', str(original), '--source', 'dock',
                   '--sense', 'taste', '--mailbox', str(folder/'mail'), '--output', str(result)]
            with subprocess.Popen(cmd, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True, umask=0o022) as process:
                try:
                    inbox = Queue()
                    Thread(target=lambda: inbox.put(process.stdout.readline()), daemon=True).start()
                    try:
                        line = inbox.get(timeout=8)
                    except Empty:
                        self.fail('Coordinator did not publish a request')
                    self.assertTrue(line, 'Coordinator exited before publishing a request')
                    notice = json.loads(line)
                    mailbox = folder / 'mail'
                    for directory in (mailbox, mailbox/'dock', mailbox/'dock'/'requests', mailbox/'dock'/'replies'):
                        self.assertEqual(stat.S_IMODE(directory.stat().st_mode) & 0o2070, 0o2070)
                        self.assertEqual(directory.stat().st_gid, mailbox.stat().st_gid)
                    acquired = time.time_ns() // 1_000_000
                    measured = event('taste', dict(conductivityUsCm=250, tempC=20), acquired)
                    worker = [sys.executable, str(TOOLS/'peer_reply.py'), '--request', notice['requestFile'],
                              '--output', notice['replyFile'], '--source', 'dock', '--site', run['site'],
                              '--reference-id', run['referenceId'], '--bay', bay]
                    subprocess.run(worker, input=json.dumps(measured)+'\n', capture_output=True, text=True,
                                   check=True, timeout=6)
                    remainder, error = process.communicate(timeout=6)
                    self.assertEqual(process.returncode, 0, error)
                    self.assertEqual(json.loads(remainder)['decision']['status'], 'ready')
                    updated = json.loads(result.read_text())
                    self.assertEqual(updated['observations'][-1], measured)
                    self.assertEqual(json.loads(original.read_text()), run)
                finally:
                    if process.poll() is None:
                        process.kill()
                        process.wait()


if __name__ == '__main__':
    unittest.main()
