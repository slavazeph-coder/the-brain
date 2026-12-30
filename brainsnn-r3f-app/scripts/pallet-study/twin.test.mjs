import {test} from 'node:test';
import assert from 'node:assert/strict';
import {fileURLToPath} from 'node:url';
import {execFileSync} from 'node:child_process';
import {mkdtempSync,rmSync,writeFileSync,readFileSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {plan} from '../../public/pallet-study/study.mjs';
import {physicsDefaults} from '../../public/pallet-study/physics.mjs';
import {example,editObject,snapshot,openScene,forkTest,summarizeTrial} from '../../public/pallet-study/twin.mjs';
import {samples} from '../../public/pallet-study/fork-samples.mjs';

test('edit offsets translate whole tracks, stationary obstructions lose motion and private fields stay local',()=>{
  const scene=example(8,4.5);
  scene.preview='private';scene.history=['private'];
  const a=scene.objects[0];
  const b=editObject(a,{x:3,z:-2,label:'Moved'});
  assert.equal(b.track.at(-1).x,3);
  assert.equal(b.track.at(-1).z,-2);
  assert.equal(a.track[0].x,0);
  assert.equal(editObject(b,{kind:'rack'}).track,undefined);
  const packet=snapshot(scene,physicsDefaults,plan(),'night');
  assert.doesNotMatch(JSON.stringify(packet),/private|data:image|approval/);
  assert.deepEqual(openScene(packet).scene.objects,packet.scene.objects);
  for(const changes of [{kind:'exec'},{x:Infinity},{label:''},{color:'url(...)'},{track:[{t:-1,x:0,y:0,z:0}]}]){
    const copy=structuredClone(packet);
    Object.assign(copy.scene.objects[0],changes);
    assert.throws(()=>openScene(copy));
  }
  assert.throws(()=>openScene({...packet,settings:{...physicsDefaults,friction:7}}));
});

test('the local solver contract carries only bounded parameters and rejects incomplete or mismatched results',()=>{
  const test=forkTest(example(60,4.5),physicsDefaults,800,1.4,.4);
  assert.deepEqual(test.parameters,samples[0].parameters);
  const report={schema:'grace.fork-result.v1',parameters:test.parameters,solver:'LitchiSim/Newton XPBD',
    samples:Array.from({length:202},(_,i)=>[(i+1)/120,.01,0,0,2])};
  assert.deepEqual(summarizeTrial(report,test),{dropped:false,shift:.01,tilt:2});
  assert.throws(()=>summarizeTrial({...report,samples:report.samples.slice(0,5)},test));
  assert.throws(()=>summarizeTrial({...report,parameters:{...test.parameters,loadKg:400}},test));
  assert.throws(()=>forkTest(example(8,4.5),physicsDefaults,800,1,NaN));
  assert.throws(()=>forkTest({objects:[]},physicsDefaults,800,1,.4));
});

test('replay three stored rigid-body experiments with the LitchiSim Newton XPBD CPU backend',
  {skip:!process.env.LITCHI_PYTHON},t=>{
    const tmp=mkdtempSync(join(tmpdir(),'grace-contact-'));
    t.after(()=>rmSync(tmp,{recursive:true,force:true}));
    const runner=fileURLToPath(new URL('./litchi_pallet.py',import.meta.url));
    for(const [i,sample] of samples.entries()){
      const input=join(tmp,'input.json'),output=join(tmp,i+'.json');
      const request={schema:'grace.fork-test.v1',parameters:sample.parameters};
      writeFileSync(input,JSON.stringify(request));
      execFileSync(process.env.LITCHI_PYTHON,[runner,input,output],{timeout:300000,stdio:'pipe'});
      const result=summarizeTrial(JSON.parse(readFileSync(output,'utf8')),request);
      assert.equal(result.dropped,sample.fell);
      assert.ok(Math.abs(result.shift*1000-sample.peakShiftMm)<5);
      assert.ok(Math.abs(result.tilt-sample.peakTiltDeg)<1);
    }
  });
