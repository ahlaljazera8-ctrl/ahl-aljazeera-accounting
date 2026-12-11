'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const vm = require('node:vm');

const ROOT = path.join(__dirname, '..');
const MS = require('../public/material-supply.js');
const Accounts = require('../public/accounts.js');
const Ledger = require('../public/ledger.js');

const AGR = { id: 'ag', method: 'unit', unitName: 'brick', partyId: 'party', projectId: 'job' };
const UNIT = 'brick';

function mulberry32(seed) {
  let a = seed >>> 0;
  return function () {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function h0ref(x, A0, N0) {
  return Number((2n * BigInt(x) * BigInt(A0) + BigInt(N0)) / (2n * BigInt(N0)));
}

function halfUpRef(c, value, qty) {
  if (c === qty) return value;
  return Number((2n * BigInt(c) * BigInt(value) + BigInt(qty)) / (2n * BigInt(qty)));
}

let seq = 1;
function move(fields) {
  const id = fields && fields.id ? fields.id : 'm' + seq++;
  const server = fields && Object.prototype.hasOwnProperty.call(fields, 'createdAtServer') ? fields.createdAtServer : seq;
  return Object.assign(
    {
      id,
      move: 'supply',
      agreementId: AGR.id,
      partyId: AGR.partyId,
      projectId: AGR.projectId,
      purchaseId: 'p',
      qty: 1,
      unit: UNIT,
      value: 0,
      txnDate: '2026-01-01',
      createdAtServer: server,
      createdAtDevice: typeof server === 'number' ? server : seq,
    },
    fields || {},
    { id },
  );
}

function pos(moves, extra) {
  return MS.supplyPosition(
    Object.assign(
      {
        moves,
        agreement: AGR,
        unit: UNIT,
        executed: 0,
        basisOf: {},
      },
      extra || {},
    ),
  );
}

function pair(id, agreementId, qty, txnDate, extra) {
  const over = extra || {};
  const body = Object.assign(
    {
      id: 'body-' + id,
      purpose: 'laborQty',
      partyId: 'party',
      projectId: 'job',
      agreementId,
      qty,
      txnDate,
    },
    over.body || {},
  );
  const doc = Object.assign(
    {
      id: 'appr-' + id,
      purpose: 'approveLabor',
      targetId: body.id,
      partyId: 'party',
      projectId: 'job',
      agreementId,
      txnDate,
      amount: 100,
    },
    over.doc || {},
  );
  return [body, doc];
}

function freeze(value) {
  if (!value || typeof value !== 'object' || Object.isFrozen(value)) return value;
  Object.freeze(value);
  for (const key of Object.keys(value)) freeze(value[key]);
  return value;
}

function permutations(items) {
  if (items.length <= 1) return [items.slice()];
  const out = [];
  for (let i = 0; i < items.length; i++) {
    const head = items[i];
    const rest = items.slice(0, i).concat(items.slice(i + 1));
    for (const tail of permutations(rest)) out.push([head].concat(tail));
  }
  return out;
}

function lotSig(moves) {
  const replay = MS.replayQueue(moves);
  return JSON.stringify({
    lots: replay.lots.map(lot => [lot.purchaseId, lot.qty, lot.value, lot.id]),
    unplaced: replay.unplaced,
    invalid: replay.invalid,
    neg: replay.negativeValueLots,
  });
}

test('U1 R1 frozen supply of 12000 from 16000 at 2400000 is 1800000', () => {
  const value = MS.previewValue(0, 12000, 2400000, 16000);
  assert.deepEqual(value, { value: 1800000, errors: [] });
  assert.equal(MS.H0(12000, 2400000, 16000).value, 1800000);
});

test('U1 R2 supply 8000 then 4000 is 1200000 plus 600000', () => {
  const first = MS.previewValue(0, 8000, 2400000, 16000);
  const second = MS.previewValue(8000, 4000, 2400000, 16000);
  assert.equal(first.value, 1200000);
  assert.equal(second.value, 600000);
  assert.equal(first.value + second.value, 1800000);
});

test('U1 three lots of 1000 from 1000000 for 3000 sum to 1000000', () => {
  const a = MS.previewValue(0, 1000, 1000000, 3000).value;
  const b = MS.previewValue(1000, 1000, 1000000, 3000).value;
  const c = MS.previewValue(2000, 1000, 1000000, 3000).value;
  assert.deepEqual([a, b, c], [333333, 333334, 333333]);
  assert.equal(a + b + c, 1000000);
  assert.notEqual(a + b + c, 999000);
});

test('U1 3000 single units from 1000000 are 333 or 334 and sum to 1000000', () => {
  let out = 0;
  let sum = 0;
  for (let i = 0; i < 3000; i++) {
    const step = MS.previewValue(out, 1, 1000000, 3000);
    assert.deepEqual(step.errors, []);
    assert.ok(step.value === 333 || step.value === 334);
    sum += step.value;
    out += 1;
  }
  assert.equal(sum, 1000000);
  assert.notEqual(sum, 333 * 3000);
});

test('U1 3000 single nails from 1000 sum to 1000 and the first nail is 0', () => {
  const first = MS.previewValue(0, 1, 1000, 3000);
  assert.deepEqual(first, { value: 0, errors: [] });
  let out = 0;
  let sum = 0;
  for (let i = 0; i < 3000; i++) {
    const step = MS.previewValue(out, 1, 1000, 3000);
    assert.deepEqual(step.errors, []);
    sum += step.value;
    out += 1;
  }
  assert.equal(sum, 1000);
  assert.equal(MS.H0(3000, 1000, 3000).value, 1000);
});

test('U1 odd 1000000 over 3 lots of 2 then 1 is 666667 plus 333333', () => {
  const a = MS.previewValue(0, 2, 1000000, 3);
  const b = MS.previewValue(2, 1, 1000000, 3);
  assert.equal(a.value, 666667);
  assert.equal(b.value, 333333);
  assert.equal(a.value + b.value, 1000000);
});

test('U1 R5 supply 1000 then return the same 1000 is plus 150000 then minus 150000', () => {
  const supply = MS.previewValue(0, 1000, 150000, 1000);
  const back = MS.returnValue(1000, 1000, 150000, 1000);
  assert.equal(supply.value, 150000);
  assert.equal(back.value, 150000);
  assert.equal(supply.value - back.value, 0);
});

test('U1 R6 returns of 333 then 667 from 1000 of 3000 at 1000000 clear to 0', () => {
  const supply = MS.previewValue(0, 1000, 1000000, 3000).value;
  const first = MS.returnValue(1000, 333, 1000000, 3000).value;
  const second = MS.returnValue(667, 667, 1000000, 3000).value;
  assert.equal(supply, 333333);
  assert.equal(first, 111000);
  assert.equal(second, 222333);
  assert.equal(supply - first - second, 0);
});

test('U1 fuzz 20000 purchases keep stored supply minus return equal to H0(out) with no reversals', () => {
  const rng = mulberry32(20261209);
  for (let n = 0; n < 20000; n++) {
    const N0 = 1 + Math.floor(rng() * 40);
    const A0 = Math.floor(rng() * 50000);
    let out = 0;
    let net = 0;
    const moves = [];
    const steps = 1 + Math.floor(rng() * 6);
    for (let s = 0; s < steps; s++) {
      const supply = out === 0 || rng() < 0.65;
      if (supply) {
        const room = N0 - out;
        if (room < 1) break;
        const q = 1 + Math.floor(rng() * room);
        const priced = MS.previewValue(out, q, A0, N0);
        assert.deepEqual(priced.errors, []);
        moves.push(
          move({
            id: 'f' + n + '-' + s,
            move: 'supply',
            purchaseId: 'p',
            qty: q,
            value: priced.value,
            txnDate: '2026-04-' + String(s + 1).padStart(2, '0'),
            createdAtServer: s + 1,
            createdAtDevice: s + 1,
          }),
        );
        net += priced.value;
        out += q;
      } else {
        const q = 1 + Math.floor(rng() * out);
        const priced = MS.returnValue(out, q, A0, N0);
        assert.deepEqual(priced.errors, []);
        moves.push(
          move({
            id: 'f' + n + '-' + s,
            move: 'return',
            purchaseId: 'p',
            qty: q,
            value: priced.value,
            txnDate: '2026-04-' + String(s + 1).padStart(2, '0'),
            createdAtServer: s + 1,
            createdAtDevice: s + 1,
          }),
        );
        net -= priced.value;
        out -= q;
      }
      assert.equal(net, MS.H0(out, A0, N0).value);
      if (out === 0) assert.equal(net, 0);
      const replay = MS.replayQueue(moves);
      let stored = 0;
      for (const lot of replay.lots) stored += lot.value;
      assert.equal(stored, MS.H0(out, A0, N0).value);
      assert.deepEqual(replay.unplaced, []);
      assert.equal(replay.negativeValueLots, 0);
      assert.equal(replay.outByPurchase.p || 0, out);
    }
  }
});

test('U1b value 0 is storable and purchaseBasis refuses a bad purchase', () => {
  const zero = MS.previewValue(0, 1, 1000, 3000);
  assert.equal(zero.value, 0);
  const row = move({ qty: 1, value: 0, purchaseId: 'nails' });
  const replay = MS.replayQueue([row]);
  assert.equal(replay.lots.length, 1);
  assert.equal(replay.lots[0].value, 0);
  assert.deepEqual(replay.invalid, []);
  const ok = MS.purchaseBasis({ entryType: 'materials', qty: 16, amount: 2400 });
  assert.deepEqual(ok, { A0: 2400, N0: 16, errors: [] });
  assert.deepEqual(MS.purchaseBasis({ entryType: 'materials', amount: 10 }).errors, ['noQty']);
  assert.deepEqual(MS.purchaseBasis({ entryType: 'materials', qty: 0, amount: 10 }).errors, ['noQty']);
  assert.deepEqual(MS.purchaseBasis({ entryType: 'materials', qty: 1.5, amount: 10 }).errors, ['noQty']);
  assert.deepEqual(MS.purchaseBasis({ entryType: 'materials', qty: 4, amount: 10, isReversal: true }).errors, [
    'notPurchase',
  ]);
  assert.deepEqual(MS.purchaseBasis({ entryType: 'labour', qty: 4, amount: 10 }).errors, ['notPurchase']);
  assert.deepEqual(MS.purchaseBasis({ entryType: 'materials', qty: 4, amount: -1 }), { A0: 0, N0: 0, errors: ['amount'] });
  assert.equal(MS.purchaseBasis(null).A0, 0);
});

test('U1c held quantity and stored value are 0 after a full return and after 333 plus 667', () => {
  function held(pairs, A0, N0) {
    const moves = [];
    let out = 0;
    let net = 0;
    pairs.forEach((pairRow, index) => {
      const priced =
        pairRow[0] === 'supply'
          ? MS.previewValue(out, pairRow[1], A0, N0)
          : MS.returnValue(out, pairRow[1], A0, N0);
      moves.push(
        move({
          id: 'h' + index,
          move: pairRow[0],
          qty: pairRow[1],
          value: priced.value,
          txnDate: '2026-05-0' + (index + 1),
          createdAtServer: index + 1,
          createdAtDevice: index + 1,
        }),
      );
      if (pairRow[0] === 'supply') {
        out += pairRow[1];
        net += priced.value;
      } else {
        out -= pairRow[1];
        net -= priced.value;
      }
    });
    const replay = MS.replayQueue(moves);
    return { out, net, lots: replay.lots.length, left: replay.outByPurchase.p || 0 };
  }
  assert.deepEqual(held([['supply', 1000], ['return', 1000]], 150000, 1000), { out: 0, net: 0, lots: 0, left: 0 });
  assert.deepEqual(
    held(
      [
        ['supply', 1000],
        ['return', 333],
        ['return', 667],
      ],
      1000000,
      3000,
    ),
    { out: 0, net: 0, lots: 0, left: 0 },
  );
});

test('U2 range refusals do not throw and the max product stays under 2^63-1', () => {
  const samples = [
    [1, 10, 0],
    [1, 10, -1],
    [1, 10, 1.5],
    [1, -1, 10],
    [1, 1.2, 10],
    [1, 10000000001, 10],
    [-1, 10, 10],
    [1.5, 10, 10],
    [11, 10, 10],
    [100000001, 10, 100000000],
  ];
  for (const args of samples) {
    assert.doesNotThrow(() => MS.H0(args[0], args[1], args[2]));
    const got = MS.H0(args[0], args[1], args[2]);
    assert.equal(got.value, 0);
    assert.ok(got.errors.length > 0);
    assert.ok(got.errors.every(code => /^[a-z0-9]+$/.test(code)));
  }
  const product = 2n * 100000000n * 10000000000n + 100000000n;
  assert.ok(product < (1n << 63n) - 1n);
  assert.equal(MS.H0(1e8, 1e10, 1e8).value, 1e10);
  assert.equal(MS.H0(0, 12345, 99).value, 0);
  assert.equal(MS.H0(99, 12345, 99).value, 12345);
  const cases = [
    [1000, 7],
    [1, 2],
    [2400000, 16000],
  ];
  for (const pairRow of cases) {
    const A0 = pairRow[0];
    const N0 = pairRow[1];
    const base = Math.floor(A0 / N0);
    let prev = 0;
    for (let x = 0; x <= N0; x++) {
      const value = MS.H0(x, A0, N0).value;
      assert.ok(value >= prev);
      if (x > 0) {
        const step = value - prev;
        assert.ok(step === base || step === base + 1);
      }
      prev = value;
    }
  }
});

test('U17b-int Number and BigInt agree below 2^53 and the module is right above it', () => {
  const rng = mulberry32(17);
  const limit = 2 ** 53;
  for (let n = 0; n < 500; n++) {
    const N0 = 1 + Math.floor(rng() * 200);
    const A0 = Math.floor(rng() * 5000);
    const x = Math.floor(rng() * (N0 + 1));
    if (2 * x * A0 + N0 >= limit) continue;
    const byNumber = Math.floor((2 * x * A0 + N0) / (2 * N0));
    assert.equal(byNumber, h0ref(x, A0, N0));
    assert.equal(MS.H0(x, A0, N0).value, byNumber);
  }
  assert.equal(h0ref(1e8, 1e10, 1e8), 1e10);
  assert.equal(MS.H0(1e8, 1e10, 1e8).value, 1e10);
  assert.equal(MS.H0(1, 1, 2).value, 1);
  const wideX = 7589633;
  const wideA = 8130994214;
  const wideN = 17234025;
  const wideNumber = Math.floor((2 * wideX * wideA + wideN) / (2 * wideN));
  assert.equal(h0ref(wideX, wideA, wideN), 3580780578);
  assert.equal(wideNumber, 3580780579);
  assert.equal(MS.H0(wideX, wideA, wideN).value, 3580780578);
});

test('U3 mockup position is S 16000 E 8000 consumed 1200000 at the contractor 8000 and 1200000', () => {
  const basis = { buy: { A0: 2400000, N0: 16000 } };
  const supply = move({
    id: 'sup',
    purchaseId: 'buy',
    qty: 16000,
    value: MS.previewValue(0, 16000, 2400000, 16000).value,
    txnDate: '2026-06-01',
    createdAtServer: 1,
    createdAtDevice: 1,
  });
  assert.equal(supply.value, 2400000);
  const got = pos([supply], { executed: 8000, basisOf: basis });
  assert.equal(got.supplied, 16000);
  assert.equal(got.returned, 0);
  assert.equal(got.executed, 8000);
  assert.equal(got.atContractor, 8000);
  assert.equal(got.consumedValue, 1200000);
  assert.equal(got.atContractorValue, 1200000);
  assert.equal(got.referenceF, 1200000);
  assert.equal(got.roundingDiff, 0);
  assert.equal(got.excessQty, 0);
  assert.equal(got.unitMatches, true);
});

test('U3 unit mismatch keeps executed at 0 and atContractor null while the stored value stays Vnet', () => {
  const basis = { buy: { A0: 2400000, N0: 16000 } };
  const supply = move({
    id: 'sup2',
    purchaseId: 'buy',
    qty: 16000,
    value: 2400000,
    txnDate: '2026-06-01',
    createdAtServer: 1,
    createdAtDevice: 1,
  });
  const got = pos([supply], {
    executed: 8000,
    basisOf: basis,
    agreement: Object.assign({}, AGR, { unitName: 'ton' }),
  });
  assert.equal(got.executed, 0);
  assert.equal(got.atContractor, null);
  assert.equal(got.excessQty, 0);
  assert.equal(got.consumedValue, 0);
  assert.equal(got.unitMatches, false);
  assert.equal(got.atContractorValue, 2400000);
});

test('U3 K1 a return of 4000 is accepted, 4001 is aboveHoldings, then E 7000 leaves excess 1000', () => {
  const basis = { buy: { A0: 1000000, N0: 10000 } };
  const supply = move({
    id: 'k1s',
    purchaseId: 'buy',
    qty: 10000,
    value: MS.previewValue(0, 10000, 1000000, 10000).value,
    txnDate: '2026-06-02',
    createdAtServer: 1,
    createdAtDevice: 1,
  });
  const input = { moves: [supply], agreementId: 'ag', unit: UNIT, E: 6000, basisOf: basis, asOf: '2026-06-02' };
  const accepted = MS.attributeReturn(Object.assign({}, input, { q: 4000, enteredPurchaseId: 'buy' }));
  const refused = MS.attributeReturn(Object.assign({}, input, { q: 4001, enteredPurchaseId: 'buy' }));
  assert.equal(accepted.ok, true);
  assert.equal(accepted.totalQty, 4000);
  assert.equal(refused.ok, false);
  assert.deepEqual(refused.errors, ['aboveHoldings']);
  assert.deepEqual(refused.children, []);
  const back = move({
    id: 'k1r',
    move: 'return',
    purchaseId: accepted.children[0].purchaseId,
    qty: 4000,
    value: accepted.children[0].value,
    txnDate: '2026-06-03',
    createdAtServer: 2,
    createdAtDevice: 2,
  });
  const later = pos([supply, back], { executed: 7000, basisOf: basis });
  assert.equal(later.atContractor, 0);
  assert.equal(later.excessQty, 1000);
  assert.equal(later.supplied, 10000);
  assert.equal(later.returned, 4000);
});

test('U3b U24 executedQty filters by agreement, method, asOf, reversal and syncErrors', () => {
  const docs = pair('a', 'ag-1', 5, '2026-03-01').concat(pair('b', 'ag-2', 7, '2026-03-05'));
  const index = Accounts.rowIndex(docs, {});
  const ag1 = { id: 'ag-1', method: 'unit', unitName: 'brick', partyId: 'party', projectId: 'job' };
  const ag2 = { id: 'ag-2', method: 'unit', unitName: 'brick', partyId: 'party', projectId: 'job' };
  assert.equal(MS.executedQty(docs, index, ag1), 5);
  assert.equal(MS.executedQty(docs, index, ag2), 7);
  assert.equal(MS.executedQty(docs, index, ag1, '2026-03-01'), 5);
  assert.equal(MS.executedQty(docs, index, ag2, '2026-03-01'), 0);
  assert.equal(MS.executedQty(docs, index, ag2, '2026-03-05'), 7);
  const reversed = docs.concat([
    { id: 'rev_appr-a', kind: 'rev', reversesId: 'appr-a', purpose: 'approveLabor', txnDate: '2026-03-06' },
  ]);
  assert.equal(MS.executedQty(reversed, Accounts.rowIndex(reversed, {}), ag1), 0);
  assert.equal(MS.executedQty(docs, Accounts.rowIndex(docs, { 'appr-b': 'err' }), ag2), 0);
  assert.equal(MS.executedQty(docs, index, Object.assign({}, ag1, { method: 'daily' })), 0);
  assert.equal(MS.executedQty(docs, index, Object.assign({}, ag1, { method: 'lump' })), 0);
  assert.equal(MS.executedQty(docs, index, Object.assign({}, ag1, { method: 'milestone' })), 0);
  assert.equal(MS.executedQty(docs, index, Object.assign({}, ag1, { id: 'ag-x' })), 0);
  assert.equal(MS.executedQty(docs, index, Object.assign({}, ag1, { partyId: 'other' })), 0);
  assert.equal(MS.executedQty(docs, index, { id: 'ag-1', method: 'unit', unitName: 'brick' }), 5);
  const earlyBody = pair('c', 'ag-1', 9, '2026-01-01', { doc: { txnDate: '2026-07-10' } });
  const earlyIndex = Accounts.rowIndex(earlyBody, {});
  assert.equal(MS.executedQty(earlyBody, earlyIndex, ag1, '2026-07-09'), 0);
  assert.equal(MS.executedQty(earlyBody, earlyIndex, ag1, '2026-07-10'), 9);
});

test('U3b loading the module needs no Accounts and only executedQty throws without it', () => {
  const code = fs.readFileSync(path.join(ROOT, 'public/material-supply.js'), 'utf8');
  const sandbox = {};
  vm.runInContext(code, vm.createContext(sandbox), { filename: 'material-supply.js' });
  const api = sandbox.MaterialSupply;
  assert.equal(typeof api.H0, 'function');
  assert.equal(api.H0(2, 10, 4).value, MS.H0(2, 10, 4).value);
  assert.equal(api.previewValue(0, 1, 10, 4).errors.length, 0);
  assert.equal(api.purchaseBasis({ entryType: 'materials', qty: 4, amount: 10 }).N0, 4);
  assert.equal(api.replayQueue([]).lots.length, 0);
  assert.equal(api.consumption([], 0, {}).D, 0);
  assert.equal(api.supplyPosition({ moves: [], agreement: AGR, unit: UNIT, executed: 0, basisOf: {} }).supplied, 0);
  assert.equal(api.attributeReturn({ moves: [], agreementId: 'ag', unit: UNIT, E: 0, q: 1, basisOf: {} }).ok, false);
  assert.equal(api.compareMoves({ txnDate: '2026-01-02', move: 'supply', id: 'a' }, { txnDate: '2026-01-01', move: 'supply', id: 'b' }), 1);
  let thrown = null;
  try {
    api.executedQty([], { byId: {} }, { method: 'unit', id: 'ag' });
  } catch (error) {
    thrown = error;
  }
  assert.equal(String(thrown && thrown.message).startsWith('MaterialSupply.executedQty needs Accounts'), true);
});

test('U5 U6 the mockup figures are module facts and supplyDeducted is absent', () => {
  const src = fs.readFileSync(path.join(ROOT, 'public/material-supply.js'), 'utf8');
  const wrapperAt = src.indexOf('function balancesWithSupply');
  assert.ok(wrapperAt > 0);
  assert.equal(src.slice(0, wrapperAt).includes('supplyDeducted'), false);
  const basis = { buy: { A0: 2400000, N0: 16000 } };
  const supply = move({
    id: 'u6',
    purchaseId: 'buy',
    qty: 16000,
    value: 2400000,
    txnDate: '2026-06-01',
    createdAtServer: 1,
    createdAtDevice: 1,
  });
  const got = pos([supply], { executed: 8000, basisOf: basis });
  assert.equal(got.supplied, 16000);
  assert.equal(got.executed, 8000);
  assert.equal(got.atContractor, 8000);
  assert.equal(got.consumedValue, 1200000);
  assert.equal(got.atContractorValue, 1200000);
});

test('U8 a reversed supply and a reversed return are in no figure', () => {
  const basis = { buy: { A0: 150000, N0: 1000 } };
  const supply = move({
    id: 's8',
    purchaseId: 'buy',
    qty: 1000,
    value: 150000,
    txnDate: '2026-06-01',
    createdAtServer: 1,
    createdAtDevice: 1,
  });
  const back = move({
    id: 'r8',
    move: 'return',
    purchaseId: 'buy',
    qty: 1000,
    value: 150000,
    txnDate: '2026-06-02',
    createdAtServer: 2,
    createdAtDevice: 2,
  });
  const revS = Object.assign({}, supply, { id: 'rev_s8', reversesId: 's8' });
  const revR = Object.assign({}, back, { id: 'rev_r8', reversesId: 'r8' });
  const empty = pos([], { basisOf: basis });
  const undoneSupply = pos([supply, revS], { executed: 1000, basisOf: basis });
  const undoneBoth = pos([supply, back, revS, revR], { executed: 1000, basisOf: basis });
  for (const key of ['supplied', 'returned', 'consumedValue', 'atContractorValue', 'referenceF', 'atContractor']) {
    assert.equal(undoneSupply[key], empty[key], key);
    assert.equal(undoneBoth[key], empty[key], key);
  }
  const live = pos([supply], { executed: 1000, basisOf: basis });
  assert.equal(live.consumedValue, 150000);
  assert.notEqual(live.supplied, empty.supplied);
});

test('U9 a syncErrors row is dropped and a reversal in syncErrors does not cancel its original', () => {
  const basis = { buy: { A0: 1000, N0: 10 } };
  const supply = move({
    id: 's9',
    purchaseId: 'buy',
    qty: 10,
    value: 1000,
    txnDate: '2026-06-01',
    createdAtServer: 1,
    createdAtDevice: 1,
  });
  const dropped = pos([supply], { basisOf: basis, syncErrors: { s9: 'no' } });
  assert.equal(dropped.supplied, 0);
  const rev = Object.assign({}, supply, { id: 'rev_s9', reversesId: 's9' });
  const kept = pos([supply, rev], { basisOf: basis, syncErrors: { rev_s9: 'no' } });
  assert.equal(kept.supplied, 10);
  const cancelled = pos([supply, rev], { basisOf: basis });
  assert.equal(cancelled.supplied, 0);
});

test('U12 two agreements of one party and project each use their own rows and E', () => {
  const basis = { buy: { A0: 1000, N0: 10 } };
  const left = move({
    id: 'l12',
    agreementId: 'ag-1',
    purchaseId: 'buy',
    qty: 10,
    value: 1000,
    txnDate: '2026-06-01',
    createdAtServer: 1,
    createdAtDevice: 1,
  });
  const right = move({
    id: 'r12',
    agreementId: 'ag-2',
    purchaseId: 'buy',
    qty: 4,
    value: 400,
    txnDate: '2026-06-01',
    createdAtServer: 1,
    createdAtDevice: 1,
  });
  const ag1 = Object.assign({}, AGR, { id: 'ag-1' });
  const ag2 = Object.assign({}, AGR, { id: 'ag-2' });
  const a = MS.supplyPosition({ moves: [left, right], agreement: ag1, unit: UNIT, executed: 3, basisOf: basis });
  const b = MS.supplyPosition({ moves: [left, right], agreement: ag2, unit: UNIT, executed: 4, basisOf: basis });
  assert.equal(a.supplied, 10);
  assert.equal(a.executed, 3);
  assert.equal(a.atContractor, 7);
  assert.equal(b.supplied, 4);
  assert.equal(b.executed, 4);
  assert.equal(b.atContractor, 0);
});

test('U14 FIFO keeps the first price and atContractorValue is supply minus return minus consumed', () => {
  const cheap = { A0: 100000, N0: 1000 };
  const dear = { A0: 200000, N0: 1000 };
  const basis = { cheap, dear };
  const first = move({
    id: 'c14',
    purchaseId: 'cheap',
    qty: 1000,
    value: 100000,
    txnDate: '2026-01-01',
    createdAtServer: 1,
    createdAtDevice: 1,
  });
  const second = move({
    id: 'd14',
    purchaseId: 'dear',
    qty: 1000,
    value: 200000,
    txnDate: '2026-02-01',
    createdAtServer: 2,
    createdAtDevice: 2,
  });
  const dearFirst = move({
    id: 'd14b',
    purchaseId: 'dear',
    qty: 1000,
    value: 200000,
    txnDate: '2026-01-01',
    createdAtServer: 1,
    createdAtDevice: 1,
  });
  const cheapSecond = move({
    id: 'c14b',
    purchaseId: 'cheap',
    qty: 1000,
    value: 100000,
    txnDate: '2026-02-01',
    createdAtServer: 2,
    createdAtDevice: 2,
  });
  const month1 = pos([first], { executed: 1000, basisOf: basis });
  const month2 = pos([first, second], { executed: 1000, basisOf: basis });
  assert.equal(month1.consumedValue, 100000);
  assert.equal(month2.consumedValue, 100000);
  assert.equal(month2.referenceF, 100000);
  const flipped1 = pos([dearFirst], { executed: 1000, basisOf: basis });
  const flipped2 = pos([dearFirst, cheapSecond], { executed: 1000, basisOf: basis });
  assert.equal(flipped1.consumedValue, 200000);
  assert.equal(flipped2.consumedValue, 200000);
  function check(moves, executed) {
    const got = pos(moves, { executed, basisOf: basis });
    let supplySum = 0;
    let returnSum = 0;
    for (const row of moves) {
      if (row.move === 'supply') supplySum += row.value;
      else returnSum += row.value;
    }
    assert.equal(got.atContractorValue, supplySum - returnSum - got.consumedValue);
    assert.equal(got.consumedValue + got.atContractorValue, supplySum - returnSum);
  }
  check([first], 1000);
  check([first, second], 1000);
  check([dearFirst], 1000);
  check([dearFirst, cheapSecond], 1000);
});

test('U14 a partly consumed lot rounds half up and is not charged whole', () => {
  const lots = [{ id: 'lot', purchaseId: 'p', txnDate: '2026-01-01', qty: 2, value: 1 }];
  const got = MS.consumption(lots, 1, { p: { A0: 1, N0: 2 } });
  assert.equal(got.D, 1);
  assert.notEqual(got.D, 0);
  const wider = MS.consumption([{ id: 'lot2', purchaseId: 'p', txnDate: '2026-01-01', qty: 2, value: 100 }], 1, {
    p: { A0: 100, N0: 2 },
  });
  assert.equal(wider.D, 50);
  assert.equal(halfUpRef(1, 100, 2), 50);
});

test('U17 U25 key order is arrival-independent and the tie breaks are supply, server, device, then plain id', () => {
  const rows = [
    move({ id: 'a', move: 'supply', purchaseId: 'p', qty: 5, value: 50, txnDate: '2026-01-02', createdAtServer: 2, createdAtDevice: 2 }),
    move({ id: 'b', move: 'return', purchaseId: 'p', qty: 1, value: 10, txnDate: '2026-01-02', createdAtServer: 1, createdAtDevice: 1 }),
    move({ id: 'c', move: 'supply', purchaseId: 'q', qty: 3, value: 30, txnDate: '2026-01-01', createdAtServer: 9, createdAtDevice: 9 }),
    move({ id: 'd', move: 'supply', purchaseId: 'p', qty: 2, value: 20, txnDate: '2026-01-03', createdAtServer: 1, createdAtDevice: 1 }),
  ];
  const expect = lotSig(rows);
  for (const order of permutations(rows)) assert.equal(lotSig(order), expect);
  const rng = mulberry32(25);
  const many = [];
  for (let i = 0; i < 8; i++) {
    many.push(
      move({
        id: 'k' + i,
        move: i % 5 === 0 ? 'return' : 'supply',
        purchaseId: 'p' + (i % 3),
        qty: 1,
        value: 10 + i,
        txnDate: '2026-02-' + String(1 + (i % 4)).padStart(2, '0'),
        createdAtServer: 100 + i,
        createdAtDevice: 100 + i,
      }),
    );
  }
  const canon = lotSig(many);
  for (let n = 0; n < 20; n++) {
    const copy = many.slice();
    for (let i = copy.length - 1; i > 0; i--) {
      const j = Math.floor(rng() * (i + 1));
      const tmp = copy[i];
      copy[i] = copy[j];
      copy[j] = tmp;
    }
    assert.equal(lotSig(copy), canon);
  }
  const synced = move({ id: 's', move: 'supply', qty: 1, value: 1, txnDate: '2026-08-01', createdAtServer: 5, createdAtDevice: 1 });
  const pending = move({ id: 'p', move: 'supply', qty: 1, value: 1, txnDate: '2026-08-01', createdAtServer: null, createdAtDevice: 9 });
  assert.ok(MS.compareMoves(synced, pending) < 0);
  const earlyDevice = move({ id: 'z', move: 'supply', qty: 1, value: 1, txnDate: '2026-08-02', createdAtServer: null, createdAtDevice: 1 });
  const lateDevice = move({ id: 'a', move: 'supply', qty: 1, value: 1, txnDate: '2026-08-02', createdAtServer: null, createdAtDevice: 2 });
  assert.ok(MS.compareMoves(earlyDevice, lateDevice) < 0);
  const syncedEarly = move({ id: 'z2', move: 'supply', qty: 1, value: 1, txnDate: '2026-08-03', createdAtServer: 1, createdAtDevice: 9 });
  const syncedLate = move({ id: 'a2', move: 'supply', qty: 1, value: 1, txnDate: '2026-08-03', createdAtServer: 2, createdAtDevice: 1 });
  assert.ok(MS.compareMoves(syncedEarly, syncedLate) < 0);
  const sameDaySupply = move({ id: 'z3', move: 'supply', qty: 1, value: 1, txnDate: '2026-08-04', createdAtServer: 8, createdAtDevice: 8 });
  const sameDayReturn = move({ id: 'a3', move: 'return', qty: 1, value: 1, txnDate: '2026-08-04', createdAtServer: 1, createdAtDevice: 1 });
  assert.ok(MS.compareMoves(sameDaySupply, sameDayReturn) < 0);
  const idLow = move({ id: 'B', move: 'supply', qty: 1, value: 1, txnDate: '2026-08-05', createdAtServer: 1, createdAtDevice: 1 });
  const idHigh = move({ id: 'a', move: 'supply', qty: 1, value: 1, txnDate: '2026-08-05', createdAtServer: 1, createdAtDevice: 1 });
  assert.ok('B' < 'a');
  assert.ok('a'.localeCompare('B') < 0);
  assert.ok(MS.compareMoves(idLow, idHigh) < 0);
  const missingDevice = move({ id: 'm', move: 'supply', qty: 1, value: 1, txnDate: '2026-08-06', createdAtServer: 1, createdAtDevice: undefined });
  const hasDevice = move({ id: 'h', move: 'supply', qty: 1, value: 1, txnDate: '2026-08-06', createdAtServer: 1, createdAtDevice: 1 });
  assert.ok(MS.compareMoves(hasDevice, missingDevice) < 0);
});

test('U17b-unplaced a return keyed before its supply is left out whole and out is never negative', () => {
  const back = move({ id: 'early', move: 'return', purchaseId: 'p', qty: 5, value: 50, txnDate: '2026-01-01', createdAtServer: 1, createdAtDevice: 1 });
  const supply = move({ id: 'later', move: 'supply', purchaseId: 'p', qty: 5, value: 50, txnDate: '2026-01-02', createdAtServer: 2, createdAtDevice: 2 });
  const replay = MS.replayQueue([back, supply]);
  assert.deepEqual(replay.unplaced, ['early']);
  assert.equal(replay.lots.length, 1);
  assert.equal(replay.lots[0].qty, 5);
  assert.equal(replay.outByPurchase.p, 5);
  const short = MS.replayQueue([
    move({ id: 'have', move: 'supply', purchaseId: 'p', qty: 3, value: 30, txnDate: '2026-02-01', createdAtServer: 1, createdAtDevice: 1 }),
    move({ id: 'too', move: 'return', purchaseId: 'p', qty: 10, value: 100, txnDate: '2026-02-02', createdAtServer: 2, createdAtDevice: 2 }),
  ]);
  assert.deepEqual(short.unplaced, ['too']);
  assert.equal(short.lots[0].qty, 3);
  assert.ok((short.outByPurchase.p || 0) >= 0);
});

test('U18 an as-of figure ignores later rows, counts the row on that day, and keeps booked D', () => {
  const basis = { buy: { A0: 1000, N0: 10 } };
  const onDay = move({ id: 'on', purchaseId: 'buy', qty: 4, value: 400, txnDate: '2026-04-10', createdAtServer: 1, createdAtDevice: 1 });
  const later = move({ id: 'lat', purchaseId: 'buy', qty: 2, value: 200, txnDate: '2026-04-11', createdAtServer: 2, createdAtDevice: 2 });
  const atT = pos([onDay], { executed: 1, basisOf: basis, asOf: '2026-04-10' });
  const withLater = pos([onDay, later], { executed: 1, basisOf: basis, asOf: '2026-04-10' });
  assert.deepEqual(withLater, atT);
  assert.equal(atT.supplied, 4);
  const before = pos([onDay], { executed: 1, basisOf: basis, asOf: '2026-04-09' });
  assert.equal(before.supplied, 0);
  const rng = mulberry32(18);
  for (let n = 0; n < 40; n++) {
    const moves = [];
    let out = 0;
    const N0 = 30;
    const A0 = 1000 + Math.floor(rng() * 4000);
    for (let day = 1; day <= 6; day++) {
      const room = N0 - out;
      if (room < 1) break;
      const q = 1 + Math.floor(rng() * Math.min(4, room));
      const priced = MS.previewValue(out, q, A0, N0);
      moves.push(
        move({
          id: 'u18-' + n + '-' + day,
          purchaseId: 'buy',
          qty: q,
          value: priced.value,
          txnDate: '2026-05-' + String(day).padStart(2, '0'),
          createdAtServer: day,
          createdAtDevice: day,
        }),
      );
      out += q;
    }
    const booked = pos(moves.filter(row => row.txnDate <= '2026-05-03'), {
      executed: 2,
      basisOf: { buy: { A0, N0 } },
      asOf: '2026-05-03',
    });
    const full = pos(moves, { executed: 2, basisOf: { buy: { A0, N0 } }, asOf: '2026-05-03' });
    assert.equal(full.consumedValue, booked.consumedValue);
    assert.equal(full.referenceF, booked.referenceF);
  }
});

test('U19 the basis is the purchase amount and qty, and unrelated fields do not change it', () => {
  const plain = { entryType: 'materials', qty: 16000, amount: 2400000 };
  const withReturn = Object.assign({}, plain, { returnQty: 4000, description: 'vendor took some' });
  const copy = Object.assign({}, plain, { returnQty: 4000, description: 'copy', note: 'vendor-return-shaped' });
  assert.deepEqual(MS.purchaseBasis(plain), MS.purchaseBasis(withReturn));
  assert.deepEqual(MS.purchaseBasis(plain), MS.purchaseBasis(copy));
  assert.equal(MS.previewValue(0, 12000, 2400000, 16000).value, 1800000);
  assert.equal(MS.previewValue(0, 8000, 2400000, 16000).value, 1200000);
  assert.equal(MS.previewValue(8000, 4000, 2400000, 16000).value, 600000);
  const basis = MS.purchaseBasis(withReturn);
  const moves = [
    move({
      id: 'u19',
      purchaseId: 'buy',
      qty: 12000,
      value: MS.previewValue(0, 12000, basis.A0, basis.N0).value,
      txnDate: '2026-06-01',
      createdAtServer: 1,
      createdAtDevice: 1,
    }),
  ];
  const left = pos(moves, { executed: 0, basisOf: { buy: basis } });
  const right = pos(moves, { executed: 0, basisOf: { buy: MS.purchaseBasis(copy) } });
  assert.deepEqual(left, right);
  assert.equal(left.atContractorValue, 1800000);
});

test('U20 U28 K2 attributeReturn stays on X, otherwise takes the newest lots, and the 85000 total is stable', () => {
  const basis = {
    old: { A0: 150000, N0: 1000 },
    neu: { A0: 200000, N0: 1000 },
  };
  const old = move({ id: 'old', purchaseId: 'old', qty: 300, value: 45000, txnDate: '2026-01-01', createdAtServer: 1, createdAtDevice: 1 });
  const neu = move({ id: 'neu', purchaseId: 'neu', qty: 200, value: 40000, txnDate: '2026-01-02', createdAtServer: 2, createdAtDevice: 2 });
  const stay = MS.attributeReturn({
    moves: [old, neu],
    agreementId: 'ag',
    unit: UNIT,
    E: 0,
    q: 100,
    enteredPurchaseId: 'old',
    basisOf: basis,
  });
  assert.equal(stay.ok, true);
  assert.equal(stay.placedElsewhere, false);
  assert.equal(stay.children.length, 1);
  assert.equal(stay.children[0].purchaseId, 'old');
  assert.equal(stay.children[0].qty, 100);
  assert.equal(stay.children[0].value, MS.H0(300, 150000, 1000).value - MS.H0(200, 150000, 1000).value);
  const moved = MS.attributeReturn({
    moves: [old, neu],
    agreementId: 'ag',
    unit: UNIT,
    E: 300,
    q: 50,
    enteredPurchaseId: 'old',
    basisOf: basis,
  });
  assert.equal(moved.ok, true);
  assert.equal(moved.placedElsewhere, true);
  assert.equal(moved.children.length, 1);
  assert.equal(moved.children[0].purchaseId, 'neu');
  assert.equal(moved.children[0].fromSupplyId, 'neu');
  assert.equal(moved.children[0].fromSupplyDate, '2026-01-02');
  const newest = MS.attributeReturn({
    moves: [old, neu],
    agreementId: 'ag',
    unit: UNIT,
    E: 250,
    q: 100,
    enteredPurchaseId: 'old',
    basisOf: basis,
  });
  assert.equal(newest.ok, true);
  assert.equal(newest.placedElsewhere, true);
  assert.equal(newest.children.length, 1);
  assert.equal(newest.children[0].purchaseId, 'neu');
  assert.equal(moved.children[0].value, MS.H0(200, 200000, 1000).value - MS.H0(150, 200000, 1000).value);
  const over = MS.attributeReturn({
    moves: [old, neu],
    agreementId: 'ag',
    unit: UNIT,
    E: 300,
    q: 201,
    enteredPurchaseId: 'old',
    basisOf: basis,
  });
  assert.deepEqual(over.errors, ['aboveHoldings']);
  const many = ['a', 'b', 'c', 'd'].map((id, index) =>
    move({
      id: 't' + id,
      purchaseId: id,
      qty: 1,
      value: 10,
      txnDate: '2026-02-0' + (index + 1),
      createdAtServer: index + 1,
      createdAtDevice: index + 1,
    }),
  );
  const tooMany = MS.attributeReturn({
    moves: many,
    agreementId: 'ag',
    unit: UNIT,
    E: 0,
    q: 4,
    basisOf: { a: { A0: 10, N0: 1 }, b: { A0: 10, N0: 1 }, c: { A0: 10, N0: 1 }, d: { A0: 10, N0: 1 } },
  });
  assert.equal(tooMany.ok, false);
  assert.deepEqual(tooMany.errors, ['tooManyPurchases']);
  assert.deepEqual(tooMany.children, []);
  const one = MS.attributeReturn({
    moves: [old, neu],
    agreementId: 'ag',
    unit: UNIT,
    E: 0,
    q: 500,
    enteredPurchaseId: 'old',
    basisOf: basis,
  });
  assert.equal(one.ok, true);
  assert.equal(one.totalValue, 85000);
  assert.equal(one.children.length, 2);
  const firstBatch = MS.attributeReturn({
    moves: [old],
    agreementId: 'ag',
    unit: UNIT,
    E: 0,
    q: 300,
    enteredPurchaseId: 'old',
    basisOf: basis,
  });
  const recorded = move({
    id: 'batch1',
    move: 'return',
    purchaseId: firstBatch.children[0].purchaseId,
    qty: 300,
    value: firstBatch.children[0].value,
    txnDate: '2026-01-03',
    createdAtServer: 3,
    createdAtDevice: 3,
  });
  const secondBatch = MS.attributeReturn({
    moves: [old, neu, recorded],
    agreementId: 'ag',
    unit: UNIT,
    E: 0,
    q: 200,
    enteredPurchaseId: 'neu',
    basisOf: basis,
  });
  assert.equal(firstBatch.totalValue + secondBatch.totalValue, 85000);
  assert.equal(firstBatch.totalValue, 45000);
  assert.equal(secondBatch.totalValue, 40000);
  const frozenMoves = freeze([Object.assign({}, old), Object.assign({}, neu)]);
  const before = JSON.stringify(frozenMoves);
  MS.attributeReturn({
    moves: frozenMoves,
    agreementId: 'ag',
    unit: UNIT,
    E: 0,
    q: 10,
    enteredPurchaseId: 'old',
    basisOf: freeze({ old: { A0: 150000, N0: 1000 }, neu: { A0: 200000, N0: 1000 } }),
  });
  assert.equal(JSON.stringify(frozenMoves), before);
  const missing = MS.attributeReturn({
    moves: [old],
    agreementId: 'ag',
    unit: UNIT,
    E: 0,
    q: 1,
    enteredPurchaseId: 'old',
    basisOf: {},
  });
  assert.deepEqual(missing.errors, ['noBasis']);
  assert.equal(missing.totalValue, null);
});

test('E3 a return stored above the remaining lot value leaves one negative lot', () => {
  const rows = [
    move({ id: 's10', purchaseId: 'p', qty: 10, value: 100, txnDate: '2026-04-01', createdAtServer: 1, createdAtDevice: 1 }),
    move({ id: 'r5', move: 'return', purchaseId: 'p', qty: 5, value: 120, txnDate: '2026-04-02', createdAtServer: 2, createdAtDevice: 2 }),
  ];
  const replay = MS.replayQueue(rows);
  assert.deepEqual(
    replay.lots.map(lot => [lot.qty, lot.value]),
    [[5, -20]],
  );
  assert.equal(replay.negativeValueLots, 1);
  const figures = MS.consumption(replay.lots, 0, { p: { A0: 100, N0: 10 } });
  assert.equal(figures.D + figures.atContractorValue, figures.Vnet);
});

test('S3-T12 E3b consumption of that negative lot at E 5 is zero at the contractor', () => {
  const rows = [
    move({ id: 's10', purchaseId: 'p', qty: 10, value: 100, txnDate: '2026-04-01', createdAtServer: 1, createdAtDevice: 1 }),
    move({ id: 'r5', move: 'return', purchaseId: 'p', qty: 5, value: 120, txnDate: '2026-04-02', createdAtServer: 2, createdAtDevice: 2 }),
  ];
  const replay = MS.replayQueue(rows);
  assert.deepEqual(
    replay.lots.map(lot => [lot.qty, lot.value]),
    [[5, -20]],
  );
  assert.equal(replay.negativeValueLots, 1);
  const figures = MS.consumption(replay.lots, 5, { p: { A0: 100, N0: 10 } });
  assert.equal(figures.C, 5);
  assert.equal(figures.D, -20);
  assert.equal(figures.atContractorValue, 0);
  assert.equal(figures.atContractorQty, 0);
  assert.equal(figures.Vnet, -20);
  assert.equal(figures.D + figures.atContractorValue, figures.Vnet);
});

test('U1d U20 cumulative F never falls with attributeReturn and does fall when the named purchase is popped blindly', { timeout: 300000 }, () => {
  function history(seed, blind) {
    const rng = mulberry32(seed);
    let datasets = 0;
    let falls = 0;
    let largest = 0;
    let dFalls = 0;
    let dLargest = 0;
    let returns = 0;
    let elsewhere = 0;
    for (let n = 0; n < 2000; n++) {
      const np = 1 + Math.floor(rng() * 4);
      const basis = {};
      for (let i = 0; i < np; i++) {
        basis['p' + i] = {
          A0: (1 + Math.floor(rng() * 9)) * (500 + Math.floor(rng() * 89500)) + Math.floor(rng() * 1000),
          N0: 40 + Math.floor(rng() * 660),
        };
      }
      const rows = [];
      const approvals = [];
      const out = {};
      for (const purchaseId of Object.keys(basis)) out[purchaseId] = 0;
      let day = 1;
      let stamp = 1;
      const events = 8 + Math.floor(rng() * 15);
      const dateOf = d => '2026-01-' + String(d).padStart(2, '0');
      const executedAt = d => approvals.filter(row => row[0] <= d).reduce((sum, row) => sum + row[1], 0);
      for (let event = 0; event < events; event++) {
        day += Math.floor(rng() * 3);
        const kind = 'sssrxx'[Math.floor(rng() * 6)];
        if (kind === 's') {
          const purchaseId = 'p' + Math.floor(rng() * np);
          const room = basis[purchaseId].N0 - out[purchaseId];
          if (room < 1) continue;
          const qty = 1 + Math.floor(rng() * Math.min(room, 150));
          const priced = MS.previewValue(out[purchaseId], qty, basis[purchaseId].A0, basis[purchaseId].N0);
          rows.push({
            id: 's' + stamp,
            move: 'supply',
            agreementId: 'ag',
            unit: UNIT,
            purchaseId,
            qty,
            value: priced.value,
            txnDate: dateOf(day),
            createdAtServer: stamp,
            createdAtDevice: stamp,
          });
          stamp += 1;
          out[purchaseId] += qty;
        } else if (kind === 'x') {
          approvals.push([day, 1 + Math.floor(rng() * 100)]);
        } else {
          const executed = executedAt(day);
          const live = MS.liveMoves(rows, { agreementId: 'ag', unit: UNIT });
          const replay = MS.replayQueue(live);
          const held = replay.lots.reduce((sum, lot) => sum + lot.qty, 0);
          const holdings = Math.max(0, held - executed);
          if (holdings < 1) continue;
          const qty = 1 + Math.floor(rng() * Math.min(holdings, 90));
          const entered = 'p' + Math.floor(rng() * np);
          let children;
          if (blind) {
            if (out[entered] < qty) continue;
            children = [{ purchaseId: entered, qty }];
          } else {
            const placed = MS.attributeReturn({
              moves: rows,
              agreementId: 'ag',
              unit: UNIT,
              E: executed,
              q: qty,
              enteredPurchaseId: entered,
              basisOf: basis,
            });
            if (!placed.ok) continue;
            children = placed.children;
            if (placed.placedElsewhere) elsewhere += 1;
          }
          returns += 1;
          for (const child of children) {
            const priced = MS.returnValue(out[child.purchaseId], child.qty, basis[child.purchaseId].A0, basis[child.purchaseId].N0);
            assert.equal(priced.errors.length, 0);
            rows.push({
              id: 'r' + stamp,
              move: 'return',
              agreementId: 'ag',
              unit: UNIT,
              purchaseId: child.purchaseId,
              qty: child.qty,
              value: priced.value,
              txnDate: dateOf(day),
              createdAtServer: stamp,
              createdAtDevice: stamp,
            });
            stamp += 1;
            out[child.purchaseId] -= child.qty;
          }
        }
      }
      const days = [...new Set(rows.map(row => row.txnDate).concat(approvals.map(row => dateOf(row[0]))))].sort();
      if (!rows.length) continue;
      datasets += 1;
      let previousF = 0;
      let previousD = 0;
      let fell = false;
      let dFell = false;
      for (const asOf of days) {
        const position = MS.supplyPosition({
          moves: rows,
          agreement: AGR,
          unit: UNIT,
          executed: executedAt(Number(asOf.slice(8))),
          basisOf: basis,
          asOf,
        });
        assert.equal(typeof position.referenceF, 'number');
        if (position.referenceF < previousF) {
          fell = true;
          largest = Math.max(largest, previousF - position.referenceF);
        }
        if (position.consumedValue < previousD) {
          dFell = true;
          dLargest = Math.max(dLargest, previousD - position.consumedValue);
        }
        previousF = position.referenceF;
        previousD = position.consumedValue;
      }
      if (fell) falls += 1;
      if (dFell) dFalls += 1;
    }
    return { datasets, returns, elsewhere, Ffalls: falls, FlargestFall: largest, Dfalls: dFalls, DlargestFall: dLargest };
  }

  let datasets = 0;
  let dFalls = 0;
  let dLargest = 0;
  let fFalls = 0;
  let blindFalls = 0;
  for (const seed of [5, 6, 7]) {
    const placed = history(seed, false);
    const blind = history(seed, true);
    datasets += placed.datasets;
    dFalls += placed.Dfalls;
    dLargest = Math.max(dLargest, placed.DlargestFall);
    fFalls += placed.Ffalls;
    blindFalls += blind.Ffalls;
    console.log(
      'U1d seed ' +
        seed +
        ' datasets ' +
        placed.datasets +
        ' returns ' +
        placed.returns +
        ' placedElsewhere ' +
        placed.elsewhere +
        ' F falls ' +
        placed.Ffalls +
        ' D falls ' +
        placed.Dfalls +
        ' largest D fall ' +
        placed.DlargestFall +
        '; blind F falls ' +
        blind.Ffalls,
    );
  }
  console.log('U1d largest D fall ' + dLargest + ' in ' + dFalls + ' of ' + datasets + ' datasets; blind F falls ' + blindFalls);
  assert.equal(fFalls, 0);
  assert.ok(blindFalls >= 1);
});

test('U22 frozen worlds D4 and D3 match, and seeded reversals report abs(d) with no hard bound', () => {
  function world(spec, purchases, E, asOf) {
    const basis = {};
    for (const row of purchases) basis[row[0]] = { A0: row[1], N0: row[2] };
    const moves = spec.map(row => ({
      id: row[0],
      move: row[1],
      purchaseId: row[2],
      qty: row[3],
      value: row[4],
      txnDate: row[5],
      agreementId: 'ag',
      partyId: 'party',
      projectId: 'job',
      unit: UNIT,
      createdAtServer: row[6],
      createdAtDevice: row[6],
    }));
    const got = MS.supplyPosition({ moves, agreement: AGR, unit: UNIT, executed: E, basisOf: basis, asOf });
    const replay = MS.replayQueue(MS.liveMoves(moves, { agreementId: 'ag', unit: UNIT, asOf }));
    const figures = MS.consumption(replay.lots, E, basis);
    return { got, figures, replay };
  }
  const d4 = world(
    [
      ['m00', 'supply', 'p0', 85, 10056, '2026-01-02', 1000],
      ['m01', 'return', 'p0', 22, 2602, '2026-01-04', 1001],
      ['m02', 'supply', 'p3', 93, 55027, '2026-01-08', 1002],
      ['m03', 'supply', 'p1', 39, 93919, '2026-01-10', 1003],
      ['m04', 'supply', 'p3', 35, 20709, '2026-01-11', 1004],
      ['m05', 'supply', 'p1', 27, 65022, '2026-01-14', 1005],
      ['m06', 'supply', 'p1', 82, 197472, '2026-01-16', 1006],
    ],
    [
      ['p0', 58797, 497],
      ['p1', 447923, 186],
      ['p2', 219424, 417],
      ['p3', 186972, 316],
    ],
    337,
    '2026-01-16',
  );
  assert.equal(d4.figures.Qnet, 339);
  assert.equal(d4.figures.C, 337);
  assert.equal(d4.figures.D, 434787);
  assert.equal(d4.figures.F, 434783);
  assert.equal(d4.figures.d, 4);
  assert.equal(d4.figures.roundLineExceeded, true);
  assert.equal(d4.figures.Vnet, 439603);
  assert.equal(d4.figures.atContractorValue, 4816);
  assert.equal(d4.figures.atContractorQty, 2);
  assert.equal(d4.figures.excessQty, 0);
  assert.deepEqual(d4.replay.unplaced, []);
  assert.equal(d4.replay.negativeValueLots, 0);
  assert.equal(d4.got.consumedValue, 434787);
  assert.equal(d4.got.referenceF, 434783);
  assert.equal(d4.got.roundingDiff, 4);
  const d3 = world(
    [
      ['m00', 'supply', 'p3', 40, 597, '2026-01-03', 1000],
      ['m01', 'return', 'p3', 15, 225, '2026-01-03', 1001],
      ['m02', 'supply', 'p2', 91, 23550, '2026-01-04', 1002],
      ['m03', 'return', 'p2', 5, 1294, '2026-01-06', 1003],
      ['m04', 'supply', 'p3', 81, 1211, '2026-01-06', 1004],
      ['m05', 'supply', 'p1', 3, 2040, '2026-01-09', 1005],
    ],
    [
      ['p0', 32649, 93],
      ['p1', 433050, 637],
      ['p2', 112317, 434],
      ['p3', 10283, 688],
    ],
    109,
    '2026-01-11',
  );
  assert.equal(d3.figures.Qnet, 195);
  assert.equal(d3.figures.C, 109);
  assert.equal(d3.figures.D, 22110);
  assert.equal(d3.figures.F, 22113);
  assert.equal(d3.figures.d, -3);
  assert.equal(d3.figures.roundLineExceeded, true);
  assert.equal(d3.figures.Vnet, 25879);
  assert.equal(d3.figures.atContractorValue, 3769);
  assert.equal(d3.figures.atContractorQty, 86);
  assert.equal(d3.figures.excessQty, 0);
  assert.deepEqual(d3.replay.unplaced, []);
  assert.equal(d3.replay.negativeValueLots, 0);
  let maxAbs = 0;
  let sawTwo = false;
  const rng = mulberry32(114213);
  for (let n = 0; n < 400; n++) {
    const count = 2 + Math.floor(rng() * 2);
    const basis = {};
    const out = {};
    for (let i = 0; i < count; i++) {
      basis['p' + i] = { A0: Math.floor(rng() * 80000), N0: 15 + Math.floor(rng() * 40) };
      out['p' + i] = 0;
    }
    const planned = [];
    for (let k = 0; k < 7; k++) {
      planned.push({
        pid: 'p' + Math.floor(rng() * count),
        day: '2026-07-' + String(1 + Math.floor(rng() * 20)).padStart(2, '0'),
        q: 1 + Math.floor(rng() * 8),
      });
    }
    const order = planned.map((_, index) => index);
    for (let i = order.length - 1; i > 0; i--) {
      const j = Math.floor(rng() * (i + 1));
      const tmp = order[i];
      order[i] = order[j];
      order[j] = tmp;
    }
    const rows = [];
    let stamp = 10;
    for (const index of order) {
      const ev = planned[index];
      const room = basis[ev.pid].N0 - out[ev.pid];
      if (room < 1) continue;
      const q = Math.min(ev.q, room);
      const priced = MS.previewValue(out[ev.pid], q, basis[ev.pid].A0, basis[ev.pid].N0);
      if (priced.errors.length) continue;
      rows.push(
        move({
          id: 'u22-' + n + '-' + stamp,
          move: 'supply',
          purchaseId: ev.pid,
          qty: q,
          value: priced.value,
          txnDate: ev.day,
          createdAtServer: stamp,
          createdAtDevice: stamp,
        }),
      );
      out[ev.pid] += q;
      stamp += 1;
      if (rng() < 0.45 && out[ev.pid] > 1) {
        const rq = 1 + Math.floor(rng() * Math.min(3, out[ev.pid]));
        const back = MS.returnValue(out[ev.pid], rq, basis[ev.pid].A0, basis[ev.pid].N0);
        rows.push(
          move({
            id: 'u22r-' + n + '-' + stamp,
            move: 'return',
            purchaseId: ev.pid,
            qty: rq,
            value: back.value,
            txnDate: ev.day,
            createdAtServer: stamp + 50,
            createdAtDevice: stamp + 50,
          }),
        );
        out[ev.pid] -= rq;
        stamp += 1;
      }
    }
    if (rows.length && rng() < 0.7) {
      const orig = rows[Math.floor(rng() * rows.length)];
      rows.push(Object.assign({}, orig, { id: 'rev_' + orig.id, reversesId: orig.id, createdAtServer: stamp }));
    }
    let Q = 0;
    for (const key of Object.keys(out)) Q += out[key];
    const E = Math.floor(rng() * (Q + 1));
    const live = MS.liveMoves(rows, { agreementId: 'ag', unit: UNIT });
    const replay = MS.replayQueue(live);
    const figures = MS.consumption(replay.lots, E, basis);
    if (figures.F === null) continue;
    let indep = 0;
    let left = Math.min(E, figures.Qnet);
    const k = {};
    let indepD = 0;
    for (const lot of replay.lots) {
      if (left <= 0) break;
      const c = Math.min(lot.qty, left);
      indepD += c === lot.qty ? lot.value : halfUpRef(c, lot.value, lot.qty);
      k[lot.purchaseId] = (k[lot.purchaseId] || 0) + c;
      left -= c;
    }
    for (const id of Object.keys(k)) indep += h0ref(k[id], basis[id].A0, basis[id].N0);
    assert.equal(figures.F, indep);
    assert.equal(figures.D, indepD);
    assert.equal(figures.D + figures.atContractorValue, figures.Vnet);
    assert.equal(figures.roundLineExceeded, Math.abs(figures.d) > 2);
    if (Math.abs(figures.d) > maxAbs) maxAbs = Math.abs(figures.d);
    if (Math.abs(figures.d) === 2) sawTwo = true;
  }
  console.log('U22 max abs(d) ' + maxAbs);
  assert.equal(sawTwo, true);
});

test('every function leaves a frozen input untouched and bad numbers do not throw', () => {
  const purchase = freeze({ entryType: 'materials', qty: 10, amount: 100, returnQty: 2, description: 'x' });
  const moves = freeze([
    move({ id: 'pure', purchaseId: 'p', qty: 4, value: 40, txnDate: '2026-01-01', createdAtServer: 1, createdAtDevice: 1 }),
  ]);
  const basis = freeze({ p: { A0: 100, N0: 10 } });
  const before = JSON.stringify({ purchase, moves, basis });
  MS.purchaseBasis(purchase);
  MS.H0(4, 100, 10);
  MS.previewValue(0, 4, 100, 10);
  MS.returnValue(4, 1, 100, 10);
  MS.liveMoves(moves, { agreementId: 'ag', unit: UNIT });
  MS.compareMoves(moves[0], moves[0]);
  MS.replayQueue(moves);
  MS.executedQty([], Accounts.rowIndex([], {}), AGR);
  MS.consumption(MS.replayQueue(moves).lots, 1, basis);
  MS.supplyPosition({ moves, agreement: AGR, unit: UNIT, executed: 1, basisOf: basis });
  MS.attributeReturn({ moves, agreementId: 'ag', unit: UNIT, E: 0, q: 1, basisOf: basis, enteredPurchaseId: 'p' });
  assert.equal(JSON.stringify({ purchase, moves, basis }), before);
  const bad = [NaN, Infinity, -Infinity, -1, 1.5, 1e20, 0];
  for (const value of bad) {
    assert.doesNotThrow(() => MS.H0(value, value, value));
    assert.doesNotThrow(() => MS.previewValue(value, value, value, value));
    assert.doesNotThrow(() => MS.returnValue(value, value, value, value));
    assert.doesNotThrow(() => MS.consumption([{ id: 'z', purchaseId: 'p', txnDate: '2026-01-01', qty: value, value }], value, basis));
    assert.doesNotThrow(() => MS.replayQueue([move({ qty: value, value })]));
    assert.doesNotThrow(() => MS.supplyPosition({ moves: [], agreement: AGR, unit: UNIT, executed: value, basisOf: basis }));
    assert.doesNotThrow(() =>
      MS.attributeReturn({ moves: [], agreementId: 'ag', unit: UNIT, E: value, q: value, basisOf: basis }),
    );
    assert.doesNotThrow(() => MS.executedQty(/** @type {any} */ ([value]), Accounts.rowIndex([], {}), AGR, /** @type {any} */ (value)));
    assert.doesNotThrow(() => MS.liveMoves(/** @type {any} */ ([value]), { agreementId: 'ag', unit: UNIT }));
  }
});

// the slice that adds the script tag must edit this guard in the same change
test('CS1 material-supply is named only in the module, sw.js and the S5 callers', () => {
  const needle = /material-supply|MaterialSupply/;
  const dir = path.join(ROOT, 'public');
  const names = fs.readdirSync(dir).filter(name => fs.statSync(path.join(dir, name)).isFile());
  const hits = [];
  for (const name of names) {
    const text = fs.readFileSync(path.join(dir, name), 'utf8');
    if (needle.test(text)) hits.push(name);
  }
  hits.sort();
  assert.deepEqual(hits, [
    'accounts-correct.js',
    'accounts-payment.js',
    'accounts-statement.js',
    'accounts-view.js',
    'accounts.js',
    'firebase-client.js',
    'index.html',
    'material-supply.js',
    'render.js',
    'sw.js',
  ]);
  const index = fs.readFileSync(path.join(dir, 'index.html'), 'utf8');
  const tags = index.match(/<script src="material-supply\.js"><\/script>/g) || [];
  assert.equal(tags.length, 1);
  const sw = fs.readFileSync(path.join(dir, 'sw.js'), 'utf8');
  assert.equal(sw.split("'./material-supply.js'").length - 1, 1);
  assert.equal(sw.split("'/material-supply.js'").length - 1, 1);
});

test('CS2 the module holds no flag, no waste constant, no clock and no version literal', () => {
  const src = fs.readFileSync(path.join(ROOT, 'public/material-supply.js'), 'utf8');
  for (const word of ['SUPPLY_ON', 'WASTE_PCT', 'aj-p0-v', 'Intl', 'timeZone', 'Math.random', 'localStorage', 'fetch(']) {
    assert.equal(src.includes(word), false, word);
  }
  for (const word of ['Date', 'document', 'window']) {
    assert.equal(new RegExp('\\b' + word + '\\b').test(src), false, word);
  }
  assert.equal(Ledger.SUPPLY_ON, false);
  assert.equal(src.split('const ROUND_LINE').length - 1, 1);
  assert.equal(MS.ROUND_LINE, 2);
  assert.equal(MS.MAX_AMOUNT, Ledger.MAX_AMOUNT_IQD);
  assert.equal(MS.MAX_QTY, 100000000);
});
