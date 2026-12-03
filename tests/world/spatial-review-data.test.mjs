import test from 'node:test';
import assert from 'node:assert/strict';
import { loadSpatialLayer, projectSpatialLayer, analyseSpatialLayer, spatialSnapshot, exportSpatialReview, createAuthoredSpatialExample,
  spatialSHA256, MAX_SPATIAL_BYTES, MAX_SPATIAL_FEATURES, MAX_SPATIAL_COORDINATES } from '../../brainsnn-r3f-app/public/world/spatial-review-data.mjs';

const bytes = value => new TextEncoder().encode(JSON.stringify(value));
const rect = (x0, y0, x1, y1) => [[[x0, y0], [x1, y0], [x1, y1], [x0, y1], [x0, y0]]];
const feature = (id, geometry, properties = {}) => ({ type: 'Feature', id, properties, geometry });
const polygon = (id, ring, props = {}) => feature(id, { type: 'Polygon', coordinates: ring }, props);
const collection = features => ({ type: 'FeatureCollection', features });
const load = features => loadSpatialLayer(bytes(collection(features)), { coordinates: 'local-metres' });
const near = (a, b, tolerance = 1e-8) => assert.ok(Math.abs(a - b) <= tolerance, `${a} should be within ${tolerance} of ${b}`);
const sensor = changes => ({ position: [0, 0, 1.6], headingDeg: 0, horizontalFovDeg: 10, rangeM: 30, targetHeightM: 1.6, rayCount: 3, ...changes });

test('intersection, polygon clipping and union independently preserve holes and area accounting', async () => {
  const hole = rect(0, 0, 10, 10); hole.push([[2, 2], [2, 8], [8, 8], [8, 2], [2, 2]]);
  const asset = await load([polygon('donut', hole), polygon('mask', rect(0, 0, 5, 10)), polygon('outside', rect(11, 0, 13, 3))]);
  const selected = await analyseSpatialLayer(asset, { operation: 'select', featureIds: ['donut', 'outside'], maskIds: ['mask'] });
  assert.deepEqual(selected.result.features.map(f => f.id), ['donut']);
  const clipped = await analyseSpatialLayer(asset, { operation: 'clip', featureIds: ['donut'], maskIds: ['mask'] });
  near(clipped.stats.resultAreaM2, 32);
  assert.deepEqual(clipped.result.features[0].brainsnnDerivation.sourceFeatureIds, ['donut', 'mask']);
  const joined = await analyseSpatialLayer(asset, { operation: 'union', featureIds: ['donut', 'outside'] });
  assert.equal(joined.result.features[0].geometry.type, 'MultiPolygon');
  near(joined.stats.resultAreaM2, 70);
  assert.equal(joined.result.features[0].geometry.coordinates.some(p => p.length === 2), true);
});

test('union dissolves shared area rather than summing overlapping features', async () => {
  const asset = await load([polygon('a', rect(0, 0, 4, 2)), polygon('b', rect(2, 0, 6, 2))]);
  const result = await analyseSpatialLayer(asset, { operation: 'union' });
  near(result.stats.inputAreaM2, 16); near(result.stats.resultAreaM2, 12);
  assert.equal(result.result.features[0].geometry.type, 'Polygon');
});

test('selection uses exact topology, including holes and boundary contact', async () => {
  const ring = rect(0, 0, 10, 10); ring.push([[2, 2], [2, 8], [8, 8], [8, 2], [2, 2]]);
  const asset = await load([polygon('zone', ring), feature('hole', { type: 'Point', coordinates: [5, 5] }), feature('edge', { type: 'Point', coordinates: [2, 5] }), feature('body', { type: 'Point', coordinates: [1, 5] })]);
  const result = await analyseSpatialLayer(asset, { operation: 'select', featureIds: ['hole', 'edge', 'body'], maskIds: ['zone'] });
  assert.deepEqual(result.result.features.map(f => f.id), ['edge', 'body']);
});

test('round metric buffers and empty erosion retain truthful results', async () => {
  const asset = await load([feature('origin', { type: 'Point', coordinates: [0, 0] }), polygon('square', rect(-1, -1, 1, 1))]);
  const circle = await analyseSpatialLayer(asset, { operation: 'buffer', featureIds: ['origin'], distanceM: 2 });
  near(circle.stats.resultAreaM2, 64 * 2 * Math.sin(Math.PI / 32), 1e-8);
  assert.equal(circle.settings.quadrantSegments, 16);
  const empty = await analyseSpatialLayer(asset, { operation: 'buffer', featureIds: ['square'], distanceM: -2 });
  assert.equal(empty.result.features.length, 0); assert.equal(empty.stats.resultAreaM2, 0);
  await assert.rejects(analyseSpatialLayer(asset, { operation: 'buffer', distanceM: 0 }), /nonzero/);
});

