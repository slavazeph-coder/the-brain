// The record page's logic, kept free of the DOM so it can be tested in Node.
//
// The page edits one xio.place.v1 record directly: what you see is what is
// exported and what the connector serves. Validation is the connector's own
// (../place-record.mjs), so a record that passes here passes on the server.

import { PLACE_SCHEMA, UTILITIES, normalizeUnit, validatePlace, coverage } from '../place-record.mjs';

export const RECORD_LIMITS = Object.freeze({ photos: 400, photoEdge: 1600, photoQuality: 0.82, units: 2000, recordBytes: 262144 });

export const DEFAULT_EMERGENCY = 'Fire, smoke or anyone hurt: call 911. Gas smell: leave the building first, then call the gas utility emergency line or 911 from outside.';
export const DEFAULT_SAFETY = Object.freeze({
  water: 'Keep away from water near electrical equipment: do not touch outlets, panels or appliances standing in water. Call the building contact.',
  gas: 'If you smell gas, leave the building now and keep others out. Do not flip switches, use phones or light anything inside. Call the gas utility emergency line or 911 from outside.',
  electric: 'Sparks, smoke or a burning smell: call 911. Do not touch a panel that is wet, hot or buzzing.',
});
export const UNKNOWN_NEXT = 'Not recorded on the walk. Ask the building manager to find it and photograph it.';
export const PLATE_NEXT = 'Not recorded on the walk. Photograph the rating plate on the unit.';

/** Equipment types offered on the page; "other" takes any name. */
export const ASSET_TYPES = Object.freeze([
  'boiler', 'furnace', 'water heater', 'sump pump', 'backflow preventer', 'breaker panel', 'electric meter',
  'gas meter', 'water meter', 'fire alarm panel', 'sprinkler riser', 'elevator', 'generator', 'HVAC unit',
  'roof access', 'other',
]);
/** Types with a rating plate: they start with make, model, serial, install date and warranty as unknowns. */
export const PLATED = new Set(['boiler', 'furnace', 'water heater', 'sump pump', 'backflow preventer', 'breaker panel',
  'fire alarm panel', 'elevator', 'generator', 'HVAC unit']);
export const ASSET_FACTS = Object.freeze(['make', 'model', 'serial', 'installed', 'warranty']);
export const SHUTOFF_LABELS = Object.freeze({ water: 'Water shutoff', gas: 'Gas shutoff', electric: 'Electrical panel or disconnect' });

/** The calendar date where the person is, as YYYY-MM-DD. @param {Date} [date] */
export function localDate(date = new Date()) {
  const pad = (n) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

/** Lowercase words joined by dashes. @param {unknown} text @param {number} [max] */
export function slugify(text, max = 40) {
  return String(text ?? '')
    .normalize('NFKD').replace(/[\u0300-\u036f]/g, '')
    .toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '')
    .slice(0, max).replace(/-+$/g, '');
}

/** An id the connector store accepts (3 to 64 lowercase letters, digits or dashes). @param {string} name */
export function placeIdFor(name) {
  const slug = slugify(name, 64);
  return slug.length >= 3 ? slug : `building-${slug || 'record'}`.slice(0, 64);
}

/** `${prefix}-${slug}`, numbered if taken. @param {string} prefix @param {string} text @param {Set<string>} taken */
export function uniqueId(prefix, text, taken) {
  const base = `${prefix}-${slugify(text, 40) || 'item'}`;
  let id = base;
  for (let n = 2; taken.has(id); n += 1) id = `${base}-${n}`;
  return id;
}

/** Every id already used in a record. @param {any} place */
export function takenIds(place) {
  return new Set([...(place.shutoffs || []), ...(place.assets || []), ...(place.history || [])].map((item) => item.id));
}

/**
 * Units as people type them ("Apt 4b, 4C\nUnit 5"), as the record must hold
 * them ("4B", "4C", "5"), with what changed and what could not be read.
 * @param {string} text
 */
export function parseUnits(text) {
  const units = [];
  const changed = [];
  const seen = new Set();
  for (const raw of String(text ?? '').split(/[\n,;]+/)) {
    const trimmed = raw.trim();
    if (!trimmed) continue;
    const unit = normalizeUnit(trimmed);
    if (!unit || seen.has(unit)) continue;
    seen.add(unit);
    units.push(unit);
    if (unit !== trimmed) changed.push({ from: trimmed, to: unit });
  }
  return { units: units.slice(0, RECORD_LIMITS.units), changed, truncated: units.length > RECORD_LIMITS.units };
}

