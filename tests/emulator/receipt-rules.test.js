// Client SDK only. This file never sends Authorization: Bearer owner.
// The owner bearer is the emulator admin token and belongs to restore-backup.test.js.
// Run only under the local Auth and Firestore emulators.
const fs = require('fs');
const path = require('path');
const test = require('node:test');
const assert = require('node:assert/strict');
const {
  initializeTestEnvironment, assertFails, assertSucceeds,
} = require('@firebase/rules-unit-testing');
const {
  doc, getDoc, setDoc, updateDoc, deleteDoc, serverTimestamp, writeBatch, Bytes,
} = require('firebase/firestore');

const PROJECT = 'ahl-aljazeera-accounting';
const OWNER = 'owner-1';
const SITE = 'site-1';
const OTHER = 'site-2';
const INACTIVE = 'site-off';
const SHA = 'ab'.repeat(32);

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
    finally { release(); }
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

function projectDoc(id, name) {
  return {
    id, name, clientName: 'زبون', location: 'السماوة', currency: 'IQD', status: 'active',
    createdAtDevice: 1, createdAtServer: new Date(), createdBy: OWNER, deviceId: 'admin',
  };
}

function plain(uid, over) {
  return Object.assign({
    id: 'e-' + uid, projectId: 'p1', direction: 'expense', entryType: 'materials', amount: 1000,
    currency: 'IQD', entryDate: '2026-10-30', isReversal: false, createdAtDevice: 1700000000000,
    createdAtServer: new Date(), createdBy: uid, deviceId: 'dev-' + uid,
  }, over || {});
}

function jpeg(n) {
  return Bytes.fromUint8Array(new Uint8Array(n));
}

function metaOf(uid, entryId, over) {
  const row = Object.assign({
    entryId, projectId: 'p1', entryCreatedBy: uid, createdBy: uid, mime: 'image/jpeg',
    bytes: 8, width: 32, height: 24, sha256: SHA, createdAtDevice: 1700000000000,
    deviceId: 'dev-' + uid,
  }, over || {});
  if (!over || !Object.prototype.hasOwnProperty.call(over, 'createdAtServer')) {
    row.createdAtServer = serverTimestamp();
  }
  return row;
}

// One batch: meta + photo + receiptUsage/total. Pass false to leave a document out.
function commitPair(uid, entryId, opt) {
  const o = opt || {};
  const n = o.bytes == null ? 8 : o.bytes;
  const photoN = o.photoBytes == null ? n : o.photoBytes;
  const projectId = o.projectId || (o.meta && o.meta.projectId) || 'p1';
  const createdBy = o.createdBy || (o.meta && o.meta.createdBy) || uid;
  const entryCreatedBy = o.entryCreatedBy || (o.meta && o.meta.entryCreatedBy) || uid;
  const d = db(uid);
  const batch = writeBatch(d);
  if (o.meta !== false) {
    batch.set(doc(d, 'receiptMeta', entryId), metaOf(uid, entryId, Object.assign({
      bytes: n, projectId, createdBy, entryCreatedBy,
    }, o.meta || {})));
  }
  if (o.photo !== false) {
    batch.set(doc(d, 'receiptPhotos', entryId), Object.assign({
      entryId, projectId, createdBy, entryCreatedBy,
      data: o.data === undefined ? jpeg(photoN) : o.data,
    }, o.photo || {}));
  }
  if (o.usage !== false) {
    batch.set(doc(d, 'receiptUsage', 'total'), Object.assign({
      bytes: o.usageBytes == null ? photoN : o.usageBytes,
      count: o.count == null ? 1 : o.count,
      lastEntryId: o.lastEntryId || entryId,
    }, o.usage || {}));
  }
  return batch.commit();
}

