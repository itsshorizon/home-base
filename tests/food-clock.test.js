// The food clock must survive the "Power is out" switch, and spoiled food must stay spoiled when the power returns.
import test from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_SETTINGS, computeRunway, foodOutHours, insulinWarmDays, outageChange, recentOutage, spoiledFood, usableItems } from '../js/runway.js';
import { checkBackup } from '../js/backup.js';

const T0 = new Date(2026, 5, 1, 12);
const at = (h) => new Date(T0.getTime() + h * 3.6e6);
const food = (id, storage, o = {}) => ({ id, name: id, category: 'food', kind: 'food', storage, qty: 1, unit: 'each', perUnit: { kcal: 2000 }, ...o });
const kitchen = () => [food('milk', 'fridge'), food('peas', 'freezer'), food('rice', 'pantry')];
const OUT = { gridDown: true }; const BACK = { gridDown: false };
const NEVER = { gridDown: true, resume: 'never' }; const NEW = { gridDown: true, resume: 'back' };
function play(items, flips) {
  const h = { items, settings: { ...DEFAULT_SETTINGS } };
  for (const [t, change] of flips) {
    const out = outageChange(change, h.items, h.settings, at(t));
    h.items = h.items.map((i) => out.items.find((x) => x.id === i.id) || i);
    h.settings = { ...h.settings, ...out.settings };
  }
  return h;
}
const good = (h, t) => usableItems(h.items, h.settings, at(t)).map((i) => i.id);
const near = (a, b) => assert.ok(Math.abs(a - b) < 1e-6, `expected ${b}, got ${a}`);

test('mistaken off and on: the clock carries on, gap included', () => {
  const h = play(kitchen(), [[0, OUT], [3, BACK], [3.5, NEVER]]);
  near(foodOutHours(h.settings, at(4.5)), 4.5);
  assert.deepEqual(good(h, 4.5), ['peas', 'rice']);
  assert.equal(recentOutage(h.settings, at(5)), null);
});

test('no answer is treated as the cautious one', () => {
  near(foodOutHours(play([], [[0, OUT], [3, BACK], [4, OUT]]).settings, at(5)), 5);
});

test('a real second outage soon after: food keeps its earlier hours, the outage length does not', () => {
  const h = play(kitchen(), [[0, OUT], [3, BACK], [5, NEW]]);
  near(foodOutHours(h.settings, at(7)), 5); // 3 + 2
  near(computeRunway([], [], [], h.settings, at(7)).gridDownHours, 2);
  const again = play([], [[0, OUT], [3, BACK], [5, NEW], [6, BACK], [7, NEVER]]);
  near(foodOutHours(again.settings, at(8)), 6); // 3 before, then hours 5 to 8
});

test('a new outage after the fridge had a day to cool starts fresh', () => {
  near(foodOutHours(play([], [[0, OUT], [3, BACK], [30, NEW]]).settings, at(31)), 1);
  near(foodOutHours(play([], [[0, OUT], [3, BACK], [24 * 9, OUT]]).settings, at(24 * 9 + 1)), 1);
});

test('power back after too long: spoiled food stays out of the totals', () => {
  const h = play(kitchen(), [[0, OUT], [10, BACK]]);
  assert.deepEqual(spoiledFood(h.items).map((i) => i.id), ['milk']);
  assert.deepEqual(good(h, 100), ['peas', 'rice']);
  const long = play(kitchen(), [[0, OUT], [72, BACK]]);
  assert.deepEqual(good(long, 100), ['rice']);
});

test('a short outage spoils nothing', () => {
  assert.deepEqual(spoiledFood(play(kitchen(), [[0, OUT], [4, BACK]]).items), []);
});

test('water never spoils; insulin, medicine and empty items are not marked', () => {
  const items = [food('jug', 'fridge', { kind: 'water', category: 'water' }), food('vial', 'fridge', { kind: 'insulin', category: 't1d' }),
    food('glucagon', 'fridge', { kind: 'glucagon', category: 't1d' }), food('empty', 'fridge', { qty: 0 })];
  const h = play(items, [[0, OUT], [60, BACK]]);
  assert.ok(h.items.every((i) => !i.spoiledAt));
  assert.ok(good(play(items, [[0, OUT]]), 60).includes('jug'));
});

test('mistaken off and on counts the gap for insulin once, and brings back the cooling switch', () => {
  const v = food('v', 'fridge', { kind: 'insulin', category: 't1d', insulinType: 'humalog', unit: 'vial', perUnit: { insulin_units: 1000 } });
  const h = play([v], [[0, OUT], [24, BACK], [36, NEVER]]);
  near(insulinWarmDays(h.items[0], h.settings, at(48)), 2);
  const c = play([v], [[0, OUT], [24, { insulinCooling: true }], [30, BACK], [36, NEVER]]);
  assert.equal(c.settings.insulinCooling, true);
  near(insulinWarmDays(c.items[0], c.settings, at(48)), 1);
});

test('the marks and the last outage survive a backup', () => {
  const h = play(kitchen(), [[0, OUT], [10, BACK]]);
  const r = checkBackup({ app: 'home-base', schema: 1, stores: { items: h.items, settings: Object.entries(h.settings).map(([key, value]) => ({ key, value })) } });
  assert.deepEqual(r.notes, []);
  assert.ok(r.stores.items.find((i) => i.id === 'milk').spoiledAt);
  assert.deepEqual(r.stores.settings.find((s) => s.key === 'lastOutage').value, h.settings.lastOutage);
});
