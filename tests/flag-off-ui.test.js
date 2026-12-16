'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { capture } = require('./flag-off-ui');

const GOLDEN = path.join(__dirname, 'golden', 'flag-off-ui.txt');
const SUPPLY_GOLDEN = path.join(__dirname, 'golden', 'flag-off-supply.txt');
const GOLDEN_SHA = '437a0531cd816ed0f920d2a825271819858858806bcd178f1f2f517d5c0d2e68';
const SUPPLY_SHA = '33683512f757552b0a33063ae7f2658a52012da5772c12cc30f66bc8bbfcc3f8';
const REBASE = 'a later PR that changes a flag-off screen must re-baseline tests/golden/flag-off-ui.txt and say so';
const SECTIONS = [
  'overviewHtml',
  'cardHtml',
  'statementCardHtml',
  'mustakhlasHtml',
  'agreementDetail',
  'purchaseForm',
  'vendorReturn',
  'purchaseDetail',
  'rejected',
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

test('FO3 the nine screen headers are present, in order, each with a body', () => {
  const text = capture();
  let from = 0;
  for (const name of SECTIONS) {
    const header = '# ' + name + '\n';
    const at = text.indexOf(header, from);
    assert.ok(at === from || at > from, name);
    const next = text.indexOf('\n# ', at + 1);
    const body = text.slice(at + header.length, next === -1 ? text.length : next);
    assert.ok(body.trim().length > 0, name);
    from = at + header.length;
  }
  assert.equal(text.startsWith('# ' + SECTIONS[0] + '\n'), true);
});

test('FO4 flag-off-ui.txt sha256 is pinned and the supply golden is untouched', () => {
  const hash = crypto.createHash('sha256').update(fs.readFileSync(GOLDEN)).digest('hex');
  assert.equal(hash, GOLDEN_SHA);
  const supply = crypto.createHash('sha256').update(fs.readFileSync(SUPPLY_GOLDEN)).digest('hex');
  assert.equal(supply, SUPPLY_SHA);
});

test('FO5 the contractor measure block is in the golden and the vendor-return screen is the flag-off card', () => {
  const text = fs.readFileSync(GOLDEN, 'utf8');
  const measure = text.split('# agreementDetail\n')[1].split('\n# ')[0];
  assert.match(measure, /id="cw-qty"/);
  assert.match(measure, /تسجيل عمل منجز/);
  const vendor = text.split('# vendorReturn\n')[1].split('\n# ')[0];
  assert.match(vendor, /القيد غير متاح/);
});

test('FO6 flag-off capture has no S6b-2 card node or text', () => {
  const text = capture();
  assert.equal(text.includes('id="su-'), false);
  assert.equal(text.includes('سجل الحركات'), false);
  assert.equal(text.includes('مواد عند المقاول بقيمتها'), false);
  assert.equal(text.includes('فرق تقريب'), false);
});
