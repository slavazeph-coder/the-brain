import test from 'node:test';
import assert from 'node:assert/strict';
import {GLTFLoader} from '../../brainsnn-r3f-app/node_modules/three/examples/jsm/loaders/GLTFLoader.js';
import {createAuthoredTemplateExample,loadTemplateSurface,evaluateSurface} from '../../brainsnn-r3f-app/public/world/clothed-template-data.mjs';
import {templateSurfaceGLB} from '../../brainsnn-r3f-app/public/world/clothed-template-glb.mjs';

test('the actual glTF loader preserves reviewed vertices and indexed correspondence, including a pose',async()=>{
  const example=await createAuthoredTemplateExample(),asset=await loadTemplateSurface(example.templateBytes,example.surfaceBytes);
  const reviewed=evaluateSurface(asset,{amount:1.35,pose:{'upper-body':[10,0,25]},colorMode:'correspondence'});
  const before=reviewed.positions.slice(),buffer=templateSurfaceGLB(reviewed);
  const imported=await new GLTFLoader().parseAsync(buffer,'');
  const mesh=imported.scene.children[0];
  assert.deepEqual(Array.from(mesh.geometry.attributes.position.array),Array.from(before));
  assert.deepEqual(Array.from(mesh.geometry.index.array),Array.from(reviewed.faces));
  assert.deepEqual(Array.from(mesh.geometry.attributes.color.array),Array.from(reviewed.colors));
  assert.ok(Array.from(mesh.geometry.attributes.normal.array).every(Number.isFinite));
  assert.deepEqual(reviewed.positions,before,'Display serialization must not modify reviewed geometry');
  const base=await new GLTFLoader().parseAsync(templateSurfaceGLB(reviewed,{base:true}),'');
  assert.deepEqual(Array.from(base.scene.children[0].geometry.attributes.position.array),Array.from(reviewed.basePositions));
  assert.notDeepEqual(reviewed.positions,reviewed.basePositions);
});

test('exported display files contain no external resources or physical validation claim',async()=>{
  const example=await createAuthoredTemplateExample(),asset=await loadTemplateSurface(example.templateBytes,example.surfaceBytes);
  const buffer=templateSurfaceGLB(evaluateSurface(asset)),v=new DataView(buffer);
  const json=JSON.parse(new TextDecoder().decode(new Uint8Array(buffer,20,v.getUint32(12,true))));
  assert.equal(json.extras.physicalValidation,false);
  assert.equal(json.extras.clothSimulation,false);
  assert.equal(json.extras.sourceIndexOrderPreserved,true);
  assert.equal(json.buffers[0].uri,undefined);
  assert.equal(json.images,undefined);
  assert.equal(v.getUint32(8,true),buffer.byteLength);
});
