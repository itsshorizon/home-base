// Runway engine: how many days can the household last on what it has?
// PURE: no DOM, no IndexedDB, and no Date.now(). `now` is always passed in.
import { roomTempDays, LONG_ACTING } from './categories.js';
import { fmtNum, fmtQty } from './format.js';

export const DEFAULT_SETTINGS = {
  rationPct: 100, waterGalPerPersonDay: 1, stoveHoursPerDay: 1, peopleOverride: null,
  insulinUnitsOverride: null, gridDown: false, gridDownSince: null, insulinCooling: false,
  foodCarryHours: 0, // hours the fridge was already off just before this outage (see outageChange)
  lastOutage: null, // { since, endedAt, foodHours, carry, cooling }: lets a mistaken "power is back" be undone
  insulinWarmSince: null, // when the current warm spell started; earlier ones are saved on each item as warmHours
 
  whPerDay: 0, tpRollsPerPersonWeek: 1.5, targetDays: 30, redBelowDays: 14, greenAtDays: 30,
  apiKey: '', aiModel: 'claude-opus-5-5', lastBackupAt: null, installBannerDismissed: false,
  dismissedWeakSpots: [], // ids of info-level weak spots the user hid (red and amber can't be hidden)
};

export const FRIDGE_SAFE_HOURS = 4; // USDA/FoodSafety.gov: fridge food after 4 h without power
export const FREEZER_SAFE_HOURS = 48; // full freezer; half-full = 24 (we use 48 and say so in the UI)

// USDA Dietary Guidelines, "moderately active", rounded. Rows: [maxAgeInclusive, M, F]
const KCAL_TABLE = [
  [3, 1200, 1200],
  [8, 1500, 1500],
  [13, 2000, 1800],
  [18, 2600, 2000],
  [30, 2700, 2100],
  [50, 2500, 2000],
  [Infinity, 2300, 1800],
];

function isSet(v) {
  return v !== null && v !== undefined && v !== '' && Number.isFinite(Number(v));
}

export function defaultKcal(person) {
  if (isSet(person.kcalPerDay) && Number(person.kcalPerDay) > 0) return Number(person.kcalPerDay);
  const age = isSet(person.age) ? Number(person.age) : 35; // unknown age: assume an adult
  const row = KCAL_TABLE.find((r) => age <= r[0]) || KCAL_TABLE[KCAL_TABLE.length - 1];
  return person.sex === 'F' ? row[2] : row[1];
}

export function defaultProteinG(person) {
  if (isSet(person.weightLb) && Number(person.weightLb) > 0) {
    return Math.round((Number(person.weightLb) / 2.2046) * 0.8);
  }
  const age = isSet(person.age) ? Number(person.age) : 35;
  return age < 14 ? 30 : 50;
}

export function statusFor(days, settings) {
  const s = { ...DEFAULT_SETTINGS, ...settings };
  if (days < s.redBelowDays) return 'red';
  if (days < s.greenAtDays) return 'amber';
  return 'green';
}

