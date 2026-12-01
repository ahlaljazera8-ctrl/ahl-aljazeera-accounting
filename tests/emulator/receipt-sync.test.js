// Client SDK only. The upload batch is the real receipt-store port against the emulator rules.
// Run only under the local Auth and Firestore emulators.
const fs = require('fs');
const path = require('path');
const test = require('node:test');
const assert = require('node:assert/strict');
const { initializeTestEnvironment, assertSucceeds, assertFails } = require('@firebase/rules-unit-testing');
const { doc, getDoc, setDoc, deleteDoc } = require('firebase/firestore');
const firestore = require('firebase/firestore');

const Photo = require('../../public/receipt-photo.js');
const Store = require('../../public/receipt-store.js');
const Sync = require('../../public/sync.js');

const PROJECT = 'ahl-aljazeera-accounting';
const OWNER = 'owner-1';
const SITE = 'site-1';

function localHost(name) {
  const raw = process.env[name];
  if (!raw || !/^(127\.0\.0\.1|localhost):\d+$/.test(raw)) {
    throw new Error(name + ' must be a local emulator (refusing production). Got: ' + raw);
  }
  const [host, port] = raw.split(':');
  return { host, port: Number(port) };
}

if (process.env.GOOGLE_APPLICATION_CREDENTIALS) {
  throw new Error('GOOGLE_APPLICATION_CREDENTIALS must be unset');
}

let testEnv;
let chain = Promise.resolve();
/** @type {Map<string, import('firebase/firestore').Firestore>} */
const contexts = new Map();

function testSeq(name, fn) {
  test(name, { timeout: 30000 }, async () => {
    const prev = chain;
    let release;
    chain = new Promise(r => { release = r; });
    await prev;
    try { await fn(); }
    finally {
      Photo.setForTest(false);
      release();
    }
  });
}

test.before(async () => {
  const host = localHost('FIRESTORE_EMULATOR_HOST');
  testEnv = await initializeTestEnvironment({
    projectId: PROJECT,
    firestore: {
      rules: fs.readFileSync(path.join(__dirname, '../../firestore.rules'), 'utf8'),
      host: host.host,
      port: host.port,
    },
  });
});

test.after(async () => {
  Photo.setForTest(false);
  const closing = [];
  for (const fsdb of contexts.values()) {
    const app = /** @type {{ delete?: () => Promise<void> }} */ (/** @type {any} */ (fsdb).app);
    if (app && typeof app.delete === 'function') closing.push(Promise.resolve(app.delete()).catch(() => {}));
  }
  contexts.clear();
  await Promise.all(closing);
  if (testEnv) await testEnv.clearFirestore();
});

function db(uid) {
  const key = uid || '';
  const cached = contexts.get(key);
  if (cached) return cached;
  const ctx = uid ? testEnv.authenticatedContext(uid) : testEnv.unauthenticatedContext();
  const fsdb = ctx.firestore();
  contexts.set(key, fsdb);
  return fsdb;
}

function userDoc(uid, over) {
  return Object.assign({
    displayName: 'مستخدم', email: uid + '@example.invalid', role: 'site', active: true,
    assignedProjectIds: ['p1'], createdAtServer: new Date(), createdBy: OWNER,
  }, over);
}

function memory() {
  const rows = new Map();
  const state = new Map();
  return {
    async getAll() {
      return [...rows.values()].map(row => {
        const copy = Object.assign({}, row);
        if (row.bytes) copy.bytes = new Uint8Array(row.bytes);
        return copy;
      });
    },
    async put(row) {
      const copy = Object.assign({}, row);
      if (row.bytes) copy.bytes = new Uint8Array(row.bytes);
      else delete copy.bytes;
      rows.set(row.entryId, copy);
    },
    async dropProject(projectId) {
      for (const [id, row] of rows) if (row.projectId === projectId) rows.delete(id);
    },
    async readKey(key) { return state.has(key) ? state.get(key) : null; },
    async writeKey(key, value) { state.set(key, value); },
  };
}

async function jpegRow(entryId, uid, over) {
  const bytes = over && over.bytes ? over.bytes : new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8]);
  const sha256 = await Photo.sha256Hex(bytes);
  return Object.assign({
    entryId, projectId: 'p1', entryCreatedBy: uid, createdAtDevice: 1700000000000,
    deviceId: 'dev-' + uid, mime: 'image/jpeg', width: 32, height: 24, sha256,
    bytes, status: 'queued',
  }, over || {}, { bytes, sha256 });
}

