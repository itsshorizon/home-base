// Emergency tools (#/tools menu, #/tools/<id>). The logic and the numbers live in js/tools.js.
// Running timers are only an end time in localStorage. Leaving a screen stops its sound, wake lock and drawing, never the timer.
import { esc } from '../format.js';
import { blockHtml, bleachResultHtml, disclaimerHtml, sourceLine, sourcesListHtml } from '../guides.js';
import {
  TOOLS, toolById, TOOL_SOURCES, TIMER_TOOL, LOW, CPR, BOIL, BLEACH, startTimer, startLow, lowAgain, addTime, timerStatus, parseTimers,
  fmtClock, fmtAgo, beatSeconds, beatsToSchedule, beatVisual, SOS, sequenceOn,
} from '../tools.js';

const LS_KEY = 'hb_toolTimers';
const TAP_GUARD_MS = 450; // shaking hands double-tap: ignore taps right after the buttons under the finger changed
const ALARM_MS = 120000; // stop beeping after 2 minutes

let V = null; // per-visit state; destroy() clears it
let timers = {}; // also kept in memory, in case localStorage is blocked
let saveFailed = false;

const toast = (message) => window.dispatchEvent(new CustomEvent('hb:toast', { detail: { message } }));
const vibrate = (p) => { try { if (navigator.vibrate) navigator.vibrate(p); } catch { /* not supported */ } };
const clockTime = (ms) => new Date(ms).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });

function loadTimers() {
  if (saveFailed) { timers = parseTimers(JSON.stringify(timers), Date.now()); return; }
  try { timers = parseTimers(localStorage.getItem(LS_KEY), Date.now()); } catch { saveFailed = true; }
}
function setTimer(id, t) {
  if (t) timers[id] = t; else delete timers[id];
  try { localStorage.setItem(LS_KEY, JSON.stringify(timers)); saveFailed = false; } catch { saveFailed = true; }
}

// Loaded as soon as the app starts, so a tool never waits for its stylesheet.
function loadCss(href) {
  if (typeof document === 'undefined' || document.querySelector(`link[data-tools-css="${href}"]`)) return;
  const l = document.createElement('link');
  l.rel = 'stylesheet'; l.href = href; l.dataset.toolsCss = href;
  document.head.appendChild(l);
}
loadCss('css/tools.css');

// ---------- sound (made only from a tap, as phones require) ----------
const soundOn = () => !!(V && V.ctx && V.ctx.state === 'running');

function unlockSound() {
  if (!V) return;
  try {
    // On iPhones that support it, this lets the beep play even with the ring switch on silent.
    if (navigator.audioSession) navigator.audioSession.type = 'playback';
  } catch { /* not supported */ }
  try {
    if (!V.ctx) {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return;
      V.ctx = new AC();
      V.ctx.onstatechange = paintSound;
    }
    if (V.ctx.state !== 'running') V.ctx.resume().catch(() => {});
  } catch { V.ctx = null; }
}

function tone(out, at, freq, secs, peak) {
  const { ctx } = V;
  const o = ctx.createOscillator();
  const g = ctx.createGain();
  o.type = 'square';
  o.frequency.value = freq;
  g.gain.setValueAtTime(0.0001, at);
  g.gain.exponentialRampToValueAtTime(peak, at + 0.004);
  g.gain.exponentialRampToValueAtTime(0.0001, at + secs);
  o.connect(g).connect(out);
  o.start(at);
  o.stop(at + secs + 0.02);
}

function beep(count) {
  if (!soundOn()) return;
  for (let i = 0; i < count; i++) tone(V.ctx.destination, V.ctx.currentTime + 0.05 + i * 0.25, 1000, 0.18, 0.7);
}

function startAlarm() {
  stopAlarm();
  const until = Date.now() + ALARM_MS;
  const ring = () => {
    if (Date.now() > until) { stopAlarm(); updateWake(); return; }
    beep(3);
    vibrate([200, 100, 200, 100, 200]);
  };
  V.alarm = setInterval(ring, 1600);
  ring();
}
function stopAlarm() {
  if (!V || !V.alarm) return;
  clearInterval(V.alarm);
  V.alarm = null;
  vibrate(0);
}

