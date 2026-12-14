"""Bounded, local mission inbox shared by the emulator and the operator CLI."""
import fcntl
import hashlib
import json
import math
import os
import re
import secrets
import sqlite3
import stat
import time
from contextlib import contextmanager, closing
from pathlib import Path

from mission import Refusal, parse_mission

JOB_ID = r"[0-9a-f]{32}"
KEY = r"[a-zA-Z0-9._-]{1,80}"
MAX_BYTES = 2 * 1024**2
MAX_JOBS, MAX_STAGED, MAX_EVENTS, PAGE = 64, 8, 512, 100
# Use a single ordered log per job, with a short live window and a longer
# capture window. A 1,200 s offline run at ~2 Hz plus transitions fits here.
MAX_HISTORY = 4096
ACTIVE = "('queued','running','cancelling')"
DONE = "('completed','cancelled','failed')"
PUBLIC = "id,kind,status,sha256,model,goals,created_at,updated_at,last_seq,error"


class Problem(Exception):
    def __init__(self, code, message):
        super().__init__(message)
        self.code = code


def default_path():
    return Path(os.environ.get("BRAINSNN_STATE", Path.home()/".local/state/brainsnn-edge"))


def inspect_mission(data):
    if not 0 < len(data) <= MAX_BYTES:
        raise Problem(413, "Provide 1 to 2097152 bytes")
    try:
        data.decode('utf-8')
        m = parse_mission(data)
    except (Refusal, UnicodeError, ValueError, OverflowError, RecursionError) as exc:
        raise Problem(422, str(exc)[:240]) from exc
    lengths = []
    start = 0
    for position in m.indices:
        if position == start or math.dist(m.route[position], m.route[start]) < 1e-6:
            raise Problem(422, "Consecutive goals must be distinct")
        lengths.append(sum(math.dist(m.route[i], m.route[i+1]) for i in range(start, position)))
        start = position
    if any(distance/m.speed >= 180 for distance in lengths):
        raise Problem(422, "Use shorter legs to stay within the runner's 180 s goal limit")
    if sum(lengths)/m.speed > 1200:
        raise Problem(422, "Split the replay into missions of at most 1200 s")
    return m, dict(sha256=m.digest, model=m.model, goals=len(m.indices),
                   distance_m=round(sum(lengths), 5), source='survey' if m.observed else 'game',
                   stageable=m.observed and not m.floor, motionAuthorized=False)


