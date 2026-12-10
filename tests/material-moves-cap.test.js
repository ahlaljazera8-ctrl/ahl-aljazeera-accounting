// Pure purchase-counter helpers, and the flush decisions writeMoveCapped makes with a fake Firestore.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const Sync = /** @type {any} */ (require('../public/sync.js'));
const Status = require('../public/sync-status.js');
const MaterialSupply = require('../public/material-supply.js');

const ROOT = path.join(__dirname, '..');

function purchase(over) {
  return Object.assign({
    id: 'e1', entryType: 'materials', direction: 'expense', isReversal: false,
    amount: 1000000, qty: 3000, projectId: 'pr1', currency: 'IQD', unit: 'bag',
  }, over);
}
function cap(out, over) {
  return Object.assign({
    purchaseId: 'e1', projectId: 'pr1', currency: 'IQD', A0: 1000000, N0: 3000,
    returnedTotal: 0, returnedQty: 0, outQty: out, lastOpId: 'prev',
  }, over);
}
function step(over) {
  return Sync.moveCapStep(Object.assign({
    op: { opId: 'mm', purchaseId: 'e1', kind: 'supply', qty: 1000 },
    prev: null,
    purchase: purchase(),
    purchaseLive: true,
    original: null,
  }, over));
}
function h0(x, A0, N0) {
  return Number((2n * BigInt(x) * BigInt(A0) + BigInt(N0)) / (2n * BigInt(N0)));
}

test('S3b-T1 moveCapOpOf names supply, return, and both reversals, and ignores the rest', () => {
  const supply = { id: 'mm1', move: 'supply', purchaseId: 'e1', qty: 1000 };
  const back = { id: 'mm2', move: 'return', purchaseId: 'e1', qty: 40 };
  assert.deepEqual(Sync.moveCapOpOf(supply), { opId: 'mm1', purchaseId: 'e1', kind: 'supply', qty: 1000 });
  assert.deepEqual(Sync.moveCapOpOf(back), { opId: 'mm2', purchaseId: 'e1', kind: 'return', qty: 40 });
  const supplyRev = { id: 'rev_mm1', move: 'supply', purchaseId: 'e1', qty: 1000, reversesId: 'mm1' };
  const returnRev = { id: 'rev_mm2', move: 'return', purchaseId: 'e1', qty: 40, reversesId: 'mm2' };
  assert.deepEqual(Sync.moveCapOpOf(supplyRev), { opId: 'rev_mm1', purchaseId: 'e1', kind: 'supplyRev', qty: 1000 });
  assert.deepEqual(Sync.moveCapOpOf(returnRev), { opId: 'rev_mm2', purchaseId: 'e1', kind: 'returnRev', qty: 40 });
  assert.equal(Sync.moveCapOpOf({ id: 'co', move: 'closeOut', purchaseId: 'e1', qty: 1 }), null);
  assert.equal(Sync.moveCapOpOf({ id: 'rs', move: 'roundSettle', purchaseId: 'e1', qty: 1 }), null);
  assert.equal(Sync.moveCapOpOf({ id: 'mm', move: 'supply', qty: 1 }), null);
  assert.equal(Sync.moveCapOpOf({ id: 'mm', move: 'supply', purchaseId: 'e1', qty: 0 }), null);
  assert.equal(Sync.moveCapOpOf({ id: 'mm', move: 'supply', purchaseId: 'e1', qty: 1.5 }), null);
  assert.equal(Sync.moveCapOpOf({ move: 'supply', purchaseId: 'e1', qty: 1 }), null);
  assert.equal(Sync.MOVE_CAP_COLLECTION, 'purchaseCaps');
});

