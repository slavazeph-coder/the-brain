"""Exercise real SQLite transactions, including stale and simultaneous arrivals."""

import csv
import io
import os
import sqlite3
from concurrent.futures import ThreadPoolExecutor
from threading import Barrier, Event
from types import SimpleNamespace

import pytest

from robotics.intelligence import ledger
from robotics.intelligence.ledger import Ledger, LedgerError


@pytest.fixture
def db(tmp_path):
    value = Ledger(tmp_path / 'private.db')
    try:
        yield value
    finally:
        value.close()


@pytest.fixture
def key(db):
    key = db.provision('pilot', 100)
    db.put_site(key, 'print-room', 0, {'zone': 'A'}, 'initial')
    return key


def error(code):
    return pytest.raises(LedgerError, match=f'^{code}$')


def test_private_persistence_rotation_and_revocation(tmp_path):
    path = tmp_path / 'private.db'
    db = Ledger(path)
    key = db.provision('pilot', 100)
    assert not os.stat(path).st_mode & 0o077
    with error('tenant_exists'):
        db.provision('pilot', 0)
    for invalid in (None, [], True, '', 'bsnn_' + 'a' * 43, key[5:], key + ' '):
        with error('invalid_key') as exc:
            db.authenticate(invalid)
        assert exc.value.status == 401
    db.put_site(key, 'room', 0, {}, 'retry-secret')
    plan = db.plan(key, 'room', 1, {'frame': 'private-image-blob'}, 'run', 6, lambda s: {})
    db.close()
    data = path.read_bytes()
    for marker in (key.encode(), b'retry-secret', b'private-image-blob'):
        assert marker not in data
    db = Ledger(path)
    try:
        assert db.authenticate(key) == 'pilot'
        other = db.rotate('pilot')
        with error('invalid_key'):
            db.get_plan(key, plan['plan_id'])
        assert db.get_plan(other, plan['plan_id']) == plan
        db.revoke('pilot')
        with error('invalid_key'):
            db.usage(other)
        assert db.usage(db.rotate('pilot'))['spent_microusd'] == 6
        with error('tenant_not_found'):
            db.rotate('unknown')
    finally:
        db.close()


def test_private_database_required(tmp_path):
    path = tmp_path / 'public.db'
    path.touch()
    path.chmod(0o644)
    with error('private_database_required'):
        Ledger(path)


def test_tenant_boundaries_even_for_identical_site_and_retry(db, key):
    other = db.provision('other', 0)
    with error('site_not_found'):
        db.site(other, 'print-room')
    with error('site_not_found'):
        db.history(other, 'print-room')
    db.put_site(other, 'print-room', 0, {'zone': 'B'}, 'initial')
    a = db.plan(key, 'print-room', 1, {}, 'id', 12, lambda scene: scene)
    b = db.plan(other, 'print-room', 1, {}, 'id', 0, lambda scene: scene)
    assert [p['result']['zone'] for p in (a, b)] == ['A', 'B']
    with error('plan_not_found'):
        db.get_plan(other, a['plan_id'])
    with error('plan_not_found'):
        db.outcome(other, a['plan_id'], {'held': True}, 'id')
    assert db.history(other, 'print-room')['plans'][0]['plan_id'] == b['plan_id']
    assert db.usage(other)['plans'] == 1
    assert db.usage(other)['spent_microusd'] == 0
    assert db.usage(key)['remaining_microusd'] == 88
    assert a['plan_id'] not in db.invoice_csv(other)
    assert next(csv.DictReader(io.StringIO(db.invoice_csv(other))))['sequence'] == '1'