function soundHtml() {
  return `<div class="t-sound" data-sound></div>
    <p class="hint">Keep this screen open to get the alarm. A web app cannot sound an alarm when it is closed, on another screen, or the phone is locked. The countdown stays right either way.${
  saveFailed ? ' <b>This phone is not letting the app save the timer, so do not close or reload the app.</b>' : ''}</p>`;
}
function paintSound() {
  const el = V && V.root.querySelector('[data-sound]');
  if (!el) return;
  const want = soundOn() ? 'on' : 'off';
  if (el.dataset.now === want) return;
  el.dataset.now = want;
  el.innerHTML = want === 'on'
    ? '<p class="t-sound-on">🔊 Sound is on. Turn your volume up.</p>'
    : '<button type="button" class="btn t-wide" data-act="sound">🔇 Sound is off. Tap to turn it on</button>';
}

// ---------- wake lock (keeps the screen from sleeping, where supported) ----------
async function updateWake() {
  const view = V;
  if (!view || !navigator.wakeLock) return;
  const want = () => view === V && document.visibilityState === 'visible'
    && (!!view.cpr || !!view.light || (view.ids || []).some((id) => timerStatus(timers[id], Date.now()).state === 'running') || !!view.alarm);
  if (!want()) {
    if (view.wake) { view.wake.release().catch(() => {}); view.wake = null; }
    return;
  }
  if ((view.wake && !view.wake.released) || view.wakePending) return;
  view.wakePending = true;
  let lock = null;
  try { lock = await navigator.wakeLock.request('screen'); } catch { /* low battery or not allowed */ }
  view.wakePending = false;
  if (!lock) return;
  if (want()) view.wake = lock; else lock.release().catch(() => {}); // left the screen while asking
}

// ---------- shared HTML ----------
const call911 = (label = '📞 Call 911') => `<a class="btn t-big t-911" href="tel:911">${label}</a>`;
const src = (tool, n) => sourceLine({ sources: TOOL_SOURCES[tool] }, n);
const footer = (tool) => `${disclaimerHtml()}${sourcesListHtml({ sources: TOOL_SOURCES[tool] }, navigator.onLine !== false)}`;
const guideLink = (id, label) => `<a class="btn t-wide" href="#/guide/${id}">${label}</a>`;

function runningHtml(id, line, extra = '') {
  const t = timers[id];
  return `<div class="t-clock" role="timer" data-left="${id}">${fmtClock(timerStatus(t, Date.now()).leftMs)}</div>
    <p class="t-line">${line}</p>${extra}
    <button type="button" class="btn t-big" data-act="stop" data-id="${id}">Stop timer</button>`;
}
const doneHead = (id, title) => `<div class="t-done" role="alert"><b>${title}</b>
  <span data-ago="${id}">Time ended ${fmtAgo(timerStatus(timers[id], Date.now()).agoMs)}</span></div>`;

// ---------- low blood sugar ----------
const severeHtml = () => `<div class="callout warn t-severe" role="note">
  <b class="callout-label">Can't swallow, very confused, seizing or passed out?</b>
  <b>No food or drink by mouth.</b> Give glucagon, then call 911. No glucagon? Call 911 now. Unconscious? Roll them onto their side.
  <div class="t-two">${call911()}<a class="btn t-big" href="#/guide/t1d-glucagon">Glucagon steps</a></div></div>`;

const eatHtml = (again) => `<h2 class="t-step">${again ? `Eat ${LOW.grams} grams of fast sugar again` : `Eat ${LOW.grams} grams of fast sugar`}</h2>
  <ul class="t-foods"><li><b>Juice or regular soda</b> 4 ounces (half a cup)</li><li><b>Sugar or honey</b> 1 tablespoon</li>
    <li><b>Glucose tablets</b> the number on the pack that equals ${LOW.grams} g</li></ul>
  <button type="button" class="btn primary t-big t-huge" data-act="low-start">I ate it. Start ${LOW.waitMinutes} minutes</button>`;

const notWorkingHtml = () => '<p class="t-alert">15-15 rule not working? Use glucagon, then call 911.</p>';

