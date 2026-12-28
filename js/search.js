// Search logic (#/search). PURE: no DOM, no storage, no network, no clock. Safe to import in Node (see tests/search.test.js).
//
// How it works, in three steps:
//   1. docsFromData() turns the app's data files and the inventory into a flat list of "documents" (one per result).
//   2. buildIndex() makes a word -> documents table, so a keystroke looks words up instead of rereading every guide.
//   3. search() scores documents. A word in a title counts far more than one in the body, and ALIASES below maps
//      what people really type in a hurry ("low sugar", "passed out") to the guide they need.
//
// Privacy and safety rules kept here:
//   - The people store (medications, diabetes plan) is never read, so it can never show up in a search.
//   - The `unverified` lists in comms.json and local.json are never indexed (CLAUDE.md invariant 4).
import { esc, fmtQty, fmtDate } from './format.js';
import { KINDS, categoryByKey } from './categories.js';
import { guideCategory, telHref } from './guides.js';
import { fmtMHz, simplexShown } from './comms.js';

const arr = (v) => (Array.isArray(v) ? v : []);
const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const str = (v) => (typeof v === 'string' ? v.trim() : typeof v === 'number' && Number.isFinite(v) ? String(v) : '');
const plain = (v) => str(v).replace(/\*\*/g, '');
const SAFE_ID = /^[a-z0-9-]+$/i;
const safeUrl = (u) => (/^https?:\/\//i.test(str(u)) ? str(u) : '');

// ---------- everyday words ----------
// Phrases people type, per document. Word order does not matter and small typos still match.
// Only add a phrase when the page really helps with it.
export const ALIASES = {
  // Type 1 diabetes
  'guide:t1d-hypo': ['low sugar', 'low blood sugar', 'sugar low', 'low glucose', 'going low', 'severe low', 'hypo', 'shaky', 'shaky sweaty', 'sweaty confused', 'confused', 'seizure', 'having a seizure', 'convulsion', 'passed out', 'unconscious', 'unresponsive', 'fainted', 'wont wake up', 'diabetic emergency', 'diabetes', 'diabetic passed out', 'juice', '15 15 rule', 'insulin shock', 'too much insulin'],
  'guide:t1d-glucagon': ['seizure', 'severe low', 'passed out diabetic', 'unconscious diabetic', 'low sugar passed out', 'baqsimi', 'gvoke', 'nasal glucagon', 'glucagon shot', 'diabetic seizure', 'emergency shot'],
  'guide:t1d-sick-days-ketones': ['dka', 'ketones', 'high sugar', 'high blood sugar', 'sugar high', 'high glucose', 'throwing up', 'vomiting', 'puking', 'diabetic vomiting', 'fruity breath', 'sick day', 'sick', 'flu', 'stomach bug', 'diabetes sick', 'hyperglycemia', 'ketoacidosis', 'diabetes'],
  'guide:t1d-insulin-storage': ['insulin hot', 'insulin warm', 'hot insulin', 'insulin froze', 'insulin frozen', 'insulin fridge', 'insulin cold', 'insulin expired', 'insulin power out', 'insulin no power', 'insulin no electricity', 'keep insulin cool', 'insulin temperature', 'insulin', 'frio', 'insulin went bad', 'old insulin'],
  'guide:t1d-pump-failure': ['pump broke', 'pump broken', 'pump died', 'pump stopped', 'pump not working', 'insulin pump', 'pump alarm', 'pod failed', 'pod fell off', 'omnipod', 'tandem', 'site fell out', 'occlusion', 'no pump'],
  'guide:t1d-cgm-failure': ['cgm not working', 'dexcom', 'libre', 'sensor fell off', 'sensor failed', 'sensor error', 'no readings', 'signal loss', 'glucose sensor', 'fingerstick'],
  'guide:t1d-emergency-supply': ['out of insulin', 'no insulin', 'need insulin', 'running out of insulin', 'insulin refill', 'emergency refill', 'pharmacy closed', 'lost insulin', 'more insulin', 'prescription refill'],
  'guide:t1d-go-kit': ['diabetes supplies', 'diabetes kit', 'diabetes bag', 'diabetes go bag', 'pack diabetes', 'diabetes evacuate', 'diabetes'],
  // first aid
  'guide:firstaid-cpr': ['not breathing', 'stopped breathing', 'no pulse', 'heart stopped', 'cardiac arrest', 'chest compressions', 'collapsed', 'unconscious', 'unresponsive', 'passed out', 'wont wake up', 'defibrillator', 'aed', 'cpr', 'drowning', 'drowned', 'overdose not breathing', 'electrocuted'],
  'guide:firstaid-heart-stroke': ['stroke', 'heart attack', 'chest pain', 'face drooping', 'droopy face', 'slurred speech', 'arm weakness', 'one side numb', 'chest pressure', 'arm pain'],
  'guide:firstaid-choking': ['choking', 'choke', 'cant breathe', 'not breathing', 'heimlich', 'food stuck', 'food stuck throat', 'baby choking', 'swallowed something', 'object stuck throat'],
  'guide:firstaid-bleeding': ['bleeding', 'wont stop bleeding', 'bleeding bad', 'lots of blood', 'blood everywhere', 'deep cut', 'tourniquet', 'gunshot', 'stabbed', 'stab wound', 'arterial bleeding', 'cut artery', 'blood'],
  'guide:firstaid-wounds': ['cut', 'cut finger', 'cut hand', 'deep cut', 'stitches', 'infected', 'infection', 'scrape', 'gash', 'puncture', 'stepped on nail', 'rusty nail', 'tetanus', 'wound', 'animal bite', 'dog bite'],
  'guide:firstaid-burns': ['burn', 'burned hand', 'burned', 'scald', 'hot water burn', 'blister', 'grease burn', 'burnt'],
  'guide:firstaid-shock': ['shock', 'pale clammy', 'cold clammy', 'passed out', 'fainted', 'weak pulse', 'fainting'],
  'guide:firstaid-allergic': ['allergic reaction', 'allergy', 'epipen', 'epi pen', 'auvi q', 'bee sting', 'wasp sting', 'hives', 'throat swelling', 'swollen throat', 'swollen face', 'peanut', 'cant breathe', 'anaphylaxis', 'anaphylactic'],
  'guide:firstaid-fractures-sprains': ['broken bone', 'broken arm', 'broken leg', 'broke arm', 'broke leg', 'broken', 'fracture', 'sprained ankle', 'twisted ankle', 'splint', 'fell', 'dislocated'],
  'guide:firstaid-heat-illness': ['heat stroke', 'heatstroke', 'heat exhaustion', 'overheated', 'too hot', 'sunstroke', 'heat cramps', 'hot and confused'],
  'guide:firstaid-cold': ['hypothermia', 'frostbite', 'freezing', 'too cold', 'frozen fingers', 'numb fingers', 'shivering', 'fell in ice water'],
  'guide:firstaid-dehydration': ['dehydrated', 'dehydration', 'electrolytes', 'diarrhea', 'rehydration', 'vomiting', 'throwing up', 'pedialyte', 'oral rehydration', 'stomach bug'],
  'guide:firstaid-otc-meds': ['tylenol', 'ibuprofen', 'advil', 'acetaminophen', 'benadryl', 'painkiller', 'pain', 'fever', 'headache', 'imodium', 'dose', 'medicine dose', 'how much tylenol'],
  'guide:firstaid-kit-checklist': ['first aid kit', 'bandages', 'med kit', 'first aid supplies'],
  // carbon monoxide, stoves, power
  'guide:co-safety': ['co', 'co alarm', 'co alarm beeping', 'co detector', 'carbon monoxide', 'co poisoning', 'alarm going off', 'alarm beeping', 'detector beeping', 'exhaust', 'headache dizzy', 'fumes'],
  'guide:generator-safety': ['generator', 'run generator', 'generator inside', 'generator garage', 'backfeed', 'generator refuel'],
  'guide:stove-butane': ['butane', 'camp stove', 'gas stove', 'cook inside', 'stove', 'cooking indoors'],
  'guide:stove-propane': ['propane', 'camp stove', 'grill', 'propane leak', 'smell gas', 'gas leak', 'stove', 'coleman'],
  'guide:power-phone-battery': ['phone dying', 'phone dead', 'charge phone', 'phone battery', 'power bank', 'save battery', 'flashlight', 'charger', 'solar charger', 'no light'],
  'guide:hazard-power-outage': ['power out', 'power is out', 'power outage', 'no power', 'no electricity', 'electricity out', 'lost power', 'blackout', 'lights out', 'lights went out', 'grid down', 'downed line', 'power line down'],
  // food
  'guide:food-outage-safety': ['food in fridge', 'fridge', 'freezer', 'fridge warm', 'food spoiled', 'food safe', 'is food still good', 'meat thawed', 'fridge power out', 'power out food', 'refrigerator', 'milk'],
  'guide:food-cooking-no-power': ['cook without power', 'cook no power', 'what to eat', 'no stove', 'eat power out', 'cooking', 'hungry', 'meals'],
  'guide:food-canned-safety': ['dented can', 'bulging can', 'swollen can', 'botulism', 'canned food', 'can expired', 'old cans', 'expired food', 'food poisoning'],
  // water
  'guide:water-bleach': ['bleach water', 'bleach', 'clorox', 'chlorine', 'bleach drops', 'how much bleach', 'disinfect water', 'purify water', 'treat water'],
  'guide:water-boil': ['boil water', 'boiling water', 'how long to boil', 'purify water', 'clean water', 'make water safe', 'treat water'],
  'guide:water-filters': ['sawyer', 'lifestraw', 'water filter', 'filter clogged', 'filter froze', 'berkey', 'purify water', 'treat water'],
  'guide:water-tablets': ['water tablets', 'purification tablets', 'aquatabs', 'iodine tablets', 'purify water', 'water pills'],
  'guide:water-hidden-sources': ['no water', 'out of water', 'water heater', 'find water', 'toilet tank', 'need water', 'water shut off', 'drain water heater'],
  'guide:water-how-much': ['store water', 'how much water', 'water storage', 'gallons per person', 'water per day', 'old water'],
  'guide:water-source-choice': ['river water', 'creek water', 'pond water', 'rain water', 'pool water', 'can i drink', 'safe to drink', 'which water', 'dirty water', 'flood water'],
  'guide:hazard-boil-advisory': ['boil advisory', 'boil water notice', 'boil water advisory', 'tap water', 'tap water safe', 'tap water unsafe', 'brown water', 'do not drink', 'water main break', 'water crisis'],
  // sanitation
  'guide:sanitation-toilet': ['toilet', 'toilet wont flush', 'no toilet', 'bucket toilet', 'poop', 'bathroom', 'cant flush', 'sewage'],
  'guide:sanitation-hygiene': ['wash hands', 'wash dishes', 'soap', 'shower', 'dirty dishes', 'hand sanitizer', 'clean without water', 'hygiene'],
  // hazards
  'guide:hazard-tornado': ['tornado', 'tornado warning', 'tornado watch', 'twister', 'funnel cloud', 'siren'],
  'guide:hazard-hurricane': ['hurricane', 'tropical storm', 'storm coming', 'flood', 'flooding', 'big storm', 'thunderstorm', 'wind damage'],
  'guide:hazard-winter-storm': ['snow', 'ice storm', 'blizzard', 'winter storm', 'no heat', 'heat went out', 'furnace out', 'house cold', 'pipes froze', 'frozen pipes', 'stuck in snow', 'keep warm'],
  'guide:hazard-extreme-heat': ['heat wave', 'too hot', 'no ac', 'ac broke', 'ac out', 'hot house', 'air conditioning', 'extreme heat'],
  'guide:hazard-nuclear': ['nuclear', 'radiation', 'fallout', 'potassium iodide', 'ki', 'north anna', 'reactor', 'nuke', 'meltdown', 'iodine pills'],
  'guide:hazard-evacuation': ['evacuate', 'evacuation', 'leave now', 'bug out', 'go bag', 'have to leave', 'what to pack'],
  // comms
  'guide:gmrs-frs': ['gmrs', 'frs', 'walkie talkie', 'walkie talkies', 'two way radio', 'gmrs license', 'gmrs channels', 'radio channels', 'midland'],
  'guide:comms-listen-first': ['no internet', 'weather radio', 'noaa', 'news radio', 'am radio', 'emergency radio', 'what station', 'internet out', 'no news'],
  'guide:comms-pace': ['no cell service', 'cant call', 'reach family', 'phones down', 'cell down', 'no signal', 'contact plan', 'family plan', 'find family', 'separated'],
  'guide:meshtastic-basics': ['meshtastic', 'mesh', 'lora', 'text without cell', 'no cell service', 'off grid text', 'heltec'],
  'guide:meshtastic-setup': ['set up meshtastic', 'pair radio', 'flash radio', 'meshtastic setup', 'mesh channel', 'qr code radio'],
  'guide:ham-license': ['ham license', 'technician', 'ham test', 'ham exam', 'ham radio', 'get licensed'],
  'guide:ham-repeater-basics': ['repeater', 'tone offset', 'ctcss', 'pl tone', 'phonetic alphabet', 'mayday', 'ham radio'],
  'guide:ham-baofeng-chirp': ['baofeng', 'uv5r', 'chirp', 'program radio', 'handheld radio'],
  'guide:comms-scanner': ['scanner', 'police scanner', 'police radio', 'listen to police', 'fire radio'],
  'guide:comms-what-can-i-transmit': ['can i transmit', 'legal to transmit', 'transmit without license', 'illegal radio', 'cb radio', 'murs'],
  // tools
  'tool:low': ['low sugar', 'low blood sugar', '15 minute timer', 'recheck sugar', '15 15 rule', 'hypo timer', 'sugar timer'],
  'tool:cpr': ['cpr', 'cpr beat', 'metronome', 'chest compressions', 'not breathing', 'no pulse', '110 bpm'],
  'tool:water': ['bleach calculator', 'bleach water', 'how much bleach', 'boil timer', 'water calculator', 'bleach drops'],
  'tool:light': ['flashlight', 'sos', 'strobe', 'signal light', 'torch', 'no light', 'screen light'],
  'tool:timer': ['timer', 'countdown', 'alarm clock', 'stopwatch', 'set timer'],
  // checklists
  'plan:power-outage': ['power out', 'no power', 'blackout', 'lost power', 'power outage'],
  'plan:tornado': ['tornado', 'twister', 'tornado warning'],
  'plan:hurricane': ['hurricane', 'tropical storm', 'storm coming'],
  'plan:flood': ['flood', 'flooding', 'water in basement', 'flooded', 'flash flood', 'sump', 'water rising', 'river rising'],
  'plan:winter-storm': ['snow', 'ice storm', 'blizzard', 'no heat'],
  'plan:extreme-heat': ['heat wave', 'no ac', 'too hot'],
  'plan:nuclear': ['nuclear', 'radiation', 'fallout'],
  'plan:boil-water': ['boil advisory', 'boil water notice', 'tap water'],
  'plan:wildfire-smoke': ['smoke', 'smoky air', 'wildfire', 'air quality', 'smoke outside', 'bad air'],
  'plan:shelter-in-place': ['shelter in place', 'stay home', 'stay inside', 'lockdown', 'chemical spill'],
  'plan:go-to-grams': ['grams', 'grandma', 'when to leave', 'evacuate', 'leave now', 'have to leave'],
  'plan:loadout': ['pack', 'packing list', 'load car', 'what to pack', 'grab first', 'evacuate'],
  'plan:arrival': ['arrived', 'at grams', 'unpack'],
  'plan:gobag': ['go bag', 'bug out bag', 'backpack', '72 hour kit', 'emergency kit', 'pet bag', 'go bags'],
  'plan:contacts': ['phone numbers', 'emergency contacts', 'call family', 'who to call'],
  // app screens
  'screen:settings': ['backup', 'restore', 'export', 'api key', 'version', 'update app', 'erase', 'storage', 'lost phone'],
  'screen:map': ['map', 'where', 'directions', 'offline map', 'evacuation route', 'nearest water', 'pins', 'gps', 'routes'],
  'screen:print': ['print', 'binder', 'paper copy', 'pdf'],
  'screen:print-card': ['wallet card', 'medical card'],
  'screen:household': ['people', 'pets', 'medications', 'add person', 'family', 'dog', 'cat', 'allergies'],
  'screen:weakspots': ['weak spots', 'what are we missing', 'gaps', 'not enough', 'shopping list', 'what to buy'],
  'screen:upkeep': ['chores', 'maintenance', 'test alarms', 'rotate water', 'reminders', 'calendar'],
  'screen:inventory': ['supplies', 'inventory', 'what do we have', 'stock', 'expiring', 'items'],
  'screen:add': ['add item', 'scan barcode', 'photo', 'new item'],
  'screen:dashboard': ['how many days', 'runway', 'how long will we last', 'days left'],
  // local phone cards (matched by words in the name, see localDocs)
  'local:911': ['911', 'call 911', 'emergency', 'help', 'ambulance', 'police', 'fire', 'house fire', 'stroke', 'heart attack', 'chest pain', 'intruder', 'break in', 'overdose', 'dying', 'someone dying'],
  'local:poison': ['poison', 'poisoned', 'poison control', 'swallowed', 'drank bleach', 'drank chemical', 'ate medicine', 'overdose', 'swallowed pills', 'swallowed poison'],
  'local:outage': ['power company', 'report outage', 'downed line', 'power line down', 'dominion', 'electric company', 'when will power come back'],
  'local:hospital': ['hospital', 'er', 'emergency room', 'nearest hospital'],
};

// Screens and tools that exist as routes in js/app.js. Kept as data so the test can check every link.
export const APP_DOCS = [
  { id: 'tool:low', href: '#/tools/low', title: 'Low blood sugar timer', text: 'Times 15 minutes between treating a low and checking again.' },
  { id: 'tool:cpr', href: '#/tools/cpr', title: 'CPR beat', text: 'A steady beat to push to. Call 911 first.' },
  { id: 'tool:water', href: '#/tools/water', title: 'Water treatment calculator', text: 'Bleach drops for your amount of water, and a boil timer.' },
  { id: 'tool:light', href: '#/tools/light', title: 'Light and SOS', text: 'Turn the screen into a white light or an SOS signal.' },
  { id: 'tool:timer', href: '#/tools/timer', title: 'Timer', text: 'A simple countdown timer.' },
  { id: 'screen:tools', href: '#/tools', title: 'Emergency tools', text: 'Low timer, CPR beat, water calculator, light and timer.' },
  { id: 'screen:upkeep', href: '#/upkeep', title: 'Upkeep', text: 'What to test, rotate and recharge, and when.' },
  { id: 'screen:household', href: '#/household', title: 'Household', text: 'People, medications and pets.' },
  { id: 'screen:print', href: '#/print', title: 'Print binder', text: 'Paper backup for when the phone is dead.' },
  { id: 'screen:print-card', href: '#/print/card', title: 'Wallet card', text: 'A small emergency card to print and carry.' },
  { id: 'screen:settings', href: '#/settings', title: 'Settings', text: 'Backup, restore, storage and version.' },
  { id: 'screen:map', href: '#/map', title: 'Map', text: 'Offline map with water, services, routes and your pins.' },
  { id: 'screen:weakspots', href: '#/weakspots', title: 'Weak spots', text: 'What your supplies are missing.' },
  { id: 'screen:dashboard', href: '#/', title: 'Home: days left', text: 'How many days your supplies will last.' },
  { id: 'screen:inventory', href: '#/inventory', title: 'Inventory', text: 'Everything you have, and what expires soon.' },
  { id: 'screen:add', href: '#/add', title: 'Add an item', text: 'Take a photo, scan a barcode or type it in.' },
  { id: 'screen:guides', href: '#/guides', title: 'All guides', text: 'Every guide, by topic.' },
  { id: 'screen:plans', href: '#/plans', title: 'Plans and checklists', text: 'Checklists for storms, outages and leaving home.' },
  { id: 'plan:contacts', href: '#/plans/contacts', title: 'Emergency contacts', text: 'The phone numbers you saved.' },
  { id: 'plan:go', href: '#/plans/go', title: 'Our Go plan', text: 'Where you are going, by which road, and who does what.' },
  { id: 'screen:comms', href: '#/comms', title: 'Comms and radio', text: 'What to listen to, family plan, Meshtastic, ham and GMRS.' },
];

export const SUGGESTIONS = ['low sugar', 'not breathing', 'power out', 'bleach water', 'insulin hot', 'co alarm'];

// How much each kind of result counts. A guide should beat a passing mention in a radio listing.
const TYPE_WEIGHT = { guide: 1, tool: 0.95, plan: 0.82, screen: 0.8, item: 0.8, upkeep: 0.75, local: 0.8, comms: 0.7 };
const TYPE_ORDER = ['guide', 'tool', 'local', 'plan', 'item', 'upkeep', 'comms', 'screen'];
export const TYPE_ICON = { guide: '📖', tool: '⏱️', plan: '📋', screen: '📱', item: '📦', upkeep: '🔁', local: '📍', comms: '📻' };

// ---------- words ----------
const STOP = new Set(('a an the to my is i im in of for and how do does did what we on it its are with can when if have has he hes she shes his her him was be ' +
  'or at me you your there this that our us get got from by as').split(' '));

// "Don't" -> "dont", "Gram's" -> "grams", accents removed. Never changes meaning-bearing words such as "not" and "no".
const fold = (s) => String(s ?? '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/['\u2019\u02bc]/g, '');
const WORD = /[a-z0-9]+(?:\.[0-9]+)*/g; // keeps "162.5" and "8.25" in one piece
export const words = (s) => fold(s).match(WORD) || [];

