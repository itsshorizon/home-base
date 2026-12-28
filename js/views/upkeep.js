// Upkeep (#/upkeep): what to test, rotate and recharge, and when. Logic lives in js/upkeep.js.
import { getAll, getSettings, saveSettings, newId } from '../db.js';
import { esc, fmtDate, toISODate } from '../format.js';
import { openSheet } from '../sheet.js';
import { disclaimerHtml } from '../guides.js';
import {
  UNITS, MAX_N, buildTasks, groupTasks, dueText, everyText, isEvery, isISODate, normalizeState, markDone, undoDone, setLast,
  setEvery, setHidden, addCustom, renameCustom, removeCustom, buildIcs,
} from '../upkeep.js';

const toast = (message) => window.dispatchEvent(new CustomEvent('hb:toast', { detail: { message } }));

let V = null; // this visit: { container, tasks, items, people, state, sheet, onClick }

function loadCss(href) {
  if (document.querySelector(`link[data-upkeep-css="${href}"]`)) return Promise.resolve();
  return new Promise((resolve) => {
    const l = document.createElement('link');
    l.rel = 'stylesheet'; l.href = href; l.dataset.upkeepCss = href;
    l.onload = () => resolve(); l.onerror = () => resolve();
    document.head.appendChild(l);
    setTimeout(resolve, 1500); // never block the screen on a slow stylesheet
  });
}

export function destroy() {
  if (!V) return;
  V.container.removeEventListener('click', V.onClick);
  if (V.sheet) V.sheet.close();
  V = null;
}

export async function render(container) {
  destroy();
  const me = { container, sheet: null, onClick: null };
  me.onClick = (e) => onClick(e);
  V = me;
  let data = { tasks: [] };
  const [settings, items, people] = await Promise.all([
    getSettings(), getAll('items'), getAll('people'), loadCss('css/upkeep.css'),
    fetch('data/upkeep.json').then((r) => { if (!r.ok) throw new Error(`upkeep.json: ${r.status}`); return r.json(); })
      .then((d) => { data = d; }).catch((err) => { console.warn(err); me.failed = true; }),
  ]);
  if (V !== me) return; // left the screen while loading
  Object.assign(me, { tasks: data.tasks, items, people, state: normalizeState(settings.upkeep) });
  container.addEventListener('click', me.onClick);
  paint();
}

const built = (now = new Date()) => buildTasks(V.tasks, V.state, V, now);
const find = (id) => built().find((t) => t.id === id);

// Saves run one after another, each starting from what is on disk, so quick taps cannot overwrite each other.
let queue = Promise.resolve();
function change(fn, message) {
  const me = V;
  queue = queue.then(async () => {
    const state = fn((await getSettings()).upkeep);
    await saveSettings({ upkeep: state });
    if (V !== me) return;
    me.state = state;
    paint();
    if (message) toast(typeof message === 'function' ? message() : message);
  }).catch((err) => toast(`Could not save: ${err.message}`));
  return queue;
}

// ---------- list ----------
function sourceHtml(t) {
  if (t.custom) return '<p class="uk-src">You added this chore.</p>';
  const mine = t.changed ? `<p class="uk-src">You changed this to ${esc(everyText(t.every))}. It was ${esc(everyText(t.defaultEvery))}.</p>` : '';
  if (!t.source) return `${mine}<p class="uk-src"><b>Our suggestion.</b> No official rule for how often.</p>`;
  return `${mine}<p class="uk-src"><b>${esc(t.sourceName)}:</b> ${esc(t.says)}<br>
    <a href="${esc(t.source)}" target="_blank" rel="noopener noreferrer">Source · checked ${esc(fmtDate(t.checkedAt))}</a></p>`;
}

function cardHtml(t, group) {
  const w = t.warning;
  const label = t.canUndo ? `Done today. Next ${fmtDate(t.due)}` : dueText(t);
  const tag = t.custom ? 'your chore' : t.changed ? 'your interval' : t.source ? t.sourceName : 'our suggestion';
  return `<article class="card uk-card uk-${group}" data-id="${esc(t.id)}">
    <div class="uk-top"><span class="emoji" aria-hidden="true">${esc(t.icon)}</span>
      <span class="uk-text"><span class="uk-title">${esc(t.title)}</span><span class="uk-due">${esc(label)}</span>
        <span class="uk-every">${esc(everyText(t.every).replace(/^e/, 'E'))} · ${esc(tag)}</span></span>
      ${t.canUndo ? `<button class="btn small" data-act="undo" aria-label="Undo: ${esc(t.title)}">Undo</button>`
    : `<button class="btn small${group === 'overdue' || group === 'soon' ? ' primary' : ''}" data-act="done" aria-label="Done today: ${esc(t.title)}">Done today</button>`}</div>
    <details class="uk-more"><summary>${t.custom ? 'Details' : 'How, and why this often'}</summary>
      ${w ? `<div class="uk-warn">${esc(w.text)}<a href="${esc(w.source)}" target="_blank" rel="noopener noreferrer">Source: ${esc(w.sourceName)} · checked ${esc(fmtDate(w.checkedAt))}</a></div>` : ''}
      ${t.how.length ? `<ul>${t.how.map((h) => `<li>${esc(h)}</li>`).join('')}</ul>` : ''}
      ${t.medical ? disclaimerHtml() : ''}
      ${t.link ? `<a class="uk-link" href="${esc(t.link.href)}">${esc(t.link.label)} ›</a>` : ''}
      ${sourceHtml(t)}
      <p class="uk-src">${t.last ? `Last done ${esc(fmtDate(t.last))}. Next ${esc(fmtDate(t.due))}.` : 'No date yet.'}</p>
      <button class="btn small" data-act="edit">Change or hide</button>
    </details></article>`;
}

