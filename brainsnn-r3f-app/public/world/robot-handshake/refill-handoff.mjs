// Portable requests for recorded observations. The digest binds file contents;
// it does not authenticate devices or authorize physical actions.
import {evaluateRefill, REFILL_FRESHNESS_MS, validateRefillRun} from './refill-policy.mjs';

export const REFILL_REQUEST_LIFETIME_MS = 60_000;
export const REFILL_CAPTURE_WINDOW_MS = 120_000;
const maxRunBytes = 256 * 1024;
const requestIdPattern = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/u;
const isTime = value => Number.isSafeInteger(value) && value >= 0;
const isId = value => typeof value === 'string' && requestIdPattern.test(value);
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);

function requireValue(condition, message) {
  if (!condition) throw new Error(message);
}

// Object field order may change during transport. Preserve array order, numbers,
// acquisition metadata and reference data, including fields future readers add.
function canonical(value, depth = 0) {
  requireValue(depth <= 32, 'Peer evidence is nested too deeply.');
  if (Array.isArray(value)) return value.map(item => canonical(item, depth + 1));
  if (object(value)) {
    return Object.fromEntries(Object.keys(value).sort().map(key => [key, canonical(value[key], depth + 1)]));
  }
  requireValue(value === null || typeof value === 'string' || typeof value === 'boolean' || Number.isFinite(value),
    'Peer evidence must contain JSON values.');
  return value;
}

function snapshot(value, maxBytes) {
  const result = canonical(value);
  requireValue(new TextEncoder().encode(JSON.stringify(result)).length <= maxBytes, 'Peer evidence exceeds the file size limit.');
  return result;
}

export function validateCaptured(run) {
  validateRefillRun(run);
  requireValue(run.origin === 'recorded', 'Peer requests require a recorded capture.');
  requireValue(run.observations.length > 0, 'Peer requests require at least one acquired observation.');
  requireValue(run.observations.every(o => o.origin === undefined || o.origin === 'recorded'), 'Mixed observation origins.');
  const history = run.peerHandoffs === undefined ? [] : run.peerHandoffs;
  requireValue(Array.isArray(history) && history.length <= run.observations.length, 'Invalid peer handoff history.');
  const samples = new Map(run.observations.map(o => [o.id, o]));
  const ids = new Set();
  let previousReceipt;
  for (const item of history) {
    const sample = samples.get(item?.observationId);
    requireValue(object(item) && isId(item.requestId) && !ids.has(item.requestId) && sample &&
      typeof item.captureDigest === 'string' && /^[0-9a-f]{64}$/u.test(item.captureDigest) &&
      isTime(item.captureAtMs) && isTime(item.requestedAtMs) && isTime(item.receivedAtMs) &&
      (previousReceipt === undefined || previousReceipt === item.captureAtMs) &&
      item.captureAtMs <= item.requestedAtMs && item.requestedAtMs <= sample.atMs &&
      sample.atMs > item.captureAtMs && sample.atMs <= item.receivedAtMs && item.receivedAtMs > item.requestedAtMs &&
      item.receivedAtMs <= item.requestedAtMs + REFILL_REQUEST_LIFETIME_MS && item.receivedAtMs <= run.atMs,
      'Invalid peer handoff receipt.');
    ids.add(item.requestId);
    samples.delete(item.observationId);
    previousReceipt = item.receivedAtMs;
  }
  if (history.length) requireValue(previousReceipt === run.atMs, 'Peer receipt and decision times differ.');
  return history;
}

async function issue(run, index, atMs, id) {
  const history = validateCaptured(run);
  const originalAt = history.length ? history[0].captureAtMs : run.atMs;
  requireValue(isTime(atMs) && atMs >= run.atMs && atMs - originalAt <= REFILL_CAPTURE_WINDOW_MS &&
    isTime(atMs + REFILL_REQUEST_LIFETIME_MS), 'The capture is outside the two-minute request window.');
  requireValue(isId(id) && !history.some(entry => entry.requestId === id), 'Invalid or previously used request ID.');
  const candidates = evaluateRefill({...run, atMs}).requests;
  requireValue(Number.isInteger(index) && index >= 0 && index < candidates.length, 'No eligible observation request at that index.');
  const {source, sense} = candidates[index];
  const {annotation, ...evidence} = run;
  requireValue(globalThis.crypto?.subtle, 'Peer handoff needs a secure browser context or local runtime with WebCrypto.');
  const bytes = new TextEncoder().encode(JSON.stringify(evidence));
  const digest = await globalThis.crypto.subtle.digest('SHA-256', bytes);
  const captureDigest = Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
  return {
    schema:'brainsnn-refill-request/v1', id, site:run.site, referenceId:run.referenceId, targetBay:run.targetBay,
    source, sense, requestedAtMs:atMs, expiresAtMs:atMs + REFILL_REQUEST_LIFETIME_MS,
    captureAtMs:run.atMs, captureDigest, requestIndex:index,
  };
}

export async function createRefillRequest(run, requestIndex, requestedAtMs, requestId) {
  return issue(snapshot(run, maxRunBytes), requestIndex, requestedAtMs, requestId);
}

export async function applyRefillReply(run, request, reply, receivedAtMs) {
  // Detach every input before the asynchronous digest. No partially applied state.
  const capture = snapshot(run, maxRunBytes);
  const pending = snapshot(request, 4096);
  const response = snapshot(reply, 64 * 1024);
  requireValue(object(pending) && pending.schema === 'brainsnn-refill-request/v1', 'Invalid peer request.');
  requireValue(object(response) && response.schema === 'brainsnn-refill-reply/v1' &&
    response.requestId === pending.id && Object.keys(response).length === 3 && object(response.observation),
    'Reply must contain a single observation for this request.');
  requireValue(isTime(receivedAtMs) && receivedAtMs > pending.requestedAtMs && receivedAtMs <= pending.expiresAtMs,
    'Reply is outside the request window.');
  const expected = await issue(capture, pending.requestIndex, pending.requestedAtMs, pending.id);
  requireValue(Object.keys(expected).length === Object.keys(pending).length &&
    Object.keys(expected).every(key => expected[key] === pending[key]), 'Request differs from the eligible request for this capture.');
  const o = response.observation;
  requireValue(o.source === expected.source && o.sense === expected.sense && o.bay === expected.targetBay &&
    (o.origin === undefined || o.origin === 'recorded') && (o.site === undefined || o.site === capture.site) &&
    (o.referenceId === undefined || o.referenceId === capture.referenceId), 'Reply source, sense, bay or provenance does not match.');
  requireValue(isTime(o.atMs) && o.atMs > capture.atMs && o.atMs >= expected.requestedAtMs && o.atMs <= receivedAtMs &&
    receivedAtMs - o.atMs <= REFILL_FRESHNESS_MS[o.sense], 'Reply has no fresh observation acquired for this request.');
  const receipt = {requestId:expected.id, captureDigest:expected.captureDigest, captureAtMs:capture.atMs,
    requestedAtMs:expected.requestedAtMs, receivedAtMs, observationId:o.id};
  // captureSha256 and mapPose describe the initial acquisition. The receipt
  // identifies this subsequent peer sample and binds its parent independently.
  const updated = {...capture, atMs:receivedAtMs, observations:[...capture.observations, o],
    peerHandoffs:[...(capture.peerHandoffs ?? []), receipt]};
  validateCaptured(updated);
  return snapshot(updated, maxRunBytes);
}
