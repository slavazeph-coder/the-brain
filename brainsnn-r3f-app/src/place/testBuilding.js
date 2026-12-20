import { DEMO_PLACE } from './demoPlace.js';

/**
 * A real-building record for tests of the private connector: Maple Court's
 * layout under another name, marked real, with steps its manager verified on
 * the B-stack riser and the main water shutoff. Each call returns a fresh,
 * mutable copy. Not used by the app.
 * @param {Record<string, unknown>} [overrides]
 */
export function testBuilding(overrides = {}) {
  const place = structuredClone(DEMO_PLACE);
  delete place.disclaimer;
  Object.assign(place, { id: 'elm-street-12', demo: false, name: 'Elm Street 12', address: '12 Elm Street, test fixture' });
  const verified = { by: 'Building manager', at: '2026-12-15' };
  const riser = place.shutoffs.find((shutoff) => shutoff.id === 'sh-riser-b');
  riser.steps = [
    'Turn the red handle a quarter turn clockwise, until it sits across the pipe.',
    'Open the kitchen tap in the affected unit and check that the water stops.',
  ];
  riser.stepsVerified = { ...verified };
  const main = place.shutoffs.find((shutoff) => shutoff.id === 'sh-water-main');
  main.steps = ['Turn the blue lever a quarter turn, until it sits across the pipe.'];
  main.stepsVerified = { ...verified };
  return Object.assign(place, overrides);
}
