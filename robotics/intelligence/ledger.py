"""Private, local plan evidence and usage estimates. No payment or dispatch."""

from __future__ import annotations

import csv
import hashlib
import io
import json
import os
import re
import secrets
import sqlite3
import time
from collections.abc import Callable
from contextlib import contextmanager
from datetime import UTC, datetime
from pathlib import Path
from threading import RLock

_MAX_INT = 2**53 - 1  # Exact in SQLite and in browser JSON consumers.
_MIB = 1024**2
_LEASE_SECONDS = 600
_NAME = re.compile(r'[A-Za-z0-9][A-Za-z0-9_-]{0,63}')
_LABEL = re.compile(r'[A-Za-z0-9][A-Za-z0-9_.:/-]{0,127}')
_SCHEMA = """
CREATE TABLE IF NOT EXISTS accounts (
  tenant TEXT PRIMARY KEY, credential TEXT UNIQUE, cap INTEGER NOT NULL CHECK (cap >= 0)
);
CREATE TABLE IF NOT EXISTS billing_holds (
  tenant TEXT PRIMARY KEY REFERENCES accounts, intent TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS sites (
  tenant TEXT NOT NULL REFERENCES accounts, site_id TEXT NOT NULL, revision INTEGER NOT NULL,
  scene TEXT NOT NULL, scene_sha256 TEXT NOT NULL, retry TEXT NOT NULL, created_at TEXT NOT NULL,
  PRIMARY KEY (tenant,site_id,revision), UNIQUE (tenant,retry)
);
CREATE TABLE IF NOT EXISTS leases (
  tenant TEXT NOT NULL REFERENCES accounts, retry TEXT NOT NULL, plan_id TEXT NOT NULL,
  site_id TEXT NOT NULL, revision INTEGER NOT NULL, request_sha256 TEXT NOT NULL,
  cost_microusd INTEGER NOT NULL CHECK (cost_microusd >= 0), expires INTEGER NOT NULL,
  PRIMARY KEY (tenant,retry), UNIQUE (tenant,plan_id)
);
CREATE TABLE IF NOT EXISTS plans (
  sequence INTEGER NOT NULL, tenant TEXT NOT NULL, site_id TEXT NOT NULL,
  revision INTEGER NOT NULL, plan_id TEXT NOT NULL, retry TEXT NOT NULL,
  request_sha256 TEXT NOT NULL, result TEXT NOT NULL, result_sha256 TEXT NOT NULL,
  model TEXT NOT NULL, robot TEXT NOT NULL, cost_microusd INTEGER NOT NULL CHECK (cost_microusd >= 0),
  created_at TEXT NOT NULL, PRIMARY KEY (tenant,sequence), UNIQUE (tenant,plan_id), UNIQUE (tenant,retry),
  FOREIGN KEY (tenant,site_id,revision) REFERENCES sites
);
CREATE INDEX IF NOT EXISTS plan_memory ON plans (tenant,site_id,sequence);
CREATE INDEX IF NOT EXISTS plan_usage ON plans (tenant,cost_microusd);
CREATE TABLE IF NOT EXISTS outcomes (
  sequence INTEGER PRIMARY KEY, tenant TEXT NOT NULL, plan_id TEXT NOT NULL,
  outcome_id TEXT NOT NULL, report TEXT NOT NULL, report_sha256 TEXT NOT NULL,
  retry TEXT NOT NULL, created_at TEXT NOT NULL, UNIQUE (tenant,retry),
  FOREIGN KEY (tenant,plan_id) REFERENCES plans (tenant,plan_id)
);
CREATE INDEX IF NOT EXISTS plan_reports ON outcomes (tenant,plan_id,sequence);
"""
_PLAN = """SELECT p.plan_id,p.site_id,p.revision,p.request_sha256,p.result_sha256,
                  p.cost_microusd,p.created_at,p.model,p.robot,s.scene_sha256 {payload}
           FROM plans p JOIN sites s USING(tenant,site_id,revision) WHERE p.tenant=?"""