// Local calendar date of `now` as YYYY-MM-DD (an item expiring today still counts).
export function localDateString(now) {
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function gridDownHours(settings, now) {
  if (!settings || !settings.gridDown || !settings.gridDownSince) return 0;
  const since = new Date(settings.gridDownSince).getTime();
  if (!Number.isFinite(since)) return 0;
  return Math.max(0, (now.getTime() - since) / 3.6e6);
}

// Hours that count against fridge and freezer food: this outage, plus one that ended just before it.
export function foodOutHours(settings, now) {
  return settings && settings.gridDown ? gridDownHours(settings, now) + Math.max(0, num(settings.foodCarryHours)) : 0;
}

const foodLimitHours = (it) => ({ fridge: FRIDGE_SAFE_HOURS, freezer: FREEZER_SAFE_HOURS }[it.storage] ?? Infinity);
// Insulin has its own day limits, and plain water does not spoil.
const goesOff = (it) => it.kind !== 'insulin' && it.kind !== 'water';
const isFood = (it) => it.kind === 'food' || it.kind === 'pet_food' || it.category === 'food';

// Items that count toward the runway right now.
export function usableItems(items, settings, now) {
  const today = localDateString(now);
  const hours = foodOutHours(settings, now);
  return (items || []).filter((it) => {
    if (!(Number(it.qty) > 0)) return false;
    if (it.expires && it.expires < today) return false;
    if (it.spoiledAt) return false; // went off in an earlier outage
    if (settings.gridDown) {
      // Insulin is not dropped from the count when the fridge warms: it is limited by its
      // room-temperature life instead (see the grid-down cap in computeRunway).
      if (goesOff(it) && hours > foodLimitHours(it)) return false;
    }
    return true;
  });
}

const roomLife = (it) => roomTempDays(it); // days this item lasts out of the fridge
const openLife = (it) => roomTempDays({ ...it, opened: true }); // days it lasts once opened, fridge or not

// ---------- time insulin has spent warm ----------
// Labels count warm days as one running total, so putting insulin back in the fridge does not start it over.
//   settings.insulinWarmSince  start of the warm spell going on now (null = insulin is cold)
//   item.warmHours             total from warm spells that already ended
const DAY_MS = 86400000;

// When the current warm spell began, in ms, or null if insulin is cold right now.
function warmStart(settings) {
  if (!settings.gridDown || settings.insulinCooling) return null;
  // An outage that began before the app kept insulinWarmSince: count from when the power went out.
  const t = new Date(settings.insulinWarmSince || settings.gridDownSince || NaN).getTime();
  return Number.isFinite(t) ? t : null;
}

// Hours of the current warm spell that count against this item. Once it is opened, its in-use days (openedAt) take
// over from the start of that day, so those hours are not counted twice.
function currentWarmHours(it, settings, now) {
  const start = warmStart(settings);
  if (start === null) return 0;
  const openedMs = it.opened ? localMidnight(it.openedAt, 0) : null;
  const end = openedMs === null ? now.getTime() : Math.min(now.getTime(), openedMs);
  return Math.max(0, (end - start) / 3.6e6);
}

// All the warm time on an item so far, in days.
export function insulinWarmDays(it, settings, now) {
  return (Math.max(0, num(it.warmHours)) + currentWarmHours(it, settings, now)) / 24;
}

// The insulin heat will ruin first: { life, warm, left } in days, or null if you hold none.
export function insulinHeat(items, settings, now) {
  const ins = usableItems(items, { ...settings, gridDown: false }, now).filter((i) => i.kind === 'insulin')
    .map((i) => { const life = roomLife(i); const warm = insulinWarmDays(i, settings, now); return { life, warm, left: Math.max(0, life - warm) }; });
  return ins.length ? ins.reduce((a, b) => (b.left < a.left ? b : a)) : null;
}

// Flip "Power is out" ({ gridDown }) or "Keeping insulin cool" ({ insulinCooling }).
// Returns { settings, items }: the settings to save, and the items that must be saved with them (insulin warm time,
// and food that went off).
//
// Turning "Power is out" back on soon after turning it off is ambiguous, so the dashboard asks and passes `resume`:
//   'never'  the power never really came back: carry on the old outage, including the gap. This is the cautious answer,
//            so it is also what happens when nobody says.
//   'back'   it did come back: a new outage. Within CARRY_HOURS the fridge may not be cold again, so food keeps its hours.
export const RESUME_ASK_HOURS = 7 * 24;
export const CARRY_HOURS = 24; // our own cautious choice: no official source gives a number

// The last outage, if it ended recently enough that a new one might really be the same one.
export function recentOutage(settings, now) {
  const last = settings && settings.lastOutage;
  if (!last || settings.gridDown) return null;
  const ago = (now.getTime() - new Date(last.endedAt).getTime()) / 3.6e6;
  return ago >= 0 && ago <= RESUME_ASK_HOURS && Number.isFinite(new Date(last.since).getTime()) ? { ...last, hoursAgo: ago } : null;
}

// Food marked as spoiled that is still listed.
export const spoiledFood = (items) => (items || []).filter((i) => i.spoiledAt && Number(i.qty) > 0);

export function outageChange(change, items, settings, now) {
  const iso = now.toISOString();
  const bank = () => (items || []).filter((i) => i.kind === 'insulin' && currentWarmHours(i, settings, now) > 0)
    .map((i) => ({ ...i, warmHours: insulinWarmDays(i, settings, now) * 24 }));
  const none = { settings: {}, items: [] };
  if (change.gridDown !== undefined) {
    if (!!change.gridDown === !!settings.gridDown) return none; // already so: don't restart the clocks
    // "Keeping insulin cool" always starts off, so a switch left on last time can't hide warm days in this outage.
    if (change.gridDown) {
      const last = recentOutage(settings, now);
      if (last && change.resume !== 'back') {
        return { settings: {
          gridDown: true, gridDownSince: last.since, foodCarryHours: num(last.carry), lastOutage: null,
          insulinCooling: !!last.cooling, insulinWarmSince: last.cooling ? null : last.endedAt, // warm time up to endedAt is already saved
        }, items: [] };
      }
      return { settings: {
        gridDown: true, gridDownSince: iso, foodCarryHours: last && last.hoursAgo <= CARRY_HOURS ? num(last.foodHours) : 0, lastOutage: null,
        insulinCooling: false, insulinWarmSince: iso,
      }, items: [] };
    }
    const hours = foodOutHours(settings, now);
    const off = (items || []).filter((i) => isFood(i) && goesOff(i) && Number(i.qty) > 0 && !i.spoiledAt && hours > foodLimitHours(i))
      .map((i) => ({ ...i, spoiledAt: iso }));
    return { settings: {
      gridDown: false, gridDownSince: null, foodCarryHours: 0, insulinCooling: false, insulinWarmSince: null,
      lastOutage: { since: settings.gridDownSince || iso, endedAt: iso, foodHours: hours, carry: num(settings.foodCarryHours), cooling: !!settings.insulinCooling },
    }, items: [...bank(), ...off] };
  }
  if (!settings.gridDown || !!change.insulinCooling === !!settings.insulinCooling) return none;
  return change.insulinCooling
    ? { settings: { insulinCooling: true, insulinWarmSince: null }, items: bank() }
    : { settings: { insulinCooling: false, insulinWarmSince: iso }, items: [] };
}

// ---------- when does each item stop being usable? ----------

// Local midnight at the START of an ISO date, plus `addDays` calendar days (safe across clock changes).
function localMidnight(iso, addDays) {
  const m = /^(\d{4})-(\d{2})(?:-(\d{2}))?/.exec(String(iso ?? ''));
  if (!m) return null;
  // A month with no day counts only up to the start of that month (the lower number, and what usableItems does).
  if (!m[3]) return new Date(Number(m[1]), Number(m[2]) - 1, 1).getTime();
  return new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]) + addDays).getTime();
}

