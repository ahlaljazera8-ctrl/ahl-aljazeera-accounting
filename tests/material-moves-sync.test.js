// S3: materialMoves wiring. Nothing writes. The flag stays off except where a test turns it on.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const Sync = require('../public/sync.js');
const Status = require('../public/sync-status.js');
const supplyLedger = require('./helpers/ledger-supply-on');

const ROOT = path.join(__dirname, '..');
const LEDGER_ID = require.resolve('../public/ledger.js');
const CLIENT = path.join(ROOT, 'public/firebase-client.js');
const SESSION = path.join(ROOT, 'public/session.js');

const OWNER = { role: 'owner', active: true, uid: 'owner-a' };
const SITE = { role: 'site', active: true, uid: 'site-1' };
const INACTIVE = { role: 'owner', active: false, uid: 'owner-off' };
const FIVE = ['parties', 'agreements', 'accountTxns', 'statementApprovals', 'laborReviews'];
const REMOTE_KEYS = [
  'id', 'move', 'agreementId', 'partyId', 'projectId', 'purchaseId', 'enteredPurchaseId',
  'groupId', 'groupSize', 'groupQty', 'qty', 'unit', 'value', 'deduct', 'txnDate', 'note',
  'createdAtDevice', 'createdBy', 'createdByName', 'createdAtServer', 'deviceId', 'reversesId',
  'reversalReason',
];

/** @type {SyncDoc} */
const LOCAL = {
  id: 'mm1',
  docType: 'materialMove',
  move: 'supply',
  agreementId: 'ag1',
  partyId: 'pa1',
  projectId: 'pr1',
  purchaseId: 'e1',
  qty: 16000,
  unit: 'bag',
  value: 333333,
  deduct: false,
  txnDate: '2026-12-08',
  note: 'x',
  createdBy: 'owner-a',
  createdByName: 'أمير',
  createdAtDevice: 1700000000000,
  deviceId: 'phone-a',
  previewValue: 1,
  extra: 1,
};

/** @type {SyncDoc} */
const SERVER = {
  id: 'mm1',
  move: 'supply',
  agreementId: 'ag1',
  partyId: 'pa1',
  projectId: 'pr1',
  purchaseId: 'e1',
  qty: 16000,
  unit: 'bag',
  value: 333334,
  deduct: false,
  txnDate: '2026-12-08',
  note: 'x',
  createdBy: 'owner-a',
  createdByName: 'أمير',
  createdAtDevice: 1700000000000,
  createdAtServer: 1700000000123,
  deviceId: 'phone-b',
};

/** @type {SyncDoc} */
const CO = {
  id: 'co_ag1_bag',
  docType: 'materialMove',
  move: 'closeOut',
  agreementId: 'ag1',
  partyId: 'pa1',
  projectId: 'pr1',
  unit: 'bag',
  suppliedQty: 10,
  returnedQty: 2,
  executedQty: 6,
  wasteQty: 1,
  wastePct: 5,
  allowedQty: 1,
  overQty: 0,
  charge: 'company',
  chargeValue: 0,
  decidedBy: 'owner-a',
  reason: 'r',
  txnDate: '2026-12-08',
  deduct: false,
  createdBy: 'owner-a',
  createdByName: 'أمير',
};

/** @type {SyncDoc} */
const RS = {
  id: 'rs_co_ag1_bag',
  docType: 'materialMove',
  move: 'roundSettle',
  agreementId: 'ag1',
  partyId: 'pa1',
  projectId: 'pr1',
  unit: 'bag',
  closeOutId: 'co_ag1_bag',
  value: 1,
  deduct: false,
  txnDate: '2026-12-08',
  createdBy: 'owner-a',
  createdByName: 'أمير',
};

/**
 * @param {any} exports
 * @param {() => unknown} fn
 */
async function withLedger(exports, fn) {
  const prev = require.cache[LEDGER_ID];
  require.cache[LEDGER_ID] = /** @type {NodeModule} */ ({
    id: LEDGER_ID,
    filename: LEDGER_ID,
    loaded: true,
    exports,
    children: [],
    paths: [],
  });
  try {
    return await fn();
  } finally {
    if (prev) require.cache[LEDGER_ID] = prev;
    else delete require.cache[LEDGER_ID];
  }
}

