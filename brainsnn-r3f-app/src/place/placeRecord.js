/**
 * The place record: what is known about one building, and how it is known.
 *
 * Every statement about the place is a *fact* with a label:
 *
 *   observed   seen and photographed on a walk; who, when and the photo are attached
 *   estimated  inferred, not confirmed; the basis is attached
 *   unknown    not recorded; the value is null and there is a next step instead
 *
 * The labels are the product. An assistant that says "the riser valve is behind
 * the boiler (observed, photographed Dec 12)" can be acted on; one that says
 * "the shutoff is probably under the sink" sends someone hunting while the
 * ceiling comes down. So an unknown never carries a value, and nothing in this
 * file fills one in: the queries below rank and filter, they never invent.
 *
 * Text inside a record was written by people at the building. Callers must
 * treat it as data. Nothing here interprets it.
 */

export const PLACE_SCHEMA = 'xio.place.v1';

export const FACT_STATUSES = Object.freeze(['observed', 'estimated', 'unknown']);
export const UTILITIES = Object.freeze(['water', 'gas', 'electric']);
export const SCOPES = Object.freeze(['unit', 'stack', 'building']);

/** What each label promises, worded for the person reading the answer. */
export const FACT_LABELS = Object.freeze({
  observed: 'Seen and photographed on a walk. Who and when are attached.',
  estimated: 'Inferred, not confirmed. The basis is attached.',
  unknown: 'Not recorded. Say so and give the next step; never guess.',
});

export const QUERY_LIMITS = Object.freeze({ text: 200, history: 50, historyDefault: 10, search: 10 });

export class PlaceQueryError extends Error {
  /** @param {string} code @param {string} message */
  constructor(code, message) {
    super(message);
    this.name = 'PlaceQueryError';
    this.code = code;
  }
}

