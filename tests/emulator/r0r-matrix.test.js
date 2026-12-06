// R0r allow/deny matrix for the ledger create paths in RC5.
// Rows above the limit group have the same allow/deny on main and on this head.
// The limit group is the exception: main denies those four shapes only because
// the evaluation hits 1000 expressions, and this head allows them.
// Local emulator only. R0R_RULES points at a scratch rules file for the main run and for mutants.
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const test = require('node:test');
const assert = require('node:assert/strict');
const { initializeTestEnvironment, assertFails, assertSucceeds } = require('@firebase/rules-unit-testing');
const { doc, setDoc, serverTimestamp } = require('firebase/firestore');

const PROJECT = 'ahl-aljazeera-accounting';
const OWNER = 'owner-1';
const SITE = 'site-1';
const CLERK = 'clerk-1';

function localHost(name) {
  const raw = process.env[name];
  if (!raw || !/^(127\.0\.0\.1|localhost):\d+$/.test(raw)) {
    throw new Error(name + ' must be a local emulator (refusing production). Got: ' + raw);
  }
  const [host, port] = raw.split(':');
  return { host, port: Number(port) };
}

const rulesPath = process.env.R0R_RULES || path.join(__dirname, '../../firestore.rules');
const RULES = fs.readFileSync(rulesPath, 'utf8');
const HEAD_RULES = fs.readFileSync(path.join(__dirname, '../../firestore.rules'), 'utf8');
const MAIN_SHA = 'eb8afa774b27ce1e1a9c9a21c76d8badf29d97af';
const MAIN_RULES = execFileSync('git', ['show', MAIN_SHA + ':firestore.rules'], {
  encoding: 'utf8',
  cwd: path.join(__dirname, '../..'),
});

let testEnv;
let chain = Promise.resolve();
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
    firestore: { rules: RULES, host: host.host, port: host.port },
  });
});

test.after(async () => { if (testEnv) await testEnv.cleanup(); });

function db(uid) {
  const cached = contexts.get(uid);
  if (cached) return cached;
  const firestore = testEnv.authenticatedContext(uid).firestore();
  contexts.set(uid, firestore);
  return firestore;
}

async function loadRules(rules) {
  const host = testEnv.emulators.firestore;
  const url = 'http://' + host.host + ':' + host.port + '/emulator/v1/projects/' + PROJECT + ':securityRules';
  const resp = await fetch(url, {
    method: 'PUT',
    body: JSON.stringify({ rules: { files: [{ content: rules }] } }),
  });
  if (!resp.ok) throw new Error(await resp.text());
}

async function expectLimitDenial(promise) {
  try {
    await promise;
  } catch (err) {
    const message = err && err.message ? err.message : String(err);
    assert.ok(message.includes('1000'), 'denial was not the 1000-expression limit: ' + message.slice(0, 500));
    return;
  }
  throw new Error('write was allowed');
}

function userDoc(uid, over) {
  return Object.assign({
    displayName: 'مستخدم', email: uid + '@example.invalid', role: 'site', active: true,
    assignedProjectIds: ['p1'], createdAtServer: new Date(), createdBy: OWNER,
  }, over);
}

function projectDoc(id, status) {
  return {
    id, name: id, clientName: 'زبون', location: 'السماوة', currency: 'IQD', status: status || 'active',
    createdAtDevice: 1, createdAtServer: new Date(), createdBy: OWNER, deviceId: 'admin',
  };
}

function entry(uid, id, over) {
  const row = Object.assign({
    id, projectId: 'p1', direction: 'expense', entryType: 'materials', amount: 1000,
    currency: 'IQD', entryDate: '2026-10-30', isReversal: false, createdAtDevice: 1700000000000,
    createdBy: uid, deviceId: 'dev-' + uid,
  }, over || {});
  row.createdAtServer = serverTimestamp();
  return row;
}

function put(uid, id, over) {
  return setDoc(doc(db(uid), 'ledgerEntries', id), entry(uid, id, over));
}

async function adminSet(col, id, data) {
  await testEnv.withSecurityRulesDisabled(async ctx => {
    await setDoc(doc(ctx.firestore(), col, id), data);
  });
}

