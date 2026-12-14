import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {createScanExample} from '../../brainsnn-r3f-app/public/world/scan-examples.mjs';
import {decomposeScan} from '../../brainsnn-r3f-app/public/world/object-decompose.mjs';
import {validateScene} from '../../brainsnn-r3f-app/public/world/object-scene.mjs';
import {addObject, createObjectDocument, createObjectifyContext, objectifySha256} from '../../brainsnn-r3f-app/public/world/objectify-core.mjs';
import {makePortableObject, portableSamples, readPortableObject} from '../../brainsnn-r3f-app/public/world/portable-object.mjs';
import {MAX_FILE_BYTES, parseVisualAsset} from '../../brainsnn-r3f-app/public/world/visual-geometry.mjs';

const near = (a, b) => assert.ok(Math.abs(a - b) < 2e-6, a + ' differs from ' + b);
const cube = (x, rgb = [255, 0, 0]) => Array.from({length: 8}, (_, j) =>
  [x + (j & 1) * .04, (j >> 1 & 1) * .04, (j >> 2) * .04, ...rgb]);

function splat(rows) {
  const bytes = new Uint8Array(rows.length * 32), view = new DataView(bytes.buffer);
  for (const [i, [x, y, z, r, g, b, opacity = 255]] of rows.entries()) {
    [x,y,z,.01,.01,.01].forEach((v,j) => view.setFloat32(i * 32 + j * 4, v, true));
    bytes.set([r,g,b,opacity,255,128,128,128], i * 32 + 24);
  }
  return new File([bytes], 'groups.splat');
}

function checkMeshes(scene) {
  assert.equal(scene.simulationOnly, true);
  assert.deepEqual(validateScene(scene), scene);
  for (const {geometry, size, position} of scene.objects) {
    const {vertices, triangles, colors} = geometry;
    assert.equal(geometry.type, 'mesh');
    assert.ok(position[1] >= size[1]/2);
    assert.equal(colors.length, vertices.length);
    for (let i = 0; i < 3; i++) {
      const axis = vertices.filter((_, j) => j % 3 === i);
      near(axis.reduce((a,b) => Math.min(a,b)), -size[i]/2);
      near(axis.reduce((a,b) => Math.max(a,b)), size[i]/2);
    }
    // Positive signed volume checks the face orientation, including the
    // mirrored faces on the negative sides of the sparse lattice.
    let volume = 0;
    for (let j = 0; j < triangles.length; j += 3) {
      const [a,b,c] = triangles.slice(j, j+3).map(i => 3*i);
      for (let k = 0; k < 3; k++) {
        const u = (k+1)%3, v = (k+2)%3;
        volume += vertices[a+k] * (vertices[b+u]*vertices[c+v] - vertices[b+v]*vertices[c+u]);
      }
    }
    assert.ok(volume > 0);
  }
}

test('authored reading room separates the chair, floor and wall with bounded tinted meshes', async () => {
  const file = createScanExample('reading');
  let stats;
  const scene = await decomposeScan(file, {onReport: value => { stats = value; }});
  assert.equal(stats.floorDetected, true);
  assert.ok(stats.floorPoints > 2500);
  assert.equal(stats.totalPoints, stats.floorPoints + stats.surfacePoints + stats.filteredPoints);
  assert.ok(scene.objects.length >= 5);
  const chair = scene.objects.find(o => o.id === 'region-6704');
  assert.equal(chair.source.kind, 'import');
  assert.equal(chair.source.sha256, await objectifySha256(await file.arrayBuffer()));
  assert.equal(chair.physics.fixed, false);
  [1.13, 1.63, .96].forEach((v,i) => near(chair.size[i], v));
  assert.ok(chair.geometry.triangles.length > 3000);
  assert.ok(scene.objects.some(o => o.physics.fixed && o.size[0] === 6));
  checkMeshes(scene);
});

test('recorded SOH reconstruction gives reproducible geometric proposals, with exact source digest', async () => {
  const path = new URL('../../brainsnn-r3f-app/public/world/examples/depth-anything3/reconstruction.ply', import.meta.url);
  const file = new File([await readFile(path)], 'reconstruction.ply');
  let stats;
  const scene = await decomposeScan(file, {onReport: value => { stats = value; }});
  assert.equal(stats.sha256, 'c5ae7b9cd9d4b09721b67c0a7b5090b9e994ab2f27db5ba490efe32c92619f37');
  assert.equal(stats.totalPoints, 14736);
  assert.ok(stats.surfacePoints > .95 * stats.totalPoints);
  assert.ok(scene.objects.length >= 2);
  checkMeshes(scene);
  assert.deepEqual(await decomposeScan(file), scene);
});

