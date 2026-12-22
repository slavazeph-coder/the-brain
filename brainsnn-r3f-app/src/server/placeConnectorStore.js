import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { spatialEngineCanonical } from '../../public/world/spatial-engine.mjs';
import { feedbackReference, sameFeedbackGoal } from '../../public/connect/replay/workflow.mjs';
import { executeSpatialEngine } from './worldEngineService.js';
import { ProjectError } from './worldProjectStore.js';
import { Pool } from 'pg';
import { createHash, randomBytes } from 'node:crypto';
import { validatePlace } from '../place/placeRecord.js';
import { validatePacket } from '../place/packetRecord.js';
import { LINK_TOKEN, linkDigest, newLinkToken } from './placeLinks.js';
import { CONNECTOR_RETENTION } from '../place/connectRetention.js';

/**
 * Real buildings for XIO Connect, and the private links that open them.
 *
 * A building manager's record (xio.place.v1, validated by the same code the
 * connector and the record page run) is stored with every earlier version, so
 * "who moved the riser valve, and when" always has an answer. Each link opens
 * one building, is shown once, is stored only as a digest, and can expire or
 * be revoked. Each tool call through a link adds one to a daily counter: that
 * counter is how the pilot gate is measured (a building counts as using XIO
 * Connect in a week when someone asked it at least one question that week).
 *
 * Shares the World Projects PostgreSQL database by default and never falls
 * back to memory: when storage is unavailable, a link says so instead of
 * answering from a stale copy.
 */

export const CONNECTOR_LIMITS = Object.freeze({
  recordBytes: 262144,
  packetBytes: 262144,
  reviewText: 600,
  reviewsPerLinkVersion: 50,
  replaysPerVersion: 50,
  replayBytes: 65536,
  places: 500,
  activeLinksPerPlace: 50,
  label: 80,
  actor: 80,
  linkDays: 366,
  usageDays: 92,
  // Daily usage counts older than this are deleted, as /connect/privacy/ promises.
  usageKeepDays: CONNECTOR_RETENTION.usageDays,
});

/** The tools a call can be counted against; anything else is not stored. */
export const COUNTED_TOOLS = Object.freeze([
  'get_place', 'find_shutoff', 'find_asset', 'get_history', 'search_place',
  'get_claim_packet', 'get_place_context', 'prepare_visit', 'compare_visits',
  'request_approval', 'get_approval_status',
]);

/** Lowercase letters, digits and dashes: it appears in log lines and admin URLs. */
export const PLACE_ID = /^[a-z0-9][a-z0-9-]{2,63}$/;
const LINK_ID = /^lnk_[a-f0-9]{24}$/;
const REVIEW_ID = /^rev_[a-f0-9]{24}$/;
const CONTROL = /[\u0000-\u001f\u007f]/;
const DAY = 86400000;

export class ConnectorError extends Error {
  /** @param {number} status @param {string} code @param {string} message @param {string[]} [problems] */
  constructor(status, code, message, problems) {
    super(message);
    this.status = status;
    this.code = code;
    if (problems) this.problems = problems;
  }
}

const bad = (message, problems) => { throw new ConnectorError(422, 'invalid-input', message, problems); };
const digest = (value) => createHash('sha256').update(value).digest('hex');
const iso = (value) => (value instanceof Date ? value.toISOString() : value === null || value === undefined ? null : new Date(value).toISOString());
const json = (value) => (typeof value === 'string' ? JSON.parse(value) : value);
const dayOf = (time) => new Date(time).toISOString().slice(0, 10);

/** Same key order every time, so a record saved twice has one digest. @param {unknown} value @returns {string} */
export function canonicalJson(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  return `{${Object.keys(value).sort().filter((key) => value[key] !== undefined).map((key) => `${JSON.stringify(key)}:${canonicalJson(value[key])}`).join(',')}}`;
}

/** @param {unknown} value @param {string} what @param {number} max */
function name(value, what, max) {
  if (typeof value !== 'string' || !value.trim() || value.length > max || CONTROL.test(value)) bad(`Give ${what} of at most ${max} characters.`);
  return value.trim();
}

// A link's optional packet is immutable. A new attachment needs a new link.
// Validate the serialized value both at issuance and before each disclosure.
function checkPacketAttachment(input, place) {
  if (input?.demo !== false) bad('Attach a non-demo water-loss packet.');
  const encoded = JSON.stringify(input);
  if (Buffer.byteLength(encoded, 'utf8') > CONNECTOR_LIMITS.packetBytes) bad('Packet is larger than 256 KiB.');
  const packet = JSON.parse(encoded);
  const problems = validatePacket(packet, place);
  if (packet.demo !== false || problems.length) bad('The packet does not match this building or has invalid fields.', problems.slice(0, 50));
  return encoded;
}

function requireReviewId(id) {
  if (typeof id !== 'string' || !REVIEW_ID.test(id)) bad('Give the review id returned by the request.');
}

function requireVersion(version) {
  if (!Number.isSafeInteger(version) || version < 1 || version > 2147483647) bad('Give a positive building version.');
}

const receipt = (row) => ({ id: row.id, status: row.status, version: Number(row.version) });
const staleReview = (row, at) => Number(row.version) !== Number(row.current_version) ||
  Boolean(row.disabled_at || row.revoked_at || !row.can_review || (row.expires_at && new Date(row.expires_at).getTime() <= at));

/**
 * Everything a record must pass before it is stored for a private link.
 * @param {any} record
 * @returns {{ record: any, bytes: number, sha256: string }}
 */
export function checkConnectorRecord(record) {
  if (!record || typeof record !== 'object' || Array.isArray(record)) bad('Send one xio.place.v1 record as a JSON object.');
  if (record.demo === true) bad('The Maple Court demo is served by the public connector; a private link needs a real building.');
  if (typeof record.id !== 'string' || !PLACE_ID.test(record.id)) bad('The record id must be 3 to 64 lowercase letters, digits or dashes, such as "elm-street-12".');
  const text = canonicalJson(record);
  const bytes = Buffer.byteLength(text, 'utf8');
  if (bytes > CONNECTOR_LIMITS.recordBytes) bad(`The record is ${bytes} bytes; the limit is ${CONNECTOR_LIMITS.recordBytes}. Move long notes out of the record.`);
  const problems = validatePlace(record);
  if (problems.length > 0) bad(`The record has ${problems.length} problem${problems.length === 1 ? '' : 's'}. Fix them and send it again.`, problems.slice(0, 50));
  return { record: JSON.parse(text), bytes, sha256: digest(text) };
}

