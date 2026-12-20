import { describe, expect, it } from '../test/tinyVitest.js';
import { DEMO_PLACE } from './demoPlace.js';
import { STEP_LIMITS, describePlace, findAssets, findShutoffs, validatePlace } from './placeRecord.js';
import { testBuilding } from './testBuilding.js';

/** The test building with the B-stack riser changed. */
function withRiser(patch) {
  const place = testBuilding();
  Object.assign(place.shutoffs.find((shutoff) => shutoff.id === 'sh-riser-b'), patch);
  return place;
}
const problemsOf = (place) => validatePlace(place).join('\n');

describe('verified steps for a real building', () => {
  it('accepts steps signed off by a named person on a date', () => {
    expect(validatePlace(testBuilding())).toEqual([]);
  });

  it('refuses steps nobody signed off, or signed off without a date', () => {
    expect(problemsOf(withRiser({ stepsVerified: undefined }))).toMatch(/sh-riser-b: steps need stepsVerified with who checked them/);
    expect(problemsOf(withRiser({ stepsVerified: { by: '  ', at: '2026-12-15' } }))).toMatch(/steps need stepsVerified/);
    expect(problemsOf(withRiser({ stepsVerified: { by: 'Building manager', at: 'last week' } }))).toMatch(/steps need stepsVerified/);
  });

  it('refuses steps for a valve nobody saw', () => {
    const place = testBuilding();
    const own = place.shutoffs.find((shutoff) => shutoff.id === 'sh-4b-fixtures');
    own.steps = ['Turn the handles clockwise.'];
    own.stepsVerified = { by: 'Building manager', at: '2026-12-15' };
    expect(problemsOf(place)).toMatch(/sh-4b-fixtures: steps are only allowed for a shutoff whose location was observed/);
    const panel = place.shutoffs.find((shutoff) => shutoff.id === 'sh-4b-panel');
    panel.steps = ['Switch off the main breaker at the top.'];
    panel.stepsVerified = { by: 'Building manager', at: '2026-12-15' };
    expect(problemsOf(place)).toMatch(/sh-4b-panel: steps are only allowed/);
  });

  it('keeps steps short and few', () => {
    const many = Array.from({ length: STEP_LIMITS.steps + 1 }, (_, index) => `Step ${index + 1}.`);
    expect(problemsOf(withRiser({ steps: many }))).toMatch(/at most 8 steps/);
    expect(problemsOf(withRiser({ steps: ['x'.repeat(STEP_LIMITS.stepChars + 1)] }))).toMatch(/each step must be text of at most 300 characters/);
    expect(problemsOf(withRiser({ steps: ['Turn it.', ''] }))).toMatch(/each step must be text/);
    expect(problemsOf(withRiser({ steps: 'Turn the red handle.' }))).toMatch(/steps must be a list/);
    expect(problemsOf(withRiser({ steps: [] }))).toMatch(/stepsVerified needs steps/);
  });

  it('serves steps only when the caller asks for verified steps, and then only those', () => {
    const place = testBuilding();
    const plain = findShutoffs(place, { utility: 'water', unit: '4B' });
    expect(plain.shutoffs.every((shutoff) => shutoff.steps.length === 0 && shutoff.stepsVerified === null)).toBe(true);
    const answer = findShutoffs(place, { utility: 'water', unit: '4B' }, { verifiedSteps: true });
    const byId = Object.fromEntries(answer.shutoffs.map((shutoff) => [shutoff.id, shutoff]));
    expect(answer.recommended).toBe('sh-riser-b');
    expect(byId['sh-riser-b'].steps).toHaveLength(2);
    expect(byId['sh-riser-b'].stepsVerified).toEqual({ by: 'Building manager', at: '2026-12-15' });
    expect(byId['sh-4b-fixtures'].steps).toEqual([]);
    expect(byId['sh-4b-fixtures'].stepsVerified).toBe(null);
    // Answers are copies: changing one cannot change the record.
    byId['sh-riser-b'].steps.push('Something else.');
    expect(place.shutoffs.find((shutoff) => shutoff.id === 'sh-riser-b').steps).toHaveLength(2);
  });

  it('withholds steps that stopped passing the rules, even when asked for verified steps', () => {
    const place = withRiser({ stepsVerified: { by: 'Building manager', at: 'yesterday' } });
    const answer = findShutoffs(place, { utility: 'water', unit: '4B' }, { verifiedSteps: true });
    const riser = answer.shutoffs.find((shutoff) => shutoff.id === 'sh-riser-b');
    expect(riser.steps).toEqual([]);
    expect(riser.stepsVerified).toBe(null);
  });

  it('never carries steps in the public demo', () => {
    expect(DEMO_PLACE.shutoffs.some((shutoff) => 'steps' in shutoff || 'stepsVerified' in shutoff)).toBe(false);
  });
});

describe('a record must hold what every answer reads', () => {
  it('refuses a building with no one to call, no emergency text or no floor count', () => {
    expect(problemsOf(testBuilding({ contacts: [] }))).toMatch(/contacts must list at least one person to call/);
    expect(problemsOf(testBuilding({ contacts: [{ role: 'Manager' }] }))).toMatch(/each contact needs a role and a phone number/);
    expect(problemsOf(testBuilding({ emergency: '' }))).toMatch(/emergency must be text/);
    expect(problemsOf(testBuilding({ floors: 2.5 }))).toMatch(/floors must be a whole number/);
    expect(problemsOf(testBuilding({ address: undefined }))).toMatch(/address must be text/);
  });

  it('refuses units written in a way no question could match', () => {
    const place = testBuilding({ units: ['Apt 1A', '1b', '2A', '2A'] });
    const problems = problemsOf(place);
    expect(problems).toMatch(/units: "Apt 1A" must be written like "4B"/);
    expect(problems).toMatch(/units: "1b" must be written like "4B"/);
    expect(problems).toMatch(/units: each unit once/);
  });

  it('refuses fields of the wrong type that would fail an answer', () => {
    const place = testBuilding();
    place.history[0].cost = 180;
    place.walks[0].photos = 'many';
    place.shutoffs[0].label = '';
    place.assets[0].facts.make.by = 7;
    const problems = problemsOf(place);
    expect(problems).toMatch(/cost must be text/);
    expect(problems).toMatch(/photos must be a count/);
    expect(problems).toMatch(/sh-water-main: a shutoff needs a label/);
    expect(problems).toMatch(/as-boiler\.facts\.make: by must be text/);
  });

  it('reports a record that is not an object instead of throwing', () => {
    for (const value of [null, [], 'xio.place.v1', 7]) expect(validatePlace(value)).toEqual(['a place record must be a JSON object']);
    expect(problemsOf(testBuilding({ shutoffs: 'none', assets: null }))).toMatch(/shutoffs must be a list/);
  });

  it('answers with declared fields only, so an extra field cannot fail the answer in the assistant', () => {
    const place = testBuilding();
    place.contacts[0].email = 'manager@example.com';
    place.walks[0].weather = 'Rain';
    place.assets.find((asset) => asset.id === 'as-boiler').facts.make.photoFile = 'photos/018.jpg';
    expect(validatePlace(place)).toEqual([]);
    const overview = describePlace(place);
    expect(Object.keys(overview.contacts[0]).sort()).toEqual(['hours', 'phone', 'role']);
    expect('weather' in overview.lastWalk).toBe(false);
    const [boiler] = findAssets(place, { query: 'boiler' }).matches;
    expect('photoFile' in boiler.facts.make).toBe(false);
    expect(boiler.facts.make.value).toBe('Acme Heating');
  });
});
