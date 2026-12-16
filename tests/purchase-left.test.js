// purchaseLeft is the one formula supplyRefusalCodes uses. N31 splits empty
// rows and a missing reason off laterMoves. No screen reads these yet.
const test = require('node:test');
const assert = require('node:assert/strict');

const MS = require('../public/material-supply.js');

/**
 * @param {Record<string, unknown>} [extra]
 */
function purchase(extra) {
  return Object.assign({
    id: 'p',
    entryType: 'materials',
    qty: 100,
    unit: 'قطعة',
    amount: 1000,
    currency: 'IQD',
  }, extra || {});
}

/**
 * @param {string} id
 * @param {Record<string, unknown>} [extra]
 */
function move(id, extra) {
  return /** @type {MaterialMove} */ (Object.assign({
    id,
    docType: 'materialMove',
    move: 'supply',
    agreementId: 'ag',
    purchaseId: 'p',
    qty: 1,
    unit: 'قطعة',
    value: 0,
    txnDate: '2026-12-01',
    createdAtServer: 1,
  }, extra || {}));
}

/**
 * @param {string} id
 * @param {Record<string, unknown>} [extra]
 */
function vendorReturn(id, extra) {
  return Object.assign({
    id,
    entryType: 'materialReturn',
    returnsEntryId: 'p',
    amount: 0,
    returnQty: 0,
    isReversal: false,
    createdAtServer: 1,
  }, extra || {});
}

/**
 * @param {Record<string, unknown>} spec
 */
function ask(spec) {
  assert.equal(typeof MS.purchaseLeft, 'function');
  const row = spec.purchase;
  return MS.purchaseLeft({
    purchase: /** @type {object | null} */ (row || null),
    purchases: /** @type {readonly object[]} */ (spec.purchases || (row ? [row] : [])),
    moves: /** @type {readonly MaterialMove[]} */ (spec.moves || []),
    syncErrors: /** @type {Readonly<Record<string, unknown>>} */ (spec.syncErrors || {}),
  });
}

/**
 * @param {object} row
 * @param {readonly object[]} moves
 * @param {number} qty
 * @param {readonly object[]} [purchases]
 */
function supply(row, moves, qty, purchases) {
  return MS.buildSupply({
    agreement: {
      id: 'ag',
      method: 'unit',
      materials: 'withMaterials',
      unitName: /** @type {{ unit?: string }} */ (row).unit,
      partyId: 'pa',
      projectId: 'pr',
    },
    purchase: row,
    purchases: purchases || [row],
    moves: /** @type {readonly MaterialMove[]} */ (moves),
    syncErrors: {},
    qty,
    txnDate: '2026-12-08',
    id: 'm-new',
    createdAtDevice: 1,
    createdBy: 'owner',
    createdByName: 'Owner',
    deviceId: 'phone',
  });
}

/**
 * @param {string} label
 * @param {object} row
 * @param {readonly object[]} moves
 * @param {number} expectedLeft
 * @param {readonly object[]} [purchases]
 */
function acceptsLeft(label, row, moves, expectedLeft, purchases) {
  const got = ask({ purchase: row, moves, purchases });
  assert.ok(got, label);
  if (!got) return;
  assert.equal(got.left, expectedLeft, label);
  assert.equal(got.left, got.N0 - got.vendor - got.supplied + got.returned, label);
  const ok = supply(row, moves, expectedLeft, purchases);
  assert.equal(ok.ok, true, label + ' left');
  const over = supply(row, moves, expectedLeft + 1, purchases);
  assert.equal(over.ok, false, label + ' over');
  if (!over.ok) assert.deepEqual(over.codes, ['overPurchase']);
}

