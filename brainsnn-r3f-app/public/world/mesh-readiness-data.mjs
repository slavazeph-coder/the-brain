import { sha256 } from './projects-sha256.mjs';
import { auditSurfaces } from './surface-audit.mjs';

export const MESH_MAX_BYTES = 16 * 1024 * 1024;
export const MESH_MAX_VERTICES = 150000;
export const MESH_MAX_FACES = 150000;
const MAX_OBJ_LINES = 500000;
const MAX_ISSUE_EXAMPLES = 25;
const DEFAULT_QUALITY_FLOOR = 0.15;

export const EXAMPLE_NAME = 'authored-mesh-with-defects.obj';
export const EXAMPLE_OBJ = [
  '# BrainSNN authored surface with an omitted side, sliver and zero-area face',
  'v 0 0 0',
  'v 2 0 0',
  'v 2 0 2',
  'v 0 0 2',
  'v 1 1.4 1',
  'v 1 1.4 1.004',
  'f 1 2 3',
  'f 1 3 4',
  'f 2 1 5',
  'f 3 2 5',
  'f 4 3 5',
  'f 5 4 6',
  'f 1 1 4',
].join('\n') + '\n';

function parseTriangleObj(source) {
  const positions = [];
  const indices = [];
  const faceLines = [];
  const number = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/;
  const faceVertex = /^([+-]?[1-9]\d*)(?:\/(?:[+-]?[1-9]\d*)?(?:\/[+-]?[1-9]\d*)?)?$/;
  const supportedMetadata = new Set(['o', 'g', 's', 'vt', 'vn', 'mtllib', 'usemtl']);
  const lineBreak = /\r\n?|\n/g;
  let position = 0;
  let lineNumber = 0;
  while (position < source.length) {
    if (++lineNumber > MAX_OBJ_LINES) throw new Error('OBJ exceeds the 500,000-line inspection limit.');
    const nextBreak = lineBreak.exec(source);
    const raw = source.slice(position, nextBreak?.index ?? source.length);
    position = nextBreak ? lineBreak.lastIndex : source.length;
    const comment = raw.indexOf('#');
    const line = (comment === -1 ? raw : raw.slice(0, comment)).trim();
    if (!line) continue;
    if (line.length > 4096) throw new Error('OBJ line ' + lineNumber + ' exceeds 4,096 characters.');
    const [record, ...values] = line.split(/\s+/);
    if (record === 'v') {
      if (values.length !== 3 || values.some(value => !number.test(value))) {
        throw new Error('OBJ line ' + lineNumber + ' needs three Cartesian vertex coordinates.');
      }
      const point = values.map(Number);
      if (point.some(value => !Number.isFinite(value) || Math.abs(value) > 10000000)) {
        throw new Error('OBJ line ' + lineNumber + ' has a coordinate outside the supported range of ±10,000,000.');
      }
      if (positions.length / 3 === MESH_MAX_VERTICES) throw new Error('OBJ exceeds 150,000 vertices.');
      positions.push(...point);
    } else if (record === 'f') {
      if (values.length !== 3) throw new Error('Triangulate the OBJ before screening. Face at line ' + lineNumber + ' needs three vertices.');
      if (faceLines.length === MESH_MAX_FACES) throw new Error('OBJ exceeds 150,000 triangle faces.');
      for (const value of values) {
        const match = faceVertex.exec(value);
        if (!match || value.endsWith('/')) throw new Error('Invalid OBJ face index at line ' + lineNumber + '.');
        const index = Number(match[1]);
        const vertex = index < 0 ? positions.length / 3 + index : index - 1;
        if (!Number.isSafeInteger(index) || vertex < 0 || vertex >= MESH_MAX_VERTICES) {
          throw new Error('OBJ face index is out of range at line ' + lineNumber + '.');
        }
        indices.push(vertex);
      }
      faceLines.push(lineNumber);
    } else if (!supportedMetadata.has(record)) {
      throw new Error('Unsupported OBJ record at line ' + lineNumber + '. Export a triangulated surface with Cartesian vertices.');
    }
  }

  if (!faceLines.length) throw new Error('The OBJ contains no triangle faces.');
  const badIndex = indices.findIndex(vertex => vertex >= positions.length / 3);
  if (badIndex !== -1) throw new Error('OBJ face index is out of range at line ' + faceLines[Math.floor(badIndex / 3)] + '.');
  return { positions, indices, faceLines };
}

const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const subtract = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];

function triangleMetrics(a, b, c) {
  const ab = subtract(b, a);
  const ac = subtract(c, a);
  const bc = subtract(c, b);
  const crossLength = Math.hypot(ab[1] * ac[2] - ab[2] * ac[1], ab[2] * ac[0] - ab[0] * ac[2], ab[0] * ac[1] - ab[1] * ac[0]);
  if (!crossLength) return null;
  const squaredEdges = dot(ab, ab) + dot(ac, ac) + dot(bc, bc);
  const minAngle = Math.min(
    Math.atan2(crossLength, dot(ab, ac)),
    Math.atan2(crossLength, -dot(ab, bc)),
    Math.atan2(crossLength, dot(ac, bc)),
  );
  return {
    quality: Math.min(1, (2 * Math.sqrt(3) * crossLength) / squaredEdges),
    minAngleDegrees: minAngle * 180 / Math.PI,
  };
}

function projection([x, y, z]) {
  return [0.866 * (x - z), 0.5 * (x + z) - y];
}