class LedgerError(Exception):
    """Public error codes carry no credentials, SQL or input text."""

    def __init__(self, status: int, code: str):
        super().__init__(code)
        self.status, self.code = status, code


def _int(value, low=0, high=_MAX_INT):
    if type(value) is not int or not low <= value <= high:
        raise LedgerError(422, 'invalid_integer')
    return value


def _name(value):
    if not isinstance(value, str) or not _NAME.fullmatch(value):
        raise LedgerError(422, 'invalid_identifier')
    return value


def _sha(text: str) -> str:
    return hashlib.sha256(text.encode()).hexdigest()


def _retry(value):
    if not isinstance(value, str) or not re.fullmatch(r'[A-Za-z0-9._:-]{1,128}', value):
        raise LedgerError(422, 'invalid_idempotency_key')
    return _sha(value)


def _time():
    return datetime.now(UTC).isoformat(timespec='milliseconds')


def _json(value, size):
    """Canonicalize strict JSON objects with bounded depth, node count and byte size."""
    if not isinstance(value, dict):
        raise LedgerError(422, 'expected_object')
    nodes = 0
    string_length = 0

    def walk(item, depth):
        nonlocal nodes, string_length
        nodes += 1
        if depth > 32 or nodes > 200_000:
            raise LedgerError(413, 'json_too_complex')
        if isinstance(item, dict):
            for k, v in item.items():
                if not isinstance(k, str):
                    raise LedgerError(422, 'invalid_json')
                string_length += len(k)
                walk(v, depth + 1)
        elif isinstance(item, list):
            for v in item:
                walk(v, depth + 1)
        elif isinstance(item, str):
            string_length += len(item)
        elif item is not None and not isinstance(item, (int, float)):
            raise LedgerError(422, 'invalid_json')
        if string_length > size:
            raise LedgerError(413, 'json_too_large')

    walk(value, 1)
    try:
        text = json.dumps(value, sort_keys=True, separators=(',', ':'), allow_nan=False, ensure_ascii=False)
        if len(text.encode()) > size:
            raise LedgerError(413, 'json_too_large')
        return text
    except (ValueError, TypeError, OverflowError, RecursionError):
        raise LedgerError(422, 'invalid_json') from None


def _read(row, field):
    if _sha(row[field]) != row[field + '_sha256']:
        raise LedgerError(500, 'evidence_digest_mismatch')
    return json.loads(row[field])


def _label(request, result, name):
    # Restricted identifiers also prevent client formula interpretation in CSV.
    for source in (result, request):
        value = source.get(name)
        if isinstance(value, str) and _LABEL.fullmatch(value):
            return value
    return 'unspecified'


def _account(db, key):
    if isinstance(key, str) and re.fullmatch(r'bsnn_[A-Za-z0-9_-]{43}', key):
        acc = db.execute('SELECT tenant,cap FROM accounts WHERE credential=?', (_sha(key),)).fetchone()
        if acc:
            return acc
    raise LedgerError(401, 'invalid_key')


def _latest(db, tenant, site_id):
    return db.execute('SELECT MAX(revision) FROM sites WHERE tenant=? AND site_id=?',
                      (tenant, _name(site_id))).fetchone()[0] or 0


def _current(db, tenant, site_id, revision):
    latest = _latest(db, tenant, site_id)
    if latest == 0:
        raise LedgerError(404, 'site_not_found')
    if latest != _int(revision, 1):
        raise LedgerError(409, 'stale_revision')


def _site(row):
    if row is None:
        raise LedgerError(404, 'site_not_found')
    return {k: row[k] for k in ('site_id', 'revision', 'scene_sha256', 'created_at')} | {
        'scene': _read(row, 'scene')
    }


def _plan(row, latest, replayed=False):
    if row is None:
        raise LedgerError(404, 'plan_not_found')
    return dict(row) | {'result': _read(row, 'result'), 'replayed': replayed, 'current': latest == row['revision']}


def _outcome(row):
    return {k: row[k] for k in ('plan_id', 'outcome_id', 'report_sha256', 'created_at')} | {
        'source': 'operator-reported', 'report': _read(row, 'report')
    }


