import argparse
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import time
import unittest
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[2]
SCRIPTS = ROOT / 'scripts/world-refill'
sys.path.insert(0, str(SCRIPTS))
import peer_reply as peer
sys.path.remove(str(SCRIPTS))

T = 1800000000000


def values(when=T):
    req = dict(schema='brainsnn-refill-request/v1', id='req-7', site='lab-A', referenceId='ref-5',
               targetBay='bay-2', source='dock', sense='touch', requestedAtMs=when, expiresAtMs=when+60000,
               captureAtMs=when-100, captureDigest='3'*64, requestIndex=0)
    row = dict(id='measurement-9', source='dock', sense='touch', bay='bay-2', atMs=when+1,
               instrument='dock-pin', calibration='bench-2', value={'seated': False, 'raw': 0})
    local = argparse.Namespace(site='lab-A', reference_id='ref-5', source='dock', bay='bay-2',
                               instrument=None, calibration=None, observation_id=None)
    return req, row, local


def jsonl(*records):
    return b'\n'.join(json.dumps(record).encode() for record in records)


class PeerTest(unittest.TestCase):
    def test_record_selection_preserves_original_sample(self):
        req, row, local = values()
        old = {**row, 'id': 'old', 'atMs': T-1}
        other = {**row, 'id': 'elsewhere', 'bay': 'bay-1'}
        self.assertEqual(peer.make_reply(req, local, jsonl(old, row, other), T+5), {
            'schema': 'brainsnn-refill-reply/v1', 'requestId': req['id'], 'observation': row})
        local.observation_id = row['id']
        self.assertEqual(peer.make_reply(req, local, jsonl(row, {**row, 'id':'other'}), T+5)['observation'], row)

    def test_request_and_clock_validation(self):
        req, _, local = values()
        for change in ({'site':'lab-B'}, {'referenceId':'ref-2'}, {'source':'courier'}, {'targetBay':'bay-0'},
                       {'sense':'sight'}, {'captureAtMs':T+2}, {'captureAtMs':T-120001}, {'expiresAtMs':T+60001},
                       {'requestIndex':4}, {'id':'../bad'}, {'unrelated':True}, {'captureDigest':'not-a-digest'}):
            with self.subTest(change=change), self.assertRaises(ValueError):
                peer.validate_request({**req, **change}, local, T+4)
        for bad_now in (T-1,T+60001):
            with self.assertRaises(ValueError):
                peer.validate_request(req, local, bad_now)

    def test_untrusted_or_ambiguous_readings(self):
        req, row, local = values()
        for change in ({'atMs':T-1}, {'atMs':T+8}, {'source':'scrubber'}, {'bay':'bay-1'}, {'origin':'simulated'},
                       {'referenceId':'foreign'}, {'site':'wrong'}, {'value':{'seated':0}}, {'instrument':None}, {'calibration':''}):
            with self.subTest(change=change), self.assertRaises(ValueError):
                peer.make_reply(req, local, jsonl({**row, **change}), T+5)
        for extra in (row, {**row, 'id':'other'}):
            with self.assertRaises(ValueError):
                peer.make_reply(req, local, jsonl(row, extra), T+5)
        for t in (T+5002,T+60001):
            with self.assertRaises(ValueError):
                peer.make_reply(req, local, jsonl(row), t)
        local.instrument = 'wrong'
        with self.assertRaises(ValueError):
            peer.make_reply(req, local, jsonl(row), T+10)

    def test_live_pipe_expiration(self):
        read, write = os.pipe()
        try:
            with os.fdopen(read, 'rb') as stream:
                started = time.monotonic()
                with self.assertRaisesRegex(ValueError, 'expired'):
                    peer.read_session(stream, peer.now_ms()+60)
                self.assertLess(time.monotonic()-started, 2)
        finally:
            os.close(write)

    def test_publication_is_idempotent_and_preserves_conflict(self):
        req, row, local = values()
        reply = peer.make_reply(req, local, jsonl(row), T+20)
        with tempfile.TemporaryDirectory() as folder, patch.object(peer, 'now_ms', return_value=T+20):
            output = Path(folder)/'dock/replies/req-7.json'
            peer.publish(output, reply, req)
            peer.publish(output, reply, req)
            changed = {**reply,'observation':{**row,'value':{'seated':True}}}
            with self.assertRaisesRegex(ValueError, 'already exists'):
                peer.publish(output, changed, req)
            self.assertEqual(json.loads(output.read_text()), reply)

    def test_subprocess_role_mailbox_and_stdin(self):
        req, row, local = values(peer.now_ms()-100)
        with tempfile.TemporaryDirectory() as folder:
            folder = Path(folder)
            source = folder/'dock/requests/req-7.json'
            output = folder/'dock/replies/req-7.json'
            source.parent.mkdir(parents=True)
            source.write_text(json.dumps(req))
            cmd = [sys.executable, str(SCRIPTS/'peer_reply.py'), '--mailbox', str(folder), '--request', str(source),
                   '--source', 'dock', '--site', local.site, '--reference-id', local.reference_id, '--bay', 'bay-2', '--output']
            result = subprocess.run(cmd+[str(output)], input=jsonl(row), capture_output=True)
            self.assertEqual(result.returncode, 0, result.stderr)
            self.assertEqual(json.loads(output.read_text())['observation'], row)
            bad = folder/'courier/replies/req-7.json'
            result = subprocess.run(cmd+[str(bad)], input=jsonl(row), capture_output=True)
            self.assertNotEqual(result.returncode, 0)
            self.assertFalse(bad.exists())


if __name__ == '__main__':
    unittest.main()
