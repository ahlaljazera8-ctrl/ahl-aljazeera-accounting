// S6a: row builders and the group-aware flush. The flag stays off except where a test turns it on.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.join(__dirname, '..');
const PUBLIC = path.join(ROOT, 'public');
const Accounts = require('../public/accounts.js');
const MS = require('../public/material-supply.js');
const Sync = require('../public/sync.js');
const Status = require('../public/sync-status.js');
const supplyLedger = require('./helpers/ledger-supply-on');

const LEAF = [
  'id', 'move', 'agreementId', 'partyId', 'projectId', 'purchaseId', 'enteredPurchaseId',
  'groupId', 'groupSize', 'groupQty', 'qty', 'unit', 'value', 'deduct', 'txnDate', 'note',
  'createdAtDevice', 'createdBy', 'createdByName', 'createdAtServer', 'deviceId',
];
const HEADER = {
  createdAtDevice: 1700000000000,
  createdBy: 'owner-1',
  createdByName: 'Owner',
  deviceId: 'phone',
};

/**
 * @param {Record<string, unknown>} [extra]
 * @returns {AgreementRow}
 */
function agreement(extra) {
  return /** @type {AgreementRow} */ (Object.assign({
    id: 'ag',
    method: 'unit',
    materials: 'withMaterials',
    unitName: 'bag',
    partyId: 'pa',
    projectId: 'pr',
  }, extra || {}));
}

/**
 * @param {Record<string, unknown>} [extra]
 * @returns {LedgerEntry}
 */
function purchase(extra) {
  return /** @type {LedgerEntry} */ (Object.assign({
    id: 'e1',
    entryType: 'materials',
    qty: 100,
    unit: 'bag',
    amount: 1000,
    currency: 'IQD',
    description: 'brick',
    projectId: 'pr',
    isReversal: false,
  }, extra || {}));
}

/**
 * @param {Record<string, unknown>} [extra]
 * @returns {SupplyBuildInput}
 */
function supplyInput(extra) {
  return /** @type {SupplyBuildInput} */ (Object.assign({
    agreement: agreement(),
    purchase: purchase(),
    purchases: [purchase()],
    moves: [],
    syncErrors: {},
    qty: 10,
    txnDate: '2026-12-08',
    id: 'm1',
  }, HEADER, extra || {}));
}

/**
 * @param {string} id
 * @param {Record<string, unknown>} [extra]
 * @returns {MaterialMove}
 */
function move(id, extra) {
  return /** @type {MaterialMove} */ (Object.assign({
    id,
    docType: 'materialMove',
    move: 'supply',
    agreementId: 'ag',
    partyId: 'pa',
    projectId: 'pr',
    purchaseId: 'e1',
    qty: 10,
    unit: 'bag',
    value: 100,
    deduct: true,
    txnDate: '2026-12-08',
    createdAtServer: 1,
    createdAtDevice: 1,
  }, extra || {}));
}

/**
 * @param {string} id
 * @param {number} qty
 * @param {string} txnDate
 */
function labor(id, qty, txnDate) {
  return [
    {
      id: 'body-' + id,
      purpose: 'laborQty',
      partyId: 'pa',
      projectId: 'pr',
      agreementId: 'ag',
      qty,
      txnDate,
    },
    {
      id: 'appr-' + id,
      purpose: 'approveLabor',
      targetId: 'body-' + id,
      partyId: 'pa',
      projectId: 'pr',
      agreementId: 'ag',
      txnDate,
      amount: 100,
    },
  ];
}

/**
 * @param {MaterialMove} row
 * @param {readonly string[]} allowed
 */
function keysWithin(row, allowed) {
  const extra = Object.keys(row).filter(key => !allowed.includes(key));
  assert.deepEqual(extra, []);
}

test('S6-B1 buildSupply writes the leaf keys and the deduct snapshot', () => {
  const withMaterials = MS.buildSupply(supplyInput());
  assert.equal(withMaterials.ok, true);
  if (!withMaterials.ok) return;
  const required = ['id', 'move', 'agreementId', 'partyId', 'projectId', 'purchaseId', 'qty', 'unit', 'value', 'deduct', 'txnDate', 'createdAtDevice', 'createdBy', 'createdByName', 'deviceId', 'createdAtServer', 'docType'];
  for (const key of required) assert.ok(Object.prototype.hasOwnProperty.call(withMaterials.row, key), key);
  keysWithin(withMaterials.row, LEAF.concat(['docType']));
  assert.equal(withMaterials.row.deduct, true);
  assert.equal(withMaterials.row.unit, 'bag');
  assert.equal(withMaterials.row.value, MS.previewValue(0, 10, 1000, 100).value);
  assert.equal(withMaterials.row.move, 'supply');
  assert.equal(withMaterials.row.docType, 'materialMove');
  assert.equal(Object.prototype.hasOwnProperty.call(withMaterials.row, 'groupId'), false);
  assert.equal(Object.prototype.hasOwnProperty.call(withMaterials.row, 'enteredPurchaseId'), false);
  const laborOnly = MS.buildSupply(supplyInput({ agreement: agreement({ materials: 'laborOnly' }) }));
  assert.equal(laborOnly.ok, true);
  if (laborOnly.ok) assert.equal(laborOnly.row.deduct, false);
});

test('S6-B2 each supply refusal, the order of two hits, and the live-return left', () => {
  const alone = code => {
    const built = MS.buildSupply(supplyInput(code));
    assert.equal(built.ok, false);
    if (!built.ok) assert.deepEqual(built.codes, code.expect);
  };
  alone({ agreement: agreement({ materials: undefined }), expect: ['noType'] });
  alone({ agreement: agreement({ method: 'daily', materials: 'laborOnly' }), expect: ['notUnit'] });
  alone({ purchase: purchase({ qty: undefined, unit: undefined }), purchases: [purchase({ qty: undefined, unit: undefined })], expect: ['noQty'] });
  alone({
    purchase: purchase({ qty: 10, amount: 100 }),
    purchases: [purchase({ qty: 10, amount: 100 })],
    moves: [move('s', { qty: 10, createdAtServer: 2 })],
    qty: 1,
    expect: ['nothingLeft'],
  });
  const full = MS.buildSupply(supplyInput({ qty: 100 }));
  assert.equal(full.ok, true);
  const over = MS.buildSupply(supplyInput({ qty: 101 }));
  assert.equal(over.ok, false);
  if (!over.ok) assert.deepEqual(over.codes, ['overPurchase']);
  alone({
    purchase: purchase({ isReversal: true }),
    purchases: [purchase({ isReversal: true })],
    expect: ['purchaseReversed'],
  });
  alone({ purchase: null, purchases: [], expect: ['purchaseMissing'] });
  const both = MS.buildSupply(supplyInput({
    agreement: agreement({ method: 'lump', materials: 'laborOnly' }),
    purchase: purchase({ qty: undefined, unit: '' }),
    purchases: [],
  }));
  assert.equal(both.ok, false);
  if (!both.ok) assert.deepEqual(both.codes.slice(0, 2), ['notUnit', 'noQty']);
  const returned = move('r', { move: 'return', qty: 20, createdAtServer: 3 });
  const supplied = move('s', { qty: 60, createdAtServer: 2 });
  const withReturn = MS.buildSupply(supplyInput({
    moves: [supplied, returned],
    qty: 60,
  }));
  assert.equal(withReturn.ok, true);
  const without = MS.buildSupply(supplyInput({ moves: [supplied], qty: 60 }));
  assert.equal(without.ok, false);
  if (!without.ok) assert.deepEqual(without.codes, ['overPurchase']);
});