function depsFor(uid, storage, extra) {
  const fsdb = db(uid);
  return Object.assign({
    uid,
    storage,
    sessionOpen: () => true,
    outbox: () => [],
    syncErrors: () => ({}),
    commit: batch => Store.commitReceiptBatch(firestore, fsdb, batch),
    readMeta: async id => {
      const snap = await getDoc(doc(fsdb, 'receiptMeta', id));
      return snap.exists() ? snap.data() : null;
    },
    readUsage: async () => {
      const snap = await getDoc(doc(fsdb, 'receiptUsage', 'total'));
      return snap.exists() ? snap.data() : null;
    },
  }, extra || {});
}

async function seed() {
  await testEnv.withSecurityRulesDisabled(async ctx => {
    const d = ctx.firestore();
    await setDoc(doc(d, 'users', OWNER), userDoc(OWNER, {
      role: 'owner', displayName: 'أمير', email: 'owner@example.invalid', assignedProjectIds: [],
    }));
    await setDoc(doc(d, 'users', SITE), userDoc(SITE, {
      displayName: 'أحمد', email: 'site@example.invalid', assignedProjectIds: ['p1'],
    }));
    await setDoc(doc(d, 'projects', 'p1'), {
      id: 'p1', name: 'مشروع المدرسة', clientName: 'زبون', location: 'السماوة', currency: 'IQD', status: 'active',
      createdAtDevice: 1, createdAtServer: new Date(), createdBy: OWNER, deviceId: 'admin',
    });
    await setDoc(doc(d, 'projects', 'p2'), {
      id: 'p2', name: 'بناية السوق', clientName: 'زبون', location: 'السماوة', currency: 'IQD', status: 'active',
      createdAtDevice: 1, createdAtServer: new Date(), createdBy: OWNER, deviceId: 'admin',
    });
    const entry = (id, uid, projectId) => setDoc(doc(d, 'ledgerEntries', id), {
      id, projectId, direction: 'expense', entryType: 'materials', amount: 1000, currency: 'IQD',
      entryDate: '2026-10-30', isReversal: false, createdAtDevice: 1700000000000, createdAtServer: new Date(),
      createdBy: uid, deviceId: 'dev-' + uid,
    });
    await entry('owner-exp', OWNER, 'p1');
    await entry('own-exp', SITE, 'p1');
    await entry('own-p2', SITE, 'p2');
  });
}

async function seeded(fn) {
  await testEnv.clearFirestore();
  contexts.clear();
  await seed();
  Photo.setForTest(true);
  await fn();
}

testSeq('owner queued upload built by the receipt store is accepted', () => seeded(async () => {
  const box = memory();
  await box.put(await jpegRow('owner-exp', OWNER));
  await Store.kick(depsFor(OWNER, box));
  const meta = await assertSucceeds(getDoc(doc(db(OWNER), 'receiptMeta', 'owner-exp')));
  assert.equal(meta.data().bytes, 8);
  assert.equal(meta.data().mime, 'image/jpeg');
  assert.equal(Object.prototype.hasOwnProperty.call(meta.data(), 'createdByName'), false);
  const row = (await box.getAll())[0];
  assert.equal(row.status, 'sent');
  assert.equal(row.bytes, undefined);
}));

testSeq('site user upload on their own entry is accepted', () => seeded(async () => {
  const box = memory();
  await box.put(await jpegRow('own-exp', SITE));
  await Store.kick(depsFor(SITE, box));
  const meta = await assertSucceeds(getDoc(doc(db(SITE), 'receiptMeta', 'own-exp')));
  assert.equal(meta.data().entryCreatedBy, SITE);
  assert.equal(meta.data().createdBy, SITE);
  assert.equal(Object.prototype.hasOwnProperty.call(meta.data(), 'createdByName'), false);
}));

testSeq('a photo stays held while its entry is in the outbox', () => seeded(async () => {
  const box = memory();
  await box.put(await jpegRow('owner-exp', OWNER));
  let commits = 0;
  const held = depsFor(OWNER, box, {
    outbox: () => ['owner-exp'],
    commit: () => { commits += 1; return Promise.resolve(); },
  });
  await Store.kick(held);
  assert.equal(commits, 0);
  assert.equal((await box.getAll())[0].status, 'queued');
  await Store.kick(depsFor(OWNER, box));
  const saved = await assertSucceeds(getDoc(doc(db(OWNER), 'receiptMeta', 'owner-exp')));
  assert.equal(saved.exists(), true);
}));