const lowInfoHtml = () => `<section class="card"><h2>Good to know</h2><ul class="g-list t-info">
    <li>A low is below ${LOW.target} mg/dL. Below ${LOW.severe} is severely low.</li>
    <li>Can't check, but you have symptoms? Treat it as a low.</li>
    <li>If your CGM does not match how you feel, trust your meter and your symptoms.</li>
    <li>If your care team gave you a different amount, use theirs. NIDDK gives 15 to 20 grams.</li>
    <li>Not diet soda (no sugar). Not chocolate or peanut butter (too slow).</li></ul>${src('low', 1)}${src('low', 2)}${src('low', 3)}
    ${guideLink('t1d-hypo', 'Full low blood sugar guide')}</section>${footer('low')}`;

function lowHtml() {
  const t = timers.low;
  const st = timerStatus(t, Date.now()).state;
  let top;
  if (!t) top = `${severeHtml()}${eatHtml(false)}`;
  else if (t.phase === 'ok') {
    top = `<h2 class="t-step">Back above ${LOW.target}</h2><p class="t-line">If your next meal is not soon, eat a snack with protein and carbs, such as cheese and crackers, so you do not drop again.</p>
      <button type="button" class="btn primary t-big t-huge" data-act="clear" data-id="low">Done</button>
      <button type="button" class="btn t-big" data-act="low-again">Low again</button>${severeHtml()}`;
  } else if (t.phase === 'again') {
    top = `${t.round >= 2 ? notWorkingHtml() : ''}${eatHtml(true)}${severeHtml()}
      <button type="button" class="btn t-wide" data-act="low-ok">I am above ${LOW.target} now</button>`;
  } else if (st === 'running') {
    top = `<p class="t-round">Round ${t.round}. Wait ${LOW.waitMinutes} minutes.</p>
      ${runningHtml('low', `Check your blood sugar at <b>${esc(clockTime(t.endAt))}</b>`)}${soundHtml()}${severeHtml()}`;
  } else {
    top = `${doneHead('low', 'Check your blood sugar now')}
      <button type="button" class="btn primary t-big t-huge" data-act="low-again">Not above ${LOW.target} yet</button>
      <p class="hint t-center">Also tap this if your CGM is not trending up, or you can't check and still feel low.</p>
      <button type="button" class="btn t-big t-huge t-good" data-act="low-ok">Above ${LOW.target}</button>
      ${t.round >= 2 ? notWorkingHtml() : ''}${severeHtml()}`;
  }
  return `${top}${lowInfoHtml()}`;
}

// ---------- CPR ----------
function cprHtml() {
  const on = !!V.cpr;
  return `<div class="t-first"><b>Call 911 first.</b> Use speaker so they can coach you. Send someone for an AED.${call911()}</div>
    ${on ? `<div class="t-beat" data-beat aria-hidden="true"><span>PUSH</span></div>
      <button type="button" class="btn t-big" data-act="cpr-stop">Stop the beat</button><div class="t-sound" data-sound></div>`
    : `<button type="button" class="btn primary t-big t-huge" data-act="cpr-start">Start the beat</button>`}
    <ul class="g-list t-info t-cpr"><li><b>Center of the chest.</b> Push hard, about ${CPR.inches} inches (${CPR.cm} cm).</li>
      <li>Let the chest come all the way back up.</li>
      <li>Keep going until help takes over, an AED is ready, or they move, cough or breathe normally.</li></ul>
    ${src('cpr', 1)}${src('cpr', 2)}
    <div class="callout warn" role="note"><b class="callout-label">Breathing normally? Do not push.</b>
      With diabetes it could be a severe low. Give glucagon if you have it and call 911.
      ${guideLink('t1d-glucagon', 'Glucagon steps')}</div>
    <div class="callout warn" role="note"><b class="callout-label">Teens and adults only</b>
      This is for a teen or adult who suddenly collapses. Babies, children, drowning, overdose or a breathing problem need CPR with breaths. The 911 dispatcher can coach you.</div>
    <p class="hint">The beat is ${CPR.bpm} a minute. The guideline is ${CPR.min} to ${CPR.max}. During a phone call the sound may stop, so follow the flash.</p>
    <div class="btn-row">${guideLink('firstaid-cpr', 'Full CPR and AED guide')}</div>${footer('cpr')}`;
}