test('S3b-T2 moveCapStep supply vectors', () => {
  const first = step({});
  assert.equal(first.ok, true);
  assert.equal(first.value, 333333);
  assert.equal(first.cap.outQty, 1000);
  assert.equal(first.cap.A0, 1000000);
  assert.equal(first.cap.N0, 3000);
  assert.equal(first.cap.returnedQty, 0);
  assert.equal(first.cap.lastOpId, 'mm');
  const second = step({ prev: cap(1000), op: { opId: 'mm2', purchaseId: 'e1', kind: 'supply', qty: 1000 } });
  assert.equal(second.ok, true);
  assert.equal(second.value, 333334);
  assert.equal(second.cap.outQty, 2000);
  const third = step({ prev: cap(2000), op: { opId: 'mm3', purchaseId: 'e1', kind: 'supply', qty: 1000 } });
  assert.equal(third.ok, true);
  assert.equal(third.value, 333333);
  assert.equal(third.cap.outQty, 3000);
  assert.equal(first.value + second.value + third.value, 1000000);
  assert.deepEqual(step({ prev: cap(3000), op: { opId: 'mm4', purchaseId: 'e1', kind: 'supply', qty: 1 } }), { ok: false, reason: 'over' });
  const tight = cap(2000, { returnedQty: 500 });
  assert.deepEqual(step({ prev: tight, op: { opId: 'mm5', purchaseId: 'e1', kind: 'supply', qty: 600 } }), { ok: false, reason: 'over' });
  const room = step({ prev: tight, op: { opId: 'mm6', purchaseId: 'e1', kind: 'supply', qty: 500 } });
  assert.equal(room.ok, true);
  assert.equal(room.cap.outQty, 2500);
  assert.equal(room.cap.returnedQty, 500);
  assert.deepEqual(step({ purchaseLive: false }), { ok: false, reason: 'dead' });
  assert.deepEqual(step({ purchase: purchase({ qty: undefined }) }), { ok: false, reason: 'noqty' });
  assert.deepEqual(step({ purchase: purchase({ qty: 0 }) }), { ok: false, reason: 'noqty' });
  assert.deepEqual(step({ purchase: purchase({ qty: 2.5 }) }), { ok: false, reason: 'noqty' });
  assert.deepEqual(step({ purchase: purchase({ amount: 1000, qty: undefined }) }), { ok: false, reason: 'noqty' });
  assert.deepEqual(step({ purchase: purchase({ direction: 'income' }) }), { ok: false, reason: 'purchase' });
  assert.deepEqual(step({ purchase: purchase({ isReversal: true }) }), { ok: false, reason: 'purchase' });
  assert.deepEqual(step({ purchase: null }), { ok: false, reason: 'purchase' });
  const big = { amount: 10000000000, qty: 100000000, projectId: 'pr1', currency: 'IQD' };
  const low = step({
    purchase: purchase(big),
    op: { opId: 'wide', purchaseId: 'e1', kind: 'supply', qty: 99999999 },
  });
  const lowExpect = h0(99999999, 10000000000, 100000000) - h0(0, 10000000000, 100000000);
  assert.equal(low.ok, true);
  assert.equal(low.value, lowExpect);
  assert.equal(Number.isSafeInteger(low.value), true);
  const high = step({
    purchase: purchase(big),
    prev: cap(99999999, { A0: 10000000000, N0: 100000000 }),
    op: { opId: 'wide2', purchaseId: 'e1', kind: 'supply', qty: 1 },
  });
  const highExpect = h0(100000000, 10000000000, 100000000) - h0(99999999, 10000000000, 100000000);
  assert.equal(high.ok, true);
  assert.equal(high.value, highExpect);
  assert.equal(Number.isSafeInteger(high.value), true);
});

test('S3b-T3 moveCapStep return vectors', () => {
  const back = step({
    prev: cap(3000),
    op: { opId: 'r1', purchaseId: 'e1', kind: 'return', qty: 1000 },
  });
  assert.equal(back.ok, true);
  assert.equal(back.value, 333333);
  assert.equal(back.cap.outQty, 2000);
  const mid = step({
    prev: cap(2000),
    op: { opId: 'r2', purchaseId: 'e1', kind: 'return', qty: 1000 },
  });
  assert.equal(mid.ok, true);
  assert.equal(mid.value, 333334);
  assert.equal(mid.cap.outQty, 1000);
  const last = step({
    prev: cap(1000),
    op: { opId: 'r3', purchaseId: 'e1', kind: 'return', qty: 1000 },
  });
  assert.equal(last.ok, true);
  assert.equal(last.value, 333333);
  assert.equal(last.cap.outQty, 0);
  assert.deepEqual(step({
    prev: cap(1000),
    op: { opId: 'r4', purchaseId: 'e1', kind: 'return', qty: 1001 },
  }), { ok: false, reason: 'out' });
  assert.deepEqual(step({
    prev: null,
    op: { opId: 'r5', purchaseId: 'e1', kind: 'return', qty: 1 },
  }), { ok: false, reason: 'out' });
  const ignored = step({
    prev: cap(1000),
    purchaseLive: false,
    op: { opId: 'r6', purchaseId: 'e1', kind: 'return', qty: 1000 },
  });
  assert.equal(ignored.ok, true);
  assert.equal(ignored.value, 333333);
});

