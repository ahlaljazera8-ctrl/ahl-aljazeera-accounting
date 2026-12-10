// Expression headroom for the S4 agreement create and reversal paths.
// Pad terms are cheap literals on a copy of the rules, loaded through the emulator REST endpoint.
// Nothing here writes those copies back to firestore.rules.
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const test = require('node:test');
const assert = require('node:assert/strict');
const { initializeTestEnvironment } = require('@firebase/rules-unit-testing');
const { doc, setDoc, serverTimestamp } = require('firebase/firestore');

const PROJECT = 'demo-agreement-materials-headroom';
const OWNER = 'owner-a';
const PARTY = 'party-1';
const P1 = 'p1';
const MIN_LEFT = 150;
const ANCHOR = 'allow create: if agreementsCreate();';
const RULES = fs.readFileSync(path.join(__dirname, '../../firestore.rules'), 'utf8');
const S3B_SHA = 'd561d2e57122d41730cb3905d6ddd4839ce40772';
const MAIN = (() => {
  const cwd = path.join(__dirname, '../..');
  try {
    const kind = execFileSync('git', ['cat-file', '-t', S3B_SHA], { cwd, encoding: 'utf8' }).trim();
    if (kind !== 'commit') throw new Error('not a commit');
  } catch (error) {
    const message = error instanceof Error ? error.message : '';
    if (message.startsWith('S5-F5')) throw error;
    throw new Error('S5-F5 missing commit object ' + S3B_SHA);
  }
  return execFileSync('git', ['show', S3B_SHA + ':firestore.rules'], { cwd, encoding: 'utf8' });
})();
/** @type {Array<'lump' | 'unit' | 'daily' | 'milestone'>} */
const METHODS = ['lump', 'unit', 'daily', 'milestone'];

function localHost(name) {
  const raw = process.env[name];
  if (!raw || !/^(127\.0\.0\.1|localhost):\d+$/.test(raw)) {
    throw new Error(name + ' must be a local emulator. Got: ' + raw);
  }
  const [host, port] = raw.split(':');
  return { host, port: Number(port) };
}

function once(src, anchor) {
  assert.equal(src.split(anchor).length, 2, anchor);
}

function pad(src, anchor, bits) {
  if (!src.includes(anchor)) throw new Error('missing anchor: ' + anchor);
  if (bits <= 0) return src;
  const name = 'bit';
  const lines = ['    function ' + name + '() { return 1 == 1; }'];
  const groups = [];
  let left = bits;
  let g = 0;
  while (left > 0) {
    const n = Math.min(20, left);
    let body = name + '()';
    for (let i = 1; i < n; i++) body += ' && ' + name + '()';
    const group = name + 'g' + g;
    lines.push('    function ' + group + '() { return ' + body + '; }');
    groups.push(group + '()');
    left -= n;
    g += 1;
  }
  const needle = 'match /databases/{database}/documents {';
  const withFns = src.replace(needle, needle + '\n' + lines.join('\n'));
  return withFns.replace(anchor, anchor.slice(0, -1) + ' && ' + groups.join(' && ') + ';');
}

const CAL_ANCHOR = 'allow create: if request.auth != null;';
const CAL_BASE = [
  "rules_version = '2';",
  'service cloud.firestore {',
  '  match /databases/{database}/documents {',
  '    match /padCal/{id} {',
  '      ' + CAL_ANCHOR,
  '    }',
  '  }',
  '}',
].join('\n');

let testEnv;
let seq = 0;
/** @type {Map<string, import('firebase/firestore').Firestore>} */
const contexts = new Map();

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

async function admin(fn) {
  await testEnv.withSecurityRulesDisabled(async ctx => { await fn(ctx.firestore()); });
}

function fresh() {
  seq += 1;
  return 'aaaaaaaa-bbbb-4ccc-8ddd-' + seq.toString(16).padStart(12, '0');
}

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
 * @param {string} uid
 * @param {Record<string, unknown>} fields
 */
function row(uid, fields) {
  return Object.assign({ createdBy: uid, deviceId: 'device-' + uid, createdAtServer: serverTimestamp() }, fields);
}

async function probe(rules, write) {
  try {
    await loadRules(rules);
  } catch (err) {
    return { ok: false, err, compile: true };
  }
  try {
    await write();
    return { ok: true };
  } catch (err) {
    return { ok: false, err };
  }
}

async function ceiling(source, label, write) {
  const zero = await probe(pad(source, ANCHOR, 0), write);
  if (!zero.ok) {
    const msg = zero.err && zero.err.message ? zero.err.message : String(zero.err);
    throw new Error(label + ' pad 0 denied: ' + msg.slice(0, 500));
  }
  let lo = 0;
  let hi = 1;
  let seen = await probe(pad(source, ANCHOR, hi), write);
  while (seen.ok) {
    lo = hi;
    if (hi > 4000) throw new Error(label + ' pad did not fail by 4000');
    hi *= 2;
    seen = await probe(pad(source, ANCHOR, hi), write);
  }
  while (hi - lo > 1) {
    const mid = Math.floor((lo + hi) / 2);
    const got = await probe(pad(source, ANCHOR, mid), write);
    if (got.ok) lo = mid;
    else {
      hi = mid;
      seen = got;
    }
  }
  if (seen.compile) {
    const msg = seen.err && seen.err.message ? seen.err.message : String(seen.err);
    throw new Error(label + ' pad ' + hi + ' failed to compile: ' + msg.slice(0, 300));
  }
  return { pass: lo, fail: hi };
}

function leftOf(bound, cal) {
  const unitLow = 1000 / cal.fail;
  const unitHigh = 1000 / cal.pass;
  return {
    low: bound.pass * unitLow,
    high: bound.fail * unitHigh,
  };
}