async function seed() {
  await testEnv.withSecurityRulesDisabled(async (ctx) => {
    const d = ctx.firestore();
    await setDoc(doc(d, 'users', OWNER), userDoc(OWNER, {
      role: 'owner', displayName: 'أمير', email: 'owner@example.invalid', assignedProjectIds: [],
    }));
    await setDoc(doc(d, 'users', SITE), userDoc(SITE, {
      displayName: 'أحمد', email: 'site@example.invalid', assignedProjectIds: ['p1'],
    }));
    await setDoc(doc(d, 'users', OTHER), userDoc(OTHER, {
      displayName: 'سامي', email: 'other@example.invalid', assignedProjectIds: ['p1'],
    }));
    await setDoc(doc(d, 'users', INACTIVE), userDoc(INACTIVE, {
      displayName: 'موقوف', email: 'off@example.invalid', active: false, assignedProjectIds: ['p1'],
    }));
    await setDoc(doc(d, 'projects', 'p1'), projectDoc('p1', 'مشروع المدرسة'));
    await setDoc(doc(d, 'projects', 'p2'), projectDoc('p2', 'بناية السوق'));
    await setDoc(doc(d, 'ledgerEntries', 'own-exp'), plain(SITE, { id: 'own-exp' }));
    await setDoc(doc(d, 'ledgerEntries', 'exp-other'), plain(OTHER, { id: 'exp-other' }));
    await setDoc(doc(d, 'ledgerEntries', 'own-p2'), plain(SITE, { id: 'own-p2', projectId: 'p2' }));
    await setDoc(doc(d, 'ledgerEntries', 'owner-exp'), plain(OWNER, { id: 'owner-exp' }));
  });
}

async function seeded(fn) {
  await testEnv.clearFirestore();
  await seed();
  await fn();
}

function putEntry(uid, id, over) {
  const row = plain(uid, Object.assign({ id }, over));
  row.createdAtServer = serverTimestamp();
  return setDoc(doc(db(uid), 'ledgerEntries', id), row);
}

testSeq('owner meta+photo+usage batch is allowed', () => seeded(async () => {
  await assertSucceeds(commitPair(OWNER, 'owner-exp'));
  const saved = await assertSucceeds(getDoc(doc(db(OWNER), 'receiptMeta', 'owner-exp')));
  assert.equal(saved.data().bytes, 8);
  assert.equal(saved.data().mime, 'image/jpeg');
  const photo = await assertSucceeds(getDoc(doc(db(OWNER), 'receiptPhotos', 'owner-exp')));
  assert.equal(photo.data().data.toUint8Array().length, 8);
  const usage = await assertSucceeds(getDoc(doc(db(OWNER), 'receiptUsage', 'total')));
  assert.equal(usage.data().count, 1);
  assert.equal(usage.data().bytes, 8);
  assert.equal(usage.data().lastEntryId, 'owner-exp');
}));

testSeq('site meta+photo+usage batch on the site user\'s own entry is allowed', () => seeded(async () => {
  await assertSucceeds(commitPair(SITE, 'own-exp', { meta: { createdByName: 'أحمد' } }));
  const saved = await assertSucceeds(getDoc(doc(db(SITE), 'receiptMeta', 'own-exp')));
  assert.equal(saved.data().createdByName, 'أحمد');
  assert.equal(saved.data().entryCreatedBy, SITE);
}));

testSeq('site first-photo batch passes (static access count 12 of 20)', () => seeded(async () => {
  await assertSucceeds(commitPair(SITE, 'own-exp', {
    meta: { createdByName: 'أحمد', width: 4096, height: 1, bytes: 3 },
    photoBytes: 3,
  }));
}));

testSeq('site batch on another user\'s entry is denied', () => seeded(async () => {
  await assertFails(commitPair(SITE, 'exp-other', { entryCreatedBy: OTHER }));
}));

testSeq('site batch on an unassigned project is denied', () => seeded(async () => {
  await assertFails(commitPair(SITE, 'own-p2', { projectId: 'p2', entryCreatedBy: SITE }));
}));

testSeq('inactive user batch is denied', () => seeded(async () => {
  await assertFails(commitPair(INACTIVE, 'own-exp', { entryCreatedBy: SITE }));
}));

testSeq('a signed-out client cannot write a receipt batch', () => seeded(async () => {
  await assertFails(commitPair(null, 'owner-exp', { entryCreatedBy: OWNER, createdBy: OWNER }));
}));

testSeq('batch is denied when the ledger entry is missing', () => seeded(async () => {
  await assertFails(commitPair(OWNER, 'missing-entry'));
}));

