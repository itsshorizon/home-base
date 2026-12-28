// Backup checks: pure logic. No DOM and no storage, so it can be tested in Node.
// The rule: look at the WHOLE file before anything on the phone is touched. Small problems are repaired and
// listed as a note the user can read. We only refuse a file when nothing in it can be used, or it was made by
// a newer app, because it may be the only backup the family has.
import { DEFAULT_SETTINGS } from './runway.js';

export const BACKUP_SCHEMA = 1;
export const MAX_BACKUP_BYTES = 50 * 1024 * 1024; // a real backup is text only and well under 5 MB

// Stores that go into a backup file, with the words shown to the user.
export const STORE_LABELS = {
  items: 'Inventory items', people: 'People', pets: 'Pets', pins: 'Map pins', contacts: 'Contacts',
  checklists: 'Checklists', settings: 'Settings and plans',
};
export const BACKUP_STORES = Object.keys(STORE_LABELS);

const ONE = { items: 'Item', people: 'Person', pets: 'Pet', pins: 'Map pin', contacts: 'Contact', checklists: 'Checklist', settings: 'Setting' };
const UNSAFE_KEYS = ['__proto__', 'constructor', 'prototype'];

const own = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const isBlank = (v) => v === null || v === undefined || (typeof v === 'string' && !v.trim());
const isNumeric = (v) => !isBlank(v) && (typeof v === 'number' || typeof v === 'string') && Number.isFinite(Number(v));
const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const show = (v) => { const s = typeof v === 'string' ? v : JSON.stringify(v); return s.length > 30 ? `${s.slice(0, 30)}…` : s; };

// The API key belongs to this phone. It never goes in or comes out of a backup.
export const isPrivateSetting = (rec) => !!rec && rec.key === 'apiKey';

// File text -> { obj } or { error }
export function parseBackupText(text) {
  const t = String(text ?? '').replace(/^\uFEFF/, '').trim();
  if (!t) return { error: 'That file is empty. If it is in iCloud, open the Files app and let it finish downloading, then try again.' };
  try {
    return { obj: JSON.parse(t) };
  } catch {
    if (t[0] === '{' && /"home-base"/.test(t.slice(0, 200))) {
      return { error: 'This backup is damaged or cut short, so it can\'t be read. Try another copy of the file.' };
    }
    return { error: 'That file is not a readable backup (it is not valid JSON).' };
  }
}

// ---------- repairing single records ----------

// Collects the names of the fields that had to be changed on one record.
function fixer(rec) {
  const lost = [];
  return {
    lost,
    text(o, key, label = key) {
      if (!own(o, key) || o[key] === null || o[key] === undefined || typeof o[key] === 'string') return;
      if (typeof o[key] === 'number' || typeof o[key] === 'boolean') { o[key] = String(o[key]); return; }
      delete o[key]; lost.push(label);
    },
    number(o, key, label = key) {
      if (!own(o, key) || isBlank(o[key])) return;
      if (isNumeric(o[key])) { o[key] = Number(o[key]); return; }
      o[key] = null; lost.push(label);
    },
    name(fallback) {
      this.text(rec, 'name');
      if (isBlank(rec.name)) rec.name = fallback;
    },
  };
}

// 'YYYY-MM-DD' (a time after it is dropped), or null if it is not a real date.
function cleanDate(v) {
  const m = typeof v === 'string' ? /^\s*(\d{4})-(\d{2})-(\d{2})(?!\d)/.exec(v) : null;
  if (!m) return null;
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  return d.getUTCMonth() === Number(m[2]) - 1 && d.getUTCDate() === Number(m[3]) ? `${m[1]}-${m[2]}-${m[3]}` : null;
}