function startCpr() {
  unlockSound();
  const iv = beatSeconds(CPR.bpm);
  const c = { t0: performance.now(), next: 0, seen: -1, ctxAt: null, posAt: 0 };
  V.cpr = c;
  paint();
  const pos = () => (performance.now() - c.t0) / 1000;
  // Sound: every beat is given its exact time on the audio clock, a little ahead. The interval only tops up the queue.
  const feed = () => {
    if (!soundOn()) { c.ctxAt = null; return; }
    const { ctx } = V;
    const p = pos();
    // Tie the two clocks together once, and again only if they come apart (the sound was interrupted by a call).
    if (c.ctxAt === null || Math.abs((ctx.currentTime - c.ctxAt) - (p - c.posAt)) > 0.15) {
      if (c.out) c.out.disconnect();
      c.out = ctx.createGain();
      c.out.connect(ctx.destination);
      c.ctxAt = ctx.currentTime; c.posAt = p; c.next = 0;
    }
    const heard = c.posAt + (ctx.currentTime - c.ctxAt);
    const r = beatsToSchedule(c.next, heard, document.hidden ? 1.6 : 0.3, iv);
    c.next = r.next;
    for (const b of r.beats) tone(c.out, Math.max(ctx.currentTime, c.ctxAt + b.at - c.posAt), 880, 0.07, 0.8);
  };
  c.feed = setInterval(feed, 50);
  feed();
  // Picture and vibration: follow the same beat, but never depend on the sound working.
  const draw = () => {
    const b = beatVisual(pos(), iv);
    const el = V.root.querySelector('[data-beat]');
    if (el) el.style.setProperty('--beat', b.level.toFixed(3));
    if (b.n !== c.seen) { c.seen = b.n; vibrate(60); }
    c.raf = requestAnimationFrame(draw);
  };
  draw();
  updateWake();
}
function stopCpr() {
  if (!V || !V.cpr) return;
  clearInterval(V.cpr.feed);
  cancelAnimationFrame(V.cpr.raf);
  if (V.cpr.out) V.cpr.out.disconnect();
  V.cpr = null;
  vibrate(0);
}

// ---------- water ----------
function waterTimerHtml(id, doneTitle, doneText, idleHtml) {
  const t = timers[id];
  if (!t) return idleHtml;
  if (timerStatus(t, Date.now()).state === 'running') return runningHtml(id, `Done at <b>${esc(clockTime(t.endAt))}</b>`);
  return `${doneHead(id, doneTitle)}<p class="t-line">${doneText}</p>
    <button type="button" class="btn primary t-big" data-act="clear" data-id="${id}">Done</button>`;
}
function waterHtml() {
  const mins = (n) => `${n} minute${n === 1 ? '' : 's'}`;
  return `<div class="callout warn" role="note"><b class="callout-label">Germs only</b>
      Boiling and bleach do not remove fuel or chemicals. Do not drink water that may have them.</div>
    <section class="card"><h2>Boil</h2><div data-part="boil">${waterTimerHtml('boil', 'Boiling is done', "Let it cool on its own. Don't add ice. Store it covered.",
    `<p class="t-line">Wait for a <b>full rolling boil</b>, then start.</p>
      <button type="button" class="btn primary t-big" data-act="start" data-id="boil" data-min="${BOIL.minutes}">Start ${mins(BOIL.minutes)}<small>Henrico and other low places</small></button>
      <button type="button" class="btn t-big" data-act="start" data-id="boil" data-min="${BOIL.highMinutes}">Start ${mins(BOIL.highMinutes)}<small>In the mountains: above ${BOIL.highFeetEpa.toLocaleString('en-US')} feet (EPA) or ${BOIL.highFeetCdc.toLocaleString('en-US')} feet (CDC)</small></button>`)}</div>
      ${src('water', 1)}${src('water', 2)}</section>
    <div data-part="sound">${['boil', 'bleach'].some((id) => timers[id]) ? soundHtml() : ''}</div>
    ${blockHtml({ type: 'calc', calc: 'bleach' }, 0, { guide: {} })}
    <section class="card"><h2>After you add bleach</h2><div data-part="bleach">${waterTimerHtml('bleach', 'Now smell the water',
    `It should smell slightly of chlorine. If not, add the same dose again and wait ${BLEACH.retryMinutes} more minutes. Still no smell? Don't drink it.
      <button type="button" class="btn t-big" data-act="start" data-id="bleach" data-min="${BLEACH.retryMinutes}">Start ${BLEACH.retryMinutes} more minutes</button>`,
    `<button type="button" class="btn primary t-big" data-act="start" data-id="bleach" data-min="${BLEACH.waitMinutes}">Start ${BLEACH.waitMinutes} minute wait</button>`)}</div>
      ${src('water', 1)}</section>
    <div class="btn-row">${guideLink('water-boil', 'Boiling guide')}${guideLink('water-bleach', 'Bleach guide')}</div>${footer('water')}`;
}

