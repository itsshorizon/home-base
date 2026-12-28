// Search everything (#/search?q=...). The matching and ranking live in js/search.js and are tested there.
// This file only loads data that sw.js has already saved for offline use, and draws the results.
import { getAll, get } from '../db.js';
import { esc, fmtDate } from '../format.js';
import { docsFromData, buildIndex, search, highlight, SUGGESTIONS, TYPE_ICON } from '../search.js';

const TYPE_DELAY = 70; // ms after the last keystroke
const LS_COMMS_SECTION = 'hb_commsSection'; // the tab the Comms screen opens on (see js/views/comms.js)

let S = null; // per-visit state; destroy() clears it
let built = null; // { stamp, index }: kept between visits so Back is instant
let lastSpot = null; // { q, y }: where the list was scrolled to when a result was opened

function loadCss(href) {
  if (document.querySelector(`link[data-search-css="${href}"]`)) return Promise.resolve();
  return new Promise((resolve) => {
    const l = document.createElement('link');
    l.rel = 'stylesheet'; l.href = href; l.dataset.searchCss = href;
    l.onload = () => resolve(); l.onerror = () => resolve();
    document.head.appendChild(l);
    setTimeout(resolve, 1500); // never block the screen on a slow stylesheet
  });
}

// ---------- loading ----------
// Files that loaded are remembered. A file that failed is tried again on the next visit.
const files = new Map();
async function getJson(path) {
  if (files.has(path)) return files.get(path);
  try {
    const res = await fetch(path);
    if (!res.ok) throw new Error(`${path}: ${res.status}`);
    const json = await res.json();
    files.set(path, json);
    return json;
  } catch (err) {
    console.warn('Search: file skipped.', err.message);
    return null;
  }
}

const okIds = (list) => (Array.isArray(list) ? list : []).map((x) => x && x.id).filter((id) => /^[a-z0-9-]+$/i.test(String(id)));
async function getMany(ids, pathOf) {
  const out = {};
  await Promise.all(ids.map(async (id) => { out[id] = await getJson(pathOf(id)); }));
  return out;
}

async function loadIndexNow() {
  const safely = (p, fallback) => p.catch((err) => { console.warn('Search: storage skipped.', err); return fallback; });
  const [guideIndex, scenarioIndex, loadout, arrival, gobag, comms, meshTree, local, upkeep, items, upkeepState] = await Promise.all([
    getJson('data/guides/index.json'), getJson('data/plans/scenarios/index.json'), getJson('data/plans/loadout.json'),
    getJson('data/plans/arrival.json'), getJson('data/plans/gobag.json'), getJson('data/comms.json'),
    getJson('data/comms/mesh-troubleshoot.json'), getJson('data/local.json'), getJson('data/upkeep.json'),
    // the people store and the rest of settings are deliberately not read here
    safely(getAll('items'), []), safely(get('settings', 'upkeep'), null),
  ]);
  const [guides, scenarios] = await Promise.all([
    getMany(okIds(guideIndex && guideIndex.guides), (id) => `data/guides/${id}.json`),
    getMany(okIds(scenarioIndex), (id) => `data/plans/scenarios/${id}.json`),
  ]);
  const missing = [guideIndex, scenarioIndex, loadout, arrival, gobag, comms, meshTree, local, upkeep, ...Object.values(guides), ...Object.values(scenarios)]
    .filter((x) => x === null).length;
  const customChores = upkeepState && upkeepState.value && upkeepState.value.custom;
  const stamp = JSON.stringify([files.size, customChores || 0, items.map((i) => [i.id, i.updatedAt])]);
  if (!built || built.stamp !== stamp) {
    const docs = docsFromData({ guideIndex, guides, scenarioIndex, scenarios, loadout, arrival, gobag, comms, meshTree, local, upkeep, customChores, items });
    built = { stamp, index: buildIndex(docs) };
  }
  return { index: built.index, missing };
}

// ---------- drawing ----------
const suggestHtml = (title) => `<h2 class="section-title">${title}</h2>
  <div class="search-try">${SUGGESTIONS.map((q) => `<a class="btn" href="#/search?q=${encodeURIComponent(q)}">${esc(q)}</a>`).join('')}</div>`;

function resultHtml({ doc, snippet }, terms) {
  const icon = esc(doc.icon || TYPE_ICON[doc.type] || '');
  const head = `<span class="emoji" aria-hidden="true">${icon}</span>
    <span class="grow"><span class="search-kind">${esc(doc.sub)}${doc.emergency ? ' <span class="badge red">Emergency</span>' : ''}</span>
      <span class="row-title">${highlight(doc.title, terms)}</span>`;
  if (!doc.card) {
    return `<li><a class="card row-link search-row" href="${esc(doc.href)}"${doc.section ? ` data-section="${esc(doc.section)}"` : ''}>${head}
      ${snippet ? `<span class="search-snip">${highlight(snippet, terms)}</span>` : ''}</span><span class="chev" aria-hidden="true">›</span></a></li>`;
  }
  // a local fact has no screen of its own: show it here with its source
  const full = doc.phone || (doc.chunks.length === 1 && doc.chunks[0].length <= 200);
  const src = `Source · checked ${esc(fmtDate(doc.checkedAt))}`;
  return `<li class="card search-row search-local"><div class="search-local-top">${head}
      <span class="search-snip">${full ? doc.chunks.map((c) => highlight(c, terms)).join('<br>') : highlight(snippet, terms)}</span></span></div>
    ${doc.phone ? `<a class="btn primary search-call" href="${esc(doc.tel)}">Call ${esc(doc.phone)}</a>` : ''}
    ${full ? '' : `<details><summary>Read it all</summary>${doc.chunks.map((c) => `<p>${highlight(c, terms)}</p>`).join('')}</details>`}
    <div class="search-links">${doc.guide ? `<a href="#/guide/${esc(doc.guide)}">Open the guide ›</a>` : ''}
      ${doc.source ? `<a class="search-src" href="${esc(doc.source)}" target="_blank" rel="noopener noreferrer">${src}</a>` : `<span class="search-src">${src}</span>`}</div></li>`;
}