// Each one edits `r` (already a copy) and returns extra notes, or null when the record can't be used at all.
const REPAIR = {
  items(r, f) {
    const notes = [];
    f.name('Unnamed item');
    for (const k of ['unit', 'category', 'kind', 'storage', 'location', 'notes', 'instructions', 'medName', 'insulinType', 'brand', 'barcode', 'photoId', 'pack']) f.text(r, k);
    if (isNumeric(r.qty) && Number(r.qty) >= 0) r.qty = Number(r.qty);
    else {
      notes.push(`"${show(r.name)}": the quantity ${isBlank(r.qty) ? 'is missing' : `"${show(r.qty)}" is not a usable number`}. It is set to 0, please count it again.`);
      r.qty = 0;
    }
    for (const [k, word] of [['expires', 'expiry date'], ['openedAt', 'opened date']]) {
      if (!own(r, k)) continue;
      if (isBlank(r[k])) { r[k] = null; continue; }
      const d = cleanDate(r[k]);
      if (!d) notes.push(`"${show(r.name)}": the ${word} "${show(r[k])}" can't be read and is left blank. Please check it.`);
      r[k] = d;
    }
    f.text(r, 'spoiledAt', 'the spoiled mark');
    f.number(r, 'warmHours', 'time out of the fridge');
    if (!isObj(r.perUnit)) { if (!isBlank(r.perUnit)) f.lost.push('amount per unit'); r.perUnit = {}; }
    else {
      const pu = { ...r.perUnit };
      for (const k of Object.keys(pu)) if ((typeof pu[k] === 'object' && pu[k] !== null) || pu[k] === Infinity || pu[k] === -Infinity) { delete pu[k]; f.lost.push('amount per unit'); }
      r.perUnit = pu;
    }
    return notes;
  },

  people(r, f) {
    f.name('Unnamed person');
    for (const k of ['sex', 'bloodType', 'allergies', 'conditions']) f.text(r, k);
    for (const k of ['age', 'weightLb', 'kcalPerDay', 'waterGalPerDay']) f.number(r, k, { weightLb: 'weight', kcalPerDay: 'calories per day', waterGalPerDay: 'water per day' }[k]);
    if (!Array.isArray(r.meds)) { if (!isBlank(r.meds)) f.lost.push('medications'); r.meds = []; }
    r.meds = r.meds.filter((m) => {
      if (isObj(m) && !isBlank(m.name)) return true;
      f.lost.push('a medication');
      return false;
    }).map((m) => {
      const c = { ...m };
      f.text(c, 'name', 'a medication name'); f.text(c, 'dose', 'a medication dose'); f.number(c, 'perDay', 'doses per day');
      return c;
    });
    // Type 1 details: never quietly turn "has diabetes" off. Damaged details become an empty form to fill in again.
    if (r.t1d) {
      if (!isObj(r.t1d)) { r.t1d = {}; f.lost.push('Type 1 diabetes details'); }
      const t = { ...r.t1d };
      for (const k of ['basalUnits', 'bolusUnits', 'pumpChangeDays', 'cgmDays', 'stripsPerDay', 'ketoneStripsPerDay', 'injectionsPerDay']) f.number(t, k, 'some Type 1 diabetes details');
      for (const k of ['pumpType', 'rapidInsulin', 'basalInsulin']) f.text(t, k, 'some Type 1 diabetes details');
      if (t.plan && !isObj(t.plan)) { t.plan = null; f.lost.push('diabetes emergency plan'); }
      if (t.plan) {
        t.plan = { ...t.plan };
        for (const k of Object.keys(t.plan)) if (k !== 'backupBasalUnits') f.text(t.plan, k, 'part of the diabetes emergency plan');
        f.number(t.plan, 'backupBasalUnits', 'backup basal units');
      }
      r.t1d = t;
    }
    return [];
  },

  pets(r, f) {
    f.name('Unnamed pet');
    f.text(r, 'species');
    f.number(r, 'kcalPerDay', 'calories per day'); f.number(r, 'waterGalPerDay', 'water per day');
    return [];
  },

  pins(r, f) {
    f.name('Unnamed pin');
    f.text(r, 'type'); f.text(r, 'notes');
    if (!isNumeric(r.lat) || !isNumeric(r.lon) || Math.abs(Number(r.lat)) > 90 || Math.abs(Number(r.lon)) > 180) return null;
    r.lat = Number(r.lat); r.lon = Number(r.lon);
    return [];
  },

  contacts(r, f) {
    f.name('Unnamed contact');
    f.text(r, 'relation'); f.text(r, 'notes'); f.number(r, 'order');
    if (typeof r.phones === 'string' || typeof r.phones === 'number') r.phones = [{ label: '', number: String(r.phones) }];
    if (!Array.isArray(r.phones)) { if (!isBlank(r.phones)) f.lost.push('phone numbers'); r.phones = []; }
    r.phones = r.phones.map((p) => (typeof p === 'string' || typeof p === 'number' ? { label: '', number: String(p) } : p)).filter((p) => {
      if (isObj(p)) return true;
      f.lost.push('a phone number');
      return false;
    }).map((p) => { const c = { ...p }; f.text(c, 'label', 'a phone label'); f.text(c, 'number', 'a phone number'); return c; });
    return [];
  },

  checklists(r, f) {
    if (!isObj(r.checked)) { if (!isBlank(r.checked)) f.lost.push('check marks'); r.checked = {}; }
    for (const k of ['custom', 'hidden']) {
      const list = Array.isArray(r[k]) ? r[k] : [];
      const good = list.filter(k === 'custom' ? (c) => isObj(c) && !isBlank(c.id) : (c) => typeof c === 'string');
      if (good.length !== list.length || (!Array.isArray(r[k]) && !isBlank(r[k]))) f.lost.push(k === 'custom' ? 'lines you added' : 'hidden lines');
      r[k] = k === 'custom' ? good.map((c) => { const x = { ...c }; f.text(x, 'text', 'the words on a line you added'); return x; }) : good;
    }
    return [];
  },
};

