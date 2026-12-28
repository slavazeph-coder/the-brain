import test from 'node:test';
import assert from 'node:assert/strict';
import { compare, defaults, profiles, simulate } from '../../public/pallet-study/engine.mjs';

const close = (a, b) => assert.ok(Math.abs(a - b) < 1e-7, `${a} ≠ ${b}`);
const [agilox, seegrid, visionnav] = profiles;

test('same scenario replays exactly and caps deliveries at requested demand', () => {
  const rows = compare({ moves: 5 });
  assert.deepEqual(rows, compare({ moves: 5 }));
  assert.equal(rows.length, 12);
  assert.equal(new Set(rows.map(r => r.profile.id + r.size)).size, 12);
  for (const row of rows) {
    assert.equal(row.completed, 5);
    assert.equal(row.unmet, 0);
    assert.equal(row.perHour, 5 / 8);
    assert.equal(row.paybackMonths, null);
    assert.ok(row.net3yrUsd < 0);
  }
});

test('one complete cycle has pickup, loaded travel, drop and empty travel', () => {
  const r = simulate({ moves: 1, downtimePct: 0 }, agilox);
  assert.deepEqual(r.events.map(e => e.phase), [
    'pickup', 'loaded', 'loaded', 'loaded', 'drop', 'return', 'return', 'return',
  ]);
  close(r.outboundSec, 60);
  close(r.returnSec, 60 / 1.15);
  close(r.events.at(-1).end, 22 + 60 + 18 + 60 / 1.15);
  assert.equal(r.events.find(e => e.phase === 'loaded').loaded, true);
  assert.equal(r.events.at(-1).loaded, false);
  assert.equal(r.events.at(-1).to, 0);
  close(simulate({}, { ...agilox, speedMps: 1.4 }).returnSec, 60 / 1.4);
});

test('time is conserved, with one truck per shared resource and one delivery per completed move', () => {
  for (const scenario of [
    { distanceM: 180, moves: 350, shiftHours: 6, downtimePct: 17 },
    { distanceM: 15, moves: 1600, shiftHours: 11, downtimePct: 50 },
    { distanceM: 127, moves: 113, shiftHours: 4, downtimePct: 0 },
    { distanceM: 1, moves: 1, shiftHours: 1, downtimePct: 100 },
    { distanceM: 509, moves: 180, shiftHours: 7, downtimePct: 87 },
    { distanceM: 46, moves: 191, shiftHours: 1, downtimePct: 80 },
  ]) {
    for (const r of compare(scenario)) {
      const trucks = Array.from({ length: r.size }, () => ({ free: 0, at: 0 }));
      const last = {};
      const drops = [];
      let wait = 0, charge = 0, stop = 0;
      for (const e of r.events) {
        assert.ok(e.start >= 0 && e.start < e.end && e.end <= scenario.shiftHours * 3600 + 1e-7);
        const t = trucks[e.truck];
        assert.ok(e.start >= t.free - 1e-7);
        close(t.at, e.from);
        t.free = e.end;
        t.at = e.to;
        if (e.resource && e.phase !== 'wait') {
          assert.ok(e.start >= (last[e.resource] || 0) - 1e-7, `overlap in ${e.resource}`);
          last[e.resource] = e.end;
        }
        if (e.phase === 'drop' && e.finished) drops.push(e.move);
        if (e.phase === 'wait') wait += e.end - e.start;
        if (e.phase === 'charge') charge += e.end - e.start;
        if (e.phase === 'downtime') stop += e.end - e.start;
      }
      assert.equal(r.completed + r.unmet, scenario.moves);
      assert.equal(r.completed, drops.length);
      assert.equal(new Set(drops).size, r.completed);
      close(wait, r.waitSec);
      close(charge, r.chargeSec);
      close(stop, r.downtimeSec);
      close(stop, scenario.shiftHours * 3600 * scenario.downtimePct / 100 * r.size);
    }
  }
});

test('queue congestion, one charger and maintenance have measured throughput costs', () => {
  const input = { moves: 1800, distanceM: 240, shiftHours: 12, downtimePct: 0 };
  const a = simulate(input, agilox, 1);
  const b = simulate(input, agilox, 4);
  assert.ok(a.completed > 0 && b.completed > a.completed && b.completed < 4 * a.completed);
  assert.ok(b.events.some(e => e.phase === 'wait' && e.resource === 'zone'));
  assert.equal(a.waitSec, 0);
  const c = simulate(input, { ...agilox, runtimeHours: 0.5, chargeMin: 120 }, 4);
  assert.ok(c.chargeSec > 0 && c.completed < b.completed);
  assert.ok(c.events.some(e => e.phase === 'wait' && e.resource === 'charger'));
  assert.ok(simulate({ ...input, downtimePct: 50 }, agilox, 4).completed < b.completed);
  assert.equal(simulate({ ...input, downtimePct: 100 }, agilox, 4).completed, 0);
});

test('mid-shift stop does not double-count drops and a partial drop earns no credit', () => {
  // 100 s to finish the drop. A stop after 95 s divides the drop into two pieces.
  const paused = simulate({ moves: 1, shiftHours: 1, downtimePct: 100 * (1 - 190 / 3600) }, agilox);
  assert.equal(paused.events.filter(e => e.phase === 'drop').length, 2);
  assert.equal(paused.completed, 1);
  assert.equal(paused.events.filter(e => e.phase === 'drop' && e.finished).length, 1);
  const clipped = simulate({ moves: 1, shiftHours: 1, downtimePct: 97.5 }, agilox);
  assert.equal(clipped.events.at(-1).phase, 'drop');
  assert.equal(clipped.events.at(-1).finished, false);
  assert.equal(clipped.completed, 0);
  close(clipped.fallbackUsd, clipped.manualUsd);
});

