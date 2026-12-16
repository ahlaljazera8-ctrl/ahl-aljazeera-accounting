'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const Module = require('module');

const ROOT = path.join(__dirname, '..');
const PUBLIC = path.join(ROOT, 'public');
const LEDGER_ID = require.resolve('../public/ledger.js');
const supplyLedger = require('./helpers/ledger-supply-on');
const PARTY = 'p1';
const JOB = 'job';
const ROW18 = 'مواد مخصومة من المستخلص';
const MEMO = 'مذكرة فقط: مو دين على المقاول، وما تنقص كلفة المشروع.';
const W16 = 'الفرق أكثر من الحد المسموح: راجع الحركات';
const UNPLACED = 'مرتجع لم يجد كمية كافية من هذا الشراء عند المقاول';

/** @type {any} */
const g = globalThis;
const offLedger = require('../public/ledger.js');
g.Ledger = offLedger;
g.DomSafe = require('../public/dom-safe.js');
g.today = () => '2026-12-16';
g.me = () => ({ uid: 'u-ameer', role: 'owner', active: true, displayName: 'Ameer' });
g.uuid = () => 'aaaaaaaa-bbbb-4ccc-8ddd-000000000001';
g.deviceId = 'phone';
g.demoRole = () => '';
g.queueDoc = () => {};
g.location = { hash: '#contractor' };

const store = {
  parties: [{ id: PARTY, name: 'Kareem' }],
  agreements: /** @type {any[]} */ ([]),
  accountTxns: /** @type {any[]} */ ([]),
  projects: [{ id: JOB, name: 'School', status: 'active' }],
  entries: /** @type {any[]} */ ([]),
  materialMoves: /** @type {any[]} */ ([]),
  statementApprovals: /** @type {any[]} */ ([]),
  syncErrors: /** @type {Record<string, unknown>} */ ({}),
  outbox: /** @type {string[]} */ ([]),
};
g.K = {
  parties: 'parties',
  agreements: 'agreements',
  accountTxns: 'accountTxns',
  projects: 'projects',
  entries: 'entries',
  materialMoves: 'materialMoves',
  statementApprovals: 'statementApprovals',
  syncErrors: 'syncErrors',
  outbox: 'outbox',
};
g.get = (key, fallback) => (Object.prototype.hasOwnProperty.call(store, key) ? store[key] : fallback);
g.set = (key, value) => { store[key] = value; };
g.document = {
  querySelector: () => null,
  querySelectorAll: () => [],
  getElementById: () => null,
  addEventListener() {},
  createElement: () => ({ setAttribute() {}, append() {} }),
  createElementNS: () => ({ setAttribute() {}, append() {} }),
};

const Accounts = require('../public/accounts.js');
g.Accounts = Accounts;
const MS = require('../public/material-supply.js');
g.MaterialSupply = MS;
const Ui = require('../public/supply-ui.js');
g.SupplyUi = Ui;
const View = require('../public/accounts-view.js');
g.AccountsView = View;
const Statement = require('../public/accounts-statement.js');
g.AccountStatement = Statement;
const onLedger = supplyLedger.load();

function resetStore() {
  store.agreements = [];
  store.accountTxns = [];
  store.entries = [];
  store.materialMoves = [];
  store.syncErrors = {};
}

/**
 * @param {any} exports
 * @param {() => any} fn
 */
function withLedger(exports, fn) {
  const prev = require.cache[LEDGER_ID];
  const prevG = g.Ledger;
  require.cache[LEDGER_ID] = /** @type {NodeModule} */ ({
    id: LEDGER_ID, filename: LEDGER_ID, loaded: true, exports, children: [], paths: [],
  });
  g.Ledger = exports;
  try {
    return fn();
  } finally {
    if (prev) require.cache[LEDGER_ID] = prev;
    else delete require.cache[LEDGER_ID];
    g.Ledger = prevG;
  }
}

/**
 * @param {string} materials
 * @param {string} [unitName]
 */
/**
 * @param {object} value
 * @returns {any}
 */
function box(value) {
  return value;
}

function agreement(materials, unitName) {
  return /** @type {any} */ ({
    id: 'ag-1',
    partyId: PARTY,
    projectId: JOB,
    method: 'unit',
    materials,
    unitName: unitName || 'طابوقة',
    description: 'wall',
    currency: 'IQD',
  });
}