const SETTING_WORDS = { goPlan: 'the go plan', pacePlan: 'the family comms plan', meshNodes: 'the mesh radio list', upkeep: 'the upkeep chores', mapLayers: 'the map layers' };

// Is this value the right shape for this setting? Returns the value to keep, or undefined to use the app's default.
function cleanSetting(key, value) {
  if (['goPlan', 'pacePlan', 'mapLayers', 'upkeep', 'lastOutage'].includes(key)) return value === null || isObj(value) ? value : undefined;
  if (key === 'meshNodes') return Array.isArray(value) ? value.filter(isObj) : undefined;
  if (key === 'dismissedWeakSpots') return Array.isArray(value) ? value.filter((v) => typeof v === 'string') : undefined;
  if (!own(DEFAULT_SETTINGS, key)) return value; // unknown here, maybe from a slightly different version: carry it over
  const def = DEFAULT_SETTINGS[key];
  if (typeof def === 'number') return isNumeric(value) ? Number(value) : undefined;
  if (typeof def === 'boolean' || typeof def === 'string') return typeof value === typeof def ? value : undefined;
  return isObj(value) || Array.isArray(value) ? undefined : value; // null defaults hold a number, a date or nothing
}

const newer = (a, b) => (String(a.updatedAt ?? '') > String(b.updatedAt ?? '') ? a : b);

function cleanSettings(list, notes) {
  const byKey = new Map();
  let bad = 0;
  for (const rec of list) {
    if (!isObj(rec) || typeof rec.key !== 'string' || !rec.key || UNSAFE_KEYS.includes(rec.key)) { bad++; continue; }
    if (isPrivateSetting(rec)) continue;
    const value = cleanSetting(rec.key, rec.value);
    if (value === undefined) {
      notes.push(`Settings: ${SETTING_WORDS[rec.key] || `"${show(rec.key)}"`} can't be read, so it goes back to the app's default.`);
      continue;
    }
    const next = { ...rec, value };
    byKey.set(rec.key, byKey.has(rec.key) ? newer(byKey.get(rec.key), next) : next);
  }
  if (bad) notes.push(`Settings: ${plural(bad, 'damaged entry', 'damaged entries')} left out.`);
  return [...byKey.values()];
}

