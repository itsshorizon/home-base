// Emergency tools: the pure half (no DOM, no storage, no clock: `now` is always passed in, in milliseconds).
// js/views/tools.js draws the screens. Every medical or safety number here is copied from a guide in data/guides,
// and tests/tools.test.js fails if a guide changes and this file does not.

export const MINUTE = 60000;
export const HOUR = 60 * MINUTE;
export const DAY = 24 * HOUR;

// ---------- numbers from the guides ----------
export const LOW = { grams: 15, waitMinutes: 15, target: 70, severe: 55 }; // t1d-hypo
export const CPR = { bpm: 110, min: 100, max: 120, inches: 2, cm: 5 }; // firstaid-cpr
export const BOIL = { minutes: 1, highMinutes: 3, highFeetEpa: 5000, highFeetCdc: 6500 }; // water-boil
export const BLEACH = { waitMinutes: 30, retryMinutes: 15 }; // water-bleach

// Sources shown on each tool: exact copies of entries in the guides (checked by the tests).
export const TOOL_SOURCES = {
  low: [
    { guide: 't1d-hypo', title: 'American Diabetes Association - Signs, Symptoms, and Treatment for Hypoglycemia', url: 'https://diabetes.org/living-with-diabetes/hypoglycemia-low-blood-glucose/symptoms-treatment' },
    { guide: 't1d-hypo', title: 'CDC - Treatment of Low Blood Sugar (Hypoglycemia)', url: 'https://www.cdc.gov/diabetes/treatment/treatment-low-blood-sugar-hypoglycemia.html' },
    { guide: 't1d-hypo', title: 'American Diabetes Association - Severe Hypoglycemia (Severe Low Blood Glucose)', url: 'https://diabetes.org/living-with-diabetes/hypoglycemia-low-blood-glucose/severe' },
    { guide: 't1d-hypo', title: 'NIDDK - Low Blood Glucose (Hypoglycemia)', url: 'https://www.niddk.nih.gov/health-information/diabetes/overview/preventing-problems/low-blood-glucose-hypoglycemia' },
  ],
  cpr: [
    { guide: 'firstaid-cpr', title: 'American Heart Association - Hands-Only CPR Fact Sheet', url: 'https://www2.heart.org/site/DocServer/Hands-Only_CPR_Fact_Sheet.pdf' },
    { guide: 'firstaid-cpr', title: 'MedlinePlus - CPR: adult and child after onset of puberty', url: 'https://medlineplus.gov/ency/article/000013.htm' },
  ],
  water: [
    { guide: 'water-boil', title: 'EPA: Emergency Disinfection of Drinking Water', url: 'https://www.epa.gov/ground-water-and-drinking-water/emergency-disinfection-drinking-water' },
    { guide: 'water-boil', title: 'CDC: How to Make Water Safe in an Emergency', url: 'https://www.cdc.gov/water-emergency/about/index.html' },
  ],
};

export const TOOLS = [
  { id: 'low', icon: '🩸', title: 'Low blood sugar', sub: 'Eat 15 grams, wait 15 minutes, check again' },
  { id: 'cpr', icon: '❤️', title: 'CPR beat', sub: 'Call 911 first, then push to the beat' },
  { id: 'water', icon: '💧', title: 'Make water safe', sub: 'Bleach drops and boil timer' },
  { id: 'light', icon: '🔦', title: 'Light and SOS', sub: 'White screen or slow SOS flash' },
  { id: 'timer', icon: '⏱️', title: 'Timer', sub: 'Any number of minutes' },
];
export const toolById = (id) => TOOLS.find((t) => t.id === id) || null;

// ---------- timers ----------
// A timer is { startedAt, endAt, durationMs } plus, for `low`, { round, phase }.
// Only the END TIME matters, so sleep, reload and navigation cannot make it wrong.
export const TIMER_IDS = ['low', 'boil', 'bleach', 'general'];
export const TIMER_TOOL = { low: 'low', boil: 'water', bleach: 'water', general: 'timer' };
export const LOW_PHASES = ['wait', 'again', 'ok']; // waiting / eat another 15 g / back above 70
export const MAX_TIMER_MS = DAY;
const STALE_MS = DAY; // a timer that ended more than a day ago is forgotten

export function startTimer(minutes, now, extra = {}) {
  const m = Number(minutes);
  if (!Number.isFinite(m) || m <= 0) return null;
  const durationMs = Math.min(MAX_TIMER_MS, Math.max(1000, Math.round(m * MINUTE)));
  return { ...extra, startedAt: now, endAt: now + durationMs, durationMs };
}
export const startLow = (round, now) => startTimer(LOW.waitMinutes, now, { round, phase: 'wait' });

// Another 15 grams is needed. A low treated over an hour ago, or one that was already fixed, counts as a new one.
export function lowAgain(t, now) {
  const fresh = t.phase === 'ok' || now - t.endAt > HOUR;
  return { ...t, phase: 'again', round: fresh ? 0 : t.round };
}