function labor(amount, qty, date) {
  const day = date || '2026-11-03';
  return /** @type {any[]} */ ([
    {
      id: 'm1', kind: 'body', purpose: 'laborQty', ledger: 'labor', agreementId: 'ag-1',
      partyId: PARTY, projectId: JOB, currency: 'IQD', qty, txnDate: day,
    },
    {
      id: 'appr_m1', kind: 'appr', purpose: 'approveLabor', ledger: 'labor', targetId: 'm1',
      agreementId: 'ag-1', partyId: PARTY, projectId: JOB, currency: 'IQD', amount, txnDate: day,
    },
  ]);
}

function pay(amount, date) {
  return /** @type {any} */ ({
    id: 'pay1', purpose: 'payLabor', ledger: 'labor', agreementId: 'ag-1',
    partyId: PARTY, projectId: JOB, currency: 'IQD',     amount, txnDate: date || '2026-11-04',
  });
}

function purchaseRow(extra) {
  return Object.assign({
    id: 'buy',
    entryType: 'materials',
    amount: 3000000,
    qty: 20000,
    description: 'طابوق',
    entryDate: '2026-11-01',
    unit: 'طابوقة',
    projectId: JOB,
    isReversal: false,
  }, extra);
}

function supplyRow(extra) {
  return Object.assign({
    id: 'mv',
    move: 'supply',
    agreementId: 'ag-1',
    partyId: PARTY,
    projectId: JOB,
    purchaseId: 'buy',
    qty: 16000,
    unit: 'طابوقة',
    value: 2400000,
    txnDate: '2026-11-02',
    deduct: true,
    createdAtServer: 1,
    createdAtDevice: 1,
  }, extra);
}

/**
 * @param {any} agreementRow
 * @param {any[]} moves
 * @param {any[]} txns
 * @param {any[]} purchases
 */
function bagOf(agreementRow, moves, txns, purchases) {
  const syncErrors = {};
  return {
    moves,
    purchases,
    txns,
    syncErrors,
    index: Accounts.rowIndex(txns, syncErrors),
    agreements: [agreementRow],
  };
}

function card(agreementRow, moves, txns, purchases) {
  return View.supplyCardHtml(agreementRow, bagOf(agreementRow, moves, txns, purchases));
}

function m2() {
  const ag = agreement('withMaterials');
  const buy = purchaseRow();
  const move = supplyRow();
  const txns = labor(600000, 8000).concat([pay(600000)]);
  return { ag, buy, move, txns, html: card(ag, [move], txns, [buy]) };
}

test('U-S2 labour-only card shows the six figures, no memo, and materials-included shows the deduction', () => {
  withLedger(onLedger, () => {
    const ag = agreement('laborOnly');
    const buy = purchaseRow();
    const move = supplyRow({ deduct: false });
    const txns = labor(600000, 8000).concat([pay(600000)]);
    const html = card(ag, [move], txns, [buy]);
    for (const piece of ['16,000', '8,000', '600,000']) assert.equal(html.includes(piece), true, piece);
    assert.equal(html.includes('لا'), true);
    assert.equal(html.includes(MEMO), false);
    assert.equal(html.includes('مستحق عليه'), false);
    assert.equal(html.includes('مستحق له'), false);
    const owed = m2();
    assert.equal(owed.html.includes('1,200,000'), true);
    assert.equal(owed.html.includes('مستحق عليه'), true);
    assert.equal(owed.html.includes(MEMO), true);
    assert.equal(owed.html.includes('نعم'), true);
    assert.equal(owed.html.includes('2,400,000'), false);
    const mismatch = agreement('withMaterials', 'طابوقة');
    const other = supplyRow({ unit: 'متر', qty: 16000, value: 2400000 });
    const bad = card(mismatch, [other], txns, [buy]);
    assert.equal(bad.includes('—'), true);
    assert.equal(bad.includes('المنفذ أكثر من المجهز'), false);
  });
});

