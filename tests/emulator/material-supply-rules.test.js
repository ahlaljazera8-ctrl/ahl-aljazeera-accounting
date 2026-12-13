// R16 guard. The materialMoves block now exists with supply, return and reversal leaves.
// Close-out and settlement creates stay denied: those leaves are not in this block.
const fs = require('fs');
const path = require('path');
const test = require('node:test');
const assert = require('node:assert/strict');
const { initializeTestEnvironment, assertFails, assertSucceeds } = require('@firebase/rules-unit-testing');
const { doc, getDoc, setDoc, updateDoc, deleteDoc, writeBatch, serverTimestamp } = require('firebase/firestore');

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
      unitQty: 100, unitRate: 10, currency: 'IQD', createdBy: 'owner-1', materials: 'laborOnly',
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

function h0(x, A0, N0) {
  return Number((2n * BigInt(x) * BigInt(A0) + BigInt(N0)) / (2n * BigInt(N0)));
}

const BUY = {
  e1: { amount: 1000000, qty: 3000, unit: 'bag', projectId: 'pr1' },
  e2: { amount: 500000, qty: 100, unit: 'bag', projectId: 'pr1' },
  e3: { amount: 90000, qty: 30, unit: 'bag', projectId: 'pr1' },
  e4: { amount: 700000, unit: 'bag', projectId: 'pr1' },
  e5: { amount: 500000, qty: 10, unit: 'bag', projectId: 'pr2' },
  e6: { amount: 1000, qty: 3000, unit: 'bag', projectId: 'pr1' },
};

function projectDoc(id) {
  return {
    id, name: id, clientName: 'C', location: 'L', currency: 'IQD', status: 'active',
    createdAtDevice: 1, createdAtServer: new Date(), createdBy: 'owner-1', deviceId: 'admin',
  };
}

async function reseed(extra) {
  await testEnv.clearFirestore();
  contexts.clear();
  await testEnv.withSecurityRulesDisabled(async ctx => {
    const d = ctx.firestore();
    await setDoc(doc(d, 'users', 'owner-1'), {
      role: 'owner', active: true, displayName: 'Owner', assignedProjectIds: [],
    });
    await setDoc(doc(d, 'users', 'site-1'), {
      role: 'site', active: true, displayName: 'Site', assignedProjectIds: ['pr1'],
    });
    await setDoc(doc(d, 'projects', 'pr1'), projectDoc('pr1'));
    await setDoc(doc(d, 'projects', 'pr2'), projectDoc('pr2'));
    await setDoc(doc(d, 'agreements', 'a1'), {
      id: 'a1', partyId: 'p1', projectId: 'pr1', method: 'unit', currency: 'IQD', createdBy: 'owner-1',
      materials: 'laborOnly',
    });
    for (const id of Object.keys(BUY)) {
      const spec = BUY[id];
      const row = {
        id, entryType: 'materials', direction: 'expense', isReversal: false,
        projectId: spec.projectId, currency: 'IQD', amount: spec.amount, unit: spec.unit,
        createdBy: 'site-1', entryDate: '2026-12-08', createdAtDevice: 1, deviceId: 'd1',
        createdAtServer: new Date(),
      };
      if (spec.qty != null) row.qty = spec.qty;
      await setDoc(doc(d, 'ledgerEntries', id), row);
    }
    if (extra) await extra(d);
  });
}

function moveRow(uid, id, over) {
  return Object.assign({
    id, move: 'supply', agreementId: 'a1', partyId: 'p1', projectId: 'pr1', purchaseId: 'e1',
    qty: 1000, unit: 'bag', value: 333333, deduct: false, txnDate: '2026-12-08',
    createdAtDevice: 1, createdBy: uid, createdAtServer: serverTimestamp(), deviceId: 'phone',
  }, over || {});
}

function capRow(uid, pid, outQty, lastOpId, over) {
  const spec = BUY[pid] || { amount: 1000000, qty: 3000, projectId: 'pr1' };
  return Object.assign({
    purchaseId: pid, projectId: spec.projectId, currency: 'IQD',
    A0: spec.amount, N0: spec.qty, returnedTotal: 0, returnedQty: 0,
    outQty, lastOpId, updatedBy: uid, updatedAtServer: serverTimestamp(),
  }, over || {});
}

async function send(uid, rows, caps) {
  const batch = writeBatch(db(uid));
  rows.forEach(row => {
    const body = Object.assign({}, row);
    const pathId = body.docPath || body.id;
    delete body.docPath;
    batch.set(doc(db(uid), 'materialMoves', pathId), body);
  });
  caps.forEach(cap => {
    const body = Object.assign({}, cap);
    const updating = body.update === true;
    const pathId = body.docId || body.purchaseId;
    delete body.update;
    delete body.docId;
    const ref = doc(db(uid), 'purchaseCaps', pathId);
    if (updating) batch.update(ref, body);
    else batch.set(ref, body);
  });
  await batch.commit();
}

function purchaseRev(uid, pid) {
  const spec = BUY[pid];
  return {
    id: 'rev_' + pid, reversesEntryId: pid, isReversal: true, reversalReason: 'x',
    entryType: 'materials', direction: 'expense', amount: spec.amount, projectId: spec.projectId,
    currency: 'IQD', entryDate: '2026-12-08', createdAtDevice: 1, createdBy: uid,
    createdAtServer: serverTimestamp(), deviceId: 'phone',
  };
}

testSeq('R16-e a well-formed supply is allowed', async () => {
  await reseed();
  await assertSucceeds(send('owner-1', [moveRow('owner-1', 'mm1')], [capRow('owner-1', 'e1', 1000, 'mm1')]));
});

