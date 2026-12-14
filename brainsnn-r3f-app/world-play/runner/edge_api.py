#!/usr/bin/env python3
"""Local-only BrainSNN integration API. No HTTP path can arm or issue live goals."""
import argparse
import hmac
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import os
import re
import sqlite3
import signal
import sys
import socket
import threading
import time
from concurrent.futures import ThreadPoolExecutor

from control import Replay, execute
from edge_jobs import Inbox, JOB_ID, MAX_BYTES, Problem, inspect_mission
from mission import Refusal


def offline(store, job, mission, closing):
    try:
        if not store.start_replay(job):
            return
        stop = store.stop_path(job)
        port = Replay(mission)
        deadline = time.monotonic()+45

        def cancelled():
            if time.monotonic() > deadline:
                raise Refusal("Replay exhausted its wall-clock budget")
            return closing.is_set() or os.path.lexists(stop)

        def report(event, **fields):
            store.append(job, event, virtual_s=round(port.t,4), **fields)

        execute(mission, port.r, port, report, cancelled)
        store.finish(job, 'completed')
    except Refusal as exc:
        store.finish(job,'failed',str(exc)[:240])
    except Exception:
        store.finish(job,'failed','Replay unavailable. Check local storage and restart the service.')


class Service(ThreadingHTTPServer):
    daemon_threads = False
    request_queue_size = 8

    def __init__(self, token, root=None, port=8765):
        if not re.fullmatch('[a-zA-Z0-9_-]{32,128}', token or ''):
            raise ValueError("BRAINSNN_TOKEN must contain 32 to 128 characters from A-Z, a-z, 0-9, _ or -")
        self.secret = ('Bearer '+token).encode()
        self.store = Inbox(root)
        self.guard = self.store.lock("service.lock")
        self.closing = threading.Event()
        self.slots = threading.BoundedSemaphore(8)
        self.validation = threading.BoundedSemaphore(2)
        self.worker = ThreadPoolExecutor(max_workers=1)
        try:
            self.store.recover_replays()
            super().__init__(('127.0.0.1', port), Handler)
        except Exception:
            self.guard.close()
            raise

    def process_request(self, request, client_address):
        if not self.slots.acquire(False):
            self.shutdown_request(request)
            return
        request.settimeout(4)
        super().process_request(request,client_address)

    def process_request_thread(self, request, client_address):
        def expire():
            try:
                request.shutdown(socket.SHUT_RDWR)
            except OSError:
                pass
        deadline = threading.Timer(12, expire)
        deadline.daemon = True
        deadline.start()
        try:
            super().process_request_thread(request,client_address)
        finally:
            deadline.cancel()
            self.slots.release()

    def server_close(self):
        self.closing.set()
        super().server_close()
        self.worker.shutdown(wait=True)
        self.guard.close()


