// S3b client against the emulator. Real sync.js, sync-status.js and firebase-client.js.
// The group reversal is one rules batch: the twin writes one row per transaction,
// and a group reversal needs its siblings in that same batch (N-R8-2). The group flush is S6.
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const test = require('node:test');
const assert = require('node:assert/strict');
const { initializeTestEnvironment, assertFails, assertSucceeds } = require('@firebase/rules-unit-testing');
const {
  doc, getDoc, setDoc, writeBatch, serverTimestamp, runTransaction,
  getDocFromServer, getDocsFromServer, collection, query, where, Timestamp,
} = require('firebase/firestore');

const PROJECT_ID = 'demo-material-moves-cap';
const RULES = fs.readFileSync(path.join(__dirname, '../../firestore.rules'), 'utf8');
const PUBLIC = path.join(__dirname, '../../public');
const SUPPLY_OFF = 'const SUPPLY_ON = false;';

function localHost(name) {
  const raw = process.env[name];
  if (!raw || !/^(127\.0\.0\.1|localhost):\d+$/.test(raw)) {
    throw new Error(name + ' must be a local emulator. Got: ' + raw);
  }
  const [host, port] = raw.split(':');
  return { host, port: Number(port) };
}

/** @param {number} x @param {number} amount @param {number} qty */
function h0(x, amount, qty) {
  return Number((2n * BigInt(x) * BigInt(amount) + BigInt(qty)) / (2n * BigInt(qty)));
}

let testEnv;
let chain = Promise.resolve();
/** @type {Map<string, any>} */
const contexts = new Map();

/**
 * @param {string} name
 * @param {() => Promise<void>} fn
 */
function testSeq(name, fn) {
  test(name, { timeout: 90000 }, async () => {
    const prev = chain;
    /** @type {() => void} */
    let release = () => {};
    chain = new Promise(resolve => { release = resolve; });
    await prev;
    try { await fn(); }
    finally { release(); }
  });
}

test.before(async () => {
  const host = localHost('FIRESTORE_EMULATOR_HOST');
  testEnv = await initializeTestEnvironment({
    projectId: PROJECT_ID,
    firestore: { rules: RULES, host: host.host, port: host.port },
  });
});

test.after(async () => {
  const closing = [];
  for (const firestore of contexts.values()) {
    const app = /** @type {{ app?: { delete?: () => Promise<void> } }} */ (firestore).app;
    if (app && typeof app.delete === 'function') closing.push(Promise.resolve(app.delete()).catch(() => {}));
  }
  contexts.clear();
  await Promise.all(closing);
  if (testEnv) {
    await testEnv.clearFirestore();
    await testEnv.cleanup();
  }
});

/** @param {string} uid */
function db(uid) {
  const cached = contexts.get(uid);
  if (cached) return cached;
  const firestore = testEnv.authenticatedContext(uid).firestore();
  contexts.set(uid, firestore);
  return firestore;
}

/**
 * @param {unknown} value
 * @returns {any}
 */
function hostify(value) {
  if (value == null || typeof value !== 'object') return value;
  if (/** @type {{ _methodName?: string }} */ (value)._methodName === 'serverTimestamp') return serverTimestamp();
  if (Array.isArray(value)) return value.map(hostify);
  /** @type {Record<string, unknown>} */
  const out = {};
  Object.keys(value).forEach(key => { out[key] = hostify(/** @type {Record<string, unknown>} */ (value)[key]); });
  return out;
}