class Inbox:
    def __init__(self, root=None, timeout=1.0):
        self.timeout = timeout
        self.root = Path(root or default_path()).absolute()
        self.root.mkdir(parents=True, exist_ok=True, mode=0o700)
        st = self.root.lstat()
        if not stat.S_ISDIR(st.st_mode) or st.st_uid != os.geteuid() or st.st_mode & 0o077:
            raise ValueError("Use an operator-owned private state directory (0700)")
        self.file = self.root / "edge.sqlite3"
        with closing(sqlite3.connect(self.file)) as c:
            c.executescript("""
              PRAGMA journal_mode=WAL;
              CREATE TABLE IF NOT EXISTS jobs(
                id TEXT PRIMARY KEY, kind TEXT NOT NULL, status TEXT NOT NULL,
                sha256 TEXT, model TEXT, goals INTEGER, created_at REAL, updated_at REAL,
                last_seq INTEGER DEFAULT 0, error TEXT, digest_key TEXT UNIQUE, body BLOB);
              CREATE TABLE IF NOT EXISTS events(
                id TEXT, seq INTEGER, payload TEXT, PRIMARY KEY(id,seq),
                FOREIGN KEY(id) REFERENCES jobs(id) ON DELETE CASCADE);
            """)

    def lock(self, name):
        fd = os.open(self.root/name, os.O_CREAT | os.O_RDWR | os.O_NOFOLLOW, 0o600)
        f = os.fdopen(fd, 'r+')
        try:
            fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
            return f
        except OSError:
            f.close()
            raise Problem(409, "An instance is already active for this state directory")

    @contextmanager
    def transaction(self, *, read=False):
        with closing(sqlite3.connect(self.file, timeout=self.timeout)) as db:
            db.row_factory = sqlite3.Row
            db.execute("PRAGMA foreign_keys=ON")
            db.execute("BEGIN" if read else "BEGIN IMMEDIATE")
            with db:
                yield db

    def stop_path(self, job):
        if not re.fullmatch(JOB_ID, job):
            raise Problem(400, "Invalid job identifier")
        return self.root / (job + '.stop')

    @staticmethod
    def _job(db, job):
        row = db.execute(f"SELECT {PUBLIC} FROM jobs WHERE id=?", (job,)).fetchone()
        if not row:
            raise Problem(404, "Job not found")
        return dict(row)

    def job(self, job):
        with self.transaction(read=True) as db:
            return self._job(db, job)

    @staticmethod
    def _append(db, job, event, fields=None):
        now = time.time()
        db.execute("UPDATE jobs SET updated_at=?,last_seq=last_seq+1 WHERE id=?", (now, job))
        seq = db.execute("SELECT last_seq FROM jobs WHERE id=?", (job,)).fetchone()[0]
        row = json.dumps(dict(fields or {}, seq=seq, event=event, epoch=now), allow_nan=False)
        db.execute("INSERT INTO events VALUES(?,?,?)", (job, seq, row))
        if seq > MAX_HISTORY:
            db.execute("DELETE FROM events WHERE id=? AND seq<=?", (job,seq-MAX_HISTORY))

    def append(self, job, event, **fields):
        with self.transaction() as db:
            self._append(db, job, event, fields)

    def events(self, job, after, *, history=False):
        with self.transaction(read=True) as db:
            state = self._job(db, job)
            if after > state['last_seq']:
                raise Problem(400, "Event cursor is ahead of current job")
            # Keep the cursor check and page read on one immutable database
            # snapshot. Preserve the v1 live window even after retention grows.
            window = MAX_HISTORY if history else MAX_EVENTS
            cursor = max(after, state['last_seq'] - window)
            rows = db.execute("SELECT payload FROM events WHERE id=? AND seq>? ORDER BY seq LIMIT ?",
                              (job, cursor, PAGE))
            entries = [json.loads(row[0]) for row in rows]
            return dict(events=entries, next=entries[-1]['seq'] if entries else after,
                        truncated=bool(entries and entries[0]['seq'] != after+1))

    @staticmethod
    def _available(db):
        if db.execute(f"SELECT 1 FROM jobs WHERE status IN {ACTIVE} LIMIT 1").fetchone():
            raise Problem(409, "An active job already occupies this runner")

    def recover_replays(self):
        # Only the API service can play offline jobs. An operator process may
        # remain in control of a real task across an API restart.
        with self.transaction() as db:
            for row in db.execute(f"SELECT id FROM jobs WHERE kind='replay' AND status IN {ACTIVE}").fetchall():
                db.execute("UPDATE jobs SET status='failed',error='API stopped during replay' WHERE id=?", (row[0],))
                self._append(db, row[0], 'failed')

    def submit(self, data, m, key, kind):
        if not re.fullmatch(KEY, key):
            raise Problem(400,"Missing or invalid Idempotency-Key")
        if kind not in ('replay','stage'):
            raise Problem(400, "Unknown job kind")
        if kind == 'stage' and (not m.observed or m.floor):
            raise Problem(422, "Staging requires an observed, reviewed rectangular survey")
        hashed = hashlib.sha256(key.encode('ascii')).hexdigest()
        with self.transaction() as db:
            old = db.execute(f"SELECT {PUBLIC} FROM jobs WHERE digest_key=?", (hashed,)).fetchone()
            if old:
                if old['sha256'] != m.digest or old['kind'] != kind:
                    raise Problem(409, "Idempotency-Key belongs to different bytes or job kind")
                return dict(old), False
            if kind == 'stage':
                if db.execute("SELECT count(*) FROM jobs WHERE status='staged'").fetchone()[0] >= MAX_STAGED:
                    raise Problem(409, "Local review inbox full")
            else:
                self._available(db)
            if db.execute("SELECT count(*) FROM jobs").fetchone()[0] >= MAX_JOBS:
                oldest = db.execute(f"SELECT id FROM jobs WHERE status IN {DONE} ORDER BY updated_at LIMIT 1").fetchone()
                if not oldest:
                    raise Problem(409, "Job history full")
                self.stop_path(oldest[0]).unlink(missing_ok=True)
                db.execute("DELETE FROM jobs WHERE id=?", (oldest[0],))
            now, job = time.time(), secrets.token_hex(16)
            state = "staged" if kind=='stage' else "queued"
            db.execute("""INSERT INTO jobs(id,kind,status,sha256,model,goals,created_at,updated_at,digest_key,body)
                       VALUES (?,?,?,?,?,?,?,?,?,?)""",
                       (job,kind,state,m.digest,m.model,len(m.indices),now,now,hashed,
                        data if kind=='stage' else None))
            self._append(db,job,state)
            return self._job(db,job), True

    def start_replay(self, job):
        with self.transaction() as db:
            state = self._job(db,job)['status']
            if state == 'cancelling':
                db.execute("UPDATE jobs SET status='cancelled' WHERE id=?", (job,))
                self._append(db,job,'cancelled')
                return False
            if state != 'queued':
                return False
            db.execute("UPDATE jobs SET status='running' WHERE id=?", (job,))
            self._append(db,job,'running')
            return True

    def staged_data(self, job, *, claim=False):
        with self.transaction(read=not claim) as db:
            task = self._job(db,job)
            if task['kind'] != 'stage' or task['status'] != 'staged':
                raise Problem(409, "A pending survey required")
            data = db.execute("SELECT body FROM jobs WHERE id=?", (job,)).fetchone()[0]
            if hashlib.sha256(data).hexdigest() != task['sha256']:
                raise Problem(409, "Staged file digest mismatch")
            if claim:
                self._available(db)
                db.execute("UPDATE jobs SET status='running' WHERE id=?", (job,))
                self._append(db,job,'operator_check')
            return data,task['sha256']

    def cancel(self,job):
        with self.transaction() as db:
            row = self._job(db,job)
            state = row['status']
            if state not in ('staged','queued','running','cancelling'):
                return row
            if state == 'staged':
                new = 'cancelled'
            else:
                # This file is latched. The operator's runner observes it even
                # if the database commit fails or the API subsequently exits.
                try:
                    self.stop_path(job).touch(mode=0o600,exist_ok=False)
                except FileExistsError:
                    pass
                new = 'cancelling'
            if new != state:
                db.execute("UPDATE jobs SET status=?,body=NULL WHERE id=?", (new,job))
                self._append(db,job,new)
            return self._job(db,job)

    def finish(self, job, status, error=None):
        with self.transaction() as db:
            row = self._job(db,job)
            if row['status'] not in ('running','queued','cancelling'):
                return
            # Hardware faults and uncertain cancellations must stay visible.
            if row['status']=='cancelling' and row['kind']=='replay':
                status, error = 'cancelled', None
            db.execute("UPDATE jobs SET status=?,error=?,body=NULL WHERE id=?", (status,error,job))
            self._append(db,job,status)