async function seed() {
  await testEnv.clearFirestore();
  contexts.clear();
  await testEnv.withSecurityRulesDisabled(async ctx => {
    const d = ctx.firestore();
    await setDoc(doc(d, 'users', OWNER), userDoc(OWNER, {
      role: 'owner', displayName: 'أمير', email: 'owner@example.invalid', assignedProjectIds: [],
    }));
    await setDoc(doc(d, 'users', SITE), userDoc(SITE, {
      displayName: 'أحمد', email: 'site@example.invalid', assignedProjectIds: ['p1'],
    }));
    await setDoc(doc(d, 'users', CLERK), userDoc(CLERK, {
      role: 'clerk', displayName: 'كاتب', email: 'clerk@example.invalid', assignedProjectIds: ['p1'],
    }));
    await setDoc(doc(d, 'projects', 'p1'), projectDoc('p1', 'active'));
    await setDoc(doc(d, 'projects', 'p-closed'), projectDoc('p-closed', 'closed'));
    await setDoc(doc(d, 'foremen', 'fm1'), {
      id: 'fm1', name: 'حسن', createdAtServer: new Date(), createdBy: OWNER,
    });
    await setDoc(doc(d, 'subcontracts', 'sc1'), {
      id: 'sc1', projectId: 'p1', name: 'مقاول الكهرباء', work: 'عمل', agreedOn: '2026-10-03',
      createdAtServer: new Date(), createdBy: OWNER,
    });
    await setDoc(doc(d, 'subcontracts', 'sc-other'), {
      id: 'sc-other', projectId: 'p2', name: 'مقاول آخر', work: 'عمل', agreedOn: '2026-10-03',
      createdAtServer: new Date(), createdBy: OWNER,
    });
  });
}

async function seeded(fn) {
  await seed();
  await fn();
}

function reversal(uid, orig, over) {
  const name = uid === OWNER ? 'أمير' : 'أحمد';
  return entry(uid, 'rev_' + orig.id, Object.assign({
    isReversal: true, reversesEntryId: orig.id, reversalReason: 'تصحيح:',
    amount: orig.amount, entryType: orig.entryType, direction: orig.direction, projectId: orig.projectId,
    description: 'تصحيح: ', partyName: '', createdByName: name,
  }, over || {}));
}

testSeq('M1 owner create covers expense, materials, labour, and clientPayment', () => seeded(async () => {
  await assertSucceeds(put(OWNER, 'm1-expense', { entryType: 'expense', createdByName: 'أمير', partyName: '' }));
  await assertSucceeds(put(OWNER, 'm1-materials', { entryType: 'materials', createdByName: 'أمير', partyName: '' }));
  await assertSucceeds(put(OWNER, 'm1-labour', { entryType: 'labour', createdByName: 'أمير', partyName: '' }));
  await assertSucceeds(put(OWNER, 'm1-pay', {
    direction: 'income', entryType: 'clientPayment', amount: 2500, createdByName: 'أمير', partyName: '',
  }));
}));

testSeq('M2 owner create with a foreman', () => seeded(async () => {
  await assertSucceeds(put(OWNER, 'm2-fm', {
    entryType: 'expense', foremanId: 'fm1', amount: 35000, createdByName: 'أمير', partyName: '',
  }));
}));

testSeq('M3 owner create with subcontractId', () => seeded(async () => {
  await assertSucceeds(put(OWNER, 'm3-sub', {
    entryType: 'subcontractor', subcontractId: 'sc1', amount: 3000000, createdByName: 'أمير', partyName: '',
  }));
}));

testSeq('M4 site create on an assigned project', () => seeded(async () => {
  await assertSucceeds(put(SITE, 'm4-site', { entryType: 'materials', createdByName: 'أحمد', partyName: '' }));
}));

testSeq('M5 site subcontractor payment with a link', () => seeded(async () => {
  await assertSucceeds(put(SITE, 'm5-link', {
    entryType: 'subcontractor', subcontractId: 'sc1', amount: 3000000, createdByName: 'أحمد', partyName: '',
  }));
}));