test('invalid topology, repeated IDs, nonfinite values and empty geometry fail closed', async () => {
  await assert.rejects(load([polygon('bow', [[[0, 0], [4, 4], [0, 4], [4, 0], [0, 0]]])]), /Invalid planar geometry/);
  await assert.rejects(load([polygon('x', rect(0, 0, 2, 2)), polygon('x', rect(3, 0, 4, 2))]), /unique/);
  await assert.rejects(loadSpatialLayer(new TextEncoder().encode('{"type":"FeatureCollection","features":[{"type":"Feature","id":"x","properties":{},"geometry":{"type":"Point","coordinates":[1e999,0]}}]}'), { coordinates: 'local-metres' }), /finite/);
  await assert.rejects(load([feature('empty', { type: 'Point', coordinates: [] })]), /Empty/);
  await assert.rejects(load([polygon('unclosed', [[[0, 0], [2, 0], [2, 2], [0, 2]]])]), /close exactly/);
  await assert.rejects(load([polygon('hole-outside', [...rect(0, 0, 2, 2), ...rect(3, 3, 4, 4)])]), /Invalid planar geometry/);
});

test('input bounds refuse oversized sources, too many features and too many coordinates', async () => {
  await assert.rejects(loadSpatialLayer(new Uint8Array(MAX_SPATIAL_BYTES + 1), { coordinates: 'local-metres' }), /16 MiB/);
  const many = Array.from({ length: MAX_SPATIAL_FEATURES + 1 }, (_, i) => feature('p' + i, { type: 'Point', coordinates: [i, 0] }));
  await assert.rejects(load(many), /features/);
  await assert.rejects(load([feature('line', { type: 'LineString', coordinates: Array.from({ length: MAX_SPATIAL_COORDINATES + 1 }, (_, i) => [i / 10, 0]) })]), /coordinates/);
  await assert.rejects(load([feature('a', { type: 'Point', coordinates: [0, 0] }), feature('b', { type: 'Point', coordinates: [20001, 0] })]), /20 km/);
});

test('WGS84 requires explicit projection and bounded ellipsoid-to-local metre conversion', async () => {
  const raw = bytes(collection([feature('origin', { type: 'Point', coordinates: [0, 0] }), feature('east', { type: 'Point', coordinates: [0.001, 0] }), feature('north', { type: 'Point', coordinates: [0, 0.001] })]));
  const geographic = await loadSpatialLayer(raw, { coordinates: 'wgs84' });
  assert.equal(geographic.info.metricReady, false); assert.equal(spatialSnapshot(geographic).stats.inputAreaM2, null);
  await assert.rejects(analyseSpatialLayer(geographic, { operation: 'buffer', distanceM: 1 }), /Project/);
  const projected = await projectSpatialLayer(geographic, { origin: [0, 0] });
  assert.equal(projected.info.metricReady, true); assert.equal(projected.info.sourceSha256, geographic.info.sourceSha256);
  near(projected.layer.features[1].geometry.coordinates[0], 111.3194907876, 1e-7);
  near(projected.layer.features[2].geometry.coordinates[1], 110.574275816, 1e-6);
  assert.equal(projected.layer.brainsnnCoordinates.rfc7946Coordinates, false);
  const tooWide = await loadSpatialLayer(bytes(collection([feature('remote', { type: 'Point', coordinates: [0.1, 0] })])), { coordinates: 'wgs84' });
  await assert.rejects(projectSpatialLayer(tooWide, { origin: [0, 0] }), /within 5 km/);
  await assert.rejects(loadSpatialLayer(raw, {}), /Explicitly declare/);
});

test('projection is recomputed from original geographic geometry and handles an explicit dateline origin', async () => {
  const raw = bytes(collection([feature('a', { type: 'Point', coordinates: [179.999, 0] }), feature('b', { type: 'Point', coordinates: [-179.999, 0] })]));
  const asset = await loadSpatialLayer(raw, { coordinates: 'wgs84' });
  await assert.rejects(projectSpatialLayer(asset), /within 5 km/);
  const projected = await projectSpatialLayer(asset, { origin: [180, 0] });
  near(projected.layer.features[1].geometry.coordinates[0] - projected.layer.features[0].geometry.coordinates[0], 222.638981575, 1e-6);
  const again = await projectSpatialLayer(projected, { origin: [180, 0] });
  assert.equal(again.info.workingSha256, projected.info.workingSha256);
});

