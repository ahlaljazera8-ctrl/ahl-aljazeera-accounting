'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const L = require('../public/ledger.js');
const harness = require('./helpers/ledger-returns-on.js');

const plain = value => structuredClone(value);
const LEDGER_FILE = path.join(__dirname, '..', 'public', 'ledger.js');
const LABEL = 'مرتجع مواد';
const FIVE = ['expense', 'materials', 'labour', 'subcontractor', 'clientPayment'];

const owner = { uid: 'owner-1', role: 'owner', active: true, displayName: 'Ameer' };
const site = { uid: 'site-1', role: 'site', active: true, displayName: 'Sami', assignedProjectIds: ['p1', 'p2'] };
const projects = [{ id: 'p1', name: 'School', status: 'active' }];
const foremen = [{ id: 'f1', name: 'Hassan' }, { id: 'f2', name: 'Karim' }];

/** @type {any} */
let On = null;
/** @type {Error | null} */
let loadError = null;
try {
  On = harness.load();
} catch (err) {
  loadError = /** @type {Error} */ (err);
}

/**
 * @param {Record<string, unknown>} [extra]
 * @returns {any}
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
    ...extra,
  };
}

/**
 * @param {Record<string, unknown>} [extra]
 * @returns {any}
 */
function validReturn(extra) {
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
    createdAtDevice: 1,
    createdAtServer: null,
    deviceId: 'phone',
    ...extra,
  };
}

function needOn() {
  assert.equal(loadError, null);
  assert.ok(On);
  return On;
}

/**
 * @param {Record<string, unknown>} entry
 * @param {readonly Record<string, unknown>[]} [ledger]
 * @param {Record<string, unknown>} [extra]
 */
function errorsOf(entry, ledger, extra) {
  const api = needOn();
  return plain(api.validateEntry(entry, { user: owner, ledger: ledger || [], projects, ...extra }));
}

/**
 * @param {Record<string, unknown>} entry
 * @param {readonly Record<string, unknown>[]} [ledger]
 * @param {Record<string, unknown>} [extra]
 */
function accept(entry, ledger, extra) {
  assert.deepStrictEqual(errorsOf(entry, ledger, extra), []);
}

/**
 * @param {Record<string, unknown>} entry
 * @param {readonly Record<string, unknown>[]} ledger
 * @param {string} code
 * @param {Record<string, unknown>} [extra]
 */
function refuse(entry, ledger, code, extra) {
  assert.ok(errorsOf(entry, ledger, extra).includes(code), code);
}

/**
 * @param {Record<string, unknown>} [extra]
 */
function reversalOf(orig, extra) {
  const api = needOn();
  return plain(api.makeReversal(orig, {
    user: owner,
    reason: 'تصحيح',
    now: 9,
    deviceId: 'phone',
    entryDate: '2026-12-04',
    ...extra,
  }));
}

test('flag off: five types, RETURNS_ON false, unknown type, spent still falls', () => {
  assert.deepStrictEqual(Object.keys(L.ENTRY_TYPES), FIVE);
  assert.equal(Object.hasOwn(L.ENTRY_TYPES, 'materialReturn'), false);
  assert.equal(L.RETURNS_ON, false);
  const src = fs.readFileSync(LEDGER_FILE, 'utf8');
  assert.equal(src.split('const RETURNS_ON = false;').length - 1, 1);
  const before = Object.keys(L.ENTRY_TYPES).slice();
  L.RETURNS_ON = true;
  try {
    assert.deepStrictEqual(Object.keys(L.ENTRY_TYPES), before);
    assert.equal(Object.hasOwn(L.ENTRY_TYPES, 'materialReturn'), false);
  } finally {
    L.RETURNS_ON = false;
  }
  const errs = L.validateEntry(validReturn(), { user: owner, ledger: [purchase()], projects });
  assert.ok(errs.includes('نوع غير معروف'));
  const totals = L.totals([purchase(), validReturn()]);
  assert.equal(totals.spent, 800000);
});

