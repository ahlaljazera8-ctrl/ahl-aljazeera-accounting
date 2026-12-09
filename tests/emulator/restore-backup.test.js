// Emulator restore gate T-E0..T-E8. Loads the real docs/backup/Code.gs in a vm.
//
// Bearer owner is the emulator admin token. It bypasses security rules.
// It is used in two harness places only:
//   1. Inside the vm, ScriptApp.getOAuthToken() returns 'owner'. That is the
//      stand-in for the script owner's OAuth token. Code.gs is not edited.
//   2. Harness setup the script cannot do: wiping a project, planting Auth
//      users so the script's own batchGet has a roster, setting a fixture
//      password on the target, and T-E7's backdated ledger row.
// Rules are proved by client-SDK calls that never send this token:
// receipt-rules.test.js, T-E0, and the T-E4 sign-in reads.
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const { execFileSync } = require('child_process');
const test = require('node:test');
const assert = require('node:assert/strict');
const { initializeApp, deleteApp } = require('firebase/app');
const {
  getAuth, connectAuthEmulator, signInWithEmailAndPassword, signOut,
} = require('firebase/auth');
const {
  initializeTestEnvironment, assertFails, assertSucceeds,
} = require('@firebase/rules-unit-testing');
const {
  doc, getDoc, getFirestore, setDoc, updateDoc, serverTimestamp, writeBatch, Bytes,
  collection, query, where, getDocs, getDocsFromServer, getDocFromServer, Timestamp,
  connectFirestoreEmulator,
} = require('firebase/firestore');
const { createHarness, sha256, SOURCE } = require('../helpers/apps-script-vm');
const Ledger = require('../../public/ledger.js');
const Sync = require('../../public/sync.js');

const SOURCE_ID = 'ahl-aljazeera-accounting';
const CODE_SHA = '9c942faaf226ba011e7ccf650bdc6e6787d7bb149ba1e42aca291a2343554c73';
const OWNER_A = 'owner-a';
const OWNER_B = 'owner-b';
const SITE = 'site-1';
const EMAIL_A = 'owner-a@example.invalid';
const EMAIL_B = 'owner-b@example.invalid';
const EMAIL_SITE = 'site-1@example.invalid';
const FIXTURE_PASSWORD = 'emulator-only-pass';
const SHA = 'ab'.repeat(32);
const EMPTY_COUNTS = ['subcontracts', 'parties', 'agreements', 'accountTxns', 'statementApprovals', 'materialMoves', 'purchaseCaps'];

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
/** @type {import('firebase/app').FirebaseApp[]} */
const modularApps = [];

function testSeq(name, fn) {
  test(name, { timeout: 120000 }, async () => {
    const prev = chain;
    let release;
    chain = new Promise(r => { release = r; });
    await prev;
    try { await fn(); }
    finally { release(); }
  });
}

