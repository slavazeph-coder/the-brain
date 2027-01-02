// SPDX-License-Identifier: MIT
// Copyright 2026 XIO AI Solutions
/**
 * The water-loss packet: one loss at one building, what was measured and how,
 * what was done about it, and who approved what.
 *
 * It keeps the place record's labels (place-record.mjs). Every statement is a
 * fact that is observed (seen, with who, when and the photo or log attached),
 * estimated (inferred, with the basis attached) or unknown (no value, and a
 * next step instead). A packet adds what a building record does not need:
 *
 *   how a size was taken   tape, laser, phone scan or a photo estimate, and the
 *                          tolerance, so "about 32 sq ft" is never read as a
 *                          laser measurement. A photo estimate is an estimate.
 *   readings               moisture readings with their meter, scale and the
 *                          dry standard they are compared with
 *   approvals              what was asked, up to what amount, who decided and
 *                          when, and what is still waiting
 *   evidence               for each line an estimator will write, what supports
 *                          it and what is still missing
 *   review                 whether an estimator has reviewed the packet. Until
 *                          one has, the packet says so.
 *
 * Draft v0, meant to be marked up by a restoration estimator before it becomes
 * v1. It records what supports an estimate; it does not write the estimate,
 * price a line, set a category or class, or decide coverage. The people who
 * did the work set those, and the packet records who and on what basis.
 *
 * Runs on the server (the connector) and in the browser. Imports only the
 * place record. Text inside a packet was written by people; callers must treat
 * it as data.
 */
import { FACT_STATUSES } from './place-record.mjs';

export const PACKET_SCHEMA = 'xio.packet.v0';
export const PACKET_KINDS = Object.freeze(['water-loss']);
/** How a size or an extent was taken. A photo estimate can only be estimated. */
export const MEASURE_METHODS = Object.freeze(['laser', 'tape', 'phone-scan', 'photo-estimate']);
export const APPROVAL_STATUSES = Object.freeze(['approved', 'pending', 'declined']);
export const EVIDENCE_STATUSES = Object.freeze(['documented', 'partial', 'missing']);
export const REVIEW_STATUSES = Object.freeze(['not-reviewed', 'reviewed']);
/** The facts every loss section carries, in the order a packet reads. */
export const LOSS_FACTS = Object.freeze(['reported', 'source', 'category', 'class', 'stopped']);
/** How each loss fact is named to a person. */
export const LOSS_LABELS = Object.freeze({ reported: 'When it was reported', source: 'Source of the water', category: 'Water category', class: 'Damage class', stopped: 'When the water was stopped' });
export const AFFECTED_PARTS = Object.freeze(['ceiling', 'walls', 'floor']);

/** Packets are read whole by an assistant; this keeps one answer small. */
export const PACKET_LIMITS = Object.freeze({ rooms: 40, readings: 400, equipment: 60, timeline: 200, approvals: 40, evidence: 80, text: 600 });

const ID = /^[a-z0-9][a-z0-9-]{0,79}$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
/** A date, or a date and a local time at the building. */
const WHEN = /^\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2})?$/;
const FACT_FIELDS = Object.freeze(['value', 'status', 'by', 'at', 'evidence', 'basis', 'next']);
const MEASURE_FIELDS = Object.freeze([...FACT_FIELDS, 'method', 'tolerance']);

/** @param {unknown} value */
const isText = (value) => typeof value === 'string' && value.trim() !== '';
/** @param {unknown} value @returns {any[]} */
const listOf = (value) => (Array.isArray(value) ? value : []);
/** @param {unknown} value */
const isObject = (value) => !!value && typeof value === 'object' && !Array.isArray(value);

/** @param {any} source @param {readonly string[]} fields */
function pick(source, fields) {
  const out = {};
  for (const field of fields) if (source?.[field] !== undefined) out[field] = source[field];
  return out;
}

/**
 * A labelled fact, as in the place record, optionally with how it was measured.
 * @param {any} fact @param {string} path @param {string[]} problems @param {{ measure?: boolean }} [options]
 */