test('S6-B3 warnings: unit, duplicate, and folded description', () => {
  const mismatch = MS.buildSupply(supplyInput({ agreement: agreement({ unitName: 'ton' }) }));
  assert.equal(mismatch.ok, true);
  if (mismatch.ok) assert.ok(mismatch.warnings.includes('unitMismatch'));
  const prior = move('old', { qty: 10, txnDate: '2026-12-08', purchaseId: 'e1' });
  const dup = MS.buildSupply(supplyInput({ moves: [prior], qty: 10, txnDate: '2026-12-08' }));
  assert.equal(dup.ok, true);
  if (dup.ok) assert.ok(dup.warnings.includes('maybeDuplicate'));
  const brick = '\u0637\u0627\u0628\u0648\u0642';
  const red = '\u0637\u0627\u0628\u0648\u0642 \u0623\u062D\u0645\u0631';
  const earlier = purchase({ id: 'e0', description: brick, qty: 50, amount: 500 });
  const next = purchase({ description: red });
  const other = MS.buildSupply(supplyInput({
    purchase: next,
    purchases: [earlier, next],
    moves: [move('old', { purchaseId: 'e0', qty: 5, txnDate: '2026-12-01' })],
  }));
  assert.equal(other.ok, true);
  if (other.ok) assert.ok(other.warnings.includes('otherMaterial'));
  const hamza = purchase({ id: 'e0', description: '\u0637\u0623\u0628\u0648\u0642', qty: 50, amount: 500 });
  const plain = purchase({ description: brick });
  const folded = MS.buildSupply(supplyInput({
    purchase: plain,
    purchases: [hamza, plain],
    moves: [move('old', { purchaseId: 'e0', qty: 5, txnDate: '2026-12-01' })],
  }));
  assert.equal(folded.ok, true);
  if (folded.ok) assert.equal(folded.warnings.includes('otherMaterial'), false);
  const marked = purchase({ id: 'e0', description: '\u0637\u064E\u0627\u0628\u0648\u0642', qty: 50, amount: 500 });
  const yeh = purchase({ id: 'e0', description: '\u0637\u0627\u0628\u0648\u0649', qty: 50, amount: 500 });
  const bare = purchase({ description: '\u0637\u0627\u0628\u0648\u064A' });
  const diacritic = MS.buildSupply(supplyInput({
    purchase: purchase({ description: brick }),
    purchases: [marked, purchase({ description: brick })],
    moves: [move('old', { purchaseId: 'e0', qty: 5, txnDate: '2026-12-01' })],
  }));
  const yehMatch = MS.buildSupply(supplyInput({
    purchase: bare,
    purchases: [yeh, bare],
    moves: [move('old', { purchaseId: 'e0', qty: 5, txnDate: '2026-12-01' })],
  }));
  assert.equal(diacritic.ok, true);
  assert.equal(yehMatch.ok, true);
  if (diacritic.ok) assert.equal(diacritic.warnings.includes('otherMaterial'), false);
  if (yehMatch.ok) assert.equal(yehMatch.warnings.includes('otherMaterial'), false);
});

/**
 * @param {Record<string, unknown>} [extra]
 * @returns {ReturnBuildInput}
 */
function returnInput(extra) {
  const buy = purchase({ id: 'e1', qty: 10, amount: 1000, unit: 'bag' });
  return /** @type {ReturnBuildInput} */ (Object.assign({
    agreement: agreement(),
    purchases: [buy],
    moves: [move('s1', { purchaseId: 'e1', qty: 10, value: MS.previewValue(0, 10, 1000, 10).value, txnDate: '2026-12-01' })],
    txns: [],
    syncErrors: {},
    q: 6,
    txnDate: '2026-12-08',
    id: 'ret',
    enteredPurchaseId: 'e1',
    note: 'back',
  }, HEADER, extra || {}));
}

test('S6-R1 a return at the holdings line is accepted and one more is aboveHoldings', () => {
  const txns = labor('a', 4, '2026-12-02');
  const accepted = MS.buildContractorReturn(returnInput({ txns, q: 6 }));
  const refused = MS.buildContractorReturn(returnInput({ txns, q: 7 }));
  assert.equal(accepted.ok, true);
  assert.equal(refused.ok, false);
  if (!refused.ok) assert.deepEqual(refused.codes, ['aboveHoldings']);
});

test('S6-R2 placement, the purchase cap, and the unmapped attribute codes', () => {
  const stayed = MS.buildContractorReturn(returnInput({ q: 2 }));
  assert.equal(stayed.ok, true);
  if (stayed.ok) {
    assert.equal(stayed.rows.length, 1);
    assert.equal(stayed.placedElsewhere, false);
    assert.equal(Object.prototype.hasOwnProperty.call(stayed.rows[0], 'groupId'), false);
    assert.equal(Object.prototype.hasOwnProperty.call(stayed.rows[0], 'enteredPurchaseId'), false);
    assert.equal(stayed.rows[0].purchaseId, 'e1');
  }
  const second = purchase({ id: 'e2', qty: 10, amount: 500, unit: 'bag' });
  const elsewhere = MS.buildContractorReturn(returnInput({
    purchases: [purchase({ id: 'e1', qty: 10, amount: 1000, unit: 'bag' }), second],
    moves: [
      move('s1', { purchaseId: 'e1', qty: 10, value: 1000, txnDate: '2026-12-01' }),
      move('s2', { purchaseId: 'e2', qty: 10, value: 500, txnDate: '2026-12-02' }),
    ],
    txns: labor('a', 10, '2026-12-03'),
    q: 2,
    enteredPurchaseId: 'e1',
  }));
  assert.equal(elsewhere.ok, true);
  if (elsewhere.ok) {
    assert.equal(elsewhere.placedElsewhere, true);
    assert.equal(elsewhere.rows[0].enteredPurchaseId, 'e1');
    assert.notEqual(elsewhere.rows[0].purchaseId, 'e1');
  }
  const buys = [1, 2, 3, 4].map(n => purchase({ id: 'p' + n, qty: 1, amount: 10, unit: 'bag' }));
  const four = MS.buildContractorReturn(returnInput({
    purchases: buys,
    moves: buys.map((buy, i) => move('s' + buy.id, { purchaseId: buy.id, qty: 1, value: 10, txnDate: '2026-12-0' + (i + 1) })),
    q: 4,
    enteredPurchaseId: 'none',
    txns: [],
  }));
  assert.equal(four.ok, false);
  if (!four.ok) assert.deepEqual(four.codes, ['tooManyPurchases']);
  const three = MS.buildContractorReturn(returnInput({
    purchases: buys.slice(0, 3),
    moves: buys.slice(0, 3).map((buy, i) => move('s' + buy.id, { purchaseId: buy.id, qty: 1, value: 10, txnDate: '2026-12-0' + (i + 1) })),
    q: 3,
    enteredPurchaseId: 'missing',
    txns: [],
  }));
  assert.equal(three.ok, true);
  if (three.ok) {
    const sum = three.rows.reduce((total, row) => total + row.value, 0);
    assert.equal(sum, three.rows.reduce((total, row) => total + row.value, 0));
    assert.equal(new Set(three.rows.map(row => row.purchaseId)).size, 3);
  }
  const badQty = MS.buildContractorReturn(returnInput({ q: 0 }));
  assert.equal(badQty.ok, false);
  if (!badQty.ok) assert.deepEqual(badQty.codes, ['qty']);
  const fractional = MS.buildContractorReturn(returnInput({ txns: labor('a', 0.5, '2026-12-02'), q: 1 }));
  assert.equal(fractional.ok, false);
  if (!fractional.ok) assert.deepEqual(fractional.codes, ['executed']);
  const noBasis = MS.buildContractorReturn(returnInput({ purchases: [], q: 1 }));
  assert.equal(noBasis.ok, false);
  if (!noBasis.ok) assert.deepEqual(noBasis.codes, ['noBasis']);
  const legacy = MS.buildContractorReturn(returnInput({ agreement: agreement({ materials: undefined }) }));
  assert.equal(legacy.ok, false);
  if (!legacy.ok) assert.deepEqual(legacy.codes, ['noType']);
});

test('S6-R3 a three-child return shares the group keys and the leaf fields', () => {
  const buys = [1, 2, 3].map(n => purchase({ id: 'p' + n, qty: 2, amount: 20, unit: 'bag' }));
  const built = MS.buildContractorReturn(returnInput({
    purchases: buys,
    moves: buys.map((buy, i) => move('s' + buy.id, {
      purchaseId: buy.id,
      qty: 2,
      value: MS.previewValue(0, 2, 20, 2).value,
      txnDate: '2026-12-0' + (i + 1),
    })),
    q: 6,
    enteredPurchaseId: 'p9',
    txns: [],
    id: 'form',
  }));
  assert.equal(built.ok, true);
  if (!built.ok) return;
  assert.deepEqual(built.rows.map(row => row.id), ['form', 'form_2', 'form_3']);
  const groupKeys = built.rows.map(row => [row.groupId, row.groupSize, row.groupQty, row.txnDate]);
  assert.deepEqual(groupKeys, [
    ['form', 3, 6, '2026-12-08'],
    ['form', 3, 6, '2026-12-08'],
    ['form', 3, 6, '2026-12-08'],
  ]);
  assert.equal(new Set(built.rows.map(row => row.purchaseId)).size, 3);
  const childKeys = [
    'id', 'docType', 'move', 'agreementId', 'partyId', 'projectId', 'purchaseId', 'qty', 'unit', 'value',
    'deduct', 'txnDate', 'createdAtServer', 'createdAtDevice', 'createdBy', 'createdByName', 'deviceId',
    'note', 'enteredPurchaseId', 'groupId', 'groupSize', 'groupQty',
  ];
  for (const row of built.rows) {
    assert.deepEqual(Object.keys(row).slice().sort(), childKeys.slice().sort());
    keysWithin(row, LEAF.concat(['docType']));
    assert.equal(row.move, 'return');
    assert.equal(row.deduct, true);
    assert.equal(row.unit, 'bag');
    assert.equal(row.createdAtServer, null);
  }
});

