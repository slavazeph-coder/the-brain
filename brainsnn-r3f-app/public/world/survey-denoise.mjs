/** Screen local point returns without moving or synthesizing any coordinates. */
import {MAX_ORDERED_SURVEY_POINTS, pointsSHA256} from './dimension-review.mjs';

export const SURVEY_DENOISE_SCHEMA = 'brainsnn.survey-denoise.v1';
export const SURVEY_DENOISE_LIMITS = Object.freeze({
  points: MAX_ORDERED_SURVEY_POINTS, minRadiusM: 0.01, maxRadiusM: 2, maxNeighbors: 8,
  pointChecksPerQuery: 128,
});

const HEX_SHA256 = /^[a-f0-9]{64}$/;
const key = (x, y, z) => `${x},${y},${z}`;

export function recommendedSurveyDenoiseRadius(cloud) {
  const voxel = cloud?.provenance?.voxelMetres;
  if (!Number.isFinite(voxel) || voxel <= 0) return 0.08;
  return Math.min(SURVEY_DENOISE_LIMITS.maxRadiusM, Math.max(0.08, 2 * voxel));
}

export function validateSurveyDenoise(source, {consent, radiusM, minNeighbors, sourceSha256, sourceIndices}) {
  if (consent !== true) throw new Error('Approve local denoising for this source first.');
  if (source?.units !== 'm' || source.coordinateFrame !== 'right-handed-y-up' ||
      !Array.isArray(source.points) || source.points.length < 1 || source.points.length > SURVEY_DENOISE_LIMITS.points)
    throw new Error('Use a Y-up metric source with 1 to 100,000 points.');
  if (source.kind === 'survey-denoised-preview' || source.denoise || source.originalIndices !== undefined)
    throw new Error('Open the original prepared cloud before denoising.');
  if (!Number.isFinite(radiusM) || radiusM < SURVEY_DENOISE_LIMITS.minRadiusM || radiusM > SURVEY_DENOISE_LIMITS.maxRadiusM)
    throw new Error('Enter a search radius from 0.01 to 2 metres.');
  if (!Number.isSafeInteger(minNeighbors) || minNeighbors < 1 || minNeighbors > SURVEY_DENOISE_LIMITS.maxNeighbors)
    throw new Error('Enter a minimum of 1 to 8 nearby points.');
  if (sourceSha256 !== null && (typeof sourceSha256 !== 'string' || !HEX_SHA256.test(sourceSha256)))
    throw new Error('The source SHA-256 must be a lowercase 64-character hex value.');
  if (sourceIndices != null && (!(Array.isArray(sourceIndices) || sourceIndices instanceof Uint32Array) ||
      sourceIndices.length !== source.points.length))
    throw new Error('Original vertex IDs must match all source points.');
}

async function indicesSha256(indices) {
  if (indices == null) return null;
  const bytes = new DataView(new ArrayBuffer(indices.length * 4));
  indices.forEach((index, i) => bytes.setUint32(i * 4, index, true));
  return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)), v => v.toString(16).padStart(2, '0')).join('');
}

function hasSupport(point, cells, radius, minNeighbors) {
  const [x, y, z] = point;
  const i = Math.floor(x / radius), j = Math.floor(y / radius), k = Math.floor(z / radius);
  const radiusSquared = radius * radius;
  let neighbors = 0, tested = 0;
  for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) for (let dz = -1; dz <= 1; dz++) {
    const cell = cells.get(key(i + dx, j + dy, k + dz));
    if (!cell) continue;
    for (const [nx, ny, nz] of cell) {
      // Keep points whose local support could not be resolved within the inspection budget.
      if (++tested > SURVEY_DENOISE_LIMITS.pointChecksPerQuery) return null;
      const separation = (nx - x) ** 2 + (ny - y) ** 2 + (nz - z) ** 2;
      if (separation > 0 && separation <= radiusSquared && ++neighbors >= minNeighbors) return true;
    }
  }
  return false;
}