test('U-S3 the form counts a pending measure and the card does not', () => {
  withLedger(onLedger, () => {
    const ag = agreement('withMaterials');
    const buy = purchaseRow({ qty: 8000, amount: 8000 * 150 });
    const move = supplyRow({ qty: 8000, value: 8000 * 150 });
    const approved = labor(600000, 8000);
    const pending = {
      id: 'm-pending', kind: 'body', purpose: 'laborQty', ledger: 'labor', agreementId: 'ag-1',
      partyId: PARTY, projectId: JOB, currency: 'IQD', qty: 1000, txnDate: '2026-11-05',
    };
    const txns = approved.concat([pending, pay(600000)]);
    const packed = bagOf(ag, [move], txns, [buy]);
    const html = View.supplyCardHtml(ag, packed);
    assert.equal(html.includes('المنفذ أكثر من المجهز'), false);
    const typed = View.measureWarningText(ag, packed, 0);
    assert.equal(typed, Ui.textOf('excess', { excess: 1000, unit: 'طابوقة' }));
    assert.equal(typed.includes('طابوقة'), true);
    const zero = View.measureWarningText(ag, bagOf(ag, [move], approved.concat([pay(600000)]), [buy]), 0);
    assert.equal(zero, '');
    const wrong = agreement('withMaterials', 'متر');
    assert.equal(View.measureWarningText(wrong, bagOf(wrong, [move], txns, [buy]), 5000), '');
  });
});

test('U-S5 rounding, pending, unplaced, and the row 45 line', () => {
  withLedger(onLedger, () => {
    function roundCard(value, amount, qty) {
      const ag = agreement('withMaterials', 'u');
      const buy = purchaseRow({ amount, qty, description: 'p', entryDate: '2026-01-01' });
      const move = supplyRow({ qty: 1, value, unit: 'u', txnDate: '2026-01-02' });
      const txns = labor(10, 1, '2026-01-03');
      return card(ag, [move], txns, [buy]);
    }
    const zero = roundCard(1, 2, 2);
    assert.equal(zero.includes('فرق تقريب'), false);
    const two = roundCard(3, 1, 2);
    assert.equal(two.includes('فرق تقريب'), true);
    assert.equal(two.includes(W16), false);
    const three = roundCard(4, 1, 2);
    assert.equal(three.includes('فرق تقريب'), true);
    assert.equal(three.includes(W16), true);
    const ag = agreement('withMaterials');
    const buy = purchaseRow();
    const pendingMove = supplyRow({ createdAtServer: null });
    const txns = labor(600000, 8000).concat([pay(600000)]);
    const pendingHtml = card(ag, [pendingMove], txns, [buy]);
    assert.equal(pendingHtml.includes('غير نهائي'), true);
    const short = supplyRow({ id: 'back', move: 'return', qty: 5, value: 100, purchaseId: 'missing-buy', txnDate: '2026-11-06' });
    const unplaced = card(ag, [supplyRow({ qty: 1, value: 150 }), short], txns, [buy]);
    assert.equal(unplaced.split(UNPLACED).length - 1, 1);
  });
});