async function reseed() {
  await testEnv.clearFirestore();
  contexts.clear();
  await testEnv.withSecurityRulesDisabled(async ctx => {
    const d = ctx.firestore();
    await setDoc(doc(d, 'users', 'owner-1'), {
      role: 'owner', active: true, displayName: 'Owner', assignedProjectIds: [],
    });
    await setDoc(doc(d, 'users', 'owner-2'), {
      role: 'owner', active: true, displayName: 'Owner Two', assignedProjectIds: [],
    });
    await setDoc(doc(d, 'users', 'site-1'), {
      role: 'site', active: true, displayName: 'Site', assignedProjectIds: ['pr1'],
    });
    await setDoc(doc(d, 'projects', 'pr1'), {
      id: 'pr1', name: 'pr1', clientName: 'C', location: 'L', currency: 'IQD', status: 'active',
      createdAtDevice: 1, createdAtServer: new Date(), createdBy: 'owner-1', deviceId: 'admin',
    });
    await setDoc(doc(d, 'agreements', 'a1'), {
      id: 'a1', partyId: 'p1', projectId: 'pr1', method: 'unit', currency: 'IQD', createdBy: 'owner-1',
      materials: 'laborOnly',
    });
    const buys = {
      e1: { amount: 1000000, qty: 3000 },
      e2: { amount: 500000, qty: 100 },
      e3: { amount: 90000, qty: 30 },
    };
    for (const id of Object.keys(buys)) {
      const spec = buys[id];
      await setDoc(doc(d, 'ledgerEntries', id), {
        id, entryType: 'materials', direction: 'expense', isReversal: false,
        projectId: 'pr1', currency: 'IQD', amount: spec.amount, qty: spec.qty, unit: 'bag',
        createdBy: 'site-1', entryDate: '2026-12-08', createdAtDevice: 1, deviceId: 'd1',
        createdAtServer: new Date(),
      });
    }
  });
}

/**
 * @param {string} uid
 * @param {{ supplyOn?: boolean }} [opts]
 */
function client(uid, opts) {
  const context = {
    console, setTimeout, clearTimeout, Map, Set, Object, Array, String, Number, Promise, Error, TypeError, URL, URLSearchParams,
    navigator: { onLine: true }, sessionEpoch: 1, syncNotice: '',
    demoRole() { return ''; },
    $(sel) { return { hidden: sel === '#shell', textContent: '' }; },
    render() {}, paintBell() {}, holdSession() { return Promise.resolve(); },
    signOutPending() { return ''; }, clearSignOutPending() {},
    withTimeout(p) { return Promise.resolve(p); },
    deleteRemovedLocalIds() { return Promise.resolve(); },
    MISSING_PROFILE_MSG: 'missing', SUSPENDED_MSG: 'suspended', SESSION_DEAD_MSG: 'dead',
    cache: {},
    K: {
      projects: 'projects', entries: 'entries', outbox: 'outbox', finance: 'projectFinance',
      terms: 'subcontractTerms', subcontracts: 'subcontracts', amendments: 'subcontractAmendments',
      foremen: 'foremen', foremanMoves: 'foremanMoves', parties: 'parties', agreements: 'agreements',
      accountTxns: 'accountTxns', statementApprovals: 'statementApprovals', laborReviews: 'laborReviews',
      materialMoves: 'materialMoves', syncErrors: 'syncErrors', slotLosers: 'slotLosers', linkRefusals: 'linkRefusals',
      sessionUser: 'sessionUser', statusPending: 'statusPending', pullWatermark: 'pullWatermark',
      goneProjectNames: 'goneProjectNames',
    },
  };
  context.window = context;
  context.globalThis = context;
  context.location = { href: 'http://127.0.0.1/index.html', search: '' };
  context.FIREBASE_CONFIG = { apiKey: 'demo', projectId: PROJECT_ID, authDomain: 'localhost' };
  context.get = (k, d) => (context.cache[k] === undefined ? d : JSON.parse(JSON.stringify(context.cache[k])));
  context.set = (k, v) => { context.cache[k] = JSON.parse(JSON.stringify(v)); };
  vm.createContext(context);
  let ledger = fs.readFileSync(path.join(PUBLIC, 'ledger.js'), 'utf8');
  if (opts && opts.supplyOn) {
    if (ledger.split(SUPPLY_OFF).length !== 2) throw new Error('SUPPLY_ON literal missing or not once');
    ledger = ledger.replace(SUPPLY_OFF, 'const SUPPLY_ON = true;');
  }
  vm.runInContext(ledger, context, { filename: 'ledger.js' });
  for (const file of ['sync.js', 'sync-status.js', 'firebase-client.js']) {
    vm.runInContext(fs.readFileSync(path.join(PUBLIC, file), 'utf8'), context, { filename: file });
  }
  return context;
}