// Days from `now` until an item can no longer be used, and why. The earliest limit wins.
//   days    Infinity when nothing limits it; 0 or less means it is already past its limit
//   reason  'expires' | 'opened' | 'heat' | 'fridge' | 'freezer' | null
export function usableFor(it, settings, now) {
  let days = Infinity; let reason = null;
  const limit = (d, why) => { if (d < days) { days = d; reason = why; } };
  const nowMs = now.getTime();
  const hours = foodOutHours(settings, now);

  // Usable through the expiry date, so it ends at the midnight after it.
  const end = localMidnight(it.expires, 1);
  if (end !== null) limit((end - nowMs) / DAY_MS, 'expires');

  if (it.kind === 'insulin') {
    // Opened insulin has an in-use limit even in the fridge. No date, or a date in the future: start counting now.
    // Warm days from before it was opened come off that limit.
    const warm = insulinWarmDays(it, settings, now);
    if (it.opened) {
      const life = openLife(it) - warm;
      const inUseEnd = localMidnight(it.openedAt, openLife(it));
      limit(Math.min(life, inUseEnd === null ? life : (inUseEnd - nowMs) / DAY_MS - warm), 'opened');
    }
    // In a warm spell the days keep running out. Back in the fridge they stop, unless they are already used up.
    const left = roomLife(it) - warm;
    if ((settings.gridDown && !settings.insulinCooling) || left <= 0) limit(left, 'heat');
  } else if (settings.gridDown && goesOff(it)) {
    if (it.storage === 'fridge') limit((FRIDGE_SAFE_HOURS - hours) / 24, 'fridge');
    if (it.storage === 'freezer') limit((FREEZER_SAFE_HOURS - hours) / 24, 'freezer');
  }
  return { days, reason };
}

