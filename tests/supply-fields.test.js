'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const L = require('../public/ledger.js');
const Sync = require('../public/sync.js');
const Status = require('../public/sync-status.js');
const Receipt = require('../public/receipt-photo.js');
const supply = require('./helpers/ledger-supply-on.js');

const ROOT = path.join(__dirname, '..');
const PUBLIC = path.join(ROOT, 'public');
const RULES = path.join(ROOT, 'firestore.rules');
const LEDGER_ID = require.resolve(path.join(ROOT, 'public', 'ledger.js'));
const DECL = 'const SUPPLY_ON = false;';
const WASTE = 'WASTE_' + 'PCT';

const owner = { uid: 'owner-1', role: 'owner', active: true, displayName: 'Ameer' };
const projects = [{ id: 'p1', name: 'School', status: 'active' }];

/**
 * @param {Record<string, unknown>} [extra]
 */
function purchase(extra) {
  return {
    id: 'buy',
    projectId: 'p1',
    direction: 'expense',
    entryType: 'materials',
    amount: 2400000,
    currency: 'IQD',
    entryDate: '2026-10-21',
    description: 'brick',
    partyName: 'Acme',
    isReversal: false,
    createdBy: owner.uid,
    ...extra,
  };
}

/**
 * @param {Record<string, unknown>} [extra]
 */
function materialReturn(extra) {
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
    returnReason: 'broken',
    createdBy: owner.uid,
    createdAtDevice: 1,
    createdAtServer: null,
    deviceId: 'phone',
    ...extra,
  };
}

/**
 * @param {any} api
 * @param {Record<string, unknown>} entry
 * @param {readonly Record<string, unknown>[]} [ledger]
 */
function errors(api, entry, ledger) {
  return structuredClone(api.validateEntry(entry, { user: owner, ledger: ledger || [], projects }));
}

/**
 * @param {any} exports
 * @param {() => void} fn
 */
function withLedger(exports, fn) {
  const prev = require.cache[LEDGER_ID];
  require.cache[LEDGER_ID] = /** @type {any} */ ({
    id: LEDGER_ID,
    filename: LEDGER_ID,
    loaded: true,
    exports,
    children: [],
    paths: [],
  });
  try {
    fn();
  } finally {
    if (prev) require.cache[LEDGER_ID] = prev;
    else delete require.cache[LEDGER_ID];
  }
}

/** @returns {string[]} */
function shapeOkKeys() {
  const text = fs.readFileSync(RULES, 'utf8');
  const match = text.match(
    /function shapeOk\(u\) \{\s*let r = request\.resource\.data;\s*return r\.keys\(\)\.hasOnly\(\[([^\]]*)\]\)/,
  );
  assert.ok(match, 'shapeOk hasOnly list');
  /** @type {string[]} */
  const keys = [];
  const body = /** @type {string} */ (match[1]);
  const re = /'([^']+)'/g;
  let found;
  while ((found = re.exec(body))) keys.push(/** @type {string} */ (found[1]));
  return keys;
}

/**
 * @returns {(local: Record<string, unknown>, remote: Record<string, unknown>) => Record<string, unknown>}
 */
function loadAdopt() {
  const context = /** @type {any} */ ({
    console,
    setTimeout,
    clearTimeout,
    Map,
    Object,
    Array,
    String,
    Number,
    Promise,
    Error,
    TypeError,
    navigator: { onLine: true },
    sessionEpoch: 1,
    syncNotice: '',
    demoRole() {
      return '';
    },
    $(sel) {
      return { hidden: sel === '#shell', textContent: '' };
    },
    render() {},
    paintBell() {},
    holdSession() {
      return Promise.resolve();
    },
    signOutPending() {
      return '';
    },
    clearSignOutPending() {},
    withTimeout(p) {
      return Promise.resolve(p);
    },
    MISSING_PROFILE_MSG: 'missing',
    SUSPENDED_MSG: 'suspended',
    SESSION_DEAD_MSG: 'dead',
    cache: {},
    K: {
      projects: 'projects',
      entries: 'entries',
      outbox: 'outbox',
      finance: 'projectFinance',
      terms: 'subcontractTerms',
      subcontracts: 'subcontracts',
      amendments: 'subcontractAmendments',
      foremen: 'foremen',
      foremanMoves: 'foremanMoves',
      syncErrors: 'syncErrors',
      sessionUser: 'sessionUser',
      statusPending: 'statusPending',
      pullWatermark: 'pullWatermark',
    },
  });
  context.window = context;
  context.globalThis = context;
  context.get = (k, d) => (context.cache[k] === undefined ? d : context.cache[k]);
  context.set = (k, v) => {
    context.cache[k] = v;
  };
  vm.createContext(context);
  for (const file of ['ledger.js', 'sync.js', 'sync-status.js']) {
    vm.runInContext(fs.readFileSync(path.join(PUBLIC, file), 'utf8'), context, { filename: file });
  }
  const src = fs.readFileSync(path.join(PUBLIC, 'firebase-client.js'), 'utf8') + '\nthis.__adoptEntry = adoptEntry;\n';
  vm.runInContext(src, context, { filename: 'firebase-client.js' });
  assert.equal(typeof context.__adoptEntry, 'function');
  return context.__adoptEntry;
}

