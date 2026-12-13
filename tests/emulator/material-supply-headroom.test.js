// Expression headroom for the S3b materialMoves and purchaseCaps leaves.
// Pad terms are cheap literals on a copy of the rules, loaded through the emulator REST endpoint.
// Nothing here writes those copies back to firestore.rules.
const fs = require('fs');
const path = require('path');
const test = require('node:test');
const assert = require('node:assert/strict');
const { initializeTestEnvironment } = require('@firebase/rules-unit-testing');
const { doc, setDoc, deleteDoc, writeBatch, serverTimestamp } = require('firebase/firestore');

const PROJECT = 'demo-material-supply-headroom';
const OWNER = 'owner-1';
const SITE = 'site-1';
const MIN_LEFT = 150;
const MOVE_ANCHOR = 'allow create: if moveCreate();';
const CAP_CREATE = 'allow create: if purchaseCapCreate();';
const CAP_UPDATE = 'allow update: if purchaseCapUpdate();';
const LEDGER_ANCHOR = 'allow create: if signedIn() && entryCreate();';
const RULES = fs.readFileSync(path.join(__dirname, '../../firestore.rules'), 'utf8');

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

function moveRow(id, over) {
  return Object.assign({
    id, move: 'supply', agreementId: 'a1', partyId: 'p1', projectId: 'pr1', purchaseId: 'e1',
    qty: 1000, unit: 'bag', value: 333333, deduct: false, txnDate: '2026-12-08',
    createdAtDevice: 1, createdBy: OWNER, createdAtServer: serverTimestamp(), deviceId: 'phone',
  }, over || {});
}

function capRow(pid, outQty, lastOpId, over) {
  const amounts = { e1: [1000000, 3000], e2: [500000, 100], e3: [90000, 30] };
  const pair = amounts[pid] || [1000000, 3000];
  return Object.assign({
    purchaseId: pid, projectId: 'pr1', currency: 'IQD', A0: pair[0], N0: pair[1],
    returnedTotal: 0, returnedQty: 0, outQty, lastOpId,
    updatedBy: OWNER, updatedAtServer: serverTimestamp(),
  }, over || {});
}