test('S3b-T4 moveCapStep reversal vectors', () => {
  const original = { move: 'supply', qty: 1000, purchaseId: 'e1', value: 333333 };
  const freed = step({
    prev: cap(3000),
    original,
    op: { opId: 'rev_mm', purchaseId: 'e1', kind: 'supplyRev', qty: 1000 },
  });
  assert.equal(freed.ok, true);
  assert.equal(freed.value, 333333);
  assert.equal(freed.cap.outQty, 2000);
  assert.deepEqual(step({
    prev: cap(500),
    original,
    op: { opId: 'rev_mm', purchaseId: 'e1', kind: 'supplyRev', qty: 1000 },
  }), { ok: false, reason: 'out' });
  const raised = step({
    prev: cap(2000),
    original: { move: 'return', qty: 1000, purchaseId: 'e1', value: 333333 },
    op: { opId: 'rev_r', purchaseId: 'e1', kind: 'returnRev', qty: 1000 },
  });
  assert.equal(raised.ok, true);
  assert.equal(raised.value, 333333);
  assert.equal(raised.cap.outQty, 3000);
  assert.deepEqual(step({
    prev: cap(2000, { returnedQty: 1 }),
    original: { move: 'return', qty: 1000, purchaseId: 'e1', value: 333333 },
    op: { opId: 'rev_r', purchaseId: 'e1', kind: 'returnRev', qty: 1000 },
  }), { ok: false, reason: 'over' });
  assert.deepEqual(step({
    prev: cap(2000),
    original: null,
    op: { opId: 'rev_r', purchaseId: 'e1', kind: 'returnRev', qty: 1000 },
  }), { ok: false, reason: 'original' });
  assert.deepEqual(step({
    prev: cap(3000),
    original: { move: 'supply', qty: 1000, purchaseId: 'e2', value: 333333 },
    op: { opId: 'rev_mm', purchaseId: 'e1', kind: 'supplyRev', qty: 1000 },
  }), { ok: false, reason: 'original' });
  assert.deepEqual(step({
    prev: cap(3000),
    original: { move: 'return', qty: 1000, purchaseId: 'e1', value: 333333 },
    op: { opId: 'rev_mm', purchaseId: 'e1', kind: 'supplyRev', qty: 1000 },
  }), { ok: false, reason: 'original' });
  assert.deepEqual(step({
    prev: cap(2000),
    purchaseLive: false,
    original: { move: 'return', qty: 1000, purchaseId: 'e1', value: 333333 },
    op: { opId: 'rev_r', purchaseId: 'e1', kind: 'returnRev', qty: 1000 },
  }), { ok: false, reason: 'dead' });
  const deadSupply = step({
    prev: cap(3000),
    purchaseLive: false,
    original,
    op: { opId: 'rev_mm', purchaseId: 'e1', kind: 'supplyRev', qty: 1000 },
  });
  assert.equal(deadSupply.ok, true);
  assert.equal(deadSupply.value, 333333);
  assert.equal(deadSupply.cap.outQty, 2000);
});

test('S3b-T5 the twin matches the supply module and lots that sum to N0 sum to A0', () => {
  const amounts = [1, 7, 1000, 1000000, 999999999];
  const qtys = [1, 3, 7, 3000];
  for (const A0 of amounts) {
    for (const N0 of qtys) {
      const bounds = [0, 1, Math.floor(N0 / 2), N0 - 1];
      for (const o of bounds) {
        for (const q of [1, Math.max(1, N0 - o)]) {
          if (o + q > N0) continue;
          const got = step({
            purchase: purchase({ amount: A0, qty: N0 }),
            prev: o === 0 ? null : cap(o, { A0, N0 }),
            op: { opId: 'g', purchaseId: 'e1', kind: 'supply', qty: q },
          });
          const preview = MaterialSupply.previewValue(o, q, A0, N0);
          assert.equal(got.ok, true, A0 + ' ' + N0 + ' ' + o + ' ' + q);
          assert.deepEqual(preview.errors, []);
          assert.equal(got.value, preview.value);
          if (q <= o) {
            const back = step({
              purchase: purchase({ amount: A0, qty: N0 }),
              prev: cap(o, { A0, N0 }),
              op: { opId: 'b', purchaseId: 'e1', kind: 'return', qty: q },
            });
            const mirrored = MaterialSupply.returnValue(o, q, A0, N0);
            assert.equal(back.ok, true);
            assert.equal(back.value, mirrored.value);
          }
        }
      }
      const parts = N0 === 3000 ? [1000, 1000, 1000] : N0 === 7 ? [2, 2, 3] : Array.from({ length: N0 }, () => 1);
      let out = 0;
      let sum = 0;
      for (const q of parts) {
        const got = step({
          purchase: purchase({ amount: A0, qty: N0 }),
          prev: out === 0 ? null : cap(out, { A0, N0 }),
          op: { opId: 'lot', purchaseId: 'e1', kind: 'supply', qty: q },
        });
        assert.equal(got.ok, true);
        sum += got.value;
        out += q;
      }
      assert.equal(sum, A0);
    }
  }
});

