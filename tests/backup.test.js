import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  parseBackupText, checkBackup, countRecords, compareCounts, restoreErrorText, isPrivateSetting, BACKUP_STORES,
} from '../js/backup.js';

const file = (stores, extra = {}) => ({ app: 'home-base', schema: 1, exportedAt: '2026-12-01T10:00:00.000Z', stores, ...extra });
const item = (o = {}) => ({ id: 'a', name: 'Rice', qty: 2, unit: 'bag', category: 'food', kind: 'food_other', perUnit: { kcal: 100 }, expires: '2027-05-01', ...o });
const items = (...list) => checkBackup(file({ items: list }));

test('a good backup passes through unchanged with no notes', () => {
  const stores = {
    items: [item(), item({ id: 'b', expires: null })],
    people: [{ id: 'p', name: 'Sam', age: 40, sex: 'M', weightLb: null, meds: [{ name: 'X', dose: '1', perDay: 1 }], t1d: { basalUnits: 20, plan: { backupBasalUnits: 18, notes: 'n', updatedAt: '2026-01-01' } } }],
    pets: [{ id: 'd', name: 'Rex', species: 'Dog', kcalPerDay: 900, waterGalPerDay: 0.2 }],
    pins: [{ id: 'n', name: 'Home', type: 'home', lat: 37.5, lon: -77.4, notes: '' }],
    contacts: [{ id: 'c', name: 'Gram', relation: '', phones: [{ label: 'Cell', number: '555' }], notes: '', order: 0 }],
    checklists: [{ id: 'loadout', checked: { k: true }, custom: [{ id: 'x', text: 'hi', section: 's' }], hidden: ['q'] }],
    settings: [{ key: 'rationPct', value: 80 }, { key: 'goPlan', value: { vehicle: 'van' } }, { key: 'somethingNew', value: [1] }],
  };
  const r = checkBackup(file(stores));
  assert.equal(r.error, null);
  assert.deepEqual(r.notes, []);
  assert.deepEqual(r.missing, []);
  assert.deepEqual(r.stores, stores);
  assert.equal(r.exportedAt, '2026-12-01T10:00:00.000Z');
});

test('checking does not change the object passed in, and checking twice gives the same answer', () => {
  const f = file({ items: [item({ id: 7, qty: 'lots' }), item({ id: undefined, perUnit: null })], people: [{ name: 'Sam', meds: [null], t1d: true }] });
  const before = JSON.stringify(f);
  const one = checkBackup(f);
  assert.equal(JSON.stringify(f), before);
  assert.deepEqual(checkBackup({ ...f, stores: one.stores }).stores, one.stores);
  assert.deepEqual(checkBackup({ ...f, stores: one.stores }).notes, []);
});

test('files that are not backups are refused', () => {
  for (const x of [null, undefined, 5, 'x', [], {}, { app: 'other' }]) assert.match(checkBackup(x).error, /not a Home Base/);
});

test('a backup with no store this app knows is refused, also when a store is only inherited', () => {
  for (const s of [undefined, null, [], 'x', {}, { blobs: [{ id: 'x' }], meta: [] }, { items: {} }, { items: [null, 3] }]) {
    assert.match(checkBackup(file(s)).error, /no data that can be read/);
  }
  assert.match(checkBackup(file(Object.create({ items: [item()] }))).error, /no data/);
});

test('schema: newer is refused, missing or NaN is allowed with a note', () => {
  assert.match(checkBackup(file({ items: [] }, { schema: 2 })).error, /newer version/);
  assert.match(checkBackup(file({ items: [] }, { schema: '2' })).error, /newer version/);
  for (const schema of [undefined, null, NaN, 'abc', {}]) {
    const r = checkBackup(file({ items: [item()] }, { schema }));
    assert.equal(r.error, null);
    assert.equal(r.notes.length, 1);
  }
  assert.deepEqual(checkBackup(file({ items: [] }, { schema: '1' })).notes, []);
});

test('an unreadable backup date is unknown, not a crash', () => {
  for (const exportedAt of [undefined, 'soon', 5, {}]) assert.equal(checkBackup(file({ items: [] }, { exportedAt })).exportedAt, null);
});

test('THE BUG: a record with no id is kept with a new id and a note', () => {
  const r = items(item(), { name: 'Beans', qty: 3 }, item({ id: '', name: 'Oats' }), item({ id: null, name: 'Salt' }), item({ id: {}, name: 'Tea' }));
  assert.equal(r.stores.items.length, 5);
  assert.equal(new Set(r.stores.items.map((i) => i.id)).size, 5);
  assert.ok(r.stores.items.every((i) => typeof i.id === 'string' && i.id));
  assert.equal(r.notes.filter((n) => /had no ID/.test(n)).length, 4);
});

