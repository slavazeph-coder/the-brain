import { PACKET_SCHEMA } from './packetRecord.js';
import { DEMO_PLACE } from './demoPlace.js';

/**
 * A made-up water loss at Maple Court, the made-up demo building, as a packet.
 *
 * It follows from the building record. 4B's own valves were never recorded
 * (4B was not walked), so the on-call technician closed the B-stack riser and
 * four units lost water overnight. With 4B's valves on the record, one unit
 * would have.
 *
 * It is deliberately unfinished, because a packet three days into drying is:
 * the wet ceiling area is estimated from a photo, the ceiling is not yet dry,
 * the dehumidifier is still running, the ceiling repair waits for the owner,
 * nothing in 4B was measured, and no estimator has reviewed it. Those gaps are
 * what the open-items list and the example prompts are for.
 */

const TECH = 'Restoration technician';
const ON_CALL = 'On-call maintenance';
const PLUMBER = 'Plumbing contractor';
const photo = (day, n) => `photo:loss-${day}/${String(n).padStart(3, '0')}`;
const READ = { meter: 'Pin-type moisture meter', scale: 'drywall reference scale', material: 'Drywall', dryStandard: 14, by: TECH, status: 'observed' };

/** @template T @param {T} value @returns {T} */
function deepFreeze(value) {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const child of Object.values(value)) deepFreeze(child);
  }
  return value;
}

/** @param {string} id @param {string} spot @param {string} at @param {number} value @param {string} evidence */
const reading = (id, spot, at, value, evidence) => ({ id, roomId: 'rm-3b-kitchen', spot, at, value, evidence, ...READ });