const adopt = loadAdopt();

/**
 * @param {string} entryType
 * @param {Record<string, unknown>} [extra]
 */
function plainEntry(entryType, extra) {
  return {
    id: 'e-' + entryType,
    projectId: 'p1',
    direction: entryType === 'clientPayment' ? 'income' : 'expense',
    entryType,
    amount: 1000,
    currency: 'IQD',
    entryDate: '2026-10-21',
    isReversal: false,
    createdAtDevice: 1,
    createdBy: 'u-ameer',
    deviceId: 'phone',
    description: 'note',
    partyName: 'Acme',
    ...extra,
  };
}

const EXPECTED_REMOTE = {
  expense: {
    id: 'e-expense',
    projectId: 'p1',
    direction: 'expense',
    entryType: 'expense',
    amount: 1000,
    currency: 'IQD',
    entryDate: '2026-10-21',
    isReversal: false,
    createdAtDevice: 1,
    createdBy: 'u-ameer',
    deviceId: 'phone',
    description: 'note',
    partyName: 'Acme',
  },
  materials: {
    id: 'e-materials',
    projectId: 'p1',
    direction: 'expense',
    entryType: 'materials',
    amount: 1000,
    currency: 'IQD',
    entryDate: '2026-10-21',
    isReversal: false,
    createdAtDevice: 1,
    createdBy: 'u-ameer',
    deviceId: 'phone',
    description: 'note',
    partyName: 'Acme',
  },
  labour: {
    id: 'e-labour',
    projectId: 'p1',
    direction: 'expense',
    entryType: 'labour',
    amount: 1000,
    currency: 'IQD',
    entryDate: '2026-10-21',
    isReversal: false,
    createdAtDevice: 1,
    createdBy: 'u-ameer',
    deviceId: 'phone',
    description: 'note',
    partyName: 'Acme',
  },
  subcontractor: {
    id: 'e-subcontractor',
    projectId: 'p1',
    direction: 'expense',
    entryType: 'subcontractor',
    amount: 1000,
    currency: 'IQD',
    entryDate: '2026-10-21',
    isReversal: false,
    createdAtDevice: 1,
    createdBy: 'u-ameer',
    deviceId: 'phone',
    description: 'note',
    partyName: 'Acme',
    subcontractId: 'sc-1',
  },
  clientPayment: {
    id: 'e-clientPayment',
    projectId: 'p1',
    direction: 'income',
    entryType: 'clientPayment',
    amount: 1000,
    currency: 'IQD',
    entryDate: '2026-10-21',
    isReversal: false,
    createdAtDevice: 1,
    createdBy: 'u-ameer',
    deviceId: 'phone',
    description: 'note',
    partyName: 'Acme',
  },
  reversal: {
    id: 'rev_buy',
    projectId: 'p1',
    direction: 'expense',
    entryType: 'materials',
    amount: 1000,
    currency: 'IQD',
    entryDate: '2026-10-22',
    isReversal: true,
    createdAtDevice: 2,
    createdBy: 'u-ameer',
    deviceId: 'phone',
    description: 'correction',
    reversesEntryId: 'buy',
    reversalReason: 'wrong',
  },
};

test('T1 SUPPLY_ON is declared once in ledger.js and the other flags stay false', () => {
  /** @type {string[]} */
  const files = [];
  for (const name of fs.readdirSync(PUBLIC)) {
    if (!name.endsWith('.js')) continue;
    const src = fs.readFileSync(path.join(PUBLIC, name), 'utf8');
    const count = src.split(DECL).length - 1;
    if (count) files.push(name + ':' + count);
    assert.equal(src.includes(WASTE), false, name);
  }
  assert.deepStrictEqual(files, ['ledger.js:1']);
  assert.equal(L.SUPPLY_ON, false);
  assert.equal(L.RETURNS_ON, false);
  assert.equal(Receipt.RECEIPTS_ON, false);
  assert.equal(Receipt.on(), false);
});

