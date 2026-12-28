// Search: ranking against the real data files, typo handling, safe highlighting, and what must never be indexed.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  ALIASES, APP_DOCS, SUGGESTIONS, buildIndex, docsFromData, editDistance, highlight, search, stem, words,
} from '../js/search.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const json = (p) => JSON.parse(fs.readFileSync(path.join(ROOT, 'data', p), 'utf8'));
const byId = (list, dir) => Object.fromEntries(list.map((x) => [x.id, json(`${dir}/${x.id}.json`)]));
const guideIndex = json('guides/index.json');
const scenarioIndex = json('plans/scenarios/index.json');
const DATA = {
  guideIndex, guides: byId(guideIndex.guides, 'guides'), scenarioIndex, scenarios: byId(scenarioIndex, 'plans/scenarios'),
  loadout: json('plans/loadout.json'), arrival: json('plans/arrival.json'), gobag: json('plans/gobag.json'),
  comms: json('comms.json'), meshTree: json('comms/mesh-troubleshoot.json'), local: json('local.json'), upkeep: json('upkeep.json'),
  items: [
    { id: 'i1', name: 'Humalog vials', category: 't1d', kind: 'insulin', qty: 9, unit: 'vial', location: 'Fridge' },
    { id: 'i2', name: 'Clorox bleach', category: 'treatment', kind: 'bleach', qty: 1, unit: 'bottle', location: 'Laundry room' },
    { id: 'i3', name: 'Black beans', category: 'food', kind: 'food', qty: 12, unit: 'can', location: 'Pantry', notes: 'Goya' },
    { id: 'i4', name: 'Weather radio', category: 'comms', kind: 'weather_radio', qty: 1, unit: 'each', location: 'Hall closet' },
  ],
};
const DOCS = docsFromData(DATA);
const INDEX = buildIndex(DOCS);
const top = (q, n = 3, index = INDEX) => search(index, q).results.slice(0, n).map((r) => r.doc.id);

// [what someone types, what must be in the top 3]
const QUERIES = [
  ['diabetis', 'guide:t1d-hypo'], ['diabetes', 'guide:t1d-hypo'],
  ['seizure', 'guide:t1d-hypo'], ['seizure', 'guide:t1d-glucagon'], ['shes having a siezure', 'guide:t1d-hypo'],
  ['low sugar', 'guide:t1d-hypo'], ['low sugar', 'tool:low'], ['low bloood suger', 'guide:t1d-hypo'], ['hypoglycimia', 'guide:t1d-hypo'],
  ['shaky and sweaty', 'guide:t1d-hypo'], ['passed out', 'guide:t1d-hypo'], ['passed out', 'guide:firstaid-cpr'], ['he passed out!!', 'guide:firstaid-cpr'],
  ['wont wake up', 'guide:firstaid-cpr'], ["won't wake up", 'guide:t1d-hypo'],
  ['not breathing', 'guide:firstaid-cpr'], ['not breathing', 'guide:firstaid-choking'], ['not brething', 'guide:firstaid-cpr'], ['cpr', 'tool:cpr'],
  ['chocking', 'guide:firstaid-choking'], ["can't breathe", 'guide:firstaid-choking'], ["can't breathe", 'guide:firstaid-allergic'],
  ['bleeding wont stop', 'guide:firstaid-bleeding'], ['tourniqet', 'guide:firstaid-bleeding'], ['cut finger', 'guide:firstaid-wounds'],
  ['bee sting', 'guide:firstaid-allergic'], ['epi pen', 'guide:firstaid-allergic'], ['anaphalaxis', 'guide:firstaid-allergic'],
  ['broken arm', 'guide:firstaid-fractures-sprains'], ['burned my hand', 'guide:firstaid-burns'], ['heatstroke', 'guide:firstaid-heat-illness'],
  ['how much tylenol', 'guide:firstaid-otc-meds'], ['bleach water', 'guide:water-bleach'], ['how much bleach', 'tool:water'],
  ['how long to boil water', 'guide:water-boil'], ['no water', 'guide:water-hidden-sources'], ['can i drink creek water', 'guide:water-source-choice'],
  ['boil water notice', 'guide:hazard-boil-advisory'], ['toilet wont flush', 'guide:sanitation-toilet'],
  ['power out', 'guide:hazard-power-outage'], ['the power is out', 'plan:power-outage'], ['blackout', 'guide:hazard-power-outage'],
  ['food in fridge', 'guide:food-outage-safety'], ['phone is dying', 'guide:power-phone-battery'], ['generater', 'guide:generator-safety'],
  ['co alarm', 'guide:co-safety'], ['co', 'guide:co-safety'], ['carbon monoxide', 'guide:co-safety'], ['carbon monoxcide', 'guide:co-safety'],
  ['insulin hot', 'guide:t1d-insulin-storage'], ['no power insulin', 'guide:t1d-insulin-storage'], ['out of insulin', 'guide:t1d-emergency-supply'],
  ['pump broke', 'guide:t1d-pump-failure'], ['dexcom', 'guide:t1d-cgm-failure'], ['ketones', 'guide:t1d-sick-days-ketones'],
  ['throwing up', 'guide:t1d-sick-days-ketones'], ['high sugar', 'guide:t1d-sick-days-ketones'],
  ['tornado', 'guide:hazard-tornado'], ['tornadoe', 'guide:hazard-tornado'], ['hurricane', 'guide:hazard-hurricane'], ['flood', 'plan:flood'],
  ['no heat', 'guide:hazard-winter-storm'], ['smoke outside', 'plan:wildfire-smoke'], ['radiation', 'guide:hazard-nuclear'],
  ['gmrs', 'guide:gmrs-frs'], ['walkie talkies', 'guide:gmrs-frs'], ['no cell service', 'guide:comms-pace'], ['meshtastic wont connect', 'comms:mesh-troubleshoot'],
  ['go bag', 'plan:gobag'], ['backup', 'screen:settings'], ['weak spots', 'screen:weakspots'], ['beans', 'item:i3'], ['clorox', 'item:i2'],
  ['test smoke alarms', 'upkeep:smoke-co-test'], ['poison', 'local:contact-Poison Help (Poison Control)'],
  ['stroke', 'guide:firstaid-heart-stroke'], ['heart attack', 'guide:firstaid-heart-stroke'], ['chest pain', 'guide:firstaid-heart-stroke'],
  ['face drooping', 'guide:firstaid-heart-stroke'],
];

