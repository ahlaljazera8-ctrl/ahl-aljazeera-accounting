// RC5 expression headroom for the R0r rules refactor.
// Pad terms are cheap literals on a copy of the rules loaded into the local emulator.
// Nothing in this file writes those copies back to firestore.rules.
//
// Calibration: match /padCal/{id} allow create if request.auth != null && (1 == 1) repeated.
// A path's pass/fail pair p/f is between p and f times the calibrated unit, out of 1000.
// G8 for this slice: every RC5 main path has at least 150 expressions left on the rules under test.
// The accountTxns + advanceCaps pair must not lose more than one pad step. The batch sum is recorded.
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const test = require('node:test');
const assert = require('node:assert/strict');
const { initializeTestEnvironment } = require('@firebase/rules-unit-testing');
const { doc, setDoc, writeBatch, serverTimestamp } = require('firebase/firestore');

const PROJECT = 'ahl-aljazeera-accounting';
const MAIN_SHA = 'eb8afa774b27ce1e1a9c9a21c76d8badf29d97af';
const OWNER = 'owner-1';
const SITE = 'site-1';
const MIN_LEFT = 150;
const LEDGER_AFTER = 'allow create: if signedIn() && entryCreate();';
const LEDGER_BEFORE = 'allow create: if (isOwner() || isSite()) && baseOk() && (normalOk() || reversalOk()) && linkOk() && foremanOk();';
const TXN_ANCHOR = 'allow create: if accountTxnCreate();';
const CAP_ANCHOR = 'allow create: if capCreate();';

function localHost(name) {
  const raw = process.env[name];
  if (!raw || !/^(127\.0\.0\.1|localhost):\d+$/.test(raw)) {
    throw new Error(name + ' must be a local emulator (refusing production). Got: ' + raw);
  }
  const [host, port] = raw.split(':');
  return { host, port: Number(port) };
}

function ledgerAnchor(src) {
  if (src.includes(LEDGER_AFTER)) return LEDGER_AFTER;
  if (src.includes(LEDGER_BEFORE)) return LEDGER_BEFORE;
  throw new Error('ledger create anchor missing');
}