// ---------- light ----------
const lightHtml = () => `<button type="button" class="btn t-big t-huge t-white" data-act="light">White light</button>
  <button type="button" class="btn t-big t-huge" data-act="sos">SOS flash</button>
  <p class="t-line">Turn your screen brightness all the way up. This lights the screen, not the camera flash, and it uses battery.</p>
  <p class="hint">The SOS flash is kept slow, about 2 flashes a second. Skip it if flashing lights can give anyone near you a seizure.</p>`;

function openLight(sos) {
  closeLight();
  const ov = document.createElement('div');
  ov.className = 'tool-light';
  ov.setAttribute('role', 'dialog');
  ov.setAttribute('aria-label', sos ? 'SOS flash' : 'White light');
  ov.innerHTML = '<div class="tool-light-panel"></div><button type="button" class="tool-light-close">✕ Close</button>';
  const onKey = (e) => { if (e.key === 'Escape') closeLight(); };
  const L = { ov, onKey, raf: 0 };
  V.light = L;
  ov.querySelector('button').addEventListener('click', closeLight);
  document.addEventListener('keydown', onKey);
  document.body.appendChild(ov);
  document.body.classList.add('no-scroll');
  ov.querySelector('button').focus();
  if (sos) {
    const t0 = performance.now();
    const panel = ov.firstElementChild;
    const draw = () => {
      panel.classList.toggle('off', !sequenceOn(SOS, performance.now() - t0));
      L.raf = requestAnimationFrame(draw);
    };
    draw();
  }
  try { // fills the whole screen on Android; iPhones do not allow it
    const p = ov.requestFullscreen && ov.requestFullscreen({ navigationUI: 'hide' });
    if (p && p.catch) p.catch(() => {});
  } catch { /* not supported */ }
  updateWake();
}
function closeLight() {
  if (!V || !V.light) return;
  const { ov, onKey, raf } = V.light;
  V.light = null;
  cancelAnimationFrame(raf);
  document.removeEventListener('keydown', onKey);
  if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
  ov.remove();
  document.body.classList.remove('no-scroll');
  updateWake();
}

// ---------- general timer ----------
function timerHtml() {
  const t = timers.general;
  if (!t) {
    return `<div class="t-grid">${[1, 5, 10, 15, 30, 60].map((m) =>
      `<button type="button" class="btn t-big" data-act="start" data-id="general" data-min="${m}">${m === 60 ? '1 hour' : `${m} min`}</button>`).join('')}</div>
      <label class="field"><span>Or type the minutes</span><input type="number" inputmode="decimal" min="0" max="1440" step="any" id="t-min" class="t-input"></label>
      <button type="button" class="btn primary t-big" data-act="start-custom">Start</button>`;
  }
  const add = `<div class="t-two"><button type="button" class="btn t-big" data-act="add" data-min="1">+1 min</button>
    <button type="button" class="btn t-big" data-act="add" data-min="5">+5 min</button></div>`;
  if (timerStatus(t, Date.now()).state === 'running') return `${runningHtml('general', `Done at <b>${esc(clockTime(t.endAt))}</b>`, add)}${soundHtml()}`;
  return `${doneHead('general', "Time's up")}<button type="button" class="btn primary t-big t-huge" data-act="clear" data-id="general">Done</button>${add}`;
}

