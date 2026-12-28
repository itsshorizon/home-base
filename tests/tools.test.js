import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {
  LOW, CPR, BOIL, BLEACH, TOOL_SOURCES, TOOLS, toolById, MINUTE, HOUR, DAY, startTimer, startLow, lowAgain, addTime, timerStatus, parseTimers,
  fmtClock, fmtAgo, beatSeconds, beatsToSchedule, beatVisual, SOS, SOS_DOT_MS, morseSequence, sequenceOn, maxFlashesPerSecond,
} from '../js/tools.js';

const guide = (id) => JSON.parse(fs.readFileSync(new URL(`../data/guides/${id}.json`, import.meta.url), 'utf8'));
const text = (id) => JSON.stringify(guide(id).blocks).replaceAll('**', '');
const T0 = Date.UTC(2026, 11, 28, 3, 0, 0);

// ---------- agreement with the guides ----------
test('low: numbers match the hypoglycemia guide', () => {
  const t = text('t1d-hypo');
  assert.ok(t.includes(`Eat or drink ${LOW.grams} grams of fast-acting`));
  assert.ok(t.includes(`Wait ${LOW.waitMinutes} minutes, then check again`));
  assert.ok(t.includes(`Repeat until you are back above ${LOW.target}`));
  assert.ok(t.includes(`A low is below ${LOW.target} mg/dL. Below ${LOW.severe} mg/dL is a severely low`));
  // amounts written on the screen
  assert.ok(t.includes('"Fruit juice or regular (not diet) soda","4 ounces (1/2 cup)"'));
  assert.ok(t.includes('"Sugar, honey or syrup","1 tablespoon"'));
  assert.ok(t.includes('CDC says 3 to 4 tablets'));
  assert.ok(t.includes('15 to 20 grams'));
});
test('cpr: rate and depth match the CPR guide, and the beat is inside the range', () => {
  const t = text('firstaid-cpr');
  assert.ok(t.includes(`at ${CPR.min} to ${CPR.max} pushes per minute`));
  assert.ok(t.includes(`about ${CPR.inches} inches (${CPR.cm} cm)`));
  assert.ok(CPR.bpm >= CPR.min && CPR.bpm <= CPR.max);
});
test('water: boil and bleach times match the guides', () => {
  const b = text('water-boil');
  assert.ok(b.includes(`Keep it boiling for ${BOIL.minutes} minute.`));
  assert.ok(b.includes(`"Above 5,000 feet (EPA) or above 6,500 feet (CDC)","${BOIL.highMinutes} minutes"`));
  assert.deepEqual([BOIL.highFeetEpa, BOIL.highFeetCdc], [5000, 6500]);
  const c = text('water-bleach');
  assert.ok(c.includes(`Let it stand for ${BLEACH.waitMinutes} minutes`));
  assert.ok(c.includes(`wait ${BLEACH.retryMinutes} more minutes`));
});
test('every source shown is an exact copy of one in its guide', () => {
  for (const list of Object.values(TOOL_SOURCES)) {
    for (const s of list) assert.ok(guide(s.guide).sources.some((g) => g.title === s.title && g.url === s.url), s.title);
  }
});
test('toolById', () => {
  assert.equal(TOOLS.length, 5);
  assert.equal(toolById('low').id, 'low');
  assert.equal(toolById('nope'), null);
});