// A deliberately small stemmer: enough for burn/burns/burned/burning. Only ever compared with other stems.
export function stem(w) {
  if (w.length < 4 || /\d/.test(w)) return w;
  let s = w;
  if (/ies$/.test(s) && s.length > 4) s = `${s.slice(0, -3)}y`;
  else if (/(ss|us|is)$/.test(s)) return s;
  else if (/(x|ch|sh|ss|z)es$/.test(s)) s = s.slice(0, -2);
  else if (/s$/.test(s)) s = s.slice(0, -1);
  const cut = /ing$/.test(s) && s.length > 5 ? 3 : /[^e]ed$/.test(s) && s.length > 4 ? 2 : 0;
  if (cut) {
    s = s.slice(0, -cut);
    if (/([bdgmnprt])\1$/.test(s)) s = s.slice(0, -1); // stopped -> stop
  }
  return s.length > 4 && s.endsWith('e') ? s.slice(0, -1) : s;
}

// Edit distance (insert, delete, replace, swap neighbours), giving up as soon as it passes `max`.
export function editDistance(a, b, max) {
  if (Math.abs(a.length - b.length) > max) return max + 1;
  let prev2 = null;
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    let best = i;
    for (let j = 1; j <= b.length; j++) {
      const same = a[i - 1] === b[j - 1];
      let d = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (same ? 0 : 1));
      if (prev2 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) d = Math.min(d, prev2[j - 2] + 1);
      cur.push(d);
      if (d < best) best = d;
    }
    if (best > max) return max + 1;
    prev2 = prev; prev = cur;
  }
  return prev[b.length];
}
// Short words get no typo help: one changed letter in "burn" or "co" makes a different real word.
const typoBudget = (w) => (/\d/.test(w) || w.length < 5 ? 0 : w.length < 8 ? 1 : 2);