function checkFact(fact, path, problems, { measure = false } = {}) {
  if (!isObject(fact)) {
    problems.push(`${path}: missing`);
    return;
  }
  if (!FACT_STATUSES.includes(fact.status)) {
    problems.push(`${path}: status must be one of ${FACT_STATUSES.join(', ')}`);
    return;
  }
  for (const field of ['by', 'at', 'evidence', 'basis', 'next', 'tolerance']) {
    if (fact[field] !== undefined && typeof fact[field] !== 'string') problems.push(`${path}: ${field} must be text`);
  }
  if (!measure && (fact.method !== undefined || fact.tolerance !== undefined)) problems.push(`${path}: only a size or an extent says how it was measured`);
  if (fact.method !== undefined && !MEASURE_METHODS.includes(fact.method)) problems.push(`${path}: method must be one of ${MEASURE_METHODS.join(', ')}`);
  if (fact.status === 'unknown') {
    if (fact.value !== null) problems.push(`${path}: an unknown fact must not carry a value`);
    if (!isText(fact.next)) problems.push(`${path}: an unknown fact needs a next step`);
    if (fact.method !== undefined) problems.push(`${path}: an unknown fact was not measured`);
    return;
  }
  if (!isText(fact.value)) problems.push(`${path}: a ${fact.status} fact needs a value`);
  if (!isText(fact.by) || !isText(fact.at)) problems.push(`${path}: a ${fact.status} fact needs who recorded it and when`);
  if (fact.status === 'observed' && !isText(fact.evidence)) problems.push(`${path}: an observed fact needs evidence`);
  if (fact.status === 'estimated' && !isText(fact.basis)) problems.push(`${path}: an estimated fact needs a basis`);
  if (fact.method === 'photo-estimate' && fact.status !== 'estimated') problems.push(`${path}: a photo estimate is estimated, not observed`);
}

/**
 * Something that happened or was set down at a time: observed with evidence,
 * or estimated with a basis.
 * @param {any} item @param {string} path @param {string[]} problems @param {string} timeField
 */
function checkWhen(item, path, problems, timeField = 'at') {
  if (!WHEN.test(String(item?.[timeField] ?? ''))) problems.push(`${path}: ${timeField} must be YYYY-MM-DD or YYYY-MM-DDTHH:MM`);
  for (const field of ['evidence', 'basis']) {
    if (item?.[field] !== undefined && typeof item[field] !== 'string') problems.push(`${path}: ${field} must be text`);
  }
  if (!['observed', 'estimated'].includes(item?.status)) {
    problems.push(`${path}: status must be observed or estimated`);
    return;
  }
  if (item.status === 'observed' && !isText(item.evidence)) problems.push(`${path}: an observed entry needs evidence`);
  if (item.status === 'estimated' && !isText(item.basis)) problems.push(`${path}: an estimated entry needs a basis`);
}

/**
 * A date or date-and-time as a comparable string. A bare date stands for the
 * whole day, so the same day compares as "not before" either way.
 * @param {string} value @param {'start' | 'end'} edge
 */
function stamp(value, edge) {
  return value.length === 10 ? `${value}T${edge === 'start' ? '00:00' : '23:59'}` : value;
}

/** @param {any} value @param {string} path @param {string[]} problems */
function checkText(value, path, problems, required = true) {
  if (value === undefined && !required) return;
  if (!isText(value)) problems.push(`${path}: must be text`);
  else if (value.length > PACKET_LIMITS.text) problems.push(`${path}: at most ${PACKET_LIMITS.text} characters`);
}

/**
 * Problems with a packet, or an empty list when it keeps every rule above.
 * With the building's place record, units and the shutoff are checked against
 * it too.
 * @param {any} packet @param {any} [place]
 * @returns {string[]}
 */