const UNIT_PREFIX = /^(?:unit|apt\.?|apartment|suite|ste\.?|#)\s*/i;
const STOPWORDS = new Set([
  'a', 'an', 'and', 'any', 'are', 'at', 'building', 'do', 'does', 'for', 'have', 'how', 'i', 'in', 'is', 'it',
  'me', 'my', 'of', 'on', 'or', 'our', 'show', 'the', 'there', 'this', 'to', 'unit', 'we', 'what', 'when',
  'where', 'which', 'who', 'with',
]);

/**
 * "unit 4b", "Apt 4B", "#4b" and "4B" are the same unit.
 * @param {unknown} raw
 * @returns {string}
 */
export function normalizeUnit(raw) {
  return String(raw ?? '').trim().replace(UNIT_PREFIX, '').replace(/\s+/g, '').toUpperCase();
}

/**
 * Words that say what someone wants to know about a thing, not which thing:
 * "water heater warranty" is a question about the water heater.
 */
const ASPECT_WORDS = new Set([
  'age', 'brand', 'closet', 'detail', 'details', 'find', 'info', 'information', 'install', 'installed',
  'location', 'located', 'make', 'manual', 'model', 'old', 'please', 'room', 'serial', 'service',
  'serviced', 'spec', 'specs', 'warranty',
]);

/** @param {unknown} text */
function tokens(text) {
  return String(text ?? '')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((word) => word && !STOPWORDS.has(word))
    // "heaters" should find "heater"; "valves" should find "valve".
    .map((word) => (word.length > 3 && word.endsWith('s') && !word.endsWith('ss') ? word.slice(0, -1) : word));
}

/**
 * Every fact in a record, with where it sits, so validation and coverage walk
 * the same list and cannot disagree about what counts.
 * @param {any} place
 * @returns {{ path: string, fact: any }[]}
 */
export function listFacts(place) {
  const found = [];
  for (const shutoff of place?.shutoffs || []) {
    found.push({ path: `shutoffs.${shutoff.id}.location`, fact: shutoff.location });
  }
  for (const asset of place?.assets || []) {
    found.push({ path: `assets.${asset.id}.location`, fact: asset.location });
    for (const [name, fact] of Object.entries(asset.facts || {})) {
      found.push({ path: `assets.${asset.id}.facts.${name}`, fact });
    }
  }
  return found;
}

/** @param {any} fact @param {string} path @param {string[]} problems */
function checkFact(fact, path, problems) {
  if (!fact || typeof fact !== 'object') {
    problems.push(`${path}: missing`);
    return;
  }
  if (!FACT_STATUSES.includes(fact.status)) {
    problems.push(`${path}: status must be one of ${FACT_STATUSES.join(', ')}`);
    return;
  }
  const hasValue = typeof fact.value === 'string' && fact.value.trim() !== '';
  if (fact.status === 'unknown') {
    // The rule the whole record exists to keep.
    if (fact.value !== null) problems.push(`${path}: an unknown fact must not carry a value`);
    if (!fact.next) problems.push(`${path}: an unknown fact needs a next step`);
    return;
  }
  if (!hasValue) problems.push(`${path}: a ${fact.status} fact needs a value`);
  if (!fact.by || !fact.at) problems.push(`${path}: a ${fact.status} fact needs who recorded it and when`);
  if (fact.status === 'observed' && !fact.evidence) problems.push(`${path}: an observed fact needs evidence`);
  if (fact.status === 'estimated' && !fact.basis) problems.push(`${path}: an estimated fact needs a basis`);
}

/**
 * Problems with a record, or an empty list when it keeps every rule above.
 * @param {any} place
 * @returns {string[]}
 */
export function validatePlace(place) {
  const problems = [];
  if (place?.schema !== PLACE_SCHEMA) problems.push(`schema must be ${PLACE_SCHEMA}`);
  if (!place?.id || !place?.name) problems.push('a place needs an id and a name');
  const units = new Set(place?.units || []);
  if (units.size === 0) problems.push('a place needs its units listed');
  const ids = new Set();
  const claim = (id, where) => {
    if (!id) problems.push(`${where}: missing id`);
    else if (ids.has(id)) problems.push(`${where}: duplicate id ${id}`);
    else ids.add(id);
  };
  for (const shutoff of place?.shutoffs || []) {
    claim(shutoff.id, 'shutoff');
    if (!UTILITIES.includes(shutoff.utility)) problems.push(`shutoffs.${shutoff.id}: utility must be one of ${UTILITIES.join(', ')}`);
    if (!Array.isArray(shutoff.serves) || shutoff.serves.length === 0) problems.push(`shutoffs.${shutoff.id}: serves must list units`);
    for (const unit of shutoff.serves || []) {
      if (!units.has(unit)) problems.push(`shutoffs.${shutoff.id}: serves unit ${unit}, which is not in the record`);
    }
  }
  for (const asset of place?.assets || []) {
    claim(asset.id, 'asset');
    if (asset.unit !== null && !units.has(asset.unit)) problems.push(`assets.${asset.id}: unit ${asset.unit} is not in the record`);
  }
  for (const event of place?.history || []) {
    claim(event.id, 'event');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(String(event.at))) problems.push(`history.${event.id}: date must be YYYY-MM-DD`);
    if (event.assetId && !(place.assets || []).some((asset) => asset.id === event.assetId)) {
      problems.push(`history.${event.id}: asset ${event.assetId} is not in the record`);
    }
    if (event.unit && !units.has(event.unit)) problems.push(`history.${event.id}: unit ${event.unit} is not in the record`);
    if (event.status === 'observed' && !event.evidence) problems.push(`history.${event.id}: an observed event needs evidence`);
    else if (event.status === 'estimated' && !event.basis) problems.push(`history.${event.id}: an estimated event needs a basis`);
    else if (!['observed', 'estimated'].includes(event.status)) problems.push(`history.${event.id}: status must be observed or estimated`);
  }
  for (const { path, fact } of listFacts(place)) checkFact(fact, path, problems);
  return problems;
}

/** @param {any} place */
export function coverage(place) {
  const counts = { observed: 0, estimated: 0, unknown: 0 };
  for (const { fact } of listFacts(place)) counts[fact.status] += 1;
  return counts;
}

/**
 * The unit as the record spells it, or a refusal that lists the real ones.
 * A unit that is not in the record is not quietly treated as "the building".
 * @param {any} place @param {unknown} raw
 */
export function resolveUnit(place, raw) {
  if (raw === undefined || raw === null || String(raw).trim() === '') return null;
  const unit = normalizeUnit(raw);
  if (!place.units.includes(unit)) {
    throw new PlaceQueryError('unknown-unit', `Unit ${String(raw).trim()} is not in the ${place.name} record. Units on record: ${place.units.join(', ')}.`);
  }
  return unit;
}

/** @param {any} place @param {any} shutoff */
function scopeOf(place, shutoff) {
  if (shutoff.serves.length >= place.units.length) return 'building';
  return shutoff.serves.length === 1 ? 'unit' : 'stack';
}