test('a new id never collides with one already in the file', () => {
  const r = items({ name: 'x', qty: 1 }, item({ id: 'restored-items-1' }));
  assert.deepEqual(r.stores.items.map((i) => i.id), ['restored-items-2', 'restored-items-1']);
});

test('number ids become text, and clash correctly with the same id as text', () => {
  const r = items(item({ id: 5 }), item({ id: '5', name: 'Other' }));
  assert.equal(r.stores.items[0].id, '5');
  assert.equal(r.stores.items.length, 2);
  assert.notEqual(r.stores.items[1].id, '5');
});

test('duplicate ids: exact copies are dropped, different records are both kept', () => {
  assert.equal(items(item(), item()).stores.items.length, 1);
  const r = items(item(), item({ name: 'Insulin' }));
  assert.deepEqual(r.stores.items.map((i) => i.name), ['Rice', 'Insulin']);
  assert.match(r.notes[0], /Both are kept/);
});

test('duplicate checklists and settings keep the newest', () => {
  const r = checkBackup(file({
    checklists: [{ id: 'loadout', updatedAt: '2026-05-02', checked: { a: true } }, { id: 'loadout', updatedAt: '2026-05-01' }, { checked: {} }],
    settings: [{ key: 'rationPct', value: 50, updatedAt: '2026-05-02' }, { key: 'rationPct', value: 90, updatedAt: '2026-05-01' }],
  }));
  assert.deepEqual(r.stores.checklists.map((c) => c.checked), [{ a: true }]);
  assert.deepEqual(r.stores.settings.map((s) => s.value), [50]);
});

test('null and non-object records are left out and counted', () => {
  const r = items(null, item(), 4, 'x', [], {});
  assert.equal(r.stores.items.length, 1);
  assert.deepEqual(r.notes, ['Inventory items: 5 unreadable entries left out.']);
});

test('a store that is damaged all the way through does not wipe the phone; an empty one is really empty', () => {
  const r = checkBackup(file({ items: [item()], people: [null], pets: {}, contacts: [] }));
  assert.ok(r.missing.includes('people') && r.missing.includes('pets') && r.missing.includes('pins'));
  assert.ok(!('people' in r.stores) && !('pets' in r.stores));
  assert.deepEqual(r.stores.contacts, []);
  assert.equal(r.notes.length, 2);
});

test('unknown stores, photos and the undo store are never written', () => {
  const r = checkBackup(JSON.parse('{"app":"home-base","schema":1,"stores":{"items":[],"blobs":[{"id":"x"}],"photoQueue":[{"id":"x"}],"meta":[{"key":"restoreUndo"}],"__proto__":[{"id":"x"}],"constructor":[]}}'));
  assert.deepEqual(Object.keys(r.stores), ['items']);
});

test('prototype-ish keys on records and settings are removed', () => {
  const r = checkBackup(JSON.parse('{"app":"home-base","schema":1,"stores":{"items":[{"id":"a","name":"Rice","qty":1,"__proto__":{"bad":1},"constructor":1}],"settings":[{"key":"__proto__","value":{"bad":1}},{"key":"constructor","value":1},{"key":"rationPct","value":70}]}}'));
  const rec = r.stores.items[0];
  assert.ok(!Object.hasOwn(rec, '__proto__') && !Object.hasOwn(rec, 'constructor'));
  assert.equal(rec.bad, undefined);
  assert.deepEqual(r.stores.settings, [{ key: 'rationPct', value: 70 }]);
  assert.equal({}.bad, undefined);
});

test('an API key in the file is ignored', () => {
  const r = checkBackup(file({ settings: [{ key: 'apiKey', value: 'sk-secret' }, { key: 'rationPct', value: 70 }] }));
  assert.ok(!JSON.stringify(r).includes('sk-secret'));
  assert.ok(isPrivateSetting({ key: 'apiKey' }) && !isPrivateSetting(null));
});

test('quantities: number text is converted, anything unusable becomes 0 with a note', () => {
  assert.equal(items(item({ qty: '3.5' })).stores.items[0].qty, 3.5);
  assert.deepEqual(items(item({ qty: '3.5' })).notes, []);
  for (const qty of ['lots', null, undefined, {}, [4], true, -2, Infinity, NaN]) {
    const r = items(item({ qty }));
    assert.equal(r.stores.items[0].qty, 0);
    assert.match(r.notes[0], /Rice.*set to 0/);
  }
});

test('expiry dates: a time is trimmed, impossible or unreadable dates are blanked with a note', () => {
  assert.equal(items(item({ expires: '2027-05-01T00:00:00Z' })).stores.items[0].expires, '2027-05-01');
  for (const expires of ['2027-13-01', '2027-02-30', 'May 2027', 20270501, {}]) {
    const r = items(item({ expires }));
    assert.equal(r.stores.items[0].expires, null);
    assert.match(r.notes[0], /expiry date/);
  }
});