test('U-S5 a later supply does not change the save-time row 45 line, including a grouped return', () => {
  withLedger(onLedger, () => {
    const unit = 'طابوقة';
    const ag = {
      id: 'ag', partyId: 'p', projectId: 'j', method: 'unit', materials: 'withMaterials', unitName: unit,
    };
    function buy(id) {
      return {
        id, entryType: 'materials', qty: id === 'Z' ? 100 : 10, amount: id === 'Z' ? 10000 : 1000,
        description: 'طابوق', entryDate: '2026-01-01', unit, isReversal: false, projectId: 'j',
      };
    }
    const purchases = [buy('X'), buy('Y'), buy('Z')];
    const supplies = [
      { id: 'sX', move: 'supply', agreementId: 'ag', partyId: 'p', projectId: 'j', purchaseId: 'X', qty: 10, unit, value: 1000, txnDate: '2026-01-01', createdAtServer: 1, createdAtDevice: 1, deduct: true },
      { id: 'sY', move: 'supply', agreementId: 'ag', partyId: 'p', projectId: 'j', purchaseId: 'Y', qty: 10, unit, value: 1000, txnDate: '2026-01-05', createdAtServer: 2, createdAtDevice: 2, deduct: true },
    ];
    const built = MS.buildContractorReturn({
      agreement: ag, purchases, moves: supplies, txns: [], syncErrors: {}, q: 15,
      txnDate: '2026-01-06', id: 'r1', enteredPurchaseId: 'Z',
    });
    assert.equal(built.ok, true);
    const later = {
      id: 'sLate', move: 'supply', agreementId: 'ag', partyId: 'p', projectId: 'j', purchaseId: 'Z',
      qty: 10, unit, value: 1000, txnDate: '2026-01-20', createdAtServer: 9, createdAtDevice: 9, deduct: true,
    };
    const moves = /** @type {any[]} */ (supplies).concat(built.rows, [later]);
    const txns = /** @type {any[]} */ ([
      { id: 'body', kind: 'body', purpose: 'laborQty', ledger: 'labor', agreementId: 'ag', partyId: 'p', projectId: 'j', currency: 'IQD', qty: 20, txnDate: '2026-01-10' },
      { id: 'appr_body', kind: 'appr', purpose: 'approveLabor', ledger: 'labor', targetId: 'body', agreementId: 'ag', partyId: 'p', projectId: 'j', currency: 'IQD', amount: 1000, txnDate: '2026-01-10' },
    ]);
    const packed = {
      moves, purchases, txns, syncErrors: {},
      index: Accounts.rowIndex(txns, {}),
      agreements: [ag],
    };
    const html = View.supplyCardHtml(/** @type {any} */ (ag), /** @type {any} */ (packed));
    for (const child of built.rows) {
      const place = View.placementForReturn(child, /** @type {any} */ (packed), /** @type {any} */ (ag));
      assert.ok(place);
      assert.equal(place.supplyDate.length > 0, true);
      assert.equal(place.purchaseLabel, 'طابوق');
      assert.equal(place.purchaseDate, '2026-01-01');
      const line = Ui.textOf('placedFrom', place);
      assert.equal(html.includes(line), true, child.id);
      assert.equal(line.includes('{'), false);
    }
    const first = View.placementForReturn(built.rows[0], /** @type {any} */ (packed), /** @type {any} */ (ag));
    const second = View.placementForReturn(built.rows[1], /** @type {any} */ (packed), /** @type {any} */ (ag));
    assert.equal(first.supplyDate, '2026-01-05');
    assert.equal(second.supplyDate, '2026-01-01');
    const warn = Ui.textOf('excess', { excess: 5, unit });
    assert.equal(html.includes(warn), true);
  });
});

test('U-S7 the log is newest first, stays on this agreement, and has no supply amount', () => {
  withLedger(onLedger, () => {
    const owed = m2();
    const other = supplyRow({ id: 'other', agreementId: 'ag-2', qty: 3, value: 9, txnDate: '2026-12-01' });
    const reversed = supplyRow({ id: 'old', txnDate: '2026-10-01', qty: 4, value: 600, unit: 'طابوقة' });
    const reversal = supplyRow({ id: 'rev_old', reversesId: 'old', txnDate: '2026-10-02', qty: 4, value: 600 });
    const pending = supplyRow({ id: 'wait', txnDate: '2026-11-20', createdAtServer: null, qty: 2, value: 300 });
    const html = card(owed.ag, [owed.move, other, reversed, reversal, pending], owed.txns, [owed.buy]);
    assert.equal(html.includes('ag-2') || html.includes('>3<'), false);
    const ids = [...html.matchAll(/id="su-log-([^"]+)"/g)].map(hit => hit[1]);
    assert.deepEqual(ids[0], 'wait');
    const supply = html.split('data-su-kind="supply"')[1] || '';
    assert.equal(supply.includes('2,400,000'), false);
    assert.equal(html.includes('600,000'), true);
    assert.equal(html.includes('من شراء'), true);
    assert.equal(html.includes('20,000'), true);
    assert.equal(html.includes('150'), true);
    assert.equal(html.includes('معكوس'), true);
    assert.equal(html.includes('غير نهائي'), true);
    const rows = Ui.logRows({
      agreementId: 'ag-1',
      moves: [owed.move, other],
      txns: owed.txns,
      syncErrors: {},
      unit: 'طابوقة',
      purchaseById: { buy: { description: 'طابوق', qty: 20000, unitPrice: 150 } },
      placementById: {},
    });
    assert.equal(rows.some(row => row.id === 'other'), false);
    assert.equal(rows.some(row => row.kind === 'supply' && row.amount != null), false);
    assert.equal(rows.some(row => row.kind === 'pay' && row.amount === 600000), true);
    const dates = rows.map(row => row.date);
    const sorted = dates.slice().sort((a, b) => (a < b ? 1 : a > b ? -1 : 0));
    assert.deepEqual(dates, sorted);
  });
});