test.before(async () => {
  assert.equal(sha256(fs.readFileSync(SOURCE)), CODE_SHA);
  const host = localHost('FIRESTORE_EMULATOR_HOST');
  localHost('FIREBASE_AUTH_EMULATOR_HOST');
  testEnv = await initializeTestEnvironment({
    projectId: SOURCE_ID,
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
  for (const app of modularApps) closing.push(deleteApp(app).catch(() => {}));
  modularApps.length = 0;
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

// Admin REST. Bearer owner bypasses rules. Not used by T-E0 or T-E4 reads.
function adminHttp(method, url, payload) {
  const args = ['-sS', '-X', method, '-w', '\n%{http_code}', '-H', 'Authorization: Bearer owner'];
  if (payload != null) {
    args.push('-H', 'Content-Type: application/json', '--data-binary', payload);
  }
  args.push(url);
  const out = execFileSync('curl', args, { encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 });
  const cut = out.lastIndexOf('\n');
  return { code: Number(out.slice(cut + 1)), text: cut < 0 ? '' : out.slice(0, cut) };
}

function emulatorBase(envName) {
  const host = localHost(envName);
  return 'http://' + host.host + ':' + host.port;
}

function wipeAuth(projectId) {
  const res = adminHttp('DELETE', emulatorBase('FIREBASE_AUTH_EMULATOR_HOST') + '/emulator/v1/projects/' + projectId + '/accounts');
  if (res.code !== 200) throw new Error('wipe auth ' + projectId + ' HTTP ' + res.code);
}

function wipeFirestore(projectId) {
  const res = adminHttp('DELETE', emulatorBase('FIRESTORE_EMULATOR_HOST') + '/emulator/v1/projects/' + projectId + '/databases/(default)/documents');
  if (res.code !== 200) throw new Error('wipe firestore ' + projectId + ' HTTP ' + res.code);
}

function wipeProject(projectId) {
  wipeFirestore(projectId);
  wipeAuth(projectId);
}

function plantAuthUser(projectId, localId, email, displayName) {
  const url = emulatorBase('FIREBASE_AUTH_EMULATOR_HOST')
    + '/identitytoolkit.googleapis.com/v1/projects/' + projectId + '/accounts:batchCreate';
  const res = adminHttp('POST', url, JSON.stringify({
    users: [{ localId, email, displayName }],
    allowOverwrite: false,
  }));
  if (res.code !== 200) throw new Error('plant auth HTTP ' + res.code);
}

function setFixturePassword(projectId, localId, email) {
  const url = emulatorBase('FIREBASE_AUTH_EMULATOR_HOST')
    + '/identitytoolkit.googleapis.com/v1/projects/' + projectId + '/accounts:update';
  const res = adminHttp('POST', url, JSON.stringify({
    localId, email, password: FIXTURE_PASSWORD,
  }));
  if (res.code !== 200) throw new Error('fixture password update HTTP ' + res.code);
}

function docsRoot(projectId) {
  return emulatorBase('FIRESTORE_EMULATOR_HOST')
    + '/v1/projects/' + projectId + '/databases/(default)/documents';
}

function listDocs(projectId) {
  const root = docsRoot(projectId);
  const ids = adminHttp('POST', root + ':listCollectionIds', JSON.stringify({ pageSize: 100 }));
  if (ids.code !== 200) throw new Error('listCollectionIds HTTP ' + ids.code);
  const out = [];
  for (const coll of (JSON.parse(ids.text).collectionIds || [])) {
    let token = null;
    do {
      const url = root + '/' + coll + '?pageSize=300&showMissing=false'
        + (token ? '&pageToken=' + encodeURIComponent(token) : '');
      const page = adminHttp('GET', url);
      if (page.code !== 200) throw new Error('list ' + coll + ' HTTP ' + page.code);
      const body = JSON.parse(page.text || '{}');
      for (const row of body.documents || []) {
        out.push({ rel: row.name.split('/documents/')[1], fields: row.fields || {} });
      }
      token = body.nextPageToken || null;
    } while (token);
  }
  out.sort((a, b) => (a.rel < b.rel ? -1 : a.rel > b.rel ? 1 : 0));
  return out;
}

function adminGet(projectId, rel) {
  const res = adminHttp('GET', docsRoot(projectId) + '/' + rel);
  if (res.code !== 200) throw new Error('admin get HTTP ' + res.code);
  return JSON.parse(res.text);
}

function adminUpdate(projectId, rel, fields) {
  const name = 'projects/' + projectId + '/databases/(default)/documents/' + rel;
  const res = adminHttp('POST', docsRoot(projectId) + ':batchWrite', JSON.stringify({
    writes: [{ update: { name, fields } }],
  }));
  if (res.code !== 200) throw new Error('admin update HTTP ' + res.code);
}

// The emulator serves accounts:batchGet as GET. Code.gs GETs.
// A POST is not rewritten. Every other call keeps the script's method.
// A non-local host is refused.
function emulatorFetch(h, url, opts) {
  const parsed = new URL(url);
  let method = String(opts.method || 'get').toUpperCase();
  let payload = opts.payload == null ? null : String(opts.payload);
  let dest = url;
  if (parsed.hostname === 'identitytoolkit.googleapis.com') {
    let search = parsed.search;
    const auth = localHost('FIREBASE_AUTH_EMULATOR_HOST');
    dest = 'http://' + auth.host + ':' + auth.port + '/identitytoolkit.googleapis.com' + parsed.pathname + search;
  } else if (parsed.hostname !== '127.0.0.1' && parsed.hostname !== 'localhost') {
    throw new Error('UrlFetch blocked host ' + parsed.hostname);
  }
  const destUrl = new URL(dest);
  if (destUrl.hostname !== '127.0.0.1' && destUrl.hostname !== 'localhost') {
    throw new Error('UrlFetch blocked host ' + destUrl.hostname);
  }
  const headers = Object.assign({}, opts.headers || {});
  if (payload != null && !headers['Content-Type'] && !headers['content-type']) {
    headers['Content-Type'] = 'application/json';
  }
  if (headers.Authorization) h.sentAuth.push(String(headers.Authorization));
  const args = ['-sS', '-X', method, '-w', '\n%{http_code}'];
  Object.keys(headers).forEach(key => args.push('-H', key + ': ' + headers[key]));
  if (payload != null && method !== 'GET' && method !== 'HEAD') args.push('--data-binary', payload);
  args.push(dest);
  const out = execFileSync('curl', args, { encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 });
  const cut = out.lastIndexOf('\n');
  let text = cut < 0 ? '' : out.slice(0, cut);
  const code = Number(out.slice(cut + 1));
  if (dest.indexOf(':batchWrite') >= 0 && method === 'POST') {
    if (h.flags.rewriteNextCode) {
      const rewritten = h.flags.rewriteNextCode;
      h.flags.rewriteNextCode = 0;
      const json = JSON.parse(text || '{}');
      const status = json.status && json.status.length ? json.status : [{}];
      json.status = status.map(row => Object.assign({}, row, { code: rewritten }));
      text = JSON.stringify(json);
    }
    let report;
    try { report = JSON.parse(text || '{}'); } catch (e) { report = {}; }
    h.batchReports.push(report);
    if (h.flags.advanceClockAfterWrite) {
      h.flags.advanceClockAfterWrite = false;
      h.clock.ms += 5 * 60 * 1000;
    }
    if (h.flags.crashAfterBatchWrite) {
      h.flags.crashAfterBatchWrite = false;
      throw new Error('injected write crash');
    }
  }
  return {
    getResponseCode() { return code; },
    getContentText() { return text; },
  };
}

function openHarness() {
  const h = createHarness();
  assert.equal(h.hash, CODE_SHA);
  h.flags = { crashAfterBatchWrite: false, rewriteNextCode: 0, advanceClockAfterWrite: false };
  h.batchReports = [];
  h.sentAuth = [];
  const fsHost = localHost('FIRESTORE_EMULATOR_HOST');
  h.ctx.BASE = 'http://' + fsHost.host + ':' + fsHost.port + '/v1/projects/';
  h.ctx.ScriptApp.getOAuthToken = function () { return 'owner'; };
  h.ctx.UrlFetchApp.fetch = function (url, opts) {
    return emulatorFetch(h, url, opts || {});
  };
  return h;
}

function callScript(h, fn) {
  try {
    return fn();
  } catch (err) {
    const message = err && err.message ? err.message : String(err);
    throw new Error(message + (h.logs.length ? '\n' + h.logs.slice(-12).join('\n') : ''));
  }
}

function runDaily(h) {
  const file = callScript(h, () => h.ctx.dailyBackup());
  if (!file) throw new Error('backup paused\n' + h.logs.slice(-12).join('\n'));
  return file;
}

function readStored(file) {
  const bytes = Buffer.from(file.getBlob().getBytes());
  const name = file.getName();
  const text = /\.gz$/.test(name) ? zlib.gunzipSync(bytes).toString('utf8') : bytes.toString('utf8');
  return JSON.parse(text);
}

function userDoc(uid, over) {
  return Object.assign({
    displayName: 'مستخدم', email: uid + '@example.invalid', role: 'site', active: true,
    assignedProjectIds: ['p1'], createdAtServer: serverTimestamp(), createdBy: OWNER_A,
  }, over || {});
}

function projectDoc(id, name) {
  return {
    id, name, clientName: 'زبون', location: 'السماوة', currency: 'IQD', status: 'active',
    createdAtDevice: 1, createdAtServer: serverTimestamp(), createdBy: OWNER_A, deviceId: 'admin',
  };
}

function entryFields(uid, over) {
  const row = Object.assign({
    id: 'e-' + uid, projectId: 'p1', direction: 'expense', entryType: 'materials', amount: 1000,
    currency: 'IQD', entryDate: '2026-10-30', isReversal: false, createdAtDevice: 1700000000000,
    createdBy: uid, deviceId: 'dev-' + uid,
  }, over || {});
  row.createdAtServer = serverTimestamp();
  return row;
}

function rememberEntry(bag, row) {
  const plain = {
    id: row.id,
    amount: row.amount,
    direction: row.direction || 'expense',
    entryType: row.entryType || 'materials',
    isReversal: false,
  };
  if (row.foremanId) plain.foremanId = row.foremanId;
  bag.entries.push(plain);
}

async function seedBooks() {
  await testEnv.clearFirestore();
  wipeAuth(SOURCE_ID);
  await testEnv.withSecurityRulesDisabled(async ctx => {
    await setDoc(doc(ctx.firestore(), 'users', OWNER_A), {
      displayName: 'أمير', email: EMAIL_A, role: 'owner', active: true,
      assignedProjectIds: [], createdAtServer: new Date(), createdBy: OWNER_A,
    });
  });
  const owner = db(OWNER_A);
  await assertSucceeds(setDoc(doc(owner, 'users', OWNER_B), userDoc(OWNER_B, {
    role: 'owner', displayName: 'بكر', email: EMAIL_B, assignedProjectIds: [],
  })));
  await assertSucceeds(setDoc(doc(owner, 'users', SITE), userDoc(SITE, {
    displayName: 'أحمد', email: EMAIL_SITE, assignedProjectIds: ['p1'],
  })));
  await assertSucceeds(setDoc(doc(owner, 'projects', 'p1'), projectDoc('p1', 'مشروع المدرسة')));
  await assertSucceeds(setDoc(doc(owner, 'foremen', 'f1'), {
    id: 'f1', name: 'أبو علي', projectId: 'p1', createdAtServer: serverTimestamp(), createdBy: OWNER_A,
  }));
  const bag = { entries: [], moves: [] };
  const income = { id: 'inc-a', direction: 'income', entryType: 'clientPayment', amount: 5000 };
  await assertSucceeds(setDoc(doc(owner, 'ledgerEntries', 'inc-a'), entryFields(OWNER_A, income)));
  rememberEntry(bag, income);
  const expense = { id: 'exp-a', amount: 1000, foremanId: 'f1' };
  await assertSucceeds(setDoc(doc(owner, 'ledgerEntries', 'exp-a'), entryFields(OWNER_A, expense)));
  rememberEntry(bag, expense);
  const siteRow = { id: 'exp-site', amount: 250 };
  await assertSucceeds(setDoc(doc(db(SITE), 'ledgerEntries', 'exp-site'), entryFields(SITE, siteRow)));
  rememberEntry(bag, siteRow);
  const move = {
    id: 'mv-1', foremanId: 'f1', kind: 'advance', amount: 4000, date: '2026-10-30', note: 'سلفة',
    isReversal: false, createdAtDevice: 1700000000000, createdAtServer: serverTimestamp(),
    createdBy: OWNER_A, deviceId: 'dev-owner-a',
  };
  await assertSucceeds(setDoc(doc(owner, 'foremanMoves', 'mv-1'), move));
  bag.moves.push({ id: 'mv-1', foremanId: 'f1', kind: 'advance', amount: 4000, isReversal: false });
  plantAuthUser(SOURCE_ID, OWNER_A, EMAIL_A, 'أمير');
  plantAuthUser(SOURCE_ID, OWNER_B, EMAIL_B, 'بكر');
  plantAuthUser(SOURCE_ID, SITE, EMAIL_SITE, 'أحمد');
  return bag;
}

function clientFor(name, projectId) {
  const authHost = localHost('FIREBASE_AUTH_EMULATOR_HOST');
  const fsHost = localHost('FIRESTORE_EMULATOR_HOST');
  const app = initializeApp({ apiKey: 'demo', projectId, authDomain: 'localhost' }, name);
  modularApps.push(app);
  const auth = getAuth(app);
  connectAuthEmulator(auth, 'http://' + authHost.host + ':' + authHost.port, { disableWarnings: true });
  const firestore = getFirestore(app);
  connectFirestoreEmulator(firestore, fsHost.host, fsHost.port);
  return { auth, firestore };
}

function rowsOf(snaps) {
  return snaps.docs.map(snap => {
    const data = snap.data();
    const row = Object.assign({ id: snap.id }, data);
    const ts = row.createdAtServer;
    if (ts && typeof ts.toMillis === 'function') row.createdAtServer = ts.toMillis();
    return row;
  });
}

async function signedBooks(auth, firestore, email) {
  await signInWithEmailAndPassword(auth, email, FIXTURE_PASSWORD);
  const entries = rowsOf(await getDocs(collection(firestore, 'ledgerEntries')));
  const moves = rowsOf(await getDocs(collection(firestore, 'foremanMoves')));
  return { entries, moves };
}

testSeq('T-E0 unauthenticated client cannot list ledger entries on demo-backup-restore', async () => {
  wipeProject('demo-backup-restore');
  const { firestore } = clientFor('te0', 'demo-backup-restore');
  await assertFails(getDocs(collection(firestore, 'ledgerEntries')));
});

testSeq('T-E1 create-only restore skips a resent exists:false and stops on a foreign status', async () => {
  const target = 'demo-backup-restore';
  wipeProject(target);
  wipeProject('demo-backup-status');
  await seedBooks();
  const h = openHarness();
  assert.throws(
    () => h.ctx.UrlFetchApp.fetch('https://example.com/v1/projects', { method: 'get' }),
    /blocked host/,
  );
  const file = runDaily(h);
  assert.ok(h.sentAuth.length > 0);
  assert.ok(h.sentAuth.every(value => value === 'Bearer owner'));
  h.ctx.CONFIG.restoreBatchSize = 1;
  h.flags.crashAfterBatchWrite = true;
  assert.throws(
    () => callScript(h, () => h.ctx.restoreFromBackup(file.getName(), target)),
    /injected write crash/,
  );
  const mark = h.batchReports.length;
  callScript(h, () => h.ctx.restoreContinue({ authMode: 'FULL', triggerUid: 'x' }));
  const resent = h.batchReports[mark];
  const codes = (resent.status || []).map(row => row.code).filter(code => code);
  assert.equal(new Set(codes).size, 1);
  const code = codes[0];
  console.log('exists:false emulator code: ' + code);
  assert.equal(code, 6);
  assert.equal(h.ctx.SKIP_CODES[code], true);
  assert.deepEqual(listDocs(target), listDocs(SOURCE_ID));
  assert.throws(
    () => callScript(h, () => h.ctx.restoreFromBackup(file.getName(), target)),
    /target not empty/,
  );
  h.flags.rewriteNextCode = 7;
  assert.throws(
    () => callScript(h, () => h.ctx.restoreFromBackup(file.getName(), 'demo-backup-status')),
    /restore stopped/,
  );
  const saved = JSON.parse(h.props.RESTORE_STATE);
  assert.ok(saved.errorCount >= 1);
});

testSeq('T-E2 a paused restore continues without writing a document twice', async () => {
  wipeProject('demo-backup-pause');
  wipeProject('demo-backup-clean');
  await seedBooks();
  const paused = openHarness();
  paused.ctx.CONFIG.restoreBatchSize = 1;
  paused.ctx.CONFIG.maxRunMs = 1000;
  paused.flags.advanceClockAfterWrite = true;
  const pausedFile = runDaily(paused);
  const mid = callScript(paused, () => paused.ctx.restoreFromBackup(pausedFile.getName(), 'demo-backup-pause'));
  assert.equal(mid.phase, 'full');
  assert.ok(paused.triggers.some(trigger => trigger.getHandlerFunction() === 'restoreContinue'));
  const done = callScript(paused, () => paused.ctx.restoreContinue({ authMode: 'FULL', triggerUid: 'x' }));
  assert.equal(done.phase, 'done');
  const clean = openHarness();
  const cleanFile = runDaily(clean);
  const finished = callScript(clean, () => clean.ctx.restoreFromBackup(cleanFile.getName(), 'demo-backup-clean'));
  assert.equal(finished.phase, 'done');
  const sourceDocs = listDocs(SOURCE_ID);
  const pauseDocs = listDocs('demo-backup-pause');
  const cleanDocs = listDocs('demo-backup-clean');
  assert.deepEqual(pauseDocs, sourceDocs);
  assert.deepEqual(cleanDocs, sourceDocs);
  assert.equal(new Set(pauseDocs.map(row => row.rel)).size, pauseDocs.length);
});

testSeq('T-E3 full plus incremental restore keeps each new id once', async () => {
  const target = 'demo-backup-incr';
  wipeProject(target);
  await seedBooks();
  const owner = db(OWNER_A);
  await assertSucceeds(setDoc(doc(owner, 'subcontracts', 'sub-1'), {
    id: 'sub-1', projectId: 'p1', name: 'أعمال', work: 'بناء', agreedOn: '2026-10-30',
    createdAtServer: serverTimestamp(), createdBy: OWNER_A,
  }));
  await assertSucceeds(setDoc(doc(owner, 'parties', 'party-1'), {
    id: 'party-1', name: 'مقاول', createdBy: OWNER_A, createdAtServer: serverTimestamp(), deviceId: 'dev-owner-a',
  }));
  const h = openHarness();
  const file = runDaily(h);
  await assertSucceeds(setDoc(doc(owner, 'ledgerEntries', 'incr-led'), entryFields(OWNER_A, {
    id: 'incr-led', amount: 300,
  })));
  await assertSucceeds(setDoc(doc(owner, 'foremanMoves', 'incr-mv'), {
    id: 'incr-mv', foremanId: 'f1', kind: 'settle', amount: 500, date: '2026-10-31', note: 'تسوية',
    isReversal: false, createdAtDevice: 1700000000001, createdAtServer: serverTimestamp(),
    createdBy: OWNER_A, deviceId: 'dev-owner-a',
  }));
  await assertSucceeds(setDoc(doc(owner, 'subcontractAmendments', 'incr-am'), {
    id: 'incr-am', subcontractId: 'sub-1', projectId: 'p1', amount: 1500, date: '2026-10-30', note: 'تعديل',
    createdAtServer: serverTimestamp(), createdBy: OWNER_A,
  }));
  const txnId = 'aaaaaaaa-bbbb-cccc-dddd-000000000001';
  await assertSucceeds(setDoc(doc(owner, 'accountTxns', txnId), {
    id: txnId, kind: 'body', purpose: 'payLabor', projectId: 'p1', partyId: 'party-1', ledger: 'labor',
    currency: 'IQD', fxRate: 1, amount: 100, txnDate: '2026-10-30', description: 'دفع',
    createdBy: OWNER_A, createdAtServer: serverTimestamp(), deviceId: 'dev-owner-a',
  }));
  await testEnv.withSecurityRulesDisabled(async ctx => {
    await setDoc(doc(ctx.firestore(), 'materialMoves', 'incr-mm'), {
      id: 'incr-mm', move: 'supply', agreementId: 'a1', partyId: 'p1', projectId: 'p1', purchaseId: 'e1',
      qty: 5, unit: 'bag', value: 100, deduct: false, txnDate: '2026-10-31', createdBy: OWNER_A,
      deviceId: 'dev-owner-a', createdAtServer: serverTimestamp(),
    });
  });
  h.clock.ms += 60 * 60 * 1000;
  const incr = callScript(h, () => h.ctx.incrementalBackup());
  assert.ok(incr && incr.documents && incr.documents.length);
  const names = incr.documents.map(row => row.name);
  for (const id of ['ledgerEntries/incr-led', 'foremanMoves/incr-mv', 'subcontractAmendments/incr-am', 'accountTxns/' + txnId, 'materialMoves/incr-mm']) {
    assert.ok(names.some(name => name.endsWith('/' + id)), id);
  }
  const done = callScript(h, () => h.ctx.restoreFromBackup(file.getName(), target));
  assert.equal(done.phase, 'done');
  const rels = listDocs(target).map(row => row.rel);
  for (const rel of ['ledgerEntries/incr-led', 'foremanMoves/incr-mv', 'subcontractAmendments/incr-am', 'accountTxns/' + txnId, 'materialMoves/incr-mm']) {
    assert.equal(rels.filter(item => item === rel).length, 1, rel);
  }
});

testSeq('T-E4 restored owners sign in and the ledger figures match the fixture', async () => {
  const target = 'demo-backup-read';
  wipeProject(target);
  const fixture = await seedBooks();
  const h = openHarness();
  const file = runDaily(h);
  const rosterFile = h.fileByName('auth-2026-11-16.json');
  assert.equal(rosterFile.length, 1);
  const roster = JSON.parse(Buffer.from(rosterFile[0].getBlob().getBytes()).toString('utf8'));
  assert.deepEqual(roster.users.map(user => user.localId).sort(), [OWNER_A, OWNER_B, SITE].sort());
  const done = callScript(h, () => h.ctx.restoreFromBackup(file.getName(), target));
  assert.equal(done.phase, 'done');
  // The Auth emulator maps every client API key to its configured project, so
  // signInWithEmailAndPassword reads that project's accounts. Firestore still
  // uses the app project id, which is the restore target. The localIds match
  // the roster the script wrote onto the target.
  setFixturePassword(SOURCE_ID, OWNER_A, EMAIL_A);
  setFixturePassword(SOURCE_ID, OWNER_B, EMAIL_B);
  setFixturePassword(SOURCE_ID, SITE, EMAIL_SITE);
  const { auth, firestore } = clientFor('te4', target);
  const ownerUser = { uid: OWNER_A, role: 'owner', active: true, assignedProjectIds: [] };
  const first = await signedBooks(auth, firestore, EMAIL_A);
  const ownerTotals = Ledger.totals(first.entries);
  assert.deepEqual(ownerTotals, Ledger.totals(fixture.entries));
  assert.deepEqual(Ledger.projectSummary(ownerUser, first.entries), ownerTotals);
  assert.deepEqual(
    Ledger.foremanBalance('f1', first.moves, first.entries),
    Ledger.foremanBalance('f1', fixture.moves, fixture.entries),
  );
  await signOut(auth);
  const second = await signedBooks(auth, firestore, EMAIL_B);
  assert.deepEqual(Ledger.totals(second.entries), ownerTotals);
  await signOut(auth);
  await signInWithEmailAndPassword(auth, EMAIL_SITE, FIXTURE_PASSWORD);
  await assertFails(getDoc(doc(firestore, 'users', OWNER_A)));
});

testSeq('T-E5 overwrite restores the project and leaves the ledger edit', async () => {
  const target = 'demo-backup-diff';
  wipeProject(target);
  await seedBooks();
  const h = openHarness();
  const file = runDaily(h);
  const name = file.getName();
  callScript(h, () => h.ctx.restoreFromBackup(name, target));
  setFixturePassword(SOURCE_ID, OWNER_A, EMAIL_A);
  const { auth, firestore } = clientFor('te5', target);
  await signInWithEmailAndPassword(auth, EMAIL_A, FIXTURE_PASSWORD);
  await assertSucceeds(updateDoc(doc(firestore, 'projects', 'p1'), { name: 'اسم معدّل' }));
  const ledger = adminGet(target, 'ledgerEntries/exp-a');
  ledger.fields.amount = { integerValue: '1001' };
  adminUpdate(target, 'ledgerEntries/exp-a', ledger.fields);
  const wide = callScript(h, () => h.ctx.dryRunRestoreDiff(name, target, {
    collections: ['projects', 'ledgerEntries'],
  }));
  assert.equal(wide.perCollection.projects.different, 1);
  assert.equal(wide.perCollection.ledgerEntries.different, 1);
  const narrow = callScript(h, () => h.ctx.dryRunRestoreDiff(name, target, { collections: ['projects'] }));
  const done = callScript(h, () => h.ctx.restoreFromBackup(name, target, {
    mode: 'overwrite',
    confirm: narrow.confirmToken,
    collections: ['projects'],
  }));
  assert.equal(done.phase, 'done');
  const project = await getDoc(doc(firestore, 'projects', 'p1'));
  assert.equal(project.data().name, 'مشروع المدرسة');
  const entry = await getDoc(doc(firestore, 'ledgerEntries', 'exp-a'));
  assert.equal(entry.data().amount, 1001);
});

testSeq('T-E6 empty subcontract and account collections count as zero', async () => {
  const target = 'demo-backup-empty';
  wipeProject(target);
  await seedBooks();
  const h = openHarness();
  const file = runDaily(h);
  const data = readStored(file);
  for (const name of EMPTY_COUNTS) assert.equal(data.counts[name], 0, name);
  const done = callScript(h, () => h.ctx.restoreFromBackup(file.getName(), target));
  assert.equal(done.phase, 'done');
  assert.equal(done.errorCount, 0);
});

testSeq('T-E7 a pull with the stored watermark skips a backdated admin write', async () => {
  await seedBooks();
  const ownerUser = { uid: OWNER_A, role: 'owner', active: true, assignedProjectIds: [] };
  const store = { entries: [], projects: [], pendingIds: [], watermark: null };
  async function pull() {
    const result = await Sync.pullChanges({
      user: ownerUser,
      watermark: store.watermark,
      pendingIds: store.pendingIds,
      localEntries: store.entries,
      localProjects: store.projects,
      read: async spec => {
        if (spec.id) {
          const snap = await getDocFromServer(doc(db(OWNER_A), spec.collection, spec.id));
          return snap.exists() ? [snap.data()] : [];
        }
        const clauses = (spec.where || []).map(([field, op, value]) => where(
          field, op, field === 'createdAtServer' ? Timestamp.fromMillis(/** @type {number} */ (value)) : value,
        ));
        const src = clauses.length
          ? query(collection(db(OWNER_A), spec.collection), ...clauses)
          : collection(db(OWNER_A), spec.collection);
        const snap = await getDocsFromServer(src);
        return snap.docs.map(row => row.data());
      },
    });
    store.entries = result.entries;
    store.projects = result.projects;
    store.watermark = result.watermark;
    return result;
  }
  await pull();
  const mark = store.watermark && store.watermark.entries;
  assert.equal(typeof mark, 'number');
  const when = new Date(mark - 24 * 60 * 60 * 1000).toISOString();
  adminUpdate(SOURCE_ID, 'ledgerEntries/backdated', {
    id: { stringValue: 'backdated' },
    projectId: { stringValue: 'p1' },
    direction: { stringValue: 'expense' },
    entryType: { stringValue: 'materials' },
    amount: { integerValue: '50' },
    isReversal: { booleanValue: false },
    createdBy: { stringValue: OWNER_A },
    createdAtServer: { timestampValue: when },
  });
  const again = await pull();
  assert.equal(again.entries.some(row => row.id === 'backdated'), false);
  store.watermark = null;
  const full = await pull();
  assert.equal(full.entries.some(row => row.id === 'backdated'), true);
});

testSeq('T-E8 photo restore writes only the matching JPEG and refuses the live id', async () => {
  const target = 'demo-backup-photo';
  wipeProject(target);
  await seedBooks();
  const owner = db(OWNER_A);
  async function addPhoto(id, count, usageBytes) {
    await assertSucceeds(setDoc(doc(owner, 'ledgerEntries', id), entryFields(OWNER_A, { id, amount: 10 })));
    const batch = writeBatch(owner);
    batch.set(doc(owner, 'receiptMeta', id), {
      entryId: id, projectId: 'p1', entryCreatedBy: OWNER_A, createdBy: OWNER_A, mime: 'image/jpeg',
      bytes: 8, width: 32, height: 24, sha256: SHA, createdAtDevice: 1700000000000,
      deviceId: 'dev-owner-a', createdAtServer: serverTimestamp(),
    });
    batch.set(doc(owner, 'receiptPhotos', id), {
      entryId: id, projectId: 'p1', createdBy: OWNER_A, entryCreatedBy: OWNER_A,
      data: Bytes.fromUint8Array(new Uint8Array(8)),
    });
    batch.set(doc(owner, 'receiptUsage', 'total'), { bytes: usageBytes, count, lastEntryId: id });
    await assertSucceeds(batch.commit());
  }
  await addPhoto('photo-a', 1, 8);
  await addPhoto('photo-b', 2, 16);
  await addPhoto('photo-c', 3, 24);
  const h = openHarness();
  const file = runDaily(h);
  h.files.forEach(item => {
    if (String(item.getName()).endsWith('.jpg')) item.setTrashed(true);
  });
  const restored = callScript(h, () => h.ctx.restoreFromBackup(file.getName(), target));
  assert.equal(restored.phase, 'done');
  assert.equal(listDocs(target).some(row => row.rel.indexOf('receiptPhotos/') === 0), false);
  h.ctx.writeJpeg_('p1', 'photo-a', Array.from(Buffer.alloc(8, 1)));
  h.ctx.writeJpeg_('p1', 'photo-b', Array.from(Buffer.alloc(9, 1)));
  const first = callScript(h, () => h.ctx.restorePhotos(target, file.getName()));
  assert.equal(first.created, 1);
  assert.equal(first.errorCount, 0);
  assert.ok(first.skipped >= 2);
  const photos = listDocs(target).filter(row => row.rel.indexOf('receiptPhotos/') === 0);
  assert.deepEqual(photos.map(row => row.rel), ['receiptPhotos/photo-a']);
  assert.equal(Buffer.from(photos[0].fields.data.bytesValue, 'base64').length, 8);
  const second = callScript(h, () => h.ctx.restorePhotos(target, file.getName()));
  assert.equal(second.created, 0);
  assert.equal(second.errorCount, 0);
  assert.equal(listDocs(target).filter(row => row.rel.indexOf('receiptPhotos/') === 0).length, 1);
  assert.throws(
    () => callScript(h, () => h.ctx.restorePhotos(SOURCE_ID, file.getName())),
    /live target refused/,
  );
});
