import { LIMITS, normalizeWorld, planningGate } from './core.mjs';
import { validRetailCheckDigit } from './shelf-barcode.mjs';
import { hashSourceFile, MAX_PROJECT_OBJECT_BYTES } from './projects-client.mjs';

const SCHEMA = 'brainsnn.shelf-inventory.v1';
export const INVENTORY_LIMITS = Object.freeze({
  sources: 256, shelves: 512, sightings: 4096, jsonBytes: 8 * 1024 ** 2,
});
const REVIEW_STATES = new Set(['pending', 'accepted', 'rejected']);

function requireValue(condition, message) {
  if (!condition) throw new Error(message);
}

function text(value, field, maxLength = 120) {
  requireValue(typeof value === 'string' && value.length <= maxLength && value.trim()
    && !/[\u0000-\u001f\u007f]/u.test(value), `Enter a valid ${field} (up to ${maxLength} characters).`);
  return value.trim();
}

function number(value, label, min, max) {
  requireValue(Number.isFinite(value) && value >= min && value <= max, `${label} must be between ${min} and ${max}.`);
  return value;
}

function checkedHash(value) {
  requireValue(typeof value === 'string' && /^[a-f0-9]{64}$/.test(value), 'A source requires its full SHA-256.');
  return value;
}

function sourceRecord(source) {
  requireValue(source?.kind === 'video' || source?.kind === 'image', 'Choose an image or video source.');
  requireValue(Number.isSafeInteger(source.size) && source.size > 0 && source.size <= MAX_PROJECT_OBJECT_BYTES,
    'Choose a nonempty source up to 2 GiB.');
  return { name: text(source.name, 'source name', 255), sha256: checkedHash(source.sha256), size: source.size, kind: source.kind };
}

export async function bindSource(file, options) {
  const kind = file?.type?.split('/')[0];
  requireValue(kind === 'video' || kind === 'image', 'Choose an image or video source.');
  const name = text(file.name, 'source name', 255);
  return sourceRecord({ name, kind, size: file.size, sha256: await hashSourceFile(file, options) });
}

export function createInventory({ name, widthM, depthM }) {
  return {
    schema: SCHEMA, name: text(name, 'floor plan name', 160),
    widthM: number(widthM, 'Plan width in metres', 0.01, 10000),
    depthM: number(depthM, 'Plan depth in metres', 0.01, 10000),
    sources: [], shelves: [], sightings: [],
  };
}

function readJson(value, maxBytes, sizeMessage) {
  if (typeof value !== 'string') return value;
  requireValue(value.length <= maxBytes && new TextEncoder().encode(value).length <= maxBytes, sizeMessage);
  return JSON.parse(value);
}

export function createInventoryFromWorld(input) {
  const world = normalizeWorld(readJson(input, LIMITS.json, 'Choose a World Builder map up to 2 MiB.'));
  return { ...createInventory({ name: world.name, widthM: world.width, depthM: world.depth }), world };
}

export function inventoryPlanningHold(inventory) {
  return planningGate(inventory.world);
}

function shelfRecord(shelf, inventory) {
  return {
    id: text(shelf?.id, 'shelf ID'), label: text(shelf.label, 'shelf label'),
    xM: number(shelf.xM, 'Shelf X position', 0, inventory.widthM),
    zM: number(shelf.zM, 'Shelf Z position', 0, inventory.depthM),
  };
}

function sightingRecord(sighting, review, source, shelfExists) {
  requireValue(source && shelfExists, 'Each sighting must reference an existing source and shelf.');
  requireValue(REVIEW_STATES.has(review), 'Choose a valid review decision.');
  const timeS = sighting.timeS === undefined ? 0 : sighting.timeS;
  return {
    id: text(sighting.id, 'sighting ID'), sku: text(sighting.sku, 'SKU'),
    sourceSha256: source.sha256, shelfId: sighting.shelfId,
    u: number(sighting.u, 'Frame X fraction', 0, 1), v: number(sighting.v, 'Frame Y fraction', 0, 1),
    timeS: number(timeS, 'Source time in seconds', 0, source.kind === 'image' ? 0 : 86400),
    confidence: number(sighting.confidence, 'Sighting confidence', 0, 1), review,
  };
}

function hasRoom(records, limit, label) {
  requireValue(records.length < limit, `Use up to ${limit} ${label} per plan.`);
}

