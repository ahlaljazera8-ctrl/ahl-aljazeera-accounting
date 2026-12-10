// S4 rules R-2 and the client writes that pass through them.
// Run only under the Firestore emulator. Every probe uses a fresh id.
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const assert = require('node:assert/strict');
const {
  initializeTestEnvironment, assertFails, assertSucceeds,
} = require('@firebase/rules-unit-testing');
const {
  doc, getDoc, setDoc, updateDoc, deleteDoc, serverTimestamp,
} = require('firebase/firestore');
const supplyLedger = require('../helpers/ledger-supply-on');

const PROJECT_ID = 'demo-agreement-materials';
const OWNER = 'owner-a';
const SITE = 'site-1';
const OFF = 'owner-off';
const PARTY = 'party-1';
const P1 = 'p1';
const RULES = fs.readFileSync(path.join(__dirname, '../../firestore.rules'), 'utf8');
/** @type {Array<'lump' | 'unit' | 'daily' | 'milestone'>} */
const METHODS = ['lump', 'unit', 'daily', 'milestone'];
const BAD = ['both', '', 'LABORONLY', 1, true, null, ['laborOnly']];

const LEDGER_ID = require.resolve('../../public/ledger.js');
const Ledger = require('../../public/ledger.js');
/** @type {any} */
const g = globalThis;
g.Ledger = Ledger;
const Sync = require('../../public/sync.js');
const Work = require('../../public/accounts-work.js');

function localHost(name) {
  const raw = process.env[name];
  if (!raw || !/^(127\.0\.0\.1|localhost):\d+$/.test(raw)) {
    throw new Error(name + ' must be a local emulator (refusing production). Got: ' + raw);
  }
  const [host, port] = raw.split(':');
  return { host, port: Number(port) };
}

let testEnv;
let chain = Promise.resolve();
let seq = 0;
/** @type {Map<string, import('firebase/firestore').Firestore>} */
const contexts = new Map();

/**
 * @param {string} name
 * @param {() => Promise<void>} fn
 */