// Use up `lots` at a steady `daily` rate, always taking the one that goes bad soonest. That order gives the most
// days possible, so the real number can only be lower if you use things out of order.
// `lots` = [{ it, supply, limit: { days, reason } }], already sorted by limit.days.
// `good` (insulin only) is the part of `supply` you can use before the vials' own after-opening limits.
function useUp(lots, daily) {
  let t = 0; let wasted = 0;
  const lost = []; // [{ lot, amount, reason }]
  let supply = 0; // what is still good right now
  const lose = (lot, amount, reason) => {
    if (amount > lot.supply * 1e-9) { lost.push({ lot, amount, reason }); wasted += amount; }
  };
  for (const lot of lots) {
    const good = lot.good ?? lot.supply;
    const used = Math.min(good, Math.max(0, lot.limit.days - t) * daily);
    if (lot.limit.days > 0) supply += lot.supply;
    t += used / daily;
    const reached = used / good; // share of this lot that gets opened before its date
    lose(lot, (1 - reached) * lot.supply, lot.limit.reason);
    lose(lot, reached * (lot.supply - good), 'inUse');
  }
  // Nothing wasted: plain division, so there is no rounding drift.
  return { supply, wasted, lost, days: wasted > 0 ? t : supply / daily };
}

const WASTE_REASONS = ['heat', 'opened', 'expires', 'fridge', 'freezer'];
const WASTE_VERB = { // [one, several]
  heat: ['passes its room-temperature limit', 'pass their room-temperature limit'],
  opened: ['passes its limit for opened insulin', 'pass their limit for opened insulin'],
  expires: ['expires', 'expire'],
  fridge: ['spoils in a fridge with no power', 'spoil in a fridge with no power'],
  freezer: ['spoils in a freezer with no power', 'spoil in a freezer with no power'],
};

// "6 of 10 vials expire before you would use them." One sentence per reason.
function wasteNote(lots, lost, supplyUnit) {
  const unitOf = (l) => String(l.it.unit || '').trim().toLowerCase();
  const parts = [];
  for (const why of WASTE_REASONS) {
    const mine = lost.filter((x) => x.reason === why);
    if (!mine.length) continue;
    // Count packages when the lost ones share a unit and at least one whole package is lost ("6 of 10 vials", even
    // if you also hold pens). Otherwise count the supply itself ("180 of 1,000 units").
    const unit = unitOf(mine[0].lot);
    const countable = unit && !/^\d/.test(unit) && mine.every((m) => unitOf(m.lot) === unit);
    const total = lots.reduce((t, l) => t + (unitOf(l) === unit ? Number(l.it.qty) : 0), 0);
    const packs = mine.reduce((t, x) => t + Math.floor(Number(x.lot.it.qty) * (x.amount / x.lot.supply) + 1e-6), 0);
    let head; let one = false;
    if (countable && packs >= 1) {
      one = packs === 1;
      head = `${fmtNum(packs)} of ${unit === 'each' ? `${fmtNum(total)} items` : fmtQty(total, unit)}`;
      if (one && total === 1) head = unit === 'each' ? 'Your only item' : `Your only ${unit}`;
    } else {
      const all = lots.reduce((t, l) => t + l.supply, 0);
      head = `${fmtNum(mine.reduce((t, x) => t + x.amount, 0))} of ${fmtNum(all)} ${supplyUnit}`;
    }
    parts.push(`${head} ${WASTE_VERB[why][one ? 0 : 1]} before you would use ${one ? 'it' : 'them'}.`);
  }
  return parts.join(' ');
}

// Resources where having none is a real emergency: they stay in the bottleneck at 0 days.
const CRITICAL_KEYS = new Set(['calories', 'water', 'insulin', 'strips']);
const isCritical = (key) => CRITICAL_KEYS.has(key) || key.startsWith('med:');

const num = (v) => (isSet(v) ? Number(v) : 0);
const perUnit = (it, f) => num(it.perUnit && it.perUnit[f]);
const countPer = (it) => (it.perUnit && isSet(it.perUnit.count) ? Number(it.perUnit.count) : 1);

function sumBy(items, fn) {
  let t = 0;
  for (const it of items) t += fn(it);
  return t;
}

// ---------- insulin: rapid-acting and long-acting are two supplies ----------
// This only counts supply. It never works out a dose.
//
// Long-acting is only what LONG_ACTING names (Humulin N is in that list). Everything else counts as rapid-acting:
// Humulin R covers meals, and "Other" or Novolin (which can be R or N) is never assumed to cover a long-acting need.
const isLongActing = (it) => LONG_ACTING.includes(it.insulinType);
export const INSULIN_LABELS = { rapid: 'Rapid-acting insulin', long: 'Long-acting insulin' };
const NEW_INSULIN_DAYS = 28; // what we assume for insulin you still have to buy: most brands last this long once opened