testSeq('batch is denied when the ledger entry is a reversal', () => seeded(async () => {
  await assertSucceeds(putEntry(OWNER, 'base-rev', { amount: 1000 }));
  await assertSucceeds(putEntry(OWNER, 'rev_base-rev', {
    isReversal: true, reversesEntryId: 'base-rev', reversalReason: 'تصحيح', amount: 1000,
  }));
  await assertFails(commitPair(OWNER, 'rev_base-rev'));
}));

testSeq('meta without a photo in the batch is denied', () => seeded(async () => {
  await assertFails(commitPair(OWNER, 'owner-exp', { photo: false }));
}));

testSeq('photo without meta in the batch is denied', () => seeded(async () => {
  await assertFails(commitPair(OWNER, 'owner-exp', { meta: false }));
}));

testSeq('batch without a usage write is denied', () => seeded(async () => {
  await assertFails(commitPair(OWNER, 'owner-exp', { usage: false }));
}));

testSeq('meta bytes that do not equal the photo size are denied', () => seeded(async () => {
  await assertFails(commitPair(OWNER, 'owner-exp', { bytes: 8, photoBytes: 4 }));
}));

testSeq('a photo larger than 700000 bytes is denied', () => seeded(async () => {
  await assertFails(commitPair(OWNER, 'owner-exp', { bytes: 700001, photoBytes: 700001 }));
}));

testSeq('a photo whose data is not bytes is denied', () => seeded(async () => {
  await assertFails(commitPair(OWNER, 'owner-exp', { data: 'not-bytes' }));
}));

testSeq('wrong mime is denied', () => seeded(async () => {
  await assertFails(commitPair(OWNER, 'owner-exp', { meta: { mime: 'image/png' } }));
}));

testSeq('wrong sha256 is denied', () => seeded(async () => {
  await assertFails(commitPair(OWNER, 'owner-exp', { meta: { sha256: 'A'.repeat(64) } }));
  await assertFails(commitPair(OWNER, 'owner-exp', { meta: { sha256: 'ab' } }));
}));

testSeq('wrong width or height is denied', () => seeded(async () => {
  await assertFails(commitPair(OWNER, 'owner-exp', { meta: { width: 4097 } }));
  await assertFails(commitPair(OWNER, 'owner-exp', { meta: { height: 0 } }));
  await assertFails(commitPair(OWNER, 'owner-exp', { meta: { width: 1.5 } }));
}));

testSeq('wrong createdBy is denied', () => seeded(async () => {
  await assertFails(commitPair(OWNER, 'owner-exp', { createdBy: OTHER }));
}));

testSeq('extra keys are denied', () => seeded(async () => {
  await assertFails(commitPair(OWNER, 'owner-exp', { meta: { extra: 1 } }));
  await assertFails(commitPair(OWNER, 'owner-exp', { photo: { extra: 1 } }));
  await assertFails(commitPair(OWNER, 'owner-exp', { usage: { extra: 1 } }));
}));

testSeq('usage count +2 is denied', () => seeded(async () => {
  await assertFails(commitPair(OWNER, 'owner-exp', { count: 2 }));
}));

testSeq('a usage count decrease is denied', () => seeded(async () => {
  await testEnv.withSecurityRulesDisabled(async (ctx) => {
    await setDoc(doc(ctx.firestore(), 'receiptUsage', 'total'), { bytes: 8, count: 5, lastEntryId: 'seeded' });
  });
  await assertFails(commitPair(OWNER, 'owner-exp', { count: 4, usageBytes: 16 }));
}));

testSeq('usage bytes over 700000000 are denied', () => seeded(async () => {
  await testEnv.withSecurityRulesDisabled(async (ctx) => {
    await setDoc(doc(ctx.firestore(), 'receiptUsage', 'total'), {
      bytes: 699999900, count: 4, lastEntryId: 'seeded',
    });
  });
  await assertFails(commitPair(OWNER, 'owner-exp', {
    bytes: 200, photoBytes: 200, count: 5, usageBytes: 700000100,
  }));
}));