/** @param {() => unknown} fn */
function withSupply(fn) {
  return withLedger(supplyLedger.load(), fn);
}

/**
 * @param {string} code
 */
function codeErr(code) {
  const err = new Error(code);
  /** @type {any} */ (err).code = code;
  return err;
}

/**
 * @param {SyncDoc[]} docs
 * @param {{ write?: (local: SyncDoc) => unknown, read?: (id: string) => unknown, ids?: string[] }} [opts]
 */
async function runFlush(docs, opts) {
  const box = opts || {};
  /** @type {Record<string, SyncDoc>} */
  const byId = {};
  docs.forEach(doc => { byId[/** @type {string} */ (doc.id)] = doc; });
  /** @type {string[]} */
  const writes = [];
  const result = await Sync.flushOutbox({
    ids: (box.ids || docs.map(doc => /** @type {string} */ (doc.id))).slice(),
    load: id => byId[id] || null,
    write: async local => {
      writes.push(/** @type {string} */ (local.id));
      if (box.write) return box.write(local);
      throw codeErr('permission-denied');
    },
    readDependency: async id => {
      if (box.read) return /** @type {DependencyRead} */ (await box.read(id));
      return { status: 'missing' };
    },
  });
  return { result, writes };
}

/**
 * @param {SyncDoc} doc
 * @returns {SyncDoc}
 */
function withoutType(doc) {
  const copy = Object.assign({}, doc);
  delete copy.docType;
  return copy;
}

/**
 * @param {boolean} supplyOn
 */
function loadClient(supplyOn) {
  /** @type {any} */
  const context = {
    console,
    setTimeout,
    clearTimeout,
    Map,
    Object,
    Array,
    String,
    Number,
    Boolean,
    Promise,
    Error,
    TypeError,
    JSON,
    Date,
    navigator: { onLine: true },
    sessionEpoch: 1,
    syncNotice: '',
    demoRole() { return ''; },
    $(sel) { return { hidden: sel === '#shell', textContent: '' }; },
    render() {},
    paintBell() {},
    holdSession() { return Promise.resolve(); },
    signOutPending() { return ''; },
    clearSignOutPending() {},
    withTimeout(p) { return Promise.resolve(p); },
    MISSING_PROFILE_MSG: 'missing',
    SUSPENDED_MSG: 'suspended',
    SESSION_DEAD_MSG: 'dead',
    location: { href: 'http://127.0.0.1/index.html', search: '' },
    FIREBASE_CONFIG: { apiKey: 'demo', projectId: 'ahl-aljazeera-accounting', authDomain: 'localhost' },
    URL,
    URLSearchParams,
    cache: {},
    K: {
      projects: 'projects', entries: 'entries', outbox: 'outbox', finance: 'projectFinance',
      terms: 'subcontractTerms', subcontracts: 'subcontracts', amendments: 'subcontractAmendments',
      foremen: 'foremen', foremanMoves: 'foremanMoves', parties: 'parties', agreements: 'agreements',
      accountTxns: 'accountTxns', statementApprovals: 'statementApprovals', laborReviews: 'laborReviews',
      materialMoves: 'materialMoves', slotLosers: 'slotLosers', linkRefusals: 'linkRefusals',
      syncErrors: 'syncErrors', sessionUser: 'sessionUser', statusPending: 'statusPending',
      pullWatermark: 'pullWatermark', goneProjectNames: 'goneProjectNames',
    },
  };
  context.window = context;
  context.globalThis = context;
  context.get = (k, d) => {
    const box = context.cache;
    return box[k] === undefined ? d : JSON.parse(JSON.stringify(box[k]));
  };
  context.set = (k, v) => { context.cache[k] = JSON.parse(JSON.stringify(v)); };
  vm.createContext(context);
  for (const file of ['ledger.js', 'sync.js', 'sync-status.js']) {
    vm.runInContext(fs.readFileSync(path.join(ROOT, 'public', file), 'utf8'), context, { filename: file });
  }
  if (supplyOn) context.Ledger.SUPPLY_ON = true;
  const src = fs.readFileSync(CLIENT, 'utf8')
    + '\nthis.__commitAccountFlush = commitAccountFlush;\n'
    + 'this.__cacheSnapshot = cacheSnapshot;\n'
    + 'this.__writeCache = writeCache;\n';
  vm.runInContext(src, context, { filename: 'firebase-client.js' });
  return context;
}

