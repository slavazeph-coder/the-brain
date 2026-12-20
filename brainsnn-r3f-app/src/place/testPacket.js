import { DEMO_PACKET } from './demoPacket.js';

const TECH = 'Restoration technician';
const DAY = '2026-12-20';

/** An observed fact, as the technician records it on the final visit. */
const seen = (/** @type {string} */ value, /** @type {string} */ evidence, extra = {}) => ({ value, status: 'observed', by: TECH, at: DAY, evidence, ...extra });

/**
 * A real water-loss packet for tests of the Verified check and the registry:
 * the Maple Court demo loss filed against the test building (testBuilding.js),
 * marked real and closed out. Every fact is observed, every spot reads dry,
 * all equipment is out, every approval is decided, every evidence line is
 * documented and an estimator has reviewed it. Each call returns a fresh,
 * mutable copy. Not used by the app.
 * @param {Record<string, unknown>} [overrides]
 */
export function testPacket(overrides = {}) {
  const packet = /** @type {any} */ (structuredClone(DEMO_PACKET));
  delete packet.disclaimer;
  Object.assign(packet, { id: 'elm-street-12-loss-2026-12-15', placeId: 'elm-street-12', demo: false, title: 'Water through the 3B kitchen ceiling, test fixture' });

  packet.loss.category = seen('Category 1 (clean water from a supply line).', 'photo:loss-2026-12-16/011');
  packet.loss.class = seen('Class 2.', 'photo:loss-2026-12-16/022');
  const room = (/** @type {string} */ id) => packet.rooms.find((/** @type {any} */ item) => item.id === id);
  room('rm-3b-kitchen').affected.ceiling = seen('31 sq ft of wet drywall along the north wall.', 'photo:loss-2026-12-20/004', { method: 'laser', tolerance: '±1 in' });
  room('rm-4b-kitchen').size = seen('10 ft by 8 ft 4 in, ceiling 8 ft.', 'photo:loss-2026-12-20/005', { method: 'tape', tolerance: '±1/4 in' });

  const ceiling = packet.readings.find((/** @type {any} */ reading) => reading.id === 'rd-ceiling-4');
  packet.readings.push(
    { ...ceiling, id: 'rd-ceiling-5', at: `${DAY}T09:00`, value: 13, evidence: 'photo:loss-2026-12-20/001' },
    { ...ceiling, id: 'rd-4b-cabinet-1', roomId: 'rm-4b-kitchen', spot: 'Sink cabinet floor', material: 'Particleboard', at: `${DAY}T09:30`, value: 12, evidence: 'photo:loss-2026-12-20/006' },
  );
  for (const item of packet.equipment) if (item.removed === null) item.removed = `${DAY}T09:15`;

  for (const approval of packet.approvals) {
    if (approval.status !== 'pending') continue;
    Object.assign(approval, { status: 'approved', limit: 'up to $2,400', decidedBy: 'Owner', at: `${DAY}T10:00`, evidence: 'email, 10:00' });
    delete approval.next;
  }
  for (const line of packet.evidence) {
    if (line.status === 'documented') continue;
    line.status = 'documented';
    if (!line.have.length) line.have.push('photo:loss-2026-12-20/006: cabinet floor read at 12');
    delete line.need;
  }
  packet.review = { status: 'reviewed', by: 'Independent estimator', at: DAY };
  return Object.assign(packet, overrides);
}
