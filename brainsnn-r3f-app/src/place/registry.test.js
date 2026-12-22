import { describe, expect, it } from '../test/tinyVitest.js';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { DEMO_PACKET } from './demoPacket.js';
import { DEMO_PLACE } from './demoPlace.js';
import { describePacket } from './packetRecord.js';
import { coverage } from './placeRecord.js';
import { BAD_ID, RECORD_ID, REGISTRY_ROUTE, createRegistry } from './registry.js';
import { testBuilding } from './testBuilding.js';
import { testPacket } from './testPacket.js';
import { NOT_LISTED, VERIFICATION_CRITERIA, checkPacket } from './verifiedRecord.js';
import { BAD_ID as FORM_BAD_ID, RECORD_ID as FORM_RECORD_ID, lookupView } from '../../public/connect/connect-page.mjs';

const registry = createRegistry({ places: [DEMO_PLACE], packets: [DEMO_PACKET] });

/** A response that remembers what the handler set on it. */
function fakeResponse() {
  const res = {
    code: 0,
    /** @type {Record<string, string>} */ headers: {},
    /** @type {any} */ body: undefined,
    set(/** @type {string} */ name, /** @type {string} */ value) { res.headers[name] = value; return res; },
    status(/** @type {number} */ code) { res.code = code; return res; },
    json(/** @type {any} */ body) { res.body = body; return res; },
  };
  return res;
}

/** @param {() => unknown} make @param {string} text */
function refuses(make, text) {
  let message = '';
  try { make(); } catch (error) { message = String(/** @type {Error} */ (error).message); }
  if (!message.includes(text)) throw new Error(`expected a refusal containing "${text}", got "${message}"`);
}

