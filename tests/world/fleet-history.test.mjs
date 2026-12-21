import test from 'node:test';
import assert from 'node:assert/strict';
import {analyzeFleetHistory as run, createFleetIndex, fleetExample, FLEET_HISTORY_SCHEMA}
  from '../../brainsnn-r3f-app/public/world/fleet-history.mjs';

const start=Date.parse('2026-12-14T14:00:00Z');
const iso=s=>new Date(start+s*1000).toISOString();
const sample=(s,x=1,robot='R',state='unknown',layout='one')=>({time:iso(s),robot,x,z:1,layout,state});
const bundle=(samples=[sample(0),sample(1)])=>({
  schema:FLEET_HISTORY_SCHEMA,site:'West',floor:'01',units:'m',source:'recorded',sourceId:'case1',
  timeZone:'America/Toronto',maxGapS:5,cellM:1,samples,
  layouts:['one','two'].map(id=>({id,zones:[
    {id:'A',x:0,z:0,w:4,d:2},
    {id:'B',polygon:[[4,0],[9,0],[9,2],[8,2],[8,.5],[7,.5],[7,2],[4,2]]}
  ],chargers:[{id:'west',x:1,z:1},{id:'east',x:8,z:1}]}))
});

test('authored Monday shift reproduces congestion, waits, travel and charging estimates',()=>{
  const index=createFleetIndex(fleetExample());
  const filters={layout:'before',compareLayout:'after',weekday:1,startHour:9,endHour:10};
  const report=index.query(filters);
  assert.equal(report.source,'authored');
  assert.equal(report.summary.distanceM,414);
  assert.equal(report.summary.waitingS,248);
  assert.equal(report.zones.find(z=>z.id==='Aisle-B').peakRobots,6);
  assert.equal(report.chargers[0].id,'East');
  assert.equal(report.comparison.distanceM,360);
  assert.equal(report.comparison.distanceDeltaM,-54);
  assert.equal(report.comparison.waitingS,90);
  assert.ok(report.indexStats.candidateSamples < report.indexStats.indexedSamples);
  assert.deepEqual(index.query(filters),report);
  const aisle=index.query({...filters,zone:'Aisle-B'});
  assert.ok(aisle.indexStats.candidateSamples<report.indexStats.candidateSamples);
  assert.equal(aisle.summary.waitingS,236);
  assert.equal(aisle.zones.length,1);
  assert.equal(report.hardwareCommands,false);
  assert.equal(report.metricVerified,false);
});
test('time and state belong to the original sample and charge runs count once',()=>{
  const input=bundle([sample(3,8,'R','needs-charge'),sample(2,7,'R','needs-charge'),
    sample(1,1,'R','waiting'),sample(0),sample(4,8,'R','idle'),sample(5,8)]);
  const r=run(input);
  assert.deepEqual(r.summary,{robots:1,samples:6,observedS:5,distanceM:7,waitingS:1,
    stationaryS:1,gaps:0,gapS:0,chargeRequests:1});
  assert.equal(r.chargers[0].id,'east');
  assert.equal(r.chargers[0].meanDistanceM,1);
  assert.equal(r.zones[0].distanceM,6);
  assert.equal(r.cells.reduce((a,c)=>a+c.dwellS,0),5);
  assert.equal(run(input,{from:iso(3)}).chargers[0].meanDistanceM,null);
});
test('zone membership respects concave cuts, common boundaries and negative coordinates',()=>{
  const input=bundle([sample(0,4),sample(1,7.5),sample(2,-.3)]);
  const r=run(input);
  assert.equal(r.indexStats.overlappingSamples,1);
  assert.equal(r.cells[2].x,-1);
  assert.equal(r.zones[0].samples,1);
  assert.equal(r.zones[1].samples,1);
  assert.equal(r.summary.samples,3);
  assert.equal(r.summary.observedS,2);
  assert.equal(run(input,{zone:'B'}).summary.observedS,1);
});
test('congestion uses wall-clock overlap and half-open robot occupancy intervals',()=>{
  const r=run(bundle([sample(0),sample(5),sample(1,1,'B'),sample(3,1,'B'),
    sample(3,1,'C'),sample(6,1,'C'),sample(5,1,'D'),sample(6,1,'D')]));
  assert.equal(r.summary.observedS,11);
  assert.equal(r.zones[0].peakRobots,2);
  assert.equal(r.zones[0].congestionS,5);
  assert.equal(r.zones[0].waitingS,0);
  assert.equal(r.zones[0].stationaryS,11);
});
test('deduplicates equivalent instants and rejects conflicts across state, position or layout',()=>{
  const first=sample(0), equivalent={...first,time:'2026-12-14T09:00:00-05:00'};
  const r=run(bundle([first,equivalent,sample(1)]));
  assert.equal(r.summary.samples,2);
  assert.equal(r.indexStats.duplicates,1);
  for (const change of [{state:'waiting'},{x:2},{layout:'two'}])
    assert.throws(()=>run(bundle([first,{...equivalent,...change}])),/Conflicting/);
});
test('dropped data and layout switches interrupt tracks, including filtered queries',()=>{
  const input=bundle([sample(0),sample(10,4),sample(11,8,'R','unknown','two'),sample(12,3)]);
  const r=run(input,{zone:'A',compareLayout:'two'});
  assert.equal(r.summary.gaps,1);
  assert.equal(r.summary.gapS,10);
  assert.equal(r.indexStats.layoutChanges,2);
  assert.equal(r.summary.observedS,0);
  assert.equal(r.summary.distanceM,0);
  assert.equal(r.comparison.distanceDeltaM,null);
  assert.equal(r.comparison.distanceDeltaPercent,null);
});
test('clips intervals at local hour and absolute window boundaries without extrapolating',()=>{
  const input=bundle([sample(-2,0,'R','waiting'),sample(2,4)]);
  const index=createFleetIndex(input);
  const nine=index.query({weekday:1,startHour:9,endHour:10,from:iso(.5),to:iso(1.75)});
  assert.equal(nine.summary.samples,0);
  assert.equal(nine.summary.robots,1);
  assert.equal(nine.summary.distanceM,1.25);
  assert.equal(nine.summary.waitingS,1.25);
  assert.equal(index.query({weekday:1,startHour:8,endHour:9}).summary.observedS,2);
  assert.equal(index.query({weekday:1}).summary.observedS,4);
  assert.equal(index.query({weekday:2}).summary.observedS,0);
  assert.equal(index.query({from:iso(2)}).summary.observedS,0);
});
test('spring-forward skips one hour and fall-back retains both sides of repeated hour',()=>{
  const shift=(isoA,isoB)=>bundle([{...sample(0),time:isoA},{...sample(0),time:isoB}]);
  const spring=shift('2026-03-08T06:59:59Z','2026-03-08T07:00:01Z');
  assert.equal(run(spring,{startHour:2,endHour:3}).summary.observedS,0);
  assert.equal(run(spring,{startHour:3,endHour:4}).summary.observedS,1);
  const autumn=shift('2026-11-01T05:59:59Z','2026-11-01T06:00:01Z');
  assert.equal(run(autumn,{startHour:1,endHour:2,weekday:0}).summary.observedS,2);
});
test('an index snapshots inputs and never reuses mutated output as evidence',()=>{
  const input=bundle(),index=createFleetIndex(input);
  const initial=index.query();
  input.layouts[0].chargers[0].x=60;
  input.samples[1].x=8;
  const output=index.query();
  output.zones[0].id='oops';
  output.cells.splice(0);
  assert.deepEqual(index.query(),initial);
});
test('rejects invalid identity, layout, time, scale, source claims and costly polygons',()=>{
  const changes=[
    v=>v.units='ft',v=>v.source='verified',v=>v.metricVerified=true,v=>v.site='',v=>v.floor=null,
    v=>v.layouts[1].id='one',v=>v.timeZone='Mars/Noon',v=>v.maxGapS=61,v=>v.cellM=.01,
    v=>v.samples[0].time='2026-02-31T00:00:00Z',v=>v.samples[0].time='2026-11-01T01:00:00',
    v=>v.samples[0].x=NaN,v=>v.samples[0].state='bogus',v=>v.samples[0].layout='else',
    v=>v.layouts[0].zones[1].polygon=[[0,0],[2,2],[0,2],[2,0]],
    v=>v.layouts[0].zones[0].w=1e6,
    v=>v.layouts[0].zones[1].polygon=[[0,0],[2,3],[1,1],[0,0]],
  ];
  for (const change of changes) {
    const v=bundle();change(v);assert.throws(()=>createFleetIndex(v),undefined,String(change));
  }
  const index=createFleetIndex(bundle());
  for (const opts of [{from:iso(2),to:iso(1)},{weekday:7},{layout:'two',compareLayout:'two'},
    {startHour:13,endHour:8},{zone:'no-zone'},{site:'East'},{floor:'L3'},{actuate:true}])
    assert.throws(()=>index.query(opts));
});