test('U-S12 the statement shows the row 18 label, the memo, and fails closed without SupplyUi', () => {
  withLedger(onLedger, () => {
    resetStore();
    const ag = agreement('withMaterials');
    store.agreements = [ag];
    store.entries = [purchaseRow()];
    store.materialMoves = [supplyRow({ createdAtServer: null })];
    store.accountTxns = labor(600000, 8000).concat([pay(600000)]);
    g.SupplyUi = Ui;
    const statement = Statement.periodStatement({
      docs: store.accountTxns,
      approvals: [],
      syncErrors: {},
      outbox: [],
      partyId: PARTY,
      projectId: JOB,
      periodKind: 'month',
      periodStart: '2026-11-01',
      periodEnd: '2026-11-30',
      today: '2026-12-16',
    });
    assert.ok(statement);
    const cardHtml = Statement.statementCardHtml(statement);
    const must = Statement.mustakhlasHtml(statement);
    assert.equal(cardHtml.includes(ROW18), true);
    assert.equal(must.includes(ROW18), true);
    assert.equal(must.includes(MEMO), true);
    assert.equal(cardHtml.includes('غير نهائي'), true);
    assert.equal(must.indexOf('عمل معتمد') < must.indexOf(ROW18), true);
    const prev = g.SupplyUi;
    delete g.SupplyUi;
    try {
      const bare = Accounts.FIGURES.find(row => row.key === 'supplyDeducted');
      assert.ok(bare);
      assert.equal(bare.label, '');
    } finally {
      g.SupplyUi = prev;
    }
  });
});

test('E1 a project statement shows each supply extra once, and the row 18 line stays in both', () => {
  withLedger(onLedger, () => {
    resetStore();
    const unit = 'u';
    const ag = agreement('withMaterials', unit);
    const purchases = [
      purchaseRow({ id: 'pR', amount: 1, qty: 2, description: 'رمل', entryDate: '2026-01-01', unit }),
      purchaseRow({ id: 'pL', amount: 1000, qty: 10, description: 'طابوق', entryDate: '2026-01-01', unit }),
      purchaseRow({ id: 'pE', amount: 500, qty: 5, description: 'سمنت', entryDate: '2026-01-01', unit }),
    ];
    const supplies = [
      supplyRow({ id: 'sR', purchaseId: 'pR', qty: 1, unit, value: 4, txnDate: '2026-01-02', createdAtServer: 1 }),
      supplyRow({ id: 'sL', purchaseId: 'pL', qty: 10, unit, value: 1000, txnDate: '2026-01-03', createdAtServer: 2 }),
    ];
    const built = MS.buildContractorReturn({
      agreement: ag, purchases, moves: supplies, txns: [], syncErrors: {}, q: 1,
      txnDate: '2026-01-06', id: 'retP', enteredPurchaseId: 'pE',
    });
    assert.equal(built.ok, true);
    const unplaced = supplyRow({
      id: 'retU', move: 'return', purchaseId: 'none', qty: 5, unit, value: 1, txnDate: '2026-01-07', createdAtServer: null,
    });
    const txns = labor(10, 1, '2026-01-04');
    store.agreements = [ag];
    store.entries = purchases;
    store.materialMoves = supplies.concat(built.rows, [unplaced]);
    store.accountTxns = txns;
    const statement = Statement.periodStatement({
      docs: txns, approvals: [], syncErrors: {}, outbox: [],
      partyId: PARTY, projectId: JOB, periodKind: 'month',
      periodStart: '2026-01-01', periodEnd: '2026-01-31', today: '2026-12-16',
    });
    assert.ok(statement);
    const cardHtml = Statement.statementCardHtml(statement, { supplyExtras: false });
    const must = Statement.mustakhlasHtml(statement);
    const both = cardHtml + must;
    for (const attr of ['data-su-memo', 'data-su-final', 'data-su-round', 'data-su-w16', 'data-su-unplaced', 'data-su-placed']) {
      assert.equal(both.split(attr).length - 1, 1, attr);
    }
    assert.equal(cardHtml.includes(ROW18), true);
    assert.equal(must.includes(ROW18), true);
  });
});

test('M08 the statement hides فرق تقريب when the difference is zero', () => {
  const html = Ui.statementMemoHtml(box({ roundingDiff: 0, roundLineExceeded: false, unplaced: [], hasPending: false }), [], false);
  assert.equal(html.includes('data-su-round'), false);
});

test('M10 the statement hides W16 when the model has not crossed the line', () => {
  const html = Ui.statementMemoHtml(box({ roundingDiff: 1, roundLineExceeded: false, unplaced: [], hasPending: false }), [], false);
  assert.equal(html.includes('data-su-w16'), false);
});

