// Portable observations from a synthetic run. Decisions are derived again whenever
// the file is opened or a different policy is applied.
import {
  channels, scenarios, scoreChannel, checkSenses, tagOverlap, tagDecision,
  pulseMetrics, timingDecision, registrationDecision, overallDecision,
} from './handshake.js';

export const MAX_HANDSHAKE_EVIDENCE_BYTES = 64 * 1024;
const format = 'brainsnn.handshake-evidence';
const channelIds = channels.map(channel => channel.id);
const policyKeys = ['minCorrelation', 'maxJitterMs', 'maxDelayMs', 'minChannels', 'enabledChannels'];

function requireValid(condition, section) {
  if (!condition) throw new Error('Invalid handshake evidence (' + section + ').');
}

function fields(value, keys, section) {
  requireValid(value && typeof value === 'object' && !Array.isArray(value) &&
    Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key)), section);
}

function inRange(value, low, high) {
  return Number.isFinite(value) && value >= low && value <= high;
}

function normalizedPolicy(value) {
  fields(value, policyKeys, 'policy fields');
  requireValid(inRange(value.minCorrelation, -1, 1) && inRange(value.maxJitterMs, 0, 1000) &&
    inRange(value.maxDelayMs, 0, 5000) && Number.isInteger(value.minChannels) &&
    inRange(value.minChannels, 1, channels.length), 'policy limits');
  const enabled = value.enabledChannels;
  requireValid(Array.isArray(enabled) && enabled.length <= channels.length &&
    [...enabled].every(id => channelIds.includes(id)) && new Set(enabled).size === enabled.length, 'enabled channels');
  return {...value, enabledChannels: channelIds.filter(id => enabled.includes(id))};
}

function numberList(values, lengths, limit, section) {
  requireValid(Array.isArray(values) && lengths.includes(values.length), section);
  const copy = [...values];
  requireValid(copy.every(value => inRange(value, 0, limit)), section);
  return copy;
}

function occupancy(value) {
  if (value === null) return null;
  const copy = numberList(value, [256], 1, 'tag occupancy');
  requireValid(Math.max(...copy) - Math.min(...copy) > 0.001, 'tag contrast');
  return copy;
}

function normalizePulses(value) {
  fields(value, ['issued', 'returned', 'fresh', 'sentMs', 'receivedMs'], 'pulse fields');
  const isNonce = nonce => typeof nonce === 'string' && /^[0-9a-f]{32}$/.test(nonce);
  requireValid(isNonce(value.issued) && isNonce(value.returned) && typeof value.fresh === 'boolean', 'challenge');
  const sentMs = numberList(value.sentMs, [8], 10000, 'challenge times');
  const receivedMs = numberList(value.receivedMs, [8], 20000, 'reply times');
  requireValid(sentMs[0] === 0 && sentMs.every((time, i) => {
    if (i === 0) return true;
    const byte = Number.parseInt(value.issued.slice(2 * i, 2 * i + 2), 16);
    return time - sentMs[i-1] === 240 + byte % 101;
  }), 'challenge pulse spacing');
  requireValid(receivedMs.every((time, i) => time >= sentMs[i]), 'reply precedes pulse');
  return {...value, sentMs, receivedMs};
}

export function canonicalizeHandshakeEvidence(raw) {
  fields(raw, ['format', 'version', 'simulated', 'scenario', 'sampleSeed', 'sampleWindowMs',
    'policy', 'channels', 'tag', 'pulses', 'deviceId'], 'record fields');
  requireValid(raw.format === format && raw.version === 1 && raw.simulated === true, 'file type');
  requireValid(scenarios.some(s => s.id === raw.scenario) && Number.isInteger(raw.sampleSeed) &&
    inRange(raw.sampleSeed, 0, 0xffffffff) && raw.sampleWindowMs === 2000, 'encounter');
  const policy = normalizedPolicy(raw.policy);
  requireValid(Array.isArray(raw.channels) && raw.channels.length === channels.length, 'channel count');
  const traces = channels.map(({id}, i) => {
    const trace = raw.channels[i];
    fields(trace, ['id', 'a', 'b'], 'channel fields');
    requireValid(trace.id === id, 'channel order');
    const enabled = policy.enabledChannels.includes(id);
    const a = numberList(trace.a, enabled ? [64] : [0], 1, 'challenger readings');
    const b = numberList(trace.b, enabled ? [0, 64] : [0], 1, 'responder readings');
    return {id, a, b};
  });
  fields(raw.tag, ['reference', 'observed'], 'tag fields');
  const tag = {reference: occupancy(raw.tag.reference), observed: occupancy(raw.tag.observed)};
  requireValid(tag.reference !== null || tag.observed === null, 'missing enrolled tag');
  requireValid(raw.deviceId === 'R-B' || raw.deviceId === 'R-X', 'demo registration');
  return {format, version: 1, simulated: true, scenario: raw.scenario, sampleSeed: raw.sampleSeed,
    sampleWindowMs: raw.sampleWindowMs, policy, channels: traces, tag,
    pulses: normalizePulses(raw.pulses), deviceId: raw.deviceId};
}

export function createHandshakeEvidence(result) {
  return canonicalizeHandshakeEvidence({
    format, version: 1, simulated: result.simulated, scenario: result.scenario, sampleSeed: result.sampleSeed,
    sampleWindowMs: result.sampleWindowMs, policy: result.settings,
    channels: result.channels.map(({id, a, b}) => ({id, a, b})),
    tag: {reference: result.tag.reference, observed: result.tag.observed},
    pulses: {issued: result.challenge.issued, returned: result.challenge.returned, fresh: result.challenge.fresh,
      sentMs: result.timing.sentMs, receivedMs: result.timing.receivedMs},
    deviceId: result.credential.deviceId,
  });
}

export function summarizeHandshakeEvidence(raw, alternativePolicy) {
  const evidence = canonicalizeHandshakeEvidence(raw);
  const policy = alternativePolicy === undefined ? evidence.policy : normalizedPolicy(alternativePolicy);
  const traces = evidence.channels.map(({a, b}, i) => scoreChannel(channels[i], a, b, policy));
  const {sentMs, receivedMs} = evidence.pulses;
  const timing = pulseMetrics(sentMs, receivedMs);
  const tagSimilarity = tagOverlap(evidence.tag.reference, evidence.tag.observed);
  const decisions = {
    tag: tagDecision(tagSimilarity), senses: checkSenses(traces, policy),
    timing: timingDecision(evidence.pulses, timing, policy), credential: registrationDecision(evidence.deviceId),
  };
  return {outcome: overallDecision(decisions), scenario: evidence.scenario, medianDelayMs: timing.medianDelayMs,
    jitterMs: timing.jitterMs, comparableChannels: traces.filter(c => c.correlation !== null).length,
    tagSimilarity, checks: Object.fromEntries(Object.entries(decisions).map(([key, check]) => [key, check.status]))};
}
