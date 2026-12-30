import test from 'node:test';
import assert from 'node:assert/strict';
import {defaults,profiles,compare,simulate} from '../../public/pallet-study/engine.mjs';
import {physicsDefaults,physicsBounds,physicsLabels,routeClearance,screenMove,
  comparePhysics,stressPhysics} from '../../public/pallet-study/physics.mjs';

const [agilox,,visionnav] = profiles;
const close = (a,b)=>assert.ok(Math.abs(a-b)<1e-7, a+' ≠ '+b);
const metric = (screen,id)=>screen.checks.find(c=>c.id===id);
const rack = {kind:'rack',label:'Bay 2',x:10,z:3,width:4,depth:1,yaw:0};

test('edited obstacles narrow the centred aisle only within the route',()=>{
  const width = (...objects)=>routeClearance(objects,60,4.5);
  assert.deepEqual(width(rack),{widthM:4.5,blockingLabel:null});
  assert.deepEqual(width({...rack,z:-2}),{widthM:3,blockingLabel:'Bay 2'});
  close(width({...rack,yaw:90}).widthM,2);
  close(width({...rack,yaw:-45}).widthM,6-5/Math.sqrt(2));
  assert.equal(width({...rack,x:63,z:0},{...rack,kind:'pallet',z:0}).widthM,4.5);
  assert.equal(width({...rack,x:62,z:0}).widthM,0);
  assert.equal(width({...rack,x:30,width:100,z:1}).widthM,1);
  // At 45 degrees the end projecting closest to the centre is entirely
  // behind pickup. Only the clipped footprint has a bearing on the aisle.
  close(width({...rack,x:-1,yaw:45,z:1}).widthM,4-Math.sqrt(2));
  const object = {...rack,kind:'obstacle',label:'Column',z:0};
  assert.deepEqual(width({...rack,z:2},object),{widthM:0,blockingLabel:'Column'});
  const hold = screenMove(defaults,agilox,{},[],[object]);
  assert.equal(hold.hold,true);
  assert.deepEqual(hold.checks.filter(c=>c.hold).map(c=>c.id),['sweep']);
  assert.equal(screenMove(defaults,agilox,{},[],[{...object,z:5}]).hold,false);
});

test('fork entry uses both endpoints, support and load moment are independent',()=>{
  const base = screenMove();
  assert.equal(base.hold,false);
  close(metric(base,'moment').margin,(1500-800)*.6*9.81/1000);
  const against = screenMove(defaults,agilox,{offsetMm:40,yawDeg:-2});
  close(metric(against,'entry').margin,0);
  assert.ok(metric(against,'entry').hold);
  const aligned = screenMove(defaults,agilox,{offsetMm:20,yawDeg:-2});
  close(metric(aligned,'entry').margin,20);
  assert.equal(aligned.hold,false);
  assert.equal(metric(screenMove(defaults,agilox,{offsetMm:20,yawDeg:2}),'entry').hold,true);
  const short = screenMove(defaults,agilox,{depthM:.4});
  close(metric(short,'support').margin,-.2);
  assert.equal(metric(short,'moment').hold,false);
  const offCentre = screenMove({loadKg:1400},agilox,{loadCenterM:.8});
  assert.equal(metric(offCentre,'moment').hold,true);
  assert.equal(metric(offCentre,'payload').hold,false);
  const overloaded = screenMove({loadKg:1501},{...agilox,capacityKg:5000},{loadCenterM:.1});
  assert.equal(metric(overloaded,'payload').hold,true);
  assert.equal(metric(overloaded,'moment').hold,false);
});

test('slip, braking and load tilt change with turn radius, speed and centre height',()=>{
  const slow = screenMove(defaults,agilox);
  const fast = screenMove(defaults,visionnav);
  const ice = screenMove(defaults,visionnav,{friction:.08});
  const v = visionnav.speedMps*1.15;
  close(metric(ice,'brake').margin,2-v*.5-v**2/(2*.08*9.81));
  close(metric(ice,'traction').margin,9.81*.08-v**2/1.1);
  assert.ok(metric(ice,'brake').hold && metric(ice,'traction').hold);
  assert.ok(metric(fast,'brake').margin<metric(slow,'brake').margin);
  assert.ok(metric(screenMove(defaults,visionnav,{cgHeightM:3}),'tilt').hold);
  assert.ok(metric(screenMove(defaults,visionnav,{turnRadiusM:.5}),'traction').hold);
  assert.ok(metric(screenMove(defaults,visionnav,{turnRadiusM:2}),'sweep').hold);
  const capped = screenMove(defaults,{...agilox,speedMps:1.4,maxSpeedMps:9});
  close(metric(capped,'brake').margin,2-1.4*.5-1.4**2/3);
});

const run = (n,wait=0)=>{
  const actions = [['pickup',8],['loaded',30],...(wait?[['wait',wait]]:[]),['drop',12],['return',40]];
  let t=0;
  const observed = actions.map(([label,d])=>({label,startSec:t,endSec:t+=d,confidence:.8}));
  return {id:String(n).padStart(64,'0'),approvedAt:n,source:'operator-confirmed-video',version:1,
    distanceM:60,loadKg:800,seconds:t,dropSec:t-40,method:'motion',observed,suggested:observed};
};

