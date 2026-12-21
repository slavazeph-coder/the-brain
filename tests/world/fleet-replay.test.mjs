import test from 'node:test';
import assert from 'node:assert/strict';
import {createFleetIndex, fleetExample} from '../../brainsnn-r3f-app/public/world/fleet-history.mjs';
import {fleetRuns, fleetFrame} from '../../brainsnn-r3f-app/public/world/fleet-replay.mjs';

const epoch=Date.parse('2026-12-14T14:00:00Z');
const iso=ms=>new Date(epoch+ms).toISOString();
const p=(ms,x,z=0,layout='before',robot='A')=>({time:iso(ms),robot,layout,x,z,state:'moving'});
const query=(samples,filters={})=>createFleetIndex({...fleetExample(),samples}).queryReplay(filters);

test('replay exactly accounts for the primary report and leaves downloaded data unchanged',()=>{
  const index=createFleetIndex(fleetExample());
  for (const zone of [undefined,'Aisle-B']) {
    const filters={layout:'before',weekday:1,startHour:9,endHour:10,zone,compareLayout:'after'};
    const original=index.query(filters);
    const {report,intervals}=index.queryReplay(filters);
    assert.deepEqual(report,original);
    assert.equal(report.hardwareCommands,false);
    assert.equal(report.metricVerified,false);
    assert.equal(Object.hasOwn(report,'intervals'),false);
    const seconds=intervals.reduce((sum,i)=>sum+(i.endMs-i.startMs)/1000,0);
    const travel=intervals.reduce((sum,i)=>sum+Math.hypot(i.x-i.endX,i.z-i.endZ),0);
    assert.equal(seconds,report.summary.observedS);
    assert.equal(travel,report.summary.distanceM);
    intervals[0].x=123;
    assert.deepEqual(index.query(filters),original);
    assert.notEqual(index.queryReplay(filters).intervals[0].x,123);
  }
});

test('clock filtering clips original intervals at the local hour and explicit millisecond limits',()=>{
  const {report,intervals}=query([p(-2000,0),p(2000,4),p(5000,7)],
    {weekday:1,startHour:9,endHour:10,from:iso(-1000),to:iso(2500)});
  assert.equal(report.summary.observedS,2.5);
  assert.deepEqual(intervals.map(i=>[i.x,i.endX]),[[2,4],[4,4.5]]);
  const [run]=fleetRuns(intervals).get('A');
  assert.equal(run.startMs,epoch);
  assert.equal(run.endMs,epoch+2500);
  assert.equal(fleetFrame(run,2250).x,4.25);
  assert.equal(fleetFrame(run,2500).x,4.5);
  const {intervals:both}=query([p(-10,0),p(20,3)]);
  assert.equal(fleetRuns(both).get('A').length,1,'a minute boundary alone never splits a run');
});

test('a removed zone interval, layout switch or missing data always ends the run',()=>{
  const {intervals}=query([p(0,1),p(1000,5),p(2000,1),p(3000,2),
    p(3500,5,0,'after'),p(4000,1),p(5000,2),p(11000,1),p(12000,2),
    p(0,1,0,'before','B'),p(1000,3,0,'before','B'),p(0,1)].reverse(),{zone:'Inbound'});
  const byRobot=fleetRuns(intervals);
  assert.equal(byRobot.size,2);
  assert.deepEqual(byRobot.get('A').map(r=>[r.startMs-epoch,r.endMs-epoch]),
    [[0,1000],[2000,3000],[4000,5000],[11000,12000]]);
  assert.equal(byRobot.get('B').length,1);
  assert.equal(fleetFrame(byRobot.get('A')[0],1000).x,5,'zones use the interval start');
  for (const run of byRobot.get('A')) assert.equal(fleetFrame(run,0).trail.length,0);
  assert.deepEqual(query([p(100,1),p(20000,3)]).intervals,[]);
  assert.throws(()=>query([p(0,1),p(0,2)]),/Conflicting/);
});

test('heading, speed and the recent wake use logged timestamps without cutting corners',()=>{
  const {intervals}=query([p(0,0),p(2000,2),p(2500,2,1),p(7500,2,1),p(8500,2,1)]);
  const [run]=fleetRuns(intervals).get('A');
  const a=fleetFrame(run,500), b=fleetFrame(run,2250), c=fleetFrame(run,8000);
  assert.deepEqual([a.x,a.z,a.heading,a.speedMps],[.5,0,0,1]);
  assert.deepEqual([b.x,b.z,b.heading,b.speedMps],[2,.5,Math.PI/2,2]);
  assert.ok(b.trail.length>0);
  assert.ok(b.trail.every(s=>s.a.z===s.b.z || s.a.x===s.b.x));
  assert.deepEqual([c.x,c.z,c.heading,c.speedMps,c.trail.length],[2,1,null,0,0]);
  assert.deepEqual(fleetFrame(run,2250,true),{...b,trail:[]});
  assert.equal(fleetFrame(run,-1).time,epoch);
  assert.equal(fleetFrame(run,9999).ended,true);
  assert.equal(fleetFrame(run,9999).speedMps,null);
  assert.throws(()=>fleetFrame(run,NaN),/finite/);
});

test('dense logs have bounded trail draw work and isolated samples never invent motion',()=>{
  const {intervals}=query(Array.from({length:1001},(_,i)=>p(i,i/1000)));
  const [run]=fleetRuns(intervals).get('A');
  const frame=fleetFrame(run,998);
  assert.equal(frame.x,.998);
  assert.ok(frame.trail.length<=96);
  assert.equal(fleetRuns(query([p(0,1)]).intervals).size,0);
});