/**
 * @param {string} uid
 * @param {any} context
 */
async function openClient(uid, context) {
  const firestore = db(uid);
  const fsMod = {
    memoryLocalCache() { return {}; },
    initializeFirestore() { return firestore; },
    getFirestore() { return firestore; },
    connectFirestoreEmulator() {},
    clearIndexedDbPersistence() { return Promise.resolve(); },
    terminate() { return Promise.resolve(); },
    serverTimestamp, doc, getDoc, getDocFromServer, getDocsFromServer, collection, query, where,
    Timestamp, updateDoc() { return Promise.resolve(); },
    setDoc(ref, data) { return setDoc(ref, hostify(data)); },
    writeBatch, 
    runTransaction(database, update) {
      return runTransaction(database, async tx => {
        await update({
          get(ref) { return tx.get(ref); },
          set(ref, data) { return tx.set(ref, hostify(data)); },
        });
      });
    },
  };
  const real = await context.createFirebaseClient({
    initializeApp() { return { name: 'move-' + uid }; },
    deleteApp() { return Promise.resolve(); },
    getApps() { return []; },
    authMod: {
      getAuth() { return { authStateReady() { return Promise.resolve(); }, currentUser: { uid } }; },
      connectAuthEmulator() {},
      signOut() { return Promise.resolve(); },
    },
    fsMod,
  }, context.fbGeneration);
  if (!real || !real.writeLocal) throw new Error('writer was not created');
  return real;
}

/**
 * @param {string} id
 * @param {Record<string, unknown>} [over]
 */
function localMove(id, over) {
  return Object.assign({
    id, docType: 'materialMove', move: 'supply',
    agreementId: 'a1', partyId: 'p1', projectId: 'pr1', purchaseId: 'e1',
    qty: 1000, unit: 'bag', value: 333332, deduct: false, txnDate: '2026-12-08',
    createdAtDevice: 1, createdBy: 'owner-1', createdByName: 'Owner', deviceId: 'phone',
  }, over || {});
}

/**
 * @param {any} context
 * @param {any} fb
 * @param {string} uid
 * @param {Record<string, unknown>} local
 */
async function flushMove(context, fb, uid, local) {
  context.set(context.K.materialMoves, [local]);
  const result = await context.Sync.flushOutbox({
    ids: [local.id],
    load: () => local,
    write: (/** @type {Record<string, unknown>} */ row) => fb.writeLocal(row),
    readServer: async (/** @type {{ id: string }} */ row) => {
      const snap = await getDoc(doc(db(uid), 'materialMoves', row.id));
      return snap.exists() ? snap.data() : null;
    },
    readDependency: async (/** @type {string} */ id) => {
      const snap = await getDoc(doc(db(uid), 'materialMoves', id));
      return snap.exists() ? { status: 'found', doc: snap.data() } : { status: 'missing' };
    },
  });
  context.commitAccountFlush(result);
  return result;
}

testSeq('S3b-C1 a supply through writeLocal stores the server value and keeps the preview', async () => {
  await reseed();
  const context = client('owner-1');
  const fb = await openClient('owner-1', context);
  const local = localMove('mm1');
  const result = await flushMove(context, fb, 'owner-1', local);
  assert.equal(result.adopted.length, 1);
  assert.equal(result.failed.length, 0);
  const row = await getDoc(doc(db('owner-1'), 'materialMoves', 'mm1'));
  const cap = await getDoc(doc(db('owner-1'), 'purchaseCaps', 'e1'));
  assert.equal(row.data().value, 333333);
  assert.equal(cap.data().outQty, 1000);
  const stored = context.get(context.K.materialMoves, []).find(/** @param {any} item */ item => item.id === 'mm1');
  assert.equal(stored.value, 333333);
  assert.equal(stored.previewValue, 333332);
});

