import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_SETTINGS, computeRunway, shoppingList, statusFor, defaultKcal, defaultProteinG,
  FRIDGE_SAFE_HOURS, FREEZER_SAFE_HOURS, insulinHeat, insulinWarmDays, outageChange, usableItems,
} from '../js/runway.js';

const NOW = new Date('2026-11-01T12:00:00');
const hoursAgo = (h) => new Date(NOW.getTime() - h * 3.6e6).toISOString();
const daysAgo = (d) => hoursAgo(d * 24);

let seq = 0;
const item = (o) => ({ id: `i${++seq}`, name: 'x', category: 'food', kind: 'food', qty: 1, unit: 'can', storage: 'pantry', expires: null, perUnit: {}, ...o });
const food = (qty, kcal, extra = {}) => item({ kind: 'food', qty, perUnit: { kcal, protein_g: 0 }, ...extra });
const adultM = { id: 'p1', name: 'Mark', age: 35, sex: 'M', meds: [], t1d: null };
const adultF = { id: 'p2', name: 'Fran', age: 35, sex: 'F', meds: [], t1d: null };
const t1dPerson = (extra = {}) => ({
  id: 'p3', name: 'Tee', age: 35, sex: 'F', meds: [],
  t1d: { basalUnits: 20, bolusUnits: 20, usesPump: true, pumpType: 'tubeless', pumpChangeDays: 3, usesCGM: true, cgmDays: 10,
    stripsPerDay: 2, ketoneStripsPerDay: 0, injectionsPerDay: 0, rapidInsulin: 'humalog', basalInsulin: 'lantus', ...extra },
});
const run = (items, people, settings = {}, pets = []) => computeRunway(items, people, pets, { ...DEFAULT_SETTINGS, ...settings }, NOW);
const res = (r, key) => r.resources.find((x) => x.key === key);
const near = (a, b, msg) => assert.ok(Math.abs(a - b) < 1e-9, `${msg || ''} expected ${b}, got ${a}`);

test('1. calories: 4500/day, ration scales it', () => {
  const items = [food(10, 4500)];
  const r = run(items, [adultM, adultF]);
  assert.equal(res(r, 'calories').daily, 4500);
  assert.equal(res(r, 'calories').days, 10);
  assert.equal(res(run(items, [adultM, adultF], { rationPct: 50 }), 'calories').days, 20);
});

test('2. water: 14 gal and 2 people', () => {
  const items = [item({ category: 'water', kind: 'water', qty: 14, perUnit: { water_gal: 1 } })];
  assert.equal(res(run(items, [adultM, adultF]), 'water').days, 7);
  assert.equal(res(run(items, [adultM, adultF], { waterGalPerPersonDay: 0.5 }), 'water').days, 14);
});

test('3. peopleOverride scales per-person totals', () => {
  const r = run([food(1, 1000)], [adultM, adultF], { peopleOverride: 4 });
  assert.equal(res(r, 'calories').daily, 9000);
});

test('4. no people: one default adult (2000 kcal, 1 gal)', () => {
  const r = run([], []);
  assert.equal(res(r, 'calories').daily, 2000);
  assert.equal(res(r, 'protein').daily, 50);
  assert.equal(res(r, 'water').daily, 1);
  assert.equal(r.defaultAdult, true);
});

test('5. insulin: baseline, grid-down cap, cooling, mixed types', () => {
  const vials = item({ category: 't1d', kind: 'insulin', qty: 4, unit: 'vial', insulinType: 'humalog', storage: 'fridge', perUnit: { insulin_units: 1000 } });
  const people = [t1dPerson()];
  near(res(run([vials], people), 'insulin').days, 100);

  const down = { gridDown: true, gridDownSince: daysAgo(10) };
  const capped = res(run([vials], people, down), 'insulin');
  near(capped.days, 18);
  assert.equal(capped.capped, true);
  assert.match(capped.note, /Limited by heat/);

  near(res(run([vials], people, { ...down, insulinCooling: true }), 'insulin').days, 100);

  const pen = item({ category: 't1d', kind: 'insulin', qty: 1, unit: 'pen', insulinType: 'tresiba', perUnit: { insulin_units: 300 } });
  // she is on a pump, so the long-acting pen is backup and adds nothing
  near(res(run([vials, pen], people, down), 'insulin').days, 18);
});

