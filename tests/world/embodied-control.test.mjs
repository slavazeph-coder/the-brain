import test from 'node:test';
import assert from 'node:assert/strict';
import {createController, sensoryFeatures, initialNeural} from '../../brainsnn-r3f-app/public/world/embodied-control.mjs';
const obs=(tS=0,force=.2,slip=0)=>({tS,normalForceN:[force,force],slipMps:[slip,slip],jointPositionRad:[.01,-.01],objectVelocityMps:[0,0,-slip],objectVisible:true});
test('persistent LIF feedback changes the actuator from sensed force and retains causal spikes',()=>{
  const c=createController('snn'),a=c.step(obs(),.02),b=c.step(obs(.02),.02);
  assert(a.neural.spikes.length>0);assert(b.gripN>a.gripN);
  assert(b.neural.spikes.every(s=>s.tMs>20&&s.tMs<=40));
  c.reset();assert.deepEqual(c.step(obs(),.02),a);
  const overloaded=createController('snn');assert(overloaded.step(obs(0,3),.02).gripN<a.gripN);
});
test('controller reads no hidden mass, friction or disturbance configuration',()=>{
  const a=createController('snn',{maxGripN:8,massKg:.03,frictionAfter:.01,disturbanceAtS:.1});
  const b=createController('snn',{maxGripN:8,massKg:.3,frictionAfter:1.5,disturbanceAtS:9});
  for(let i=0;i<50;i++)assert.deepEqual(a.step(obs(i*.02,.8,i>20?.03:0),.02),b.step(obs(i*.02,.8,i>20?.03:0),.02));
});
test('information ablation, clock validation and action bounds are enforced',()=>{
  const o={...obs(0,2,.1),objectVisible:false};
  assert.equal(sensoryFeatures(o,'no-touch').slipMps,0);
  assert.equal(sensoryFeatures(o,'no-touch').normalN,0);
  assert.equal(sensoryFeatures(o,'no-proprioception').bendRad,0);
  const c=createController('feedback',{maxGripN:.3});assert(c.step(obs(0,0),.02).gripN<=.15);
  for(let i=1;i<40;i++)assert(c.step(obs(i*.02,.01,.2),.02).gripN<=.3);
  assert.throws(()=>c.step(obs(0),.02),/clock/);
  assert.throws(()=>createController('snn').step(obs(0,NaN),.02),/finite/);
  assert.throws(()=>createController('snn').step(obs(),.0105),/whole/);
  assert.throws(()=>createController('cl-sdk'),/native adapter/);
  assert.equal(initialNeural('snn').spikes.length,0);
});