// Units per day of each type, plus each person's own rate (`rates`), because people do not share a vial.
// Pump users run on rapid-acting alone; their long-acting is only a backup.
function insulinNeeds(t1d, override) {
  const rates = { rapid: [], long: [] };
  let backup = false;
  for (const p of t1d) {
    const basal = Math.max(0, num(p.t1d.basalUnits)); const bolus = Math.max(0, num(p.t1d.bolusUnits));
    if (p.t1d.usesPump) {
      rates.rapid.push(basal + bolus);
      backup = true;
    } else {
      rates.rapid.push(bolus);
      rates.long.push(basal);
    }
  }
  const all = sumBy([...rates.rapid, ...rates.long], (x) => x);
  if (isSet(override)) {
    const total = Math.max(0, Number(override));
    if (all > 0) for (const k of ['rapid', 'long']) rates[k] = rates[k].map((x) => (x * total) / all);
    else { rates.rapid = [total]; rates.long = []; }
  }
  for (const k of ['rapid', 'long']) rates[k] = rates[k].filter((x) => x > 0);
  return { rates, backup };
}

const BIG_VIAL_UNITS = 1000; // a standard 10 mL vial of U-100

// Units you can really get from one listed package before its vials pass their after-opening limit.
// "vial", "pen" and "cartridge" are one container each. For a box (or any other unit) nobody told us how many are
// inside, so assume the largest common container, 1,000 unit vials: fewer, bigger containers give the lower number.
function deliverable(units, unit, life, rates) {
  // People each open their own. Someone on 10 units a day gets 280 from a 28 day vial; someone on 60 gets all of it.
  // So work out how many containers the household opens per day, and from that what each one yields.
  const daily = sumBy(rates, (x) => x);
  const yieldOf = (size) => daily / sumBy(rates, (x) => x / Math.min(size, life * x));
  if (/^(vial|pen|cartridge)s?$/i.test(String(unit || '').trim()) || units <= BIG_VIAL_UNITS) return yieldOf(units);
  const full = Math.floor(units / BIG_VIAL_UNITS); const rest = units - full * BIG_VIAL_UNITS;
  return full * yieldOf(BIG_VIAL_UNITS) + (rest > 0 ? yieldOf(rest) : 0);
}

const range = (nums) => {
  const lo = Math.min(...nums); const hi = Math.max(...nums);
  return lo === hi ? `${lo}` : `${lo} to ${hi}`;
};