testSeq('M6 owner reversal plain تصحيح:', () => seeded(async () => {
  const orig = { id: 'm6-orig', projectId: 'p1', direction: 'expense', entryType: 'materials', amount: 1000 };
  await adminSet('ledgerEntries', orig.id, entry(OWNER, orig.id, { createdAtServer: new Date() }));
  await assertSucceeds(setDoc(doc(db(OWNER), 'ledgerEntries', 'rev_' + orig.id), reversal(OWNER, orig)));
}));

testSeq('M7 owner reversal of a foreman-paid row', () => seeded(async () => {
  const orig = {
    id: 'm7-orig', projectId: 'p1', direction: 'expense', entryType: 'materials', amount: 35000, foremanId: 'fm1',
  };
  await adminSet('ledgerEntries', orig.id, entry(OWNER, orig.id, { foremanId: 'fm1', amount: 35000, createdAtServer: new Date() }));
  await assertSucceeds(setDoc(doc(db(OWNER), 'ledgerEntries', 'rev_' + orig.id), reversal(OWNER, orig, { foremanId: 'fm1' })));
}));

testSeq('M8 site reversal of its own row', () => seeded(async () => {
  const orig = { id: 'm8-orig', projectId: 'p1', direction: 'expense', entryType: 'materials', amount: 250 };
  await adminSet('ledgerEntries', orig.id, entry(SITE, orig.id, { amount: 250, createdAtServer: new Date() }));
  await assertSucceeds(setDoc(doc(db(SITE), 'ledgerEntries', 'rev_' + orig.id), reversal(SITE, orig)));
}));

testSeq('M9 reversal whose description starts L:', () => seeded(async () => {
  const orig = { id: 'm9-orig', projectId: 'p1', direction: 'expense', entryType: 'labour', amount: 80000 };
  await adminSet('ledgerEntries', orig.id, entry(OWNER, orig.id, { entryType: 'labour', amount: 80000, createdAtServer: new Date() }));
  await assertSucceeds(setDoc(doc(db(OWNER), 'ledgerEntries', 'rev_' + orig.id), reversal(OWNER, orig, {
    description: 'L:' + orig.id + ';تصحيح: ',
  })));
}));

testSeq('M8+M9 site user reverses its own L: labour row', () => seeded(async () => {
  const orig = { id: 'm89-orig', projectId: 'p1', direction: 'expense', entryType: 'labour', amount: 80000 };
  await adminSet('ledgerEntries', orig.id, entry(SITE, orig.id, { entryType: 'labour', amount: 80000, createdAtServer: new Date() }));
  await assertSucceeds(setDoc(doc(db(SITE), 'ledgerEntries', 'rev_' + orig.id), reversal(SITE, orig, {
    description: 'L:' + orig.id + ';تصحيح: ',
  })));
}));

// Handmade. The app cannot produce an L: reversal of a foreman row: reclass requires no foremanId,
// and laborReviews on a foreman row is denied. The rules still allow this request.
testSeq('M10 owner L: reversal of a foreman-paid labour row', () => seeded(async () => {
  const orig = {
    id: 'm10-orig', projectId: 'p1', direction: 'expense', entryType: 'labour', amount: 80000, foremanId: 'fm1',
  };
  await adminSet('ledgerEntries', orig.id, entry(OWNER, orig.id, {
    entryType: 'labour', amount: 80000, foremanId: 'fm1', createdAtServer: new Date(),
  }));
  await assertSucceeds(setDoc(doc(db(OWNER), 'ledgerEntries', 'rev_' + orig.id), reversal(OWNER, orig, {
    foremanId: 'fm1', description: 'L:' + orig.id + ';تصحيح: ',
  })));
}));

testSeq('refuse wrong type', () => seeded(async () => {
  await assertFails(put(OWNER, 'bad-type', { entryType: 'wage' }));
}));

testSeq('refuse bad amount', () => seeded(async () => {
  await assertFails(put(OWNER, 'bad-amount', { amount: 0 }));
}));

testSeq('refuse closed project', () => seeded(async () => {
  await assertFails(put(OWNER, 'bad-closed', { projectId: 'p-closed' }));
}));

testSeq('refuse wrong role', () => seeded(async () => {
  await assertFails(put(CLERK, 'bad-role', {}));
}));

testSeq('refuse foreman missing', () => seeded(async () => {
  await assertFails(put(OWNER, 'bad-fm', { foremanId: 'missing' }));
}));