testSeq('R1 owner supply with its counter is allowed and the other shapes are denied', async () => {
  await reseed();
  await assertSucceeds(send('owner-1', [moveRow('owner-1', 'mm1')], [capRow('owner-1', 'e1', 1000, 'mm1')]));
  await reseed();
  await assertFails(send('site-1', [moveRow('site-1', 'mm1')], [capRow('site-1', 'e1', 1000, 'mm1')]));
  const anon = testEnv.unauthenticatedContext().firestore();
  await assertFails(setDoc(doc(anon, 'materialMoves', 'mm1'), moveRow('owner-1', 'mm1')));
  await reseed();
  await assertFails(send('owner-1', [moveRow('owner-1', 'mm1')], []));
  await assertFails(send('owner-1', [], [capRow('owner-1', 'e1', 1000, 'mm1')]));
  await send('owner-1', [moveRow('owner-1', 'mm1')], [capRow('owner-1', 'e1', 1000, 'mm1')]);
  await assertFails(updateDoc(doc(db('owner-1'), 'materialMoves', 'mm1'), { note: 'n' }));
  await assertFails(deleteDoc(doc(db('owner-1'), 'materialMoves', 'mm1')));
  await assertFails(deleteDoc(doc(db('owner-1'), 'purchaseCaps', 'e1')));
  const row = await assertSucceeds(getDoc(doc(db('owner-1'), 'materialMoves', 'mm1')));
  const cap = await assertSucceeds(getDoc(doc(db('owner-1'), 'purchaseCaps', 'e1')));
  assert.equal(row.exists(), true);
  assert.equal(cap.exists(), true);
  await assertFails(getDoc(doc(db('site-1'), 'materialMoves', 'mm1')));
  await assertFails(getDoc(doc(db('site-1'), 'purchaseCaps', 'e1')));
});

testSeq('R2 the frozen value is the only allowed figure', async () => {
  await reseed();
  await assertSucceeds(send('owner-1', [moveRow('owner-1', 'a', { qty: 1000, value: 333333 })], [capRow('owner-1', 'e1', 1000, 'a')]));
  await assertSucceeds(send('owner-1', [moveRow('owner-1', 'b', { qty: 1000, value: 333334 })], [capRow('owner-1', 'e1', 2000, 'b', { update: true })]));
  await assertFails(send('owner-1', [moveRow('owner-1', 'c', { qty: 1000, value: 333334 })], [capRow('owner-1', 'e1', 3000, 'c', { update: true })]));
  await assertSucceeds(send('owner-1', [moveRow('owner-1', 'c', { qty: 1000, value: 333333 })], [capRow('owner-1', 'e1', 3000, 'c', { update: true })]));
  await reseed();
  await assertFails(send('owner-1', [moveRow('owner-1', 'big', { qty: 3001, value: h0(3001, 1000000, 3000) })], [capRow('owner-1', 'e1', 3001, 'big')]));
  await assertSucceeds(send('owner-1', [moveRow('owner-1', 'full', { qty: 3000, value: 1000000 })], [capRow('owner-1', 'e1', 3000, 'full')]));
  await assertFails(send('owner-1', [moveRow('owner-1', 'more', { qty: 1, value: 1 })], [capRow('owner-1', 'e1', 3001, 'more', { update: true })]));
  await reseed();
  await assertFails(send('owner-1', [moveRow('owner-1', 'kg', { unit: 'kg' })], [capRow('owner-1', 'e1', 1000, 'kg')]));
  await assertSucceeds(send('owner-1', [moveRow('owner-1', 'cheap', { purchaseId: 'e6', qty: 1, value: 0 })], [capRow('owner-1', 'e6', 1, 'cheap')]));
  await reseed();
  await assertFails(send('owner-1', [moveRow('owner-1', 'dear', { purchaseId: 'e6', qty: 1, value: 1 })], [capRow('owner-1', 'e6', 1, 'dear')]));
  await reseed(async d => {
    await setDoc(doc(d, 'ledgerEntries', 'wide'), {
      id: 'wide', entryType: 'materials', direction: 'expense', isReversal: false,
      projectId: 'pr1', currency: 'IQD', amount: 10000000000, qty: 100000000, unit: 'bag',
      createdBy: 'site-1', entryDate: '2026-12-08', createdAtDevice: 1, deviceId: 'd1', createdAtServer: new Date(),
    });
  });
  const wideValue = h0(99999999, 10000000000, 100000000) - h0(0, 10000000000, 100000000);
  const wideRow = moveRow('owner-1', 'wide1', { purchaseId: 'wide', qty: 99999999, value: wideValue });
  const wideCap = capRow('owner-1', 'wide', 99999999, 'wide1', { A0: 10000000000, N0: 100000000 });
  await assertSucceeds(send('owner-1', [wideRow], [wideCap]));
  await reseed(async d => {
    await setDoc(doc(d, 'ledgerEntries', 'wide'), {
      id: 'wide', entryType: 'materials', direction: 'expense', isReversal: false,
      projectId: 'pr1', currency: 'IQD', amount: 10000000000, qty: 100000000, unit: 'bag',
      createdBy: 'site-1', entryDate: '2026-12-08', createdAtDevice: 1, deviceId: 'd1', createdAtServer: new Date(),
    });
  });
  await assertFails(send('owner-1', [moveRow('owner-1', 'wide2', { purchaseId: 'wide', qty: 99999999, value: wideValue + 1 })], [
    capRow('owner-1', 'wide', 99999999, 'wide2', { A0: 10000000000, N0: 100000000 }),
  ]));
});

testSeq('R3 a supply needs a live purchase on the same project with an integer qty', async () => {
  await reseed(async d => {
    await setDoc(doc(d, 'ledgerEntries', 'rev_e1'), {
      id: 'rev_e1', reversesEntryId: 'e1', isReversal: true, entryType: 'materials', direction: 'expense',
      amount: 1000000, projectId: 'pr1', currency: 'IQD', createdBy: 'owner-1', createdAtServer: new Date(),
    });
  });
  await assertFails(send('owner-1', [moveRow('owner-1', 'mm1')], [capRow('owner-1', 'e1', 1000, 'mm1')]));
  await reseed();
  await assertFails(send('owner-1', [moveRow('owner-1', 'mm5', { purchaseId: 'e5', projectId: 'pr1' })], [
    capRow('owner-1', 'e5', 10, 'mm5', { projectId: 'pr1', N0: 10, A0: 500000 }),
  ]));
  await assertFails(send('owner-1', [moveRow('owner-1', 'mm4', { purchaseId: 'e4', qty: 1, value: 0 })], [
    capRow('owner-1', 'e4', 1, 'mm4', { N0: 1 }),
  ]));
});