// `lots` is every insulin lot, sorted by limit. Days are the LOWER of the two types, since one cannot replace the other.
function insulinSupply(lots, { rates, backup }, settings, now) {
  const notes = []; const parts = []; const lost = [];
  const bothUsed = rates.rapid.length > 0 && rates.long.length > 0;
  for (const key of ['rapid', 'long']) {
    const mine = lots.filter((l) => isLongActing(l.it) === (key === 'long'));
    const daily = sumBy(rates[key], (x) => x);
    const label = INSULIN_LABELS[key];
    if (!(daily > 0)) {
      if (!mine.length) continue;
      const supply = sumBy(mine, (l) => (l.limit.days > 0 ? l.supply : 0));
      parts.push({ key, label, days: null, supply, daily: 0, wasted: 0, status: 'na', backup: key === 'long' && backup });
      continue;
    }
    const u = useUp(mine.map((l) => {
      if (l.it.opened) return l; // its clock is already running, see usableFor
      const each = l.supply / Number(l.it.qty); const whole = Math.floor(Number(l.it.qty)); const bit = l.supply - whole * each;
      const life = Math.max(1e-6, openLife(l.it) - insulinWarmDays(l.it, settings, now)); // warm days are already gone
      const get = (units) => deliverable(units, l.it.unit, life, rates[key]);
      return { ...l, good: Math.min(l.supply, whole * get(each) + (bit > each * 1e-9 ? get(bit) : 0)) };
    }), daily);
    parts.push({
      key, label, days: u.days, supply: u.supply, daily, wasted: u.wasted, status: statusFor(u.days, settings), backup: false,
      capped: u.lost.some((x) => x.reason === 'heat'),
      users: rates[key].length,
    });
    lost.push(...u.lost);
    const say = [wasteNote(mine, u.lost, 'units')];
    const open = u.lost.filter((x) => x.reason === 'inUse');
    if (open.length && !u.lost.some((x) => x.reason === 'heat')) { // the heat line already covers it
      say.push(`Once opened it lasts ${range(open.map((x) => openLife(x.lot.it)))} days, so about ${fmtNum(sumBy(open, (x) => x.amount), 0)} units would be left over and are not counted.`);
    }
    if (!mine.length) say.push('none listed.');
    const text = say.filter(Boolean).join(' ');
    // Name the type only when there are two needs to tell apart.
    if (text) notes.push(bothUsed || !mine.length ? `${label}: ${text.replace(/^(Your|Once)/, (w) => w.toLowerCase())}` : text);
  }
  const active = parts.filter((p) => p.days !== null);
  const heat = lost.filter((x) => x.reason === 'heat');
  if (heat.length) {
    notes.unshift(`Limited by heat: insulin out of the fridge lasts ~${range(heat.map((x) => roomLife(x.lot.it)))} days.`);
    if (heat.some((x) => x.lot.limit.days > 0)) notes.push('Keep it at fridge temperature (36 to 46°F) to stop the count.');
  }
  const warmest = Math.max(0, ...lots.map((l) => insulinWarmDays(l.it, settings, now)));
  if (warmest >= 1) notes.push(`Up to ${fmtNum(warmest, 1)} days out of the fridge so far. Those days stay used up, even after it is cold again.`);
  if (parts.some((p) => p.backup)) notes.push('Long-acting insulin is the pump backup, so it is not counted in these days.');
  if (lots.some((l) => !l.it.insulinType || l.it.insulinType === 'other')) {
    notes.push('Some insulin has no type set, so it is counted as rapid-acting. Set the type to make this right.');
  }
  if (lots.some((l) => /^novolin/.test(l.it.insulinType || ''))) {
    notes.push('Novolin is counted as rapid-acting. If yours is Novolin N, that is not right: set its type to Humulin N.');
  }
  return {
    parts, lost, note: notes.join(' '),
    supply: sumBy(parts, (p) => p.supply), wasted: sumBy(parts, (p) => p.wasted), daily: sumBy(parts, (p) => p.daily),
    days: active.length ? Math.min(...active.map((p) => p.days)) : null,
  };
}