test('6. expired items are excluded; expiring today is included', () => {
  const people = [t1dPerson()];
  const expired = item({ kind: 'insulin', qty: 1, insulinType: 'humalog', perUnit: { insulin_units: 1000 }, expires: '2026-10-31' });
  const today = item({ kind: 'insulin', qty: 1, insulinType: 'humalog', perUnit: { insulin_units: 1000 }, expires: '2026-11-01' });
  near(res(run([expired], people), 'insulin').days, 0);
  // good until midnight tonight, and it is noon: half a day
  near(res(run([today], people), 'insulin').days, 0.5);
  near(res(run([expired, today], people), 'insulin').days, 0.5);
});

test('7. fridge and freezer food during grid-down', () => {
  const people = [adultM, adultF];
  const fridge = food(1, 4500, { storage: 'fridge' });
  const freezer = food(1, 4500, { storage: 'freezer' });
  const pantry = food(1, 4500, { storage: 'pantry' });
  const at = (h) => ({ gridDown: true, gridDownSince: hoursAgo(h) });
  assert.equal(FRIDGE_SAFE_HOURS, 4);
  assert.equal(FREEZER_SAFE_HOURS, 48);
  assert.equal(res(run([fridge], people, at(3)), 'calories').days, 1 / 24);
  assert.equal(res(run([fridge], people, at(5)), 'calories').days, 0);
  assert.equal(res(run([freezer], people, at(47)), 'calories').days, 1 / 24);
  assert.equal(res(run([freezer], people, at(49)), 'calories').days, 0);
  assert.equal(res(run([pantry], people, at(500)), 'calories').days, 1);
  // not in grid-down mode: fridge food always counts
  assert.equal(res(run([fridge], people, { gridDown: false, gridDownSince: hoursAgo(99) }), 'calories').days, 1);
});

test('8. CGM sensors', () => {
  const people = [t1dPerson()];
  const nine = item({ kind: 'cgm_sensor', qty: 9, perUnit: { count: 1 } });
  near(res(run([nine], people), 'cgm').days, 90);
  const box = item({ kind: 'cgm_sensor', qty: 3, perUnit: { count: 3 } });
  near(res(run([box], people), 'cgm').days, 90);
});

test('9. med matching is case-insensitive and trimmed', () => {
  const p = { ...adultM, meds: [{ name: 'Levothyroxine', dose: '50 mcg', perDay: 1 }] };
  const bottle = item({ category: 'meds', kind: 'med', qty: 1, unit: 'bottle', medName: ' levothyroxine ', perUnit: { count: 90 } });
  const r = run([bottle], [p]);
  const m = res(r, 'med:p1:levothyroxine');
  assert.ok(m, 'med resource exists');
  assert.equal(m.days, 90);
  assert.equal(m.label, 'Mark — Levothyroxine');
});

test('10. fuel: burn-hours per day, and n/a at 0 h/day', () => {
  const fuel = item({ category: 'cooking', kind: 'fuel_butane', qty: 4, unit: 'canister', perUnit: { fuel_hours: 1.5 } });
  assert.equal(res(run([fuel], [adultM]), 'fuel').days, 6);
  const off = run([fuel, food(1, 2000), item({ kind: 'water', qty: 3, perUnit: { water_gal: 1 } })], [adultM], { stoveHoursPerDay: 0 });
  assert.equal(res(off, 'fuel').days, null);
  assert.equal(res(off, 'fuel').status, 'na');
  assert.notEqual(off.bottleneck, 'fuel');
});

