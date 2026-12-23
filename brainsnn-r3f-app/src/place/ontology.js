/**
 * The XIO physical context ontology, draft version 0.1: the kinds of record an
 * agent reads about a building, how they relate, and where each one lives in
 * the record formats that exist today.
 *
 *   Property → Room → System → Asset → Issue → Evidence → Approval → Action
 *
 * It is a map of what XIO records, not a new format: every kind points at the
 * fields of xio.place.v1 or xio.packet.v0 that hold it, and ontology.test.js
 * fails if a pointer stops resolving in those schemas. A kind that no format
 * holds yet says so, and says what is missing.
 *
 * The mappings to other standards are informative. They name the nearest term
 * so a reader who knows IFC, Brick, IICRC S500, W3C PROV-O, C2PA or schema.org
 * can place each kind; they are not conformance claims.
 *
 * scripts/build-connect-pages.mjs writes ontologyDocument() to
 * public/schemas/xio.ontology.v0.json and renders the page at /connect/ontology/.
 */
import { LICENCES, LICENCE_CREDIT } from './connectLicences.js';

export const ONTOLOGY_ID = 'xio.ontology.v0';
export const ONTOLOGY_VERSION = '0.1.0';
export const ONTOLOGY_PATH = '/connect/ontology/';
export const ONTOLOGY_FILE = '/schemas/xio.ontology.v0.json';
export const ONTOLOGY_SITE = 'https://www.brainsnn.com';

/** The record formats the kinds live in today, by schema id. */
export const RECORD_FORMATS = Object.freeze({
  'xio.place.v1': Object.freeze({ file: '/schemas/xio.place.v1.json', title: 'Place record, version 1' }),
  'xio.packet.v0': Object.freeze({ file: '/schemas/xio.packet.v0.json', title: 'Water-loss packet, draft version 0' }),
});

/**
 * @typedef {{ format: keyof typeof RECORD_FORMATS, pointer: string, what: string }} Home
 * @typedef {{ verb: string, target: string }} Relation
 * @typedef {{ standard: string, term: string }} Mapping
 * @typedef {{ id: string, name: string, definition: string, holds: string[], relations: Relation[], status: 'live' | 'partial' | 'planned', today: Home[], gap: string | null, standards: Mapping[] }} RecordKind
 */

/** @param {RecordKind} kind */
const freezeKind = (kind) => Object.freeze({
  ...kind,
  holds: Object.freeze([...kind.holds]),
  relations: Object.freeze(kind.relations.map((relation) => Object.freeze({ ...relation }))),
  today: Object.freeze(kind.today.map((home) => Object.freeze({ ...home }))),
  standards: Object.freeze(kind.standards.map((mapping) => Object.freeze({ ...mapping }))),
});