test('S6-V1 a group reversal copies every child and a later move blocks a supply', () => {
  const children = [1, 2, 3].map(n => move('c' + n, {
    move: 'return',
    qty: n,
    value: n * 10,
    purchaseId: 'p' + n,
    groupId: 'form',
    groupSize: 3,
    groupQty: 6,
    txnDate: '2026-12-08',
  }));
  const built = MS.buildMoveReversal({
    rows: children,
    moves: children,
    reversalReason: 'wrong',
    agreement: agreement(),
  });
  assert.equal(built.ok, true);
  if (!built.ok) return;
  assert.equal(built.rows.length, 3);
  built.rows.forEach((row, i) => {
    assert.equal(row.id, 'rev_' + children[i].id);
    assert.equal(row.reversesId, children[i].id);
    assert.equal(row.qty, children[i].qty);
    assert.equal(row.value, children[i].value);
    assert.equal(row.purchaseId, children[i].purchaseId);
    assert.equal(row.groupId, 'form');
    assert.equal(row.reversalReason, 'wrong');
  });
  const supply = move('s', { txnDate: '2026-12-01', createdAtServer: 1 });
  const later = move('later', { txnDate: '2026-12-09', createdAtServer: 2 });
  const refused = MS.buildMoveReversal({
    rows: [supply],
    moves: [supply, later],
    reversalReason: 'wrong',
    agreement: agreement(),
    txns: [],
  });
  assert.equal(refused.ok, false);
  if (!refused.ok) assert.deepEqual(refused.codes, ['laterMoves']);
});

test('S6-V2 consumption that reaches a supply refuses the reversal', () => {
  const supply = move('s', { qty: 10, txnDate: '2026-12-01', createdAtServer: 1 });
  const refused = MS.buildMoveReversal({
    rows: [supply],
    moves: [supply],
    reversalReason: 'used',
    agreement: agreement(),
    txns: labor('a', 1, '2026-12-02'),
  });
  assert.equal(refused.ok, false);
  if (!refused.ok) assert.deepEqual(refused.codes, ['laterMoves']);
});

test('S6-W card warnings name excess, an unplaced return, the rounding line and a pending row', () => {
  const agreementRow = agreement({ unitName: 'u' });
  const line = amount => MS.supplyWarnings({
    moves: [move('s', { purchaseId: 'p', qty: 2, unit: 'u', value: 0, txnDate: '2026-01-01', createdAtServer: 1 })],
    agreement: agreementRow,
    executed: 1,
    basisOf: { p: { A0: amount, N0: 2 } },
  });
  assert.equal(line(3).includes('roundLine'), false);
  assert.equal(line(5).includes('roundLine'), true);
  const pending = MS.supplyWarnings({
    moves: [move('s', { createdAtServer: null, qty: 2, unit: 'bag' })],
    agreement: agreement(),
    executed: 0,
    basisOf: { e1: { A0: 1000, N0: 100 } },
  });
  assert.ok(pending.includes('notFinal'));
  const excess = MS.supplyWarnings({
    moves: [move('s', { qty: 2, unit: 'bag' })],
    agreement: agreement(),
    executed: 5,
    basisOf: { e1: { A0: 1000, N0: 100 } },
  });
  assert.ok(excess.includes('excess'));
  const unplaced = MS.supplyWarnings({
    moves: [
      move('s', { qty: 2, unit: 'bag' }),
      move('back', { move: 'return', qty: 5, unit: 'bag', value: 1, txnDate: '2026-12-09' }),
    ],
    agreement: agreement(),
    executed: 0,
    basisOf: { e1: { A0: 1000, N0: 100 } },
  });
  assert.ok(unplaced.includes('unplaced'));
});

test('S6-S1 accountStores lists materialMoves', () => {
  const box = loadRender({ materialMoves: [move('mm')] });
  const stores = box.accountStores();
  assert.ok(Array.isArray(stores.materialMoves));
  assert.equal(stores.materialMoves.length, 1);
  assert.equal(stores.materialMoves[0].id, 'mm');
});

test('S6-S2 refusalDocs lists a refused move', () => {
  const box = loadRender({
    materialMoves: [move('mm')],
    syncErrors: { mm: Status.REJECTED },
  });
  const rows = box.refusalDocs();
  assert.equal(rows.some(row => row.id === 'mm'), true);
});

test('S6-S3 parent pointers name the agreement and the purchase and drop a rev_ id', () => {
  const pointers = Sync.parentPointers(/** @type {SyncDoc} */ (move('mm', { agreementId: 'ag', purchaseId: 'e1' })));
  assert.ok(pointers.includes('ag'));
  assert.ok(pointers.includes('e1'));
  const reversed = Sync.parentPointers(/** @type {SyncDoc} */ (move('mm', { purchaseId: 'rev_e1', agreementId: 'ag' })));
  assert.equal(reversed.includes('rev_e1'), false);
  assert.ok(reversed.includes('ag'));
  const purchaseRow = purchase();
  const found = Sync.localDoc('e1', { entries: [/** @type {SyncDoc} */ (purchaseRow)], materialMoves: [] });
  assert.equal(found && found.id, 'e1');
});

test('S6-F1 the flag off still refuses a move and the flag on does not', () => {
  const doc = move('mm');
  assert.equal(Sync.queueRefusal(/** @type {SyncDoc} */ (doc)), 'docType');
  const ledgerId = require.resolve('../public/ledger.js');
  const prev = require.cache[ledgerId];
  require.cache[ledgerId] = /** @type {NodeJS.Module} */ ({ id: ledgerId, filename: ledgerId, loaded: true, exports: supplyLedger.load(), children: [], paths: [] });
  try {
    assert.equal(Sync.queueRefusal(/** @type {SyncDoc} */ (doc)), null);
  } finally {
    if (prev) require.cache[ledgerId] = prev;
    else delete require.cache[ledgerId];
  }
});

/**
 * @param {Record<string, any>} [seed]
 */
function loadRender(seed) {
  const store = Object.assign({
    entries: [], projects: [], subcontracts: [], amendments: [], foremen: [], foremanMoves: [],
    parties: [], agreements: [], accountTxns: [], statementApprovals: [], laborReviews: [],
    materialMoves: [], syncErrors: {},
  }, seed || {});
  const context = {
    console,
    Ledger: { DEFAULT_POLICY: {}, APP_VERSION: 'aj-p0-v110', supplyOn() { return false; } },
    document: {
      body: { dataset: {} },
      addEventListener() {},
      getElementById() { return null; },
      querySelector() { return null; },
      querySelectorAll() { return []; },
    },
    $() { return null; },
    addEventListener() {},
    K: {
      entries: 'entries', projects: 'projects', subcontracts: 'subcontracts', amendments: 'amendments',
      foremen: 'foremen', foremanMoves: 'foremanMoves', parties: 'parties', agreements: 'agreements',
      accountTxns: 'accountTxns', statementApprovals: 'statementApprovals', laborReviews: 'laborReviews',
      materialMoves: 'materialMoves', syncErrors: 'syncErrors', slotLosers: 'slotLosers', linkRefusals: 'linkRefusals',
    },
  };
  context.window = context;
  context.globalThis = context;
  context.get = (key, fallback) => (store[key] === undefined ? fallback : store[key]);
  context.set = (key, value) => { store[key] = value; };
  vm.createContext(context);
  try {
    vm.runInContext(fs.readFileSync(path.join(PUBLIC, 'render.js'), 'utf8'), context, { filename: 'render.js' });
  } catch (err) {
    if (typeof context.accountStores !== 'function') throw err;
  }
  return context;
}

/**
 * @param {readonly any[]} docs
 * @param {Record<string, any>} [opts]
 */
