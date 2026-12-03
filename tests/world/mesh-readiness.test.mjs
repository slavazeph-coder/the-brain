import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import { EXAMPLE_NAME, EXAMPLE_OBJ, MESH_MAX_BYTES, MESH_MAX_FACES, inspectMeshReadiness } from '../../brainsnn-r3f-app/public/world/mesh-readiness-data.mjs';

const encode = text => new TextEncoder().encode(text);
const tetrahedron = [
  'v 0 0 0',
  'v 1 0 0',
  'v 0 1 0',
  'v 0 0 1',
  'f 1 3 2',
  'f 1 2 4',
  'f 2 3 4',
  'f 3 1 4',
].join('\n');
const local = (source, options = {}) => inspectMeshReadiness(encode(source), {
  name: 'surface.obj', provenance: 'local-file', ...options,
});

test('authored example flags thin and zero-area faces while binding its exact source', () => {
  const { report, preview } = inspectMeshReadiness(encode(EXAMPLE_OBJ), {
    name: EXAMPLE_NAME, provenance: 'authored-example',
  });
  assert.equal(report.status, 'review-needed');
  assert.equal(report.source.sha256, createHash('sha256').update(EXAMPLE_OBJ).digest('hex'));
  assert.equal(report.source.bytes, Buffer.byteLength(EXAMPLE_OBJ));
  assert.equal(report.source.provenance, 'authored-example');
  assert.equal(report.topology.triangles, 7);
  assert.equal(report.topology.degenerateTriangles, 1);
  assert.ok(report.topology.boundaryEdges > 0);
  assert.equal(report.triangleQuality.belowFloor, 1);
  assert.deepEqual(report.examples.map(({ objLine, issue }) => [objLine, issue]), [
    [13, 'Below quality floor'], [14, 'Zero area'],
  ]);
  assert.equal(report.solverQualified, false);
  assert.match(preview.general, /^M/);
  assert.match(preview.flagged, /^M/);
});

test('a consistently oriented closed tetrahedron passes the surface checks and keeps its solver scope', () => {
  const { report, preview } = local(tetrahedron);
  assert.equal(report.status, 'no-screening-flags');
  assert.equal(report.topology.boundaryEdges, 0);
  assert.equal(report.topology.nonManifoldEdges, 0);
  assert.equal(report.topology.windingConflicts, 0);
  assert.equal(report.topology.duplicateTriangles, 0);
  assert.equal(report.topology.sharpEdges, 6);
  assert.ok(Math.abs(report.triangleQuality.minAngleDegrees - 45) < 1e-10);
  assert.ok(Math.abs(report.triangleQuality.minimum - Math.sqrt(3) / 2) < 1e-10);
  assert.equal(report.solverQualified, false);
  assert.equal(preview.flagged, '');
});

test('duplicates, winding, open edges and a quality floor report independent findings', () => {
  const duplicate = local(tetrahedron + '\nv -0 0 0\nf -1 3 2');
  assert.equal(duplicate.report.topology.duplicateTriangles, 1);
  assert.equal(duplicate.report.topology.nonManifoldEdges, 3);

  const flipped = local(tetrahedron.replace('f 1 3 2', 'f 1 2 3'));
  assert.equal(flipped.report.topology.windingConflicts, 3);
  assert.equal(flipped.report.topology.nonManifoldEdges, 0);

  const removed = local(tetrahedron.replace('f 1 3 2\n', ''));
  assert.equal(removed.report.topology.boundaryEdges, 3);

  const strict = local(tetrahedron, { qualityFloor: 0.9 });
  assert.equal(strict.report.triangleQuality.belowFloor, 3);
  assert.equal(strict.report.triangleQuality.floor, 0.9);
  assert.equal(strict.report.status, 'review-needed');
});

test('OBJ metadata, signed indices, texture references and relative indices keep source identity', () => {
  const source = '\uFEFFo sample\r\nmtllib unused.mtl\r\nv 0 0 0\r\nv 1 0 0\r\nv 0 1 0\r\nf +1/-1/2 2//4 -1/3 # face\r\n';
  const { report } = local(source, { name: 'surface.OBJ' });
  assert.equal(report.topology.triangles, 1);
  assert.equal(report.topology.boundaryEdges, 3);
  assert.equal(report.source.sha256, createHash('sha256').update(source).digest('hex'));
});

test('malformed, oversized and lossy inputs fail before a report can be exported', () => {
  const obj = source => local(source);
  assert.throws(() => obj(tetrahedron.replace('f 1 3 2', 'f 1 3 2 4')), /Triangulate/);
  assert.throws(() => obj(tetrahedron.replace('f 1 3 2', 'f 11 3 2')), /out of range/);
  assert.throws(() => obj(tetrahedron.replace('f 1 3 2', 'f -5 3 2')), /out of range/);
  assert.throws(() => obj(tetrahedron.replace('f 1 3 2', 'f 0 3 2')), /Invalid OBJ face index/);
  assert.throws(() => obj(tetrahedron.replace('v 0 0 0', 'v 0 NaN 0')), /Cartesian vertex/);
  assert.throws(() => obj(tetrahedron.replace('v 0 0 0', 'v 0 1e309 0')), /outside the supported range/);
  assert.throws(() => obj(tetrahedron + '\nsurf 0 1 0 1 1 2 3'), /Unsupported OBJ record/);
  assert.throws(() => local(tetrahedron, { qualityFloor: 10 }), /quality floor/);
  assert.throws(() => local(tetrahedron, { name: 'wrong.ply' }), /triangulated .obj/);
  const inspect = bytes => inspectMeshReadiness(bytes, { name: 'surface.obj', provenance: 'local-file' });
  assert.throws(() => inspect(Uint8Array.of(0xC0, 0xAF)), /UTF-8/);
  assert.throws(() => inspect(new Uint8Array(MESH_MAX_BYTES + 1)), /16 MiB/);
  assert.throws(() => obj(tetrahedron + '\n' + 'f 1 2 3\n'.repeat(MESH_MAX_FACES - 3)), /150,000 triangle faces/);
  assert.throws(() => obj(tetrahedron + '\n' + '#\n'.repeat(500000)), /500,000-line/);
});

test('a large textured OBJ binds every source byte and screens faces across material groups', () => {
  const metadata = 'vn 0.0000000000000 0.0000000000000 1.0000000000000\r\n'.repeat(200000);
  const source = [
    tetrahedron, metadata, 'usemtl first', 'f 1 1 1\r'.repeat(100000),
    'usemtl second', 'f 1 3 2',
  ].join('\n');
  const { report } = local(source);
  assert.ok(report.source.bytes > 8 * 1024 * 1024);
  assert.equal(report.source.sha256, createHash('sha256').update(source).digest('hex'));
  assert.equal(report.topology.triangles, 100005);
  assert.equal(report.topology.degenerateTriangles, 100000);
  assert.equal(report.topology.duplicateTriangles, 1);
  assert.equal(report.topology.nonManifoldEdges, 3);
});

test('all-degenerate and tiny samples produce bounded previews and honest empty shape statistics', () => {
  const { report, preview } = local('v 0 0 0\nv 1e-320 0 0\nv 2e-320 0 0\nf 1 2 3');
  assert.equal(report.topology.degenerateTriangles, 1);
  assert.equal(report.triangleQuality.belowFloor, 0);
  assert.equal(report.triangleQuality.minimum, null);
  assert.equal(report.triangleQuality.p05, null);
  assert.equal(report.triangleQuality.minAngleDegrees, null);
  assert.doesNotMatch(preview.general + preview.flagged, /Infinity|NaN/);
});
