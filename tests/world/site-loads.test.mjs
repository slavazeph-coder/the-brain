import test from 'node:test';
import assert from 'node:assert/strict';
import { runSiteRehearsal, rehearsalFromWorld, sampleSiteRehearsal } from '../../brainsnn-r3f-app/public/world/site-rehearsal.mjs';
import { spatialEngineHash } from '../../brainsnn-r3f-app/public/world/spatial-engine.mjs';
import { sampleSiteLoad, simulateSiteLoad as simulate } from '../../brainsnn-r3f-app/public/world/site-loads.mjs';

const g = 9.80665;
function straight(distance=8) {
  const world = {schema:'brainsnn.world.v1',name:'Straight',width:10,depth:6,start:{x:1.05,z:2.05},
    objects:[],provenance:'authored',scaleReviewed:true,mapReviewed:true};
  return runSiteRehearsal(rehearsalFromWorld(world, {x:1.05+distance,z:2.05}));
}
const path = straight(), wet = sampleSiteLoad();
const dry = {...wet, speedMps:1, accelerationMps2:1, brakingMps2:2, fillFraction:0};
const near = (actual, expected, tolerance=1e-8) =>
  assert.ok(Math.abs(actual-expected) <= tolerance*Math.abs(expected), actual+' vs '+expected);

test('an eight-metre dry trip accelerates, cruises and brakes from rest with analytic contact margins', () => {
  const r = simulate(path,dry);
  assert.equal(r.turns,0);
  assert.equal(r.durationS,1 + (8-.5-.25)/1 + .5);
  assert.equal(r.peakAccelerationMps2,2);
  assert.equal(r.peakTurnAccelerationMps2,0);
  assert.equal(r.massKg,dry.dryMassKg);
  near(r.slipMarginN, dry.dryMassKg*(g*dry.friction-2));
  near(r.tipMarginM, Math.min(dry.widthM/2, dry.lengthM/2-2*dry.dryCgM/g));
  assert.equal(r.slideDistanceM,0);
  assert.equal(r.wearMm3,0);
  assert.equal(r.peakSloshM,0);
  assert.deepEqual(r.frequenciesHz,[0,0]);
  assert.equal(r.spillMarginM,dry.heightM);
  assert.deepEqual(r.flags,[]);
});

test('short routes cannot reach commanded speed, and actual World reroutes change the acceleration history', () => {
  const triangle = simulate(straight(2),{...dry,speedMps:2,brakingMps2:1});
  near(triangle.peakSpeedMps, Math.sqrt(2));
  near(triangle.durationS, 2*Math.sqrt(2));
  const request=sampleSiteRehearsal(), lightlyDamped={...wet,dampingRatio:.02};
  const base=simulate(runSiteRehearsal(request),lightlyDamped);
  request.additions.push({id:'delivery',name:'Delivery',x:6,z:7.6,w:1.3,d:2,h:1.2});
  const changed=simulate(runSiteRehearsal(request),lightlyDamped);
  assert.ok(changed.turns>base.turns && changed.durationS>base.durationS);
  assert.equal(changed.peakTurnAccelerationMps2,wet.accelerationMps2);
  assert.ok(changed.peakSloshM>base.peakSloshM);
  assert.notEqual(changed.fatigueDamage,base.fatigueDamage);
  assert.equal(changed.loadSha256,base.loadSha256);
  assert.notEqual(changed.reportSha256,base.reportSha256);
});

test('first tank modes, fluid mass and an undamped half-period step match analytical values', () => {
  const depth=wet.heightM*wet.fillFraction;
  const omega=L=>Math.sqrt(g*Math.PI/L*Math.tanh(Math.PI*depth/L));
  const halfPeriod=Math.PI/omega(wet.lengthM);
  const r=simulate(path,{...wet,dampingRatio:0,speedMps:halfPeriod,accelerationMps2:1,brakingMps2:.1});
  near(r.liquidKg,wet.lengthM*wet.widthM*depth*wet.densityKgM3);
  near(r.frequenciesHz[0],omega(wet.lengthM)/(2*Math.PI));
  near(r.frequenciesHz[1],omega(wet.widthM)/(2*Math.PI));
  const firstPeak=2*4*wet.lengthM/(Math.PI**2*g);
  assert.ok(r.peakSloshM>=firstPeak-1e-9 && r.peakSloshM<=1.1*firstPeak+1e-9);
  near(r.spillMarginM,wet.heightM-depth-r.peakSloshM);
});

test('a nearly full tank under abrupt braking crosses the rim, damping reduces peak rise', () => {
  const full={...wet,fillFraction:.95,speedMps:1,accelerationMps2:1,brakingMps2:6};
  const surge=simulate(path,full);
  const damped=simulate(path,{...full,dampingRatio:.85});
  assert.ok(surge.flags.includes('spill') && surge.spillMarginM<0);
  assert.ok(surge.flags.includes('linear-slosh-limit'));
  assert.ok(damped.peakSloshM<surge.peakSloshM);
  assert.equal(surge.massKg,damped.massKg);
  assert.equal(surge.durationS,damped.durationS);
});