/**
 * @param {any[]} specs
 * @param {{ deny?: Record<string, boolean>, rows?: Record<string, any[]> } | undefined} [opts]
 */
function mods(specs, opts) {
  const deny = opts && opts.deny;
  const rows = opts && opts.rows;
  return {
    initializeApp() { return { name: '[DEFAULT]' }; },
    deleteApp() { return Promise.resolve(); },
    getApps() { return []; },
    authMod: {
      getAuth() { return { authStateReady() { return Promise.resolve(); }, currentUser: null }; },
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
      serverTimestamp() { return { serverTimestamp: true }; },
      doc(_db, col, id) { return { collectionName: col, id: String(id) }; },
      collection(_db, name) { return { collectionName: name }; },
      where(field, op, value) { return { field, op, value }; },
      query(col, ...clauses) { return { collectionName: col.collectionName, clauses }; },
      Timestamp: { fromMillis(n) { return n; } },
      getDoc() { return Promise.resolve({ exists() { return false; }, data() { return null; } }); },
      getDocFromServer(ref) {
        specs.push({ collection: ref.collectionName, id: ref.id });
        if (deny && deny[ref.collectionName]) return Promise.reject({ code: 'permission-denied' });
        return Promise.resolve({ exists() { return false; }, data() { return null; } });
      },
      getDocsFromServer(src) {
        const where = (src.clauses || []).map(clause => [clause.field, clause.op, clause.value]);
        specs.push({ collection: src.collectionName, where });
        if (deny && deny[src.collectionName]) return Promise.reject({ code: 'permission-denied' });
        if (rows && rows[src.collectionName]) return Promise.resolve({ docs: rows[src.collectionName] });
        if (src.collectionName === 'materialMoves') {
          return Promise.resolve({
            docs: [{
              data() {
                return {
                  id: 'mm1', move: 'supply', agreementId: 'ag1', partyId: 'pa1', projectId: 'pr1',
                  purchaseId: 'e1', qty: 16000, unit: 'bag', value: 333334, deduct: false,
                  txnDate: '2026-12-08', createdAtServer: 1700000000123,
                };
              },
            }],
          });
        }
        return Promise.resolve({ docs: [] });
      },
      updateDoc() { return Promise.resolve(); },
      setDoc() { return Promise.resolve(); },
    },
  };
}

test('S3-T1 wiring with the flag off', async () => {
  /** @type {any} */
  const context = { console };
  context.window = context;
  context.globalThis = context;
  vm.createContext(context);
  vm.runInContext(fs.readFileSync(SESSION, 'utf8'), context, { filename: 'session.js' });
  assert.equal(context.K.materialMoves, 'materialMoves');
  assert.equal(Sync.collectionFor(LOCAL), 'materialMoves');
  assert.equal(Sync.usesPutIfMissing('materialMoves'), true);
  assert.deepEqual(Sync.accountReads(OWNER, null).map(spec => spec.collection), FIVE);
  assert.deepEqual(Sync.materialMoveReads(OWNER, null), []);
  let called = false;
  const pulled = await Sync.pullMaterialMoves({
    user: OWNER,
    since: null,
    read: async () => { called = true; return []; },
  });
  assert.equal(pulled, null);
  assert.equal(called, false);
});

test('S3-T2 the pull with the flag on', async () => {
  await withSupply(async () => {
    assert.deepEqual(Sync.accountReads(OWNER, null).map(spec => spec.collection), FIVE);
    assert.equal(Sync.MATERIAL_MARK, 'materialMoves');
    /** @type {ReadSpec[]} */
    const openSpecs = [];
    const open = await Sync.pullMaterialMoves({
      user: OWNER,
      since: null,
      read: async spec => {
        openSpecs.push(spec);
        return [
          { id: 'a', createdAtServer: 10 },
          { id: 'b', createdAtServer: 30 },
          { id: 'c', createdAtServer: 20 },
        ];
      },
    });
    assert.deepEqual(openSpecs, [{ collection: 'materialMoves', where: [] }]);
    assert.ok(open);
    assert.equal(open.materialMoves.length, 3);
    assert.equal(open.materialMoves.every(row => row.docType === 'materialMove'), true);
    assert.equal(open.watermark, 30);
    /** @type {ReadSpec[]} */
    const laterSpecs = [];
    const later = await Sync.pullMaterialMoves({
      user: OWNER,
      since: 1700000000000,
      read: async spec => { laterSpecs.push(spec); return []; },
    });
    assert.deepEqual(laterSpecs, [{ collection: 'materialMoves', where: [['createdAtServer', '>=', 1700000000000]] }]);
    assert.ok(later);
    assert.deepEqual(later.materialMoves, []);
    assert.equal(later.watermark, 1700000000000);
    for (const user of [SITE, INACTIVE]) {
      let called = false;
      const pulled = await Sync.pullMaterialMoves({
        user,
        since: null,
        read: async () => { called = true; return []; },
      });
      assert.equal(pulled, null);
      assert.equal(called, false);
      assert.deepEqual(Sync.materialMoveReads(user, null), []);
    }
  });
});

