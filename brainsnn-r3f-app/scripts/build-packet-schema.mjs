// Writes public/schemas/xio.packet.v0.json, the published JSON Schema for the water-loss packet
// (public/connect/packet-record.mjs). The file is committed; tests/world/xio-packet-schema.test.mjs
// fails if it drifts from this script or disagrees with validatePacket.
import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  AFFECTED_PARTS, APPROVAL_STATUSES, EVIDENCE_STATUSES, LOSS_FACTS, MEASURE_METHODS, PACKET_KINDS, PACKET_LIMITS, PACKET_SCHEMA, REVIEW_STATUSES,
} from '../public/connect/packet-record.mjs';

const ref = (name) => ({ $ref: `#/$defs/${name}` });
const obj = (properties, required = []) => ({ type: 'object', ...(required.length ? { required } : {}), properties });
/**
 * "If status is X, then these are required and shaped so." Strict validators
 * want every required name declared beside it; the outer object shapes them.
 */
function when(field, value, then) {
  const properties = { ...(then.properties ?? {}) };
  for (const name of then.required ?? []) if (!(name in properties)) properties[name] = true;
  return { if: obj({ [field]: { const: value } }, [field]), then: { type: 'object', ...then, properties } };
}
const logged = {
  allOf: [
    when('status', 'observed', { required: ['evidence'], properties: { evidence: ref('text') } }),
    when('status', 'estimated', { required: ['basis'], properties: { basis: ref('text') } }),
  ],
};

/** A labelled fact; `measure` adds how a size was taken. */
function fact(measure) {
  const properties = {
    status: { enum: ['observed', 'estimated', 'unknown'] },
    value: { type: ['string', 'null'] },
    by: { type: 'string' },
    at: { type: 'string' },
    evidence: { type: 'string' },
    basis: { type: 'string' },
    next: { type: 'string' },
    ...(measure
      ? { method: { enum: [...MEASURE_METHODS], description: 'How it was taken. A photo estimate is always estimated.' }, tolerance: { type: 'string', examples: ['±1/4 in'] } }
      : { method: false, tolerance: false }),
  };
  return {
    type: 'object',
    description: measure
      ? 'A labelled size or extent, with how it was taken. An unknown one was not measured and carries no method.'
      : 'One labelled statement, as in xio.place.v1. An unknown fact never carries a value.',
    required: ['status'],
    properties,
    allOf: [
      when('status', 'unknown', { required: ['value', 'next'], properties: { value: { type: 'null' }, next: ref('text'), ...(measure ? { method: false } : {}) } }),
      when('status', 'observed', { required: ['value', 'by', 'at', 'evidence'], properties: { value: ref('text'), by: ref('text'), at: ref('text'), evidence: ref('text') } }),
      when('status', 'estimated', { required: ['value', 'by', 'at', 'basis'], properties: { value: ref('text'), by: ref('text'), at: ref('text'), basis: ref('text') } }),
      ...(measure ? [when('method', 'photo-estimate', { properties: { status: { const: 'estimated' } } })] : []),
    ],
  };
}