// The web app runs from its own directory. Node test runs may be started one
// level up. Use the same isolated worker limits as the Spatial Engine.
const worker = 'scripts/grace-replay-node-worker.mjs';
const replayWorker = existsSync(worker) ? resolve(worker) : resolve('brainsnn-r3f-app', worker);

function exactKeys(value, keys) {
  return value && typeof value === 'object' && !Array.isArray(value)
    && Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key));
}

function checkReplayRequest(input, fields) {
  if (!exactKeys(input, ['version', 'planId', ...fields])) bad('Use only the requested replay fields.');
  requireVersion(input.version);
  if (typeof input.planId !== 'string' || !/^replay_[a-f0-9]{64}$/.test(input.planId)) bad('Supply the displayed Grace plan id.');
  let encoded;
  try { encoded = spatialEngineCanonical(input); } catch { bad('Use bounded JSON with valid text and numbers.'); }
  if (Buffer.byteLength(encoded) > CONNECTOR_LIMITS.replayBytes || encoded.includes('\\u0000')) {
    bad('Send a replay of at most 64 KiB, without null characters.');
  }
  return JSON.parse(encoded);
}

function checkReplayOutcome(outcome, trips) {
  if (!exactKeys(outcome, ['source', 'attempts', 'completed', 'onTime', 'interventions', 'cost', 'minutes'])
    || outcome.source !== 'operator') bad('Only a field operator report can be recorded.');
  const { attempts, completed, onTime, interventions, cost, minutes } = outcome;
  if (attempts !== trips || !Number.isSafeInteger(completed) || completed < 0 || completed > attempts
    || !Number.isSafeInteger(onTime) || onTime < 0 || onTime > completed
    || !Number.isSafeInteger(interventions) || interventions < 0 || interventions > 1000000
    || !Number.isFinite(cost) || cost < 0 || cost > 1000000
    || !Number.isFinite(minutes) || minutes <= 0 || minutes > 1440) {
    bad('Enter one shift matching the planned deliveries, with valid counts, USD cost and duration.');
  }
}

const MIGRATIONS = [
  `CREATE TABLE IF NOT EXISTS xio_connect_places (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    record JSONB NOT NULL,
    record_sha256 TEXT NOT NULL,
    version INTEGER NOT NULL,
    created_at TIMESTAMPTZ NOT NULL,
    updated_at TIMESTAMPTZ NOT NULL,
    updated_by TEXT NOT NULL,
    disabled_at TIMESTAMPTZ)`,
  `CREATE TABLE IF NOT EXISTS xio_connect_place_versions (
    place_id TEXT NOT NULL REFERENCES xio_connect_places(id),
    version INTEGER NOT NULL,
    record JSONB NOT NULL,
    record_sha256 TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL,
    created_by TEXT NOT NULL,
    PRIMARY KEY (place_id, version))`,
  `CREATE TABLE IF NOT EXISTS xio_connect_links (
    id TEXT PRIMARY KEY,
    place_id TEXT NOT NULL REFERENCES xio_connect_places(id),
    digest TEXT NOT NULL UNIQUE,
    label TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL,
    created_by TEXT NOT NULL,
    expires_at TIMESTAMPTZ,
    revoked_at TIMESTAMPTZ,
    revoked_by TEXT,
    last_used_at TIMESTAMPTZ)`,
  'CREATE INDEX IF NOT EXISTS xio_connect_links_place ON xio_connect_links(place_id)',
  `CREATE TABLE IF NOT EXISTS xio_connect_usage_daily (
    place_id TEXT NOT NULL REFERENCES xio_connect_places(id),
    link_id TEXT NOT NULL REFERENCES xio_connect_links(id),
    day DATE NOT NULL,
    tool TEXT NOT NULL,
    calls INTEGER NOT NULL DEFAULT 0,
    failures INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (place_id, link_id, day, tool))`,
  'CREATE INDEX IF NOT EXISTS xio_connect_usage_day ON xio_connect_usage_daily(day)',
  // Existing link holders gain no permissions, including during a rolling deploy.
  'ALTER TABLE xio_connect_links ADD COLUMN IF NOT EXISTS can_review BOOLEAN NOT NULL DEFAULT FALSE',
  'ALTER TABLE xio_connect_links ADD COLUMN IF NOT EXISTS packet JSONB',
  'ALTER TABLE xio_connect_links ADD COLUMN IF NOT EXISTS packet_version INTEGER',
  `CREATE TABLE IF NOT EXISTS xio_connect_reviews (
    id TEXT PRIMARY KEY,
    link_id TEXT NOT NULL REFERENCES xio_connect_links(id) ON DELETE CASCADE,
    version INTEGER NOT NULL CHECK (version > 0),
    fingerprint TEXT NOT NULL,
    summary TEXT NOT NULL,
    evidence TEXT NOT NULL,
    amount_cents INTEGER NOT NULL CHECK (amount_cents BETWEEN 0 AND 100000000),
    currency TEXT NOT NULL CHECK (currency IN ('CAD', 'USD')),
    status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected')),
    created_at TIMESTAMPTZ NOT NULL,
    decided_at TIMESTAMPTZ,
    decided_by TEXT,
    reason TEXT,
    UNIQUE (link_id, version, fingerprint))`,
  `CREATE TABLE IF NOT EXISTS xio_connect_replays (
    id TEXT PRIMARY KEY,
    place_id TEXT NOT NULL,
    version INTEGER NOT NULL,
    plan_id TEXT NOT NULL,
    proposal JSONB NOT NULL,
    created_at TIMESTAMPTZ NOT NULL,
    created_by TEXT NOT NULL,
    decision TEXT NOT NULL CHECK (decision IN ('pending','held','approved','declined')),
    reason TEXT,
    decided_at TIMESTAMPTZ,
    decided_by TEXT,
    outcome JSONB,
    recorded_at TIMESTAMPTZ,
    recorded_by TEXT,
    CHECK (decision='approved' OR outcome IS NULL),
    FOREIGN KEY (place_id, version) REFERENCES xio_connect_place_versions(place_id, version) ON DELETE CASCADE,
    UNIQUE (place_id, version, plan_id))`,
];
const migrationId = digest(JSON.stringify(MIGRATIONS));