/** The eight kinds, in chain order. @type {ReadonlyArray<RecordKind>} */
export const RECORD_KINDS = Object.freeze(/** @type {RecordKind[]} */ ([
  {
    id: 'property',
    name: 'Property',
    definition: 'A building or site with an address. Every other record belongs to one.',
    holds: ['Name, kind and address', 'Floors and units', 'Who to call, and when', 'The emergency line'],
    relations: [
      { verb: 'contains', target: 'room' },
      { verb: 'is served by', target: 'system' },
      { verb: 'contains', target: 'asset' },
      { verb: 'has', target: 'issue' },
    ],
    status: 'live',
    today: [
      { format: 'xio.place.v1', pointer: '/properties/address', what: 'The top of a place record: name, kind, address, floors, units, contacts and the emergency line.' },
      { format: 'xio.place.v1', pointer: '/properties/units', what: 'The units, by name.' },
    ],
    gap: null,
    standards: [
      { standard: 'IFC 4', term: 'IfcBuilding' },
      { standard: 'Brick', term: 'brick:Building' },
    ],
  },
  {
    id: 'room',
    name: 'Room',
    definition: 'A space inside a property: a unit\'s kitchen, a corridor, a utility room.',
    holds: ['Its unit and name', 'Its size, and how the size was taken', 'Wet ceilings, walls and floors', 'Materials'],
    relations: [
      { verb: 'is in', target: 'property' },
      { verb: 'holds', target: 'asset' },
      { verb: 'is affected by', target: 'issue' },
    ],
    status: 'partial',
    today: [
      { format: 'xio.packet.v0', pointer: '/$defs/room', what: 'Rooms inside a water-loss packet, with sizes and wet areas.' },
    ],
    gap: 'A place record lists units, not rooms. Rooms exist only inside a packet.',
    standards: [
      { standard: 'IFC 4', term: 'IfcSpace' },
      { standard: 'Brick', term: 'brick:Room' },
    ],
  },
  {
    id: 'system',
    name: 'System',
    definition: 'What runs through a property and can be shut off: water, gas, electricity, heat.',
    holds: ['The utility', 'Which units it serves', 'Its shutoffs, where they are, and steps to close them that someone checked'],
    relations: [
      { verb: 'serves', target: 'property' },
      { verb: 'runs through', target: 'room' },
      { verb: 'includes', target: 'asset' },
    ],
    status: 'partial',
    today: [
      { format: 'xio.place.v1', pointer: '/$defs/shutoff', what: 'Each shutoff, with its utility, the units it serves, its location and its steps.' },
    ],
    gap: 'A system is not a record of its own yet: it is the set of shutoffs that share a utility.',
    standards: [
      { standard: 'IFC 4', term: 'IfcDistributionSystem' },
      { standard: 'Brick', term: 'brick:System, for example brick:Water_System or brick:Gas_System' },
    ],
  },
  {
    id: 'asset',
    name: 'Asset',
    definition: 'A piece of equipment in a property: a water heater, a boiler, a panel, a valve.',
    holds: ['Type, name and unit', 'Where it is', 'Make, model, serial, install date and warranty', 'Its service history'],
    relations: [
      { verb: 'is in', target: 'room' },
      { verb: 'is part of', target: 'system' },
      { verb: 'has', target: 'issue' },
    ],
    status: 'live',
    today: [
      { format: 'xio.place.v1', pointer: '/$defs/asset', what: 'Equipment, with its location and details.' },
      { format: 'xio.place.v1', pointer: '/$defs/event/properties/assetId', what: 'Service visits, linked to the equipment by its id.' },
    ],
    gap: null,
    standards: [
      { standard: 'IFC 4', term: 'IfcDistributionElement' },
      { standard: 'Brick', term: 'brick:Equipment, for example brick:Water_Heater, brick:Boiler or brick:Valve' },
    ],
  },
  {
    id: 'issue',
    name: 'Issue',
    definition: 'Something that happened to a property: a water loss, a repair, a service visit.',
    holds: ['When it was reported, and by whom', 'The source', 'For water, the category and damage class, and why', 'When it was stopped, and by which shutoff'],
    relations: [
      { verb: 'affects', target: 'room' },
      { verb: 'affects', target: 'asset' },
      { verb: 'is shown by', target: 'evidence' },
      { verb: 'needs', target: 'approval' },
    ],
    status: 'partial',
    today: [
      { format: 'xio.packet.v0', pointer: '/properties/loss', what: 'One water loss per packet.' },
      { format: 'xio.place.v1', pointer: '/$defs/event', what: 'Repairs and service visits in the building history.' },
    ],
    gap: 'Water losses only. Other kinds of loss have no packet yet.',
    standards: [
      { standard: 'IICRC S500', term: 'water category (1 to 3) and class (1 to 4)' },
    ],
  },
  {
    id: 'evidence',
    name: 'Evidence',
    definition: 'What shows that a fact is true: a photo, a reading, a log or an invoice, with who took it and when.',
    holds: ['A label on every fact: observed, estimated or unknown', 'Who saw it, when, and the photo, log or reading behind it', 'The basis of every estimate', 'Moisture readings with their meter, scale and dry standard', 'How each size was taken, and its tolerance'],
    relations: [
      { verb: 'supports facts about', target: 'property' },
      { verb: 'supports facts about', target: 'asset' },
      { verb: 'shows', target: 'issue' },
      { verb: 'backs', target: 'approval' },
    ],
    status: 'partial',
    today: [
      { format: 'xio.place.v1', pointer: '/$defs/fact', what: 'The label, who, when, evidence, basis and next step on every fact.' },
      { format: 'xio.packet.v0', pointer: '/$defs/measure', what: 'Sizes, with the method and the tolerance.' },
      { format: 'xio.packet.v0', pointer: '/$defs/reading', what: 'Moisture readings against the dry standard.' },
      { format: 'xio.packet.v0', pointer: '/$defs/line-item', what: 'For each line an estimator will write, what supports it and what is still needed.' },
    ],
    gap: 'Photos are named, not checked. Reading the Content Credentials a camera signs at capture is not built.',
    standards: [
      { standard: 'W3C PROV-O', term: 'prov:Entity, with prov:wasAttributedTo and prov:generatedAtTime' },
      { standard: 'C2PA', term: 'Content Credentials on photos' },
    ],
  },
  {
    id: 'approval',
    name: 'Approval',
    definition: 'A named person\'s decision that lets work or spending go ahead.',
    holds: ['What was asked, and by whom', 'Up to what amount', 'Who decided, when, and what shows it', 'What happens next while it waits', 'The estimator\'s review of the whole packet'],
    relations: [
      { verb: 'rests on', target: 'evidence' },
      { verb: 'is about', target: 'issue' },
      { verb: 'allows', target: 'action' },
    ],
    status: 'partial',
    today: [
      { format: 'xio.packet.v0', pointer: '/$defs/approval', what: 'Approvals on a water loss.' },
      { format: 'xio.packet.v0', pointer: '/$defs/review', what: 'The estimator\'s review of the packet.' },
    ],
    gap: 'The packet format holds approval records. Owner review requests and decisions on private links are stored separately.',
    standards: [
      { standard: 'W3C PROV-O', term: 'prov:Activity, with prov:wasAssociatedWith' },
    ],
  },
  {
    id: 'action',
    name: 'Action',
    definition: 'Something done to a property on someone\'s behalf: dispatching a plumber, unlocking a door, ordering a part, sending a packet.',
    holds: ['What is done, and who or what does it', 'The approval it relies on', 'The evidence it relies on', 'When, the result, and whether it can be undone'],
    relations: [
      { verb: 'needs', target: 'approval' },
      { verb: 'cites', target: 'evidence' },
      { verb: 'changes', target: 'issue' },
    ],
    status: 'planned',
    today: [],
    gap: 'Not built. A private link may allow a review request. Neither a request nor a decision dispatches a contractor, pays money, submits a claim or operates equipment.',
    standards: [
      { standard: 'schema.org', term: 'Action' },
      { standard: 'MCP', term: 'tool annotations readOnlyHint and destructiveHint' },
    ],
  },
]).map(freezeKind));