test('S3-T3 toRemote', () => {
  const sent = Sync.toRemote(LOCAL);
  assert.deepEqual(Object.keys(sent).sort(), [
    'agreementId', 'createdAtDevice', 'createdBy', 'createdByName', 'deduct', 'deviceId',
    'id', 'move', 'note', 'partyId', 'projectId', 'purchaseId', 'qty', 'txnDate', 'unit', 'value',
  ]);
  assert.equal(sent.docType, undefined);
  assert.equal(sent.previewValue, undefined);
  assert.equal(sent.extra, undefined);
  const withServer = Sync.toRemote(Object.assign({}, LOCAL, { createdAtServer: 1700000000123 }));
  assert.equal(Object.keys(withServer).length, 17);
  assert.equal(withServer.createdAtServer, 1700000000123);
  /** @type {SyncDoc} */
  const full = {
    id: 'mm1', docType: 'materialMove', move: 'return', agreementId: 'ag1', partyId: 'pa1',
    projectId: 'pr1', purchaseId: 'e1', enteredPurchaseId: 'e0', groupId: 'g', groupSize: 2,
    groupQty: 5, qty: 1, unit: 'bag', value: 1, deduct: true, txnDate: '2026-12-08', note: 'n',
    createdAtDevice: 1, createdBy: 'owner-a', createdByName: 'أمير', createdAtServer: 2,
    deviceId: 'phone-a', reversesId: 'mm0', reversalReason: 'r', previewValue: 9, extra: 1,
  };
  const remote = Sync.toRemote(full);
  assert.deepEqual(Object.keys(remote).sort(), REMOTE_KEYS.slice().sort());
  assert.equal(remote.docType, undefined);
  assert.equal(remote.previewValue, undefined);
  assert.equal(remote.extra, undefined);
});

test('S3-T4 queue gate and lookups', async () => {
  assert.equal(Sync.queueRefusal(LOCAL), 'docType');
  assert.equal(Sync.localDoc('mm1', { materialMoves: [LOCAL] }).id, 'mm1');
  await withSupply(() => {
    assert.equal(Sync.queueRefusal(LOCAL), null);
    assert.equal(Sync.queueRefusal(/** @type {SyncDoc} */ ({ docType: /** @type {SyncDoc['docType']} */ ('nope'), id: 'x' })), 'docType');
  });
});

test('S3-T5 project delete', () => {
  const moves = [
    { id: 'm-a', projectId: 'pa', docType: /** @type {const} */ ('materialMove') },
    { id: 'm-b', projectId: 'pb', docType: /** @type {const} */ ('materialMove') },
  ];
  const store = {
    materialMoves: moves,
    outbox: ['m-a'],
    syncErrors: { 'm-a': 'رُفض الإرسال' },
  };
  const dropped = Sync.dropProjectLocal(store, 'pa', { dropPending: true });
  assert.deepEqual(dropped.materialMoves.map(row => row.id), ['m-b']);
  assert.deepEqual(dropped.outbox, []);
  assert.equal(dropped.syncErrors['m-a'], undefined);
  const kept = Sync.dropProjectLocal(store, 'pa', { dropPending: false });
  assert.deepEqual(kept.materialMoves.map(row => row.id), ['m-a', 'm-b']);
  assert.deepEqual(kept.outbox, ['m-a']);
  assert.equal(kept.syncErrors['m-a'], 'رُفض الإرسال');
  const none = Sync.dropProjectLocal(store, 'pz', { dropPending: true });
  assert.deepEqual(none.materialMoves.map(row => row.id), ['m-a', 'm-b']);
  assert.deepEqual(none.outbox, ['m-a']);
  assert.equal(none.syncErrors['m-a'], 'رُفض الإرسال');
});

