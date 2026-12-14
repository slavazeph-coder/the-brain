import test from 'node:test';
import assert from 'node:assert/strict';
import {livingRoom, robotWorkshop} from '../../brainsnn-r3f-app/public/world/object-examples.mjs';
import {halfExtents, validateScene} from '../../brainsnn-r3f-app/public/world/object-scene.mjs';

// Every directed edge must have a single opposite edge, including the lip of each vessel.
function checkSurface({id, geometry: {vertices, triangles}}) {
  const edges = new Set();
  let volume = 0;
  for (let i = 0; i < triangles.length; i += 3) {
    const [a, b, c] = triangles.slice(i, i + 3);
    for (const [u, v] of [[a, b], [b, c], [c, a]]) {
      const edge = u + ',' + v;
      assert.ok(u !== v && !edges.has(edge), id + ' repeated edge');
      edges.add(edge);
    }
    const [[x, y, z], [p, q, r], [s, t, u]] = [a, b, c].map(k => vertices.slice(k * 3, k * 3 + 3));
    volume += (x * (q * u - r * t) + y * (r * s - p * u) + z * (p * t - q * s)) / 6;
  }
  assert.ok(volume > 0, id + ' outward winding');
  for (const edge of edges) assert.ok(edges.has(edge.split(',').reverse().join(',')), id + ' open edge');
}

for (const [make, target] of [[livingRoom, 'vase'], [robotWorkshop, 'part']]) {
  test(make.name + ' starts with a supported target, clear movable proxies and closed meshes', () => {
    const raw = make();
    const {objects} = validateScene(raw);
    assert.ok(objects.some(o => o.id === raw.lighting.fillObject));
    assert.ok(objects.every(o => o.source.kind === 'authored'));
    assert.equal(objects[0].id, target);
    const tray = objects.find(o => o.id === 'tray');
    assert.ok(!tray.physics.fixed && !objects[0].physics.fixed);
    assert.ok(Math.abs(objects[0].position[1] - halfExtents(objects[0])[1] -
      tray.position[1] - halfExtents(tray)[1]) < 1e-8);
    for (const object of objects) {
      if (object.geometry.type === 'mesh') checkSurface(object);
      if (object.physics.fixed) continue;
      const e = halfExtents(object);
      assert.ok(object.position[1] >= e[1]);
      for (const other of objects) {
        if (other === object) continue;
        const f = halfExtents(other);
        assert.ok(object.position.some((p, i) => Math.abs(p - other.position[i]) > e[i] + f[i] - 1e-8),
          object.id + ' overlaps ' + other.id);
      }
    }
  });
}
