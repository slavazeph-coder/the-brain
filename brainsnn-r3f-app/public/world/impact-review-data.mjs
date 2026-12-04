import { sha256 } from './projects-sha256.mjs';

export const IMPACT_MAX_BYTES = 16 * 1024 * 1024;
const MAX_NODES = 20_000;
const MAX_TRIANGLES = 40_000;
const MAX_FRAMES = 500;
const MAX_NODE_SAMPLES = 100_000;
const MAX_COORDINATE_M = 10_000_000;
const RUN_SCHEMA = 'brainsnn.impact-run/v1';
const UNITS = Object.freeze({ position: 'm', displacement: 'm', time: 's' });
const encoder = new TextEncoder();
const decoder = new TextDecoder('utf-8', { fatal: true });

function requireValue(valid, message) {
  if (!valid) throw new Error(message);
}

function textField(value) {
  return typeof value === 'string' && value.length > 0 && value.length <= 128 &&
    value.trim() === value && !/[\u0000-\u001f\u007f-\u009f]/u.test(value);
}

function metresVector(value) {
  return Array.isArray(value) && value.length === 3 &&
    value.every(component => Number.isFinite(component) && Math.abs(component) <= MAX_COORDINATE_M);
}

function readRun(input, role) {
  let bytes;
  if (typeof input === 'string' && input.length <= IMPACT_MAX_BYTES) bytes = encoder.encode(input);
  else if (input instanceof Uint8Array && input.byteLength <= IMPACT_MAX_BYTES) bytes = new Uint8Array(input);
  else if (input instanceof ArrayBuffer && input.byteLength <= IMPACT_MAX_BYTES) bytes = new Uint8Array(input);
  requireValue(bytes?.length > 0 && bytes.length <= IMPACT_MAX_BYTES, role + ' needs a nonempty JSON file of at most 16 MiB.');

  let run;
  try { run = JSON.parse(decoder.decode(bytes)); } catch { throw new Error(role + ' is not valid UTF-8 JSON.'); }
  requireValue(run?.schema === RUN_SCHEMA, role + ' must use the brainsnn.impact-run/v1 schema.');
  requireValue(textField(run.label) && textField(run.caseId) && textField(run.frameId),
    role + ' needs a label, caseId and frameId (1–128 characters each).');
  const sourceTypes = role === 'Reference' ? ['external-fem', 'authored-example'] : ['external-model', 'external-fem', 'authored-example'];
  requireValue(sourceTypes.includes(run.sourceType), role + ' sourceType must be ' + sourceTypes.join(' or ') + '.');
  requireValue(run.units?.position === 'm' && run.units?.displacement === 'm' && run.units?.time === 's' &&
    run.displacementBasis === 'from-rest', role + ' must declare positions and from-rest displacements in metres and times in seconds.');

  const { nodes, frames, triangles = [] } = run;
  requireValue(Array.isArray(nodes) && nodes.length > 0 && nodes.length <= MAX_NODES,
    role + ' needs 1–20,000 nodes.');
  requireValue(Array.isArray(frames) && frames.length > 0 && frames.length <= MAX_FRAMES && nodes.length * frames.length <= MAX_NODE_SAMPLES,
    role + ' needs 1–500 frames and at most 100,000 node samples.');
  requireValue(Array.isArray(triangles) && triangles.length <= MAX_TRIANGLES, role + ' accepts at most 40,000 surface triangles.');

  const indexById = new Map();
  nodes.forEach((node, index) => {
    requireValue(textField(node?.id) && !indexById.has(node.id), role + ' node IDs must be unique nonempty strings.');
    requireValue(metresVector(node.restM), role + ' has an invalid rest position at node ' + node.id + '.');
    indexById.set(node.id, index);
  });

  const seenFaces = new Set();
  for (const face of triangles) {
    requireValue(Array.isArray(face) && face.length === 3 &&
      face.every(index => Number.isInteger(index) && index >= 0 && index < nodes.length) &&
      new Set(face).size === 3, role + ' has a triangle with invalid or repeated node indices.');
    const key = [...face].sort((a, b) => a - b).join(',');
    requireValue(!seenFaces.has(key), role + ' has a duplicate surface triangle.');
    seenFaces.add(key);
  }

  let previousTime = -Infinity;
  for (const frame of frames) {
    requireValue(Number.isFinite(frame?.timeS) && frame.timeS >= 0 && frame.timeS > previousTime,
      role + ' sample times must be finite, nonnegative and strictly increasing.');
    requireValue(Array.isArray(frame.displacementsM) && frame.displacementsM.length === nodes.length &&
      frame.displacementsM.every(metresVector), role + ' needs one finite XYZ displacement per node at every sample time.');
    previousTime = frame.timeS;
  }

  return {
    nodes, triangles, frames, indexById, caseId: run.caseId, frameId: run.frameId,
    source: { label: run.label, sourceType: run.sourceType, bytes: bytes.length,
      sha256: Array.from(sha256(bytes), byte => byte.toString(16).padStart(2, '0')).join('') },
  };
}