export function addSource(inventory, source) {
  const record = sourceRecord(source);
  const prior = inventory.sources.find(item => item.sha256 === record.sha256);
  if (prior) {
    requireValue(prior.kind === record.kind && prior.size === record.size, 'Source metadata conflicts with the recorded bytes.');
    return inventory;
  }
  hasRoom(inventory.sources, INVENTORY_LIMITS.sources, 'sources');
  return { ...inventory, sources: [...inventory.sources, record] };
}

function appendIdentified(inventory, field, record) {
  const rows = inventory[field];
  hasRoom(rows, INVENTORY_LIMITS[field], field);
  requireValue(!rows.some(row => row.id === record.id), `Duplicate ID in ${field}.`);
  return { ...inventory, [field]: [...rows, record] };
}

export function addShelf(inventory, shelf) {
  return appendIdentified(inventory, 'shelves', shelfRecord(shelf, inventory));
}

export function addSighting(inventory, sighting) {
  const source = inventory.sources.find(row => row.sha256 === sighting?.sourceSha256);
  const shelfExists = inventory.shelves.some(row => row.id === sighting?.shelfId);
  return appendIdentified(inventory, 'sightings', sightingRecord(sighting, 'pending', source, shelfExists));
}

export function reviewSighting(inventory, id, review) {
  requireValue(REVIEW_STATES.has(review), 'Choose a valid review decision.');
  const index = inventory.sightings.findIndex(row => row.id === id);
  requireValue(index >= 0, 'Choose an existing sighting.');
  const sightings = inventory.sightings.slice();
  sightings[index] = { ...sightings[index], review };
  return { ...inventory, sightings };
}

// UPC-A and its leading-zero EAN-13 representation identify the same trade item.
// Apply this only to complete, valid UPC-A values. Keep the recorded SKU verbatim.
function skuLookupKey(value) {
  if (typeof value !== 'string') return '';
  const sku = value.trim().toUpperCase();
  return sku.length === 12 && validRetailCheckDigit(sku) ? '0' + sku : sku;
}

// Multiple accepted shelf locations can reflect a real duplicate display. Preserve every
// location for review rather than silently picking the highest-confidence robot target.
export function lookupSku(inventory, sku) {
  const key = skuLookupKey(sku);
  const sightings = inventory.sightings.filter(row => skuLookupKey(row.sku) === key);
  const accepted = new Set(sightings.filter(row => row.review === 'accepted').map(row => row.shelfId));
  const shelves = inventory.shelves.filter(shelf => accepted.has(shelf.id));
  let status = 'missing';
  if (shelves.length > 1) status = 'conflict';
  else if (shelves.length === 1) status = 'located';
  else if (sightings.some(row => row.review === 'pending')) status = 'pending';
  return { status, shelves, sightings };
}

function readRows(input, field, makeRecord, key) {
  const rows = input[field];
  requireValue(Array.isArray(rows) && rows.length <= INVENTORY_LIMITS[field], `Invalid or excessive ${field}.`);
  const seen = new Set();
  return Array.from(rows, row => {
    const record = makeRecord(row);
    requireValue(!seen.has(record[key]), `Duplicate ID in ${field}.`);
    seen.add(record[key]);
    return record;
  });
}

export function parseInventory(value) {
  value = readJson(value, INVENTORY_LIMITS.jsonBytes, 'Choose an inventory JSON up to 8 MiB.');
  requireValue(value?.schema === SCHEMA, 'Choose a BrainSNN shelf inventory v1 file.');
  const inventory = createInventory(value);
  if (value.world !== undefined) {
    const world = normalizeWorld(value.world);
    requireValue(world.width === inventory.widthM && world.depth === inventory.depthM,
      'Inventory dimensions differ from the bound World Builder map.');
    inventory.world = world;
  }
  inventory.sources = readRows(value, 'sources', sourceRecord, 'sha256');
  inventory.shelves = readRows(value, 'shelves', row => shelfRecord(row, inventory), 'id');
  const sources = new Map(inventory.sources.map(row => [row.sha256, row]));
  const shelves = new Set(inventory.shelves.map(row => row.id));
  inventory.sightings = readRows(value, 'sightings', row =>
    sightingRecord(row, row?.review, sources.get(row?.sourceSha256), shelves.has(row?.shelfId)), 'id');
  return inventory;
}
