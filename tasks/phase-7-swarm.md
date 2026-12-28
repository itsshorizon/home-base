# Phase 7: safer numbers, safer backups, emergency tools (v0.8.0)

Read `CLAUDE.md` first: its invariants bind every workstream. Baseline: 223 tests pass.

Several agents work in the SAME checkout at once. Rules:
- Edit only the files your workstream owns. Need a change elsewhere? Report it, don't make it.
- Never edit `sw.js`, `js/app.js`, `index.html`, `css/app.css`, `js/views/more.js` or `version.json`. Routes, menu rows and precache entries already exist.
- No git commands that change state (no commit, stash, checkout, reset).
- A dev server is already running at http://localhost:8790. Don't stop it. Playwright is preinstalled: `require('playwright')`.
- Pure logic goes in `js/<name>.js` (no DOM, no storage, `now` passed in) with tests in `tests/`. The view stays thin.
- Load your CSS from your view the same way `js/views/comms.js` loads `css/comms.css`. Reuse existing classes and CSS variables.
- All text from data or the user goes through `esc()`. Clean up timers, listeners, audio and wake locks in `destroy()`.
- Look at your screens at 375x812 before you say you are done. Tap targets are at least 44px. No sideways scrolling.
- UI words: plain, short sentences, no em dashes.

## A. Runway honesty (`js/runway.js`, `js/views/dashboard.js`, `tests/runway.test.js`)
1. Expiring stock is counted as if it lasts forever. 10 vials expiring in 5 days show 250 days of insulin.
   Use soonest-expiring first and drop whatever is left at its date. An item is usable through its expiry date.
2. With the power out, the heat limit uses the LONGEST room-temperature life of any insulin held, so one Tresiba pen (56 d)
   makes 9 Humalog vials (28 d) look good for 56 days. Each item must be limited by its own type.
   For opened insulin with `openedAt`, its in-use clock started then. Keep the "keeping insulin cool" switch working.
3. Say plainly on the bar when waste limits the number ("6 of 10 vials expire before you would use them").
4. The shopping list must still be correct when days come from this new math.

## B. Backup and restore (`js/db.js`, `js/backup.js`, `js/views/settings.js`, `tests/backup.test.js`)
1. DATA LOSS BUG: restoring a file with one bad record (no `id`) fails AFTER clearing the store. Two items became zero.
   Validate everything first, and abort the transaction on any error, so a failed restore changes nothing.
2. Before replacing, show what is in the file against what is on the phone (counts and backup date).
3. Before replacing, keep an automatic copy of the current data so one restore can be undone. It must survive a reload.
   `js/db.js` is yours; a DB version bump must upgrade v2 data cleanly. The copy must not include the API key.
4. Optional photos in the backup, only if it stays simple. Old backup files must still restore.

## C. Upkeep (`js/upkeep.js`, `js/views/upkeep.js`, `css/upkeep.css`, `data/upkeep.json`, `tests/upkeep.test.js`)
Recurring chores that keep supplies working: test smoke/CO alarms, rotate stored water, recharge power banks, run the generator,
check the go bag, check glucagon and insulin dates, print a fresh binder. Each interval cites a `source` URL and `checkedAt`,
or is labelled as our own suggestion. Show overdue, due soon, later. "Done today" with undo. Custom interval, hide, add your own.
Store state in one settings key, `upkeep`, through `saveSettings` (it is backed up automatically).
Export `upkeepSummary(tasks, state, items, now)` returning `{ overdue, soon }` for the dashboard.
"Add to calendar" makes an `.ics` file on the device (RFC 5545: CRLF, escaping, 75-octet folding, stable UIDs) with recurring
chores and item expiry reminders. Medical item names are private: ask before including item names, default to off.

## D. Emergency tools (`js/tools.js`, `js/views/tools.js`, `css/tools.css`, `tests/tools.test.js`)
`#/tools` is a menu; `#/tools/<id>` is a tool.
- `low`: 15-15 low blood sugar timer. Must agree with `data/guides/t1d-hypo.json` and link to it. Never calculates insulin.
- `cpr`: 110 per minute beat (guideline 100 to 120), sound, flash and vibration. Prominent "Call 911 first". Links to the CPR guide.
- `water`: bleach calculator reusing the one in `js/guides.js`, plus a boil timer with the CDC times.
- `light`: full white screen and an SOS flash. Flash at a rate below 3 per second (WCAG 2.3.1).
- `timer`: general timer.
Timers store their END TIME so they stay right after the screen sleeps or the app reloads. Use a wake lock where supported.
Be honest in the UI: a web app cannot reliably sound an alarm when it is closed or the phone is locked.

## E. Search everything (`js/search.js`, `js/views/search.js`, `css/search.css`, `tests/search.test.js`)
`#/search?q=`: one offline box over inventory, guide full text, plans, comms entries, upkeep chores and app screens.
Rank title over body, tolerate a small typo, and add everyday synonyms ("low sugar" finds hypoglycemia, "power out" finds the outage guide).
Snippet with the match highlighted, safely escaped. Emergency guides first on a tie. Under 100 ms per keystroke on a phone.
Do not index medication or diabetes plan details from the people store.

## F. Content audit (read-only, report only)
Check safety-critical claims in `data/guides/*.json`, `data/plans/**`, `js/categories.js` against the sources they cite.
