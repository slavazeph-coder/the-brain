import test from 'node:test';
import assert from 'node:assert/strict';
import {capacityTrials} from '../../public/pallet-study/flow.mjs';
import {defaults,simulate} from '../../public/pallet-study/engine.mjs';
import {comparePhysics} from '../../public/pallet-study/physics.mjs';

const run=(distanceM,model,moves=1200)=>{
  const input={...defaults,shiftHours:1,moves,distanceM};
  const row=comparePhysics(input).find(x=>x.size===4&&x.profile.id===model);
  return {input,row};
};
test('short route queues at pickup, long route at the shared aisle',()=>{
  for(const [d,m,expected] of [[8,'seegrid','pickup'],[350,'visionnav','zone']]){
    const {input,row}=run(d,m);
    const result=capacityTrials(input,row);
    assert.equal(result.best.id,expected);
    assert.ok(result.best.waitSec>0 && result.best.extra>0);
    assert.equal(result.completed,row.completed);
    assert.ok(result.stations.every(s=>s.completed<=input.moves));
    assert.deepEqual(result,capacityTrials(input,row));
  }
});
test('sales estimates remain fixed under a paired delay and no additional credit after fulfilling demand',()=>{
  const {input,row}=run(8,'seegrid',90);
  const before=JSON.stringify(row);
  assert.equal(capacityTrials(input,row).best,null);
  const disrupted=capacityTrials(input,row,'pickup',45);
  assert.ok(disrupted.completed<90 && disrupted.best?.extra>0);
  assert.equal(JSON.stringify(row),before);
  assert.throws(()=>capacityTrials(input,row,'pickup',0));
  assert.throws(()=>capacityTrials(input,row,'made up',45));
  assert.throws(()=>simulate(input,row.profile,4,{parallel:'unauthorized'}));
  assert.throws(()=>capacityTrials(input,{...row,eligible:false}));
});
test('an extra station adds no capacity for a single truck, and cannot release a physical hold',()=>{
  const row=comparePhysics().find(r=>r.eligible&&r.size===1);
  assert.ok(capacityTrials(defaults,row,'zone',15).stations.every(s=>s.extra===0));
  assert.throws(()=>capacityTrials(defaults,{...row,physics:{...row.physics,hold:true}}));
});