// ---------- documents ----------
// A document: { id, type, title, sub, href, emergency, keywords, headings[], chunks[], phone?, source?, section? }
// `chunks` are the pieces of text a snippet can be picked from.
const doc = (d) => ({ sub: '', href: '', emergency: false, keywords: '', headings: [], chunks: [], ...d, chunks: arr(d.chunks).map(plain).filter(Boolean) });
// A damaged record is skipped, never allowed to stop the rest.
const collect = (list, fn) => {
  const out = [];
  for (const x of arr(list)) {
    if (!isObj(x)) continue;
    try { const r = fn(x); if (r && r.title) out.push(r); } catch { /* skip it */ }
  }
  return out;
};

export function guideDocs(entries, guides) {
  return collect(entries, (g) => {
    if (!SAFE_ID.test(str(g.id))) return null;
    const full = isObj(guides && guides[g.id]) ? guides[g.id] : {};
    const headings = [];
    const chunks = [g.summary];
    for (const b of arr(full.blocks)) {
      if (!isObj(b)) continue;
      if (b.type === 'h') headings.push(plain(b.text));
      else if (b.type === 'figure') chunks.push(b.caption);
      else if (b.type === 'table') for (const r of arr(b.rows)) chunks.push(arr(r).map(plain).join(' · '));
      else if (Array.isArray(b.items)) chunks.push(...b.items);
      else chunks.push(b.text);
    }
    const cat = guideCategory(g.category);
    return doc({
      id: `guide:${g.id}`, type: 'guide', title: plain(g.title), sub: `Guide${cat ? ` · ${cat.label}` : ''}`, icon: cat ? cat.icon : '',
      href: `#/guide/${g.id}`, emergency: g.emergency === true, headings, chunks,
      keywords: `${cat ? `${cat.key} ${cat.label}` : ''} ${arr(g.kinds).map((k) => (KINDS[k] ? KINDS[k].label : '')).join(' ')}`,
    });
  });
}

