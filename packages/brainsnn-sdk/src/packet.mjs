// SPDX-License-Identifier: MIT
// Copyright 2026 XIO AI Solutions
import {
  PACKET_SCHEMA,
  PACKET_KINDS,
  MEASURE_METHODS,
  APPROVAL_STATUSES,
  EVIDENCE_STATUSES,
  REVIEW_STATUSES,
  LOSS_FACTS,
  LOSS_LABELS,
  AFFECTED_PARTS,
  PACKET_LIMITS,
  validatePacket,
  openItems,
  describePacket,
  blankPacket,
} from '../engine/packet-record.mjs';

export {
  PACKET_SCHEMA,
  PACKET_KINDS,
  MEASURE_METHODS,
  APPROVAL_STATUSES,
  EVIDENCE_STATUSES,
  REVIEW_STATUSES,
  LOSS_FACTS,
  LOSS_LABELS,
  AFFECTED_PARTS,
  PACKET_LIMITS,
  validatePacket,
  openItems,
  describePacket,
  blankPacket,
};

/**
 * Create a new xio.packet.v0 water-loss evidence packet.
 * Starts from blankPacket() so required schema fields and unknown-fact defaults
 * are always present, then merges any supplied fields.
 */
export function createPacket(options = {}) {
  const base = blankPacket({
    placeId: options.placeId ?? 'your-building-id',
    id: options.id ?? 'new-water-loss',
  });

  if (options.title !== undefined) base.title = options.title;
  if (options.timezone !== undefined) base.timezone = options.timezone;
  if (Array.isArray(options.units)) base.units = [...options.units];
  if (typeof options.demo === 'boolean') base.demo = options.demo;
  if (options.disclaimer !== undefined) base.disclaimer = options.disclaimer;
  if (options.loss && typeof options.loss === 'object') {
    base.loss = { ...base.loss, ...options.loss };
  }
  if (Array.isArray(options.rooms)) base.rooms = structuredClone(options.rooms);
  if (Array.isArray(options.readings)) base.readings = structuredClone(options.readings);
  if (Array.isArray(options.equipment)) base.equipment = structuredClone(options.equipment);
  if (Array.isArray(options.timeline)) base.timeline = structuredClone(options.timeline);
  if (Array.isArray(options.approvals)) base.approvals = structuredClone(options.approvals);
  if (Array.isArray(options.evidence)) base.evidence = structuredClone(options.evidence);
  if (options.review && typeof options.review === 'object') {
    base.review = { ...base.review, ...options.review };
  }

  return base;
}

/**
 * Validate a packet against xio.packet.v0 rules (and optional place record).
 */
export function validatePacketRecord(packet, place) {
  const errors = validatePacket(packet, place);
  return {
    valid: errors.length === 0,
    schema: PACKET_SCHEMA,
    errors,
  };
}

function parseReadingTime(at) {
  const s = String(at ?? '');
  if (!s) return null;
  const t = /(Z|[+-]\d\d:?\d\d)$/.test(s)
    ? Date.parse(s)
    : Date.parse((s.length === 10 ? s + 'T00:00' : s) + 'Z');
  return Number.isFinite(t) ? t : null;
}

/**
 * Find gaps between consecutive moisture readings at the same (roomId, spot)
 * that exceed maxGapHours (default: 48 hours).
 */
export function findMoistureReadingGaps(packet, { maxGapHours = 48 } = {}) {
  const rooms = Array.isArray(packet?.rooms) ? packet.rooms : [];
  const roomName = new Map(rooms.map((r) => [r.id, r.name || r.id]));
  const readings = Array.isArray(packet?.readings) ? packet.readings : [];

  const bySpot = new Map();
  for (const reading of readings) {
    const t = parseReadingTime(reading?.at);
    if (t === null) continue;
    const key = `${reading.roomId}|${reading.spot}`;
    if (!bySpot.has(key)) bySpot.set(key, []);
    bySpot.get(key).push({ reading, t });
  }

  const gaps = [];
  for (const list of bySpot.values()) {
    list.sort((a, b) => a.t - b.t);
    for (let i = 1; i < list.length; i++) {
      const hours = Math.round((list[i].t - list[i - 1].t) / 3600000);
      if (list[i].t - list[i - 1].t > maxGapHours * 3600000) {
        const prev = list[i - 1].reading;
        const curr = list[i].reading;
        gaps.push({
          section: 'readings',
          id: `${curr.id}.gap`,
          roomId: curr.roomId,
          roomName: roomName.get(curr.roomId) || curr.roomId,
          spot: curr.spot,
          from: prev.at,
          to: curr.at,
          hours,
          thresholdHours: maxGapHours,
          text: `${roomName.get(curr.roomId) || curr.roomId}, ${curr.spot}: ${hours} hours between readings (${prev.at} to ${curr.at}). Threshold is ${maxGapHours} hours.`,
          next: 'Add any readings taken in between, or note why monitoring paused.',
        });
      }
    }
  }
  return gaps;
}

/**
 * List all documentation gaps in a packet, including open items from the
 * xio.packet.v0 engine and explicit moisture-reading gaps over maxGapHours.
 */
export function listDocumentationGaps(packet, { maxGapHours = 48 } = {}) {
  const engineItems = openItems(packet);
  const moistureReadingGaps = findMoistureReadingGaps(packet, { maxGapHours });

  let items = engineItems;
  if (maxGapHours !== 48) {
    const withoutDefaultGaps = engineItems.filter((item) => !(item.section === 'readings' && String(item.id).endsWith('.gap')));
    items = [
      ...withoutDefaultGaps,
      ...moistureReadingGaps.map((g) => ({
        section: g.section,
        id: g.id,
        text: g.text,
        next: g.next,
      })),
    ];
  }

  const bySection = {};
  for (const item of items) {
    if (!bySection[item.section]) bySection[item.section] = [];
    bySection[item.section].push(item);
  }

  return {
    total: items.length,
    items,
    moistureReadingGaps,
    bySection,
  };
}