for (const [q, want] of QUERIES) {
  test(`search "${q}" finds ${want} in the top 3`, () => {
    const got = top(q);
    assert.ok(got.includes(want), `got: ${got.join(', ') || 'nothing'}`);
  });
}

test('life-threatening queries put an emergency guide first', () => {
  for (const q of ['low sugar', 'not breathing', 'choking', 'bleeding', 'co alarm', 'passed out', 'seizure', 'allergic reaction']) {
    assert.equal(search(INDEX, q).results[0].doc.emergency, true, q);
  }
});

test('useful results show up while a word is still being typed', () => {
  assert.ok(top('seiz').includes('guide:t1d-hypo'));
  assert.ok(top('low sug').includes('guide:t1d-hypo'));
  assert.ok(top('torn').includes('guide:hazard-tornado'));
  assert.ok(top('not brea').includes('guide:firstaid-cpr'));
});

test('short words and nonsense do not fuzzy-match', () => {
  for (const q of ['xyzzy', 'brun', 'tset', 'qqq', 'zz', 'earthquake', '99999', '', '   ', '!!!', 'the', 'my']) {
    assert.deepEqual(top(q), [], q);
  }
  assert.ok(!top('heat', 30).includes('guide:sanitation-toilet')); // "seat" is not "heat"
});

test('odd input is handled', () => {
  for (const q of [null, undefined, 42, {}, 'a'.repeat(5000), '((([[[\\', '%00', '💉', 'constructor', '__proto__']) assert.doesNotThrow(() => search(INDEX, q));
});

test('typo distance and stemming', () => {
  assert.equal(editDistance('diabetis', 'diabetes', 2), 1);
  assert.equal(editDistance('siezure', 'seizure', 2), 1); // swapped neighbours count once
  assert.ok(editDistance('water', 'tornado', 2) > 2);
  for (const [a, b] of [['burns', 'burned'], ['bleeding', 'bleed'], ['stopped', 'stop'], ['batteries', 'battery'], ['freeze', 'freezing']]) assert.equal(stem(a), stem(b), `${a}/${b}`);
  assert.deepEqual(words("Don't use 8.25% at Gram’s"), ['dont', 'use', '8.25', 'at', 'grams']);
});

