import assert from 'node:assert/strict';
import test from 'node:test';
import { spatialEngineHash as hash } from '../../brainsnn-r3f-app/public/world/spatial-engine.mjs';
import { sampleSiteRehearsal,runSiteRehearsal } from '../../brainsnn-r3f-app/public/world/site-rehearsal.mjs';
import { SITE_ROBOT_BRANDS,sampleSiteRobot,prepareSiteRobot,verifySiteRobotPlan,
  sampleSiteRobotTelemetry,compareSiteRobotTelemetry as compare,createSiteRobotAdapter } from '../../brainsnn-r3f-app/public/world/site-robot-bridge.mjs';

const input=sampleSiteRehearsal();
const report=runSiteRehearsal(input);
const profile=sampleSiteRobot(report,input,'Pudu');
const plan=prepareSiteRobot(report,profile,input);
const loop=sampleSiteRobotTelemetry(plan);
const stamp=p=>p.header.stamp.sec*1e9+p.header.stamp.nanosec;
const rehash=p=>{const {planSha256,...body}=p;return {...body,planSha256:hash(body)};};
const untrusted=value=>{
  assert.equal(value.hardwareCommands,false);
  assert.equal(value.deviceQualified,false);
  assert.equal(value.simulationOnly,true);
  assert.equal(value.paidModelCalls,0);
};
test('profile labels do not introduce OEM assumptions, grants, or speed overrides',()=>{
  const before=hash(input);
  assert.deepEqual(SITE_ROBOT_BRANDS,['Pudu','Gausium','Keenon','Yunji','Other']);
  for(const brand of SITE_ROBOT_BRANDS){
    const p=prepareSiteRobot(report,sampleSiteRobot(report,input,brand),input);
    assert.equal(p.brand,brand);
    assert.equal(p.robotId,'demo-'+brand.toLowerCase());
    assert.equal(p.routeSha256,plan.routeSha256);
    assert.equal(p.distanceM,report.current.distance);
    assert.equal(p.travelSeconds,report.current.travelSeconds);
    untrusted(p);
  }
  assert.equal(before,hash(input));
});

