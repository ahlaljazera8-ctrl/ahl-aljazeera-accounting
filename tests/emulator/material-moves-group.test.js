// S6a group writes against the S3b rules. Real sync.js, sync-status.js and firebase-client.js.
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const test = require('node:test');
const assert = require('node:assert/strict');
const { initializeTestEnvironment, assertSucceeds } = require('@firebase/rules-unit-testing');
const {
  doc, getDoc, setDoc, serverTimestamp, runTransaction, writeBatch,
  getDocFromServer, getDocsFromServer, collection, query, where, Timestamp,
} = require('firebase/firestore');

const PROJECT_ID = 'demo-material-moves-group';
const RULES = fs.readFileSync(path.join(__dirname, '../../firestore.rules'), 'utf8');
const PUBLIC = path.join(__dirname, '../../public');
const SUPPLY_OFF = 'const SUPPLY_ON = false;';

function localHost(name) {
  const raw = process.env[name];
  if (!raw || !/^(127\.0\.0\.1|localhost):\d+$/.test(raw)) throw new Error(name + ' must be a local emulator. Got: ' + raw);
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

/** @param {string} name @param {() => Promise<void>} fn */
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

/** @param {unknown} value @returns {any} */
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
    await setDoc(doc(d, 'projects', 'pr1'), {
      id: 'pr1', name: 'pr1', clientName: 'C', location: 'L', currency: 'IQD', status: 'active',
      createdAtDevice: 1, createdAtServer: new Date(), createdBy: 'owner-1', deviceId: 'admin',
    });
    await setDoc(doc(d, 'agreements', 'a1'), {
      id: 'a1', partyId: 'p1', projectId: 'pr1', method: 'unit', currency: 'IQD', createdBy: 'owner-1',
    });
    const buys = {
      e1: { amount: 1000000, qty: 3000 },
      e2: { amount: 500000, qty: 100 },
      e3: { amount: 90000, qty: 30 },
      e4: { amount: 40000, qty: 40 },
    };
    for (const id of Object.keys(buys)) {
      const spec = buys[id];
      await setDoc(doc(d, 'ledgerEntries', id), {
        id, entryType: 'materials', direction: 'expense', isReversal: false,
        projectId: 'pr1', currency: 'IQD', amount: spec.amount, qty: spec.qty, unit: 'bag',
        createdBy: 'owner-1', entryDate: '2026-12-08', createdAtDevice: 1, deviceId: 'd1',
        createdAtServer: new Date(),
      });
    }
  });
}

/** @param {string} uid @param {{ supplyOn?: boolean }} [opts] */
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

/** @param {string} uid @param {any} context */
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
    initializeApp() { return { name: 'group-' + uid + '-' + contexts.size }; },
    deleteApp() { return Promise.resolve(); },
    getApps() { return []; },
    authMod: {
      getAuth() { return { authStateReady() { return Promise.resolve(); }, currentUser: { uid } }; },
      connectAuthEmulator() {},
      signOut() { return Promise.resolve(); },
    },
    fsMod,
  }, context.fbGeneration);
  if (!real || !real.writeMoveGroup) throw new Error('group writer was not created');
  return real;
}

/** @param {string} id @param {Record<string, unknown>} [over] */
function localMove(id, over) {
  return Object.assign({
    id, docType: 'materialMove', move: 'supply',
    agreementId: 'a1', partyId: 'p1', projectId: 'pr1', purchaseId: 'e1',
    qty: 10, unit: 'bag', value: 1, deduct: false, txnDate: '2026-12-08',
    createdAtDevice: 1, createdBy: 'owner-1', createdByName: 'Owner', deviceId: 'phone',
  }, over || {});
}

const BUYS = { e1: [1000000, 3000], e2: [500000, 100], e3: [90000, 30], e4: [40000, 40] };

/** @param {any} fb @param {string[]} ids */
async function supplyEach(fb, ids) {
  for (const id of ids) await fb.writeLocal(localMove('sup-' + id, { purchaseId: id, qty: 10, value: 1 }));
}