const section = (title, list, group, note = '') => (list.length
  ? `<h2 class="uk-h">${title}<span class="n">${list.length}</span></h2>${note ? `<p class="uk-note">${note}</p>` : ''}${list.map((t) => cardHtml(t, group)).join('')}` : '');

function paint() {
  const root = V.container;
  const open = new Set([...root.querySelectorAll('.uk-card details[open]')].map((d) => d.closest('[data-id]').dataset.id));
  const hiddenOpen = !!root.querySelector('.uk-hidden-box[open]');
  const y = window.scrollY;
  const g = groupTasks(built());
  root.innerHTML = `
    <a class="back" href="#/more">← More</a>
    <h1>Upkeep</h1>
    <p class="muted uk-intro">Small chores that keep your supplies working. Tap Done today and the next date is set for you.</p>
    ${V.failed ? '<p class="error" role="alert">The chore list could not load. Close the app and open it again. Your saved dates are safe.</p>' : ''}
    <div class="btn-row"><button class="btn primary" data-act="calendar">Add to calendar</button><button class="btn" data-act="add">+ Add a chore</button></div>
    ${section('Overdue', g.overdue, 'overdue')}
    ${section('Due soon', g.soon, 'soon')}
    ${section('Done today', g.doneToday, 'done')}
    ${section('Not started', g.fresh, 'new', 'These are not late. The app does not know when you last did them. Do one now, or open its details and tap Change to enter the date you last did it.')}
    ${section('Later', g.later, 'later')}
    ${g.hidden.length ? `<details class="uk-hidden-box"${hiddenOpen ? ' open' : ''}><summary>Not shown (${g.hidden.length})</summary>${g.hidden.map((t) => `
      <div class="uk-hidden"><span>${esc(t.title)}<small>${esc(t.hiddenByUser ? 'You hid this' : t.needsText || '')}</small></span>
        <button class="btn small" data-act="show" data-id="${esc(t.id)}" aria-label="Show: ${esc(t.title)}">Show</button></div>`).join('')}</details>` : ''}`;
  root.querySelectorAll('.uk-card').forEach((c) => { if (open.has(c.dataset.id)) c.querySelector('details').open = true; });
  window.scrollTo(0, y);
}

function onClick(e) {
  const btn = e.target.closest('[data-act]');
  if (!btn) return;
  const id = btn.closest('[data-id]')?.dataset.id;
  const act = btn.dataset.act;
  if (act === 'done') change((s) => markDone(s, id, new Date()), () => `Done. Next: ${fmtDate(find(id).due)}`);
  else if (act === 'undo') change((s) => undoDone(s, id), 'Undone');
  else if (act === 'show') change((s) => setHidden(s, id, false), 'Shown again');
  else if (act === 'edit') editSheet(find(id));
  else if (act === 'add') editSheet(null);
  else if (act === 'calendar') calendarSheet();
}

function sheet(html, onAction) {
  const me = V;
  me.sheet = openSheet(`<div class="uk-sheet">${html}</div>`, { onAction, onClose: () => { me.sheet = null; } });
  return me.sheet;
}