const checkItems = (list) => arr(list).filter(isObj).flatMap((i) => [i.text, i.note]);

export function planDocs({ scenarioIndex, scenarios, loadout, arrival, gobag }) {
  const out = collect(scenarioIndex, (s) => {
    if (!SAFE_ID.test(str(s.id))) return null;
    const full = isObj(scenarios && scenarios[s.id]) ? scenarios[s.id] : {};
    const phases = arr(full.phases).filter(isObj);
    return doc({
      id: `plan:${s.id}`, type: 'plan', title: plain(s.title), sub: 'Checklist', icon: str(s.icon), href: `#/plans/${s.id}`,
      headings: phases.map((p) => plain(p.title)), chunks: [s.summary, ...phases.flatMap((p) => checkItems(p.items))],
    });
  });
  const add = (id, href, title, summary, groups, headings = []) => out.push(doc({
    id, type: 'plan', title, sub: 'Checklist', href, headings, chunks: [summary, ...groups.flatMap(checkItems)],
  }));
  if (isObj(loadout)) {
    const t = arr(loadout.tiers).filter(isObj);
    add('plan:loadout', '#/plans/loadout', "Pack for Gram's", 'The packing list, most important things first.', t.map((x) => x.fixed), t.map((x) => plain(x.title)));
  }
  if (isObj(arrival)) {
    const s = arr(arrival.sections).filter(isObj);
    add('plan:arrival', '#/plans/arrival', 'When we get there', 'The arrival list.', s.map((x) => x.items), s.map((x) => plain(x.title)));
  }
  // go-bags are per person (#/plans/gobag-<id>); names stay out of the index, so link to the list of them
  if (isObj(gobag)) add('plan:gobag', '#/plans', 'Go-bag checklists', 'One checklist for each person and pet. Open Plans and pick a name.', Object.values(gobag).filter(Array.isArray));
  return out;
}