test('use only distinct approved, reviewed waits at the same site inputs and drop revoked examples',()=>{
  const apply = (runs,profile=agilox)=>screenMove(defaults,profile,{},runs).calibration;
  const two = [run(1,10),run(2,20)];
  assert.equal(apply(two).delaySec,0);
  const runs = [...two,run(3),{...run(4,60),loadKg:850},{...run(5,60),distanceM:61},
    {...run(6),method:'manual',observed:null,suggested:null}];
  assert.deepEqual(apply(runs),{count:3,waitCount:2,waitSec:10,delaySec:6});
  assert.equal(apply(runs.filter(r=>r.approvedAt!==2)).delaySec,0);
  assert.equal(apply([...two,run(7,900)]).delaySec,30);
  assert.equal(apply(runs,{...agilox,pickSec:599}).delaySec,1);
  assert.throws(()=>apply([run(1),run(1)]),/Duplicate/);
  assert.throws(()=>apply([{...run(1),source:'synthetic'}]));
  assert.throws(()=>apply([{...run(1),simulated:true}]));
  assert.throws(()=>apply([run(1),{...run(2),observed:run(3,10).observed}]));
  assert.throws(()=>apply(Array(501).fill(run(1))));
});

test('twelve fleet outcomes isolate baselines, rebudget approved dwell and charge full fallback on hold',()=>{
  const inputs = {...defaults,moves:250};
  const original = compare(inputs,profiles,4,{trace:false});
  const same = comparePhysics(inputs);
  assert.deepEqual(same.map(({physics,baseline,...row})=>row),original);
  assert.deepEqual(same.map(r=>r.baseline),original);
  const trials = comparePhysics(inputs,profiles,{},[run(1,40),run(2,40),run(3,40)],[],{trace:true});
  assert.equal(trials.length,12);
  assert.equal(new Set(trials.map(r=>r.profile.id+'-'+r.size)).size,12);
  for (const {baseline,physics,...row} of trials) {
    const model = profiles.find(p=>p.id===row.profile.id);
    assert.deepEqual(baseline,simulate(inputs,model,row.size));
    assert.deepEqual(row,simulate(inputs,{...model,pickSec:model.pickSec+24},row.size));
    assert.equal(row.events[0].end,row.profile.pickSec);
  }
  assert.ok(trials.some(r=>r.completed<r.baseline.completed && r.net3yrUsd<r.baseline.net3yrUsd));
  const held = comparePhysics(inputs,profiles,{},[],[{...rack,z:0}],{trace:true});
  for (const row of held) {
    assert.ok(row.physics.hold && !row.eligible && row.baseline.completed>0);
    assert.equal(row.completed,0);
    assert.deepEqual(row.events,[]);
    assert.equal(row.unmet,inputs.moves);
    assert.equal(row.manualUsd,row.fallbackUsd);
    assert.equal(row.net3yrUsd,-row.fleetUsd*3-row.capexUsd);
    assert.equal(row.paybackMonths,null);
  }
});

test('bounded stress settings replay at both extremes without mutating evidence',()=>{
  const runs = [run(1),run(2,20),run(3,80)];
  const original = structuredClone(runs);
  for (const side of [0,1,2]) {
    const settings = Object.fromEntries(Object.keys(physicsDefaults).map(k=>[k,physicsBounds[k][side]??physicsDefaults[k]]));
    const cases = stressPhysics(defaults,visionnav,settings,runs,[rack]);
    assert.equal(cases.length,8);
    assert.equal(new Set(cases.map(c=>c.id)).size,cases.length);
    assert.deepEqual(cases,stressPhysics(defaults,visionnav,settings,runs,[rack]));
    for (const {id,title,settings,inputs,...result} of cases) {
      assert.deepEqual(result,screenMove(inputs,visionnav,settings,runs,[rack]));
      assert.ok(result.checks.every(c=>Number.isFinite(c.margin) && c.unit && c.detail && c.label));
      assert.equal(result.hold,result.checks.some(c=>c.hold));
    }
  }
  assert.deepEqual(runs,original);
});

test('invalid assumptions, model IDs and obstacles cannot produce a favourable result',()=>{
  assert.deepEqual(Object.keys(physicsDefaults),Object.keys(physicsLabels));
  for (const [key,[lo,hi]] of Object.entries(physicsBounds)) {
    for (const bad of [NaN,Infinity,String(lo),null,lo-.01,hi+.01]) {
      assert.throws(()=>screenMove(defaults,agilox,{[key]:bad}),RangeError);
    }
  }
  assert.throws(()=>screenMove(defaults,agilox,{permit:true}),RangeError);
  assert.throws(()=>screenMove({loadKg:0}),RangeError);
  assert.throws(()=>screenMove(defaults,{...agilox,speedMps:99}),RangeError);
  assert.throws(()=>comparePhysics(defaults,[agilox,agilox,agilox]),RangeError);
  for (const bad of [{yaw:NaN},{width:-1},{x:'2'},{z:Infinity},{depth:0}]) {
    assert.throws(()=>routeClearance([{...rack,...bad}],60,4.5),RangeError);
  }
});
