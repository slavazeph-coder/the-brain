// The published JSON Schema for xio.place.v1 (public/schemas/xio.place.v1.json) must agree with the validator the
// connector runs (validatePlace): every record the connector accepts passes the schema, and every shape problem the
// validator refuses is refused by the schema too. Rules that compare fields (unique ids, listed units) are the
// validator's alone, and the schema says so.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { validatePlace } from '../../brainsnn-r3f-app/public/connect/place-record.mjs';
import { addAsset, addEvent, addShutoff, finalize, newPlace, parseUnits, photoEvidence, placeIdFor, relabel } from '../../brainsnn-r3f-app/public/connect/record/record-core.mjs';
import { DEMO_PLACE } from '../../brainsnn-r3f-app/src/place/demoPlace.js';
import { testBuilding } from '../../brainsnn-r3f-app/src/place/testBuilding.js';

const require = createRequire(new URL('../../brainsnn-r3f-app/package.json', import.meta.url));
const Ajv2020 = require('ajv/dist/2020').default;
const schema = JSON.parse(readFileSync(new URL('../../brainsnn-r3f-app/public/schemas/xio.place.v1.json', import.meta.url), 'utf8'));
// Strict mode: the schema has to compile cleanly for consumers who validate strictly.
const check = new Ajv2020({ allErrors: true, strict: true }).compile(schema);
const errors = () => (check.errors || []).map((error) => `${error.instancePath} ${error.message}`).join('; ');
const clone = (value) => JSON.parse(JSON.stringify(value));
/** An observed shutoff. @param {any} p */
const seen = (p) => p.shutoffs.find((s) => s.location.status === 'observed');

/** A record as the record page writes it after a short walk. */
function pageRecord() {
  const now = new Date(2026, 11, 20, 10, 30);
  const place = newPlace({ now });
  Object.assign(place, { name: 'Elm Street 12', address: '12 Elm Street', floors: 3 });
  place.id = placeIdFor(place.name);
  place.units = parseUnits('1A, 1B, 2A, 2B').units;
  place.contacts[0].phone = '555-0142';
  Object.assign(place.walks[0], { by: 'Building manager', covered: 'Basement and roof' });
  const main = addShutoff(place, 'water');
  main.label = 'Main water shutoff';
  main.location = relabel(main.location, 'observed', place.walks[0]);
  main.location.value = 'Basement, north wall, blue lever before the meter.';
  main.location.evidence = photoEvidence(place.walks[0].id, 1);
  main.steps = ['Turn the blue lever a quarter turn, until it sits across the pipe.'];
  main.stepsVerified = { by: 'Building manager', at: '2026-12-20' };
  addShutoff(place, 'gas').label = 'Gas meter valve';
  const boiler = addAsset(place, 'boiler');
  Object.assign(addEvent(place, { now }), { what: 'Annual boiler service', by: 'Acme Heating', assetId: boiler.id });
  return finalize(place);
}

test('schema: the demo building, a private test building and a record from the record page all pass both checks', () => {
  for (const [name, record] of [['demo', DEMO_PLACE], ['test building', testBuilding()], ['record page', pageRecord()]]) {
    assert.deepEqual(validatePlace(record), [], `${name}: validatePlace`);
    assert.ok(check(record), `${name}: ${errors()}`);
  }
});

test('schema: refuses every shape problem the validator refuses', () => {
  const broken = {
    'unknown fact with a value': (p) => { p.shutoffs[0].location = { value: 'under the sink', status: 'unknown', next: 'Ask the manager.' }; },
    'unknown fact without a next step': (p) => { p.shutoffs[0].location = { value: null, status: 'unknown' }; },
    'observed fact without evidence': (p) => { delete seen(p).location.evidence; },
    'estimated fact without a basis': (p) => { delete p.assets.find((a) => a.facts?.warranty?.status === 'estimated').facts.warranty.basis; },
    'blank value': (p) => { seen(p).location.value = '  '; },
    'unit written as Apt 4B': (p) => { p.units[0] = 'Apt 1A'; },
    'lowercase unit': (p) => { p.units[0] = '1a'; },
    'unit listed twice': (p) => { p.units.push(p.units[0]); },
    'no contacts': (p) => { p.contacts = []; },
    'contact without a phone': (p) => { delete p.contacts[0].phone; },
    'negative floors': (p) => { p.floors = -1; },
    'fractional floors': (p) => { p.floors = 2.5; },
    'demo as text': (p) => { p.demo = 'no'; },
    'wrong schema': (p) => { p.schema = 'xio.place.v2'; },
    'unknown utility': (p) => { p.shutoffs[0].utility = 'steam'; },
    'shutoff serving nothing': (p) => { p.shutoffs[0].serves = []; },
    'steps without verification': (p) => { delete p.shutoffs.find((s) => s.steps?.length).stepsVerified; },
    'steps on a location nobody saw': (p) => { Object.assign(p.shutoffs.find((s) => s.location.status !== 'observed'), { steps: ['Turn it.'], stepsVerified: { by: 'Manager', at: '2026-12-20' } }); },
    'verification without steps': (p) => { p.shutoffs.find((s) => !s.steps?.length).stepsVerified = { by: 'Manager', at: '2026-12-20' }; },
    'verification with a loose date': (p) => { p.shutoffs.find((s) => s.steps?.length).stepsVerified.at = 'Dec 15'; },
    'nine steps': (p) => { const s = p.shutoffs.find((item) => item.steps?.length); s.steps = Array(9).fill('Turn it.'); },
    'asset without a unit field': (p) => { delete p.assets[0].unit; },
    'facts as a list': (p) => { p.assets[0].facts = []; },
    'observed event without evidence': (p) => { delete p.history.find((e) => e.status === 'observed').evidence; },
    'event without a status': (p) => { delete p.history[0].status; },
    'event with a loose date': (p) => { p.history[0].at = 'last spring'; },
    'cost as a number': (p) => { p.history[0].cost = 180; },
    'walk without a photo count': (p) => { delete p.walks[0].photos; },
  };
  for (const [name, breakIt] of Object.entries(broken)) {
    const record = clone(testBuilding());
    breakIt(record);
    assert.notDeepEqual(validatePlace(record), [], `validatePlace accepted: ${name}`);
    assert.equal(check(record), false, `schema accepted: ${name}`);
  }
});

test('schema: cross-field rules belong to the validator, and the schema says so', () => {
  const unlisted = clone(testBuilding());
  unlisted.shutoffs[0].serves = ['9Z'];
  const duplicate = clone(testBuilding());
  duplicate.assets[1].id = duplicate.assets[0].id;
  for (const record of [unlisted, duplicate]) {
    assert.ok(check(record), errors());
    assert.notDeepEqual(validatePlace(record), []);
  }
  assert.match(schema.description, /validatePlace/);
  assert.equal(schema.$id, 'https://www.brainsnn.com/schemas/xio.place.v1.json');
});