test('S3-T6 L8 value-only difference is adopted', async () => {
  assert.equal(Status.sameContent(LOCAL, SERVER), true);
  const { result } = await runFlush([LOCAL], { read: () => ({ status: 'found', doc: SERVER }) });
  assert.equal(result.failed.length, 0);
  assert.equal(result.synced.includes('mm1'), true);
  assert.equal(result.adopted.length, 1);
  assert.equal(result.adopted[0].id, 'mm1');
  assert.equal(result.adopted[0].remote.value, 333334);
  assert.equal(result.adopted[0].remote.createdAtServer, 1700000000123);
});

test('S3-T7 L9 a compared key that differs is a conflict', async () => {
  assert.equal(Status.sameContent(LOCAL, SERVER), true);
  assert.equal(Status.sameContent(LOCAL, null), false);
  assert.equal(Status.sameContent(LOCAL, undefined), false);
  /** @type {[string, unknown][]} */
  const diffs = [
    ['move', 'return'],
    ['agreementId', 'ag2'],
    ['partyId', 'pa2'],
    ['projectId', 'pr2'],
    ['purchaseId', 'e2'],
    ['enteredPurchaseId', 'e3'],
    ['groupId', 'g'],
    ['groupSize', 2],
    ['groupQty', 5],
    ['qty', 16001],
    ['unit', 'kg'],
    ['deduct', true],
    ['txnDate', '2026-12-09'],
    ['note', 'y'],
    ['createdBy', 'owner-b'],
    ['createdByName', 'ب'],
    ['reversesId', 'mm0'],
    ['reversalReason', 'r'],
  ];
  diffs.forEach(pair => {
    const remote = Object.assign({}, SERVER, { [pair[0]]: pair[1] });
    assert.equal(Status.sameContent(LOCAL, remote), false, String(pair[0]));
  });
  assert.equal(Status.sameContent(LOCAL, Object.assign({}, SERVER, { createdAtDevice: 1, deviceId: 'other' })), true);
  const clash = await runFlush([LOCAL], {
    read: () => ({ status: 'found', doc: Object.assign({}, SERVER, { qty: 16001 }) }),
  });
  assert.equal(clash.result.synced.includes('mm1'), false);
  assert.equal(clash.result.failed.length, 1);
  assert.equal(clash.result.failed[0].message, Status.CONFLICT);
});

test('S3-T8 L9b closeOut and roundSettle compare every field', () => {
  assert.equal(Status.sameContent(CO, withoutType(CO)), true);
  assert.equal(Status.sameContent(CO, Object.assign(withoutType(CO), { chargeValue: 1 })), false);
  assert.equal(Status.sameContent(CO, Object.assign(withoutType(CO), { suppliedQty: 11 })), false);
  assert.equal(Status.sameContent(CO, Object.assign(withoutType(CO), { executedQty: 7 })), false);
  assert.equal(Status.sameContent(CO, Object.assign(withoutType(CO), { wastePct: 6 })), false);
  assert.equal(Status.sameContent(CO, Object.assign(withoutType(CO), { reason: 'z' })), false);
  assert.equal(Status.sameContent(RS, withoutType(RS)), true);
  assert.equal(Status.sameContent(RS, Object.assign(withoutType(RS), { value: 2 })), false);
  const other = Object.assign({}, LOCAL, { move: 'other' });
  assert.equal(Status.sameContent(other, withoutType(other)), false);
  const bare = Object.assign({}, LOCAL);
  delete bare.move;
  assert.equal(Status.sameContent(bare, withoutType(bare)), false);
  const revCo = Object.assign({}, CO, { id: 'rev_co_ag1_bag', reversesId: 'co_ag1_bag', reversalReason: 'x' });
  assert.equal(Status.sameContent(revCo, withoutType(revCo)), true);
  assert.equal(Status.sameContent(revCo, Object.assign(withoutType(revCo), { reversalReason: 'y' })), false);
  assert.equal(Status.sameContent(revCo, Object.assign(withoutType(revCo), { reversesId: 'other' })), false);
  const revRs = Object.assign({}, RS, { id: 'rev_rs_co_ag1_bag', reversesId: 'rs_co_ag1_bag', reversalReason: 'x' });
  assert.equal(Status.sameContent(revRs, withoutType(revRs)), true);
  assert.equal(Status.sameContent(revRs, Object.assign(withoutType(revRs), { reversalReason: 'y' })), false);
  assert.equal(Status.sameContent(revRs, Object.assign(withoutType(revRs), { reversesId: 'other' })), false);
});

