import test from 'node:test';
import assert from 'node:assert/strict';
import {readCheckedReport} from '../../brainsnn-r3f-app/public/world/slamer-review.mjs';

function sample() {
  const mapped = {id:'supplied', status:'mapped', reason:null, intrinsicsPreparedPx:[370,370,319.5,215.5],
    mappingFramesRegistered:29, mappingFrames:29, mapPoints:1200, scoredViews:3, requestedViews:3,
    worstP90Px:2, temporalStatus:'consistent'};
  return {schema:'brainsnn.slamer-checked.v1', captureSha256:'e'.repeat(64), status:'review', reasons:[],
    attempts:[mapped], selected:'supplied', temporal:{status:'consistent', checkedPairs:28, conflictingPairs:0},
    checks:{status:'passed', floorTiltDeg:0, spanErrorM:.009, measurements:{referenceBasis:'synthetic-fixture'}}};
}

test('checked report preserves the authored basis, hold reasons and missing scores', () => {
  const r = sample();
  assert.equal(readCheckedReport(r).checks.measurements.referenceBasis, 'synthetic-fixture');
  r.status = 'held';
  r.reasons.push('No supported map');
  r.selected = r.temporal = r.checks = null;
  Object.assign(r.attempts[0],{status:'refused', reason:'Lens unsupported', scoredViews:0, worstP90Px:null,
    intrinsicsPreparedPx:null, mappingFramesRegistered:0, mapPoints:0, temporalStatus:null});
  assert.deepEqual(readCheckedReport(r), r);
});

test('malformed summaries and contradictory review outcomes cannot present as ready', () => {
  for (const corrupt of [
    r => r.schema = 'other', r => r.captureSha256 = 'wrong', r => r.selected = 'estimated',
    r => r.attempts.push({...r.attempts[0]}), r => r.attempts[0].id = 'constructor',
    r => r.attempts[0].worstP90Px = Infinity, r => r.attempts[0].scoredViews = 1,
    r => r.attempts[0].worstP90Px = 10.01, r => r.attempts[0].mappingFramesRegistered = 26,
    r => r.attempts[0].scoredViews = r.attempts[0].requestedViews = 2,
    r => r.checks.spanErrorM = .03001, r => r.checks.floorTiltDeg = 2.001, r => r.checks.measurements = null,
    r => r.captureConsistency = {status:'folded'}, r => r.contactSheet = {sha256:'not a checksum'},
    r => r.attempts[0].mappingFramesRegistered = 30, r => r.attempts[0].intrinsicsPreparedPx[0] = 0,
    r => r.checks.floorTiltDeg = -1, r => r.checks.status = 'held', r => r.checks = null,
    r => r.reasons = ['On hold'], r => r.temporal.conflictingPairs = 1, r => r.temporal.conflictingRevisits = 2,
    r => r.checks.measurements.referenceBasis = 'survey',
  ]) {
    const r = sample();
    corrupt(r);
    assert.throws(() => readCheckedReport(r), String(corrupt));
  }
});