test('P1 left is what buildSupply accepts, across five datasets', () => {
  const fresh = purchase();
  acceptsLeft('fresh', fresh, [], 100);

  const partial = purchase();
  acceptsLeft('supplied 40', partial, [move('s', { qty: 40, value: 400 })], 60);

  const returned = purchase();
  const back = move('back', { move: 'return', qty: 30, value: 300 });
  acceptsLeft('supply 100 return 30', returned, [move('s', { qty: 100, value: 1000 }), back], 30);

  const bought = purchase();
  const backToVendor = vendorReturn('vr', { returnQty: 25, amount: 250 });
  acceptsLeft('vendor 25', bought, [], 75, [bought, backToVendor]);

  const gone = purchase();
  const emptied = [move('s', { qty: 100, value: 1000 })];
  const none = ask({ purchase: gone, moves: emptied });
  assert.ok(none);
  if (!none) return;
  assert.equal(none.left, 0);
  const refused = supply(gone, emptied, 1);
  assert.equal(refused.ok, false);
  if (!refused.ok) assert.deepEqual(refused.codes, ['nothingLeft']);
});

test('P1 a valid quantity with an unusable amount still means nothingLeft', () => {
  const row = purchase({ amount: -1 });
  const got = ask({ purchase: row });
  assert.ok(got);
  if (!got) return;
  assert.equal(got.N0, 0);
  assert.equal(got.left, 0);
  assert.equal(got.unitPrice, null);
  assert.equal(got.moneyLeft, 0);
  assert.equal(got.moneyNegative, false);
  const refused = supply(row, [], 1);
  assert.equal(refused.ok, false);
  if (!refused.ok) assert.deepEqual(refused.codes, ['nothingLeft']);
});

test('P2 the M10 example leaves 0 quantity, 100000 money and a hint of 150', () => {
  const row = purchase({ qty: 16000, amount: 2400000, unit: 'طابوقة' });
  const supplied = move('s', { qty: 12000, value: 1800000, createdAtServer: 5 });
  const back = vendorReturn('vr', { returnQty: 4000, amount: 500000, createdAtServer: 6 });
  const got = ask({ purchase: row, purchases: [row, back], moves: [supplied] });
  assert.ok(got);
  if (!got) return;
  assert.equal(got.left, 0);
  assert.equal(got.moneyLeft, 100000);
  assert.equal(got.unitPrice, 150);
  assert.equal(got.moneyNegative, false);
  assert.equal(got.pending, false);
  assert.equal(got.N0, 16000);
  assert.equal(got.vendor, 4000);
  assert.equal(got.supplied, 12000);
  assert.equal(got.returned, 0);
});

test('P3 a reversed purchase, a purchase with no quantity, or no purchase is null', () => {
  assert.equal(ask({ purchase: null }), null);
  assert.equal(ask({ purchase: purchase({ qty: 0 }) }), null);
  assert.equal(ask({ purchase: purchase({ unit: '' }) }), null);
  assert.equal(ask({ purchase: purchase({ entryType: 'labour' }) }), null);
  assert.equal(ask({ purchase: purchase({ isReversal: true }) }), null);
  const row = purchase();
  const rev = { id: 'rev_p', isReversal: true, reversesEntryId: 'p', entryType: 'materials' };
  assert.equal(ask({ purchase: row, purchases: [row, rev] }), null);
});

test('P4 reversed and refused rows are out of every sum', () => {
  const row = purchase({ qty: 100, amount: 1000 });
  const live = move('live', { qty: 7, value: 70, createdAtServer: 2 });
  const reversed = move('old', { qty: 10, value: 100, createdAtServer: null });
  const revRow = move('rev_old', {
    move: 'return',
    qty: 10,
    value: 100,
    reversesId: 'old',
    isReversal: true,
    createdAtServer: null,
  });
  const refused = move('bad', { qty: 5, value: 50, createdAtServer: null });
  const vendorLive = vendorReturn('vr', { returnQty: 1, amount: 100, createdAtServer: 3 });
  const vendorReversed = vendorReturn('vr-old', { returnQty: 9, amount: 999, createdAtServer: null });
  const vendorRev = {
    id: 'rev_vr-old',
    entryType: 'materialReturn',
    isReversal: true,
    reversesEntryId: 'vr-old',
    returnsEntryId: 'p',
    amount: 999,
    returnQty: 9,
    createdAtServer: null,
  };
  const vendorRefused = vendorReturn('vr-bad', { returnQty: 4, amount: 888, createdAtServer: null });
  const got = ask({
    purchase: row,
    purchases: [row, vendorLive, vendorReversed, vendorRev, vendorRefused],
    moves: [live, reversed, revRow, refused],
    syncErrors: { bad: 'refused', 'vr-bad': 'refused' },
  });
  assert.ok(got);
  if (!got) return;
  assert.equal(got.supplied, 7);
  assert.equal(got.returned, 0);
  assert.equal(got.vendor, 1);
  assert.equal(got.left, 92);
  assert.equal(got.moneyLeft, 830);
  assert.equal(got.pending, false);
  assert.equal(got.moneyNegative, false);
});