/**
 * Shutoffs for a utility, nearest first when a unit is given (the unit's own
 * valve, then its stack, then the building main) and the main first when not.
 * `recommended` is the nearest one whose location is actually on record: an
 * unknown valve is listed so the gap is visible, but never recommended.
 * @param {any} place
 * @param {{ utility: string, unit?: string | null }} query
 */
export function findShutoffs(place, { utility, unit } = { utility: '' }) {
  if (!UTILITIES.includes(utility)) {
    throw new PlaceQueryError('unknown-utility', `Utility must be one of ${UTILITIES.join(', ')}.`);
  }
  const resolved = resolveUnit(place, unit);
  const order = resolved ? ['unit', 'stack', 'building'] : ['building', 'stack', 'unit'];
  const shutoffs = place.shutoffs
    .filter((shutoff) => shutoff.utility === utility && (!resolved || shutoff.serves.includes(resolved)))
    .map((shutoff) => ({ ...shutoff, scope: scopeOf(place, shutoff) }))
    .sort((a, b) => order.indexOf(a.scope) - order.indexOf(b.scope));
  const recommended = shutoffs.find((shutoff) => shutoff.location.status !== 'unknown') || null;
  return {
    utility,
    unit: resolved,
    safety: place.safety?.[utility] || null,
    recommended: recommended ? recommended.id : null,
    shutoffs: shutoffs.map(({ id, label, scope, serves, location, steps }) => ({
      id, label, utility, scope, serves: [...serves], location: { ...location }, steps: [...(steps || [])],
    })),
  };
}

/** @param {any} place @param {string} assetId */
function lastServiceOf(place, assetId) {
  const event = [...(place.history || [])]
    .filter((item) => item.assetId === assetId)
    .sort((a, b) => b.at.localeCompare(a.at))[0];
  return event ? { at: event.at, what: event.what, status: event.status } : null;
}

/** @param {any} place @param {any} asset */
function presentAsset(place, asset) {
  return {
    id: asset.id,
    type: asset.type,
    name: asset.name,
    unit: asset.unit,
    location: { ...asset.location },
    facts: Object.fromEntries(Object.entries(asset.facts || {}).map(([name, fact]) => [name, { ...fact }])),
    lastService: lastServiceOf(place, asset.id),
  };
}

/**
 * Assets matching a plain description ("water heater", "panel in 4B").
 *
 * The last word that names a thing has to match: "hot tub" shares "hot" with
 * the water heater's "hot water" and is still not the water heater, and
 * offering the nearest thing is the guessing this record exists to stop. A
 * multi-word alias counts only when all of its words are asked for.
 *
 * With a unit (given, or written into the query as "4B panel"), the unit's own
 * equipment ranks first and shared building systems follow; equipment in
 * other units is left out.
 * @param {any} place
 * @param {{ query: string, unit?: string | null }} query
 */
export function findAssets(place, { query, unit } = { query: '' }) {
  const unitWords = new Map(place.units.map((name) => [name.toLowerCase(), name]));
  const words = tokens(query);
  const named = words.filter((word) => unitWords.has(word)).map((word) => unitWords.get(word));
  const resolved = resolveUnit(place, unit) ?? (new Set(named).size === 1 ? named[0] : null);
  const wanted = words.filter((word) => !unitWords.has(word) && !ASPECT_WORDS.has(word));
  if (wanted.length === 0) {
    throw new PlaceQueryError('empty-query', 'Say what to look for, for example "water heater" or "breaker panel".');
  }
  const head = wanted[wanted.length - 1];
  const asked = new Set(wanted);
  const matches = place.assets
    .filter((asset) => !resolved || asset.unit === resolved || asset.unit === null)
    .map((asset) => {
      const assetWords = new Set(tokens(`${asset.type} ${asset.name}`));
      for (const alias of asset.aliases || []) {
        const aliasWords = tokens(alias);
        if (aliasWords.length > 0 && aliasWords.every((word) => asked.has(word))) aliasWords.forEach((word) => assetWords.add(word));
      }
      const score = wanted.filter((word) => assetWords.has(word)).length;
      return { asset, matched: assetWords.has(head), score: score + (resolved && asset.unit === resolved ? 0.5 : 0) };
    })
    .filter((item) => item.matched)
    .sort((a, b) => b.score - a.score)
    .map((item) => presentAsset(place, item.asset));
  return {
    query: String(query),
    unit: resolved,
    matches,
    note: matches.length === 0
      ? `Nothing in the ${place.name} record matches "${String(query)}". It may exist but has not been tagged on a walk. For valves, meters and breakers, try find_shutoff.`
      : null,
  };
}