// Only what the Comms screen itself shows. `section` is the tab of that screen the entry lives on.
export function commsDocs(comms, tree) {
  const out = [];
  if (isObj(comms)) {
    const flagged = arr(comms.unverified).map((u) => fold(`${str(u && u.claim)}`));
    const base = (x, section, tab) => {
      const date = str(x.checkedAt) || str(comms.checkedAt);
      return { type: 'comms', href: '#/comms', section, sub: `Radio · ${tab}${date ? ` · checked ${date}` : ''}` };
    };
    // A weather transmitter whose coverage claim is still unverified is left out, as the print binder does.
    out.push(...collect(comms.noaaWeatherRadio, (w) => (!str(w.callsign) || flagged.some((t) => t.includes(fold(w.callsign))) ? null : doc({
      ...base(w, 'listen', 'Listen'), id: `comms:noaa-${w.callsign}`, title: `Weather radio ${w.callsign}: ${fmtMHz(w.freqMHz)} MHz`,
      keywords: 'noaa weather radio', chunks: [`SAME code ${str(w.sameCode)}. ${str(w.transmitterLocation)}`, w.notes],
    }))));
    out.push(...collect(comms.broadcastEAS, (s) => str(s.call) && doc({
      ...base(s, 'listen', 'Listen'), id: `comms:eas-${s.call}`, title: `${s.call}: ${str(s.freq)} ${str(s.band)}`,
      keywords: 'emergency radio station news', chunks: [s.notes],
    })));
    out.push(...collect(comms.hamNets, (n) => doc({
      ...base(n, 'listen', 'Listen'), id: `comms:net-${str(n.name)}`, title: str(n.name), keywords: 'ham net',
      chunks: [`${str(n.schedule)}. ${fmtMHz(n.freqMHz)} MHz. ${str(n.repeater)}`, n.purpose],
    })));
    out.push(...collect(comms.publicSafety, (p) => str(p.agency) && doc({
      ...base(p, 'listen', 'Listen'), id: `comms:ps-${p.agency}`, title: `Scanner: ${p.agency}`, chunks: [p.monitorable, p.system],
    })));
    out.push(...collect(comms.hamRepeaters, (r) => str(r.callsign) && doc({
      ...base(r, 'ham', 'Ham'), id: `comms:rep-${r.callsign}-${r.outputMHz}`, title: `Repeater ${r.callsign}: ${fmtMHz(r.outputMHz)} MHz`,
      keywords: 'ham repeater', chunks: [`${str(r.mode)}. ${r.toneHz ? `Tone ${r.toneHz} Hz. ` : ''}${str(r.location)}`, r.sponsor],
    })));
    out.push(...collect(comms.hamOrganizations, (o) => str(o.name) && doc({
      ...base(o, 'ham', 'Ham'), id: `comms:org-${o.name}`, title: str(o.name), keywords: 'ham club', chunks: [o.notes],
    })));
    const list = (id, title, section, tab, rows, lines, keywords) => {
      if (rows.length) out.push(doc({ ...base(rows[0], section, tab), id, title, keywords, chunks: lines }));
    };
    const simplex = simplexShown(arr(comms.simplexStandards).filter(isObj));
    list('comms:simplex', 'Ham simplex frequencies', 'ham', 'Ham', simplex, simplex.map((s) => `${fmtMHz(s.freqMHz)} MHz. ${str(s.use)}`), 'radio to radio');
    const ch = arr(comms.frsGmrsChannels).filter((c) => isObj(c) && c.channel != null);
    list('comms:frsgmrs', 'FRS and GMRS channel list', 'gmrs', 'GMRS/FRS', ch, ch.map((c) => `Channel ${c.channel}: ${fmtMHz(c.freqMHz)} MHz. FRS ${str(c.frsWatts)}, GMRS ${str(c.gmrsWatts)}`), 'walkie talkie');
    const murs = arr(comms.murs).filter((c) => isObj(c) && c.channel != null);
    list('comms:murs', 'MURS channel list', 'gmrs', 'GMRS/FRS', murs, murs.map((c) => `Channel ${c.channel}: ${fmtMHz(c.freqMHz)} MHz`), '');
  }
  if (isObj(tree) && isObj(tree.nodes)) {
    const fixes = Object.values(tree.nodes).filter((n) => isObj(n) && isObj(n.fix)).map((n) => n.fix);
    if (fixes.length) {
      out.push(doc({
        id: 'comms:mesh-troubleshoot', type: 'comms', title: 'Meshtastic troubleshooter', sub: 'Radio · Mesh · tap Troubleshoot', href: '#/comms', section: 'mesh',
        keywords: 'mesh radio not working wont connect fix', headings: fixes.map((f) => plain(f.title)), chunks: ['Step by step help when a Meshtastic radio will not work.', ...fixes.flatMap((f) => arr(f.steps))],
      }));
    }
  }
  return out;
}