testSeq('R3b only a unit agreement accepts a supply or a return', async () => {
  for (const method of ['daily', 'lump', 'milestone']) {
    await reseed(async d => {
      await setDoc(doc(d, 'agreements', 'a1'), {
        id: 'a1', partyId: 'p1', projectId: 'pr1', method, currency: 'IQD', createdBy: 'owner-1',
      });
    });
    await assertFails(send('owner-1', [moveRow('owner-1', 's-' + method)], [capRow('owner-1', 'e1', 1000, 's-' + method)]));
    await reseed(async d => {
      await setDoc(doc(d, 'purchaseCaps', 'e1'), {
        purchaseId: 'e1', projectId: 'pr1', currency: 'IQD', A0: 1000000, N0: 3000,
        returnedTotal: 0, returnedQty: 0, outQty: 1000, lastOpId: 'seed',
        updatedBy: 'owner-1', updatedAtServer: new Date(),
      });
      await setDoc(doc(d, 'agreements', 'a1'), {
        id: 'a1', partyId: 'p1', projectId: 'pr1', method, currency: 'IQD', createdBy: 'owner-1',
      });
    });
    await assertFails(send('owner-1', [moveRow('owner-1', 'r-' + method, { move: 'return', value: 333333 })], [
      capRow('owner-1', 'e1', 0, 'r-' + method, { update: true }),
    ]));
  }
  await reseed();
  await assertSucceeds(send('owner-1', [moveRow('owner-1', 'unit1')], [capRow('owner-1', 'e1', 1000, 'unit1')]));
});

testSeq('R4 a reversed agreement or a mismatched party is denied', async () => {
  await reseed(async d => {
    await setDoc(doc(d, 'agreements', 'rev_a1'), { id: 'rev_a1', partyId: 'p1', projectId: 'pr1', method: 'unit' });
  });
  await assertFails(send('owner-1', [moveRow('owner-1', 'mm1')], [capRow('owner-1', 'e1', 1000, 'mm1')]));
  await reseed();
  await assertFails(send('owner-1', [moveRow('owner-1', 'badp', { partyId: 'p9' })], [capRow('owner-1', 'e1', 1000, 'badp')]));
  await assertFails(send('owner-1', [moveRow('owner-1', 'badj', { projectId: 'pr2' })], [capRow('owner-1', 'e1', 1000, 'badj', { projectId: 'pr2' })]));
});

testSeq('R5 the header is the signed-in owner and the server clock', async () => {
  await reseed();
  await assertFails(send('owner-1', [moveRow('owner-1', 'mm1', { createdBy: 'site-1' })], [capRow('owner-1', 'e1', 1000, 'mm1')]));
  await assertFails(send('owner-1', [moveRow('owner-1', 'mm1', { createdAtServer: new Date('2020-01-01') })], [capRow('owner-1', 'e1', 1000, 'mm1')]));
  const missingDevice = moveRow('owner-1', 'mm1');
  delete missingDevice.deviceId;
  await assertFails(send('owner-1', [missingDevice], [capRow('owner-1', 'e1', 1000, 'mm1')]));
  await assertFails(send('owner-1', [moveRow('owner-1', 'mm1', { createdByName: 'Nope' })], [capRow('owner-1', 'e1', 1000, 'mm1')]));
});

testSeq('R5b a counter create rejects a float or zero N0', async () => {
  await reseed(async d => {
    await setDoc(doc(d, 'ledgerEntries', 'ef'), {
      id: 'ef', entryType: 'materials', direction: 'expense', isReversal: false,
      projectId: 'pr1', currency: 'IQD', amount: 1000, qty: 1000.5, unit: 'bag',
      createdBy: 'site-1', createdAtServer: new Date(),
    });
  });
  await assertFails(send('owner-1', [moveRow('owner-1', 'mmf', { purchaseId: 'ef', qty: 1, value: 0 })], [
    capRow('owner-1', 'ef', 1, 'mmf', { A0: 1000, N0: 1000.5 }),
  ]));
  await reseed(async d => {
    await setDoc(doc(d, 'ledgerEntries', 'ez'), {
      id: 'ez', entryType: 'materials', direction: 'expense', isReversal: false,
      projectId: 'pr1', currency: 'IQD', amount: 1000, qty: 0, unit: 'bag',
      createdBy: 'site-1', createdAtServer: new Date(),
    });
  });
  await assertFails(send('owner-1', [moveRow('owner-1', 'mmz', { purchaseId: 'ez', qty: 1, value: 0 })], [
    capRow('owner-1', 'ez', 1, 'mmz', { A0: 1000, N0: 0 }),
  ]));
  await reseed();
  await assertSucceeds(send('owner-1', [moveRow('owner-1', 'mm1')], [capRow('owner-1', 'e1', 1000, 'mm1')]));
});

function storedMove(id, over) {
  const row = moveRow('owner-1', id, over);
  row.createdAtServer = new Date();
  return row;
}

