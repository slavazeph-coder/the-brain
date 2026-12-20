import { describe, expect, it } from '../test/tinyVitest.js';
import { DEMO_PLACE } from './demoPlace.js';
import {
  FACT_STATUSES,
  PlaceQueryError,
  coverage,
  describePlace,
  findAssets,
  findShutoffs,
  getHistory,
  listFacts,
  normalizeUnit,
  searchPlace,
  validatePlace,
} from './placeRecord.js';

/** A copy of the demo with one fact replaced, for breaking a rule on purpose. */
function withRiserLocation(location) {
  const place = structuredClone(DEMO_PLACE);
  place.shutoffs.find((shutoff) => shutoff.id === 'sh-riser-b').location = location;
  return place;
}

function refusal(fn) {
  try {
    fn();
  } catch (error) {
    return error;
  }
  throw new Error('expected a refusal');
}

describe('the place record keeps its labels honest', () => {
  it('accepts the demo building as written', () => {
    expect(validatePlace(DEMO_PLACE)).toEqual([]);
  });

  it('refuses an unknown fact that carries a value', () => {
    // The one rule the whole record exists for: "unknown" with a location
    // attached is a guess wearing a label.
    const problems = validatePlace(withRiserLocation({ value: 'Under the sink', status: 'unknown', next: 'Tag it' }));
    expect(problems.join('\n')).toMatch(/sh-riser-b\.location: an unknown fact must not carry a value/);
  });

  it('refuses an observed fact with no evidence and an estimate with no basis', () => {
    const observed = validatePlace(withRiserLocation({ value: 'Behind the boiler', status: 'observed', by: 'Manager', at: '2026-12-12' }));
    expect(observed.join('\n')).toMatch(/needs evidence/);
    const estimated = validatePlace(withRiserLocation({ value: 'Behind the boiler', status: 'estimated', by: 'Manager', at: '2026-12-12' }));
    expect(estimated.join('\n')).toMatch(/needs a basis/);
  });

  it('refuses a label outside the three', () => {
    const problems = validatePlace(withRiserLocation({ value: 'Behind the boiler', status: 'probably', by: 'Manager', at: '2026-12-12' }));
    expect(problems.join('\n')).toMatch(/status must be one of observed, estimated, unknown/);
  });

  it('counts every fact exactly once', () => {
    const counts = coverage(DEMO_PLACE);
    expect(counts.observed + counts.estimated + counts.unknown).toBe(listFacts(DEMO_PLACE).length);
    // The demo is meant to be uneven, so each label has to appear.
    for (const status of FACT_STATUSES) expect(counts[status]).toBeGreaterThan(0);
  });
});

describe('units are matched the way people write them', () => {
  it('reads "apt 4b", "Unit 4B" and "#4b" as 4B', () => {
    expect(['apt 4b', 'Unit 4B', '#4b', ' 4B '].map(normalizeUnit)).toEqual(['4B', '4B', '4B', '4B']);
  });

  it('refuses a unit that is not in the record instead of answering for the building', () => {
    const error = refusal(() => findShutoffs(DEMO_PLACE, { utility: 'water', unit: '9Z' }));
    expect(error instanceof PlaceQueryError).toBe(true);
    expect(error.code).toBe('unknown-unit');
    expect(error.message).toMatch(/Units on record: 1A, 1B/);
  });
});

describe('find a shutoff', () => {
  it('lists 4B nearest first and recommends the nearest valve that is on record', () => {
    const answer = findShutoffs(DEMO_PLACE, { utility: 'water', unit: '4b' });
    expect(answer.unit).toBe('4B');
    expect(answer.shutoffs.map((shutoff) => shutoff.scope)).toEqual(['unit', 'stack', 'building']);
    // 4B's own valves were never photographed, so they are listed as unknown
    // with no location, and the observed B-stack riser is the matched record.
    expect(answer.shutoffs[0].location).toEqual({
      value: null,
      status: 'unknown',
      next: '4B was not entered on the last walk. Ask the building manager to verify and photograph its fixture valves.',
    });
    expect(answer.recommended).toBe('sh-riser-b');
  });

  it('puts the building main first when no unit is given', () => {
    const answer = findShutoffs(DEMO_PLACE, { utility: 'water' });
    expect(answer.shutoffs[0].id).toBe('sh-water-main');
    expect(answer.recommended).toBe('sh-water-main');
  });

  it('leads a gas answer with getting out, not with the valve', () => {
    const answer = findShutoffs(DEMO_PLACE, { utility: 'gas', unit: '2A' });
    expect(answer.safety).toMatch(/leave the building now/);
    expect(answer.safety).toMatch(/from outside/);
  });

  it('only ranks observed water locations and gives no operating steps for demo equipment', () => {
    const place = withRiserLocation({ status: 'estimated', value: 'Possible riser', basis: 'Plan', by: 'Manager', at: '2026-12-12' });
    expect(findShutoffs(place, { utility: 'water', unit: '4B' }).recommended).toBe('sh-water-main');
    place.shutoffs = place.shutoffs.filter((item) => item.id !== 'sh-water-main');
    expect(findShutoffs(place, { utility: 'water', unit: '4B' }).recommended).toBe(null);
    for (const utility of ['gas', 'electric', 'water']) {
      const result = findShutoffs(DEMO_PLACE, { utility, unit: '4B' });
      if (utility !== 'water') expect(result.recommended).toBe(null);
      expect(result.shutoffs.every((item) => item.steps.length === 0)).toBe(true);
    }
  });

  it('never leaks a shutoff that serves a different unit', () => {
    const answer = findShutoffs(DEMO_PLACE, { utility: 'electric', unit: '4B' });
    expect(answer.shutoffs.map((shutoff) => shutoff.id)).toEqual(['sh-4b-panel', 'sh-electric-main']);
  });

  it('does not let a caller edit the record through an answer', () => {
    const answer = findShutoffs(DEMO_PLACE, { utility: 'water', unit: '4B' });
    answer.shutoffs[1].location.value = 'changed';
    expect(findShutoffs(DEMO_PLACE, { utility: 'water', unit: '4B' }).shutoffs[1].location.value).toMatch(/right vertical pipe marked B/);
  });
});

