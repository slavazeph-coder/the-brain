import test from 'node:test';
import assert from 'node:assert/strict';
import {compare, defaults, profiles, simulate} from '../../public/pallet-study/engine.mjs';
import {actionTruth, generateScenario, replayScenario, runScenarios} from '../../public/pallet-study/scenarios.mjs';

const close = (x,y) => assert.ok(Math.abs(x-y) < 1e-7, `${x} ≠ ${y}`);
const robot = trial => trial.rows.find(r => r.profile.id === 'visionnav' && r.size === 1);

test('seeded synthetic cases reproduce both fleet pairing and releasable event times', () => {
  const seen = new Set();
  for (let index = 0; index < 8; index++) {
    const a = generateScenario(defaults, profiles, 42, index);
    seen.add(a.kind);
    assert.deepEqual(a, generateScenario(defaults, profiles, 42, index));
    assert.notDeepEqual(a.fleet, generateScenario(defaults, profiles, 17, index).fleet);
    assert.equal(a.inputs.manualSec, defaults.manualSec);
    assert.deepEqual(a.fleet.map(p => p.capacityKg), profiles.map(p => p.capacityKg));
    const rows = replayScenario(defaults,profiles,42,index).rows;
    assert.equal(rows.length,12);
    assert.deepEqual(rows, compare(a.inputs,a.fleet,4,{incident:a.incident}));
    for (const row of rows) assert.equal(row.completed + row.unmet, a.inputs.moves);
  }
  assert.equal(seen.size,8);
});

test('a shared interruption delays service without counting a failed drop as a delivery', () => {
  for (let index=0; index<4; index++) {
    const trial = replayScenario(defaults, profiles, 42, index);
    const {resource,cause,seconds} = trial.incident;
    const r = robot(trial);
    const delay = r.events.find(e => e.cause === cause);
    assert.equal(delay.resource,resource);
    assert.equal(delay.phase,'wait');
    close(delay.end - delay.start,seconds);
    close(delay.to,delay.from);
    const base = simulate(trial.inputs, r.profile);
    close(r.waitSec - base.waitSec,seconds);
    for (const row of trial.rows) {
      const deliveries = row.events.filter(e => e.phase === 'drop' && e.finished).map(e=>e.move);
      assert.equal(deliveries.length, row.completed);
      assert.equal(new Set(deliveries).size, row.completed);
      const uses = row.events.filter(e=>e.resource === resource && (e.phase !== 'wait' || e.cause));
      for (let i=1; i<uses.length; i++) assert.ok(uses[i].start >= uses[i-1].end - 1e-7);
    }
  }
  // Truck cannot complete the first drop before the end of the shift.
  const clipped = simulate({moves:1,shiftHours:1,downtimePct:0}, profiles[0], 1,
    {incident:{resource:'drop', cause:'drop-recovery', atRequest:1, seconds:3600}});
  assert.equal(clipped.completed,0);
  assert.equal(clipped.events.at(-1).finished,false);
  assert.equal(clipped.events.at(-1).loaded,true);
  close(clipped.fallbackUsd,clipped.manualUsd);
});

test('synthetic action truth follows exact timestamps including an aisle wait and site pause', () => {
  const row = robot(replayScenario(defaults,profiles,0,0));
  const truth = actionTruth(row);
  assert.deepEqual(truth.map(a=>a.label),['pickup','loaded','drop','return','wait','return']);
  assert.equal(truth[4].cause,'blocked-aisle');
  close(truth[4].endSec - truth[4].startSec,720);
  for (let i=1; i<truth.length; i++) close(truth[i-1].endSec,truth[i].startSec);
  close(truth[0].startSec,0);
  close(truth.at(-1).endSec,row.events.find(e=>e.move===2 && e.phase==='pickup').start);
  assert.ok(truth.at(-1).finished);
  assert.deepEqual(actionTruth(row,2,1),[]);
  const paused = simulate({moves:1,shiftHours:1,downtimePct:90}, profiles[0], 1,
    {incident:{resource:'drop', cause:'drop-recovery', atRequest:1, seconds:105}});
  const actions = actionTruth(paused);
  const waits = actions.filter(a=>a.label==='wait');
  assert.deepEqual(waits.map(w=>w.cause),['drop-recovery','site-stop','drop-recovery']);
  close(waits[0].endSec - waits[0].startSec + waits[2].endSec - waits[2].startSec, 105);
  close(waits[1].endSec-waits[1].startSec,3240);
  assert.equal(actions.filter(a=>a.label==='drop' && a.finished).length,1);
});

