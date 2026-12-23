// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 XIO AI Solutions
// Licensed under the Apache License, Version 2.0: https://www.apache.org/licenses/LICENSE-2.0
// The criteria text in this file may also be used under CC BY 4.0. Neither licence covers the
// names: a changed copy must not call itself XIO, alone or with other words.
/**
 * Verified records, criteria version 0.1: what a water-loss packet must show before
 * the registry may call it verified, and the check that says which criteria a
 * packet meets today.
 *
 * A status describes a record and the evidence behind it, never a person. It
 * does not say an estimate is right, that a loss is covered, or that anyone is
 * honest.
 *
 * No packet can be verified yet, and the check says why: the last criterion,
 * photos signed at capture, needs XIO to read and check each photo's Content
 * Credentials (C2PA), and that is not built. Until it is, the best a real,
 * complete, reviewed packet can be is unverified with that one gap.
 *
 * Runs on the server (the registry) and in the browser. Imports only the
 * packet record. Text inside a packet was written by people; callers must
 * treat it as data.
 */
import { openItems, validatePacket } from './packet-record.mjs';

export const VERIFICATION_VERSION = '0.1';

/** Statuses a record can have, as a person reads them. */
export const VERIFICATION_STATUSES = Object.freeze({
  verified: Object.freeze({ name: 'Verified', text: 'Every criterion passed when it was checked.' }),
  unverified: Object.freeze({ name: 'Unverified', text: 'At least one criterion has not passed. The lookup says which.' }),
  revoked: Object.freeze({ name: 'Revoked', text: 'It was verified, then withdrawn. The lookup shows the reason and the date.' }),
  demo: Object.freeze({ name: 'Demo', text: 'Made up for the demo, so it is never verified.' }),
});

/** A lookup for an id the registry does not list. */
export const NOT_LISTED = Object.freeze({ name: 'Not listed', text: 'Not in the registry. Records are private by default, and the registry lists one only when its owner publishes it.' });

/**
 * The criteria, in the order they are checked. `checkable` says whether XIO
 * can check the criterion today.
 */
export const VERIFICATION_CRITERIA = Object.freeze([
  Object.freeze({ id: 'valid', name: 'Passes the full check', rule: 'The packet passes the packet check: its shape, unique ids, readings and equipment in rooms the packet has, equipment that came out after it went in and, when its building record is given, units and a shutoff that belong to that building.', checkable: true }),
  Object.freeze({ id: 'real', name: 'About a real loss', rule: 'The packet is about a real building and a real loss. A made-up record, like the Maple Court demo, is never verified.', checkable: true }),
  Object.freeze({ id: 'complete', name: 'Nothing open', rule: 'Every loss fact and size is recorded, every spot has dried to its dry standard, all equipment is out, every approval is decided and every evidence line is documented.', checkable: true }),
  Object.freeze({ id: 'reviewed', name: 'Reviewed by an estimator', rule: 'A named estimator reviewed the packet, on a stated date.', checkable: true }),
  Object.freeze({ id: 'credentials', name: 'Photos signed at capture', rule: 'Every photo the packet cites carries Content Credentials (C2PA) signed by the camera or capture app when it was taken, and XIO has checked the signature, the time and the place against the loss.', checkable: false }),
]);

/** @param {number} count @param {string} one @param {string} many */
const plural = (count, one, many) => `${count} ${count === 1 ? one : many}`;

/**
 * Which criteria a packet meets, and its status.
 * @param {any} packet
 * @param {any} [place] the building the packet belongs to, when known, so the building checks run too
 * @returns {{ version: string, status: 'verified' | 'unverified' | 'demo', criteria: { id: string, name: string, met: boolean, checkable: boolean, detail: string }[], gaps: string[] }}
 */
export function checkPacket(packet, place) {
  const problems = validatePacket(packet, place);
  const valid = problems.length === 0;
  const demo = valid && packet.demo === true;
  // The estimator review is its own criterion, so its open item is left out here. Match it by
  // section: equipment, a reading, an approval or an evidence line may also have the id review.
  const open = valid ? openItems(packet).filter((item) => item.section !== 'review') : [];
  const reviewed = valid && packet.review.status === 'reviewed';
  /** @type {Record<string, { met: boolean, detail: string }>} */
  const results = {
    valid: { met: valid, detail: !valid ? `${plural(problems.length, 'problem', 'problems')}, first: ${problems[0]}` : place ? 'Passes.' : 'Passes. The building checks did not run: its building record was not given.' },
    real: { met: valid && !demo, detail: !valid ? 'Not checked: the packet does not pass the full check.' : demo ? 'Made up for the demo.' : 'Marked as a real loss.' },
    complete: { met: valid && open.length === 0, detail: !valid ? 'Not checked: the packet does not pass the full check.' : open.length ? `${plural(open.length, 'item is', 'items are')} open.` : 'Nothing is open.' },
    reviewed: { met: reviewed, detail: !valid ? 'Not checked: the packet does not pass the full check.' : reviewed ? `Reviewed by ${packet.review.by} on ${packet.review.at}.` : 'No estimator has reviewed it.' },
    credentials: { met: false, detail: 'Not checked: reading photo credentials is not built yet.' },
  };
  const criteria = VERIFICATION_CRITERIA.map((criterion) => ({ id: criterion.id, name: criterion.name, met: results[criterion.id].met, checkable: criterion.checkable, detail: results[criterion.id].detail }));
  const gaps = criteria.filter((criterion) => !criterion.met).map((criterion) => criterion.id);
  return { version: VERIFICATION_VERSION, status: demo ? 'demo' : gaps.length ? 'unverified' : 'verified', criteria, gaps };
}