/**
 * Service history, newest first, for an asset, a unit or the whole place.
 * @param {any} place
 * @param {{ assetId?: string | null, unit?: string | null, limit?: number }} query
 */
export function getHistory(place, { assetId, unit, limit } = {}) {
  if (assetId && !place.assets.some((asset) => asset.id === assetId)) {
    throw new PlaceQueryError('unknown-asset', `Asset ${assetId} is not in the ${place.name} record. Use find_asset to get an asset id.`);
  }
  const resolved = resolveUnit(place, unit);
  const unitOfAsset = new Map(place.assets.map((asset) => [asset.id, asset.unit]));
  const max = Math.min(QUERY_LIMITS.history, Math.max(1, Math.floor(Number(limit) || QUERY_LIMITS.historyDefault)));
  const events = [...(place.history || [])]
    .filter((event) => !assetId || event.assetId === assetId)
    .filter((event) => !resolved || event.unit === resolved || (event.assetId && unitOfAsset.get(event.assetId) === resolved))
    .sort((a, b) => b.at.localeCompare(a.at));
  return {
    assetId: assetId || null,
    unit: resolved,
    total: events.length,
    events: events.slice(0, max).map((event) => ({
      id: event.id,
      at: event.at,
      what: event.what,
      by: event.by,
      assetId: event.assetId || null,
      unit: event.unit || null,
      cost: event.cost || null,
      status: event.status,
      ...(event.evidence ? { evidence: event.evidence } : {}),
      ...(event.basis ? { basis: event.basis } : {}),
    })),
  };
}

/**
 * One search box over units, shutoffs, assets and history.
 * @param {any} place
 * @param {string} query
 */
export function searchPlace(place, query) {
  const wanted = tokens(query);
  if (wanted.length === 0) {
    throw new PlaceQueryError('empty-query', 'Say what to search for, for example "sump pump" or "red handle".');
  }
  // A word in the title counts double, so "sump pump" finds the sump pump
  // before the electrical main whose steps happen to mention it.
  const entries = [
    ...place.units.map((unit) => ({ kind: 'unit', id: unit, title: `Unit ${unit}`, status: null, text: `unit ${unit}` })),
    ...place.shutoffs.map((shutoff) => ({
      kind: 'shutoff', id: shutoff.id, title: shutoff.label, status: shutoff.location.status,
      text: [shutoff.label, shutoff.utility, 'shutoff valve', shutoff.location.value, ...(shutoff.steps || [])].join(' '),
      snippet: shutoff.location.value || `Location unknown. ${shutoff.location.next}`,
    })),
    ...place.assets.map((asset) => ({
      kind: 'asset', id: asset.id, title: asset.name, status: asset.location.status,
      text: [asset.type, asset.name, ...(asset.aliases || []), asset.location.value, ...Object.values(asset.facts || {}).map((fact) => fact.value)].join(' '),
      snippet: asset.location.value || `Location unknown. ${asset.location.next}`,
    })),
    ...(place.history || []).map((event) => ({
      kind: 'event', id: event.id, title: `${event.at}: ${event.what}`, status: event.status,
      text: [event.what, event.by, event.unit].join(' '), snippet: `${event.what} (${event.by})`,
    })),
  ];
  const results = entries
    .map((entry) => {
      const title = new Set(tokens(entry.title));
      const body = new Set(tokens(entry.text));
      return { entry, score: wanted.reduce((sum, word) => sum + (title.has(word) ? 2 : 0) + (body.has(word) ? 1 : 0), 0) };
    })
    .filter((item) => item.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, QUERY_LIMITS.search)
    .map(({ entry }) => ({ kind: entry.kind, id: entry.id, title: entry.title, status: entry.status, snippet: entry.snippet || entry.title }));
  return { query: String(query), results };
}

/**
 * The overview an assistant reads first: who to call, how fresh the record
 * is, and how much of it is observed rather than estimated or missing.
 * @param {any} place
 */
export function describePlace(place) {
  const lastWalk = [...(place.walks || [])].sort((a, b) => b.at.localeCompare(a.at))[0] || null;
  return {
    place: {
      id: place.id,
      name: place.name,
      kind: place.kind,
      address: place.address,
      demo: Boolean(place.demo),
      disclaimer: place.disclaimer || null,
      floors: place.floors,
      units: [...place.units],
    },
    contacts: place.contacts.map((contact) => ({ ...contact })),
    emergency: place.emergency,
    lastWalk: lastWalk ? { ...lastWalk } : null,
    coverage: coverage(place),
    labels: { ...FACT_LABELS },
  };
}