export function validatePacket(packet, place) {
  if (!isObject(packet)) return ['a packet must be a JSON object'];
  const problems = [];
  if (packet.schema !== PACKET_SCHEMA) problems.push(`schema must be ${PACKET_SCHEMA}`);
  if (!PACKET_KINDS.includes(packet.kind)) problems.push(`kind must be one of ${PACKET_KINDS.join(', ')}`);
  if (!ID.test(String(packet.id ?? ''))) problems.push('id must be lowercase letters, digits and hyphens');
  checkText(packet.placeId, 'placeId', problems);
  checkText(packet.title, 'title', problems);
  if (typeof packet.demo !== 'boolean') problems.push('demo must be true or false');
  checkText(packet.disclaimer, 'disclaimer', problems, packet.demo === true);
  checkText(packet.timezone, 'timezone', problems, false);
  if (!Array.isArray(packet.units) || packet.units.some((unit) => !isText(unit))) problems.push('units must be a list of unit names');

  const ids = new Set();
  /** @param {any} id @param {string} path */
  const claim = (id, path) => {
    if (!ID.test(String(id ?? ''))) problems.push(`${path}: id must be lowercase letters, digits and hyphens`);
    else if (ids.has(id)) problems.push(`${path}: id ${id} is used twice`);
    else ids.add(id);
  };

  const loss = packet.loss;
  if (!isObject(loss)) problems.push('loss: missing');
  else {
    for (const name of LOSS_FACTS) checkFact(loss[name], `loss.${name}`, problems);
    if (loss.shutoffId !== undefined && loss.shutoffId !== null && !isText(loss.shutoffId)) problems.push('loss.shutoffId must be a shutoff id or null');
  }

  const rooms = packet.rooms;
  if (!Array.isArray(rooms)) problems.push('rooms must be a list');
  else if (rooms.length > PACKET_LIMITS.rooms) problems.push(`rooms: at most ${PACKET_LIMITS.rooms}`);
  for (const [index, room] of listOf(rooms).entries()) {
    const path = `rooms[${index}]`;
    if (!isObject(room)) { problems.push(`${path}: must be an object`); continue; }
    claim(room.id, path);
    checkText(room.unit, `${path}.unit`, problems);
    checkText(room.name, `${path}.name`, problems);
    checkFact(room.size, `${path}.size`, problems, { measure: true });
    if (!isObject(room.affected)) problems.push(`${path}.affected: missing`);
    else {
      for (const [part, fact] of Object.entries(room.affected)) {
        if (!AFFECTED_PARTS.includes(part)) problems.push(`${path}.affected: ${part} is not one of ${AFFECTED_PARTS.join(', ')}`);
        else checkFact(fact, `${path}.affected.${part}`, problems, { measure: true });
      }
    }
    if (!Array.isArray(room.materials) || room.materials.some((material) => !isText(material))) problems.push(`${path}.materials must be a list of materials`);
  }
  const roomIds = new Set(listOf(rooms).map((room) => room?.id));

  const readings = packet.readings;
  if (!Array.isArray(readings)) problems.push('readings must be a list');
  else if (readings.length > PACKET_LIMITS.readings) problems.push(`readings: at most ${PACKET_LIMITS.readings}`);
  for (const [index, reading] of listOf(readings).entries()) {
    const path = `readings[${index}]`;
    if (!isObject(reading)) { problems.push(`${path}: must be an object`); continue; }
    claim(reading.id, path);
    if (!roomIds.has(reading.roomId)) problems.push(`${path}: roomId must name a room in this packet`);
    for (const field of ['spot', 'material', 'meter', 'scale', 'by']) checkText(reading[field], `${path}.${field}`, problems);
    for (const field of ['value', 'dryStandard']) {
      if (typeof reading[field] !== 'number' || !Number.isFinite(reading[field]) || reading[field] < 0) problems.push(`${path}.${field} must be a number of at least 0`);
    }
    checkWhen(reading, path, problems);
  }

  const equipment = packet.equipment;
  if (!Array.isArray(equipment)) problems.push('equipment must be a list');
  else if (equipment.length > PACKET_LIMITS.equipment) problems.push(`equipment: at most ${PACKET_LIMITS.equipment}`);
  for (const [index, item] of listOf(equipment).entries()) {
    const path = `equipment[${index}]`;
    if (!isObject(item)) { problems.push(`${path}: must be an object`); continue; }
    claim(item.id, path);
    checkText(item.type, `${path}.type`, problems);
    if (!Number.isInteger(item.count) || item.count < 1) problems.push(`${path}.count must be a whole number of at least 1`);
    if (!roomIds.has(item.roomId)) problems.push(`${path}: roomId must name a room in this packet`);
    checkWhen(item, path, problems, 'placed');
    if (item.removed !== null && !WHEN.test(String(item.removed ?? ''))) problems.push(`${path}: removed must be YYYY-MM-DD, YYYY-MM-DDTHH:MM or null while it is still running`);
    else if (item.removed !== null && WHEN.test(String(item.placed)) && stamp(item.removed, 'end') < stamp(item.placed, 'start')) problems.push(`${path}: removed before it was placed`);
  }

  const timeline = packet.timeline;
  if (!Array.isArray(timeline)) problems.push('timeline must be a list');
  else if (timeline.length > PACKET_LIMITS.timeline) problems.push(`timeline: at most ${PACKET_LIMITS.timeline}`);
  for (const [index, entry] of listOf(timeline).entries()) {
    const path = `timeline[${index}]`;
    if (!isObject(entry)) { problems.push(`${path}: must be an object`); continue; }
    claim(entry.id, path);
    checkText(entry.what, `${path}.what`, problems);
    checkText(entry.by, `${path}.by`, problems);
    checkWhen(entry, path, problems);
  }

  const approvals = packet.approvals;
  if (!Array.isArray(approvals)) problems.push('approvals must be a list');
  else if (approvals.length > PACKET_LIMITS.approvals) problems.push(`approvals: at most ${PACKET_LIMITS.approvals}`);
  for (const [index, approval] of listOf(approvals).entries()) {
    const path = `approvals[${index}]`;
    if (!isObject(approval)) { problems.push(`${path}: must be an object`); continue; }
    claim(approval.id, path);
    checkText(approval.what, `${path}.what`, problems);
    checkText(approval.requestedBy, `${path}.requestedBy`, problems);
    checkText(approval.limit, `${path}.limit`, problems, false);
    if (!APPROVAL_STATUSES.includes(approval.status)) {
      problems.push(`${path}: status must be one of ${APPROVAL_STATUSES.join(', ')}`);
      continue;
    }
    const decided = approval.status !== 'pending';
    if (!decided) {
      if (!isText(approval.next)) problems.push(`${path}: a pending approval needs a next step`);
      if (approval.decidedBy !== undefined) problems.push(`${path}: a pending approval has not been decided`);
    } else if (approval.next !== undefined && typeof approval.next !== 'string') problems.push(`${path}: next must be text`);
    // Who decided, when, and the call log, email or signature that shows it.
    if (decided || approval.decidedBy !== undefined) checkText(approval.decidedBy, `${path}.decidedBy`, problems);
    if ((decided || approval.at !== undefined) && !WHEN.test(String(approval.at ?? ''))) problems.push(`${path}: at must be YYYY-MM-DD or YYYY-MM-DDTHH:MM`);
    checkText(approval.evidence, `${path}.evidence`, problems, decided);
  }

  const evidence = packet.evidence;
  if (!Array.isArray(evidence)) problems.push('evidence must be a list');
  else if (evidence.length > PACKET_LIMITS.evidence) problems.push(`evidence: at most ${PACKET_LIMITS.evidence}`);
  for (const [index, line] of listOf(evidence).entries()) {
    const path = `evidence[${index}]`;
    if (!isObject(line)) { problems.push(`${path}: must be an object`); continue; }
    claim(line.id, path);
    checkText(line.item, `${path}.item`, problems);
    if (!EVIDENCE_STATUSES.includes(line.status)) problems.push(`${path}: status must be one of ${EVIDENCE_STATUSES.join(', ')}`);
    if (!Array.isArray(line.have) || line.have.some((entry) => !isText(entry))) problems.push(`${path}.have must be a list of what supports it`);
    else if (line.status === 'documented' && line.have.length === 0) problems.push(`${path}: a documented line needs what documents it`);
    else if (line.status === 'missing' && line.have.length > 0) problems.push(`${path}: a missing line has nothing yet; call it partial`);
    checkText(line.need, `${path}.need`, problems, line.status !== 'documented');
  }

  const review = packet.review;
  if (!isObject(review) || !REVIEW_STATUSES.includes(review.status)) problems.push(`review.status must be one of ${REVIEW_STATUSES.join(', ')}`);
  else {
    const reviewed = review.status === 'reviewed';
    if (reviewed) checkText(review.by, 'review.by', problems);
    else if (review.by !== undefined) problems.push('review: an unreviewed packet names no reviewer');
    if ((reviewed || review.at !== undefined) && !DATE.test(String(review.at ?? ''))) problems.push('review.at must be YYYY-MM-DD');
    checkText(review.next, 'review.next', problems, !reviewed);
    if (review.notes !== undefined && typeof review.notes !== 'string') problems.push('review.notes must be text');
  }

  if (place) {
    const units = new Set(listOf(place.units));
    for (const unit of listOf(packet.units)) if (!units.has(unit)) problems.push(`units: ${unit} is not a unit of ${place.name}`);
    for (const [index, room] of listOf(rooms).entries()) {
      if (isText(room?.unit) && !units.has(room.unit)) problems.push(`rooms[${index}].unit: ${room.unit} is not a unit of ${place.name}`);
    }
    if (packet.placeId !== place.id) problems.push(`placeId must be ${place.id}`);
    if (isText(loss?.shutoffId) && !listOf(place.shutoffs).some((shutoff) => shutoff?.id === loss.shutoffId)) {
      problems.push(`loss.shutoffId: ${loss.shutoffId} is not a shutoff of ${place.name}`);
    }
  }
  return problems;
}