testSeq('S3b-C2 an over-supply is refused and the flush uses the generic rejection', async () => {
  await reseed();
  const context = client('owner-1');
  const fb = await openClient('owner-1', context);
  const local = localMove('mmOver', { qty: 3001, value: 1 });
  await assert.rejects(() => fb.writeLocal(local), (/** @type {any} */ err) => {
    assert.equal(err.client, true);
    assert.equal(err.moveRefused, 'over');
    assert.equal(err.capOver, undefined);
    return true;
  });
  const result = await flushMove(context, fb, 'owner-1', local);
  assert.equal(result.failed.length, 1);
  assert.equal(result.failed[0].message, context.SyncStatus.REJECTED);
  const row = await getDoc(doc(db('owner-1'), 'materialMoves', 'mmOver'));
  const cap = await getDoc(doc(db('owner-1'), 'purchaseCaps', 'e1'));
  assert.equal(row.exists(), false);
  assert.equal(cap.exists(), false);
});

testSeq('S3b-C3 two phones share one counter', async () => {
  await reseed();
  const tightA = client('owner-1');
  const tightB = client('owner-1');
  const phoneA = await openClient('owner-1', tightA);
  const phoneB = await openClient('owner-1', tightB);
  const left = localMove('tA', { qty: 2000, value: 1 });
  const right = localMove('tB', { qty: 1500, value: 1 });
  const raced = await Promise.allSettled([phoneA.writeLocal(left), phoneB.writeLocal(right)]);
  const won = raced.filter(item => item.status === 'fulfilled');
  const lost = raced.filter(item => item.status === 'rejected');
  assert.equal(won.length, 1);
  assert.equal(lost.length, 1);
  assert.equal(/** @type {any} */ (lost[0]).reason.moveRefused, 'over');
  assert.equal(/** @type {any} */ (lost[0]).reason.client, true);
  const cap = await getDoc(doc(db('owner-1'), 'purchaseCaps', 'e1'));
  assert.ok(cap.data().outQty === 2000 || cap.data().outQty === 1500);
  const loserId = left.qty === 2000 && cap.data().outQty === 2000 ? 'tB' : 'tA';
  assert.equal((await getDoc(doc(db('owner-1'), 'materialMoves', loserId))).exists(), false);

  await reseed();
  const wideA = client('owner-1');
  const wideB = client('owner-1');
  const againA = await openClient('owner-1', wideA);
  const againB = await openClient('owner-1', wideB);
  const first = localMove('wA', { value: 1 });
  const second = localMove('wB', { value: 1 });
  await Promise.all([againA.writeLocal(first), againB.writeLocal(second)]);
  const a = await getDoc(doc(db('owner-1'), 'materialMoves', 'wA'));
  const b = await getDoc(doc(db('owner-1'), 'materialMoves', 'wB'));
  const values = [a.data().value, b.data().value].sort((x, y) => x - y);
  assert.deepEqual(values, [333333, 333334]);
  const both = await getDoc(doc(db('owner-1'), 'purchaseCaps', 'e1'));
  assert.equal(both.data().outQty, 2000);
  assert.equal(both.data().A0, 1000000);
  assert.equal(both.data().N0, 3000);
});

testSeq('S3b-C4 a return mirrors the value and a return above outQty is refused', async () => {
  await reseed();
  const context = client('owner-1');
  const fb = await openClient('owner-1', context);
  await fb.writeLocal(localMove('sup1', { value: 1 }));
  await fb.writeLocal(localMove('ret1', { move: 'return', qty: 1000, value: 1 }));
  const ret = await getDoc(doc(db('owner-1'), 'materialMoves', 'ret1'));
  const cap = await getDoc(doc(db('owner-1'), 'purchaseCaps', 'e1'));
  assert.equal(ret.data().value, h0(1000, 1000000, 3000) - h0(0, 1000000, 3000));
  assert.equal(cap.data().outQty, 0);
  await assert.rejects(
    () => fb.writeLocal(localMove('ret2', { move: 'return', qty: 1, value: 1 })),
    (/** @type {any} */ err) => err.moveRefused === 'out' && err.client === true,
  );
  assert.equal((await getDoc(doc(db('owner-1'), 'materialMoves', 'ret2'))).exists(), false);
});