const schema = {
  $schema: 'https://json-schema.org/draft/2020-12/schema',
  $id: 'https://www.brainsnn.com/schemas/xio.packet.v0.json',
  title: 'XIO water-loss packet, draft version 0',
  description: 'One water loss at one building: what was reported, what was measured and how, the readings, the drying equipment, the timeline, who approved what, the evidence behind each line an estimator will write, and whether an estimator has reviewed it. Every statement is labelled observed (with who, when and the evidence), estimated (with the basis) or unknown (no value, and a next step instead), as in xio.place.v1. Draft: written to be marked up by a restoration estimator before version 1. It does not write an estimate, price a line or decide coverage. This schema checks the shape of a packet. validatePacket in https://www.brainsnn.com/connect/packet-record.mjs is the full check: it also requires every id to be unique across the packet, every roomId to name one of its rooms, equipment to be removed no earlier than it was placed and, given the building\'s xio.place.v1 record, every unit to be a unit of the building and shutoffId to name one of its shutoffs.',
  type: 'object',
  required: ['schema', 'kind', 'id', 'placeId', 'demo', 'title', 'units', 'loss', 'rooms', 'readings', 'equipment', 'timeline', 'approvals', 'evidence', 'review'],
  properties: {
    schema: { const: PACKET_SCHEMA },
    kind: { enum: [...PACKET_KINDS] },
    id: ref('id'),
    placeId: { ...ref('line'), description: 'The id of the building\'s xio.place.v1 record.' },
    demo: { type: 'boolean', description: 'True only for made-up examples, which must carry a disclaimer.' },
    disclaimer: ref('line'),
    title: ref('line'),
    timezone: { ...ref('line'), description: 'Times are local to the building.' },
    units: { type: 'array', items: ref('text'), description: 'The units the loss touched.' },
    loss: {
      type: 'object',
      required: [...LOSS_FACTS],
      properties: {
        ...Object.fromEntries(LOSS_FACTS.map((name) => [name, ref('fact')])),
        shutoffId: { type: ['string', 'null'], pattern: '\\S', description: 'The shutoff in the building record that stopped the water.' },
      },
    },
    rooms: { type: 'array', maxItems: PACKET_LIMITS.rooms, items: ref('room') },
    readings: { type: 'array', maxItems: PACKET_LIMITS.readings, items: ref('reading') },
    equipment: { type: 'array', maxItems: PACKET_LIMITS.equipment, items: ref('equipment') },
    timeline: { type: 'array', maxItems: PACKET_LIMITS.timeline, items: ref('entry') },
    approvals: { type: 'array', maxItems: PACKET_LIMITS.approvals, items: ref('approval') },
    evidence: { type: 'array', maxItems: PACKET_LIMITS.evidence, items: ref('line-item') },
    review: ref('review'),
  },
  allOf: [when('demo', true, { required: ['disclaimer'] })],
  $defs: {
    text: { type: 'string', pattern: '\\S' },
    line: { type: 'string', pattern: '\\S', maxLength: PACKET_LIMITS.text },
    id: { type: 'string', pattern: '^[a-z0-9][a-z0-9-]{0,79}$' },
    date: { type: 'string', pattern: '^\\d{4}-\\d{2}-\\d{2}$' },
    when: { type: 'string', pattern: '^\\d{4}-\\d{2}-\\d{2}(?:T\\d{2}:\\d{2})?$', description: 'A date, or a date and a local time at the building.', examples: ['2026-12-16T08:40'] },
    fact: fact(false),
    measure: fact(true),
    room: {
      type: 'object',
      required: ['id', 'unit', 'name', 'size', 'affected', 'materials'],
      properties: {
        id: ref('id'),
        unit: ref('line'),
        name: ref('line'),
        size: ref('measure'),
        affected: { type: 'object', properties: Object.fromEntries(AFFECTED_PARTS.map((part) => [part, ref('measure')])), additionalProperties: false },
        materials: { type: 'array', items: ref('text') },
      },
    },
    reading: {
      type: 'object',
      description: 'One moisture reading. dryStandard is a reading of unaffected material of the same kind, with the same meter and scale.',
      required: ['id', 'roomId', 'spot', 'material', 'meter', 'scale', 'value', 'dryStandard', 'at', 'by', 'status'],
      properties: {
        id: ref('id'), roomId: { type: 'string' }, spot: ref('line'), material: ref('line'), meter: ref('line'), scale: ref('line'),
        value: { type: 'number', minimum: 0 }, dryStandard: { type: 'number', minimum: 0 }, at: ref('when'), by: ref('line'),
        status: { enum: ['observed', 'estimated'] }, evidence: { type: 'string' }, basis: { type: 'string' },
      },
      ...logged,
    },
    equipment: {
      type: 'object',
      required: ['id', 'type', 'count', 'roomId', 'placed', 'removed', 'status'],
      properties: {
        id: ref('id'), type: ref('line'), count: { type: 'integer', minimum: 1 }, roomId: { type: 'string' }, placed: ref('when'),
        removed: { anyOf: [ref('when'), { type: 'null' }], description: 'Null while it is still running.' },
        status: { enum: ['observed', 'estimated'] }, evidence: { type: 'string' }, basis: { type: 'string' },
      },
      ...logged,
    },
    entry: {
      type: 'object',
      required: ['id', 'at', 'what', 'by', 'status'],
      properties: { id: ref('id'), at: ref('when'), what: ref('line'), by: ref('line'), status: { enum: ['observed', 'estimated'] }, evidence: { type: 'string' }, basis: { type: 'string' } },
      ...logged,
    },
    approval: {
      type: 'object',
      description: 'What was asked, up to what amount, and who decided when. A pending one has a next step and no decider.',
      required: ['id', 'what', 'requestedBy', 'status'],
      properties: {
        id: ref('id'), what: ref('line'), requestedBy: ref('line'), limit: { ...ref('line'), examples: ['up to $1,500'] },
        status: { enum: [...APPROVAL_STATUSES] }, decidedBy: ref('line'), at: ref('when'), evidence: ref('line'), next: { type: 'string' },
      },
      allOf: [
        when('status', 'pending', { required: ['next'], properties: { next: ref('text'), decidedBy: false } }),
        when('status', 'approved', { required: ['decidedBy', 'at', 'evidence'] }),
        when('status', 'declined', { required: ['decidedBy', 'at', 'evidence'] }),
      ],
    },
    'line-item': {
      type: 'object',
      description: 'A line an estimator will write, with what supports it. Anything not documented says what is still needed.',
      required: ['id', 'item', 'status', 'have'],
      properties: { id: ref('id'), item: ref('line'), status: { enum: [...EVIDENCE_STATUSES] }, have: { type: 'array', items: ref('text') }, need: ref('line') },
      allOf: [
        when('status', 'documented', { properties: { have: { type: 'array', minItems: 1 } } }),
        when('status', 'partial', { required: ['need'] }),
        when('status', 'missing', { required: ['need'], properties: { have: { type: 'array', maxItems: 0 } } }),
      ],
    },
    review: {
      type: 'object',
      required: ['status'],
      properties: { status: { enum: [...REVIEW_STATUSES] }, by: ref('line'), at: ref('date'), notes: { type: 'string' }, next: ref('line') },
      allOf: [
        when('status', 'reviewed', { required: ['by', 'at'] }),
        when('status', 'not-reviewed', { required: ['next'], properties: { by: false } }),
      ],
    },
  },
};

export const PACKET_JSON_SCHEMA = schema;

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const file = new URL('../public/schemas/xio.packet.v0.json', import.meta.url);
  writeFileSync(file, `${JSON.stringify(schema, null, 2)}\n`);
  console.log(`wrote ${fileURLToPath(file)}`);
}
