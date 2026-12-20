import test from 'node:test';
import assert from 'node:assert/strict';
import {
  ASSET_FACTS, DEFAULT_EMERGENCY, PLATE_NEXT, UNKNOWN_NEXT,
  addAsset, addEvent, addShutoff, bundleEntries, check, finalize, locateProblem, newPlace, parseServes, parseUnits,
  photoEvidence, photoFileName, placeIdFor, relabel, slugify, uniqueId,
} from '../../brainsnn-r3f-app/public/connect/record/record-core.mjs';
import { validatePlace, findShutoffs } from '../../brainsnn-r3f-app/public/connect/place-record.mjs';
import { zipParts, unzip } from '../../brainsnn-r3f-app/public/walk/walk-zip.mjs';
import { checkConnectorRecord } from '../../brainsnn-r3f-app/src/server/placeConnectorStore.js';

const NOW = new Date(2026, 11, 20, 10, 30);

/** What a manager ends up with after a short walk on the page. */
function walkedBuilding() {
  const place = newPlace({ now: NOW });
  Object.assign(place, { name: 'Elm Street 12', address: '12 Elm Street', floors: 3 });
  place.id = placeIdFor(place.name);
  place.units = parseUnits('Apt 1a, 1B\n2A, 2b\n#3A, unit 3B').units;
  place.contacts[0].phone = '555-0142';
  Object.assign(place.walks[0], { by: 'Building manager', covered: 'Basement, roof and unit 3B' });
  const main = addShutoff(place, 'water');
  main.label = 'Main water shutoff';
  main.location = relabel(main.location, 'observed', place.walks[0]);
  main.location.value = 'Basement, north wall, blue lever before the meter.';
  main.location.evidence = photoEvidence(place.walks[0].id, 1);
  main.steps = ['Turn the blue lever a quarter turn, until it sits across the pipe.'];
  main.stepsVerified = { by: 'Building manager', at: '2026-12-20' };
  const gas = addShutoff(place, 'gas');
  gas.label = 'Gas meter valve';
  const boiler = addAsset(place, 'boiler');
  boiler.location = relabel(boiler.location, 'observed', place.walks[0]);
  boiler.location.value = 'Basement, centre of the room.';
  boiler.location.evidence = photoEvidence(place.walks[0].id, 2);
  const visit = addEvent(place, { now: NOW });
  Object.assign(visit, { what: 'Annual boiler service', by: 'Acme Heating', assetId: boiler.id });
  return place;
}

test('record page: units are stored the way questions are matched', () => {
  const { units, changed } = parseUnits('Apt 4b, 4C\nUnit 5;  #6 , 4B, ');
  assert.deepEqual(units, ['4B', '4C', '5', '6']);
  assert.deepEqual(changed.map((item) => item.to), ['4B', '5', '6']);
  assert.deepEqual(parseServes('all', units), { serves: units, unknown: [] });
  assert.deepEqual(parseServes('4b, 9Z', units), { serves: ['4B'], unknown: ['9Z'] });
});

test('record page: ids are readable, stable and never collide', () => {
  assert.equal(slugify('Élm Street #12'), 'elm-street-12');
  assert.equal(placeIdFor('Elm Street 12'), 'elm-street-12');
  assert.match(placeIdFor('A'), /^[a-z0-9][a-z0-9-]{2,63}$/);
  assert.equal(uniqueId('sh', 'Water 1', new Set(['sh-water-1', 'sh-water-1-2'])), 'sh-water-1-3');
  assert.equal(photoEvidence('walk-2026-12-20', 7), 'photo:walk-2026-12-20/007');
  assert.equal(photoFileName('photo:walk-2026-12-20/007'), 'photos/walk-2026-12-20/007.jpg');
  assert.equal(photoFileName('tag on the valve'), null);
});

test('record page: new tags start unknown with a next step, and relabeling keeps what still applies', () => {
  const place = newPlace({ now: NOW });
  place.units = ['1A', '1B'];
  const shutoff = addShutoff(place, 'electric');
  assert.deepEqual(shutoff.serves, ['1A', '1B']);
  assert.deepEqual(shutoff.location, { value: null, status: 'unknown', next: UNKNOWN_NEXT });
  const seen = relabel(shutoff.location, 'observed', { by: 'Manager', at: '2026-12-20' });
  assert.deepEqual(seen, { value: '', status: 'observed', by: 'Manager', at: '2026-12-20', evidence: '' });
  const typed = relabel({ value: 'Hall closet', status: 'estimated', by: 'Manager', at: '2026-12-20', basis: 'Same plan as 1A' }, 'observed', { by: 'x', at: 'y' });
  assert.deepEqual(typed, { value: 'Hall closet', status: 'observed', by: 'Manager', at: '2026-12-20', evidence: '' });
  assert.deepEqual(relabel(typed, 'unknown', { by: '', at: '' }), { value: null, status: 'unknown', next: UNKNOWN_NEXT });
  const boiler = addAsset(place, 'boiler');
  assert.deepEqual(Object.keys(boiler.facts), ASSET_FACTS);
  assert.equal(boiler.facts.serial.next, PLATE_NEXT);
  assert.deepEqual(addAsset(place, 'roof access').facts, {});
  assert.throws(() => addShutoff(place, 'steam'));
});

