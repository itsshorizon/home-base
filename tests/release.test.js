// Release checklist, checked by a machine: versions match, and every file the app needs is saved offline.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const read = (f) => readFileSync(path.join(ROOT, f), 'utf8');
const sw = read('sw.js');
const PRECACHE = [...sw.slice(sw.indexOf('const PRECACHE'), sw.indexOf('];')).matchAll(/^\s*'([^']+)',/gm)].map((m) => decodeURIComponent(m[1]));

function walk(dir) {
  return readdirSync(path.join(ROOT, dir), { withFileTypes: true }).flatMap((e) => {
    const p = `${dir}/${e.name}`;
    return e.isDirectory() ? walk(p) : [p];
  });
}

test('version string matches in sw.js, js/app.js and version.json', () => {
  const { version } = JSON.parse(read('version.json'));
  assert.equal(/CACHE_NAME = 'hb-([^']+)'/.exec(sw)[1], version);
  assert.equal(/BUILD_ID = '([^']+)'/.exec(read('js/app.js'))[1], version);
});

test('every precached file exists (one missing file stops the whole app installing)', () => {
  assert.ok(PRECACHE.length > 50);
  assert.deepEqual(PRECACHE.filter((f) => !existsSync(path.join(ROOT, f))), []);
  assert.deepEqual(PRECACHE.filter((f, i) => PRECACHE.indexOf(f) !== i), [], 'no duplicates: addAll rejects them');
});

test('every app file is precached, so nothing is missing offline', () => {
  const skip = (f) => f.endsWith('.pmtiles') // saved on demand by js/mapcache.js
    || f.endsWith('.md') || f.endsWith('.DS_Store');
  const files = ['js', 'css', 'data', 'img', 'icons', 'vendor'].flatMap(walk).filter((f) => !skip(f));
  assert.deepEqual(files.filter((f) => !PRECACHE.includes(f)), []);
});

test('the page may only talk to this site, Anthropic and Open Food Facts', () => {
  const csp = /http-equiv="Content-Security-Policy" content="([^"]+)"/.exec(read('index.html'))[1];
  const connect = csp.split(';').map((s) => s.trim()).find((s) => s.startsWith('connect-src'));
  assert.equal(connect, "connect-src 'self' blob: https://api.anthropic.com https://world.openfoodfacts.org");
  assert.match(csp, /script-src 'self'(;|$)/);
});