describe('find equipment', () => {
  it('finds the water heater with its labels intact', () => {
    const answer = findAssets(DEMO_PLACE, { query: 'where is the hot water heater?' });
    expect(answer.matches[0].id).toBe('as-water-heater');
    expect(answer.matches[0].facts.installed.status).toBe('observed');
    expect(answer.matches[0].facts.warranty.status).toBe('estimated');
    expect(answer.matches[0].lastService).toEqual({ at: '2025-06-02', what: 'Water heater flushed.', status: 'estimated' });
  });

  it('ranks the unit\'s own panel first and leaves other units\' equipment out', () => {
    const answer = findAssets(DEMO_PLACE, { query: 'breaker panel', unit: '4B' });
    expect(answer.matches.map((asset) => asset.id)).toEqual(['as-4b-panel', 'as-main-panel']);
  });

  it('says plainly when nothing matches instead of offering the nearest thing', () => {
    // Each of these shares a word with something that is on record.
    for (const query of ['hot tub', 'water softener', 'gas meter']) {
      const answer = findAssets(DEMO_PLACE, { query });
      expect(answer.matches).toEqual([]);
      expect(answer.note).toMatch(/has not been tagged/);
    }
    expect(findAssets(DEMO_PLACE, { query: 'gas meter' }).note).toMatch(/try find_shutoff/);
  });

  it('reads what people ask about a thing as a question about that thing', () => {
    expect(findAssets(DEMO_PLACE, { query: 'boiler room' }).matches[0].id).toBe('as-boiler');
    expect(findAssets(DEMO_PLACE, { query: 'water heater warranty' }).matches[0].id).toBe('as-water-heater');
    expect(findAssets(DEMO_PLACE, { query: 'furnace' }).matches[0].id).toBe('as-boiler');
  });

  it('takes a unit written into the query', () => {
    const answer = findAssets(DEMO_PLACE, { query: '4B breaker panel' });
    expect(answer.unit).toBe('4B');
    expect(answer.matches[0].id).toBe('as-4b-panel');
  });
});

describe('history and search', () => {
  it('lists boiler service newest first and keeps the unverified visit labeled', () => {
    const answer = getHistory(DEMO_PLACE, { assetId: 'as-boiler' });
    expect(answer.events.map((event) => [event.at, event.status])).toEqual([
      ['2026-11-03', 'observed'],
      ['2025-11-10', 'estimated'],
    ]);
    expect(answer.events[1].basis).toMatch(/No invoice on file/);
  });

  it('finds work in a unit through the equipment that lives there', () => {
    const answer = getHistory(DEMO_PLACE, { unit: '4B' });
    expect(answer.events.map((event) => event.id)).toEqual(['ev-2026-08-19-4b-faucet']);
  });

  it('caps how much history one call returns', () => {
    expect(getHistory(DEMO_PLACE, { limit: 2 }).events).toHaveLength(2);
    expect(getHistory(DEMO_PLACE, { limit: 5000 }).events.length).toBeLessThanOrEqual(50);
  });

  it('refuses an asset id that is not in the record', () => {
    expect(refusal(() => getHistory(DEMO_PLACE, { assetId: 'as-hot-tub' })).code).toBe('unknown-asset');
  });

  it('ranks the thing named over things that only mention it', () => {
    expect(searchPlace(DEMO_PLACE, 'sump pump').results[0].id).toBe('as-sump-pump');
  });

  it('finds the riser valves by what is painted on them', () => {
    const answer = searchPlace(DEMO_PLACE, 'red handle');
    expect(answer.results.slice(0, 2).map((result) => result.id).sort()).toEqual(['sh-riser-a', 'sh-riser-b']);
  });

  it('refuses an empty search rather than returning everything', () => {
    expect(refusal(() => searchPlace(DEMO_PLACE, '  the  ')).code).toBe('empty-query');
  });

  it('says in the overview that it is a demo and what the walk missed', () => {
    const overview = describePlace(DEMO_PLACE);
    expect(overview.place.demo).toBe(true);
    expect(overview.place.disclaimer).toMatch(/made-up demo building/);
    expect(overview.lastWalk.notCovered).toMatch(/4B/);
    expect(overview.contacts.every((contact) => /^555-01\d\d$/.test(contact.phone))).toBe(true);
  });
});
