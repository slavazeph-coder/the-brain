// Building records in progress live in this browser only, in IndexedDB, until
// they are exported or saved to XIO Connect. Photos are stored as bytes, not
// Blobs: WebKit can abort a transaction while cloning large Blobs.

const DB_NAME = 'xio-connect-records-v1';
const RECORDS = 'records';
const PHOTOS = 'photos';

function open(indexedDB = globalThis.indexedDB) {
  if (!indexedDB) return Promise.reject(new Error('This browser cannot keep records (no IndexedDB). Try Safari or Chrome outside private mode.'));
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, 1);
    const timer = setTimeout(() => reject(new Error('Record storage is not responding. Close other tabs of this page and try again.')), 12000);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(RECORDS)) db.createObjectStore(RECORDS, { keyPath: 'key' });
      if (!db.objectStoreNames.contains(PHOTOS)) db.createObjectStore(PHOTOS, { keyPath: 'id' }).createIndex('record', 'record');
    };
    request.onsuccess = () => { clearTimeout(timer); resolve(request.result); };
    request.onerror = () => { clearTimeout(timer); reject(new Error('Record storage could not open. Private browsing can block it.')); };
    request.onblocked = () => { clearTimeout(timer); reject(new Error('Another tab is upgrading record storage. Close it and try again.')); };
  });
}

function run(db, stores, mode, perform) {
  return new Promise((resolve, reject) => {
    let result;
    const tx = db.transaction(stores, mode);
    tx.oncomplete = () => resolve(result);
    tx.onerror = () => reject(tx.error?.name === 'QuotaExceededError'
      ? new Error('This device is out of space for photos. Export the record, then delete an old one here.')
      : new Error('Record storage failed.'));
    tx.onabort = tx.onerror;
    const request = perform(tx);
    if (request) request.onsuccess = () => { result = request.result; };
  });
}

/**
 * key: a local id for the record in progress (its building id can change while
 * the name is typed). Each entry is { key, place, updatedAt }.
 */
export function createRecordStore({ indexedDB } = {}) {
  let pending = null;
  const db = () => (pending ??= open(indexedDB).catch((error) => { pending = null; throw error; }));
  return {
    async list() {
      const rows = await run(await db(), [RECORDS], 'readonly', (tx) => tx.objectStore(RECORDS).getAll());
      return (rows ?? []).sort((a, b) => b.updatedAt - a.updatedAt);
    },
    async get(key) { return run(await db(), [RECORDS], 'readonly', (tx) => tx.objectStore(RECORDS).get(key)); },
    async put(entry) { await run(await db(), [RECORDS], 'readwrite', (tx) => tx.objectStore(RECORDS).put(entry)); return entry; },
    async putPhoto(record, evidence, bytes) {
      await run(await db(), [PHOTOS], 'readwrite', (tx) => tx.objectStore(PHOTOS).put({ id: `${record}|${evidence}`, record, evidence, bytes }));
    },
    async photos(record) {
      const rows = await run(await db(), [PHOTOS], 'readonly', (tx) => tx.objectStore(PHOTOS).index('record').getAll(IDBKeyRange.only(record)));
      return new Map((rows ?? []).map((row) => [row.evidence, new Uint8Array(row.bytes)]));
    },
    async deletePhoto(record, evidence) { await run(await db(), [PHOTOS], 'readwrite', (tx) => tx.objectStore(PHOTOS).delete(`${record}|${evidence}`)); },
    async remove(record) {
      await run(await db(), [RECORDS, PHOTOS], 'readwrite', (tx) => {
        tx.objectStore(RECORDS).delete(record);
        const cursor = tx.objectStore(PHOTOS).index('record').openKeyCursor(IDBKeyRange.only(record));
        cursor.onsuccess = () => { const c = cursor.result; if (c) { tx.objectStore(PHOTOS).delete(c.primaryKey); c.continue(); } };
      });
    },
  };
}

/** Ask the browser to keep this data when space runs low. Harmless if refused. */
export async function askToKeep() {
  try { return await globalThis.navigator?.storage?.persist?.() ?? false; } catch { return false; }
}