def test_revision_cas_replay_and_immutable_historical_outcomes(db, key):
    p = db.plan(key, 'print-room', 1, {}, 'id', 100, lambda scene: scene)
    with error('stale_revision'):
        db.put_site(key, 'print-room', 0, {}, 'retry')
    scene = db.put_site(key, 'print-room', 1, {'zone': 'C'}, 'next')
    assert scene['revision'] == 2
    assert db.site(key, 'print-room')['scene'] == {'zone': 'C'}
    assert not db.site(key, 'print-room', 1)['current']
    assert not db.get_plan(key, p['plan_id'])['current']
    assert db.put_site(key, 'print-room', 0, {'zone': 'A'}, 'initial')['current'] is False
    with error('idempotency_conflict'):
        db.put_site(key, 'print-room', 1, {'zone': 'D'}, 'next')
    with error('stale_revision'):
        db.plan(key, 'print-room', 1, {}, 'id', 100, lambda _: pytest.fail())
    with error('idempotency_conflict'):
        db.plan(key, 'print-room', 2, {}, 'id', 100, lambda _: pytest.fail())
    for i in range(5):
        report = db.outcome(key, p['plan_id'], {'attempt': i}, str(i))
    assert report['source'] == 'operator-reported'
    replay = db.outcome(key, p['plan_id'], {'attempt': 4}, '4')
    assert replay == report | {'replayed': True}
    with error('idempotency_conflict'):
        db.outcome(key, p['plan_id'], {'attempt': 6}, '4')
    memory = db.history(key, 'print-room')['plans'][0]
    assert 'result' not in memory
    assert memory['outcome_count'] == 5
    assert not memory['current']
    assert [o['report']['attempt'] for o in memory['outcomes']] == [4, 3, 2]


def test_canonical_replay_and_spend_bound(db, key):
    calls = []

    def run(scene):
        calls.append(1)
        scene['zone'] = 'mutated'
        return {'model': 'direct', 'path': [[1, 2, 3]]}

    plan = db.plan(key, 'print-room', 1, {'a': 1, 'b': 2}, 'work', 100, run)
    assert plan['scene_sha256'] == db.site(key, 'print-room')['scene_sha256']
    assert db.site(key, 'print-room')['scene']['zone'] == 'A'
    replay = db.plan(key, 'print-room', 1, {'b': 2, 'a': 1}, 'work', 500, run)
    assert replay == plan | {'replayed': True}
    replay['result']['path'].clear()
    assert db.get_plan(key, plan['plan_id']) == plan
    with error('idempotency_conflict'):
        db.plan(key, 'print-room', 1, {'a': 1}, 'work', 0, run)
    with error('budget_exceeded'):
        db.plan(key, 'print-room', 1, {}, 'more', 1, run)
    assert len(calls) == db.usage(key)['plans'] == 1
    assert db.usage(key)['remaining_microusd'] == 0


@pytest.mark.parametrize('change,expected', [('revision', 'stale_revision'), ('rotate', 'invalid_key'),
                                             ('revoke', 'invalid_key')])
def test_recheck_while_inference_runs(db, key, change, expected):
    started, release = Event(), Event()

    def slow(scene):
        started.set()
        assert release.wait(5)
        return scene

    with ThreadPoolExecutor(max_workers=1) as workers:
        attempt = workers.submit(db.plan, key, 'print-room', 1, {}, 'same', 80, slow)
        try:
            assert started.wait(5)
            usage = db.usage(key)
            assert usage['reserved_microusd'] == 80
            assert usage['remaining_microusd'] == 20
            with error('plan_pending'):
                db.plan(key, 'print-room', 1, {}, 'same', 80, slow)
            with error('idempotency_conflict'):
                db.plan(key, 'print-room', 1, {'new': 1}, 'same', 80, slow)
            with error('budget_exceeded'):
                db.plan(key, 'print-room', 1, {}, 'other', 21, slow)
            if change == 'revision':
                db.put_site(key, 'print-room', 1, {'zone': 'B'}, 'new')
            else:
                if change == 'revoke':
                    db.revoke('pilot')
                key = db.rotate('pilot')
        finally:
            release.set()
        with error(expected):
            attempt.result()
    assert db.usage(key)['remaining_microusd'] == 100
    assert db.history(key, 'print-room')['plans'] == []


