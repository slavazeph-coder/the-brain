import assert from 'node:assert/strict';
import test from 'node:test';
import { descriptorFor } from '../../brainsnn-r3f-app/public/world/robot-handshake/tag.js';
import { correlation, run } from '../../brainsnn-r3f-app/public/world/robot-handshake/handshake.js';

const params = { viscosity: 38, injection: 55, gap: 0.5, tension: 30, noise: 14, particles: 3600 };
const seed = 20260214;
const enrolledTag = { seed, params, descriptor: descriptorFor(seed, params) };
const encounter = options => run({ tag: enrolledTag, enrolledTag, ...options });

test('the selected geometry must match the separately enrolled specimen', () => {
  const genuine = encounter();
  const substitute = encounter({ scenario: 'wrong-tag' });
  assert.equal(genuine.outcome, 'PASS');
  assert.ok(genuine.tag.similarity >= genuine.tag.threshold);
  assert.notEqual(substitute.tag.presentedSeed, substitute.tag.enrolledSeed);
  assert.ok(substitute.tag.similarity < substitute.tag.threshold);
  assert.equal(substitute.checks.tag.status, 'FAIL');
  assert.equal(substitute.outcome, 'FAIL');
  assert.equal(encounter({ enrolledTag: null }).outcome, 'INCONCLUSIVE');
});

test('a late steady reply and a variable reply violate different timing limits', () => {
  const normal = encounter();
  const late = encounter({ scenario: 'delayed' });
  const irregular = encounter({ scenario: 'jitter' });
  assert.equal(late.timing.jitterMs, normal.timing.jitterMs);
  assert.ok(late.timing.medianDelayMs > late.settings.maxDelayMs);
  assert.equal(late.outcome, 'FAIL');
  assert.ok(irregular.timing.medianDelayMs <= irregular.settings.maxDelayMs);
  assert.ok(irregular.timing.jitterMs > irregular.settings.maxJitterMs);
  assert.equal(irregular.outcome, 'FAIL');
  const stale = encounter({ scenario: 'stale' });
  assert.notEqual(stale.challenge.issued, stale.challenge.returned);
  assert.equal(stale.checks.timing.status, 'FAIL');
  assert.equal(encounter({ scenario: 'unregistered' }).checks.credential.status, 'FAIL');
});

test('missing and flat readings are unusable, while disagreeing informative readings can fail', () => {
  assert.equal(correlation([1, 1, 1], [0, 0.5, 1]), null);
  assert.equal(correlation([0, 0.5, 1], []), null);
  const missing = encounter({ scenario: 'missing' });
  assert.equal(missing.outcome, 'INCONCLUSIVE');
  assert.equal(missing.channels.find(c => c.id === 'touch').status, 'FLAT');
  assert.equal(missing.channels.find(c => c.id === 'hearing').status, 'MISSING');
  assert.equal(encounter({ scenario: 'divergent' }).checks.senses.status, 'FAIL');
  assert.equal(encounter({ settings: { enabledChannels: ['taste'], minChannels: 1 } }).outcome, 'PASS');
  assert.equal(encounter({ settings: { enabledChannels: [], minChannels: 1 } }).outcome, 'INCONCLUSIVE');
});
