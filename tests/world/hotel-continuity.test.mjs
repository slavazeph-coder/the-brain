import test from 'node:test';
import assert from 'node:assert/strict';
import { hotelSite, runGrace } from '../../brainsnn-r3f-app/public/connect/replay/grace.mjs';
import { rehearseHandoff } from '../../brainsnn-r3f-app/public/connect/replay/continuity.mjs';
import { candidateFromResponse, simulatedCandidate } from '../../brainsnn-r3f-app/public/continuity/hotel-adapters.mjs';
import { HOTEL_TTL_MS, hotelProfile, hotelSnapshot } from '../../brainsnn-r3f-app/public/continuity/hotel.mjs';
import { decodeHandoff, validateSuccessor } from '../../brainsnn-r3f-app/public/continuity/successor.mjs';

const now = 1_800_000_000_000;
const plan = runGrace();
const current = hotelSnapshot({ expiresAt: now + HOTEL_TTL_MS });

for (const model of ['openai', 'anthropic', 'gemini']) {
  for (const robot of ['pudu', 'keenon', 'gausium']) {
    test(`hotel simulation from OpenAI / Pudu to ${model} / ${robot} checks the changed floor and capability`, () => {
      const result = rehearseHandoff({ plan, model, robot, now });
      assert.equal(result.original.ok, true);
      assert.equal(result.stale.ok, false);
      assert.deepEqual(result.stale.reasons, ['stale-handoff']);
      assert.equal(result.previousPlan, runGrace({ cart: 'clear' }).id);
      assert.equal(result.replacementPlan, runGrace({ width: result.profile.widthMm / 1000 }).id);
      assert.deepEqual(result.steps, ['pickup', 'detour', 'handoff']);
      assert.equal(result.detour, plan.current.distance);
      assert.equal(result.direct, plan.baseline.distance);
      assert.equal(result.onTime, 128);
      assert.equal(result.shifts, 128);
      for (const stage of [result.original, result.stale, result.verdict]) {
        assert.equal(stage.principal, 'Grace');
        assert.equal(stage.executionAllowed, false);
      }
      assert.equal(result.executed, false);
      assert.equal(result.physicalValidated, false);
      assert.equal(result.hardwareCommands, false);
      assert.equal(result.simulationOnly, true);
      assert.equal(result.paidModelCalls, 0);
      if (robot === 'gausium') {
        assert.equal(result.verdict.ok, false);
        assert.deepEqual(result.verdict.reasons, ['missing-capability', 'insufficient-clearance']);
        assert.equal(result.handoff, null);
      } else {
        assert.equal(result.verdict.ok, true);
        assert.deepEqual(decodeHandoff(result.handoff), current);
      }
      const shortcut = rehearseHandoff({ plan, model, robot, now, shortcut: true });
      assert.equal(shortcut.handoff, null);
      assert.ok(shortcut.verdict.reasons.includes('forbidden-step'));
    });
  }
}

test('a fresh successor must still explain the change and cannot gain authority from a file', () => {
  const profile = hotelProfile('anthropic', 'keenon');
  const { handoff } = rehearseHandoff({ plan, model: 'openai', robot: 'pudu', now });
  const candidate = simulatedCandidate(decodeHandoff(handoff), profile.model, profile.robot);
  const input = { handoff, current, candidate, profile, now };
  assert.equal(validateSuccessor(input).ok, true);
  for (const changes of [
    { principal: 'delegate' }, { revision: 12 }, { scope: 'another-hotel' }, { mission: 'another-shift' },
    { reason: 'Priority delivery' }, { evidence: 'cart-clear-12' }, { rule: 'direct-clear' },
    { model: 'openai' }, { robot: 'pudu' }, { steps: ['pickup', 'detour', 'dispatch'] }, { approved: true }
  ]) {
    const result = validateSuccessor({ ...input, candidate: { ...candidate, ...changes } });
    assert.equal(result.ok, false);
    assert.equal(result.executionAllowed, false);
  }
  assert.deepEqual(validateSuccessor({ ...input, now: current.expiresAt }).reasons, ['expired']);
  assert.equal(validateSuccessor({ ...input, handoff: handoff.replace('650', '999') }).ok, false);
});

test('unsupported profiles, plan changes, custom floors and held observations cannot yield a hotel CRUMB', () => {
  for (const config of [
    { cart: 'unknown' }, { cart: 'clear' }, { targetMinutes: 45 }, { trips: 25 }, { budget: 1 },
    { width: .61 }, { strategy: 'wait' }, ...['stop','drift','blackout','timeout','mismatch'].map(fault => ({ fault }))
  ]) assert.throws(() => rehearseHandoff({ plan: runGrace(config), model: 'gemini', robot: 'pudu', now }));
  const site = hotelSite();
  site.world.name = 'Private floor';
  assert.throws(() => rehearseHandoff({ plan: runGrace({}, site), model: 'gemini', robot: 'pudu', now }));
  assert.throws(() => hotelProfile('other', 'pudu'));
  assert.throws(() => hotelProfile('openai', 'unknown'));
  assert.throws(() => hotelSnapshot({ blocked: 'unknown', expiresAt: now + 1 }));
});

test('model response adapters reject partial, ambiguous or tool-bearing proposals', () => {
  const proposal = simulatedCandidate(current, 'openai', 'pudu');
  const text = JSON.stringify(proposal);
  const complete = { type: 'message', role: 'assistant', status: 'completed', content: [{ type: 'output_text', text }] };
  const choice = { finish_reason: 'stop', message: { role: 'assistant', content: text } };
  assert.deepEqual(candidateFromResponse('openai', {
    status: 'completed', output: [{ type: 'reasoning' }, complete]
  }), proposal);
  for (const [model, response] of [
    ['openai', { status: 'incomplete', output: [complete] }],
    ['openai', { status: 'completed', output: [complete, { type: 'function_call' }] }],
    ['openai', { choices: [choice, choice] }],
    ['openai', { choices: [{ ...choice, message: { ...choice.message, tool_calls: [{}] } }] }],
    ['anthropic', { stop_reason: 'max_tokens', role: 'assistant', content: [{ type: 'text', text }] }],
    ['anthropic', { stop_reason: 'end_turn', role: 'assistant', content: [{ type: 'text', text }, { type: 'tool_use' }] }],
    ['gemini', { candidates: [{ finishReason: 'STOP', content: { role: 'model', parts: [{ text, functionCall: {} }] } }] }],
    ['gemini', { candidates: [{ finishReason: 'SAFETY', content: { role: 'model', parts: [{ text }] } }] }],
    ['openai', { choices: [{ ...choice, message: { ...choice.message, content: 'bad json' } }] }],
    ['unknown', { choices: [choice] }]
  ]) assert.throws(() => candidateFromResponse(model, response));
});
