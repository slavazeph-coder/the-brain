import assert from 'node:assert/strict';
import test from 'node:test';
import {defaults, run, scenarios} from '../../brainsnn-r3f-app/public/world/robot-handshake/handshake.js';
import {descriptorFor} from '../../brainsnn-r3f-app/public/world/robot-handshake/tag.js';
import {
  MAX_HANDSHAKE_EVIDENCE_BYTES, canonicalizeHandshakeEvidence, createHandshakeEvidence, summarizeHandshakeEvidence,
} from '../../brainsnn-r3f-app/public/world/robot-handshake/evidence.js';

const params = {viscosity: 38, injection: 55, gap: 0.5, tension: 30, noise: 14, particles: 3600};
const seed = 20260214;
const tag = {seed, params, descriptor: descriptorFor(seed, params)};
const encounter = options => run({tag, enrolledTag: tag, ...options});
const receipt = options => createHandshakeEvidence(encounter(options));

test('versioned export reproduces every original gate across the eight encounter scenarios', () => {
  for (const {id: scenario} of scenarios) {
    const result = encounter({scenario});
    const saved = JSON.stringify(createHandshakeEvidence(result));
    assert.ok(Buffer.byteLength(saved) < MAX_HANDSHAKE_EVIDENCE_BYTES);
    const summary = summarizeHandshakeEvidence(JSON.parse(saved));
    assert.equal(summary.outcome, result.outcome, scenario);
    assert.equal(summary.medianDelayMs, result.timing.medianDelayMs);
    assert.equal(summary.jitterMs, result.timing.jitterMs);
    assert.equal(summary.tagSimilarity, result.tag.similarity);
    for (const [key, check] of Object.entries(result.checks)) assert.equal(summary.checks[key], check.status);
  }
});

test('a second policy uses the same recorded tag, pulses and readings; missing data cannot reappear', () => {
  const raw = receipt();
  const before = JSON.stringify(raw);
  assert.equal(summarizeHandshakeEvidence(raw).outcome, 'PASS');
  const tight = summarizeHandshakeEvidence(raw, {...raw.policy, maxDelayMs: 60});
  assert.equal(tight.outcome, 'FAIL');
  assert.equal(tight.checks.timing, 'FAIL');
  assert.equal(tight.checks.senses, 'PASS');
  assert.equal(summarizeHandshakeEvidence(raw, {...raw.policy, enabledChannels: ['taste'], minChannels: 1}).outcome, 'INCONCLUSIVE');
  assert.equal(JSON.stringify(raw), before);
  const missing = receipt({scenario: 'missing'});
  assert.equal(summarizeHandshakeEvidence(missing).comparableChannels, 1);
  assert.equal(summarizeHandshakeEvidence(missing, {...missing.policy, minChannels: 1}).outcome, 'PASS');
  const blank = receipt({settings: {enabledChannels: []}, enrolledTag: null});
  assert.equal(summarizeHandshakeEvidence(blank).checks.tag, 'INCONCLUSIVE');
  assert.equal(summarizeHandshakeEvidence(blank).checks.senses, 'INCONCLUSIVE');
});

test('import normalizes into a detached portable record and derives outcomes from raw observations', () => {
  const raw = receipt();
  const normalized = canonicalizeHandshakeEvidence(raw);
  raw.channels[0].b.fill(0.5);
  assert.notDeepEqual(raw.channels[0].b, normalized.channels[0].b);
  assert.equal(summarizeHandshakeEvidence(raw).comparableChannels, 3);
  assert.equal(summarizeHandshakeEvidence(normalized).comparableChannels, 4);
  raw.pulses.receivedMs = raw.pulses.sentMs.map(ms => ms + 250);
  const changed = summarizeHandshakeEvidence(raw);
  assert.equal(changed.medianDelayMs, 250);
  assert.equal(changed.checks.timing, 'FAIL');
  raw.tag.observed = raw.tag.reference.map(x => 1 - x);
  assert.equal(summarizeHandshakeEvidence(raw).checks.tag, 'FAIL');
});

test('malformed, oversized, mislabeled and foreign evidence is rejected', () => {
  const mutations = [
    r => {r.format = 'physical';}, r => {r.version = 0;}, r => {r.simulated = false;},
    r => {r.outcome = 'PASS';}, r => {r.channels[0].secret = 1;}, r => {r.channels[1].id = 'vision';},
    r => {r.tag.observed = Array(257).fill(1);}, r => {r.tag.reference = null;},
    r => {r.channels[0].a[12] = NaN;}, r => {r.channels[0].a[12] = 1.1;},
    r => {r.pulses.receivedMs[2] = 0;}, r => {r.pulses.sentMs[1]++;},
    r => {r.pulses.issued = 'abc';}, r => {r.pulses.fresh = 1;},
    r => {r.policy.minCorrelation = 2;}, r => {r.policy.enabledChannels = ['vision', 'vision'];},
    r => {r.channels[4].b = Array(64).fill(1);}, r => {r.policy.maxDelayMs = null;},
  ];
  for (const mutate of mutations) {
    const raw = receipt(); mutate(raw);
    assert.throws(() => summarizeHandshakeEvidence(raw), /Invalid handshake evidence/);
  }
  assert.throws(() => summarizeHandshakeEvidence(receipt(), {...defaults, minChannels: 0}), /policy limits/);
});