testSeq('R6 a reversal copies the original and cannot reverse a reversal', async () => {
  await reseed(async d => {
    await setDoc(doc(d, 'materialMoves', 'mm1'), storedMove('mm1', { value: 333333 }));
    await setDoc(doc(d, 'purchaseCaps', 'e1'), {
      purchaseId: 'e1', projectId: 'pr1', currency: 'IQD', A0: 1000000, N0: 3000,
      returnedTotal: 0, returnedQty: 0, outQty: 1000, lastOpId: 'mm1',
      updatedBy: 'owner-1', updatedAtServer: new Date(),
    });
  });
  const exact = moveRow('owner-1', 'rev_mm1', {
    move: 'supply', qty: 1000, value: 333333, reversesId: 'mm1', reversalReason: 'x',
  });
  const noReason = Object.assign({}, exact);
  delete noReason.reversalReason;
  await assertFails(send('owner-1', [noReason], [capRow('owner-1', 'e1', 0, 'rev_mm1', { update: true })]));
  await reseed(async d => {
    const rev = storedMove('rev_mm1', { reversesId: 'mm1', reversalReason: 'x', value: 333333 });
    await setDoc(doc(d, 'materialMoves', 'mm1'), storedMove('mm1', { value: 333333 }));
    await setDoc(doc(d, 'materialMoves', 'rev_mm1'), rev);
  });
  await assertFails(send('owner-1', [moveRow('owner-1', 'rev_rev_mm1', {
    reversesId: 'rev_mm1', reversalReason: 'x', value: 333333,
  })], [capRow('owner-1', 'e1', 0, 'rev_rev_mm1')]));
  await reseed(async d => {
    await setDoc(doc(d, 'materialMoves', 'mm1'), storedMove('mm1', { value: 333333, note: 'kept' }));
    await setDoc(doc(d, 'purchaseCaps', 'e1'), {
      purchaseId: 'e1', projectId: 'pr1', currency: 'IQD', A0: 1000000, N0: 3000,
      returnedTotal: 0, returnedQty: 0, outQty: 1000, lastOpId: 'mm1',
      updatedBy: 'owner-1', updatedAtServer: new Date(),
    });
  });
  await assertSucceeds(send('owner-1', [moveRow('owner-1', 'rev_mm1', {
    reversesId: 'mm1', reversalReason: 'x', value: 333333, note: 'kept',
  })], [capRow('owner-1', 'e1', 0, 'rev_mm1', { update: true })]));
  await assertFails(send('owner-1', [moveRow('owner-1', 'rev_mm1', {
    reversesId: 'mm1', reversalReason: 'again', value: 333333, note: 'kept',
  })], [capRow('owner-1', 'e1', 0, 'rev_mm1', { update: true })]));
  const fields = ['value', 'qty', 'unit', 'deduct', 'txnDate', 'purchaseId', 'agreementId', 'move', 'note'];
  for (const field of fields) {
    await reseed(async d => {
      await setDoc(doc(d, 'materialMoves', 'mm1'), storedMove('mm1', { value: 333333, note: 'kept' }));
      await setDoc(doc(d, 'purchaseCaps', 'e1'), {
        purchaseId: 'e1', projectId: 'pr1', currency: 'IQD', A0: 1000000, N0: 3000,
        returnedTotal: 0, returnedQty: 0, outQty: 1000, lastOpId: 'mm1',
        updatedBy: 'owner-1', updatedAtServer: new Date(),
      });
    });
    const bad = { reversesId: 'mm1', reversalReason: 'x', value: 333333, note: 'kept' };
    if (field === 'value') bad.value = 333334;
    else if (field === 'qty') bad.qty = 1001;
    else if (field === 'unit') bad.unit = 'kg';
    else if (field === 'deduct') bad.deduct = true;
    else if (field === 'txnDate') bad.txnDate = '2026-12-09';
    else if (field === 'purchaseId') bad.purchaseId = 'e2';
    else if (field === 'agreementId') bad.agreementId = 'a2';
    else if (field === 'move') bad.move = 'return';
    else bad.note = 'other';
    await assertFails(send('owner-1', [moveRow('owner-1', 'rev_mm1', bad)], [
      capRow('owner-1', 'e1', field === 'qty' ? 0 : 0, 'rev_mm1', { update: true }),
    ]));
  }
  await reseed();
  await assertFails(send('owner-1', [moveRow('owner-1', 'rev_missing', {
    reversesId: 'missing', reversalReason: 'x', value: 1,
  })], [capRow('owner-1', 'e1', 0, 'rev_missing')]));
});

testSeq('R9 a purchase with units out cannot be reversed, and a return reversal cannot raise a reversed purchase', async () => {
  await reseed();
  await send('owner-1', [moveRow('owner-1', 'mm1')], [capRow('owner-1', 'e1', 1000, 'mm1')]);
  await assertFails(setDoc(doc(db('owner-1'), 'ledgerEntries', 'rev_e1'), purchaseRev('owner-1', 'e1')));
  await assertFails(setDoc(doc(db('site-1'), 'ledgerEntries', 'rev_e1'), purchaseRev('site-1', 'e1')));
  await send('owner-1', [moveRow('owner-1', 'rev_mm1', { reversesId: 'mm1', reversalReason: 'x', value: 333333 })], [
    capRow('owner-1', 'e1', 0, 'rev_mm1', { update: true }),
  ]);
  await assertSucceeds(setDoc(doc(db('owner-1'), 'ledgerEntries', 'rev_e1'), purchaseRev('owner-1', 'e1')));

  await reseed();
  await assertSucceeds(setDoc(doc(db('owner-1'), 'ledgerEntries', 'rev_e2'), purchaseRev('owner-1', 'e2')));
  await reseed();
  await assertSucceeds(setDoc(doc(db('site-1'), 'ledgerEntries', 'rev_e2'), purchaseRev('site-1', 'e2')));

  await reseed();
  const batch = writeBatch(db('owner-1'));
  batch.set(doc(db('owner-1'), 'ledgerEntries', 'rev_e3'), purchaseRev('owner-1', 'e3'));
  batch.set(doc(db('owner-1'), 'materialMoves', 's3'), moveRow('owner-1', 's3', { purchaseId: 'e3', qty: 10, value: 30000 }));
  batch.set(doc(db('owner-1'), 'purchaseCaps', 'e3'), capRow('owner-1', 'e3', 10, 's3'));
  await assertFails(batch.commit());

  await reseed();
  await send('owner-1', [moveRow('owner-1', 'mm1')], [capRow('owner-1', 'e1', 1000, 'mm1')]);
  await send('owner-1', [moveRow('owner-1', 'rev_mm1', { reversesId: 'mm1', reversalReason: 'x', value: 333333 })], [
    capRow('owner-1', 'e1', 0, 'rev_mm1', { update: true }),
  ]);
  const raised = writeBatch(db('owner-1'));
  raised.set(doc(db('owner-1'), 'ledgerEntries', 'rev_e1'), purchaseRev('owner-1', 'e1'));
  raised.set(doc(db('owner-1'), 'materialMoves', 'mm2'), moveRow('owner-1', 'mm2'));
  raised.update(doc(db('owner-1'), 'purchaseCaps', 'e1'), capRow('owner-1', 'e1', 1000, 'mm2', { update: true }));
  await assertFails(raised.commit());

  await reseed();
  await send('owner-1', [moveRow('owner-1', 'mm1')], [capRow('owner-1', 'e1', 1000, 'mm1')]);
  await send('owner-1', [moveRow('owner-1', 'ret1', { move: 'return', value: 333333 })], [
    capRow('owner-1', 'e1', 0, 'ret1', { update: true }),
  ]);
  await assertSucceeds(setDoc(doc(db('owner-1'), 'ledgerEntries', 'rev_e1'), purchaseRev('owner-1', 'e1')));
  await assertFails(send('owner-1', [moveRow('owner-1', 'rev_ret1', {
    move: 'return', reversesId: 'ret1', reversalReason: 'x', value: 333333,
  })], [capRow('owner-1', 'e1', 1000, 'rev_ret1', { update: true })]));

  await reseed();
  await send('owner-1', [moveRow('owner-1', 'mm1')], [capRow('owner-1', 'e1', 1000, 'mm1')]);
  await send('owner-1', [moveRow('owner-1', 'ret1', { move: 'return', value: 333333 })], [
    capRow('owner-1', 'e1', 0, 'ret1', { update: true }),
  ]);
  await assertSucceeds(send('owner-1', [moveRow('owner-1', 'rev_ret1', {
    move: 'return', reversesId: 'ret1', reversalReason: 'x', value: 333333,
  })], [capRow('owner-1', 'e1', 1000, 'rev_ret1', { update: true })]));
});

