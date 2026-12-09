'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { capture } = require('./flag-off-supply');

const GOLDEN = path.join(__dirname, 'golden', 'flag-off-supply.txt');
const SIGN = path.join(__dirname, 'golden', 'sign-snapshots.txt');
const SIGN_SHA = 'f49bdcc275cff898cb41bc63320b2a7634c707217c89b98ce4c68a377bb04a3f';
const REBASE =
  'a later PR that changes the figures must re-baseline the golden file explicitly and say so in its PR';
const SECTIONS = [
  'balances',
  'statementLines',
  'bookedStatement',
  'mustakhlas',
  'projectDue',
  'projectCost',
  'projectCsv',
  'entriesCsv',
  'custodyCsv',
  'summaryCsv',
  'overviewHtml',
  'cardHtml',
];

test('FO1 capture equals the golden file byte for byte', () => {
  const actual = capture();
  const expected = fs.readFileSync(GOLDEN, 'utf8');
  assert.equal(actual, expected, REBASE);
});

test('FO2 two captures match and the golden file has no host time or version', () => {
  assert.equal(capture(), capture());
  const text = fs.readFileSync(GOLDEN, 'utf8');
  assert.equal(text.endsWith('\n'), true);
  assert.equal(/aj-p0-v/.test(text), false);
  assert.equal(/\d{13}/.test(text), false);
});

test('FO3 the twelve section headers are present, in order, each with a line', () => {
  const text = capture();
  let from = 0;
  for (const name of SECTIONS) {
    const header = '# ' + name + '\n';
    const at = text.indexOf(header, from);
    assert.ok(at === from, name);
    const line = text.slice(at + header.length).split('\n', 1)[0];
    assert.ok(line.length > 0, name);
    from = at + header.length + line.length + 1;
  }
});

test('FO4 sign-snapshots.txt sha256 is unchanged', () => {
  const hash = crypto.createHash('sha256').update(fs.readFileSync(SIGN)).digest('hex');
  assert.equal(hash, SIGN_SHA);
});