testSeq('a transient commit is retried and then accepted', () => seeded(async () => {
  const box = memory();
  await box.put(await jpegRow('owner-exp', OWNER));
  let tries = 0;
  const real = depsFor(OWNER, box);
  await Store.kick(depsFor(OWNER, box, {
    commit: batch => {
      tries += 1;
      if (tries === 1) {
        const err = new Error('unavailable');
        err.code = 'unavailable';
        throw err;
      }
      return real.commit(batch);
    },
  }));
  assert.equal((await box.getAll())[0].status, 'queued');
  await Store.kick(depsFor(OWNER, box, {
    commit: batch => { tries += 1; return real.commit(batch); },
  }));
  assert.equal(tries, 2);
  const saved = await assertSucceeds(getDoc(doc(db(OWNER), 'receiptMeta', 'owner-exp')));
  assert.equal(saved.data().bytes, 8);
}));

testSeq('a duplicate send becomes sent when the stored meta matches', () => seeded(async () => {
  const box = memory();
  const row = await jpegRow('owner-exp', OWNER);
  await box.put(row);
  await Store.kick(depsFor(OWNER, box));
  await box.put(Object.assign({}, row, { status: 'queued' }));
  await Store.kick(depsFor(OWNER, box));
  const again = (await box.getAll())[0];
  assert.equal(again.status, 'sent');
  assert.equal(again.bytes, undefined);
  const usage = await assertSucceeds(getDoc(doc(db(OWNER), 'receiptUsage', 'total')));
  assert.equal(usage.data().count, 1);
}));

testSeq('a sync error never commits and the bytes stay', () => seeded(async () => {
  const box = memory();
  await box.put(await jpegRow('owner-exp', OWNER));
  let commits = 0;
  await Store.kick(depsFor(OWNER, box, {
    syncErrors: () => ({ 'owner-exp': 'رُفض الإرسال' }),
    commit: () => { commits += 1; return Promise.resolve(); },
  }));
  assert.equal(commits, 0);
  const row = (await box.getAll())[0];
  assert.equal(row.status, 'refused');
  assert.equal(row.bytes.length, 8);
  const meta = await assertSucceeds(getDoc(doc(db(OWNER), 'receiptMeta', 'owner-exp')));
  assert.equal(meta.exists(), false);
}));

testSeq('an entry saved under an old display name uploads with no createdByName', () => seeded(async () => {
  const box = memory();
  const row = Object.assign(await jpegRow('owner-exp', OWNER), { createdByName: 'قديم' });
  await box.put(row);
  await Store.kick(depsFor(OWNER, box));
  const meta = await assertSucceeds(getDoc(doc(db(OWNER), 'receiptMeta', 'owner-exp')));
  assert.equal(meta.data().createdBy, OWNER);
  assert.equal(Object.prototype.hasOwnProperty.call(meta.data(), 'createdByName'), false);
  assert.notEqual(meta.data().createdByName, 'قديم');
}));

testSeq('createdAtServer on the stored meta is a Firestore Timestamp', () => seeded(async () => {
  const box = memory();
  await box.put(await jpegRow('owner-exp', OWNER));
  await Store.kick(depsFor(OWNER, box));
  const meta = await assertSucceeds(getDoc(doc(db(OWNER), 'receiptMeta', 'owner-exp')));
  const stamp = meta.data().createdAtServer;
  assert.equal(typeof stamp.toMillis, 'function');
  assert.equal(typeof stamp.toMillis(), 'number');
  assert.equal(typeof meta.data().createdAtDevice, 'number');
}));

testSeq('dropProject removes that project’s rows and leaves the other', async () => {
  Photo.setForTest(true);
  const box = memory();
  await box.put(await jpegRow('own-exp', SITE, { projectId: 'p1' }));
  await box.put(await jpegRow('own-p2', SITE, { projectId: 'p2' }));
  await Store.dropProject('p1', { storage: box });
  const left = (await box.getAll()).map(row => row.entryId);
  assert.deepEqual(left, ['own-p2']);
});

