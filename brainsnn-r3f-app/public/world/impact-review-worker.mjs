import { zipParts } from '../walk/walk-zip.mjs';
import { compareImpactRuns, IMPACT_MAX_BYTES, makeImpactExample } from './impact-review-data.mjs';

let review;
const previewNodes = 1200;
const previewTriangles = 800;

async function read(file) {
  if (!file || !Number.isSafeInteger(file.size) || file.size < 1 || file.size > IMPACT_MAX_BYTES) {
    throw new Error('Choose two nonempty impact-run JSON files of up to 16 MiB each.');
  }
  return new Uint8Array(await file.arrayBuffer());
}

function sampleIndices(count, limit) {
  const length = Math.min(count, limit);
  return Array.from({ length }, (_, i) => Math.floor(i * count / length));
}

function previewLayout({ mesh, frames }) {
  const selected = new Set(sampleIndices(mesh.nodeIds.length, previewNodes));
  const triangles = sampleIndices(mesh.triangles.length, previewTriangles).map(i => mesh.triangles[i]);
  for (const triangle of triangles) for (const i of triangle) selected.add(i);
  const indices = [...selected];
  const remap = new Map(indices.map((i, local) => [i, local]));
  const min = [Infinity, Infinity, Infinity];
  const max = [-Infinity, -Infinity, -Infinity];
  // One fixed view envelope for the full sequence, including off-sample hotspots.
  for (const frame of frames) {
    for (let i = 0; i < mesh.nodeIds.length; i++) {
      for (let axis = 0; axis < 3; axis++) {
        const rest = mesh.restPositionsM[i][axis];
        const a = rest + frame.referenceDisplacementsM[i][axis];
        const b = rest + frame.candidateDisplacementsM[i][axis];
        min[axis] = Math.min(min[axis], a, b);
        max[axis] = Math.max(max[axis], a, b);
      }
    }
  }
  return {
    indices, nodeIndex: new Map(mesh.nodeIds.map((id, i) => [id, i])),
    display: { min, max, triangles: triangles.map(tri => tri.map(i => remap.get(i))), count: indices.length },
  };
}

function deformed(rest, offset) {
  return [rest[0] + offset[0], rest[1] + offset[1], rest[2] + offset[2]];
}

function renderFrame(index) {
  const { mesh, frames, report } = review.comparison;
  if (!Number.isSafeInteger(index) || index < 0 || index >= frames.length) throw new Error('Choose a matched frame.');
  const { referenceDisplacementsM, candidateDisplacementsM } = frames[index];
  const hotspot = review.layout.nodeIndex.get(report.frames[index].hotspotNodeId);
  const ref = i => deformed(mesh.restPositionsM[i], referenceDisplacementsM[i]);
  const candidate = i => deformed(mesh.restPositionsM[i], candidateDisplacementsM[i]);
  return {
    index, reference: review.layout.indices.map(ref), candidate: review.layout.indices.map(candidate),
    hotspot: hotspot === undefined ? null : { reference: ref(hotspot), candidate: candidate(hotspot) },
  };
}

async function open({ example, reference, candidate }) {
  let bytes, names;
  if (example) {
    const { referenceText, candidateText } = makeImpactExample();
    const encoder = new TextEncoder();
    bytes = [encoder.encode(referenceText), encoder.encode(candidateText)];
    names = ['authored-reference.json', 'authored-candidate.json'];
  } else {
    bytes = await Promise.all([read(reference), read(candidate)]);
    names = [reference.name, candidate.name];
  }
  const comparison = compareImpactRuns(...bytes);
  const layout = previewLayout(comparison);
  review = { bytes, names, comparison, layout };
  return { action: 'opened', report: comparison.report, layout: layout.display, frame: renderFrame(0), names };
}

function exportReview() {
  const { comparison: { report }, bytes, names } = review;
  const paths = ['sources/reference.json', 'sources/candidate.json'];
  const receipt = {
    ...report,
    reference: { ...report.reference, name: names[0], path: paths[0] },
    candidate: { ...report.candidate, name: names[1], path: paths[1] },
  };
  // These are the same retained byte arrays the comparison hashed on open.
  return new Blob(zipParts([
    { name: paths[0], data: bytes[0] }, { name: paths[1], data: bytes[1] },
    { name: 'review.json', data: JSON.stringify(receipt, null, 2) + '\n' },
  ]), { type: 'application/zip' });
}

self.onmessage = async ({ data }) => {
  try {
    if (data.action === 'open') self.postMessage(await open(data));
    else if (review && data.action === 'frame') self.postMessage({ action: 'frame', frame: renderFrame(data.index) });
    else if (review && data.action === 'export') self.postMessage({ action: 'exported', bundle: exportReview() });
    else throw new Error('Open comparison inputs first.');
  } catch (error) {
    self.postMessage({ error: error.message || 'Could not complete the impact comparison.' });
  }
};