test('changing import options during hashing cannot relabel degrees as metres', async () => {
  const document = collection([feature('geographic', { type: 'Point', coordinates: [45, 20] })]);
  document.brainsnnCoordinates = { coordinates: 'wgs84' };
  const options = { coordinates: 'wgs84', name: 'Original declaration' };
  const pending = loadSpatialLayer(bytes(document), options);
  options.coordinates = 'local-metres'; options.name = 'Changed while hashing';
  const asset = await pending;
  assert.equal(asset.info.coordinates, 'wgs84'); assert.equal(asset.info.metricReady, false);
  assert.equal(asset.info.name, 'Original declaration'); assert.equal(asset.info.projection, null);
  await assert.rejects(analyseSpatialLayer(asset, { operation: 'buffer', distanceM: 1 }), /Project/);
  assert.equal(spatialSnapshot(asset).receipt.source.coordinates, 'wgs84');
});

test('the original input is snapshotted and source, layer and result export hashes bind actual bytes', async () => {
  const input = new TextEncoder().encode(' {"type":"FeatureCollection","features":[{"type":"Feature","id":"p","properties":{"name":"Source point"},"geometry":{"type":"Point","coordinates":[0,0]}}]}\n');
  const original = input.slice(), promise = loadSpatialLayer(input, { coordinates: 'local-metres' }); input.fill(0);
  const asset = await promise, result = await analyseSpatialLayer(asset, { operation: 'buffer', distanceM: 1 });
  const bundle = await exportSpatialReview(asset, result);
  assert.deepEqual(bundle.entries.find(e => e.name === 'source.json').data, original);
  for (const output of bundle.receipt.outputs) {
    const entry = bundle.entries.find(e => e.name === output.name);
    assert.equal(await spatialSHA256(entry.data), output.sha256); assert.equal(entry.data.byteLength, output.bytes);
  }
  const source = bundle.receipt.outputs.find(e => e.name === 'source.json'); assert.equal(source.sha256, asset.info.sourceSha256);
  const output = bundle.receipt.outputs.find(e => e.name === 'result.json'); assert.equal(output.sha256, result.receipt.result.sha256);
  assert.equal(result.receipt.execution.gpuExecuted, false);
  assert.throws(() => { asset.layer.features[0].geometry.coordinates[0] = 9; }, TypeError);
  await assert.rejects(exportSpatialReview(asset, { ...result }), /successful review/);
});

test('embedded current-map provenance is retained and checked rather than trusted as a label', async () => {
  const world = { scale: 1, objects: [{ id: 'box', x: 2, y: 3 }] };
  const document = collection([polygon('box', rect(0, 0, 2, 3))]);
  document.brainsnnSource = { kind: 'workspace-map', world, worldSha256: await spatialSHA256(bytes(world)) };
  const asset = await loadSpatialLayer(bytes(document), { coordinates: 'local-metres' });
  const result = await analyseSpatialLayer(asset, { operation: 'select' });
  assert.equal(result.receipt.source.provenance.embeddedMapBytesVerified, true);
  document.brainsnnSource.world.objects[0].x = 99;
  await assert.rejects(loadSpatialLayer(bytes(document), { coordinates: 'local-metres' }), /Embedded map hash/);
});

test('display labels are bounded while original feature metadata remains exact', async () => {
  const name = 'Named\nfeature ' + 'x'.repeat(1000);
  const input = bytes(collection([feature('p', { type: 'Point', coordinates: [0, 0] }, { name })]));
  const asset = await loadSpatialLayer(input, { coordinates: 'local-metres' });
  assert.equal(asset.info.features[0].name.length, 240);
  assert.equal(asset.info.features[0].name.includes('\n'), false);
  assert.equal(asset.layer.features[0].properties.name, name);
  const review = await analyseSpatialLayer(asset, { operation: 'select' });
  const bundle = await exportSpatialReview(asset, review);
  assert.deepEqual(bundle.entries.find(e => e.name === 'source.json').data, input);
});

test('height-aware visibility distinguishes known prisms, raised structures and unknown heights', async () => {
  const asset = await load([polygon('wall', rect(-3, 10, 3, 12), { baseM: 0, heightM: 3 }), polygon('canopy', rect(-3, 4, 3, 6), { baseM: 4, heightM: 1 })]);
  const horizontal = await analyseSpatialLayer(asset, { operation: 'visibility', sensor: sensor() });
  const middle = horizontal.visibility.rays[1]; assert.equal(middle.status, 'blocked'); assert.equal(middle.blockerId, 'wall'); near(middle.distanceM, 10);
  const high = await analyseSpatialLayer(asset, { operation: 'visibility', sensor: sensor({ position: [0, 0, 4.5], targetHeightM: 4.5 }) });
  assert.equal(high.visibility.rays[1].blockerId, 'canopy'); near(high.visibility.rays[1].distanceM, 4);
  const unknown = await load([polygon('unknown', rect(-2, 5, 2, 6), { baseM: null, heightM: null }), polygon('wall', rect(-3, 10, 3, 12), { baseM: 0, heightM: 3 })]);
  const review = await analyseSpatialLayer(unknown, { operation: 'visibility', sensor: sensor() });
  assert.equal(review.visibility.rays[1].status, 'unknown'); assert.equal(review.visibility.rays[1].unknownId, 'unknown'); near(review.visibility.rays[1].distanceM, 5);
  assert.equal(review.visibility.rays[1].blockerId, null); assert.equal(review.visibility.rays[1].firstKnownFeatureId, 'wall');
});