/**
 * "All", or units named in text, checked against the building's units.
 * @param {string} text @param {string[]} buildingUnits
 */
export function parseServes(text, buildingUnits) {
  if (/^\s*all(\s+units)?\s*$/i.test(String(text))) return { serves: [...buildingUnits], unknown: [] };
  const known = new Set(buildingUnits);
  const serves = [];
  const unknown = [];
  for (const unit of parseUnits(text).units) (known.has(unit) ? serves : unknown).push(unit);
  return { serves, unknown };
}

/** The walk the page is recording: the newest one. @param {any} place */
export function currentWalk(place) {
  return [...(place.walks || [])].sort((a, b) => String(b.at).localeCompare(String(a.at)))[0] || null;
}

/** Evidence for photo number n of a walk, as the demo writes it: photo:walk-2026-12-12/014. */
export function photoEvidence(walkId, n) {
  return `photo:${walkId}/${String(n).padStart(3, '0')}`;
}

/** The file a photo has in an exported bundle. @param {string} evidence */
export function photoFileName(evidence) {
  const match = /^photo:([a-z0-9-]+)\/(\d{3,4})$/.exec(String(evidence));
  return match ? `photos/${match[1]}/${match[2]}.jpg` : null;
}

/** A fact with a label. Who and when default to the current walk. */
export function makeFact(status, { value = '', by = '', at = '', evidence = '', basis = '', next = UNKNOWN_NEXT } = {}) {
  if (status === 'unknown') return { value: null, status, next };
  const fact = { value, status, by, at };
  if (status === 'observed') fact.evidence = evidence;
  if (status === 'estimated') fact.basis = basis;
  return fact;
}

/**
 * Change a fact's label, keeping what still applies: the value, who and when
 * survive a change between observed and estimated; unknown drops the value.
 * @param {any} fact @param {'observed' | 'estimated' | 'unknown'} status @param {{ by: string, at: string }} walk
 */
export function relabel(fact, status, walk) {
  const value = typeof fact?.value === 'string' ? fact.value : '';
  return makeFact(status, {
    value,
    by: fact?.by || walk.by || '',
    at: fact?.at || walk.at || '',
    evidence: fact?.evidence || '',
    basis: fact?.basis || '',
    next: fact?.next || UNKNOWN_NEXT,
  });
}

/** A new record with the safety texts filled in and today's walk started. @param {{ now?: Date }} [options] */
export function newPlace({ now = new Date() } = {}) {
  const at = localDate(now);
  return {
    schema: PLACE_SCHEMA,
    id: '',
    demo: false,
    name: '',
    kind: 'Apartment building',
    address: '',
    floors: 1,
    units: [],
    contacts: [{ role: 'Building manager', phone: '', hours: '' }],
    emergency: DEFAULT_EMERGENCY,
    safety: { ...DEFAULT_SAFETY },
    walks: [{ id: `walk-${at}`, at, by: '', covered: '', notCovered: '', photos: 0 }],
    shutoffs: [],
    assets: [],
    history: [],
  };
}

/** @param {any} place @param {string} utility */
export function addShutoff(place, utility) {
  if (!UTILITIES.includes(utility)) throw new Error(`utility must be one of ${UTILITIES.join(', ')}`);
  const walk = currentWalk(place) || { by: '', at: '' };
  const label = SHUTOFF_LABELS[utility];
  const shutoff = {
    id: uniqueId('sh', `${utility}-${(place.shutoffs || []).filter((item) => item.utility === utility).length + 1}`, takenIds(place)),
    utility,
    label,
    serves: [...(place.units || [])],
    location: makeFact('unknown', { by: walk.by, at: walk.at }),
  };
  place.shutoffs.push(shutoff);
  return shutoff;
}

/** @param {any} place @param {string} type */
export function addAsset(place, type = 'other') {
  const name = type === 'other' ? 'Equipment' : type.charAt(0).toUpperCase() + type.slice(1);
  const asset = {
    id: uniqueId('as', name, takenIds(place)),
    type,
    name,
    unit: null,
    location: makeFact('unknown'),
    facts: {},
  };
  if (PLATED.has(type)) for (const fact of ASSET_FACTS) asset.facts[fact] = makeFact('unknown', { next: PLATE_NEXT });
  place.assets.push(asset);
  return asset;
}

