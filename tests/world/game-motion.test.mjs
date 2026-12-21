import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createRoutePlayback} from '../../brainsnn-r3f-app/public/world/game-motion.mjs';
import {LEVELS,roomFor,run,score} from '../../brainsnn-r3f-app/public/world/game-core.mjs';

test('time profile covers the distance along each edge including repeated vertices',()=>{
  const player=createRoutePlayback([{x:0,z:0},{x:1,z:0},{x:1,z:0},{x:1,z:7}]);
  assert.equal(player.length,8);
  const mid=player.sample(.5);
  assert.equal(mid.x,1);
  assert.equal(mid.z,3);
  assert.equal(mid.distanceM,4);
  assert.equal(mid.speed,1);
  assert.ok(Math.abs(mid.cursor-(2+3/7)/3)<1e-10);
  assert.equal(player.sample(-1).speed,0);
  assert.equal(player.sample(2).speed,0);
  assert.equal(player.sample(0).distanceM,0);
  assert.equal(player.sample(1).distanceM,8);
  assert.ok(player.sample(.05).accel>0);
  assert.ok(player.sample(.95).accel<0);
  assert.ok(Math.abs(player.sample(.95).progress+player.sample(.05).progress-1)<1e-10);
  const corner=player.sample(.22);
  assert.ok(corner.trail.some(p=>p.x===1&&p.z===0));
  assert.ok(corner.trail.every(p=>p.x===1||p.z===0));
});

test('sampling a solved route is deterministic and preserves score, clearances and every vertex',()=>{
  for (const level of LEVELS.filter(l=>!l.unscored)) {
    const world=roomFor(level), outcome=run(level,world);
    if(!outcome.reached) continue;
    const copy=structuredClone(outcome), route=outcome.result.route;
    const player=createRoutePlayback(route);
    assert.ok(Math.abs(player.length-outcome.metres)<1e-8);
    let distance=-1;
    for (let n=0; n<=250; n++){
      const p=player.sample(n/250), scaled=p.cursor*(route.length-1);
      const a=route[Math.floor(scaled)],b=route[Math.ceil(scaled)],f=scaled%1;
      assert.ok(Math.hypot(p.x-a.x-f*(b.x-a.x),p.z-a.z-f*(b.z-a.z))<1e-8);
      assert.ok(p.distanceM>=distance);
      assert.ok(Math.abs(p.turn)<=1 && Number.isFinite(p.heading) && Math.abs(p.accel)<=1);
      distance=p.distanceM;
    }
    assert.deepEqual(player.sample(.25),createRoutePlayback(route).sample(.25));
    assert.deepEqual(outcome,copy);
    assert.deepEqual(score(level,outcome,copy),score(level,copy,copy));
  }
});

test('zero distance keeps robot stationary and invalid playback data is rejected',()=>{
  const point={x:-2,z:5};
  for(const points of [[point],[point,point]]) {
    const still=createRoutePlayback(points).sample(.47);
    assert.equal(still.x,point.x);assert.equal(still.z,point.z);
    assert.equal(still.speed,0);assert.deepEqual(still.trail,[]);
  }
  assert.throws(()=>createRoutePlayback([]));
  assert.throws(()=>createRoutePlayback([{x:Infinity,z:0}]));
  assert.throws(()=>createRoutePlayback([point]).sample(NaN));
});