test('P5 the unit-price hint rounds half up', () => {
  const row = purchase({ qty: 16000, amount: 2500000 });
  const got = ask({ purchase: row });
  assert.ok(got);
  if (!got) return;
  assert.equal(got.unitPrice, 156);
  assert.equal(got.N0, 16000);
  // Exact halves. Math.round(3/2) is 2 and Math.round(10/4) is 3.
  // Math.floor of those quotients is 1 and 2, so a floor mutant fails here.
  const half = ask({ purchase: purchase({ id: 'half', qty: 2, amount: 3 }) });
  const halfTen = ask({ purchase: purchase({ id: 'half-ten', qty: 4, amount: 10 }) });
  assert.ok(half && halfTen);
  if (!half || !halfTen) return;
  assert.equal(half.unitPrice, 2);
  assert.equal(half.N0, 2);
  assert.equal(halfTen.unitPrice, 3);
  assert.equal(halfTen.N0, 4);
});

test('P6 supplyRefusalCodes follows purchaseLeft', () => {
  const cases = [
    { purchase: purchase(), moves: [], qty: 40, code: null },
    { purchase: purchase(), moves: [move('s', { qty: 40 })], qty: 61, code: 'overPurchase' },
    { purchase: purchase(), moves: [move('s', { qty: 100 })], qty: 1, code: 'nothingLeft' },
  ];
  for (const spec of cases) {
    const got = ask(spec);
    assert.ok(got);
    if (!got) return;
    const built = supply(/** @type {object} */ (spec.purchase), spec.moves, spec.qty);
    if (spec.code === null) {
      assert.equal(built.ok, true);
      assert.ok(got.left > 0 && spec.qty <= got.left);
    } else {
      assert.equal(built.ok, false);
      if (!built.ok) assert.ok(built.codes.includes(/** @type {SupplyCode} */ (spec.code)));
      if (spec.code === 'nothingLeft') assert.ok(got.left <= 0);
      if (spec.code === 'overPurchase') assert.ok(got.left > 0 && spec.qty > got.left);
    }
  }
  const builtMissing = MS.buildSupply({
    agreement: { id: 'ag', method: 'unit', materials: 'withMaterials', unitName: 'قطعة' },
    purchase: null,
    purchases: [],
    moves: [],
    qty: 1,
    txnDate: '2026-12-08',
    id: 'm-new',
  });
  assert.equal(ask({ purchase: null }), null);
  assert.equal(builtMissing.ok, false);
  if (!builtMissing.ok) {
    assert.ok(builtMissing.codes.includes('purchaseMissing'));
    assert.equal(builtMissing.codes.includes('nothingLeft'), false);
    assert.equal(builtMissing.codes.includes('overPurchase'), false);
  }
});

test('P7 a contractor return placed on P raises moneyLeft by its stored value', () => {
  const row = purchase({ qty: 100, amount: 1000 });
  const supplied = move('s', { qty: 10, value: 100 });
  const before = ask({ purchase: row, moves: [supplied] });
  const back = move('back', { move: 'return', qty: 4, value: 250 });
  const after = ask({ purchase: row, moves: [supplied, back] });
  assert.ok(before && after);
  if (!before || !after) return;
  assert.equal(after.moneyLeft, before.moneyLeft + 250);
  assert.equal(after.returned, before.returned + 4);
  assert.equal(after.left, before.left + 4);
});