test('S3-T9 a reversal waits for its original', async () => {
  await withSupply(async () => {
    const rev = Object.assign({}, LOCAL, { id: 'rev_mm1', reversesId: 'mm1', reversalReason: 'x' });
    const first = await runFlush([LOCAL, rev], {
      write: async local => { if (local.id === 'mm1') throw codeErr('unavailable'); },
    });
    assert.equal(first.result.failed.length, 0);
    assert.equal(first.result.kept.includes('mm1'), true);
    assert.equal(first.result.kept.includes('rev_mm1'), true);
    assert.equal(first.writes.includes('rev_mm1'), false);
    const second = await runFlush([LOCAL, rev], { write: async () => {} });
    assert.deepEqual(second.result.synced, ['mm1', 'rev_mm1']);
    assert.deepEqual(second.writes, ['mm1', 'rev_mm1']);
  });
});

test('S3-T10 client cache, pull, and preview', async () => {
  const off = loadClient(false);
  off.set(off.K.materialMoves, [LOCAL]);
  const snap = off.__cacheSnapshot();
  assert.equal(snap.materialMoves[0].id, 'mm1');
  assert.equal(snap.materialMoves[0].previewValue, 1);
  off.set(off.K.materialMoves, []);
  off.__writeCache(snap);
  assert.equal(off.get(off.K.materialMoves, [])[0].id, 'mm1');
  assert.equal(off.get(off.K.materialMoves, [])[0].value, 333333);

  const on = loadClient(true);
  /** @type {any[]} */
  const onReads = [];
  on.set(on.K.pullWatermark, { accounts: 111 });
  on.set(on.K.materialMoves, []);
  on.set(on.K.outbox, []);
  const fb = await on.createFirebaseClient(mods(onReads), on.fbGeneration);
  await fb.pull(OWNER);
  const moves = on.get(on.K.materialMoves, []);
  assert.equal(moves.length, 1);
  assert.equal(moves[0].id, 'mm1');
  assert.equal(moves[0].docType, 'materialMove');
  assert.equal(moves[0].value, 333334);
  const mark = on.get(on.K.pullWatermark, {});
  assert.equal(mark.materialMoves, 1700000000123);
  assert.equal(mark.accounts, 111);
  const moveRead = onReads.filter(spec => spec.collection === 'materialMoves');
  assert.equal(moveRead.length, 1);
  assert.deepEqual(moveRead[0].where, []);

  const quiet = loadClient(false);
  /** @type {any[]} */
  const offReads = [];
  quiet.set(quiet.K.pullWatermark, { accounts: 111 });
  quiet.set(quiet.K.outbox, []);
  const quietFb = await quiet.createFirebaseClient(mods(offReads), quiet.fbGeneration);
  await quietFb.pull(OWNER);
  const quietMark = quiet.get(quiet.K.pullWatermark, {});
  assert.equal(Object.prototype.hasOwnProperty.call(quietMark, 'materialMoves'), false);
  assert.equal(offReads.some(spec => spec.collection === 'materialMoves'), false);
  assert.equal(quietMark.accounts, 111);

  const adopted = loadClient(false);
  adopted.set(adopted.K.materialMoves, [LOCAL]);
  adopted.__commitAccountFlush({ adopted: [{ id: 'mm1', remote: SERVER }] });
  const row = adopted.get(adopted.K.materialMoves, [])[0];
  assert.equal(row.value, 333334);
  assert.equal(row.createdAtServer, 1700000000123);
  assert.equal(row.previewValue, 333333);
  adopted.set(adopted.K.materialMoves, [LOCAL]);
  adopted.__commitAccountFlush({
    adopted: [{ id: 'mm1', remote: Object.assign({}, SERVER, { value: 333333 }) }],
  });
  const same = adopted.get(adopted.K.materialMoves, [])[0];
  assert.equal(same.value, 333333);
  assert.equal(Object.prototype.hasOwnProperty.call(same, 'previewValue'), false);
});