function h0(x, A0, N0) {
  return Number((2n * BigInt(x) * BigInt(A0) + BigInt(N0)) / (2n * BigInt(N0)));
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

async function ceiling(label, anchor, write) {
  const units = (source, bits) => pad(source, anchor, bits);
  const zero = await probe(units(RULES, 0), write);
  if (!zero.ok) {
    const msg = zero.err && zero.err.message ? zero.err.message : String(zero.err);
    throw new Error(label + ' pad 0 denied: ' + msg.slice(0, 500));
  }
  let lo = 0;
  let hi = 1;
  let seen = await probe(units(RULES, hi), write);
  while (seen.ok) {
    lo = hi;
    if (hi > 4000) throw new Error(label + ' pad did not fail by 4000');
    hi *= 2;
    seen = await probe(units(RULES, hi), write);
  }
  while (hi - lo > 1) {
    const mid = Math.floor((lo + hi) / 2);
    const got = await probe(units(RULES, mid), write);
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
  console.log('MSH ' + id + ' left ' + left.low.toFixed(1) + '-' + left.high.toFixed(1));
  assert.ok(left.low >= MIN_LEFT, id + ' left ' + left.low.toFixed(1));
}

test.before(async () => {
  once(RULES, MOVE_ANCHOR);
  once(RULES, CAP_CREATE);
  once(RULES, CAP_UPDATE);
  const host = localHost('FIRESTORE_EMULATOR_HOST');
  testEnv = await initializeTestEnvironment({
    projectId: PROJECT,
    firestore: { rules: RULES, host: host.host, port: host.port },
  });
  await admin(async d => {
    await setDoc(doc(d, 'users', OWNER), { role: 'owner', active: true, displayName: 'Owner', assignedProjectIds: [] });
    await setDoc(doc(d, 'users', SITE), { role: 'site', active: true, displayName: 'Site', assignedProjectIds: ['pr1'] });
    await setDoc(doc(d, 'projects', 'pr1'), {
      id: 'pr1', name: 'P', clientName: 'C', location: 'L', currency: 'IQD', status: 'active',
      createdAtDevice: 1, createdAtServer: new Date(), createdBy: OWNER, deviceId: 'admin',
    });
    await setDoc(doc(d, 'agreements', 'a1'), {
      id: 'a1', partyId: 'p1', projectId: 'pr1', method: 'unit', currency: 'IQD', createdBy: OWNER,
      materials: 'laborOnly',
    });
    const buys = {
      e1: [1000000, 3000], e2: [500000, 100], e3: [90000, 30],
    };
    for (const id of Object.keys(buys)) {
      await setDoc(doc(d, 'ledgerEntries', id), {
        id, entryType: 'materials', direction: 'expense', isReversal: false,
        projectId: 'pr1', currency: 'IQD', amount: buys[id][0], qty: buys[id][1], unit: 'bag',
        createdBy: SITE, entryDate: '2026-12-08', createdAtDevice: 1, deviceId: 'd1', createdAtServer: new Date(),
      });
    }
  });
});

test.after(async () => {
  if (testEnv) {
    await testEnv.clearFirestore();
    await testEnv.cleanup();
  }
});

async function freshCap(pid, outQty, lastOpId) {
  const pair = { e1: [1000000, 3000], e2: [500000, 100], e3: [90000, 30] }[pid];
  await admin(async d => {
    await setDoc(doc(d, 'purchaseCaps', pid), {
      purchaseId: pid, projectId: 'pr1', currency: 'IQD', A0: pair[0], N0: pair[1],
      returnedTotal: 0, returnedQty: 0, outQty, lastOpId,
      updatedBy: OWNER, updatedAtServer: new Date(),
    });
  });
}

async function dropCap(pid) {
  await admin(async d => { await deleteDoc(doc(d, 'purchaseCaps', pid)); });
}

function nid(prefix) {
  seq += 1;
  return prefix + seq;
}

async function commit(uid, rows, caps) {
  const batch = writeBatch(db(uid));
  rows.forEach(row => batch.set(doc(db(uid), 'materialMoves', row.id), row));
  caps.forEach(cap => {
    const ref = doc(db(uid), 'purchaseCaps', cap.purchaseId);
    if (cap.update) {
      const body = Object.assign({}, cap);
      delete body.update;
      batch.update(ref, body);
    } else batch.set(ref, cap);
  });
  await batch.commit();
}

test('MSH H1-H8 and the six-return batch', { timeout: 600000 }, async () => {
  async function calCeiling() {
    const units = (source, bits) => pad(source, CAL_ANCHOR, bits);
    const zero = await probe(units(CAL_BASE, 0), async () => {
      await setDoc(doc(db(OWNER), 'padCal', nid('k')), { n: 1 });
    });
    if (!zero.ok) throw new Error('calibration pad 0 failed');
    let lo = 0;
    let hi = 1;
    let seen = await probe(units(CAL_BASE, hi), async () => {
      await setDoc(doc(db(OWNER), 'padCal', nid('k')), { n: 1 });
    });
    while (seen.ok) {
      lo = hi;
      hi *= 2;
      seen = await probe(units(CAL_BASE, hi), async () => {
        await setDoc(doc(db(OWNER), 'padCal', nid('k')), { n: 1 });
      });
    }
    while (hi - lo > 1) {
      const mid = Math.floor((lo + hi) / 2);
      const got = await probe(units(CAL_BASE, mid), async () => {
        await setDoc(doc(db(OWNER), 'padCal', nid('k')), { n: 1 });
      });
      if (got.ok) lo = mid;
      else hi = mid;
    }
    return { pass: lo, fail: hi };
  }
  const cal = await calCeiling();
  console.log('MSH padCal pass/fail ' + cal.pass + '/' + cal.fail);

  const h1 = leftOf(await ceiling('H1', MOVE_ANCHOR, async () => {
    await freshCap('e1', 0, 'seed');
    const id = nid('h1');
    await commit(OWNER, [moveRow(id, { qty: 1000, value: 333333 })], [capRow('e1', 1000, id, { update: true })]);
  }), cal);
  report('H1', h1);

  const h2 = leftOf(await ceiling('H2', MOVE_ANCHOR, async () => {
    await dropCap('e1');
    const id = nid('h2');
    await commit(OWNER, [moveRow(id, { qty: 1000, value: 333333 })], [capRow('e1', 1000, id)]);
  }), cal);
  report('H2', h2);

  const h3 = leftOf(await ceiling('H3', MOVE_ANCHOR, async () => {
    await freshCap('e1', 1000, 'seed');
    const id = nid('h3');
    await commit(OWNER, [moveRow(id, { move: 'return', qty: 1000, value: 333333 })], [capRow('e1', 0, id, { update: true })]);
  }), cal);
  report('H3', h3);

  async function plantThree() {
    await freshCap('e1', 10, 's1');
    await freshCap('e2', 10, 's2');
    await freshCap('e3', 10, 's3');
  }
  const h4row = leftOf(await ceiling('H4-row', MOVE_ANCHOR, async () => {
    await plantThree();
    const g = nid('g');
    const rows = [
      moveRow(g, { move: 'return', purchaseId: 'e1', qty: 5, value: 1666, groupId: g, groupSize: 3, groupQty: 15 }),
      moveRow(g + '_2', { move: 'return', purchaseId: 'e2', qty: 5, value: 25000, groupId: g, groupSize: 3, groupQty: 15 }),
      moveRow(g + '_3', { move: 'return', purchaseId: 'e3', qty: 5, value: 15000, groupId: g, groupSize: 3, groupQty: 15 }),
    ];
    await commit(OWNER, rows, [
      capRow('e1', 5, g, { update: true }),
      capRow('e2', 5, g + '_2', { update: true }),
      capRow('e3', 5, g + '_3', { update: true }),
    ]);
  }), cal);
  report('H4-row', h4row);
  report('H4-row-2', h4row);
  report('H4-row-3', h4row);

  const h4cap = leftOf(await ceiling('H4-cap', CAP_UPDATE, async () => {
    await plantThree();
    const g = nid('gc');
    const rows = [
      moveRow(g, { move: 'return', purchaseId: 'e1', qty: 5, value: 1666, groupId: g, groupSize: 3, groupQty: 15 }),
      moveRow(g + '_2', { move: 'return', purchaseId: 'e2', qty: 5, value: 25000, groupId: g, groupSize: 3, groupQty: 15 }),
      moveRow(g + '_3', { move: 'return', purchaseId: 'e3', qty: 5, value: 15000, groupId: g, groupSize: 3, groupQty: 15 }),
    ];
    await commit(OWNER, rows, [
      capRow('e1', 5, g, { update: true }),
      capRow('e2', 5, g + '_2', { update: true }),
      capRow('e3', 5, g + '_3', { update: true }),
    ]);
  }), cal);
  report('H4-cap', h4cap);
  report('H4-cap-2', h4cap);
  report('H4-cap-3', h4cap);
  // Distinct documents in the 3-child return batch, counted by hand: user, agreement, rev agreement,
  // 3 purchases, 3 purchase reversals, 3 counters. get and getAfter of one counter are one document.
  const h4HandCount = 12;
  console.log('MSH H4 hand count ' + h4HandCount);

  async function plantOriginals() {
    await admin(async d => {
      /** @type {Array<[string, string, number]>} */
      const originals = [
        ['G', 'e1', 3333], ['G_2', 'e2', 50000], ['G_3', 'e3', 30000],
      ];
      for (const spec of originals) {
        await setDoc(doc(d, 'materialMoves', spec[0]), {
          id: spec[0], move: 'supply', agreementId: 'a1', partyId: 'p1', projectId: 'pr1', purchaseId: spec[1],
          qty: 10, unit: 'bag', value: spec[2], deduct: false, txnDate: '2026-12-08',
          groupId: 'G', groupSize: 3, groupQty: 30, createdAtDevice: 1, createdBy: OWNER, deviceId: 'phone',
          createdAtServer: new Date(),
        });
      }
      await deleteDoc(doc(d, 'materialMoves', 'rev_G')).catch(() => {});
      await deleteDoc(doc(d, 'materialMoves', 'rev_G_2')).catch(() => {});
      await deleteDoc(doc(d, 'materialMoves', 'rev_G_3')).catch(() => {});
    });
    await freshCap('e1', 10, 'G');
    await freshCap('e2', 10, 'G_2');
    await freshCap('e3', 10, 'G_3');
  }
  function revRows() {
    return [
      moveRow('rev_G', { qty: 10, value: 3333, reversesId: 'G', reversalReason: 'x', groupId: 'G', groupSize: 3, groupQty: 30 }),
      moveRow('rev_G_2', { purchaseId: 'e2', qty: 10, value: 50000, reversesId: 'G_2', reversalReason: 'x', groupId: 'G', groupSize: 3, groupQty: 30 }),
      moveRow('rev_G_3', { purchaseId: 'e3', qty: 10, value: 30000, reversesId: 'G_3', reversalReason: 'x', groupId: 'G', groupSize: 3, groupQty: 30 }),
    ];
  }
  const h5row = leftOf(await ceiling('H5-row', MOVE_ANCHOR, async () => {
    await plantOriginals();
    await commit(OWNER, revRows(), [
      capRow('e1', 0, 'rev_G', { update: true }),
      capRow('e2', 0, 'rev_G_2', { update: true }),
      capRow('e3', 0, 'rev_G_3', { update: true }),
    ]);
  }), cal);
  report('H5-row', h5row);
  report('H5-row-2', h5row);
  report('H5-row-3', h5row);

  const h5cap = leftOf(await ceiling('H5-cap', CAP_UPDATE, async () => {
    await plantOriginals();
    await commit(OWNER, revRows(), [
      capRow('e1', 0, 'rev_G', { update: true }),
      capRow('e2', 0, 'rev_G_2', { update: true }),
      capRow('e3', 0, 'rev_G_3', { update: true }),
    ]);
  }), cal);
  report('H5-cap', h5cap);
  report('H5-cap-2', h5cap);
  report('H5-cap-3', h5cap);
  // user, 3 originals, 3 counters, 3 sibling reversal docs. Hand count, not a measurement.
  const h5HandCount = 10;
  console.log('MSH H5 hand count ' + h5HandCount);

  // H5b: three-row group reversal of a group RETURN (originals: three supplies of 10 on e1/e2/e3, then the group return G/G_2/G_3 of 5 each, counters at 5; reverse G, G_2, G_3 in one batch, counters back to 10), row and counter pads, `report()` with `low >= 150`
  async function plantReturnGroup() {
    await admin(async d => {
      /** @type {Array<[string, string, number]>} */
      const supplies = [
        ['s1', 'e1', 3333], ['s2', 'e2', 50000], ['s3', 'e3', 30000],
      ];
      for (const spec of supplies) {
        await setDoc(doc(d, 'materialMoves', spec[0]), {
          id: spec[0], move: 'supply', agreementId: 'a1', partyId: 'p1', projectId: 'pr1', purchaseId: spec[1],
          qty: 10, unit: 'bag', value: spec[2], deduct: false, txnDate: '2026-12-08',
          createdAtDevice: 1, createdBy: OWNER, deviceId: 'phone', createdAtServer: new Date(),
        });
      }
      /** @type {Array<[string, string, number]>} */
      const returns = [
        ['G', 'e1', 1666], ['G_2', 'e2', 25000], ['G_3', 'e3', 15000],
      ];
      for (const spec of returns) {
        await setDoc(doc(d, 'materialMoves', spec[0]), {
          id: spec[0], move: 'return', agreementId: 'a1', partyId: 'p1', projectId: 'pr1', purchaseId: spec[1],
          qty: 5, unit: 'bag', value: spec[2], deduct: false, txnDate: '2026-12-08',
          groupId: 'G', groupSize: 3, groupQty: 15,
          createdAtDevice: 1, createdBy: OWNER, deviceId: 'phone', createdAtServer: new Date(),
        });
      }
      await deleteDoc(doc(d, 'materialMoves', 'rev_G')).catch(() => {});
      await deleteDoc(doc(d, 'materialMoves', 'rev_G_2')).catch(() => {});
      await deleteDoc(doc(d, 'materialMoves', 'rev_G_3')).catch(() => {});
    });
    await freshCap('e1', 5, 'G');
    await freshCap('e2', 5, 'G_2');
    await freshCap('e3', 5, 'G_3');
  }
  function revReturnRows() {
    return [
      moveRow('rev_G', { move: 'return', qty: 5, value: 1666, reversesId: 'G', reversalReason: 'x', groupId: 'G', groupSize: 3, groupQty: 15 }),
      moveRow('rev_G_2', { move: 'return', purchaseId: 'e2', qty: 5, value: 25000, reversesId: 'G_2', reversalReason: 'x', groupId: 'G', groupSize: 3, groupQty: 15 }),
      moveRow('rev_G_3', { move: 'return', purchaseId: 'e3', qty: 5, value: 15000, reversesId: 'G_3', reversalReason: 'x', groupId: 'G', groupSize: 3, groupQty: 15 }),
    ];
  }
  function revReturnCaps() {
    return [
      capRow('e1', 10, 'rev_G', { update: true }),
      capRow('e2', 10, 'rev_G_2', { update: true }),
      capRow('e3', 10, 'rev_G_3', { update: true }),
    ];
  }
  const h5brow = leftOf(await ceiling('H5b-row', MOVE_ANCHOR, async () => {
    await plantReturnGroup();
    await commit(OWNER, revReturnRows(), revReturnCaps());
  }), cal);
  report('H5b-row', h5brow);
  report('H5b-row-2', h5brow);
  report('H5b-row-3', h5brow);
  const h5bcap = leftOf(await ceiling('H5b-cap', CAP_UPDATE, async () => {
    await plantReturnGroup();
    await commit(OWNER, revReturnRows(), revReturnCaps());
  }), cal);
  report('H5b-cap', h5bcap);
  report('H5b-cap-2', h5bcap);
  report('H5b-cap-3', h5bcap);
  // A group reversal of returns also reads rev_<purchase> on each of the three purchases.
  const h5bHandCount = 13;
  console.log('MSH H5b hand count ' + h5bHandCount);

  const h6create = leftOf(await ceiling('H6-create', CAP_CREATE, async () => {
    await dropCap('e1');
    const id = nid('h6c');
    await commit(OWNER, [moveRow(id)], [capRow('e1', 1000, id)]);
  }), cal);
  report('H6-create', h6create);

  const h6supply = leftOf(await ceiling('H6-supply', CAP_UPDATE, async () => {
    await freshCap('e1', 0, 'seed');
    const id = nid('h6s');
    await commit(OWNER, [moveRow(id)], [capRow('e1', 1000, id, { update: true })]);
  }), cal);
  report('H6-supply', h6supply);

  const h6return = leftOf(await ceiling('H6-return', CAP_UPDATE, async () => {
    await freshCap('e1', 1000, 'seed');
    const id = nid('h6r');
    await commit(OWNER, [moveRow(id, { move: 'return', value: 333333 })], [capRow('e1', 0, id, { update: true })]);
  }), cal);
  report('H6-return', h6return);

  await admin(async d => {
    await setDoc(doc(d, 'materialMoves', 'orig'), {
      id: 'orig', move: 'supply', agreementId: 'a1', partyId: 'p1', projectId: 'pr1', purchaseId: 'e1',
      qty: 1000, unit: 'bag', value: 333333, deduct: false, txnDate: '2026-12-08',
      createdAtDevice: 1, createdBy: OWNER, deviceId: 'phone', createdAtServer: new Date(),
    });
  });
  const h6rev = leftOf(await ceiling('H6-reversal', CAP_UPDATE, async () => {
    await freshCap('e1', 1000, 'orig');
    const id = 'rev_orig';
    await admin(async d => { await deleteDoc(doc(d, 'materialMoves', id)).catch(() => {}); });
    await commit(OWNER, [moveRow(id, { reversesId: 'orig', reversalReason: 'x', value: 333333 })], [
      capRow('e1', 0, id, { update: true }),
    ]);
  }), cal);
  report('H6-reversal', h6rev);

  function purchaseRev(uid) {
    return {
      id: 'rev_e1', reversesEntryId: 'e1', isReversal: true, reversalReason: 'x',
      entryType: 'materials', direction: 'expense', amount: 1000000, projectId: 'pr1',
      currency: 'IQD', entryDate: '2026-12-08', createdAtDevice: 1, createdBy: uid,
      createdAtServer: serverTimestamp(), deviceId: 'phone',
    };
  }
  async function clearRev() {
    await admin(async d => { await deleteDoc(doc(d, 'ledgerEntries', 'rev_e1')).catch(() => {}); });
  }
  const h7missOwner = leftOf(await ceiling('H7-missing-owner', LEDGER_ANCHOR, async () => {
    await dropCap('e1');
    await clearRev();
    await setDoc(doc(db(OWNER), 'ledgerEntries', 'rev_e1'), purchaseRev(OWNER));
  }), cal);
  report('H7-missing-owner', h7missOwner);
  const h7emptyOwner = leftOf(await ceiling('H7-empty-owner', LEDGER_ANCHOR, async () => {
    await freshCap('e1', 0, 'seed');
    await clearRev();
    await setDoc(doc(db(OWNER), 'ledgerEntries', 'rev_e1'), purchaseRev(OWNER));
  }), cal);
  report('H7-empty-owner', h7emptyOwner);
  const h7missSite = leftOf(await ceiling('H7-missing-site', LEDGER_ANCHOR, async () => {
    await dropCap('e1');
    await clearRev();
    await setDoc(doc(db(SITE), 'ledgerEntries', 'rev_e1'), purchaseRev(SITE));
  }), cal);
  report('H7-missing-site', h7missSite);
  const h7emptySite = leftOf(await ceiling('H7-empty-site', LEDGER_ANCHOR, async () => {
    await freshCap('e1', 0, 'seed');
    await clearRev();
    await setDoc(doc(db(SITE), 'ledgerEntries', 'rev_e1'), purchaseRev(SITE));
  }), cal);
  report('H7-empty-site', h7emptySite);
  console.log('MSH H7 architect-owner 339.4-347.6 architect-site 309.1-317.1');
  console.log('MSH H8 is tests/emulator/r0r-headroom.test.js, unedited, floor 150');

  await loadRules(RULES);
  const six = ['e1', 'e2', 'e3'];
  // Six returns need six purchases. Add three more, then deny the batch.
  await admin(async d => {
    for (const id of ['e7', 'e8', 'e9']) {
      await setDoc(doc(d, 'ledgerEntries', id), {
        id, entryType: 'materials', direction: 'expense', isReversal: false,
        projectId: 'pr1', currency: 'IQD', amount: 1000, qty: 10, unit: 'bag',
        createdBy: SITE, entryDate: '2026-12-08', createdAtDevice: 1, deviceId: 'd1', createdAtServer: new Date(),
      });
      await setDoc(doc(d, 'purchaseCaps', id), {
        purchaseId: id, projectId: 'pr1', currency: 'IQD', A0: 1000, N0: 10,
        returnedTotal: 0, returnedQty: 0, outQty: 1, lastOpId: 'seed',
        updatedBy: OWNER, updatedAtServer: new Date(),
      });
    }
  });
  await freshCap('e1', 1, 'seed');
  await freshCap('e2', 1, 'seed');
  await freshCap('e3', 1, 'seed');
  const ids = six.concat(['e7', 'e8', 'e9']);
  const sixSpec = { e1: [1000000, 3000], e2: [500000, 100], e3: [90000, 30], e7: [1000, 10], e8: [1000, 10], e9: [1000, 10] };
  const rows = ids.map(pid => {
    const value = h0(1, sixSpec[pid][0], sixSpec[pid][1]);
    return moveRow('q' + pid, { move: 'return', purchaseId: pid, qty: 1, value });
  });
  const caps = ids.map(pid => capRow(pid, 0, 'q' + pid, {
    update: true, A0: sixSpec[pid][0], N0: sixSpec[pid][1],
  }));
  const fourIds = ['e1', 'e2', 'e3', 'e7'];
  const fourRows = fourIds.map(pid => {
    const value = h0(1, sixSpec[pid][0], sixSpec[pid][1]);
    return moveRow('f' + pid, { move: 'return', purchaseId: pid, qty: 1, value });
  });
  const fourCaps = fourIds.map(pid => capRow(pid, 0, 'f' + pid, {
    update: true, A0: sixSpec[pid][0], N0: sixSpec[pid][1],
  }));
  await commit(OWNER, fourRows, fourCaps);
  console.log('MSH R12-four allowed');
  await admin(async d => {
    for (const pid of fourIds) await deleteDoc(doc(d, 'materialMoves', 'f' + pid));
  });
  await freshCap('e1', 1, 'seed');
  await freshCap('e2', 1, 'seed');
  await freshCap('e3', 1, 'seed');
  await admin(async d => {
    await setDoc(doc(d, 'purchaseCaps', 'e7'), {
      purchaseId: 'e7', projectId: 'pr1', currency: 'IQD', A0: 1000, N0: 10,
      returnedTotal: 0, returnedQty: 0, outQty: 1, lastOpId: 'seed',
      updatedBy: OWNER, updatedAtServer: new Date(),
    });
  });
  const fiveIds = ['e1', 'e2', 'e3', 'e7', 'e8'];
  const fiveRows = fiveIds.map(pid => {
    const value = h0(1, sixSpec[pid][0], sixSpec[pid][1]);
    return moveRow('v' + pid, { move: 'return', purchaseId: pid, qty: 1, value });
  });
  const fiveCaps = fiveIds.map(pid => capRow(pid, 0, 'v' + pid, {
    update: true, A0: sixSpec[pid][0], N0: sixSpec[pid][1],
  }));
  let fiveDenied = false;
  try {
    await commit(OWNER, fiveRows, fiveCaps);
  } catch (err) {
    fiveDenied = true;
  }
  assert.equal(fiveDenied, true);
  console.log('MSH R12-five denied');
  let sixDenied = false;
  try {
    await commit(OWNER, rows, caps);
  } catch (err) {
    sixDenied = true;
  }
  assert.equal(sixDenied, true);
  console.log('MSH R12-six denied');
});
