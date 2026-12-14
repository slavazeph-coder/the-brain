"""Dependency-free local BrainSNN API client. Suitable for robot-side Python tasks."""
from contextlib import contextmanager
import hashlib
from http.client import HTTPConnection
import json
import math
import os
import re
import socket
import threading
import time

_TERMINAL = ('completed', 'cancelled', 'failed', 'staged')
_STATUSES = _TERMINAL + ('queued', 'running', 'cancelling')
_TIMEOUT = 'Wait deadline reached. The job may still be running.'


class BrainSNNError(Exception):
    """The status is the HTTP error code, or None for an invalid service response."""

    def __init__(self, status, message):
        self.status = status
        super().__init__(message)


@contextmanager
def _bounded_read(sock, deadline):
    """A socket timeout alone restarts on every fragment of a slow response."""
    if deadline is None:
        yield
        return

    def interrupt():
        try:
            sock.shutdown(socket.SHUT_RDWR)
        except OSError:
            pass

    left = deadline - time.monotonic()
    if left <= 0:
        raise TimeoutError(_TIMEOUT)
    timer = threading.Timer(left, interrupt)
    timer.daemon = True
    timer.start()
    try:
        yield
    finally:
        timer.cancel()
        if time.monotonic() >= deadline:
            raise TimeoutError(_TIMEOUT) from None


def _checked_job(job, *, identifier=None, kind=None):
    if (not isinstance(job.get('id'), str) or not re.fullmatch(r'[a-f0-9]{32}', job['id'])
            or (identifier is not None and job['id'] != identifier)
            or job.get('kind') not in ('replay', 'stage')
            or (kind is not None and job['kind'] != kind)
            or job.get('status') not in _STATUSES):
        raise BrainSNNError(None, 'Unexpected job identity, kind or status')
    return job


