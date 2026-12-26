import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runGrace, hotelSite } from '../../brainsnn-r3f-app/public/connect/replay/grace.mjs';
import { jobFor, compareWorkforce, publicExercise, workforcePacket, workforceQuery } from '../../brainsnn-r3f-app/public/connect/replay/workforce-plan.mjs';
import { readMotion } from '../../brainsnn-r3f-app/public/connect/replay/human-motion.mjs';
import { hotelWork, simulateWorkforce, makeWorkforceReview, verifyWorkforceReview } from '../../brainsnn-r3f-app/public/continuity/workforce.mjs';
import { decodeHandoff } from '../../brainsnn-r3f-app/public/continuity/successor.mjs';
import { HOTEL_TTL_MS } from '../../brainsnn-r3f-app/public/continuity/hotel.mjs';

const plan = runGrace(), now = 1800000000000;
const sample = () => JSON.parse(readFileSync(new URL('../../brainsnn-r3f-app/public/connect/replay/example-crossing.json',import.meta.url),'utf8'));

test('shared public job matches the actual Grace planner, including distance, rates and deadline',()=>{
  assert.deepEqual(jobFor(plan),hotelWork);
  const single = compareWorkforce(plan,{});
  assert.equal(single.result.completed,15);
  assert.equal(single.result.status,'hold');
  assert.equal(single.suggested.robots,2);
  assert.equal(single.suggested.station,'pickup');
  const pair = compareWorkforce(plan,{robots:2});
  assert.equal(pair.trial.completed,24);
  assert.equal(pair.result.elapsedSeconds,1629.36);
  assert.equal(pair.result.netUsd,1.06);
  assert.ok(pair.trial.cost>plan.config.budget);
  assert.deepEqual(pair.baseline,single.baseline);
  assert.deepEqual(pair.waves,single.waves);
  assert.equal(pair.executionAllowed,false);
  assert.equal(plan.status,'ready');
});

test('manual and robot schedules include returns, loader time and actual wait at the shared crossing',()=>{
  const {trial,baseline}=simulateWorkforce({guests:0,staff:1},{...hotelWork,trips:2,distance:12,targetMinutes:2});
  assert.equal(trial.elapsed,120);
  assert.equal(trial.completed,2);
  assert.equal(trial.runtime,144);
  assert.equal(trial.labour,24);
  assert.equal(trial.cost,(144*12+24*30)/3600);
  assert.equal(baseline.labour,88);
  assert.equal(baseline.runtime,0);
  assert.equal(baseline.wait,0);
  assert.equal(trial.wait,0);
  assert.equal(trial.jobs[1].begin,trial.jobs[0].returned);
  assert.ok(simulateWorkforce({station:'service'}).trial.labour>simulateWorkforce().trial.labour);
});

test('arrival queue is exclusive, bounded and avoids every guest interval across minute boundaries',()=>{
  for(const seed of [1,7,70,999999]) for(const walkSpeed of [.5,1.2,2.5]) {
    const run = simulateWorkforce({seed,guests:30,walkSpeed,robots:6,staff:3,station:'service'});
    for(const [shift,speed] of [[run.trial,run.job.speed],[run.baseline,walkSpeed]]) {
      let free=0;
      for(const e of shift.events) {
        assert.ok(e.enter>=e.arrival && e.enter>=free);
        free=e.enter+Math.min(2,.9/speed);
        const minute=Math.floor(e.enter/60)*60;
        for(const base of [minute,minute+60]) for(const w of run.waves)
          assert.ok(free<=base+w.start+1e-9 || e.enter>=base+w.end-1e-9);
      }
      assert.equal(shift.events.length,48);
      for(const job of shift.jobs) {
        assert.ok(job.returned>job.delivered && job.delivered>job.begin);
        for(const earlier of shift.jobs.slice(0,job.number-1)) {
          if(earlier.unit===job.unit) assert.ok(earlier.returned<=job.begin);
          if(earlier.worker===job.worker) assert.ok(earlier.staffBack<=job.begin);
        }
      }
    }
  }
});