test('T2 flag off: validateEntry refuses qty or unit on every entry', () => {
  assert.deepStrictEqual(errors(L, purchase()), []);
  assert.ok(errors(L, purchase({ qty: 16000, unit: 'S1BUNIT' })).includes('SUPPLY_FIELDS_OFF'));
  assert.ok(errors(L, purchase({ qty: 16000 })).includes('SUPPLY_FIELDS_OFF'));
  assert.ok(errors(L, purchase({ unit: 'S1BUNIT' })).includes('SUPPLY_FIELDS_OFF'));
  const labour = purchase({ id: 'lab', entryType: 'labour', qty: 1, unit: 'day' });
  assert.ok(errors(L, labour).includes('SUPPLY_FIELDS_OFF'));
  const orig = purchase();
  const rev = L.makeReversal(orig, { user: owner, reason: 'wrong', now: 9, deviceId: 'phone', entryDate: '2026-10-22' });
  assert.equal(rev.qty, undefined);
  assert.equal(rev.unit, undefined);
  assert.deepStrictEqual(errors(L, rev, [orig]), []);
  const dirty = Object.assign({}, rev, { qty: 16000, unit: 'S1BUNIT' });
  assert.ok(errors(L, dirty, [orig]).includes('SUPPLY_FIELDS_OFF'));
  const bought = purchase({ qty: 16000, unit: 'S1BUNIT' });
  assert.ok(errors(L, materialReturn(), [bought]).includes('RETURN_QTY_REQUIRED'));
  assert.equal(errors(L, materialReturn(), [purchase()]).includes('RETURN_QTY_REQUIRED'), false);
});

test('T2 flag on: a materials purchase accepts a qty and unit pair and refuses a bad one', () => {
  const On = supply.load();
  const ok = { qty: 16000, unit: 'S1BUNIT' };
  assert.deepStrictEqual(errors(On, purchase(ok)), []);
  assert.deepStrictEqual(errors(On, purchase()), []);
  assert.deepStrictEqual(errors(On, purchase({ qty: 1, unit: 'S' })), []);
  assert.deepStrictEqual(errors(On, purchase({ qty: 100000000, unit: 'S'.repeat(40) })), []);
  assert.ok(errors(On, purchase({ qty: 0, unit: 'S1BUNIT' })).includes('QTY_INVALID'));
  assert.ok(errors(On, purchase({ qty: 100000001, unit: 'S1BUNIT' })).includes('QTY_INVALID'));
  assert.ok(errors(On, purchase({ qty: 1.5, unit: 'S1BUNIT' })).includes('QTY_INVALID'));
  assert.ok(errors(On, purchase({ qty: 16000, unit: ' brick' })).includes('UNIT_INVALID'));
  assert.ok(errors(On, purchase({ qty: 16000, unit: 'S'.repeat(41) })).includes('UNIT_INVALID'));
  assert.ok(errors(On, purchase({ qty: 16000, unit: '' })).includes('UNIT_INVALID'));
  assert.ok(errors(On, purchase({ qty: 16000 })).includes('PURCHASE_QTY_UNIT_PAIR'));
  assert.ok(errors(On, purchase({ unit: 'S1BUNIT' })).includes('PURCHASE_QTY_UNIT_PAIR'));
  const labour = purchase({ id: 'lab', entryType: 'labour', qty: 16000, unit: 'S1BUNIT' });
  assert.ok(errors(On, labour).includes('PURCHASE_QTY_UNIT_PAIR'));
  const expense = purchase({ id: 'exp', entryType: 'expense', direction: 'expense', qty: 2, unit: 'bag' });
  assert.ok(errors(On, expense).includes('PURCHASE_QTY_UNIT_PAIR'));
});