function loadBox(suffix) {
  /** @type {ReturnType<typeof setTimeout>[]} */
  const timers = [];
  const context = {
    console,
    setTimeout(fn, ms) { const id = setTimeout(fn, ms); timers.push(id); return id; },
    clearTimeout(id) { clearTimeout(id); },
    Map, Set, Object, Array, String, Number, Promise, Error, TypeError, URL, URLSearchParams,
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
    cache: {},
    K: {
      projects: 'projects', entries: 'entries', outbox: 'outbox', finance: 'projectFinance',
      terms: 'subcontractTerms', subcontracts: 'subcontracts', amendments: 'subcontractAmendments',
      foremen: 'foremen', foremanMoves: 'foremanMoves', parties: 'parties', agreements: 'agreements',
      accountTxns: 'accountTxns', statementApprovals: 'statementApprovals', laborReviews: 'laborReviews',
      materialMoves: 'materialMoves', syncErrors: 'syncErrors', sessionUser: 'sessionUser',
      statusPending: 'statusPending', pullWatermark: 'pullWatermark',
    },
  };
  context.window = context;
  context.globalThis = context;
  context.location = { href: 'http://127.0.0.1/index.html', search: '' };
  context.FIREBASE_CONFIG = { apiKey: 'demo', projectId: 'ahl-aljazeera-accounting', authDomain: 'localhost' };
  context.get = (k, d) => (context.cache[k] === undefined ? d : JSON.parse(JSON.stringify(context.cache[k])));
  context.set = (k, v) => { context.cache[k] = JSON.parse(JSON.stringify(v)); };
  context.dropTimers = () => { while (timers.length) clearTimeout(timers.pop()); };
  vm.createContext(context);
  for (const file of ['ledger.js', 'sync.js', 'sync-status.js']) {
    vm.runInContext(fs.readFileSync(path.join(ROOT, 'public', file), 'utf8'), context, { filename: file });
  }
  const clientSrc = fs.readFileSync(path.join(ROOT, 'public/firebase-client.js'), 'utf8') + (suffix || '');
  vm.runInContext(clientSrc, context, { filename: 'firebase-client.js' });
  return context;
}

function snap(exists, data) {
  const body = data || null;
  return { exists() { return exists; }, data() { return body; } };
}

function supplyRow(over) {
  return Object.assign({
    id: 'mm1', docType: 'materialMove', move: 'supply', agreementId: 'a1', partyId: 'p1',
    projectId: 'pr1', purchaseId: 'e1', qty: 1000, unit: 'bag', value: 1, deduct: false,
    txnDate: '2026-12-08', createdBy: 'owner-a', deviceId: 'phone', createdAtDevice: 1,
  }, over);
}

/**
 * @param {{ counter?: any, purchase?: any, live?: boolean, row?: any, original?: any, reads?: string[], writes?: any[] }} spec
 */