export function computeRunway(items, people, pets, settingsIn, now) {
  const settings = { ...DEFAULT_SETTINGS, ...(settingsIn || {}) };
  people = people || [];
  pets = pets || [];
  const hours = gridDownHours(settings, now);
  // Every item with its own time limit, soonest first. Done once here, so each resource below is a single pass.
  const lots = usableItems(items, settings, now)
    .map((it) => ({ it, limit: usableFor(it, settings, now) }))
    .sort((a, b) => (a.limit.days === b.limit.days ? 0 : a.limit.days - b.limit.days));
  const ration = settings.rationPct / 100;

  // ---- head count and per-person daily needs ----
  const hasPeople = people.length > 0;
  const override = isSet(settings.peopleOverride) ? Number(settings.peopleOverride) : null;
  const n = override ?? people.length;
  let dailyKcal; let dailyProtein; let dailyWater;
  let defaultAdult = false;
  if (!hasPeople) {
    defaultAdult = true;
    const heads = override ?? 1;
    dailyKcal = 2000 * heads;
    dailyProtein = 50 * heads;
    dailyWater = settings.waterGalPerPersonDay * heads;
  } else {
    const scale = n / people.length;
    dailyKcal = sumBy(people, (p) => defaultKcal(p)) * scale;
    dailyProtein = sumBy(people, (p) => defaultProteinG(p)) * scale;
    dailyWater = sumBy(people, (p) => (isSet(p.waterGalPerDay) ? Number(p.waterGalPerDay) : settings.waterGalPerPersonDay)) * scale;
  }
  const petWater = sumBy(pets, (p) => num(p.waterGalPerDay));
  const petKcal = sumBy(pets, (p) => num(p.kcalPerDay));
  const waterDaily = dailyWater + petWater;
  const heads = hasPeople ? n : (override ?? 1);

  const t1d = people.filter((p) => p.t1d);
  // The lots that feed one resource, with how much each one adds.
  const lotsOf = (kinds, fn) => {
    const out = [];
    for (const l of lots) {
      if (kinds && !kinds.includes(l.it.kind)) continue;
      const supply = Number(l.it.qty) * fn(l.it);
      if (supply > 0) out.push({ it: l.it, limit: l.limit, supply });
    }
    return out;
  };
  const foodNote = defaultAdult ? 'Assumes one adult: add your household for accurate numbers.' : '';

  const defs = [];
  const def = (key, label, stock, supplyUnit, daily, dailyUnit, note = '') =>
    defs.push({ key, label, stock, supplyUnit, daily, dailyUnit, note });

  def('calories', 'Calories', lotsOf(['food'], (i) => perUnit(i, 'kcal')), 'kcal', dailyKcal * ration, 'kcal/day', foodNote);
  def('protein', 'Protein', lotsOf(['food'], (i) => perUnit(i, 'protein_g')), 'g', dailyProtein * ration, 'g/day', foodNote);
  def('water', 'Drinking water', lotsOf(null, (i) => perUnit(i, 'water_gal')), 'gal', waterDaily, 'gal/day', '');
  def('treatment', 'Water treatment', lotsOf(null, (i) => perUnit(i, 'treat_gal')), 'gal', waterDaily, 'gal/day',
    'Days of water you can make safe from a river or creek');
  def('fuel', 'Cooking fuel', lotsOf(null, (i) => perUnit(i, 'fuel_hours')), 'burn-hrs', num(settings.stoveHoursPerDay), 'hrs/day', '');

  // Insulin is worked out as two supplies (see insulinSupply); its numbers are filled in below.
  def('insulin', 'Insulin', lotsOf(['insulin'], (i) => perUnit(i, 'insulin_units')), 'units', 0, 'units/day', '');
  def('pumpSites', 'Pump pods / sites', lotsOf(['pump_site'], (i) => countPer(i)), 'sites',
    sumBy(t1d.filter((p) => p.t1d.usesPump), (p) => 1 / (num(p.t1d.pumpChangeDays) || 3)), 'sites/day', '');
  def('reservoirs', 'Pump reservoirs', lotsOf(['reservoir'], (i) => countPer(i)), 'reservoirs',
    sumBy(t1d.filter((p) => p.t1d.usesPump && p.t1d.pumpType === 'tubed'), (p) => 1 / (num(p.t1d.pumpChangeDays) || 3)), 'reservoirs/day', '');
  def('cgm', 'CGM sensors', lotsOf(['cgm_sensor'], (i) => countPer(i)), 'sensors',
    sumBy(t1d.filter((p) => p.t1d.usesCGM), (p) => 1 / (num(p.t1d.cgmDays) || 10)), 'sensors/day', '');
  def('strips', 'Test strips', lotsOf(['test_strips'], (i) => countPer(i)), 'strips',
    sumBy(t1d, (p) => num(p.t1d.stripsPerDay)), 'strips/day', '');
  def('ketones', 'Ketone strips', lotsOf(['ketone_strips'], (i) => countPer(i)), 'strips',
    sumBy(t1d, (p) => num(p.t1d.ketoneStripsPerDay)), 'strips/day', '');
  def('needles', 'Needles / syringes', lotsOf(['pen_needles', 'syringes'], (i) => countPer(i)), 'needles',
    sumBy(t1d, (p) => num(p.t1d.injectionsPerDay)), 'needles/day', '');

  // Two people on the same medicine share the bottles, so split them by how much each one takes.
  // Counting every bottle for both of them would show twice the days there really are.
  const medKey = (v) => String(v || '').trim().toLowerCase();
  const perDay = (m) => (isSet(m.perDay) ? Math.max(0, Number(m.perDay)) : 1);
  const medUse = new Map();
  for (const p of people) {
    for (const m of p.meds || []) medUse.set(medKey(m.name), (medUse.get(medKey(m.name)) || 0) + perDay(m));
  }
  for (const p of people) {
    for (const m of p.meds || []) {
      const name = medKey(m.name);
      if (!name) continue;
      const stock = lotsOf(['med'], (i) => (medKey(i.medName) === name ? countPer(i) : 0));
      const share = perDay(m) > 0 ? perDay(m) / medUse.get(name) : 1;
      def(`med:${p.id}:${name}`, `${p.name || 'Person'} — ${String(m.name).trim()}`, stock, 'doses', perDay(m), 'doses/day',
        share < 1 && stock.length ? `Shared: this is ${p.name || 'this person'}'s part of the supply.` : '');
      defs[defs.length - 1].share = share;
    }
  }

  def('power', 'Power', lotsOf(null, (i) => perUnit(i, 'wh')), 'Wh', num(settings.whPerDay), 'Wh/day', '');
  def('tp', 'Toilet paper', lotsOf(['toilet_paper'], (i) => countPer(i)), 'rolls',
    (heads * num(settings.tpRollsPerPersonWeek)) / 7, 'rolls/day', '');
  def('petFood', 'Pet food', lotsOf(['pet_food'], (i) => perUnit(i, 'kcal')), 'kcal', petKcal, 'kcal/day', '');

  // ---- days, status, and what goes bad before it can be used ----
  const resources = defs.map(({ stock, share = 1, ...r }) => {
    let out;
    if (r.key === 'insulin') {
      const { lost, ...ins } = insulinSupply(stock, insulinNeeds(t1d, settings.insulinUnitsOverride), settings, now);
      out = { ...r, ...ins, critical: true };
      if (lost.some((x) => x.reason === 'heat')) out.capped = true;
    } else {
      // A shared supply runs down at everyone's combined rate, so work out the days for the whole of it.
      const u = r.daily > 0
        ? useUp(stock, r.daily / share)
        : { supply: sumBy(stock, (l) => (l.limit.days > 0 ? l.supply : 0)), wasted: 0, lost: [], days: null };
      out = {
        ...r, supply: u.supply * share, days: u.days, critical: isCritical(r.key),
        wasted: u.wasted * share, // the part of what you hold that goes bad before its turn
      };
      if (u.lost.length) out.note = [wasteNote(stock, u.lost, r.supplyUnit), r.note].filter(Boolean).join(' ');
    }
    if (out.days === null) {
      out.note = 'Not used by your household';
      out.status = 'na';
    } else if (out.supply === 0 && !out.wasted && !out.critical) {
      // Nothing stocked for something non-essential: a weak spot to fix, not a bottleneck.
      out.status = 'missing';
      out.note = 'None stocked yet';
    } else {
      out.status = statusFor(out.days, settings);
    }
    return out;
  });

  const missingList = resources.filter((r) => r.status === 'missing');
  const applicable = resources.filter((r) => r.days !== null && r.status !== 'missing').sort((a, b) => a.days - b.days); // stable
  const notApplicable = resources.filter((r) => r.days === null);
  const ordered = [...applicable, ...missingList, ...notApplicable];

  return {
    resources: ordered,
    bottleneck: applicable.length ? applicable[0].key : null,
    missing: missingList.map((r) => r.key),
    gridDownHours: hours,
    headCount: heads,
    defaultAdult,
  };
}