// ---------- add / change ----------
function editSheet(t) {
  const isCustom = !t || t.custom;
  const every = t ? t.every : { n: 6, unit: 'month' };
  const today = toISODate(new Date());
  const s = sheet(`
    <h2>${t ? esc(t.title) : 'Add a chore'}</h2>
    ${isCustom ? `<label class="field"><span>What to do</span><input type="text" id="uk-title" maxlength="80" value="${esc(t ? t.title : '')}" placeholder="Check the sump pump"></label>` : ''}
    <div class="field-pair">
      <label class="field"><span>Every</span><input type="number" id="uk-n" inputmode="numeric" min="1" max="${MAX_N}" step="1" value="${esc(every.n)}"></label>
      <label class="field"><span>Unit</span><select id="uk-unit">${UNITS.map((u) => `<option value="${u}"${u === every.unit ? ' selected' : ''}>${u}s</option>`).join('')}</select></label>
    </div>
    ${t && t.changed ? `<button class="btn small" data-sheet="reset">Use ${esc(everyText(t.defaultEvery))} again</button>` : ''}
    <label class="field"><span>Last done (leave empty if not sure)</span><input type="date" id="uk-last" max="${today}" value="${esc(t && t.last ? t.last : '')}"></label>
    <p class="error" id="uk-err" role="alert" hidden></p>
    <div class="btn-row"><button class="btn primary" data-sheet="save">Save</button><button class="btn" data-sheet="close">Cancel</button></div>
    ${t ? `<div class="btn-row">${isCustom ? '<button class="btn danger" data-sheet="delete">Delete chore</button>' : '<button class="btn" data-sheet="hide">Hide this chore</button>'}</div>` : ''}`,
  (name, close) => {
    const $ = (q) => s.el.querySelector(q);
    const fail = (m) => { $('#uk-err').textContent = m; $('#uk-err').hidden = false; };
    if (name === 'reset') { $('#uk-n').value = t.defaultEvery.n; $('#uk-unit').value = t.defaultEvery.unit; return; }
    if (name === 'hide') { close(); change((st) => setHidden(st, t.id, true), 'Hidden. Find it at the bottom under Not shown.'); return; }
    if (name === 'delete') {
      if (!confirm(`Delete "${t.title}"?`)) return;
      close(); change((st) => removeCustom(st, t.id), 'Chore deleted'); return;
    }
    if (name !== 'save') return;
    const title = isCustom ? $('#uk-title').value.trim() : '';
    const next = { n: Number($('#uk-n').value), unit: $('#uk-unit').value };
    const last = $('#uk-last').value;
    if (isCustom && !title) { fail('Type what to do.'); return; }
    if (!isEvery(next)) { fail(`Use a whole number from 1 to ${MAX_N}.`); return; }
    if ($('#uk-last').validity.badInput || (last && (!isISODate(last) || last > toISODate(new Date())))) { fail('Last done must be today or earlier.'); return; }
    const id = t ? t.id : `my-${newId()}`;
    close();
    change((st) => {
      let out = t ? st : addCustom(st, { id, title, every: next });
      if (t && isCustom) out = renameCustom(out, id, title);
      if (t) out = setEvery(out, id, !isCustom && next.n === t.defaultEvery.n && next.unit === t.defaultEvery.unit ? null : next);
      return last !== ((t && t.last) || '') ? setLast(out, id, last) : normalizeState(out);
    }, 'Saved');
  });
}

// ---------- calendar ----------
function calendarSheet() {
  sheet(`
    <h2>Add to calendar</h2>
    <p class="small">This makes a calendar file on your phone. Open it and choose your calendar app.</p>
    <label class="uk-check"><input type="checkbox" id="uk-items" checked><span>Include supply expiry dates<small>With a reminder 2 weeks before when there is time.</small></span></label>
    <label class="uk-check"><input type="checkbox" id="uk-alarms" checked><span>Remind me at 9 am</span></label>
    <label class="uk-check"><input type="checkbox" id="uk-names"><span>Show private names<small>Adds item names (including medicine and insulin), the diabetes chore and chores you wrote. Anyone who can see your calendar can read them. Leave this off if you share it.</small></span></label>
    <p class="muted small">Late and not started chores begin tomorrow, one a day. The calendar is a copy: marking a chore done here does not change it. Make a new file any time. Many calendars then update the old entries. If yours shows doubles, delete the old ones first. A separate "Home Base" calendar makes that easy.</p>
    <div class="btn-row"><button class="btn primary" data-sheet="make">Make calendar file</button><button class="btn" data-sheet="close">Cancel</button></div>`,
  async (name, close, btn) => {
    if (name !== 'make') return;
    const box = btn.closest('.sheet');
    const on = (id) => box.querySelector(id).checked;
    const now = new Date();
    const out = buildIcs(built(now), V.items, now, { includeNames: on('#uk-names'), includeItems: on('#uk-items'), alarms: on('#uk-alarms') });
    if (!out.chores && !out.items) { toast('Nothing to add yet'); return; }
    btn.disabled = true;
    try {
      if (await deliver(out.text)) { toast(`Calendar file made: ${out.chores} chores, ${out.items} expiry dates`); close(); }
    } catch (err) { toast(`Could not make the file: ${err.message}`); }
    btn.disabled = false;
  });
}

// Same pattern as the backup in Settings: share sheet when there is one, else a download. False = the person cancelled.
async function deliver(text) {
  const name = 'home-base-upkeep.ics';
  const file = new File([text], name, { type: 'text/calendar' });
  if (navigator.canShare && navigator.canShare({ files: [file] })) {
    try { await navigator.share({ files: [file], title: 'Home Base upkeep' }); return true; } catch (err) {
      if (err && err.name === 'AbortError') return false;
    }
  }
  const url = URL.createObjectURL(file);
  const a = document.createElement('a');
  a.href = url; a.download = name; document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
  return true;
}
