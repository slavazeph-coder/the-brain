import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {validateRecord,verifyRecord,computeMetrics,compareEpisodes,makeStudy,normalizeTask} from '../../brainsnn-r3f-app/public/world/embodied-evidence.mjs';
import {reviewEmbodiedRecord} from '../../brainsnn-r3f-app/public/world/embodied-tools.mjs';
const source=await readFile(new URL('../../brainsnn-r3f-app/public/world/examples/embodied/mujoco-study.json',import.meta.url),'utf8');
const fixture=()=>JSON.parse(source);

test('native recording preserves causal action/observation intervals and reproduced metrics',async()=>{
  const record=await verifyRecord(fixture());assert.equal(record.episodes.length,2);assert.equal(record.pairs.length,1);
  for(const e of record.episodes){assert.equal(e.frames.length,201);assert.equal(e.frames.at(-1).tS,4);assert.equal(e.metrics.heldAfterRelease,true);assert.ok(e.frames.some(f=>f.observation.contactCount>0&&f.observation.normalForceN[0]>.1));assert.deepEqual(e.metrics,computeMetrics(e.frames,e.task,e.runtime,true));}
  assert.ok(record.episodes.find(e=>e.controller.kind==='snn').metrics.neuralSpikeCount>100);
});
test('review rejects changed metrics, clocks, action bounds and unsupported evidence',()=>{
  const mutations=[e=>e.metrics.heldAfterRelease=false,e=>e.frames[20].neural.observedAtS=e.frames[20].tS,e=>e.frames[20].action.gripN=20,e=>e.frames[1].seq=2,e=>e.evidence.biological=true,e=>e.runtime.biological=true,e=>e.controller.biological=true,e=>e.frames[20].observation.frameId='different',e=>e.frames[20].observation.objectQuaternionWxyz=[0,0,0,0]];
  for(const mutate of mutations){const v=fixture();mutate(v.episodes[0]);assert.throws(()=>validateRecord(v));}
});
test('embedded model bytes are independently bound to runtime hash',async()=>{const v=fixture();v.episodes[0].runtime.modelXml+='\n';await assert.rejects(verifyRecord(v),/model hash/);});
test('native pad geometry rejects malformed orientation, size, identity and unsupported display overrides',()=>{
  const geometry=()=>({pads:['left','right'].map(side=>({side,positionM:[0,0,.1],quaternionWxyz:[1,0,0,0],sizeM:[.06,.042,.018]}))});
  const v=fixture();v.episodes[0].frames[0].observation.geometry=geometry();validateRecord(v);
  for(const mutate of[g=>g.pads[0].quaternionWxyz=[0,0,0,0],g=>g.pads[1].sizeM=[-1,.042,.018],g=>g.pads[1].side='left',g=>g.pads[0].positionM=[Infinity,0,0],g=>g.objectSizeM=[999,999,999]]){
    const g=geometry();mutate(g);v.episodes[0].frames[0].observation.geometry=g;assert.throws(()=>validateRecord(v));
  }
});
test('comparison requires identical task, model, seed and ablation',()=>{
  const v=fixture();assert.equal(compareEpisodes(v.episodes).length,1);
  for(const mutate of[e=>e.task.seed++,e=>e.runtime.modelSha256='f'.repeat(64),e=>e.controller.ablation='no-touch',e=>e.task.split='held-out']){const copy=fixture();mutate(copy.episodes[1]);assert.equal(compareEpisodes(copy.episodes).length,0);}
  assert.throws(()=>makeStudy([v.episodes[0],v.episodes[0]]),/Duplicate/);
});
test('failed trial retains its prefix and cannot claim a performance delta',()=>{
  const v=fixture(),e=v.episodes[1];e.status='failed';e.failure={stage:'cancelled',type:'Error',message:'User cancelled'};e.frames=e.frames.slice(0,25);e.metrics=computeMetrics(e.frames,e.task,e.runtime,false);v.pairs=compareEpisodes(v.episodes);
  validateRecord(v);assert.equal(e.metrics.heldAfterRelease,false);assert.equal(v.pairs[0].comparable,false);assert.equal(v.pairs[0].heldDifference,null);
});
test('Grace review uses the same trace validator and never creates a motor command',async()=>{
  const r=await reviewEmbodiedRecord(source);assert.match(r.sourceSha256,/^[a-f0-9]{64}$/);assert.equal(r.dispatchAllowed,false);assert.equal(r.sourceExecution,'imported-declaration');assert.equal(r.trials.length,2);
  const v=fixture();v.pairs[0].peakForceDifferenceN=100;await assert.rejects(reviewEmbodiedRecord(JSON.stringify(v)),/Comparison/);
});
test('unbounded configurations and unknown task fields fail before loading physics',()=>{
  for(const input of[{durationS:100},{durationS:3.333},{seed:-1},{massKg:NaN},{maxGripN:100},{visionEnabled:'yes'},{arbitrary:1}])assert.throws(()=>normalizeTask(input));
});