testSeq('S3b-C5 a supply reversal copies the server value and a second reversal already exists', async () => {
  await reseed();
  const context = client('owner-1');
  const fb = await openClient('owner-1', context);
  await fb.writeLocal(localMove('supR', { value: 1 }));
  const original = (await getDoc(doc(db('owner-1'), 'materialMoves', 'supR'))).data();
  await fb.writeLocal(localMove('rev_supR', {
    move: 'supply', qty: 1000, value: 1, reversesId: 'supR', reversalReason: 'cancel',
  }));
  const rev = await getDoc(doc(db('owner-1'), 'materialMoves', 'rev_supR'));
  const cap = await getDoc(doc(db('owner-1'), 'purchaseCaps', 'e1'));
  assert.equal(rev.data().value, original.value);
  assert.equal(rev.data().value, 333333);
  assert.equal(cap.data().outQty, 0);
  await assert.rejects(
    () => fb.writeLocal(localMove('rev_supR', {
      move: 'supply', qty: 1000, value: 333333, reversesId: 'supR', reversalReason: 'cancel',
    })),
    (/** @type {any} */ err) => err.code === 'already-exists',
  );
});

testSeq('S3b-C6 a re-send after a lost acknowledgement is adopted', async () => {
  await reseed();
  const context = client('owner-1');
  const fb = await openClient('owner-1', context);
  const local = localMove('mmLost', { value: 111 });
  await fb.writeLocal(local);
  const result = await flushMove(context, fb, 'owner-1', local);
  assert.equal(result.failed.length, 0);
  assert.equal(result.adopted.length, 1);
  assert.equal((await getDoc(doc(db('owner-1'), 'materialMoves', 'mmLost'))).data().value, 333333);
  const stored = context.get(context.K.materialMoves, []).find(/** @param {any} item */ item => item.id === 'mmLost');
  assert.equal(stored.value, 333333);
  assert.equal(stored.previewValue, 111);
});

testSeq('S3b-C7 a supply on a reversed purchase is refused and a direct write is denied', async () => {
  await reseed();
  await testEnv.withSecurityRulesDisabled(async ctx => {
    await setDoc(doc(ctx.firestore(), 'ledgerEntries', 'rev_e1'), {
      id: 'rev_e1', entryType: 'materials', direction: 'expense', isReversal: true,
      reversesEntryId: 'e1', reversalReason: 'cancel', projectId: 'pr1', currency: 'IQD', amount: 1000000,
      createdBy: 'owner-1', entryDate: '2026-12-08', createdAtDevice: 1, deviceId: 'd1', createdAtServer: new Date(),
    });
  });
  const context = client('owner-1');
  const fb = await openClient('owner-1', context);
  const local = localMove('mmDead');
  await assert.rejects(() => fb.writeLocal(local), (/** @type {any} */ err) => err.moveRefused === 'dead' && err.client === true);
  await assertFails(setDoc(doc(db('owner-1'), 'materialMoves', 'mmDead'), {
    id: 'mmDead', move: 'supply', agreementId: 'a1', partyId: 'p1', projectId: 'pr1', purchaseId: 'e1',
    qty: 1000, unit: 'bag', value: 333333, deduct: false, txnDate: '2026-12-08',
    createdAtDevice: 1, createdBy: 'owner-1', createdByName: 'Owner', createdAtServer: serverTimestamp(), deviceId: 'phone',
  }));
  assert.equal((await getDoc(doc(db('owner-1'), 'materialMoves', 'mmDead'))).exists(), false);
});

testSeq('S3b-C8 a second owner device pulls the server value and sets the watermark', async () => {
  await reseed();
  const writer = client('owner-1', { supplyOn: true });
  const fb = await openClient('owner-1', writer);
  await fb.writeLocal(localMove('mmPull', { value: 1 }));
  const reader = client('owner-2', { supplyOn: true });
  const other = await openClient('owner-2', reader);
  await other.pull({ role: 'owner', active: true, uid: 'owner-2' });
  const rows = reader.get(reader.K.materialMoves, []);
  const found = rows.find(/** @param {any} item */ item => item.id === 'mmPull');
  assert.ok(found);
  assert.equal(found.value, 333333);
  assert.equal(found.docType, 'materialMove');
  const mark = reader.get(reader.K.pullWatermark, {});
  assert.equal(typeof mark.materialMoves, 'number');
});

