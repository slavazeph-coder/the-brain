#!/usr/bin/env python3
"""Return one measured observation to a refill-bay peer request. Linux bench tool."""
import argparse
import fcntl
import json
import os
from pathlib import Path
import re
import select
import sys
import tempfile
import time

from refill_capture import (MAX_INPUT_BYTES, MAX_LINE_BYTES, MAX_RECORDS, SOURCES, label, prepare,
                            read_json, require, timestamp)

REQUEST_BYTES = 4096
REPLY_BYTES = 64 * 1024
FRESH_MS = {'sight': 15000, 'hearing': 15000, 'touch': 5000, 'smell': 120000, 'taste': 60000}


def now_ms():
    return time.time_ns() // 1_000_000


def check_time(request, now):
    require(request['requestedAtMs'] <= now <= request['expiresAtMs'], 'request has expired or starts in the future')


def validate_request(request, args, now):
    require(isinstance(request, dict) and request.get('schema') == 'brainsnn-refill-request/v1', 'invalid peer request')
    require(label(request.get('id')) and re.fullmatch(r'[A-Za-z0-9][A-Za-z0-9._-]{0,127}', request['id']), 'invalid request ID')
    require(isinstance(request.get('captureDigest'), str) and re.fullmatch(r'[a-f0-9]{64}', request['captureDigest']), 'invalid capture digest')
    require(set(request) == {'schema', 'id', 'site', 'referenceId', 'targetBay', 'source', 'sense', 'requestedAtMs',
                             'expiresAtMs', 'captureAtMs', 'captureDigest', 'requestIndex'}, 'unexpected request fields')
    require(timestamp(request.get('requestIndex')) and request['requestIndex'] <= 3, 'invalid request index')
    for key, local in [('site', args.site), ('referenceId', args.reference_id), ('source', args.source), ('targetBay', args.bay)]:
        require(label(local) and request.get(key) == local, f'{key} differs from local responder settings')
    require(isinstance(request.get('sense'), str) and args.source in SOURCES.get(request['sense'], ()), 'unsupported sense for role')
    require(all(timestamp(request.get(key)) for key in ('captureAtMs', 'requestedAtMs', 'expiresAtMs')), 'invalid request time')
    require(0 <= request['requestedAtMs'] - request['captureAtMs'] <= 120000 and
            request['expiresAtMs'] - request['requestedAtMs'] == 60000,
            'invalid request window')
    check_time(request, now)


def bounded_file(path, limit):
    with path.open('rb') as handle:
        data = handle.read(limit + 1)
    require(len(data) <= limit, 'file exceeds size limit')
    return data


def read_session(stream, expiration):
    """Read a finite acquisition session, including from a slow pipe that never supplies EOF."""
    chunks = bytearray()
    while True:
        remaining = expiration - now_ms()
        require(remaining >= 0, 'request expired waiting for sensor session')
        readable, _, _ = select.select([stream], [], [], remaining / 1000)
        require(bool(readable), 'request expired waiting for sensor session')
        chunk = os.read(stream.fileno(), min(65536, MAX_INPUT_BYTES+1-len(chunks)))
        if not chunk:
            return bytes(chunks)
        chunks.extend(chunk)
        require(len(chunks) <= MAX_INPUT_BYTES, 'instrument session exceeds size limit')


