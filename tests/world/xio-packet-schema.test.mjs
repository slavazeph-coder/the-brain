// The published JSON Schema for the water-loss packet (public/schemas/xio.packet.v0.json) must agree with the
// validator the connector runs (validatePacket): every packet the connector accepts passes the schema, and every
// shape problem the validator refuses is refused by the schema too. Rules that compare fields (unique ids, roomIds,
// equipment times, the building's units and shutoffs) are the validator's alone, and the schema says so.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { blankPacket, validatePacket } from '../../brainsnn-r3f-app/public/connect/packet-record.mjs';
import { PACKET_JSON_SCHEMA } from '../../brainsnn-r3f-app/scripts/build-packet-schema.mjs';
import { DEMO_PACKET } from '../../brainsnn-r3f-app/src/place/demoPacket.js';
import { DEMO_PLACE } from '../../brainsnn-r3f-app/src/place/demoPlace.js';

const require = createRequire(new URL('../../brainsnn-r3f-app/package.json', import.meta.url));
const Ajv2020 = require('ajv/dist/2020').default;
const file = new URL('../../brainsnn-r3f-app/public/schemas/xio.packet.v0.json', import.meta.url);
const schema = JSON.parse(readFileSync(file, 'utf8'));
// Strict mode: the schema has to compile cleanly for consumers who validate strictly.
const check = new Ajv2020({ allErrors: true, strict: true }).compile(schema);
const errors = () => (check.errors || []).map((error) => `${error.instancePath} ${error.message}`).join('; ');
const clone = (value) => JSON.parse(JSON.stringify(value));
const byId = (list, id) => list.find((item) => item.id === id);

/** The demo once an estimator has reviewed it: real, no disclaimer, a declined approval, a laser-measured ceiling. */
function reviewedPacket() {
  const packet = clone(DEMO_PACKET);
  packet.demo = false;
  delete packet.disclaimer;
  const ceiling = packet.rooms[0].affected.ceiling;
  Object.assign(ceiling, { status: 'observed', evidence: 'photo:loss-2026-12-20/001', method: 'laser', tolerance: '±1/8 in' });
  delete ceiling.basis;
  Object.assign(byId(packet.approvals, 'ap-ceiling'), { status: 'declined', decidedBy: 'Owner', at: '2026-12-21', evidence: 'email, December 21' });
  packet.review = { status: 'reviewed', by: 'Estimator', at: '2026-12-21', notes: 'Ceiling area measured by laser.' };
  return packet;
}

test('packet schema: the committed file is what scripts/build-packet-schema.mjs writes', () => {
  assert.equal(readFileSync(file, 'utf8'), `${JSON.stringify(PACKET_JSON_SCHEMA, null, 2)}\n`,
    'Run node scripts/build-packet-schema.mjs in brainsnn-r3f-app and commit the result.');
  assert.equal(schema.$id, 'https://www.brainsnn.com/schemas/xio.packet.v0.json');
});

test('packet schema: the demo packet, a blank packet and a reviewed packet pass both checks', () => {
  for (const [name, packet, place] of [['demo', DEMO_PACKET, DEMO_PLACE], ['blank', blankPacket(), undefined], ['reviewed', reviewedPacket(), DEMO_PLACE]]) {
    assert.deepEqual(validatePacket(packet, place), [], `${name}: validatePacket`);
    assert.ok(check(packet), `${name}: ${errors()}`);
  }
});