testSeq('S6-E1 a two-child and a three-child return commit in one transaction', async () => {
  await reseed();
  const context = client('owner-1', { supplyOn: true });
  const fb = await openClient('owner-1', context);
  await supplyEach(fb, ['e1', 'e2', 'e3']);
  const two = [
    localMove('g', { move: 'return', purchaseId: 'e1', qty: 4, groupId: 'g', groupSize: 2, groupQty: 8 }),
    localMove('g_2', { move: 'return', purchaseId: 'e2', qty: 4, groupId: 'g', groupSize: 2, groupQty: 8 }),
  ];
  await fb.writeMoveGroup(two, 'create');
  const three = [
    localMove('h', { move: 'return', purchaseId: 'e1', qty: 2, groupId: 'h', groupSize: 3, groupQty: 6 }),
    localMove('h_2', { move: 'return', purchaseId: 'e2', qty: 2, groupId: 'h', groupSize: 3, groupQty: 6 }),
    localMove('h_3', { move: 'return', purchaseId: 'e3', qty: 2, groupId: 'h', groupSize: 3, groupQty: 6 }),
  ];
  await fb.writeMoveGroup(three, 'create');
  for (const id of ['e1', 'e2', 'e3']) {
    const cap = await getDoc(doc(db('owner-1'), 'purchaseCaps', id));
    const back = (id === 'e3' ? 0 : 4) + 2;
    assert.equal(cap.data().outQty, 10 - back);
  }
  const row = await getDoc(doc(db('owner-1'), 'materialMoves', 'g'));
  const spec = BUYS.e1;
  const expected = h0(10, spec[0], spec[1]) - h0(6, spec[0], spec[1]);
  assert.equal(row.data().value, expected);
});

testSeq('S6-E2 a refusal on one child leaves no child committed', async () => {
  await reseed();
  const context = client('owner-1', { supplyOn: true });
  const fb = await openClient('owner-1', context);
  await supplyEach(fb, ['e1', 'e2']);
  await testEnv.withSecurityRulesDisabled(async ctx => {
    await setDoc(doc(ctx.firestore(), 'ledgerEntries', 'rev_e2'), { id: 'rev_e2' });
  });
  const rows = [
    localMove('bad', { move: 'return', purchaseId: 'e1', qty: 1, groupId: 'bad', groupSize: 2, groupQty: 2 }),
    localMove('bad_2', { move: 'return', purchaseId: 'e2', qty: 1, groupId: 'bad', groupSize: 2, groupQty: 2 }),
  ];
  await assert.rejects(() => fb.writeMoveGroup(rows, 'create'));
  assert.equal((await getDoc(doc(db('owner-1'), 'materialMoves', 'bad'))).exists(), false);
  assert.equal((await getDoc(doc(db('owner-1'), 'materialMoves', 'bad_2'))).exists(), false);
  const result = await context.Sync.flushOutbox({
    ids: ['bad', 'bad_2'],
    load: id => rows.find(row => row.id === id) || null,
    write: async () => { throw new Error('single'); },
    readServer: async () => null,
    writeGroup: (group, kind) => fb.writeMoveGroup(group, kind),
    recomputeUnit: async () => ({ ok: true, rows, pulled: true }),
    persistUnit() {},
    syncErrors: {},
  });
  assert.equal(result.failed.map(row => row.id).sort().join(','), 'bad,bad_2');
  result.failed.forEach(row => assert.equal(row.message, context.SyncStatus.REJECTED));
  assert.equal((await getDoc(doc(db('owner-1'), 'purchaseCaps', 'e1'))).data().outQty, 10);
});

testSeq('S6-E3 a reversal group of three commits, and one child alone is denied', async () => {
  await reseed();
  const context = client('owner-1', { supplyOn: true });
  const fb = await openClient('owner-1', context);
  await supplyEach(fb, ['e1', 'e2', 'e3']);
  const rows = ['e1', 'e2', 'e3'].map((purchaseId, i) => localMove(i === 0 ? 't' : 't_' + (i + 1), {
    move: 'return', purchaseId, qty: 3, groupId: 't', groupSize: 3, groupQty: 9,
  }));
  await fb.writeMoveGroup(rows, 'create');
  const first = await getDoc(doc(db('owner-1'), 'materialMoves', 't'));
  await assert.rejects(() => fb.writeLocal(localMove('rev_t', Object.assign({}, first.data(), {
    id: 'rev_t', docType: 'materialMove', reversesId: 't', reversalReason: 'one', createdAtServer: null,
  }))));
  assert.equal((await getDoc(doc(db('owner-1'), 'materialMoves', 'rev_t'))).exists(), false);
  /** @type {Record<string, unknown>[]} */
  const revs = [];
  for (const row of rows) {
    const snap = await getDoc(doc(db('owner-1'), 'materialMoves', row.id));
    revs.push(localMove('rev_' + row.id, Object.assign({}, snap.data(), {
      id: 'rev_' + row.id,
      docType: 'materialMove',
      reversesId: row.id,
      reversalReason: 'undo',
      createdAtServer: null,
    })));
  }
  await fb.writeMoveGroup(revs, 'reverse');
  for (const row of revs) {
    assert.equal((await getDoc(doc(db('owner-1'), 'materialMoves', /** @type {string} */ (row.id)))).exists(), true);
  }
});

