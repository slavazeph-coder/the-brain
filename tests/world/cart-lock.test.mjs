import assert from 'node:assert/strict';
import test from 'node:test';
import { beginCartLock, cartLockFrames, confirmCartLock, observeCartLock } from '../../brainsnn-r3f-app/public/connect/replay/cart-lock.mjs';

const frames = cartLockFrames();
function through(index) {
  let state=beginCartLock(frames[0]);
  for(const frame of frames.slice(1,index+1)) state=observeCartLock(state,frame);
  return state;
}

test('associates by position and appearance despite changing detection labels',()=>{
  const initial=through(0), next=through(1);
  assert.equal(initial.last.label,'A');
  assert.equal(next.last.label,'B');
  assert.equal(next.status,'locked');
  assert.deepEqual(next.velocity,{x:1,z:0});
  assert.equal(next.matches.find(m=>m.sample.label==='A').eligible,false);
  // Detection order is not part of identity either.
  const reversed=observeCartLock(initial,{...frames[1],detections:[...frames[1].detections].reverse()});
  assert.deepEqual(reversed.last,next.last);
});

test('occlusion and similar carts hold identity; no nearest-object switch',()=>{
  const last=through(1).last;
  for(const [index,expected] of [[2,'lost'],[3,'ambiguous']]){
    const result=through(index);
    assert.equal(result.status,expected);
    assert.deepEqual(result.last,last);
    assert.equal(result.candidate,null);
    assert.throws(()=>confirmCartLock(result),/Two consecutive/);
  }
  assert.equal(through(3).matches.filter(m=>m.eligible).length,2);
});

test('two unique observations allow a manual recheck, not an automatic lock',()=>{
  const first=through(4), second=through(5), skipped=through(6);
  assert.equal(first.candidate.count,1);
  assert.equal(first.readiness,false);
  assert.throws(()=>confirmCartLock(first),/Two consecutive/);
  assert.equal(second.status,'recheck');
  assert.equal(second.candidate.count,2);
  assert.equal(second.readiness,true);
  assert.equal(second.last.tick,1);
  assert.equal(skipped.status,'recheck');
  assert.equal(skipped.last.tick,1);
  assert.equal(skipped.candidate.count,2);
  const confirmed=confirmCartLock(second);
  assert.equal(confirmed.status,'locked');
  assert.equal(confirmed.last.tick,5);
  const continued=observeCartLock(confirmed,frames[6]);
  assert.equal(continued.status,'locked');
  assert.equal(continued.last.tick,6);
  assert.equal(continued.last.label,'B');
});

test('a loss interrupts the consecutive-recovery requirement',()=>{
  const first=through(4);
  const empty=observeCartLock(first,{tick:5,detections:[]});
  assert.equal(empty.status,'lost');
  assert.equal(empty.candidate,null);
  const next=observeCartLock(empty,frames[6]);
  assert.equal(next.status,'recheck');
  assert.equal(next.candidate.count,1);
  assert.equal(next.readiness,false);
});

test('camera steering is bounded, and appearance alone cannot retain identity',()=>{
  const lock=through(1);
  const absent=observeCartLock(lock,{tick:2,detections:[{label:'A',x:10,z:2.7,appearance:[.28,.8]}]});
  assert.equal(absent.status,'lost');
  assert.equal(absent.matches[0].eligible,false);
  assert.ok(absent.matches[0].motionError>2.4);
  assert.ok(Math.abs(absent.pan-lock.pan)<=22);
  const offscreen=observeCartLock(beginCartLock(frames[0]),{tick:1,detections:[{label:'A',x:2,z:0,appearance:[.28,.8]}]});
  assert.equal(offscreen.matches[0].inView,false);
  assert.equal(offscreen.status,'lost');
});

test('invalid and nonconsecutive observations fail instead of selecting a cart',()=>{
  const initial=beginCartLock(frames[0]);
  assert.throws(()=>observeCartLock(initial,frames[2]),/consecutive/);
  for(const detections of [null,[{label:'A',x:NaN,z:1,appearance:[.28,.8]}],[{label:'A',x:3,z:2,appearance:[.28]}],[...frames[1].detections,frames[1].detections[0]]]){
    assert.throws(()=>observeCartLock(initial,{tick:1,detections}),/camera frame/);
  }
});