testSeq('deleting receiptUsage/total is denied', () => seeded(async () => {
  await assertSucceeds(commitPair(OWNER, 'owner-exp'));
  await assertFails(deleteDoc(doc(db(OWNER), 'receiptUsage', 'total')));
  await assertFails(deleteDoc(doc(db(SITE), 'receiptUsage', 'total')));
}));

testSeq('updating meta, photo, or usage is denied', () => seeded(async () => {
  await assertSucceeds(commitPair(OWNER, 'owner-exp'));
  await assertFails(updateDoc(doc(db(OWNER), 'receiptMeta', 'owner-exp'), { width: 40 }));
  await assertFails(updateDoc(doc(db(OWNER), 'receiptPhotos', 'owner-exp'), { projectId: 'p1' }));
  await assertFails(updateDoc(doc(db(OWNER), 'receiptUsage', 'total'), { count: 1 }));
}));

testSeq('a batch on a closed project is allowed', () => seeded(async () => {
  await assertSucceeds(updateDoc(doc(db(OWNER), 'projects', 'p1'), { status: 'closed' }));
  await assertSucceeds(commitPair(OWNER, 'owner-exp'));
  const saved = await assertSucceeds(getDoc(doc(db(OWNER), 'receiptMeta', 'owner-exp')));
  assert.equal(saved.data().projectId, 'p1');
}));

testSeq('owner reads any receipt meta and photo; a site user reads only their own', () => seeded(async () => {
  await assertSucceeds(commitPair(OWNER, 'owner-exp'));
  await assertSucceeds(commitPair(SITE, 'own-exp', { count: 2, usageBytes: 16 }));
  await testEnv.withSecurityRulesDisabled(async (ctx) => {
    const d = ctx.firestore();
    await setDoc(doc(d, 'receiptMeta', 'exp-other'), metaOf(OTHER, 'exp-other', {
      createdAtServer: new Date(), entryCreatedBy: OTHER, createdBy: OTHER,
    }));
    await setDoc(doc(d, 'receiptPhotos', 'exp-other'), {
      entryId: 'exp-other', projectId: 'p1', createdBy: OTHER, entryCreatedBy: OTHER, data: jpeg(8),
    });
  });
  await assertSucceeds(getDoc(doc(db(OWNER), 'receiptMeta', 'own-exp')));
  await assertSucceeds(getDoc(doc(db(OWNER), 'receiptPhotos', 'exp-other')));
  await assertSucceeds(getDoc(doc(db(SITE), 'receiptMeta', 'own-exp')));
  await assertSucceeds(getDoc(doc(db(SITE), 'receiptPhotos', 'own-exp')));
  await assertFails(getDoc(doc(db(SITE), 'receiptMeta', 'exp-other')));
  await assertFails(getDoc(doc(db(SITE), 'receiptPhotos', 'exp-other')));
  await assertFails(getDoc(doc(db(null), 'receiptMeta', 'own-exp')));
}));

testSeq('owner and site can read receipt usage; a signed-out client cannot', () => seeded(async () => {
  await assertSucceeds(commitPair(OWNER, 'owner-exp'));
  await assertSucceeds(getDoc(doc(db(OWNER), 'receiptUsage', 'total')));
  await assertSucceeds(getDoc(doc(db(SITE), 'receiptUsage', 'total')));
  await assertFails(getDoc(doc(db(null), 'receiptUsage', 'total')));
  await assertFails(getDoc(doc(db(INACTIVE), 'receiptUsage', 'total')));
}));

testSeq('owner can delete meta and photo when the project is deleted in the same batch', () => seeded(async () => {
  await assertSucceeds(commitPair(OWNER, 'owner-exp'));
  const batch = writeBatch(db(OWNER));
  batch.delete(doc(db(OWNER), 'projects', 'p1'));
  batch.delete(doc(db(OWNER), 'receiptMeta', 'owner-exp'));
  batch.delete(doc(db(OWNER), 'receiptPhotos', 'owner-exp'));
  await assertSucceeds(batch.commit());
  assert.equal((await getDoc(doc(db(OWNER), 'receiptMeta', 'owner-exp'))).exists(), false);
  assert.equal((await getDoc(doc(db(OWNER), 'receiptPhotos', 'owner-exp'))).exists(), false);
}));