class Client:
    """Talk to the loopback service only. Requests never follow redirects or proxies."""
    def __init__(self, *, port=8765, token=None, timeout=12):
        self._token = os.environ.get('BRAINSNN_TOKEN') if token is None else token
        if not isinstance(self._token, str) or not re.fullmatch('[a-zA-Z0-9_-]{32,128}', self._token):
            raise ValueError('Set BRAINSNN_TOKEN or pass token=...')
        if type(port) is not int or not 1 <= port <= 65535:
            raise ValueError('Invalid loopback port')
        if not math.isfinite(timeout) or timeout <= 0:
            raise ValueError('Invalid timeout')
        self.port = port
        self.timeout = timeout

    @staticmethod
    def _job(identifier):
        if not isinstance(identifier, str) or not re.fullmatch(r'[a-f0-9]{32}', identifier):
            raise ValueError('Expected a job id')
        return '/v1/jobs/' + identifier

    def _send(self, method, path, body=None, key=None, *, deadline=None, history=False):
        headers = {'Authorization': 'Bearer ' + self._token}
        if history:
            headers['BrainSNN-Event-View'] = 'history'
        if body is not None:
            headers['Content-Type'] = 'application/json'
        if key is not None:
            headers['Idempotency-Key'] = key
        timeout = self.timeout
        if deadline is not None:
            timeout = min(timeout, deadline - time.monotonic())
            if timeout <= 0:
                raise TimeoutError(_TIMEOUT)
        conn = HTTPConnection('127.0.0.1', self.port, timeout=timeout)
        try:
            conn.connect()
            with _bounded_read(conn.sock, deadline):
                conn.request(method, path, body, headers)
                with conn.getresponse() as result:
                    status = result.status
                    raw = result.read(1_000_001)
        finally:
            conn.close()
        if len(raw) > 1_000_000:
            raise BrainSNNError(None, 'Response too large')
        try:
            payload = json.loads(raw)
        except (ValueError, UnicodeError, RecursionError):
            payload = None
        if status not in (200, 202):
            msg = payload.get('error') if isinstance(payload, dict) else None
            text = msg.replace(self._token, '[redacted]')[:300] if isinstance(msg, str) else 'Request failed'
            raise BrainSNNError(status, text)
        if not isinstance(payload, dict) or self._token.encode() in raw:
            raise BrainSNNError(None, 'Invalid response from the local service')
        return payload

    def _submit(self, data, kind=None, key=None):
        if type(data) is not bytes:
            raise TypeError('Pass original mission bytes via Path.read_bytes()')
        if not 0 < len(data) <= 2097152:
            raise ValueError('Mission must contain 1–2097152 bytes')
        if kind and (not isinstance(key, str) or not re.fullmatch('[a-zA-Z0-9._-]{1,80}', key)):
            raise ValueError('Invalid Idempotency-Key')
        path = '/v1/' + kind + 's' if kind else '/v1/missions/validate'
        reply = self._send('POST', path, data, key)
        if reply.get('sha256') != hashlib.sha256(data).hexdigest():
            raise BrainSNNError(None, 'Mission digest mismatch. Verify local service state.')
        if kind:
            return _checked_job(reply, kind=kind)
        if reply.get('motionAuthorized') is not False or type(reply.get('stageable')) is not bool:
            raise BrainSNNError(None, 'Unexpected motion authorization or staging eligibility')
        return reply

    def health(self):
        data = self._send('GET', '/v1/health')
        if data.get('ok') is not True or data.get('liveDispatch') is not False:
            raise BrainSNNError(None, 'Unexpected service health or dispatch capability')
        return data

    def validate(self, data):
        return self._submit(data)

    def replay(self, data, *, key):
        return self._submit(data, 'replay', key)

    def stage(self, data, *, key):
        return self._submit(data, 'stage', key)

    def status(self, job_id):
        return _checked_job(self._send('GET', self._job(job_id)), identifier=job_id)

    def events(self, job_id, after=0, *, history=False):
        """Read a page of the live window, or the longer bounded job history."""
        if type(history) is not bool:
            raise ValueError('Use a boolean for history')
        if type(after) is not int or not 0 <= after < 10**12:
            raise ValueError('Invalid event cursor')
        page = self._send('GET', self._job(job_id) + '/events?after=' + str(after), history=history)
        events = page.get('events')
        if not isinstance(events, list) or len(events) > 100 or type(page.get('truncated')) is not bool:
            raise BrainSNNError(None, 'Invalid event page')
        cursor = after
        for event in events:
            seq = event.get('seq') if isinstance(event, dict) else None
            if (type(seq) is not int or seq <= cursor or not isinstance(event.get('event'), str)
                    or (seq != cursor + 1 and not (cursor == after and page['truncated']))):
                raise BrainSNNError(None, 'Invalid event sequence')
            cursor = seq
        if type(page.get('next')) is not int or page['next'] != cursor:
            raise BrainSNNError(None, 'Invalid event cursor')
        return page

    def cancel(self, job_id):
        return _checked_job(self._send('POST', self._job(job_id) + '/cancel'), identifier=job_id)

    def wait(self, job_id, *, timeout=60, interval=.1):
        """Wait until terminal or local review is required. Timeout never cancels the job."""
        if not all(math.isfinite(f) and 0 < f <= threading.TIMEOUT_MAX for f in (timeout, interval)):
            raise ValueError('Use positive finite polling bounds')
        path = self._job(job_id)
        end = time.monotonic() + timeout
        while True:
            if time.monotonic() >= end:
                raise TimeoutError(_TIMEOUT)
            try:
                job = _checked_job(self._send('GET', path, deadline=end), identifier=job_id)
                if time.monotonic() >= end:
                    raise TimeoutError(_TIMEOUT)
                if job['status'] in _TERMINAL:
                    return job
            except BrainSNNError as exc:
                if exc.status != 503:
                    raise
            remaining = end - time.monotonic()
            if remaining <= 0:
                raise TimeoutError(_TIMEOUT)
            time.sleep(min(remaining, max(.025, interval)))