function fakeFs(spec) {
  const state = {
    attempts: 0,
    counter: spec.counter === undefined ? null : spec.counter,
    purchase: spec.purchase === undefined ? purchase() : spec.purchase,
    live: spec.live !== false,
    row: spec.row || null,
    original: spec.original || null,
    reads: spec.reads || [],
    writes: spec.writes || [],
  };
  const fsMod = {
    memoryLocalCache() { return {}; },
    initializeFirestore() { return {}; },
    getFirestore() { return {}; },
    connectFirestoreEmulator() {},
    clearIndexedDbPersistence() { return Promise.resolve(); },
    terminate() { return Promise.resolve(); },
    serverTimestamp() { return { serverTimestamp: true }; },
    doc(_db, col, id) { return { col, id: String(id) }; },
    collection() { return {}; },
    query(col) { return col; },
    where() { return {}; },
    getDocsFromServer() { return Promise.resolve({ docs: [] }); },
    getDocFromServer(ref) {
      if (ref.col === 'purchaseCaps') return Promise.resolve(snap(!!state.counter, state.counter));
      if (ref.col === 'ledgerEntries' && ref.id === 'e1') return Promise.resolve(snap(!!state.purchase, state.purchase));
      if (ref.id === 'rev_e1') return Promise.resolve(snap(!state.live, { id: 'rev_e1' }));
      return Promise.resolve(snap(false, null));
    },
    setDoc(ref, data) { state.writes.push({ col: ref.col, id: ref.id, data }); return Promise.resolve(); },
    updateDoc() { return Promise.resolve(); },
    Timestamp: { fromMillis(n) { return n; } },
    async runTransaction(_db, fn) {
      state.attempts += 1;
      const tx = {
        async get(ref) {
          state.reads.push(ref.col + '/' + ref.id);
          if (ref.col === 'materialMoves' && ref.id === 'mm1') return snap(!!state.row, state.row);
          if (ref.col === 'materialMoves') return snap(!!state.original && state.original.id === ref.id, state.original);
          if (ref.col === 'purchaseCaps') return snap(!!state.counter, state.counter);
          if (ref.col === 'ledgerEntries' && ref.id === 'e1') return snap(!!state.purchase, state.purchase);
          if (ref.id === 'rev_e1') return snap(!state.live, { id: 'rev_e1' });
          return snap(false, null);
        },
        set(ref, data) { state.writes.push({ col: ref.col, id: ref.id, data }); },
      };
      await fn(tx);
    },
  };
  return { fsMod, state };
}

async function client(fsMod) {
  const context = loadBox();
  context.set(context.K.sessionUser, { uid: 'owner-a', role: 'owner', active: true, displayName: 'Owner' });
  const real = await context.createFirebaseClient({
    initializeApp() { return { name: '[DEFAULT]' }; },
    deleteApp() { return Promise.resolve(); },
    getApps() { return []; },
    authMod: {
      getAuth() { return { authStateReady() { return Promise.resolve(); }, currentUser: { uid: 'owner-a' } }; },
      connectAuthEmulator() {},
      signOut() { return Promise.resolve(); },
    },
    fsMod,
  }, context.fbGeneration);
  if (!real || !real.writeLocal) throw new Error('writeLocal missing');
  return { context, real };
}