export const DEMO_PACKET = deepFreeze({
  schema: PACKET_SCHEMA,
  kind: 'water-loss',
  id: 'demo-maple-court-loss-2026-12-15',
  placeId: DEMO_PLACE.id,
  demo: true,
  disclaimer: 'Maple Court and this water loss are made up. Every reading, photo name, approval and amount is fictional. It shows what a packet holds. It is not a real claim, and no estimator has reviewed it.',
  title: 'Water through the 3B kitchen ceiling',
  timezone: 'Local time at the building',
  units: ['3B', '4B'],
  loss: {
    reported: { value: 'December 15, 2026 at 21:25, by the tenant in 3B, by phone to the on-call line.', status: 'observed', by: ON_CALL, at: '2026-12-15', evidence: 'on-call log, 21:25' },
    source: { value: 'Failed compression fitting on the cold supply under the 4B kitchen sink.', status: 'observed', by: PLUMBER, at: '2026-12-16', evidence: photo('2026-12-16', 11) },
    category: { value: 'Category 1 (clean water from a supply line).', status: 'estimated', by: TECH, at: '2026-12-16', basis: 'Set on site by the technician from the source, a pressurized cold supply line. Not lab-tested.' },
    class: { value: 'Class 2.', status: 'estimated', by: TECH, at: '2026-12-16', basis: 'Set on site by the technician: wet ceiling drywall and walls wet to 14 inches in one room.' },
    stopped: { value: 'December 15, 2026 at 21:40: the B-stack riser valve was closed in the basement. 1B, 2B, 3B and 4B had no water until 08:25 the next morning.', status: 'observed', by: ON_CALL, at: '2026-12-15', evidence: photo('2026-12-15', 4) },
    shutoffId: 'sh-riser-b',
  },
  rooms: [
    {
      id: 'rm-3b-kitchen',
      unit: '3B',
      name: 'Kitchen',
      size: { value: '11 ft 2 in by 9 ft 6 in, ceiling 8 ft.', status: 'observed', by: TECH, at: '2026-12-16', evidence: photo('2026-12-16', 21), method: 'tape', tolerance: '±1/4 in' },
      affected: {
        ceiling: { value: 'About 32 sq ft of stained, wet drywall along the north wall.', status: 'estimated', by: TECH, at: '2026-12-16', basis: 'Outlined on photo loss-2026-12-15/002. Not measured.', method: 'photo-estimate' },
        walls: { value: 'Wet to 14 in above the floor along the north and east walls.', status: 'observed', by: TECH, at: '2026-12-16', evidence: photo('2026-12-16', 22), method: 'tape', tolerance: '±1/2 in' },
        floor: { value: 'Vinyl plank wet along the north wall; water was extracted the first night.', status: 'observed', by: ON_CALL, at: '2026-12-15', evidence: photo('2026-12-15', 3) },
      },
      materials: ['Drywall ceiling', 'Drywall walls', 'Vinyl plank floor'],
    },
    {
      id: 'rm-4b-kitchen',
      unit: '4B',
      name: 'Kitchen',
      size: { value: null, status: 'unknown', next: '4B was entered only to fix the leak. Measure the kitchen at the next visit, with the tenant\'s permission.' },
      affected: {
        floor: { value: 'Floor of the sink cabinet wet; the particleboard has swollen.', status: 'observed', by: PLUMBER, at: '2026-12-16', evidence: photo('2026-12-16', 12) },
      },
      materials: ['Sink cabinet floor, particleboard'],
    },
  ],
  readings: [
    reading('rd-ceiling-1', 'Ceiling, center of the stain', '2026-12-16T08:40', 78, photo('2026-12-16', 25)),
    reading('rd-wall-1', 'North wall, 6 in above the floor', '2026-12-16T08:45', 64, photo('2026-12-16', 26)),
    reading('rd-ceiling-2', 'Ceiling, center of the stain', '2026-12-17T09:00', 52, photo('2026-12-17', 1)),
    reading('rd-wall-2', 'North wall, 6 in above the floor', '2026-12-17T09:02', 33, photo('2026-12-17', 2)),
    reading('rd-ceiling-3', 'Ceiling, center of the stain', '2026-12-18T09:10', 31, photo('2026-12-18', 1)),
    reading('rd-wall-3', 'North wall, 6 in above the floor', '2026-12-18T09:12', 18, photo('2026-12-18', 2)),
    reading('rd-ceiling-4', 'Ceiling, center of the stain', '2026-12-19T09:05', 19, photo('2026-12-19', 1)),
    reading('rd-wall-4', 'North wall, 6 in above the floor', '2026-12-19T09:07', 13, photo('2026-12-19', 2)),
  ],
  equipment: [
    { id: 'eq-air-movers', type: 'Air mover', count: 2, roomId: 'rm-3b-kitchen', placed: '2026-12-16T08:50', removed: '2026-12-19T09:20', status: 'observed', evidence: photo('2026-12-16', 23) },
    { id: 'eq-dehumidifier', type: 'Dehumidifier', count: 1, roomId: 'rm-3b-kitchen', placed: '2026-12-16T08:50', removed: null, status: 'observed', evidence: photo('2026-12-16', 24) },
  ],
  timeline: [
    { id: 'tl-call', at: '2026-12-15T21:25', what: 'The tenant in 3B called the on-call line: water dripping through the kitchen ceiling.', by: ON_CALL, status: 'observed', evidence: 'on-call log, 21:25' },
    { id: 'tl-arrive', at: '2026-12-15T21:38', what: 'On-call maintenance arrived at 3B and photographed the ceiling and floor.', by: ON_CALL, status: 'observed', evidence: photo('2026-12-15', 1) },
    { id: 'tl-riser', at: '2026-12-15T21:40', what: 'Closed the B-stack riser valve: the building record had no location for 4B\'s own valves. 1B, 2B, 3B and 4B lost water.', by: ON_CALL, status: 'observed', evidence: photo('2026-12-15', 4) },
    { id: 'tl-knock', at: '2026-12-15T21:55', what: 'No answer at 4B. Left a note on the door.', by: ON_CALL, status: 'observed', evidence: 'on-call log, 21:55' },
    { id: 'tl-extract', at: '2026-12-15T22:30', what: 'Extracted standing water from the 3B kitchen floor.', by: ON_CALL, status: 'estimated', basis: 'Written in the on-call log the next morning. No time was logged that night.' },
    { id: 'tl-plumber', at: '2026-12-16T07:50', what: 'The plumber entered 4B with the building manager and found a failed compression fitting under the kitchen sink.', by: PLUMBER, status: 'observed', evidence: photo('2026-12-16', 11) },
    { id: 'tl-repair', at: '2026-12-16T08:20', what: 'Fitting replaced. The B-stack riser was reopened at 08:25.', by: PLUMBER, status: 'observed', evidence: 'invoice P-2291 (photo)' },
    { id: 'tl-dry-standard', at: '2026-12-16T08:35', what: 'Dry standard of 14 taken on unaffected drywall in the 3B living room, same meter and scale.', by: TECH, status: 'observed', evidence: photo('2026-12-16', 27) },
    { id: 'tl-setup', at: '2026-12-16T08:50', what: 'First moisture readings taken at 08:40 and 08:45; then two air movers and a dehumidifier set in the 3B kitchen.', by: TECH, status: 'observed', evidence: photo('2026-12-16', 23) },
    { id: 'tl-walls-dry', at: '2026-12-19T09:20', what: 'Walls at the dry standard; air movers removed. The ceiling is not yet dry; the dehumidifier stays.', by: TECH, status: 'observed', evidence: photo('2026-12-19', 3) },
  ],
  approvals: [
    { id: 'ap-emergency', what: 'Emergency water mitigation in 3B', limit: 'up to $1,500', requestedBy: ON_CALL, status: 'approved', decidedBy: 'Building manager', at: '2026-12-15T22:10', evidence: 'on-call log, 22:10 (phone)' },
    { id: 'ap-plumbing', what: 'Repair the supply under the 4B kitchen sink', limit: 'up to $300', requestedBy: PLUMBER, status: 'approved', decidedBy: 'Building manager', at: '2026-12-16T07:45', evidence: 'text message, 07:45' },
    { id: 'ap-ceiling', what: 'Replace the stained ceiling drywall in the 3B kitchen and repaint', requestedBy: TECH, status: 'pending', next: 'The owner approves work over $1,000. Send the estimate once an estimator has reviewed this packet.' },
  ],
  evidence: [
    { id: 'ev-source', item: 'Source of loss', status: 'documented', have: [`${photo('2026-12-16', 11)}: the failed fitting`, 'invoice P-2291 (photo)'] },
    { id: 'ev-affected', item: 'Affected area, 3B kitchen', status: 'partial', have: [`${photo('2026-12-16', 22)}: walls wet to 14 in, by tape`], need: 'Measure the wet ceiling area. It is estimated from a photo.' },
    { id: 'ev-moisture-map', item: 'Moisture map', status: 'documented', have: ['First readings at the ceiling and the north wall, December 16', 'Dry standard of 14 on unaffected drywall'] },
    { id: 'ev-drying-log', item: 'Drying log', status: 'partial', have: ['Daily readings, December 16 to 19'], need: 'The ceiling read 19 on December 19, above the dry standard of 14. Keep daily readings until it reaches 14.' },
    { id: 'ev-equipment', item: 'Drying equipment', status: 'partial', have: [`${photo('2026-12-16', 23)}: placement`, `${photo('2026-12-19', 3)}: air movers out`], need: 'Record when the dehumidifier comes out, with the final readings.' },
    { id: 'ev-authorization', item: 'Authorization to work', status: 'documented', have: ['on-call log, 22:10: emergency mitigation up to $1,500', 'text message, 07:45: plumbing repair up to $300'] },
    { id: 'ev-4b-cabinet', item: '4B sink cabinet', status: 'missing', have: [], need: 'Nothing in 4B was measured or read. Read the cabinet floor and photograph it at the next visit.' },
  ],
  review: { status: 'not-reviewed', next: 'This example is made up. A real packet goes to the estimator who writes the estimate.' },
});