test('Jazzy Path JSON preserves every route point, heading, relative clock, frame and map binding',()=>{
  const {poses}=plan.path;
  assert.equal(plan.messageType,'nav_msgs/msg/Path');
  assert.equal(plan.mapSha256,hash(report.world));
  assert.equal(plan.routeSha256,hash(report.current.route));
  assert.equal(plan.inputSha256,hash(input));
  assert.deepEqual(plan.path.header,{frame_id:'map',stamp:{sec:0,nanosec:0}});
  assert.equal(poses.length,report.current.route.length);
  for(const [i,p] of poses.entries()){
    const point=report.current.route[i];
    assert.deepEqual(p.pose.position,{x:point.x,y:-point.z,z:0});
    assert.equal(p.header.frame_id,'map');
    assert(Number.isInteger(p.header.stamp.sec)&&p.header.stamp.sec>=0);
    assert(Number.isInteger(p.header.stamp.nanosec)&&p.header.stamp.nanosec>=0&&p.header.stamp.nanosec<1e9);
    assert(i===0?stamp(p)===0:stamp(p)>stamp(poses[i-1]));
    const q=p.pose.orientation;
    assert(Math.abs(Math.hypot(q.x,q.y,q.z,q.w)-1)<1e-12);
    if(i<poses.length-1){
      const next=poses[i+1].pose.position;
      const dx=next.x-p.pose.position.x,dy=next.y-p.pose.position.y,d=Math.hypot(dx,dy);
      assert(Math.abs((1-2*q.z*q.z)-dx/d)<1e-12);
      assert(Math.abs(2*q.z*q.w-dy/d)<1e-12);
    }
  }
  assert(Math.abs(stamp(poses.at(-1))/1e9-report.current.travelSeconds)<=.000001);
  const check=verifySiteRobotPlan(JSON.parse(JSON.stringify(plan)),report,input);
  assert.equal(check.authenticatesAuthor,false);assert.equal(check.valid,true);untrusted(check);
});
test('requires a current reviewed branch, robot fit, frame, turn capability and matching source',()=>{
  for(const change of [{brand:'unrecognized'},{robotId:''},{robotId:'bad\nlabel'},{widthM:1},{depthM:.1},
    {maxSpeedMps:.1},{minMarginM:.5},{turnInPlace:false},{frameId:'odom'},{mapSha256:'0'.repeat(64)},
    {toleranceM:-1},{hardwareCommands:true},{command:'move'},{url:'https://invalid.example'},{speed:'fast'}])
    assert.throws(()=>prepareSiteRobot(report,{...profile,...change},input));
  const overlay={...input,additions:[{id:'delivery',x:6,z:7.6,w:1.3,d:2,h:1.2}]};
  const rerouted=runSiteRehearsal(overlay);
  assert.equal(rerouted.decision,'reroute');
  assert.throws(()=>prepareSiteRobot(rerouted,profile,overlay),/branch/);
  assert.throws(()=>prepareSiteRobot(report,profile,overlay),/differs/);
  const changed=prepareSiteRobot(rerouted,sampleSiteRobot(rerouted,overlay),overlay);
  assert.notEqual(changed.mapSha256,plan.mapSha256);
  assert.throws(()=>compare(changed,loop),/binding/);
  for(const job of [{...input,world:{...input.world,mapReviewed:false}},
    {...input,world:{...input.world,provenance:'generated'}},{...input,goal:{x:17,z:6}}]){
    const r=runSiteRehearsal(job);
    assert.throws(()=>prepareSiteRobot(r,sampleSiteRobot(r,job),job),/planned/);
  }
});
test('recomputation rejects changed path, timing, authority and source even with recomputed outer digests',()=>{
  for(const mutate of [p=>p.path.poses[4].pose.position.y++,p=>p.path.poses[2].header.stamp.sec++,
    p=>p.path.header.frame_id='odom',p=>p.hardwareCommands=true,p=>p.execute='now',
    p=>p.profile.send=true,p=>p.distanceM++,p=>p.world.objects.pop()]){
    const p=structuredClone(plan); mutate(p);
    const modified=rehash(p);
    assert.throws(()=>sampleSiteRobotTelemetry(modified));
    assert.throws(()=>compare(modified,loop));
    assert.throws(()=>verifySiteRobotPlan(modified,report,input));
  }
  const changed=rehash({...plan,reportSha256:'b'.repeat(64)});
  assert.throws(()=>verifySiteRobotPlan(changed,report,input),/bound/);
});
test('a simulation loopback measures position at matched times and exposes lateral deviations',()=>{
  const before=hash(loop), result=compare(plan,loop);
  assert.equal(result.status,'matched');assert.equal(result.source,'simulation');
  assert.equal(result.samples,loop.samples.length);assert.equal(result.rmseM,0);
  assert.equal(result.maxErrorM,0);assert.equal(result.finalErrorM,0);untrusted(result);
  const offset=dy=>({...loop,samples:loop.samples.map(p=>({...p,y:p.y+dy}))});
  assert.equal(compare(plan,offset(.08)).status,'matched');
  const different=compare(plan,offset(.15));
  assert.equal(different.status,'deviation');
  assert.equal(different.rmseM,.15);assert.equal(different.maxErrorM,.15);assert.equal(different.finalErrorM,.15);
  const outlier=structuredClone(loop);outlier.samples[1].x+=.2;
  assert.equal(compare(plan,outlier).status,'deviation');
  assert.equal(compare(plan,outlier).finalErrorM,0);
  assert.equal(hash(loop),before);
});
test('missing intervals and endpoints never count as full sampled coverage',()=>{
  for(const samples of [loop.samples.slice(0,-1),loop.samples.slice(1),[loop.samples[0],loop.samples.at(-1)]]) {
    const result=compare(plan,{...loop,samples});
    assert.equal(result.status,'incomplete');
    assert.equal(result.complete,false);
  }
  assert.equal(compare(plan,{...loop,samples:[loop.samples[0],loop.samples.at(-1)]}).uncoveredIntervals,1);
});
test('reject invalid recording schemas, authorities, frames, ranges, order and oversize data',()=>{
  for(const change of [{source:'delivered'},{frameId:'base_link'},{planSha256:'bad'},{robotId:'demo-keenon'},
    {mapSha256:'bad'},{samples:[]},{samples:Array(20001).fill(loop.samples[0])},{hardwareCommands:true},
    {samples:[loop.samples[0],loop.samples[0]]},{samples:[loop.samples[0],{t:1,x:0,y:Infinity}]},
    {samples:[loop.samples[0],{t:1,x:0,y:0,frameId:'odom'}]},{samples:[loop.samples[0],{t:99999,x:0,y:0}]}])
    assert.throws(()=>compare(plan,{...loop,...change}));
});
const layout={brand:'Pudu',frameId:'floor1',columns:{t:'elapsed',x:'east',y:'north'},timeUnit:'ms',lengthUnit:'mm',
  mapFromLog:{xM:1,yM:2,yawRad:Math.PI/2,reference:'fixture-12'}};
const raw={robotId:plan.robotId,planSha256:plan.planSha256,mapSha256:plan.mapSha256,
  frameId:'floor1',sourceId:'example-12',samples:loop.samples.map(({x,y,t})=>({
    elapsed:1000*t,east:1000*(y-2),north:1000*(1-x)
  }))};
test('declarative import applies explicit time, length, registration and field mapping',()=>{
  const spec=structuredClone(layout);
  const adapter=createSiteRobotAdapter(plan,spec);
  spec.mapFromLog.xM=100;
  const result=adapter.read(raw);
  assert.equal(result.layoutSha256,hash(layout));
  assert.equal(result.rawSha256,hash(raw));
  assert.equal(result.comparison.status,'matched');assert.equal(result.comparison.rmseM,0);
  assert.deepEqual(result.comparison,compare(plan,result.recording));
  assert.equal(result.comparison.source,'recording');
  assert.equal(result.comparison.sourceId,'example-12');
  assert.equal(adapter.execute,undefined);untrusted(adapter);untrusted(result);untrusted(result.comparison);
});
test('driver rejects stale bindings, commands, silent conversions and invalid registration',()=>{
  for(const edit of [{brand:'Keenon'},{frameId:'map'},{lengthUnit:'ft'},{timeUnit:'day'},{hardwareCommands:true},
    {columns:{x:'a',y:'a',t:'b'}},{mapFromLog:{...layout.mapFromLog,reference:''}}])
    assert.throws(()=>createSiteRobotAdapter(plan,{...layout,...edit}));
  const driver=createSiteRobotAdapter(plan,layout);
  for(const edit of [{frameId:'odom'},{robotId:'spare'},{planSha256:'other'},{mapSha256:'other'},
    {command:'run'},{samples:[raw.samples[0],{...raw.samples[1],east:'2'}]},{samples:[raw.samples[0],{...raw.samples[1],go:true}]}])
    assert.throws(()=>driver.read({...raw,...edit}));
});
