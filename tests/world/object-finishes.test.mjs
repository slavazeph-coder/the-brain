import {test} from 'node:test';
import assert from 'node:assert/strict';
import {FINISHES, FURNITURE, finishMaterial, replaceFurniture} from '../../brainsnn-r3f-app/public/world/object-finishes.mjs';
import {validateScene,trialRecord,readTrialInputs} from '../../brainsnn-r3f-app/public/world/object-scene.mjs';
import {livingRoom} from '../../brainsnn-r3f-app/public/world/object-examples.mjs';
import {finishPixels} from '../../brainsnn-r3f-app/src/world/object-surface.js';

test('catalogue finish, rotation and base colour survive scene validation and digest round trip',async()=>{
  const scene = validateScene(livingRoom());
  const floor = scene.objects.find(o=>o.id==='floor');
  const before = structuredClone(floor);
  floor.material = {...finishMaterial('oak-natural','top',1.5,45),substrate:floor.material};
  const replay = await trialRecord(scene,{mode:'settle',strength:1,selectedId:'floor'},{});
  const saved = JSON.parse(JSON.stringify(replay));
  assert.deepEqual((await readTrialInputs(saved)).scene,scene);
  const restored = saved.scene.objects.find(o=>o.id==='floor');
  assert.deepEqual(restored.material.substrate,before.material);
  restored.material.angle = 90;
  await assert.rejects(readTrialInputs(saved),/digest/);
  for (const patch of [{angle:181},{scale:0},{scale:NaN},{face:'*'},{finish:'constructor'},{finish:['oak-natural']},
    {finish:'https://untrusted.invalid'},{substrate:{...before.material,color:'url(x)'}}]) {
    const obj={...floor,material:{...floor.material,...patch}};
    assert.throws(()=>validateScene({...scene,lighting:undefined,objects:[obj]}),/Check/);
  }
});

test('catalogue swaps preserve floor contact and identity while replacing the mesh and source',()=>{
  const scene=validateScene(livingRoom()), original=structuredClone(scene);
  const table=scene.objects.find(o=>o.id==='table');
  for(const [id,spec] of Object.entries(FURNITURE)) {
    const replacement=replaceFurniture(table,id);
    const checked=validateScene({...scene,lighting:undefined,objects:[replacement]});
    const o=checked.objects[0];
    assert.equal(o.id,table.id);
    assert.equal(o.assetId,id);
    assert.equal(o.source.kind,'authored');
    assert.deepEqual(o.size,spec.size);
    assert.ok(Math.abs((o.position[1]-o.size[1]/2)-(table.position[1]-table.size[1]/2))<1e-7);
    assert.equal(o.geometry.type,'mesh');
    assert.throws(()=>validateScene({...checked,objects:[{...o,size:[5,5,5]}]}),/asset/);
  }
  assert.deepEqual(scene,original);
  assert.throws(()=>replaceFurniture(table,'__proto__'),/catalogue/);
});

test('metre-based finishes have deterministic, distinct opaque pattern data',()=>{
  const patterns = new Set(Object.values(FINISHES).map(row=>row.pattern).filter(Boolean));
  const results = [...patterns].map(key=>{
    const pixels = finishPixels(key);
    assert.deepEqual(pixels,finishPixels(key));
    assert.equal(pixels.length,256*256*4);
    assert.ok(pixels.every((x,i)=>i%4!==3||x===255));
    return pixels;
  });
  for(let i=0; i<results.length; i++)for(let j=0; j<i; j++)assert.notDeepEqual(results[i],results[j]);
});