/** Rules that hold for every kind. Each is true of the code today, or says when it applies. */
export const ONTOLOGY_RULES = Object.freeze([
  Object.freeze({ id: 'labels', title: 'Every fact has a label', text: 'Observed says who saw it, when, and what shows it. Estimated gives its basis. Unknown gives the next step instead of a guess.' }),
  Object.freeze({ id: 'records-not-people', title: 'Records are labelled, never people', text: 'A label or a status describes a record and the evidence behind it. It says nothing about the honesty of the people involved.' }),
  Object.freeze({ id: 'private', title: 'Private by default', text: 'A building\'s record is reached only through the private links its manager hands out. The public registry lists a record only when its owner publishes it.' }),
  Object.freeze({ id: 'no-action', title: 'No verified context, no agent action', text: 'When actions are built, each must cite the evidence and the named approval it relies on. A saved owner decision does not execute an action.' }),
]);

/** The JSON file published at ONTOLOGY_FILE. @param {{ verificationPage: string, verificationVersion: string }} verification */
export function ontologyDocument({ verificationPage, verificationVersion }) {
  return {
    id: ONTOLOGY_ID,
    title: 'XIO physical context ontology',
    version: ONTOLOGY_VERSION,
    status: 'draft',
    url: `${ONTOLOGY_SITE}${ONTOLOGY_FILE}`,
    page: `${ONTOLOGY_SITE}${ONTOLOGY_PATH}`,
    chain: RECORD_KINDS.map((kind) => kind.id),
    formats: Object.entries(RECORD_FORMATS).map(([id, format]) => ({ id, title: format.title, url: `${ONTOLOGY_SITE}${format.file}` })),
    kinds: RECORD_KINDS.map((kind) => ({
      id: kind.id,
      name: kind.name,
      definition: kind.definition,
      holds: [...kind.holds],
      relations: kind.relations.map((relation) => ({ ...relation })),
      status: kind.status,
      today: kind.today.map((home) => ({ ...home })),
      gap: kind.gap,
      standards: kind.standards.map((mapping) => ({ ...mapping })),
    })),
    rules: ONTOLOGY_RULES.map((rule) => ({ ...rule })),
    verification: { page: `${ONTOLOGY_SITE}${verificationPage}`, version: verificationVersion },
    mappings: 'Informative. Each names the nearest term in another standard; none is a claim of conformance.',
    license: { name: LICENCES.text.name, spdx: LICENCES.text.spdx, url: LICENCES.text.url, credit: LICENCE_CREDIT },
    terms: `${LICENCES.text.short}: use, change and share this, with credit to ${LICENCE_CREDIT} and a note of what you changed. The name XIO, alone or with other words, is not included. Send changes to hello@brainsnn.com.`,
  };
}

/**
 * Resolves a JSON pointer (RFC 6901) in a schema document.
 * @param {any} document @param {string} pointer
 */
export function resolvePointer(document, pointer) {
  if (pointer === '') return document;
  if (!pointer.startsWith('/')) return undefined;
  let node = document;
  for (const raw of pointer.slice(1).split('/')) {
    const key = raw.replace(/~1/g, '/').replace(/~0/g, '~');
    if (node === null || typeof node !== 'object' || !(key in node)) return undefined;
    node = node[key];
  }
  return node;
}
