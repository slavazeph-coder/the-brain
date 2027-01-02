// SPDX-License-Identifier: MIT
// Copyright 2026 XIO AI Solutions
import {
  createPacket,
  validatePacketRecord,
  listDocumentationGaps,
  LOSS_FACTS,
  MEASURE_METHODS,
} from './packet.mjs';

const VALID_METHODS = new Set(MEASURE_METHODS);
const VALID_STATUSES = new Set(['observed', 'estimated', 'unknown']);

function clip(value, max = 580) {
  const text = String(value ?? '').replace(/\s+/g, ' ').trim();
  return text.length > max ? text.slice(0, max - 1) + '…' : text;
}

function slugId(prefix, raw, index) {
  const cleaned = String(raw ?? '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 32);
  return cleaned || `${prefix}-${index + 1}`;
}

/**
 * Normalize a date/timestamp string into xio.packet.v0 format:
 * YYYY-MM-DD or YYYY-MM-DDTHH:MM.
 */
export function normalizeTimestamp(raw, fallbackDate) {
  const s = String(raw ?? '').trim();
  if (/^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2})?$/.test(s)) return s;
  const isoMatch = s.match(/^(\d{4}-\d{2}-\d{2})[T ](\d{2}:\d{2})/);
  if (isoMatch) return `${isoMatch[1]}T${isoMatch[2]}`;
  const dateOnly = s.match(/^(\d{4}-\d{2}-\d{2})/);
  if (dateOnly) return dateOnly[1];
  return fallbackDate ?? new Date().toISOString().slice(0, 10);
}

/**
 * Parse RFC 4180 CSV text into an array of row objects keyed by lowercased headers.
 */
