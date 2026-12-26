import test from 'node:test';
import assert from 'node:assert/strict';
import {checkTracking} from '../../brainsnn-r3f-app/public/connect/replay/task-navigation.mjs';
import {compareTaskTrials} from '../../brainsnn-r3f-app/public/connect/replay/task-trials.mjs';
import {runGrace} from '../../brainsnn-r3f-app/public/connect/replay/grace.mjs';

const sample = {source:'sample',task:'linen',startSec:0,handoffSec:70,endSec:120,
  durationSec:120,reviewed:true,sha256:null,phases:[]};
test('Pure pursuit follows the individual hotel paths and leaves the signed-off input unchanged',()=>{
  const report=compareTaskTrials(runGrace(),sample);
  const before=JSON.stringify(report);
  for (const row of report.rows) {
    const {outcome,minClearance,trace}=checkTracking(row,.8);
    assert.equal(outcome,'arrived');
    assert.ok(minClearance>=row.marginM);
    assert.deepEqual(trace[0],row.route[0]);
    assert.ok(Math.hypot(trace.at(-1).x-row.route.at(-1).x,trace.at(-1).z-row.route.at(-1).z)<=.08);
  }
  assert.equal(JSON.stringify(report),before);
});
test('Tracking refuses absent routes, keeps the lookahead bounded and stops at added obstructions',()=>{
  const row=compareTaskTrials(runGrace(),sample).rows[0];
  assert.throws(()=>checkTracking({...row,route:null},.3));
  assert.throws(()=>checkTracking(row,0));
  const result=checkTracking({...row,obstacles:[{kind:'obstacle',x:3,z:6,w:1,d:2}]},.8);
  assert.equal(result.outcome,'stop');
  assert.ok(result.trace.at(-1).x<3 && result.minClearance<row.marginM);
});