test('zero friction leaves the dry load behind, with Archard wear scaling with sliding, trips and hardness', () => {
  const slick={...dry, friction:0};
  const r=simulate(path,slick);
  assert.ok(r.flags.includes('slip'));
  near(r.slideDistanceM,8);
  near(r.wearMm3,slick.wearCoefficient*slick.dryMassKg*g*8000*slick.trips/slick.hardnessMPa);
  const partial=simulate(path,{...slick,friction:.06});
  assert.ok(partial.slideDistanceM>0 && partial.slideDistanceM<r.slideDistanceM);
  near(simulate(path,{...slick,hardnessMPa:240}).wearMm3, r.wearMm3/2);
  near(simulate(path,{...slick,trips:3000}).wearMm3, r.wearMm3*3);
});

test('support bending, lateral deflection and rainflow half cycles use the declared material curve', () => {
  const result=simulate(path,dry), d=dry.supportDiameterM, L=dry.supportLengthM;
  const I=Math.PI*d**4/64, F=dry.dryMassKg*dry.brakingMps2;
  const compression=dry.dryMassKg*g/(Math.PI*d**2/4)*1e-6;
  const braking=F*(L+dry.dryCgM)*d/(2*I)*1e-6, accel=braking/2;
  near(result.peakStressMPa, compression+braking);
  near(result.peakDeflectionMm,1000*F*(L**3/3+dry.dryCgM*L**2/2)/(dry.youngsModulusGPa*1e9*I));
  const softer=simulate(path,{...dry,youngsModulusGPa:dry.youngsModulusGPa/2});
  near(softer.peakDeflectionMm,2*result.peakDeflectionMm);
  assert.equal(softer.peakStressMPa,result.peakStressMPa);
  // The most stressed outer fibre goes 0, C, C-A, C+B, 0 with B>A>C.
  const ranges=[compression,accel,accel+braking,compression+braking];
  const damage=ranges.reduce((sum,r)=>sum+.5*(r/(2*dry.fatigueAmplitudeMPa))**dry.fatigueSlope,0);
  near(result.fatigueDamage,damage*dry.trips/dry.fatigueReferenceCycles);
  near(simulate(path,{...dry,trips:500}).fatigueDamage,result.fatigueDamage/2);
  near(simulate(path,{...dry,fatigueAmplitudeMPa:90}).fatigueDamage,result.fatigueDamage/32);
});

test('a tall dry vessel on a thin column triggers tipping, yield, deformation and fatigue warnings', () => {
  const r=simulate(path,{...dry,heightM:2,dryCgM:1.7,supportDiameterM:.004,fatigueAmplitudeMPa:2});
  assert.ok(r.tipMarginM<0);
  for (const name of ['tip','large-deflection','yield','fatigue']) assert.ok(r.flags.includes(name),name);
  assert.ok(r.fatigueDamage>1);
  assert.equal(r.physicalValidated,false);
  assert.equal(r.simulationOnly,true);
  assert.equal(r.hardwareCommands,false);
  assert.equal(r.paidModelCalls,0);
});

test('repeatable input binding, complete declarations and bounded execution', () => {
  const copy=structuredClone({path,wet});
  const r=simulate(path,wet);
  assert.deepEqual(simulate(path,wet),r);
  assert.deepEqual({path,wet},copy);
  assert.equal(r.reportSha256,path.reportSha256);
  assert.equal(r.loadSha256,spatialEngineHash(wet));
  assert.ok(r.assumptions.some(x=>x.includes('illustrative')));
  for(const k of Object.keys(wet)) {
    const bad={...wet};
    delete bad[k];
    assert.throws(()=>simulate(path,bad),k);
  }
  for (const edit of [{fillFraction:1},{dampingRatio:1},{dryCgM:.9},{speedMps:'1'},{trips:3.2},
    {yieldMPa:Infinity},{friction:-1},{hardwareCommands:true},{fatigueReferenceCycles:1.5}]) {
    assert.throws(()=>simulate(path,{...wet,...edit}));
  }
  const long=runSiteRehearsal(rehearsalFromWorld({...path.world,width:50},{x:47,z:2.05}));
  assert.throws(()=>simulate(long,{...wet,speedMps:.01}),/30 minutes/);
  assert.throws(()=>simulate(long,{...wet,widthM:.05,speedMps:.03}),/250,000/);
});

test('unreviewed, blocked, tampered, malformed and mismatched routes cannot silently produce results', () => {
  for(const edit of [{mapReviewed:false},{scaleReviewed:false},{provenance:'generated'}]) {
    const gated=runSiteRehearsal(rehearsalFromWorld({...path.world,...edit}));
    assert.throws(()=>simulate(gated,wet),/planned/);
  }
  const blocked=runSiteRehearsal(rehearsalFromWorld(path.world,{x:.01,z:.01}));
  assert.throws(()=>simulate(blocked,wet),/planned/);
  const changed=structuredClone(path);
  changed.current.distance++;
  assert.throws(()=>simulate(changed,wet),/digest/);
  const { reportSha256, ...body }=changed;
  assert.throws(()=>simulate({...body,reportSha256:spatialEngineHash(body)},wet),/length/);
  body.current.route[1]=body.current.route[0];
  assert.throws(()=>simulate({...body,reportSha256:spatialEngineHash(body)},wet),/duplicate/);
});