test('M11 an empty unplaced list adds no row 41 on the card', () => {
  withLedger(onLedger, () => {
    const model = Ui.cardModel(
      box({ unplaced: [], unitMatches: false, excessQty: 0, roundLineExceeded: false, roundingDiff: 0, hasPending: false }),
      box({ net: 0, approvedLabor: 0, payments: 0, supplyDeducted: 0 }),
      agreement('laborOnly', 'u'),
    );
    assert.equal(model.warnings.some(line => line === UNPLACED), false);
  });
});

test('M12 an empty unplaced list adds no row 41 on the statement', () => {
  const html = Ui.statementMemoHtml(box({ unplaced: [], roundingDiff: 0, roundLineExceeded: false, hasPending: false }), [], true);
  assert.equal(html.includes('data-su-unplaced'), false);
});

test('M13 two unplaced agreements show row 41 once on the statement', () => {
  withLedger(onLedger, () => {
    resetStore();
    const unit = 'u';
    function one(id) {
      return {
        agreement: agreement('withMaterials', unit),
        move: supplyRow({ id: 'ret-' + id, move: 'return', agreementId: 'ag-1', purchaseId: 'none', qty: 5, unit, value: 1, txnDate: '2026-01-07' }),
      };
    }
    const left = one('a');
    const right = one('b');
    right.agreement = Object.assign({}, right.agreement, { id: 'ag-2', description: 'other' });
    right.move.agreementId = 'ag-2';
    const txns = labor(10, 1, '2026-01-04');
    store.agreements = [left.agreement, right.agreement];
    store.entries = [purchaseRow({ unit, amount: 2, qty: 2 })];
    store.materialMoves = [left.move, right.move];
    store.accountTxns = txns;
    const statement = Statement.periodStatement({
      docs: txns, approvals: [], syncErrors: {}, outbox: [],
      partyId: PARTY, projectId: JOB, periodKind: 'month',
      periodStart: '2026-01-01', periodEnd: '2026-01-31', today: '2026-12-16',
    });
    assert.ok(statement);
    const must = Statement.mustakhlasHtml(statement);
    assert.equal(must.split(UNPLACED).length - 1, 1);
  });
});

test('M15 a supply log subtitle is the quantity line and has no dinar amount', () => {
  withLedger(onLedger, () => {
    const row = box({
      id: 's1', kind: 'supply', date: '2026-11-02', qty: 16000, unit: 'طابوقة',
      purchase: { description: 'طابوق', qty: 20000, unitPrice: 150 },
      reversed: false, pending: false,
    });
    const model = Ui.cardModel(
      box({ unplaced: [], unitMatches: true, excessQty: 0, roundLineExceeded: false, roundingDiff: 0, hasPending: false, atContractor: 0 }),
      box({ net: 0, approvedLabor: 0, payments: 0, supplyDeducted: 0 }),
      agreement('laborOnly'),
    );
    const html = Ui.cardHtml(model, [row], '');
    const small = (html.split('data-su-kind="supply"')[1] || '').match(/<small>([^<]*)<\/small>/);
    assert.ok(small);
    assert.equal(small[1], '2026-11-02 · من شراء طابوق 20,000 × 150');
    assert.equal(small[1].includes('د.ع'), false);
  });
});

