// W2: HTML-escape and Baghdad-zone copies in public/ are counted. A new copy fails here.
// The canonical escape is public/dom-safe.js. Every other file that writes the entity
// '&amp;' as a literal is a copy, and each copy must be named below with its kind.
// When a copy is deleted, delete its line here in the same change. The list only shrinks.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const DomSafe = require('../public/dom-safe.js');

const PUBLIC_DIR = path.join(__dirname, '../public');
const HOME = 'dom-safe.js';

/** @typedef {'full' | 'weak'} CopyKind */
/** @typedef {{ formatters: number, zoned: number }} ZoneCount */

/**
 * Copies that still exist. `full` writes '&#39;' for the apostrophe; `weak` does not.
 * Left for a later W2 step because material-supply slices edit these files, except
 * receipt-photo.js, whose copy is full and whose tests load it without DomSafe.
 * @type {Readonly<Record<string, CopyKind>>}
 */
const COPIES = {
  'accounts-payment.js': 'weak',
  'accounts-statement.js': 'weak',
  'accounts-view.js': 'weak',
  'accounts-work.js': 'weak',
  'receipt-photo.js': 'full',
  'render.js': 'full',
  'sync-status.js': 'full',
  'supply-ui.js': 'full',
};

/**
 * Where a clock is read in a named zone. session.js builds the day, ledger.js builds
 * the stamp and the time, render.js formatSyncTime uses the phone's own zone.
 * @type {Readonly<Record<string, ZoneCount>>}
 */
const ZONES = {
  'ledger.js': { formatters: 2, zoned: 2 },
  'render.js': { formatters: 2, zoned: 0 },
  'session.js': { formatters: 1, zoned: 1 },
};

const ENTITY = /['"`]&amp;['"`]/;
const APOS = /&#39;/;
const FORMATTER = /new Intl\.DateTimeFormat\(/g;
const ZONE_KEY = /timeZone\s*:\s*(['"`])([^'"`]*)\1/g;

/**
 * @param {Readonly<Record<string, string>>} files file name to source text
 * @returns {Record<string, CopyKind>}
 */
function escapeCopies(files) {
  /** @type {Record<string, CopyKind>} */
  const found = {};
  for (const name of Object.keys(files).sort()) {
    if (name === HOME || !ENTITY.test(files[name])) continue;
    found[name] = APOS.test(files[name]) ? 'full' : 'weak';
  }
  return found;
}

/**
 * @param {Readonly<Record<string, string>>} files file name to source text
 * @returns {{ counts: Record<string, ZoneCount>, zones: string[] }}
 */
function zoneSites(files) {
  /** @type {Record<string, ZoneCount>} */
  const counts = {};
  /** @type {string[]} */
  const zones = [];
  for (const name of Object.keys(files).sort()) {
    const text = files[name];
    const formatters = (text.match(FORMATTER) || []).length;
    const keys = Array.from(text.matchAll(ZONE_KEY));
    if (!formatters && !keys.length) continue;
    counts[name] = { formatters, zoned: keys.length };
    for (const key of keys) zones.push(name + ':' + key[2]);
  }
  return { counts, zones };
}

/** @returns {Record<string, string>} */
function publicSources() {
  /** @type {Record<string, string>} */
  const files = {};
  for (const name of fs.readdirSync(PUBLIC_DIR).filter(entry => entry.endsWith('.js')).sort()) {
    files[name] = fs.readFileSync(path.join(PUBLIC_DIR, name), 'utf8');
  }
  return files;
}

test('E1 the escape copies in public/ are exactly the named ones', () => {
  assert.deepEqual(
    escapeCopies(publicSources()),
    COPIES,
    'A file writes the HTML entity "&amp;" outside public/dom-safe.js. Call DomSafe.escapeHtml instead. If a named copy was removed, remove it from COPIES in the same change.',
  );
});

test('E2 the canonical escape stays complete and stays in dom-safe.js', () => {
  const home = publicSources()[HOME];
  assert.match(home, ENTITY, 'dom-safe.js must define the escape');
  assert.match(home, APOS, 'dom-safe.js must escape the apostrophe as &#39;');
  assert.equal(DomSafe.escapeHtml("O'Brien <b> & \"q\""), 'O&#39;Brien &lt;b&gt; &amp; &quot;q&quot;');
});

test('E3 the detector sees a new copy, a weak copy and a removed copy', () => {
  const weak = "function e(s) { return s.replace(/&/g, '&amp;').replace(/</g, '&lt;'); }";
  const full = "const m = { '&': '&amp;', \"'\": '&#39;' };";
  assert.deepEqual(escapeCopies({ 'a.js': weak, 'b.js': full, 'c.js': 'const x = 1;', [HOME]: full }), { 'a.js': 'weak', 'b.js': 'full' });
  assert.deepEqual(escapeCopies({ 'a.js': 'const x = 1;' }), {});
  assert.deepEqual(escapeCopies({ 'a.js': 'return "&amp;"' }), { 'a.js': 'weak' });
});

test('E4 every named zone is Asia/Baghdad and no new clock reader appears', () => {
  const seen = zoneSites(publicSources());
  assert.deepEqual(
    seen.counts,
    ZONES,
    'A new Intl.DateTimeFormat or timeZone appeared in public/. Baghdad time has one decision per site; add the site here only with Ameer\'s go.',
  );
  assert.deepEqual(
    seen.zones.map(entry => entry.split(':').slice(1).join(':')),
    ['Asia/Baghdad', 'Asia/Baghdad', 'Asia/Baghdad'],
    'Every timeZone in public/ must be Asia/Baghdad',
  );
});

test('E5 render.js formatSyncTime is the only formatter with no zone', () => {
  const seen = zoneSites(publicSources()).counts;
  const unzoned = Object.keys(seen).filter(name => seen[name].formatters > seen[name].zoned);
  assert.deepEqual(unzoned, ['render.js'], 'formatSyncTime follows the phone zone; changing that is a behaviour change for Ameer to decide');
});

test('E6 the zone detector counts formatters and zones', () => {
  const text = "new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Baghdad' }); new Intl.DateTimeFormat('ar', {});";
  assert.deepEqual(zoneSites({ 'x.js': text }), { counts: { 'x.js': { formatters: 2, zoned: 1 } }, zones: ['x.js:Asia/Baghdad'] });
  assert.deepEqual(zoneSites({ 'x.js': "timeZone: 'Asia/Dubai'" }).zones, ['x.js:Asia/Dubai']);
  assert.deepEqual(zoneSites({ 'x.js': 'const y = 1;' }), { counts: {}, zones: [] });
});