testSeq('refuse reversal of a reversal', () => seeded(async () => {
  await adminSet('ledgerEntries', 'rev_already', entry(OWNER, 'rev_already', {
    isReversal: true, reversesEntryId: 'already', reversalReason: 'تصحيح:', amount: 1000, createdAtServer: new Date(),
  }));
  const orig = { id: 'rev_already', projectId: 'p1', direction: 'expense', entryType: 'materials', amount: 1000 };
  await assertFails(setDoc(doc(db(OWNER), 'ledgerEntries', 'rev_rev_already'), reversal(OWNER, orig)));
}));

testSeq('refuse second reversal', () => seeded(async () => {
  const orig = { id: 'twice-orig', projectId: 'p1', direction: 'expense', entryType: 'materials', amount: 1000 };
  await adminSet('ledgerEntries', orig.id, entry(OWNER, orig.id, { createdAtServer: new Date() }));
  const rev = reversal(OWNER, orig);
  await assertSucceeds(setDoc(doc(db(OWNER), 'ledgerEntries', rev.id), rev));
  await assertFails(setDoc(doc(db(OWNER), 'ledgerEntries', rev.id), rev));
}));

testSeq('refuse wrong reversal field', () => seeded(async () => {
  const orig = { id: 'field-orig', projectId: 'p1', direction: 'expense', entryType: 'materials', amount: 1000 };
  await adminSet('ledgerEntries', orig.id, entry(OWNER, orig.id, { createdAtServer: new Date() }));
  await assertFails(setDoc(doc(db(OWNER), 'ledgerEntries', 'rev_' + orig.id), reversal(OWNER, orig, { amount: 999 })));
}));

testSeq('refuse a description longer than 500', () => seeded(async () => {
  await assertFails(put(OWNER, 'bad-desc', { description: 'a'.repeat(501) }));
}));

testSeq('refuse a createdByName that is not the writer', () => seeded(async () => {
  await assertFails(put(SITE, 'bad-name', { createdByName: 'سامي' }));
}));

testSeq('refuse a partyName longer than 100', () => seeded(async () => {
  await assertFails(put(OWNER, 'bad-party', { partyName: 'a'.repeat(101) }));
}));

testSeq('refuse a subcontract link on a materials row', () => seeded(async () => {
  await assertFails(put(SITE, 'bad-link', { entryType: 'materials', subcontractId: 'sc1' }));
}));

testSeq('refuse a reversal whose projectId differs from the original', () => seeded(async () => {
  await adminSet('projects', 'p2', projectDoc('p2', 'active'));
  const orig = { id: 'rev-proj', projectId: 'p2', direction: 'expense', entryType: 'materials', amount: 1000 };
  await adminSet('ledgerEntries', orig.id, entry(OWNER, orig.id, { projectId: 'p2', createdAtServer: new Date() }));
  await assertFails(setDoc(doc(db(OWNER), 'ledgerEntries', 'rev_' + orig.id), reversal(OWNER, orig, { projectId: 'p1' })));
}));

// The stored original is income/materials, which the app would not write. The reversal is a
// normal expense/materials row, so typeOk passes and only orig.direction differs.
testSeq('refuse a reversal whose direction differs from the original', () => seeded(async () => {
  const orig = { id: 'rev-dir', projectId: 'p1', direction: 'income', entryType: 'materials', amount: 1000 };
  await adminSet('ledgerEntries', orig.id, entry(OWNER, orig.id, {
    direction: 'income', entryType: 'materials', createdAtServer: new Date(),
  }));
  await assertFails(setDoc(doc(db(OWNER), 'ledgerEntries', 'rev_' + orig.id), reversal(OWNER, orig, { direction: 'expense' })));
}));

testSeq('refuse a reversal whose entryType differs from the original', () => seeded(async () => {
  const orig = { id: 'rev-type', projectId: 'p1', direction: 'expense', entryType: 'materials', amount: 1000 };
  await adminSet('ledgerEntries', orig.id, entry(OWNER, orig.id, { createdAtServer: new Date() }));
  await assertFails(setDoc(doc(db(OWNER), 'ledgerEntries', 'rev_' + orig.id), reversal(OWNER, orig, { entryType: 'labour' })));
}));

