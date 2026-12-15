import assert from 'node:assert/strict';
import nodeTest from 'node:test';
import { it } from '../test/tinyVitest.js';
import { livingRoom } from '../../public/world/object-examples.mjs';
import { validateScene } from '../../public/world/object-scene.mjs';

const test = process.env.NODE_TEST_CONTEXT ? nodeTest : it;

test('Object Studio GLB carries editable poses, material, linear vertex colours and simulation metadata', async () => {
  const { exportObjectGLB } = await import('./object-renderer.js');
  const room = livingRoom();
  const lamp = room.objects.find(o => o.id === room.lighting.fillObject);
  const sample = {
    ...room.objects[0], id: 'sample', rotation: [0, .6, 0, .8],
    geometry: {type: 'mesh', vertices: [0,0,0, .05,0,0, 0,.05,0], triangles: [0,1,2],
      colors: [255,128,0, 0,0,0, 0,0,255]},
    source: {kind: 'capture', ref: 'Example scan', sha256: 'b'.repeat(64)},
  };
  const scene = validateScene({...room, objects: [lamp, sample]});
  const original = structuredClone(scene);
  // Browser GLTFExporter uses FileReader only as an async bridge to ArrayBuffer.
  const previous = globalThis.FileReader;
  globalThis.FileReader ??= class {
    async readAsArrayBuffer(blob) { this.result = await blob.arrayBuffer(); this.onloadend(); }
  };
  let buffer;
  try { buffer = await exportObjectGLB(scene); }
  finally {
    if (previous === undefined) delete globalThis.FileReader;
    else globalThis.FileReader = previous;
  }
  assert.deepEqual(scene, original);
  const header = new DataView(buffer);
  assert.equal(header.getUint32(0, true), 0x46546c67);
  assert.equal(header.getUint32(4, true), 2);
  assert.equal(header.getUint32(8, true), buffer.byteLength);
  const length = header.getUint32(12, true);
  const glb = JSON.parse(new TextDecoder().decode(new Uint8Array(buffer, 20, length)));
  const {extras} = glb.scenes[0];
  assert.equal(extras.simulationOnly, true);
  assert.deepEqual(extras.lighting, room.lighting);
  assert.deepEqual(glb.nodes.map(n => n.extras.id), [lamp.id, sample.id]);
  const node = glb.nodes[1];
  assert.deepEqual(node.extras.physics, sample.physics);
  assert.deepEqual(node.extras.source, sample.source);
  assert.deepEqual(node.translation, sample.position);
  assert.deepEqual(node.rotation, sample.rotation);
  const primitive = glb.meshes[node.mesh].primitives[0];
  const pbr = glb.materials[primitive.material].pbrMetallicRoughness;
  assert.equal(pbr.roughnessFactor, sample.material.roughness);
  assert.equal(pbr.metallicFactor, sample.material.metalness);
  const rgb = glb.accessors[primitive.attributes.COLOR_0];
  assert.equal(rgb.count, 3);
  const view = glb.bufferViews[rgb.bufferView];
  const offset = 28 + length + (view.byteOffset ?? 0) + (rgb.byteOffset ?? 0);
  assert.ok(Math.abs(header.getFloat32(offset + 4, true) - .21586) < .00001);
});

test('Object Studio keeps front paint and back plaster in different GLB primitives', async () => {
  const {exportObjectGLB} = await import('./object-renderer.js');
  const {finishMaterial} = await import('../../public/world/object-finishes.mjs');
  const wall = livingRoom().objects.find(o=>o.id==='wall');
  wall.material = {...finishMaterial('paint-sage','+z'),substrate:wall.material};
  const scene = validateScene({...livingRoom(),lighting:undefined,objects:[wall]});
  const previous = globalThis.FileReader;
  globalThis.FileReader ??= class {
    async readAsArrayBuffer(blob) { this.result = await blob.arrayBuffer(); this.onloadend(); }
  };
  let buffer;
  try { buffer = await exportObjectGLB(scene); }
  finally { if (previous === undefined) delete globalThis.FileReader; else globalThis.FileReader=previous; }
  const header=new DataView(buffer), length=header.getUint32(12,true);
  const glb=JSON.parse(new TextDecoder().decode(new Uint8Array(buffer,20,length)));
  const [front,back]=glb.meshes[0].primitives;
  assert.equal(glb.nodes[0].extras.surface.face,'+z');
  assert.notEqual(front.material,back.material);
  const position = glb.accessors[front.attributes.POSITION];
  const base = accessor => 28+length+(glb.bufferViews[accessor.bufferView].byteOffset??0)+(accessor.byteOffset??0);
  for(const part of [front,back]){
    const indices=glb.accessors[part.indices];
    assert.equal(indices.componentType,5123);
    let minZ=Infinity;
    for(let i=0;i<indices.count;i++){
      const vertex=header.getUint16(base(indices)+2*i,true);
      const z=header.getFloat32(base(position)+12*vertex+8,true);
      minZ=Math.min(minZ,z);
    }
    if(part===front) assert.ok(minZ>.04999);
    else assert.ok(minZ<-.04999);
  }
});