testSeq('usage count grows by 1 and bytes grow by the photo size', () => seeded(async () => {
  const box = memory();
  const bytes = new Uint8Array(40);
  await box.put(await jpegRow('owner-exp', OWNER, { bytes }));
  await Store.kick(depsFor(OWNER, box));
  const usage = await assertSucceeds(getDoc(doc(db(OWNER), 'receiptUsage', 'total')));
  assert.equal(usage.data().count, 1);
  assert.equal(usage.data().bytes, 40);
  assert.equal(usage.data().lastEntryId, 'owner-exp');
}));

testSeq('three commitReceiptBatch calls by the same owner on the same day update the usage total', () => seeded(async () => {
  await testEnv.withSecurityRulesDisabled(async ctx => {
    const d = ctx.firestore();
    const entry = (id) => setDoc(doc(d, 'ledgerEntries', id), {
      id, projectId: 'p1', direction: 'expense', entryType: 'materials', amount: 1000, currency: 'IQD',
      entryDate: '2026-10-30', isReversal: false, createdAtDevice: 1700000000000, createdAtServer: new Date(),
      createdBy: OWNER, deviceId: 'dev-' + OWNER,
    });
    await entry('owner-2');
    await entry('owner-3');
  });
  const first = await jpegRow('owner-exp', OWNER, { bytes: new Uint8Array(40) });
  const second = await jpegRow('owner-2', OWNER, { bytes: new Uint8Array(24) });
  const third = await jpegRow('owner-3', OWNER, { bytes: new Uint8Array(16) });
  await assertSucceeds(Store.commitReceiptBatch(firestore, db(OWNER), Photo.buildBatch(first, OWNER)));
  await assertSucceeds(Store.commitReceiptBatch(firestore, db(OWNER), Photo.buildBatch(second, OWNER)));
  await assertSucceeds(Store.commitReceiptBatch(firestore, db(OWNER), Photo.buildBatch(third, OWNER)));
  const usage = await assertSucceeds(getDoc(doc(db(OWNER), 'receiptUsage', 'total')));
  assert.equal(usage.data().count, 3);
  assert.equal(usage.data().bytes, 80);
  assert.equal(usage.data().lastEntryId, 'owner-3');
  for (const id of ['owner-exp', 'owner-2', 'owner-3']) {
    const meta = await assertSucceeds(getDoc(doc(db(OWNER), 'receiptMeta', id)));
    assert.equal(meta.exists(), true);
  }
}));

testSeq('a 700001-byte payload is never sent', () => seeded(async () => {
  const box = memory();
  await box.put(await jpegRow('owner-exp', OWNER, { bytes: new Uint8Array(700001) }));
  let commits = 0;
  await Store.kick(depsFor(OWNER, box, {
    commit: () => { commits += 1; return Promise.resolve(); },
  }));
  assert.equal(commits, 0);
  assert.equal((await box.getAll())[0].status, 'queued');
}));

testSeq('kick does zero receipt reads or writes while the gate is off', () => seeded(async () => {
  Photo.setForTest(false);
  const box = memory();
  const orig = box.getAll;
  let reads = 0;
  box.getAll = async () => { reads += 1; return orig.call(box); };
  await box.put(await jpegRow('owner-exp', OWNER));
  let commits = 0;
  await Store.kick(depsFor(OWNER, box, {
    commit: () => { commits += 1; return Promise.resolve(); },
    readMeta: () => { reads += 1; return Promise.resolve(null); },
    readUsage: () => { reads += 1; return Promise.resolve(null); },
  }));
  assert.equal(commits, 0);
  assert.equal(reads, 0);
}));

/**
 * @param {string} uid
 * @param {ReadSpec} spec
 */
async function queryMeta(uid, spec) {
  const clauses = (spec.where || []).map(([field, op, value]) => firestore.where(
    field, op, field === 'createdAtServer' ? firestore.Timestamp.fromMillis(/** @type {number} */ (value)) : value));
  const col = firestore.collection(db(uid), spec.collection);
  const src = clauses.length ? firestore.query(col, ...clauses) : col;
  const snap = await firestore.getDocs(src);
  return snap.docs.map(d => d.data());
}

/**
 * @param {string} uid
 * @param {Array<{ collection: string, id: string }>} rows
 */
async function commitDeletes(uid, rows) {
  const batch = firestore.writeBatch(db(uid));
  for (const row of rows) batch.delete(doc(db(uid), row.collection, row.id));
  await batch.commit();
}

