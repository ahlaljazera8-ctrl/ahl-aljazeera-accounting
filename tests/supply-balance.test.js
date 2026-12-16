'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { spawnSync } = require('child_process');

const ROOT = path.join(__dirname, '..');
const PUBLIC = path.join(ROOT, 'public');
const LEDGER_ID = require.resolve('../public/ledger.js');
const Ledger = require('../public/ledger.js');
const supplyLedger = require('./helpers/ledger-supply-on');

const PARTY = 'p1';
const JOB = 'job';
const DAY = '2026-12-01';
const BALANCE_KEYS = [
  'net', 'payableGross', 'payable', 'recoverable', 'openAdvances', 'netAdvances',
  'approvedLabor', 'payments', 'refunds', 'advancesPaid', 'cashReturned', 'deductions',
  'settlements', 'overLimitIds', 'unreviewedCashIds', 'pendingIds',
];
const FIGURE_KEYS_OFF = [
  'opening', 'approvedLabor', 'payments', 'paymentRefund', 'advancesPaid', 'cashReturned',
  'netAdvances', 'deduct', 'settle', 'closing', 'openAdvances',
];
const STATEMENT_FIGURES_OFF = ['approvedLabor', 'payments', 'refunds', 'advancesPaid', 'cashReturned', 'deductions', 'settlements'];
const LINE_KEY_OFF = {
  approvedLabor: 'approvedLabor',
  payments: 'payments',
  refunds: 'paymentRefund',
  advancesPaid: 'advancesPaid',
  cashReturned: 'cashReturned',
  deductions: 'deduct',
  settlements: 'settle',
};
const MUSTAKHLAS_OFF = { approvedLabor: true, deductions: true, advancesPaid: true, cashReturned: true };
const SUPPLY_LINE = { key: 'supplyDeducted', label: '', amount: 0, sign: -1, entersClosing: true };
const FOR_HIM = 'مستحق له';
const FOR_US = 'مستحق عليه';
const PROJECT_ROW = '<span>المشروع</span>';

/** @type {any} */
const g = globalThis;
g.Ledger = Ledger;