function report(id, left) {
  console.log('AMH ' + id + ' left ' + left.low.toFixed(1) + '-' + left.high.toFixed(1));
  assert.ok(left.low >= MIN_LEFT, id + ' left ' + left.low.toFixed(1));
}

test.before(async () => {
  once(RULES, ANCHOR);
  once(MAIN, ANCHOR);
  const host = localHost('FIRESTORE_EMULATOR_HOST');
  testEnv = await initializeTestEnvironment({
    projectId: PROJECT,
    firestore: { rules: RULES, host: host.host, port: host.port },
  });
  await testEnv.clearFirestore();
  await admin(async d => {
    await setDoc(doc(d, 'users', OWNER), {
      displayName: 'Owner A', email: 'owner-a@example.invalid', role: 'owner', active: true,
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
});

test.after(async () => {
  const closing = [];
  for (const fsdb of contexts.values()) {
    const app = /** @type {{ delete?: () => Promise<void> }} */ (/** @type {any} */ (fsdb).app);
    if (app && typeof app.delete === 'function') closing.push(Promise.resolve(app.delete()).catch(() => {}));
  }
  contexts.clear();
  await Promise.all(closing);
  if (testEnv) {
    await testEnv.clearFirestore();
    await testEnv.cleanup();
  }
});

/**
 * @param {string} method
 * @param {string} [materials]
 */
async function createWrite(method, materials) {
  const id = fresh();
  const over = materials === undefined ? {} : { materials };
  await setDoc(doc(db(OWNER), 'agreements', id), row(OWNER, agreement(id, method, over)));
}

/**
 * @param {string} method
 * @param {string} [materials]
 */
async function reversalWrite(method, materials) {
  const id = fresh();
  const over = materials === undefined ? {} : { materials };
  await admin(async d => {
    await setDoc(doc(d, 'agreements', id), Object.assign(
      { createdBy: OWNER, deviceId: 'admin', createdAtServer: new Date() },
      agreement(id, method, over),
    ));
  });
  const rev = Object.assign({}, agreement(id, method, over), {
    id: 'rev_' + id,
    reversesId: id,
    reversalReason: 'fix',
  });
  await setDoc(doc(db(OWNER), 'agreements', rev.id), row(OWNER, rev));
}

test('AMH agreement create and reversal headroom', { timeout: 600000 }, async () => {
  // hand count create: user, project, party = 3. Not a measurement.
  // hand count reversal: user, original, project = 3. original.data.get is a map get, not a document read.
  console.log('AMH hand count create user, project, party = 3');
  console.log('AMH hand count reversal user, original, project = 3');

  async function calCeiling() {
    const zero = await probe(pad(CAL_BASE, CAL_ANCHOR, 0), async () => {
      await setDoc(doc(db(OWNER), 'padCal', fresh()), { n: 1 });
    });
    if (!zero.ok) throw new Error('calibration pad 0 failed');
    let lo = 0;
    let hi = 1;
    let seen = await probe(pad(CAL_BASE, CAL_ANCHOR, hi), async () => {
      await setDoc(doc(db(OWNER), 'padCal', fresh()), { n: 1 });
    });
    while (seen.ok) {
      lo = hi;
      hi *= 2;
      seen = await probe(pad(CAL_BASE, CAL_ANCHOR, hi), async () => {
        await setDoc(doc(db(OWNER), 'padCal', fresh()), { n: 1 });
      });
    }
    while (hi - lo > 1) {
      const mid = Math.floor((lo + hi) / 2);
      const got = await probe(pad(CAL_BASE, CAL_ANCHOR, mid), async () => {
        await setDoc(doc(db(OWNER), 'padCal', fresh()), { n: 1 });
      });
      if (got.ok) lo = mid;
      else hi = mid;
    }
    return { pass: lo, fail: hi };
  }

  const cal = await calCeiling();
  console.log('AMH padCal pass/fail ' + cal.pass + '/' + cal.fail);

  for (const method of METHODS) {
    const denied = await probe(pad(MAIN, ANCHOR, 0), async () => {
      await createWrite(method, 'withMaterials');
    });
    console.log('AMH main ' + method + ' create withMaterials ' + (denied.ok ? 'ALLOWED' : 'DENIED') + ' at pad 0');
    assert.equal(denied.ok, false, method + ' main withMaterials should be denied');

    const headCreate = leftOf(await ceiling(RULES, 'head ' + method + ' create', async () => {
      await createWrite(method, 'withMaterials');
    }), cal);
    const mainCreate = leftOf(await ceiling(MAIN, 'main ' + method + ' create', async () => {
      await createWrite(method);
    }), cal);
    report('head ' + method + ' create withMaterials', headCreate);
    report('main ' + method + ' create old-shape', mainCreate);
    console.log('AMH delta ' + method + ' create ' + (headCreate.low - mainCreate.low).toFixed(1) + ' ' + (headCreate.high - mainCreate.high).toFixed(1));

    const headRev = leftOf(await ceiling(RULES, 'head ' + method + ' reversal', async () => {
      await reversalWrite(method, 'withMaterials');
    }), cal);
    const mainRev = leftOf(await ceiling(MAIN, 'main ' + method + ' reversal', async () => {
      await reversalWrite(method);
    }), cal);
    report('head ' + method + ' reversal withMaterials', headRev);
    report('main ' + method + ' reversal old-shape', mainRev);
    console.log('AMH delta ' + method + ' reversal ' + (headRev.low - mainRev.low).toFixed(1) + ' ' + (headRev.high - mainRev.high).toFixed(1));
  }
});