// The owner pull, the site pull, and the viewer read seed their receipt docs
// with the rules disabled. The rules-on write path is the three-upload test
// above: three real commitReceiptBatch calls from an empty total.
async function seedReceipts() {
  const rows = [await jpegRow('owner-exp', OWNER), await jpegRow('own-exp', SITE)];
  await testEnv.withSecurityRulesDisabled(async ctx => {
    const fs = ctx.firestore();
    for (const row of rows) {
      await setDoc(doc(fs, 'receiptMeta', row.entryId), {
        entryId: row.entryId,
        projectId: row.projectId,
        entryCreatedBy: row.entryCreatedBy,
        createdBy: row.entryCreatedBy,
        mime: 'image/jpeg',
        bytes: row.bytes.byteLength,
        width: row.width,
        height: row.height,
        sha256: row.sha256,
        createdAtDevice: row.createdAtDevice,
        createdAtServer: firestore.Timestamp.fromMillis(1700000000000),
        deviceId: row.deviceId,
      });
      await setDoc(doc(fs, 'receiptPhotos', row.entryId), {
        entryId: row.entryId,
        projectId: row.projectId,
        createdBy: row.entryCreatedBy,
        entryCreatedBy: row.entryCreatedBy,
        data: firestore.Bytes.fromUint8Array(new Uint8Array(row.bytes)),
      });
    }
  });
}

testSeq('owner pull sees every receiptMeta row', () => seeded(async () => {
  await seedReceipts();
  const box = memory();
  await Store.pullMeta({ role: 'owner', uid: OWNER, active: true }, {
    uid: OWNER,
    storage: box,
    read: spec => queryMeta(OWNER, spec),
  });
  const ids = (await box.getAll()).map(row => row.entryId).sort();
  assert.deepEqual(ids, ['own-exp', 'owner-exp']);
  assert.equal((await box.getAll()).every(row => row.status === 'sent' && row.bytes === undefined), true);
}));

testSeq('site pull sees only that user\'s entries in assigned projects and is denied otherwise', () => seeded(async () => {
  await seedReceipts();
  await Store.kick(depsFor(SITE, await (async () => {
    const box = memory();
    await box.put(await jpegRow('own-p2', SITE, { projectId: 'p2' }));
    return box;
  })()));
  const box = memory();
  await Store.pullMeta({ role: 'site', uid: SITE, active: true, assignedProjectIds: ['p1'] }, {
    uid: SITE,
    storage: box,
    read: spec => queryMeta(SITE, spec),
  });
  assert.deepEqual((await box.getAll()).map(row => row.entryId), ['own-exp']);
  await assertFails(firestore.getDocs(firestore.collection(db(SITE), 'receiptMeta')));
  await assertFails(firestore.getDocs(firestore.query(
    firestore.collection(db(SITE), 'receiptMeta'),
    firestore.where('entryCreatedBy', '==', SITE),
    firestore.where('projectId', 'in', ['p2']),
  )));
}));

testSeq('the viewer read follows the role', () => seeded(async () => {
  await seedReceipts();
  const ownerPhoto = await assertSucceeds(getDoc(doc(db(OWNER), 'receiptPhotos', 'owner-exp')));
  assert.equal(ownerPhoto.exists(), true);
  await assertFails(getDoc(doc(db(SITE), 'receiptPhotos', 'owner-exp')));
  const own = await assertSucceeds(getDoc(doc(db(SITE), 'receiptPhotos', 'own-exp')));
  assert.equal(own.exists(), true);
}));

testSeq('an owner attaches later on a site user\'s entry once', () => seeded(async () => {
  await testEnv.withSecurityRulesDisabled(async ctx => {
    await setDoc(doc(ctx.firestore(), 'ledgerEntries', 'later-e'), {
      id: 'later-e', projectId: 'p1', direction: 'expense', entryType: 'materials', amount: 1000, currency: 'IQD',
      entryDate: '2026-10-30', isReversal: false, createdAtDevice: 1700000000000, createdAtServer: new Date(),
      createdBy: SITE, deviceId: 'dev-site',
    });
  });
  const bytes = new Uint8Array([9, 8, 7, 6]);
  const sha256 = await Photo.sha256Hex(bytes);
  /** @type {ReceiptLocal} */
  const snap = {
    entryId: 'later-e', projectId: 'p1', entryCreatedBy: SITE, createdBy: OWNER,
    createdAtDevice: Date.now(), deviceId: 'dev-owner', width: 8, height: 8, sha256, bytes, mime: 'image/jpeg', status: 'queued',
  };
  await assertSucceeds(Store.commitReceiptBatch(firestore, db(OWNER), Photo.buildBatch(snap, OWNER)));
  const meta = await assertSucceeds(getDoc(doc(db(OWNER), 'receiptMeta', 'later-e')));
  assert.equal(meta.data().entryCreatedBy, SITE);
  assert.equal(meta.data().createdBy, OWNER);
  assert.equal(Object.prototype.hasOwnProperty.call(meta.data(), 'createdByName'), false);
}));

