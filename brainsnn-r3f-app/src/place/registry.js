/**
 * The public registry: what anyone can look up by id at /api/registry/:id.
 *
 * It lists only the records it is given when it is made. server.ts gives it
 * the made-up Maple Court building and its water-loss packet, because no real
 * owner has published a record. It never reads the private building store, so
 * an id that only a private link can reach answers exactly like an id that does
 * not exist: not listed.
 *
 * A packet's entry is the Verified check (verified-record.mjs) plus counts a
 * reader needs to judge it: fact labels, approvals, the estimator review and any
 * revocation. A packet listed without its building is checked on its own, and
 * its first criterion says the building checks did not run.
 *
 * A building's entry says it is listed and how its facts are labelled; criteria
 * version 0.1 verify packets, not whole buildings.
 */
import { APPROVAL_STATUSES, describePacket, validatePacket } from './packetRecord.js';
import { coverage, validatePlace } from './placeRecord.js';
import { NOT_LISTED, VERIFICATION_STATUSES, VERIFICATION_VERSION, checkPacket } from './verifiedRecord.js';

export const REGISTRY_ROUTE = '/api/registry/:id';

/**
 * Letters, digits, dots, dashes and underscores; every place and packet id fits.
 * The lookup form checks the same rule before it sends (connect-page.mjs);
 * registry.test.js holds the two together.
 */
export const RECORD_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/;

export const BAD_ID = 'An id is 1 to 100 letters, digits, dots, dashes or underscores, and starts with a letter or digit.';

/** @param {any} packet @param {any} place */
function packetEntry(packet, place) {
  const check = checkPacket(packet, place);
  const { counts } = describePacket(packet);
  const status = VERIFICATION_STATUSES[check.status];
  return {
    id: packet.id,
    listed: true,
    kind: 'packet',
    title: packet.title,
    placeId: packet.placeId,
    demo: packet.demo === true,
    disclaimer: packet.disclaimer ?? null,
    status: check.status,
    name: status.name,
    text: status.text,
    version: check.version,
    criteria: check.criteria,
    labels: { observed: counts.observed, estimated: counts.estimated, unknown: counts.unknown },
    approvals: Object.fromEntries(APPROVAL_STATUSES.map((name) => [name, packet.approvals.filter((/** @type {any} */ approval) => approval.status === name).length])),
    review: { status: packet.review.status, by: packet.review.by ?? null, at: packet.review.at ?? null },
    revocation: null,
  };
}

/** @param {any} place */
function placeEntry(place) {
  const status = place.demo === true ? 'demo' : 'unverified';
  return {
    id: place.id,
    listed: true,
    kind: 'place',
    title: place.name,
    demo: place.demo === true,
    disclaimer: place.disclaimer ?? null,
    status,
    name: VERIFICATION_STATUSES[status].name,
    text: VERIFICATION_STATUSES[status].text,
    version: VERIFICATION_VERSION,
    note: `Criteria version ${VERIFICATION_VERSION} verify water-loss packets. A building record is labelled fact by fact, but not verified as a whole.`,
    labels: coverage(place),
    revocation: null,
  };
}

/**
 * @param {{ places?: any[], packets?: any[] }} records the records to list, and nothing else
 */
export function createRegistry({ places = [], packets = [] } = {}) {
  /** @type {Map<string, () => Record<string, unknown>>} */
  const entries = new Map();
  /** @param {string} id @param {() => Record<string, unknown>} entry */
  const list = (id, entry) => {
    if (!RECORD_ID.test(String(id))) throw new Error(`Registry id "${id}" does not fit the id rule.`);
    if (entries.has(id)) throw new Error(`Registry id "${id}" is listed twice.`);
    entries.set(id, entry);
  };
  for (const place of places) {
    const problems = validatePlace(place);
    if (problems.length) throw new Error(`Place ${place?.id} cannot be listed: ${problems[0]}`);
    const entry = placeEntry(place);
    list(place.id, () => entry);
  }
  for (const packet of packets) {
    const place = places.find((item) => item.id === packet?.placeId);
    const problems = validatePacket(packet, place);
    if (problems.length) throw new Error(`Packet ${packet?.id} cannot be listed: ${problems[0]}`);
    const entry = packetEntry(packet, place);
    list(packet.id, () => entry);
  }

  /**
   * @param {unknown} rawId
   * @returns {{ code: 200 | 400 | 404, body: Record<string, unknown> }}
   */
  function lookup(rawId) {
    const id = String(rawId ?? '');
    if (!RECORD_ID.test(id)) return { code: 400, body: { error: BAD_ID } };
    const entry = entries.get(id);
    if (!entry) return { code: 404, body: { id, listed: false, status: 'not-listed', name: NOT_LISTED.name, text: NOT_LISTED.text } };
    return { code: 200, body: structuredClone(entry()) };
  }

  return {
    ids: () => [...entries.keys()],
    lookup,
    /** Express handler for REGISTRY_ROUTE. @param {{ params?: Record<string, string> }} req @param {any} res */
    handle(req, res) {
      const { code, body } = lookup(req.params?.id);
      res.set('Cache-Control', 'no-cache');
      res.status(code).json(body);
    },
  };
}