class Handler(BaseHTTPRequestHandler):
    server_version = 'BrainSNN-Edge/1'
    sys_version = ''

    def log_message(self, *args):
        pass

    def reply(self, status, data):
        raw = json.dumps(data,allow_nan=False,separators=(',',':')).encode()
        self.close_connection=True
        self.send_response(status)
        self.send_header('Connection','close')
        self.send_header('Content-Type','application/json')
        self.send_header('Content-Length',str(len(raw)))
        self.send_header('Cache-Control','no-store')
        self.send_header('X-Content-Type-Options','nosniff')
        if status == 401:
            self.send_header('WWW-Authenticate','Bearer')
        self.end_headers()
        if self.command != 'HEAD':
            self.wfile.write(raw)

    def send_error(self, code, message=None, explain=None):
        self.reply(code, {'error':'Unsupported or invalid request'})

    def header(self, key):
        fields = self.headers.get_all(key, [])
        if len(fields) > 1:
            raise Problem(400,'Duplicate '+key)
        return fields[0] if fields else ''

    def handle_api(self):
        s = self.server
        if self.header('Host') != f'127.0.0.1:{s.server_port}' or 'Origin' in self.headers:
            raise Problem(403, 'Loopback host and native clients only')
        if not hmac.compare_digest(self.header('Authorization').encode('latin-1'), s.secret):
            raise Problem(401,'Bearer token required')
        if 'Transfer-Encoding' in self.headers or 'Content-Encoding' in self.headers:
            raise Problem(400,'Send the original bytes with Content-Length')
        length = self.header('Content-Length') or '0'
        if not re.fullmatch('[0-9]{1,10}',length):
            raise Problem(400,'Invalid Content-Length')
        length = int(length)
        if length > MAX_BYTES:
            raise Problem(413,'Mission exceeds 2 MiB')
        submit = self.command=='POST' and self.path in ('/v1/missions/validate','/v1/replays','/v1/stages')
        if length and not submit:
            raise Problem(400,'Expected an empty body')
        if self.path=='/v1/health' and self.command=='GET':
            return 200,dict(ok=True,version='1.0.0',liveDispatch=False)
        if submit:
            if length == 0:
                raise Problem(400,'Mission and Content-Length required')
            if self.header('Content-Type').partition(';')[0].strip().lower() != 'application/json':
                raise Problem(415,'Use application/json')
            buf = self.rfile.read(length)
            if len(buf)!=length:
                raise Problem(400,'Incomplete upload')
            if not s.validation.acquire(False):
                raise Problem(503,'Validation busy')
            try:
                m, details = inspect_mission(buf)
            finally:
                s.validation.release()
            if self.path=='/v1/missions/validate':
                return 200,details
            kind = 'stage' if self.path=='/v1/stages' else 'replay'
            job, created = s.store.submit(buf,m,self.header('Idempotency-Key'),kind)
            if kind=='replay' and created:
                s.worker.submit(offline,s.store,job['id'],m,s.closing)
            return (202 if created else 200),job
        route=re.fullmatch(rf'/v1/jobs/({JOB_ID})(/cancel|/events)?(?:[?]after=([0-9]{{1,12}}))?',self.path)
        if route:
            job,method,cursor=route.groups()
            if cursor is not None and method!='/events':
                raise Problem(400,'Cursor only applies to events')
            if self.command=='GET' and method is None:
                return 200,s.store.job(job)
            if self.command=='GET' and method=='/events':
                view = self.header('BrainSNN-Event-View') or 'live'
                if view not in ('live', 'history'):
                    raise Problem(400, 'Unknown event view')
                return 200,s.store.events(job,int(cursor or '0'),history=view=='history')
            if self.command=='POST' and method=='/cancel':
                return 200,s.store.cancel(job)
        raise Problem(404,'No such route')

    def do_GET(self):
        try:
            code,result = self.handle_api()
        except Problem as exc:
            code,result = exc.code,dict(error=str(exc))
        except TimeoutError:
            code,result = 408,dict(error='Request timeout')
        except (sqlite3.Error,OSError):
            code,result = 503,dict(error='Local service unavailable. Verify the job before retry.')
        except Exception:
            code,result = 500,dict(error='Internal error. Verify the job before retry.')
        try:
            self.reply(code,result)
        except (OSError,TimeoutError):
            pass

    do_POST = do_GET


if __name__=='__main__':
    signal.signal(signal.SIGTERM, signal.default_int_handler)
    args=argparse.ArgumentParser(description=__doc__)
    args.add_argument('--port',default=8765,type=int)
    port=args.parse_args().port
    try:
        with Service(os.environ.get('BRAINSNN_TOKEN'),port=port) as api:
            print(f'BrainSNN Edge on http://127.0.0.1:{api.server_port}',flush=True)
            try:
                api.serve_forever(poll_interval=.2)
            except KeyboardInterrupt:
                pass
    except (ValueError,Problem,OSError,sqlite3.Error) as exc:
        sys.exit(str(exc))