// ---------- links ----------
test('every result links to a route that exists', () => {
  const app = fs.readFileSync(path.join(ROOT, 'js/app.js'), 'utf8');
  const routes = [...app.matchAll(/re: \/(\^.+?\$)\/, name/g)].map((m) => new RegExp(m[1]));
  assert.ok(routes.length > 15);
  const guides = new Set(guideIndex.guides.map((g) => g.id));
  const plans = new Set([...scenarioIndex.map((s) => s.id), 'loadout', 'arrival', 'go', 'contacts']);
  const tools = fs.readFileSync(path.join(ROOT, 'js/tools.js'), 'utf8');
  for (const d of DOCS) {
    if (d.card) { if (d.guide) assert.ok(guides.has(d.guide), d.guide); continue; }
    assert.ok(d.href.startsWith('#/') && routes.some((r) => r.test(d.href.slice(1))), d.href);
    let m;
    if ((m = /^#\/guide\/(.+)$/.exec(d.href))) assert.ok(guides.has(m[1]), d.href);
    if ((m = /^#\/plans\/(.+)$/.exec(d.href))) assert.ok(plans.has(m[1]), d.href);
    if ((m = /^#\/tools\/(.+)$/.exec(d.href))) assert.ok(tools.includes(`'${m[1]}'`), d.href);
  }
});

test('every ALIASES key belongs to a real document, and ids are unique', () => {
  const ids = new Set(DOCS.map((d) => d.alias || d.id));
  for (const d of DOCS) ids.add(d.id);
  for (const k of Object.keys(ALIASES)) assert.ok(ids.has(k), k);
  assert.equal(new Set(DOCS.map((d) => d.id)).size, DOCS.length);
  for (const g of guideIndex.guides) assert.ok(ALIASES[`guide:${g.id}`], `no everyday words for ${g.id}`);
  assert.equal(new Set(APP_DOCS.map((a) => a.id)).size, APP_DOCS.length);
  for (const q of SUGGESTIONS) assert.ok(top(q).length, q);
});

// ---------- never indexed ----------
test('unverified claims are never indexed', () => {
  const marked = structuredClone(DATA);
  marked.comms.unverified.push({ claim: 'zebracomms 123.456 MHz', why: 'zebrawhy' });
  marked.local.unverified.push({ claim: 'zebralocal 804-555-0100', why: 'zebrawhy' });
  marked.comms.simplexStandards.push({ freqMHz: 111.111, use: 'NOT CONFIRMED zebrasimplex' });
  const docs = docsFromData(marked);
  assert.ok(!/zebra/.test(JSON.stringify(docs)));
  const facts = JSON.stringify(docs.filter((d) => ['comms', 'local'].includes(d.type)));
  for (const u of [...DATA.comms.unverified, ...DATA.local.unverified]) { assert.ok(!facts.includes(u.claim), u.claim); assert.ok(!facts.includes(u.why), u.why); }
  // the numbers those claims are about must not slip in another way
  for (const s of ['WXK65:', '906.875', '147.390', '444.6125', '443.4375', '223.500', '501-4275', '501-5025', '501-4000', '267-7600', '674-2400', '828-9000', 'Elko Middle']) assert.ok(!facts.includes(s), s);
});

test('people data is never indexed, even if it is handed over', () => {
  const docs = docsFromData({ ...DATA, people: [{ id: 'p', name: 'Zebraperson', meds: [{ name: 'zebramed' }], t1d: { plan: { notes: 'zebraplan' } } }] });
  assert.ok(!/zebra/i.test(JSON.stringify(docs)));
  const view = fs.readFileSync(path.join(ROOT, 'js/views/search.js'), 'utf8');
  assert.ok(!/['"]people['"]|getSettings|['"]pets['"]/.test(view));
});

// ---------- damaged data ----------
test('one missing or broken file does not break the rest', () => {
  for (const key of Object.keys(DATA)) {
    for (const bad of [null, undefined, 'oops', 7, [], {}, [null, 3, 'x'], { tasks: 'x', guides: 'x', nodes: 3, unverified: 5, hamRepeaters: [null, 1, {}] }]) {
      const docs = docsFromData({ ...DATA, [key]: bad });
      const want = key === 'guideIndex' ? 'plan:tornado' : 'guide:hazard-tornado';
      assert.ok(top('tornado', 3, buildIndex(docs)).includes(want), `${key} = ${JSON.stringify(bad)}`);
    }
  }
  assert.ok(docsFromData(null).length >= APP_DOCS.length);
});

test('upkeep chores: file, custom, and damaged entries', () => {
  const docs = docsFromData({ upkeep: { tasks: [{ id: 'a', title: 'Zap filters' }, { id: 'b' }, null, { title: ['x'] }] }, customChores: [{ id: 'c', title: 'Feed goat' }] });
  assert.deepEqual(docs.filter((d) => d.type === 'upkeep').map((d) => d.title), ['Zap filters', 'Feed goat']);
});

// ---------- highlighting ----------
test('highlighting cannot be used to inject HTML', () => {
  const name = '<img src=x onerror=alert(1)>';
  const index = buildIndex(docsFromData({ ...DATA, items: [{ id: 'x"><b>', name, qty: 1, unit: 'each', location: '<script>x</script>', category: 'food' }] }));
  for (const q of ['img', 'onerror', 'alert', 'src', 'img src onerror alert 1', 'script', '<img', 'lt', 'amp', 'mark']) {
    const r = search(index, q);
    for (const x of r.results) {
      for (const html of [highlight(x.doc.title, r.terms), highlight(x.snippet, r.terms)]) {
        const rest = html.replace(/<\/?mark>/g, '');
        assert.ok(!/[<>"']/.test(rest), `${q}: ${html}`);
        assert.ok(!/&(?!amp;|lt;|gt;|quot;|#39;)/.test(rest), `broken entity: ${html}`);
      }
    }
  }
  const r = search(index, 'onerror');
  assert.equal(r.results[0].doc.title, name);
  assert.equal(r.results[0].doc.href, '#/item/x%22%3E%3Cb%3E');
  assert.equal(highlight(name, r.terms), '&lt;img src=x <mark>onerror</mark>=alert(1)&gt;');
});

test('highlighting marks typo, plural and apostrophe matches', () => {
  const mark = (q, text) => highlight(text, search(INDEX, q).terms);
  assert.equal(mark('diabetis', 'Type 1 diabetes'), 'Type 1 <mark>diabetes</mark>');
  assert.equal(mark('burn', 'Burns & more'), '<mark>Burns</mark> &amp; more');
  assert.equal(mark('grams', "Go to Gram's"), 'Go to <mark>Gram&#39;s</mark>');
});

test('snippets start at the start of a sentence, so a "do not" is never cut off', () => {
  const docs = docsFromData({ guideIndex: { guides: [{ id: 'g', title: 'T', summary: 'S.' }] }, guides: { g: { blocks: [{ type: 'p', text: `Start here. Do **not** ${'very '.repeat(60)}give wombat. End.` }] } } });
  const s = search(buildIndex(docs), 'wombat').results[0].snippet;
  assert.ok(s.startsWith('Do not very'), s);
  assert.ok(s.endsWith('…') && s.length <= 201);
});

test('a known phrase shows the guide summary, not a stray sentence', () => {
  const r = search(INDEX, 'not breathing').results.find((x) => x.doc.id === 'guide:firstaid-cpr');
  assert.equal(r.snippet, guideIndex.guides.find((g) => g.id === 'firstaid-cpr').summary);
});

test('results carry a capped list and a true total', () => {
  const r = search(INDEX, 'water', { limit: 5 });
  assert.equal(r.results.length, 5);
  assert.ok(r.total > 5);
});

// Generous limits: a shared test machine is noisy. Real timings are far lower.
test('fast enough for a phone', () => {
  let t = performance.now();
  for (let i = 0; i < 5; i++) buildIndex(docsFromData(DATA));
  assert.ok((performance.now() - t) / 5 < 150, 'index build');
  t = performance.now();
  for (const [q] of QUERIES) search(INDEX, q);
  assert.ok((performance.now() - t) / QUERIES.length < 20, 'query');
});
