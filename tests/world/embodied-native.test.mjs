import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import load from '../../brainsnn-r3f-app/node_modules/@mujoco/mujoco/mujoco.js';
import {createEmbodiedPhysics} from '../../brainsnn-r3f-app/public/world/embodied-physics.mjs';
import {createController,initialNeural} from '../../brainsnn-r3f-app/public/world/embodied-control.mjs';
import {DEFAULT_TASK,computeMetrics,validateEpisode} from '../../brainsnn-r3f-app/public/world/embodied-evidence.mjs';
const xml=await readFile(new URL('../../brainsnn-r3f-app/public/world/embodied-fixture.xml',import.meta.url),'utf8');
const mj=await load();
async function rollout(kind='snn',task={...DEFAULT_TASK},fixed=null){
  const env=await createEmbodiedPhysics(mj,xml,task),controller=createController(kind,task),frames=[];
  try{let obs=env.reset(task.seed);frames.push({seq:0,tS:0,observation:obs,neural:initialNeural(kind),action:{gripN:0}});
    for(let i=1;i<=Math.round(task.durationS/task.controlDtS);i++){const out=controller.step(obs,task.controlDtS),gripN=fixed??out.gripN;obs=env.step(gripN,task.controlDtS);frames.push({seq:i,tS:obs.tS,observation:obs,neural:out.neural,action:{gripN}});}
    const runtime={...env.metadata(),policyExecuted:true},episode={schema:'brainsnn-embodied-episode/v1',origin:'simulated',runtime,task,controller:controller.metadata(),frames,status:'completed',failure:null,evidence:{physics:'native-simulation',biological:false,physicalRobot:false,controllerLearning:'fixed-rule-adaptation'},metrics:computeMetrics(frames,task,runtime,true)};return validateEpisode(episode);
  }finally{env.close();}
}
test('actual WASM contact forces and gravity distinguish no grip from a retained grasp',async()=>{
  const falling=await rollout('feedback',{...DEFAULT_TASK},0),held=await rollout('feedback',{...DEFAULT_TASK},4);
  assert.ok(falling.metrics.finalObjectHeightM<.04);assert.equal(falling.metrics.heldAfterRelease,false);assert.equal(held.metrics.heldAfterRelease,true);assert.ok(held.metrics.peakNormalForceN>2);
  assert.ok(held.frames.some(f=>Math.abs(f.observation.jointPositionRad[0])>.001));assert.ok(held.frames.some(f=>Math.abs(f.observation.taxelPositionsM[0][0]-held.frames[0].observation.taxelPositionsM[0][0])>.01));
});
test('actual sensory controllers close the native loop and deterministic resets reproduce it',async()=>{
  const a=await rollout('snn'),b=await rollout('snn'),baseline=await rollout('feedback');
  assert.deepEqual(a.frames,b.frames);assert.equal(a.metrics.heldAfterRelease,true);assert.ok(a.metrics.neuralSpikeCount>0);assert.equal(baseline.metrics.neuralSpikeCount,0);assert.notDeepEqual(a.frames.map(f=>f.action),baseline.frames.map(f=>f.action));assert.equal(a.metrics.forceLimitViolations,0);
});
test('friction disturbance changes contact response without changing controller inputs directly',async()=>{
  const low=await rollout('feedback',{...DEFAULT_TASK,frictionAfter:.12},1),high=await rollout('feedback',{...DEFAULT_TASK,frictionAfter:.8},1);
  assert.equal(low.metrics.dropped,true);assert.equal(high.metrics.heldAfterRelease,true);assert.ok(low.metrics.slipDistanceM>high.metrics.slipDistanceM);
});