test('packet schema: refuses every shape problem the validator refuses', () => {
  const broken = {
    'wrong schema': (p) => { p.schema = 'xio.packet.v1'; },
    'unknown kind': (p) => { p.kind = 'fire-loss'; },
    'id with capitals': (p) => { p.id = 'Loss-1'; },
    'demo as text': (p) => { p.demo = 'yes'; },
    'demo without a disclaimer': (p) => { delete p.disclaimer; },
    'blank title': (p) => { p.title = '  '; },
    'title over 600 characters': (p) => { p.title = 'x'.repeat(601); },
    'units as text': (p) => { p.units = '3B'; },
    'loss without a source': (p) => { delete p.loss.source; },
    'unknown fact with a value': (p) => { p.loss.class = { value: 'Class 2.', status: 'unknown', next: 'Ask the technician.' }; },
    'unknown fact without a next step': (p) => { p.loss.class = { value: null, status: 'unknown' }; },
    'observed fact without evidence': (p) => { delete p.loss.source.evidence; },
    'estimated fact without a basis': (p) => { delete p.loss.category.basis; },
    'estimated fact without who': (p) => { delete p.loss.category.by; },
    'loss fact with a method': (p) => { p.loss.source.method = 'tape'; },
    'blank shutoff id': (p) => { p.loss.shutoffId = ' '; },
    'photo estimate called observed': (p) => { Object.assign(p.rooms[0].affected.ceiling, { status: 'observed', evidence: 'photo' }); },
    'unknown size with a method': (p) => { p.rooms[1].size.method = 'laser'; },
    'unknown measuring method': (p) => { p.rooms[0].size.method = 'eyeball'; },
    'tolerance as a number': (p) => { p.rooms[0].size.tolerance = 0.25; },
    'affected part outside ceiling, walls and floor': (p) => { p.rooms[0].affected.roof = p.rooms[0].affected.floor; },
    'room without materials': (p) => { delete p.rooms[0].materials; },
    'reading as text': (p) => { p.readings[0].value = '78'; },
    'negative reading': (p) => { p.readings[0].value = -1; },
    'reading with a loose date': (p) => { p.readings[0].at = 'Dec 16'; },
    'reading with seconds': (p) => { p.readings[0].at = '2026-12-16T08:40:00'; },
    'observed reading without evidence': (p) => { delete p.readings[0].evidence; },
    'reading marked unknown': (p) => { p.readings[0].status = 'unknown'; },
    'reading without a meter': (p) => { delete p.readings[0].meter; },
    'no equipment count': (p) => { p.equipment[0].count = 0; },
    'fractional equipment count': (p) => { p.equipment[0].count = 1.5; },
    'equipment without removed': (p) => { delete p.equipment[1].removed; },
    'removed as a weekday': (p) => { p.equipment[0].removed = 'Friday'; },
    'timeline entry without who': (p) => { delete p.timeline[0].by; },
    'estimated timeline entry without a basis': (p) => { delete byId(p.timeline, 'tl-extract').basis; },
    'pending approval without a next step': (p) => { delete byId(p.approvals, 'ap-ceiling').next; },
    'pending approval with a decider': (p) => { byId(p.approvals, 'ap-ceiling').decidedBy = 'Owner'; },
    'approval without evidence': (p) => { delete byId(p.approvals, 'ap-emergency').evidence; },
    'approval without a date': (p) => { delete byId(p.approvals, 'ap-emergency').at; },
    'approval status outside the list': (p) => { byId(p.approvals, 'ap-emergency').status = 'maybe'; },
    'documented line with nothing behind it': (p) => { byId(p.evidence, 'ev-source').have = []; },
    'missing line with something behind it': (p) => { byId(p.evidence, 'ev-4b-cabinet').have = ['A photo']; },
    'partial line without a need': (p) => { delete byId(p.evidence, 'ev-affected').need; },
    'evidence status outside the list': (p) => { byId(p.evidence, 'ev-source').status = 'done'; },
    'reviewed without a reviewer': (p) => { p.review = { status: 'reviewed', at: '2026-12-21' }; },
    'reviewed with a loose date': (p) => { p.review = { status: 'reviewed', by: 'Estimator', at: 'Monday' }; },
    'unreviewed naming a reviewer': (p) => { p.review.by = 'Estimator'; },
    'unreviewed without a next step': (p) => { delete p.review.next; },
    'notes as a list': (p) => { p.review.notes = ['Looks fine.']; },
    'too many rooms': (p) => { p.rooms = Array.from({ length: 41 }, (_, index) => ({ ...p.rooms[0], id: `rm-${index}` })); },
  };
  for (const [name, breakIt] of Object.entries(broken)) {
    const packet = clone(DEMO_PACKET);
    breakIt(packet);
    assert.notDeepEqual(validatePacket(packet), [], `validatePacket accepted: ${name}`);
    assert.equal(check(packet), false, `schema accepted: ${name}`);
  }
});

test('packet schema: cross-field rules belong to the validator, and the schema says so', () => {
  const crossField = {
    'an id used twice': [(p) => { p.readings[1].id = p.readings[0].id; }],
    'a reading in a room the packet does not have': [(p) => { p.readings[0].roomId = 'rm-attic'; }],
    'equipment removed before it was placed': [(p) => { p.equipment[0].removed = '2026-12-15'; }],
    'a unit the building does not have': [(p) => { p.units = ['3B', '9Z']; }, DEMO_PLACE],
    'a shutoff the building does not have': [(p) => { p.loss.shutoffId = 'sh-nowhere'; }, DEMO_PLACE],
  };
  for (const [name, [breakIt, place]] of Object.entries(crossField)) {
    const packet = clone(DEMO_PACKET);
    breakIt(packet);
    assert.ok(check(packet), `${name}: ${errors()}`);
    assert.notDeepEqual(validatePacket(packet, place), [], `validatePacket accepted: ${name}`);
  }
  assert.match(schema.description, /validatePacket/);
  assert.match(schema.description, /unique/);
});
