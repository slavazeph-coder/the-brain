import test from 'node:test';
import assert from 'node:assert/strict';
import { runGrace, hotelSite } from '../../brainsnn-r3f-app/public/connect/replay/grace.mjs';
import { reviewFile } from '../../brainsnn-r3f-app/public/connect/replay/workflow.mjs';
import { compareTaskTrials, reviewedTiming, verifyTaskTrial } from '../../brainsnn-r3f-app/public/connect/replay/task-trials.mjs';
import { simulateTaskShift } from '../../brainsnn-r3f-app/public/continuity/workforce.mjs';
import { spatialEngineHash as hash } from '../../brainsnn-r3f-app/public/world/spatial-engine.mjs';

const plan = runGrace();
const sample = {
  source:'sample', task:'linen', reviewed:true, durationSec:120, startSec:0, handoffSec:70, endSec:120,
  sha256:null, phases:[],
};
const video = {
  ...sample, source:'video', task:'towels', sha256:'b'.repeat(64), durationSec:135, startSec:5, handoffSec:75, endSec:125,
  phases:[
    {kind:'motion',startSec:0,endSec:72}, {kind:'pause',startSec:72,endSec:78}, {kind:'motion',startSec:78,endSec:135},
  ],
};

test('Grace compares two distinct route receipts without manufacturing a price advantage', () => {
  const before = hash(plan);
  const report = compareTaskTrials(plan,sample);
  const {id, ...body} = report;
  assert.equal(id, 'task_' + hash(body));
  assert.equal(report.principal, 'Grace');
  assert.equal(report.simulationOnly, true);
  assert.equal(report.hardwareCommands, false);
  assert.equal(report.executionAllowed, false);
  assert.equal(report.physicalValidated, false);
  assert.equal(report.approval, 'fresh-review-required');
  assert.equal(report.planId,plan.id);
  assert.equal(report.receiptId,plan.receipt.receiptId);
  assert.equal(report.tied,true);
  assert.equal(report.recommended,null);
  assert.deepEqual(report.manual, {
    secondsPerTrip:120, elapsedMinutes:23.17, onTime:true, staffHoursMonthly:72, shiftCostUsd:24, costMonthlyUsd:2160,
  });
  assert.deepEqual(report.rows.map(r=>r.model), ['BUTLERBOT W3','FlashBot Max']);
  assert.equal(new Set([plan.id,...report.rows.map(r=>r.planId)]).size,3);
  assert.equal(new Set([report.receiptId,...report.rows.map(r=>r.receiptId)]).size,3);
  for (const row of report.rows) {
    assert.equal(row.status,'review');
    assert.equal(row.completed,24);
    assert.equal(row.elapsedMinutes,27.2);
    assert.ok(row.route.length > 2 && row.obstacles.length > 2);
    assert.deepEqual(row.route[0],plan.site.world.start);
    assert.deepEqual(row.route.at(-1),plan.site.goal);
    assert.equal(row.staffHoursMonthly,14.4);
    assert.equal(row.hoursSavedMonthly,57.6);
    assert.equal(row.staffValueMonthlyUsd,1728);
    assert.equal(row.realizableMonthlyUsd,864);
    assert.equal(row.robotMonthlyUsd,252.28);
    assert.equal(row.costMonthlyUsd,1548.28);
    assert.equal(row.netMonthlyUsd,611.72);
    assert.equal(row.firstYearNetUsd,7340.64);
  }
  assert.equal(hash(plan),before);
});

test('tight passage disqualifies one footprint and never treats a blocked route as free', () => {
  const report = compareTaskTrials(plan,video,{scenario:'tight-passage'});
  const [fits, blocked] = report.rows;
  assert.equal(report.recommended,'Keenon');
  assert.equal(fits.status,'review');
  assert.equal(blocked.status,'hold');
  assert.equal(blocked.brand,'Pudu');
  assert.deepEqual(blocked.obstacles,fits.obstacles);
  for (const key of ['route','distanceM','completed','elapsedMinutes','staffHoursMonthly','shiftCostUsd',
    'hoursSavedMonthly','costMonthlyUsd','netMonthlyUsd','paybackMonths','firstYearNetUsd']) {
    assert.equal(blocked[key],null);
  }
});