function paint() {
  if (!S) return;
  const { root, q } = S;
  const out = root.querySelector('#search-out');
  const status = root.querySelector('#search-status');
  const say = (t) => { if (status.textContent !== t) status.textContent = t; }; // read out by screen readers
  const typed = q.trim();
  if (!typed) {
    say('');
    out.innerHTML = `${suggestHtml('Try one of these')}
      <p class="muted search-help">Finds guides, tools, checklists, your supplies, radio info, local phone numbers and chores. Works with no internet. Small typos are fine.</p>`;
    return;
  }
  if (!S.index) { say(S.failed ? 'Search could not start.' : 'Getting ready…'); out.innerHTML = S.failed ? '<div class="card empty"><p>Search could not start.</p><a class="btn" href="#/guides">Browse all guides</a></div>' : ''; return; }
  const r = search(S.index, typed);
  if (!r.results.length) {
    say('No results');
    out.innerHTML = `<div class="card empty"><p><b>Nothing found for "${esc(typed)}"</b></p><p class="muted">Try fewer words, or a different word.</p>
      <a class="btn" href="#/guides">Browse all guides</a></div>${suggestHtml('Or try one of these')}`;
  } else {
    say(r.total > r.results.length ? `Best ${r.results.length} of ${r.total} results` : `${r.total} result${r.total === 1 ? '' : 's'}`);
    out.innerHTML = `<ul class="search-list">${r.results.map((x) => resultHtml(x, r.terms)).join('')}</ul>`;
  }
  if (r.results.length) out.insertAdjacentHTML('beforeend', '<p class="muted small">These are short previews. Open a guide for all the steps, warnings and sources. General information, not medical advice. In an emergency call 911.</p>');
  if (S.missing) out.insertAdjacentHTML('beforeend', '<p class="muted small">Some pages are not saved on this phone yet, so they may be missing here. Open Home Base once with internet to save them.</p>');
}

// Keep the words in the address so Back comes back to these results. replaceState does not trigger a route change.
function saveUrl() {
  if (!S) return;
  clearTimeout(S.urlTimer);
  if (!location.hash.startsWith('#/search')) return; // already on the way to another screen
  const q = S.q.trim();
  const url = `#/search${q ? `?q=${encodeURIComponent(q)}` : ''}`;
  if (location.hash === url) return;
  try { history.replaceState(null, '', url); } catch { /* iOS limits how often this may run; the next change tries again */ }
}

function onInput(e) {
  if (!S || e.target.id !== 'search-q') return;
  S.q = e.target.value;
  clearTimeout(S.timer);
  clearTimeout(S.urlTimer);
  S.timer = setTimeout(paint, TYPE_DELAY);
  S.urlTimer = setTimeout(saveUrl, 300);
}

function onKey(e) {
  if (e.key !== 'Enter' || e.target.id !== 'search-q') return;
  clearTimeout(S.timer);
  paint();
  saveUrl();
  e.target.blur(); // closes the keyboard so the results can be seen
}

// Runs before the browser follows a tapped link, so the address and scroll spot are saved first.
function onClick(e) {
  const a = e.target.closest('a[href^="#/"]');
  if (!a || !S) return;
  saveUrl();
  lastSpot = { q: S.q.trim(), y: window.scrollY };
  if (a.dataset.section) { try { localStorage.setItem(LS_COMMS_SECTION, a.dataset.section); } catch { /* opens on the last used tab */ } }
}

export async function render(container, params) {
  await loadCss('css/search.css');
  const q = ((params && params.query && params.query.get('q')) || '').slice(0, 200);
  const st = { root: container, q, index: null, missing: 0, failed: false, timer: 0, urlTimer: 0 };
  S = st;
  container.innerHTML = `<h1 class="search-title">Search</h1>
    <div class="sticky-search" role="search"><input type="search" id="search-q" value="${esc(q)}" placeholder="What do you need?" aria-label="Search everything"
      autocomplete="off" autocorrect="off" autocapitalize="none" spellcheck="false" enterkeyhint="search" maxlength="200"></div>
    <p class="muted small search-status" id="search-status" role="status" aria-live="polite"></p>
    <div id="search-out"></div>`;
  container.addEventListener('input', onInput);
  container.addEventListener('keydown', onKey);
  container.addEventListener('click', onClick);
  paint();
  // The router puts this screen on the page after render() returns, so focus has to wait a moment.
  // With words already in the box (Back, or a suggestion) leave it: the keyboard would cover the results.
  if (!q) setTimeout(() => { if (S === st) container.querySelector('#search-q').focus({ preventScroll: true }); }, 0);
  // Not awaited: the box works right away and results appear when the index is ready.
  loadIndexNow().then((r) => { st.index = r.index; st.missing = r.missing; }).catch((err) => { console.error(err); st.failed = true; }).then(() => {
    if (S !== st) return;
    paint();
    if (lastSpot && lastSpot.q === q && q && st.q === q) { const y = lastSpot.y; setTimeout(() => { if (S === st) window.scrollTo(0, y); }, 0); }
    lastSpot = null;
  });
}

export function destroy() {
  if (!S) return;
  clearTimeout(S.timer);
  clearTimeout(S.urlTimer);
  S.root.removeEventListener('input', onInput);
  S.root.removeEventListener('keydown', onKey);
  S.root.removeEventListener('click', onClick);
  S = null;
}