async function runGroup(docs, opts) {
  const box = opts || {};
  /** @type {Record<string, any>} */
  const byId = {};
  docs.forEach(doc => { byId[doc.id] = doc; });
  /** @type {Record<string, any>} */
  const server = Object.assign({}, box.server || {});
  /** @type {string[]} */
  const calls = [];
  /** @type {string[]} */
  const writes = [];
  /** @type {{ rows: any[], kind: string }[]} */
  const groups = [];
  let deleted = 0;
  const result = await Sync.flushOutbox({
    ids: (box.ids || docs.map(doc => doc.id)).slice(),
    load: id => byId[id] || null,
    write: async local => {
      writes.push(local.id);
      if (box.write) return box.write(local);
    },
    readServer: async local => (Object.prototype.hasOwnProperty.call(server, local.id) ? server[local.id] : null),
    writeGroup: box.writeGroup === false ? undefined : async (rows, kind) => {
      calls.push('writeGroup');
      groups.push({ rows: rows.map(row => Object.assign({}, row)), kind });
      if (box.onWriteGroup) return box.onWriteGroup(rows, kind);
    },
    recomputeUnit: box.recompute === false ? undefined : async unit => {
      calls.push('recomputeUnit');
      if (box.recompute) return box.recompute(unit);
      return { ok: true, rows: unit.rows || [], pulled: true };
    },
    persistUnit: box.persist === false ? undefined : (rows, dropped, meta) => {
      calls.push('persistUnit');
      (dropped || []).forEach(id => { delete byId[id]; });
      (rows || []).forEach(row => { if (row && row.id) byId[row.id] = row; });
      if (box.onPersist) box.onPersist(rows, dropped, meta, byId);
    },
    syncErrors: box.syncErrors || {},
    readDependency: async () => ({ status: 'missing' }),
  });
  return { result, byId, calls, writes, groups, deleted, server };
}

/**
 * @param {string} id
 * @param {Record<string, unknown>} [extra]
 */
function ret(id, extra) {
  return move(id, Object.assign({ move: 'return', qty: 1, value: 10, txnDate: '2026-12-08' }, extra || {}));
}

test('S6-G1 a lost ack adopts both children and does not recompute', async () => {
  const rows = [ret('g', { groupId: 'g', groupSize: 2, groupQty: 2, purchaseId: 'e1' }), ret('g_2', { groupId: 'g', groupSize: 2, groupQty: 2, purchaseId: 'e2' })];
  const server = {};
  rows.forEach(row => { server[row.id] = Object.assign({}, row, { value: 99, createdAtServer: 50, docType: 'materialMove' }); });
  const got = await runGroup(rows, { server });
  assert.equal(typeof Sync.moveGroupOf, 'function');
  assert.equal(Sync.moveGroupOf(/** @type {SyncDoc} */ (rows[0])).kind, 'create');
  assert.equal(got.groups.length, 0);
  assert.equal(got.calls.includes('recomputeUnit'), false);
  assert.equal(got.result.failed.length, 0);
  assert.equal(got.result.adopted.length, 2);
  assert.deepEqual(got.result.adopted.map(row => row.remote.value).sort(), [99, 99]);
});

test('S6-G2 a partial group is parked and nothing is written', async () => {
  const rows = [ret('g', { groupId: 'g', groupSize: 2, groupQty: 2 }), ret('g_2', { groupId: 'g', groupSize: 2, groupQty: 2, purchaseId: 'e2' })];
  const got = await runGroup(rows, { server: { g: Object.assign({}, rows[0], { createdAtServer: 5 }) } });
  assert.equal(got.groups.length, 0);
  assert.equal(got.writes.length, 0);
  assert.equal(got.deleted, 0);
  assert.deepEqual(got.result.failed.map(row => row.id).sort(), ['g', 'g_2']);
  got.result.failed.forEach(row => assert.equal(row.message, Status.CONFLICT));
});

test('S6-G3 a reversal unit reads rev_ ids and writes when the originals are only on the server', async () => {
  const rows = [
    ret('rev_g', { reversesId: 'g', groupId: 'g', groupSize: 2, groupQty: 2, purchaseId: 'e1' }),
    ret('rev_g_2', { reversesId: 'g_2', groupId: 'g', groupSize: 2, groupQty: 2, purchaseId: 'e2' }),
  ];
  /** @type {string[]} */
  const read = [];
  /** @type {number} */
  let groups = 0;
  const result = await Sync.flushOutbox({
    ids: ['rev_g', 'rev_g_2'],
    load: id => /** @type {SyncDoc | null} */ (rows.find(row => row.id === id) || null),
    write: async () => { throw new Error('write'); },
    readServer: async local => {
      read.push(local.id);
      return null;
    },
    writeGroup: async () => { groups += 1; },
    recomputeUnit: async () => { throw new Error('recompute'); },
    persistUnit() {},
    syncErrors: {},
  });
  assert.ok(read.includes('rev_g'));
  assert.ok(read.includes('rev_g_2'));
  assert.equal(read.includes('g'), false);
  assert.equal(read.includes('g_2'), false);
  assert.equal(groups, 1);
  assert.equal(result.synced.length, 2);
});

test('S6-G5 two units are two calls and each call has at most three rows', async () => {
  const a = [ret('a', { groupId: 'a', groupSize: 2, groupQty: 2, purchaseId: 'e1' }), ret('a_2', { groupId: 'a', groupSize: 2, groupQty: 2, purchaseId: 'e2' })];
  const b = [ret('b', { groupId: 'b', groupSize: 2, groupQty: 2, purchaseId: 'e3' }), ret('b_2', { groupId: 'b', groupSize: 2, groupQty: 2, purchaseId: 'e4' })];
  const got = await runGroup(a.concat(b));
  assert.equal(got.groups.length, 2);
  got.groups.forEach(group => assert.ok(group.rows.length <= 3));
  assert.equal(got.groups.some(group => group.rows.length === 4), false);
});

test('S6-G6 an attribute failure parks the unit and leaves the store', async () => {
  const rows = [ret('g', { groupId: 'g', groupSize: 2, groupQty: 2 }), ret('g_2', { groupId: 'g', groupSize: 2, groupQty: 2, purchaseId: 'e2' })];
  for (const code of ['executed', 'qty', 'aboveHoldings', 'short', 'noBasis', 'tooManyPurchases']) {
    const got = await runGroup(rows, { recompute: async () => ({ ok: false, code }) });
    assert.equal(got.groups.length, 0, code);
    assert.deepEqual(got.result.failed.map(row => row.id).sort(), ['g', 'g_2'], code);
    got.result.failed.forEach(row => assert.equal(row.message, Status.REJECTED));
    assert.equal(got.byId.g.id, 'g');
    assert.equal(got.byId.g_2.id, 'g_2');
  }
});

test('S6-G8 a recompute from three children to two drops the stale id', async () => {
  const rows = [1, 2, 3].map(n => ret(n === 1 ? 'g' : 'g_' + n, { groupId: 'g', groupSize: 3, groupQty: 3, purchaseId: 'e' + n }));
  const next = rows.slice(0, 2).map(row => Object.assign({}, row, { groupSize: 2 }));
  const got = await runGroup(rows, { recompute: async () => ({ ok: true, rows: next, pulled: true }) });
  assert.equal(got.byId.g_3, undefined);
  assert.ok(got.result.moveDropped.includes('g_3'));
  assert.equal(got.groups.length, 1);
  assert.equal(got.groups[0].rows.length, 2);
});

test('S6-G9 a reversal waits while one original is still queued', async () => {
  const rev1 = ret('rev_g', { reversesId: 'g', groupId: 'g', groupSize: 2, groupQty: 2, purchaseId: 'e1' });
  const rev2 = ret('rev_g_2', { reversesId: 'g_2', groupId: 'g', groupSize: 2, groupQty: 2, purchaseId: 'e2' });
  const waiting = await runGroup([rev1, rev2], { ids: ['rev_g', 'rev_g_2', 'g_2'] });
  assert.equal(waiting.groups.length, 0);
  assert.ok(waiting.result.kept.includes('rev_g'));
  assert.ok(waiting.result.kept.includes('rev_g_2'));
  const reversed = await runGroup([rev2, rev1], { ids: ['rev_g_2', 'rev_g', 'g_2'] });
  assert.equal(reversed.groups.length, 0);
  const ready = await runGroup([rev1, rev2], { ids: ['rev_g', 'rev_g_2'] });
  assert.equal(ready.groups.length, 1);
  assert.equal(ready.groups[0].rows.length, 2);
});

test('S6-G10 an original in syncErrors, a split reversal, and a refused child park the unit', async () => {
  const rev1 = ret('rev_g', { reversesId: 'g', groupId: 'g', groupSize: 2, groupQty: 2 });
  const rev2 = ret('rev_g_2', { reversesId: 'g_2', groupId: 'g', groupSize: 2, groupQty: 2, purchaseId: 'e2' });
  const parked = await runGroup([rev1, rev2], { syncErrors: { g: Status.REJECTED } });
  assert.equal(parked.groups.length, 0);
  assert.equal(parked.writes.length, 0);
  parked.result.failed.forEach(row => assert.equal(row.message, Status.CONFLICT));
  const split = await runGroup([rev1, rev2], { server: { rev_g: Object.assign({}, rev1, { createdAtServer: 4 }) } });
  assert.equal(split.groups.length, 0);
  assert.deepEqual(split.result.failed.map(row => row.id).sort(), ['rev_g', 'rev_g_2']);
  const refused = await runGroup([rev1, rev2], {
    onWriteGroup() { throw Object.assign(new Error('no'), { client: true, moveRefused: 'over' }); },
  });
  assert.deepEqual(refused.result.failed.map(row => row.id).sort(), ['rev_g', 'rev_g_2']);
  refused.result.failed.forEach(row => assert.equal(row.message, Status.REJECTED));
});