testSeq('S6-E4 adopted children keep the server value, not the preview', async () => {
  await reseed();
  const context = client('owner-1', { supplyOn: true });
  const fb = await openClient('owner-1', context);
  await supplyEach(fb, ['e1', 'e2']);
  const rows = [
    localMove('p', { move: 'return', purchaseId: 'e1', qty: 4, value: 1, groupId: 'p', groupSize: 2, groupQty: 8 }),
    localMove('p_2', { move: 'return', purchaseId: 'e2', qty: 4, value: 1, groupId: 'p', groupSize: 2, groupQty: 8 }),
  ];
  const live = {};
  const result = await context.Sync.flushOutbox({
    ids: ['p', 'p_2'],
    load: id => rows.find(row => row.id === id) || null,
    write: async () => { throw new Error('single'); },
    readServer: async local => live[local.id] || null,
    writeGroup: async group => {
      await fb.writeMoveGroup(group, 'create');
      for (const row of group) {
        const snap = await getDoc(doc(db('owner-1'), 'materialMoves', row.id));
        live[row.id] = snap.data();
      }
    },
    recomputeUnit: async () => ({ ok: true, rows, pulled: true }),
    persistUnit() {},
    syncErrors: {},
  });
  assert.equal(result.adopted.length, 2);
  const spec = BUYS.e1;
  const expected = h0(10, spec[0], spec[1]) - h0(6, spec[0], spec[1]);
  const adopted = result.adopted.find(row => row.id === 'p');
  assert.equal(adopted.remote.value, expected);
  assert.notEqual(adopted.remote.value, 1);
  assert.equal(typeof adopted.remote.createdAtServer === 'number' || adopted.remote.createdAtServer != null, true);
});

testSeq('S6-E5 a queued group flushes once and a lost ack adopts', async () => {
  await reseed();
  const context = client('owner-1', { supplyOn: true });
  context.navigator.onLine = false;
  const fb = await openClient('owner-1', context);
  await supplyEach(fb, ['e1', 'e2']);
  const rows = [
    localMove('q', { move: 'return', purchaseId: 'e1', qty: 3, value: 1, groupId: 'q', groupSize: 2, groupQty: 6 }),
    localMove('q_2', { move: 'return', purchaseId: 'e2', qty: 3, value: 1, groupId: 'q', groupSize: 2, groupQty: 6 }),
  ];
  let writes = 0;
  const live = {};
  const flush = () => context.Sync.flushOutbox({
    ids: ['q', 'q_2'],
    load: id => rows.find(row => row.id === id) || null,
    write: async () => { throw new Error('single'); },
    readServer: async local => live[local.id] || null,
    writeGroup: async group => {
      writes += 1;
      await fb.writeMoveGroup(group, 'create');
      for (const row of group) live[row.id] = (await getDoc(doc(db('owner-1'), 'materialMoves', row.id))).data();
    },
    recomputeUnit: async () => ({ ok: true, rows, pulled: true }),
    persistUnit() {},
    syncErrors: {},
  });
  assert.equal(context.navigator.onLine, false);
  context.navigator.onLine = true;
  const first = await flush();
  assert.equal(writes, 1);
  assert.equal(first.synced.length, 2);
  assert.equal(first.adopted.length, 2);
  const second = await flush();
  assert.equal(writes, 1);
  assert.equal(second.adopted.length, 2);
  assert.equal(second.failed.length, 0);
});

testSeq('S6-W8-gap a direct supply on a legacy unit agreement is allowed', async () => {
  await reseed();
  const value = h0(10, 1000000, 3000);
  const batch = writeBatch(db('owner-1'));
  batch.set(doc(db('owner-1'), 'materialMoves', 'gap1'), {
    id: 'gap1', move: 'supply', agreementId: 'a1', partyId: 'p1', projectId: 'pr1', purchaseId: 'e1',
    qty: 10, unit: 'bag', value, deduct: false, txnDate: '2026-12-08',
    createdAtDevice: 1, createdBy: 'owner-1', createdByName: 'Owner', deviceId: 'phone',
    createdAtServer: serverTimestamp(),
  });
  batch.set(doc(db('owner-1'), 'purchaseCaps', 'e1'), {
    purchaseId: 'e1', projectId: 'pr1', currency: 'IQD', A0: 1000000, N0: 3000,
    returnedTotal: 0, returnedQty: 0, outQty: 10, lastOpId: 'gap1',
    updatedBy: 'owner-1', updatedAtServer: serverTimestamp(),
  });
  await assertSucceeds(batch.commit());
  const row = await getDoc(doc(db('owner-1'), 'materialMoves', 'gap1'));
  assert.equal(row.exists(), true);
  const agreement = await getDoc(doc(db('owner-1'), 'agreements', 'a1'));
  assert.equal(agreement.data().materials, undefined);
});