function previewPaths(triangles, issues, bounds) {
  const [minX, minY, maxX, maxY] = bounds;
  const width = maxX - minX;
  const height = maxY - minY;
  const span = Math.max(width, height) || 1;
  const displayScale = Math.min(width ? 440 / (width / span) : Infinity, height ? 250 / (height / span) : Infinity, 480);
  const xOffset = (480 - displayScale * (width / span)) / 2;
  const yOffset = (300 - displayScale * (height / span)) / 2;
  const path = points => 'M' + points.map(([x, y]) =>
    (((x - minX) / span) * displayScale + xOffset).toFixed(1) + ',' + (((y - minY) / span) * displayScale + yOffset).toFixed(1),
  ).join('L') + 'Z';
  return {
    general: triangles.map(path).join(''),
    flagged: issues.map(path).join(''),
  };
}

export function validateMeshSize(bytes) {
  if (!Number.isSafeInteger(bytes) || bytes < 1 || bytes > MESH_MAX_BYTES) {
    throw new Error('Choose a nonempty OBJ of 16 MiB or less.');
  }
}

export function inspectMeshReadiness(sourceBytes, { name, provenance, qualityFloor = DEFAULT_QUALITY_FLOOR }) {
  validateMeshSize(sourceBytes instanceof Uint8Array ? sourceBytes.byteLength : 0);
  if (typeof name !== 'string' || !/\.obj$/i.test(name) || !['authored-example', 'local-file'].includes(provenance)) {
    throw new Error('Choose a triangulated .obj surface.');
  }
  if (!Number.isFinite(qualityFloor) || qualityFloor < 0.01 || qualityFloor > 1) {
    throw new Error('Enter a triangle quality floor from 0.01 to 1.');
  }

  let contents;
  try {
    contents = new TextDecoder('utf-8', { fatal: true }).decode(sourceBytes);
  } catch {
    throw new Error('The OBJ needs UTF-8 text.');
  }
  const { positions, indices, faceLines } = parseTriangleObj(contents);
  const audit = auditSurfaces([{ name: 'OBJ surface', positions, indices }]);
  const qualities = [];
  const examples = [];
  const preview = [];
  const highlighted = [];
  const bounds = [Infinity, Infinity, -Infinity, -Infinity];
  const previewStride = Math.ceil(faceLines.length / 360);
  let minAngleDegrees = Infinity;
  let belowQualityFloor = 0;

  for (let face = 0; face < faceLines.length; face++) {
    const triangle = indices.slice(face * 3, face * 3 + 3)
      .map(vertex => positions.slice(vertex * 3, vertex * 3 + 3));
    const shape = triangleMetrics(...triangle);
    const points = triangle.map(projection);
    for (const [x, y] of points) {
      bounds[0] = Math.min(bounds[0], x);
      bounds[1] = Math.min(bounds[1], y);
      bounds[2] = Math.max(bounds[2], x);
      bounds[3] = Math.max(bounds[3], y);
    }
    if (face % previewStride === 0) preview.push(points);
    if (shape) {
      qualities.push(shape.quality);
      minAngleDegrees = Math.min(minAngleDegrees, shape.minAngleDegrees);
    }
    if (!shape || shape.quality < qualityFloor) {
      if (shape) belowQualityFloor++;
      if (examples.length < MAX_ISSUE_EXAMPLES) {
        examples.push({
          face: face + 1,
          objLine: faceLines[face],
          issue: shape ? 'Below quality floor' : 'Zero area',
          quality: shape?.quality ?? null,
          minAngleDegrees: shape?.minAngleDegrees ?? null,
        });
        highlighted.push(points);
      }
    }
  }

  qualities.sort((a, b) => a - b);
  const qualityReport = {
    floor: qualityFloor,
    belowFloor: belowQualityFloor,
    minimum: qualities[0] ?? null,
    p05: qualities[Math.floor((qualities.length - 1) * 0.05)] ?? null,
    minAngleDegrees: Number.isFinite(minAngleDegrees) ? minAngleDegrees : null,
    definition: '4√3 × triangle area / sum of squared edge lengths. Equilateral faces score 1; zero-area faces are counted separately.',
  };
  const { triangles, boundaryEdges, nonManifoldEdges, windingConflicts, degenerateTriangles, duplicateTriangles, sharpEdges } = audit.totals;
  const issuesFound = boundaryEdges + nonManifoldEdges + windingConflicts + degenerateTriangles + duplicateTriangles + belowQualityFloor > 0;
  return {
    report: {
      schema: 'brainsnn.mesh-readiness.v1',
      source: {
        name: name.slice(0, 255),
        provenance,
        bytes: sourceBytes.byteLength,
        sha256: Array.from(sha256(sourceBytes), byte => byte.toString(16).padStart(2, '0')).join(''),
      },
      status: issuesFound ? 'review-needed' : 'no-screening-flags',
      topology: {
        triangles, boundaryEdges, nonManifoldEdges, windingConflicts, degenerateTriangles, duplicateTriangles, sharpEdges,
        sharpDegrees: audit.sharpDegrees,
        faceAngleP95Degrees: audit.meshes[0].faceAngleP95Degrees,
        weld: 'Exact coincident coordinates within this OBJ surface.',
      },
      triangleQuality: qualityReport,
      examples,
      scope: 'Surface geometry screening. Physical units, self-intersection, vertex-only manifoldness, volume elements, loads, boundary conditions and convergence are unassessed.',
      solverQualified: false,
    },
    preview: previewPaths(preview, highlighted, bounds),
  };
}