// Cyclic rotations describe the same oriented triangle. Reversing the winding changes the surface.
function faceKey([a, b, c]) {
  if (a < b && a < c) return [a, b, c].join(',');
  return b < c ? [b, c, a].join(',') : [c, a, b].join(',');
}

function align(reference, candidate) {
  requireValue(reference.caseId === candidate.caseId && reference.frameId === candidate.frameId,
    'Both files must declare the same caseId and coordinate frameId.');
  requireValue(reference.nodes.length === candidate.nodes.length, 'The node ID sets differ.');
  const candidateOrder = reference.nodes.map(({ id, restM }) => {
    const index = candidate.indexById.get(id);
    requireValue(index !== undefined, 'The node ID sets differ at ' + id + '.');
    requireValue(restM.every((value, component) => value === candidate.nodes[index].restM[component]),
      'Rest positions differ at node ' + id + '.');
    return index;
  });
  requireValue(reference.triangles.length === candidate.triangles.length, 'Surface triangle counts differ.');
  const referenceFaces = new Set(reference.triangles.map(faceKey));
  for (const face of candidate.triangles) {
    const refIndices = face.map(index => reference.indexById.get(candidate.nodes[index].id));
    requireValue(referenceFaces.has(faceKey(refIndices)), 'Indexed surface connectivity or winding differs.');
  }
  requireValue(reference.frames.length === candidate.frames.length &&
    reference.frames.every((frame, index) => frame.timeS === candidate.frames[index].timeS),
  'Sample times must match exactly across both runs.');
  return candidateOrder;
}

function compareFrame(timeS, referenceDisplacementsM, candidateDisplacementsM, nodeIds) {
  let maxM = 0;
  let hotspotNodeId = null;
  const errorsM = referenceDisplacementsM.map(([rx, ry, rz], index) => {
    const [cx, cy, cz] = candidateDisplacementsM[index];
    const error = Math.hypot(cx - rx, cy - ry, cz - rz);
    if (error > maxM || (error > 0 && error === maxM && nodeIds[index] < hotspotNodeId)) {
      maxM = error;
      hotspotNodeId = nodeIds[index];
    }
    return error;
  });
  const sorted = [...errorsM].sort((a, b) => a - b);
  // Scaling by the largest norm keeps squared subnormal errors from disappearing.
  const rmsM = maxM === 0 ? 0 : maxM * Math.sqrt(errorsM.reduce((sum, value) => sum + (value / maxM) ** 2, 0) / errorsM.length);
  return {
    frame: { timeS, referenceDisplacementsM, candidateDisplacementsM, errorsM },
    metrics: { timeS, rmsM, p95M: sorted[Math.ceil(95 * sorted.length / 100) - 1], maxM, hotspotNodeId },
  };
}