/** @param {any} fact */
const presentFact = (fact) => /** @type {any} */ (pick(fact, MEASURE_FIELDS));

/** A date or date-and-time as a person reads it: 2026-12-19 at 09:05. @param {unknown} value */
const whenText = (value) => String(value).replace('T', ' at ');

/** The words a person reads for a measured fact's method. */
const METHOD_WORDS = Object.freeze({ laser: 'laser', tape: 'tape', 'phone-scan': 'phone scan', 'photo-estimate': 'estimate from a photo' });

/**
 * What still needs doing before an estimator can rely on the packet, in the
 * order the packet reads: unknowns, estimates, rooms not yet dry, equipment
 * still running, approvals waiting, evidence lines not documented, review.
 * @param {any} packet
 * @returns {{ section: string, id: string, text: string, next: string }[]}
 */
export function openItems(packet) {
  const items = [];
  /** @param {string} section @param {string} id @param {string} label @param {any} fact */
  const fromFact = (section, id, label, fact) => {
    if (fact?.status === 'unknown') items.push({ section, id, text: `${label}: not recorded.`, next: fact.next });
    else if (fact?.status === 'estimated') {
      const how = fact.method ? ` (${METHOD_WORDS[fact.method]})` : '';
      items.push({ section, id, text: `${label} is estimated${how}: ${fact.basis}`, next: fact.method ? 'Measure it with a tape, laser or phone scan and attach the photo.' : 'Confirm it and attach the photo, log or reading that supports it.' });
    }
  };
  for (const name of LOSS_FACTS) fromFact('loss', `loss.${name}`, LOSS_LABELS[name], packet.loss?.[name]);
  if (packet.loss && !packet.loss.shutoffId) items.push({ section: 'loss', id: 'loss.shutoffId', text: 'Which shutoff stopped the water is not linked to the building record.', next: 'Link the shutoff that was closed, or record why none was.' });
  for (const room of listOf(packet.rooms)) {
    fromFact('rooms', `${room.id}.size`, `${room.unit} ${room.name} size`, room.size);
    for (const part of AFFECTED_PARTS) {
      if (room.affected?.[part]) fromFact('rooms', `${room.id}.affected.${part}`, `${room.unit} ${room.name} ${part}`, room.affected[part]);
    }
  }
  // The latest reading at each spot decides whether that spot is dry.
  const latest = new Map();
  for (const reading of listOf(packet.readings)) {
    const key = `${reading.roomId}|${reading.spot}`;
    const seen = latest.get(key);
    if (!seen || String(reading.at) > String(seen.at)) latest.set(key, reading);
  }
  const roomName = new Map(listOf(packet.rooms).map((room) => [room.id, `${room.unit} ${room.name}`]));
  for (const reading of latest.values()) {
    if (reading.value > reading.dryStandard) {
      items.push({ section: 'readings', id: reading.id, text: `${roomName.get(reading.roomId)}, ${reading.spot}: last reading ${reading.value} on ${whenText(reading.at)}, above the dry standard of ${reading.dryStandard} (${reading.scale}).`, next: 'Keep monitoring until the reading is at or below the dry standard.' });
    }
  }
  // IICRC S500 guidance: moisture readings roughly every 24 to 48 hours while drying.
  // Flag any longer gap between readings at the same spot.
  const readingTime = (at) => {
    const s = String(at ?? '');
    const t = /(Z|[+-]\d\d:?\d\d)$/.test(s) ? Date.parse(s) : Date.parse((s.length === 10 ? s + 'T00:00' : s) + 'Z');
    return Number.isFinite(t) ? t : null;
  };
  const bySpot = new Map();
  for (const reading of listOf(packet.readings)) {
    const t = readingTime(reading.at);
    if (t === null) continue;
    const key = `${reading.roomId}|${reading.spot}`;
    if (!bySpot.has(key)) bySpot.set(key, []);
    bySpot.get(key).push({ reading, t });
  }
  for (const list of bySpot.values()) {
    list.sort((a, b) => a.t - b.t);
    for (let i = 1; i < list.length; i++) {
      const hours = Math.round((list[i].t - list[i - 1].t) / 3600000);
      if (list[i].t - list[i - 1].t > 48 * 3600000) {
        const { reading } = list[i];
        items.push({ section: 'readings', id: `${reading.id}.gap`, text: `${roomName.get(reading.roomId)}, ${reading.spot}: ${hours} hours between readings (${whenText(list[i - 1].reading.at)} to ${whenText(reading.at)}). Adjusters expect readings about every 24 to 48 hours while drying.`, next: 'Add any readings taken in between, or note why monitoring paused.' });
      }
    }
  }
  for (const item of listOf(packet.equipment)) {
    if (item.removed === null) items.push({ section: 'equipment', id: item.id, text: `${item.count} × ${item.type} in ${roomName.get(item.roomId)} since ${whenText(item.placed)}, not recorded as removed.`, next: 'Record when it comes out, with the final readings.' });
  }
  for (const approval of listOf(packet.approvals)) {
    if (approval.status === 'pending') items.push({ section: 'approvals', id: approval.id, text: `Waiting for approval: ${approval.what}${approval.limit ? ` (${approval.limit})` : ''}.`, next: approval.next });
  }
  for (const line of listOf(packet.evidence)) {
    if (line.status !== 'documented') items.push({ section: 'evidence', id: line.id, text: `${line.item}: ${line.status === 'missing' ? 'no evidence yet' : 'partly documented'}.`, next: line.need });
  }
  if (packet.review?.status !== 'reviewed') items.push({ section: 'review', id: 'review', text: 'No estimator has reviewed this packet.', next: packet.review?.next || 'Ask an estimator to review it.' });
  return items;
}