test('unserved moves retain full labor, oversight applies only to completed work', () => {
  const r = simulate({ moves: 700, manualSec: 180, laborUsd: 40, shiftsYear: 200, oversightPct: 25 }, agilox);
  assert.ok(r.unmet > 0 && r.completed > 0);
  close(r.manualUsd, 700 * 400);
  close(r.fallbackUsd, r.unmet * 400);
  close(r.oversightUsd, r.completed * 100);
  close(r.retainedUsd, r.completed * 90);
  close(r.freedHours, r.completed * 7.5);
  close(r.recoverableHours, r.completed * 5.25);
  close(r.annualUsd, r.fallbackUsd + r.oversightUsd + r.retainedUsd + agilox.annualUsd);
  close(r.savingsUsd, r.manualUsd - r.annualUsd);
  close(r.capexUsd, defaults.setupUsd + agilox.priceUsd);
  close(r.net3yrUsd, 3 * r.savingsUsd - r.capexUsd);
  close(r.paybackMonths, 12 * r.capexUsd / r.savingsUsd);
  const noSavings = simulate({ oversightPct: 100 });
  assert.equal(noSavings.paybackMonths, null);
  close(noSavings.savingsUsd, -agilox.annualUsd);
});

test('assumption edits affect economics and ordering, without mutating base profiles', () => {
  const rows = compare();
  assert.equal(rows[0].profile.id, 'visionnav');
  assert.equal(rows[0].size, 1);
  assert.equal(rows[0].savingsUsd, 37540);
  assert.equal(rows[0].manualUsd, 72000);
  assert.equal(rows[0].annualUsd, 34460);
  assert.equal(rows[0].retainedUsd, 18360);
  assert.equal(rows[0].freedHours, 1912.5);
  assert.equal(rows[0].recoverableHours, 1338.75);
  assert.equal(rows[0].net3yrUsd, 36620);
  const partial = rows.find(r => r.unmet);
  assert.ok(partial.net3yrUsd > rows[0].net3yrUsd);
  const custom = compare({}, [agilox, seegrid, { ...visionnav, priceUsd: 200000 }]);
  assert.equal(custom[0].profile.id, 'seegrid');
  assert.equal(visionnav.priceUsd, 64000);
  assert.equal(compare({}, [agilox], 2).length, 2);
});

test('capacity and battery exclusions cannot silently claim savings', () => {
  assert.equal(simulate({ loadKg: 1500 }, agilox).eligible, true);
  const blocked = simulate({ loadKg: 1501 }, { ...agilox, capacityKg: 3000 });
  assert.equal(blocked.eligible, false);
  assert.ok(blocked.reason.includes('1500'));
  assert.deepEqual(blocked.events, []);
  assert.equal(blocked.paybackMonths, null);
  assert.equal(blocked.unmet, defaults.moves);
  const heavy = compare({ loadKg: 1600 });
  assert.equal(heavy[0].profile.id, 'visionnav');
  assert.equal(heavy.filter(r => r.eligible).length, 4);
  assert.ok(compare({ loadKg: 2001 }).every(r => !r.eligible));
  const battery = simulate({ distanceM: 1000 }, { ...agilox, runtimeHours: 0.5, speedMps: 0.1 });
  assert.match(battery.reason, /battery/);
});

test('invalid or unsafe input values are rejected before simulation', () => {
  for (const invalid of [{ distanceM: -1 }, { moves: 1.1 }, { moves: 2001 }, { laborUsd: NaN },
    { shiftsYear: Infinity }, { shiftHours: 24, shiftsYear: 367 }, { recoverablePct: 101 }, { downtimePct: 101 }, { shiftHours: '8' }, { manualSec: 0 }]) {
    assert.throws(() => simulate(invalid), RangeError);
  }
  for (const invalid of [{ priceUsd: -1 }, { speedMps: 1.5, maxSpeedMps: 5 }, { id: 'unknown' }]) {
    assert.throws(() => simulate({}, { ...agilox, ...invalid }), RangeError);
  }
  for (const size of [0, 1.5, 5]) assert.throws(() => compare({}, profiles, size), RangeError);
});


test('only labor convertible to cash reduces spending and zero-cost scenarios have no false payback', () => {
  const keep = simulate({ recoverablePct: 0 }, visionnav);
  assert.equal(keep.savingsUsd, -visionnav.annualUsd);
  assert.equal(keep.recoverableHours, 0);
  assert.equal(keep.paybackMonths, null);
  assert.ok(keep.freedHours > 0);
  const all = simulate({ recoverablePct: 100 }, visionnav);
  assert.equal(all.retainedUsd, 0);
  assert.equal(all.savingsUsd, 55900);
  const noLabor = simulate({ laborUsd: 0 }, { ...visionnav, annualUsd: 0 });
  assert.ok(noLabor.freedHours > 0);
  assert.equal(noLabor.savingsUsd, 0);
  assert.equal(noLabor.paybackMonths, null);
  assert.doesNotThrow(() => simulate({ shiftHours: 24, shiftsYear: 366 }));
});
