"""Python SDK tests using only synthetic replies and a disposable loopback server."""
import hashlib
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import secrets
import threading
import time
import unittest
from unittest.mock import patch

from brainsnn import BrainSNNError, Client

DATA = '{ "label": "café" }\r\n'.encode()
DIGEST = hashlib.sha256(DATA).hexdigest()
ID = '1' * 32
VALID = dict(sha256=DIGEST, motionAuthorized=False, stageable=False)
JOB = dict(id=ID, sha256=DIGEST, kind='replay', status='completed')


class ClientChecks(unittest.TestCase):
    def setUp(self):
        self.client = Client(token=secrets.token_hex(32))

    def test_require_exact_bytes_for_all_submissions(self):
        for operation, fields, response in (
            (self.client.validate, {}, VALID),
            (self.client.replay, {'key': 'one'}, JOB),
            (self.client.stage, {'key': 'two'}, dict(JOB, kind='stage', status='staged'))
        ):
            with self.subTest(method=operation.__name__), patch.object(self.client, '_send', return_value=response):
                self.assertEqual(operation(DATA, **fields)['sha256'], DIGEST)
                with self.assertRaisesRegex(BrainSNNError, 'digest mismatch'):
                    operation(DATA.strip(), **fields)

    def test_require_explicit_motion_disabled(self):
        for value in (True, 0, None, 'false'):
            with self.subTest(value=value), patch.object(self.client, '_send', return_value=dict(VALID, motionAuthorized=value)):
                with self.assertRaises(BrainSNNError):
                    self.client.validate(DATA)
        with patch.object(self.client, '_send', return_value={'sha256': DIGEST, 'stageable': True}):
            with self.assertRaises(BrainSNNError):
                self.client.validate(DATA)
        with patch.object(self.client, '_send', return_value={'ok': True, 'liveDispatch': True}):
            with self.assertRaises(BrainSNNError):
                self.client.health()

    def test_invalid_input_does_not_send(self):
        with patch.object(self.client, '_send') as send:
            with self.assertRaises(TypeError):
                self.client.validate(None)
            with self.assertRaises(ValueError):
                self.client.replay(DATA, key=None)
            with self.assertRaises(ValueError):
                self.client.wait(ID, timeout=float('inf'))
            send.assert_not_called()

    def test_check_job_identity_kind_and_status(self):
        with patch.object(self.client, '_send', return_value=JOB):
            with self.assertRaises(BrainSNNError):
                self.client.stage(DATA, key='test')
            with self.assertRaises(BrainSNNError):
                self.client.status('2' * 32)
            with self.assertRaises(BrainSNNError):
                self.client.cancel('3' * 32)
        with patch.object(self.client, '_send', return_value=dict(JOB, status='unknown')):
            with self.assertRaises(BrainSNNError):
                self.client.wait(ID)

    def test_reject_stuck_cursor(self):
        page = dict(events=[dict(seq=15, event='pose')], next=0, truncated=True)
        with patch.object(self.client, '_send', return_value=page):
            with self.assertRaises(BrainSNNError):
                self.client.events(ID)
            page['next'] = 15
            self.assertEqual(self.client.events(ID), page)
            page['truncated'] = False
            with self.assertRaises(BrainSNNError):
                self.client.events(ID)

    def test_wait_retries_only_busy_status_reads(self):
        busy = BrainSNNError(503, 'Inbox busy')
        with patch.object(self.client, '_send', side_effect=[busy, JOB]) as send:
            self.assertEqual(self.client.wait(ID, interval=.025), JOB)
            self.assertEqual([call.args[0] for call in send.call_args_list], ['GET', 'GET'])
        with patch.object(self.client, '_send', side_effect=busy) as send:
            with self.assertRaises(BrainSNNError):
                self.client.replay(DATA, key='one')
            self.assertEqual(send.call_count, 1)

    def test_wait_stops_before_another_poll(self):
        with patch.object(self.client, '_send', return_value=dict(JOB, status='running')) as send:
            with self.assertRaises(TimeoutError):
                self.client.wait(ID, timeout=.05, interval=5)
            self.assertEqual(send.call_count, 1)

    def test_wait_deadline_includes_slow_streamed_response(self):
        requests = []
        finished = threading.Event()

        class SlowService(BaseHTTPRequestHandler):
            def log_message(self, *args):
                pass

            def do_GET(self):
                requests.append((self.command, self.path))
                data = json.dumps(JOB).encode()
                try:
                    self.send_response(200)
                    self.send_header('Content-Length', str(len(data)))
                    self.end_headers()
                    for byte in data:
                        if finished.wait(.01):
                            break
                        self.wfile.write(bytes([byte]))
                except OSError:
                    pass  # Expected when the client closes early.

        with ThreadingHTTPServer(('127.0.0.1', 0), SlowService) as service:
            client = Client(port=service.server_port, token=secrets.token_hex(32))
            thread = threading.Thread(target=service.serve_forever, kwargs={'poll_interval': .01})
            thread.start()
            try:
                start = time.monotonic()
                with self.assertRaises(TimeoutError):
                    client.wait(ID, timeout=.15)
                self.assertLess(time.monotonic() - start, 1)
                self.assertEqual(requests, [('GET', '/v1/jobs/' + ID)])
            finally:
                finished.set()
                service.shutdown()
                thread.join()


if __name__ == '__main__':
    unittest.main()