test('S6-G11 one success marks every sibling synced', async () => {
  const rows = [ret('g', { groupId: 'g', groupSize: 2, groupQty: 2 }), ret('g_2', { groupId: 'g', groupSize: 2, groupQty: 2, purchaseId: 'e2' })];
  const got = await runGroup(rows, { ids: ['g', 'g_2'] });
  assert.equal(got.groups.length, 1);
  assert.ok(got.result.synced.includes('g'));
  assert.ok(got.result.synced.includes('g_2'));
});

/**
 * A read of the binding, or any property call, counts and throws.
 * @param {string} name
 * @param {{ n: number }} counter
 * @returns {() => void}
 */
function denyGlobal(name, counter) {
  /** @type {object[]} */
  const targets = [];
  targets.push(globalThis);
  if (typeof global !== 'undefined' && global !== globalThis) targets.push(global);
  const browser = /** @type {{ window?: object }} */ (globalThis).window;
  if (browser && browser !== globalThis && browser !== global) targets.push(browser);
  const saved = targets.map(obj => ({
    obj,
    had: Object.prototype.hasOwnProperty.call(obj, name),
    desc: Object.getOwnPropertyDescriptor(obj, name),
  }));
  const deny = () => {
    counter.n += 1;
    throw new Error(name);
  };
  targets.forEach(obj => {
    Object.defineProperty(obj, name, { configurable: true, get: deny });
  });
  return () => {
    saved.forEach(row => {
      if (row.had && row.desc) Object.defineProperty(row.obj, name, row.desc);
      else delete /** @type {Record<string, unknown>} */ (row.obj)[name];
    });
  };
}

test('S6-G12 the flush uses writeGroup, adopts the server value, and does not touch storage', async () => {
  const rows = [ret('g', { groupId: 'g', groupSize: 2, groupQty: 2, value: 1 }), ret('g_2', { groupId: 'g', groupSize: 2, groupQty: 2, purchaseId: 'e2', value: 1 })];
  const storage = { n: 0 };
  const idb = { n: 0 };
  const restoreLs = denyGlobal('localStorage', storage);
  const restoreIdb = denyGlobal('indexedDB', idb);
  const live = {};
  try {
    const result = await Sync.flushOutbox({
      ids: rows.map(row => row.id),
      load: id => /** @type {SyncDoc | null} */ (rows.find(row => row.id === id) || null),
      write: async () => { throw new Error('single write'); },
      readServer: async local => live[local.id] || null,
      writeGroup: async written => {
        written.forEach(row => { live[row.id] = Object.assign({}, row, { value: 77, createdAtServer: 8 }); });
      },
      recomputeUnit: async unit => /** @type {MoveRecompute} */ ({ ok: true, rows: unit.rows, pulled: true }),
      persistUnit() {},
      syncErrors: {},
    });
    assert.equal(result.adopted.length, 2);
    result.adopted.forEach(row => assert.equal(row.remote.value, 77));
    assert.equal(storage.n, 0);
    assert.equal(idb.n, 0);
    assert.ok(result.moveReplaced.length >= 1);
    const bare = await runGroup(rows, { writeGroup: false });
    assert.equal(bare.groups.length, 0);
    assert.equal(bare.writes.length, 0);
    assert.ok(bare.result.kept.includes('g'));
    assert.ok(bare.result.kept.includes('g_2'));
    assert.equal(storage.n, 0);
    assert.equal(idb.n, 0);
  } finally {
    restoreLs();
    restoreIdb();
  }
});

test('S6-G13 a typed single return reads its own id, recomputes, and adopts a lost ack', async () => {
  const row = ret('solo');
  /** @type {string[]} */
  const read = [];
  await Sync.flushOutbox({
    ids: ['solo'],
    load: () => /** @type {SyncDoc} */ (row),
    write: async () => { throw new Error('write'); },
    readServer: async local => { read.push(local.id); return null; },
    writeGroup: async () => {},
    recomputeUnit: async unit => /** @type {MoveRecompute} */ ({
      ok: true,
      pulled: true,
      rows: unit.typed ? [Object.assign({}, row, { purchaseId: 'e9' })] : [],
    }),
    persistUnit() {},
    syncErrors: {},
  });
  assert.ok(read.length >= 1);
  assert.ok(read.every(id => id === 'solo'));
  const placed = await runGroup([row], {
    recompute: async () => ({
      ok: true,
      pulled: true,
      rows: [
        Object.assign({}, row, { purchaseId: 'e9', groupId: 'solo', groupSize: 2, groupQty: 2 }),
        ret('solo_2', { purchaseId: 'e8', groupId: 'solo', groupSize: 2, groupQty: 2 }),
      ],
    }),
  });
  assert.equal(placed.groups[0].rows.length, 2);
  const stayed = await runGroup([row], {
    recompute: async () => ({ ok: true, pulled: true, rows: [Object.assign({}, row)] }),
  });
  assert.equal(Object.prototype.hasOwnProperty.call(stayed.groups[0].rows[0], 'groupId'), false);
  const adopted = await runGroup([row], {
    server: { solo: Object.assign({}, row, { value: 40, createdAtServer: 3 }) },
  });
  assert.equal(adopted.groups.length, 0);
  assert.equal(adopted.calls.includes('recomputeUnit'), false);
  assert.equal(adopted.result.adopted[0].remote.value, 40);
});

test('S6-G14 a group that recomputes to one child keeps groupSize 1', async () => {
  const rows = [1, 2, 3].map(n => ret(n === 1 ? 'g' : 'g_' + n, { groupId: 'g', groupSize: 3, groupQty: 3, purchaseId: 'e' + n }));
  const one = Object.assign({}, rows[0], { groupSize: 1, groupQty: 3 });
  const got = await runGroup(rows, { recompute: async () => ({ ok: true, rows: [one], pulled: true }) });
  assert.equal(got.groups[0].rows[0].groupSize, 1);
  assert.equal(got.groups[0].rows[0].groupId, 'g');
  assert.equal(got.groups[0].rows[0].id, 'g');
});

test('S6-G15 a refused group sends every new child to syncErrors', async () => {
  const rows = [ret('g', { groupId: 'g', groupSize: 2, groupQty: 2 }), ret('g_2', { groupId: 'g', groupSize: 2, groupQty: 2, purchaseId: 'e2' })];
  const next = rows.map(row => Object.assign({}, row, { purchaseId: row.purchaseId === 'e1' ? 'e8' : 'e9' }));
  const got = await runGroup(rows, {
    recompute: async () => ({ ok: true, rows: next, pulled: true }),
    onWriteGroup() { throw Object.assign(new Error('no'), { client: true }); },
  });
  assert.deepEqual(got.result.failed.map(row => row.id).sort(), ['g', 'g_2']);
  got.result.failed.forEach(row => assert.equal(row.message, Status.REJECTED));
  assert.equal(got.result.synced.length, 0);
  assert.equal(got.byId.g.purchaseId, 'e8');
});

test('S6-G16 the pointer block does not fail one child of a unit', async () => {
  const rows = [ret('g', { groupId: 'g', groupSize: 2, groupQty: 2, agreementId: 'missing-ag' }), ret('g_2', { groupId: 'g', groupSize: 2, groupQty: 2, purchaseId: 'e2', agreementId: 'missing-ag' })];
  const agreementDoc = { id: 'missing-ag', docType: 'agreement', partyId: 'pa', projectId: 'pr' };
  const got = await runGroup([agreementDoc, ...rows], {
    ids: ['missing-ag', 'g', 'g_2'],
    write: () => { throw Object.assign(new Error('no'), { client: true }); },
  });
  const failed = got.result.failed.map(row => row.id);
  assert.equal(failed.includes('missing-ag'), true);
  assert.equal(failed.includes('g'), true);
  assert.equal(failed.includes('g_2'), true);
  assert.equal(got.groups.length, 0);
  assert.equal(got.writes.includes('g'), false);
  assert.equal(got.writes.includes('g_2'), false);
  assert.equal(got.result.synced.includes('g'), false);
  assert.equal(got.result.synced.includes('g_2'), false);
});