test('S3b-T8 a denied materialMoves read is last, after accounts, terms, and gone projects', async () => {
  await withSupply(async () => {
    const on = loadClient(true);
    /** @type {any[]} */
    const reads = [];
    on.set(on.K.projects, [{ id: 'gone1', name: 'G', currency: 'IQD', createdAtServer: 10 }]);
    on.set(on.K.materialMoves, [{ id: 'kept' }]);
    on.set(on.K.pullWatermark, { accounts: 7 });
    on.set(on.K.outbox, []);
    on.deleteRemovedLocalIds = () => Promise.resolve();
    const fb = await on.createFirebaseClient(mods(reads, {
      deny: { materialMoves: true },
      rows: {
        parties: [{
          data() {
            return { id: 'pa1', name: 'K', createdBy: 'owner-a', deviceId: 'd', createdAtServer: 50 };
          },
        }],
        subcontracts: [{
          data() {
            return {
              id: 'sc1', projectId: 'pr1', name: 'n', work: '', agreedOn: '2026-12-01',
              createdBy: 'owner-a', createdAtServer: 40,
            };
          },
        }],
      },
    }), on.fbGeneration);
    await assert.rejects(() => fb.pull(OWNER), (/** @type {{ code?: string }} */ err) => err.code === 'permission-denied');
    const names = reads.map(spec => spec.collection);
    assert.equal(names[names.length - 1], 'materialMoves');
    assert.equal(names.filter(name => name === 'materialMoves').length, 1);
    assert.ok(names.indexOf('parties') >= 0 && names.indexOf('parties') < names.length - 1);
    const termsAt = names.indexOf('subcontractTerms');
    const goneAt = names.lastIndexOf('projects');
    assert.ok(termsAt >= 0 && termsAt < names.length - 1);
    assert.equal(reads[termsAt].id, 'sc1');
    assert.ok(goneAt > termsAt && goneAt < names.length - 1);
    assert.equal(reads[goneAt].id, 'gone1');
    assert.equal(on.get(on.K.projects, []).some(row => row && row.id === 'gone1'), false);
    assert.equal(on.get(on.K.parties, []).length, 1);
    assert.equal(on.get(on.K.parties, [])[0].id, 'pa1');
    assert.deepEqual(on.get(on.K.materialMoves, []), [{ id: 'kept' }]);
    const mark = on.get(on.K.pullWatermark, {});
    assert.equal(Object.prototype.hasOwnProperty.call(mark, 'materialMoves'), false);
    assert.equal(mark.accounts, 50);
  });
});

test('S3b-T9 deduct is strict on a supply, a closeOut, and a roundSettle', () => {
  assert.equal(Status.sameContent(LOCAL, Object.assign(withoutType(LOCAL), { deduct: false })), true);
  for (const bad of ['false', 0, null, undefined]) {
    const remote = withoutType(LOCAL);
    if (bad === undefined) delete remote.deduct;
    else /** @type {Record<string, unknown>} */ (/** @type {unknown} */ (remote)).deduct = bad;
    assert.equal(Status.sameContent(LOCAL, remote), false);
  }
  const yes = Object.assign({}, LOCAL, { deduct: true });
  assert.equal(Status.sameContent(yes, Object.assign(withoutType(yes), { deduct: 'true' })), false);
  assert.equal(Status.sameContent(yes, Object.assign(withoutType(yes), { deduct: 1 })), false);
  for (const row of [CO, RS]) {
    assert.equal(Status.sameContent(row, Object.assign(withoutType(row), { deduct: false })), true);
    assert.equal(Status.sameContent(row, Object.assign(withoutType(row), { deduct: 'false' })), false);
    assert.equal(Status.sameContent(row, Object.assign(withoutType(row), { deduct: 0 })), false);
    const missing = withoutType(row);
    delete missing.deduct;
    assert.equal(Status.sameContent(row, missing), false);
    assert.equal(Status.sameContent(row, Object.assign(withoutType(row), { deduct: null })), false);
    const on = Object.assign({}, row, { deduct: true });
    assert.equal(Status.sameContent(on, Object.assign(withoutType(on), { deduct: 'true' })), false);
    assert.equal(Status.sameContent(on, Object.assign(withoutType(on), { deduct: 1 })), false);
  }
});