test('flag on: label, empty errors, and the same totals CSV and balance without a return', () => {
  const api = needOn();
  assert.deepStrictEqual(Object.keys(api.ENTRY_TYPES), FIVE.concat('materialReturn'));
  assert.deepStrictEqual(plain(api.ENTRY_TYPES.materialReturn), { label: LABEL, direction: 'expense' });
  assert.deepStrictEqual(
    [...api.ENTRY_TYPES.materialReturn.label].map(ch => ch.codePointAt(0)),
    [...LABEL].map(ch => ch.codePointAt(0)),
  );
  accept(validReturn(), [purchase()]);
  const buy = purchase({ amount: 1000, id: 'solo' });
  const listed = [{ id: 'p1', name: 'School' }];
  const moves = [{ id: 'adv', foremanId: 'f1', kind: 'advance', amount: 500, isReversal: false }];
  assert.deepStrictEqual(plain(api.totals([buy])), plain(L.totals([buy])));
  const offCsv = L.toCSV([buy], listed);
  const onLines = offCsv.split('\r\n').map((line, index) => {
    if (!line) return line;
    return index === 0 ? line + ',قيد الشراء المرتجع منه,جهة الاسترداد' : line + ',,';
  });
  assert.equal(api.toCSV([buy], listed), onLines.join('\r\n'));
  assert.deepStrictEqual(plain(api.foremanBalance('f1', /** @type {any} */ (moves), [buy], {})), plain(L.foremanBalance('f1', /** @type {any} */ (moves), [buy], {})));
});

test('C1c cap, refused row, reversed return, unclamped remainder, and a toString id', () => {
  const api = needOn();
  const buy = purchase({ id: 'buy', amount: 1000 });
  /** @type {Record<string, unknown>[]} */
  let ledger = [buy];
  let left = 1000;
  for (const amount of [400, 400, 200]) {
    assert.equal(api.returnableLeft(buy, ledger, {}), left);
    const row = validReturn({ id: 'part-' + String(left), amount, returnsEntryId: 'buy' });
    accept(row, ledger);
    ledger = ledger.concat([row]);
    left -= amount;
  }
  assert.equal(api.returnableLeft(buy, ledger, {}), 0);
  refuse(validReturn({ id: 'part-over', amount: 1, returnsEntryId: 'buy' }), ledger, 'RETURN_OVER_CAP');
  refuse(validReturn({ id: 'one-over', amount: 1001, returnsEntryId: 'buy' }), [buy], 'RETURN_OVER_CAP');

  const refused = validReturn({ id: 'bad', amount: 400, returnsEntryId: 'buy' });
  accept(validReturn({ id: 'full', amount: 1000, returnsEntryId: 'buy' }), [buy, refused], { errors: { bad: 'refused' } });
  assert.equal(api.returnableLeft(buy, [buy, refused], { bad: 'refused' }), 1000);

  const live = validReturn({ id: 'live', amount: 400, returnsEntryId: 'buy' });
  const undone = reversalOf(live);
  assert.equal(api.returnableLeft(buy, [buy, live, undone], {}), 1000);
  accept(validReturn({ id: 'again', amount: 1000, returnsEntryId: 'buy' }), [buy, live, undone]);
  assert.equal(api.returnableLeft(buy, [buy, undone], {}), 1000);

  const corrupt = [
    purchase({ id: 'buy', amount: 100 }),
    validReturn({ id: 'a', amount: 80, returnsEntryId: 'buy' }),
    validReturn({ id: 'b', amount: 70, returnsEntryId: 'buy' }),
  ];
  assert.equal(api.returnableLeft(corrupt[0], corrupt, {}), -50);
  refuse(validReturn({ id: 'c', amount: 1, returnsEntryId: 'buy' }), corrupt, 'RETURN_OVER_CAP');

  const named = purchase({ id: 'buy-ts', amount: 100 });
  const builtin = validReturn({ id: 'toString', amount: 40, returnsEntryId: 'buy-ts' });
  assert.equal(api.returnableLeft(named, [named, builtin], {}), 60);
  accept(validReturn({ id: 'fit-ts', amount: 60, returnsEntryId: 'buy-ts' }), [named, builtin], { errors: {} });
  refuse(validReturn({ id: 'over-ts', amount: 61, returnsEntryId: 'buy-ts' }), [named, builtin], 'RETURN_OVER_CAP', { errors: {} });

  const incomeLive = validReturn({
    id: 'income-live',
    amount: 400,
    direction: 'income',
    refundTo: 'vendorCredit',
    returnsEntryId: 'buy',
    partyName: 'Acme',
  });
  assert.equal(api.returnableLeft(buy, [buy, incomeLive], {}), 1000);
  accept(validReturn({ id: 'after-income', amount: 1000, returnsEntryId: 'buy' }), [buy, incomeLive]);
  assert.deepStrictEqual(plain(api.vendorCredit([buy, incomeLive], {})), []);
});

