import assert from 'node:assert/strict';
import test from 'node:test';
import { sampleSiteRehearsal as sample, runSiteRehearsal as run, verifySiteRehearsal as verify,
  registerSiteAnchors, alignSitePoints, compareSiteMaps, rehearsalFromWorld } from '../../brainsnn-r3f-app/public/world/site-rehearsal.mjs';
import { sampleSpatialEngineRequest, runSpatialEngine } from '../../brainsnn-r3f-app/public/world/spatial-engine.mjs';

const delivery = {id:'delivery',name:'Delivery',x:6,z:7.6,w:1.3,d:2,h:1.2};

test('one branch preserves its source and couples the two sheets, signals, assets and route',()=>{
  const request=sample(), copy=structuredClone(request), report=run(request);
  assert.deepEqual(request,copy);
  assert.equal(report.decision,'baseline');
  assert.equal(report.assets.objects.length,12);
  assert.equal(report.sensors.timeline.alignedTicks,17);
  assert.equal(report.process.reachableOutlets.length,1);
  assert.equal(run({...request,closed:['V-101','V-102']}).process.reachableOutlets.length,0);
  const other=run({...request,closed:['V-101'],selected:'V-102',additions:[delivery]});
  assert.equal(other.decision,'reroute');
  assert.ok(other.process.paths[0].tags.includes('V-102'));
  assert.equal(other.worldSha256,report.worldSha256);
  assert.equal(other.baseline.distance,11.242316);
  assert.equal(other.current.distance,15.074997);
  assert.equal(other.deltaM,3.832681);
  assert.deepEqual(other.changes.added,['delivery']);
  assert.equal(other.hardwareCommands,false);
  assert.equal(other.paidModelCalls,0);
  assert.equal(other.simulationOnly,true);
  assert.deepEqual(run(request),report);
});

test('replay binds both input and computed outputs without trusting authority flags',()=>{
  const request=sample(), report=run(request);
  assert.deepEqual(verify(JSON.parse(JSON.stringify(report)),request),
    {valid:true,recomputed:true,reportSha256:report.reportSha256,authenticatesAuthor:false});
  for(const mutation of [{hardwareCommands:true},{simulationOnly:false},{process:null},{extra:true},{reportSha256:'0'.repeat(64)}])
    assert.throws(()=>verify({...report,...mutation},request),/differs/);
  assert.throws(()=>verify(report,{...request,selected:'V-102'}),/differs/);
});

test('review gates survive import, new obstacles and generated or incomplete maps',()=>{
  const request=sample();
  for(const edit of [{provenance:'generated'},{scaleReviewed:false},{mapReviewed:false}]){
    const next=run({...request,world:{...request.world,...edit},additions:[delivery]});
    assert.equal(next.decision,'review_required');
    assert.deepEqual(next.current.route,[]);
    assert.equal(next.assets,null);
    assert.equal(next.deltaM,null);
  }
  const blocked=run({...request,additions:[{...delivery,x:1,z:8}]});
  assert.equal(blocked.decision,'blocked');
  assert.match(blocked.why,/start/i);
  assert.equal(blocked.baseline.status,'planned');
  assert.equal(run({...request,goal:{x:17,z:6}}).decision,'blocked');
  assert.equal(run({...request,additions:[{...delivery,x:11,z:9.9}]}).decision,'unchanged');
});

test('Worlds and verified Spatial Engine receipts retain source geometry, goal and robot',()=>{
  const request=sampleSpatialEngineRequest();
  request.robot.width=.46;
  const receipt=runSpatialEngine(request), next=rehearsalFromWorld(receipt);
  assert.deepEqual(next.world,receipt.world);
  assert.deepEqual(next.goal,request.goal);
  assert.equal(next.robot.width,.46);
  const report=run(next);
  assert.equal(report.process,null);
  assert.equal(report.sensors,null);
  assert.equal(report.registration,null);
  assert.ok(Math.abs(receipt.route.distance-report.current.distance)<.000001);
  receipt.world.start.x++;
  assert.throws(()=>rehearsalFromWorld(receipt),/digest/i);
});

test('landmarks handle yaw, scale, origin and an independent error sample',()=>{
  const fit=[[0,0,3,4],[1,0,3,6],[0,1,1,4]];
  const r=registerSiteAnchors({fit,check:[[1,1,1.03,6.04]]});
  assert.equal(r.angleDeg,90);
  assert.equal(r.checkRMSE,.05);
  assert.equal(r.fitRMSE,0);
  assert.equal(r.physicalValidated,false);
  assert.deepEqual(alignSitePoints([[1,.5,1,'rack']],{fit}),[[1,1,6,'rack']]);
  assert.equal(registerSiteAnchors({fit}).checkRMSE,null);
  assert.throws(()=>registerSiteAnchors({fit,check:[fit[0]]}),/reuse/);
  assert.throws(()=>registerSiteAnchors({fit:[[0,0,0,0],[1,0,0,0]]}),/degenerate/);
  assert.throws(()=>alignSitePoints([[NaN,0,0,'bin']],{fit}),/XYZ/);
});

test('map comparisons require matching bounds and cannot silently clear missing objects',()=>{
  const {world}=sample(), changed=structuredClone(world);
  const old=changed.objects.pop();
  changed.objects[0].x+=.5;
  changed.objects[1].kind='no-go';
  changed.objects.push(delivery);
  const result=compareSiteMaps(world,changed);
  assert.deepEqual(result.missing,[old.id]);
  assert.deepEqual(result.added,['delivery']);
  assert.equal(result.changed[0].shiftM,.5);
  assert.equal(result.changed[1].reclassified,true);
  assert.equal(result.removalsApproved,false);
  assert.throws(()=>compareSiteMaps(world,{...changed,width:19}),/bounds/);
});

test('polygon floors stay polygons and box exports require full rectangles',()=>{
  const {world}=sample();
  const polygon=[[0,0],[18,0],[18,12],[1,12]];
  const rectangle=[[0,0],[18,0],[18,12],[0,12]];
  assert.equal(run(rehearsalFromWorld({...world,floor:polygon})).assets,null);
  assert.equal(run(rehearsalFromWorld({...world,floor:rectangle})).assets.objects.length,12);
  assert.throws(()=>rehearsalFromWorld({...world,floor:false}),/vertices/);
});

test('invalid requests do not degrade to a default class, review state, robot or authority',()=>{
  const request=sample(), {world}=request;
  for(const edit of [{schema:'v2'},{hardwareCommands:true},{robot:{...request.robot,margin:-.1}},{goal:{x:20,z:1}},
    {world:{...world,provenance:'guessed'}},{additions:[{...delivery,kind:'free'}]},{additions:[{...delivery,id:undefined}]},
    {additions:[delivery,delivery]},{additions:Array(17).fill(delivery)},{selected:'missing'},{network:null},
    {world:{...world,name:'x'.repeat(1048576)}}])assert.throws(()=>run({...request,...edit}));
});
