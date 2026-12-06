'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const PATTERNS = [
  /(?<!Math\.)\bsign\(/,
  /\browSign\(/,
  /isReversal\s*\?\s*-1/,
  /isReversal[^;]{0,12}\?\s*\(?-?\d/,
];

/**
 * @param {string} line
 */
function isDefinition(line) {
  const trimmed = line.trimStart();
  return trimmed.startsWith('function effect(') || trimmed.startsWith('function moveSign(');
}

/**
 * @param {string} text
 */
function scanText(text) {
  const lines = String(text).split('\n');
  /** @type {{ line: number, text: string }[]} */
  const hits = [];
  let exempt = 0;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (!PATTERNS.some(pattern => pattern.test(line))) continue;
    if (isDefinition(line)) {
      exempt += 1;
      continue;
    }
    hits.push({ line: i + 1, text: line });
  }
  return { hits, exempt };
}

function scanPublic() {
  const dir = path.join(__dirname, '../public');
  const names = fs.readdirSync(dir).filter(name => name.endsWith('.js')).sort();
  /** @type {string[]} */
  const hits = [];
  let exempt = 0;
  for (const name of names) {
    const found = scanText(fs.readFileSync(path.join(dir, name), 'utf8'));
    exempt += found.exempt;
    for (const hit of found.hits) hits.push(name + ':' + hit.line);
  }
  return { hits, exempt };
}

test('public scripts keep the sign only on the two definitions', () => {
  const found = scanPublic();
  assert.equal(found.exempt, 2);
  assert.deepEqual(found.hits, []);
});

test('L.sign(e) fails the guard', () => {
  const found = scanText('const n = L.sign(e);\n');
  assert.equal(found.exempt, 0);
  assert.equal(found.hits.length, 1);
});

test('Ledger.sign(x) fails the guard', () => {
  const found = scanText('Ledger.sign(x)\n');
  assert.equal(found.exempt, 0);
  assert.equal(found.hits.length, 1);
});

test('Math.sign(x) passes the guard', () => {
  const found = scanText('const n = Math.sign(x);\n');
  assert.equal(found.exempt, 0);
  assert.deepEqual(found.hits, []);
});

test('rowSign( fails the guard', () => {
  const found = scanText('const n = rowSign(row);\n');
  assert.equal(found.hits.length, 1);
});

test('isReversal ? -1 fails the guard', () => {
  const found = scanText('const s = row.isReversal ? -1 : 1;\n');
  assert.equal(found.hits.length, 1);
});

test('the fourth pattern fails the guard', () => {
  const spaced = scanText('const s = !x.isReversal ? 1 : -1;\n');
  const tight = scanText('const s = x.isReversal?1:-1;\n');
  assert.equal(spaced.hits.length, 1);
  assert.equal(tight.hits.length, 1);
});

test('the two definition lines are exempt and the count is 2', () => {
  const text = [
    'function effect(e) { return (e.isReversal ? -1 : 1) * (TYPE_SIGN.get(String(e.entryType)) ?? 1); }',
    'function moveSign(m) { return m && m.isReversal ? -1 : 1; }',
    'const ok = Math.sign(x);',
  ].join('\n');
  const found = scanText(text);
  assert.equal(found.exempt, 2);
  assert.deepEqual(found.hits, []);
});