test('S3b-T6 writeMoveCapped reads in order, stores the server value, and retries a moved counter', async () => {
  const fresh = fakeFs({});
  const box = await client(fresh.fsMod);
  await box.real.writeLocal(supplyRow({ value: 1 }));
  assert.deepEqual(fresh.state.reads, [
    'materialMoves/mm1', 'purchaseCaps/e1', 'ledgerEntries/e1', 'ledgerEntries/rev_e1',
  ]);
  const row = fresh.state.writes.find(item => item.col === 'materialMoves');
  const counter = fresh.state.writes.find(item => item.col === 'purchaseCaps');
  assert.equal(row.data.value, 333333);
  assert.equal(row.data.createdAtServer.serverTimestamp, true);
  assert.equal(counter.data.outQty, 1000);
  assert.equal(counter.data.updatedBy, 'owner-a');
  assert.equal(counter.data.lastOpId, 'mm1');

  const present = fakeFs({ row: supplyRow() });
  const again = await client(present.fsMod);
  await assert.rejects(() => again.real.writeLocal(supplyRow()), (/** @type {{ code?: string }} */ err) => err.code === 'already-exists');

  const refused = fakeFs({ counter: cap(3000) });
  const over = await client(refused.fsMod);
  await assert.rejects(
    () => over.real.writeLocal(supplyRow({ qty: 1, value: 1 })),
    (/** @type {{ client?: boolean, moveRefused?: string, capOver?: boolean }} */ err) => err.client === true && err.moveRefused === 'over' && err.capOver !== true,
  );

  const retry = fakeFs({ counter: cap(1000, { lastOpId: 'old' }) });
  let retryCalls = 0;
  retry.fsMod.runTransaction = async (_db, fn) => {
    retryCalls += 1;
    const seen = retryCalls === 1 ? cap(0, { lastOpId: 'old' }) : cap(1000, { lastOpId: 'other' });
    const tx = {
      async get(ref) {
        retry.state.reads.push(ref.col + '/' + ref.id);
        if (ref.col === 'materialMoves') return snap(false, null);
        if (ref.col === 'purchaseCaps') return snap(true, seen);
        if (ref.col === 'ledgerEntries' && ref.id === 'e1') return snap(true, purchase());
        if (ref.id === 'rev_e1') return snap(false, null);
        return snap(false, null);
      },
      set(ref, data) { retry.state.writes.push({ col: ref.col, id: ref.id, data }); },
    };
    await fn(tx);
    if (retryCalls === 1) {
      retry.state.counter = cap(1000, { lastOpId: 'other' });
      throw { code: 'permission-denied' };
    }
  };
  const retried = await client(retry.fsMod);
  await retried.real.writeLocal(supplyRow({ value: 333334 }));
  assert.equal(retryCalls, 2);

  const stuck = fakeFs({ counter: cap(0, { lastOpId: 'same' }) });
  stuck.fsMod.runTransaction = async (_db, fn) => {
    stuck.state.attempts += 1;
    const tx = {
      async get(ref) {
        if (ref.col === 'purchaseCaps') return snap(true, cap(0, { lastOpId: 'same' }));
        if (ref.col === 'ledgerEntries' && ref.id === 'e1') return snap(true, purchase());
        if (ref.id === 'rev_e1') return snap(false, null);
        return snap(false, null);
      },
      set() {},
    };
    await fn(tx);
    throw { code: 'permission-denied' };
  };
  const deny = await client(stuck.fsMod);
  await assert.rejects(() => deny.real.writeLocal(supplyRow()), (/** @type {{ code?: string }} */ err) => err.code === 'permission-denied');
  assert.equal(stuck.state.attempts, 1);

  const spinning = fakeFs({ counter: cap(0, { lastOpId: 'spin' }) });
  spinning.fsMod.runTransaction = async () => {
    spinning.state.attempts += 1;
    spinning.state.counter = cap(0, { lastOpId: 'spin-' + spinning.state.attempts });
    throw { code: 'permission-denied' };
  };
  const abort = await client(spinning.fsMod);
  await assert.rejects(() => abort.real.writeLocal(supplyRow()), (/** @type {{ code?: string }} */ err) => err.code === 'aborted');
  assert.equal(spinning.state.attempts, 3);

  const revReads = [];
  const revFs = fakeFs({
    counter: cap(1000),
    original: { id: 'mm0', move: 'supply', qty: 1000, purchaseId: 'e1', value: 333333 },
    reads: revReads,
  });
  const revBox = await client(revFs.fsMod);
  await revBox.real.writeLocal(supplyRow({
    id: 'rev_mm0', move: 'supply', qty: 1000, value: 1, reversesId: 'mm0', reversalReason: 'x',
  }));
  assert.deepEqual(revReads.slice(0, 5), [
    'materialMoves/rev_mm0', 'purchaseCaps/e1', 'ledgerEntries/e1', 'ledgerEntries/rev_e1', 'materialMoves/mm0',
  ]);
  const revRow = revFs.state.writes.find(item => item.col === 'materialMoves');
  assert.equal(revRow.data.value, 333333);

  const closeFs = fakeFs({});
  const closeBox = await client(closeFs.fsMod);
  await closeBox.real.writeLocal(supplyRow({ id: 'co1', move: 'closeOut', qty: 1, value: 1 }));
  assert.equal(closeFs.state.attempts, 0);
  assert.equal(closeFs.state.writes.some(item => item.col === 'materialMoves' && item.id === 'co1'), true);

  const advanceFs = fakeFs({});
  let advanceTx = 0;
  advanceFs.fsMod.runTransaction = async (_db, fn) => {
    advanceTx += 1;
    const tx = {
      async get(ref) {
        if (ref.id === 'ret-new') return snap(false, null);
        if (ref.col === 'advanceCaps') return snap(false, null);
        if (ref.id === 'adv') return snap(true, { id: 'adv', kind: 'body', purpose: 'advanceLabor', amount: 100000, partyId: 'p', projectId: 'pr1', currency: 'IQD' });
        if (ref.id === 'rev_adv') return snap(false, null);
        return snap(false, null);
      },
      set(ref) { advanceFs.state.writes.push(ref.col); },
    };
    await fn(tx);
  };
  advanceFs.fsMod.getDocsFromServer = () => Promise.resolve({ docs: [] });
  const advanceBox = await client(advanceFs.fsMod);
  await advanceBox.real.writeLocal({
    id: 'ret-new', docType: 'accountTxn', kind: 'body', purpose: 'returnAdvance', amount: 1000,
    targetId: 'adv', projectId: 'pr1', partyId: 'p', ledger: 'labor', currency: 'IQD', fxRate: 1,
    createdBy: 'owner-a', deviceId: 'phone',
  });
  assert.equal(advanceTx, 1);
  assert.equal(advanceFs.state.writes.includes('advanceCaps'), true);
  assert.equal(advanceFs.state.writes.includes('purchaseCaps'), false);
});

