import test from 'node:test';
import assert from 'node:assert/strict';
import { defaults, requirements, phonePreview, planRooms, reviewSampleProofs, simulate }
  from '../../brainsnn-r3f-app/public/connect/installation/planner.mjs';

const room = (n, fields = {}) => ({ room: n, dimensions: { ...requirements.M40, ...fields } });

test('one hundred reproducible room surveys, seven clearances and four targeted follow-ups', () => {
  const first = simulate(), after = simulate(1);
  assert.deepEqual(first.counts, { direct: 74, stock: 16, modify: 6, recheck: 4, verified: 0 });
  assert.equal(new Set(first.rows.map(r => r.room)).size, 100);
  assert.equal(new Set(first.rows.map(r => JSON.stringify(r.dimensions))).size, 100);
  assert.equal(first.canApprove, false);
  assert.equal(first.approved, false);
  assert.equal(first.planId, simulate().planId);
  assert.notEqual(first.planId, after.planId);
  assert.deepEqual(after.counts, { direct: 78, stock: 16, modify: 6, recheck: 0, verified: 0 });
  assert.deepEqual(first.rows.filter(r => r.missing.length).map(r => [r.room, ...r.missing]),
    [[304, 'vent'], [604, 'swing'], [904, 'depth'], [1204, 'route']]);
  for (const [i, row] of after.rows.entries()) {
    const before = first.rows[i];
    const changed = Object.keys(row.dimensions).filter(k => before.dimensions[k] !== row.dimensions[k]);
    assert.deepEqual(changed, before.missing);
    assert.equal(row.sourceId !== before.sourceId, changed.length > 0);
    assert.equal(row.alternatives.length, 3);
    assert.ok(row.alternatives.some(a => a.action === row.action && a.feasible));
    assert.ok(row.issue && row.reason);
    if (row.action !== 'modify') {
      for (const [k, min] of Object.entries(requirements[row.model])) assert.ok(row.dimensions[k] >= min);
    }
  }
  assert.equal(after.cost, 16 * defaults.moveCost + 6 * defaults.modifyCost);
  assert.equal(after.savings, 9680);
  assert.equal(after.baseline, 14300);
  assert.equal(after.hours, 26);
  assert.equal(after.baselineHours, 66);
  assert.equal(after.canApprove, true);
});

test('scarce stock goes first to rooms with no quoted cabinet solution, independent of input order', () => {
  const cases = [room(1, { width: 420 }), room(2, { service: 560 }), room(3, { route: 530 })];
  const a = planRooms(cases, { stock: 2 });
  assert.deepEqual(a.rows.map(r => r.action), ['modify', 'stock', 'stock']);
  assert.equal(new Set(a.rows.filter(r => r.stockId).map(r => r.stockId)).size, 2);
  assert.equal(a.planId, planRooms([...cases].reverse(), { stock: 2 }).planId);
  const b = planRooms(cases, { stock: 1 });
  assert.deepEqual(b.rows.map(r => r.action), ['modify', 'stock', 'recheck']);
  assert.match(b.rows[2].problem, /spare/);
  assert.ok(b.hold);
  assert.equal(planRooms([cases[0]], { moveCost: 700 }).rows[0].action, 'modify');
  assert.equal(planRooms([cases[0]], { moveCost: 650 }).rows[0].action, 'stock');
  assert.equal(planRooms([room(4, { width: 25 })]).rows[0].action, 'recheck');
});

test('opening, swing, access and service clearances are inclusive and missing dimensions always hold', () => {
  for (const k of Object.keys(requirements.M40)) {
    const min = requirements.M40[k];
    assert.equal(planRooms([room(42, { [k]: min })]).rows[0].action, 'direct');
    assert.equal(planRooms([room(42, { [k]: min - 1 })]).rows[0].action, 'stock');
    for (const n of [null, undefined]) {
      const row = planRooms([room(42, { [k]: n })]).rows[0];
      assert.equal(row.action, 'recheck');
      assert.deepEqual(row.missing, [k]);
    }
  }
  const field = planRooms([room(42)]);
  assert.equal(field.approved, false);
  assert.equal(field.canApprove, false);
  assert.equal(field.physicalValidated, false);
  assert.equal(field.rows[0].verified, false);
  assert.equal(field.hardwareCommands, false);
});