test('names and text fields always end up as text', () => {
  const r = items(item({ name: 42, barcode: 123, notes: { a: 1 }, perUnit: [1] }), { id: 'z', qty: 1 });
  assert.equal(r.stores.items[0].name, '42');
  assert.equal(r.stores.items[0].barcode, '123');
  assert.ok(!('notes' in r.stores.items[0]));
  assert.deepEqual(r.stores.items[0].perUnit, {});
  assert.equal(r.stores.items[1].name, 'Unnamed item');
});

test('people: a damaged Type 1 record still counts as Type 1', () => {
  const r = checkBackup(file({ people: [{ id: 'p', name: 'Sam', age: 'old', meds: [null, { name: 'A', perDay: '2' }, 'x'], t1d: 'yes' }] }));
  const p = r.stores.people[0];
  assert.deepEqual(p.t1d, {});
  assert.equal(p.age, null);
  assert.deepEqual(p.meds, [{ name: 'A', perDay: 2 }]);
  assert.match(r.notes[0], /Type 1/);
  assert.equal(checkBackup(file({ people: [{ id: 'p', name: 'S', t1d: null }] })).stores.people[0].t1d, null);
});

test('pins need a real location', () => {
  const r = checkBackup(file({ pins: [{ id: '1', name: 'A', lat: '37.5', lon: -77 }, { id: '2', name: 'B', lat: null, lon: 1 }, { id: '3', name: 'C', lat: 100, lon: 1 }] }));
  assert.deepEqual(r.stores.pins.map((p) => p.lat), [37.5]);
  assert.equal(r.notes.length, 2);
});

test('contacts keep phone numbers however they were written', () => {
  const r = checkBackup(file({ contacts: [{ id: '1', name: 'A', phones: '555-1' }, { id: '2', name: 'B', phones: [5552, null, { label: null, number: 5553 }] }] }));
  assert.deepEqual(r.stores.contacts[0].phones, [{ label: '', number: '555-1' }]);
  assert.deepEqual(r.stores.contacts[1].phones.map((p) => p.number), ['5552', '5553']);
});

test('settings of the wrong type go back to the default with a note', () => {
  const r = checkBackup(file({ settings: [
    { key: 'rationPct', value: 'abc' }, { key: 'targetDays', value: '45' }, { key: 'gridDown', value: 'false' }, { key: 'dismissedWeakSpots', value: null },
    { key: 'upkeep', value: 'x' }, { key: 'meshNodes', value: [null, { name: 'n' }] }, { key: 'peopleOverride', value: null }, null, { value: 1 },
  ] }));
  assert.deepEqual(r.stores.settings, [{ key: 'targetDays', value: 45 }, { key: 'meshNodes', value: [{ name: 'n' }] }, { key: 'peopleOverride', value: null }]);
  assert.equal(r.notes.length, 5);
});

test('parseBackupText explains empty, cut short and wrong files', () => {
  const good = JSON.stringify(file({ items: [item()] }), null, 1);
  assert.equal(parseBackupText(`\uFEFF${good}`).obj.app, 'home-base');
  assert.match(parseBackupText('  ').error, /empty/);
  assert.match(parseBackupText(good.slice(0, 120)).error, /cut short/);
  assert.match(parseBackupText('<html>').error, /not valid JSON/);
});

test('compareCounts marks kept stores and warns about anything emptied', () => {
  const c = checkBackup(file({ items: [], people: [{ id: 'p', name: 'S' }] }));
  const { rows, emptied } = compareCounts({ items: 12, checklists: 3 }, countRecords(c.stores));
  assert.deepEqual(rows.map((r) => r.store), BACKUP_STORES);
  assert.deepEqual(rows.find((r) => r.store === 'checklists'), { store: 'checklists', label: 'Checklists', before: 3, after: null, kept: true });
  assert.deepEqual(emptied, ['Inventory items: all 12 on this phone will be removed.']);
});

test('restore errors say nothing was changed', () => {
  assert.match(restoreErrorText({ name: 'QuotaExceededError' }), /storage space.*Nothing on this phone was changed/);
  assert.match(restoreErrorText(new Error('Bad.')), /^Bad\. Nothing/);
  assert.match(restoreErrorText(null), /Nothing/);
});

test('a big backup is checked quickly', () => {
  const many = Array.from({ length: 50000 }, (_, i) => item({ id: `i${i}` }));
  const t = process.hrtime.bigint();
  assert.equal(items(...many).stores.items.length, 50000);
  assert.ok(Number(process.hrtime.bigint() - t) / 1e6 < 3000);
});

test('backup.js stays pure: no DOM, storage, network or clock', () => {
  const src = readFileSync(new URL('../js/backup.js', import.meta.url), 'utf8').replace(/\/\/.*$/gm, '');
  assert.doesNotMatch(src, /\b(document|window|indexedDB|localStorage|fetch|Date\.now|new Date\(\))\b/);
});