/** @param {any} place @param {{ now?: Date }} [options] */
export function addEvent(place, { now = new Date() } = {}) {
  const at = localDate(now);
  const event = { id: uniqueId('ev', `${at}-service`, takenIds(place)), at, what: '', by: '', status: 'estimated', basis: 'Reported by the building manager; no paperwork attached yet.' };
  place.history.push(event);
  return event;
}

/**
 * The record as it is exported and sent: id derived from the name when empty,
 * the walk's photo count taken from the photos actually attached, empty
 * optional fields dropped.
 * @param {any} place @param {{ photoCount?: number }} [options]
 */
export function finalize(place, { photoCount } = {}) {
  const record = structuredClone(place);
  if (!record.id) record.id = placeIdFor(record.name);
  record.demo = false;
  for (const contact of record.contacts || []) if (!contact.hours) delete contact.hours;
  const latest = currentWalk(record);
  for (const walk of record.walks || []) {
    if (!walk.notCovered) delete walk.notCovered;
    if (photoCount !== undefined && walk === latest) walk.photos = photoCount;
  }
  for (const asset of record.assets || []) {
    if (Array.isArray(asset.aliases) && asset.aliases.length === 0) delete asset.aliases;
  }
  for (const event of record.history || []) {
    for (const field of ['assetId', 'unit', 'cost']) if (event[field] === '' || event[field] === null) delete event[field];
  }
  return record;
}

/**
 * What stands between this record and a private link, in the validator's
 * words, plus a size check the server also makes.
 * @param {any} record
 */
export function check(record) {
  const problems = validatePlace(record);
  const bytes = new TextEncoder().encode(JSON.stringify(record)).length;
  if (bytes > RECORD_LIMITS.recordBytes) problems.push(`the record is ${bytes} bytes; the limit is ${RECORD_LIMITS.recordBytes}`);
  if (!/^[a-z0-9][a-z0-9-]{2,63}$/.test(String(record.id))) problems.push('the record id must be 3 to 64 lowercase letters, digits or dashes');
  return { problems, bytes, coverage: coverage(record) };
}

/**
 * Where on the page a problem can be fixed: a tab and, when the problem names
 * one, the item's id.
 * @param {string} problem
 */
export function locateProblem(problem) {
  const item = /^(shutoffs|assets|history|walks)\.([^.:\s]+)/.exec(problem);
  if (item) return { tab: item[1] === 'walks' ? 'building' : item[1] === 'assets' ? 'equipment' : item[1], id: item[2] };
  return { tab: 'building', id: null };
}

/** The README in an exported bundle. @param {any} record @param {number} photos */
export function readme(record, photos) {
  const counts = coverage(record);
  return [
    `${record.name}: XIO Connect building record (${PLACE_SCHEMA})`,
    '',
    `record.json  the record. Every location and detail is labeled: observed (seen and photographed`,
    `             on a walk; who and when attached), estimated (inferred; basis attached) or unknown`,
    `             (not recorded; a next step instead). ${counts.observed} observed, ${counts.estimated} estimated, ${counts.unknown} unknown.`,
    `photos/      ${photos} photo${photos === 1 ? '' : 's'}, named the way the record cites them (photo:walk-DATE/NNN).`,
    '',
    'To serve it through a private XIO Connect link, the site owner saves record.json with',
    '  npm run xio:connect:admin -- save record.json --by "Your name"',
    'or from the owner console at /connect/admin/. Photos stay with you; the record names them.',
    '',
  ].join('\n');
}

/**
 * Files for the exported ZIP.
 * @param {any} record @param {Map<string, Uint8Array>} photos evidence -> JPEG bytes
 */
export function bundleEntries(record, photos = new Map()) {
  const entries = [{ name: 'record.json', data: `${JSON.stringify(record, null, 2)}\n` }];
  const cited = new Set();
  const walk = (value) => {
    if (value && typeof value === 'object') {
      if (typeof value.evidence === 'string') cited.add(value.evidence);
      Object.values(value).forEach(walk);
    }
  };
  walk(record);
  let count = 0;
  for (const [evidence, bytes] of [...photos.entries()].sort(([a], [b]) => a.localeCompare(b))) {
    const name = photoFileName(evidence);
    if (!name || !cited.has(evidence)) continue;
    entries.push({ name, data: bytes });
    count += 1;
  }
  entries.splice(1, 0, { name: 'README.txt', data: readme(record, count) });
  return entries;
}