test('11. bottleneck is the lowest applicable days; n/a stays out; unstocked non-critical is "missing"', () => {
  const people = [adultM, adultF]; // 4500 kcal, 2 gal per day
  const items = [
    item({ category: 'water', kind: 'water', qty: 14, perUnit: { water_gal: 1 } }), // 7 days
    item({ kind: 'food', qty: 10, perUnit: { kcal: 4500, protein_g: 200 } }), // 10 days
  ];
  const r = run(items, people);
  assert.equal(r.bottleneck, 'water');
  assert.equal(res(r, 'insulin').status, 'na');
  assert.equal(res(r, 'insulin').days, null);
  for (const k of ['fuel', 'treatment', 'tp']) {
    assert.ok(r.missing.includes(k), `${k} should be missing`);
    assert.equal(res(r, k).status, 'missing');
    assert.equal(res(r, k).days, 0);
    assert.equal(res(r, k).note, 'None stocked yet');
  }
  // applicable first (ascending), then missing, then n/a
  const live = r.resources.filter((x) => x.days !== null && x.status !== 'missing').map((x) => x.days);
  assert.deepEqual(live, [...live].sort((a, b) => a - b));
  const kinds = r.resources.map((x) => (x.status === 'na' ? 2 : x.status === 'missing' ? 1 : 0));
  assert.deepEqual(kinds, [...kinds].sort((a, b) => a - b));
  // missing resources still show up in the shopping list: need = targetDays x daily
  const list = shoppingList(r, { ...DEFAULT_SETTINGS });
  assert.equal(list.find((x) => x.key === 'fuel').need, 30);
  // nothing applicable at all -> no bottleneck
  const none = computeRunway([], [], [], { ...DEFAULT_SETTINGS, rationPct: 0, waterGalPerPersonDay: 0, stoveHoursPerDay: 0, tpRollsPerPersonWeek: 0 }, NOW);
  assert.equal(none.bottleneck, null);
});

test('11b. critical resources with zero supply stay in the bottleneck at 0 days', () => {
  const people = [adultM, adultF];
  const food10 = item({ kind: 'food', qty: 10, perUnit: { kcal: 4500, protein_g: 200 } });
  const r = run([food10], people); // no water items at all
  assert.equal(r.bottleneck, 'water');
  assert.equal(res(r, 'water').days, 0);
  assert.equal(res(r, 'water').status, 'red');
  assert.ok(!r.missing.includes('water'));
  // insulin, strips and meds are critical too
  const t1d = t1dPerson();
  const p = { ...adultM, meds: [{ name: 'Metformin', perDay: 2 }] };
  const r2 = run([], [t1d, p]);
  for (const k of ['insulin', 'strips', `med:${p.id}:metformin`]) {
    assert.equal(res(r2, k).days, 0, k);
    assert.equal(res(r2, k).status, 'red', k);
    assert.ok(!r2.missing.includes(k), k);
  }
  // a non-critical T1D supply (CGM) with zero stock is missing, not red
  assert.equal(res(r2, 'cgm').status, 'missing');
});

test('12. statusFor thresholds', () => {
  assert.equal(statusFor(13.9, DEFAULT_SETTINGS), 'red');
  assert.equal(statusFor(14, DEFAULT_SETTINGS), 'amber');
  assert.equal(statusFor(29.9, DEFAULT_SETTINGS), 'amber');
  assert.equal(statusFor(30, DEFAULT_SETTINGS), 'green');
});

test('13. shoppingList: water 7 days, 2 gal/day, target 30 -> 46 gal', () => {
  const items = [item({ category: 'water', kind: 'water', qty: 14, perUnit: { water_gal: 1 } })];
  const s = { ...DEFAULT_SETTINGS, targetDays: 30 };
  const r = computeRunway(items, [adultM, adultF], [], s, NOW);
  const list = shoppingList(r, s);
  const w = list.find((x) => x.key === 'water');
  assert.equal(w.need, 46);
  assert.equal(w.unit, 'gal');
  assert.ok(!list.some((x) => x.key === 'insulin'), 'n/a resources are not listed');
});

test('14. tubeless pump creates no reservoir demand; tubed does', () => {
  const r = run([], [t1dPerson({ pumpType: 'tubeless' })]);
  assert.equal(res(r, 'reservoirs').days, null);
  assert.ok(res(r, 'pumpSites').daily > 0);
  const tubed = run([item({ kind: 'reservoir', qty: 2, perUnit: { count: 10 } })], [t1dPerson({ pumpType: 'tubed' })]);
  near(res(tubed, 'reservoirs').days, 60);
});

// ---- extras: sanity checks on the helpers ----
test('defaultKcal table and overrides', () => {
  assert.equal(defaultKcal({ age: 2, sex: 'M' }), 1200);
  assert.equal(defaultKcal({ age: 10, sex: 'F' }), 1800);
  assert.equal(defaultKcal({ age: 16, sex: 'M' }), 2600);
  assert.equal(defaultKcal({ age: 25, sex: 'F' }), 2100);
  assert.equal(defaultKcal({ age: 40, sex: 'M' }), 2500);
  assert.equal(defaultKcal({ age: 70, sex: 'F' }), 1800);
  assert.equal(defaultKcal({ age: 40, sex: 'M', kcalPerDay: 3000 }), 3000);
});