test('never reuses the sample route for a site or a changed plan',()=>{
  const source=hotelSite();source.world.name='Another floor';
  const sitePlan=runGrace({},source);
  const custom=compareWorkforce(sitePlan,{});
  assert.equal(publicExercise(sitePlan,source),false);
  assert.throws(()=>workforcePacket(sitePlan,null,custom,now));
  assert.throws(()=>workforcePacket(plan,null,custom,now));
  for(const patch of [{cart:'clear'},{budget:1},{targetMinutes:18}]) {
    const changed=runGrace(patch);
    assert.ok(compareWorkforce(changed,{}).trial.elapsed>0);
    assert.equal(publicExercise(changed,null),false);
  }
  for(const patch of [{cart:'unknown'},{strategy:'wait'},...['stop','blackout','timeout','mismatch','drift'].map(fault=>({fault}))])
    assert.throws(()=>compareWorkforce(runGrace(patch),{}));
});

test('public CRUMBs bind workload and closure, expire and cannot grant authority or smuggle extra fields',()=>{
  const packet=workforcePacket(plan,null,compareWorkforce(plan,{robots:2}),now);
  assert.deepEqual(verifyWorkforceReview(JSON.parse(JSON.stringify(packet)),now+1),packet);
  assert.equal(decodeHandoff(packet.handoff).evidence,'cart-blocked-13');
  assert.ok(decodeHandoff(packet.workload).evidence.endsWith(packet.scenarioId));
  assert.equal(packet.executionAllowed,false);
  assert.throws(()=>verifyWorkforceReview(packet,now-1));
  assert.throws(()=>verifyWorkforceReview(packet,now+HOTEL_TTL_MS));
  for(const patch of [{workload:makeWorkforceReview({},now).workload},{result:{...packet.result,netUsd:99}},
    {handoff:''},{input:{...packet.input,robots:1}},{executionAllowed:true},{site:hotelSite()},{jointsM:[]}])
    assert.throws(()=>verifyWorkforceReview({...packet,...patch},now));
});

test('rejects invalid settings, tiny or nonfinite engine inputs and ambiguous links',()=>{
  for (const options of [{guests:31},{seed:-1},{staff:1.5},{robots:0},{station:'real'},{walkSpeed:NaN},{dispatch:true}])
    assert.throws(()=>simulateWorkforce(options));
  for(const patch of [{distance:0},{speed:Number.MIN_VALUE},{hourlyCost:Infinity},{trips:257}])
    assert.throws(()=>simulateWorkforce({},{...hotelWork,...patch}));
  assert.equal(workforceQuery('?crew_robots=2&crew_guests=0').guests,0);
  assert.throws(()=>workforceQuery('?crew_staff=1&crew_staff=2'));
});

test('motion clip is an optional local input with no activation-based staffing decisions',()=>{
  const clip=readMotion(sample());
  assert.equal(clip.speedMps,1.2);
  assert.equal(clip.authored,true);
  assert.equal(clip.usable,true);
  assert.equal(clip.jointsM.length,31);
  assert.equal(readMotion({...sample(),source:'BREATH',motor:null,speedMps:null}).usable,false);
  assert.equal(readMotion({...sample(),motor:null}).motor,null);
  for(const patch of [{rateHz:0},{solverVerified:true},{simulationOnly:false},{pathM:[[0,0]]},
    {motor:{experimental:true,peakActivation:2}},{source:'CAMERA'},{speedMps:2}])
    assert.throws(()=>readMotion({...sample(),...patch}));
  const packet=makeWorkforceReview({walkSpeed:clip.speedMps},now);
  assert.doesNotMatch(JSON.stringify(packet),/jointsM|sourceSha256|Activation|SCORE/);
});

test('Blender example matches the shipped video, joint track and per-frame visibility', async()=>{
  const { createHash } = await import('node:crypto');
  const asset = file=>readFileSync(new URL('../../brainsnn-r3f-app/public/connect/replay/'+file,import.meta.url));
  const digest = file=>createHash('sha256').update(asset(file)).digest('hex');
  const scene=JSON.parse(asset('crossing-projection.json'));
  assert.equal(scene.schema,'brainsnn.human-projection.v1');
  assert.equal(scene.simulationOnly,true);
  assert.equal(scene.motionSha256,digest('example-crossing.json'));
  assert.equal(scene.sourceSha256,digest('crossing.mp4'));
  assert.equal(scene.rateHz,sample().rateHz);
  assert.equal(scene.frames.length,sample().jointsM.length);
  for (const wrist of ['LeftHand','RightHand']) {
    const states=scene.frames.map(f=>f.joints[wrist]);
    assert.ok(states.includes('visible') && states.includes('occluded'));
    assert.ok(states.some((x,i)=>x==='visible' && states[i-1]==='occluded'));
  }
});