testSeq('R10 the counter stays the live sum and vendor-return fields stay put', async () => {
  await reseed();
  await send('owner-1', [moveRow('owner-1', 'a', { qty: 1000, value: 333333 })], [capRow('owner-1', 'e1', 1000, 'a')]);
  await send('owner-1', [moveRow('owner-1', 'b', { qty: 1000, value: 333334 })], [capRow('owner-1', 'e1', 2000, 'b', { update: true })]);
  const saved = await getDoc(doc(db('owner-1'), 'purchaseCaps', 'e1'));
  assert.equal(saved.data().outQty, 2000);
  await assertFails(send('owner-1', [moveRow('owner-1', 'c', { qty: 1001, value: 1 })], [capRow('owner-1', 'e1', 3001, 'c', { update: true })]));
  await assertFails(send('owner-1', [moveRow('owner-1', 'back', { move: 'return', qty: 2001, value: 1 })], [
    capRow('owner-1', 'e1', 0, 'back', { update: true }),
  ]));
  await assertFails(send('owner-1', [moveRow('owner-1', 'd', { qty: 1000, value: 333333 })], [
    capRow('owner-1', 'e1', 3000, 'd', { update: true, returnedQty: 1 }),
  ]));
  await assertFails(send('owner-1', [moveRow('owner-1', 'e', { qty: 1000, value: 333333 })], [
    capRow('owner-1', 'e1', 3000, 'e', { update: true, returnedTotal: 1 }),
  ]));
});

function groupFields(id, size, qty) {
  return { groupId: id, groupSize: size, groupQty: qty };
}

testSeq('R12 a return uses the mirrored value, a three-purchase group fits, and six do not', async () => {
  await reseed();
  await send('owner-1', [moveRow('owner-1', 'full', { qty: 3000, value: 1000000 })], [capRow('owner-1', 'e1', 3000, 'full')]);
  await assertSucceeds(send('owner-1', [moveRow('owner-1', 'old', { move: 'return', qty: 1000, value: 333333 })], [
    capRow('owner-1', 'e1', 2000, 'old', { update: true }),
  ]));
  await reseed();
  await send('owner-1', [moveRow('owner-1', 'full2', { qty: 3000, value: 1000000 })], [capRow('owner-1', 'e1', 3000, 'full2')]);
  await assertFails(send('owner-1', [moveRow('owner-1', 'badret', { move: 'return', qty: 1000, value: 333334 })], [
    capRow('owner-1', 'e1', 2000, 'badret', { update: true }),
  ]));
  await assertFails(send('owner-1', [moveRow('owner-1', 'toomany', { move: 'return', qty: 3001, value: 1 })], [
    capRow('owner-1', 'e1', 0, 'toomany', { update: true }),
  ]));

  await reseed();
  await send('owner-1', [
    moveRow('owner-1', 's1', { purchaseId: 'e1', qty: 10, value: 3333 }),
    moveRow('owner-1', 's2', { purchaseId: 'e2', qty: 10, value: 50000 }),
    moveRow('owner-1', 's3', { purchaseId: 'e3', qty: 10, value: 30000 }),
  ], [
    capRow('owner-1', 'e1', 10, 's1'),
    capRow('owner-1', 'e2', 10, 's2'),
    capRow('owner-1', 'e3', 10, 's3'),
  ]);
  const kids = [
    moveRow('owner-1', 'G', Object.assign({ move: 'return', purchaseId: 'e1', qty: 5, value: 1666 }, groupFields('G', 3, 15))),
    moveRow('owner-1', 'G_2', Object.assign({ move: 'return', purchaseId: 'e2', qty: 5, value: 25000 }, groupFields('G', 3, 15))),
    moveRow('owner-1', 'G_3', Object.assign({ move: 'return', purchaseId: 'e3', qty: 5, value: 15000 }, groupFields('G', 3, 15))),
  ];
  await assertSucceeds(send('owner-1', kids, [
    capRow('owner-1', 'e1', 5, 'G', { update: true }),
    capRow('owner-1', 'e2', 5, 'G_2', { update: true }),
    capRow('owner-1', 'e3', 5, 'G_3', { update: true }),
  ]));

  await reseed();
  await send('owner-1', [
    moveRow('owner-1', 't1', { purchaseId: 'e1', qty: 10, value: 3333 }),
    moveRow('owner-1', 't2', { purchaseId: 'e2', qty: 10, value: 50000 }),
    moveRow('owner-1', 't3', { purchaseId: 'e3', qty: 10, value: 30000 }),
  ], [
    capRow('owner-1', 'e1', 10, 't1'),
    capRow('owner-1', 'e2', 10, 't2'),
    capRow('owner-1', 'e3', 10, 't3'),
  ]);
  const wrong = kids.map(row => Object.assign({}, row, { id: row.id === 'G' ? 'H' : row.id === 'G_2' ? 'H_2' : 'H_3' }));
  wrong[0] = Object.assign({}, wrong[0], groupFields('H', 3, 15), { value: 1667 });
  wrong[1] = Object.assign({}, wrong[1], groupFields('H', 3, 15));
  wrong[2] = Object.assign({}, wrong[2], groupFields('H', 3, 15));
  await assertFails(send('owner-1', wrong, [
    capRow('owner-1', 'e1', 5, 'H', { update: true }),
    capRow('owner-1', 'e2', 5, 'H_2', { update: true }),
    capRow('owner-1', 'e3', 5, 'H_3', { update: true }),
  ]));

  await reseed(async d => {
    for (const id of ['e7', 'e8']) {
      await setDoc(doc(d, 'ledgerEntries', id), {
        id, entryType: 'materials', direction: 'expense', isReversal: false,
        projectId: 'pr1', currency: 'IQD', amount: 1000, qty: 10, unit: 'bag',
        createdBy: 'site-1', entryDate: '2026-12-08', createdAtDevice: 1, deviceId: 'd1', createdAtServer: new Date(),
      });
    }
  });
  const sixIds = ['e1', 'e2', 'e3', 'e6', 'e7', 'e8'];
  for (const pid of sixIds) {
    const spec = pid === 'e7' || pid === 'e8'
      ? { amount: 1000, qty: 10 }
      : BUY[pid];
    const value = h0(1, spec.amount, spec.qty) - h0(0, spec.amount, spec.qty);
    await send('owner-1', [moveRow('owner-1', 'p' + pid, { purchaseId: pid, qty: 1, value })], [
      capRow('owner-1', pid, 1, 'p' + pid, { A0: spec.amount, N0: spec.qty, projectId: 'pr1' }),
    ]);
  }
  const returns = sixIds.map(pid => {
    const spec = pid === 'e7' || pid === 'e8' ? { amount: 1000, qty: 10 } : BUY[pid];
    const value = h0(1, spec.amount, spec.qty) - h0(0, spec.amount, spec.qty);
    return moveRow('owner-1', 'q' + pid, { move: 'return', purchaseId: pid, qty: 1, value });
  });
  const caps = sixIds.map(pid => {
    const spec = pid === 'e7' || pid === 'e8' ? { amount: 1000, qty: 10 } : BUY[pid];
    return capRow('owner-1', pid, 0, 'q' + pid, { update: true, A0: spec.amount, N0: spec.qty, projectId: 'pr1' });
  });
  await assertFails(send('owner-1', returns, caps));
});