test('C2 return date may equal the purchase and may not precede it', () => {
  needOn();
  const buy = purchase({ entryDate: '2026-12-02' });
  refuse(validReturn({ entryDate: '2026-12-01' }), [buy], 'RETURN_DATE_BEFORE_PURCHASE');
  accept(validReturn({ entryDate: '2026-12-02' }), [buy]);
  accept(validReturn({ entryDate: '2026-12-03' }), [buy]);
});

test('C3 makeReturn keeps the caller id and date and ledger.js does not call today()', () => {
  const api = needOn();
  const buy = purchase();
  const row = plain(api.makeReturn(buy, {
    user: owner,
    id: 'given-id',
    amount: 10,
    reason: 'سبب',
    refundTo: 'owner',
    now: 5,
    deviceId: 'phone',
    entryDate: '2026-12-08',
  }));
  assert.equal(row.id, 'given-id');
  assert.equal(row.entryDate, '2026-12-08');
  assert.deepStrictEqual(Object.keys(row), [
    'id', 'projectId', 'direction', 'entryType', 'amount', 'currency', 'entryDate', 'description',
    'partyName', 'isReversal', 'returnsEntryId', 'refundTo', 'returnReason', 'createdAtDevice',
    'createdAtServer', 'createdBy', 'deviceId', 'createdByName',
  ]);
  assert.equal(row.description, '');
  const undated = api.makeReturn(buy, {
    user: owner, id: 'no-date', amount: 10, reason: 'سبب', refundTo: 'owner', now: 5, deviceId: 'phone',
  });
  assert.ok(errorsOf(undated, [buy]).includes('entryDate بصيغة YYYY-MM-DD'));
  const src = fs.readFileSync(LEDGER_FILE, 'utf8');
  assert.equal(/\btoday\s*\(/.test(src), false);
});

test('C5 reason bounds and D10 quantity shape', () => {
  const api = needOn();
  const buy = [purchase()];
  for (const returnReason of [undefined, '', '   ', 12]) {
    const row = validReturn();
    if (returnReason === undefined) delete row.returnReason;
    else row.returnReason = returnReason;
    refuse(row, buy, 'RETURN_REASON_REQUIRED');
  }
  refuse(validReturn({ returnReason: 'x'.repeat(501) }), buy, 'RETURN_REASON_TOO_LONG');
  accept(validReturn({ returnReason: 'x' }), buy);
  accept(validReturn({ returnReason: 'x'.repeat(500) }), buy);
  const trimmed = plain(api.makeReturn(purchase(), {
    user: owner, id: 'trim', amount: 10, reason: '  hello  ', refundTo: 'owner', now: 1, deviceId: 'phone', entryDate: '2026-12-02',
  }));
  assert.equal(trimmed.returnReason, 'hello');
  for (const returnQty of [0, 1.5, -1, '2']) refuse(validReturn({ returnQty }), buy, 'RETURN_QTY_INVALID');
  const omitted = validReturn();
  delete omitted.returnQty;
  accept(omitted, buy);
  accept(validReturn({ returnQty: 1 }), buy);
});

test('C7 and D9 reversals, field copy, refused reversal, and a refused return', () => {
  const api = needOn();
  const buy = purchase({ id: 'buy', amount: 1000, foremanId: 'f1' });
  const made = plain(api.makeReturn(buy, {
    user: owner,
    id: 'ret',
    amount: 200,
    reason: ' cracked ',
    refundTo: 'foreman',
    foremanId: 'f1',
    qty: 4,
    now: 3,
    deviceId: 'phone',
    entryDate: '2026-12-02',
  }));
  assert.equal(api.returnableLeft(buy, [buy, made], {}), 800);
  const copied = reversalOf(made);
  assert.equal(copied.returnsEntryId, 'buy');
  assert.equal(copied.refundTo, 'foreman');
  assert.equal(copied.returnReason, 'cracked');
  assert.equal(copied.returnQty, 4);
  assert.equal(copied.foremanId, 'f1');
  accept(copied, [buy, made]);
  assert.equal(api.returnableLeft(buy, [buy, made, copied], {}), 1000);
  const noReason = { ...copied, reversalReason: '' };
  assert.ok(errorsOf(noReason, [buy, made]).includes('سبب التصحيح مطلوب'));
  const revOfRev = reversalOf(copied);
  assert.ok(errorsOf(revOfRev, [buy, made, copied]).includes('لا يُعكس قيد عكس'));
  assert.ok(errorsOf(copied, [buy, made, copied]).includes('القيد معكوس مسبقاً'));
  for (const patch of [
    { foremanId: 'f2' },
    { refundTo: 'owner' },
    { returnsEntryId: 'other' },
    { returnReason: 'else' },
    { returnQty: 9 },
  ]) {
    refuse({ ...copied, ...patch }, [buy, made], 'REVERSAL_RETURN_FIELD_MISMATCH');
  }

  const cash = validReturn({ id: 'cash', amount: 100, returnsEntryId: 'buy' });
  const block = reversalOf(buy);
  refuse(block, [buy, cash], 'PURCHASE_HAS_LIVE_RETURN');
  const undone = reversalOf(cash);
  accept(block, [buy, cash, undone]);
  accept(reversalOf(purchase({ id: 'plain', amount: 1000 })), [purchase({ id: 'plain', amount: 1000 })]);
  refuse(validReturn({ id: 'late', amount: 10, returnsEntryId: 'buy' }), [buy, reversalOf(buy)], 'RETURN_ORIGINAL_REVERSED');

  const refusedRev = reversalOf(buy);
  const refusedMap = {};
  refusedMap[refusedRev.id] = 'refused';
  accept(validReturn({ id: 'after-refused-rev', amount: 10, returnsEntryId: 'buy' }), [buy, refusedRev], { errors: refusedMap });

  const parked = validReturn({ id: 'parked', amount: 100, returnsEntryId: 'buy' });
  accept(block, [buy, parked], { errors: { parked: 'refused' } });
  refuse(block, [buy, parked], 'PURCHASE_HAS_LIVE_RETURN');

  const blankForeman = validReturn({ id: 'blank-fm', amount: 50, refundTo: 'owner', foremanId: '' });
  accept(blankForeman, [buy]);
  const blankRev = reversalOf(blankForeman);
  assert.equal(Object.hasOwn(blankRev, 'foremanId'), false);
  accept(blankRev, [buy, blankForeman]);
});

test('C8 C9 C13 link, project, materials-only, frozen purchase, owner only', () => {
  const api = needOn();
  const buy = purchase();
  const other = { id: 'p2', name: 'Road', status: 'active' };
  refuse(validReturn({ projectId: 'p2' }), [buy], 'RETURN_PROJECT_MISMATCH', { projects: projects.concat([other]) });
  const labour = purchase({ id: 'lab', entryType: 'labour' });
  refuse(validReturn({ returnsEntryId: 'lab' }), [labour], 'RETURN_ORIGINAL_NOT_MATERIALS');
  const rev = reversalOf(buy);
  refuse(validReturn({ returnsEntryId: rev.id }), [buy, rev], 'RETURN_ORIGINAL_NOT_MATERIALS');
  const missing = validReturn();
  delete missing.returnsEntryId;
  refuse(missing, [buy], 'RETURN_LINK_REQUIRED');
  refuse(validReturn({ returnsEntryId: 'no-such' }), [buy], 'RETURN_ORIGINAL_NOT_FOUND');

  const book = api.createLedger([buy]);
  const stored = book.all()[0];
  const before = plain(stored);
  const caller = purchase();
  book.append(api.makeReturn(caller, {
    user: owner, id: 'appended', amount: 10, reason: 'سبب', refundTo: 'owner', now: 4, deviceId: 'phone', entryDate: '2026-12-02',
  }), { user: owner, projects });
  assert.equal(Object.isFrozen(stored), true);
  assert.equal(book.all()[0], stored);
  assert.deepStrictEqual(plain(stored), before);
  assert.equal(caller.amount, 1000000);
  assert.equal(Object.isFrozen(caller), false);

  refuse(validReturn({ createdBy: site.uid }), [buy], 'RETURN_OWNER_ONLY', { user: site });
  const siteReturn = validReturn({ id: 'site-ret', createdBy: site.uid });
  const siteRev = plain(api.makeReversal(siteReturn, { user: site, reason: 'undo', now: 8, deviceId: 'phone', entryDate: '2026-12-03' }));
  const siteErrs = errorsOf(siteRev, [buy, siteReturn], { user: site });
  assert.ok(siteErrs.includes('RETURN_OWNER_ONLY'));
  assert.equal(siteErrs.includes('العكس غير مسموح'), false);
});

test('C10 destinations and returnForemanDefault', () => {
  const api = needOn();
  const own = purchase({ foremanId: 'f1' });
  accept(validReturn({ refundTo: 'foreman', foremanId: 'f1' }), [own], { foremen });
  accept(validReturn({ refundTo: 'foreman', foremanId: 'f2' }), [own], { foremen });
  const bare = purchase({ id: 'bare' });
  delete bare.foremanId;
  accept(validReturn({ returnsEntryId: 'bare', refundTo: 'foreman', foremanId: 'f2' }), [bare], { foremen });
  refuse(validReturn({ refundTo: 'foreman' }), [own], 'RETURN_FOREMAN_REQUIRED');
  refuse(validReturn({ refundTo: 'owner', foremanId: 'f1' }), [own], 'RETURN_FOREMAN_FORBIDDEN');
  refuse(validReturn({ refundTo: 'vendorCredit', foremanId: 'f1' }), [own], 'RETURN_FOREMAN_FORBIDDEN');
  const unknown = errorsOf(validReturn({ refundTo: 'foreman', foremanId: 'missing' }), [own], { foremen });
  assert.ok(unknown.includes('الخلفة غير موجود'));
  assert.equal(api.returnForemanDefault(own), 'f1');
  assert.equal(api.returnForemanDefault(bare), '');
  assert.equal(api.returnForemanDefault(purchase({ foremanId: '' })), '');
  const chosen = plain(api.makeReturn(bare, {
    user: owner, id: 'chosen', amount: 10, reason: 'سبب', refundTo: 'foreman', foremanId: 'f9', now: 1, deviceId: 'phone', entryDate: '2026-12-02',
  }));
  assert.equal(chosen.foremanId, 'f9');
  assert.deepStrictEqual(Object.keys(chosen), [
    'id', 'projectId', 'direction', 'entryType', 'amount', 'currency', 'entryDate', 'description',
    'partyName', 'isReversal', 'returnsEntryId', 'refundTo', 'returnReason', 'createdAtDevice',
    'createdAtServer', 'createdBy', 'deviceId', 'foremanId', 'createdByName',
  ]);
  const withQty = plain(api.makeReturn(own, {
    user: owner, id: 'qty', amount: 10, reason: 'سبب', refundTo: 'foreman', foremanId: 'f1', qty: 2, now: 1, deviceId: 'phone', entryDate: '2026-12-02',
  }));
  assert.deepStrictEqual(Object.keys(withQty).slice(-3), ['returnQty', 'foremanId', 'createdByName']);
  for (const refundTo of ['constructor', '__proto__', 'sideways']) refuse(validReturn({ refundTo }), [own], 'RETURN_DEST_INVALID');
  const ownerRow = plain(api.makeReturn(own, {
    user: owner, id: 'cash', amount: 10, reason: 'سبب', refundTo: 'owner', foremanId: 'f1', now: 1, deviceId: 'phone', entryDate: '2026-12-02',
  }));
  assert.equal(Object.hasOwn(ownerRow, 'foremanId'), false);
});

test('C12 figures, project list, project summary, and today spent', () => {
  const api = needOn();
  const buy = purchase({ amount: 1000000 });
  const ret = validReturn({ amount: 200000 });
  const fig = plain(api.totals([buy, ret]));
  assert.equal(fig.spent, 800000);
  assert.equal(fig.byType.materials, 800000);
  assert.equal(fig.purchases, 1000000);
  assert.equal(fig.returned, 200000);
  assert.equal(fig.net, 800000);
  assert.equal(fig.net, fig.byType.materials);
  assert.equal(Object.hasOwn(fig.byType, 'materialReturn'), false);
  assert.deepStrictEqual(Object.keys(fig), ['received', 'spent', 'profit', 'byType', 'returned', 'purchases', 'net']);
  const list = plain(api.projectEntryList(owner, 'p1', { projects, entries: [buy, ret], syncErrors: {} }));
  assert.equal(list.rows.length, 2);
  const rev = reversalOf(ret);
  const undone = plain(api.totals([buy, ret, rev]));
  assert.equal(undone.spent, 1000000);
  assert.equal(undone.returned, 0);
  assert.equal(undone.purchases, 1000000);
  assert.equal(undone.net, 1000000);
  const partial = plain(api.totals([
    buy,
    validReturn({ id: 'a', amount: 100000 }),
    validReturn({ id: 'b', amount: 50000 }),
    { ...reversalOf(validReturn({ id: 'b', amount: 50000 })), amount: 50000 },
  ]));
  assert.equal(partial.returned, 100000);
  assert.equal(partial.purchases, 1000000);
  assert.equal(partial.net, 900000);
  const none = plain(api.totals([buy]));
  assert.deepStrictEqual(Object.keys(none), ['received', 'spent', 'profit', 'byType']);
  const income = plain(api.totals([validReturn({ direction: 'income' })]));
  assert.equal(Object.hasOwn(income, 'returned'), false);
  assert.equal(Object.hasOwn(income, 'purchases'), false);
  assert.equal(Object.hasOwn(income, 'net'), false);
  const siteSum = plain(api.projectSummary(site, [buy, ret]));
  assert.equal(siteSum.spent, 800000);
  assert.ok(siteSum.byType);
  assert.equal(Object.hasOwn(siteSum, 'returned'), false);
  assert.equal(Object.hasOwn(siteSum, 'purchases'), false);
  assert.equal(Object.hasOwn(siteSum, 'net'), false);
  const ownerSum = plain(api.projectSummary(owner, [buy, ret]));
  assert.equal(ownerSum.returned, 200000);
  assert.equal(ownerSum.purchases, 1000000);
  assert.equal(ownerSum.net, 800000);
  const day = '2026-12-06';
  assert.equal(api.totals([purchase({ entryDate: day }), validReturn({ entryDate: day })]).spent, 800000);
  assert.equal(api.totals([validReturn({ entryDate: day })]).spent, -200000);
  assert.equal(api.fmt(-200000), '\u2212200,000');
  const purchaseA = purchase({ id: 'buy-a', amount: 1000000 });
  const purchaseB = purchase({ id: 'buy-b', amount: 500000 });
  const dropped = plain(api.totals([
    purchaseA,
    reversalOf(purchaseA),
    purchaseB,
    validReturn({ id: 'ret-b', amount: 100000, returnsEntryId: 'buy-b' }),
  ]));
  assert.equal(dropped.purchases, 500000);
  assert.equal(dropped.returned, 100000);
  assert.equal(dropped.net, 400000);
  assert.equal(dropped.net, dropped.byType.materials);
});

test('C12 foreman cash: same foreman, other foreman, chosen foreman, and the reversal', () => {
  const api = needOn();
  const advance = { id: 'adv', foremanId: 'f1', kind: 'advance', amount: 5000000, isReversal: false };
  const buy = purchase({ foremanId: 'f1', amount: 1000000 });
  const held = entries => api.foremanBalance('f1', [advance], entries, {}).held;
  const toF1 = validReturn({ amount: 200000, refundTo: 'foreman', foremanId: 'f1' });
  assert.equal(held([buy, toF1]) - held([buy]), 200000);
  const toOwner = validReturn({ id: 'owner-cash', amount: 200000, refundTo: 'owner' });
  assert.equal(held([buy, toOwner]) - held([buy]), 0);

  const buyOnly = [buy];
  const toF2 = validReturn({ id: 'to-f2', amount: 200000, refundTo: 'foreman', foremanId: 'f2' });
  const f1Before = api.foremanBalance('f1', [advance], buyOnly, {}).held;
  const f2Before = api.foremanBalance('f2', [], buyOnly, {}).held;
  const both = buyOnly.concat([toF2]);
  const f1After = api.foremanBalance('f1', [advance], both, {}).held;
  const f2After = api.foremanBalance('f2', [], both, {}).held;
  assert.equal(f1After, f1Before);
  assert.equal(f2After - f2Before, 200000);
  assert.equal((f1After + f2After) - (f1Before + f2Before), 200000);
  const moves = [advance];
  const row = api.makeReturn(buy, {
    user: owner, id: 'no-move', amount: 200000, reason: 'سبب', refundTo: 'foreman', foremanId: 'f2', now: 1, deviceId: 'phone', entryDate: '2026-12-02',
  });
  assert.equal(moves.length, 1);
  assert.equal(plain(row).entryType, 'materialReturn');
  assert.equal(Object.hasOwn(plain(row), 'kind'), false);

  const openBuy = purchase({ id: 'open', amount: 1000000 });
  delete openBuy.foremanId;
  const chosen = validReturn({ id: 'chosen', returnsEntryId: 'open', amount: 200000, refundTo: 'foreman', foremanId: 'f2' });
  assert.equal(api.foremanBalance('f1', [], [openBuy, chosen], {}).held, api.foremanBalance('f1', [], [openBuy], {}).held);
  assert.equal(api.foremanBalance('f2', [], [openBuy, chosen], {}).held - api.foremanBalance('f2', [], [openBuy], {}).held, 200000);
  const back = reversalOf(chosen);
  assert.equal(api.foremanBalance('f2', [], [openBuy, chosen, back], {}).held, api.foremanBalance('f2', [], [openBuy], {}).held);
});

test('C14 vendor credit option A and vendorCredit groups', () => {
  const api = needOn();
  const buy = purchase({ partyName: 'Acme' });
  accept(validReturn({ refundTo: 'vendorCredit', partyName: 'Acme' }), [buy]);
  const nameless = purchase({ id: 'nameless', partyName: '' });
  refuse(validReturn({ returnsEntryId: 'nameless', refundTo: 'vendorCredit', partyName: '' }), [nameless], 'RETURN_VENDOR_NAME_REQUIRED');
  const spaces = purchase({ id: 'spaces', partyName: '   ' });
  refuse(validReturn({ id: 'sp', returnsEntryId: 'spaces', refundTo: 'vendorCredit', partyName: '' }), [spaces], 'RETURN_VENDOR_NAME_REQUIRED');
  accept(validReturn({ id: 'cash-nameless', returnsEntryId: 'nameless', refundTo: 'owner', partyName: '' }), [nameless]);
  accept(validReturn({ id: 'fm-nameless', returnsEntryId: 'nameless', refundTo: 'foreman', foremanId: 'f1', partyName: '' }), [nameless], { foremen });
  refuse(validReturn({ refundTo: 'vendorCredit', partyName: 'Other' }), [buy], 'RETURN_VENDOR_NAME_MISMATCH');

  /**
   * @param {string} id
   * @param {string | undefined} partyName
   * @param {number} amount
   * @param {Record<string, unknown>} [extra]
   */
  function credit(id, partyName, amount, extra) {
    /** @type {Record<string, unknown>} */
    const row = {
      id,
      direction: 'expense',
      entryType: 'materialReturn',
      isReversal: false,
      refundTo: 'vendorCredit',
      amount,
      returnsEntryId: 'buy',
      ...extra,
    };
    if (partyName !== undefined) row.partyName = partyName;
    return row;
  }
  const rows = [
    credit('a1', 'Acme', 10),
    credit('a2', '  Acme  ', 5),
    credit('b1', 'acme', 7),
    credit('n1', 'شركة النور', 3),
    credit('n2', 'شركة  النور', 4),
    credit('c1', 'constructor', 11),
    credit('p1', '__proto__', 12),
    credit('t1', 'toString', 13),
    credit('h1', 'hasOwnProperty', 14),
    credit('z1', '', 8),
    credit('z2', undefined, 9),
    credit('cash', 'Acme', 99, { refundTo: 'owner' }),
    credit('gone', 'Acme', 50),
    {
      id: 'rev-gone',
      direction: 'expense',
      entryType: 'materialReturn',
      isReversal: true,
      reversesEntryId: 'gone',
      refundTo: 'vendorCredit',
      partyName: 'Acme',
      amount: 50,
    },
    credit('refused', 'Acme', 77),
  ];
  const groups = plain(api.vendorCredit(rows, { refused: 'no' }));
  const group = name => groups.find(item => item.vendor === name);
  assert.equal(group('Acme').total, 15);
  assert.deepStrictEqual(group('Acme').returnIds, ['a1', 'a2']);
  assert.equal(group('acme').total, 7);
  assert.equal(group('شركة النور').total, 3);
  assert.equal(group('شركة  النور').total, 4);
  assert.equal(group('constructor').total, 11);
  assert.equal(group('__proto__').total, 12);
  assert.equal(group('toString').total, 13);
  assert.equal(group('hasOwnProperty').total, 14);
  const blanks = groups.filter(group => group.vendor === '');
  assert.equal(blanks.length, 2);
  assert.deepStrictEqual(blanks.map(group => group.total), [8, 9]);
  assert.equal(groups.some(group => group.returnIds.includes('gone') || group.returnIds.includes('cash') || group.returnIds.includes('refused')), false);
  assert.deepStrictEqual(groups.map(group => group.vendor), ['Acme', 'acme', 'شركة النور', 'شركة  النور', 'constructor', '__proto__', 'toString', 'hasOwnProperty', '', '']);
});

test('return errors are ASCII codes and each code is reachable', () => {
  needOn();
  const buy = purchase({ foremanId: 'f1' });
  /** @type {string[]} */
  const seen = [];
  /**
   * @param {string[]} errs
   * @param {string} code
   */
  function take(errs, code) {
    for (const item of errs) assert.match(item, /^[A-Z_]+$/);
    assert.ok(errs.includes(code), code);
    seen.push(code);
  }
  take(errorsOf(validReturn({ createdBy: site.uid }), [buy], { user: site }), 'RETURN_OWNER_ONLY');
  const missing = validReturn();
  delete missing.returnsEntryId;
  take(errorsOf(missing, [buy]), 'RETURN_LINK_REQUIRED');
  take(errorsOf(validReturn({ returnsEntryId: 'missing' }), [buy]), 'RETURN_ORIGINAL_NOT_FOUND');
  take(errorsOf(validReturn({ returnsEntryId: 'lab' }), [purchase({ id: 'lab', entryType: 'labour' })]), 'RETURN_ORIGINAL_NOT_MATERIALS');
  take(errorsOf(validReturn({ id: 'late', amount: 10 }), [buy, reversalOf(buy)]), 'RETURN_ORIGINAL_REVERSED');
  take(errorsOf(validReturn({ projectId: 'p2' }), [buy], { projects: projects.concat([{ id: 'p2', name: 'Road', status: 'active' }]) }), 'RETURN_PROJECT_MISMATCH');
  take(errorsOf(validReturn({ amount: 1000001 }), [buy]), 'RETURN_OVER_CAP');
  take(errorsOf(validReturn({ entryDate: '2026-11-30' }), [buy]), 'RETURN_DATE_BEFORE_PURCHASE');
  take(errorsOf(validReturn({ returnReason: '   ' }), [buy]), 'RETURN_REASON_REQUIRED');
  take(errorsOf(validReturn({ returnReason: 'x'.repeat(501) }), [buy]), 'RETURN_REASON_TOO_LONG');
  take(errorsOf(validReturn({ returnQty: 1.5 }), [buy]), 'RETURN_QTY_INVALID');
  take(errorsOf(validReturn({ refundTo: 'nope' }), [buy]), 'RETURN_DEST_INVALID');
  take(errorsOf(validReturn({ refundTo: 'foreman' }), [buy]), 'RETURN_FOREMAN_REQUIRED');
  take(errorsOf(validReturn({ refundTo: 'owner', foremanId: 'f1' }), [buy]), 'RETURN_FOREMAN_FORBIDDEN');
  take(errorsOf(validReturn({ returnsEntryId: 'empty', refundTo: 'vendorCredit', partyName: '' }), [purchase({ id: 'empty', partyName: '' })]), 'RETURN_VENDOR_NAME_REQUIRED');
  take(errorsOf(validReturn({ refundTo: 'vendorCredit', partyName: 'Other' }), [buy]), 'RETURN_VENDOR_NAME_MISMATCH');
  take(errorsOf({ ...purchase({ id: 'm1' }), returnsEntryId: 'buy' }, []), 'RETURN_FIELDS_ON_OTHER_TYPE');
  take(errorsOf(reversalOf(buy), [buy, validReturn({ id: 'live', amount: 10 })]), 'PURCHASE_HAS_LIVE_RETURN');
  const made = validReturn({ id: 'ret', refundTo: 'foreman', foremanId: 'f1', returnQty: 2 });
  take(errorsOf({ ...reversalOf(made), foremanId: 'f2' }, [buy, made]), 'REVERSAL_RETURN_FIELD_MISMATCH');
  assert.deepStrictEqual(seen.slice().sort(), [
    'PURCHASE_HAS_LIVE_RETURN',
    'RETURN_DATE_BEFORE_PURCHASE',
    'RETURN_DEST_INVALID',
    'RETURN_FIELDS_ON_OTHER_TYPE',
    'RETURN_FOREMAN_FORBIDDEN',
    'RETURN_FOREMAN_REQUIRED',
    'RETURN_LINK_REQUIRED',
    'RETURN_ORIGINAL_NOT_FOUND',
    'RETURN_ORIGINAL_NOT_MATERIALS',
    'RETURN_ORIGINAL_REVERSED',
    'RETURN_OVER_CAP',
    'RETURN_OWNER_ONLY',
    'RETURN_PROJECT_MISMATCH',
    'RETURN_QTY_INVALID',
    'RETURN_REASON_REQUIRED',
    'RETURN_REASON_TOO_LONG',
    'RETURN_VENDOR_NAME_MISMATCH',
    'RETURN_VENDOR_NAME_REQUIRED',
    'REVERSAL_RETURN_FIELD_MISMATCH',
  ]);
});

test('return fields on another type are refused and undefined keys are not', () => {
  needOn();
  const base = purchase({ id: 'm1' });
  for (const key of ['returnsEntryId', 'refundTo', 'returnReason', 'returnQty']) {
    refuse({ ...base, [key]: key === 'returnQty' ? 1 : 'x' }, [], 'RETURN_FIELDS_ON_OTHER_TYPE');
  }
  accept({ ...base, returnsEntryId: undefined, refundTo: undefined, returnReason: undefined, returnQty: undefined }, []);
});