const store = {
  parties: /** @type {any[]} */ ([]),
  agreements: /** @type {any[]} */ ([]),
  accountTxns: /** @type {any[]} */ ([]),
  projects: /** @type {any[]} */ ([]),
  entries: /** @type {any[]} */ ([]),
  materialMoves: /** @type {any[]} */ ([]),
  statementApprovals: /** @type {any[]} */ ([]),
  foremen: /** @type {any[]} */ ([]),
  foremanMoves: /** @type {any[]} */ ([]),
  outbox: /** @type {string[]} */ ([]),
  syncErrors: /** @type {Record<string, unknown>} */ ({}),
};
g.K = {
  parties: 'parties',
  agreements: 'agreements',
  accountTxns: 'accountTxns',
  projects: 'projects',
  entries: 'entries',
  materialMoves: 'materialMoves',
  statementApprovals: 'statementApprovals',
  foremen: 'foremen',
  foremanMoves: 'foremanMoves',
  outbox: 'outbox',
  syncErrors: 'syncErrors',
};
g.get = (key, fallback) => (Object.prototype.hasOwnProperty.call(store, key) ? store[key] : fallback);
g.set = (key, value) => {
  store[key] = value;
};
g.me = () => ({ uid: 'u-ameer', role: 'owner', active: true, displayName: 'Ameer' });
let seq = 0;
g.uuid = () => 'aaaaaaaa-bbbb-4ccc-8ddd-' + String(++seq).padStart(12, '0');
g.today = () => '2026-12-10';
g.demoRole = () => '';
g.DomSafe = require('../public/dom-safe.js');
g.deviceId = 'phone';
g.queueDoc = () => {};
g.location = { hash: '#contractor' };
/** @type {Record<string, { value: string }>} */
let fields = {};
g.document = {
  querySelector: sel => {
    const id = String(sel || '').replace(/^#/, '');
    return fields[id] || null;
  },
  querySelectorAll: () => [],
  createElement: () => ({ setAttribute() {}, append() {}, appendChild() {} }),
  createElementNS: () => ({ setAttribute() {}, append() {}, appendChild() {} }),
  addEventListener() {},
};

const Accounts = require('../public/accounts.js');
g.Accounts = Accounts;
const MS = require('../public/material-supply.js');
g.MaterialSupply = MS;
const Statement = require('../public/accounts-statement.js');
g.AccountStatement = Statement;
const View = require('../public/accounts-view.js');
g.AccountsView = View;
const Work = require('../public/accounts-work.js');
const Payment = require('../public/accounts-payment.js');
g.AccountPayment = Payment;
const Correct = require('../public/accounts-correct.js');
g.AccountCorrect = Correct;

const onLedger = supplyLedger.load();

/**
 * @param {any} exports
 */
function cacheEntry(exports) {
  return {
    id: LEDGER_ID,
    filename: LEDGER_ID,
    loaded: true,
    exports,
    children: [],
    paths: [],
  };
}

/** @type {{ context: any } | null} */
let renderBox = null;

/**
 * @param {any} exports
 * @param {() => any} fn
 */
function withLedger(exports, fn) {
  const prevCache = require.cache[LEDGER_ID];
  const prevGlobal = g.Ledger;
  const prevRender = renderBox ? renderBox.context.Ledger : undefined;
  require.cache[LEDGER_ID] = /** @type {NodeModule} */ (cacheEntry(exports));
  g.Ledger = exports;
  if (renderBox) renderBox.context.Ledger = exports;
  try {
    return fn();
  } finally {
    if (prevCache) require.cache[LEDGER_ID] = prevCache;
    else delete require.cache[LEDGER_ID];
    g.Ledger = prevGlobal;
    if (renderBox) renderBox.context.Ledger = prevRender;
  }
}

function reset() {
  seq = 0;
  fields = {};
  store.parties = [{ id: PARTY, name: 'Kareem' }];
  store.agreements = [];
  store.accountTxns = [];
  store.projects = [{ id: JOB, name: 'School', status: 'active' }];
  store.entries = [];
  store.materialMoves = [];
  store.statementApprovals = [];
  store.foremen = [];
  store.foremanMoves = [];
  store.outbox = [];
  store.syncErrors = {};
}

/**
 * @param {Record<string, unknown>} [extra]
 * @returns {AgreementRow}
 */
function agreement(extra) {
  return /** @type {AgreementRow} */ (Object.assign({
    id: 'ag-1',
    partyId: PARTY,
    projectId: JOB,
    method: 'unit',
    materials: 'withMaterials',
    unitName: 'brick',
    description: 'wall',
    currency: 'IQD',
  }, extra));
}

/**
 * @param {Record<string, unknown>} [extra]
 */
function purchase(extra) {
  return Object.assign({
    id: 'buy-1',
    entryType: 'materials',
    amount: 100000,
    qty: 1000,
    projectId: JOB,
    isReversal: false,
  }, extra);
}

/**
 * @param {Record<string, unknown>} [extra]
 */
function supplyMove(extra) {
  return Object.assign({
    id: 'mv-1',
    move: 'supply',
    agreementId: 'ag-1',
    partyId: PARTY,
    projectId: JOB,
    purchaseId: 'buy-1',
    qty: 1000,
    unit: 'brick',
    value: 100000,
    txnDate: DAY,
    deduct: true,
    createdAtServer: 1,
    createdAtDevice: 1,
  }, extra);
}

/**
 * @param {number} amount
 * @param {number} qty
 * @param {string} [date]
 * @param {string} [agreementId]
 * @returns {FoldDoc[]}
 */
function laborDocs(amount, qty, date, agreementId) {
  const day = date || DAY;
  const id = 'm1';
  return /** @type {FoldDoc[]} */ ([
    {
      id,
      kind: 'body',
      purpose: 'laborQty',
      ledger: 'labor',
      agreementId: agreementId || 'ag-1',
      partyId: PARTY,
      projectId: JOB,
      currency: 'IQD',
      qty,
      txnDate: day,
    },
    {
      id: 'appr_' + id,
      kind: 'appr',
      purpose: 'approveLabor',
      ledger: 'labor',
      targetId: id,
      agreementId: agreementId || 'ag-1',
      partyId: PARTY,
      projectId: JOB,
      currency: 'IQD',
      amount,
      txnDate: day,
    },
  ]);
}

/**
 * hand count: 10 of 1000 at a frozen 100000 is 1000.
 * @param {number} amount
 */
function unitCase(amount) {
  const docs = laborDocs(amount, 10);
  const supply = { agreements: [agreement()], moves: [supplyMove()], purchases: [purchase()] };
  const filter = { partyId: PARTY, projectId: JOB, syncErrors: {} };
  return { docs, supply, filter };
}

/**
 * @param {Balance | BalanceWithSupply} wrapped
 * @param {Balance} plain
 * @param {readonly string[]} changed
 */
function sameExcept(wrapped, plain, changed) {
  const left = /** @type {Record<string, unknown>} */ (/** @type {unknown} */ (wrapped));
  const right = /** @type {Record<string, unknown>} */ (/** @type {unknown} */ (plain));
  for (const key of BALANCE_KEYS) {
    if (changed.includes(key)) continue;
    assert.deepEqual(left[key], right[key], key);
  }
}

function loadRender() {
  const context = {
    Ledger,
    Accounts,
    MaterialSupply: MS,
    K: g.K,
    get: g.get,
    set: g.set,
    me: g.me,
    uuid: g.uuid,
    today: g.today,
    deviceId: 'phone',
    location: { hash: '' },
    $: () => ({ addEventListener() {}, hidden: false, value: '', textContent: '', classList: { toggle() {} } }),
    document: g.document,
    demoRole: () => '',
    render() {},
    addEventListener() {},
    PeopleDir: { createLoader: () => ({ run() {}, failed: () => false, reset() {} }) },
    Sync: { collectionFor: () => null },
    DomSafe: { isSafeId: () => true, projectAttr: id => id, projectHref: () => '#projects' },
  };
  context.window = context;
  vm.createContext(context);
  vm.runInContext(fs.readFileSync(path.join(PUBLIC, 'render.js'), 'utf8'), context, { filename: 'render.js' });
  renderBox = { context };
}

loadRender();

test('S5-T1 flag-independent wrapper, labor-only deducts nothing', () => {
  const { docs, supply, filter } = unitCase(5000);
  supply.agreements = [agreement({ materials: 'laborOnly' })];
  const plain = Accounts.balances(docs, filter);
  const wrapped = MS.balancesWithSupply(docs, supply, filter);
  sameExcept(wrapped, plain, []);
  assert.equal(wrapped.supplyDeducted, 0);
  assert.equal(wrapped.supplied, 0);
  assert.equal(wrapped.net, plain.net);
});

test('S5-T2 withMaterials recomputes net, payable and recoverable by D', () => {
  const { docs, supply, filter } = unitCase(5000);
  const plain = Accounts.balances(docs, filter);
  const wrapped = MS.balancesWithSupply(docs, supply, filter);
  const deducted = 1000;
  assert.equal(wrapped.supplyDeducted, deducted);
  assert.equal(wrapped.net, plain.net - deducted);
  assert.equal(wrapped.payableGross, plain.payableGross - deducted);
  assert.equal(wrapped.payable, Math.max(wrapped.payableGross, 0));
  assert.equal(wrapped.recoverable, Math.max(-wrapped.payableGross, 0));
  sameExcept(wrapped, plain, ['net', 'payableGross', 'payable', 'recoverable']);
  const pushed = unitCase(500);
  const lowPlain = Accounts.balances(pushed.docs, pushed.filter);
  const low = MS.balancesWithSupply(pushed.docs, pushed.supply, pushed.filter);
  assert.equal(low.supplyDeducted, deducted);
  assert.ok(lowPlain.payableGross - deducted < 0);
  assert.equal(low.payable, 0);
  assert.ok(low.recoverable > 0);
  assert.equal(low.recoverable, -(lowPlain.payableGross - deducted));
  sameExcept(low, lowPlain, ['net', 'payableGross', 'payable', 'recoverable']);
});

test('S5-T2c an approval after periodEnd stays out of the deduction', () => {
  const early = laborDocs(5000, 10, '2026-12-01');
  const late = laborDocs(5000, 10, '2026-12-20').map(row => {
    const copy = Object.assign({}, row);
    if (copy.purpose === 'laborQty') copy.id = 'm-late';
    else {
      copy.id = 'appr_m-late';
      copy.targetId = 'm-late';
    }
    return copy;
  });
  const docs = early.concat(late);
  const agree = agreement();
  const end = '2026-12-10';
  const index = Accounts.rowIndex(docs, {});
  assert.equal(MS.executedQty(docs, index, agree, end), 10);
  assert.equal(Statement.approvedUnitQty(docs, [agree], PARTY, index, JOB), 20);
  const atEnd = MS.balancesWithSupply(docs, {
    agreements: [agree],
    moves: [supplyMove({ txnDate: '2026-12-01' })],
    purchases: [purchase()],
  }, { partyId: PARTY, projectId: JOB, periodEnd: end });
  assert.equal(atEnd.supplyDeducted, 1000);
});

test('S5-T3b a lump withMaterials agreement with a deduct snapshot deducts nothing', () => {
  const docs = laborDocs(5000, 10);
  const move = supplyMove({ deduct: true, qty: 1000, value: 100000 });
  assert.equal(move.deduct, true);
  assert.ok(move.qty > 0 && move.value > 0);
  const filter = { partyId: PARTY, projectId: JOB };
  const purchases = [purchase()];
  const lump = MS.balancesWithSupply(docs, {
    agreements: [agreement({ method: 'lump', materials: 'withMaterials', lumpAmount: 8000 })],
    moves: [move],
    purchases,
  }, filter);
  const unit = MS.balancesWithSupply(docs, {
    agreements: [agreement()],
    moves: [move],
    purchases,
  }, filter);
  assert.equal(unit.supplyDeducted, 1000);
  assert.equal(lump.supplyDeducted, 0);
});

test('S5-T3 legacy and non-unit agreements deduct nothing', () => {
  const { docs, supply, filter } = unitCase(5000);
  const plain = Accounts.balances(docs, filter);
  const legacy = agreement();
  delete legacy.materials;
  supply.agreements = [legacy];
  const wrapped = MS.balancesWithSupply(docs, supply, filter);
  assert.equal(wrapped.supplyDeducted, 0);
  assert.equal(wrapped.net, plain.net);
  for (const method of ['lump', 'daily', 'milestone']) {
    supply.agreements = [agreement({ method, materials: 'withMaterials' })];
    const next = MS.balancesWithSupply(docs, supply, filter);
    assert.equal(next.supplyDeducted, 0, method);
    assert.equal(next.net, plain.net, method);
  }
});

test('S5-T4 the deduct snapshot drops false, absent and non-boolean rows', () => {
  const docs = laborDocs(5000, 10);
  const good = supplyMove({ id: 'mv-good', qty: 1000, value: 100000 });
  const bad = [
    supplyMove({ id: 'mv-false', deduct: false, qty: 1, value: 100 }),
    supplyMove({ id: 'mv-absent', qty: 1, value: 100 }),
    supplyMove({ id: 'mv-text', deduct: 'yes', qty: 1, value: 100 }),
  ];
  delete bad[1].deduct;
  const filter = { partyId: PARTY, projectId: JOB };
  const only = MS.balancesWithSupply(docs, { agreements: [agreement()], moves: [good], purchases: [purchase()] }, filter);
  const mixed = MS.balancesWithSupply(docs, { agreements: [agreement()], moves: [good].concat(bad), purchases: [purchase()] }, filter);
  assert.equal(mixed.supplyDeducted, only.supplyDeducted);
  assert.deepEqual(mixed.supplyErrors.slice().sort(), ['mv-absent', 'mv-false', 'mv-text']);
});

test('S5-T5 agreements and units do not mix, and a reversed or refused agreement deducts nothing', () => {
  const docs = laborDocs(5000, 10).concat(laborDocs(5000, 10).map(row => {
    const copy = Object.assign({}, row);
    if (copy.purpose === 'laborQty') {
      copy.id = 'm2';
      copy.agreementId = 'ag-2';
    } else {
      copy.id = 'appr_m2';
      copy.targetId = 'm2';
    }
    return copy;
  }));
  const moves = [
    supplyMove({ id: 'mv-yes', agreementId: 'ag-1' }),
    supplyMove({ id: 'mv-labor', agreementId: 'ag-2', qty: 500, value: 50000 }),
    supplyMove({ id: 'mv-other', agreementId: 'ag-other' }),
    supplyMove({ id: 'mv-unit', agreementId: 'ag-1', unit: 'bag' }),
  ];
  const agreements = [
    agreement({ id: 'ag-1', materials: 'withMaterials' }),
    agreement({ id: 'ag-2', materials: 'laborOnly', unitName: 'brick' }),
  ];
  const filter = { partyId: PARTY, projectId: JOB };
  const wrapped = MS.balancesWithSupply(docs, { agreements, moves, purchases: [purchase()] }, filter);
  const alone = MS.balancesWithSupply(laborDocs(5000, 10), { agreements: [agreements[0]], moves: [moves[0]], purchases: [purchase()] }, filter);
  assert.equal(wrapped.supplyDeducted, alone.supplyDeducted);
  const reversed = [
    agreement({ id: 'ag-1' }),
    agreement({ id: 'rev_ag-1', reversesId: 'ag-1' }),
  ];
  const rev = MS.balancesWithSupply(laborDocs(5000, 10), { agreements: reversed, moves: [supplyMove()], purchases: [purchase()] }, filter);
  assert.equal(rev.supplyDeducted, 0);
  const refused = MS.balancesWithSupply(
    laborDocs(5000, 10),
    { agreements: [agreement()], moves: [supplyMove()], purchases: [purchase()] },
    { partyId: PARTY, projectId: JOB, syncErrors: { 'ag-1': true } },
  );
  assert.equal(refused.supplyDeducted, 0);
  assert.equal(refused.net, Accounts.balances(laborDocs(5000, 10), filter).net);
});

test('S5-T6b a supply after periodEnd that crosses the first lot stays out', () => {
  const docs = laborDocs(5000, 10, '2026-12-01');
  const first = supplyMove({ id: 'mv-first', txnDate: '2026-12-01', qty: 5, value: 500, purchaseId: 'buy-1' });
  const later = supplyMove({ id: 'mv-later', txnDate: '2026-12-20', qty: 10, value: 2000, purchaseId: 'buy-2' });
  const supply = { agreements: [agreement()], moves: [first, later], purchases: [purchase(), purchase({ id: 'buy-2', amount: 2000, qty: 10 })] };
  const atEnd = MS.balancesWithSupply(docs, supply, { partyId: PARTY, projectId: JOB, periodEnd: '2026-12-10' });
  assert.equal(atEnd.supplyDeducted, 500);
});

test('S5-T6 as-of ignores a later key, keeps a same-day key, and the period is a difference', () => {
  const buy = purchase();
  const agree = agreement();
  const docs = laborDocs(5000, 10, '2026-12-01').concat(laborDocs(2000, 4, '2026-12-03').map(row => {
    const copy = Object.assign({}, row, { txnDate: '2026-12-03' });
    if (copy.purpose === 'laborQty') copy.id = 'm3';
    else {
      copy.id = 'appr_m3';
      copy.targetId = 'm3';
    }
    return copy;
  }));
  const early = supplyMove({ id: 'mv-early', txnDate: '2026-12-01', qty: 100, value: 10000 });
  const onEnd = supplyMove({ id: 'mv-end', txnDate: '2026-12-03', qty: 100, value: 10000 });
  const after = supplyMove({ id: 'mv-after', txnDate: '2026-12-04', qty: 100, value: 10000 });
  const moves = [early, onEnd, after];
  const supply = { agreements: [agree], moves, purchases: [buy] };
  const atStart = MS.balancesWithSupply(docs, supply, { partyId: PARTY, projectId: JOB, periodEnd: '2026-12-01' });
  const withoutAfter = MS.balancesWithSupply(docs, { agreements: [agree], moves: [early, onEnd], purchases: [buy] }, { partyId: PARTY, projectId: JOB, periodEnd: '2026-12-03' });
  const atEnd = MS.balancesWithSupply(docs, supply, { partyId: PARTY, projectId: JOB, periodEnd: '2026-12-03' });
  assert.equal(atEnd.supplyDeducted, withoutAfter.supplyDeducted);
  assert.ok(atEnd.supplyDeducted >= atStart.supplyDeducted);
  const dayBefore = MS.balancesWithSupply(docs, supply, { partyId: PARTY, projectId: JOB, periodEnd: '2026-12-01' });
  const filter = {
    partyId: PARTY,
    projectId: JOB,
    periodStart: '2026-12-02',
    periodEnd: '2026-12-03',
    supply,
  };
  const lines = withLedger(onLedger, () => Accounts.statementLines(docs, filter));
  const supplyLine = lines.lines.find(line => line.key === 'supplyDeducted');
  assert.ok(supplyLine);
  assert.equal(supplyLine.amount, atEnd.supplyDeducted - dayBefore.supplyDeducted);
  let previous = 0;
  for (let n = 1; n <= 4; n++) {
    const day = '2026-12-0' + n;
    const grown = [];
    for (let i = 1; i <= n; i++) {
      grown.push(supplyMove({ id: 'g-' + i, txnDate: '2026-12-0' + i, qty: 10, value: 1000 }));
    }
    const now = MS.balancesWithSupply(docs, { agreements: [agree], moves: grown, purchases: [buy] }, { partyId: PARTY, projectId: JOB, periodEnd: day });
    assert.ok(now.supplyDeducted >= previous, day);
    previous = now.supplyDeducted;
  }
});

test('S5-T7 projectDueWithSupply subtracts the project supply and a bad start is 0', () => {
  const { docs, supply } = unitCase(5000);
  const start = '2026-11-27';
  const plain = Accounts.projectDue(JOB, docs, {}, start);
  const next = MS.projectDueWithSupply(JOB, docs, supply, {}, start);
  const deducted = MS.balancesWithSupply(docs, supply, { projectId: JOB }).supplyDeducted;
  assert.equal(next, plain - deducted);
  assert.ok(deducted > 0);
  const labor = { agreements: [agreement({ materials: 'laborOnly' })], moves: supply.moves, purchases: supply.purchases };
  assert.equal(MS.projectDueWithSupply(JOB, docs, labor, {}, start), plain);
  const legacy = agreement();
  delete legacy.materials;
  assert.equal(MS.projectDueWithSupply(JOB, docs, { agreements: [legacy], moves: supply.moves, purchases: supply.purchases }, {}, start), plain);
  assert.equal(MS.projectDueWithSupply(JOB, docs, supply, {}, 'not-a-date'), 0);
  assert.equal(Accounts.projectDue(JOB, docs, {}, 'not-a-date'), 0);
});

/**
 * @param {number} amount
 * @param {number} qty
 */
function seedSupply(amount, qty) {
  reset();
  store.agreements = [agreement()];
  store.entries = [purchase()];
  store.materialMoves = [supplyMove()];
  store.accountTxns = laborDocs(amount, qty);
}

test('S5-T8-approvedUnpaid payment split follows the deducted net', () => {
  seedSupply(5000, 10);
  const view = /** @type {RenderApi} */ ({ views: {}, titles: {}, render() {}, money: n => Ledger.fmt(n) + ' د.ع' });
  Work.install(view);
  fields['cp-amount'] = { value: '5000' };
  const take = flag => withLedger(flag, () => {
    store.accountTxns = laborDocs(5000, 10);
    fields['cp-amount'] = { value: '5000' };
    Payment.install(view);
    view.views.contractor('ag-1');
    View.onClick(/** @type {any} */ ({ id: 'act-pay-labor', disabled: false, dataset: {} }));
    const pay = store.accountTxns.filter(row => row && row.purpose === 'payLabor').reduce((sum, row) => sum + row.amount, 0);
    const advance = store.accountTxns.filter(row => row && row.purpose === 'advanceLabor').reduce((sum, row) => sum + row.amount, 0);
    return { pay, advance };
  });
  const off = take(Ledger);
  const on = take(onLedger);
  assert.equal(off.pay - on.pay, 1000);
  assert.equal(on.advance - off.advance, 1000);
  take(Ledger);
});

test('S5-T8-personFigures the overview card net falls by the deduction', () => {
  seedSupply(5000, 10);
  View.writeAccountScope({ scope: 'project', projectId: JOB, periodKind: 'month', anchorDate: DAY });
  const html = flag => withLedger(flag, () => View.accountHtml(View.modelFor(g.me()), PARTY));
  const off = html(Ledger);
  const on = html(onLedger);
  assert.equal(off.includes('5,000'), true);
  assert.equal(on.includes('4,000'), true);
  assert.equal(off.includes('5,000'), true);
});

test('S5-T8-correct-net ending a measurement warns only when the deducted net is negative', () => {
  seedSupply(1000, 10);
  store.projects = [{ id: JOB, name: 'Job', status: 'active' }];
  // The ended agreement is labor-only. A second live agreement keeps the executed quantity,
  // so the deduction survives the reversal and the next net goes negative only with the flag on.
  store.agreements = [agreement({ materials: 'laborOnly' }), agreement({ id: 'ag-2' })];
  store.materialMoves = [supplyMove({ agreementId: 'ag-2' })];
  /** @type {FoldDoc} */
  const held = {
    id: 'm2',
    kind: 'body',
    purpose: 'laborQty',
    ledger: 'labor',
    agreementId: 'ag-2',
    partyId: PARTY,
    projectId: JOB,
    currency: 'IQD',
    qty: 10,
    txnDate: DAY,
  };
  /** @type {FoldDoc} */
  const heldApproval = {
    id: 'appr_m2',
    kind: 'appr',
    purpose: 'approveLabor',
    ledger: 'labor',
    targetId: 'm2',
    agreementId: 'ag-2',
    partyId: PARTY,
    projectId: JOB,
    currency: 'IQD',
    amount: 0,
    txnDate: DAY,
  };
  const view = /** @type {RenderApi} */ ({ views: {}, titles: {}, render() {}, money: n => Ledger.fmt(n) });
  Work.install(view);
  Correct.install(view);
  const click = () => {
    store.accountTxns = laborDocs(1000, 10).concat([held, heldApproval]);
    view.views.contractor('ag-1');
    fields['cc-reason'] = { value: 'end it' };
    View.onClick(/** @type {any} */ ({ id: 'act-reverse-appr_m1', disabled: false, dataset: { ccRev: 'appr_m1' } }));
    return {
      reversals: store.accountTxns.filter(row => row && String(row.id).startsWith('rev_')).length,
      html: view.views.contractor('ag-1'),
    };
  };
  const off = withLedger(Ledger, click);
  const on = withLedger(onLedger, click);
  assert.ok(off.reversals > 0);
  assert.equal(on.reversals, 0);
  assert.equal(on.html.includes(Ledger.fmt(1000)), true);
});

test('S5-T8-figureAmount-unbounded the supply figure is its own branch', () => {
  const { docs, supply, filter } = unitCase(5000);
  const call = () => Statement.figureAmount(docs, Object.assign({ supply }, filter), 'supplyDeducted', false, '', DAY);
  assert.throws(() => withLedger(Ledger, call), /unknown figure/);
  const amount = withLedger(onLedger, call);
  assert.equal(amount, 1000);
  const labor = flag => withLedger(flag, () => Statement.figureAmount(docs, filter, 'approvedLabor', false, '', DAY));
  assert.equal(labor(Ledger), labor(onLedger));
});

test('S5-T8-figureAmount-bounded a nonzero day-before deduction is subtracted', () => {
  const docs = laborDocs(5000, 10, '2026-11-30');
  const supply = { agreements: [agreement()], moves: [supplyMove({ txnDate: '2026-11-30' })], purchases: [purchase()] };
  const filter = { partyId: PARTY, projectId: JOB, supply };
  const prior = MS.balancesWithSupply(docs, supply, { partyId: PARTY, projectId: JOB, periodEnd: '2026-11-30' });
  assert.equal(prior.supplyDeducted, 1000);
  const amount = withLedger(onLedger, () => Statement.figureAmount(docs, filter, 'supplyDeducted', true, '2026-12-01', '2026-12-31'));
  assert.equal(amount, 0);
});

test('S5-T8-figureAmount-bounded the period supply is the as-of difference', () => {
  const { docs, supply, filter } = unitCase(5000);
  const call = () => Statement.figureAmount(
    docs,
    Object.assign({ supply }, filter),
    'supplyDeducted',
    true,
    '2026-12-01',
    '2026-12-31',
  );
  assert.throws(() => withLedger(Ledger, call), /unknown figure/);
  assert.equal(withLedger(onLedger, call), 1000);
});

test('S5-T8-periodStatement-opening opening is the as-of net', () => {
  seedSupply(5000, 10);
  store.accountTxns = laborDocs(5000, 10, '2026-11-20');
  store.materialMoves = [supplyMove({ txnDate: '2026-11-20' })];
  const input = {
    docs: store.accountTxns,
    approvals: [],
    syncErrors: {},
    outbox: [],
    partyId: PARTY,
    projectId: JOB,
    periodKind: /** @type {'month'} */ ('month'),
    periodStart: '2026-12-01',
    periodEnd: '2026-12-31',
    today: '2026-12-10',
  };
  const off = withLedger(Ledger, () => Statement.periodStatement(input));
  const on = withLedger(onLedger, () => Statement.periodStatement(input));
  assert.equal(off.opening - on.opening, 1000);
});

test('S5-T8-periodStatement-closing closing is the as-of net', () => {
  seedSupply(5000, 10);
  const input = {
    docs: store.accountTxns,
    approvals: [],
    syncErrors: {},
    outbox: [],
    partyId: PARTY,
    projectId: JOB,
    periodKind: /** @type {'month'} */ ('month'),
    periodStart: '2026-12-01',
    periodEnd: '2026-12-31',
    today: '2026-12-10',
  };
  const off = withLedger(Ledger, () => Statement.periodStatement(input));
  const on = withLedger(onLedger, () => Statement.periodStatement(input));
  assert.equal(off.closing - on.closing, 1000);
});

test('S5-T8-mustakhlas the model carries the deduction and the net', () => {
  seedSupply(5000, 10);
  const input = {
    docs: store.accountTxns,
    approvals: [],
    syncErrors: {},
    outbox: [],
    partyId: PARTY,
    projectId: JOB,
    periodKind: /** @type {'month'} */ ('month'),
    periodStart: '2026-12-01',
    periodEnd: '2026-12-31',
    today: '2026-12-10',
  };
  const off = withLedger(Ledger, () => Statement.mustakhlas(Statement.periodStatement(input)));
  const on = withLedger(onLedger, () => Statement.mustakhlas(Statement.periodStatement(input)));
  assert.equal(Object.prototype.hasOwnProperty.call(off, 'supplyDeducted'), false);
  assert.equal(on.supplyDeducted, 1000);
  assert.equal(off.net - on.net, 1000);
});

test('S5-T8-ownerDue the dashboard due falls by the deduction', () => {
  seedSupply(5000, 10);
  const off = withLedger(Ledger, () => renderBox.context.ownerDue(JOB));
  const on = withLedger(onLedger, () => renderBox.context.ownerDue(JOB));
  assert.equal(off - on, 1000);
});

test('S5-T8-projectDelete a zero plain net blocks once the deduction remains', () => {
  seedSupply(5000, 10);
  store.parties = [{ id: PARTY, name: 'Kareem', role: 'contractor' }];
  store.accountTxns = laborDocs(5000, 10).concat([{
    id: 'pay-1',
    purpose: 'payLabor',
    partyId: PARTY,
    projectId: JOB,
    amount: 5000,
    txnDate: DAY,
    currency: 'IQD',
    ledger: 'labor',
  }]);
  const off = withLedger(Ledger, () => renderBox.context.projectDeleteBlock(JOB));
  const on = withLedger(onLedger, () => renderBox.context.projectDeleteBlock(JOB));
  assert.equal(off, '');
  assert.notEqual(on, '');
});

test('S5-T8-view-statementFor passes supply only while the flag is on', () => {
  seedSupply(5000, 10);
  View.writeAccountScope({ scope: 'project', projectId: JOB, periodKind: 'month', anchorDate: DAY });
  const read = flag => withLedger(flag, () => View.statementFor(g.me(), PARTY));
  const off = read(Ledger);
  const on = read(onLedger);
  assert.equal(off.lines.some(line => line.key === 'supplyDeducted'), false);
  const line = on.lines.find(line => line.key === 'supplyDeducted');
  assert.ok(line);
  assert.equal(line.amount, 1000);
  assert.equal(off.closing - on.closing, 1000);
});

test('S5-T8-view-projectFold custom range attaches supply on the fallback card', () => {
  seedSupply(5000, 10);
  View.writeAccountScope({ scope: 'all', projectId: '', periodKind: 'month', anchorDate: DAY });
  const orig = Accounts.statementLines;
  /** @type {any[]} */
  const calls = [];
  Accounts.statementLines = (docs, filter) => {
    calls.push(filter);
    return orig(docs, filter);
  };
  const prev = g.AccountStatement;
  g.AccountStatement = undefined;
  const model = View.modelFor(g.me());
  const savedTab = model.screen.tab;
  /** @type {string} */
  let html = '';
  try {
    withLedger(onLedger, () => {
      View.onClick(/** @type {any} */ ({ id: '', disabled: false, dataset: { acperiod: 'custom' } }));
      View.onInput(/** @type {any} */ ({ id: 'statement-from', value: '2026-12-01' }));
      View.onInput(/** @type {any} */ ({ id: 'statement-to', value: '2026-12-31' }));
      model.screen.tab = 'statement';
      html = View.accountHtml(model, PARTY);
    });
  } finally {
    Accounts.statementLines = orig;
    g.AccountStatement = prev;
    model.screen.tab = savedTab;
    View.onClick(/** @type {any} */ ({ id: '', disabled: false, dataset: { acperiod: 'month' } }));
  }
  const first = calls[0];
  assert.ok(first);
  assert.equal(first.periodStart, '2026-12-01');
  assert.equal(first.periodEnd, '2026-12-31');
  assert.ok(first.supply);
  assert.equal(first.supply.moves.length, 1);
  assert.equal(html.includes('4,000'), true);
});

test('S5-T8-view-projectFold and S5-T8-view-customStatement attach supply at the fallback', () => {
  seedSupply(5000, 10);
  View.writeAccountScope({ scope: 'all', projectId: '', periodKind: 'month', anchorDate: DAY });
  const orig = Accounts.statementLines;
  /** @type {any} */
  let seen = null;
  Accounts.statementLines = (docs, filter) => {
    seen = filter;
    return orig(docs, filter);
  };
  const prev = g.AccountStatement;
  g.AccountStatement = undefined;
  try {
    withLedger(onLedger, () => {
      View.onClick(/** @type {any} */ ({ id: '', disabled: false, dataset: { acperiod: 'custom' } }));
      View.onInput(/** @type {any} */ ({ id: 'statement-from', value: '2026-12-01' }));
      View.onInput(/** @type {any} */ ({ id: 'statement-to', value: '2026-12-31' }));
      const model = View.modelFor(g.me());
      model.screen.tab = 'statement';
      View.accountHtml(model, PARTY);
    });
  } finally {
    Accounts.statementLines = orig;
    g.AccountStatement = prev;
    View.onClick(/** @type {any} */ ({ id: '', disabled: false, dataset: { acperiod: 'month' } }));
  }
  assert.ok(seen && seen.supply);
  assert.equal(seen.supply.moves.length, 1);
});

test('S5-T9 both figure lists follow the flag and an unknown figure throws', () => {
  const offKeys = () => withLedger(Ledger, () => Accounts.FIGURES.map(row => row.key));
  const onKeys = () => withLedger(onLedger, () => Accounts.FIGURES.map(row => row.key));
  assert.deepEqual(offKeys(), FIGURE_KEYS_OFF);
  assert.equal(onKeys().includes('supplyDeducted'), true);
  assert.deepEqual(offKeys(), FIGURE_KEYS_OFF);
  assert.deepEqual(withLedger(Ledger, () => Statement.FIGURES.slice()), STATEMENT_FIGURES_OFF);
  assert.equal(withLedger(onLedger, () => Statement.FIGURES.includes('supplyDeducted')), true);
  assert.deepEqual(withLedger(Ledger, () => Statement.FIGURES.slice()), STATEMENT_FIGURES_OFF);
  assert.deepEqual(withLedger(Ledger, () => Object.assign({}, Statement.LINE_KEY)), LINE_KEY_OFF);
  assert.equal(withLedger(onLedger, () => Statement.LINE_KEY.supplyDeducted), 'supplyDeducted');
  assert.deepEqual(withLedger(Ledger, () => Object.assign({}, Statement.MUSTAKHLAS_KEY)), MUSTAKHLAS_OFF);
  assert.equal(withLedger(onLedger, () => Statement.MUSTAKHLAS_KEY.supplyDeducted), true);
  const { docs, supply, filter } = unitCase(5000);
  const unknown = flag => withLedger(flag, () => Statement.figureAmount(docs, Object.assign({ supply }, filter), 'notAFigure', false, '', DAY));
  assert.throws(() => unknown(Ledger), /unknown figure/);
  assert.throws(() => unknown(onLedger), /unknown figure/);
  const amount = withLedger(onLedger, () => Statement.figureAmount(docs, Object.assign({ supply }, filter), 'supplyDeducted', false, '', DAY));
  const settlements = withLedger(onLedger, () => Statement.figureAmount(docs, filter, 'settlements', false, '', DAY));
  assert.notEqual(amount, settlements);
});

/**
 * @param {string} day
 */
function stamp(day) {
  const [year, month, date] = day.split('-').map(Number);
  return Date.UTC(year, month - 1, date, 9, 0);
}

test('S5-T10 a late supply and its reversal show only as corrections', () => {
  seedSupply(5000, 10);
  store.accountTxns = laborDocs(5000, 10, '2026-12-10').map(row => Object.assign({}, row, { createdAtServer: stamp('2026-12-10') }));
  store.materialMoves = [];
  const issued = [{
    id: 'iss-dec',
    partyId: PARTY,
    projectId: JOB,
    periodKind: /** @type {'month'} */ ('month'),
    periodStart: '2026-12-01',
    periodEnd: '2026-12-31',
    createdBy: 'u-ameer',
    createdAtServer: stamp('2027-01-02'),
  }];
  const input = (start, end) => ({
    docs: store.accountTxns,
    approvals: issued,
    syncErrors: {},
    outbox: [],
    partyId: PARTY,
    projectId: JOB,
    periodKind: /** @type {'month'} */ ('month'),
    periodStart: start,
    periodEnd: end,
    today: '2027-01-20',
  });
  const before = withLedger(onLedger, () => Statement.periodStatement(input('2026-12-01', '2026-12-31')));
  store.materialMoves = [supplyMove({ txnDate: '2026-12-15', createdAtServer: stamp('2027-01-05') })];
  const after = withLedger(onLedger, () => Statement.periodStatement(input('2026-12-01', '2026-12-31')));
  assert.equal(after.closing, before.closing);
  assert.equal(after.lines.find(line => line.key === 'supplyDeducted').amount, before.lines.find(line => line.key === 'supplyDeducted').amount);
  const january = withLedger(onLedger, () => Statement.periodStatement(input('2027-01-01', '2027-01-31')));
  const late = january.corrections.filter(row => row.key === 'supplyDeducted' && row.part === 'late');
  assert.equal(late.length, 1);
  assert.equal(late[0].amount, 1000);
  store.materialMoves = store.materialMoves.concat([supplyMove({
    id: 'rev_mv-1',
    reversesId: 'mv-1',
    txnDate: '2026-12-15',
    createdAtServer: stamp('2027-01-08'),
  })]);
  const reversed = withLedger(onLedger, () => Statement.periodStatement(input('2027-01-01', '2027-01-31')));
  const revRow = reversed.corrections.filter(row => row.key === 'supplyDeducted' && row.part === 'reversed');
  assert.equal(revRow.length, 1);
  const booked = withLedger(onLedger, () => Statement.periodStatement(input('2026-12-01', '2026-12-31')));
  assert.equal(booked.closing, before.closing);
});

test('S5-T11 opening plus the lines that enter closing equals closing', () => {
  const { docs, supply, filter } = unitCase(5000);
  const bounded = Object.assign({ periodStart: '2026-12-01', periodEnd: '2026-12-31', supply }, filter);
  const on = withLedger(onLedger, () => Accounts.statementLines(docs, bounded));
  const entered = on.lines.reduce((sum, line) => sum + (line.entersClosing && line.key !== 'opening' ? line.amount * line.sign : 0), 0);
  assert.equal(on.opening + entered, on.closing);
  const supplyLine = on.lines.find(line => line.key === 'supplyDeducted');
  const end = MS.balancesWithSupply(docs, supply, { partyId: PARTY, projectId: JOB, periodEnd: '2026-12-31' });
  const before = MS.balancesWithSupply(docs, supply, { partyId: PARTY, projectId: JOB, periodEnd: '2026-11-30' });
  assert.equal(supplyLine.amount, end.supplyDeducted - before.supplyDeducted);
  const off = withLedger(Ledger, () => Accounts.statementLines(docs, filter));
  const plain = Accounts.balances(docs, { partyId: PARTY, projectId: JOB, periodEnd: '2026-12-31' });
  assert.equal(off.lines.some(line => line.key === 'supplyDeducted'), false);
  assert.equal(off.closing, plain.net);
});

/**
 * @param {string} text
 */
function sections(text) {
  /** @type {Record<string, string>} */
  const out = {};
  const parts = text.split(/^# /m);
  for (const part of parts) {
    if (!part) continue;
    const nl = part.indexOf('\n');
    out[part.slice(0, nl)] = part.slice(nl + 1).replace(/\n$/, '');
  }
  return out;
}

/**
 * @param {unknown} value
 * @returns {string}
 */
function stable(value) {
  if (value === null) return 'null';
  if (typeof value === 'number' || typeof value === 'string' || typeof value === 'boolean') return JSON.stringify(value);
  if (Array.isArray(value)) return '[' + value.map(item => stable(item)).join(',') + ']';
  if (typeof value === 'object') {
    const keys = Object.keys(/** @type {object} */ (value));
    return '{' + keys.map(key => JSON.stringify(key) + ':' + stable(/** @type {any} */ (value)[key])).join(',') + '}';
  }
  return JSON.stringify(String(value));
}

/**
 * @param {any} value
 * @param {{ lines: number, must: number }} bag
 */
function stripSupply(value, bag) {
  if (Array.isArray(value)) {
    const isLines = value.some(item => item && item.key === 'approvedLabor');
    if (isLines) {
      const hits = value.filter(item => item && item.key === 'supplyDeducted');
      assert.equal(hits.length, 1);
      assert.deepEqual(hits[0], SUPPLY_LINE);
      bag.lines += 1;
      return value.filter(item => !item || item.key !== 'supplyDeducted').map(item => stripSupply(item, bag));
    }
    return value.map(item => stripSupply(item, bag));
  }
  if (value && typeof value === 'object') {
    /** @type {Record<string, unknown>} */
    const out = {};
    for (const key of Object.keys(value)) {
      if (key === 'supplyDeducted') {
        assert.equal(value[key], 0);
        bag.must += 1;
        continue;
      }
      out[key] = stripSupply(value[key], bag);
    }
    return out;
  }
  return value;
}

test('S5-X1 flag-on capture matches the golden after the two data additions', () => {
  const script = [
    "const on = require('./tests/helpers/ledger-supply-on').load();",
    "const ledgerPath = require.resolve('./public/ledger.js');",
    "require.cache[ledgerPath] = { id: ledgerPath, filename: ledgerPath, loaded: true, exports: on, children: [], paths: [] };",
    "global.Ledger = on;",
    "const { capture } = require('./tests/flag-off-supply.js');",
    "process.stdout.write(capture());",
  ].join('\n');
  const run = spawnSync(process.execPath, ['-e', script], { cwd: ROOT, encoding: 'utf8' });
  assert.equal(run.status, 0, run.stderr);
  const golden = fs.readFileSync(path.join(ROOT, 'tests/golden/flag-off-supply.txt'), 'utf8');
  const got = sections(run.stdout);
  const want = sections(golden);
  const stripNames = ['statementLines', 'bookedStatement', 'mustakhlas'];
  for (const name of Object.keys(want)) {
    if (!stripNames.includes(name)) {
      assert.equal(got[name], want[name], name);
      continue;
    }
    const bag = { lines: 0, must: 0 };
    const stripped = stripSupply(JSON.parse(got[name]), bag);
    assert.equal(stable(stripped), want[name], name);
    if (name === 'mustakhlas') assert.equal(bag.must, 1);
    else assert.equal(bag.lines, 1);
  }
});

/**
 * @param {string} html
 */
function skeleton(html) {
  return html.replace(/[0-9][0-9,]*/g, '#').split(FOR_HIM).join('DIR').split(FOR_US).join('DIR');
}

test('S5-X2 rendered cards gain no element, text or class when supply rows exist', () => {
  seedSupply(5000, 10);
  View.writeAccountScope({ scope: 'project', projectId: JOB, periodKind: 'month', anchorDate: DAY });
  const render = () => {
    const model = View.modelFor(g.me());
    const overview = View.accountHtml(model, PARTY);
    const card = View.agreementCardBody(store.agreements[0], {
      parties: [{ id: PARTY, name: 'Kareem' }],
      projects: [{ id: JOB, name: 'School' }],
      mark: '',
    });
    const input = {
      docs: store.accountTxns,
      approvals: [],
      syncErrors: {},
      outbox: [],
      partyId: PARTY,
      projectId: JOB,
      periodKind: /** @type {'month'} */ ('month'),
      periodStart: '2026-12-01',
      periodEnd: '2026-12-31',
      today: '2026-12-10',
    };
    const booked = Statement.periodStatement(input);
    return {
      overview,
      card,
      statement: Statement.statementCardHtml(booked),
      must: Statement.mustakhlasHtml(booked),
    };
  };
  const bare = withLedger(onLedger, () => {
    const moves = store.materialMoves;
    store.materialMoves = [];
    const html = render();
    store.materialMoves = moves;
    return html;
  });
  const full = withLedger(onLedger, render);
  for (const key of Object.keys(bare)) {
    assert.equal(skeleton(full[key]), skeleton(bare[key]), key);
    assert.equal(full[key].includes('supplyDeducted'), false, key);
  }
  seedSupply(500, 10);
  const crossed = withLedger(onLedger, render);
  const above = withLedger(onLedger, () => {
    store.materialMoves = [];
    return render();
  });
  assert.equal(skeleton(crossed.overview), skeleton(above.overview));
  assert.equal(above.overview.includes(FOR_HIM), true);
  assert.equal(crossed.overview.includes(FOR_US), true);
});

/**
 * A booked card whose only non-zero figure is the supply line.
 * Opening, closing and the labor line stay at 0 so the line-content test
 * can see the skip. The one correction is a late supply row.
 * @returns {BookedStatement}
 */
function supplyOnlyCard() {
  return {
    periodStart: '2026-12-01',
    periodEnd: '2026-12-31',
    opening: 0,
    closing: 0,
    issuedAt: null,
    queuedIds: [],
    pendingIds: [],
    unreviewedCashIds: [],
    overLimitIds: [],
    orphanDrawIds: [],
    lines: [
      { key: 'opening', label: 'open', amount: 0, sign: 1, entersClosing: true },
      { key: 'approvedLabor', label: 'labor', amount: 0, sign: 1, entersClosing: true },
      { key: 'supplyDeducted', label: '', amount: 1000, sign: -1, entersClosing: true },
      { key: 'closing', label: 'close', amount: 0, sign: 1, entersClosing: false },
    ],
    corrections: [{
      key: 'supplyDeducted',
      label: '',
      part: 'late',
      kind: 'window',
      amount: 1000,
      effect: -1,
      source: { periodStart: '2026-12-01', periodEnd: '2026-12-31' },
    }],
  };
}

test('S5-X2b every renderer that skips a supply line emits none', () => {
  seedSupply(5000, 10);
  const savedPeriod = Statement.periodStatement;
  const model = View.modelFor(g.me());
  const savedTab = model.screen.tab;
  try {
    withLedger(onLedger, () => {
      View.writeAccountScope({ scope: 'project', projectId: JOB, periodKind: 'month', anchorDate: DAY });
      model.screen.tab = 'statement';
      Statement.periodStatement = () => null;
      const html = View.accountHtml(model, PARTY);
      const lines = View.statementFor(g.me(), PARTY).lines;
      const supply = lines.filter(line => line.key === Accounts.SUPPLY_LINE_KEY);
      const kept = lines.filter(line => line.key !== Accounts.SUPPLY_LINE_KEY);
      assert.equal(supply.length, 1);
      assert.notEqual(supply[0].amount, 0);
      // The two extra rows are the period bounds in statementHtml, not statement lines.
      assert.equal(html.split('<div class="kv"').length - 1, kept.length + 2);
      assert.equal(html.includes('<span></span>'), false);

      const stub = supplyOnlyCard();
      const card = Statement.statementCardHtml(stub);
      const cardKept = stub.lines.filter(line => line.key !== Accounts.SUPPLY_LINE_KEY);
      assert.equal(card.split('<div class="kv"').length - 1, cardKept.length);
      assert.equal(card.includes('<span></span>'), false);
      assert.equal(stub.corrections.filter(row => row.key === Accounts.SUPPLY_LINE_KEY && row.effect !== 0).length, 1);
      assert.equal(card.split('data-correction="1"').length - 1, 0);
      const must = Statement.mustakhlasHtml(stub);
      assert.equal(must.split('data-correction="1"').length - 1, 0);

      store.projects = [
        { id: JOB, name: 'School', status: 'active' },
        { id: 'job-2', name: 'Yard', status: 'active' },
      ];
      store.agreements = [agreement(), agreement({ id: 'ag-2', projectId: 'job-2' })];
      View.writeAccountScope({ scope: 'all', projectId: '', periodKind: 'month', anchorDate: DAY });
      Statement.periodStatement = () => stub;
      const folded = View.accountHtml(View.modelFor(g.me()), PARTY);
      assert.equal(folded.includes('data-acproj="' + JOB + '"'), true);
      assert.equal(folded.includes('data-acproj="job-2"'), true);
      assert.equal(folded.split(PROJECT_ROW).length - 1, 1);
    });
  } finally {
    Statement.periodStatement = savedPeriod;
    model.screen.tab = savedTab;
    View.writeAccountScope({ scope: 'project', projectId: JOB, periodKind: 'month', anchorDate: DAY });
  }
});

test('S5-X3 supply rows change the statement and the balance', () => {
  const { docs, supply, filter } = unitCase(5000);
  const off = withLedger(Ledger, () => Accounts.statementLines(docs, Object.assign({ periodStart: '2026-12-01', periodEnd: '2026-12-31' }, filter)));
  const on = withLedger(onLedger, () => Accounts.statementLines(docs, Object.assign({ periodStart: '2026-12-01', periodEnd: '2026-12-31', supply }, filter)));
  assert.notEqual(on.closing, off.closing);
  assert.equal(on.lines.find(line => line.key === 'supplyDeducted').amount, 1000);
  const plain = Accounts.balances(docs, filter);
  const wrapped = MS.balancesWithSupply(docs, supply, filter);
  assert.notEqual(wrapped.net, plain.net);
});

test('S5-X4 one flag declaration, no module copy, no waste constant', () => {
  const files = fs.readdirSync(PUBLIC).filter(name => name.endsWith('.js'));
  let declarations = 0;
  for (const name of files) {
    const text = fs.readFileSync(path.join(PUBLIC, name), 'utf8');
    const decl = text.split('const SUPPLY_ON = false;').length - 1;
    declarations += decl;
    assert.equal(text.includes('const SUPPLY_ON = true;'), false, name);
    assert.equal(text.includes('WASTE_PCT'), false, name);
    if (name !== 'ledger.js') assert.equal(/SUPPLY_ON\s*=(?!=)/.test(text), false, name);
  }
  assert.equal(declarations, 1);
  const ledger = fs.readFileSync(path.join(PUBLIC, 'ledger.js'), 'utf8');
  assert.equal(ledger.includes('const RETURNS_ON = false;'), true);
  assert.equal(ledger.includes('const SUPPLY_ON = false;'), true);
  const receipts = fs.readFileSync(path.join(PUBLIC, 'receipt-photo.js'), 'utf8');
  assert.equal(receipts.includes('const RECEIPTS_ON = false;'), true);
});

test('S5-X5 index.html loads material-supply once between accounts.js and accounts-view.js', () => {
  const html = fs.readFileSync(path.join(PUBLIC, 'index.html'), 'utf8');
  const tags = html.split('<script src="material-supply.js"></script>').length - 1;
  assert.equal(tags, 1);
  const between = html.split('<script src="accounts.js"></script>')[1].split('<script src="accounts-view.js"></script>')[0];
  assert.equal(between.includes('material-supply.js'), true);
});

test('S5-X6 five hundred supply rows keep the hand-counted deduction', () => {
  const buy = purchase({ id: 'buy-500', amount: 50000, qty: 500 });
  const moves = [];
  for (let i = 0; i < 500; i++) {
    moves.push(supplyMove({ id: 'mv-' + i, purchaseId: 'buy-500', qty: 1, value: 100 }));
  }
  const docs = laborDocs(20000, 100);
  const wrapped = MS.balancesWithSupply(docs, { agreements: [agreement()], moves, purchases: [buy] }, { partyId: PARTY, projectId: JOB });
  assert.equal(wrapped.supplyDeducted, 10000);
});

test('S5-X7 a flipped flag literal must not ship an empty label or a render skip', () => {
  const ledger = fs.readFileSync(path.join(PUBLIC, 'ledger.js'), 'utf8');
  if (ledger.includes('const SUPPLY_ON = true;')) {
    const accounts = fs.readFileSync(path.join(PUBLIC, 'accounts.js'), 'utf8');
    const statement = fs.readFileSync(path.join(PUBLIC, 'accounts-statement.js'), 'utf8');
    const view = fs.readFileSync(path.join(PUBLIC, 'accounts-view.js'), 'utf8');
    assert.equal(accounts.includes("label: ''"), false);
    assert.equal(statement.includes("label: ''"), false);
    assert.equal(view.includes('SUPPLY_LINE_KEY'), false);
    assert.equal(statement.includes('SUPPLY_LINE_KEY'), false);
  }
  const ROW18 = 'مواد مخصومة من المستخلص';
  const prevLedger = g.Ledger;
  const prevUi = g.SupplyUi;
  function lineLabel() {
    const rows = Accounts.FIGURES;
    const line = rows.find(row => row.key === 'supplyDeducted');
    assert.ok(line);
    return line.label;
  }
  g.Ledger = onLedger;
  g.SupplyUi = require('../public/supply-ui.js');
  try {
    assert.equal(lineLabel(), ROW18);
  } finally {
    g.Ledger = prevLedger;
    if (prevUi === undefined) delete g.SupplyUi;
    else g.SupplyUi = prevUi;
  }
  g.Ledger = onLedger;
  delete g.SupplyUi;
  try {
    assert.equal(lineLabel(), '');
  } finally {
    g.Ledger = prevLedger;
    if (prevUi === undefined) delete g.SupplyUi;
    else g.SupplyUi = prevUi;
  }
});