/** Compare two exact UTF-8 JSON sources. All replay arrays follow reference node order. */
export function compareImpactRuns(referenceBytes, candidateBytes) {
  const reference = readRun(referenceBytes, 'Reference');
  const candidate = readRun(candidateBytes, 'Candidate');
  const candidateOrder = align(reference, candidate);
  const nodeIds = reference.nodes.map(node => node.id);
  const mesh = { nodeIds, restPositionsM: reference.nodes.map(node => node.restM), triangles: reference.triangles };
  const frames = [];
  const summaries = [];
  for (const [index, referenceFrame] of reference.frames.entries()) {
    const candidateFrame = candidate.frames[index];
    const aligned = candidateOrder.map(nodeIndex => candidateFrame.displacementsM[nodeIndex]);
    const { frame, metrics } = compareFrame(referenceFrame.timeS, referenceFrame.displacementsM, aligned, nodeIds);
    frames.push(frame);
    summaries.push(metrics);
  }
  const peak = summaries.reduce((best, frame) => frame.maxM > best.maxM ? frame : best);
  const rmsM = peak.maxM === 0 ? 0 : peak.maxM * Math.sqrt(
    summaries.reduce((sum, frame) => sum + (frame.rmsM / peak.maxM) ** 2, 0) / summaries.length,
  );
  const authored = [reference, candidate].some(run => run.source.sourceType === 'authored-example');
  const report = {
    schema: 'brainsnn.impact-review/v1', caseId: reference.caseId, frameId: reference.frameId,
    evidence: authored ? 'authored-example' : 'source-declared-external',
    reference: reference.source, candidate: candidate.source, identicalSourceBytes: reference.source.sha256 === candidate.source.sha256,
    units: { ...UNITS }, displacementBasis: 'from-rest', nodeCount: nodeIds.length, triangleCount: mesh.triangles.length,
    frameCount: frames.length, rmsM, frames: summaries,
    peak: { timeS: peak.timeS, maxM: peak.maxM, hotspotNodeId: peak.hotspotNodeId },
    metricDefinition: 'Euclidean vector error per matched node. RMS is over nodes. P95 uses nearest rank. Equal nonzero maxima select the first node ID lexicographically.',
    limits: ['The comparison replays supplied nodal displacements. Case identity, frame, units and solver provenance are source declarations.',
      'No stress, strain, contact, energy, material certification or physical crash validation is evaluated.'],
  };
  return { report, mesh, frames };
}

/** A deterministic pair of authored channel deformations for demonstrating the review. */
export function makeImpactExample() {
  const nodes = [];
  const triangles = [];
  const profile = [[-0.16, 0.1], [-0.16, 0], [0.16, 0], [0.16, 0.1]];
  for (let station = 0; station <= 6; station++) {
    for (const [z, y] of profile) {
      nodes.push({ id: 'N' + String(nodes.length + 1).padStart(2, '0'), restM: [station / 6, y, z] });
    }
    if (station === 0) continue;
    for (let side = 0; side < profile.length - 1; side++) {
      const corner = (station - 1) * profile.length + side;
      triangles.push([corner, corner + 1, corner + 4], [corner + 1, corner + 5, corner + 4]);
    }
  }
  function source(candidate) {
    const frames = [0, 0.012, 0.024, 0.036, 0.048].map(timeS => ({
      timeS,
      displacementsM: nodes.map(({ restM: [x, y, z] }) => {
        const progress = timeS / 0.048;
        const profileScale = progress * x * x;
        return [-profileScale * (candidate ? 0.19 : 0.2), profileScale * y * 0.4,
          profileScale * z * (candidate ? 0.25 : 0.3)];
      }),
    }));
    return JSON.stringify({ schema: RUN_SCHEMA, label: candidate ? 'Authored candidate' : 'Authored reference',
      sourceType: 'authored-example', caseId: 'authored-channel', frameId: 'channel-global', units: UNITS,
      displacementBasis: 'from-rest', nodes, triangles, frames }, null, 2);
  }
  return { referenceText: source(false), candidateText: source(true) };
}
