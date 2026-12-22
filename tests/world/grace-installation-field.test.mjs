import test from 'node:test';
import assert from 'node:assert/strict';
import { checks, planRooms, requirements, simulate } from '../../brainsnn-r3f-app/public/connect/installation/planner.mjs';
import { openField, acknowledgeField, approveField, recordField, photoSha256 }
  from '../../brainsnn-r3f-app/public/connect/installation/field.mjs';

const surveys = [
  { room: 31, dimensions: { ...requirements.M40 } },
  { room: 32, dimensions: { ...requirements.M30 } },
];
const plan = planRooms(surveys), { planId } = plan;
const acknowledgment = { planId, operator: 'Jo', dimensions: true, specs: true };
const approval = { planId, approver: 'Sam' };
const start = openField(plan), checked = acknowledgeField(start, acknowledgment);
const approved = approveField(checked, approval);
const records = plan.rows.map(({ room, model, sourceId }) => ({
  room, model, sourceId, planId, serial: 'unit-' + room, signoff: 'AJ',
  checks: Object.fromEntries(checks.map(key => [key, true])),
  photoSha256: photoSha256(Uint8Array.of(room)),
}));

test('a local record requires separate site checks and approval for an entered, resolved plan', () => {
  assert.throws(() => openField(simulate(4)), /simulation/);
  assert.throws(() => approveField(start, approval), /check first/);
  assert.throws(() => approveField(approved, approval), /already/);
  assert.throws(() => recordField(checked, records[0]), /approval/);
  for (const patch of [{ operator: '  ' }, { dimensions: false }, { specs: 1 }, { planId: 'old' }]) {
    assert.throws(() => acknowledgeField(start, { ...acknowledgment, ...patch }));
  }
  for (const unresolved of [planRooms(surveys, { budget: 44 }), planRooms([{ room: 31, dimensions: {} }])]) {
    assert.throws(() => acknowledgeField(openField({ ...unresolved, hold: '' }),
      { ...acknowledgment, planId: unresolved.planId }), /budget|Resolve/);
  }
  assert.equal(start.acknowledgment, null);
  assert.equal(checked.approval, null);
  assert.equal(approved.records.length, 0);
});

test('field evidence must match a room and plan with six explicit checks and one signed photo per unit', () => {
  for (const patch of [{ model: 'M30' }, { sourceId: 'other' }, { room: 33 }, { planId: 'old' },
    { photoSha256: 'z'.repeat(64) }, { signoff: ' ' }, { serial: '' }, { verified: true },
    ...checks.map(k => ({ checks: { ...records[0].checks, [k]: false } }))]) {
    assert.throws(() => recordField(approved, { ...records[0], ...patch }));
  }
  const first = recordField(approved, records[0]);
  assert.throws(() => recordField(first, records[0]), /already/);
  assert.throws(() => recordField(first, { ...records[1], serial: ' UNIT-31 ' }), /serial/);
  assert.throws(() => recordField(first, { ...records[1], photoSha256: records[0].photoSha256.toUpperCase() }), /photo/);
  const complete = recordField(first, records[1]);
  assert.equal(first.complete, false);
  assert.equal(complete.complete, true);
  assert.equal(complete.physicalValidated, false);
  assert.equal(complete.plan.counts.verified, 0);
  assert.deepEqual(openField(plan, JSON.parse(JSON.stringify(complete))), complete);
});

test('saved flags never authorize changes, forged totals are ignored and stale inputs invalidate records', () => {
  const saved = recordField(approved, records[0]);
  assert.equal(openField(plan, { ...saved, complete: true }).complete, false);
  assert.throws(() => openField(plan, { ...saved, approval: null }), /approval/);
  assert.throws(() => openField(planRooms(surveys, { budget: 7000 }), saved), /another plan/);
  const altered = structuredClone(saved);
  altered.plan.rows[0].dimensions.width++;
  assert.throws(() => recordField(altered, records[1]), /changed/);
  const tampered = structuredClone(saved);
  tampered.records[0].model = 'M30';
  assert.throws(() => openField(plan, tampered), /Wrong model/);
});

test('photo reference uses the bytes supplied and rejects an empty upload', () => {
  assert.equal(photoSha256(new TextEncoder().encode('abc')),
    'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
  assert.throws(() => photoSha256(new Uint8Array()));
});

test('field review binds the whole project specification, even when assignments are unchanged', () => {
  const specs = structuredClone(requirements);
  specs.M30.width--;
  const custom = planRooms(surveys, {}, specs);
  assert.deepEqual(custom.rows, plan.rows);
  assert.notEqual(custom.planId, planId);
  assert.throws(() => openField(custom, approved), /another plan/);
  const reviewed = acknowledgeField(openField(custom), { ...acknowledgment, planId: custom.planId });
  assert.deepEqual(reviewed.plan.specs, specs);
  const saved = JSON.parse(JSON.stringify(reviewed));
  assert.deepEqual(openField(saved.plan, saved), reviewed);
  saved.plan.specs.M30.width++;
  assert.throws(() => approveField(saved, { ...approval, planId: custom.planId }), /changed/);
});

test('phone span references follow one axis and cannot silently change after review', () => {
  const reading = {digest:'a'.repeat(64), source:'arkit-lidar', lengthMm:430.7, spreadMm:2};
  const row = {...surveys[0], spans:{width:reading}};
  const current = planRooms([row]);
  assert.deepEqual(openField(current).plan.rows[0].spans.width, reading);
  assert.throws(() => planRooms([row,{...row,room:32}]),/separate capture/);
  assert.throws(() => planRooms([{...row,dimensions:{...row.dimensions,width:436}}]),/phone reading/);
  assert.throws(() => planRooms([{...row,spans:{width:{...reading,source:'manual'}}}]),/phone reading/);
  const changed = planRooms([{...row,spans:{width:{...reading,digest:'b'.repeat(64)}}}]);
  assert.notEqual(changed.planId,current.planId);
  assert.throws(() => openField(changed,openField(current)),/another plan/);
});
