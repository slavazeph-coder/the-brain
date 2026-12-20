import { describe, expect, it } from '../test/tinyVitest.js';
import { DEMO_PACKET } from './demoPacket.js';
import { DEMO_PLACE } from './demoPlace.js';
import { LOSS_FACTS, blankPacket, describePacket, openItems, validatePacket } from './packetRecord.js';

/** A copy of the demo packet with one rule broken on purpose. */
function broken(change) {
  const packet = structuredClone(DEMO_PACKET);
  change(packet);
  return packet;
}

const byId = (list, id) => list.find((item) => item.id === id);

describe('the water-loss packet', () => {
  it('accepts the demo packet against its building and the blank packet on its own', () => {
    expect(validatePacket(DEMO_PACKET, DEMO_PLACE)).toEqual([]);
    expect(validatePacket(blankPacket())).toEqual([]);
    expect(Object.isFrozen(DEMO_PACKET.rooms[0].affected.ceiling)).toBe(true);
  });

  it('refuses what is not a packet at all', () => {
    expect(validatePacket(null)).toEqual(['a packet must be a JSON object']);
    expect(validatePacket([])).toEqual(['a packet must be a JSON object']);
  });

  it('keeps a photo estimate an estimate, and an unknown size unmeasured', () => {
    const observed = broken((p) => Object.assign(p.rooms[0].affected.ceiling, { status: 'observed', evidence: 'photo' }));
    expect(validatePacket(observed)).toContain('rooms[0].affected.ceiling: a photo estimate is estimated, not observed');
    const unmeasured = broken((p) => { p.rooms[1].size.method = 'laser'; });
    expect(validatePacket(unmeasured)).toContain('rooms[1].size: an unknown fact was not measured');
    const lossMethod = broken((p) => { p.loss.source.method = 'tape'; });
    expect(validatePacket(lossMethod)).toContain('loss.source: only a size or an extent says how it was measured');
  });

  it('refuses ids used twice and readings or equipment in rooms the packet does not have', () => {
    const twice = broken((p) => { p.readings[1].id = p.readings[0].id; });
    expect(validatePacket(twice)).toContain('readings[1]: id rd-ceiling-1 is used twice');
    const nowhere = broken((p) => { p.equipment[0].roomId = 'rm-attic'; });
    expect(validatePacket(nowhere)).toContain('equipment[0]: roomId must name a room in this packet');
  });

  it('refuses equipment removed before it was placed, and reads a bare date as the whole day', () => {
    const early = broken((p) => { p.equipment[0].removed = '2026-12-15'; });
    expect(validatePacket(early)).toContain('equipment[0]: removed before it was placed');
    const sameDay = broken((p) => { p.equipment[0].removed = '2026-12-16'; });
    expect(validatePacket(sameDay)).toEqual([]);
    const stillRunning = broken((p) => { delete p.equipment[1].removed; });
    expect(validatePacket(stillRunning)).toContain('equipment[1]: removed must be YYYY-MM-DD, YYYY-MM-DDTHH:MM or null while it is still running');
  });

  it('keeps approvals honest about who decided and what is still waiting', () => {
    const decided = broken((p) => { byId(p.approvals, 'ap-ceiling').decidedBy = 'Owner'; });
    expect(validatePacket(decided)).toContain('approvals[2]: a pending approval has not been decided');
    const unsupported = broken((p) => { delete byId(p.approvals, 'ap-emergency').evidence; });
    expect(validatePacket(unsupported)).toContain('approvals[0].evidence: must be text');
    const stalled = broken((p) => { delete byId(p.approvals, 'ap-ceiling').next; });
    expect(validatePacket(stalled)).toContain('approvals[2]: a pending approval needs a next step');
  });

  it('keeps each evidence line in step with what it has', () => {
    const empty = broken((p) => { byId(p.evidence, 'ev-source').have = []; });
    expect(validatePacket(empty)).toContain('evidence[0]: a documented line needs what documents it');
    const notMissing = broken((p) => { byId(p.evidence, 'ev-4b-cabinet').have = ['A photo']; });
    expect(validatePacket(notMissing)).toContain('evidence[6]: a missing line has nothing yet; call it partial');
    const noNeed = broken((p) => { delete byId(p.evidence, 'ev-affected').need; });
    expect(validatePacket(noNeed)).toContain('evidence[1].need: must be text');
  });

  it('names a reviewer only once someone has reviewed it', () => {
    const named = broken((p) => { p.review.by = 'Estimator'; });
    expect(validatePacket(named)).toContain('review: an unreviewed packet names no reviewer');
    const reviewed = broken((p) => { p.review = { status: 'reviewed', by: 'Estimator (fictional)', at: '2026-12-21', notes: 'Ceiling area measured.' }; });
    expect(validatePacket(reviewed)).toEqual([]);
    const loose = broken((p) => { p.review = { status: 'reviewed', by: 'Estimator', at: 'Monday' }; });
    expect(validatePacket(loose)).toContain('review.at must be YYYY-MM-DD');
  });

  it('requires a disclaimer on a made-up packet and checks it against the building it names', () => {
    expect(validatePacket(broken((p) => { delete p.disclaimer; }))).toContain('disclaimer: must be text');
    const elsewhere = broken((p) => { p.units = ['3B', '9Z']; p.loss.shutoffId = 'sh-nowhere'; });
    expect(validatePacket(elsewhere)).toEqual([]);
    expect(validatePacket(elsewhere, DEMO_PLACE)).toEqual([
      'units: 9Z is not a unit of Maple Court',
      'loss.shutoffId: sh-nowhere is not a shutoff of Maple Court',
    ]);
  });

  it('lists what is still open in the order the packet reads, each with a next step', () => {
    const open = openItems(DEMO_PACKET);
    expect(open.map((item) => item.id)).toEqual([
      'loss.category',
      'loss.class',
      'rm-3b-kitchen.affected.ceiling',
      'rm-4b-kitchen.size',
      'rd-ceiling-4',
      'eq-dehumidifier',
      'ap-ceiling',
      'ev-affected',
      'ev-drying-log',
      'ev-equipment',
      'ev-4b-cabinet',
      'review',
    ]);
    for (const item of open) expect(item.next.trim().length).toBeGreaterThan(0);
    const ceiling = byId(open, 'rm-3b-kitchen.affected.ceiling');
    expect(ceiling.text).toMatch(/estimate from a photo/);
    expect(ceiling.next).toMatch(/Measure it/);
    expect(byId(open, 'rd-ceiling-4').text).toMatch(/last reading 19 on 2026-12-19 at 09:05, above the dry standard of 14/);
    expect(byId(open, 'eq-dehumidifier').text).toBe('1 × Dehumidifier in 3B Kitchen since 2026-12-16 at 08:50, not recorded as removed.');
  });

  it('closes an item once the packet records it', () => {
    const done = broken((p) => {
      Object.assign(p.rooms[0].affected.ceiling, { status: 'observed', evidence: 'photo:loss-2026-12-20/001', method: 'laser' });
      delete p.rooms[0].affected.ceiling.basis;
      p.readings.push({ ...p.readings.at(-2), id: 'rd-ceiling-5', at: '2026-12-20T09:00', value: 14 });
      p.equipment[1].removed = '2026-12-20T09:30';
      byId(p.approvals, 'ap-ceiling').status = 'declined';
      Object.assign(byId(p.approvals, 'ap-ceiling'), { decidedBy: 'Owner', at: '2026-12-21', evidence: 'email, December 21' });
      p.review = { status: 'reviewed', by: 'Estimator (fictional)', at: '2026-12-21' };
    });
    expect(validatePacket(done, DEMO_PLACE)).toEqual([]);
    const ids = openItems(done).map((item) => item.id);
    for (const closed of ['rm-3b-kitchen.affected.ceiling', 'rd-ceiling-4', 'rd-ceiling-5', 'eq-dehumidifier', 'ap-ceiling', 'review']) {
      expect(ids.includes(closed)).toBe(false);
    }
  });

  it('serves only known fields, readings in time order, and counts each label', () => {
    const shuffled = broken((p) => {
      p.readings.reverse();
      p.readings[0].note = 'not part of the packet';
    });
    const described = describePacket(shuffled);
    expect(described.readings.map((reading) => reading.at)).toEqual([...DEMO_PACKET.readings.map((reading) => reading.at)].sort());
    expect(described.readings.some((reading) => 'note' in reading)).toBe(false);
    expect(described.counts).toEqual({ open: 12, observed: 7, estimated: 3, unknown: 1 });
    expect(described.loss.shutoffId).toBe('sh-riser-b');
    expect(described.packet.demo).toBe(true);
  });

  it('starts a blank packet with every loss fact unknown and the usual evidence missing', () => {
    const blank = blankPacket({ placeId: 'elm-street-12', id: 'loss-2027-01-04' });
    expect([blank.placeId, blank.id, blank.demo]).toEqual(['elm-street-12', 'loss-2027-01-04', false]);
    expect(LOSS_FACTS.every((name) => blank.loss[name].status === 'unknown' && blank.loss[name].value === null)).toBe(true);
    expect(blank.evidence.every((line) => line.status === 'missing' && line.have.length === 0)).toBe(true);
    // Five unknown loss facts, the unlinked shutoff, six evidence lines, the review.
    expect(openItems(blank)).toHaveLength(13);
  });
});