// ---------- menu ----------
function badgeText(toolId) {
  const now = Date.now();
  return Object.entries(timers).filter(([id, t]) => TIMER_TOOL[id] === toolId && t.phase !== 'ok').map(([id, t]) => {
    const st = timerStatus(t, now);
    if (st.state === 'running') return `Running: ${fmtClock(st.leftMs)} left`;
    if (t.phase === 'again') return `Eat ${LOW.grams} grams again`;
    return `${id === 'low' ? 'Check blood sugar now. Ended' : 'Ended'} ${fmtAgo(st.agoMs)}`;
  }).join('. ');
}
const menuHtml = () => `<h1>Emergency tools</h1>${TOOLS.map((t) => `<a class="card row-link t-row" href="#/tools/${t.id}">
    <span class="emoji big" aria-hidden="true">${t.icon}</span>
    <span class="grow"><span class="row-title">${esc(t.title)}</span><span class="muted">${esc(t.sub)}</span>
    <span class="t-badge" data-badge="${t.id}" hidden></span></span><span class="chev" aria-hidden="true">›</span></a>`).join('')}
  <p class="hint">All of these work with no internet. Timers keep counting if you leave, but the alarm only sounds while that timer's screen is open.</p>`;

// ---------- drawing ----------
const BODY = { low: lowHtml, cpr: cprHtml, water: waterHtml, light: lightHtml, timer: timerHtml };
const stateKey = () => (V.ids || []).map((id) => timerStatus(timers[id], Date.now()).state).join();

function paint() {
  V.paintedAt = performance.now();
  V.key = stateKey();
  V.armed = null;
  V.body.innerHTML = V.tool ? BODY[V.tool.id]() : menuHtml();
  tickText();
}

// The water screen holds a form, so change only the timer parts and leave what was typed alone.
function repaint() {
  if (V.tool.id !== 'water' || !V.body.firstChild) { paint(); return; }
  const fresh = document.createElement('div');
  fresh.innerHTML = waterHtml();
  V.paintedAt = performance.now();
  V.key = stateKey();
  V.armed = null;
  fresh.querySelectorAll('[data-part]').forEach((p) => V.body.querySelector(`[data-part="${p.dataset.part}"]`).replaceWith(p));
  tickText();
}

function tickText() {
  const now = Date.now();
  const put = (el, s) => { if (el.textContent !== s) el.textContent = s; };
  V.root.querySelectorAll('[data-left]').forEach((el) => put(el, fmtClock(timerStatus(timers[el.dataset.left], now).leftMs)));
  V.root.querySelectorAll('[data-ago]').forEach((el) => put(el, `Time ended ${fmtAgo(timerStatus(timers[el.dataset.ago], now).agoMs)}`));
  V.root.querySelectorAll('[data-badge]').forEach((el) => { const s = badgeText(el.dataset.badge); el.hidden = !s; put(el, s); });
  paintSound();
}

function tick() {
  if (!V) return;
  if (V.armed && performance.now() - V.armed.at > 4000) disarm();
  if (V.tool && V.key !== stateKey()) { // a timer on this screen just ended
    repaint();
    startAlarm();
    updateWake();
    if (V.tool.id !== 'water') window.scrollTo(0, 0);
    else V.root.querySelector('.t-done')?.scrollIntoView({ block: 'center' });
  } else tickText();
}

function onVisible() {
  if (!V) return;
  if (document.visibilityState === 'visible') {
    if (V.ctx && V.ctx.state !== 'running') V.ctx.resume().catch(() => {});
    tick();
  }
  updateWake();
}

// ---------- taps ----------
function disarm() {
  if (V.armed) V.armed.btn.textContent = V.armed.label;
  V.armed = null;
}

function begin(id, t) {
  if (!t) return;
  unlockSound();
  setTimer(id, t);
  repaint();
  // one short beep, so the person hears whether the alarm will be loud enough
  const view = V;
  if (V.ctx) V.ctx.resume().then(() => { if (V === view) beep(1); }).catch(() => {});
}