function capSeed(pid, over) {
  return Object.assign({
    purchaseId: pid, projectId: 'pr1', currency: 'IQD', A0: 1000000, N0: 3000,
    returnedTotal: 0, returnedQty: 0, outQty: 1000, lastOpId: 'mm1',
    updatedBy: 'owner-1', updatedAtServer: new Date(),
  }, over || {});
}

testSeq('R15 a reversal moves outQty by exactly the original qty', async () => {
  await reseed();
  await send('owner-1', [moveRow('owner-1', 'mm1')], [capRow('owner-1', 'e1', 1000, 'mm1')]);
  await assertSucceeds(send('owner-1', [moveRow('owner-1', 'rev_mm1', {
    reversesId: 'mm1', reversalReason: 'x', value: 333333,
  })], [capRow('owner-1', 'e1', 0, 'rev_mm1', { update: true })]));
  await reseed();
  await send('owner-1', [moveRow('owner-1', 'mm1')], [capRow('owner-1', 'e1', 1000, 'mm1')]);
  await assertFails(send('owner-1', [moveRow('owner-1', 'rev_mm1', {
    reversesId: 'mm1', reversalReason: 'x', value: 333333,
  })], [capRow('owner-1', 'e1', 1, 'rev_mm1', { update: true })]));
  for (const over of [{ A0: 1000001 }, { N0: 3001 }, { returnedQty: 1 }, { projectId: 'pr2' }]) {
    await reseed();
    await send('owner-1', [moveRow('owner-1', 'mm1')], [capRow('owner-1', 'e1', 1000, 'mm1')]);
    await assertFails(send('owner-1', [moveRow('owner-1', 'rev_mm1', {
      reversesId: 'mm1', reversalReason: 'x', value: 333333,
    })], [capRow('owner-1', 'e1', 0, 'rev_mm1', Object.assign({ update: true }, over))]));
  }
  await reseed();
  await send('owner-1', [moveRow('owner-1', 'mm1')], [capRow('owner-1', 'e1', 1000, 'mm1')]);
  await send('owner-1', [moveRow('owner-1', 'ret1', { move: 'return', value: 333333 })], [
    capRow('owner-1', 'e1', 0, 'ret1', { update: true }),
  ]);
  await assertSucceeds(send('owner-1', [moveRow('owner-1', 'rev_ret1', {
    move: 'return', reversesId: 'ret1', reversalReason: 'x', value: 333333,
  })], [capRow('owner-1', 'e1', 1000, 'rev_ret1', { update: true })]));
  await reseed();
  await send('owner-1', [moveRow('owner-1', 'mm1')], [capRow('owner-1', 'e1', 1000, 'mm1')]);
  await send('owner-1', [moveRow('owner-1', 'ret1', { move: 'return', value: 333333 })], [
    capRow('owner-1', 'e1', 0, 'ret1', { update: true }),
  ]);
  await assertFails(send('owner-1', [moveRow('owner-1', 'rev_ret1', {
    move: 'return', reversesId: 'ret1', reversalReason: 'x', value: 333333,
  })], [capRow('owner-1', 'e1', 1001, 'rev_ret1', { update: true })]));
  await reseed();
  await send('owner-1', [moveRow('owner-1', 'mm1')], [capRow('owner-1', 'e1', 1000, 'mm1')]);
  await assertFails(send('owner-1', [moveRow('owner-1', 'rev_mm1', {
    reversesId: 'mm1', reversalReason: 'x', value: 333334,
  })], [capRow('owner-1', 'e1', 0, 'rev_mm1', { update: true })]));

  // Same seed. Only the return qty changes, so the denial is the cap.
  const baseSeed = { returnedQty: 500, outQty: 2000, lastOpId: 'retQ' };
  for (const qty of [500, 1000]) {
    await reseed(async d => {
      await setDoc(doc(d, 'materialMoves', 'retQ'), storedMove('retQ', { move: 'return', qty, value: 1 }));
      await setDoc(doc(d, 'purchaseCaps', 'e1'), capSeed('e1', baseSeed));
    });
    const attempt = send('owner-1', [moveRow('owner-1', 'rev_retQ', {
      move: 'return', qty, value: 1, reversesId: 'retQ', reversalReason: 'x',
    })], [capRow('owner-1', 'e1', 2000 + qty, 'rev_retQ', { update: true, returnedQty: 500 })]);
    if (qty === 500) await assertSucceeds(attempt);
    else await assertFails(attempt);
  }
  await reseed(async d => {
    await setDoc(doc(d, 'materialMoves', 'retE'), storedMove('retE', { move: 'return', qty: 1000, value: 333333 }));
    await setDoc(doc(d, 'purchaseCaps', 'e1'), capSeed('e1', { returnedQty: 500, outQty: 1000, lastOpId: 'retE' }));
  });
  await assertSucceeds(send('owner-1', [moveRow('owner-1', 'rev_retE', {
    move: 'return', qty: 1000, value: 333333, reversesId: 'retE', reversalReason: 'x',
  })], [capRow('owner-1', 'e1', 2000, 'rev_retE', { update: true, returnedQty: 500 })]));
});

