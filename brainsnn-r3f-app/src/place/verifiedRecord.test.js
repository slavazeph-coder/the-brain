import { describe, expect, it } from '../test/tinyVitest.js';
import { DEMO_PACKET } from './demoPacket.js';
import { DEMO_PLACE } from './demoPlace.js';
import { openItems, validatePacket } from './packetRecord.js';
import { renderConnectDownloads } from './renderConnectPages.js';
import { testBuilding } from './testBuilding.js';
import { testPacket } from './testPacket.js';
import { NOT_LISTED, VERIFICATION_CRITERIA, VERIFICATION_STATUSES, VERIFICATION_VERSION, checkPacket } from './verifiedRecord.js';

const ALL = ['valid', 'real', 'complete', 'reviewed', 'credentials'];
/** @param {ReturnType<typeof checkPacket>} check @param {string} id */
const detail = (check, id) => check.criteria.find((criterion) => criterion.id === id)?.detail;

describe('verified record criteria v0.1', () => {
  it('checks five criteria in order, and only photo credentials cannot be checked yet', () => {
    expect(VERIFICATION_VERSION).toBe('0.1');
    expect(VERIFICATION_CRITERIA.map((criterion) => criterion.id)).toEqual(ALL);
    expect(VERIFICATION_CRITERIA.filter((criterion) => !criterion.checkable).map((criterion) => criterion.id)).toEqual(['credentials']);
    for (const criterion of VERIFICATION_CRITERIA) {
      expect(criterion.name.length > 0).toBe(true);
      expect(criterion.rule.length > 0).toBe(true);
    }
  });

  it('calls the Maple Court packet a demo and says what it lacks', () => {
    const check = checkPacket(DEMO_PACKET, DEMO_PLACE);
    expect(check.status).toBe('demo');
    expect(check.gaps).toEqual(['real', 'complete', 'reviewed', 'credentials']);
    expect(detail(check, 'valid')).toBe('Passes.');
    expect(detail(check, 'real')).toBe('Made up for the demo.');
    // The open list includes the review; the check counts it as its own criterion.
    expect(detail(check, 'complete')).toBe(`${openItems(DEMO_PACKET).length - 1} items are open.`);
    expect(detail(check, 'reviewed')).toBe('No estimator has reviewed it.');
  });

  it('leaves the blank packet unverified', () => {
    const blank = JSON.parse(renderConnectDownloads()[1].text);
    const check = checkPacket(blank);
    expect(check.status).toBe('unverified');
    expect(check.gaps).toEqual(['complete', 'reviewed', 'credentials']);
  });

  it('cannot verify even a real, complete, reviewed packet until photo credentials are checked', () => {
    const packet = testPacket();
    expect(validatePacket(packet, testBuilding())).toEqual([]);
    expect(openItems(packet)).toEqual([]);
    const check = checkPacket(packet, testBuilding());
    expect(check.status).toBe('unverified');
    expect(check.gaps).toEqual(['credentials']);
    expect(detail(check, 'valid')).toBe('Passes.');
    expect(detail(check, 'real')).toBe('Marked as a real loss.');
    expect(detail(check, 'complete')).toBe('Nothing is open.');
    expect(detail(check, 'reviewed')).toBe('Reviewed by Independent estimator on 2026-12-20.');
    expect(detail(check, 'credentials')).toBe('Not checked: reading photo credentials is not built yet.');
  });

  it('counts what is still open, the review aside', () => {
    const packet = testPacket();
    packet.equipment.find((/** @type {any} */ item) => item.id === 'eq-dehumidifier').removed = null;
    const check = checkPacket(packet, testBuilding());
    expect(detail(check, 'complete')).toBe('1 item is open.');
    expect(check.gaps).toEqual(['complete', 'credentials']);
  });

  it('counts an open item whose id happens to be review', () => {
    const packet = testPacket();
    const dehumidifier = packet.equipment.find((/** @type {any} */ item) => item.id === 'eq-dehumidifier');
    Object.assign(dehumidifier, { id: 'review', removed: null });
    expect(validatePacket(packet, testBuilding())).toEqual([]);
    const check = checkPacket(packet, testBuilding());
    expect(detail(check, 'complete')).toBe('1 item is open.');
    expect(check.gaps).toEqual(['complete', 'credentials']);
  });

  it('runs the building checks when given the building, and says when it was not', () => {
    const wrongBuilding = checkPacket(testPacket(), DEMO_PLACE);
    expect(wrongBuilding.status).toBe('unverified');
    expect(wrongBuilding.gaps).toEqual(ALL);
    expect(detail(wrongBuilding, 'valid')).toBe('1 problem, first: placeId must be demo-maple-court');
    expect(detail(checkPacket(testPacket()), 'valid')).toBe('Passes. The building checks did not run: its building record was not given.');
  });

  it('answers anything that is not a valid packet as unverified, without checking the rest', () => {
    for (const input of [null, undefined, 'packet', 42, [], {}, { ...testPacket(), readings: 'none' }]) {
      const check = checkPacket(input);
      expect(check.status).toBe('unverified');
      expect(check.gaps).toEqual(ALL);
      for (const id of ['real', 'complete', 'reviewed']) expect(detail(check, id)).toBe('Not checked: the packet does not pass the full check.');
    }
  });

  it('does not change the packet it checks', () => {
    const packet = testPacket();
    const before = JSON.stringify(packet);
    checkPacket(packet, testBuilding());
    expect(JSON.stringify(packet)).toBe(before);
  });

  it('describes records and evidence, never people', () => {
    expect(Object.keys(VERIFICATION_STATUSES)).toEqual(['verified', 'unverified', 'revoked', 'demo']);
    const words = [NOT_LISTED.name, NOT_LISTED.text, ...Object.values(VERIFICATION_STATUSES).flatMap((status) => [status.name, status.text]), ...VERIFICATION_CRITERIA.flatMap((criterion) => [criterion.name, criterion.rule])];
    for (const text of words) {
      expect(text.length > 0).toBe(true);
      if (/fraud|suspicious|dishonest|liar|cheat/i.test(text)) throw new Error(`"${text}" judges a person, not a record`);
    }
    expect(NOT_LISTED.text).toContain('private by default');
  });
});