// ---------- timers ----------
test('a timer runs on its end time', () => {
  const t = startLow(1, T0);
  assert.equal(t.endAt - T0, 15 * MINUTE);
  assert.deepEqual(timerStatus(t, T0 + 5 * MINUTE), { state: 'running', leftMs: 10 * MINUTE, agoMs: 0 });
  assert.deepEqual(timerStatus(t, T0 + 15 * MINUTE), { state: 'done', leftMs: 0, agoMs: 0 });
  assert.equal(timerStatus(t, T0 + 20 * MINUTE).agoMs, 5 * MINUTE);
  assert.equal(timerStatus(undefined, T0).state, 'idle');
});
test('startTimer refuses nonsense and caps at a day', () => {
  for (const bad of ['', 0, -3, 'x', NaN, Infinity]) assert.equal(startTimer(bad, T0), null);
  assert.equal(startTimer(99999, T0).durationMs, DAY);
  assert.equal(startTimer(0.5, T0).durationMs, 30000);
});
test('addTime extends a running timer, and restarts from now when it already ended', () => {
  const t = startTimer(5, T0);
  assert.equal(addTime(t, 1, T0 + MINUTE).endAt, T0 + 6 * MINUTE);
  assert.equal(addTime(t, 1, T0 + 10 * MINUTE).endAt, T0 + 11 * MINUTE);
});
test('parseTimers: round trip, damage, old timers, clock set back', () => {
  const low = startLow(2, T0);
  const general = startTimer(5, T0);
  assert.deepEqual(parseTimers(JSON.stringify({ low, general }), T0 + MINUTE), { low, general });
  for (const bad of [null, '', '{', 'null', '7', '[]', '{"low":3}', '{"low":{"endAt":"soon"}}']) assert.deepEqual(parseTimers(bad, T0), {});
  assert.deepEqual(parseTimers(JSON.stringify({ low }), T0 + 2 * DAY), {});
  assert.equal(parseTimers(JSON.stringify({ low: { ...low, round: -1, phase: '<b>' } }), T0).low.phase, 'wait');
  const back = parseTimers(JSON.stringify({ low }), T0 - 5 * HOUR).low;
  assert.equal(back.endAt, T0 - 5 * HOUR + 15 * MINUTE);
});
test('lowAgain keeps counting rounds in one low, and starts fresh for a new one', () => {
  const t = startLow(2, T0);
  assert.deepEqual([lowAgain(t, T0 + 16 * MINUTE).round, lowAgain(t, T0 + 16 * MINUTE).phase], [2, 'again']);
  assert.equal(lowAgain(t, T0 + 3 * HOUR).round, 0);
  assert.equal(lowAgain({ ...t, phase: 'ok' }, T0 + 16 * MINUTE).round, 0);
  const ok = JSON.stringify({ low: { ...t, phase: 'ok' } });
  assert.equal(parseTimers(ok, T0 + 20 * MINUTE).low.phase, 'ok');
  assert.deepEqual(parseTimers(ok, T0 + 3 * HOUR), {});
});
test('fmtClock and fmtAgo', () => {
  assert.equal(fmtClock(15 * MINUTE), '15:00');
  assert.equal(fmtClock(1), '0:01');
  assert.equal(fmtClock(0), '0:00');
  assert.equal(fmtClock(HOUR + MINUTE + 1000), '1:01:01');
  assert.equal(fmtAgo(500), 'just now');
  assert.equal(fmtAgo(30000), '30 seconds ago');
  assert.equal(fmtAgo(MINUTE), '1 minute ago');
  assert.equal(fmtAgo(23 * MINUTE), '23 minutes ago');
  assert.equal(fmtAgo(HOUR), '1 hour ago');
  assert.equal(fmtAgo(2 * HOUR + MINUTE), '2 hours 1 minute ago');
});

// ---------- CPR beat ----------
test('beat scheduling does not drift or double up over 10 minutes of uneven wake-ups', () => {
  const iv = beatSeconds(CPR.bpm);
  let next = 0;
  const all = [];
  for (let pos = 0, i = 0; pos < 600; pos += 0.02 + (i++ % 7) * 0.03) {
    const r = beatsToSchedule(next, pos, 0.3, iv);
    all.push(...r.beats);
    next = r.next;
  }
  assert.ok(all.filter((b) => b.at < 600).length === 1100, '110 a minute for 10 minutes');
  all.forEach((b, i) => { assert.equal(b.n, i); assert.ok(Math.abs(b.at - i * iv) < 1e-9); });
});
test('beats missed during a pause are skipped, not played in a burst', () => {
  const r = beatsToSchedule(3, 30, 0.3, 0.5);
  assert.deepEqual(r.beats.map((b) => b.at), [30]);
  assert.equal(r.next, 61);
});
test('beatVisual peaks on the beat and fades before the next', () => {
  const iv = beatSeconds(110);
  assert.equal(beatVisual(0, iv).level, 1);
  assert.equal(beatVisual(iv * 4, iv).n, 4);
  assert.equal(beatVisual(iv * 0.9, iv).level, 0);
  assert.equal(beatVisual(-1, iv).level, 0);
  assert.ok(1 / iv < 3, 'below the 3 per second flash limit');
});

// ---------- SOS ----------
test('SOS is three dots, three dashes, three dots', () => {
  assert.deepEqual(SOS.filter((s) => s.on).map((s) => s.ms / SOS_DOT_MS), [1, 1, 1, 3, 3, 3, 1, 1, 1]);
  assert.equal(SOS.reduce((a, s) => a + s.ms, 0), 34 * SOS_DOT_MS);
  assert.equal(SOS.at(-1).ms, 7 * SOS_DOT_MS);
});
test('SOS never flashes more than 3 times in any one second', () => {
  assert.ok(maxFlashesPerSecond(SOS) <= 3);
  // brute force from the on/off function the screen really uses
  const total = SOS.reduce((a, s) => a + s.ms, 0);
  const starts = [];
  for (let t = 0; t < total * 3; t += 5) if (sequenceOn(SOS, t) && (t === 0 || !sequenceOn(SOS, t - 5))) starts.push(t);
  assert.equal(starts.length, 27);
  for (const a of starts) assert.ok(starts.filter((b) => b >= a && b <= a + 1000).length <= 3);
  // and the check does catch a dot that is too short
  assert.ok(maxFlashesPerSecond(morseSequence(['...', '---', '...'], 100)) > 3);
});