test('bad dimensions, bypass fields and unbounded plans are rejected', () => {
  for (const r of [null, [], new Array(3), [room(0)], [room(1), room(1)], [room('1')],
    [{ room: 1 }], [{ ...room(1), sourceId: '   ' }], [{ ...room(1), verified: true }],
    [room(1, { width: NaN })], [room(1, { height: -1 })], [room(1, { swing: Infinity })],
    [room(1, { vent: 1.1 })], [room(1, { route: 20001 })], [room(1, { extra: null })],
    Array.from({ length: 201 }, (_, i) => room(i + 1))]) assert.throws(() => planRooms(r));
  for (const o of [{ approved: true }, { moveCost: 2.5 }, { budget: -1 }, { stock: 201 },
    { modifyCost: '600' }, { budget: NaN }, null]) assert.throws(() => simulate(2, o));
  for (const s of [1.1, true, -1, 5]) assert.throws(() => simulate(s));
});

test('approval is bound to a fully specified sample within budget', () => {
  for (const options of [{ budget: 4619 }, { stock: 0, budget: 100000 }]) {
    const unresolved = simulate(4, options);
    assert.equal(unresolved.stage, 1);
    assert.ok(unresolved.hold);
    assert.equal(unresolved.approved, false);
    assert.equal(unresolved.counts.verified, 0);
    assert.ok(unresolved.rows.every(r => !r.proof));
    assert.throws(() => reviewSampleProofs(options, unresolved.planId, []), /Approve/);
  }
  const ok = simulate(2, { budget: 4620 });
  assert.equal(ok.approved, true);
  assert.equal(ok.counts.verified, 0);
  assert.notEqual(ok.planId, simulate(2).planId);
  assert.throws(() => reviewSampleProofs({}, ok.planId, []), /changed/);
});

test('sample verification catches wrong model and preserves both attempts through sign-off', () => {
  const first = simulate(3), corrected = simulate(4);
  assert.equal(first.counts.verified, 99);
  assert.match(first.hold, /1208.*Wrong model/);
  const fixed = corrected.rows.find(r => r.room === 1208);
  assert.equal(fixed.attempts.length, 2);
  assert.equal(fixed.attempts[0].proof.model, 'M30');
  assert.equal(fixed.attempts[0].verified, false);
  assert.equal(fixed.proof.model, 'M40');
  assert.ok(fixed.proof.signoff);
  assert.notEqual(fixed.attempts[0].proof.photoId, fixed.proof.photoId);
  assert.equal(corrected.counts.verified, 100);
  assert.equal(corrected.simulationOnly, true);
  assert.equal(corrected.physicalValidated, false);
  assert.deepEqual(corrected.audit.filter(a => a.event === 'sample-inspection').map(a => a.verified), [99, 100]);
});

test('inspection failures block room closeout, including stale evidence and reused photos', () => {
  const { planId, rows } = simulate(4);
  const proof = rows.map(row => row.proof);
  const review = records => reviewSampleProofs({}, planId, records);
  assert.equal(review(proof).counts.verified, 100);
  assert.throws(() => review([proof[0], proof[0]]), /one proof/);
  assert.throws(() => review([{ ...proof[0], room: 1 }]), /known room/);
  assert.equal(review(proof.slice(1)).counts.verified, 99);
  for (const patch of [{ model: 'M30' }, { serial: 'wrong' }, { checks: {} }, { photoId: '' },
    { sourceId: 'wrong' }, { signoff: ' ' }, { planId: 'old' },
    ...Object.keys(proof[0].checks).map(k => ({ checks: { ...proof[0].checks, [k]: false } }))]) {
    assert.equal(review([{ ...proof[0], ...patch }, ...proof.slice(1)]).counts.verified, 99);
  }
  assert.equal(review([{ ...proof[0], photoId: proof[1].photoId }, ...proof.slice(1)]).counts.verified, 98);
});