test('defaultProteinG', () => {
  assert.equal(defaultProteinG({ age: 35, weightLb: 180 }), Math.round((180 / 2.2046) * 0.8));
  assert.equal(defaultProteinG({ age: 8 }), 30);
  assert.equal(defaultProteinG({ age: 35 }), 50);
});

test('pets add water and pet-food demand', () => {
  const r = run([item({ kind: 'pet_food', qty: 2, perUnit: { kcal: 10000 } })], [adultM], {}, [{ id: 'd', name: 'Rex', kcalPerDay: 1000, waterGalPerDay: 0.2 }]);
  near(res(r, 'water').daily, 1.2);
  assert.equal(res(r, 'petFood').days, 20);
});

// ---- supplies that go bad before their turn (Phase 7A) ----
const insulin = (qty, o = {}) => item({ category: 't1d', kind: 'insulin', unit: 'vial', insulinType: 'humalog', storage: 'fridge', qty, perUnit: { insulin_units: 1000 }, ...o });
const iso = (days) => { const d = new Date(2026, 10, 1 + days); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
const T1D = [t1dPerson()]; // 40 units a day
const ins = (items, settings) => res(run(items, T1D, settings), 'insulin');

test('A1. spec case: 10 vials that expire in 5 days are not 250 days of insulin', () => {
  const r = ins([insulin(10, { expires: iso(5) })]);
  near(r.days, 5.5); // through the end of the expiry date, from noon today
  assert.equal(r.status, 'red');
  assert.equal(r.supply, 10000);
  near(r.wasted, 10000 - 5.5 * 40);
  assert.equal(r.note, '9 of 10 vials expire before you would use them.');
  assert.ok(!r.capped, 'capped means heat only');
  // still counts vials when there are pens too
  const pen = insulin(1, { unit: 'pen', perUnit: { insulin_units: 300 } });
  assert.equal(ins([insulin(10, { expires: iso(5) }), pen]).note, '9 of 10 vials expire before you would use them.');
});

test('A2. spec case: one long-lasting pen does not stretch the other vials in an outage', () => {
  const pen = insulin(1, { unit: 'pen', insulinType: 'tresiba', perUnit: { insulin_units: 300 } });
  const down = { gridDown: true, gridDownSince: NOW.toISOString() };
  const r = ins([insulin(9), pen], down);
  near(r.days, 28);
  assert.equal(r.capped, true);
  assert.match(r.note, /Limited by heat: insulin out of the fridge lasts ~28 days/);
  assert.equal(insulinHeat([insulin(9), pen], DEFAULT_SETTINGS, NOW).life, 28);
  near(ins([insulin(9), pen], { ...down, insulinCooling: true }).days, 9000 / 40);
});

test('A3. soonest to expire goes first, whatever order the list is in', () => {
  const lots = [insulin(1), insulin(1, { expires: iso(60) }), insulin(1, { expires: iso(9) })];
  // 9.5 days of the first, then 25, then 25
  for (const order of [lots, [...lots].reverse(), [lots[1], lots[2], lots[0]]]) near(ins(order).days, 59.5);
});

test('A4. nothing is wasted: same plain division as before, no note', () => {
  const r = ins([insulin(2, { expires: iso(50) }), insulin(2)]);
  assert.equal(r.days, 100);
  assert.equal(r.wasted, 0);
  assert.equal(r.note, '');
});

test('A5. opened insulin counts its in-use days from the day it was opened', () => {
  const open = (days, o) => insulin(1, { opened: true, openedAt: iso(-days), ...o });
  near(ins([open(20)]).days, 7.5); // 28 days from the start of that day; half of today is gone
  near(ins([open(20)], { gridDown: true, gridDownSince: hoursAgo(1), insulinCooling: true }).days, 7.5);
  near(ins([open(20, { openedAt: new Date(2026, 9, 12, 15).toISOString() })]).days, 7.5);
  const old = ins([open(40), insulin(1)]);
  near(old.days, 25);
  assert.equal(old.supply, 1000);
  assert.equal(old.note, '1 of 2 vials passes its limit for opened insulin before you would use it.');
  // a future or missing date starts the clock now; not opened means no clock
  const slow = { insulinUnitsOverride: 10 };
  near(ins([open(-5)], slow).days, 28);
  near(ins([insulin(1, { opened: true })], slow).days, 28);
  near(ins([open(20, { opened: false })], slow).days, 28); // unopened: its clock starts when you open it
  // the weak spots screen still needs to see the old vial to warn about it
  assert.equal(usableItems([open(40)], DEFAULT_SETTINGS, NOW).length, 1);
});

test('A6. expiry date, opened date and heat together: the earliest one wins', () => {
  const down = { gridDown: true, gridDownSince: daysAgo(10) };
  near(ins([insulin(4, { expires: iso(5) })], down).days, 5.5);
  assert.ok(!ins([insulin(4, { expires: iso(5) })], down).capped);
  near(ins([insulin(4, { expires: iso(90) })], down).days, 18);
  near(ins([insulin(4, { expires: iso(90), opened: true, openedAt: iso(-20) })], down).days, 7.5);
});

test('A7. warm for longer than its limit: 0 days, still red, and it says why', () => {
  const r = ins([insulin(4)], { gridDown: true, gridDownSince: daysAgo(30) });
  assert.equal(r.days, 0);
  assert.equal(r.supply, 0);
  assert.equal(r.status, 'red');
  assert.equal(r.capped, true);
  assert.match(r.note, /4 of 4 vials pass their room-temperature limit/);
  // power just went out, or the start time is missing: the clock starts now
  near(ins([insulin(4)], { gridDown: true, gridDownSince: null }).days, 28);
});

test('A8. a gap cannot be bridged: food for one day in the fridge does not stack on itself', () => {
  const at = { gridDown: true, gridDownSince: hoursAgo(1) };
  const r = res(run([food(5, 4500, { storage: 'fridge' }), food(2, 4500)], [adultM, adultF], at), 'calories');
  near(r.days, 3 / 24 + 2);
  assert.match(r.note, /^4 of 7 cans spoil in a fridge with no power before you would use them\./);
});

test('A9. one resource fed by several kinds (needles and syringes)', () => {
  const p = [t1dPerson({ injectionsPerDay: 4 })];
  const r = res(run([
    item({ kind: 'syringes', unit: 'box', qty: 1, perUnit: { count: 100 } }),
    item({ kind: 'pen_needles', unit: 'box', qty: 1, perUnit: { count: 100 }, expires: iso(9) }),
  ], p), 'needles');
  near(r.days, 9.5 + 25);
  assert.equal(r.note, '62 of 200 needles expire before you would use them.');
});

test('A10. not used by the household: still n/a, no waste note', () => {
  const r = res(run([insulin(10, { expires: iso(5) })], [adultM]), 'insulin');
  assert.equal(r.days, null);
  assert.equal(r.status, 'na');
  assert.equal(r.wasted, 0);
  assert.equal(r.note, 'Not used by your household');
});

test('A11. shopping list does not credit stock that expires before the goal', () => {
  const s = { ...DEFAULT_SETTINGS, targetDays: 30 };
  const need = (items, x = {}) => shoppingList(computeRunway(items, T1D, [], { ...s, ...x }, NOW), s).find((l) => l.key === 'insulin');
  assert.equal(need([insulin(10, { expires: iso(5) })]).need, 980); // 24.5 days x 40
  assert.equal(need([insulin(10)]), undefined);
  // buying exactly what it says reaches the goal
  const bought = insulin(1, { perUnit: { insulin_units: 980 } });
  near(ins([insulin(10, { expires: iso(5) }), bought]).days, 30);
  assert.match(need([insulin(10)], { gridDown: true, gridDownSince: daysAgo(10) }).note, /fridge temperature/);
});

test('A12. two people on the same medicine share it instead of each counting all of it', () => {
  const p = (id, perDay) => ({ ...adultM, id, name: id, meds: [{ name: 'Metformin', perDay }] });
  const bottle = item({ kind: 'med', unit: 'bottle', medName: 'metformin', perUnit: { count: 90 } });
  const r = run([bottle], [p('a', 2), p('b', 1)]);
  near(res(r, 'med:a:metformin').days, 30);
  near(res(r, 'med:b:metformin').days, 30);
  near(res(r, 'med:a:metformin').supply, 60);
  near(res(r, 'med:b:metformin').supply, 30);
  const list = shoppingList(r, { ...DEFAULT_SETTINGS, targetDays: 60 });
  assert.equal(list.find((l) => l.key === 'med:a:metformin').need, 60);
  assert.equal(list.find((l) => l.key === 'med:b:metformin').need, 30);
});

test('A13. no order of use beats the answer, and expiry never raises it', () => {
  let x = 7; const rnd = (n) => { x = (x * 16807) % 2147483647; return x % n; };
  const perms = (a) => (a.length < 2 ? [a] : a.flatMap((v, i) => perms([...a.slice(0, i), ...a.slice(i + 1)]).map((q) => [v, ...q])));
  for (let k = 0; k < 40; k += 1) {
    const lots = Array.from({ length: 5 }, () => ({ units: 40 * (1 + rnd(20)), exp: rnd(4) ? rnd(40) : null }));
    const best = Math.max(...perms(lots).map((o) => o.reduce((t, l) => t + Math.min(l.units / 40, Math.max(0, (l.exp === null ? Infinity : l.exp + 0.5) - t)), 0)));
    const got = ins(lots.map((l) => insulin(1, { perUnit: { insulin_units: l.units }, expires: l.exp === null ? null : iso(l.exp) }))).days;
    near(got, best);
    assert.ok(got <= lots.reduce((t, l) => t + l.units, 0) / 40 + 1e-9);
  }
});

// ---- rapid-acting and long-acting are separate supplies ----
const inject = [t1dPerson({ usesPump: false })]; // 20 long-acting + 20 rapid-acting
const tresiba = () => insulin(1, { unit: 'pen', insulinType: 'tresiba', perUnit: { insulin_units: 300 } });
const insFor = (people, items, settings) => res(run(items, people, settings), 'insulin');
const part = (r, key) => r.parts.find((p) => p.key === key);

test('B1. injections: days are the lower of the two types', () => {
  const r = insFor(inject, [insulin(9), tresiba()]);
  near(r.days, 15); // 300 units of Tresiba at 20 a day
  near(part(r, 'long').days, 15);
  near(part(r, 'rapid').days, 9 * 28); // each vial gives 560 units in its 28 days, not 1000
  assert.equal(r.supply, 9300);
  assert.equal(r.daily, 40);
  const out = insFor(inject, [insulin(9), tresiba()], { gridDown: true, gridDownSince: NOW.toISOString() });
  near(out.days, 15);
  near(part(out, 'rapid').days, 28);
});

test('B2. pump: runs on rapid-acting only, long-acting is shown as backup', () => {
  const r = insFor(T1D, [insulin(9), tresiba()]);
  near(r.days, 225);
  assert.equal(part(r, 'long').days, null);
  assert.equal(part(r, 'long').backup, true);
  assert.equal(part(r, 'long').supply, 300);
  assert.match(r.note, /pump backup/);
  assert.equal(insFor(T1D, [tresiba()]).days, 0);
  assert.equal(insFor(T1D, [tresiba()]).status, 'red');
});

test('B3. mixed household adds up each need', () => {
  const r = insFor([...T1D, { ...inject[0], id: 'p9' }], [insulin(6), tresiba()]);
  near(part(r, 'rapid').daily, 60);
  near(part(r, 'long').daily, 20);
  assert.equal(part(r, 'long').backup, false);
  near(r.days, 15);
  // they do not share a vial: 40 a day empties one (25 days), 20 a day wastes 440 of it
  near(part(r, 'rapid').days, 6 / (40 / 1000 + 20 / 560));
});

test('B4. the units slider scales both types; no numbers at all means all rapid-acting', () => {
  const p = [t1dPerson({ usesPump: false, basalUnits: 10, bolusUnits: 30 })];
  const r = insFor(p, [insulin(9), tresiba()], { insulinUnitsOverride: 80 });
  near(part(r, 'long').daily, 20);
  near(part(r, 'rapid').daily, 60);
  const none = insFor([t1dPerson({ usesPump: false, basalUnits: null, bolusUnits: null })], [insulin(1)], { insulinUnitsOverride: 50 });
  near(none.days, 20);
  assert.equal(insFor(inject, [insulin(1)], { insulinUnitsOverride: 0 }).days, null);
});

test('B5. which type each insulin counts as', () => {
  const long = (type, o) => part(insFor(inject, [insulin(1, { insulinType: type, ...o })]), 'long').supply;
  for (const t of ['lantus', 'basaglar', 'levemir', 'toujeo', 'tresiba', 'humulin_n']) assert.equal(long(t), 1000, t);
  for (const t of ['humalog', 'humulin_r', 'novolin', 'other', null, '', undefined]) assert.equal(long(t), 0, String(t));
  const r = insFor(inject, [insulin(5, { insulinType: null })]);
  assert.equal(r.days, 0);
  assert.match(r.note, /Long-acting insulin: none listed\./);
  assert.match(r.note, /Set the type/);
  assert.match(insFor(inject, [insulin(5, { insulinType: 'novolin' })]).note, /Novolin/);
});

test('B6. a vial that outlasts its opened limit is not counted in full', () => {
  const ten = [t1dPerson({ basalUnits: 5, bolusUnits: 5 })];
  const r = insFor(ten, [insulin(3)]);
  near(r.days, 84); // 3 vials x 28 days, not 300 days
  near(r.wasted, 3 * 720);
  assert.match(r.note, /Once opened it lasts 28 days, so about 2,160 units would be left over/);
  near(insFor(ten, [insulin(3, { perUnit: { insulin_units: 200 } })]).days, 60); // small ones get finished
  near(insFor(ten, [insulin(1.5)]).days, 56); // a part vial still has its own 28 days
  near(insFor(ten, [insulin(3, { expires: iso(40) })]).days, 40.5); // the date still wins
  // opened vial first, then the sealed ones start their own clocks
  near(insFor(ten, [insulin(2), insulin(1, { opened: true, openedAt: iso(-20) })]).days, 7.5 + 56);
});

test('B7. a box: we do not know how many are inside, so assume 1,000 unit vials', () => {
  const ten = [t1dPerson({ basalUnits: 5, bolusUnits: 5 })];
  const box = (units) => insulin(1, { unit: 'box', perUnit: { insulin_units: units } });
  near(insFor(ten, [box(1500)]).days, 56); // 1000 + 500, each good for 28 days
  near(insFor(ten, [box(1000)]).days, 28);
  near(insFor(ten, [insulin(5, { unit: 'pen', perUnit: { insulin_units: 300 } })]).days, 140); // listed as pens: 5 x 28
  assert.equal(insFor(T1D, [box(1500)]).days, 37.5); // heavy use finishes them, nothing lost
});

test('B8. pens can have shorter limits than vials', () => {
  const n = (o) => insulin(2, { insulinType: 'humulin_n', perUnit: { insulin_units: 300 }, ...o });
  const five = [t1dPerson({ usesPump: false, basalUnits: 5, bolusUnits: 0 })];
  near(insFor(five, [n({ unit: 'pen' })]).days, 28); // 2 x 14 days
  near(insFor(five, [n({ unit: 'vial' })]).days, 62); // 2 x 31 days
  near(insFor(five, [n({ insulinType: 'humulin_n_pen' })]).days, 28);
  near(insFor(five, [n({ unit: 'pen' })], { gridDown: true, gridDownSince: daysAgo(4) }).days, 10);
  // Toujeo: 56 days once opened, but only 28 if it warms up sealed
  const tj = (o) => insulin(1, { insulinType: 'toujeo', unit: 'pen', perUnit: { insulin_units: 450 }, ...o });
  near(insFor(five, [tj()]).days, 56);
  near(insFor(five, [tj()], { gridDown: true, gridDownSince: NOW.toISOString() }).days, 28);
});

test('B9. shopping list names the short type and the right amount', () => {
  const s = { ...DEFAULT_SETTINGS, targetDays: 30 };
  const list = (people, items, x = {}) => shoppingList(run(items, people, { ...s, ...x }), { ...s, ...x }).filter((l) => l.key === 'insulin');
  const one = list(inject, [insulin(9), tresiba()]);
  assert.deepEqual(one, [{ key: 'insulin', label: 'Long-acting insulin', need: 300, unit: 'units', part: 'long' }]);
  assert.deepEqual(list(inject, []).map((l) => [l.part, l.need]), [['rapid', 600], ['long', 600]]);
  assert.deepEqual(list(T1D, []).map((l) => [l.part, l.need]), [['rapid', 1200]]);
  assert.match(list(inject, [], { targetDays: 60 })[0].note, /at least 3 separate vials or pens/);
});