def _totals(db, acc, now):
    tenant = acc['tenant']
    count, spent = db.execute(
        'SELECT COUNT(*),COALESCE(SUM(cost_microusd),0) FROM plans WHERE tenant=?', (tenant,)
    ).fetchone()
    reserved = db.execute(
        'SELECT COALESCE(SUM(cost_microusd),0) FROM leases WHERE tenant=? AND expires>?', (tenant, now)
    ).fetchone()[0]
    return {'tenant': tenant, 'plans': count, 'spent_microusd': spent, 'reserved_microusd': reserved,
            'cap_microusd': acc['cap'], 'remaining_microusd': acc['cap'] - spent - reserved}


class Ledger:
    """One connection per service. Only short transactions hold the lock, never inference."""

    def __init__(self, path: str | Path):
        if str(path) != ':memory:':
            # Create privately even under a permissive service umask.
            try:
                os.close(os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600))
            except FileExistsError:
                if Path(path).is_symlink() or not Path(path).is_file() or os.stat(path).st_mode & 0o077:
                    raise LedgerError(500, 'private_database_required') from None
        self._lock = RLock()
        self._db = sqlite3.connect(path, timeout=5, isolation_level=None, check_same_thread=False)
        self._db.row_factory = sqlite3.Row
        self._db.execute('PRAGMA foreign_keys=ON')
        self._db.execute('PRAGMA synchronous=FULL')
        self._db.executescript(_SCHEMA)
        # Reject accidental mutation even outside this API. DB administrators are trusted.
        for table in ('sites', 'plans', 'outcomes'):
            for action in ('UPDATE', 'DELETE'):
                self._db.execute(f"""CREATE TRIGGER IF NOT EXISTS immutable_{table}_{action}
                        BEFORE {action} ON {table} BEGIN SELECT RAISE(ABORT,'immutable evidence'); END""")

    def close(self):
        with self._lock:
            self._db.close()

    @contextmanager
    def _tx(self, write=False):
        try:
            with self._lock, self._db:
                self._db.execute('BEGIN IMMEDIATE' if write else 'BEGIN')
                yield self._db
        except sqlite3.Error as exc:
            raise LedgerError(503, 'ledger_unavailable') from exc

    def provision(self, tenant: str, cap_microusd: int) -> str:
        key = 'bsnn_' + secrets.token_urlsafe(32)
        with self._tx(True) as db:
            if db.execute('SELECT 1 FROM accounts WHERE tenant=?', (_name(tenant),)).fetchone():
                raise LedgerError(409, 'tenant_exists')
            db.execute('INSERT INTO accounts VALUES (?,?,?)', (tenant, _sha(key), _int(cap_microusd)))
        return key

    def _replace(self, tenant, credential):
        with self._tx(True) as db:
            if not db.execute('UPDATE accounts SET credential=? WHERE tenant=?',
                              (credential, _name(tenant))).rowcount:
                raise LedgerError(404, 'tenant_not_found')
            db.execute('DELETE FROM leases WHERE tenant=?', (tenant,))

    def rotate(self, tenant: str) -> str:
        key = 'bsnn_' + secrets.token_urlsafe(32)
        self._replace(tenant, _sha(key))
        return key

    def revoke(self, tenant: str):
        self._replace(tenant, None)

    def set_cap(self, tenant: str, expected_cap_microusd: int, cap_microusd: int) -> dict:
        """Operator-only change. Never clear completed charges or cancel an active reservation."""
        with self._tx(True) as db:
            acc = db.execute('SELECT tenant,cap FROM accounts WHERE tenant=?', (_name(tenant),)).fetchone()
            if not acc:
                raise LedgerError(404, 'tenant_not_found')
            if acc['cap'] != _int(expected_cap_microusd):
                raise LedgerError(409, 'cap_changed')
            now = int(time.time())
            db.execute('DELETE FROM leases WHERE tenant=? AND expires<=?', (tenant, now))
            totals = _totals(db, acc, now)
            floor = totals['spent_microusd'] + totals['reserved_microusd']
            if _int(cap_microusd) < floor:
                raise LedgerError(409, 'cap_below_commitments')
            db.execute('UPDATE accounts SET cap=? WHERE tenant=?', (cap_microusd, tenant))
            return totals | {'cap_microusd': cap_microusd, 'remaining_microusd': cap_microusd - floor}

    def authenticate(self, key: str) -> str:
        with self._tx() as db:
            return _account(db, key)['tenant']

    def put_site(self, key: str, site_id: str, expected_revision: int, scene: dict, idempotency_key: str) -> dict:
        revision = _int(expected_revision, 0, _MAX_INT - 1) + 1
        retry, payload = _retry(idempotency_key), _json(scene, 2 * _MIB)
        digest = _sha(payload)
        with self._tx(True) as db:
            tenant = _account(db, key)['tenant']
            latest = _latest(db, tenant, site_id)
            prior = db.execute('SELECT * FROM sites WHERE tenant=? AND retry=?', (tenant, retry)).fetchone()
            if prior:
                if (prior['site_id'], prior['revision'], prior['scene_sha256']) != (site_id, revision, digest):
                    raise LedgerError(409, 'idempotency_conflict')
                return _site(prior) | {'replayed': True, 'current': latest == revision}
            if expected_revision != latest:
                raise LedgerError(409, 'stale_revision')
            created = _time()
            db.execute('INSERT INTO sites VALUES (?,?,?,?,?,?,?)',
                       (tenant, site_id, revision, payload, digest, retry, created))
            return {'site_id': site_id, 'revision': revision, 'scene': json.loads(payload),
                    'scene_sha256': digest, 'created_at': created, 'replayed': False, 'current': True}

    def site(self, key: str, site_id: str, revision: int | None = None) -> dict:
        with self._tx() as db:
            tenant = _account(db, key)['tenant']
            latest = _latest(db, tenant, site_id)
            version = latest if revision is None else _int(revision, 1)
            row = db.execute('SELECT * FROM sites WHERE tenant=? AND site_id=? AND revision=?',
                             (tenant, site_id, version)).fetchone()
            return _site(row) | {'current': latest == version}

    def plan(self, key: str, site_id: str, revision: int, request: dict, idempotency_key: str,
             cost_microusd: int, compute: Callable[[dict], dict], *,
             before_commit: Callable[[], None] | None = None) -> dict:
        """Compute outside the transaction. The optional final clock check must be local and nonblocking."""
        retry, digest = _retry(idempotency_key), _sha(_json(request, 8 * _MIB))
        cost = _int(cost_microusd)
        identity = (site_id, revision, digest)
        plan_id = 'p_' + secrets.token_hex(16)
        with self._tx(True) as db:
            acc = _account(db, key)
            tenant = acc['tenant']
            _current(db, tenant, site_id, revision)
            now = int(time.time())
            db.execute('DELETE FROM leases WHERE tenant=? AND expires<=?', (tenant, now))
            prior = db.execute(_PLAN.format(payload=',p.result') + ' AND p.retry=?', (tenant, retry)).fetchone()
            if prior:
                if (prior['site_id'], prior['revision'], prior['request_sha256']) != identity:
                    raise LedgerError(409, 'idempotency_conflict')
                receipt = _plan(prior, revision, True)
                if before_commit:
                    before_commit()
                return receipt
            live = db.execute('SELECT site_id,revision,request_sha256 FROM leases WHERE tenant=? AND retry=?',
                              (tenant, retry)).fetchone()
            if live:
                raise LedgerError(409, 'plan_pending' if tuple(live) == identity else 'idempotency_conflict')
            if db.execute('SELECT 1 FROM billing_holds WHERE tenant=?', (tenant,)).fetchone():
                raise LedgerError(409, 'billing_review_required')
            if cost > _totals(db, acc, now)['remaining_microusd']:
                raise LedgerError(429, 'budget_exceeded')
            scene = db.execute('SELECT scene,scene_sha256 FROM sites WHERE tenant=? AND site_id=? AND revision=?',
                               (tenant, site_id, revision)).fetchone()
            db.execute('INSERT INTO leases VALUES (?,?,?,?,?,?,?,?)',
                       (tenant, retry, plan_id, *identity, cost, now + _LEASE_SECONDS))
        try:
            result = compute(_read(scene, 'scene'))
            payload = _json(result, 4 * _MIB)
            model, robot = (_label(request, result, field) for field in ('model', 'robot'))
            with self._tx(True) as db:
                _account(db, key)
                _current(db, tenant, site_id, revision)
                if not db.execute('DELETE FROM leases WHERE tenant=? AND plan_id=? AND expires>?',
                                  (tenant, plan_id, int(time.time()))).rowcount:
                    raise LedgerError(409, 'plan_expired')
                # CSV cursors are local to the account. Global row IDs leak other tenants' activity.
                db.execute('''INSERT INTO plans VALUES
                           ((SELECT COALESCE(MAX(sequence),0)+1 FROM plans WHERE tenant=?),?,?,?,?,?,?,?,?,?,?,?,?)''',
                           (tenant, tenant, site_id, revision, plan_id, retry, digest, payload, _sha(payload),
                            model, robot, cost, _time()))
                saved = db.execute(_PLAN.format(payload=',p.result') + ' AND p.plan_id=?',
                                   (tenant, plan_id)).fetchone()
                receipt = _plan(saved, revision)
                if before_commit:
                    before_commit()
                return receipt
        except BaseException:
            # Only release this attempt. A newer request may own the same retry key after expiry.
            with self._tx(True) as db:
                db.execute('DELETE FROM leases WHERE tenant=? AND plan_id=?', (tenant, plan_id))
            raise

    def get_plan(self, key: str, plan_id: str) -> dict:
        with self._tx() as db:
            tenant = _account(db, key)['tenant']
            row = db.execute(_PLAN.format(payload=',p.result') + ' AND p.plan_id=?',
                             (tenant, _name(plan_id))).fetchone()
            if not row:
                raise LedgerError(404, 'plan_not_found')
            return _plan(row, _latest(db, tenant, row['site_id']))

    def outcome(self, key: str, plan_id: str, report: dict, idempotency_key: str) -> dict:
        retry, text = _retry(idempotency_key), _json(report, 16 * 1024)
        digest = _sha(text)
        with self._tx(True) as db:
            tenant = _account(db, key)['tenant']
            if not db.execute('SELECT 1 FROM plans WHERE tenant=? AND plan_id=?', (tenant, _name(plan_id))).fetchone():
                raise LedgerError(404, 'plan_not_found')
            prior = db.execute('SELECT * FROM outcomes WHERE tenant=? AND retry=?', (tenant, retry)).fetchone()
            if prior:
                if (prior['plan_id'], prior['report_sha256']) != (plan_id, digest):
                    raise LedgerError(409, 'idempotency_conflict')
                return _outcome(prior) | {'replayed': True}
            db.execute('INSERT INTO outcomes VALUES (NULL,?,?,?,?,?,?,?)',
                       (tenant, plan_id, 'o_' + secrets.token_hex(16), text, digest, retry, _time()))
            saved = db.execute('SELECT * FROM outcomes WHERE tenant=? AND retry=?', (tenant, retry)).fetchone()
            return _outcome(saved) | {'replayed': False}

    def history(self, key: str, site_id: str, limit: int = 20) -> dict:
        with self._tx() as db:
            tenant = _account(db, key)['tenant']
            latest = _latest(db, tenant, site_id)
            if not latest:
                raise LedgerError(404, 'site_not_found')
            rows = db.execute(_PLAN.format(payload='') + ' AND p.site_id=? ORDER BY p.sequence DESC LIMIT ?',
                              (tenant, site_id, _int(limit, 1, 100)))
            plans = []
            for row in rows:
                owner = (tenant, row['plan_id'])
                n = db.execute('SELECT COUNT(*) FROM outcomes WHERE tenant=? AND plan_id=?', owner).fetchone()[0]
                recent = db.execute('SELECT * FROM outcomes WHERE tenant=? AND plan_id=? ORDER BY sequence DESC LIMIT 3',
                                    owner)
                plans.append(dict(row) | {'current': latest == row['revision'], 'outcome_count': n,
                                          'outcomes': [_outcome(report) for report in recent]})
            return {'site_id': site_id, 'revision': latest, 'plans': plans}

    def fleet(self, key: str, limit: int = 50) -> dict:
        """Recent settled proposals in one tenant snapshot. Never infer physical success."""
        with self._tx() as db:
            tenant = _account(db, key)['tenant']
            limit = _int(limit, 1, 100)
            rows = db.execute("""SELECT plan_id,site_id,revision,robot,model,result,result_sha256
                                 FROM plans WHERE tenant=? ORDER BY sequence DESC LIMIT ?""",
                              (tenant, limit + 1))
            groups = {}
            scanned = stale = size = 0
            truncated = False
            for row in rows:
                size += len(row['result'].encode())
                if scanned == limit or size > 8 * _MIB:
                    truncated = True
                    break
                scanned += 1
                if row['revision'] != _latest(db, tenant, row['site_id']):
                    stale += 1
                    continue
                identity = {k: row[k] for k in ('site_id', 'revision', 'robot', 'model')}
                group = groups.setdefault(tuple(identity.values()), {
                    **identity, 'plans': 0, 'simulation': {'passed': 0, 'failed': 0, 'unchecked': 0},
                    'operator_reported': {}, 'plans_with_truncated_reports': 0,
                })
                group['plans'] += 1
                result = _read(row, 'result')
                verdict = 'unchecked'
                if result.get('simulation_checked') is True and type(result.get('passed')) is bool:
                    verdict = 'passed' if result['passed'] else 'failed'
                group['simulation'][verdict] += 1

                reports = db.execute("""SELECT report,report_sha256 FROM outcomes
                                        WHERE tenant=? AND plan_id=? ORDER BY sequence DESC LIMIT 17""",
                                     (tenant, row['plan_id']))
                seen = set()
                for index, report_row in enumerate(reports):
                    if index == 16:
                        group['plans_with_truncated_reports'] += 1
                        break
                    report = _read(report_row, 'report')
                    source, status = report.get('source'), report.get('status')
                    if source not in ('simulation', 'field', 'operator') or source in seen:
                        continue
                    if status not in ('success', 'failed', 'inconclusive', 'intervened'):
                        continue
                    seen.add(source)
                    counts = group['operator_reported'].setdefault(source, {})
                    counts[status] = counts.get(status, 0) + 1
            return {'scanned_plans': scanned, 'stale_excluded': stale, 'truncated': truncated,
                    'groups': list(groups.values()), 'physical_validated': False}

    def usage(self, key: str) -> dict:
        with self._tx() as db:
            acc = _account(db, key)
            result = _totals(db, acc, int(time.time()))
            result['billing_review_required'] = bool(db.execute(
                'SELECT 1 FROM billing_holds WHERE tenant=?', (acc['tenant'],)
            ).fetchone())
            for field in ('model', 'robot'):
                rows = db.execute(f"""SELECT {field}, COUNT(*) AS plans, SUM(cost_microusd) AS spent_microusd
                                      FROM plans WHERE tenant=? GROUP BY {field}
                                      ORDER BY spent_microusd DESC, {field} LIMIT 101""", (acc['tenant'],)).fetchall()
                result['by_' + field] = [dict(row) for row in rows[:100]]
                result['by_' + field + '_truncated'] = len(rows) > 100
            return result

    def invoice_csv(self, key: str, after: int = 0, limit: int = 1000) -> str:
        """One page of estimated usage, with no customer input, keys or scene contents."""
        with self._tx() as db:
            rows = db.execute("""SELECT sequence,created_at,tenant,site_id,revision,plan_id,model,robot,cost_microusd
                                 FROM plans WHERE tenant=? AND sequence>? ORDER BY sequence LIMIT ?""",
                              (_account(db, key)['tenant'], _int(after), _int(limit, 1, 1000)))
            stream = io.StringIO(newline='')
            writer = csv.writer(stream)
            writer.writerow([column[0] for column in rows.description])
            writer.writerows(rows)
            return stream.getvalue()