testSeq('a second attach on the same entry is denied', () => seeded(async () => {
  const box = memory();
  await box.put(await jpegRow('owner-exp', OWNER));
  await Store.kick(depsFor(OWNER, box));
  const again = await jpegRow('owner-exp', OWNER);
  await assertFails(Store.commitReceiptBatch(firestore, db(OWNER), Photo.buildBatch(again, null)));
}));

testSeq('a reversal attach is denied', () => seeded(async () => {
  await testEnv.withSecurityRulesDisabled(async ctx => {
    await setDoc(doc(ctx.firestore(), 'ledgerEntries', 'rev-e'), {
      id: 'rev-e', projectId: 'p1', direction: 'income', entryType: 'materials', amount: 1000, currency: 'IQD',
      entryDate: '2026-10-30', isReversal: true, reversesEntryId: 'owner-exp', reversalReason: 'تصحيح',
      createdAtDevice: 1700000000001, createdAtServer: new Date(), createdBy: OWNER, deviceId: 'dev-owner',
    });
  });
  const row = await jpegRow('rev-e', OWNER);
  await assertFails(Store.commitReceiptBatch(firestore, db(OWNER), Photo.buildBatch(row, null)));
}));

testSeq('project delete removes each meta and photo in the same batch', () => seeded(async () => {
  const box = memory();
  await box.put(await jpegRow('owner-exp', OWNER));
  await Store.kick(depsFor(OWNER, box));
  const docs = Sync.projectDeleteDocs('p1', { receiptIds: ['owner-exp'] });
  const batches = Sync.projectDeleteBatches(docs);
  assert.equal(batches[1].length, 2);
  assert.equal(batches[1][0].id, batches[1][1].id);
  await assertSucceeds(commitDeletes(OWNER, batches[0]));
  await assertSucceeds(commitDeletes(OWNER, batches[1]));
  const meta = await assertSucceeds(getDoc(doc(db(OWNER), 'receiptMeta', 'owner-exp')));
  const photo = await assertSucceeds(getDoc(doc(db(OWNER), 'receiptPhotos', 'owner-exp')));
  assert.equal(meta.exists(), false);
  assert.equal(photo.exists(), false);
}));

testSeq('a remaining pair makes deleteProject throw تبقّت صور فواتير', () => seeded(async () => {
  const box = memory();
  await box.put(await jpegRow('owner-exp', OWNER));
  await Store.kick(depsFor(OWNER, box));
  await assertSucceeds(deleteDoc(doc(db(OWNER), 'projects', 'p1')));
  const left = await queryMeta(OWNER, { collection: 'receiptMeta', where: [] });
  assert.equal(left.length > 0, true);
  assert.throws(() => Photo.leftoverReceipts(left.map(row => row.entryId)), err => err instanceof Error && err.message === 'تبقّت صور فواتير');
  assert.doesNotThrow(() => Photo.leftoverReceipts([]));
}));

testSeq('gate off deleteProject issues no receipt query and deletes the project', () => seeded(async () => {
  Photo.setForTest(false);
  let reads = 0;
  await Store.pullMeta({ role: 'owner', uid: OWNER, active: true }, {
    uid: OWNER,
    storage: memory(),
    read() { reads += 1; return []; },
  });
  assert.equal(reads, 0);
  assert.equal(Photo.metaReads({ role: 'owner', uid: OWNER, active: true }, null, null).length, 0);
  assert.doesNotThrow(() => Photo.leftoverReceipts(['owner-exp']));
  await assertSucceeds(deleteDoc(doc(db(OWNER), 'projects', 'p2')));
  const gone = await assertSucceeds(getDoc(doc(db(OWNER), 'projects', 'p2')));
  assert.equal(gone.exists(), false);
  const source = fs.readFileSync(path.join(__dirname, '../../public/firebase-client.js'), 'utf8');
  assert.equal(source.includes("receiptsOn ? await listIds('receiptMeta')"), true);
  assert.equal(source.includes("await listIds('receiptPhotos')"), false);
}));