test('vertical ray interpolation intersects a roof after footprint entry and a hole remains open', async () => {
  const asset = await load([polygon('roof', rect(-3, 10, 3, 20), { baseM: 0, heightM: 4 })]);
  const review = await analyseSpatialLayer(asset, { operation: 'visibility', sensor: sensor({ position: [0, 0, 10], targetHeightM: 0 }) });
  near(review.visibility.rays[1].distanceM, 18); near(review.visibility.rays[1].end[2], 4);
  const shape = rect(-10, -10, 10, 20); shape.push([[-3, -3], [-3, 8], [3, 8], [3, -3], [-3, -3]]);
  const courtyard = await load([polygon('courtyard', shape, { baseM: 0, heightM: 6 })]);
  const inHole = await analyseSpatialLayer(courtyard, { operation: 'visibility', sensor: sensor() });
  near(inHole.visibility.rays[1].distanceM, 8);
});

test('visibility selection excludes map masks and sparse samples never imply free space', async () => {
  const asset = await load([polygon('map-boundary', rect(-20, -20, 20, 20)), feature('points', { type: 'MultiPoint', coordinates: [[0, 5, 0], [0, 10, 0]] })]);
  const review = await analyseSpatialLayer(asset, { operation: 'visibility', featureIds: ['points'], sensor: sensor() });
  assert.deepEqual(review.stats.rayCounts, { blocked: 0, unknown: 0, unobserved: 3 });
  assert.equal(review.visibility.sparsePointsIgnored, 2); assert.equal(review.visibility.physicalClearanceVerified, false);
  assert.ok(review.visibility.rays.every(ray => ray.blockerId === null && ray.unknownId === null));
});

test('a sensor already inside a known prism reports zero-distance blockage as valid point geometry', async () => {
  const asset = await load([polygon('inside', rect(-2, -2, 2, 2), { baseM: 0, heightM: 3 })]);
  const review = await analyseSpatialLayer(asset, { operation: 'visibility', sensor: sensor() });
  assert.equal(review.visibility.rays[1].status, 'blocked'); near(review.visibility.rays[1].distanceM, 0);
  assert.equal(review.result.features[1].geometry.type, 'Point');
});

test('settings refuse unknown or repeated selections and invalid sensor bounds', async () => {
  const asset = await load([polygon('a', rect(0, 0, 2, 2))]);
  await assert.rejects(analyseSpatialLayer(asset, { operation: 'select', featureIds: ['missing'] }), /unknown feature/);
  await assert.rejects(analyseSpatialLayer(asset, { operation: 'select', featureIds: ['a', 'a'] }), /repeat/);
  await assert.rejects(analyseSpatialLayer(asset, { operation: 'visibility', sensor: sensor({ rayCount: 10000 }) }), /2–256/);
  await assert.rejects(analyseSpatialLayer(asset, { operation: 'visibility', sensor: sensor({ rangeM: NaN }) }), /finite/);
  await assert.rejects(analyseSpatialLayer(asset, { operation: 'buffer', distanceM: '1' }), /finite/);
  await assert.rejects(analyseSpatialLayer(asset, { operation: 'buffer', distanceM: 1, quadrantSegments: 8 }), /exactly 16/);
  await assert.rejects(analyseSpatialLayer(asset, { operation: 'buffer', distanceM: 1, maskIds: ['a'] }), /Only select and clip/);
  await assert.rejects(analyseSpatialLayer(asset, { operation: 'select', arbitrarySetting: true }), /unsupported field/);
});

test('authored intersection produces all three truthful visibility states and round-trippable sources', async () => {
  const example = createAuthoredSpatialExample(), asset = await loadSpatialLayer(example.bytes, example.options);
  const review = await analyseSpatialLayer(asset, example.settings);
  assert.ok(review.stats.rayCounts.blocked > 0); assert.ok(review.stats.rayCounts.unknown > 0); assert.ok(review.stats.rayCounts.unobserved > 0);
  const exported = await exportSpatialReview(asset, review);
  const reopened = await loadSpatialLayer(exported.entries.find(e => e.name === 'source.json').data, example.options);
  assert.equal(reopened.info.sourceSha256, asset.info.sourceSha256);
  assert.equal(review.receipt.visibility.sourceFootprintSha256, asset.info.workingSha256);
});