// Verified local facts. They have no screen of their own, so a result shows the fact itself with its source and date.
export function localDocs(local) {
  if (!isObj(local)) return [];
  const base = (x) => ({ type: 'local', card: true, source: safeUrl(x.source), checkedAt: str(x.checkedAt) || str(local.checkedAt) });
  const aliasOf = (n) => (/^911\b/.test(n) ? 'local:911' : /poison/i.test(n) ? 'local:poison' : /report outage/i.test(n) ? 'local:outage' : /hospital|medical center|emergency center/i.test(n) ? 'local:hospital' : '');
  const facts = (list, idKey, titleOf, chunksOf, guide) => collect(list, (x) => titleOf(x) && doc({
    ...base(x), id: `local:${idKey}-${titleOf(x)}`, title: titleOf(x), sub: 'Local info', chunks: chunksOf(x), guide,
  }));
  return [
    ...collect(local.emergencyContacts, (c) => str(c.name) && doc({
      ...base(c), id: `local:contact-${c.name}`, alias: aliasOf(str(c.name)), title: str(c.name), sub: 'Phone number', icon: '📞',
      phone: str(c.phone), tel: str(c.phone) ? telHref(str(c.phone)) : '', keywords: 'phone number call', chunks: [c.purpose],
    })),
    ...facts(local.shelters, 'shelter', (s) => str(s.name), (s) => [s.address, s.notes], 'hazard-evacuation'),
    ...facts(local.nuclearPlants, 'plant', (p) => str(p.name), (p) => [p.notes], 'hazard-nuclear'),
    ...facts([local.potassiumIodide], 'ki', (k) => (str(k.summary) ? 'Potassium iodide (KI) in Virginia' : ''), (k) => [k.summary, k.virginiaDistribution], 'hazard-nuclear'),
    ...facts([local.waterUtility], 'water', (w) => (str(w.provider) ? `Your water: ${str(w.provider)}` : ''), (w) => [w.boilAdvisoryInfo, w.sourceWater, w.treatmentPlant, w.notes], 'hazard-boil-advisory'),
    ...facts(local.hazards, 'hazard', (h) => (str(h.hazard) ? `${str(h.hazard)} in Henrico` : ''), (h) => [h.localNotes], ''),
    ...facts(local.alerts, 'alert', (a) => str(a.name), (a) => [a.notes], ''),
  ];
}