export function parseCsv(text) {
  const rows = [];
  let row = [];
  let cell = '';
  let inQuotes = false;
  const src = String(text ?? '').replace(/^\uFEFF/, '');

  for (let i = 0; i < src.length; i++) {
    const ch = src[i];
    if (inQuotes) {
      if (ch === '"' && src[i + 1] === '"') {
        cell += '"';
        i++;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        cell += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      row.push(cell);
      cell = '';
    } else if (ch === '\n') {
      row.push(cell);
      rows.push(row);
      row = [];
      cell = '';
    } else if (ch !== '\r') {
      cell += ch;
    }
  }
  if (cell.length > 0 || row.length > 0) {
    row.push(cell);
    rows.push(row);
  }

  const nonEmpty = rows.filter((r) => r.some((c) => c.trim() !== ''));
  if (nonEmpty.length === 0) return [];
  const headers = nonEmpty[0].map((h) => h.trim().toLowerCase());
  const out = [];
  for (let i = 1; i < nonEmpty.length; i++) {
    const r = nonEmpty[i];
    const obj = {};
    headers.forEach((h, idx) => {
      if (h) obj[h] = (r[idx] ?? '').trim();
    });
    Object.defineProperty(obj, '_row', { value: i + 1, enumerable: false });
    out.push(obj);
  }
  return out;
}

/**
 * Parse loose key: value text (job.txt format).
 */
export function parseKeyValueText(text, issues = [], source = 'job.txt') {
  const out = Object.create(null);
  for (const rawLine of String(text ?? '').replace(/^\uFEFF/, '').split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const idx = line.indexOf(':');
    if (idx === -1) {
      issues.push({ source, message: 'Line without a field name was not imported.', sample: clip(line, 120) });
      continue;
    }
    const key = line.slice(0, idx).trim().toLowerCase();
    const val = line.slice(idx + 1).trim();
    if (Object.hasOwn(out, key)) {
      issues.push({ source, message: `Duplicate field "${key}"; first value was kept.`, sample: clip(line, 120) });
      continue;
    }
    out[key] = val;
  }
  return out;
}

function buildFact(rawValue, meta, defaultNext, defaultDate) {
  const val = clip(rawValue);
  if (!val) {
    return { value: null, status: 'unknown', next: defaultNext };
  }
  const requested = String(meta.status ?? '').toLowerCase();
  const hasObservedProof = Boolean(meta.by && meta.at && meta.evidence);
  const status = VALID_STATUSES.has(requested)
    ? requested
    : hasObservedProof
      ? 'observed'
      : 'estimated';

  if (status === 'unknown') {
    return { value: null, status: 'unknown', next: defaultNext };
  }
  const by = clip(meta.by || 'Intake import', 120);
  const at = normalizeTimestamp(meta.at, defaultDate);

  if (status === 'observed' && meta.evidence) {
    return {
      value: val,
      status: 'observed',
      by,
      at,
      evidence: clip(meta.evidence, 240),
    };
  }
  return {
    value: val,
    status: 'estimated',
    by,
    at,
    basis: clip(meta.basis || 'Entered from loose intake notes; not yet verified against field evidence.', 240),
  };
}

/**
 * Ingest loose restoration inputs (text/CSV strings or structured arrays) into
 * a xio.packet.v0 packet while preserving observed/estimated/unknown provenance.
 */
export function ingestLooseInputs(inputs = {}) {
  const issues = [];
  const today = new Date().toISOString().slice(0, 10);
  const kv = inputs.jobTxt
    ? parseKeyValueText(inputs.jobTxt, issues, 'job.txt')
    : { ...(inputs.job ?? {}) };

  const normKv = Object.create(null);
  for (const [k, v] of Object.entries(kv)) {
    normKv[String(k).toLowerCase()] = v;
  }

  const unitsRaw = normKv.units ?? normKv.unit ?? '';
  const units = Array.isArray(unitsRaw)
    ? unitsRaw.map((u) => clip(u, 64)).filter(Boolean)
    : String(unitsRaw)
        .split(/[,;]+/)
        .map((u) => clip(u, 64))
        .filter(Boolean);

  const demoBool =
    typeof normKv.demo === 'boolean'
      ? normKv.demo
      : String(normKv.demo ?? '').toLowerCase() === 'true';

  const packet = createPacket({
    id: slugId('loss', normKv.id || normKv.title || 'water-loss', 0),
    placeId: slugId('place', normKv.placeid || 'your-building-id', 0),
    title: clip(normKv.title || 'Water-loss evidence packet', 160),
    timezone: clip(normKv.timezone || 'Local time at the building', 80),
    units,
    demo: demoBool,
    ...(demoBool && normKv.disclaimer ? { disclaimer: clip(normKv.disclaimer, 240) } : {}),
  });

  if (demoBool && !packet.disclaimer) {
    packet.disclaimer = 'Demo packet — not a real building or real claim.';
  }

  for (const field of LOSS_FACTS) {
    const rawVal = normKv[field];
    if (rawVal !== undefined && String(rawVal).trim() !== '') {
      packet.loss[field] = buildFact(
        rawVal,
        {
          status: normKv[`${field}_status`],
          by: normKv[`${field}_by`],
          at: normKv[`${field}_at`],
          evidence: normKv[`${field}_evidence`],
          basis: normKv[`${field}_basis`],
        },
        packet.loss[field].next,
        today,
      );
    }
  }
  if (normKv.shutoffid) {
    packet.loss.shutoffId = clip(normKv.shutoffid, 64);
  }

  // Rooms
  const roomRows = inputs.roomsCsv ? parseCsv(inputs.roomsCsv) : (inputs.rooms ?? []);
  const roomIds = new Set();
  roomRows.forEach((r, idx) => {
    const name = clip(r.name || r.room || r.id, 120);
    if (!name) {
      issues.push({ source: 'rooms', row: r._row ?? idx + 1, message: 'Skipped room row with no name or id.' });
      return;
    }
    const id = slugId('room', r.id || name, idx);
    roomIds.add(id);
    const unit = clip(r.unit || units[0] || 'Main', 64);
    if (!packet.units.includes(unit)) packet.units.push(unit);

    const rawMethod = String(r.size_method || r.method || '').toLowerCase();
    const method = VALID_METHODS.has(rawMethod) ? rawMethod : undefined;
    const rawSize = clip(r.size || r.area, 120);
    const sizeBy = clip(r.size_by || r.by || 'Intake import', 120);
    const sizeAt = normalizeTimestamp(r.size_at || r.at, today);

    let size;
    if (!rawSize) {
      size = { value: null, status: 'unknown', next: 'Measure room dimensions with a tape or laser.' };
    } else if (method === 'photo-estimate') {
      size = {
        value: rawSize,
        status: 'estimated',
        by: sizeBy,
        at: sizeAt,
        method: 'photo-estimate',
        basis: clip(r.size_basis || 'Estimated from photos; not field-verified.', 200),
      };
    } else {
      const requested = String(r.size_status || '').toLowerCase();
      if (requested === 'observed' && r.size_evidence) {
        size = {
          value: rawSize,
          status: 'observed',
          by: sizeBy,
          at: sizeAt,
          ...(method ? { method } : {}),
          evidence: clip(r.size_evidence, 240),
        };
      } else {
        size = {
          value: rawSize,
          status: 'estimated',
          by: sizeBy,
          at: sizeAt,
          ...(method ? { method } : {}),
          basis: clip(r.size_basis || 'Dimensions entered without field verification reference.', 200),
        };
      }
    }

    const materials = Array.isArray(r.materials)
      ? r.materials.map((m) => clip(m, 80)).filter(Boolean)
      : String(r.materials ?? '')
          .split(/[;|]+/)
          .map((m) => clip(m, 80))
          .filter(Boolean);

    const affectedSummary = clip(r.affected_summary || r.affected || '', 240);
    const affected = {
      ceiling: { value: null, status: 'unknown', next: 'Inspect ceiling and record wet extent or confirm dry.' },
      walls: affectedSummary
        ? { value: affectedSummary, status: 'estimated', by: sizeBy, at: sizeAt, basis: 'Entered from loose room summary; verify wall wet height.' }
        : { value: null, status: 'unknown', next: 'Measure wet wall height and length with photos.' },
      floor: { value: null, status: 'unknown', next: 'Measure wet floor area and confirm subfloor material.' },
    };

    packet.rooms.push({ id, unit, name, size, materials, affected });
  });

  // Readings
  const readingRows = inputs.readingsCsv ? parseCsv(inputs.readingsCsv) : (inputs.readings ?? []);
  readingRows.forEach((r, idx) => {
    const roomId = slugId('room', r.roomid || r.room_id || r.room || 'room-1', 0);
    if (!roomIds.has(roomId)) {
      roomIds.add(roomId);
      const fallbackUnit = packet.units[0] || 'Main';
      if (!packet.units.includes(fallbackUnit)) packet.units.push(fallbackUnit);
      packet.rooms.push({
        id: roomId,
        unit: fallbackUnit,
        name: clip(r.room || r.roomid || roomId, 120),
        size: { value: null, status: 'unknown', next: 'Measure room dimensions with a tape or laser.' },
        materials: [],
        affected: {
          ceiling: { value: null, status: 'unknown', next: 'Inspect ceiling.' },
          walls: { value: null, status: 'unknown', next: 'Inspect walls.' },
          floor: { value: null, status: 'unknown', next: 'Inspect floor.' },
        },
      });
    }

    const value = Number(r.value);
    const dryStandard = Number(r.drystandard ?? r.dry_standard ?? r.dryStandard);
    const rawAt = clip(r.at || r.date || r.timestamp, 64);
    const spot = clip(r.spot || r.location || `Spot ${idx + 1}`, 120);

    if (!Number.isFinite(value) || !Number.isFinite(dryStandard) || !rawAt) {
      issues.push({
        source: 'readings',
        row: r._row ?? idx + 1,
        message: 'Skipped moisture reading missing numeric value, dryStandard, or timestamp.',
      });
      return;
    }

    const at = normalizeTimestamp(rawAt, today);
    const by = clip(r.by || 'Intake import', 120);
    const reqStatus = String(r.status || '').toLowerCase();
    const status = reqStatus === 'observed' && r.evidence ? 'observed' : 'estimated';

    const reading = {
      id: slugId('rd', r.id || `rd-${idx + 1}`, idx),
      roomId,
      spot,
      at,
      by,
      value,
      dryStandard,
      material: clip(r.material || 'unspecified material', 80),
      meter: clip(r.meter || 'unspecified meter', 80),
      scale: clip(r.scale || 'relative', 40),
      status,
      ...(status === 'observed'
        ? { evidence: clip(r.evidence, 240) }
        : { basis: clip(r.basis || 'Imported from spreadsheet without observer or photo proof.', 200) }),
    };
    packet.readings.push(reading);
  });

  // Equipment
  const eqRows = inputs.equipmentCsv ? parseCsv(inputs.equipmentCsv) : (inputs.equipment ?? []);
  eqRows.forEach((r, idx) => {
    const type = clip(r.type || r.equipment, 80);
    const rawPlaced = clip(r.placed || r.date_placed || r.start, 64);
    if (!type || !rawPlaced) {
      issues.push({
        source: 'equipment',
        row: r._row ?? idx + 1,
        message: 'Skipped equipment row missing type or placed timestamp.',
      });
      return;
    }
    const roomId = slugId('room', r.roomid || r.room_id || r.room || packet.rooms[0]?.id || 'room-1', 0);
    if (!roomIds.has(roomId)) {
      roomIds.add(roomId);
      const fallbackUnit = packet.units[0] || 'Main';
      if (!packet.units.includes(fallbackUnit)) packet.units.push(fallbackUnit);
      packet.rooms.push({
        id: roomId,
        unit: fallbackUnit,
        name: clip(r.room || roomId, 120),
        size: { value: null, status: 'unknown', next: 'Measure room dimensions.' },
        materials: [],
        affected: {
          ceiling: { value: null, status: 'unknown', next: 'Inspect ceiling.' },
          walls: { value: null, status: 'unknown', next: 'Inspect walls.' },
          floor: { value: null, status: 'unknown', next: 'Inspect floor.' },
        },
      });
    }
    const count = Math.max(1, Math.round(Number(r.count) || 1));
    const placed = normalizeTimestamp(rawPlaced, today);
    const removedRaw = clip(r.removed || r.date_removed || r.end, 64);
    const removed = removedRaw ? normalizeTimestamp(removedRaw, today) : null;
    const reqStatus = String(r.status || '').toLowerCase();
    const status = reqStatus === 'observed' && r.evidence ? 'observed' : 'estimated';

    packet.equipment.push({
      id: slugId('eq', r.id || `eq-${idx + 1}`, idx),
      type,
      count,
      roomId,
      placed,
      removed,
      status,
      ...(status === 'observed'
        ? { evidence: clip(r.evidence, 240) }
        : { basis: clip(r.basis || 'Imported from equipment log without photo proof.', 200) }),
    });
  });

  const validation = validatePacketRecord(packet);
  const gaps = listDocumentationGaps(packet);

  return {
    packet,
    validation,
    gaps,
    issues,
  };
}