def make_reply(request, args, raw, now):
    validate_request(request, args, now)
    require(len(raw) <= MAX_INPUT_BYTES, 'instrument session exceeds size limit')
    selected = None
    ids = set()
    for line_num, line in enumerate(raw.splitlines(), 1):
        if not line.strip():
            continue
        require(len(line) <= MAX_LINE_BYTES and len(ids) < MAX_RECORDS, 'instrument session exceeds record limit')
        try:
            record = read_json(line)
            row, _ = prepare(record, {}, now)
            for key, expected in [('site', args.site), ('referenceId', args.reference_id)]:
                if key in record:
                    require(record[key] == expected, f'instrument {key} differs from local configuration')
                    row[key] = record[key]
            require(row['id'] not in ids, 'duplicate observation ID')
            ids.add(row['id'])
        except (ValueError, UnicodeError) as err:
            raise ValueError(f'event line {line_num}: {err}') from err
        if (row['source'], row['sense'], row['bay']) != (args.source, request['sense'], args.bay):
            continue
        if ((args.instrument and args.instrument != row['instrument']) or
                (args.calibration and args.calibration != row['calibration'])):
            continue
        if args.observation_id and args.observation_id != row['id']:
            continue
        if row['atMs'] <= request['captureAtMs'] or row['atMs'] < request['requestedAtMs']:
            continue
        if now - row['atMs'] > FRESH_MS[row['sense']]:
            continue
        require(selected is None, 'multiple matching observations; choose one with --observation-id')
        selected = row
    require(selected is not None, 'no matching fresh post-request instrument observation')
    return {'schema': 'brainsnn-refill-reply/v1', 'requestId': request['id'], 'observation': selected}


def publish(output, reply, request):
    data = json.dumps(reply, allow_nan=False, sort_keys=True, separators=(',', ':')).encode() + b'\n'
    require(len(data) <= REPLY_BYTES, 'reply exceeds size limit')
    # Use one lock for publishers to this role mailbox. Readers open only complete JSON files.
    output.parent.mkdir(parents=True, exist_ok=True)
    with (output.parent/'.peer-publish.lock').open('a+b') as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        now = now_ms()
        check_time(request, now)
        row = reply['observation']
        require(0 <= now-row['atMs'] <= FRESH_MS[row['sense']], 'observation expired before publication')
        if output.exists():
            require(read_json(bounded_file(output, REPLY_BYTES)) == reply, 'a different reply already exists')
            return
        with tempfile.NamedTemporaryFile(dir=output.parent, prefix='.peer-', delete=False) as temp:
            temporary = Path(temp.name)
            try:
                os.fchmod(temp.fileno(), 0o640)
                temp.write(data)
                temp.flush()
                os.fsync(temp.fileno())
            except BaseException:
                temporary.unlink(missing_ok=True)
                raise
        try:
            os.replace(temporary, output)
        finally:
            temporary.unlink(missing_ok=True)


def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument('--request', required=True, type=Path, help='exported peer request JSON')
    p.add_argument('--output', required=True, type=Path, help='reply path; a different existing reply is preserved')
    p.add_argument('--mailbox', type=Path, help='enforce <root>/<source>/{requests,replies}/<request-id>.json')
    p.add_argument('--events', type=Path, default=Path('-'), help='instrument JSONL session, or - for stdin until EOF')
    p.add_argument('--site', required=True)
    p.add_argument('--reference-id', required=True)
    p.add_argument('--source', required=True, choices=['courier', 'dock', 'scrubber'])
    p.add_argument('--bay', required=True, help='independently configured responder location')
    p.add_argument('--instrument', help='require this physical device ID')
    p.add_argument('--calibration', help='require this instrument calibration ID')
    p.add_argument('--observation-id', help='choose a single acquired observation from a longer session')
    args = p.parse_args()
    try:
        request = read_json(bounded_file(args.request, REQUEST_BYTES))
        validate_request(request, args, now_ms())
        require(args.request.resolve() != args.output.resolve(), 'request and reply paths must differ')
        if args.mailbox:
            name = request['id'] + '.json'
            role = args.mailbox.resolve() / args.source
            require(args.request.resolve() == role/'requests'/name and args.output.resolve() == role/'replies'/name,
                    'path does not match the configured role mailbox and request ID')
        if args.events == Path('-'):
            raw = read_session(sys.stdin.buffer, request['expiresAtMs'])
        else:
            with os.fdopen(os.open(args.events, os.O_RDONLY | os.O_NONBLOCK), 'rb') as source:
                raw = read_session(source, request['expiresAtMs'])
        reply = make_reply(request, args, raw, now_ms())
        publish(args.output, reply, request)
        print(str(args.output))
    except (OSError, ValueError, RecursionError) as err:
        p.exit(2, f'peer reply: {err}\n')


if __name__ == '__main__':
    main()