test('T2 flag on: a reversal copies qty and unit and refuses a changed copy', () => {
  const On = supply.load();
  const orig = purchase({ qty: 16000, unit: 'S1BUNIT' });
  const rev = On.makeReversal(orig, { user: owner, reason: 'wrong', now: 9, deviceId: 'phone', entryDate: '2026-10-22' });
  assert.equal(rev.qty, 16000);
  assert.equal(rev.unit, 'S1BUNIT');
  assert.deepStrictEqual(errors(On, rev, [orig]), []);
  const changed = Object.assign({}, rev, { qty: 15999 });
  assert.ok(errors(On, changed, [orig]).includes('PURCHASE_QTY_UNIT_PAIR'));
  const bare = purchase();
  const bareRev = On.makeReversal(bare, { user: owner, reason: 'wrong', now: 9, deviceId: 'phone', entryDate: '2026-10-22' });
  assert.equal(bareRev.qty, undefined);
  assert.equal(bareRev.unit, undefined);
  assert.deepStrictEqual(errors(On, bareRev, [bare]), []);
  const added = Object.assign({}, bareRev, { qty: 16000, unit: 'S1BUNIT' });
  assert.ok(errors(On, added, [bare]).includes('PURCHASE_QTY_UNIT_PAIR'));
  const labour = purchase({ id: 'lab', entryType: 'labour' });
  const labourRev = On.makeReversal(labour, { user: owner, reason: 'wrong', now: 9, deviceId: 'phone', entryDate: '2026-10-22' });
  const labourDirty = Object.assign({}, labourRev, { qty: 1, unit: 'day' });
  assert.ok(errors(On, labourDirty, [labour]).includes('PURCHASE_QTY_UNIT_PAIR'));
});

test('T2 returnQty is required only when the purchase has a numeric qty', () => {
  const On = supply.load({ returnsOn: true });
  const bought = purchase({ qty: 16000, unit: 'S1BUNIT' });
  assert.ok(errors(On, materialReturn(), [bought]).includes('RETURN_QTY_REQUIRED'));
  assert.deepStrictEqual(errors(On, materialReturn({ returnQty: 4 }), [bought]), []);
  assert.deepStrictEqual(errors(On, materialReturn({ returnQty: 999999 }), [bought]), []);
  assert.ok(errors(On, materialReturn({ returnQty: 0 }), [bought]).includes('RETURN_QTY_INVALID'));
  assert.equal(errors(On, materialReturn({ returnQty: 0 }), [bought]).includes('RETURN_QTY_REQUIRED'), false);
  assert.deepStrictEqual(errors(On, materialReturn(), [purchase()]), []);
  assert.ok(errors(On, materialReturn({ returnQty: 1.5 }), [purchase()]).includes('RETURN_QTY_INVALID'));
  const zero = purchase({ qty: 0 });
  assert.ok(errors(On, materialReturn(), [zero]).includes('RETURN_QTY_REQUIRED'));
});

test('T3 flag on: a purchase qty and unit survive toRemote, adoptEntry and sameContent', () => {
  const On = supply.load();
  const local = purchase({
    qty: 16000,
    unit: 'S1BUNIT',
    createdAtDevice: 1,
    deviceId: 'phone',
  });
  /** @type {any} */
  let sent;
  withLedger(On, () => {
    sent = Sync.toRemote(/** @type {any} */ (local));
  });
  assert.equal(sent.qty, 16000);
  assert.equal(sent.unit, 'S1BUNIT');
  assert.equal(Object.hasOwn(sent, 'returnQty'), false);
  const remote = Object.assign({}, sent, { createdAtServer: 50 });
  const stale = Object.assign({}, local, { qty: 1, unit: 'OLD' });
  const adopted = adopt(stale, remote);
  assert.equal(adopted.qty, 16000);
  assert.equal(adopted.unit, 'S1BUNIT');
  assert.equal(adopted.amount, local.amount);
  assert.equal(adopted.description, local.description);
  assert.equal(adopted.id, local.id);
  assert.equal(Status.sameContent(adopted, remote), true);
});

test('T3 a differing qty is not the same content', () => {
  const local = purchase({ qty: 16000, unit: 'S1BUNIT', createdAtDevice: 1, deviceId: 'phone' });
  const remote = Object.assign({}, local, { qty: 15999 });
  assert.equal(Status.sameContent(local, remote), false);
});

test('T3 a differing unit is not the same content', () => {
  const local = purchase({ qty: 16000, unit: 'S1BUNIT', createdAtDevice: 1, deviceId: 'phone' });
  const remote = Object.assign({}, local, { unit: 'OTHER' });
  assert.equal(Status.sameContent(local, remote), false);
});

test('T3 absent qty and absent unit are the same content', () => {
  const local = purchase({ createdAtDevice: 1, deviceId: 'phone' });
  const remote = Object.assign({}, local);
  assert.equal(Status.sameContent(local, remote), true);
  const cleared = adopt(Object.assign({}, local, { qty: 16000, unit: 'S1BUNIT' }), remote);
  assert.equal(cleared.qty, undefined);
  assert.equal(cleared.unit, undefined);
  assert.equal(Status.sameContent(cleared, remote), true);
});