export function addTime(t, minutes, now) {
  const endAt = Math.min(now + MAX_TIMER_MS, Math.max(t.endAt, now) + minutes * MINUTE);
  return { ...t, endAt, durationMs: endAt - t.startedAt };
}

export function timerStatus(t, now) {
  if (!t) return { state: 'idle', leftMs: 0, agoMs: 0 };
  const left = t.endAt - now;
  return left > 0 ? { state: 'running', leftMs: left, agoMs: 0 } : { state: 'done', leftMs: 0, agoMs: now - t.endAt };
}

// Clean up what was read from storage: drop anything damaged or a day old.
export function parseTimers(json, now) {
  let raw;
  try { raw = JSON.parse(json || '{}'); } catch { raw = null; }
  const out = {};
  if (!raw || typeof raw !== 'object') return out;
  for (const id of TIMER_IDS) {
    const r = raw[id];
    if (!r || ![r.startedAt, r.endAt, r.durationMs].every(Number.isFinite)) continue;
    if (r.durationMs <= 0 || now - r.endAt > STALE_MS) continue;
    const t = { startedAt: r.startedAt, endAt: r.endAt, durationMs: r.durationMs };
    // The phone's clock was set back: count the full time again rather than waiting for hours.
    if (t.startedAt > now + 5000) { t.startedAt = now; t.endAt = now + t.durationMs; }
    if (id === 'low') {
      t.round = Number.isInteger(r.round) && r.round >= 0 ? r.round : 1;
      t.phase = LOW_PHASES.includes(r.phase) ? r.phase : 'wait';
      if (t.phase === 'ok' && now - t.endAt > HOUR) continue; // that low is over: show the start screen next time
    }
    out[id] = t;
  }
  return out;
}

// 90000 -> "1:30", 3661000 -> "1:01:01". Rounds up, so 0:00 only shows when the time is really over.
export function fmtClock(ms) {
  const s = Math.max(0, Math.ceil(ms / 1000));
  const p = (n) => String(n).padStart(2, '0');
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  return h ? `${h}:${p(m)}:${p(s % 60)}` : `${m}:${p(s % 60)}`;
}

export function fmtAgo(ms) {
  if (ms < 10000) return 'just now';
  if (ms < MINUTE) return `${Math.floor(ms / 1000)} seconds ago`;
  const min = Math.floor(ms / MINUTE);
  const say = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;
  if (min < 60) return `${say(min, 'minute')} ago`;
  const rest = min % 60;
  return `${say(Math.floor(min / 60), 'hour')}${rest ? ` ${say(rest, 'minute')}` : ''} ago`;
}

// ---------- CPR beat ----------
export const beatSeconds = (bpm) => 60 / bpm;

// Which beats to hand to the audio clock now. Times are seconds since the first beat. Beat n is always at n * interval
// (never "the last one plus an interval"), so small errors cannot add up. Beats already missed are skipped, not bunched up.
export function beatsToSchedule(next, pos, lookahead, interval) {
  const first = Math.max(next, Math.ceil(pos / interval - 1e-9));
  const beats = [];
  let n = first;
  for (; n * interval < pos + lookahead; n++) beats.push({ n, at: n * interval });
  return { beats, next: n };
}

// Brightness of the visual beat, 1 on the beat and fading to 0 before the next one.
export function beatVisual(pos, interval) {
  if (pos < 0) return { n: -1, level: 0 };
  const n = Math.floor(pos / interval + 1e-9);
  const phase = Math.max(0, pos / interval - n);
  return { n, level: Math.max(0, 1 - phase / 0.7) };
}

// ---------- SOS ----------
// Standard Morse spacing: dot 1, dash 3, gap inside a letter 1, between letters 3, between words 7.
// A 250 ms dot gives at most 2 flashes a second. WCAG 2.3.1 allows no more than 3 in any one second.
export const SOS_DOT_MS = 250;
export function morseSequence(letters, dotMs) {
  const seq = [];
  letters.forEach((letter, li) => {
    [...letter].forEach((mark, i) => {
      seq.push({ on: true, ms: dotMs * (mark === '-' ? 3 : 1) });
      if (i < letter.length - 1) seq.push({ on: false, ms: dotMs });
    });
    seq.push({ on: false, ms: dotMs * (li < letters.length - 1 ? 3 : 7) });
  });
  return seq;
}
export const SOS = morseSequence(['...', '---', '...'], SOS_DOT_MS);

export function sequenceOn(seq, elapsedMs) {
  const total = seq.reduce((a, s) => a + s.ms, 0);
  let t = ((elapsedMs % total) + total) % total;
  for (const s of seq) { if (t < s.ms) return s.on; t -= s.ms; }
  return false;
}

// Most flashes lit at any point during any one-second window (both ends counted), with the sequence repeating.
export function maxFlashesPerSecond(seq) {
  const flashes = [];
  let t = 0;
  while (t < 60000) for (const s of seq) { if (s.on) flashes.push([t, t + s.ms]); t += s.ms; }
  // the count can only be highest for a window that starts just as some flash ends
  return Math.max(0, ...flashes.map(([, end]) => flashes.filter(([a, b]) => b >= end && a <= end + 1000).length));
}