// `custom`: chores the household added itself.
export function upkeepDocs(upkeep, custom) {
  return collect([...arr(isObj(upkeep) && upkeep.tasks), ...arr(custom)], (t) => doc({
    id: `upkeep:${str(t.id) || str(t.title)}`, type: 'upkeep', title: plain(t.title), sub: 'Upkeep chore', icon: str(t.icon), href: '#/upkeep',
    chunks: [t.detail, t.says, ...(Array.isArray(t.how) ? t.how : [t.how]), isObj(t.warning) ? t.warning.text : ''],
  }));
}

export function itemDocs(items) {
  return collect(items, (i) => {
    const cat = categoryByKey(i.category);
    const kind = KINDS[i.kind];
    if (!str(i.id)) return null;
    const line = [fmtQty(i.qty, i.unit), str(i.location), i.expires ? `expires ${fmtDate(i.expires)}` : ''].filter(Boolean).join(' · ');
    return doc({
      id: `item:${i.id}`, type: 'item', title: str(i.name) || 'Unnamed item', sub: `Your supplies${cat ? ` · ${cat.label}` : ''}`, icon: cat ? cat.icon : '',
      href: `#/item/${encodeURIComponent(i.id)}`, keywords: `${str(i.brand)} ${kind ? kind.label : ''} ${cat ? cat.label : ''}`, chunks: [line, i.notes],
    });
  });
}

// `data`: { guideIndex, guides{}, scenarioIndex, scenarios{}, loadout, arrival, gobag, comms, meshTree, local, upkeep, customChores, items }.
// Anything missing or damaged is simply left out.
export function docsFromData(data) {
  const d = isObj(data) ? data : {};
  const safe = (fn) => { try { return fn(); } catch { return []; } };
  return [
    ...safe(() => guideDocs(isObj(d.guideIndex) ? d.guideIndex.guides : [], d.guides)),
    ...APP_DOCS.map((a) => doc({ ...a, type: a.id.split(':')[0], sub: a.id.startsWith('tool:') ? 'Tool' : a.id.startsWith('plan:') ? 'Plans' : 'App screen', chunks: [a.text] })),
    ...safe(() => planDocs(d)),
    ...safe(() => localDocs(d.local)),
    ...safe(() => upkeepDocs(d.upkeep, d.customChores)),
    ...safe(() => commsDocs(d.comms, d.meshTree)),
    ...safe(() => itemDocs(d.items)),
  ];
}

// ---------- index ----------
const FIELD = { title: 12, keywords: 5, alias: 5, summary: 4, heading: 3, body: 1 };

export function buildIndex(docs) {
  const postings = new Map(); // word -> Map(doc number -> weight)
  const aliasPhrases = []; // [doc number, [words]]
  docs.forEach((d, n) => {
    const seen = new Map(); // word -> [best field weight, times seen]
    const add = (text, w) => {
      for (const t of words(text)) {
        const s = seen.get(t);
        if (!s) seen.set(t, [w, 1]);
        else { if (w > s[0]) s[0] = w; s[1] += 1; }
      }
    };
    add(d.title, FIELD.title);
    add(d.keywords, FIELD.keywords);
    for (const h of d.headings) add(h, FIELD.heading);
    d.chunks.forEach((c, i) => add(c, i === 0 ? FIELD.summary : FIELD.body));
    for (const phrase of ALIASES[d.alias || d.id] || []) {
      add(phrase, FIELD.alias);
      const p = words(phrase);
      const core = p.filter((w) => !STOP.has(w));
      aliasPhrases.push([n, core.length ? core : p]);
    }
    for (const [t, [w, tf]] of seen) {
      let m = postings.get(t);
      if (!m) postings.set(t, m = new Map());
      m.set(n, w + (1.5 * tf) / (tf + 3)); // repeats help a little, with a ceiling
    }
  });
  const vocab = [...postings.keys()].sort();
  const stems = new Map();
  for (const t of vocab) {
    const s = stem(t);
    const l = stems.get(s);
    if (l) l.push(t); else stems.set(s, [t]);
  }
  return { docs, postings, vocab, stems, aliasPhrases };
}

function lowerBound(list, x) {
  let lo = 0; let hi = list.length;
  while (lo < hi) { const m = (lo + hi) >> 1; if (list[m] < x) lo = m + 1; else hi = m; }
  return lo;
}

// Every indexed word that a typed word could mean, with how sure we are (1 = exactly it).
function expand(index, w, isLast) {
  const hits = new Map();
  const put = (t, q) => { if (!(hits.get(t) >= q)) hits.set(t, q); };
  if (index.postings.has(w)) put(w, 1);
  for (const t of index.stems.get(stem(w)) || []) put(t, 0.92);
  // The start of a longer word. Two letters only while still being typed, and only if they are not a word already ("co").
  if (w.length >= 3 || (w.length === 2 && isLast && !hits.size)) {
    for (let i = lowerBound(index.vocab, w); i < index.vocab.length && index.vocab[i].startsWith(w); i++) {
      put(index.vocab[i], 0.45 + 0.4 * (w.length / index.vocab[i].length));
    }
  }
  const budget = typoBudget(w);
  if (!hits.size && budget) {
    let best = budget;
    let found = [];
    for (const t of index.vocab) {
      if (t.length < 4 || /\d/.test(t)) continue;
      // a wrong first letter is rare: allow it only as a single slip in a longer word
      const max = t[0] === w[0] ? best : w.length >= 6 ? Math.min(best, 1) : 0;
      if (!max) continue;
      const d = editDistance(w, t, max);
      if (d > max) continue;
      if (d < best) { best = d; found = []; }
      found.push(t);
    }
    for (const t of found) put(t, best === 1 ? 0.7 : 0.5);
  }
  return hits;
}