test('timed staff delivery is measured at handoff, while payroll and repeated trips include the return', () => {
  const single = runGrace({trips:1,targetMinutes:5,budget:100});
  const {manual,rows} = compareTaskTrials(single,video,{guests:0, robots:1, staff:1, shiftsPerMonth:30, reclaimPercent:100});
  assert.equal(manual.elapsedMinutes,1.17);
  assert.equal(manual.costMonthlyUsd,30);
  assert.equal(rows[0].staffHoursMonthly,0.2);
  assert.equal(rows[0].realizableMonthlyUsd,24);
  assert.equal(rows[0].runtimeHoursMonthly,1.15);
  const faster = compareTaskTrials(single,{...video,endSec:95},{shiftsPerMonth:30});
  assert.equal(faster.manual.costMonthlyUsd,22.5);
  assert.equal(faster.manual.elapsedMinutes,manual.elapsedMinutes);
  const slow = compareTaskTrials(plan,{...sample,durationSec:180,handoffSec:170,endSec:180},{staff:1});
  assert.equal(slow.manual.onTime,false);
});

test('fixed fees are per robot and setup changes payback and first-year ranking separately', () => {
  const trial = compareTaskTrials(plan,video,{
    keenonMonthlyUsd:20, keenonSetupUsd:100, puduSetupUsd:4500, puduHourlyUsd:2,
  });
  const [keenon,pudu] = trial.rows;
  assert.equal(keenon.robotMonthlyUsd,292.28);
  assert.equal(keenon.setupUsd,200);
  assert.equal(keenon.netMonthlyUsd,571.72);
  assert.equal(keenon.firstYearNetUsd,6660.64);
  assert.equal(keenon.paybackMonths,0.35);
  assert.ok(pudu.netMonthlyUsd > keenon.netMonthlyUsd && pudu.firstYearNetUsd < 0);
  assert.equal(trial.recommended,'Keenon');
  assert.equal(compareTaskTrials(plan,video,{keenonHourlyUsd:4}).recommended,'Pudu');
});

test('released labor is not necessarily payroll savings, and extra work is always charged', () => {
  const zero = compareTaskTrials(plan,sample,{reclaimPercent:0});
  assert.equal(zero.recommended,null);
  assert.equal(zero.tied,false);
  assert.equal(zero.rows[0].hoursSavedMonthly,57.6);
  assert.equal(zero.rows[0].netMonthlyUsd,-252.28);
  assert.equal(zero.rows[0].paybackMonths,null);
  const short = compareTaskTrials(plan,{...sample,endSec:10,handoffSec:5},{reclaimPercent:0});
  assert.equal(short.rows[0].staffValueMonthlyUsd,-252);
  assert.equal(short.rows[0].netMonthlyUsd,-504.28);
  assert.equal(short.rows[0].costMonthlyUsd,684.28);
  assert.equal(short.recommended,null);
});

test('deadline, budget, faults, clearance and no-help constraints cannot be erased by a change of robot', () => {
  const single = compareTaskTrials(plan,sample,{robots:1});
  assert.equal(single.rows[0].completed,15);
  assert.ok(single.rows.every(r=>r.status==='hold'));
  assert.equal(single.recommended,null);
  const remote = compareTaskTrials(plan,sample,{teleopSec:10});
  assert.equal(remote.rows[0].teleopMonthlyUsd,180);
  assert.ok(remote.rows[0].runtimeHoursMonthly > 89);
  assert.match(remote.rows[0].reason,/no-help/);
  assert.equal(remote.recommended,null);
  const allowed = compareTaskTrials(runGrace({withoutHelp:false,budget:20}),sample,{teleopSec:10,puduMonthlyUsd:10});
  assert.equal(allowed.recommended,'Keenon');
  const overbooked = compareTaskTrials(plan,sample,{shiftsPerMonth:2000});
  assert.ok(overbooked.rows.every(r=>r.status==='hold' && /available hours/.test(r.reason)));
  assert.equal(overbooked.recommended,null);
  const expensive = compareTaskTrials(plan,sample,{keenonMonthlyUsd:120,puduMonthlyUsd:120});
  assert.ok(expensive.rows.every(r=>r.status==='hold' && r.shiftCostUsd>10 && /budget/.test(r.reason)));
  assert.equal(expensive.recommended,null);
  for (const patch of [{cart:'unknown'},{fault:'stop'},{targetMinutes:10},{withoutHelp:false,strategy:'wait',targetMinutes:80}]) {
    const result = compareTaskTrials(runGrace(patch),sample);
    assert.ok(result.rows.every(r=>r.status==='hold' && r.netMonthlyUsd===null));
    assert.equal(result.recommended,null);
  }
});