function testSeq(name, fn) {
  test(name, { timeout: 180000 }, async () => {
    const prev = chain;
    let release;
    chain = new Promise(r => {
      release = r;
    });
    await prev;
    try {
      await fn();
    } finally {
      release();
    }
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
  for (const fsdb of contexts.values()) {
    const app = /** @type {{ delete?: () => Promise<void> }} */ (/** @type {any} */ (fsdb).app);
    if (app && typeof app.delete === 'function') closing.push(Promise.resolve(app.delete()).catch(() => {}));
  }
  contexts.clear();
  await Promise.all(closing);
  if (testEnv) await testEnv.clearFirestore();
});

/**
 * @param {string} uid
 */
function db(uid) {
  const cached = contexts.get(uid);
  if (cached) return cached;
  const ctx = testEnv.authenticatedContext(uid);
  const fsdb = ctx.firestore();
  contexts.set(uid, fsdb);
  return fsdb;
}

function fresh() {
  seq += 1;
  return 'aaaaaaaa-bbbb-4ccc-8ddd-' + seq.toString(16).padStart(12, '0');
}

/**
 * @param {string} uid
 * @param {Record<string, unknown>} fields
 */
function row(uid, fields) {
  const src = fields || {};
  const out = Object.assign({ createdBy: uid, deviceId: 'device-' + uid }, src);
  if (!Object.prototype.hasOwnProperty.call(src, 'createdAtServer')) out.createdAtServer = serverTimestamp();
  return out;
}

/**
 * @param {string} uid
 * @param {string} id
 * @param {Record<string, unknown>} fields
 */
function send(uid, id, fields) {
  return setDoc(doc(db(uid), 'agreements', id), row(uid, Object.assign({ id }, fields)));
}

const allow = p => assertSucceeds(p);
const deny = p => assertFails(p);

/**
 * @param {string} id
 * @param {string} method
 * @param {Record<string, unknown>} [over]
 */
function agreement(id, method, over) {
  /** @type {Record<string, unknown>} */
  const body = {
    id, partyId: PARTY, projectId: P1, method, description: 'wall', currency: 'IQD',
  };
  if (method === 'lump') body.lumpAmount = 5000;
  if (method === 'unit') {
    body.unitRate = 300000;
    body.unitQty = 4000;
    body.unitName = 'brick';
  }
  if (method === 'daily') body.dayRate = 500;
  if (method === 'milestone') {
    body.milestoneAmount = 8000;
    body.milestoneMode = 'amount';
  }
  return Object.assign(body, over || {});
}

/**
 * @param {Record<string, unknown>} ag
 * @param {Record<string, unknown>} [over]
 */
function reversal(ag, over) {
  const body = Object.assign({}, ag, {
    id: 'rev_' + ag.id,
    reversesId: ag.id,
    reversalReason: 'fix',
  });
  return Object.assign(body, over || {});
}

async function seed() {
  await testEnv.clearFirestore();
  contexts.clear();
  await testEnv.withSecurityRulesDisabled(async ctx => {
    const d = ctx.firestore();
    await setDoc(doc(d, 'users', OWNER), {
      displayName: 'Owner A', email: 'owner-a@example.invalid', role: 'owner', active: true,
      assignedProjectIds: [], createdAtServer: new Date(), createdBy: OWNER,
    });
    await setDoc(doc(d, 'users', SITE), {
      displayName: 'Site', email: 'site@example.invalid', role: 'site', active: true,
      assignedProjectIds: [P1], createdAtServer: new Date(), createdBy: OWNER,
    });
    await setDoc(doc(d, 'users', OFF), {
      displayName: 'Off', email: 'off@example.invalid', role: 'owner', active: false,
      assignedProjectIds: [], createdAtServer: new Date(), createdBy: OWNER,
    });
    await setDoc(doc(d, 'projects', P1), {
      id: P1, name: 'School', clientName: 'Client', location: 'Here', currency: 'IQD', status: 'active',
      createdAtDevice: 1, createdAtServer: new Date(), createdBy: OWNER, deviceId: 'admin',
    });
    await setDoc(doc(d, 'parties', PARTY), {
      id: PARTY, name: 'Kareem', createdBy: OWNER, createdAtServer: new Date(), deviceId: 'admin',
    });
  });
}

/**
 * @param {any} exports
 * @param {() => any} fn
 */
function withLedger(exports, fn) {
  const prev = require.cache[LEDGER_ID];
  const prevGlobal = g.Ledger;
  require.cache[LEDGER_ID] = /** @type {NodeModule} */ ({
    id: LEDGER_ID,
    filename: LEDGER_ID,
    loaded: true,
    exports,
    children: [],
    paths: [],
  });
  g.Ledger = exports;
  try {
    return fn();
  } finally {
    if (prev) require.cache[LEDGER_ID] = prev;
    else delete require.cache[LEDGER_ID];
    g.Ledger = prevGlobal;
  }
}

/**
 * @param {'lump' | 'unit' | 'daily' | 'milestone'} method
 * @param {Record<string, unknown>} [extra]
 */
function clientInput(method, extra) {
  /** @type {Record<string, unknown>} */
  const body = {
    id: fresh(),
    partyId: PARTY,
    projectId: P1,
    method,
    description: 'wall',
    createdBy: OWNER,
    deviceId: 'phone',
  };
  if (method === 'lump') body.lumpAmount = 5000;
  if (method === 'unit') {
    body.unitRate = 300000;
    body.unitQty = 4000;
    body.unitName = 'brick';
  }
  if (method === 'daily') body.dayRate = 500;
  if (method === 'milestone') body.milestoneAmount = 8000;
  return Object.assign(body, extra || {});
}

testSeq('R8a create allows old shape, laborOnly and withMaterials for each method', async () => {
  await seed();
  for (const method of METHODS) {
    const oldId = fresh();
    await allow(send(OWNER, oldId, agreement(oldId, method)));
    const laborId = fresh();
    await allow(send(OWNER, laborId, agreement(laborId, method, { materials: 'laborOnly' })));
    const withId = fresh();
    await allow(send(OWNER, withId, agreement(withId, method, { materials: 'withMaterials' })));
  }
});

testSeq('R8b create denies every value that is not the two words', async () => {
  await seed();
  for (const method of METHODS) {
    for (const bad of BAD) {
      const badId = fresh();
      await deny(send(OWNER, badId, agreement(badId, method, { materials: bad })));
      const twin = fresh();
      await allow(send(OWNER, twin, agreement(twin, method, { materials: 'laborOnly' })));
    }
  }
});

testSeq('R8c an extra key, a site user and an inactive owner are denied', async () => {
  await seed();
  for (const method of METHODS) {
    const extraId = fresh();
    await deny(send(OWNER, extraId, agreement(extraId, method, { materials: 'laborOnly', nope: 1 })));
    const extraTwin = fresh();
    await allow(send(OWNER, extraTwin, agreement(extraTwin, method, { materials: 'laborOnly' })));
    const siteId = fresh();
    await deny(send(SITE, siteId, agreement(siteId, method, { materials: 'withMaterials' })));
    const siteTwin = fresh();
    await allow(send(OWNER, siteTwin, agreement(siteTwin, method, { materials: 'withMaterials' })));
    const offId = fresh();
    await deny(send(OFF, offId, agreement(offId, method, { materials: 'laborOnly' })));
    const offTwin = fresh();
    await allow(send(OWNER, offTwin, agreement(offTwin, method, { materials: 'laborOnly' })));
  }
});

testSeq('R8d a reversal copies the word or omits it when the original omits it', async () => {
  await seed();
  for (const method of METHODS) {
    const oldId = fresh();
    const old = agreement(oldId, method);
    await allow(send(OWNER, oldId, old));
    await allow(send(OWNER, 'rev_' + oldId, reversal(old)));
    const withId = fresh();
    const withAg = agreement(withId, method, { materials: 'withMaterials' });
    await allow(send(OWNER, withId, withAg));
    await allow(send(OWNER, 'rev_' + withId, reversal(withAg)));
    const laborId = fresh();
    const laborAg = agreement(laborId, method, { materials: 'laborOnly' });
    await allow(send(OWNER, laborId, laborAg));
    await allow(send(OWNER, 'rev_' + laborId, reversal(laborAg)));
  }
});

testSeq('R8e a reversal cannot change, drop, add or invent the word', async () => {
  await seed();
  for (const method of METHODS) {
    const changedId = fresh();
    const changed = agreement(changedId, method, { materials: 'withMaterials' });
    await allow(send(OWNER, changedId, changed));
    await deny(send(OWNER, 'rev_' + changedId, reversal(changed, { materials: 'laborOnly' })));
    const changedTwin = fresh();
    const changedOk = agreement(changedTwin, method, { materials: 'withMaterials' });
    await allow(send(OWNER, changedTwin, changedOk));
    await allow(send(OWNER, 'rev_' + changedTwin, reversal(changedOk)));

    const droppedId = fresh();
    const dropped = agreement(droppedId, method, { materials: 'laborOnly' });
    await allow(send(OWNER, droppedId, dropped));
    const droppedRev = reversal(dropped);
    delete droppedRev.materials;
    await deny(send(OWNER, 'rev_' + droppedId, droppedRev));
    const droppedTwin = fresh();
    const droppedOk = agreement(droppedTwin, method, { materials: 'laborOnly' });
    await allow(send(OWNER, droppedTwin, droppedOk));
    await allow(send(OWNER, 'rev_' + droppedTwin, reversal(droppedOk)));

    const addedId = fresh();
    const added = agreement(addedId, method);
    await allow(send(OWNER, addedId, added));
    await deny(send(OWNER, 'rev_' + addedId, reversal(added, { materials: 'laborOnly' })));
    const addedTwin = fresh();
    const addedOk = agreement(addedTwin, method);
    await allow(send(OWNER, addedTwin, addedOk));
    await allow(send(OWNER, 'rev_' + addedTwin, reversal(addedOk)));

    const badId = fresh();
    const bad = agreement(badId, method, { materials: 'withMaterials' });
    await allow(send(OWNER, badId, bad));
    await deny(send(OWNER, 'rev_' + badId, reversal(bad, { materials: 'both' })));
    const badTwin = fresh();
    const badOk = agreement(badTwin, method, { materials: 'withMaterials' });
    await allow(send(OWNER, badTwin, badOk));
    await allow(send(OWNER, 'rev_' + badTwin, reversal(badOk)));
  }
});

testSeq('R8f an update or a delete of an agreement is denied', async () => {
  await seed();
  for (const method of METHODS) {
    for (const word of [undefined, 'laborOnly']) {
      const id = fresh();
      const body = word === undefined ? agreement(id, method) : agreement(id, method, { materials: word });
      await allow(send(OWNER, id, body));
      const ref = doc(db(OWNER), 'agreements', id);
      await deny(updateDoc(ref, { materials: 'withMaterials' }));
      await deny(updateDoc(ref, { materials: 'withMaterials', createdAtServer: serverTimestamp() }));
      const snap = await getDoc(ref);
      assert.equal(snap.exists(), true);
      const got = snap.data() || {};
      if (word === undefined) assert.equal(Object.prototype.hasOwnProperty.call(got, 'materials'), false);
      else assert.equal(got.materials, word);
      await deny(deleteDoc(ref));
      assert.equal((await getDoc(ref)).exists(), true);
    }
  }
});

/**
 * @param {any} built
 */
function remoteOf(built) {
  return Sync.withServerTime(built, serverTimestamp());
}

testSeq('S4-C1 flag on the client agreement is allowed for each method', async () => {
  await seed();
  const on = supplyLedger.load();
  for (const method of METHODS) {
    for (const word of [undefined, 'withMaterials']) {
      const built = withLedger(on, () => Work.agreementDoc(/** @type {any} */ (clientInput(method, word === undefined ? {} : { materials: word }))));
      assert.deepEqual(built.errors, []);
      const remote = remoteOf(built.doc);
      assert.equal(remote.materials, word === undefined ? 'laborOnly' : 'withMaterials');
      await allow(setDoc(doc(db(OWNER), 'agreements', remote.id), remote));
    }
  }
});

testSeq('S4-C2 flag on the client reversal of that agreement is allowed', async () => {
  await seed();
  const on = supplyLedger.load();
  for (const method of METHODS) {
    const built = withLedger(on, () => Work.agreementDoc(/** @type {any} */ (clientInput(method, { materials: 'withMaterials' }))));
    const remote = remoteOf(built.doc);
    await allow(setDoc(doc(db(OWNER), 'agreements', remote.id), remote));
    const rev = withLedger(on, () => Work.agreementReversalDoc({
      agreement: /** @type {any} */ (built.doc),
      reversalReason: 'fix',
      createdBy: OWNER,
      deviceId: 'phone',
    }));
    assert.deepEqual(rev.errors, []);
    const revRemote = remoteOf(rev.doc);
    assert.equal(revRemote.materials, 'withMaterials');
    await allow(setDoc(doc(db(OWNER), 'agreements', revRemote.id), revRemote));
  }
});

testSeq('S4-C3 flag off the old-shape client writes are allowed', async () => {
  await seed();
  for (const method of METHODS) {
    const built = withLedger(Ledger, () => Work.agreementDoc(/** @type {any} */ (clientInput(method, { materials: 'withMaterials' }))));
    assert.deepEqual(built.errors, []);
    assert.equal(Object.prototype.hasOwnProperty.call(built.doc, 'materials'), false);
    const remote = remoteOf(built.doc);
    assert.equal(Object.prototype.hasOwnProperty.call(remote, 'materials'), false);
    await allow(setDoc(doc(db(OWNER), 'agreements', remote.id), remote));
    const rev = withLedger(Ledger, () => Work.agreementReversalDoc({
      agreement: /** @type {any} */ (built.doc),
      reversalReason: 'fix',
      createdBy: OWNER,
      deviceId: 'phone',
    }));
    const revRemote = remoteOf(rev.doc);
    assert.equal(Object.prototype.hasOwnProperty.call(revRemote, 'materials'), false);
    await allow(setDoc(doc(db(OWNER), 'agreements', revRemote.id), revRemote));
  }
});

testSeq('S4-C4 an old phone reversal that drops materials is denied', async () => {
  await seed();
  const on = supplyLedger.load();
  for (const method of METHODS) {
    const built = withLedger(on, () => Work.agreementDoc(/** @type {any} */ (clientInput(method, { materials: 'laborOnly' }))));
    const remote = remoteOf(built.doc);
    await allow(setDoc(doc(db(OWNER), 'agreements', remote.id), remote));
    const rev = withLedger(on, () => Work.agreementReversalDoc({
      agreement: /** @type {any} */ (built.doc),
      reversalReason: 'fix',
      createdBy: OWNER,
      deviceId: 'phone',
    }));
    const stripped = Object.assign({}, rev.doc);
    delete stripped.materials;
    const dropped = remoteOf(stripped);
    assert.equal(Object.prototype.hasOwnProperty.call(dropped, 'materials'), false);
    await deny(setDoc(doc(db(OWNER), 'agreements', dropped.id), dropped));
    const twin = remoteOf(rev.doc);
    assert.equal(twin.materials, 'laborOnly');
    await allow(setDoc(doc(db(OWNER), 'agreements', twin.id), twin));
  }
});