// Returns { results: [{ doc, score, snippet }], total, terms }. `terms` is the set of words to highlight.
export function search(index, query, { limit = 30 } = {}) {
  const all = [...new Set(words(String(query ?? '').slice(0, 200)))].slice(0, 12);
  const core = all.filter((w) => !STOP.has(w));
  const none = { results: [], total: 0, terms: new Set() };
  if (!core.length || !index) return none; // nothing typed yet, or only filler such as "the"

  const N = index.docs.length;
  const expansions = core.map((w) => expand(index, w, w === all[all.length - 1]));
  const score = new Float64Array(N);
  const matched = new Float64Array(N);
  let weightSum = 0;
  const idfs = expansions.map((hits) => {
    const per = new Map(); // doc -> best score for this typed word
    for (const [t, q] of hits) for (const [n, w] of index.postings.get(t)) { const s = q * w; if (!(per.get(n) >= s)) per.set(n, s); }
    const idf = Math.log(1 + N / (1 + per.size));
    weightSum += idf;
    for (const [n, s] of per) { score[n] += idf * s; matched[n] += idf; }
    return idf;
  });
  if (!weightSum) return none;

  // everyday phrases: every word of the phrase must have been typed (or nearly)
  const phrase = new Float64Array(N);
  const known = new Set(); // documents matched by a whole phrase of two words or more
  for (const [n, p] of index.aliasPhrases) {
    let quality = 0;
    const used = new Set();
    for (const w of p) {
      let best = 0; let who = -1;
      expansions.forEach((h, i) => { const q = h.get(w) || 0; if (q > best) { best = q; who = i; } });
      if (!best) { quality = 0; break; }
      quality += best; used.add(who);
    }
    if (!quality) continue;
    let covered = 0;
    for (const i of used) covered += idfs[i];
    const share = covered / weightSum;
    const s = 55 * (quality / p.length) * share * share * (used.size > 1 ? 1.15 : 1);
    if (s > phrase[n]) phrase[n] = s;
    if (used.size > 1) known.add(index.docs[n]);
  }

  const found = [];
  for (let n = 0; n < N; n++) {
    if (!score[n]) continue;
    const d = index.docs[n];
    const share = matched[n] / weightSum;
    const s = (score[n] * share * share + phrase[n]) * (TYPE_WEIGHT[d.type] || 0.7) * (d.emergency ? 1.08 : 1);
    found.push({ doc: d, score: s });
  }
  const rank = (d) => (d.emergency ? -1 : TYPE_ORDER.indexOf(d.type));
  found.sort((a, b) => b.score - a.score || rank(a.doc) - rank(b.doc) || a.doc.title.localeCompare(b.doc.title));
  const floor = found.length ? found[0].score * 0.06 : 0; // drop passing mentions
  const kept = found.filter((f) => f.score >= floor);

  const terms = new Set();
  const weights = new Map();
  expansions.forEach((h, i) => { for (const [t, q] of h) { terms.add(t); weights.set(t, Math.max(weights.get(t) || 0, q * idfs[i])); } });
  // For a known phrase ("not breathing") the summary says what to do; a stray sentence with the same words might not.
  const results = kept.slice(0, limit).map((f) => ({ ...f, snippet: snippetFor(f.doc, known.has(f.doc) ? new Map() : weights) }));
  return { results, total: kept.length, terms };
}

// ---------- snippets and highlighting ----------
// Sentences, split without a lookbehind (older iPhones reject the whole file if one is present).
const sentences = (t) => t.match(/.+?(?:[.!?](?=\s+[A-Z0-9"“(])|$)/gs) || [t];

// The sentence that best matches. It always starts at the START of a sentence: starting in the middle could
// turn "Do not give insulin" into "give insulin". A long one is cut at the end, with a "…".
export function snippetFor(d, weights, max = 200) {
  let best = d.chunks[0] || '';
  let bestScore = 0;
  const wanted = [...weights];
  // Leave the summary only for a sentence that explains a word the title and summary do not already show.
  const shown = new Set(words(`${d.title} ${best}`).map(stem));
  const fresh = new Set(wanted.map(([t]) => t).filter((t) => !shown.has(stem(t))));
  d.chunks.forEach((chunk, i) => {
    const low = fold(chunk);
    if (!wanted.some(([t]) => low.includes(t))) return;
    const list = i === 0 ? [chunk] : sentences(chunk);
    for (const s of list) {
      const has = new Set(words(s));
      let sc = 0;
      let news = i === 0;
      for (const [t, w] of wanted) if (has.has(t)) { sc += w; if (fresh.has(t)) news = true; }
      if (!news) continue;
      if (i === 0) sc *= 1.3; // the summary is written to be read on its own
      if (sc > bestScore + 1e-9) { bestScore = sc; best = s; }
    }
  });
  best = best.trim();
  if (best.length <= max) return best;
  const cut = best.slice(0, max);
  return `${cut.slice(0, Math.max(cut.lastIndexOf(' '), max - 30)).replace(/[\s,;:.]+$/, '')}…`;
}

// Marks matching words. Works on the raw text and escapes every piece on its own, so nothing in the text
// (an item called "<img onerror=...>") can become HTML, and "&amp;" can never be split by a <mark>.
export function highlight(text, terms) {
  const raw = String(text ?? '');
  let out = '';
  let last = 0;
  for (const m of raw.matchAll(/[\p{L}\p{N}\p{M}]+(?:['\u2019.][\p{L}\p{N}\p{M}]+)*/gu)) {
    if (!words(m[0]).some((w) => terms.has(w) && !STOP.has(w))) continue;
    out += `${esc(raw.slice(last, m.index))}<mark>${esc(m[0])}</mark>`;
    last = m.index + m[0].length;
  }
  return out + esc(raw.slice(last));
}