test('P8 a return stored on P2 counts for P2 only', () => {
  const p = purchase({ id: 'p', qty: 100, amount: 1000 });
  const p2 = purchase({ id: 'p2', qty: 50, amount: 500 });
  const back = move('back', { move: 'return', purchaseId: 'p2', qty: 3, value: 400 });
  const onP = ask({ purchase: p, purchases: [p, p2], moves: [back] });
  const onP2 = ask({ purchase: p2, purchases: [p, p2], moves: [back] });
  assert.ok(onP && onP2);
  if (!onP || !onP2) return;
  assert.equal(onP.returned, 0);
  assert.equal(onP.moneyLeft, 1000);
  assert.equal(onP2.returned, 3);
  assert.equal(onP2.moneyLeft, 900);
  assert.equal(onP2.left, 53);
});

test('P9 pending is only an unsynced counted row of this purchase', () => {
  const row = purchase();
  const synced = ask({ purchase: row, moves: [move('s', { createdAtServer: 4, qty: 2, value: 20 })] });
  assert.ok(synced);
  if (!synced) return;
  assert.equal(synced.pending, false);

  const open = ask({ purchase: row, moves: [move('s', { createdAtServer: null, qty: 2, value: 20 })] });
  assert.ok(open && open.pending === true);

  const refused = ask({
    purchase: row,
    moves: [move('bad', { createdAtServer: null, qty: 2, value: 20 })],
    syncErrors: { bad: 'refused' },
  });
  assert.ok(refused && refused.pending === false);

  const reversed = move('old', { createdAtServer: null, qty: 2, value: 20 });
  const rev = move('rev_old', { reversesId: 'old', move: 'return', qty: 2, value: 20, createdAtServer: null });
  const undone = ask({ purchase: row, moves: [reversed, rev] });
  assert.ok(undone && undone.pending === false && undone.supplied === 0);

  const other = move('other', { purchaseId: 'p2', createdAtServer: null, qty: 2, value: 20 });
  const leaked = ask({ purchase: row, moves: [other] });
  assert.ok(leaked && leaked.pending === false);

  const vendorOpen = vendorReturn('vr', { returnQty: 1, amount: 10, createdAtServer: null });
  const vendorPending = ask({ purchase: row, purchases: [row, vendorOpen] });
  assert.ok(vendorPending && vendorPending.pending === true);

  const vendorOther = vendorReturn('vr2', { returnsEntryId: 'p2', returnQty: 1, amount: 10, createdAtServer: null });
  const vendorLeak = ask({ purchase: row, purchases: [row, vendorOther] });
  assert.ok(vendorLeak && vendorLeak.pending === false);
});

test('P10 vendor-return amounts above the rest make moneyLeft negative', () => {
  const row = purchase({ qty: 100, amount: 1000 });
  const back = vendorReturn('vr', { returnQty: 1, amount: 2500 });
  const got = ask({ purchase: row, purchases: [row, back] });
  assert.ok(got);
  if (!got) return;
  assert.equal(got.moneyLeft, -1500);
  assert.equal(got.moneyNegative, true);
  assert.ok(got.moneyLeft < 0);
});

test('U-S9 buildMoveReversal names noRows and noReason, and still names laterMoves', () => {
  const child = move('c', { move: 'return', qty: 1, value: 10 });
  const missing = MS.buildMoveReversal({ rows: [child] });
  assert.equal(missing.ok, false);
  if (!missing.ok) assert.deepEqual(missing.codes, ['noReason']);
  const blank = MS.buildMoveReversal({ rows: [child], reversalReason: '' });
  assert.equal(blank.ok, false);
  if (!blank.ok) assert.deepEqual(blank.codes, ['noReason']);
  const empty = MS.buildMoveReversal({ rows: [], reversalReason: 'wrong' });
  assert.equal(empty.ok, false);
  if (!empty.ok) assert.deepEqual(empty.codes, ['noRows']);
  const supplyRow = move('s', { txnDate: '2026-12-01', createdAtServer: 1 });
  const later = move('later', { txnDate: '2026-12-09', createdAtServer: 2 });
  const blocked = MS.buildMoveReversal({
    rows: [supplyRow],
    moves: [supplyRow, later],
    reversalReason: 'wrong',
    agreement: { id: 'ag', method: 'unit', unitName: 'قطعة' },
    txns: [],
  });
  assert.equal(blocked.ok, false);
  if (!blocked.ok) assert.deepEqual(blocked.codes, ['laterMoves']);
});
