import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {analyzeDock,checkInput,motionCsv,registeredReplay} from '../../brainsnn-r3f-app/public/world/dock-analysis.mjs';
import {dockExample,examplePoses} from '../../brainsnn-r3f-app/public/world/dock-example.mjs';
import {frameAt,importRegistered} from '../../brainsnn-r3f-app/public/world/world-replay-core.mjs';
import {project} from '../../brainsnn-r3f-app/public/world/dock-fit.mjs';
import {chapters} from '../../brainsnn-r3f-app/public/world/showcase-features.mjs';
import {workspaceChapters,findToolBySlug} from '../../brainsnn-r3f-app/public/world/playground-catalog.mjs';

test('noisy dock pixels recover motion and lift, with explicit gaps and independent object histories',()=>{
  const data=dockExample(), original=structuredClone(data);
  const report=analyzeDock(data);
  const [lift,load]=report.results;
  assert.deepEqual(original,data);
  assert.equal(lift.accepted,161);
  assert.equal(load.accepted,156);
  assert.equal(report.hardwareCommandsAllowed,false);
  assert.equal(report.physicalValidated,false);
  assert.equal(report.sourceGeometryChanged,false);
  assert.ok(Math.abs(lift.distanceM-10.4)<.25);
  assert.ok(Math.abs(load.observedS-15.4)<1e-6);
  assert.ok(Math.abs(load.baySeconds['02']-6.5)<.2);
  assert.ok(Math.abs(load.samples[87].pose.z-.19)<.05);
  assert.equal(load.samples[51].pose,null);
  assert.equal(load.samples[54].speedMps,null);
  assert.ok(lift.samples[51].pose);
  assert.ok(lift.samples.some(s=>s.raw.inliers.length<15));
  for (const [k,r] of report.results.entries()) for(const sample of r.samples) {
    if (!sample.pose) continue;
    const truth=examplePoses(sample.t)[k];
    assert.ok(Math.hypot(sample.pose.x-truth.x,sample.pose.y-truth.y,sample.pose.z-truth.z)<.15);
  }
  const csv=motionCsv(report).trim().split('\r\n');
  assert.equal(csv.length,323);
  assert.equal(csv.find(x=>x.startsWith('pallet-1,5.1,')),'pallet-1,5.1,insufficient landmarks,,,,,,,,');
});

test('independent camera checks must be disjoint and consistent with the calibrated projection',()=>{
  const d=dockExample(), point=[5,3,.75];
  const uv=project(checkInput(d).matrix,point);
  d.holdouts=[[...point,...uv]];
  assert.ok(checkInput(d).holdoutRmsPx<1e-6);
  d.holdouts[0][4]+=10;
  assert.throws(()=>checkInput(d),/Withheld/);
  d.holdouts=[d.controls[0]];
  assert.throws(()=>checkInput(d),/distinct/);
});

test('invalid or ambiguous dock inputs fail closed',()=>{
  for (const mutate of [
    d=>{d.frames[1].t=0;},d=>{d.frames[1].observations.reverse()[0].id='forklift-1';},
    d=>{d.frames[2].observations[0].keypoints[0]=[NaN,250,.5];},
    d=>{d.frames[2].observations[0].keypoints.pop();},
    d=>{d.tracks[0].id='=SUM(2)';},d=>{d.tracks[1].model[0][0]=5;},
    d=>{d.origin='detector';},d=>{d.dock.bays[1].x=2;},
    d=>{d.controls[0][4]-=145;},d=>{d.width=4097;},d=>{d.frames.length=1201;}
  ]) {const d=dockExample();mutate(d);assert.throws(()=>checkInput(d));}
});

test('no distance credited through time gaps, rejected jumps, missing observations, or weak landmarks',()=>{
  const d=dockExample();
  d.frames=[0,1,29,30,31,32,33,34,35,36].map((j,i)=>({...d.frames[j],t:i/10+(i>=4 ? 2 : 0)}));
  d.frames[6].observations=[];
  d.frames[8].observations[0].keypoints.forEach(p=>{if(p)p[2]=.1;});
  const [r]=analyzeDock(d).results;
  assert.equal(r.samples[2].reason,'abrupt displacement');
  for (const j of [0,2,3,4,6,7,8,9]) assert.equal(r.samples[j].speedMps,null);
  assert.ok(Math.abs(r.observedS-.2)<1e-6);
});

test('World Replay requires reviewed site scale, preserves centres and cannot bridge lost observations',async()=>{
  const d=dockExample();
  await assert.rejects(registeredReplay(d,true),/scale/);
  d.origin='local-tracker'; d.videoSha256='1'.repeat(64);
  await assert.rejects(registeredReplay(d,false),/scale/);
  const exported=await registeredReplay(d,true);
  const scene=await importRegistered(JSON.stringify(exported));
  assert.equal(scene.physicalValidated,false);
  assert.equal(scene.tracks.length,3);
  assert.equal(frameAt(scene,5.1).objects.length,1);
  const load=frameAt(scene,8.25).objects.find(x=>x.category==='pallet');
  assert.ok(Math.abs(load.position[1]-.79)<.06);
  assert.ok(Math.abs(scene.ego[0].position[1]-8)<1e-6);
  assert.ok(Math.abs(scene.ego[0].position[2]-8)<1e-6);
  assert.equal(exported.videoSha256,d.videoSha256);
  assert.match(exported.observationsSha256,/^[a-f0-9]{64}$/);
});

test('workspace and delivery review expose the same dock replay with its offline modules',()=>{
  const read=name=>readFileSync(new URL('../../brainsnn-r3f-app/public/world/'+name,import.meta.url),'utf8');
  assert.equal(findToolBySlug(workspaceChapters(chapters),'dock-replay').feature.target,'/world/industrial-planning.html?mode=dock');
  assert.match(read('site-camera-ui.mjs'),/open=dock-replay/);
  assert.match(read('industrial-planning.html'),/id="dock-panel"/);
  const sw=read('sw.js');
  for(const asset of ['dock.css','dock-setup.css',...['analysis','example','fit','view','tracker','setup','ui','worker'].map(k=>'dock-'+k+'.mjs')]){
    assert.ok(read(asset).length>0);
    assert.equal(sw.split("'./"+asset+"'").length,2);
  }
});

test('a millisecond jump cannot extrapolate the next pose out of the dock',()=>{
  const d=dockExample();
  d.frames=[d.frames[0],d.frames[6],structuredClone(d.frames[6])];
  d.frames[1].t=.001;d.frames[2].t=1;
  const [r]=analyzeDock(d).results;
  assert.equal(r.samples[1].reason,'abrupt displacement');
  assert.equal(r.samples[2].speedMps,null);
  assert.ok(Math.abs(r.samples[2].pose.x-examplePoses(.6)[0].x)<.05);
  assert.equal(r.distanceM,0);
});