test('S3b-T7 flush adopts the server value and a refusal stays the generic rejection', async () => {
  const local = supplyRow({ value: 333333 });
  const remote = Object.assign({}, local, { value: 333334, createdAtServer: 1700000000123 });
  delete remote.docType;
  const adopted = await Sync.flushOutbox({
    ids: [local.id],
    load: () => local,
    write: async () => {},
    readServer: async () => remote,
  });
  assert.deepEqual(adopted.synced, [local.id]);
  assert.equal(adopted.adopted.length, 1);
  assert.equal(adopted.adopted[0].remote.value, 333334);
  const context = loadBox('\nthis.commitAccountFlush = commitAccountFlush;\n');
  context.set(context.K.materialMoves, [local]);
  context.commitAccountFlush({ adopted: adopted.adopted });
  const stored = context.get(context.K.materialMoves, [])[0];
  assert.equal(stored.value, 333334);
  assert.equal(stored.previewValue, 333333);

  const transient = await Sync.flushOutbox({
    ids: [local.id],
    load: () => local,
    write: async () => {},
    readServer: async () => { throw { code: 'unavailable' }; },
  });
  assert.deepEqual(transient.synced, [local.id]);
  assert.equal(transient.kept.length, 0);
  assert.equal(transient.authDead, false);

  const dead = await Sync.flushOutbox({
    ids: [local.id, 'rev_mm1'],
    load: id => (id === local.id ? local : supplyRow({ id: 'rev_mm1', move: 'supply', reversesId: 'mm1', reversalReason: 'x' })),
    write: async () => {},
    readServer: async () => { throw { code: 'auth/user-token-expired' }; },
  });
  assert.equal(dead.authDead, true);
  assert.deepEqual(dead.kept, [local.id]);
  assert.equal(dead.synced.includes('rev_mm1'), false);

  let committed = false;
  const keptLocal = supplyRow({ value: 333333 });
  const second = await Sync.flushOutbox({
    ids: [keptLocal.id],
    load: () => keptLocal,
    write: async () => { throw { code: 'already-exists' }; },
    readDependency: async () => ({ status: 'found', doc: remote }),
  });
  assert.equal(committed, false);
  assert.deepEqual(second.synced, [keptLocal.id]);
  assert.equal(second.adopted[0].remote.value, 333334);
  assert.equal(second.failed.length, 0);

  const refused = await Sync.flushOutbox({
    ids: [local.id],
    load: () => local,
    write: async () => { throw { client: true, moveRefused: 'over' }; },
  });
  assert.equal(refused.failed.length, 1);
  assert.equal(refused.failed[0].message, Status.REJECTED);
  assert.equal(refused.failed[0].message === Sync.CAP_OVER, false);

  const queued = supplyRow({ id: 'mm-kept', value: 1 });
  const behind = supplyRow({ id: 'rev_mm-kept', reversesId: 'mm-kept', reversalReason: 'x', value: 1 });
  const held = await Sync.flushOutbox({
    ids: [queued.id, behind.id],
    load: id => (id === queued.id ? queued : behind),
    write: async (doc) => { if (doc.id === queued.id) throw { code: 'unavailable' }; },
  });
  assert.equal(held.kept.includes(queued.id), true);
  assert.equal(held.kept.includes(behind.id), true);
  assert.equal(held.failed.length, 0);
});