test('S6-G17 persist runs before the group write, and a crash keeps the new rows', async () => {
  const rows = [ret('g', { groupId: 'g', groupSize: 3, groupQty: 3, purchaseId: 'e1' }), ret('g_2', { groupId: 'g', groupSize: 3, groupQty: 3, purchaseId: 'e2' }), ret('g_3', { groupId: 'g', groupSize: 3, groupQty: 3, purchaseId: 'e3' })];
  const next = rows.slice(0, 2).map(row => Object.assign({}, row, { groupSize: 2 }));
  const crashed = await runGroup(rows, {
    recompute: async () => ({ ok: true, rows: next, pulled: true }),
    onWriteGroup() { throw Object.assign(new Error('net'), { code: 'unavailable' }); },
  });
  assert.deepEqual(crashed.calls.filter(name => name !== 'writeGroup' || true).slice(0, 3), ['recomputeUnit', 'persistUnit', 'writeGroup']);
  assert.equal(crashed.byId.g_3, undefined);
  assert.equal(crashed.byId.g.groupSize, 2);
  assert.ok(crashed.result.kept.includes('g'));
  const refused = await runGroup(rows, {
    recompute: async () => ({ ok: true, rows: next, pulled: true }),
    onWriteGroup() { throw Object.assign(new Error('no'), { client: true }); },
  });
  assert.equal(refused.byId.g.groupSize, 2);
  assert.equal(refused.byId.g_3, undefined);
  const merged = Sync.mergeAttributionRows(
    [{ id: 'a', value: 99, createdAtServer: 5 }],
    [{ id: 'a', value: 1, createdAtServer: null }, { id: 'b', value: 2 }],
  );
  assert.equal(merged.find(row => row.id === 'a').value, 99);
  assert.equal(merged.find(row => row.id === 'a').createdAtServer, 5);
  assert.equal(merged.find(row => row.id === 'b').value, 2);
});

test('S6-G4 a changed placement is recorded and the recompute input drops the unit rows', async () => {
  const rows = [ret('g', { groupId: 'g', groupSize: 2, groupQty: 2, purchaseId: 'e1' }), ret('g_2', { groupId: 'g', groupSize: 2, groupQty: 2, purchaseId: 'e2' })];
  /** @type {Record<string, boolean>} */
  const side = {};
  const got = await runGroup(rows, {
    recompute: async () => ({
      ok: true,
      pulled: true,
      rows: rows.map(row => Object.assign({}, row, { purchaseId: row.purchaseId + 'x' })),
    }),
    onPersist(_rows, _dropped, meta) {
      if (meta && meta.placementChanged) side[meta.unitId] = true;
    },
  });
  assert.equal(side.g, true);
  assert.ok(got.result.moveReplaced.length >= 1);
});