function onClick(e) {
  const btn = e.target.closest('[data-act]');
  if (!btn || !V) return;
  const now = Date.now();
  const { act, id, min } = btn.dataset;
  if (performance.now() - V.paintedAt < TAP_GUARD_MS) return;
  if (act === 'stop' && !(V.armed && V.armed.btn === btn)) { // needs a second, separate tap
    disarm();
    V.armed = { btn, label: btn.textContent, at: performance.now() };
    btn.textContent = 'Tap again to stop';
    return;
  }
  if (act === 'stop' && performance.now() - V.armed.at < TAP_GUARD_MS) return;
  stopAlarm();
  switch (act) {
    case 'sound': unlockSound(); if (V.ctx) { const view = V; V.ctx.resume().then(() => { if (V === view) { paintSound(); if (!V.cpr) beep(1); } }).catch(() => {}); } break;
    case 'low-start': begin('low', startLow(timers.low && timers.low.phase === 'again' ? timers.low.round + 1 : 1, now)); break;
    case 'low-again': setTimer('low', lowAgain(timers.low, now)); repaint(); break;
    case 'low-ok': setTimer('low', { ...timers.low, phase: 'ok' }); repaint(); break;
    case 'start': begin(id, startTimer(min, now)); break;
    case 'start-custom': {
      const t = startTimer(V.root.querySelector('#t-min').value, now);
      if (t) begin('general', t); else toast('Type how many minutes.');
      break;
    }
    case 'add': begin('general', addTime(timers.general, Number(min), now)); break;
    case 'stop': case 'clear': setTimer(id, null); repaint(); break;
    case 'cpr-start': startCpr(); break;
    case 'cpr-stop': stopCpr(); paint(); break;
    case 'light': openLight(false); break;
    case 'sos': openLight(true); break;
    default: return;
  }
  if (['low-start', 'low-again', 'low-ok', 'clear', 'cpr-start', 'cpr-stop'].includes(act) && V.tool.id !== 'water') window.scrollTo(0, 0);
  updateWake();
}

function onInput(e) {
  if (!V || !e.target.closest('[data-calc]')) return;
  const q = (s) => V.root.querySelector(s);
  q('#calc-out').innerHTML = bleachResultHtml(q('#calc-gal').value, q('#calc-pct').value, q('#calc-cloudy').value === '1');
}

// ---------- view ----------
export function render(container, params) {
  destroy();
  const tool = params.id ? toolById(params.id) : null;
  const view = { root: container, tool, ids: tool ? Object.keys(TIMER_TOOL).filter((id) => TIMER_TOOL[id] === tool.id) : [] };
  V = view;
  if (params.id && !tool) {
    V = null;
    container.innerHTML = '<a class="back" href="#/tools">← Emergency tools</a><div class="card empty"><p><b>Tool not found</b></p></div>';
    return;
  }
  loadTimers();
  container.innerHTML = `<div class="tools">${tool ? `<a class="back" href="#/tools">← Emergency tools</a><h1>${esc(tool.title)}</h1>${tool.id === 'low' ? '' : '<a class="t-bar" href="#/tools/low" data-badge="low" hidden></a>'}` : ''}<div data-body></div></div>`;
  V.body = container.querySelector('[data-body]');
  paint();
  container.addEventListener('click', onClick);
  container.addEventListener('input', onInput);
  container.addEventListener('change', onInput); // selects fire "change"
  document.addEventListener('visibilitychange', onVisible);
  V.tick = setInterval(tick, 250);
  updateWake();
}

export function destroy() {
  if (!V) return;
  stopAlarm();
  stopCpr();
  closeLight();
  clearInterval(V.tick);
  document.removeEventListener('visibilitychange', onVisible);
  V.root.removeEventListener('click', onClick);
  V.root.removeEventListener('input', onInput);
  V.root.removeEventListener('change', onInput);
  if (V.wake) V.wake.release().catch(() => {});
  if (V.ctx) { V.ctx.onstatechange = null; V.ctx.close().catch(() => {}); }
  try { if (navigator.audioSession) navigator.audioSession.type = 'auto'; } catch { /* not supported */ }
  V = null;
}