/** The child cloud is a source-order subset. A hold returns only the audit report. */
export async function denoiseSurveyCloud(source, {
  consent, radiusM = recommendedSurveyDenoiseRadius(source), minNeighbors = 2, sourceSha256 = null,
  sourceIndices = null, onProgress = () => {},
} = {}) {
  validateSurveyDenoise(source, {consent, radiusM, minNeighbors, sourceSha256, sourceIndices});
  const rows = source.points;
  const cells = new Map(), seen = new Set();
  onProgress({stage: 'indexing', percent: 0});
  for (let index = 0; index < rows.length; index++) {
    if (sourceIndices != null) {
      const sourceIndex = sourceIndices[index];
      if (!Number.isSafeInteger(sourceIndex) || sourceIndex < 0 || sourceIndex > 0xffffffff ||
          (index > 0 && sourceIndex <= sourceIndices[index - 1]))
        throw new Error('Original vertex IDs must be unique and ascending.');
    }
    const row = rows[index];
    if (!Array.isArray(row) || row.length !== 6)
      throw new Error('Each point must have bounded finite XYZ and RGB values.');
    for (let field = 0; field < 6; field++) {
      const value = row[field];
      if (!Number.isFinite(value) || (field < 3 ? Math.abs(value) > 1e7 : value < 0 || value > 255))
        throw new Error('Each point must have bounded finite XYZ and RGB values.');
    }
    const [x, y, z] = row;
    const position = key(x, y, z);
    if (!seen.has(position)) {
      seen.add(position);
      const cellId = key(Math.floor(x / radiusM), Math.floor(y / radiusM), Math.floor(z / radiusM));
      if (!cells.has(cellId)) cells.set(cellId, []);
      cells.get(cellId).push(row);
    }
    if ((index + 1) % 2048 === 0) onProgress({stage: 'indexing', percent: Math.floor(30 * (index + 1) / rows.length)});
  }
  const originalIndices = [];
  let candidatePoints = 0, retainedByBudget = 0;
  onProgress({stage: 'screening', percent: 30});
  for (let index = 0; index < rows.length; index++) {
    const supported = hasSupport(rows[index], cells, radiusM, minNeighbors);
    if (supported === false) candidatePoints++;
    else originalIndices.push(index);
    if (supported === null) retainedByBudget++;
    if ((index + 1) % 2048 === 0) onProgress({stage: 'screening', percent: 30 + Math.floor(60 * (index + 1) / rows.length)});
  }
  onProgress({stage: 'reporting', percent: 92});
  const held = originalIndices.length === 0;
  const points = held ? null : originalIndices.map(index => rows[index].slice());
  const retainedSourceIndices = points && sourceIndices ? originalIndices.map(index => sourceIndices[index]) : null;
  const hashOptions = {maxPoints: SURVEY_DENOISE_LIMITS.points};
  const [sourcePointsSha256, retainedPointsSha256, sourceIndicesSha256, retainedSourceIndicesSha256] = await Promise.all([
    pointsSHA256(source, hashOptions), points ? pointsSHA256({...source, points}, hashOptions) : null,
    indicesSha256(sourceIndices), indicesSha256(retainedSourceIndices),
  ]);
  const report = {
    schema: SURVEY_DENOISE_SCHEMA, status: held ? 'held' : 'preview', method: 'radius-neighbor-screen',
    sourceSha256, pointHashFormat: 'brainsnn.dimension-points.v1', sourcePointsSha256, retainedPointsSha256,
    sourceIndicesSha256, retainedSourceIndicesSha256,
    pointUnits: source.units, coordinateFrame: source.coordinateFrame,
    radiusM, minNeighbors, inputPoints: rows.length, candidatePoints, retainedByBudget,
    retainedPoints: points?.length ?? rows.length, removedPoints: points ? candidatePoints : 0,
    pointsAdded: 0,
    metricVerified: false, scope: 'Local outlier preview. Nearby returns are a density test. Sparse real features can appear isolated.',
  };
  const cloud = points ? {...source, kind: 'survey-denoised-preview', points, originalIndices,
    ...(retainedSourceIndices ? {sourceIndices: retainedSourceIndices} : {}),
    provenance: {...source.provenance, keptPoints: points.length, metricVerified: false}, metricVerified: false,
    denoise: report} : null;
  onProgress({stage: 'complete', percent: 100});
  return {cloud, report};
}
