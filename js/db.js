// IndexedDB wrapper. All household data lives here, on the device, and nowhere else.
import { DEFAULT_SETTINGS } from './runway.js';
import { BACKUP_SCHEMA, BACKUP_STORES, checkBackup, countRecords, isPrivateSetting } from './backup.js';

const DB_NAME = 'homebase';
const DB_VERSION = 3; // 2: adds 'checklists' (Phase 6). 3: adds 'meta' (Phase 7: the copy used by "Undo last restore")
const ID_STORES = ['items', 'people', 'pets', 'pins', 'contacts', 'photoQueue', 'blobs', 'checklists'];
const KEY_STORES = ['settings', 'meta'];
export const ALL_STORES = [...ID_STORES, ...KEY_STORES];
// Stores that go into a backup file are listed in backup.js (BACKUP_STORES). Photos (the "blobs" store) and the photo
// queue are not included: blobs are not JSON, and queued photos are temporary. A restored item whose thumbnail is
// missing simply shows no picture. A restore does not touch the photos already on the phone.
const UNDO_KEY = 'restoreUndo';
const BLOCKED_WAIT_MS = 4000;

let dbPromise = null;

function openDB() {
  if (dbPromise) return dbPromise;
  const mine = new Promise((resolve, reject) => {
    const forget = () => { if (dbPromise === mine) dbPromise = null; }; // the next call opens again
    let gaveUp = false;
    let timer = null;
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    // Upgrades only ever ADD stores, so data from older versions stays where it is.
    req.onupgradeneeded = () => {
      const db = req.result;
      for (const s of ID_STORES) if (!db.objectStoreNames.contains(s)) db.createObjectStore(s, { keyPath: 'id' });
      for (const s of KEY_STORES) if (!db.objectStoreNames.contains(s)) db.createObjectStore(s, { keyPath: 'key' });
    };
    req.onsuccess = () => {
      clearTimeout(timer);
      const db = req.result;
      if (gaveUp) { db.close(); return; }
      // a newer version of the app (another tab, or the updated app) needs to upgrade: get out of its way
      db.onversionchange = () => { db.close(); forget(); };
      db.onclose = forget; // the phone closed it on us (low memory, storage cleared)
      resolve(db);
    };
    req.onerror = () => {
      clearTimeout(timer); forget();
      reject(req.error && req.error.name === 'VersionError'
        ? new Error('Your data was saved by a newer version of Home Base. Close the app and open it again to update.')
        : req.error);
    };
    // Another tab still holds the old version. It normally lets go within a moment (onversionchange above), so wait a
    // little before asking for help. If it lets go later still, the next call simply opens the database again.
    req.onblocked = () => {
      timer = setTimeout(() => {
        gaveUp = true; forget();
        reject(new Error('Database is open in another tab. Close other Home Base tabs and reload.'));
      }, BLOCKED_WAIT_MS);
    };
  });
  dbPromise = mine;
  return mine;
}

function wrap(req) {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

function done(tx) {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onabort = () => reject(tx.error || new Error('The change was cancelled')); // a failed write always ends up here
  });
}

// Run `work(tx)` in one all-or-nothing transaction. If anything throws, the transaction is aborted, so nothing in it
// is saved. (Without the abort the browser would still save the steps queued before the error, such as a clear().)
async function atomic(stores, work) {
  const db = await openDB();
  const tx = db.transaction(stores, 'readwrite');
  const finished = done(tx);
  finished.catch(() => {}); // handled below; this stops a "nobody caught this" warning while work() is still running
  try {
    await work(tx);
  } catch (err) {
    try { tx.abort(); } catch { /* it already ended */ }
    await finished.catch(() => {});
    throw tx.error || err;
  }
  await finished;
}

// Everything that belongs in a backup, read inside `tx`. Never includes the API key.
async function readStores(tx) {
  const lists = await Promise.all(BACKUP_STORES.map((s) => wrap(tx.objectStore(s).getAll())));
  const stores = Object.fromEntries(BACKUP_STORES.map((s, i) => [s, lists[i]]));
  stores.settings = stores.settings.filter((r) => !isPrivateSetting(r));
  return stores;
}

// Swap the contents of each store named in `stores`, inside `tx`. This phone's API key stays.
async function writeStores(tx, stores) {
  const key = stores.settings ? await wrap(tx.objectStore('settings').get('apiKey')) : null;
  for (const s of Object.keys(stores)) {
    const st = tx.objectStore(s);
    st.clear();
    for (const rec of stores[s]) if (!(s === 'settings' && isPrivateSetting(rec))) st.put(rec);
  }
  if (key) tx.objectStore('settings').put(key);
}

