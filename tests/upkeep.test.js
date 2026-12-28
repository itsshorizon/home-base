import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import {
  addInterval, isISODate, soonWindow, normalizeState, markDone, undoDone, setLast, setEvery, setHidden, addCustom, renameCustom,
  removeCustom, buildTasks, groupTasks, upkeepSummary, dueText, isEvery, icsEscape, icsFold, icsRule, buildIcs,
} from '../js/upkeep.js';

const { tasks } = JSON.parse(readFileSync(new URL('../data/upkeep.json', import.meta.url), 'utf8'));
const NOW = new Date(2026, 11, 28, 23, 30); // late evening, local: the UTC date may already be tomorrow
const t1d = { id: 'p', name: 'Tee', t1d: { basalUnits: 1 } };
const M = (n) => ({ n, unit: 'month' });
const task = (o = {}) => ({ id: 'a', title: 'A', every: M(1), how: [], source: null, ...o });
const one = (state, o, now = NOW) => buildTasks([task(o)], state, {}, now)[0];
const unfold = (s) => s.replace(/\r\n /g, '');

test('data: every chore is either sourced or labelled a suggestion, and links go somewhere', () => {
  assert.equal(new Set(tasks.map((t) => t.id)).size, tasks.length);
  for (const t of tasks) {
    assert.ok(isEvery(t.every) && t.title && t.how.length, t.id);
    assert.ok(isISODate(t.checkedAt), t.id);
    if (t.source) assert.ok(/^https:\/\//.test(t.source) && t.sourceName && t.says && !t.suggestion, t.id);
    else assert.ok(t.source === null && t.suggestion === true, t.id);
    const g = t.link && /^#\/guide\/(.+)$/.exec(t.link.href);
    if (g) assert.ok(existsSync(new URL(`../data/guides/${g[1]}.json`, import.meta.url)), t.link.href);
    assert.doesNotMatch(JSON.stringify([t.title, t.how, t.says]), /\d{3}[-.]\d{4}|MHz|—/, t.id);
  }
  const gen = tasks.find((t) => t.id === 'generator-run');
  assert.match(gen.how[0], /Outdoors only/);
  assert.match(gen.warning.text, /outdoors only/);
});

test('addInterval clamps month ends and handles leap years', () => {
  assert.equal(addInterval('2027-01-31', M(1)), '2027-02-28');
  assert.equal(addInterval('2028-01-31', M(1)), '2028-02-29');
  assert.equal(addInterval('2026-08-31', M(6)), '2027-02-28');
  assert.equal(addInterval('2026-12-31', M(2)), '2027-02-28');
  assert.equal(addInterval('2028-02-29', { n: 1, unit: 'year' }), '2029-02-28');
  assert.equal(addInterval('2026-03-07', { n: 1, unit: 'week' }), '2026-03-14'); // across a clock change
  assert.equal(addInterval('2026-12-31', { n: 1, unit: 'day' }), '2027-01-01');
});

test('isISODate rejects dates that do not exist', () => {
  assert.ok(isISODate('2028-02-29'));
  for (const s of ['2027-02-29', '2026-13-01', '2026-1-1', '', null, 5]) assert.equal(isISODate(s), false);
});

test('never done is "new", not overdue; the summary stays quiet on day one', () => {
  assert.equal(one(undefined).status, 'new');
  assert.equal(dueText(one(undefined)), 'Not done yet');
  const s = upkeepSummary(tasks, undefined, [], NOW);
  assert.equal(s.overdue.length + s.soon.length, 0);
  assert.ok(s.fresh.length > 5);
});

test('status edges: due today is soon, the day after is overdue', () => {
  const at = (last) => one(setLast({}, 'a', last));
  assert.equal(at('2026-11-28').status, 'soon');
  assert.equal(dueText(at('2026-11-28')), 'Due today');
  assert.equal(at('2026-11-27').status, 'overdue');
  assert.equal(dueText(at('2026-11-27')), '1 day overdue');
  assert.equal(at('2026-12-04').status, 'soon'); // 7 days left
  assert.equal(at('2026-12-05').status, 'later');
  assert.equal(soonWindow({ n: 1, unit: 'day' }), 1);
  assert.equal(soonWindow({ n: 1, unit: 'year' }), 14);
  assert.equal(one(markDone({}, 'a', NOW), { every: { n: 1, unit: 'week' } }).status, 'later');
});

test('done today uses the local date, survives a double tap, and undoes to the old date', () => {
  let s = setLast({}, 'a', '2026-01-05');
  s = markDone(markDone(s, 'a', NOW), 'a', NOW);
  assert.equal(s.tasks.a.last, '2026-12-28');
  assert.equal(one(s).canUndo, true);
  assert.equal(undoDone(s, 'a').tasks.a.last, '2026-01-05');
  assert.equal(one(undoDone(markDone({}, 'a', NOW), 'a')).status, 'new');
  assert.equal(one(s, {}, new Date(2026, 11, 29, 0, 5)).canUndo, false);
});

test('T1D chores appear only when someone has T1D', () => {
  const ids = (people) => buildTasks(tasks, {}, { people }, NOW).map((t) => t.id);
  assert.ok(!ids([{ id: 'x', t1d: null }]).includes('supply-dates'));
  assert.ok(ids([t1d]).includes('supply-dates'));
  const late = setLast({}, 'supply-dates', '2026-01-01');
  assert.equal(upkeepSummary(tasks, late, [], NOW).overdue.length, 1);
  assert.equal(upkeepSummary(tasks, late, [], NOW, []).overdue.length, 0);
});

test('generator chore needs a real generator, or a tap on Show', () => {
  const vis = (items, state = {}) => buildTasks(tasks, state, { items }, NOW).find((t) => t.id === 'generator-run').visible;
  assert.equal(vis([]), false);
  assert.equal(vis([{ name: 'Honda Generator', kind: 'power_other', qty: 1 }]), true);
  assert.equal(vis([{ name: 'Honda Generator', kind: 'power_other', qty: 0 }]), false);
  assert.equal(vis([{ name: 'Solar generator', kind: 'power_other', qty: 1 }]), false);
  assert.equal(vis([{ name: 'Jackery generator', kind: 'battery_pack', qty: 1 }]), false);
  const shown = setHidden({}, 'generator-run', false);
  assert.equal(vis([], shown), true);
  assert.equal(vis([], setHidden(shown, 'generator-run', true)), false);
});

test('custom interval, custom chores, and damaged state', () => {
  let s = setEvery({}, 'a', { n: 2, unit: 'week' });
  assert.equal(one(s).changed, true);
  assert.equal(one(setEvery(s, 'a', null)).changed, false);
  s = addCustom({}, { id: 'my-1', title: ' Sump ', every: M(3) });
  s = renameCustom(setEvery(markDone(s, 'my-1', NOW), 'my-1', M(2)), 'my-1', 'Sump pump');
  const c = buildTasks([], s, {}, NOW)[0];
  assert.deepEqual([c.title, c.due, c.custom], ['Sump pump', '2027-02-28', true]);
  assert.deepEqual(removeCustom(s, 'my-1'), { tasks: {}, custom: [] });
  for (const bad of [null, 'x', [], { tasks: [], custom: {} }, { tasks: { a: { last: '2026-02-31', every: { n: 0, unit: 'month' } } }, custom: [null, { id: 1 }] }]) {
    assert.deepEqual(normalizeState(bad), { tasks: {}, custom: [] });
  }
});

test('groups: overdue first by how late, and done today is its own group', () => {
  let s = setLast(setLast({}, 'a', '2026-11-20'), 'b', '2026-10-01');
  s = markDone(s, 'c', NOW);
  const g = groupTasks(buildTasks(['a', 'b', 'c', 'd'].map((id) => task({ id, title: id })), s, {}, NOW));
  assert.deepEqual(g.overdue.map((t) => t.id), ['b', 'a']);
  assert.deepEqual([g.doneToday.length, g.fresh.length, g.later.length], [1, 1, 0]);
});

test('ics: escaping and 75-byte folding that never splits a character', () => {
  assert.equal(icsEscape('a\\b;c,d\r\ne\u0007'), 'a\\\\b\\;c\\,d\\ne');
  const line = `SUMMARY:${'🔋é'.repeat(60)}`;
  const folded = icsFold(line);
  for (const l of folded.split('\r\n')) {
    assert.ok(Buffer.byteLength(l) <= 75);
    assert.ok(!l.includes('\ufffd'));
  }
  assert.equal(unfold(folded), line);
});

test('ics: month-end rules do not skip short months', () => {
  assert.equal(icsRule(M(1), '2027-01-15'), 'FREQ=MONTHLY');
  assert.equal(icsRule(M(6), '2027-01-31'), 'FREQ=MONTHLY;INTERVAL=6;BYMONTHDAY=28,29,30,31;BYSETPOS=-1');
  assert.equal(icsRule({ n: 1, unit: 'year' }, '2028-02-29'), 'FREQ=YEARLY;BYMONTH=2;BYMONTHDAY=28,29;BYSETPOS=-1');
  assert.equal(icsRule({ n: 1, unit: 'year' }, '2027-01-31'), 'FREQ=YEARLY');
});

test('ics: private names are off by default, everywhere in the file', () => {
  const items = [
    { id: 'i1', name: 'Humalog', category: 't1d', kind: 'insulin', qty: 2, expires: '2027-06-01' },
    { id: 'i2', name: 'Beans', category: 'food', qty: 1, expires: '2027-01-02' },
    { id: 'i3', name: 'Old', qty: 1, expires: '2026-01-02' }, { id: 'i4', name: 'Gone', qty: 0, expires: '2027-01-02' },
  ];
  const s = addCustom({}, { id: 'my-1', title: "Refill Tee's Zoloft", every: M(1) });
  const b = buildTasks(tasks, s, { items, people: [t1d] }, NOW);
  const off = buildIcs(b, items, NOW);
  assert.doesNotMatch(unfold(off.text), /humalog|beans|zoloft|tee|glucagon|insulin|diabet|t1d/i);
  assert.equal(off.items, 2);
  const on = unfold(buildIcs(b, items, NOW, { includeNames: true }).text);
  assert.match(on, /Humalog/); assert.match(on, /Zoloft/); assert.match(on, /glucagon/);
  assert.match(on, /TRIGGER:-P13DT15H/);
});

test('ics: UIDs are stable, sequence rises, lines are CRLF, late chores are spread from tomorrow', () => {
  const b = buildTasks([task(), task({ id: 'b', title: 'B' })], setLast({}, 'a', '2026-01-31'), {}, NOW);
  const uids = (t) => t.match(/^UID:.*$/gm);
  const seq = (t) => Number(/SEQUENCE:(\d+)/.exec(t)[1]);
  const x = buildIcs(b, [], NOW).text;
  const later = new Date(NOW.getTime() + 864e5);
  const y = buildIcs(b, [], later, { includeNames: true }).text;
  assert.deepEqual(uids(x), uids(y));
  assert.equal(new Set(uids(x)).size, 2);
  assert.ok(seq(y) > seq(x));
  assert.ok(!/[^\r]\n/.test(x) && x.endsWith('END:VCALENDAR\r\n'));
  assert.deepEqual(x.match(/DTSTART;VALUE=DATE:\d+/g), ['DTSTART;VALUE=DATE:20261229', 'DTSTART;VALUE=DATE:20261230']);
  assert.doesNotMatch(buildIcs(b, [], NOW, { alarms: false }).text, /VALARM/);
});
