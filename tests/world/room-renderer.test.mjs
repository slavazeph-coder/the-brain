// The Workspace room in real 3D (src/world/room-renderer.js). Node has no WebGL, so these tests check what can be
// checked without a GPU: which shape each object is drawn as, that every part stays inside the object's footprint
// and height (what you see is what the robot plans around), that the Workspace falls back to the flat map, and that
// the bundle ships offline. The browser smokes (robot_setup, playground) drive the real canvas.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const app = new URL('../../brainsnn-r3f-app/', import.meta.url);
const read = path => readFileSync(new URL(path, app), 'utf8');

const { shapeFor, buildFurniture } = await import('../../brainsnn-r3f-app/src/world/room-renderer.js');
// The test imports three from the app's own install, the same copy the renderer resolves.
const THREE = await import(new URL('../../brainsnn-r3f-app/node_modules/three/build/three.module.js', import.meta.url));

test('objects are drawn as what their names say', () => {
  const cases = [
    ['Equipment bank A', 1.45, 'cabinet'], ['Storage / movable', 2, 'shelf'], ['Training island', 0.12, 'mat'],
    ['Sofa', 0.85, 'sofa'], ['Chair', 0.9, 'chair'], ['Bed', 0.6, 'bed'], ['Refrigerator', 1.8, 'fridge'],
    ['Stove', 0.9, 'appliance'], ['Bathtub', 0.55, 'basin'], ['Television', 0.8, 'screen'], ['Stairs', 1.1, 'stairs'],
    ['Kitchen counter', 0.9, 'counter'], ['Dining table', 0.75, 'table'], ['Bookcase', 1.9, 'shelf'], ['Wardrobe', 2, 'cabinet'],
    ['Rug', 0.02, 'mat'], ['Pallet', 1.2, 'block'], ['', 1, 'block'], ['Wall', 1.1, 'wall'], ['Partition', 2.4, 'wall'],
  ];
  for (const [name, h, kind] of cases) assert.equal(shapeFor(name, h), kind, `${name || '(no name)'} at ${h} m`);
  // Height decides when a name could mislead: a 10 cm "table" is a mat on the plan, not a table.
  assert.equal(shapeFor('Table', 0.1), 'mat');
});

test('every part of every shape stays inside the footprint and height', () => {
  const room = { W: 12, D: 9 };
  const names = ['Equipment bank', 'Storage rack', 'Mat', 'Sofa', 'Chair', 'Bed', 'Fridge', 'Stove', 'Sink', 'TV', 'Stairs', 'Kitchen island', 'Desk', 'Locker', 'Crate', 'Wall'];
  const sizes = [{ w: 2.8, d: 0.9, h: 1.45 }, { w: 0.6, d: 2.2, h: 0.9 }, { w: 1.2, d: 1.2, h: 2 }, { w: 2.4, d: 1.8, h: 0.12 }];
  const spots = [{ x: 0.2, z: 0.2 }, { x: 9, z: 6.5 }, { x: 0.3, z: 6 }, { x: 8.5, z: 0.4 }];
  const tol = 0.005;
  for (const name of names) for (const size of sizes) for (const spot of spots) {
    const o = { id: `${name}-${size.w}`, name, ...spot, ...size };
    const { group } = buildFurniture(o, '#a855f7', room);
    group.updateMatrixWorld(true);
    const box = new THREE.Box3().setFromObject(group);
    const label = `${name} ${size.w}×${size.d}×${size.h} at ${spot.x},${spot.z}`;
    assert.ok(box.min.x >= o.x - tol && box.max.x <= o.x + o.w + tol, `${label}: x ${box.min.x.toFixed(3)}..${box.max.x.toFixed(3)}`);
    assert.ok(box.min.z >= o.z - tol && box.max.z <= o.z + o.d + tol, `${label}: z ${box.min.z.toFixed(3)}..${box.max.z.toFixed(3)}`);
    assert.ok(box.min.y >= -tol && box.max.y <= Math.max(o.h, 0.05) + 0.03, `${label}: y ${box.min.y.toFixed(3)}..${box.max.y.toFixed(3)}`);
  }
});

test('the Workspace uses the 3D room where WebGL works and keeps the flat map as the fallback', () => {
  const page = read('public/world/index.html'), shell = read('public/world/app.mjs');
  assert.ok(page.indexOf('src="./room-renderer.js"') > -1 && page.indexOf('src="./room-renderer.js"') < page.indexOf('src="./app.mjs"'),
    'room-renderer.js loads before app.mjs');
  assert.match(shell, /BrainSNNRoomRenderer/);
  assert.match(shell, /get\('view'\)!=='map'/, '?view=map keeps the flat map');
  assert.match(shell, /createRenderer\(\$\('world-canvas'\)\)/, 'the flat map is still the fallback');
  assert.match(read('src/world/worldRoute.js'), /view:\s*\['map'\]/, 'the server forwards ?view=map');
  assert.match(read('public/world/sw.js'), /'\.\/room-renderer\.js'/, 'the bundle works offline');
  assert.match(read('package.json'), /build-room-renderer\.mjs/, 'the bundle is built with the app');
});

test('the 3D room keeps the flat map interface', () => {
  const flat = read('public/world/renderer.mjs'), room = read('src/world/room-renderer.js');
  const api = [...flat.matchAll(/(?:^|[{,])\s*(set[A-Z]\w*|reset|pick|destroy)\s*\(/g)].map(m => m[1]);
  assert.ok(api.length >= 8, `found the flat map's methods: ${api.join(', ')}`);
  for (const name of new Set(api)) assert.match(room, new RegExp(`\\b${name}\\s*\\(`), `the 3D room has ${name}()`);
});
