import assert from 'node:assert/strict';
import test from 'node:test';
import { exampleRoomStudy, planRoomStudy } from '../../brainsnn-r3f-app/public/connect/replay/room-study.mjs';
import { compareRoomSavings, roomDefaults, roomLimits } from '../../brainsnn-r3f-app/public/connect/replay/room-savings.mjs';

test('same reviewed steps, different hands, held time excluded from both estimates', () => {
  const study = exampleRoomStudy('limited');
  const comparison = compareRoomSavings(study);
  assert.deepEqual(comparison, compareRoomSavings(exampleRoomStudy('full')));
  const { runs, baselineHours, full, limited } = comparison;
  assert.equal(runs, 780);
  assert.equal(baselineHours, 130);
  assert.deepEqual(full.plan, exampleRoomStudy('full'));
  assert.deepEqual(limited.plan, study);
  assert.equal(full.share, 29 / 32);
  assert.equal(limited.share, 11 / 32);
  assert.equal(full.freedHours, 104.8125);
  assert.equal(full.capacityValue, 3144.375);
  assert.equal(full.cashAvoided, 1572.1875);
  assert.equal(full.remoteCost, 130);
  assert.equal(full.breakEvenFee, 1442.1875);
  assert.equal(full.net, 242.1875);
  assert.equal(limited.net, -304.6875);
});

test('no avoidable payroll, extra review and billable remote help can each erase savings', () => {
  const compare = patch => compareRoomSavings(exampleRoomStudy(), { ...roomDefaults, ...patch }).full;
  const timeOnly = compare({ cashPercent: 0 });
  assert.ok(timeOnly.freedHours > 0);
  assert.equal(timeOnly.net, -1330);
  const extra = compare({ review: 10, cashPercent: 0 });
  assert.equal(extra.freedHours, 0);
  assert.equal(extra.extraHours, 12.1875);
  assert.equal(extra.extraCost, 365.625);
  assert.equal(extra.net, -1695.625);
  assert.equal(compare({ remote: 0 }).net, 372.1875);
  assert.equal(compare({ remote: 1 }).net, -147.8125);
  assert.equal(compare({ fullFee: timeOnly.fee + 242.1875 }).net, 0);
});

test('no credit or per-run help on an empty schedule or a fully held room, fees persist', () => {
  for (const [condition, patch] of [['occupied', {}], ['blocked', {}], ['clear', { days: 0 }], ['clear', { daily: 0 }]]) {
    const result = compareRoomSavings(exampleRoomStudy('full', condition), { ...roomDefaults, ...patch });
    for (const row of [result.full, result.limited]) {
      assert.equal(row.modeledRuns, 0);
      assert.equal(row.freedHours, 0);
      assert.equal(row.extraHours, 0);
      assert.equal(row.remoteCost, 0);
      assert.equal(row.net, -row.fee);
    }
  }
});

test('a reviewed local clip keeps personal holds and uses the demonstrated duration of each action', () => {
  const trace = exampleRoomStudy().steps[0].trace;
  const steps = [
    { skill: 'waste', startMs: 0, endMs: 1000, trace },
    { skill: 'personal', startMs: 1000, endMs: 2000, trace },
    { skill: 'supplies', startMs: 2000, endMs: 5000, trace },
  ];
  const local = planRoomStudy({ source: 'local-video', profile: 'full', condition: 'clear', durationMs: 5000, steps });
  const { full, limited } = compareRoomSavings(local);
  for (const row of [full, limited]) {
    assert.equal(row.share, 0.2);
    assert.equal(row.freedHours, 13);
    assert.equal(row.plan.steps[2].reason, 'check-area');
    assert.equal(row.plan.hardwareAuthorized, false);
  }
  local.steps[2].status = 'simulated';
  assert.throws(() => compareRoomSavings(local), /Invalid room lesson/);
});

test('one unit can only cover whole runs within each workday', () => {
  const { full, limited, runs } = compareRoomSavings(exampleRoomStudy(),
    { ...roomDefaults, minutes: 16, daily: 200, days: 2, review: 0, remote: 1, remoteRate: 60 });
  assert.equal(runs, 400);
  // 17.4 and 8.25 minutes of modeled handling per run.
  assert.equal(full.maxDaily, 82);
  assert.equal(limited.maxDaily, 174);
  for (const row of [full, limited]) {
    assert.equal(row.modeledRuns, row.maxDaily * 2);
    assert.equal(row.freedHours, 16 * row.share * row.modeledRuns / 60);
    assert.equal(row.remoteCost, row.modeledRuns);
  }
});

test('invalid costs, volumes and missing assumptions cannot silently turn into savings', () => {
  const sample = exampleRoomStudy();
  for (const [key, [low, high]] of Object.entries(roomLimits)) {
    for (const bad of [low - 1, high + 1, NaN, Infinity, '', null, undefined]) {
      assert.throws(() => compareRoomSavings(sample, { ...roomDefaults, [key]: bad }), RangeError);
    }
  }
  for (const patch of [{ daily: 3.1 }, { days: 4.5 }, { price: 0 }]) {
    assert.throws(() => compareRoomSavings(sample, { ...roomDefaults, ...patch }), RangeError);
  }
});