// What to buy to reach the goal. `days` already leaves out stock that goes bad before its turn, so the gap is
// everything after that day. What you buy has to stay good until the goal date.
export function shoppingList(runway, settings) {
  const s = { ...DEFAULT_SETTINGS, ...settings };
  const out = [];
  // Insulin gets one line per type that falls short, because the two cannot stand in for each other.
  const rows = runway.resources.flatMap((r) => (r.parts && r.parts.length
    ? r.parts.map((p) => ({ ...p, key: r.key, part: p.key, supplyUnit: r.supplyUnit })) : [r]));
  for (const r of rows) {
    if (r.days === null || !(r.days < s.targetDays)) continue;
    const raw = (s.targetDays - r.days) * r.daily;
    const eps = 1e-9 * Math.max(1, s.targetDays * r.daily); // ignore rounding dust, not real need
    const need = r.supplyUnit === 'gal' ? Math.ceil(raw * 10 - eps) / 10 : Math.ceil(raw - eps);
    if (!(need > 0)) continue;
    const line = { key: r.key, label: r.label, need, unit: r.supplyUnit };
    const notes = [];
    if (r.part) {
      line.part = r.part;
      // However many units a vial holds, it only covers one person for about 28 days once opened.
      const packs = r.users * Math.ceil((s.targetDays - r.days) / NEW_INSULIN_DAYS - 1e-9);
      if (packs > 1 && (r.daily / r.users) * NEW_INSULIN_DAYS < BIG_VIAL_UNITS) notes.push(`in at least ${packs} separate vials or pens`);
      if (r.capped) notes.push('keep it at fridge temperature');
    }
    if (notes.length) line.note = notes.join('; ');
    out.push(line);
  }
  return out;
}