testSeq('R17 the counter names the new row of its own purchase', async () => {
  await reseed();
  await send('owner-1', [moveRow('owner-1', 'mm1')], [capRow('owner-1', 'e1', 1000, 'mm1')]);
  await assertFails(send('owner-1', [moveRow('owner-1', 'mm2', { qty: 1000, value: 333334 })], [
    capRow('owner-1', 'e1', 2000, 'mm1', { update: true }),
  ]));
  await assertFails(send('owner-1', [
    moveRow('owner-1', 'mm2', { qty: 1000, value: 333334 }),
    moveRow('owner-1', 'other', { purchaseId: 'e2', qty: 10, value: 50000 }),
  ], [
    capRow('owner-1', 'e1', 2000, 'other', { update: true }),
    capRow('owner-1', 'e2', 10, 'other'),
  ]));
  await assertFails(send('owner-1', [moveRow('owner-1', 'mm3', { qty: 1000, value: 333334 })], [
    capRow('owner-1', 'e1', 2000, 'missing', { update: true }),
  ]));
  await assertFails(send('owner-1', [
    moveRow('owner-1', 'x1', { purchaseId: 'e1', qty: 1000, value: 333334 }),
    moveRow('owner-1', 'x2', { purchaseId: 'e2', qty: 10, value: 50000 }),
  ], [
    capRow('owner-1', 'e1', 2000, 'x2', { update: true }),
    capRow('owner-1', 'e2', 10, 'x1'),
  ]));
  await reseed();
  await assertSucceeds(send('owner-1', [
    moveRow('owner-1', 'x1', { purchaseId: 'e1', qty: 1000, value: 333333 }),
    moveRow('owner-1', 'x2', { purchaseId: 'e2', qty: 10, value: 50000 }),
  ], [
    capRow('owner-1', 'e1', 1000, 'x1'),
    capRow('owner-1', 'e2', 10, 'x2'),
  ]));

  // R17b: two supplies of 1000 on e1 in ONE batch (ids d1, d2, value 333333 each) with ONE counter create (outQty 1000, lastOpId d1): DENIED; twin: the same batch with only d1: ALLOWED.
  await reseed();
  await assertFails(send('owner-1', [
    moveRow('owner-1', 'd1', { qty: 1000, value: 333333 }),
    moveRow('owner-1', 'd2', { qty: 1000, value: 333333 }),
  ], [capRow('owner-1', 'e1', 1000, 'd1')]));
  await reseed();
  await assertSucceeds(send('owner-1', [
    moveRow('owner-1', 'd1', { qty: 1000, value: 333333 }),
  ], [capRow('owner-1', 'e1', 1000, 'd1')]));

  // R17c: seed (admin) supply mm1, its reversal rev_mm1, supply mm2, counter out 1000 lastOpId mm2; the owner writes the counter ALONE with outQty 0, lastOpId rev_mm1: DENIED; then the owner cancels purchase e1: DENIED (units still out).
  await reseed(async d => {
    await setDoc(doc(d, 'materialMoves', 'mm1'), storedMove('mm1', { value: 333333 }));
    await setDoc(doc(d, 'materialMoves', 'rev_mm1'), storedMove('rev_mm1', {
      reversesId: 'mm1', reversalReason: 'x', value: 333333,
    }));
    await setDoc(doc(d, 'materialMoves', 'mm2'), storedMove('mm2', { value: 333334 }));
    await setDoc(doc(d, 'purchaseCaps', 'e1'), capSeed('e1', { outQty: 1000, lastOpId: 'mm2' }));
  });
  await assertFails(send('owner-1', [], [
    capRow('owner-1', 'e1', 0, 'rev_mm1', { update: true }),
  ]));
  await assertFails(setDoc(doc(db('owner-1'), 'ledgerEntries', 'rev_e1'), purchaseRev('owner-1', 'e1')));
});

testSeq('R18 a grouped row is reversed only with its siblings', async () => {
  async function plantGroup(size) {
    await reseed();
    const ids = size === 3 ? ['G', 'G_2', 'G_3'] : ['H', 'H_2'];
    const pids = ['e1', 'e2', 'e3'];
    const values = [3333, 50000, 30000];
    const rows = [];
    const caps = [];
    for (let i = 0; i < size; i++) {
      rows.push(moveRow('owner-1', ids[i], Object.assign({
        purchaseId: pids[i], qty: 10, value: values[i],
      }, groupFields(ids[0], size, 10 * size))));
      caps.push(capRow('owner-1', pids[i], 10, ids[i]));
    }
    await send('owner-1', rows, caps);
    return ids;
  }
  await plantGroup(3);
  await assertFails(send('owner-1', [moveRow('owner-1', 'rev_G_2', {
    purchaseId: 'e2', qty: 10, value: 50000, reversesId: 'G_2', reversalReason: 'x', groupId: 'G', groupSize: 3, groupQty: 30,
  })], [capRow('owner-1', 'e2', 0, 'rev_G_2', { update: true })]));
  await assertFails(send('owner-1', [
    moveRow('owner-1', 'rev_G', {
      qty: 10, value: 3333, reversesId: 'G', reversalReason: 'x', groupId: 'G', groupSize: 3, groupQty: 30,
    }),
    moveRow('owner-1', 'rev_G_2', {
      purchaseId: 'e2', qty: 10, value: 50000, reversesId: 'G_2', reversalReason: 'x', groupId: 'G', groupSize: 3, groupQty: 30,
    }),
  ], [
    capRow('owner-1', 'e1', 0, 'rev_G', { update: true }),
    capRow('owner-1', 'e2', 0, 'rev_G_2', { update: true }),
  ]));
  await assertSucceeds(send('owner-1', [
    moveRow('owner-1', 'rev_G', {
      qty: 10, value: 3333, reversesId: 'G', reversalReason: 'x', groupId: 'G', groupSize: 3, groupQty: 30,
    }),
    moveRow('owner-1', 'rev_G_2', {
      purchaseId: 'e2', qty: 10, value: 50000, reversesId: 'G_2', reversalReason: 'x', groupId: 'G', groupSize: 3, groupQty: 30,
    }),
    moveRow('owner-1', 'rev_G_3', {
      purchaseId: 'e3', qty: 10, value: 30000, reversesId: 'G_3', reversalReason: 'x', groupId: 'G', groupSize: 3, groupQty: 30,
    }),
  ], [
    capRow('owner-1', 'e1', 0, 'rev_G', { update: true }),
    capRow('owner-1', 'e2', 0, 'rev_G_2', { update: true }),
    capRow('owner-1', 'e3', 0, 'rev_G_3', { update: true }),
  ]));
  await plantGroup(2);
  await assertSucceeds(send('owner-1', [
    moveRow('owner-1', 'rev_H', {
      qty: 10, value: 3333, reversesId: 'H', reversalReason: 'x', groupId: 'H', groupSize: 2, groupQty: 20,
    }),
    moveRow('owner-1', 'rev_H_2', {
      purchaseId: 'e2', qty: 10, value: 50000, reversesId: 'H_2', reversalReason: 'x', groupId: 'H', groupSize: 2, groupQty: 20,
    }),
  ], [
    capRow('owner-1', 'e1', 0, 'rev_H', { update: true }),
    capRow('owner-1', 'e2', 0, 'rev_H_2', { update: true }),
  ]));
  await reseed();
  await send('owner-1', [moveRow('owner-1', 'solo')], [capRow('owner-1', 'e1', 1000, 'solo')]);
  await assertSucceeds(send('owner-1', [moveRow('owner-1', 'rev_solo', {
    reversesId: 'solo', reversalReason: 'x', value: 333333,
  })], [capRow('owner-1', 'e1', 0, 'rev_solo', { update: true })]));
});