testSeq('S3b-C9 three supplies then the group reversal, and a lone sibling reversal is denied', async () => {
  await reseed();
  const context = client('owner-1');
  const fb = await openClient('owner-1', context);
  /** @type {Array<[string, string, number]>} */
  const specs = [
    ['G', 'e1', 3333],
    ['G_2', 'e2', 50000],
    ['G_3', 'e3', 30000],
  ];
  for (const spec of specs) {
    await fb.writeLocal(localMove(spec[0], {
      purchaseId: spec[1], qty: 10, value: 1, groupId: 'G', groupSize: 3, groupQty: 10,
    }));
    const saved = await getDoc(doc(db('owner-1'), 'materialMoves', spec[0]));
    assert.equal(saved.data().value, spec[2]);
  }
  const lone = writeBatch(db('owner-1'));
  const second = (await getDoc(doc(db('owner-1'), 'materialMoves', 'G_2'))).data();
  const secondCap = (await getDoc(doc(db('owner-1'), 'purchaseCaps', 'e2'))).data();
  lone.set(doc(db('owner-1'), 'materialMoves', 'rev_G_2'), hostify(revBody(second, 'rev_G_2')));
  lone.set(doc(db('owner-1'), 'purchaseCaps', 'e2'), hostify(Object.assign({}, secondCap, {
    outQty: secondCap.outQty - second.qty, lastOpId: 'rev_G_2', updatedBy: 'owner-1', updatedAtServer: serverTimestamp(),
  })));
  await assertFails(lone.commit());

  const batch = writeBatch(db('owner-1'));
  for (const spec of specs) {
    const original = (await getDoc(doc(db('owner-1'), 'materialMoves', spec[0]))).data();
    const cap = (await getDoc(doc(db('owner-1'), 'purchaseCaps', spec[1]))).data();
    const revId = 'rev_' + spec[0];
    batch.set(doc(db('owner-1'), 'materialMoves', revId), hostify(revBody(original, revId)));
    batch.set(doc(db('owner-1'), 'purchaseCaps', spec[1]), hostify(Object.assign({}, cap, {
      outQty: cap.outQty - original.qty, lastOpId: revId, updatedBy: 'owner-1', updatedAtServer: serverTimestamp(),
    })));
  }
  await assertSucceeds(batch.commit());
  for (const spec of specs) {
    const cap = await getDoc(doc(db('owner-1'), 'purchaseCaps', spec[1]));
    assert.equal(cap.data().outQty, 0);
  }
});

testSeq('S3b-C10 a site user write is denied and the owner is untouched', async () => {
  await reseed();
  const owner = client('owner-1');
  owner.set(owner.K.materialMoves, [{ id: 'kept', docType: 'materialMove', value: 1 }]);
  const site = client('site-1');
  const fb = await openClient('site-1', site);
  const local = localMove('mmSite', { createdBy: 'site-1', createdByName: 'Site', value: 1 });
  const result = await flushMove(site, fb, 'site-1', local);
  assert.equal(result.failed.length, 1);
  assert.equal(result.failed[0].message, site.SyncStatus.REJECTED);
  assert.equal((await getDoc(doc(db('owner-1'), 'materialMoves', 'mmSite'))).exists(), false);
  assert.equal((await getDoc(doc(db('owner-1'), 'purchaseCaps', 'e1'))).exists(), false);
  assert.deepEqual(owner.get(owner.K.materialMoves, []), [{ id: 'kept', docType: 'materialMove', value: 1 }]);
});

/**
 * @param {Record<string, any>} original
 * @param {string} id
 */
function revBody(original, id) {
  return {
    id, move: original.move, agreementId: original.agreementId, partyId: original.partyId,
    projectId: original.projectId, purchaseId: original.purchaseId, qty: original.qty,
    unit: original.unit, value: original.value, deduct: original.deduct, txnDate: original.txnDate,
    groupId: original.groupId, groupSize: original.groupSize, groupQty: original.groupQty,
    createdAtDevice: 2, createdBy: 'owner-1', createdByName: 'Owner', createdAtServer: serverTimestamp(),
    deviceId: 'phone', reversesId: original.id, reversalReason: 'cancel',
  };
}
