'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const L = require('../public/ledger.js');

const owner = { uid: 'o', role: 'owner', active: true };
const site = { uid: 's', role: 'site', active: true, assignedProjectIds: ['a'] };

/**
 * @param {Record<string, unknown>} [extra]
 */
function row(extra) {
  return {
    id: 'r',
    projectId: 'a',
    direction: 'expense',
    entryType: 'materials',
    amount: 1000,
    isReversal: false,
    ...extra,
  };
}

test('effect of a materialReturn row is -1 and a reversal of one is +1', () => {
  assert.equal(L.effect(row({ entryType: 'materialReturn', amount: 200000 })), -1);
  assert.equal(L.effect(row({ entryType: 'materialReturn', amount: 200000, isReversal: true })), 1);
});

test('effect of the five existing types is unchanged', () => {
  for (const entryType of ['expense', 'materials', 'labour', 'subcontractor', 'clientPayment']) {
    assert.equal(L.effect(row({ entryType })), 1, entryType);
    assert.equal(L.effect(row({ entryType, isReversal: true })), -1, entryType);
  }
});

test('effect of constructor, toString, __proto__, and an unknown type stays ±1 by isReversal', () => {
  for (const entryType of ['constructor', 'toString', '__proto__', 'noSuchType']) {
    assert.equal(L.effect(row({ entryType })), 1, entryType);
    assert.equal(L.effect(row({ entryType, isReversal: true })), -1, entryType);
  }
});

test('totals with a materialReturn lowers spent and folds it into materials', () => {
  const t = L.totals([
    row({ id: 'buy', entryType: 'materials', amount: 1000000 }),
    row({ id: 'ret', entryType: 'materialReturn', amount: 200000 }),
  ]);
  assert.equal(t.spent, 800000);
  assert.equal(t.byType.materials, 800000);
  assert.equal(t.returned, 200000);
  assert.equal(Object.prototype.hasOwnProperty.call(t.byType, 'materialReturn'), false);
});

test('a reversal of the return restores spent and keeps returned at 0', () => {
  const t = L.totals([
    row({ id: 'buy', entryType: 'materials', amount: 1000000 }),
    row({ id: 'ret', entryType: 'materialReturn', amount: 200000 }),
    row({ id: 'rev', entryType: 'materialReturn', amount: 200000, isReversal: true }),
  ]);
  assert.equal(t.spent, 1000000);
  assert.equal(t.byType.materials, 1000000);
  assert.equal(t.returned, 0);
  assert.equal(Object.prototype.hasOwnProperty.call(t, 'returned'), true);
});

test('two partial returns count only the live one in returned', () => {
  const t = L.totals([
    row({ id: 'buy', entryType: 'materials', amount: 1000000 }),
    row({ id: 'a', entryType: 'materialReturn', amount: 100000 }),
    row({ id: 'b', entryType: 'materialReturn', amount: 50000 }),
    row({ id: 'br', entryType: 'materialReturn', amount: 50000, isReversal: true }),
  ]);
  assert.equal(t.returned, 100000);
  assert.equal(t.spent, 900000);
  assert.equal(t.byType.materials, 900000);
});

test('totals without a materialReturn row has no returned key and the same key order', () => {
  const t = L.totals([
    row({ id: 'in', direction: 'income', entryType: 'clientPayment', amount: 5000 }),
    row({ id: 'buy', entryType: 'materials', amount: 1000 }),
  ]);
  assert.equal(Object.prototype.hasOwnProperty.call(t, 'returned'), false);
  assert.deepEqual(Object.keys(t), ['received', 'spent', 'profit', 'byType']);
  assert.deepEqual(t.byType, { materials: 1000 });
  assert.equal(t.received, 5000);
  assert.equal(t.spent, 1000);
  assert.equal(t.profit, 4000);
});

test('projectSummary carries returned for the owner and omits it for the site', () => {
  const entries = [
    row({ id: 'buy', amount: 1000000 }),
    row({ id: 'ret', entryType: 'materialReturn', amount: 200000 }),
  ];
  const ownerSummary = L.projectSummary(owner, entries);
  assert.equal(ownerSummary.spent, 800000);
  assert.equal(ownerSummary.byType.materials, 800000);
  assert.equal(ownerSummary.returned, 200000);
  const siteSummary = L.projectSummary(site, entries);
  assert.equal(siteSummary.spent, 800000);
  assert.equal(siteSummary.byType.materials, 800000);
  assert.equal(Object.prototype.hasOwnProperty.call(siteSummary, 'returned'), false);
  assert.deepEqual(Object.keys(siteSummary), ['spent', 'byType']);
});

test('an income-direction materialReturn is not folded and has no returned key', () => {
  const t = L.totals([row({ id: 'ret', entryType: 'materialReturn', direction: 'income', amount: 200000 })]);
  assert.equal(t.received, -200000);
  assert.equal(t.spent, 0);
  assert.deepEqual(t.byType, {});
  assert.equal(Object.prototype.hasOwnProperty.call(t.byType, 'materials'), false);
  assert.equal(Object.prototype.hasOwnProperty.call(t, 'returned'), false);
});

test('RV1: Ledger.APP_VERSION equals the VERSION string in public/sw.js', () => {
  const sw = fs.readFileSync(path.join(__dirname, '../public/sw.js'), 'utf8');
  const match = sw.match(/const VERSION = '([^']+)'/);
  assert.ok(match);
  assert.equal(L.APP_VERSION, match[1]);
});
