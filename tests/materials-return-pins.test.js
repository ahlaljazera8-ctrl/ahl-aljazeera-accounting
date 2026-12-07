'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const harness = require('./helpers/ledger-returns-on.js');

const plain = value => structuredClone(value);
const Off = require('../public/ledger.js');
const On = harness.installInRequireCache();
/** @type {any} */
const g = globalThis;
g.Ledger = On;
g.DomSafe = require('../public/dom-safe.js');

const ProjectExport = require('../public/project-export.js');

const owner = { uid: 'owner-1', role: 'owner', active: true, displayName: 'Ameer' };
const projects = [{ id: 'p1', name: 'School', status: 'active' }];
const LABEL = 'مرتجع مواد';

/**
 * @param {Record<string, unknown>} [extra]
 */
function purchase(extra) {
  return {
    id: 'buy',
    projectId: 'p1',
    direction: 'expense',
    entryType: 'materials',
    amount: 1000000,
    currency: 'IQD',
    entryDate: '2026-12-01',
    description: 'سمنت',
    partyName: 'Acme',
    isReversal: false,
    createdBy: owner.uid,
    createdByName: 'Ameer',
    ...extra,
  };
}

/**
 * @param {Record<string, unknown>} [extra]
 */
function ret(extra) {
  return {
    id: 'ret',
    projectId: 'p1',
    direction: 'expense',
    entryType: 'materialReturn',
    amount: 200000,
    currency: 'IQD',
    entryDate: '2026-12-02',
    description: '',
    partyName: 'Acme',
    isReversal: false,
    returnsEntryId: 'buy',
    refundTo: 'owner',
    returnReason: 'تالف',
    createdBy: owner.uid,
    createdByName: 'Ameer',
    createdAtDevice: 2,
    createdAtServer: null,
    deviceId: 'phone',
    ...extra,
  };
}

function reversal(row) {
  return plain(On.makeReversal(row, { user: owner, reason: 'تصحيح', now: 3, deviceId: 'phone', entryDate: '2026-12-03' }));
}

/**
 * @param {string} csv
 */
function csvTable(csv) {
  const lines = csv.replace(/^\uFEFF/, '').replace(/\r\n$/, '').split('\r\n');
  const header = lines[0].split(',');
  return lines.slice(1).filter(Boolean).map(line => {
    const cells = line.split(',');
    /** @type {Record<string, string>} */
    const out = {};
    header.forEach((name, index) => { out[name] = cells[index]; });
    return out;
  });
}

/**
 * @param {readonly Record<string, unknown>[]} entries
 * @param {readonly Record<string, unknown>[]} [foremen]
 * @param {readonly Record<string, unknown>[]} [foremanMoves]
 * @returns {any}
 */
function exportInput(entries, foremen, foremanMoves) {
  return {
    user: owner,
    projectId: 'p1',
    projects,
    entries,
    accountTxns: [],
    agreements: [],
    parties: [],
    foremen: foremen || [],
    foremanMoves: foremanMoves || [],
    syncErrors: {},
    outbox: [],
    start: '',
    contractValue: null,
    legacyCards: [],
  };
}

test('toCSV pins the signed amount and the raw entryType key', () => {
  const buy = purchase();
  const back = ret();
  const rev = reversal(back);
  const table = csvTable(On.toCSV([buy, back, rev], projects));
  const byId = Object.fromEntries(table.map(row => [row.id, row]));
  assert.equal(byId.ret.entryType, 'materialReturn');
  assert.equal(byId.ret.signedAmount, '-200000');
  assert.equal(byId[rev.id].signedAmount, '200000');
  assert.equal(byId[rev.id].entryType, 'materialReturn');
});

test('entry export, entry CSV, and the project list pin the label and the signed amount', () => {
  const buy = purchase();
  const back = ret();
  const ctx = { projects, entries: [buy, back], syncErrors: {} };
  const onFields = plain(On.entryExportFields(owner, back, ctx));
  const offFields = Off.entryExportFields(owner, back, ctx);
  assert.equal(onFields.find(field => field.key === 'entryType').value, LABEL);
  assert.equal(offFields.find(field => field.key === 'entryType').value, '—');
  assert.equal(onFields.find(field => field.key === 'amount').value, '\u2212200,000 د.ع');
  const csv = On.entryToCSV(owner, back, ctx);
  assert.ok(csv.includes(LABEL));
  assert.ok(csv.includes('\u2212200,000'));
  const list = plain(On.projectEntryList(owner, 'p1', ctx));
  const listed = list.rows.find(row => row.id === 'ret');
  assert.equal(listed.type, LABEL);
  assert.equal(listed.amount, '\u2212200,000 د.ع');
  const offList = Off.projectEntryList(owner, 'p1', ctx);
  assert.equal(offList.rows.find(row => row.id === 'ret').type, '—');
});