def test_expired_lease_does_not_cancel_replacement(db, key, monkeypatch):
    clock = [1_000]
    monkeypatch.setattr(ledger, 'time', SimpleNamespace(time=lambda: clock[0]))
    started, release = Event(), Event()
    new_started, new_release = Event(), Event()

    def pause(start, finish):
        def run(scene):
            start.set()
            assert finish.wait(5)
            return scene
        return run

    with ThreadPoolExecutor(max_workers=2) as workers:
        old = workers.submit(db.plan, key, 'print-room', 1, {}, 'lease', 100, pause(started, release))
        try:
            assert started.wait(5)
            clock[0] += ledger._LEASE_SECONDS
            replacement = workers.submit(db.plan, key, 'print-room', 1, {}, 'lease', 100,
                                         pause(new_started, new_release))
            assert new_started.wait(5)
            release.set()
            with error('plan_expired'):
                old.result()
            assert db.usage(key)['reserved_microusd'] == 100
        finally:
            release.set()
            new_release.set()
        assert replacement.result()['cost_microusd'] == 100
    assert db.usage(key)['spent_microusd'] == 100
    assert db.usage(key)['plans'] == 1


def test_simultaneous_writers_across_connections(db, key, tmp_path):
    other = Ledger(tmp_path / 'private.db')
    barrier = Barrier(8)

    def attempt(i):
        barrier.wait(5)
        try:
            return (db if i % 2 else other).plan(key, 'print-room', 1, {}, str(i), 25, lambda scene: scene)
        except LedgerError as exc:
            assert exc.code == 'budget_exceeded'
            return None

    try:
        with ThreadPoolExecutor(max_workers=8) as workers:
            rows = list(workers.map(attempt, range(8)))
        assert len({p['plan_id'] for p in rows if p}) == 4
        assert db.usage(key)['spent_microusd'] == 100
        assert other.usage(key)['remaining_microusd'] == 0
    finally:
        other.close()


def test_provider_failure_and_invalid_results_never_charge(db, key):
    def fail(_):
        raise TimeoutError

    with pytest.raises(TimeoutError):
        db.plan(key, 'print-room', 1, {}, 'retry', 100, fail)
    with error('invalid_json'):
        db.plan(key, 'print-room', 1, {}, 'retry', 100, lambda _: {'error': float('nan')})
    assert db.usage(key)['remaining_microusd'] == 100
    assert not db.plan(key, 'print-room', 1, {}, 'retry', 100, lambda _: {})['replayed']


def test_usage_grouping_and_csv_escapes(db, key):
    db.plan(key, 'print-room', 1, {'model': 'auto', 'robot': 'tabletop'}, 'a', 11, lambda _: {'model': 'lift'})
    db.plan(key, 'print-room', 1, {'model': 'lift', 'robot': 'tabletop'}, 'b', 10, lambda _: {})
    db.plan(key, 'print-room', 1, {'model': '=1+1', 'robot': '-10'}, 'c', 0, lambda _: {})
    usage = db.usage(key)
    assert usage['by_model'][0] == {'model': 'lift', 'plans': 2, 'spent_microusd': 21}
    assert usage['by_robot'][0] == {'robot': 'tabletop', 'plans': 2, 'spent_microusd': 21}
    page = list(csv.DictReader(io.StringIO(db.invoice_csv(key, after=1, limit=2))))
    assert [p['sequence'] for p in page] == ['2', '3']
    assert [p['cost_microusd'] for p in page] == ['10', '0']
    assert page[-1]['robot'] == page[-1]['model'] == 'unspecified'
    assert not list(csv.DictReader(io.StringIO(db.invoice_csv(key, after=3))))


@pytest.mark.parametrize('invalid', [-1, 2**53, 0.5, '100', True, None])
def test_strict_integers(db, key, invalid):
    with error('invalid_integer'):
        db.provision('new', invalid)
    with error('invalid_integer'):
        db.plan(key, 'print-room', 1, {}, 'x', invalid, lambda _: pytest.fail())
    with error('invalid_integer'):
        db.put_site(key, 'print-room', invalid, {}, 'x')
    with error('invalid_integer'):
        db.history(key, 'print-room', invalid)


