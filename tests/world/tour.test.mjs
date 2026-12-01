// The guided tour (brainsnn-r3f-app/public/world/tour.mjs): every step opens a real Workspace tool, in the order of
// the product's loop, and its progress survives a reload but never breaks the page when storage is unavailable.
import test from 'node:test';
import assert from 'node:assert/strict';
import { TOUR_STEPS, tourState } from '../../brainsnn-r3f-app/public/world/tour.mjs';
import { findToolBySlug, workspaceChapters } from '../../brainsnn-r3f-app/public/world/playground-catalog.mjs';
import { chapters } from '../../brainsnn-r3f-app/public/world/showcase-features.mjs';
import { worldDocumentSource } from '../../brainsnn-r3f-app/src/world/worldRoute.js';

test('each tour step opens a real tool, following the loop from capture to the API', () => {
  const workspace = workspaceChapters(chapters);
  assert.deepEqual(TOUR_STEPS.map(s => s.id), ['capture', 'twin', 'plans', 'renovation', 'robotics', 'share']);
  for (const step of TOUR_STEPS) {
    const found = findToolBySlug(workspace, step.slug);
    assert.ok(found, `${step.id}: ${step.slug} is not a Workspace tool`);
    assert.ok(step.say.length > 40 && step.say.length < 260, `${step.id}: one or two plain sentences`);
  }
  assert.equal(new Set(TOUR_STEPS.map(s => s.slug)).size, TOUR_STEPS.length);
});

test('the tour state moves forward and back, records what was shown and finishes', () => {
  const state = tourState();
  assert.equal(state.step, 0); assert.equal(state.current().id, 'capture');
  state.back(); assert.equal(state.step, 0, 'cannot go before the first step');
  state.mark('capture'); state.mark('not-a-step');
  for (let i = 0; i < TOUR_STEPS.length; i++) state.next();
  assert.equal(state.finished, true); assert.equal(state.current(), null);
  state.next(); assert.equal(state.step, TOUR_STEPS.length, 'cannot go past the end');
  assert.deepEqual(state.done, ['capture']);
  state.restart(); assert.deepEqual(state.snapshot(), { step: 0, done: [] });
});

test('saved progress is cleaned on load', () => {
  assert.equal(tourState({ step: 99, done: ['twin', 'bogus'] }).step, TOUR_STEPS.length);
  assert.deepEqual(tourState({ step: -4, done: ['twin', 'bogus'] }).snapshot(), { step: 0, done: ['twin'] });
  assert.deepEqual(tourState({ step: 'x', done: 'nope' }).snapshot(), { step: 0, done: [] });
});

test('/world/?tour=1 reaches the Workspace document; other values do not', () => {
  assert.equal(worldDocumentSource('?tour=1'), '/world/index.html?tour=1');
  assert.equal(worldDocumentSource('?tour=yes'), '/world/index.html');
});