/**
 * The whole packet as the connector serves it: only known fields, every fact
 * with its label, readings oldest first, plus what is still open.
 * @param {any} packet
 */
export function describePacket(packet) {
  const loss = Object.fromEntries(LOSS_FACTS.map((name) => [name, presentFact(packet.loss[name])]));
  const open = openItems(packet);
  return {
    packet: {
      id: packet.id,
      kind: packet.kind,
      title: packet.title,
      placeId: packet.placeId,
      units: [...packet.units],
      demo: packet.demo === true,
      disclaimer: packet.disclaimer ?? null,
      timezone: packet.timezone ?? null,
    },
    loss: { ...loss, shutoffId: packet.loss.shutoffId ?? null },
    rooms: listOf(packet.rooms).map((room) => ({
      id: room.id,
      unit: room.unit,
      name: room.name,
      size: presentFact(room.size),
      affected: Object.fromEntries(AFFECTED_PARTS.filter((part) => room.affected?.[part]).map((part) => [part, presentFact(room.affected[part])])),
      materials: [...room.materials],
    })),
    readings: listOf(packet.readings)
      .map((reading) => pick(reading, ['id', 'roomId', 'spot', 'material', 'meter', 'scale', 'value', 'dryStandard', 'at', 'by', 'status', 'evidence', 'basis']))
      .sort((a, b) => String(a.at).localeCompare(String(b.at))),
    equipment: listOf(packet.equipment).map((item) => pick(item, ['id', 'type', 'count', 'roomId', 'placed', 'removed', 'status', 'evidence', 'basis'])),
    timeline: listOf(packet.timeline)
      .map((entry) => pick(entry, ['id', 'at', 'what', 'by', 'status', 'evidence', 'basis']))
      .sort((a, b) => String(a.at).localeCompare(String(b.at))),
    approvals: listOf(packet.approvals).map((approval) => pick(approval, ['id', 'what', 'limit', 'requestedBy', 'status', 'decidedBy', 'at', 'evidence', 'next'])),
    evidence: listOf(packet.evidence).map((line) => ({ ...pick(line, ['id', 'item', 'status', 'need']), have: [...line.have] })),
    review: pick(packet.review, ['status', 'by', 'at', 'notes', 'next']),
    open,
    counts: {
      open: open.length,
      observed: countFacts(packet, 'observed'),
      estimated: countFacts(packet, 'estimated'),
      unknown: countFacts(packet, 'unknown'),
    },
  };
}