export async function getAll(store) {
  const db = await openDB();
  return wrap(db.transaction(store, 'readonly').objectStore(store).getAll());
}

export async function get(store, id) {
  const db = await openDB();
  return wrap(db.transaction(store, 'readonly').objectStore(store).get(id));
}

export async function put(store, obj) {
  const db = await openDB();
  const now = new Date().toISOString();
  const rec = { ...obj, updatedAt: now };
  if (!rec.createdAt) rec.createdAt = now;
  const tx = db.transaction(store, 'readwrite');
  tx.objectStore(store).put(rec);
  await done(tx);
  return rec;
}

export async function del(store, id) {
  const db = await openDB();
  const tx = db.transaction(store, 'readwrite');
  tx.objectStore(store).delete(id);
  return done(tx);
}

export async function clear(store) {
  const db = await openDB();
  const tx = db.transaction(store, 'readwrite');
  tx.objectStore(store).clear();
  return done(tx);
}

export function newId() {
  return crypto.randomUUID();
}

export async function getSettings() {
  const rows = await getAll('settings');
  const stored = {};
  for (const r of rows) stored[r.key] = r.value;
  return { ...DEFAULT_SETTINGS, ...stored };
}

export async function saveSettings(partial) {
  const db = await openDB();
  const tx = db.transaction('settings', 'readwrite');
  const st = tx.objectStore('settings');
  const now = new Date().toISOString();
  for (const [key, value] of Object.entries(partial)) st.put({ key, value, updatedAt: now });
  await done(tx);
}

// Flip an outage switch. `work(items, settings)` returns { items, settings } to save. Reading and writing happen in one
// all-or-nothing step, so insulin warm time can't be lost or counted twice.
export async function changeOutage(work) {
  let result = null;
  await atomic(['items', 'settings'], async (tx) => {
    const items = tx.objectStore('items'); const st = tx.objectStore('settings');
    const [all, rows] = await Promise.all([wrap(items.getAll()), wrap(st.getAll())]);
    const before = { ...DEFAULT_SETTINGS, ...Object.fromEntries(rows.map((r) => [r.key, r.value])) };
    const out = work(all, before);
    const updatedAt = new Date().toISOString();
    for (const it of out.items) items.put({ ...it, updatedAt });
    for (const [key, value] of Object.entries(out.settings)) st.put({ key, value, updatedAt });
    const byId = new Map(out.items.map((i) => [i.id, i]));
    result = { items: all.map((i) => byId.get(i.id) || i), settings: { ...before, ...out.settings } };
  });
  return result;
}

export async function exportAll() {
  const db = await openDB();
  // readStores leaves the API key out: backups get AirDropped and emailed.
  const stores = await readStores(db.transaction(BACKUP_STORES, 'readonly'));
  return { app: 'home-base', schema: BACKUP_SCHEMA, exportedAt: new Date().toISOString(), stores };
}

// How many records this phone holds, by store.
export async function countAll() {
  return countRecords((await exportAll()).stores);
}

// Replace this phone's data with a backup. The file is checked first, then one transaction saves an undo copy and
// swaps the data: it all happens or none of it does. Returns the checked backup (see checkBackup).
export async function importAll(obj) {
  const checked = checkBackup(obj);
  if (checked.error) throw new Error(checked.error);
  await atomic([...BACKUP_STORES, 'meta'], async (tx) => {
    const before = await readStores(tx);
    tx.objectStore('meta').put({ key: UNDO_KEY, savedAt: new Date().toISOString(), stores: before });
    await writeStores(tx, checked.stores);
  });
  return checked;
}

// The copy made by the last restore: { savedAt, counts }, or null.
export async function getUndoInfo() {
  const rec = await get('meta', UNDO_KEY);
  return rec ? { savedAt: rec.savedAt, counts: countRecords(rec.stores) } : null;
}

// Put back what was here before the last restore, then drop the copy.
export async function undoLastRestore() {
  await atomic([...BACKUP_STORES, 'meta'], async (tx) => {
    const rec = await wrap(tx.objectStore('meta').get(UNDO_KEY));
    if (!rec) throw new Error('There is no restore to undo.');
    await writeStores(tx, rec.stores);
    tx.objectStore('meta').delete(UNDO_KEY);
  });
}

// Wipes every store, including the undo copy (used by "Erase all data").
export async function eraseAll() {
  const db = await openDB();
  const tx = db.transaction(ALL_STORES, 'readwrite');
  for (const s of ALL_STORES) tx.objectStore(s).clear();
  return done(tx);
}

export async function requestPersist() {
  if (navigator.storage && navigator.storage.persist) {
    try { return await navigator.storage.persist(); } catch { return false; }
  }
  return false;
}