def test_bounded_json_and_identifiers(db, key):
    cycle = {}
    cycle['x'] = cycle
    for invalid in (cycle, {'a': [0] * 200_000}):
        with error('json_too_complex'):
            db.put_site(key, 'print-room', 1, invalid, 'x')
    for invalid in ({'a': float('inf')}, {'a': object()}, {1: 'x'}, {'a': chr(0xd800)}):
        with error('invalid_json'):
            db.put_site(key, 'print-room', 1, invalid, 'x')
    with error('json_too_large'):
        db.put_site(key, 'print-room', 1, {'x': 'a' * (2 * 1024 * 1024)}, 'x')
    for invalid in ('', 'a' * 129, 'x\n', None, 3):
        with error('invalid_idempotency_key'):
            db.put_site(key, 'print-room', 1, {}, invalid)
    for invalid in ('', 'a' * 65, 'x\n', '../x', None, 3):
        with error('invalid_identifier'):
            db.site(key, invalid)


def test_immutable_records_and_corrupt_evidence(db, key, tmp_path):
    plan = db.plan(key, 'print-room', 1, {}, 'run', 5, lambda _: {})
    db.outcome(key, plan['plan_id'], {'held': False}, 'report')
    conn = sqlite3.connect(tmp_path / 'private.db')
    try:
        for table in ('plans', 'sites', 'outcomes'):
            for command in (f'DELETE FROM {table}', f"UPDATE {table} SET tenant='someone_else'"):
                with pytest.raises(sqlite3.IntegrityError, match='immutable evidence'):
                    conn.execute(command)
                conn.rollback()
        # Simulate accidental file corruption by bypassing the SQL change guard.
        conn.execute('DROP TRIGGER immutable_plans_UPDATE')
        conn.execute('UPDATE plans SET result=?', ('{"changed":true}',))
        conn.commit()
        with error('evidence_digest_mismatch'):
            db.get_plan(key, plan['plan_id'])
        with error('evidence_digest_mismatch'):
            db.plan(key, 'print-room', 1, {}, 'run', 5, lambda _: pytest.fail())
    finally:
        conn.close()


def test_operator_cap_change_preserves_active_and_completed_usage(db, key):
    db.plan(key, 'print-room', 1, {}, 'a', 20, lambda _: {})

    def during_inference(scene):
        with error('cap_below_commitments'):
            db.set_cap('pilot', 100, 59)
        updated = db.set_cap('pilot', 100, 60)
        assert updated['reserved_microusd'] == 40
        assert updated['remaining_microusd'] == 0
        return scene

    db.plan(key, 'print-room', 1, {}, 'b', 40, during_inference)
    with error('cap_changed'):
        db.set_cap('pilot', 100, 1000)
    with error('cap_below_commitments'):
        db.set_cap('pilot', 60, 59)
    assert db.set_cap('pilot', 60, 250)['remaining_microusd'] == 190
    assert db.usage(key)['spent_microusd'] == 60


def test_observation_expiry_rolls_back_new_charges_and_refuses_cached_results(db, key):
    def expired():
        raise ValueError('late')

    with pytest.raises(ValueError, match='late'):
        db.plan(key, 'print-room', 1, {}, 'observation', 100, lambda _: {}, before_commit=expired)
    assert db.usage(key)['remaining_microusd'] == 100
    assert db.usage(key)['plans'] == 0
    db.plan(key, 'print-room', 1, {}, 'observation', 100, lambda _: {})
    with pytest.raises(ValueError, match='late'):
        db.plan(key, 'print-room', 1, {}, 'observation', 100, lambda _: pytest.fail(), before_commit=expired)
    assert db.usage(key)['spent_microusd'] == 100
    assert db.usage(key)['plans'] == 1