test('recorded costs retain the camera and review gate, reject another site and stale approvals', () => {
  const review = reviewFile(plan,null,{source:null});
  const trial = compareTaskTrials(plan,video,{},review);
  assert.deepEqual(verifyTaskTrial(JSON.parse(JSON.stringify(trial)),plan,review),trial);
  const declined = {...review,decision:'declined'};
  const denied = compareTaskTrials(plan,video,{},declined);
  assert.ok(denied.rows.every(r=>r.status==='hold' && r.netMonthlyUsd===null));
  const trackingFeedback = {
    schema:'brainsnn.grace.tracking-feedback.v1',fromPlanId:plan.id,fromReceiptId:plan.receipt.receiptId,
    reportId:'multicam_'+'a'.repeat(64), source:'simulation',outcome:'hold',confirmedTraversals:0,
    elapsedSeconds:null,findings:['tracking-gap'],
  };
  assert.ok(compareTaskTrials(plan,video,{},{...review,trackingFeedback}).rows.every(r=>r.status==='hold'));
  assert.throws(()=>verifyTaskTrial(trial,plan,declined),/changed/);
  assert.throws(()=>verifyTaskTrial(trial,runGrace({trips:5})),/changed/);
  const site = hotelSite();
  site.world.name = 'Imported example';
  assert.throws(()=>compareTaskTrials(runGrace({},site),sample),/fictional hotel/);
  assert.throws(()=>compareTaskTrials({...plan,current:{...plan.current,distance:1}},sample),/fictional hotel/);
  assert.throws(()=>compareTaskTrials(plan,video,{},{...review,id:'other'}),/does not belong/);
});

test('recomputation catches economic or authority edits even with a new self-hash', () => {
  const {id,...body} = compareTaskTrials(plan,video);
  for (const patch of [{hardwareCommands:true},{rows:body.rows.map(r=>({...r,netMonthlyUsd:9000}))},
    {input:{...body.input,reclaimPercent:100}},{evidence:{...video,handoffSec:74}}]) {
    const edited = {...body,...patch};
    assert.throws(()=>verifyTaskTrial({id:'task_'+hash(edited),...edited},plan),/changed/);
  }
  assert.notEqual(id,compareTaskTrials(plan,{...video,sha256:'c'.repeat(64)}).id);
  assert.notEqual(id,compareTaskTrials(plan,{...video,task:'supplies'}).id);
});

test('reviewed timings reject missing motion, extrapolated segments and unexpected video fields', () => {
  for (const patch of [{sha256:null},{source:'other'},{task:'anything'},{reviewed:false},{startSec:80},
    {handoffSec:125},{endSec:136},{endSec:6,handoffSec:5.5},{durationSec:181},{phases:[]},
    {phases:[{kind:'pause',startSec:0,endSec:135}]},{phases:[video.phases[0],video.phases[2]]},
    {phases:[{kind:'motion',startSec:0,endSec:135,url:'file:///clip'}]},{file:'dog.mov'}]) {
    assert.throws(()=>reviewedTiming({...video,...patch}));
  }
  assert.throws(()=>reviewedTiming({...sample,sha256:video.sha256}));
  assert.throws(()=>reviewedTiming({...video,startSec:72,endSec:78}));
  for (const settings of [{scenario:'none'},{guests:-1},{staff:2.5},{robots:0},{shiftsPerMonth:0},
    {handlingSec:601},{teleopSec:-1},{reclaimPercent:101},{puduMonthlyUsd:NaN},{keenonHourlyUsd:-1},
    {puduSetupUsd:null},{teleopHourlyUsd:1e7},{upload:true}]) {
    assert.throws(()=>compareTaskTrials(plan,video,settings));
  }
});

test('task scheduler bills both endpoints, teleoperation and empty returns with a single receiving bay', () => {
  const job={distance:12,trips:2,targetMinutes:5,speed:0.5,hourlyCost:30,robotHourlyCost:12};
  const options={robots:2,staff:2,guests:0};
  const shift = simulateTaskShift(options,job,{handlingSec:24,teleopSec:5});
  assert.equal(shift.labour,48);
  assert.equal(shift.jobs[0].depart,17);
  assert.equal(shift.jobs[0].delivered,53);
  assert.equal(shift.jobs[1].delivered,65);
  assert.equal(shift.jobs[1].returned,89);
  assert.equal(shift.runtime,77+85);
  for (const timing of [{handlingSec:1,teleopSec:Infinity},{handlingSec:NaN,teleopSec:0}]) {
    assert.throws(()=>simulateTaskShift(options,job,timing));
  }
});
