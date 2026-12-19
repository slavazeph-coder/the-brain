import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { readiness, estimate } from '../../brainsnn-r3f-app/scripts/grace-activation.mjs';

const plan = { inputTokens: 1000, outputTokens: 1000, modelIds: ['gemini-4-neon'], attempts: 1 };

test('configuration never establishes live access or leaks the credential', () => {
  const r = readiness({ GEMINI_API_KEY: 'synthetic-secret-not-real' });
  assert.equal(r.liveQualified, false);
  assert.equal(r.models.find(m => m.provider === 'gemini').configured, true);
  assert.ok(r.models.every(m => m.availability === 'unverified'));
  assert.ok(!JSON.stringify(r).includes('synthetic-secret-not-real'));
});

test('the operator can inspect the configured process offline, including a bad pin', () => {
  const file = fileURLToPath(new URL('../../brainsnn-r3f-app/scripts/grace-activation.mjs', import.meta.url));
  const run = env => spawnSync(process.execPath, [file, 'readiness'], { env, encoding: 'utf8', timeout: 5000 });
  const ok = run({ GEMINI_API_KEY: 'private-fixture', GRACE_GEMINI_MODEL: 'invalid pin' });
  assert.equal(ok.status, 0, ok.stderr);
  assert.doesNotMatch(ok.stdout + ok.stderr, /private-fixture/);
  const row = JSON.parse(ok.stdout).models.find(m => m.provider === 'gemini');
  assert.equal(row.configurationError, 'INVALID_MODEL');
  assert.equal(row.priceConfigured, false);
  const invalid = run({ ANTHROPIC_WORKSPACE_ID: 'bad private-fixture' });
  assert.equal(invalid.status, 1);
  assert.equal(invalid.stdout, '');
  assert.doesNotMatch(invalid.stderr, /private-fixture/);
});

test('planning follows Grace’s ordered rotation for every permitted attempt', () => {
  const models = ['gemini-4-neon', 'gpt-6.3-astra'];
  const cheapFirst = estimate({ ...plan, modelIds: models, attempts: 3, runs: 2 });
  assert.deepEqual(cheapFirst.rows.map(x => x.costMicrousd), [18000, 60000, 18000]);
  assert.equal(cheapFirst.totalMicrousd, 192000);
  const expensiveFirst = estimate({ ...plan, modelIds: [...models].reverse(), attempts: 3 });
  assert.deepEqual(expensiveFirst.rows.map(x => x.model), ['gpt-6.3-astra', 'gemini-4-neon', 'gpt-6.3-astra']);
  assert.equal(expensiveFirst.totalMicrousd, 138000);
  assert.equal(estimate({ ...plan, modelIds: ['claude-fable-5-2'], attempts: 3 }).totalMicrousd, 168000);
});

test('fractional reviewed prices round once per attempt with no floating-point surcharge', () => {
  const schedule = { reviewed: true, reviewed_at: '2026-12-15', priceVersion: 'fixture',
    priceMicrousdPerInputToken: .01, priceMicrousdPerOutputToken: .14,
    priceMicrousdPerCachedInputToken: .01, priceMicrousdPerCacheWriteInputToken: .01,
    priceMicrousdPerLongCacheWriteInputToken: .01 };
  const env = { GRACE_MODEL_PRICES_JSON: JSON.stringify({ 'gemini:gemini-4-neon': schedule }) };
  assert.equal(estimate({ ...plan, inputTokens: 100, outputTokens: 100 }, env).perRunMicrousd, 15);
  assert.equal(estimate({ ...plan, inputTokens: 101, outputTokens: 100 }, env).perRunMicrousd, 16);
});

test('invalid quantities and unreviewed or ambiguous models fail closed, including unused IDs', () => {
  for (const patch of [{ attempts: 4 }, { inputTokens: -1 }, { runs: Infinity }, { modelIds: ['unknown'] },
    { modelIds: [] }, { modelIds: ['gemini-4-neon', 'typo'] }, { modelIds: ['gemini-4-neon', 'gemini-4-neon'] }]) {
    assert.throws(() => estimate({ ...plan, ...patch }));
  }
  const ambiguous = { GRACE_OPENAI_MODEL: 'gemini-4-neon' };
  assert.throws(() => estimate(plan, ambiguous), /AMBIGUOUS_MODEL/);
  assert.equal(readiness(ambiguous).models.find(m => m.provider === 'gemini').configurationError, 'AMBIGUOUS_MODEL');
  assert.throws(() => estimate(plan, { GRACE_MODEL_PRICES_JSON: 'invalid' }), /UNREVIEWED_MODEL/);
});
