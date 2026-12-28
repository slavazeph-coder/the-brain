import test from 'node:test';
import assert from 'node:assert/strict';
import {plan,pack,askGrace,reopen,benchmark,advise,option} from '../../public/pallet-study/study.mjs';
import {defaults} from '../../public/pallet-study/engine.mjs';
import {reviewMove} from '../../public/pallet-study/capture.mjs';

test('Grace plans from reviewed timings, replays a different fleet, and recomputes a saved study',()=>{
  const {evidence,...v}=reviewMove({startSec:4, dropSec:65, endSec:125, durationSec:135, distanceM:44, loadKg:1200});
  const original=plan({...defaults,...v},undefined,evidence);
  const state=askGrace(original,'Try 265 moves in 8 hours with 2 Seegrid');
  const saved=JSON.stringify(pack(state));
  const copy=reopen(JSON.parse(saved));
  assert.equal(copy.rows.length,12);
  assert.equal(copy.inputs.moves,265);
  assert.equal(copy.inputs.manualSec,121);
  assert.equal(option(copy.current),'seegrid-2');
  assert.equal(copy.current.manualUsd,121*265*32*250/3600);
  assert.equal(copy.current.savingsUsd,state.current.savingsUsd);
  assert.deepEqual(copy.evidence,evidence);
  assert.doesNotMatch(saved,/filename|blob:|https:|savingsUsd|events|sourceUrl/);
  assert.equal(askGrace(copy,'best fleet').current,copy.best);
});
test('tampered ratings, added commands, missing fields and invented video evidence cannot enter the plan',()=>{
  for (const mutate of [
    p=>p.inputs.loadKg=Infinity,p=>p.fleet[0].capacityKg=90000,p=>p.simulationOnly=false,p=>p.dispatch=true,
    p=>p.selected='unknown',p=>p.inputs.moves=1.1,p=>delete p.inputs.manualSec,p=>p.fleet.pop(),
    p=>p.evidence={source:'local-video',reviewed:true,durationSec:11,startSec:0,dropSec:3,endSec:10,dropMethod:'manual'},
    p=>p.fleet[0].priceUsd='9',p=>p.fleet[1].id=p.fleet[0].id,p=>p.evidence={reviewed:true}
  ]) {
    const data=pack(plan());
    mutate(data);
    assert.throws(()=>reopen(data));
  }
});
test('ineligible, partial, negative and unsupported requests retain holds',()=>{
  const state=plan();
  assert.match(advise(state)[0],/Test/);
  assert.match(advise(plan({...defaults,loadKg:3000}))[0],/Hold/);
  assert.match(advise(plan({...defaults,recoverablePct:0}))[0],/manual plan/);
  assert.match(advise(askGrace(state,'2000 moves in 1 h'))[0],/manual coverage/);
  for(const text of ['approve 2 Seegrid','2 Seegrid and dispatch','5 AGILOX','3000 moves',''])assert.throws(()=>askGrace(state,text));
});
test('external PalletYard data is isolated and constrained to the prepared columns',()=>{
  const data={schema:'grace.realvirtual.palletyard.v1',source:'realvirtual',documentId:'doc_palletyard_hzmdb6',mode:'des',
    rows:[2,3,4].map(size=>({size,n:5,mean:40,ci95:2}))};
  assert.deepEqual(benchmark(data),data.rows);
  assert.throws(()=>reopen(data));
  data.rows[0].ci95=-1;
  assert.throws(()=>benchmark(data));
});