test('foreman custody rows use the return label and a positive custody effect', () => {
  const exposed = harness.load({ exposeForemanCustodyRows: true });
  const buy = purchase({ foremanId: 'f1' });
  const back = ret({ refundTo: 'foreman', foremanId: 'f1' });
  const rows = plain(exposed.foremanCustodyRows(
    [{ id: 'f1', name: 'Hassan' }],
    [],
    [buy, back],
    projects,
    {},
  ));
  const hit = rows.find(row => row.id === 'ret');
  assert.equal(hit.kind, LABEL);
  assert.equal(hit.custodyEffect, '200000');
  assert.ok(Number(hit.custodyEffect) > 0);
  assert.deepStrictEqual(plain(exposed.FOREMAN_CUSTODY_COLS), Off.FOREMAN_CUSTODY_COLS.slice());
  const csv = exposed.foremanCustodyToCSV([{ id: 'f1', name: 'Hassan' }], [], [buy, back], projects, {});
  assert.ok(csv.includes(LABEL));
  assert.ok(csv.startsWith('\uFEFF' + Off.FOREMAN_CUSTODY_COLS.join(',')));
});

test('foreman card: spent is real expenses, cash back is its own line', () => {
  const store = {
    foremen: [{ id: 'f1', docType: 'foreman', name: 'Hassan', projectId: 'p1' }],
    foremanMoves: [],
    entries: [
      purchase({ foremanId: 'f1' }),
      ret({ refundTo: 'foreman', foremanId: 'f1' }),
    ],
    projects,
    outbox: [],
    syncErrors: {},
  };
  g.K = {
    foremen: 'foremen',
    foremanMoves: 'foremanMoves',
    entries: 'entries',
    projects: 'projects',
    outbox: 'outbox',
    syncErrors: 'syncErrors',
  };
  g.get = (key, fallback) => (Object.prototype.hasOwnProperty.call(store, key) ? store[key] : fallback);
  g.set = (key, value) => {
    store[key] = value;
    return Promise.resolve();
  };
  g.me = () => owner;
  g.uuid = () => 'pin';
  g.today = () => '2026-12-06';
  g.deviceId = 'phone';
  g.demoRole = () => '';
  const UI = require('../public/foremen.js');
  const views = {};
  UI.install({
    views,
    titles: {},
    state: {},
    render() {},
    esc: value => String(value ?? ''),
    money: (n, cls) => '<b class="num' + (cls ? ' ' + cls : '') + '">' + On.fmt(n) + ' د.ع</b>',
    queueDoc() {},
    confirmShell: inner => inner,
    lastSyncAt: () => 0,
    formatSyncTime: () => '',
  });
  const fig = On.foremanBalance('f1', store.foremanMoves, store.entries, store.syncErrors);
  const held = fig.state === 'owed' ? fig.owedToForeman : fig.remaining;
  for (const html of [views.foremen(), views.foreman('f1')]) {
    const at = html.indexOf('<span>مجموع المصروف</span>');
    assert.notEqual(at, -1);
    const cell = html.slice(at, html.indexOf('</div>', at));
    assert.match(cell, /1,000,000/);
    assert.equal(cell.includes('\u2212'), false);
    assert.equal(cell.includes('-'), false);
    const cashAt = html.indexOf('<span>نقد مرتجع مستلم</span>');
    assert.notEqual(cashAt, -1);
    const cashCell = html.slice(cashAt, html.indexOf('</div>', cashAt));
    assert.match(cashCell, /200,000/);
    assert.match(html, new RegExp(On.fmt(held).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
  }
});

test('project export rows and foremenOf pin signed amounts and the flag-on type word', () => {
  const cash = ProjectExport.buildProjectExport(exportInput([purchase(), ret()]));
  const cashById = Object.fromEntries(cash.rows.filter(row => row.source === 'entry').map(row => [row.id, row.signedAmount]));
  assert.equal(cashById.buy, 1000000);
  assert.equal(cashById.ret, -200000);
  const foremanBuy = purchase({ foremanId: 'f1' });
  const foremanRet = ret({ refundTo: 'foreman', foremanId: 'f1' });
  const withForeman = ProjectExport.buildProjectExport(exportInput(
    [foremanBuy, foremanRet],
    [{ id: 'f1', name: 'Hassan', projectId: 'p1' }],
  ));
  const spent = Object.fromEntries(withForeman.rows.filter(row => row.source === 'entry').map(row => [row.id, row.signedAmount]));
  assert.equal(spent.buy, 1000000);
  assert.equal(spent.ret, -200000);
  assert.equal(withForeman.summary.foremen.find(person => person.foremanId === 'f1').spentHere, 800000);
  const rev = reversal(foremanRet);
  const reversed = ProjectExport.buildProjectExport(exportInput([foremanBuy, foremanRet, rev], [{ id: 'f1', name: 'Hassan', projectId: 'p1' }]));
  const revAmount = reversed.rows.find(row => row.id === rev.id);
  assert.equal(revAmount.signedAmount, 200000);
  const csv = ProjectExport.projectExportToCSV(withForeman);
  assert.ok(csv.includes(LABEL));
  assert.equal(csv.includes('إرجاع للبائع'), false);
});