test('touching colours separate, gap can join islands, and nearly transparent samples drop out', async () => {
  const file = splat([...cube(0), ...cube(.04, [0,0,255]), ...cube(.42), [0,9,0,0,255,0,2]]);
  let stats;
  const scene = await decomposeScan(file, {metresPerUnit: 2, onReport: value => { stats = value; }});
  assert.equal(stats.filteredPoints, 1);
  assert.equal(scene.objects.length, 3);
  checkMeshes(scene);
  const [red, blue] = scene.objects;
  near(red.size[0], .08);
  assert.deepEqual(red.geometry.colors.slice(0,3), [255,0,0]);
  assert.deepEqual(blue.geometry.colors.slice(0,3), [0,0,255]);
  assert.equal((await decomposeScan(file, {gap: .5})).objects.length, 2);
  assert.match(red.source.ref, /scale=2 gap=0.08/);
});

test('reviewed portable object keeps its selection as one mesh and guards against corrupted samples', async () => {
  const file = splat([...cube(0), ...cube(.4, [0,0,255])]), bytes = await file.arrayBuffer();
  const context = await createObjectifyContext({...parseVisualAsset(bytes, file.name),
    source: {name: file.name, bytes: file.size, sha256: await objectifySha256(bytes)}});
  const {document} = addObject(context, createObjectDocument(context), {
    indices: Array.from({length:16}, (_,i) => i), name:'Pair', reviewed:true});
  const {buffer, filename} = await makePortableObject(context, document, document.instances[0].id);
  const pack = await readPortableObject(buffer);
  portableSamples(pack).fill(0);
  assert.ok(portableSamples(pack).some(v => v !== 0));
  assert.throws(() => portableSamples({...pack}), /package/);
  const scene = await decomposeScan(new File([buffer], filename));
  assert.equal(scene.objects.length, 1);
  const [pair] = scene.objects;
  assert.equal(pair.name, 'Pair');
  near(pair.size[0], .44);
  assert.equal(pair.source.kind, 'selection');
  assert.equal(pair.source.sha256, pack.sha256);
  checkMeshes(scene);
  new Uint8Array(buffer)[buffer.byteLength - 1] ^= 1;
  await assert.rejects(decomposeScan(new File([buffer], filename)), /manifest/);
});

test('rejects invalid measurements and unsupported geometry before proposing a scene', async () => {
  const file = splat(cube(0));
  for (const metresPerUnit of [0, 1001, Infinity, NaN, '2']) {
    await assert.rejects(decomposeScan(file, {metresPerUnit}), /metres per unit/);
  }
  for (const gap of [0, -1, 3, null, NaN]) await assert.rejects(decomposeScan(file, {gap}), /gap/);
  await assert.rejects(decomposeScan({name:'huge.ply', size:MAX_FILE_BYTES+1}), /64 MiB/);
  await assert.rejects(decomposeScan(new File(['broken'], 'bad.ply')), /PLY/);
  await assert.rejects(decomposeScan(splat(cube(0).slice(0,5))), /No supported/);
  await assert.rejects(decomposeScan(splat(Array.from({length:40}, (_,i) => [i*.01,i*.02,i*.03,40,60,80]))), /No supported/);
  await assert.rejects(decomposeScan(splat(Array(9999).fill(cube(0)[0]))), /No supported/);
});

test('candidate cap is deterministic and accounted for', async () => {
  const file = splat(Array.from({length:165}, (_,i) => cube(i)).flat());
  let stats;
  const scene = await decomposeScan(file, {onReport: value => { stats = value; }});
  assert.equal(stats.candidateCount, 165);
  assert.equal(stats.filteredPoints, 5*8);
  assert.equal(scene.objects.length, 160);
  checkMeshes(scene);
});

test('a gradual colour bridge cannot join all regions into one', async () => {
  const file = splat(Array.from({length:12}, (_,i) => cube(i*.12, Array(3).fill(10+i*20))).flat());
  let stats;
  const scene = await decomposeScan(file, {onReport: value => { stats = value; }});
  assert.equal(stats.surfacePoints, 12*8);
  assert.ok(stats.largestRegionPoints < stats.surfacePoints/2);
  assert.ok(scene.objects.length > 2);
});