testSeq('owner can delete an absent receipt photo', () => seeded(async () => {
  await assertSucceeds(deleteDoc(doc(db(OWNER), 'receiptPhotos', 'absent-photo')));
  await assertSucceeds(deleteDoc(doc(db(OWNER), 'receiptMeta', 'absent-meta')));
}));

testSeq('owner cannot delete a receipt while the project still exists', () => seeded(async () => {
  await assertSucceeds(commitPair(OWNER, 'owner-exp'));
  await assertFails(deleteDoc(doc(db(OWNER), 'receiptPhotos', 'owner-exp')));
  await assertFails(deleteDoc(doc(db(OWNER), 'receiptMeta', 'owner-exp')));
}));

testSeq('a site user cannot delete a receipt', () => seeded(async () => {
  await assertSucceeds(commitPair(SITE, 'own-exp'));
  await assertFails(deleteDoc(doc(db(SITE), 'receiptPhotos', 'own-exp')));
  await assertFails(deleteDoc(doc(db(SITE), 'receiptMeta', 'own-exp')));
}));

testSeq('meta create whose bytes differ from an already stored photo is denied', () => seeded(async () => {
  await testEnv.withSecurityRulesDisabled(async (ctx) => {
    const d = ctx.firestore();
    await setDoc(doc(d, 'receiptPhotos', 'owner-exp'), {
      entryId: 'owner-exp', projectId: 'p1', createdBy: OWNER, entryCreatedBy: OWNER, data: jpeg(200),
    });
    await setDoc(doc(d, 'receiptUsage', 'total'), { bytes: 200, count: 1, lastEntryId: 'owner-exp' });
  });
  await assertFails(setDoc(doc(db(OWNER), 'receiptMeta', 'owner-exp'), metaOf(OWNER, 'owner-exp', { bytes: 100 })));
}));

testSeq('a photo is denied when the usage write names a different lastEntryId', () => seeded(async () => {
  await testEnv.withSecurityRulesDisabled(async (ctx) => {
    const d = ctx.firestore();
    await setDoc(doc(d, 'ledgerEntries', 'other-exp'), plain(OWNER, { id: 'other-exp' }));
    for (const id of ['owner-exp', 'other-exp']) {
      await setDoc(doc(d, 'receiptMeta', id), metaOf(OWNER, id, { createdAtServer: new Date(), bytes: 8 }));
    }
  });
  const d = db(OWNER);
  const batch = writeBatch(d);
  for (const id of ['owner-exp', 'other-exp']) {
    batch.set(doc(d, 'receiptPhotos', id), {
      entryId: id, projectId: 'p1', createdBy: OWNER, entryCreatedBy: OWNER, data: jpeg(8),
    });
  }
  batch.set(doc(d, 'receiptUsage', 'total'), { bytes: 8, count: 1, lastEntryId: 'other-exp' });
  await assertFails(batch.commit());
}));

testSeq('meta bytes of 700001 against an already stored photo of that size are denied', () => seeded(async () => {
  await testEnv.withSecurityRulesDisabled(async (ctx) => {
    const d = ctx.firestore();
    await setDoc(doc(d, 'receiptPhotos', 'owner-exp'), {
      entryId: 'owner-exp', projectId: 'p1', createdBy: OWNER, entryCreatedBy: OWNER, data: jpeg(700001),
    });
    await setDoc(doc(d, 'receiptUsage', 'total'), { bytes: 700001, count: 1, lastEntryId: 'owner-exp' });
  });
  await assertFails(setDoc(doc(db(OWNER), 'receiptMeta', 'owner-exp'), metaOf(OWNER, 'owner-exp', { bytes: 700001 })));
}));

testSeq('a second usage increment for a photo that already exists is denied', () => seeded(async () => {
  await assertSucceeds(commitPair(OWNER, 'owner-exp'));
  await assertFails(setDoc(doc(db(OWNER), 'receiptUsage', 'total'), {
    bytes: 16, count: 2, lastEntryId: 'owner-exp',
  }));
}));