/**
 * @param {{ pool?: any, env?: Record<string, string | undefined>, now?: () => number }} [options]
 */
export function createPlaceConnectorStore({ pool: suppliedPool, env = process.env, now = Date.now } = {}) {
  const enabled = env.XIO_CONNECT_PRIVATE_ENABLED !== '0';
  const databaseUrl = env.XIO_CONNECT_DATABASE_URL || env.WORLD_PROJECT_DATABASE_URL || env.DATABASE_URL;
  const ownPool = !suppliedPool && enabled && !!databaseUrl;
  const pool = suppliedPool || (ownPool ? new Pool({ connectionString: databaseUrl, max: 3, connectionTimeoutMillis: 5000, statement_timeout: 10000 }) : null);
  if (ownPool) pool.on('error', () => { console.warn('XIO Connect database connection became unavailable.'); });
  const time = () => new Date(now()).toISOString();
  /** @type {Promise<void> | null} */
  let ready = null;
  let lastPurge = -Infinity;

  /** @template T @param {(client: any) => Promise<T>} fn @returns {Promise<T>} */
  async function transaction(fn) {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const value = await fn(client);
      await client.query('COMMIT');
      return value;
    } catch (error) {
      await client.query('ROLLBACK').catch(() => {});
      throw error;
    } finally {
      client.release();
    }
  }

  async function migrate() {
    await transaction(async (client) => {
      await client.query("SELECT pg_advisory_xact_lock(hashtext('xio.connect-migrations'), hashtext(current_schema()::text))");
      await client.query('CREATE TABLE IF NOT EXISTS xio_connect_schema_migrations (id TEXT PRIMARY KEY, applied_at TIMESTAMPTZ NOT NULL DEFAULT now())');
      const applied = await client.query('SELECT 1 FROM xio_connect_schema_migrations WHERE id=$1', [migrationId]);
      if (applied.rows.length) return;
      for (const statement of MIGRATIONS) await client.query(statement);
      await client.query('INSERT INTO xio_connect_schema_migrations(id) VALUES($1)', [migrationId]);
    });
  }

  async function initialize() {
    if (!enabled || !pool) throw new ConnectorError(503, 'connector-store-unavailable', 'Private XIO Connect links are not set up on this site.');
    if (!ready) ready = migrate().catch((error) => { ready = null; throw error; });
    await ready;
  }

  /** @param {any} row */
  function placeSummary(row) {
    return {
      id: row.id,
      name: row.name,
      version: Number(row.version),
      record_sha256: row.record_sha256,
      created_at: iso(row.created_at),
      updated_at: iso(row.updated_at),
      updated_by: row.updated_by,
      disabled_at: iso(row.disabled_at),
    };
  }

  /** @param {any} row */
  function linkSummary(row) {
    const at = now();
    const state = row.revoked_at ? 'revoked' : row.expires_at && new Date(row.expires_at).getTime() <= at ? 'expired' : 'active';
    return {
      id: row.id,
      place_id: row.place_id,
      label: row.label,
      review: row.can_review === true,
      packet_version: row.packet_version ?? null,
      state,
      created_at: iso(row.created_at),
      created_by: row.created_by,
      expires_at: iso(row.expires_at),
      revoked_at: iso(row.revoked_at),
      revoked_by: row.revoked_by || null,
      last_used_at: iso(row.last_used_at),
    };
  }

  /**
   * Store a building's record, or a new version of it. Saving the same record
   * again changes nothing and says so.
   * @param {any} input @param {{ by: string }} who
   */
  async function putPlace(input, { by } = { by: '' }) {
    const actor = name(by, 'who is saving the record', CONNECTOR_LIMITS.actor);
    const { record, sha256 } = checkConnectorRecord(input);
    await initialize();
    const stamp = time();
    return transaction(async (client) => {
      await client.query("SELECT pg_advisory_xact_lock(hashtext('xio.connect-places'))");
      const current = (await client.query('SELECT * FROM xio_connect_places WHERE id=$1 FOR UPDATE', [record.id])).rows[0];
      if (current && current.record_sha256 === sha256) return { ...placeSummary(current), changed: false };
      if (!current) {
        const count = Number((await client.query('SELECT count(*) AS n FROM xio_connect_places')).rows[0].n);
        if (count >= CONNECTOR_LIMITS.places) throw new ConnectorError(409, 'place-limit', `This site holds its limit of ${CONNECTOR_LIMITS.places} buildings.`);
      }
      const version = current ? Number(current.version) + 1 : 1;
      const row = (await client.query(current
        ? `UPDATE xio_connect_places SET name=$2, record=$3::jsonb, record_sha256=$4, version=$5, updated_at=$6, updated_by=$7
             WHERE id=$1 RETURNING *`
        : `INSERT INTO xio_connect_places (id,name,record,record_sha256,version,created_at,updated_at,updated_by)
             VALUES ($1,$2,$3::jsonb,$4,$5,$6,$6,$7) RETURNING *`,
      [record.id, record.name, JSON.stringify(record), sha256, version, stamp, actor])).rows[0];
      await client.query(`INSERT INTO xio_connect_place_versions (place_id,version,record,record_sha256,created_at,created_by)
        VALUES ($1,$2,$3::jsonb,$4,$5,$6)`, [record.id, version, JSON.stringify(record), sha256, stamp, actor]);
      return { ...placeSummary(row), changed: true };
    });
  }

  /** @param {unknown} placeId */
  function placeIdOf(placeId) {
    if (typeof placeId !== 'string' || !PLACE_ID.test(placeId)) bad('Give a building id such as "elm-street-12".');
    return placeId;
  }

  /** @param {string} placeId @param {{ version?: number }} [options] */
  async function getPlace(placeId, { version } = {}) {
    const id = placeIdOf(placeId);
    await initialize();
    const row = (await pool.query('SELECT * FROM xio_connect_places WHERE id=$1', [id])).rows[0];
    if (!row) throw new ConnectorError(404, 'place-not-found', `No building ${id} is stored.`);
    if (version === undefined) return { ...placeSummary(row), record: json(row.record) };
    const old = (await pool.query('SELECT * FROM xio_connect_place_versions WHERE place_id=$1 AND version=$2', [id, version])).rows[0];
    if (!old) throw new ConnectorError(404, 'version-not-found', `Building ${id} has no version ${version}.`);
    return { ...placeSummary(row), version: Number(old.version), record_sha256: old.record_sha256, record: json(old.record),
      saved_at: iso(old.created_at), saved_by: old.created_by };
  }

  /** @param {string} placeId */
  async function listVersions(placeId) {
    const id = placeIdOf(placeId);
    await initialize();
    const { rows } = await pool.query('SELECT version, record_sha256, created_at, created_by FROM xio_connect_place_versions WHERE place_id=$1 ORDER BY version DESC', [id]);
    return rows.map((row) => ({ version: Number(row.version), record_sha256: row.record_sha256, saved_at: iso(row.created_at), saved_by: row.created_by }));
  }

  async function listPlaces() {
    await initialize();
    const { rows } = await pool.query(`SELECT p.*,
        (SELECT count(*) FROM xio_connect_links l WHERE l.place_id=p.id AND l.revoked_at IS NULL AND (l.expires_at IS NULL OR l.expires_at > $1)) AS active_links,
        (SELECT max(l.last_used_at) FROM xio_connect_links l WHERE l.place_id=p.id) AS last_used_at
      FROM xio_connect_places p ORDER BY p.id`, [time()]);
    return rows.map((row) => ({ ...placeSummary(row), active_links: Number(row.active_links), last_used_at: iso(row.last_used_at) }));
  }

  /** Turning a building off stops every link to it at once; turning it on restores the links that are still active. @param {string} placeId @param {boolean} disabled */
  async function setPlaceDisabled(placeId, disabled) {
    const id = placeIdOf(placeId);
    await initialize();
    const row = (await pool.query('UPDATE xio_connect_places SET disabled_at=$2 WHERE id=$1 RETURNING *', [id, disabled ? time() : null])).rows[0];
    if (!row) throw new ConnectorError(404, 'place-not-found', `No building ${id} is stored.`);
    return placeSummary(row);
  }

  /**
   * A new private link. The secret is returned here and never again.
   * @param {string} placeId @param {{ label: string, by: string, days?: number | null, review?: boolean, packet?: any }} options
   */
  async function mintLink(placeId, { label, by, days = null, review = false, packet = null } = { label: '', by: '' }) {
    const id = placeIdOf(placeId);
    if (typeof review !== 'boolean') bad('The review permission must be true or false.');
    const linkLabel = name(label, 'a label that says who the link is for, such as "Front desk"', CONNECTOR_LIMITS.label);
    const actor = name(by, 'who is making the link', CONNECTOR_LIMITS.actor);
    if (days !== null && days !== undefined && (!Number.isInteger(days) || days < 1 || days > CONNECTOR_LIMITS.linkDays)) {
      bad(`A link can last from 1 to ${CONNECTOR_LIMITS.linkDays} days, or leave the days out for no end date.`);
    }
    await initialize();
    const stamp = time();
    const expires = days ? new Date(now() + days * DAY).toISOString() : null;
    const token = newLinkToken();
    const linkId = `lnk_${randomBytes(12).toString('hex')}`;
    const row = await transaction(async (client) => {
      const place = (await client.query('SELECT id, disabled_at, version, record FROM xio_connect_places WHERE id=$1 FOR UPDATE', [id])).rows[0];
      if (!place) throw new ConnectorError(404, 'place-not-found', `No building ${id} is stored. Save its record first.`);
      const active = Number((await client.query(`SELECT count(*) AS n FROM xio_connect_links
        WHERE place_id=$1 AND revoked_at IS NULL AND (expires_at IS NULL OR expires_at > $2)`, [id, stamp])).rows[0].n);
      if (active >= CONNECTOR_LIMITS.activeLinksPerPlace) {
        throw new ConnectorError(409, 'link-limit', `Building ${id} already has ${active} active links. Revoke one before making another.`);
      }
      const encoded = packet === null ? null : checkPacketAttachment(packet, json(place.record));
      return (await client.query(`INSERT INTO xio_connect_links
          (id,place_id,digest,label,created_at,created_by,expires_at,can_review,packet,packet_version)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb,$10) RETURNING *`,
      [linkId, id, linkDigest(token), linkLabel, stamp, actor, expires, review, encoded, encoded ? place.version : null])).rows[0];
    });
    return { link: linkSummary(row), token };
  }

  /** @param {string} linkId @param {{ by: string }} who @returns {Promise<{ link: any, changed: boolean }>} */
  async function revokeLink(linkId, { by } = { by: '' }) {
    if (typeof linkId !== 'string' || !LINK_ID.test(linkId)) bad('Give a link id such as lnk_0123456789abcdef01234567.');
    const actor = name(by, 'who is revoking the link', CONNECTOR_LIMITS.actor);
    await initialize();
    const updated = (await pool.query('UPDATE xio_connect_links SET revoked_at=$2, revoked_by=$3 WHERE id=$1 AND revoked_at IS NULL RETURNING *',
      [linkId, time(), actor])).rows[0];
    if (updated) return { link: linkSummary(updated), changed: true };
    const existing = (await pool.query('SELECT * FROM xio_connect_links WHERE id=$1', [linkId])).rows[0];
    if (!existing) throw new ConnectorError(404, 'link-not-found', `No link ${linkId} exists.`);
    return { link: linkSummary(existing), changed: false };
  }

  /** Every link to a building, newest first, without secrets or digests. @param {string} placeId */
  async function listLinks(placeId) {
    const id = placeIdOf(placeId);
    await initialize();
    // Keep potentially large attachments and capability digests out of inventory queries.
    const { rows } = await pool.query(`SELECT id, place_id, label, can_review, packet_version, created_at, created_by,
      expires_at, revoked_at, revoked_by, last_used_at FROM xio_connect_links WHERE place_id=$1 ORDER BY created_at DESC, id`, [id]);
    return rows.map(linkSummary);
  }

  /**
   * The building behind a link, if the link is active and the building is on.
   * @param {string} token
   * @returns {Promise<{ link: { id: string, label: string, review: boolean, packet?: any }, place: { id: string, version: number, record: any } } | null>}
   */
  async function resolveLink(token) {
    if (typeof token !== 'string' || !LINK_TOKEN.test(token)) return null;
    await initialize();
    const row = (await pool.query(`SELECT l.id AS link_id, l.label, l.can_review,
        CASE WHEN l.packet_version=p.version THEN l.packet END AS packet, p.id AS place_id, p.version, p.record
      FROM xio_connect_links l JOIN xio_connect_places p ON p.id=l.place_id
      WHERE l.digest=$1 AND l.revoked_at IS NULL AND (l.expires_at IS NULL OR l.expires_at > $2) AND p.disabled_at IS NULL`,
    [linkDigest(token), time()])).rows[0];
    if (!row) return null;
    const place = { id: row.place_id, version: Number(row.version), record: json(row.record) };
    const link = { id: row.link_id, label: row.label, review: row.can_review === true };
    if (row.packet) {
      try {
        const packet = json(row.packet);
        checkPacketAttachment(packet, place.record);
        return { link: { ...link, packet }, place };
      } catch {
        // A malformed or outdated attachment must never escape through the building link.
      }
    }
    return { link, place };
  }

  // Re-check authority under locks rather than trusting a connector's cached
  // view of the link. All mutations take the building lock before the link.
  async function lockReviewSource(client, placeId, linkId, version) {
    const place = (await client.query('SELECT version, disabled_at FROM xio_connect_places WHERE id=$1 FOR UPDATE', [placeId])).rows[0];
    const link = (await client.query(`SELECT can_review, revoked_at, expires_at FROM xio_connect_links
      WHERE id=$1 AND place_id=$2 FOR UPDATE`, [linkId, placeId])).rows[0];
    if (!place || place.disabled_at || !link?.can_review || link.revoked_at ||
        (link.expires_at && new Date(link.expires_at).getTime() <= now())) {
      throw new ConnectorError(403, 'review-unavailable', 'An active review link for this building is required.');
    }
    if (Number(place.version) !== version) {
      throw new ConnectorError(409, 'stale-version', 'The building record has changed. Review it again before requesting a decision.');
    }
  }

  // A request can only enter the inbox. It never changes a building, sends
  // messages, moves money or grants an external capability.
  async function requestReview({ placeId, linkId, version, summary, evidence, amountCents, currency }) {
    placeIdOf(placeId);
    if (typeof linkId !== 'string' || !LINK_ID.test(linkId)) bad('A valid review link id is required.');
    requireVersion(version);
    const text = name(summary, 'a summary', CONNECTOR_LIMITS.reviewText);
    const reference = name(evidence, 'an evidence reference', CONNECTOR_LIMITS.reviewText);
    if (!Number.isSafeInteger(amountCents) || amountCents < 0 || amountCents > 100000000) bad('Give an amount in whole cents between 0 and 100000000.');
    if (currency !== 'CAD' && currency !== 'USD') bad('Choose CAD or USD.');
    const fingerprint = digest(canonicalJson({ text, reference, amountCents, currency }));
    await initialize();
    return transaction(async (client) => {
      await lockReviewSource(client, placeId, linkId, version);
      const rows = (await client.query(`SELECT id, version, status, fingerprint FROM xio_connect_reviews
        WHERE link_id=$1 AND version=$2`, [linkId, version])).rows;
      const duplicate = rows.find((item) => item.fingerprint === fingerprint);
      if (duplicate) return receipt(duplicate);
      if (rows.length >= CONNECTOR_LIMITS.reviewsPerLinkVersion) {
        throw new ConnectorError(429, 'review-limit', 'This link has reached its request limit for this building version.');
      }
      const id = `rev_${randomBytes(12).toString('hex')}`;
      const row = (await client.query(`INSERT INTO xio_connect_reviews
        (id,link_id,version,fingerprint,summary,evidence,amount_cents,currency,created_at)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING id,status,version`,
      [id, linkId, version, fingerprint, text, reference, amountCents, currency, time()])).rows[0];
      return receipt(row);
    });
  }

  // The requesting link can see only the status of its own request. An old
  // decision remains in the history but never transfers to a newer version.
  async function getReview({ placeId, linkId, id }) {
    placeIdOf(placeId);
    requireReviewId(id);
    if (typeof linkId !== 'string' || !LINK_ID.test(linkId)) bad('A valid review link id is required.');
    await initialize();
    const row = (await pool.query(`SELECT r.id, r.status, r.version, p.version AS current_version
      FROM xio_connect_reviews r JOIN xio_connect_links l ON r.link_id=l.id JOIN xio_connect_places p ON p.id=l.place_id
      WHERE p.id=$1 AND l.id=$2 AND r.id=$3 AND l.can_review AND l.revoked_at IS NULL
        AND (l.expires_at IS NULL OR l.expires_at > $4) AND p.disabled_at IS NULL`, [placeId, linkId, id, time()])).rows[0];
    if (!row) throw new ConnectorError(404, 'review-not-found', 'No request is available through this link.');
    return { ...receipt(row), stale: Number(row.version) !== Number(row.current_version) };
  }

  /** Owner only. Never forward this collection to the agent. @param {string} placeId */
  async function listReviews(placeId) {
    placeIdOf(placeId);
    await initialize();
    const { rows } = await pool.query(`SELECT r.*, p.version AS current_version, p.disabled_at, l.can_review, l.revoked_at, l.expires_at
      FROM xio_connect_reviews r JOIN xio_connect_links l ON r.link_id=l.id JOIN xio_connect_places p ON p.id=l.place_id
      WHERE p.id=$1 ORDER BY r.created_at DESC, r.id`, [placeId]);
    const at = now();
    return rows.map((row) => ({
      ...receipt(row), linkId: row.link_id, summary: row.summary, evidence: row.evidence, amountCents: Number(row.amount_cents),
      currency: row.currency, createdAt: iso(row.created_at), decidedAt: iso(row.decided_at), decidedBy: row.decided_by,
      reason: row.reason, stale: staleReview(row, at),
    }));
  }

  /** Owner only. The decision is final for this exact proposal and revision. */
  async function decideReview({ placeId, id, version, decision, reason, by }) {
    placeIdOf(placeId);
    requireReviewId(id);
    requireVersion(version);
    const actor = name(by, 'who made the decision', CONNECTOR_LIMITS.actor);
    const note = reason == null || reason === '' ? null : name(reason, 'a reason', CONNECTOR_LIMITS.reviewText);
    if (decision !== 'approved' && decision !== 'rejected') bad('Choose approved or rejected.');
    await initialize();
    return transaction(async (client) => {
      const item = (await client.query(`SELECT r.link_id, r.version FROM xio_connect_reviews r
        JOIN xio_connect_links l ON r.link_id=l.id WHERE l.place_id=$1 AND r.id=$2`, [placeId, id])).rows[0];
      if (!item) throw new ConnectorError(404, 'review-not-found', 'No request belongs to this building with that id.');
      if (Number(item.version) !== version) throw new ConnectorError(409, 'stale-version', 'The request is for a different version.');
      await lockReviewSource(client, placeId, item.link_id, version);
      const row = (await client.query(`UPDATE xio_connect_reviews SET status=$1, decided_at=$2, decided_by=$3, reason=$4
        WHERE id=$5 AND link_id=$6 AND version=$7 AND status='pending' RETURNING id,status,version`,
      [decision, time(), actor, note, id, item.link_id, version])).rows[0];
      if (!row) throw new ConnectorError(409, 'already-decided', 'This request has already been decided.');
      return receipt(row);
    });
  }

  /**
   * Count one tool call. Arguments are never passed to the usage counter.
   * @param {{ placeId: string, linkId: string, tool: string, ok: boolean }} use
   */
  async function recordUse({ placeId, linkId, tool, ok }) {
    if (!COUNTED_TOOLS.includes(tool) || typeof placeId !== 'string' || typeof linkId !== 'string') return;
    await initialize();
    const at = now();
    await pool.query(`INSERT INTO xio_connect_usage_daily (place_id,link_id,day,tool,calls,failures) VALUES ($1,$2,$3::date,$4,1,$5)
      ON CONFLICT (place_id,link_id,day,tool) DO UPDATE SET calls=xio_connect_usage_daily.calls+1,
        failures=xio_connect_usage_daily.failures+EXCLUDED.failures`, [placeId, linkId, dayOf(at), tool, ok ? 0 : 1]);
    // One write every few minutes per link is enough to show a link is alive.
    await pool.query(`UPDATE xio_connect_links SET last_used_at=$2
      WHERE id=$1 AND (last_used_at IS NULL OR last_used_at < $3)`, [linkId, new Date(at).toISOString(), new Date(at - 5 * 60000).toISOString()]);
    // Checked at most once a day per process here; keepUsageTrimmed covers the days nobody asks anything.
    if (at - lastPurge >= DAY) await purgeUsage();
  }

  /** Deletes daily counts older than usageKeepDays. @returns {Promise<number>} how many rows went */
  async function purgeUsage() {
    const at = now();
    // Set before anything waits, so two calls at once cannot both start a run.
    lastPurge = at;
    await initialize();
    const { rowCount } = await pool.query('DELETE FROM xio_connect_usage_daily WHERE day < $1::date', [dayOf(at - CONNECTOR_LIMITS.usageKeepDays * DAY)]);
    return Number(rowCount) || 0;
  }

  /**
   * Deletes a building for good: its record, every version, its links and
   * their usage counts. `confirm` must repeat the id, so a slip cannot do it.
   * @param {string} placeId @param {{ confirm?: string }} [options]
   */
  async function deletePlace(placeId, { confirm } = {}) {
    const id = placeIdOf(placeId);
    if (confirm !== id) bad(`Repeat the building id (${id}) to confirm. Deleting removes its record, every version, its links and their counts, for good.`);
    await initialize();
    return transaction(async (client) => {
      await client.query('SELECT id FROM xio_connect_places WHERE id=$1 FOR UPDATE', [id]);
      const usageRows = (await client.query('DELETE FROM xio_connect_usage_daily WHERE place_id=$1', [id])).rowCount;
      const links = (await client.query('DELETE FROM xio_connect_links WHERE place_id=$1', [id])).rowCount;
      const versions = (await client.query('DELETE FROM xio_connect_place_versions WHERE place_id=$1', [id])).rowCount;
      if ((await client.query('DELETE FROM xio_connect_places WHERE id=$1', [id])).rowCount === 0) {
        throw new ConnectorError(404, 'place-not-found', `No building ${id} is stored.`);
      }
      return { id, deleted: true, versions, links, usage_rows: usageRows };
    });
  }

  /**
   * Daily counts for the last `days` days (today included), per building and tool.
   * @param {{ days?: number, placeId?: string }} [options]
   */
  async function usage({ days = 28, placeId } = {}) {
    if (!Number.isInteger(days) || days < 1 || days > CONNECTOR_LIMITS.usageDays) bad(`Ask for 1 to ${CONNECTOR_LIMITS.usageDays} days of usage.`);
    if (placeId !== undefined) placeIdOf(placeId);
    await initialize();
    const since = dayOf(now() - (days - 1) * DAY);
    // Days come back as text: node-postgres reads a DATE as local midnight,
    // which is the previous day anywhere east of UTC.
    const { rows } = await pool.query(`SELECT place_id, to_char(day, 'YYYY-MM-DD') AS day, tool, sum(calls) AS calls,
        sum(failures) AS failures, count(DISTINCT link_id) AS links
      FROM xio_connect_usage_daily WHERE day >= $1::date ${placeId ? 'AND place_id=$2' : ''}
      GROUP BY place_id, day, tool ORDER BY day DESC, place_id, tool`, placeId ? [since, placeId] : [since]);
    return {
      since,
      until: dayOf(now()),
      rows: rows.map((row) => ({ place_id: row.place_id, day: row.day, tool: row.tool,
        calls: Number(row.calls), failures: Number(row.failures), links: Number(row.links) })),
    };
  }

  /**
   * The pilot gate: did each building get at least one answered question in
   * each of the last `weeks` seven-day windows (ending today)? The gate passes
   * when at least `need` buildings did.
   * @param {{ weeks?: number, need?: number }} [options]
   */
  async function gate({ weeks = 2, need = 3 } = {}) {
    if (!Number.isInteger(weeks) || weeks < 1 || weeks > 12) bad('Ask about 1 to 12 weeks.');
    if (!Number.isInteger(need) || need < 1) bad('Say how many buildings must pass, at least 1.');
    await initialize();
    const windows = Array.from({ length: weeks }, (_, index) => ({
      from: dayOf(now() - ((index + 1) * 7 - 1) * DAY),
      to: dayOf(now() - index * 7 * DAY),
    }));
    const oldest = windows[windows.length - 1].from;
    const places = (await pool.query('SELECT id, name, disabled_at FROM xio_connect_places ORDER BY id')).rows;
    const { rows } = await pool.query(`SELECT place_id, to_char(day, 'YYYY-MM-DD') AS day, sum(calls - failures) AS answered
      FROM xio_connect_usage_daily WHERE day >= $1::date GROUP BY place_id, day`, [oldest]);
    const byPlace = new Map();
    for (const row of rows) {
      if (!byPlace.has(row.place_id)) byPlace.set(row.place_id, []);
      byPlace.get(row.place_id).push({ day: row.day, answered: Number(row.answered) });
    }
    const buildings = places.map((place) => {
      const days = byPlace.get(place.id) || [];
      const perWeek = windows.map((window) => {
        const inWindow = days.filter((item) => item.day >= window.from && item.day <= window.to);
        const answered = inWindow.reduce((sum, item) => sum + item.answered, 0);
        return { from: window.from, to: window.to, answered, active_days: inWindow.filter((item) => item.answered > 0).length };
      });
      return { id: place.id, name: place.name, disabled: Boolean(place.disabled_at), weeks: perWeek,
        passes: !place.disabled_at && perWeek.every((week) => week.answered > 0) };
    });
    const passing = buildings.filter((building) => building.passes).length;
    return { as_of: dayOf(now()), weeks, need, passing, total: buildings.length, passes: passing >= need, buildings };
  }

  // Owner plans never flow into the private link tools. Recompute outside a
  // transaction, then check the building and lock it before every write.
  async function lockReplayPlace(client, placeId, version) {
    const row = (await client.query('SELECT version, disabled_at FROM xio_connect_places WHERE id=$1 FOR UPDATE', [placeId])).rows[0];
    if (!row) throw new ConnectorError(404, 'place-not-found', 'No such building is stored.');
    if (row.disabled_at) throw new ConnectorError(409, 'place-disabled', 'This building is disabled.');
    if (Number(row.version) !== version) throw new ConnectorError(409, 'stale-version', 'Reload this building and check its new version.');
  }

  function replayRecord(row) {
    return {
      ...json(row.proposal), id: row.id, placeId: row.place_id, version: Number(row.version),
      createdAt: iso(row.created_at), createdBy: row.created_by, decision: row.decision,
      reason: row.reason, decidedAt: iso(row.decided_at), decidedBy: row.decided_by,
      outcome: json(row.outcome), recordedAt: iso(row.recorded_at), recordedBy: row.recorded_by,
      stale: Boolean(row.stale), simulationOnly: true, hardwareCommands: false, physicalValidated: false,
    };
  }

  async function listReplays(placeId) {
    placeIdOf(placeId);
    await initialize();
    const { rows } = await pool.query(`SELECT r.*, (p.version <> r.version OR p.disabled_at IS NOT NULL) AS stale
      FROM xio_connect_replays r JOIN xio_connect_places p ON p.id=r.place_id
      WHERE r.place_id=$1 ORDER BY r.version DESC, r.created_at DESC, r.id LIMIT $2`,
    [placeId, CONNECTOR_LIMITS.replaysPerVersion]);
    return rows.map(replayRecord);
  }

  let runningReplays = 0;
  async function proposeReplay(placeId, input, { by }) {
    placeIdOf(placeId);
    const actor = name(by, 'the proposer', CONNECTOR_LIMITS.actor);
    const fields = ['config', 'site'];
    if (input && Object.hasOwn(input, 'basedOnReplayId')) fields.push('basedOnReplayId');
    const { version, planId, config, site, basedOnReplayId } = checkReplayRequest(input, fields);
    if (fields.length === 3 && (typeof basedOnReplayId !== 'string' || !/^rpl_[a-f0-9]{24}$/.test(basedOnReplayId)))
      bad('Use the original saved replay id for a feedback trial.');
    if (site?.world?.provenance !== 'observed' || !exactKeys(site, ['schema', 'world', 'robot', 'goal', 'additions'])) {
      bad('Use the route fields of an observed site. Demo geometry, sensors and recordings cannot be attached.');
    }
    await initialize();
    if (runningReplays >= 2) throw new ConnectorError(429, 'replay-busy', 'Other replays are running. Retry shortly.');
    runningReplays++;
    let forecast;
    try {
      forecast = await executeSpatialEngine({ config, site }, { workerPath: replayWorker });
    } catch (error) {
      if (error instanceof ProjectError) throw new ConnectorError(error.status, error.code, error.message);
      throw error;
    } finally {
      runningReplays--;
    }
    if (forecast.planId !== planId) throw new ConnectorError(409, 'stale-plan', 'Run the current plan again before saving.');
    return transaction(async (client) => {
      await lockReplayPlace(client, placeId, version);
      let lineage = {};
      if (basedOnReplayId) {
        const original = (await client.query('SELECT * FROM xio_connect_replays WHERE place_id=$1 AND id=$2 FOR UPDATE',
          [placeId, basedOnReplayId])).rows[0];
        if (!original || Number(original.version) !== version || original.decision !== 'approved' || !original.outcome)
          throw new ConnectorError(409, 'feedback-unavailable', 'Reload an approved operator report from this building version.');
        const from = replayRecord(original);
        const basedOn = feedbackReference({ ...from, id:from.planId, receipt:{receiptId:from.receiptId} }, from);
        if (!basedOn || from.outcome.source !== 'operator' || from.planId === planId ||
            !sameFeedbackGoal(from.config,forecast.config) || spatialEngineCanonical(from.site) !== spatialEngineCanonical(site))
          throw new ConnectorError(409, 'feedback-mismatch', 'Keep the original reviewed site and business goal, and test a different scenario.');
        lineage = {basedOnReplayId,basedOn};
      }
      const previous = (await client.query('SELECT * FROM xio_connect_replays WHERE place_id=$1 AND version=$2 AND plan_id=$3',
        [placeId, version, planId])).rows[0];
      if (previous) {
        if (basedOnReplayId && json(previous.proposal).basedOnReplayId !== basedOnReplayId)
          throw new ConnectorError(409, 'feedback-existing', 'This plan already has a review. Select another scenario for a fresh feedback trial.');
        return replayRecord(previous);
      }
      const total = (await client.query('SELECT count(*) AS n FROM xio_connect_replays WHERE place_id=$1 AND version=$2',
        [placeId, version])).rows[0];
      if (Number(total.n) >= CONNECTOR_LIMITS.replaysPerVersion) throw new ConnectorError(429, 'replay-limit', 'This building version has reached its replay limit.');
      const id = `rpl_${randomBytes(12).toString('hex')}`;
      const decision = forecast.status === 'hold' ? 'held' : 'pending';
      const row = (await client.query(`INSERT INTO xio_connect_replays
        (id, place_id, version, plan_id, proposal, decision, created_at, created_by)
        VALUES ($1,$2,$3,$4,$5::jsonb,$6,$7,$8) RETURNING *`,
      [id, placeId, version, planId, JSON.stringify({ ...forecast, site, ...lineage }), decision, time(), actor])).rows[0];
      return replayRecord(row);
    });
  }

  async function updateReplay(placeId, id, input, { by }, mode) {
    placeIdOf(placeId);
    if (typeof id !== 'string' || !/^rpl_[a-f0-9]{24}$/.test(id)) bad('Use a saved replay id.');
    const actor = name(by, 'the reviewer', CONNECTOR_LIMITS.actor);
    const deciding = mode === 'decision';
    const { version, planId, decision, reason, outcome } = checkReplayRequest(input, deciding ? ['decision', 'reason'] : ['outcome']);
    if (deciding && !['approved', 'declined'].includes(decision)) bad('Choose approved or declined.');
    await initialize();
    return transaction(async (client) => {
      await lockReplayPlace(client, placeId, version);
      const row = (await client.query('SELECT * FROM xio_connect_replays WHERE place_id=$1 AND id=$2 FOR UPDATE',
        [placeId, id])).rows[0];
      if (!row) throw new ConnectorError(404, 'replay-not-found', 'This replay is not on file for the building.');
      if (Number(row.version) !== version || row.plan_id !== planId) {
        throw new ConnectorError(409, 'stale-plan', 'Review the exact plan saved against this building version.');
      }
      if (deciding) {
        if (row.decision !== 'pending') throw new ConnectorError(409, 'decision-closed', 'This plan is held or already decided.');
        return replayRecord((await client.query(`UPDATE xio_connect_replays
          SET decision=$3, reason=$4, decided_at=$5, decided_by=$6 WHERE id=$1 AND place_id=$2 RETURNING *`,
        [id, placeId, decision, name(reason, 'a decision reason', CONNECTOR_LIMITS.reviewText), time(), actor])).rows[0]);
      }
      if (row.decision !== 'approved' || row.outcome !== null) {
        throw new ConnectorError(409, 'outcome-unavailable', 'Record one outcome for an approved replay.');
      }
      checkReplayOutcome(outcome, json(row.proposal).config.trips);
      return replayRecord((await client.query(`UPDATE xio_connect_replays
        SET outcome=$3::jsonb, recorded_at=$4, recorded_by=$5 WHERE id=$1 AND place_id=$2 RETURNING *`,
      [id, placeId, JSON.stringify(outcome), time(), actor])).rows[0]);
    });
  }

  async function status() {
    try {
      await initialize();
      await pool.query('SELECT 1');
      return { available: true };
    } catch {
      return { available: false };
    }
  }

  async function close() { if (ownPool) await pool.end(); }

  return {
    enabled: enabled && !!pool,
    initialize,
    putPlace,
    getPlace,
    listVersions,
    listPlaces,
    setPlaceDisabled,
    deletePlace,
    mintLink,
    revokeLink,
    listLinks,
    resolveLink,
    requestReview,
    getReview,
    listReviews,
    decideReview,
    proposeReplay,
    listReplays,
    decideReplay: (placeId, id, input, actor) => updateReplay(placeId, id, input, actor, 'decision'),
    recordReplayOutcome: (placeId, id, input, actor) => updateReplay(placeId, id, input, actor, 'outcome'),
    recordUse,
    purgeUsage,
    usage,
    gate,
    status,
    close,
  };
}

/**
 * Deletes old usage counts shortly after the server starts and then once a day.
 * Without it they went only when someone used a link, so the counts of a
 * building nobody asks about any more could outlive what /connect/privacy/
 * promises. A failed run is logged without details and tried again a day later.
 * @param {{ enabled: boolean, purgeUsage: () => Promise<number> }} store
 * @param {{ firstMs?: number, everyMs?: number, warn?: (message: string) => void }} [options]
 * @returns {() => void} stops it
 */
export function keepUsageTrimmed(store, { firstMs = 60000, everyMs = DAY, warn = console.warn } = {}) {
  if (!store.enabled) return () => {};
  const run = () => { store.purgeUsage().catch(() => warn('XIO Connect could not delete old usage counts. It will try again in a day.')); };
  const first = setTimeout(run, firstMs);
  const daily = setInterval(run, everyMs);
  // Neither timer may hold the process open by itself.
  first.unref();
  daily.unref();
  return () => { clearTimeout(first); clearInterval(daily); };
}
