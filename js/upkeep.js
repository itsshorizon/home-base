// Upkeep: recurring chores that keep supplies working. Pure logic: no DOM, no storage, `now` is passed in.
//
// Saved state (one settings key, `upkeep`):
//   { tasks: { <id>: { last, prev, every, hidden, shown } }, custom: [{ id, title, every }] }
//   last    'YYYY-MM-DD' the chore was last done (a local calendar date, never a timestamp)
//   prev    what `last` was before "Done today" (null = never), kept so Undo survives a reload
//   every   { n, unit } only when the person changed the interval
//   hidden  true when the person hid the chore; shown: true when they turned on one that is off by default
import { toISODate, daysUntil, fmtDate } from './format.js';

export const UNITS = ['day', 'week', 'month', 'year'];
export const MAX_N = 99;
const UNIT_DAYS = { day: 1, week: 7, month: 30, year: 365 };
const DEFAULT_EVERY = { n: 6, unit: 'month' };

// ---------- dates (plain 'YYYY-MM-DD' math in UTC, so time zones and clock changes cannot move a day) ----------
const pad = (n, w = 2) => String(n).padStart(w, '0');
const parts = (iso) => iso.split('-').map(Number);
const fromUTC = (d) => `${pad(d.getUTCFullYear(), 4)}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;

export function isISODate(s) {
  if (typeof s !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const [y, m, d] = parts(s);
  return y >= 1900 && fromUTC(new Date(Date.UTC(y, m - 1, d))) === s;
}

export function addDays(iso, n) {
  const [y, m, d] = parts(iso);
  return fromUTC(new Date(Date.UTC(y, m - 1, d + n)));
}

// Months and years stop at the end of a short month: Jan 31 + 1 month = Feb 28, not Mar 3.
export function addInterval(iso, { n, unit }) {
  if (unit === 'day' || unit === 'week') return addDays(iso, n * UNIT_DAYS[unit]);
  const [y, m, d] = parts(iso);
  const month = m - 1 + (unit === 'year' ? n * 12 : n);
  const lastDay = new Date(Date.UTC(y, month + 1, 0)).getUTCDate();
  return fromUTC(new Date(Date.UTC(y, month, Math.min(d, lastDay))));
}

// ---------- intervals ----------
export function isEvery(e) {
  return !!e && Number.isInteger(e.n) && e.n >= 1 && e.n <= MAX_N && UNITS.includes(e.unit);
}
export function everyText({ n, unit }) { return n === 1 ? `every ${unit}` : `every ${n} ${unit}s`; }

// How early a chore counts as "due soon": a quarter of its interval, 1 to 14 days.
export function soonWindow({ n, unit }) {
  return Math.max(1, Math.min(14, Math.floor((n * UNIT_DAYS[unit]) / 4)));
}

// ---------- state ----------
const obj = (v) => (v && typeof v === 'object' && !Array.isArray(v) ? v : {});

// Settings can come from an old or hand-edited backup, so anything odd is dropped here.
export function normalizeState(raw) {
  const src = obj(raw);
  const tasks = {};
  for (const [id, r] of Object.entries(obj(src.tasks))) {
    const rec = obj(r);
    const out = {};
    if (isISODate(rec.last)) out.last = rec.last;
    if (out.last && (rec.prev === null || isISODate(rec.prev))) out.prev = rec.prev;
    if (isEvery(rec.every)) out.every = { n: rec.every.n, unit: rec.every.unit };
    if (rec.hidden === true) out.hidden = true;
    if (rec.shown === true) out.shown = true;
    if (Object.keys(out).length) tasks[id] = out;
  }
  const seen = new Set();
  const custom = (Array.isArray(src.custom) ? src.custom : [])
    .filter((c) => c && typeof c.id === 'string' && c.id && typeof c.title === 'string' && c.title.trim()
      && !seen.has(c.id) && seen.add(c.id))
    .map((c) => ({ id: c.id, title: c.title.trim().slice(0, 80), every: isEvery(c.every) ? { n: c.every.n, unit: c.every.unit } : { ...DEFAULT_EVERY } }));
  return { tasks, custom };
}

function patch(state, id, change) {
  const s = normalizeState(state);
  const rec = { ...s.tasks[id], ...change };
  for (const k of Object.keys(rec)) if (rec[k] === undefined) delete rec[k];
  return { ...s, tasks: { ...s.tasks, [id]: rec } };
}

export function markDone(state, id, now) {
  const today = toISODate(now);
  const rec = normalizeState(state).tasks[id] || {};
  if (rec.last === today && rec.prev !== undefined) return normalizeState(state); // double tap: keep the real undo point
  return patch(state, id, { last: today, prev: rec.last ?? null });
}
export function undoDone(state, id) {
  const rec = normalizeState(state).tasks[id];
  if (!rec || rec.prev === undefined) return normalizeState(state);
  return patch(state, id, { last: rec.prev || undefined, prev: undefined });
}
export function setLast(state, id, iso) { return patch(state, id, { last: isISODate(iso) ? iso : undefined, prev: undefined }); }
export function setEvery(state, id, every) {
  const s = normalizeState(state);
  if (s.custom.some((c) => c.id === id)) return isEvery(every) ? { ...s, custom: s.custom.map((c) => (c.id === id ? { ...c, every } : c)) } : s;
  return patch(s, id, { every: isEvery(every) ? every : undefined });
}
export function setHidden(state, id, hidden) {
  return patch(state, id, hidden ? { hidden: true, shown: undefined } : { hidden: undefined, shown: true });
}
export function addCustom(state, { id, title, every }) {
  const s = normalizeState(state);
  return normalizeState({ ...s, custom: [...s.custom, { id, title, every }] });
}
export function renameCustom(state, id, title) {
  const s = normalizeState(state);
  return normalizeState({ ...s, custom: s.custom.map((c) => (c.id === id && String(title).trim() ? { ...c, title } : c)) });
}
export function removeCustom(state, id) {
  const s = normalizeState(state);
  const tasks = { ...s.tasks };
  delete tasks[id];
  return { tasks, custom: s.custom.filter((c) => c.id !== id) };
}

// ---------- which chores apply ----------
const owned = (items) => (items || []).filter((i) => i && Number(i.qty) > 0);
const NEEDS = {
  // Gas generators have no inventory kind, so go by name. "Solar generators" are batteries: they need no test run.
  generator: (items) => owned(items).some((i) => /\bgenerators?\b/i.test(i.name || '') && !/solar/i.test(i.name) && i.kind !== 'battery_pack'),
  power_station: (items) => owned(items).some((i) => i.kind === 'battery_pack'),
};

// Every chore this household could use, with its status. T1D chores are left out completely unless someone has T1D.
// status: 'overdue' | 'soon' | 'later' | 'new' (never done: there is no date to be late against).
export function buildTasks(tasks, state, { items = [], people = [] } = {}, now) {
  const s = normalizeState(state);
  const hasT1d = (people || []).some((p) => p && p.t1d);
  const today = toISODate(now);
  const all = [
    ...(tasks || []).filter((t) => !t.t1d || hasT1d),
    ...s.custom.map((c) => ({ ...c, custom: true, icon: '📌', how: [], source: null })),
  ];
  return all.map((t) => {
    const rec = s.tasks[t.id] || {};
    const every = rec.every || t.every;
    const needed = !t.needs || !NEEDS[t.needs] || NEEDS[t.needs](items);
    const last = rec.last || null;
    const due = last ? addInterval(last, every) : null;
    const days = due ? daysUntil(due, now) : null;
    const status = days === null ? 'new' : days < 0 ? 'overdue' : days <= soonWindow(every) ? 'soon' : 'later';
    return {
      ...t, every, defaultEvery: t.every, changed: !!rec.every && (rec.every.n !== t.every.n || rec.every.unit !== t.every.unit),
      last, due, days, status, visible: !rec.hidden && (needed || !!rec.shown), hiddenByUser: !!rec.hidden,
      canUndo: last === today && rec.prev !== undefined,
    };
  });
}

const byDue = (a, b) => a.days - b.days || a.title.localeCompare(b.title);

export function groupTasks(built) {
  const vis = built.filter((t) => t.visible);
  const doneToday = vis.filter((t) => t.canUndo);
  const rest = vis.filter((t) => !t.canUndo);
  const pick = (st) => rest.filter((t) => t.status === st).sort(byDue);
  return {
    overdue: pick('overdue'), soon: pick('soon'), fresh: rest.filter((t) => t.status === 'new'),
    doneToday, later: pick('later'), hidden: built.filter((t) => !t.visible),
  };
}

// For the dashboard: arrays of chores, most urgent first ("due today" is in `soon`).
// `fresh` lists chores never done; they are not overdue. Pass `people` when you have it. Without it, a diabetes chore
// counts only once it has been done, which only a household with T1D could do.
export function upkeepSummary(tasks, state, items, now, people = null) {
  const s = normalizeState(state);
  const list = people ? tasks : (tasks || []).filter((t) => !t.t1d || (s.tasks[t.id] && s.tasks[t.id].last));
  const g = groupTasks(buildTasks(list, s, { items, people: people || [{ t1d: true }] }, now));
  return { overdue: g.overdue, soon: g.soon, fresh: g.fresh };
}

export function dueText(t) {
  if (t.status === 'new') return 'Not done yet';
  if (t.days === 0) return 'Due today';
  const n = Math.abs(t.days);
  const span = n === 1 ? '1 day' : `${n} days`;
  return t.days < 0 ? `${span} overdue` : `Due in ${span}`;
}

// ---------- calendar file (RFC 5545) ----------
const icsDate = (iso) => iso.replace(/-/g, '');
export function icsEscape(s) {
  return String(s ?? '').replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,').replace(/\r\n|\r|\n/g, '\\n')
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '');
}

// Lines may be at most 75 bytes (not characters). Never cut inside a character such as an emoji.
export function icsFold(line) {
  const enc = new TextEncoder();
  const out = [];
  let cur = '';
  let bytes = 0;
  for (const ch of line) {
    const b = enc.encode(ch).length;
    if (bytes + b > 75) { out.push(cur); cur = ' '; bytes = 1; }
    cur += ch; bytes += b;
  }
  out.push(cur);
  return out.join('\r\n');
}

// A plain "monthly on the 31st" rule skips short months. Asking for the last of days 28..N that exists does not.
export function icsRule({ n, unit }, startIso) {
  const [, m, d] = parts(startIso);
  const freq = { day: 'DAILY', week: 'WEEKLY', month: 'MONTHLY', year: 'YEARLY' }[unit];
  let rule = `FREQ=${freq}${n > 1 ? `;INTERVAL=${n}` : ''}`;
  if (d > 28 && (unit === 'month' || (unit === 'year' && m === 2))) {
    const list = [28, 29, 30, 31].filter((x) => x <= d).join(',');
    rule += `${unit === 'year' ? ';BYMONTH=2' : ''};BYMONTHDAY=${list};BYSETPOS=-1`;
  }
  return rule;
}

const uidPart = (id) => String(id).replace(/[^A-Za-z0-9_-]/g, (c) => `.${c.codePointAt(0).toString(16)}.`);

function vevent({ uid, start, summary, description, rule, trigger, stamp, seq }) {
  return [
    'BEGIN:VEVENT', `UID:${uid}@home-base`, `DTSTAMP:${stamp}`, `LAST-MODIFIED:${stamp}`, `SEQUENCE:${seq}`,
    `DTSTART;VALUE=DATE:${icsDate(start)}`, `DTEND;VALUE=DATE:${icsDate(addDays(start, 1))}`,
    ...(rule ? [`RRULE:${rule}`] : []),
    `SUMMARY:${icsEscape(summary)}`, ...(description ? [`DESCRIPTION:${icsEscape(description)}`] : []),
    'TRANSP:TRANSPARENT',
    ...(trigger ? ['BEGIN:VALARM', 'ACTION:DISPLAY', `TRIGGER:${trigger}`, `DESCRIPTION:${icsEscape(summary)}`, 'END:VALARM'] : []),
    'END:VEVENT',
  ];
}

export const EXPIRY_NOTICE_DAYS = 14;

// built: from buildTasks. Returns { text, chores, items }.
//   includeNames false (the default) leaves out everything that could be private: item names, diabetes wording, and the
//   titles of chores the person typed. A calendar is often shared or synced to a server.
export function buildIcs(built, items, now, { includeNames = false, includeItems = true, alarms = true } = {}) {
  const today = toISODate(now);
  const stamp = now.toISOString().replace(/[-:]/g, '').replace(/\.\d+/, '');
  // Minutes since 2020: each later file has a higher number, which tells the calendar it is the newer copy.
  const seq = Math.max(0, Math.floor((now.getTime() - Date.UTC(2020, 0, 1)) / 60000));
  const lines = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Home Base//Upkeep//EN', 'CALSCALE:GREGORIAN', 'METHOD:PUBLISH'];
  let chores = 0;
  let late = 0;
  for (const t of built.filter((x) => x.visible)) {
    // Chores due today, late or never done start tomorrow (9 am today may have passed), one a day, so they do not all land at once.
    const start = t.due && t.due > today ? t.due : addDays(today, ++late);
    const isPrivate = !!(t.medical || t.custom) && !includeNames;
    vevent({
      uid: `chore-${uidPart(t.id)}`, start, rule: icsRule(t.every, start), stamp, seq, trigger: alarms ? 'PT9H' : null,
      summary: isPrivate ? (t.privateTitle || 'Home Base chore') : t.title,
      description: isPrivate ? 'Open Home Base, then Upkeep, for the details.'
        : [t.warning && t.warning.text, ...(t.how || []), 'Mark it done in Home Base, under Upkeep.'].filter(Boolean).join('\n'),
    }).forEach((l) => lines.push(l));
    chores += 1;
  }
  let count = 0;
  if (includeItems) {
    const dated = owned(items).filter((i) => isISODate(i.expires) && i.expires >= today)
      .sort((a, b) => a.expires.localeCompare(b.expires));
    for (const i of dated) {
      const early = daysUntil(i.expires, now) > EXPIRY_NOTICE_DAYS;
      vevent({
        uid: `item-${uidPart(i.id)}`, start: i.expires, stamp, seq,
        // 9 am, two weeks ahead when there is still time, otherwise on the day
        trigger: alarms ? (early ? `-P${EXPIRY_NOTICE_DAYS - 1}DT15H` : 'PT9H') : null,
        summary: includeNames ? `Expires ${fmtDate(i.expires)}: ${i.name}` : `A stored supply expires ${fmtDate(i.expires)}`,
        description: includeNames ? 'Use it or replace it, then update Home Base.' : 'Open Home Base to see which one.',
      }).forEach((l) => lines.push(l));
      count += 1;
    }
  }
  lines.push('END:VCALENDAR');
  return { text: `${lines.map(icsFold).join('\r\n')}\r\n`, chores, items: count };
}