test('M16 a same-day return that sorts after this one does not change the row 45 date', () => {
  withLedger(onLedger, () => {
    const unit = 'طابوقة';
    const ag = { id: 'ag', partyId: 'p', projectId: 'j', method: 'unit', materials: 'withMaterials', unitName: unit };
    const purchases = [
      { id: 'X', entryType: 'materials', qty: 20, amount: 2000, description: 'طابوق', entryDate: '2026-01-01', unit, isReversal: false, projectId: 'j' },
      { id: 'Z', entryType: 'materials', qty: 100, amount: 10000, description: 'رمل', entryDate: '2026-01-01', unit, isReversal: false, projectId: 'j' },
    ];
    const supplies = [
      { id: 'sX', move: 'supply', agreementId: 'ag', partyId: 'p', projectId: 'j', purchaseId: 'X', qty: 10, unit, value: 1000, txnDate: '2026-01-01', createdAtServer: 1, createdAtDevice: 1, deduct: true },
      { id: 'sX2', move: 'supply', agreementId: 'ag', partyId: 'p', projectId: 'j', purchaseId: 'X', qty: 10, unit, value: 1000, txnDate: '2026-01-04', createdAtServer: 2, createdAtDevice: 2, deduct: true },
    ];
    const built = MS.buildContractorReturn({
      agreement: ag, purchases, moves: supplies, txns: [], syncErrors: {}, q: 4,
      txnDate: '2026-01-05', id: 'r1', enteredPurchaseId: 'Z',
    });
    assert.equal(built.ok, true);
    const child = built.rows[0];
    const after = {
      id: 'r9', move: 'return', agreementId: 'ag', partyId: 'p', projectId: 'j', purchaseId: 'X',
      qty: 16, unit, value: 1600, txnDate: '2026-01-05', createdAtServer: null, deduct: true,
    };
    assert.equal(MS.compareMoves(after, child) > 0, true);
    const packed = {
      moves: box(supplies).concat(built.rows, [after]),
      purchases, txns: [], syncErrors: {},
      index: Accounts.rowIndex([], {}),
      agreements: [ag],
    };
    const place = View.placementForReturn(child, /** @type {any} */ (packed), /** @type {any} */ (ag));
    assert.ok(place);
    assert.equal(place.supplyDate, '2026-01-04');
  });
});

test('M18 a labour-only card has one status row and no deduction line', () => {
  withLedger(onLedger, () => {
    const model = Ui.cardModel(
      box({ supplied: 16000, executed: 8000, atContractor: 8000, unitMatches: true, excessQty: 0, unplaced: [], roundingDiff: 0, roundLineExceeded: false, hasPending: false, atContractorValue: 0 }),
      box({ approvedLabor: 600000, payments: 600000, supplyDeducted: 1200000, net: 0, payable: 0 }),
      agreement('laborOnly'),
    );
    assert.equal(model.status.length, 1);
    assert.equal(model.status[0].label, 'الرصيد المستحق');
    assert.equal(model.status.some(line => line.label === ROW18), false);
  });
});

test('N2 a missing DomSafe still escapes a purchase label', () => {
  const prev = g.DomSafe;
  delete g.DomSafe;
  try {
    const html = Ui.statementMemoHtml(
      box({ roundingDiff: 0, unplaced: [], hasPending: false, roundLineExceeded: false }),
      [box({ supplyDate: '2026-01-01', purchaseLabel: "a<b>&\"c'", purchaseDate: '2026-01-02' })],
      false,
    );
    assert.equal(html.includes('<b>'), false);
    assert.equal(html.includes('&amp;'), true);
    assert.equal(html.includes('&lt;'), true);
    assert.equal(html.includes('&quot;'), true);
    assert.equal(html.includes('&#39;'), true);
  } finally {
    g.DomSafe = prev;
  }
});