test('record page: a fresh record needs only what every answer reads', () => {
  const place = newPlace({ now: NOW });
  assert.equal(place.emergency, DEFAULT_EMERGENCY);
  assert.equal(place.walks[0].id, 'walk-2026-12-20');
  const problems = check(finalize(place)).problems.join('\n');
  assert.match(problems, /a place needs an id and a name/);
  assert.match(problems, /a place needs its units listed/);
  assert.match(problems, /each contact needs a role and a phone number/);
  Object.assign(place, { name: 'Oak Avenue 3', address: '3 Oak Avenue', units: ['1', '2'] });
  place.contacts[0].phone = '555-0100';
  Object.assign(place.walks[0], { by: 'Manager', covered: 'Everything' });
  assert.deepEqual(check(finalize(place)).problems, []);
  assert.equal(finalize(place).id, 'oak-avenue-3');
});

test('record page: a walked building validates on the page and on the server, and its verified steps are served', () => {
  const record = finalize(walkedBuilding(), { photoCount: 2 });
  assert.deepEqual(validatePlace(record), []);
  assert.equal(record.walks[0].photos, 2);
  assert.equal('notCovered' in record.walks[0], false);
  assert.equal('hours' in record.contacts[0], false);
  const { sha256 } = checkConnectorRecord(record);
  assert.match(sha256, /^[a-f0-9]{64}$/);
  const answer = findShutoffs(record, { utility: 'water', unit: '3B' }, { verifiedSteps: true });
  assert.equal(answer.recommended, 'sh-water-1');
  assert.deepEqual(answer.shutoffs[0].stepsVerified, { by: 'Building manager', at: '2026-12-20' });
  // The gas valve nobody found stays unknown, with its next step.
  assert.equal(findShutoffs(record, { utility: 'gas' }).shutoffs[0].location.status, 'unknown');
});

test('record page: steps without a sign-off, or on a valve nobody saw, are caught before saving', () => {
  const place = walkedBuilding();
  place.shutoffs[0].stepsVerified = { by: '', at: '2026-12-20' };
  place.shutoffs[1].steps = ['Turn the valve.'];
  place.shutoffs[1].stepsVerified = { by: 'Manager', at: '2026-12-20' };
  const { problems } = check(finalize(place));
  assert.ok(problems.some((problem) => /sh-water-1: steps need stepsVerified/.test(problem)));
  assert.ok(problems.some((problem) => /sh-gas-1: steps are only allowed/.test(problem)));
  assert.deepEqual(locateProblem(problems.find((problem) => problem.includes('sh-gas-1'))), { tab: 'shutoffs', id: 'sh-gas-1' });
  assert.deepEqual(locateProblem('assets.as-boiler.facts.make: a observed fact needs a value'), { tab: 'equipment', id: 'as-boiler' });
  assert.deepEqual(locateProblem('walks.walk-2026-12-20: a walk needs ...'), { tab: 'building', id: 'walk-2026-12-20' });
  assert.deepEqual(locateProblem('contacts must list at least one person to call'), { tab: 'building', id: null });
});

test('record page: the download bundle holds the record, a README and only the photos it cites', async () => {
  const record = finalize(walkedBuilding(), { photoCount: 2 });
  const jpeg = (n) => new Uint8Array([0xff, 0xd8, n, 0xff, 0xd9]);
  const photos = new Map([
    ['photo:walk-2026-12-20/001', jpeg(1)],
    ['photo:walk-2026-12-20/002', jpeg(2)],
    ['photo:walk-2026-12-20/003', jpeg(3)],
  ]);
  const entries = bundleEntries(record, photos);
  assert.deepEqual(entries.map((entry) => entry.name), ['record.json', 'README.txt', 'photos/walk-2026-12-20/001.jpg', 'photos/walk-2026-12-20/002.jpg']);
  assert.match(entries[1].data, /2 photos/);
  const files = await unzip(new Uint8Array(await new Blob(zipParts(entries)).arrayBuffer()));
  assert.deepEqual(files.map((file) => file.name), entries.map((entry) => entry.name));
  assert.deepEqual(JSON.parse(new TextDecoder().decode(files[0].data)), record);
  assert.deepEqual([...files[3].data], [0xff, 0xd8, 2, 0xff, 0xd9]);
});

test('record page: an oversized record or a bad id is caught on the page, as the server would', () => {
  const place = walkedBuilding();
  place.id = 'Elm Street';
  assert.ok(check(finalize(place)).problems.some((problem) => /record id must be 3 to 64 lowercase/.test(problem)));
  const big = walkedBuilding();
  big.assets[0].aliases = Array.from({ length: 3000 }, (_, index) => `alias-${index}-${'x'.repeat(80)}`);
  assert.ok(check(finalize(big)).problems.some((problem) => /the limit is 262144/.test(problem)));
});