describe('Public registry', () => {
  it('lists only the records it is given', () => {
    expect(REGISTRY_ROUTE).toBe('/api/registry/:id');
    expect(registry.ids()).toEqual([DEMO_PLACE.id, DEMO_PACKET.id]);
    expect(createRegistry().ids()).toEqual([]);
    expect(createRegistry().lookup(DEMO_PACKET.id).code).toBe(404);
  });

  it('answers a packet with its Verified check and the counts behind it', () => {
    const { code, body } = registry.lookup(DEMO_PACKET.id);
    const check = checkPacket(DEMO_PACKET, DEMO_PLACE);
    const { counts } = describePacket(DEMO_PACKET);
    expect(code).toBe(200);
    expect(body.listed).toBe(true);
    expect(body.kind).toBe('packet');
    expect(body.status).toBe('demo');
    expect(body.name).toBe('Demo');
    expect(body.criteria).toEqual(check.criteria);
    expect(body.version).toBe(check.version);
    expect(body.labels).toEqual({ observed: counts.observed, estimated: counts.estimated, unknown: counts.unknown });
    expect(body.approvals).toEqual({ approved: 2, pending: 1, declined: 0 });
    expect(body.review).toEqual({ status: 'not-reviewed', by: null, at: null });
    expect(body.placeId).toBe(DEMO_PLACE.id);
    expect(body.demo).toBe(true);
    expect(body.disclaimer).toBe(DEMO_PACKET.disclaimer);
    expect(body.revocation).toBe(null);
  });

  it('answers a building with its fact labels, and says the criteria do not verify buildings', () => {
    const { code, body } = registry.lookup(DEMO_PLACE.id);
    expect(code).toBe(200);
    expect(body.kind).toBe('place');
    expect(body.status).toBe('demo');
    expect(body.labels).toEqual(coverage(DEMO_PLACE));
    expect(String(body.note)).toContain('not verified as a whole');
    expect(body.revocation).toBe(null);
  });

  it('lists a real, complete, reviewed packet as unverified, with photo credentials the one gap', () => {
    const packet = testPacket();
    const { body } = createRegistry({ places: [testBuilding()], packets: [packet] }).lookup(packet.id);
    expect(body.status).toBe('unverified');
    expect(body.name).toBe('Unverified');
    expect(body.criteria.filter((/** @type {any} */ criterion) => !criterion.met).map((/** @type {any} */ criterion) => criterion.id)).toEqual(['credentials']);
    expect(body.approvals).toEqual({ approved: 3, pending: 0, declined: 0 });
    expect(body.review).toEqual({ status: 'reviewed', by: 'Independent estimator', at: '2026-12-20' });
    expect(body.demo).toBe(false);
    expect(body.disclaimer).toBe(null);
  });

  it('says when a packet was listed without its building', () => {
    const packet = testPacket();
    const { body } = createRegistry({ packets: [packet] }).lookup(packet.id);
    expect(body.criteria[0].detail).toBe('Passes. The building checks did not run: its building record was not given.');
  });

  it('answers an id it does not list as not listed', () => {
    const { code, body } = registry.lookup('no-such-record');
    expect(code).toBe(404);
    expect(body).toEqual({ id: 'no-such-record', listed: false, status: 'not-listed', name: NOT_LISTED.name, text: NOT_LISTED.text });
    expect(registry.lookup('x'.repeat(100)).code).toBe(404);
  });

  it('never reads the private building store, so a private building answers like an unknown id', () => {
    const source = readFileSync(fileURLToPath(new URL('./registry.js', import.meta.url)), 'utf8');
    expect([...source.matchAll(/from '([^']+)'/g)].map((match) => match[1])).toEqual(['./packetRecord.js', './placeRecord.js', './verifiedRecord.js']);
    const privateId = testBuilding().id;
    const known = registry.lookup(privateId);
    const unknown = registry.lookup('no-such-record');
    expect(known.code).toBe(unknown.code);
    expect({ ...known.body, id: '' }).toEqual({ ...unknown.body, id: '' });
  });

  it('refuses ids that do not fit the id rule', () => {
    for (const id of ['', '../x', 'a b', 'a/b', '.hidden', '-dash', 'é', 'x'.repeat(101), undefined, null]) {
      expect(registry.lookup(id)).toEqual({ code: 400, body: { error: BAD_ID } });
    }
  });

  it('refuses to list a record that fails its check, or an id twice', () => {
    refuses(() => createRegistry({ places: [DEMO_PLACE, DEMO_PLACE] }), 'listed twice');
    refuses(() => createRegistry({ places: [DEMO_PLACE], packets: [{ ...DEMO_PACKET, id: DEMO_PLACE.id }] }), 'listed twice');
    refuses(() => createRegistry({ packets: [{ ...DEMO_PACKET, readings: 'none' }] }), 'cannot be listed');
    refuses(() => createRegistry({ places: [{ ...DEMO_PLACE, shutoffs: 'none' }] }), 'cannot be listed');
    refuses(() => createRegistry({ places: [DEMO_PLACE], packets: [{ ...testPacket(), placeId: DEMO_PLACE.id, units: ['9Z'] }] }), 'cannot be listed');
  });

  it('serves lookups with no caching, and hands out copies', () => {
    const res = fakeResponse();
    registry.handle({ params: { id: DEMO_PACKET.id } }, res);
    expect(res.code).toBe(200);
    expect(res.headers['Cache-Control']).toBe('no-cache');
    expect(res.body.id).toBe(DEMO_PACKET.id);
    res.body.status = 'verified';
    res.body.criteria[0].met = false;
    const again = registry.lookup(DEMO_PACKET.id).body;
    expect(again.status).toBe('demo');
    expect(again.criteria[0].met).toBe(true);
    for (const [req, code] of /** @type {const} */ ([[{ params: { id: '../etc' } }, 400], [{}, 400], [{ params: { id: 'nope' } }, 404]])) {
      const reply = fakeResponse();
      registry.handle(req, reply);
      expect(reply.code).toBe(code);
      expect(reply.headers['Cache-Control']).toBe('no-cache');
    }
  });

  it('gives the lookup form an answer to show for every kind of reply', () => {
    const packet = lookupView(registry.lookup(DEMO_PACKET.id).body);
    expect(packet.status).toBe('demo');
    expect(packet.title).toBe(DEMO_PACKET.title);
    expect(packet.lines.map((line) => line.label)).toEqual(['Status', 'Note', ...VERIFICATION_CRITERIA.map((criterion) => criterion.name), 'Approvals', 'Estimator review', 'Fact labels', 'Revocation', 'Criteria version']);
    expect(packet.lines.find((line) => line.label === 'Photos signed at capture')?.text).toBe('Not met. Not checked: reading photo credentials is not built yet.');
    const place = lookupView(registry.lookup(DEMO_PLACE.id).body);
    expect(place.lines.map((line) => line.label)).toEqual(['Status', 'Note', 'Criteria', 'Fact labels', 'Revocation', 'Criteria version']);
    expect(lookupView(registry.lookup('nope').body)).toEqual({ status: 'not-listed', name: NOT_LISTED.name, title: 'nope', lines: [{ label: 'Status', text: NOT_LISTED.text }] });
    const bad = lookupView(registry.lookup('../x').body);
    expect(bad.status).toBe('error');
    expect(bad.lines[0].text).toBe(BAD_ID);
    for (const reply of [null, undefined, '<html>', 42]) expect(lookupView(reply).status).toBe('error');
  });

  it('gives the form the same id rule, so an id it sends is one the registry reads', () => {
    expect(String(FORM_RECORD_ID)).toBe(String(RECORD_ID));
    expect(FORM_BAD_ID).toBe(BAD_ID);
  });

  it('says who answered when a lookup did not reach the registry, and never reads that as Not listed', () => {
    const say = (/** @type {any} */ data, /** @type {number} */ status) => {
      const view = lookupView(data, status);
      expect(view.status).toBe('error');
      return view.lines[0].text;
    };
    // A company filter or a Wi-Fi sign-in page, as an error page and as a page that says OK.
    expect(say(null, 403)).toContain('did not come from the registry (HTTP 403)');
    expect(say(null, 200)).toContain('did not come from the registry (HTTP 200)');
    // The host's own JSON while the site is down.
    expect(say({ status: 'error', code: 502, message: 'Application failed to respond' }, 502)).toBe('The registry did not answer. Try again in a moment.');
    expect(say(null, 500)).toBe('The registry did not answer. Try again in a moment.');
    expect(say({ error: 'Too many requests' }, 429)).toBe('Too many lookups from this network. Wait a minute and try again.');
  });
});