test('all 12 aggregate results and worst indices match fully traced replays', async () => {
  const inputs = {...defaults,moves:260,loadKg:1480};
  const seed = 2026, count = 12;
  const {summary} = await runScenarios(inputs,profiles,{seed,count});
  assert.equal(summary.length,12);
  const trials = Array.from({length:count},(_,i)=>replayScenario(inputs,profiles,seed,i));
  for (const [i,s] of summary.entries()) {
    if (i) assert.ok(summary[i-1].coveragePct >= s.coveragePct);
    const rows = trials.map(t => t.rows.find(r => r.size === s.size && r.profile.id === s.id));
    const average = key => Math.round(rows.reduce((n,r)=>n+r[key],0) / count * 100)/100;
    assert.equal(s.meanCompleted,average('completed'));
    assert.equal(s.meanAnnualUsd,average('annualUsd'));
    assert.equal(s.meanSavingsUsd,average('savingsUsd'));
    assert.equal(s.meanNet3yrUsd,average('net3yrUsd'));
    assert.equal(s.meanWaitSec,average('waitSec'));
    assert.equal(s.covered,rows.filter(r=>r.eligible && r.unmet===0).length);
    assert.equal(s.coveragePct,Math.round(s.covered*10000/count)/100);
    assert.equal(s.eligibleCount,rows.filter(r=>r.eligible).length);
    const worst = rows[s.worstIndex];
    assert.equal(s.worstUnmet,worst.unmet);
    assert.ok(rows.every(r=>r.unmet<worst.unmet || r.unmet===worst.unmet && r.net3yrUsd>=worst.net3yrUsd));
  }
});

test('held fleets, extreme shifts and invalid seed, count or interruption stay bounded', async () => {
  const input = {...defaults,loadKg:10000,moves:2000,distanceM:1000,downtimePct:100};
  const {summary} = await runScenarios(input, profiles, {count:1000,seed:4294967295});
  assert.ok(summary.every(s=>!s.eligibleCount && !s.covered && !s.meanCompleted && s.meanNet3yrUsd<0));
  assert.ok(summary.every(s=>s.worstIndex>=0 && s.worstIndex<1000));
  for (const params of [{count:0},{count:1001},{count:1.5},{seed:NaN},{seed:4294967296}]) {
    await assert.rejects(runScenarios(defaults,profiles,params), RangeError);
  }
  assert.throws(()=>generateScenario(defaults,profiles,0,-1),RangeError);
  assert.throws(()=>generateScenario(defaults,[]),RangeError);
  assert.throws(()=>generateScenario({moves:0}),RangeError);
  assert.throws(()=>simulate(defaults,profiles[0],1,
    {incident:{resource:'zone',cause:'pickup-retry',seconds:32,atRequest:1}}),RangeError);
});

test('progress, cancellation and edit isolation leave no partial ranking or source changes', async () => {
  const inputs = {...defaults};
  const fleet = profiles.map(p=>({...p}));
  const progress = [];
  const result = await runScenarios(inputs,fleet,{count:40, onProgress(done){
    progress.push(done);
    inputs.moves = 1;
    fleet[0].priceUsd = 0;
  }});
  assert.deepEqual(result,await runScenarios(defaults,profiles,{count:40}));
  assert.ok(progress.length>=2 && progress.at(-1)===40);
  assert.ok(progress.every((v,i)=>!i || v>progress[i-1]));
  const cancel = new AbortController();
  const signal = cancel.signal;
  await assert.rejects(runScenarios(defaults,profiles,{count:1000,signal,
    onProgress(){cancel.abort();}}),{name:'AbortError'});
  await assert.rejects(runScenarios(defaults,profiles,{signal}), {name:'AbortError'});
});