function cleanRecords(store, list, notes) {
  const out = new Map();
  const taken = new Set(list.map((r) => (isObj(r) && (typeof r.id === 'string' || typeof r.id === 'number') ? String(r.id) : '')));
  let n = 0;
  const freshId = () => { let id; do { n += 1; id = `restored-${store}-${n}`; } while (taken.has(id)); taken.add(id); return id; };
  let unreadable = 0; let twins = 0;
  for (const raw of list) {
    if (!isObj(raw) || !Object.keys(raw).length) { unreadable++; continue; }
    const r = { ...raw };
    for (const k of UNSAFE_KEYS) if (own(r, k)) delete r[k];
    const hasId = (typeof r.id === 'string' && r.id.trim() !== '') || (typeof r.id === 'number' && Number.isFinite(r.id));
    if (store === 'checklists' && !hasId) { unreadable++; continue; } // a checklist's id says which list it is
    const f = fixer(r);
    const extra = REPAIR[store](r, f);
    if (extra === null) { notes.push(`Map pin "${show(r.name)}" has no usable location, so it is left out.`); continue; }
    const label = store === 'checklists' ? 'A checklist' : `${ONE[store]} "${show(r.name)}"`;
    notes.push(...extra);
    if (f.lost.length) notes.push(`${label}: could not read ${[...new Set(f.lost)].join(', ')}. Please check it.`);
    if (hasId) r.id = String(r.id);
    else {
      r.id = freshId();
      notes.push(`${label} had no ID. It is kept and gets a new one.`);
    }
    if (out.has(r.id)) {
      const first = out.get(r.id);
      if (store === 'checklists') { out.set(r.id, newer(first, r)); twins++; continue; }
      if (JSON.stringify(first) === JSON.stringify(r)) { twins++; continue; }
      r.id = freshId();
      notes.push(`${label} shared an ID with another entry. Both are kept.`);
    }
    out.set(r.id, r);
  }
  if (unreadable) notes.push(`${STORE_LABELS[store]}: ${plural(unreadable, 'unreadable entry', 'unreadable entries')} left out.`);
  if (twins) notes.push(`${STORE_LABELS[store]}: ${plural(twins, 'repeated entry', 'repeated entries')} left out.`);
  return [...out.values()];
}

// ---------- the whole file ----------

// Returns { error } when the file can't be used, or
// { error: null, exportedAt, stores, missing, notes }:
//   stores   only what is safe to write, by store name
//   missing  stores the file doesn't have (an older backup): the phone keeps its own
//   notes    plain sentences about everything that was repaired or left out
export function checkBackup(obj) {
  if (!isObj(obj) || obj.app !== 'home-base') return { error: 'That file is not a Home Base backup.' };
  const schema = isNumeric(obj.schema) ? Number(obj.schema) : null;
  if (schema !== null && schema > BACKUP_SCHEMA) return { error: 'This backup is from a newer version of Home Base. Update the app first.' };
  const notes = [];
  const src = isObj(obj.stores) ? obj.stores : {};
  const stores = {};
  const missing = [];
  for (const s of BACKUP_STORES) {
    if (!own(src, s)) { missing.push(s); continue; }
    if (!Array.isArray(src[s])) {
      notes.push(`${STORE_LABELS[s]}: this part of the file is damaged.`);
      missing.push(s); continue;
    }
    const clean = s === 'settings' ? cleanSettings(src[s], notes) : cleanRecords(s, src[s], notes);
    // Entries went in and none could be used: that is damage, not an empty list. Don't wipe the phone's copy for it.
    if (!clean.length && src[s].some((r) => !isPrivateSetting(r))) { missing.push(s); continue; }
    stores[s] = clean;
  }
  if (!Object.keys(stores).length) return { error: 'This backup has no data that can be read. Try another copy of the file.' };
  if (schema === null) notes.push('The file does not say which version made it. It looks like a normal backup.');
  const when = typeof obj.exportedAt === 'string' ? Date.parse(obj.exportedAt) : NaN;
  return { error: null, exportedAt: Number.isFinite(when) ? new Date(when).toISOString() : null, stores, missing, notes };
}

export function countRecords(stores) {
  const n = {};
  for (const s of BACKUP_STORES) if (Array.isArray(stores[s])) n[s] = stores[s].length;
  return n;
}

// Rows for the "what will change" table. `before` and `after` are counts by store. A store missing from `after` is kept.
export function compareCounts(before, after) {
  const rows = BACKUP_STORES.map((s) => ({ store: s, label: STORE_LABELS[s], before: before[s] || 0, after: s in after ? after[s] : null, kept: !(s in after) }));
  const emptied = rows.filter((r) => !r.kept && r.before > 0 && r.after === 0)
    .map((r) => (r.store === 'settings' ? 'Your settings and plans will go back to the defaults.' : `${r.label}: ${r.before === 1 ? 'the 1' : `all ${r.before}`} on this phone will be removed.`));
  return { rows, emptied };
}

// Why a restore failed, in plain words. A failed restore never changes anything (see importAll in db.js).
export function restoreErrorText(err) {
  const safe = 'Nothing on this phone was changed.';
  if (err && err.name === 'QuotaExceededError') return `Your phone is out of storage space. ${safe} Free up some space and try again.`;
  return `${(err && err.message) || 'Something went wrong.'} ${safe}`;
}