test('T4 flag off: toRemote never emits qty, unit or returnQty', () => {
  assert.equal(L.SUPPLY_ON, false);
  const row = purchase({
    qty: 16000,
    unit: 'S1BUNIT',
    returnQty: 4,
    createdAtDevice: 1,
    deviceId: 'phone',
  });
  const out = Sync.toRemote(/** @type {any} */ (row));
  assert.equal(Object.hasOwn(out, 'qty'), false);
  assert.equal(Object.hasOwn(out, 'unit'), false);
  assert.equal(Object.hasOwn(out, 'returnQty'), false);
  const On = supply.load();
  withLedger(On, () => {
    const sent = Sync.toRemote(/** @type {any} */ (row));
    assert.equal(sent.qty, 16000);
    assert.equal(sent.unit, 'S1BUNIT');
    assert.equal(Object.hasOwn(sent, 'returnQty'), false);
  });
});

test('T5 flag off toRemote keys stay inside shapeOk and flag on qty and unit do not', () => {
  const allowed = new Set(shapeOkKeys());
  assert.equal(allowed.has('amount'), true);
  assert.equal(allowed.has('qty'), false);
  assert.equal(allowed.has('unit'), false);
  assert.equal(allowed.has('returnQty'), false);
  /** @type {Record<string, unknown>[]} */
  const rows = [
    purchase({ createdAtDevice: 1, deviceId: 'phone' }),
    plainEntry('expense'),
    plainEntry('labour'),
    plainEntry('subcontractor', { subcontractId: 'sc-1' }),
    plainEntry('clientPayment'),
    {
      id: 'rev_buy',
      projectId: 'p1',
      direction: 'expense',
      entryType: 'materials',
      amount: 1000,
      currency: 'IQD',
      entryDate: '2026-10-22',
      isReversal: true,
      reversesEntryId: 'buy',
      reversalReason: 'wrong',
      createdAtDevice: 2,
      createdBy: 'u-ameer',
      deviceId: 'phone',
    },
    purchase({ qty: 16000, unit: 'S1BUNIT', returnQty: 4, createdAtDevice: 1, deviceId: 'phone' }),
  ];
  for (const row of rows) {
    const out = Sync.toRemote(/** @type {any} */ (row));
    const outside = Object.keys(out).filter(key => !allowed.has(key));
    assert.deepStrictEqual(outside, []);
  }
  const On = supply.load();
  const bought = purchase({ qty: 16000, unit: 'S1BUNIT', returnQty: 4, createdAtDevice: 1, deviceId: 'phone' });
  withLedger(On, () => {
    const sent = Sync.toRemote(/** @type {any} */ (bought));
    const extra = Object.keys(sent).filter(key => !allowed.has(key)).sort();
    assert.deepStrictEqual(
      extra,
      ['qty', 'unit'],
      'the flag must not flip before the R-1 rules package is deployed (r12:870, S9 order: hosting with the flag off, one screenshot per phone, rules, then the flag flip)',
    );
    assert.equal(Object.hasOwn(sent, 'returnQty'), false);
  });
});

test('T6 toRemote of a row without qty or unit is unchanged for every entry type', () => {
  /** @type {Record<string, unknown>[]} */
  const rows = [
    plainEntry('expense'),
    plainEntry('materials'),
    plainEntry('labour'),
    plainEntry('subcontractor', { subcontractId: 'sc-1' }),
    plainEntry('clientPayment'),
    {
      id: 'rev_buy',
      projectId: 'p1',
      direction: 'expense',
      entryType: 'materials',
      amount: 1000,
      currency: 'IQD',
      entryDate: '2026-10-22',
      description: 'correction',
      isReversal: true,
      reversesEntryId: 'buy',
      reversalReason: 'wrong',
      createdAtDevice: 2,
      createdBy: 'u-ameer',
      deviceId: 'phone',
    },
  ];
  const names = ['expense', 'materials', 'labour', 'subcontractor', 'clientPayment', 'reversal'];
  /**
   * @param {string} label
   */
  function matches(label) {
    rows.forEach((row, i) => {
      const name = /** @type {keyof typeof EXPECTED_REMOTE} */ (names[i]);
      assert.deepStrictEqual(Sync.toRemote(/** @type {any} */ (row)), EXPECTED_REMOTE[name], label + ' ' + name);
    });
  }
  matches('flag off');
  const On = supply.load();
  withLedger(On, () => matches('flag on'));
});