/** @param {any} packet @param {string} status */
function countFacts(packet, status) {
  let count = LOSS_FACTS.filter((name) => packet.loss?.[name]?.status === status).length;
  for (const room of listOf(packet.rooms)) {
    if (room.size?.status === status) count += 1;
    for (const fact of Object.values(room.affected ?? {})) if (/** @type {any} */ (fact)?.status === status) count += 1;
  }
  return count;
}

/**
 * A packet to start from, with every loss fact unknown and the evidence lines
 * most water losses need. It passes validatePacket, so a crew can fill it in
 * one section at a time and check it as they go.
 * @param {{ placeId?: string, id?: string }} [options]
 */
export function blankPacket({ placeId = 'your-building-id', id = 'new-water-loss' } = {}) {
  const ask = (next) => ({ value: null, status: 'unknown', next });
  const need = (lineId, item, what) => ({ id: lineId, item, status: 'missing', have: [], need: what });
  return {
    schema: PACKET_SCHEMA,
    kind: 'water-loss',
    id,
    placeId,
    demo: false,
    title: 'New water loss',
    timezone: 'Local time at the building',
    units: [],
    loss: {
      reported: ask('Write down when the loss was reported, by whom and how (call, text, email), and keep the call log or message.'),
      source: ask('Photograph the source of the water before it is repaired.'),
      category: ask('Record the water category the technician set on site, and why.'),
      class: ask('Record the class of water damage the technician set on site, and why.'),
      stopped: ask('Write down when and how the water was stopped, and photograph the valve that was closed.'),
      shutoffId: null,
    },
    rooms: [],
    readings: [],
    equipment: [],
    timeline: [],
    approvals: [],
    evidence: [
      need('ev-source', 'Source of loss', 'A photo of the source before repair, and the repair invoice.'),
      need('ev-affected', 'Affected area in each room', 'Measured extents of wet ceiling, walls and floor, with photos.'),
      need('ev-moisture-map', 'Moisture map', 'A first reading at every wet spot and a dry standard from unaffected material of the same kind.'),
      need('ev-drying-log', 'Drying log', 'Readings at the same spots each day until they reach the dry standard.'),
      need('ev-equipment', 'Drying equipment', 'What was placed where, when it was placed and when it came out.'),
      need('ev-authorization', 'Authorization to work', 'Who approved the work, up to what amount, and the call log, email or signature.'),
    ],
    review: { status: 'not-reviewed', next: 'Ask the estimator who will write the estimate to review the packet.' },
  };
}