testSeq('R19 a counter has only its frozen fields', async () => {
  await reseed();
  const badCaps = [
    capRow('owner-1', 'e1', 1000, 'mm1', { A0: 999 }),
    capRow('owner-1', 'e1', 1000, 'mm1', { N0: 2999 }),
    capRow('owner-1', 'e1', 1000, 'mm1', { projectId: 'pr2' }),
    capRow('owner-1', 'e1', 1000, 'mm1', { currency: 'USD' }),
    capRow('owner-1', 'e1', 1000, 'mm1', { extra: 1 }),
    capRow('owner-1', 'e1', 1000, 'mm1', { returnedQty: 1 }),
    capRow('owner-1', 'e1', -1, 'mm1'),
    capRow('owner-1', 'e1', 1.5, 'mm1'),
    capRow('owner-1', 'e1', 1000, 'mm1', { updatedBy: 'site-1' }),
    capRow('owner-1', 'e1', 1000, 'mm1', { updatedAtServer: new Date('2020-01-01') }),
    capRow('owner-1', 'e1', 1000, 'mm1', { purchaseId: 'e2', docId: 'e1' }),
  ];
  for (const cap of badCaps) {
    await assertFails(send('owner-1', [moveRow('owner-1', 'mm1')], [cap]));
  }
  const missing = capRow('owner-1', 'e1', 1000, 'mm1');
  delete missing.currency;
  await assertFails(send('owner-1', [moveRow('owner-1', 'mm1')], [missing]));
  await send('owner-1', [moveRow('owner-1', 'mm1')], [capRow('owner-1', 'e1', 1000, 'mm1')]);
  for (const over of [{ A0: 1 }, { N0: 2 }, { projectId: 'pr2' }, { currency: 'USD' }, { purchaseId: 'e2', docId: 'e1' }]) {
    await assertFails(send('owner-1', [moveRow('owner-1', 'mm2', { qty: 1000, value: 333334 })], [
      capRow('owner-1', 'e1', 2000, 'mm2', Object.assign({ update: true }, over)),
    ]));
  }
});

testSeq('R20 a move has exactly the supply fields', async () => {
  await reseed();
  await assertFails(send('owner-1', [moveRow('owner-1', 'mm1', { docType: 'materialMove' })], [capRow('owner-1', 'e1', 1000, 'mm1')]));
  await assertFails(send('owner-1', [moveRow('owner-1', 'mm1', { extra: 1 })], [capRow('owner-1', 'e1', 1000, 'mm1')]));
  const required = ['id', 'move', 'agreementId', 'partyId', 'projectId', 'purchaseId', 'qty', 'unit', 'value', 'deduct', 'txnDate', 'createdAtDevice', 'createdBy', 'createdAtServer', 'deviceId'];
  for (const key of required) {
    const row = moveRow('owner-1', 'mm1');
    row.docPath = 'mm1';
    delete row[key];
    await assertFails(send('owner-1', [row], [capRow('owner-1', 'e1', 1000, 'mm1')]));
  }
  await assertFails(send('owner-1', [moveRow('owner-1', 'mm1', { id: 'other' })], [capRow('owner-1', 'e1', 1000, 'mm1')]));
  for (const move of ['closeOut', 'roundSettle', 'x']) {
    await assertFails(send('owner-1', [moveRow('owner-1', 'mm1', { move })], [capRow('owner-1', 'e1', 1000, 'mm1')]));
  }
  for (const qty of [0, 1.5, 100000001]) {
    await assertFails(send('owner-1', [moveRow('owner-1', 'mm1', { qty })], [capRow('owner-1', 'e1', qty, 'mm1')]));
  }
  await assertFails(send('owner-1', [moveRow('owner-1', 'mm1', { value: 10000000001 })], [capRow('owner-1', 'e1', 1000, 'mm1')]));
  await assertFails(send('owner-1', [moveRow('owner-1', 'mm1', { txnDate: '08-12-2026' })], [capRow('owner-1', 'e1', 1000, 'mm1')]));
  await assertFails(send('owner-1', [moveRow('owner-1', 'mm1', { note: 'n'.repeat(501) })], [capRow('owner-1', 'e1', 1000, 'mm1')]));
  await assertFails(send('owner-1', [moveRow('owner-1', 'G', { groupId: 'G', groupSize: 4, groupQty: 1000 })], [capRow('owner-1', 'e1', 1000, 'G')]));
  await assertFails(send('owner-1', [moveRow('owner-1', 'G_3', { groupId: 'G', groupSize: 2, groupQty: 1000 })], [capRow('owner-1', 'e1', 1000, 'G_3')]));
  await assertFails(send('owner-1', [moveRow('owner-1', 'G', { groupId: 'G' })], [capRow('owner-1', 'e1', 1000, 'G')]));
  await assertFails(send('owner-1', [moveRow('owner-1', 'mm.1')], [capRow('owner-1', 'e1', 1000, 'mm.1')]));
});
