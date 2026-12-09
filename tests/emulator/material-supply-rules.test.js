// R16 guard. Close-out and settlement creates stay denied until their leaves exist.
const fs = require('fs');
const path = require('path');
const test = require('node:test');
const assert = require('node:assert/strict');
const { initializeTestEnvironment, assertFails, assertSucceeds } = require('@firebase/rules-unit-testing');
const { doc, getDoc, setDoc, serverTimestamp } = require('firebase/firestore');

const PROJECT_ID = 'demo-material-supply-rules';
const RULES = fs.readFileSync(path.join(__dirname, '../../firestore.rules'), 'utf8');

function localHost(name) {
  const raw = process.env[name];
  if (!raw || !/^(127\.0\.0\.1|localhost):\d+$/.test(raw)) {
    throw new Error(name + ' must be a local emulator. Got: ' + raw);
  }
  const [host, port] = raw.split(':');
  return { host, port: Number(port) };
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
  test(name, { timeout: 60000 }, async () => {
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
  await testEnv.withSecurityRulesDisabled(async ctx => {
    const db = ctx.firestore();
    await setDoc(doc(db, 'users', 'owner-1'), {
      role: 'owner', active: true, assignedProjectIds: [],
    });
    await setDoc(doc(db, 'users', 'site-1'), {
      role: 'site', active: true, assignedProjectIds: ['pr1'],
    });
    await setDoc(doc(db, 'agreements', 'a1'), {
      id: 'a1', partyId: 'p1', projectId: 'pr1', method: 'unit', unitName: 'bag',
      unitQty: 100, unitRate: 10, currency: 'IQD', createdBy: 'owner-1',
    });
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

const BASE = {
  agreementId: 'a1',
  partyId: 'p1',
  projectId: 'pr1',
  unit: 'bag',
  txnDate: '2026-12-08',
  deduct: false,
  createdBy: 'owner-1',
  deviceId: 'd1',
  createdAtServer: serverTimestamp(),
};

testSeq('R16-0 control owner reads the agreement and a site user does not', async () => {
  const saved = await assertSucceeds(getDoc(doc(db('owner-1'), 'agreements', 'a1')));
  assert.equal(saved.exists(), true);
  assert.equal(saved.data().id, 'a1');
  await assertFails(getDoc(doc(db('site-1'), 'agreements', 'a1')));
});

testSeq('R16-a closeOut create is denied', async () => {
  await assertFails(setDoc(doc(db('owner-1'), 'materialMoves', 'co_a1_bag'), Object.assign({}, BASE, {
    id: 'co_a1_bag', move: 'closeOut', suppliedQty: 5, returnedQty: 0, executedQty: 5,
    wasteQty: 0, wastePct: 0, allowedQty: 5, overQty: 0, charge: 'company', chargeValue: 0,
    decidedBy: 'owner-1', reason: 'x',
  })));
});

testSeq('R16-b roundSettle create is denied', async () => {
  await assertFails(setDoc(doc(db('owner-1'), 'materialMoves', 'rs_co_a1_bag'), Object.assign({}, BASE, {
    id: 'rs_co_a1_bag', move: 'roundSettle', closeOutId: 'co_a1_bag', value: 1,
  })));
});

testSeq('R16-c rev_co create is denied', async () => {
  await assertFails(setDoc(doc(db('owner-1'), 'materialMoves', 'rev_co_a1_bag'), Object.assign({}, BASE, {
    id: 'rev_co_a1_bag', move: 'closeOut', reversesId: 'co_a1_bag', reversalReason: 'x',
  })));
});

testSeq('R16-d rev_rs create is denied', async () => {
  await assertFails(setDoc(doc(db('owner-1'), 'materialMoves', 'rev_rs_co_a1_bag'), Object.assign({}, BASE, {
    id: 'rev_rs_co_a1_bag', move: 'roundSettle', reversesId: 'rs_co_a1_bag', reversalReason: 'x',
  })));
});
