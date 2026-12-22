import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runGrace } from '../../brainsnn-r3f-app/public/connect/replay/grace.mjs';
import { runHotelSensorTrials } from '../../brainsnn-r3f-app/public/connect/replay/sensor-trial.mjs';

test('Grace exercises the same hotel goal twice, with and without the obstacle-map prior', () => {
  const plan = runGrace();
  const completed = [];
  const report = runHotelSensorTrials(plan.config, {progress:n=>completed.push(n)});
  assert.equal(report.planId,plan.id);
  assert.equal(report.receiptId,plan.receipt.receiptId);
  assert.deepEqual(completed,[1,2]);
  assert.equal(report.simulationOnly,true);
  assert.equal(report.physicalValidated,false);
  assert.equal(report.hardwareCommands,false);
  assert.deepEqual(report.scenario.body,{width:.58,depth:.72,speed:.5,margin:.15,height:.9,maxYawRate:1.2});
  assert.deepEqual(report.runs.map(run=>run.prior),[true,false]);
  for (const run of report.runs) {
    assert.equal(run.outcome,'reached');
    assert.deepEqual(run.start,plan.site.world.start);
    assert.deepEqual(run.goal,plan.site.goal);
    assert.ok(run.blockedPathReplans >= 1);
    assert.ok(run.minClearance > 0);
    assert.ok(run.distance > run.referenceDistance);
    assert.deepEqual(run.trace[0],{t:0,...run.start});
    assert.equal(run.trace.at(-1).t,run.seconds);
    assert.ok(run.trace.every((point,i)=>i===0 || point.t>run.trace[i-1].t));
  }
});

test('a new crate creates a real sensor return, replan and different simulated outcomes', () => {
  const {runs} = runHotelSensorTrials({}, {dropCrate:true});
  assert.deepEqual(runs.map(run=>run.outcome),['no-route','reached']);
  for (const run of runs) {
    const {crate} = run;
    assert.equal(crate.dropped,true);
    assert.equal(crate.firstReturnAt,4.2);
    assert.equal(crate.replannedAt,4.3);
    assert.equal(crate.pathAffected,true);
    assert.equal(crate.sensor,'depth-front');
    assert.ok(run.events.some(event=>event.type==='crate-drop'));
  }
});

test('sensor trials retain changed robot settings and never start with unknown or held signals', () => {
  const report=runHotelSensorTrials({cart:'clear',speed:.4,margin:.25});
  assert.equal(report.scenario.body.speed,.4);
  assert.equal(report.scenario.body.margin,.25);
  assert.equal(report.scenario.cart,'clear');
  assert.ok(report.runs.every(run=>run.crate===null));
  for (const config of [{cart:'unknown'},{fault:'stop'},{fault:'blackout'},{width:5}]) {
    assert.throws(()=>runHotelSensorTrials(config),/Restore the hotel conditions/);
  }
});
