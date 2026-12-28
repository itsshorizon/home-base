// Insulin warm time must survive the outage switches: power back on, cooling on and off, repeat outages.
import test from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_SETTINGS, computeRunway, insulinHeat, insulinWarmDays, outageChange, usableFor } from '../js/runway.js';
import { computeWeakSpots } from '../js/weakspots.js';
import { checkBackup } from '../js/backup.js';

const T0 = new Date(2026, 5, 1, 12);
const at = (d) => new Date(T0.getTime() + d * 86400000);
const vial = (o = {}) => ({ id: 'v', name: 'Humalog', category: 't1d', kind: 'insulin', insulinType: 'humalog', qty: 20, unit: 'vial', perUnit: { insulin_units: 1000 }, ...o });
const pump = { id: 'p', name: 'A', meds: [], t1d: { basalUnits: 20, bolusUnits: 20, usesPump: true } };
const near = (a, b, m) => assert.ok(Math.abs(a - b) < 1e-6, `${m || ''} expected ${b}, got ${a}`);
const days = (h, d) => computeRunway(h.items, [pump], [], h.settings, at(d)).resources.find((r) => r.key === 'insulin');
// Plays switch flips the way the dashboard does: [[day, change], ...]
function play(items, flips, settings = {}) {
  const h = { items, settings: { ...DEFAULT_SETTINGS, ...settings } };
  for (const [d, change] of flips) {
    const out = outageChange(change, h.items, h.settings, at(d));
    h.items = h.items.map((i) => out.items.find((x) => x.id === i.id) || i);
    h.settings = { ...h.settings, ...out.settings };
  }
  return h;
}
const OUT = { gridDown: true }; const BACK = { gridDown: false };
const COOL = { insulinCooling: true }; const WARM = { insulinCooling: false };

test('power back on: warm days stay on the insulin and stop growing', () => {
  const h = play([vial()], [[0, OUT], [10, BACK]]);
  near(insulinWarmDays(h.items[0], h.settings, at(10)), 10);
  near(insulinWarmDays(h.items[0], h.settings, at(40)), 10);
  assert.equal(h.settings.insulinWarmSince, null);
  assert.match(days(h, 10).note, /10 days out of the fridge/);
});

test('two outages add up, and the second one has less time left', () => {
  const h = play([vial()], [[0, OUT], [10, BACK], [50, OUT]]);
  near(days(h, 55).days, 13); // 28 - 10 - 5
});

test('cooling on pauses the count; cooling off carries on from there', () => {
  const h = play([vial()], [[0, OUT], [4, COOL], [9, WARM]]);
  near(insulinWarmDays(h.items[0], h.settings, at(11)), 6); // 4 + 2
  const paused = play([vial()], [[0, OUT], [4, COOL]]);
  near(insulinWarmDays(paused.items[0], paused.settings, at(20)), 4);
});

test('cooling left on, then power back: nothing extra, and the next outage starts with cooling off', () => {
  const h = play([vial()], [[0, OUT], [2, COOL], [9, BACK], [20, OUT]]);
  assert.equal(h.settings.insulinCooling, false);
  near(insulinWarmDays(h.items[0], h.settings, at(21)), 3);
  assert.equal(play([vial()], [[0, OUT]], { insulinCooling: true }).settings.insulinCooling, false);
});

test('insulin past its limit stays at zero after the power returns, and shows as a weak spot', () => {
  const h = play([vial()], [[0, OUT], [28, BACK]]);
  assert.equal(days(h, 29).days, 0);
  const ws = computeWeakSpots(h.items, [pump], [], h.settings, null, at(29)).map((w) => w.id);
  assert.ok(ws.includes('insulin-warm-old'));
  assert.ok(!computeWeakSpots([vial()], [pump], [], DEFAULT_SETTINGS, null, at(29)).some((w) => w.id === 'insulin-warm-old'));
});

test('warm days come off the after-opening life', () => {
  const big = [vial({ qty: 1 })]; // one 1,000 unit vial at 40 a day lasts 25 days
  near(days({ items: big, settings: DEFAULT_SETTINGS }, 0).days, 25);
  const h = play(big, [[0, OUT], [10, BACK]]);
  near(days(h, 10).days, 18); // 28 - 10
});

test('opened insulin: days after opening are not counted twice', () => {
  const opened = vial({ opened: true, openedAt: '2026-05-31' });
  const h = play([opened], [[0, OUT], [5, BACK]]);
  assert.equal(h.items[0].warmHours, undefined);
  const mid = vial({ opened: true, openedAt: '2026-06-04' }); // opened 2.5 days into the outage
  const m = play([mid], [[0, OUT], [5, BACK]]);
  near(insulinWarmDays(m.items[0], m.settings, at(5)), 2.5);
  near(usableFor(m.items[0], m.settings, at(5)).days, 28 - 2.5 - 2.5);
});

test('same switch twice changes nothing, so a repeat tap cannot restart or double the clock', () => {
  const h = play([vial()], [[0, OUT], [3, OUT], [5, BACK], [6, BACK]]);
  near(insulinWarmDays(h.items[0], h.settings, at(6)), 5);
});

test('an outage that began in the old app version still counts from the start', () => {
  const old = { gridDown: true, gridDownSince: T0.toISOString() };
  const h = play([vial()], [[7, BACK]], old);
  near(insulinWarmDays(h.items[0], h.settings, at(8)), 7);
});

test('only insulin is touched; inputs are not changed; a pen uses its own limit', () => {
  const rice = { id: 'r', kind: 'food', qty: 1 }; const v = vial();
  const s = play([], [[0, OUT]]).settings;
  const out = outageChange(BACK, [rice, v], s, at(1));
  assert.deepEqual(out.items.map((i) => i.id), ['v']);
  assert.equal(v.warmHours, undefined);
  const pen = vial({ insulinType: 'humulin_n', unit: 'pen' });
  near(insulinHeat([v, pen], s, at(10)).left, 4);
});

test('warm time survives a backup; a damaged value is reported', () => {
  const file = (warmHours) => ({ app: 'home-base', schema: 1, stores: { items: [vial({ warmHours })] } });
  assert.equal(checkBackup(file(72.5)).stores.items[0].warmHours, 72.5);
  assert.match(checkBackup(file('soggy')).notes.join(' '), /time out of the fridge/);
});