test('N-3 every supply text call passes a complete ctx', () => {
  const files = ['accounts-work.js', 'accounts-view.js', 'accounts-statement.js', 'supply-ui.js'];
  for (const name of files) {
    const src = fs.readFileSync(path.join(PUBLIC, name), 'utf8');
    const aliases = new Set();
    for (const hit of src.matchAll(/(?:const|let|var)\s+(\w+)\s*=\s*[\w.]+\.textOf\b/g)) aliases.add(hit[1]);
    const calls = [];
    const re = /(?:SupplyUi\.textOf|(\w+)\.textOf)\s*\(/g;
    let found;
    while ((found = re.exec(src))) {
      calls.push(found.index + found[0].length - 1);
    }
    if (name === 'supply-ui.js') {
      const local = /(?<!function )(?<![.\w])textOf\s*\(/g;
      let localHit;
      while ((localHit = local.exec(src))) calls.push(localHit.index + localHit[0].length - 1);
    }
    for (const alias of aliases) {
      const aliasRe = new RegExp('(?<![.\\w])' + alias + '\\s*\\(', 'g');
      let aliasHit;
      while ((aliasHit = aliasRe.exec(src))) calls.push(aliasHit.index + aliasHit[0].length - 1);
    }
    for (const at of calls) {
      let depth = 0;
      let commas = 0;
      for (let i = at; i < src.length; i++) {
        const ch = src[i];
        if (ch === '(') depth += 1;
        else if (ch === ')') {
          depth -= 1;
          if (depth === 0) break;
        } else if (ch === ',' && depth === 1) commas += 1;
        if (i > at + 400) break;
      }
      assert.equal(commas >= 1, true, name + ' textOf call needs a ctx');
    }
  }
  const work = fs.readFileSync(path.join(PUBLIC, 'accounts-work.js'), 'utf8');
  assert.equal(work.includes('function textOf(value)'), true);
  withLedger(onLedger, () => {
    const unit = 'طابوقة';
    const ag = agreement('withMaterials', unit);
    const buy = purchaseRow({ qty: 8000, amount: 1200000 });
    const move = supplyRow({ qty: 8000, value: 1200000 });
    const entered = purchaseRow({ id: 'other-buy', description: 'رمل', entryDate: '2026-10-02', qty: 100, amount: 1000 });
    const back = supplyRow({
      id: 'ret1', move: 'return', qty: 1, value: 150, purchaseId: 'buy', enteredPurchaseId: 'other-buy',
      txnDate: '2026-11-08',
    });
    const txns = labor(1, 8999, '2026-11-09').concat([pay(1, '2026-11-10')]);
    const packed = bagOf(ag, [move, back], txns, [buy, entered]);
    const html = View.supplyCardHtml(ag, packed);
    const form = View.measureWarningText(ag, packed, 0);
    resetStore();
    store.agreements = [ag];
    store.entries = [buy, entered];
    store.materialMoves = [move, back];
    store.accountTxns = txns;
    const statement = Statement.periodStatement({
      docs: txns, approvals: [], syncErrors: {}, outbox: [],
      partyId: PARTY, projectId: JOB, periodKind: 'month',
      periodStart: '2026-11-01', periodEnd: '2026-11-30', today: '2026-12-16',
    });
    const statementHtml = Statement.statementCardHtml(statement) + Statement.mustakhlasHtml(statement);
    const rendered = html + form + statementHtml;
    assert.equal(rendered.includes('{'), false);
    assert.equal(rendered.includes('}'), false);
    const place = View.placementForReturn(back, packed, ag);
    assert.ok(place && place.supplyDate && place.purchaseLabel && place.purchaseDate);
    const line = Ui.textOf('placedFrom', place);
    assert.equal(html.includes(line), true);
    assert.equal(statementHtml.includes(line), true);
    const excess = Ui.textOf('excess', { excess: 1000, unit });
    assert.equal(html.includes(excess), true);
    assert.equal(form, excess);
    assert.equal(unit.length > 0, true);
  });
});

test('flag off, the card helper returns an empty string', () => {
  withLedger(offLedger, () => {
    const ag = agreement('withMaterials');
    const html = card(ag, [supplyRow()], labor(600000, 8000), [purchaseRow()]);
    assert.equal(html, '');
  });
});

test('the agreement screen places the card under the agreement and the warning under the quantity', () => {
  withLedger(onLedger, () => {
    resetStore();
    const ag = agreement('withMaterials');
    const buy = purchaseRow({ qty: 8000, amount: 1200000 });
    const move = supplyRow({ qty: 8000, value: 1200000 });
    store.agreements = [ag];
    store.parties = [{ id: PARTY, name: 'Kareem' }];
    store.projects = [{ id: JOB, name: 'School', status: 'active' }];
    store.entries = [buy];
    store.materialMoves = [move];
    store.accountTxns = labor(1, 9000);
    const src = fs.readFileSync(path.join(PUBLIC, 'accounts-work.js'), 'utf8')
      .replace('  return {\n    install,\n', '  return {\n    agreementDetail,\n    install,\n');
    const compiled = /** @type {any} */ (new Module(path.join(PUBLIC, 'accounts-work.js')));
    compiled.filename = path.join(PUBLIC, 'accounts-work.js');
    compiled.paths = /** @type {any} */ (Module)._nodeModulePaths(PUBLIC);
    compiled._compile(src, compiled.filename);
    const detail = compiled.exports.agreementDetail('ag-1');
    const cardAt = detail.indexOf('id="su-card"');
    const fieldAt = detail.indexOf('id="cw-qty"');
    const warnAt = detail.indexOf('id="su-w1"');
    assert.equal(cardAt > detail.indexOf('نوع العقد'), true);
    assert.equal(fieldAt > 0 && warnAt > fieldAt, true);
    assert.equal(detail.includes('المنفذ أكثر من المجهز'), true);
    assert.equal(detail.includes('تسجيل حركة جديدة'), true);
    const off = withLedger(offLedger, () => compiled.exports.agreementDetail('ag-1'));
    assert.equal(off.includes('su-'), false);
  });
});