testSeq('refuse a missing project', () => seeded(async () => {
  await assertFails(put(OWNER, 'bad-noproj', { projectId: 'p-none' }));
}));

testSeq('refuse a missing original', () => seeded(async () => {
  const orig = { id: 'missing-orig', projectId: 'p1', direction: 'expense', entryType: 'materials', amount: 1000 };
  await assertFails(setDoc(doc(db(OWNER), 'ledgerEntries', 'rev_' + orig.id), reversal(OWNER, orig)));
}));

// Allowed on this head. Denied on main only by the 1000-expression limit.
// These rows load both rulesets themselves, so a mutant file in R0R_RULES does not change them.
// M5+M8 is the app path: ledger.js copies subcontractId onto the reversal, and a site
// subcontractor row carries a link. The other three shapes are handmade.
async function limitFlip(prepare) {
  await seed();
  const write = await prepare();
  try {
    await loadRules(MAIN_RULES);
    await expectLimitDenial(write());
    await loadRules(HEAD_RULES);
    await assertSucceeds(write());
  } finally {
    await loadRules(RULES);
  }
}

testSeq('limit M5+M8 site reversal of its own linked subcontractor payment', () => limitFlip(async () => {
  const orig = { id: 'lim-m58', projectId: 'p1', direction: 'expense', entryType: 'subcontractor', amount: 3000000, subcontractId: 'sc1' };
  await adminSet('ledgerEntries', orig.id, entry(SITE, orig.id, {
    entryType: 'subcontractor', subcontractId: 'sc1', amount: 3000000, createdAtServer: new Date(),
  }));
  return () => setDoc(doc(db(SITE), 'ledgerEntries', 'rev_' + orig.id), reversal(SITE, orig, { subcontractId: 'sc1' }));
}));

testSeq('limit M5+M8+L handmade site L: reversal of its own linked subcontractor payment', () => limitFlip(async () => {
  const orig = { id: 'lim-m58l', projectId: 'p1', direction: 'expense', entryType: 'subcontractor', amount: 3000000, subcontractId: 'sc1' };
  await adminSet('ledgerEntries', orig.id, entry(SITE, orig.id, {
    entryType: 'subcontractor', subcontractId: 'sc1', amount: 3000000, createdAtServer: new Date(),
  }));
  return () => setDoc(doc(db(SITE), 'ledgerEntries', 'rev_' + orig.id), reversal(SITE, orig, {
    subcontractId: 'sc1', description: 'L:' + orig.id + ';تصحيح: ',
  }));
}));

testSeq('limit M3+M7 handmade owner reversal of a foreman-linked subcontractor row', () => limitFlip(async () => {
  const orig = {
    id: 'lim-m37', projectId: 'p1', direction: 'expense', entryType: 'subcontractor',
    amount: 3000000, subcontractId: 'sc1', foremanId: 'fm1',
  };
  await adminSet('ledgerEntries', orig.id, entry(OWNER, orig.id, {
    entryType: 'subcontractor', subcontractId: 'sc1', foremanId: 'fm1', amount: 3000000, createdAtServer: new Date(),
  }));
  return () => setDoc(doc(db(OWNER), 'ledgerEntries', 'rev_' + orig.id), reversal(OWNER, orig, {
    subcontractId: 'sc1', foremanId: 'fm1',
  }));
}));

testSeq('limit M3+M7+L handmade owner L: reversal of a foreman-linked subcontractor row', () => limitFlip(async () => {
  const orig = {
    id: 'lim-m37l', projectId: 'p1', direction: 'expense', entryType: 'subcontractor',
    amount: 3000000, subcontractId: 'sc1', foremanId: 'fm1',
  };
  await adminSet('ledgerEntries', orig.id, entry(OWNER, orig.id, {
    entryType: 'subcontractor', subcontractId: 'sc1', foremanId: 'fm1', amount: 3000000, createdAtServer: new Date(),
  }));
  return () => setDoc(doc(db(OWNER), 'ledgerEntries', 'rev_' + orig.id), reversal(OWNER, orig, {
    subcontractId: 'sc1', foremanId: 'fm1', description: 'L:' + orig.id + ';تصحيح: ',
  }));
}));
