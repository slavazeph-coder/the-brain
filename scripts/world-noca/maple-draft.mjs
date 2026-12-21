import { createHash } from 'node:crypto';
import { DEMO_PACKET } from '../../brainsnn-r3f-app/src/place/demoPacket.js';
import { DEMO_PLACE } from '../../brainsnn-r3f-app/src/place/demoPlace.js';
import { describePacket, validatePacket } from '../../brainsnn-r3f-app/src/place/packetRecord.js';

export function digest(value) {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex');
}

// Deliberately takes no records or URLs from Grace, a page, or a user.
export function prepareMapleDraft() {
  if (validatePacket(DEMO_PACKET, DEMO_PLACE).length) throw new Error('Invalid Maple Court packet.');
  const { packet, rooms, review, counts } = describePacket(DEMO_PACKET);
  const kitchen = rooms.find(room => room.id === 'rm-3b-kitchen');
  const upstairs = rooms.find(room => room.id === 'rm-4b-kitchen');
  const ceiling = kitchen?.affected.ceiling;
  if (packet.demo !== true || packet.id !== 'demo-maple-court-loss-2026-12-15' ||
      packet.placeId !== 'demo-maple-court' || kitchen?.size.status !== 'observed' ||
      ceiling?.status !== 'estimated' || upstairs?.size.status !== 'unknown' ||
      upstairs.size.value !== null || review.status !== 'not-reviewed') {
    throw new Error('Maple Court fixture changed. Review the mapping before use.');
  }
  const { size } = kitchen;
  const plan = {
    owner: 'Grace', mode: 'dry-run', fictional: true, source: packet.id,
    sandbox: 'brainsnn-draft', url: 'http://127.0.0.1:8736/noca-draft.html',
    fields: {
      XioIncident: `Fictional Maple Court | ${packet.title}`,
      XioKitchen: `${size.status} (${size.method}, ${size.tolerance}) | ${size.value} ${size.evidence}`,
      XioCeiling: `${ceiling.status} (${ceiling.method}) | ${ceiling.value} ${ceiling.basis}`,
      XioUpstairs: `${upstairs.size.status} | ${upstairs.size.next}`,
      XioReview: `${review.status} | ${counts.open} open items. ${review.next}`,
    },
    submitted: false, measurementVerified: false, hardwareCommands: false,
  };
  return { ...plan, approvalDigest: digest(plan) };
}