// One long && chain is rejected as "too complex" before it can reach 1000 expressions.
// bit() is one `1 == 1`. Groups of 20 keep each expression compilable. The calibration
// counts those calls, so the function-call cost is in the unit and not a separate fudge.
function pad(src, anchor, bits, prefix) {
  if (!src.includes(anchor)) throw new Error('missing anchor: ' + anchor);
  if (bits <= 0) return src;
  const name = prefix || 'bit';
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
  if (!src.includes(needle)) throw new Error('database match missing');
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

function uuid(n) {
  return 'bbbbbbbb-cccc-dddd-eeee-' + n.toString(16).padStart(12, '0');
}

let testEnv;
let seq = 0;
const contexts = new Map();
const currentPath = process.env.R0R_CURRENT || path.join(__dirname, '../../firestore.rules');
const currentRules = fs.readFileSync(currentPath, 'utf8');
const beforeRules = process.env.R0R_SKIP_BEFORE === '1'
  ? currentRules
  : execFileSync('git', ['show', MAIN_SHA + ':firestore.rules'], {
    encoding: 'utf8',
    cwd: path.join(__dirname, '../..'),
  });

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

async function adminSet(col, id, data) {
  await testEnv.withSecurityRulesDisabled(async ctx => {
    await setDoc(doc(ctx.firestore(), col, id), data);
  });
}

function nextId(prefix) {
  seq += 1;
  return prefix + seq;
}

function entry(uid, id, over) {
  const row = Object.assign({
    id, projectId: 'p1', direction: 'expense', entryType: 'materials', amount: 1000,
    currency: 'IQD', entryDate: '2026-10-30', isReversal: false, createdAtDevice: 1700000000000,
    createdBy: uid, deviceId: 'dev-' + uid, createdByName: uid === OWNER ? 'أمير' : 'أحمد', partyName: '',
  }, over || {});
  row.createdAtServer = serverTimestamp();
  return row;
}

async function putEntry(uid, id, over) {
  await setDoc(doc(db(uid), 'ledgerEntries', id), entry(uid, id, over));
}

async function seedBase() {
  await testEnv.clearFirestore();
  contexts.clear();
  await testEnv.withSecurityRulesDisabled(async ctx => {
    const d = ctx.firestore();
    const user = (uid, over) => Object.assign({
      displayName: uid === OWNER ? 'أمير' : 'أحمد', email: uid + '@example.invalid', role: 'site', active: true,
      assignedProjectIds: ['p1'], createdAtServer: new Date(), createdBy: OWNER,
    }, over);
    await setDoc(doc(d, 'users', OWNER), user(OWNER, { role: 'owner', displayName: 'أمير', assignedProjectIds: [] }));
    await setDoc(doc(d, 'users', SITE), user(SITE, { role: 'site', displayName: 'أحمد', assignedProjectIds: ['p1'] }));
    await setDoc(doc(d, 'projects', 'p1'), {
      id: 'p1', name: 'p1', clientName: 'زبون', location: 'السماوة', currency: 'IQD', status: 'active',
      createdAtDevice: 1, createdAtServer: new Date(), createdBy: OWNER, deviceId: 'admin',
    });
    await setDoc(doc(d, 'parties', 'party-1'), {
      id: 'party-1', name: 'Kareem', createdBy: OWNER, createdAtServer: new Date(), deviceId: 'admin',
    });
    await setDoc(doc(d, 'foremen', 'fm1'), {
      id: 'fm1', name: 'حسن', createdAtServer: new Date(), createdBy: OWNER,
    });
    await setDoc(doc(d, 'subcontracts', 'sc1'), {
      id: 'sc1', projectId: 'p1', name: 'مقاول الكهرباء', work: 'عمل', agreedOn: '2026-10-03',
      createdAtServer: new Date(), createdBy: OWNER,
    });
  });
}

async function seedOrig(uid, over) {
  const id = nextId('o');
  const data = entry(uid, id, Object.assign({ createdAtServer: new Date() }, over || {}));
  data.createdAtServer = new Date();
  await adminSet('ledgerEntries', id, data);
  return data;
}

function reversal(uid, orig, over) {
  return entry(uid, 'rev_' + orig.id, Object.assign({
    isReversal: true, reversesEntryId: orig.id, reversalReason: 'تصحيح:',
    amount: orig.amount, entryType: orig.entryType, direction: orig.direction, projectId: orig.projectId,
    description: 'تصحيح: ', partyName: '', createdByName: uid === OWNER ? 'أمير' : 'أحمد',
  }, over || {}));
}

async function putReversal(uid, orig, over) {
  const row = reversal(uid, orig, over);
  await setDoc(doc(db(uid), 'ledgerEntries', row.id), row);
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

async function ceiling(label, source, unitsToRules, write) {
  const zero = await probe(unitsToRules(source, 0), write);
  if (!zero.ok) {
    const msg = zero.err && zero.err.message ? zero.err.message : String(zero.err);
    throw new Error(label + ' pad 0 denied: ' + msg.slice(0, 600));
  }
  let lo = 0;
  let hi = 1;
  let seen = await probe(unitsToRules(source, hi), write);
  while (seen.ok) {
    lo = hi;
    if (hi > 4000) throw new Error(label + ' pad did not fail by 4000');
    hi *= 2;
    seen = await probe(unitsToRules(source, hi), write);
  }
  while (hi - lo > 1) {
    const mid = Math.floor((lo + hi) / 2);
    const got = await probe(unitsToRules(source, mid), write);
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
  return { pass: lo, fail: hi, message: seen.err && seen.err.message ? seen.err.message : '' };
}

function leftOf(bound, cal) {
  const unitLow = 1000 / cal.fail;
  const unitHigh = 1000 / cal.pass;
  return {
    pass: bound.pass,
    fail: bound.fail,
    low: bound.pass * unitLow,
    high: bound.fail * unitHigh,
  };
}

function line(kind, id, before, after) {
  const fmt = row => row.deniedAtZero
    ? 'denied-at-0'
    : row.pass + '/' + row.fail + ' left ' + row.low.toFixed(1) + '-' + row.high.toFixed(1);
  console.log('R0R ' + kind + ' ' + id + ' before ' + fmt(before) + ' after ' + fmt(after));
}

test('RC5 expression headroom before and after the R0r refactor', { timeout: 600000 }, async () => {
  const host = localHost('FIRESTORE_EMULATOR_HOST');
  testEnv = await initializeTestEnvironment({
    projectId: PROJECT,
    firestore: { rules: currentRules, host: host.host, port: host.port },
  });
  try {
    await seedBase();
    const cal = await ceiling('calibration', CAL_BASE, (src, units) => pad(src, CAL_ANCHOR, units), async () => {
      seq += 1;
      await setDoc(doc(db(OWNER), 'padCal', 'c' + seq), { n: seq });
    });
    const unitLow = 1000 / cal.fail;
    const unitHigh = 1000 / cal.pass;
    if (!String(cal.message).includes('1000')) {
      throw new Error('calibration did not hit the 1000-expression limit: ' + String(cal.message).slice(0, 300));
    }
    console.log('R0R cal pass=' + cal.pass + ' fail=' + cal.fail
      + ' per10=' + (10 * unitLow).toFixed(2) + '-' + (10 * unitHigh).toFixed(2));

    // M5+M8 is a site user reversing its own linked subcontractor payment.
    // The app copies subcontractId onto the reversal. On main the unpadded write
    // is denied by the 1000-expression limit, so pad 0 does not pass.
    async function measure(label, source, write, limitAtZero) {
      if (limitAtZero) {
        const zero = await probe(source, write);
        if (!zero.ok) {
          const msg = zero.err && zero.err.message ? zero.err.message : String(zero.err);
          if (msg.includes('1000')) return { pass: 0, fail: 0, low: 0, high: 0, deniedAtZero: true };
          throw new Error(label + ' pad 0 denied: ' + msg.slice(0, 600));
        }
      }
      return leftOf(await ceiling(label, source, (src, units) => pad(src, ledgerAnchor(src), units), write), cal);
    }

    const paths = [
      { id: 'M5+M8', limitAtZero: true, run: async () => {
        const orig = await seedOrig(SITE, {
          entryType: 'subcontractor', subcontractId: 'sc1', amount: 3000000,
        });
        await putReversal(SITE, orig, { subcontractId: 'sc1' });
      } },
      { id: 'M8+M9', run: async () => {
        const orig = await seedOrig(SITE, { entryType: 'labour', amount: 80000 });
        await putReversal(SITE, orig, { description: 'L:' + orig.id + ';تصحيح: ' });
      } },
      { id: 'M10', run: async () => {
        const orig = await seedOrig(OWNER, { entryType: 'labour', amount: 80000, foremanId: 'fm1' });
        await putReversal(OWNER, orig, { foremanId: 'fm1', description: 'L:' + orig.id + ';تصحيح: ' });
      } },
      { id: 'M1 expense', run: async () => putEntry(OWNER, nextId('e'), { entryType: 'expense' }) },
      { id: 'M1 materials', run: async () => putEntry(OWNER, nextId('e'), { entryType: 'materials' }) },
      { id: 'M1 labour', run: async () => putEntry(OWNER, nextId('e'), { entryType: 'labour' }) },
      { id: 'M1 clientPayment', run: async () => putEntry(OWNER, nextId('e'), {
        direction: 'income', entryType: 'clientPayment', amount: 2500,
      }) },
      { id: 'M2', run: async () => putEntry(OWNER, nextId('e'), { entryType: 'expense', foremanId: 'fm1', amount: 35000 }) },
      { id: 'M3', run: async () => putEntry(OWNER, nextId('e'), { entryType: 'subcontractor', subcontractId: 'sc1', amount: 3000000 }) },
      { id: 'M4', run: async () => putEntry(SITE, nextId('e'), { entryType: 'materials' }) },
      { id: 'M5', run: async () => putEntry(SITE, nextId('e'), { entryType: 'subcontractor', subcontractId: 'sc1', amount: 3000000 }) },
      { id: 'M6', run: async () => {
        const orig = await seedOrig(OWNER, {});
        await putReversal(OWNER, orig);
      } },
      { id: 'M7', run: async () => {
        const orig = await seedOrig(OWNER, { amount: 35000, foremanId: 'fm1' });
        await putReversal(OWNER, orig, { foremanId: 'fm1' });
      } },
      { id: 'M8', run: async () => {
        const orig = await seedOrig(SITE, { amount: 250 });
        await putReversal(SITE, orig);
      } },
      { id: 'M9', run: async () => {
        const orig = await seedOrig(OWNER, { entryType: 'labour', amount: 80000 });
        await putReversal(OWNER, orig, { description: 'L:' + orig.id + ';تصحيح: ' });
      } },
    ];

    const measured = [];
    for (const pathRow of paths) {
      const before = await measure(pathRow.id + ' before', beforeRules, pathRow.run, pathRow.limitAtZero);
      const after = await measure(pathRow.id + ' after', currentRules, pathRow.run, pathRow.limitAtZero);
      line('path', pathRow.id, before, after);
      measured.push({ id: pathRow.id, before, after });
    }

    async function seedAdvance(amount) {
      const id = nextId('adv');
      await adminSet('accountTxns', id, {
        id, kind: 'body', purpose: 'advanceLabor', projectId: 'p1', partyId: 'party-1',
        ledger: 'labor', currency: 'IQD', fxRate: 1, amount,
        createdBy: OWNER, deviceId: 'admin', createdAtServer: new Date(),
      });
      return id;
    }

    async function returnPair() {
      const advId = await seedAdvance(100000);
      const opId = uuid(seq);
      const fsdb = db(OWNER);
      const batch = writeBatch(fsdb);
      batch.set(doc(fsdb, 'accountTxns', opId), {
        id: opId, kind: 'body', purpose: 'returnAdvance', projectId: 'p1', partyId: 'party-1',
        ledger: 'labor', currency: 'IQD', fxRate: 1, amount: 1000, targetId: advId,
        createdBy: OWNER, deviceId: 'dev-owner', createdAtServer: serverTimestamp(),
      });
      batch.set(doc(fsdb, 'advanceCaps', advId), {
        advanceId: advId, partyId: 'party-1', projectId: 'p1', currency: 'IQD',
        cap: 100000, drawn: 1000, lastOpId: opId, updatedBy: OWNER, updatedAtServer: serverTimestamp(),
      });
      await batch.commit();
    }

    async function settlePair() {
      const target = uuid(seq + 1);
      seq += 1;
      const advId = await seedAdvance(100000);
      await adminSet('accountTxns', target, {
        id: target, kind: 'body', purpose: 'laborQty', projectId: 'p1', partyId: 'party-1',
        ledger: 'labor', currency: 'IQD',
      });
      await adminSet('accountTxns', 'appr_' + target, {
        id: 'appr_' + target, kind: 'appr', purpose: 'approveLabor', projectId: 'p1', partyId: 'party-1',
        ledger: 'labor', currency: 'IQD',
      });
      const opId = 'stl_' + target + '_1';
      const fsdb = db(OWNER);
      const batch = writeBatch(fsdb);
      batch.set(doc(fsdb, 'accountTxns', opId), {
        id: opId, kind: 'stl', purpose: 'settle', projectId: 'p1', partyId: 'party-1', ledger: 'labor',
        currency: 'IQD', fxRate: 1, amount: 1000, targetId: target, settlesId: advId,
        createdBy: OWNER, deviceId: 'dev-owner', createdAtServer: serverTimestamp(),
      });
      batch.set(doc(fsdb, 'advanceCaps', advId), {
        advanceId: advId, partyId: 'party-1', projectId: 'p1', currency: 'IQD',
        cap: 100000, drawn: 1000, lastOpId: opId, updatedBy: OWNER, updatedAtServer: serverTimestamp(),
      });
      await batch.commit();
    }

    const pairs = [
      { id: 'returnAdvance+capCreate', run: returnPair },
      { id: 'settle+capCreate', run: settlePair },
    ];
    const batches = [];
    for (const pair of pairs) {
      const measure = async (rules, label) => {
        const txn = leftOf(await ceiling(label + ' txn', rules, (src, units) => pad(src, TXN_ANCHOR, units), pair.run), cal);
        const cap = leftOf(await ceiling(label + ' cap', rules, (src, units) => pad(src, CAP_ANCHOR, units), pair.run), cal);
        const bothRules = pad(pad(rules, TXN_ANCHOR, txn.pass, 'tbit'), CAP_ANCHOR, cap.pass, 'cbit');
        const both = await probe(bothRules, pair.run);
        const usedLow = (1000 - txn.high) + (1000 - cap.high);
        const usedHigh = (1000 - txn.low) + (1000 - cap.low);
        console.log('R0R batch ' + label + ' txn ' + txn.pass + '/' + txn.fail
          + ' used ' + (1000 - txn.high).toFixed(1) + '-' + (1000 - txn.low).toFixed(1)
          + ' cap ' + cap.pass + '/' + cap.fail
          + ' used ' + (1000 - cap.high).toFixed(1) + '-' + (1000 - cap.low).toFixed(1)
          + ' sum ' + usedLow.toFixed(1) + '-' + usedHigh.toFixed(1)
          + ' bothMax=' + (both.ok ? 'pass' : 'fail'));
        return { txn, cap, bothOk: both.ok, usedLow, usedHigh };
      };
      const before = await measure(beforeRules, pair.id + ' before');
      const after = await measure(currentRules, pair.id + ' after');
      batches.push({ id: pair.id, before, after });
    }

    for (const row of measured) {
      assert.ok(row.after.low >= MIN_LEFT, row.id + ' has ' + row.after.low.toFixed(1) + ' expressions left, under ' + MIN_LEFT);
    }
    for (const row of batches) {
      assert.ok(row.after.txn.pass >= row.before.txn.pass - 1, row.id + ' accountTxns lost more than one pad step');
      assert.ok(row.after.cap.pass >= row.before.cap.pass - 1, row.id + ' advanceCaps lost more than one pad step');
    }
  } finally {
    if (testEnv) await testEnv.cleanup();
  }
});