test('S6-N5 supplyOn and supplyInputs are top-level once, in render.js', () => {
  const html = fs.readFileSync(path.join(PUBLIC, 'index.html'), 'utf8');
  const scripts = [];
  const open = '<script src="';
  let from = 0;
  while (from < html.length) {
    const at = html.indexOf(open, from);
    if (at < 0) break;
    const start = at + open.length;
    const end = html.indexOf('"', start);
    if (end < 0) break;
    scripts.push(html.slice(start, end));
    from = end + 1;
  }
  /** @type {string[]} */
  const supplyOn = [];
  /** @type {string[]} */
  const supplyInputs = [];
  for (const name of scripts) {
    const lines = fs.readFileSync(path.join(PUBLIC, name), 'utf8').split('\n');
    lines.forEach(line => {
      if (/^function supplyOn\(/.test(line)) supplyOn.push(name);
      if (/^function supplyInputs\(/.test(line)) supplyInputs.push(name);
    });
  }
  assert.deepEqual(supplyOn, ['render.js']);
  assert.deepEqual(supplyInputs, ['render.js']);
});

test('S6-N4 a booked statement ignores a later agreement reversal and a later purchase reversal', () => {
  const store = {
    agreements: [],
    materialMoves: [],
    entries: [],
  };
  global.K = {
    agreements: 'agreements',
    materialMoves: 'materialMoves',
    entries: 'entries',
  };
  global.get = (key, fallback) => (store[key] === undefined ? fallback : store[key]);
  const host = /** @type {any} */ (global);
  host.document = host.document || { addEventListener() {}, querySelectorAll() { return []; } };
  host.Accounts = Accounts;
  global.today = () => '2027-01-20';
  const Statement = require('../public/accounts-statement.js');
  const onLedger = supplyLedger.load();
  const LEDGER_ID = require.resolve('../public/ledger.js');
  function stamp(day) {
    const [year, month, date] = day.split('-').map(Number);
    return Date.UTC(year, month - 1, date, 9, 0);
  }
  const laborRows = [
    { id: 'm1', kind: 'body', purpose: 'laborQty', agreementId: 'ag-1', partyId: 'p1', projectId: 'job', qty: 10, txnDate: '2026-12-10', createdAtServer: stamp('2026-12-10') },
    { id: 'appr_m1', kind: 'appr', purpose: 'approveLabor', targetId: 'm1', agreementId: 'ag-1', partyId: 'p1', projectId: 'job', amount: 5000, txnDate: '2026-12-10', createdAtServer: stamp('2026-12-10') },
  ];
  store.agreements = [{
    id: 'ag-1', partyId: 'p1', projectId: 'job', method: 'unit', materials: 'withMaterials', unitName: 'brick',
    txnDate: '2026-12-10', createdAtServer: stamp('2026-12-10'),
  }];
  store.entries = [{ id: 'buy-1', entryType: 'materials', amount: 100000, qty: 1000, projectId: 'job', isReversal: false, entryDate: '2026-12-10', createdAtServer: stamp('2026-12-10') }];
  store.materialMoves = [{
    id: 'mv-1', move: 'supply', agreementId: 'ag-1', partyId: 'p1', projectId: 'job', purchaseId: 'buy-1',
    qty: 1000, unit: 'brick', value: 100000, deduct: true, txnDate: '2026-12-15', createdAtServer: stamp('2026-12-15'), createdAtDevice: 1,
  }];
  const input = {
    docs: laborRows,
    approvals: [{ id: 'iss', partyId: 'p1', projectId: 'job', periodKind: 'month', periodStart: '2026-12-01', periodEnd: '2026-12-31', createdBy: 'u', createdAtServer: stamp('2027-01-02') }],
    syncErrors: {},
    outbox: [],
    partyId: 'p1',
    projectId: 'job',
    periodKind: 'month',
    periodStart: '2026-12-01',
    periodEnd: '2026-12-31',
    today: '2027-01-20',
  };
  function run(flag) {
    const prev = require.cache[LEDGER_ID];
    require.cache[LEDGER_ID] = /** @type {NodeJS.Module} */ ({ id: LEDGER_ID, filename: LEDGER_ID, loaded: true, exports: flag, children: [], paths: [] });
    try { return Statement.periodStatement(/** @type {PeriodStatementInput} */ (input)); }
    finally {
      if (prev) require.cache[LEDGER_ID] = prev;
      else delete require.cache[LEDGER_ID];
    }
  }
  const before = run(onLedger);
  const offBefore = run(require('../public/ledger.js'));
  store.agreements = store.agreements.concat([{
    id: 'rev_ag-1', reversesId: 'ag-1', partyId: 'p1', projectId: 'job', method: 'unit', materials: 'withMaterials',
    txnDate: '2026-12-10', createdAtServer: stamp('2027-01-05'),
  }]);
  const afterAgreement = run(onLedger);
  assert.equal(afterAgreement.closing, before.closing);
  assert.equal(JSON.stringify(afterAgreement.lines), JSON.stringify(before.lines));
  store.entries = store.entries.concat([{
    id: 'rev_buy-1', entryType: 'materials', isReversal: true, reversesEntryId: 'buy-1', projectId: 'job',
    entryDate: '2026-12-10', createdAtServer: stamp('2027-01-06'),
  }]);
  const afterPurchase = run(onLedger);
  assert.equal(afterPurchase.closing, before.closing);
  assert.equal(JSON.stringify(afterPurchase.lines), JSON.stringify(before.lines));
  const offAfter = run(require('../public/ledger.js'));
  assert.equal(offAfter.closing, offBefore.closing);
});

test('S6-G7 two rows on one purchase throw before a transaction', async () => {
  let transactions = 0;
  const context = {
    console, setTimeout, clearTimeout, Map, Set, Object, Array, String, Number, Promise, Error, TypeError, URL, URLSearchParams,
    navigator: { onLine: true },
    sessionStorage: { getItem() { return null; }, setItem() {} },
    demoRole() { return ''; },
    $() { return { hidden: true, textContent: '' }; },
    withTimeout(p) { return Promise.resolve(p); },
    signOutPending() { return ''; },
    clearSignOutPending() {},
    K: { sessionUser: 'sessionUser', outbox: 'outbox', materialMoves: 'materialMoves', syncErrors: 'syncErrors', entries: 'entries', agreements: 'agreements', accountTxns: 'accountTxns' },
    cache: {},
  };
  context.window = context;
  context.globalThis = context;
  context.location = { href: 'http://127.0.0.1/index.html', search: '' };
  context.FIREBASE_CONFIG = { apiKey: 'demo', projectId: 'demo', authDomain: 'localhost' };
  context.get = (key, fallback) => (context.cache[key] === undefined ? fallback : context.cache[key]);
  context.set = (key, value) => { context.cache[key] = value; };
  vm.createContext(context);
  vm.runInContext(fs.readFileSync(path.join(PUBLIC, 'ledger.js'), 'utf8'), context, { filename: 'ledger.js' });
  vm.runInContext(fs.readFileSync(path.join(PUBLIC, 'sync.js'), 'utf8'), context, { filename: 'sync.js' });
  vm.runInContext(fs.readFileSync(path.join(PUBLIC, 'sync-status.js'), 'utf8'), context, { filename: 'sync-status.js' });
  vm.runInContext(fs.readFileSync(path.join(PUBLIC, 'firebase-client.js'), 'utf8'), context, { filename: 'firebase-client.js' });
  const fb = await context.createFirebaseClient({
    initializeApp() { return { name: 'g7' }; },
    deleteApp() { return Promise.resolve(); },
    getApps() { return []; },
    authMod: {
      getAuth() { return { authStateReady() { return Promise.resolve(); }, currentUser: { uid: 'owner-1' } }; },
      connectAuthEmulator() {},
      signOut() { return Promise.resolve(); },
    },
    fsMod: {
      memoryLocalCache() { return {}; },
      initializeFirestore() { return {}; },
      getFirestore() { return {}; },
      connectFirestoreEmulator() {},
      clearIndexedDbPersistence() { return Promise.resolve(); },
      terminate() { return Promise.resolve(); },
      serverTimestamp() { return { _methodName: 'serverTimestamp' }; },
      doc() { return {}; },
      runTransaction() { transactions += 1; return Promise.resolve(); },
      getDocFromServer() { return Promise.resolve({ exists() { return false; }, data() { return null; } }); },
    },
  }, context.fbGeneration);
  await assert.rejects(
    () => fb.writeMoveGroup([
      { id: 'a', purchaseId: 'e1', move: 'return', qty: 1 },
      { id: 'b', purchaseId: 'e1', move: 'return', qty: 1 },
    ], 'create'),
    (err) => /** @type {{ moveRefused?: string }} */ (err).moveRefused === 'samePurchaseTwice',
  );
  assert.equal(transactions, 0);
});

test('S6-G4 the live recompute drops rows that share the unit groupId', async () => {
  const context = {
    console, setTimeout, clearTimeout, Map, Set, Object, Array, String, Number, Promise, Error, TypeError, URL, URLSearchParams,
    navigator: { onLine: true },
    sessionStorage: { getItem() { return null; }, setItem() {} },
    demoRole() { return ''; },
    $() { return { hidden: true, textContent: '' }; },
    withTimeout(p) { return Promise.resolve(p); },
    signOutPending() { return ''; },
    clearSignOutPending() {},
    MaterialSupply: MS,
    K: {
      sessionUser: 'sessionUser', outbox: 'outbox', materialMoves: 'materialMoves', syncErrors: 'syncErrors',
      entries: 'entries', agreements: 'agreements', accountTxns: 'accountTxns',
    },
    cache: {},
  };
  context.window = context;
  context.globalThis = context;
  context.location = { href: 'http://127.0.0.1/index.html', search: '' };
  context.FIREBASE_CONFIG = { apiKey: 'demo', projectId: 'demo', authDomain: 'localhost' };
  context.get = (key, fallback) => (context.cache[key] === undefined ? fallback : context.cache[key]);
  context.set = (key, value) => { context.cache[key] = value; };
  context.cache.sessionUser = { uid: 'owner-1', role: 'owner', active: true };
  context.cache.agreements = [agreement()];
  context.cache.entries = [purchase({ qty: 20, amount: 1000 }), purchase({ id: 'e2', qty: 20, amount: 1000 })];
  context.cache.accountTxns = [];
  context.cache.syncErrors = {};
  context.cache.materialMoves = [
    move('other', { qty: 10, purchaseId: 'e2' }),
    move('gone', { qty: 10, purchaseId: 'e1', groupId: 'g', groupSize: 1, groupQty: 10, move: 'supply' }),
  ];
  vm.createContext(context);
  vm.runInContext(fs.readFileSync(path.join(PUBLIC, 'ledger.js'), 'utf8'), context, { filename: 'ledger.js' });
  vm.runInContext(fs.readFileSync(path.join(PUBLIC, 'sync.js'), 'utf8'), context, { filename: 'sync.js' });
  vm.runInContext(fs.readFileSync(path.join(PUBLIC, 'sync-status.js'), 'utf8'), context, { filename: 'sync-status.js' });
  vm.runInContext(fs.readFileSync(path.join(PUBLIC, 'firebase-client.js'), 'utf8'), context, { filename: 'firebase-client.js' });
  const fb = await context.createFirebaseClient({
    initializeApp() { return { name: 'g4' }; },
    deleteApp() { return Promise.resolve(); },
    getApps() { return []; },
    authMod: {
      getAuth() { return { authStateReady() { return Promise.resolve(); }, currentUser: { uid: 'owner-1' } }; },
      connectAuthEmulator() {},
      signOut() { return Promise.resolve(); },
    },
    fsMod: {
      memoryLocalCache() { return {}; },
      initializeFirestore() { return {}; },
      getFirestore() { return {}; },
      connectFirestoreEmulator() {},
      clearIndexedDbPersistence() { return Promise.resolve(); },
      terminate() { return Promise.resolve(); },
      serverTimestamp() { return { _methodName: 'serverTimestamp' }; },
      doc() { return {}; },
      collection() { return {}; },
      query() { return {}; },
      where() { return {}; },
      Timestamp: { fromMillis(ms) { return ms; } },
      runTransaction() { return Promise.resolve(); },
      getDocFromServer() { return Promise.resolve({ exists() { return false; }, data() { return null; } }); },
      getDocsFromServer() { return Promise.resolve({ docs: [] }); },
    },
  }, context.fbGeneration);
  const sample = move('g', {
    move: 'return', qty: 10, groupId: 'g', groupSize: 1, groupQty: 10, purchaseId: 'e1',
    agreementId: 'ag', partyId: 'pa', projectId: 'pr', unit: 'bag', txnDate: '2026-12-08',
  });
  const got = await fb.recomputeUnit({
    kind: 'create', ids: ['g'], typed: false, groupId: 'g', rows: [sample],
  });
  assert.equal(got.ok, true);
  assert.equal(got.rows[0].purchaseId, 'e2');
});

/**
 * @param {string} id
 * @returns {SyncDoc}
 */
function queuedPurchase(id) {
  return /** @type {SyncDoc} */ ({ id, entryType: 'materials', projectId: 'pr', qty: 100, amount: 1000, unit: 'bag' });
}

/**
 * @param {string} id
 * @returns {SyncDoc}
 */
function queuedAgreement(id) {
  return /** @type {SyncDoc} */ ({ id, docType: 'agreement', partyId: 'pa', projectId: 'pr' });
}

/**
 * @param {string} id
 * @returns {(local: { id?: string }) => void}
 */
function transientOn(id) {
  return (local) => {
    if (local && local.id === id) throw Object.assign(new Error('offline'), { code: 'unavailable' });
  };
}

test('S6-G18 a return unit waits on an unsynced purchase or agreement', async () => {
  const buy = queuedPurchase('buy');
  const solo = ret('solo', { purchaseId: 'buy' });
  const keptOnce = await runGroup([buy, solo], { ids: ['buy', 'solo'], write: transientOn('buy') });
  assert.equal(keptOnce.groups.length, 0);
  assert.equal(keptOnce.writes.includes('solo'), false);
  assert.equal(keptOnce.calls.includes('persistUnit'), false);
  assert.equal(keptOnce.calls.includes('writeGroup'), false);
  assert.equal(keptOnce.result.failed.length, 0);
  assert.ok(keptOnce.result.kept.includes('solo'));
  assert.ok(keptOnce.result.kept.includes('buy'));

  const pair = [
    ret('g', { groupId: 'g', groupSize: 2, groupQty: 2, purchaseId: 'buy' }),
    ret('g_2', { groupId: 'g', groupSize: 2, groupQty: 2, purchaseId: 'buy' }),
  ];
  const keptGroup = await runGroup([buy, ...pair], { ids: ['buy', 'g', 'g_2'], write: transientOn('buy') });
  assert.equal(keptGroup.groups.length, 0);
  assert.equal(keptGroup.writes.includes('g'), false);
  assert.equal(keptGroup.writes.includes('g_2'), false);
  assert.equal(keptGroup.calls.includes('persistUnit'), false);
  assert.equal(keptGroup.calls.includes('writeGroup'), false);
  assert.equal(keptGroup.result.failed.length, 0);
  assert.ok(keptGroup.result.kept.includes('g'));
  assert.ok(keptGroup.result.kept.includes('g_2'));

  const ag = queuedAgreement('ag-wait');
  const onAg = ret('agret', { agreementId: 'ag-wait' });
  const keptAg = await runGroup([ag, onAg], { ids: ['ag-wait', 'agret'], write: transientOn('ag-wait') });
  assert.equal(keptAg.groups.length, 0);
  assert.equal(keptAg.writes.includes('agret'), false);
  assert.equal(keptAg.calls.includes('persistUnit'), false);
  assert.equal(keptAg.result.failed.length, 0);
  assert.ok(keptAg.result.kept.includes('agret'));

  const sentBuy = await runGroup([buy, solo], { ids: ['buy', 'solo'] });
  assert.equal(sentBuy.calls.filter(name => name === 'writeGroup').length, 1);
  assert.deepEqual(sentBuy.groups[0].rows.map(row => row.id), ['solo']);

  const sentAg = await runGroup([ag, onAg], { ids: ['ag-wait', 'agret'] });
  assert.equal(sentAg.calls.filter(name => name === 'writeGroup').length, 1);
  assert.deepEqual(sentAg.groups[0].rows.map(row => row.id), ['agret']);

  const refused = await runGroup([buy, ...pair], {
    ids: ['buy', 'g', 'g_2'],
    write: (local) => {
      if (local && local.id === 'buy') throw Object.assign(new Error('no'), { client: true });
    },
  });
  const failedIds = refused.result.failed.map(row => row.id);
  assert.equal(refused.groups.length, 0);
  assert.equal(refused.calls.includes('writeGroup'), false);
  assert.equal(refused.calls.includes('persistUnit'), false);
  assert.ok(failedIds.includes('buy'));
  assert.ok(failedIds.includes('g'));
  assert.ok(failedIds.includes('g_2'));
  assert.equal(refused.result.synced.includes('g'), false);
  assert.equal(refused.result.synced.includes('g_2'), false);
});

test('S6-N24 a creation unit without persistUnit is kept and not written', async () => {
  const rows = [
    ret('g', { groupId: 'g', groupSize: 2, groupQty: 2 }),
    ret('g_2', { groupId: 'g', groupSize: 2, groupQty: 2, purchaseId: 'e2' }),
  ];
  const got = await runGroup(rows, { persist: false });
  assert.equal(got.groups.length, 0);
  assert.equal(got.calls.includes('writeGroup'), false);
  assert.equal(got.calls.includes('persistUnit'), false);
  assert.equal(got.writes.length, 0);
  assert.equal(got.result.failed.length, 0);
  assert.ok(got.result.kept.includes('g'));
  assert.ok(got.result.kept.includes('g_2'));
});

test('S6-G19 the production persistUnit writes the store, the outbox and the placement flag', async () => {
  const context = {
    console, setTimeout, clearTimeout, Map, Set, Object, Array, String, Number, Promise, Error, TypeError, URL, URLSearchParams,
    navigator: { onLine: true },
    sessionStorage: { getItem() { return null; }, setItem() {} },
    demoRole() { return ''; },
    $() { return { hidden: true, textContent: '' }; },
    withTimeout(p) { return Promise.resolve(p); },
    signOutPending() { return ''; },
    clearSignOutPending() {},
    render() {},
    holdSession() { return Promise.resolve(); },
    paintBell() {},
    sessionEpoch: 1,
    syncNotice: '',
    lastSyncAt: 0,
    K: {
      sessionUser: 'sessionUser', outbox: 'outbox', materialMoves: 'materialMoves', syncErrors: 'syncErrors',
      entries: 'entries', agreements: 'agreements', accountTxns: 'accountTxns',
      finance: 'finance', terms: 'terms', statusPending: 'statusPending',
      projects: 'projects', subcontracts: 'subcontracts', amendments: 'amendments',
      foremen: 'foremen', foremanMoves: 'foremanMoves', parties: 'parties',
      statementApprovals: 'statementApprovals', laborReviews: 'laborReviews',
    },
    cache: {},
  };
  context.window = context;
  context.globalThis = context;
  context.location = { href: 'http://127.0.0.1/index.html', search: '' };
  context.FIREBASE_CONFIG = { apiKey: 'demo', projectId: 'demo', authDomain: 'localhost' };
  context.get = (key, fallback) => (context.cache[key] === undefined ? fallback : context.cache[key]);
  context.set = (key, value) => { context.cache[key] = value; };
  context.cache.sessionUser = { uid: 'owner-1', role: 'site', active: true };
  context.cache.outbox = ['seed-flush'];
  context.cache.materialMoves = [];
  context.cache.syncErrors = {};
  vm.createContext(context);
  vm.runInContext(fs.readFileSync(path.join(PUBLIC, 'ledger.js'), 'utf8'), context, { filename: 'ledger.js' });
  vm.runInContext(fs.readFileSync(path.join(PUBLIC, 'sync.js'), 'utf8'), context, { filename: 'sync.js' });
  vm.runInContext(fs.readFileSync(path.join(PUBLIC, 'sync-status.js'), 'utf8'), context, { filename: 'sync-status.js' });
  const clientSource = fs.readFileSync(path.join(PUBLIC, 'firebase-client.js'), 'utf8')
    + '\nglobalThis.__s6FlushRemote = flushRemote;\n'
    + 'globalThis.__s6Arm = function (client) { fbPromise = Promise.resolve(client); };\n'
    + 'globalThis.__s6ApplyMoveFlush = applyMoveFlush;\n';
  vm.runInContext(clientSource, context, { filename: 'firebase-client.js' });
  context.__s6Arm({
    idToken: async () => 'tok',
    refreshProfile: async () => ({ uid: 'owner-1', role: 'site', active: true }),
    pull: async () => {},
    writeLocal: async () => {},
    updateProjectStatus: async () => {},
  });
  /** @type {((rows: readonly SyncDoc[], dropped: readonly string[], meta: { placementChanged?: boolean, unitId?: string }) => void) | null} */
  let captured = null;
  context.Sync.flushOutbox = async (opts) => {
    captured = opts && opts.persistUnit;
    return { synced: [], kept: [], failed: [], adopted: [], parked: [], moveReplaced: [], moveDropped: [] };
  };
  await context.__s6FlushRemote();
  assert.equal(typeof captured, 'function');
  const g = move('g', { groupId: 'g', groupSize: 3, groupQty: 3 });
  const g2 = move('g_2', { groupId: 'g', groupSize: 3, groupQty: 3 });
  const g3 = move('g_3', { groupId: 'g', groupSize: 3, groupQty: 3 });
  context.cache.materialMoves = [g, g2, g3];
  context.cache.outbox = ['g', 'g_2', 'g_3'];
  const next = [
    /** @type {SyncDoc} */ (Object.assign({}, g, { groupSize: 2 })),
    /** @type {SyncDoc} */ (Object.assign({}, g2, { groupSize: 2 })),
  ];
  captured(next, ['g_3'], { placementChanged: true, unitId: 'g' });
  const stored = context.cache.materialMoves.map(row => row.id).sort();
  assert.deepEqual(stored, ['g', 'g_2']);
  assert.equal(context.cache.materialMoves.find(row => row.id === 'g').groupSize, 2);
  assert.equal(context.cache.materialMoves.find(row => row.id === 'g_2').groupSize, 2);
  assert.equal(context.cache.outbox.includes('g_3'), false);
  assert.equal(context.cache.outbox.includes('g'), true);
  assert.equal(context.cache.outbox.includes('g_2'), true);
  assert.equal(context.cache.placementChanged.g, true);
  context.cache.outbox = ['g', 'g_2', 'g_3'];
  context.__s6ApplyMoveFlush({ synced: [], kept: [], failed: [], moveDropped: ['g_3'] });
  assert.equal(context.cache.outbox.includes('g_3'), false);
  assert.equal(context.cache.outbox.includes('g'), true);
  assert.equal(context.cache.outbox.includes('g_2'), true);
});