test('raw two-pass iPhone evidence remains an isolated width estimate', () => {
  function sample(x, time) {
    return { point: [x,0,0], camera: [x + (time > 2 ? .4 : 0),0,1], time, tracking: 'normal', depthResidualM: .005 };
  }
  const raw = { schema: 'brainsnn.phone-span.v1', source: 'arkit-lidar', units: 'm', metricVerified: false,
    sessionId: '46d7750e-7461-4932-97e4-eeae3bf30645',
    passes: [{ a: sample(0,1), b: sample(.414,2) }, { a: sample(0,3), b: sample(.416,4) }] };
  const result = phonePreview(raw);
  assert.equal(result.metricVerified, false);
  assert.equal(result.widthMm, 415);
  assert.equal(result.spreadMm, 2);
  assert.match(result.message, /M30.*independently/);
  assert.ok(!JSON.stringify(result).includes(raw.sessionId));
  assert.throws(() => phonePreview({ ...raw, metricVerified: true }));
  raw.passes[1].b.point[0] = .5;
  assert.throws(() => phonePreview(raw));
});

test('project minima apply to each clearance, are snapshotted, and leave the hotel unchanged', () => {
  const before = simulate().planId;
  for (const key of Object.keys(requirements.M40)) {
    const specs = structuredClone(requirements);
    specs.M40[key] += 2;
    const entered = planRooms([room(42)], {}, specs);
    assert.equal(entered.rows[0].action, 'stock');
    assert.match(entered.rows[0].issue, /2 mm short/);
    specs.M30[key] = specs.M40[key];
    assert.equal(entered.specs.M30[key], requirements.M30[key]);
    assert.throws(() => { entered.specs.M30[key] = 1; });
    const revised = planRooms([room(42)], {}, specs);
    assert.notEqual(entered.planId, revised.planId);
    assert.equal(revised.rows[0].action, ['service', 'route'].includes(key) ? 'recheck' : 'modify');
    assert.match(revised.rows[0].alternatives[1].reason, /2 mm short/);
  }
  assert.equal(before, simulate().planId);
  assert.equal(planRooms([room(42)]).planId, planRooms([room(42)], {},
    { M30: requirements.M30, M40: requirements.M40 }).planId);
  assert.throws(() => simulate(0, { specs: requirements }));
});

test('project minima require exactly two complete models and ordered whole millimetres', () => {
  const exercise = specs => planRooms([room(1)], {}, specs);
  for (const specs of [null, {}, [], { M40: requirements.M40 }, { ...requirements, extra: {} },
    { ...requirements, M30: { ...requirements.M30, extra: 1 } }]) assert.throws(() => exercise(specs));
  for (const model of ['M30', 'M40']) {
    for (const n of [0, -4, 20001, '400', NaN, Infinity, undefined, null, 418.1]) {
      assert.throws(() => exercise({ ...requirements, [model]: { ...requirements[model], width: n } }));
    }
  }
  assert.throws(() => exercise({ ...requirements, M30: { ...requirements.M30, vent: 51 } }), /cannot exceed/);
  exercise({ M40: { ...requirements.M40, width: 20000 }, M30: { ...requirements.M30, width: 1 } });
});

test('direct fits cannot claim an already allocated spare', () => {
  const a = planRooms([room(1)],{stock:0});
  assert.equal(a.rows[0].alternatives[1].feasible,false);
  const b = planRooms([room(1),room(2,{width:410})],{stock:1});
  assert.equal(b.rows[0].alternatives[1].feasible,false);
  assert.equal(b.rows[1].stockId,'M30-1');
});
