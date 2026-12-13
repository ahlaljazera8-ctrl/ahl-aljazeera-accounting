const test = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const returnsOn = require('./helpers/ledger-returns-on.js');
const Ledger = require('../public/ledger.js');
const Accounts = require('../public/accounts.js');
const Sync = require('../public/sync.js');
const ProjectExport = require('../public/project-export.js');

const START = /** @type {string} */ (Accounts.CONTRACTOR_COST_START);
const USER = { role: 'owner', active: true, uid: 'owner' };
const KEYS = new Set([
  'approved', 'rejected', 'reversed', 'pending', 'unreviewed', 'unsent', 'overRefund', 'overDeduct', 'sent',
  'entryReversal', 'entryReversed', 'revMarker', 'rejMarker', 'revwMarker', 'supNew', 'supReplaced', 'preStart',
  'dateServer', 'datePhone',
]);
const ROW_FIELDS = [
  'source', 'id', 'date', 'dateSource', 'projectId', 'projectName', 'person', 'contract', 'contractLink', 'typeKey',
  'qty', 'amount', 'signedAmount', 'dueEffect', 'bucket', 'description', 'isReversal', 'reversesId', 'reversedById',
  'statusKeys', 'enteredBy', 'enteredAt', 'linkedId', 'custodyForemanId', 'custodyForeman', 'agreementMethod',
];

/**
 * @param {Record<string, unknown>} fields
 * @returns {FoldDoc}
 */
function txn(fields) {
  return /** @type {FoldDoc} */ (/** @type {unknown} */ (Object.assign({
    projectId: 'p1',
    partyId: 'partyA',
    currency: 'IQD',
    ledger: 'labor',
    kind: 'body',
    txnDate: '2026-11-28',
  }, fields)));
}

/**
 * @param {Record<string, unknown>} fields
 * @returns {LedgerEntry}
 */
function entry(fields) {
  return /** @type {LedgerEntry} */ (/** @type {unknown} */ (Object.assign({
    projectId: 'p1',
    direction: 'expense',
    entryType: 'expense',
    currency: 'IQD',
    entryDate: '2026-11-28',
    amount: 0,
    isReversal: false,
  }, fields)));
}

/**
 * @param {Partial<ProjectExportInput>} [extra]
 * @returns {ProjectExportInput}
 */
function goldenInput(extra) {
  const entries = [
    entry({ id: 'inc1', direction: 'income', entryType: 'clientPayment', amount: 1000000, partyName: 'Client' }),
    entry({ id: 'exp1', entryType: 'materials', amount: 100000, partyName: 'Supplier' }),
    entry({ id: 'exp2', amount: 50000, partyName: 'Supplier' }),
    entry({ id: 'erev', amount: 50000, isReversal: true, reversesEntryId: 'exp2', partyName: 'Supplier' }),
    entry({ id: 'refusedE', amount: 999, partyName: 'Supplier' }),
    entry({ id: 'unsentE', amount: 7000, partyName: 'Supplier' }),
    entry({ id: 'cust1', amount: 3000, foremanId: 'f1', partyName: 'Crew' }),
    entry({ id: 'cust2', amount: 4000, foremanId: 'f2', partyName: 'Crew' }),
    entry({ id: 'seed-1', amount: 111, partyName: 'Supplier' }),
    entry({ id: 'oldpay', amount: 2000, entryType: 'subcontractor', subcontractId: 'card1', partyName: 'Old' }),
    entry({ id: 'otherE', projectId: 'p2', amount: 8000, partyName: 'Other' }),
  ];
  const accountTxns = [
    txn({ id: 'payA', purpose: 'payLabor', amount: 10000 }),
    txn({ id: 'advA', purpose: 'advanceLabor', amount: 8000 }),
    txn({ id: 'retA', purpose: 'returnAdvance', amount: 2000, targetId: 'advA' }),
    txn({ id: 'refA', purpose: 'refundLabor', amount: 1500, targetId: 'payA' }),
    txn({ id: 'qtyA', purpose: 'laborQty', agreementId: 'ag1', qty: 4 }),
    txn({ id: 'apprA', purpose: 'approveLabor', kind: 'appr', targetId: 'qtyA', amount: 100000, agreementId: 'ag1' }),
    txn({ id: 'qtyEarly', purpose: 'laborQty', agreementId: 'ag1' }),
    txn({ id: 'apprEarly', purpose: 'approveLabor', kind: 'appr', targetId: 'qtyEarly', amount: 25000, txnDate: '2026-11-20', agreementId: 'ag1' }),
    txn({ id: 'dedA', purpose: 'deduct', targetId: 'apprA', amount: 5000, txnDate: '2026-11-30' }),
    txn({ id: 'adA', purpose: 'approveDeduct', kind: 'appr', targetId: 'dedA', txnDate: undefined }),
    txn({ id: 'dedOpen', purpose: 'deduct', targetId: 'apprA', amount: 900, txnDate: '2026-11-30' }),
    txn({ id: 'qtyRej', purpose: 'laborQty', agreementId: 'ag1' }),
    txn({ id: 'rej_qtyRej', kind: 'rej', targetId: 'qtyRej', projectId: undefined, txnDate: undefined }),
    txn({ id: 'payRev', purpose: 'payLabor', amount: 6000 }),
    txn({ id: 'rev_payRev', kind: 'rev', purpose: 'payLabor', reversesId: 'payRev', amount: 6000, txnDate: undefined }),
    txn({ id: 'qtyOld', purpose: 'laborQty', agreementId: 'ag1' }),
    txn({ id: 'sup_qtyOld', kind: 'sup', purpose: 'laborQty', supersedesId: 'qtyOld', agreementId: 'ag1', qty: 9 }),
    txn({ id: 'apprSup', purpose: 'approveLabor', kind: 'appr', targetId: 'sup_qtyOld', amount: 12000, agreementId: 'ag1' }),
    txn({ id: 'revw_payA', kind: 'revw', purpose: 'payLabor', targetId: 'payA' }),
    txn({ id: 'qtyUsd', purpose: 'laborQty', agreementId: 'ag1', partyId: 'partyU', currency: 'USD' }),
    txn({ id: 'apprUsd', purpose: 'approveLabor', kind: 'appr', targetId: 'qtyUsd', amount: 999, agreementId: 'ag1', partyId: 'partyU', currency: 'USD' }),
    txn({ id: 'payRefused', purpose: 'payLabor', amount: 777 }),
    txn({ id: 'seed-pay', purpose: 'payLabor', amount: 50 }),
    txn({ id: 'otherPay', purpose: 'payLabor', projectId: 'p2', amount: 4000 }),
    txn({ id: 'mA', purpose: 'laborQty', partyId: 'partyS', agreementId: 'ag2' }),
    txn({ id: 'appr_mA', purpose: 'approveLabor', kind: 'appr', targetId: 'mA', amount: 100000, partyId: 'partyS', agreementId: 'ag2' }),
    txn({ id: 'advS', purpose: 'advanceLabor', amount: 40000, partyId: 'partyS' }),
    txn({ id: 'stl_mA_1', kind: 'stl', purpose: 'settle', targetId: 'mA', settlesId: 'advS', amount: 40000, partyId: 'partyS' }),
  ];
  return /** @type {ProjectExportInput} */ (Object.assign({
    user: USER,
    projectId: 'p1',
    projects: [{ id: 'p1', name: 'School' }, { id: 'p2', name: 'Other' }],
    entries,
    accountTxns,
    agreements: [
      { id: 'ag1', projectId: 'p1', partyId: 'partyA', method: 'lump', description: 'North wall', lumpAmount: 900000 },
      { id: 'ag2', projectId: 'p1', partyId: 'partyS', method: 'daily', description: '', dayRate: 15000 },
      { id: 'rev_ag2', projectId: 'p1', partyId: 'partyS', method: 'daily', description: '', reversesId: 'ag2', dayRate: 15000 },
    ],
    parties: [
      { id: 'partyA', name: 'Diyaa' },
      { id: 'partyS', name: 'Karim' },
      { id: 'partyU', name: 'Noor' },
    ],
    foremen: [
      { id: 'f1', name: 'Sami', projectId: 'p1' },
      { id: 'f2', name: 'Nabil', projectId: 'p2' },
      { id: 'f3', name: 'Hadi', projectId: 'p1' },
      { id: 'f4', name: 'Zaid', projectId: 'p2' },
    ],
    foremanMoves: [{ id: 'mv1', foremanId: 'f1', kind: 'advance', amount: 10000 }],
    syncErrors: { refusedE: 'refused', payRefused: 'refused' },
    outbox: ['unsentE'],
    start: START,
    contractValue: 12345,
    legacyCards: [{ id: 'card1', name: 'Old gate', agreed: 40000, paid: 2000, remaining: 38000 }],
  }, extra));
}

/**
 * @param {ProjectExportInput} input
 * @returns {ProjectExport}
 */
function build(input) {
  const built = ProjectExport.buildProjectExport(input);
  if (!built) throw new Error('expected a project export');
  return built;
}

/**
 * @param {ProjectExportRow[]} rows
 * @param {string} id
 * @returns {ProjectExportRow}
 */
function rowBy(rows, id) {
  const found = rows.find(row => row.id === id);
  if (!found) throw new Error(id);
  return found;
}

test('golden reconciliation: rows sum to the summary and the screen', () => {
  assert.equal(Sync.isSeed({ id: 'seed-1' }), true);
  const input = goldenInput();
  const built = build(input);
  const rows = built.rows;
  const summary = built.summary;
  const counted = Ledger.countedEntries(input.entries, input.syncErrors).filter(item => item.projectId === 'p1');
  assert.equal(summary.received, Ledger.projectSummary(input.user, counted).received);
  assert.equal(summary.spent, Accounts.projectCost('p1', Ledger.totals(counted).spent, input.accountTxns, input.syncErrors, START));
  assert.equal(summary.due, Accounts.projectDue('p1', input.accountTxns, input.syncErrors, START));
  assert.equal(summary.totalCost, summary.spent + summary.due);
  assert.equal(summary.profit, summary.received - summary.totalCost);
  assert.equal(summary.checks.receivedRows, summary.received);
  assert.equal(summary.checks.spentRows, summary.spent);
  assert.equal(summary.checks.dueRows, summary.due);
  assert.equal(summary.checks.ok, true);
  assert.equal(summary.contractValue, 12345);
  assert.equal(summary.start, START);

  const matched = build(goldenInput({ screen: { received: summary.received, spent: summary.spent, due: summary.due } }));
  assert.equal(matched.summary.checks.ok, true);
  const missed = build(goldenInput({ screen: { received: summary.received, spent: summary.spent + 1, due: summary.due } }));
  assert.equal(missed.summary.checks.ok, false);

  for (const row of rows) {
    for (const field of ROW_FIELDS) assert.equal(Object.prototype.hasOwnProperty.call(row, field), true, row.id + ' ' + field);
    if (row.bucket === 'none') assert.equal(row.signedAmount, 0, row.id);
    for (const key of row.statusKeys) assert.equal(KEYS.has(key), true, key);
    assert.equal(row.statusKeys.includes('sent') && row.statusKeys.includes('unsent'), false, row.id);
  }
  for (const row of rows.filter(item => item.source === 'agreement' || item.source === 'legacyContract')) {
    assert.equal(row.signedAmount, 0);
    assert.equal(row.dueEffect, 0);
    assert.equal(row.bucket, 'none');
  }

  const refund = rowBy(rows, 'refA');
  assert.equal(refund.signedAmount, -1500);
  assert.equal(refund.dueEffect, 1500);
  const deduct = rowBy(rows, 'dedA');
  assert.equal(deduct.signedAmount, 0);
  assert.equal(deduct.dueEffect, -5000);
  const approval = rowBy(rows, 'adA');
  assert.equal(approval.signedAmount, 0);
  assert.equal(approval.dueEffect, 0);
  const settle = rowBy(rows, 'stl_mA_1');
  assert.equal(settle.signedAmount, 0);
  assert.equal(settle.dueEffect, 0);
  assert.equal(settle.bucket, 'none');

  const sent = rowBy(rows, 'inc1');
  assert.equal(sent.statusKeys.includes('sent'), true);
  assert.equal(sent.statusKeys.includes('unsent'), false);
  const unsent = rowBy(rows, 'unsentE');
  assert.equal(unsent.statusKeys.includes('unsent'), true);
  assert.equal(unsent.statusKeys.includes('sent'), false);

  const partyS = summary.people.find(person => person.partyId === 'partyS');
  assert.ok(partyS);
  const settleBalances = Accounts.balances(input.accountTxns, { partyId: 'partyS', projectId: 'p1', syncErrors: input.syncErrors });
  assert.equal(partyS.net, 60000);
  assert.equal(partyS.openAdvances, 0);
  assert.equal(settleBalances.payableGross, 60000);
  const withoutSettle = input.accountTxns.filter(item => item.id !== 'stl_mA_1');
  assert.equal(Accounts.projectCost('p1', Ledger.totals(counted).spent, withoutSettle, input.syncErrors, START), summary.spent);
  assert.equal(Accounts.projectDue('p1', withoutSettle, input.syncErrors, START), summary.due);
  assert.equal(Accounts.balances(withoutSettle, { partyId: 'partyS', projectId: 'p1', syncErrors: input.syncErrors }).net, partyS.net);
  assert.equal(Accounts.balances(withoutSettle, { partyId: 'partyS', projectId: 'p1', syncErrors: input.syncErrors }).openAdvances, 40000);

  let basis = 0;
  for (const person of summary.people) {
    const bal = Accounts.balances(input.accountTxns, { partyId: person.partyId, projectId: 'p1', syncErrors: input.syncErrors });
    assert.equal(person.net, bal.net, person.partyId);
    assert.equal(person.net, person.approvedLabor - person.payments - person.advancesPaid + person.cashReturned + person.refunds - person.deductions);
    basis += person.projectBasis;
  }
  assert.equal(basis, summary.due);
  assert.equal(summary.peopleBasisSum, summary.due);
  assert.equal(summary.balanceDiff, 25000);
  const noEarly = input.accountTxns.filter(item => item.id !== 'apprEarly' && item.id !== 'qtyEarly');
  const flat = build(goldenInput({ accountTxns: noEarly }));
  assert.equal(flat.summary.balanceDiff, 0);

  const usd = rowBy(rows, 'apprUsd');
  assert.equal(usd.signedAmount, 0);
  assert.equal(usd.dueEffect, 0);
  const noUsd = input.accountTxns.filter(item => item.currency !== 'USD');
  const withUsd = Accounts.balances(input.accountTxns, { partyId: 'partyU', projectId: 'p1', syncErrors: input.syncErrors });
  const usdGone = Accounts.balances(noUsd, { partyId: 'partyU', projectId: 'p1', syncErrors: input.syncErrors });
  assert.equal(withUsd.net, usdGone.net);
  assert.equal(Accounts.projectDue('p1', noUsd, input.syncErrors, START), summary.due);

  assert.equal(summary.refusedEntries, 1);
  assert.equal(summary.refusedContractDocs, 1);
  assert.equal(rows.some(item => item.id === 'refusedE' || item.id === 'payRefused'), false);
  const rejected = rowBy(rows, 'rej_qtyRej');
  assert.equal(rejected.reversesId, 'qtyRej');
  assert.equal(rows.some(item => item.id === 'seed-1'), true);
  assert.equal(rows.some(item => item.id === 'seed-pay'), true);
  assert.equal(rows.some(item => item.projectId === 'p2' || item.id === 'otherE' || item.id === 'otherPay'), false);

  const f1 = Ledger.foremanBalance('f1', input.foremanMoves, input.entries, input.syncErrors);
  const listed1 = summary.foremen.find(item => item.foremanId === 'f1');
  assert.ok(listed1);
  assert.equal(listed1.remaining, f1.remaining);
  assert.equal(listed1.owedToForeman, f1.owedToForeman);
  assert.equal(listed1.spentHere, 3000);
  assert.equal(listed1.otherProject, false);
  const listed2 = summary.foremen.find(item => item.foremanId === 'f2');
  assert.ok(listed2);
  assert.equal(listed2.spentHere, 4000);
  assert.equal(rows.some(item => item.source === 'entry' && item.id === 'mv1'), false);

  assert.equal(rowBy(rows, 'ag1').contract, 'North wall');
  assert.equal(rowBy(rows, 'ag2').contract, 'Karim · باليوم');
  for (const id of ['payA', 'advA', 'retA', 'refA', 'payRev', 'rev_payRev', 'revw_payA']) {
    const cash = rowBy(rows, id);
    assert.equal(cash.contract, '', id);
    assert.equal(cash.contractLink, 'none', id);
  }
});

test('Diyaa daily contract: in rows and spent, absent from Ledger.toCSV', () => {
  const projects = [{ id: 'p1', name: 'School' }];
  const plain = entry({
    id: 'e-plain',
    amount: 10,
    description: 'nails',
    partyName: 'Shop',
    reversesEntryId: '',
    reversalReason: '',
    createdBy: 'owner',
    createdByName: 'Ameer',
    createdAtDevice: 0,
    deviceId: 'dev',
  });
  const header = Ledger.CSV_COLS.join(',');
  const line = 'e-plain,p1,School,2026-11-28,expense,expense,10,10,IQD,nails,Shop,false,,,owner,Ameer,0,dev';
  const csv = Ledger.toCSV([plain], projects);
  assert.equal(csv, '\uFEFF' + header + '\r\n' + line + '\r\n');
  assert.equal(csv.includes('500000'), false);
  for (const purpose of ['payLabor', 'advanceLabor']) {
    const built = build(goldenInput({
      entries: [plain],
      accountTxns: [txn({ id: 'diyaa', purpose, amount: 500000, txnDate: '2026-11-28', partyId: 'partyA' })],
      agreements: [],
      foremanMoves: [],
      syncErrors: {},
      outbox: [],
      legacyCards: [],
    }));
    const row = rowBy(built.rows, 'diyaa');
    assert.equal(row.signedAmount, 500000);
    assert.equal(row.bucket, 'spent');
    assert.equal(built.summary.spent, 500000 + 10);
    assert.equal(Ledger.toCSV([plain], projects).includes('500000'), false);
  }
});

test('reversal and reject: markers and dead originals are 0', () => {
  const input = goldenInput();
  const markerDoc = input.accountTxns.find(row => row.id === 'rej_qtyRej');
  assert.ok(markerDoc);
  delete markerDoc.partyId;
  const built = build(input);
  const original = rowBy(built.rows, 'payRev');
  const marker = rowBy(built.rows, 'rev_payRev');
  assert.equal(original.signedAmount, 0);
  assert.equal(original.dueEffect, 0);
  assert.equal(original.reversedById, 'rev_payRev');
  assert.equal(marker.signedAmount, 0);
  assert.equal(marker.dueEffect, 0);
  assert.equal(marker.isReversal, true);
  assert.equal(marker.reversesId, 'payRev');
  assert.equal(marker.statusKeys.includes('revMarker'), true);
  const entryOriginal = rowBy(built.rows, 'exp2');
  const entryMarker = rowBy(built.rows, 'erev');
  assert.equal(entryOriginal.signedAmount + entryMarker.signedAmount, 0);
  assert.equal(entryMarker.statusKeys.includes('entryReversal'), true);
  assert.equal(entryOriginal.statusKeys.includes('entryReversed'), true);
  assert.equal(rowBy(built.rows, 'qtyRej').signedAmount, 0);
  assert.equal(rowBy(built.rows, 'qtyRej').dueEffect, 0);
  const rejected = rowBy(built.rows, 'rej_qtyRej');
  const target = rowBy(built.rows, 'qtyRej');
  assert.equal(rejected.person, target.person);
  assert.equal(rejected.typeKey, target.typeKey);
  assert.equal(target.typeKey, 'laborQty');
});

test('permissions: site user, inactive owner, missing project → null', () => {
  const input = goldenInput();
  assert.equal(ProjectExport.buildProjectExport(Object.assign({}, input, { user: { role: 'site', active: true, uid: 'site' } })), null);
  assert.equal(ProjectExport.buildProjectExport(Object.assign({}, input, { user: { role: 'owner', active: false, uid: 'owner' } })), null);
  assert.equal(ProjectExport.buildProjectExport(Object.assign({}, input, { projectId: 'missing' })), null);
  assert.ok(ProjectExport.buildProjectExport(input));
});

test('determinism: shuffled input gives identical output', () => {
  const input = goldenInput();
  const first = build(input);
  const reversed = goldenInput();
  reversed.entries = input.entries.slice().reverse();
  reversed.accountTxns = input.accountTxns.slice().reverse();
  reversed.agreements = input.agreements.slice().reverse();
  reversed.parties = input.parties.slice().reverse();
  reversed.foremen = input.foremen.slice().reverse();
  reversed.foremanMoves = input.foremanMoves.slice().reverse();
  reversed.projects = input.projects.slice().reverse();
  reversed.legacyCards = input.legacyCards.slice().reverse();
  reversed.outbox = input.outbox.slice().reverse();
  assert.deepEqual(build(reversed), first);
});

test('filled and empty dates never change dueEffect', () => {
  const server = Date.parse('2026-11-28T09:00:00.000Z');
  const day = Ledger.baghdadStamp(server).slice(0, 10);
  const built = build(goldenInput({
    entries: [],
    accountTxns: [
      txn({ id: 'qty', purpose: 'laborQty', agreementId: 'ag1' }),
      txn({ id: 'appr', purpose: 'approveLabor', kind: 'appr', targetId: 'qty', amount: 80000, txnDate: null, createdAtServer: server }),
      txn({ id: 'ded', purpose: 'deduct', targetId: 'appr', amount: 1000, txnDate: 'bad-date', createdAtServer: server }),
      txn({ id: 'pay', purpose: 'payLabor', amount: 10 }),
      txn({ id: 'rev_pay', kind: 'rev', purpose: 'payLabor', reversesId: 'pay', amount: 10, txnDate: null, createdAtServer: null, createdAtDevice: null }),
    ],
    agreements: [],
    foremanMoves: [],
    syncErrors: {},
    outbox: ['rev_pay'],
    legacyCards: [],
  }));
  for (const id of ['appr', 'ded']) {
    const row = rowBy(built.rows, id);
    assert.equal(row.date, day, id);
    assert.equal(row.dateSource, 'server', id);
    assert.equal(row.dueEffect, 0, id);
    assert.equal(row.statusKeys.includes('preStart'), true, id);
    assert.equal(row.statusKeys.includes('dateServer'), true, id);
  }
  const marker = rowBy(built.rows, 'rev_pay');
  assert.equal(marker.date, '');
  assert.equal(marker.dateSource, 'none');
  assert.deepEqual(marker.statusKeys, ['revMarker', 'unsent']);
  const phone = Date.parse('2026-11-20T09:00:00.000Z');
  const phoneDay = Ledger.baghdadStamp(phone).slice(0, 10);
  const both = build(goldenInput({
    entries: [],
    accountTxns: [
      txn({ id: 'bothTimes', purpose: 'laborQty', txnDate: null, createdAtServer: server, createdAtDevice: phone }),
    ],
    agreements: [],
    foremanMoves: [],
    syncErrors: {},
    outbox: [],
    legacyCards: [],
  }));
  const stamped = rowBy(both.rows, 'bothTimes');
  assert.notEqual(phoneDay, day);
  assert.equal(stamped.date, day);
  assert.equal(stamped.dateSource, 'server');
  assert.equal(stamped.statusKeys.includes('dateServer'), true);
  assert.equal(stamped.statusKeys.includes('datePhone'), false);
});

test('columns T and U, status keys for rej_/revw_/sup_ and the replaced row', () => {
  const built = build(goldenInput());
  const rows = built.rows;
  assert.equal(rowBy(rows, 'apprA').linkedId, 'qtyA');
  assert.equal(rowBy(rows, 'dedA').linkedId, 'apprA');
  assert.equal(rowBy(rows, 'adA').linkedId, 'dedA');
  assert.equal(rowBy(rows, 'retA').linkedId, 'advA');
  assert.equal(rowBy(rows, 'refA').linkedId, 'payA');
  assert.equal(rowBy(rows, 'stl_mA_1').linkedId, 'advS');
  assert.equal(rowBy(rows, 'revw_payA').linkedId, 'payA');
  assert.equal(rowBy(rows, 'oldpay').linkedId, 'card1');
  for (const id of ['payA', 'advA', 'qtyA', 'rev_payRev', 'rej_qtyRej', 'sup_qtyOld', 'erev', 'ag1', 'card1']) {
    assert.equal(rowBy(rows, id).linkedId, '', id);
  }
  const custody = rowBy(rows, 'cust1');
  assert.equal(custody.custodyForemanId, 'f1');
  assert.equal(custody.custodyForeman, 'Sami');
  assert.equal(custody.person, 'Crew');
  assert.equal(rowBy(rows, 'payA').custodyForemanId, '');
  assert.equal(rowBy(rows, 'payA').custodyForeman, '');
  assert.equal(rowBy(rows, 'rej_qtyRej').statusKeys.includes('rejMarker'), true);
  assert.equal(rowBy(rows, 'revw_payA').statusKeys.includes('revwMarker'), true);
  const replaced = rowBy(rows, 'qtyOld');
  const newer = rowBy(rows, 'sup_qtyOld');
  assert.equal(replaced.statusKeys.includes('supReplaced'), true);
  assert.equal(replaced.statusKeys.includes('approved'), false);
  assert.equal(newer.statusKeys.includes('supNew'), true);
  assert.equal(newer.statusKeys.includes('approved'), true);
});

test('contract name through the targetId chain; cash family empty', () => {
  const built = build(goldenInput({
    accountTxns: [
      txn({ id: 'qty', purpose: 'laborQty', agreementId: 'ag1' }),
      txn({ id: 'appr', purpose: 'approveLabor', kind: 'appr', targetId: 'qty', amount: 10000, agreementId: 'ag1' }),
      txn({ id: 'ded', purpose: 'deduct', targetId: 'appr', amount: 1000, txnDate: '2026-11-30' }),
      txn({ id: 'ad', purpose: 'approveDeduct', kind: 'appr', targetId: 'ded', txnDate: null }),
      txn({ id: 'rej_qty', kind: 'rej', targetId: 'qty', projectId: undefined, txnDate: null }),
      txn({ id: 'mA', purpose: 'laborQty', partyId: 'partyS', agreementId: 'ag2' }),
      txn({ id: 'appr_mA', purpose: 'approveLabor', kind: 'appr', targetId: 'mA', amount: 10000, partyId: 'partyS', agreementId: 'ag2' }),
      txn({ id: 'adv', purpose: 'advanceLabor', amount: 1000, partyId: 'partyS' }),
      txn({ id: 'stl_mA_1', kind: 'stl', purpose: 'settle', targetId: 'mA', settlesId: 'adv', amount: 1000, partyId: 'partyS' }),
      txn({ id: 'pay', purpose: 'payLabor', amount: 500, agreementId: 'ag1' }),
      txn({ id: 'advCash', purpose: 'advanceLabor', amount: 500, agreementId: 'ag1' }),
      txn({ id: 'ret', purpose: 'returnAdvance', amount: 100, targetId: 'advCash', agreementId: 'ag1' }),
      txn({ id: 'ref', purpose: 'refundLabor', amount: 100, targetId: 'pay', agreementId: 'ag1' }),
      txn({ id: 'rev_pay', kind: 'rev', purpose: 'payLabor', reversesId: 'pay', amount: 500, agreementId: 'ag1', txnDate: null }),
      txn({ id: 'revw_pay', kind: 'revw', purpose: 'payLabor', targetId: 'pay', agreementId: 'ag1' }),
      txn({ id: 'qtyBare', purpose: 'laborQty' }),
      txn({ id: 'apprBare', purpose: 'approveLabor', kind: 'appr', targetId: 'qtyBare', amount: 1000 }),
      txn({ id: 'dedBare', purpose: 'deduct', targetId: 'apprBare', amount: 100, txnDate: '2026-11-30' }),
    ],
  }));
  for (const id of ['ded', 'ad', 'rej_qty', 'stl_mA_1']) {
    const row = rowBy(built.rows, id);
    assert.equal(row.contractLink, 'chain', id);
  }
  assert.equal(rowBy(built.rows, 'ded').contract, 'North wall');
  assert.equal(rowBy(built.rows, 'ad').contract, 'North wall');
  assert.equal(rowBy(built.rows, 'rej_qty').contract, 'North wall');
  assert.equal(rowBy(built.rows, 'stl_mA_1').contract, 'Karim · باليوم');
  assert.equal(rowBy(built.rows, 'dedBare').contract, '');
  assert.equal(rowBy(built.rows, 'dedBare').contractLink, 'none');
  for (const id of ['pay', 'advCash', 'ret', 'ref', 'rev_pay', 'revw_pay']) {
    const row = rowBy(built.rows, id);
    assert.equal(row.contract, '', id);
    assert.equal(row.contractLink, 'none', id);
  }
});

test('refused counts N1/N2 exclude owner-rejected rows and other projects', () => {
  const built = build(goldenInput({
    entries: [
      entry({ id: 'refusedHere', amount: 10 }),
      entry({ id: 'refusedAway', projectId: 'p2', amount: 10 }),
      entry({ id: 'kept', amount: 10 }),
    ],
    accountTxns: [
      txn({ id: 'payRefused', purpose: 'payLabor', amount: 10 }),
      txn({ id: 'qtyTarget', purpose: 'laborQty' }),
      txn({ id: 'rej_qtyTarget', kind: 'rej', targetId: 'qtyTarget', projectId: undefined, txnDate: null }),
      txn({ id: 'qtyOwner', purpose: 'laborQty' }),
      txn({ id: 'rej_qtyOwner', kind: 'rej', targetId: 'qtyOwner', projectId: undefined, txnDate: null }),
    ],
    agreements: [{ id: 'agRefused', projectId: 'p1', partyId: 'partyA', method: 'lump', description: 'Gone', lumpAmount: 1 }],
    syncErrors: {
      refusedHere: 'refused',
      refusedAway: 'refused',
      payRefused: 'refused',
      'rej_qtyTarget': 'refused',
      agRefused: 'refused',
    },
    outbox: [],
    foremanMoves: [],
    legacyCards: [],
  }));
  assert.equal(built.summary.refusedEntries, 1);
  assert.equal(built.summary.refusedContractDocs, 2);
  const owner = rowBy(built.rows, 'qtyOwner');
  assert.equal(owner.statusKeys.includes('rejected'), true);
  assert.equal(built.rows.some(item => item.id === 'rej_qtyOwner'), true);
  for (const id of ['refusedHere', 'refusedAway', 'payRefused', 'rej_qtyTarget', 'agRefused']) {
    assert.equal(built.rows.some(item => item.id === id), false, id);
  }
});

test('people columns satisfy the net formula of accounts.js:865', () => {
  const input = goldenInput();
  const built = build(input);
  assert.ok(built.summary.people.length >= 3);
  for (const person of built.summary.people) {
    const bal = Accounts.balances(input.accountTxns, { partyId: person.partyId, projectId: 'p1', syncErrors: input.syncErrors });
    assert.equal(person.net, person.approvedLabor - person.payments - person.advancesPaid + person.cashReturned + person.refunds - person.deductions);
    assert.equal(person.net, bal.net);
    assert.equal(person.approvedLabor, bal.approvedLabor);
    assert.equal(person.payments, bal.payments);
    assert.equal(person.advancesPaid, bal.advancesPaid);
    assert.equal(person.cashReturned, bal.cashReturned);
    assert.equal(person.refunds, bal.refunds);
    assert.equal(person.deductions, bal.deductions);
    assert.equal(person.openAdvances, bal.openAdvances);
  }
});

test('foremen: other-project foreman with custody spending here is listed', () => {
  const input = goldenInput();
  const built = build(input);
  const away = built.summary.foremen.find(item => item.foremanId === 'f2');
  const home = built.summary.foremen.find(item => item.foremanId === 'f3');
  const gone = built.summary.foremen.find(item => item.foremanId === 'f4');
  assert.ok(away);
  assert.equal(away.otherProject, true);
  assert.equal(away.spentHere, 4000);
  assert.equal(away.name, 'Nabil');
  assert.ok(home);
  assert.equal(home.otherProject, false);
  assert.equal(home.spentHere, 0);
  assert.equal(gone, undefined);
  for (const foreman of built.summary.foremen) assert.equal(Object.prototype.hasOwnProperty.call(foreman, 'advances'), false);
  const netted = build(goldenInput({
    entries: [
      entry({ id: 'cust', amount: 5000, foremanId: 'f9', partyName: 'Crew' }),
      entry({ id: 'custRev', amount: 5000, foremanId: 'f9', isReversal: true, reversesEntryId: 'cust', partyName: 'Crew' }),
    ],
    foremen: [{ id: 'f9', name: 'Twin', projectId: 'p2' }],
    foremanMoves: [],
  }));
  const twin = netted.summary.foremen.find(item => item.foremanId === 'f9');
  assert.ok(twin);
  assert.equal(twin.spentHere, 0);
});
const fs = require('fs');
const path = require('path');
const AccountsView = require('../public/accounts-view.js');

const HEADER = [
  'المصدر', 'الرقم', 'التاريخ', 'اسم المشروع', 'الطرف', 'العقد', 'النوع', 'الكمية', 'المبلغ', 'المبلغ بإشارته', 'أثر المستحق',
  'يحسب في', 'البيان', 'قيد عكسي', 'رقم المعكوس', 'عكسه القيد', 'الحالة', 'أدخله', 'وقت إنشاء القيد', 'مربوط بالسطر', 'من عهدة',
];
const SOURCE_WORD = { entry: 'قيد', contractTxn: 'حركة مقاول', agreement: 'عقد', legacyContract: 'عقد قديم' };
const BUCKET_WORD = { received: 'المقبوض', spent: 'المصروف', none: 'لا يحسب' };
const PURPOSE_WORD = {
  laborQty: 'كمية عمل',
  approveLabor: 'عمل معتمد',
  payLabor: 'مدفوع للعمل',
  refundLabor: 'المُرجَع من الدفعة نقداً',
  advanceLabor: 'السلف المصروفة له',
  returnAdvance: 'المُرجَع من السلف نقداً',
  deduct: 'الخصومات ومرتجعات المواد',
  approveDeduct: 'اعتماد خصم',
  settle: 'تسوية سلفة',
};
const STATUS_TABLE = {
  approved: 'معتمد',
  rejected: 'مرفوض',
  reversed: 'معكوس',
  pending: 'بانتظار الاعتماد',
  unreviewed: 'غير مدقّق',
  unsent: 'لم يُرسل',
  sent: 'مُرسَل',
  overRefund: 'المُرجَع أكبر من الدفعة',
  overDeduct: 'الخصم أكبر من العمل المعتمد',
  entryReversal: 'قيد عكسي',
  entryReversed: 'معكوس',
  revMarker: 'قيد عكسي',
  rejMarker: 'رفض السطر',
  revwMarker: 'تدقيق',
  supNew: 'نسخة جديدة',
  supReplaced: 'انحطت بداله نسخة جديدة',
  preStart: 'قبل بداية حساب الكلفة',
  dateServer: 'التاريخ يوم تسجيله بالسيرفر',
  datePhone: 'التاريخ يوم إدخاله بالتلفون',
};
const FIGURE_KEY = {
  approveLabor: 'approvedLabor',
  payLabor: 'payments',
  refundLabor: 'paymentRefund',
  advanceLabor: 'advancesPaid',
  returnAdvance: 'cashReturned',
  deduct: 'deduct',
  settle: 'settle',
};

/**
 * @param {string} csv
 * @returns {string[][]}
 */
function parseCsv(csv) {
  const records = [];
  /** @type {string[]} */
  let row = [];
  let cell = '';
  let quoted = false;
  for (let i = 0; i < csv.length; i++) {
    const ch = csv[i];
    if (quoted) {
      if (ch === '"') {
        if (csv[i + 1] === '"') { cell += '"'; i += 1; }
        else quoted = false;
      } else cell += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ',') { row.push(cell); cell = ''; }
    else if (ch === '\r' && csv[i + 1] === '\n') {
      row.push(cell);
      cell = '';
      records.push(row);
      row = [];
      i += 1;
    } else cell += ch;
  }
  return records;
}

/**
 * @param {string} csv
 * @returns {{ header: string[], rows: string[][], summary: string[][] }}
 */
function splitDocument(csv) {
  const records = parseCsv(csv.charCodeAt(0) === 0xFEFF ? csv.slice(1) : csv);
  const emptyAt = records.findIndex((record, index) => index > 0 && record.length === 1 && record[0] === '');
  return { header: records[0] || [], rows: records.slice(1, emptyAt), summary: records.slice(emptyAt + 1) };
}

/**
 * @param {number} amount
 * @returns {string}
 */
function dirWord(amount) {
  if (amount > 0) return 'مستحق له';
  if (amount < 0) return 'مستحق عليه';
  return '';
}

/**
 * @param {number} due
 * @returns {string}
 */
function dueWord(due) {
  return due < 0 ? 'سلف زايدة على المقاولين' : 'المستحق للمقاولين';
}

/**
 * @param {ProjectExportRow} row
 * @returns {string}
 */
function typeWord(row) {
  if (row.source === 'entry') {
    const info = Ledger.ENTRY_TYPES[row.typeKey];
    return info && typeof info.label === 'string' && info.label ? info.label : row.typeKey;
  }
  if (row.source === 'contractTxn') return Object.prototype.hasOwnProperty.call(PURPOSE_WORD, row.typeKey) ? PURPOSE_WORD[row.typeKey] : row.typeKey;
  if (row.source === 'agreement') {
    const word = AccountsView.methodWord(row.agreementMethod);
    if (word) return 'عقد عمل · ' + word;
    return row.agreementMethod || row.typeKey;
  }
  if (row.source === 'legacyContract') return 'المتفق عليه';
  return row.typeKey;
}

/**
 * @param {ProjectExportRow} row
 * @returns {string}
 */
function statusText(row) {
  /** @type {string[]} */
  const words = [];
  for (const key of row.statusKeys) {
    if (key === 'sent') {
      const plain = row.source === 'entry' && row.statusKeys.indexOf('entryReversal') < 0 && row.statusKeys.indexOf('entryReversed') < 0;
      if (!plain) continue;
    }
    words.push(ProjectExport.STATUS_WORDS[key]);
  }
  return words.join(' — ');
}

/**
 * @param {unknown} value
 * @returns {string}
 */
function plain(value) {
  return value == null ? '' : String(value);
}

/**
 * @param {ProjectExportRow} row
 * @returns {string[]}
 */
function rowCells(row) {
  const source = Object.prototype.hasOwnProperty.call(SOURCE_WORD, row.source) ? SOURCE_WORD[row.source] : row.source;
  const bucket = Object.prototype.hasOwnProperty.call(BUCKET_WORD, row.bucket) ? BUCKET_WORD[row.bucket] : row.bucket;
  return [
    source, row.id, row.date, row.projectName, row.person, row.contract, typeWord(row), plain(row.qty), plain(row.amount),
    String(row.signedAmount), String(row.dueEffect), bucket, row.description, row.isReversal ? 'نعم' : 'لا', row.reversesId,
    row.reversedById, statusText(row), row.enteredBy, row.enteredAt, row.linkedId, row.custodyForeman,
  ];
}

/** @type {Readonly<Record<'advance' | 'settle' | 'return', string>>} */
const MOVE_KIND_WORD = { advance: 'سلفة', settle: 'تسديد', return: 'مرتجع للشركة' };
const MOVE_TITLE = 'حركات عُهد الخلفات (سلف وتسديد ومرتجع — لا تُحسب بكلفة المشروع)';
const FOREMAN_BLOCK = 'خلفات المشروع (رصيدهم لكل المشاريع)';

/**
 * @param {ProjectExportForemanMove} item
 * @returns {string[]}
 */
function moveCells(item) {
  /** @type {string[]} */
  const words = [];
  for (const key of item.statusKeys) words.push(ProjectExport.STATUS_WORDS[key]);
  return [
    item.date,
    item.foremanName,
    MOVE_KIND_WORD[item.kind],
    item.amount == null ? '' : String(item.amount),
    item.signedAmount == null ? '' : String(item.signedAmount),
    item.custodyEffect == null ? '' : String(item.custodyEffect),
    item.note,
    item.isReversal ? 'نعم' : 'لا',
    item.reversesId,
    item.reversedById,
    words.join(' — '),
    item.id,
  ];
}

/**
 * @param {ProjectExportSummary} summary
 * @returns {string[][]}
 */
function summaryRecords(summary) {
  const label = dueWord(summary.due);
  /** @type {string[][]} */
  const records = [
    ['الملخص', summary.projectName],
    ['المقبوض', String(summary.received)],
    ['المصروف', String(summary.spent)],
    [label, String(Math.abs(summary.due))],
    ['الكلفة الكلية', String(summary.totalCost)],
    ['الربح', String(summary.profit)],
    ['رفضها السيرفر وما داخلة بالملف', 'قيود: ' + summary.refusedEntries + ' · حركات مقاولين: ' + summary.refusedContractDocs],
    ['القيد العكسي يطلع سطرين يلغي واحد الثاني. حركة المقاول المعكوسة أو المرفوضة تطلع بصفر بالمبلغ بإشارته وصفر بأثر المستحق.'],
    [''],
    ['الطرف', 'الرصيد المستحق', '', 'الرصيد بحساب كلفة المشروع', '', 'مجموع العمل المعتمد', 'مجموع المدفوع للعمل', 'السلف المصروفة له', 'المُرجَع من السلف نقداً', 'المُرجَع من الدفعة نقداً', 'الخصومات ومرتجعات المواد', 'سلف قائمة عليه'],
  ];
  for (const person of summary.people) {
    records.push([
      person.name, String(person.net), dirWord(person.net), String(person.projectBasis), dirWord(person.projectBasis),
      String(person.approvedLabor), String(person.payments), String(person.advancesPaid), String(person.cashReturned),
      String(person.refunds), String(person.deductions), String(person.openAdvances),
    ]);
  }
  records.push(['مجموع أرصدة الأشخاص', String(summary.peopleNetSum), dirWord(summary.peopleNetSum), String(summary.peopleBasisSum), dirWord(summary.peopleBasisSum)]);
  if (summary.balanceDiff !== 0) {
    records.push(['الفرق بين الرصيدين', String(summary.balanceDiff), 'سببه عمل معتمد قبل بداية حساب الكلفة', 'بداية حساب الكلفة', summary.start == null ? '' : String(summary.start)]);
  }
  if (summary.foremen.length > 0) {
    records.push(['']);
    records.push(['خلفات المشروع (رصيدهم لكل المشاريع)']);
    records.push(['اسم الخلفة', 'المتبقي معه', 'مستحق للخلفة', 'منها بهالمشروع: صرف', 'إجمالي المصروف بكل المشاريع']);
    for (const foreman of summary.foremen) {
      const name = foreman.otherProject ? foreman.name + ' (خلفة مشروع ثاني)' : foreman.name;
      records.push([
        name,
        String(foreman.remaining),
        String(foreman.owedToForeman),
        String(foreman.spentHere),
        String(foreman.spentAll),
      ]);
    }
    records.push(['']);
    records.push(['حركات عُهد الخلفات (سلف وتسديد ومرتجع — لا تُحسب بكلفة المشروع)']);
    records.push([
      'التاريخ',
      'اسم الخلفة',
      'النوع',
      'المبلغ',
      'المبلغ بإشارته',
      'أثر العهدة',
      'البيان',
      'قيد عكسي',
      'رقم المعكوس',
      'عكسها الحركة',
      'الحالة',
      'الرقم',
    ]);
    if (summary.foremanMoves.length === 0) records.push(['لا توجد حركات عهدة']);
    else for (const item of summary.foremanMoves) records.push(moveCells(item));
  }
  records.push(['']);
  records.push(['قيمة العقد', summary.contractValue == null ? 'غير محددة' : String(summary.contractValue), 'للمعلومات فقط']);
  records.push(['المقاولون', 'المتفق عليه', 'المدفوع', 'المتبقي', 'للمعلومات فقط']);
  for (const card of summary.legacyCards) {
    if (card.agreed === null) records.push([card.name, 'المبلغ غير متاح']);
    else records.push([card.name, plain(card.agreed), plain(card.paid), plain(card.remaining)]);
  }
  records.push(['']);
  records.push(['مطابقة الصفوف', 'مطابق', 'المقبوض', String(summary.checks.receivedRows), 'المصروف', String(summary.checks.spentRows), label, String(Math.abs(summary.checks.dueRows))]);
  return records;
}

/**
 * @param {ProjectExport} built
 */
function assertSummary(built) {
  const csv = ProjectExport.projectExportToCSV(built);
  const doc = splitDocument(csv);
  assert.deepEqual(doc.summary, summaryRecords(built.summary));
}

/**
 * @param {Partial<ProjectExportInput>} [extra]
 * @returns {ProjectExportInput}
 */
function mixedInput(extra) {
  return goldenInput(Object.assign({
    entries: [
      entry({ id: 'e1', amount: 10 }),
      entry({ id: 'cust', amount: 3000, foremanId: 'f1' }),
      entry({ id: 'cust2', amount: 4000, foremanId: 'f2' }),
      entry({ id: 'ref1', amount: 1 }),
      entry({ id: 'ref2', amount: 1 }),
    ],
    accountTxns: [
      txn({ id: 'qty', purpose: 'laborQty', agreementId: 'ag1' }),
      txn({ id: 'apprEarly', purpose: 'approveLabor', kind: 'appr', targetId: 'qty', amount: 200, txnDate: '2026-11-20', agreementId: 'ag1' }),
      txn({ id: 'qty2', purpose: 'laborQty', agreementId: 'ag1' }),
      txn({ id: 'appr', purpose: 'approveLabor', kind: 'appr', targetId: 'qty2', amount: 10, txnDate: '2026-11-28', agreementId: 'ag1' }),
      txn({ id: 'pay', purpose: 'payLabor', amount: 100 }),
      txn({ id: 'payRefused', purpose: 'payLabor', amount: 5 }),
    ],
    agreements: [{ id: 'ag1', projectId: 'p1', partyId: 'partyA', method: 'lump', description: 'North wall', lumpAmount: 1 }],
    foremen: [
      { id: 'f1', name: 'Sami', projectId: 'p1' },
      { id: 'f2', name: 'Nabil', projectId: 'p2' },
    ],
    foremanMoves: [{ id: 'mv1', foremanId: 'f1', kind: 'advance', amount: 10000 }],
    syncErrors: { ref1: 'refused', ref2: 'refused', payRefused: 'refused' },
    outbox: [],
    legacyCards: [{ id: 'card1', name: 'Old gate', agreed: 40000, paid: 2000, remaining: 38000 }],
    contractValue: null,
  }, extra));
}

test('CSV text: one BOM at index 0, CRLF only, formula guard, ASCII filename', () => {
  const input = goldenInput({
    entries: [
      entry({ id: 'eq', description: '=SUM(A1)', amount: 1 }),
      entry({ id: 'qq', description: 'say "hi", there', amount: 2 }),
    ],
    accountTxns: [],
    agreements: [],
    foremanMoves: [],
    syncErrors: {},
    outbox: [],
    legacyCards: [],
  });
  const csv = ProjectExport.projectExportToCSV(build(input));
  assert.equal(csv.indexOf('\uFEFF'), 0);
  assert.equal(csv.lastIndexOf('\uFEFF'), 0);
  assert.equal(csv.slice(1).includes('\uFEFF'), false);
  const stripped = csv.replace(/\r\n/g, '');
  assert.equal(stripped.includes('\n'), false);
  assert.equal(stripped.includes('\r'), false);
  assert.equal(csv.endsWith('\r\n'), true);
  assert.equal(csv.includes("'=SUM(A1)"), true);
  const quoted = splitDocument(csv).rows.find(row => row[1] === 'qq');
  assert.ok(quoted);
  assert.equal(quoted[12], 'say "hi", there');
  const day = '2026-12-02';
  const messy = 'p/school ok';
  const cleaned = String(messy).replace(/[^A-Za-z0-9_-]/g, '').slice(0, 64) || 'project';
  assert.equal(ProjectExport.projectExportFilename(messy, day), 'aj-project-' + cleaned + '-' + day + '.csv');
  assert.match(ProjectExport.projectExportFilename('p-school', day), /^aj-project-[A-Za-z0-9_-]+-\d{4}-\d{2}-\d{2}\.csv$/);
  assert.equal(ProjectExport.projectExportFilename('@@@', day), 'aj-project-project-' + day + '.csv');
  const longId = 'a'.repeat(80);
  assert.equal(ProjectExport.projectExportFilename(longId, day), 'aj-project-' + 'a'.repeat(64) + '-' + day + '.csv');
});

test('layout: rows range, block order, refused line, no diff line at 0, newline in a description', () => {
  const golden = build(goldenInput());
  const goldenDoc = splitDocument(ProjectExport.projectExportToCSV(golden));
  assert.deepEqual(goldenDoc.header, HEADER);
  assert.equal(goldenDoc.rows.length, golden.rows.length);
  golden.rows.forEach((row, index) => assert.deepEqual(goldenDoc.rows[index], rowCells(row), row.id));
  assertSummary(golden);

  const mixed = build(mixedInput());
  const person = mixed.summary.people.find(item => item.partyId === 'partyA');
  assert.ok(person);
  assert.notEqual(dirWord(person.net), dirWord(person.projectBasis));
  const foreman = mixed.summary.foremen.find(item => item.remaining !== item.owedToForeman);
  assert.ok(foreman);
  const other = mixed.summary.foremen.find(item => item.otherProject);
  assert.ok(other);
  const card = mixed.summary.legacyCards[0];
  assert.ok(card);
  assert.notEqual(card.agreed, card.paid);
  assert.equal(mixed.summary.contractValue, null);
  assert.notEqual(mixed.summary.refusedEntries, mixed.summary.refusedContractDocs);
  assert.ok(mixed.summary.due < 0);
  assertSummary(mixed);
  const mixedSummary = summaryRecords(mixed.summary);
  const dueLine = mixedSummary.find(record => record[0] === dueWord(mixed.summary.due));
  assert.ok(dueLine);
  assert.equal(dueLine[1], String(Math.abs(mixed.summary.due)));
  const check = mixedSummary[mixedSummary.length - 1];
  assert.equal(check[6], dueWord(mixed.summary.due));
  assert.equal(check[7], String(Math.abs(mixed.summary.checks.dueRows)));

  const flat = build(mixedInput({
    accountTxns: [
      txn({ id: 'qty2', purpose: 'laborQty', agreementId: 'ag1' }),
      txn({ id: 'appr', purpose: 'approveLabor', kind: 'appr', targetId: 'qty2', amount: 10, txnDate: '2026-11-28', agreementId: 'ag1' }),
      txn({ id: 'pay', purpose: 'payLabor', amount: 100 }),
    ],
    syncErrors: {},
  }));
  assert.equal(flat.summary.balanceDiff, 0);
  assert.equal(ProjectExport.projectExportToCSV(flat).includes('الفرق بين الرصيدين'), false);
  assertSummary(flat);

  const noForemen = build(mixedInput({
    entries: [entry({ id: 'e1', amount: 10 })],
    foremen: [],
    foremanMoves: [],
  }));
  assert.equal(noForemen.summary.foremen.length, 0);
  assert.equal(ProjectExport.projectExportToCSV(noForemen).includes('خلفات المشروع (رصيدهم لكل المشاريع)'), false);
  assertSummary(noForemen);

  const newline = build(goldenInput({
    entries: [entry({ id: 'nl', description: 'a\r\nb', amount: 1 })],
    accountTxns: [],
    agreements: [],
    foremanMoves: [],
    syncErrors: {},
    outbox: [],
    legacyCards: [],
  }));
  const nlDoc = splitDocument(ProjectExport.projectExportToCSV(newline));
  assert.equal(nlDoc.rows.length, newline.rows.length);
  assert.equal(nlDoc.rows[0][12], 'a\r\nb');

  const shuffled = mixedInput();
  shuffled.entries = shuffled.entries.slice().reverse();
  shuffled.accountTxns = shuffled.accountTxns.slice().reverse();
  shuffled.agreements = shuffled.agreements.slice().reverse();
  shuffled.parties = shuffled.parties.slice().reverse();
  shuffled.foremen = shuffled.foremen.slice().reverse();
  shuffled.foremanMoves = shuffled.foremanMoves.slice().reverse();
  shuffled.projects = shuffled.projects.slice().reverse();
  shuffled.legacyCards = shuffled.legacyCards.slice().reverse();
  assert.equal(ProjectExport.projectExportToCSV(build(shuffled)), ProjectExport.projectExportToCSV(mixed));

  const barePeople = build(goldenInput({
    entries: [entry({ id: 'e1', amount: 1 })],
    accountTxns: [],
    agreements: [],
    parties: [],
    foremen: [],
    foremanMoves: [],
    syncErrors: {},
    outbox: [],
    legacyCards: [],
  }));
  assert.equal(barePeople.summary.people.length, 0);
  assertSummary(barePeople);
});

test('key → word: base words equal statusWord, every key has its approved word', () => {
  /** @type {any} */ (globalThis).Accounts = Accounts;
  const input = goldenInput();
  input.accountTxns = input.accountTxns.concat([txn({
    id: 'apprServer',
    purpose: 'approveLabor',
    kind: 'appr',
    targetId: 'qtyA',
    amount: 1,
    agreementId: 'ag1',
    txnDate: undefined,
    createdAtServer: Date.parse('2026-11-28T09:00:00Z'),
  })]);
  const built = build(input);
  const index = Accounts.rowIndex(input.accountTxns, input.syncErrors);
  const baseKeys = ['approved', 'rejected', 'reversed'];
  for (const row of built.rows.filter(item => item.source === 'contractTxn')) {
    const doc = input.accountTxns.find(item => item.id === row.id);
    assert.ok(doc, row.id);
    const fromView = AccountsView.statusWord(doc, index);
    const baseKey = row.statusKeys.find(key => baseKeys.indexOf(key) >= 0);
    const printed = baseKey ? ProjectExport.STATUS_WORDS[baseKey] : '';
    assert.equal(printed, fromView, row.id);
  }
  assert.deepEqual(ProjectExport.STATUS_WORDS, STATUS_TABLE);
  const order = ['preStart', 'dateServer', 'datePhone'];
  for (const row of built.rows) {
    const words = statusText(row) ? statusText(row).split(' — ') : [];
    const cell = splitDocument(ProjectExport.projectExportToCSV(built)).rows.find(record => record[1] === row.id);
    assert.ok(cell, row.id);
    const printed = cell[16] ? cell[16].split(' — ') : [];
    assert.deepEqual(printed, words, row.id);
    for (const word of printed) assert.equal(Object.values(STATUS_TABLE).indexOf(word) >= 0, true, word);
    const pre = printed.indexOf(STATUS_TABLE.preStart);
    const dated = printed.findIndex(word => word === STATUS_TABLE.dateServer || word === STATUS_TABLE.datePhone);
    if (pre >= 0 && dated >= 0) assert.ok(pre < dated, row.id);
    for (const key of order) {
      if (row.statusKeys.indexOf(/** @type {StatusKey} */ (key)) < 0) continue;
      const at = printed.indexOf(STATUS_TABLE[/** @type {StatusKey} */ (key)]);
      assert.ok(at >= 0, row.id + ' ' + key);
    }
  }
  const serverRow = built.rows.find(row => row.id === 'apprServer');
  assert.ok(serverRow);
  assert.ok(serverRow.statusKeys.indexOf('preStart') >= 0 && serverRow.statusKeys.indexOf('dateServer') >= 0);
});

test('«مُرسَل» only on plain entries; «لم يُرسل» on every source', () => {
  const sent = build(goldenInput());
  const sentDoc = splitDocument(ProjectExport.projectExportToCSV(sent));
  const cell = id => {
    const found = sentDoc.rows.find(row => row[1] === id);
    assert.ok(found, id);
    return found[16];
  };
  assert.equal(cell('inc1').includes('مُرسَل'), true);
  assert.equal(cell('exp2').includes('مُرسَل'), false);
  assert.equal(cell('erev').includes('مُرسَل'), false);
  for (const row of sent.rows) {
    if (row.source === 'entry' && row.statusKeys.indexOf('entryReversal') < 0 && row.statusKeys.indexOf('entryReversed') < 0 && row.statusKeys.indexOf('sent') >= 0) continue;
    assert.equal(cell(row.id).includes('مُرسَل'), false, row.id);
  }
  const unsent = build(goldenInput({ outbox: ['unsentE', 'payA', 'ag1'] }));
  const unsentDoc = splitDocument(ProjectExport.projectExportToCSV(unsent));
  for (const id of ['unsentE', 'payA', 'ag1']) {
    const found = unsentDoc.rows.find(row => row[1] === id);
    assert.ok(found, id);
    assert.equal(found[16].includes('لم يُرسل'), true, id);
    assert.equal(found[16].includes('مُرسَل'), false, id);
  }
});

test('method words: all four methods, no HTML scrape', () => {
  for (const method of ['lump', 'unit', 'daily', 'milestone']) {
    const word = AccountsView.methodWord(method);
    assert.notEqual(word, '');
    const html = AccountsView.agreementCardBody({ method }, { parties: [], projects: [], mark: '' });
    assert.equal(html.includes('<span>' + word + '</span>'), true);
    const built = build(goldenInput({
      entries: [],
      accountTxns: [],
      agreements: [{ id: 'agM', projectId: 'p1', partyId: 'partyA', method, description: '' }],
      parties: [{ id: 'partyA', name: 'Diyaa' }],
      foremanMoves: [],
      syncErrors: {},
      outbox: [],
      legacyCards: [],
    }));
    const row = rowBy(built.rows, 'agM');
    assert.equal(row.contract, 'Diyaa · ' + word);
    assert.equal(row.agreementMethod, method);
    const doc = splitDocument(ProjectExport.projectExportToCSV(built));
    assert.equal(doc.rows[0][6], 'عقد عمل · ' + word);
  }
  assert.equal(AccountsView.methodWord('x'), '');
  assert.equal(AccountsView.methodWord('toString'), '');
  assert.equal(AccountsView.methodWord(undefined), '');
  const unknown = build(goldenInput({
    entries: [],
    accountTxns: [],
    agreements: [{ id: 'agX', projectId: 'p1', partyId: 'partyA', method: 'x', description: '' }],
    foremanMoves: [],
    syncErrors: {},
    outbox: [],
    legacyCards: [],
  }));
  const raw = splitDocument(ProjectExport.projectExportToCSV(unknown)).rows.find(row => row[1] === 'agX');
  assert.ok(raw);
  assert.equal(raw[6], 'x');
});

test('agreementOfApproval: an empty agreementId on the approval wins, as in accounts-correct.js:328', () => {
  const built = build(goldenInput({
    entries: [],
    accountTxns: [
      txn({ id: 'qtyX', purpose: 'laborQty', agreementId: 'agX' }),
      txn({ id: 'appr_x', purpose: 'approveLabor', kind: 'appr', targetId: 'qtyX', amount: 1000, agreementId: '' }),
      txn({ id: 'dedX', purpose: 'deduct', targetId: 'appr_x', amount: 100, txnDate: '2026-11-30' }),
    ],
    agreements: [{ id: 'agX', projectId: 'p1', partyId: 'partyA', method: 'lump', description: 'agX name', lumpAmount: 1 }],
    foremanMoves: [],
    syncErrors: {},
    outbox: [],
    legacyCards: [],
  }));
  assert.equal(rowBy(built.rows, 'appr_x').contract, '');
  assert.equal(rowBy(built.rows, 'dedX').contract, '');
  assert.equal(rowBy(built.rows, 'qtyX').contract, 'agX name');
});

test('labels read from the app are the app\'s labels', () => {
  const lines = Accounts.statementLines([]).lines;
  /** @type {Record<string, string>} */
  const byKey = {};
  for (const line of lines) byKey[line.key] = line.label;
  const built = build(goldenInput());
  const doc = splitDocument(ProjectExport.projectExportToCSV(built));
  for (const row of built.rows) {
    const cells = doc.rows.find(record => record[1] === row.id);
    assert.ok(cells, row.id);
    if (row.source === 'entry') assert.equal(cells[6], Ledger.ENTRY_TYPES[row.typeKey].label, row.id);
    const figure = FIGURE_KEY[/** @type {keyof typeof FIGURE_KEY} */ (row.typeKey)];
    if (row.source === 'contractTxn' && figure) assert.equal(cells[6], byKey[figure], row.id);
  }
  const header = doc.summary.find(record => record[0] === 'الطرف');
  assert.ok(header);
  assert.equal(header[11], byKey.openAdvances);
  for (const key of ['approvedLabor', 'payments', 'paymentRefund', 'advancesPaid', 'cashReturned', 'deduct', 'settle', 'openAdvances']) {
    assert.equal(typeof byKey[key], 'string');
    assert.notEqual(byKey[key], '');
  }
});

test('project-export.js survives logout cache cleanup', () => {
  const root = path.join(__dirname, '..');
  const session = fs.readFileSync(path.join(root, 'public/session.js'), 'utf8');
  const sw = fs.readFileSync(path.join(root, 'public/sw.js'), 'utf8');
  assert.equal(session.includes("'project-export.js':1"), true);
  assert.equal(sw.includes("'./project-export.js'"), true);
});

const PHONE_MS = Date.parse('2026-11-20T09:00:00.000Z');
const SERVER_MS = Date.parse('2026-11-28T09:00:00.000Z');

function undatedContractRows(extra) {
  const specs = [
    { id: 'rev_new', kind: 'rev', purpose: 'payLabor', reversesId: 'payX', amount: 10, marker: 'revMarker' },
    { id: 'rej_new', kind: 'rej', targetId: 'qtyX', marker: 'rejMarker' },
    { id: 'revw_new', kind: 'revw', purpose: 'payLabor', targetId: 'payX', marker: 'revwMarker' },
    { id: 'appr_new', kind: 'appr', purpose: 'approveDeduct', targetId: 'dedX', marker: 'approved' },
  ];
  return specs.map(spec => {
    /** @type {Record<string, unknown>} */
    const fields = {
      id: spec.id,
      kind: spec.kind,
      txnDate: null,
      createdAtServer: null,
    };
    if (spec.purpose) fields.purpose = spec.purpose;
    if (spec.reversesId) fields.reversesId = spec.reversesId;
    if (spec.amount != null) fields.amount = spec.amount;
    if (spec.targetId) fields.targetId = spec.targetId;
    return { spec, doc: txn(Object.assign(fields, extra || {})) };
  });
}

/**
 * @param {FoldDoc[]} rows
 * @param {string[]} [outbox]
 */
function exportUndated(rows, outbox) {
  return build(goldenInput({
    entries: [],
    accountTxns: rows,
    agreements: [],
    foremanMoves: [],
    syncErrors: {},
    outbox: outbox || rows.map(row => row.id),
    legacyCards: [],
  }));
}

test('an unsent new contract row without its own date is dated from the phone, an old one stays empty', () => {
  const phoneDay = Ledger.baghdadStamp(PHONE_MS).slice(0, 10);
  const oldItems = undatedContractRows();
  const phoneItems = undatedContractRows({ createdAtDevice: PHONE_MS });
  const oldBuilt = exportUndated(oldItems.map(item => item.doc));
  const phoneBuilt = exportUndated(phoneItems.map(item => item.doc));
  for (const item of phoneItems) {
    const fresh = rowBy(oldBuilt.rows, item.spec.id);
    const stamped = rowBy(phoneBuilt.rows, item.spec.id);
    assert.equal(fresh.dateSource, 'none', item.spec.id);
    assert.equal(stamped.date, phoneDay, item.spec.id);
    assert.equal(stamped.dateSource, 'phone', item.spec.id);
    assert.deepEqual(stamped.statusKeys, [item.spec.marker, 'unsent', 'datePhone'], item.spec.id);
    assert.equal(fresh.statusKeys[fresh.statusKeys.length - 1], 'unsent', item.spec.id);
    assert.equal(fresh.statusKeys.includes('datePhone'), false, item.spec.id);
    assert.equal(stamped.dueEffect, fresh.dueEffect, item.spec.id);
  }
});

test('the CSV prints the phone word for that row, and column S carries the phone time', () => {
  const words = ProjectExport.STATUS_WORDS;
  const sep = ' — ';
  const phoneDay = Ledger.baghdadStamp(PHONE_MS).slice(0, 10);
  const phoneAt = Ledger.baghdadStamp(PHONE_MS);
  const serverDay = Ledger.baghdadStamp(SERVER_MS).slice(0, 10);
  const serverAt = Ledger.baghdadStamp(SERVER_MS);
  /** @type {Record<string, string>} */
  const markerWord = {
    rev_new: words.revMarker,
    rej_new: words.rejMarker,
    revw_new: words.revwMarker,
    appr_new: words.approved,
  };
  const phoneBuilt = exportUndated(undatedContractRows({ createdAtDevice: PHONE_MS }).map(item => item.doc));
  const oldBuilt = exportUndated(undatedContractRows().map(item => item.doc));
  const pulledBuilt = exportUndated(
    undatedContractRows({ createdAtServer: SERVER_MS }).map(item => item.doc),
    [],
  );
  const phoneDoc = splitDocument(ProjectExport.projectExportToCSV(phoneBuilt));
  const oldDoc = splitDocument(ProjectExport.projectExportToCSV(oldBuilt));
  const pulledDoc = splitDocument(ProjectExport.projectExportToCSV(pulledBuilt));
  assert.equal(phoneDoc.header[18], HEADER[18]);
  /**
   * @param {{ rows: string[][] }} doc
   * @param {string} id
   */
  function cell(doc, id) {
    const found = doc.rows.find(record => record[1] === id);
    assert.ok(found, id);
    return found;
  }
  for (const id of ['rev_new', 'rej_new', 'revw_new', 'appr_new']) {
    const phoneRow = cell(phoneDoc, id);
    assert.equal(phoneRow[2], phoneDay, id);
    assert.equal(phoneRow[18], phoneAt, id);
    assert.equal(phoneRow[16], markerWord[id] + sep + words.unsent + sep + words.datePhone, id);
    const oldRow = cell(oldDoc, id);
    assert.equal(oldRow[2], '', id);
    assert.equal(oldRow[18], '', id);
    assert.equal(oldRow[16], markerWord[id] + sep + words.unsent, id);
    const serverRow = cell(pulledDoc, id);
    assert.equal(serverRow[2], serverDay, id);
    assert.equal(serverRow[18], serverAt, id);
    assert.equal(serverRow[16].includes(words.datePhone), false, id);
  }
});
const BASE_PINS = JSON.parse(String.raw`{"received":["المقبوض","1000000"],"spent":["المصروف","170661"],"totalCost":["الكلفة الكلية","323111"],"profit":["الربح","676889"],"check":["مطابقة الصفوف","مطابق","المقبوض","1000000","المصروف","170661","المستحق للمقاولين","152450"],"checksOk":true,"summary":[["الملخص","School"],["المقبوض","1000000"],["المصروف","170661"],["المستحق للمقاولين","152450"],["الكلفة الكلية","323111"],["الربح","676889"],["رفضها السيرفر وما داخلة بالملف","قيود: 1 · حركات مقاولين: 1"],["القيد العكسي يطلع سطرين يلغي واحد الثاني. حركة المقاول المعكوسة أو المرفوضة تطلع بصفر بالمبلغ بإشارته وصفر بأثر المستحق."],[""],["الطرف","الرصيد المستحق","","الرصيد بحساب كلفة المشروع","","مجموع العمل المعتمد","مجموع المدفوع للعمل","السلف المصروفة له","المُرجَع من السلف نقداً","المُرجَع من الدفعة نقداً","الخصومات ومرتجعات المواد","سلف قائمة عليه"],["Diyaa","117450","مستحق له","92450","مستحق له","137000","10050","8000","2000","1500","5000","6000"],["Karim","60000","مستحق له","60000","مستحق له","100000","0","40000","0","0","0","0"],["Noor","0","","0","","0","0","0","0","0","0","0"],["مجموع أرصدة الأشخاص","177450","مستحق له","152450","مستحق له"],["الفرق بين الرصيدين","25000","سببه عمل معتمد قبل بداية حساب الكلفة","بداية حساب الكلفة","2026-11-27"],[""],["خلفات المشروع (رصيدهم لكل المشاريع)"],["اسم الخلفة","المتبقي معه","مستحق للخلفة","منها بهالمشروع: صرف"],["Sami","7000","0","3000"],["Nabil (خلفة مشروع ثاني)","0","4000","4000"],["Hadi","0","0","0"],[""],["قيمة العقد","12345","للمعلومات فقط"],["المقاولون","المتفق عليه","المدفوع","المتبقي","للمعلومات فقط"],["Old gate","40000","2000","38000"],[""],["مطابقة الصفوف","مطابق","المقبوض","1000000","المصروف","170661","المستحق للمقاولين","152450"]],"rows":[["قيد","cust1","2026-11-28","School","Crew","","مصروف","","3000","3000","0","المصروف","","لا","","","مُرسَل","","","","Sami"],["قيد","cust2","2026-11-28","School","Crew","","مصروف","","4000","4000","0","المصروف","","لا","","","مُرسَل","","","","Nabil"],["قيد","erev","2026-11-28","School","Supplier","","مصروف","","50000","-50000","0","المصروف","","نعم","exp2","","قيد عكسي","","","",""],["قيد","exp1","2026-11-28","School","Supplier","","مواد","","100000","100000","0","المصروف","","لا","","","مُرسَل","","","",""],["قيد","exp2","2026-11-28","School","Supplier","","مصروف","","50000","50000","0","المصروف","","لا","","erev","معكوس","","","",""],["قيد","inc1","2026-11-28","School","Client","","دفعة عميل","","1000000","1000000","0","المقبوض","","لا","","","مُرسَل","","","",""],["قيد","oldpay","2026-11-28","School","Old","","مقاول","","2000","2000","0","المصروف","","لا","","","مُرسَل","","","card1",""],["قيد","seed-1","2026-11-28","School","Supplier","","مصروف","","111","111","0","المصروف","","لا","","","مُرسَل","","","",""],["قيد","unsentE","2026-11-28","School","Supplier","","مصروف","","7000","7000","0","المصروف","","لا","","","لم يُرسل","","","",""],["حركة مقاول","adA","","School","Diyaa","North wall","اعتماد خصم","","","0","0","لا يحسب","","لا","","","معتمد","","","dedA",""],["حركة مقاول","rej_qtyRej","","School","Diyaa","North wall","كمية عمل","","","0","0","لا يحسب","","لا","qtyRej","","رفض السطر","","","",""],["حركة مقاول","rev_payRev","","School","Diyaa","","مدفوع للعمل","","6000","0","0","لا يحسب","","نعم","payRev","","قيد عكسي","","","",""],["حركة مقاول","apprEarly","2026-11-20","School","Diyaa","North wall","عمل معتمد","","25000","0","0","لا يحسب","","لا","","","معتمد — قبل بداية حساب الكلفة","","","qtyEarly",""],["حركة مقاول","advA","2026-11-28","School","Diyaa","","السلف المصروفة له","","8000","8000","-8000","المصروف","","لا","","","معتمد — غير مدقّق","","","",""],["حركة مقاول","advS","2026-11-28","School","Karim","","السلف المصروفة له","","40000","40000","-40000","المصروف","","لا","","","معتمد — غير مدقّق","","","",""],["حركة مقاول","apprA","2026-11-28","School","Diyaa","North wall","عمل معتمد","","100000","0","100000","لا يحسب","","لا","","","معتمد","","","qtyA",""],["حركة مقاول","apprSup","2026-11-28","School","Diyaa","North wall","عمل معتمد","","12000","0","12000","لا يحسب","","لا","","","معتمد","","","sup_qtyOld",""],["حركة مقاول","apprUsd","2026-11-28","School","Noor","North wall","عمل معتمد","","999","0","0","لا يحسب","","لا","","","معتمد","","","qtyUsd",""],["حركة مقاول","appr_mA","2026-11-28","School","Karim","Karim · باليوم","عمل معتمد","","100000","0","100000","لا يحسب","","لا","","","معتمد","","","mA",""],["حركة مقاول","mA","2026-11-28","School","Karim","Karim · باليوم","كمية عمل","","","0","0","لا يحسب","","لا","","","معتمد","","","",""],["حركة مقاول","payA","2026-11-28","School","Diyaa","","مدفوع للعمل","","10000","10000","-10000","المصروف","","لا","","","معتمد","","","",""],["حركة مقاول","payRev","2026-11-28","School","Diyaa","","مدفوع للعمل","","6000","0","0","لا يحسب","","لا","","rev_payRev","معكوس","","","",""],["حركة مقاول","qtyA","2026-11-28","School","Diyaa","North wall","كمية عمل","4","","0","0","لا يحسب","","لا","","","معتمد","","","",""],["حركة مقاول","qtyEarly","2026-11-28","School","Diyaa","North wall","كمية عمل","","","0","0","لا يحسب","","لا","","","معتمد","","","",""],["حركة مقاول","qtyOld","2026-11-28","School","Diyaa","North wall","كمية عمل","","","0","0","لا يحسب","","لا","","","انحطت بداله نسخة جديدة","","","",""],["حركة مقاول","qtyRej","2026-11-28","School","Diyaa","North wall","كمية عمل","","","0","0","لا يحسب","","لا","","","مرفوض","","","",""],["حركة مقاول","qtyUsd","2026-11-28","School","Noor","North wall","كمية عمل","","","0","0","لا يحسب","","لا","","","معتمد","","","",""],["حركة مقاول","refA","2026-11-28","School","Diyaa","","المُرجَع من الدفعة نقداً","","1500","-1500","1500","المصروف","","لا","","","معتمد — غير مدقّق","","","payA",""],["حركة مقاول","retA","2026-11-28","School","Diyaa","","المُرجَع من السلف نقداً","","2000","-2000","2000","المصروف","","لا","","","معتمد — غير مدقّق","","","advA",""],["حركة مقاول","revw_payA","2026-11-28","School","Diyaa","","مدفوع للعمل","","","0","0","لا يحسب","","لا","","","تدقيق","","","payA",""],["حركة مقاول","seed-pay","2026-11-28","School","Diyaa","","مدفوع للعمل","","50","50","-50","المصروف","","لا","","","معتمد — غير مدقّق","","","",""],["حركة مقاول","stl_mA_1","2026-11-28","School","Karim","Karim · باليوم","تسوية سلفة","","40000","0","0","لا يحسب","","لا","","","معتمد","","","advS",""],["حركة مقاول","sup_qtyOld","2026-11-28","School","Diyaa","North wall","كمية عمل","9","","0","0","لا يحسب","","لا","","","معتمد — نسخة جديدة","","","",""],["حركة مقاول","dedA","2026-11-30","School","Diyaa","North wall","الخصومات ومرتجعات المواد","","5000","0","-5000","لا يحسب","","لا","","","معتمد","","","apprA",""],["حركة مقاول","dedOpen","2026-11-30","School","Diyaa","North wall","الخصومات ومرتجعات المواد","","900","0","0","لا يحسب","","لا","","","بانتظار الاعتماد","","","apprA",""],["عقد","ag1","","School","Diyaa","North wall","عقد عمل · مبلغ مقطوع","","900000","0","0","لا يحسب","North wall","لا","","","","","","",""],["عقد","ag2","","School","Karim","Karim · باليوم","عقد عمل · باليوم","","15000","0","0","لا يحسب","","لا","","","","","","",""],["عقد","rev_ag2","","School","Karim","Karim · باليوم","عقد عمل · باليوم","","15000","0","0","لا يحسب","","نعم","ag2","","قيد عكسي","","","",""],["عقد قديم","card1","","School","","Old gate","المتفق عليه","","40000","0","0","لا يحسب","Old gate","لا","","","","","","",""]],"custody":[{"id":"cust1","cell":"Sami"},{"id":"cust2","cell":"Nabil"}],"csvCell":{"formula":"'=SUM(A1)","plus":"+1","minus":"-100","comma":"\"قال \"\"تم\"\", سلّم\"","newline":"\"سطر\nثاني\"","reason":"\"سبب, \"\"عكس\"\"\""}}`);

const MOVE_HEADER = [
  'التاريخ',
  'اسم الخلفة',
  'النوع',
  'المبلغ',
  'المبلغ بإشارته',
  'أثر العهدة',
  'البيان',
  'قيد عكسي',
  'رقم المعكوس',
  'عكسها الحركة',
  'الحالة',
  'الرقم',
];

/**
 * @param {Record<string, unknown>} [extra]
 * @returns {ProjectExportInput}
 */
function custodyInput(extra) {
  return /** @type {ProjectExportInput} */ (Object.assign({
    user: USER,
    projectId: 'p1',
    projects: [
      { id: 'p1', name: 'School' },
      { id: 'p2', name: 'Road' },
    ],
    entries: [],
    accountTxns: [],
    agreements: [],
    parties: [],
    foremen: [{ id: 'f1', name: 'Sami', projectId: 'p1' }],
    foremanMoves: [],
    syncErrors: {},
    outbox: [],
    legacyCards: [],
    contractValue: null,
    start: START,
  }, extra));
}

/**
 * @param {Record<string, unknown>} fields
 * @returns {ForemanMove}
 */
function move(fields) {
  return /** @type {ForemanMove} */ (/** @type {unknown} */ (Object.assign({ isReversal: false, note: '' }, fields)));
}

/**
 * @param {string[][]} summary
 * @returns {{ title: string[], header: string[], lines: string[][] } | null}
 */
function movementBlock(summary) {
  const at = summary.findIndex(record => record[0] === MOVE_TITLE);
  if (at < 0) return null;
  const contract = summary.findIndex((record, index) => index > at && record[0] === 'قيمة العقد');
  const block = summary.slice(at, contract < 0 ? summary.length : contract);
  const lines = block.slice(2);
  while (lines.length && lines[lines.length - 1].length === 1 && lines[lines.length - 1][0] === '') lines.pop();
  return { title: block[0], header: block[1], lines };
}

/**
 * @param {ProjectExport} built
 */
function assertCustodyEquation(built) {
  for (const foreman of built.summary.foremen) {
    let effect = 0;
    for (const item of built.summary.foremanMoves) {
      if (item.foremanId !== foreman.foremanId || item.custodyEffect == null) continue;
      effect += item.custodyEffect;
    }
    assert.equal(effect - foreman.spentAll, foreman.remaining - foreman.owedToForeman, foreman.foremanId);
  }
}

/**
 * @param {string[][]} records
 * @returns {{ outside: string[][], foreman: string[][] }}
 */
function outsideForeman(records) {
  const start = records.findIndex(record => record[0] === FOREMAN_BLOCK);
  const contract = records.findIndex(record => record[0] === 'قيمة العقد');
  if (start < 0) return { outside: records, foreman: [] };
  const middle = records.slice(start, contract);
  const moveAt = middle.findIndex(record => record[0] === MOVE_TITLE);
  const foreman = (moveAt < 0 ? middle : middle.slice(0, moveAt)).filter(record => !(record.length === 1 && record[0] === ''));
  return { outside: records.slice(0, start).concat(records.slice(contract)), foreman };
}

/**
 * @returns {ProjectExportApi}
 */
function projectExportWithReturnsOn() {
  const ledgerId = require.resolve('../public/ledger.js');
  const exportId = require.resolve('../public/project-export.js');
  const savedLedger = require.cache[ledgerId];
  const savedExport = require.cache[exportId];
  returnsOn.installInRequireCache();
  delete require.cache[exportId];
  const loaded = require('../public/project-export.js');
  require.cache[ledgerId] = savedLedger;
  require.cache[exportId] = savedExport;
  return loaded;
}

/**
 * Holding, owed and settled, plus the spentAll filters.
 * @returns {ProjectExportInput}
 */
function equationInput() {
  return custodyInput({
    foremen: [
      { id: 'fh', name: 'حامد', projectId: 'p1' },
      { id: 'fo', name: 'عمر', projectId: 'p1' },
      { id: 'fs', name: 'سامر', projectId: 'p1' },
    ],
    entries: [
      entry({ id: 'e-here', foremanId: 'fh', amount: 20000, projectId: 'p1' }),
      entry({ id: 'e-other', foremanId: 'fh', amount: 10000, projectId: 'p2' }),
      entry({ id: 'e-ret', foremanId: 'fh', amount: 4000, projectId: 'p2', entryType: 'materialReturn' }),
      entry({ id: 'e-refused', foremanId: 'fh', amount: 99999, projectId: 'p2' }),
      entry({ id: 'e-falsy', foremanId: 'fh', amount: 11111, projectId: 'p2' }),
      entry({ id: 'e-base', foremanId: 'fh', amount: 7000, projectId: 'p2' }),
      entry({ id: 'e-rev', foremanId: 'fh', amount: 7000, projectId: 'p2', isReversal: true, reversesEntryId: 'e-base' }),
      entry({ id: 'e-income', foremanId: 'fh', amount: 50000, projectId: 'p2', direction: 'income', entryType: 'clientPayment' }),
      entry({ id: 'e-nan', foremanId: 'fh', amount: NaN, projectId: 'p2' }),
      entry({ id: 'e-owed', foremanId: 'fo', amount: 25000, projectId: 'p1' }),
      entry({ id: 'e-set', foremanId: 'fs', amount: 5000, projectId: 'p1' }),
    ],
    foremanMoves: [
      move({ id: 'h-adv', foremanId: 'fh', kind: 'advance', amount: 100000, date: '2026-01-01' }),
      move({ id: 'h-ret', foremanId: 'fh', kind: 'return', amount: 5000, date: '2026-01-02' }),
      move({ id: 'o-adv', foremanId: 'fo', kind: 'advance', amount: 10000, date: '2026-01-01' }),
      move({ id: 's-adv', foremanId: 'fs', kind: 'advance', amount: 8000, date: '2026-01-01' }),
      move({ id: 's-ret', foremanId: 'fs', kind: 'return', amount: 3000, date: '2026-01-02' }),
    ],
    syncErrors: { 'e-refused': 'bad', 'e-falsy': false },
  });
}

test('T1 sub-table sits after the foreman lines and before قيمة العقد', () => {
  const doc = splitDocument(ProjectExport.projectExportToCSV(build(custodyInput({
    foremanMoves: [move({ id: 'mv', foremanId: 'f1', kind: 'advance', amount: 10, date: '2026-01-01' })],
  }))));
  const foremanAt = doc.summary.findIndex(record => record[0] === FOREMAN_BLOCK);
  const contractAt = doc.summary.findIndex(record => record[0] === 'قيمة العقد');
  const moveAt = doc.summary.findIndex(record => record[0] === MOVE_TITLE);
  assert.ok(foremanAt >= 0);
  assert.ok(moveAt > foremanAt);
  assert.ok(moveAt < contractAt);
  assert.equal(doc.summary.slice(0, foremanAt).some(record => record[0] === MOVE_TITLE), false);
  assert.deepEqual(doc.summary[moveAt - 1], ['']);
  assert.equal(doc.summary[foremanAt + 1][0], 'اسم الخلفة');
  assert.deepEqual(doc.summary[moveAt], [MOVE_TITLE]);
  assert.deepEqual(doc.summary[moveAt + 1], MOVE_HEADER);
  assert.equal(doc.summary[moveAt + 1].length, 12);
  assert.deepEqual(doc.summary[contractAt - 1], ['']);
  assert.ok(doc.summary.slice(contractAt).every(record => record[0] !== MOVE_TITLE));
});

test('T2 literal movement records, including a quoted note and a return', () => {
  const doc = splitDocument(ProjectExport.projectExportToCSV(build(custodyInput({
    foremen: [{ id: 'f1', name: 'أبو جاسم', projectId: 'p1' }],
    entries: [entry({ id: 'e1', foremanId: 'f1', amount: 3000 })],
    foremanMoves: [
      move({ id: 'mv-adv', foremanId: 'f1', kind: 'advance', amount: 100000, date: '2026-01-01', note: 'قال "تم", سلّم' }),
      move({ id: 'mv-set', foremanId: 'f1', kind: 'settle', amount: 40000, date: '2026-01-02', note: 'تسديد' }),
      move({ id: 'mv-ret', foremanId: 'f1', kind: 'return', amount: 10000, date: '2026-01-03', note: 'باقي' }),
    ],
  }))));
  const block = movementBlock(doc.summary);
  assert.ok(block);
  assert.deepEqual(block.lines, [
    ['2026-01-01', 'أبو جاسم', 'سلفة', '100000', '100000', '100000', 'قال "تم", سلّم', 'لا', '', '', '', 'mv-adv'],
    ['2026-01-02', 'أبو جاسم', 'تسديد', '40000', '40000', '40000', 'تسديد', 'لا', '', '', '', 'mv-set'],
    ['2026-01-03', 'أبو جاسم', 'مرتجع للشركة', '10000', '10000', '-10000', 'باقي', 'لا', '', '', '', 'mv-ret'],
  ]);
});

test('T3 custody equation in holding, owed and settled, including a refund on another project', () => {
  const built = build(equationInput());
  const byId = Object.fromEntries(built.summary.foremen.map(foreman => [foreman.foremanId, foreman]));
  assert.equal(byId.fh.remaining, 57889);
  assert.equal(byId.fh.owedToForeman, 0);
  assert.equal(byId.fh.spentAll, 37111);
  assert.equal(byId.fo.remaining, 0);
  assert.equal(byId.fo.owedToForeman, 15000);
  assert.equal(byId.fo.spentAll, 25000);
  assert.equal(byId.fs.remaining, 0);
  assert.equal(byId.fs.owedToForeman, 0);
  assert.equal(byId.fs.spentAll, 5000);
  assertCustodyEquation(built);
  const onExport = projectExportWithReturnsOn();
  const onBuilt = onExport.buildProjectExport(equationInput());
  assert.ok(onBuilt);
  const onHolding = onBuilt.summary.foremen.find(foreman => foreman.foremanId === 'fh');
  assert.ok(onHolding);
  assert.equal(onHolding.spentAll, 37111);
  assert.equal(onHolding.remaining, 57889);
  assertCustodyEquation(onBuilt);
  assert.equal(onExport.projectExportToCSV(onBuilt).includes(MOVE_TITLE), true);
});

test('T3b the foreman summary header has five cells and the fifth is spentAll', () => {
  const built = build(equationInput());
  const doc = splitDocument(ProjectExport.projectExportToCSV(built));
  const header = doc.summary.find(record => record[0] === 'اسم الخلفة');
  assert.ok(header);
  assert.equal(header.length, 5);
  assert.equal(header[4], 'إجمالي المصروف بكل المشاريع');
  const holding = built.summary.foremen.find(foreman => foreman.foremanId === 'fh');
  assert.ok(holding);
  assert.notEqual(holding.spentAll, holding.spentHere);
  assert.equal(holding.spentHere, 20000);
  for (const foreman of built.summary.foremen) {
    const line = doc.summary.find(record => record[0] === foreman.name);
    assert.ok(line, foreman.foremanId);
    assert.equal(line[4], String(foreman.spentAll));
    assert.equal(line.length, 5);
  }
});

test('T3c spentAll drops a refused expense, keeps a falsy error, nets a reversal, and skips income and NaN', () => {
  const built = build(equationInput());
  const holding = built.summary.foremen.find(foreman => foreman.foremanId === 'fh');
  assert.ok(holding);
  assert.equal(holding.spentAll, 37111);
});

test('T4 الكلفة الكلية and the three figure lines match the base output', () => {
  const doc = splitDocument(ProjectExport.projectExportToCSV(build(goldenInput())));
  assert.deepEqual(doc.summary.find(record => record[0] === 'المقبوض'), BASE_PINS.received);
  assert.deepEqual(doc.summary.find(record => record[0] === 'المصروف'), BASE_PINS.spent);
  assert.deepEqual(doc.summary.find(record => record[0] === 'الكلفة الكلية'), BASE_PINS.totalCost);
  assert.deepEqual(doc.summary.find(record => record[0] === 'الربح'), BASE_PINS.profit);
});

test('T5 مطابقة الصفوف matches the base output and checks.ok is unchanged', () => {
  const built = build(goldenInput());
  const doc = splitDocument(ProjectExport.projectExportToCSV(built));
  assert.deepEqual(doc.summary[doc.summary.length - 1], BASE_PINS.check);
  assert.equal(built.summary.checks.ok, BASE_PINS.checksOk);
});

test('T6 records outside the foreman block match the base, and the first four foreman cells match', () => {
  const doc = splitDocument(ProjectExport.projectExportToCSV(build(goldenInput())));
  const actual = outsideForeman(doc.summary);
  const expected = outsideForeman(BASE_PINS.summary);
  assert.deepEqual(actual.outside, expected.outside);
  assert.deepEqual(actual.foreman.map(record => record.slice(0, 4)), expected.foreman.map(record => record.slice(0, 4)));
});

test('T7 a reversal pair cancels, and an empty or non-string reason leaves البيان empty', () => {
  const doc = splitDocument(ProjectExport.projectExportToCSV(build(custodyInput({
    foremanMoves: [
      move({ id: 'orig', foremanId: 'f1', kind: 'advance', amount: 100000, date: '2026-02-01', note: 'اصل' }),
      move({
        id: 'rev_orig',
        foremanId: 'f1',
        kind: 'advance',
        amount: 100000,
        date: '2026-02-02',
        isReversal: true,
        reversesMoveId: 'orig',
        reversalReason: 'سُجّلت مرتين',
        note: '',
      }),
      move({ id: 'empty-orig', foremanId: 'f1', kind: 'advance', amount: 10, date: '2026-02-03', note: 'اصل' }),
      move({
        id: 'rev_empty',
        foremanId: 'f1',
        kind: 'advance',
        amount: 10,
        date: '2026-02-04',
        isReversal: true,
        reversesMoveId: 'empty-orig',
        reversalReason: '',
        note: 'لا يظهر',
      }),
      move({ id: 'bad-orig', foremanId: 'f1', kind: 'advance', amount: 10, date: '2026-02-05' }),
      move({
        id: 'rev_bad',
        foremanId: 'f1',
        kind: 'advance',
        amount: 10,
        date: '2026-02-06',
        isReversal: true,
        reversesMoveId: 'bad-orig',
        reversalReason: 12,
        note: 'ولا هذا',
      }),
    ],
  }))));
  const block = movementBlock(doc.summary);
  assert.ok(block);
  const byId = Object.fromEntries(block.lines.map(line => [line[11], line]));
  assert.equal(byId.orig[9], 'rev_orig');
  assert.equal(byId.orig[10], 'معكوس');
  assert.equal(byId.rev_orig[4], '-100000');
  assert.equal(byId.rev_orig[5], '-100000');
  assert.equal(byId.rev_orig[6], 'سُجّلت مرتين');
  assert.equal(byId.rev_orig[7], 'نعم');
  assert.equal(byId.rev_orig[8], 'orig');
  assert.equal(byId.rev_orig[9], '');
  assert.equal(byId.rev_orig[10], 'قيد عكسي');
  assert.equal(byId.rev_empty[6], '');
  assert.equal(byId.rev_bad[6], '');
});

test('T7b an unsent reversal status is قيد عكسي — لم يُرسل', () => {
  const doc = splitDocument(ProjectExport.projectExportToCSV(build(custodyInput({
    outbox: ['rev_unsent'],
    foremanMoves: [
      move({ id: 'unsent-orig', foremanId: 'f1', kind: 'advance', amount: 10, date: '2026-03-01' }),
      move({
        id: 'rev_unsent',
        foremanId: 'f1',
        kind: 'advance',
        amount: 10,
        date: '2026-03-02',
        isReversal: true,
        reversesMoveId: 'unsent-orig',
        reversalReason: 'سبب',
        note: '',
      }),
    ],
  }))));
  const block = movementBlock(doc.summary);
  assert.ok(block);
  const line = block.lines.find(record => record[11] === 'rev_unsent');
  assert.ok(line);
  assert.equal(line[10], 'قيد عكسي — لم يُرسل');
});

test('T8 return effect is negative, its reversal is positive, and settle stays positive', () => {
  const doc = splitDocument(ProjectExport.projectExportToCSV(build(custodyInput({
    foremanMoves: [
      move({ id: 'ret', foremanId: 'f1', kind: 'return', amount: 10000, date: '2026-04-01' }),
      move({
        id: 'rev_ret',
        foremanId: 'f1',
        kind: 'return',
        amount: 10000,
        date: '2026-04-02',
        isReversal: true,
        reversesMoveId: 'ret',
        reversalReason: 'عكس المرتجع',
        note: '',
      }),
      move({ id: 'set', foremanId: 'f1', kind: 'settle', amount: 20000, date: '2026-04-03' }),
    ],
  }))));
  const block = movementBlock(doc.summary);
  assert.ok(block);
  const byId = Object.fromEntries(block.lines.map(line => [line[11], line]));
  assert.equal(byId.ret[5], '-10000');
  assert.equal(byId.rev_ret[4], '-10000');
  assert.equal(byId.rev_ret[5], '10000');
  assert.equal(byId.set[5], '20000');
});

test('T9 a truthy refusal, an unknown kind and a missing id are dropped; a falsy error and an unsent move stay', () => {
  const doc = splitDocument(ProjectExport.projectExportToCSV(build(custodyInput({
    outbox: ['unsent'],
    syncErrors: { bad: 'refused', falsy: false },
    foremanMoves: [
      move({ id: 'ok', foremanId: 'f1', kind: 'advance', amount: 1, date: '2026-05-01' }),
      move({ id: 'bad', foremanId: 'f1', kind: 'advance', amount: 2, date: '2026-05-02' }),
      move({ id: 'falsy', foremanId: 'f1', kind: 'settle', amount: 3, date: '2026-05-03' }),
      move({ id: 'unsent', foremanId: 'f1', kind: 'advance', amount: 4, date: '2026-05-04' }),
      move({ id: 'weird', foremanId: 'f1', kind: 'gift', amount: 5, date: '2026-05-05' }),
      move({ foremanId: 'f1', kind: 'advance', amount: 6, date: '2026-05-06' }),
    ],
  }))));
  const block = movementBlock(doc.summary);
  assert.ok(block);
  const ids = block.lines.map(line => line[11]);
  assert.deepEqual(ids, ['ok', 'falsy', 'unsent']);
  const unsent = block.lines.find(line => line[11] === 'unsent');
  assert.ok(unsent);
  assert.equal(unsent[10], 'لم يُرسل');
});

test('T10 an other-project foreman is listed with the suffix and an unlisted foreman is absent', () => {
  const doc = splitDocument(ProjectExport.projectExportToCSV(build(custodyInput({
    foremen: [
      { id: 'home', name: 'محلي', projectId: 'p1' },
      { id: 'other', name: 'سعد', projectId: 'p2' },
      { id: 'away', name: 'بعيد', projectId: 'p2' },
    ],
    entries: [entry({ id: 'e-other', foremanId: 'other', amount: 20000, projectId: 'p1' })],
    foremanMoves: [
      move({ id: 'm-home', foremanId: 'home', kind: 'advance', amount: 1000, date: '2026-01-01' }),
      move({ id: 'm-other', foremanId: 'other', kind: 'advance', amount: 5000, date: '2026-01-02' }),
      move({ id: 'm-away', foremanId: 'away', kind: 'advance', amount: 9000, date: '2026-01-03' }),
    ],
  }))));
  const names = doc.summary.filter(record => record[0] === 'محلي' || record[0] === 'سعد (خلفة مشروع ثاني)' || String(record[0]).startsWith('بعيد'));
  assert.deepEqual(names.map(record => record[0]), ['محلي', 'سعد (خلفة مشروع ثاني)']);
  const block = movementBlock(doc.summary);
  assert.ok(block);
  assert.deepEqual(block.lines.map(line => line[11]), ['m-home', 'm-other']);
  assert.equal(block.lines.find(line => line[11] === 'm-other')[1], 'سعد (خلفة مشروع ثاني)');
});

test('T11 empty state, no empty line when moves exist, and no block without foremen', () => {
  const empty = splitDocument(ProjectExport.projectExportToCSV(build(custodyInput({ foremanMoves: [] }))));
  const emptyBlock = movementBlock(empty.summary);
  assert.ok(emptyBlock);
  assert.deepEqual(emptyBlock.lines, [['لا توجد حركات عهدة']]);
  const filled = splitDocument(ProjectExport.projectExportToCSV(build(custodyInput({
    foremanMoves: [move({ id: 'mv', foremanId: 'f1', kind: 'advance', amount: 1, date: '2026-01-01' })],
  }))));
  const filledText = filled.summary.map(record => record.join(',')).join('\n');
  assert.equal(filledText.includes('لا توجد حركات عهدة'), false);
  const none = splitDocument(ProjectExport.projectExportToCSV(build(custodyInput({
    foremen: [],
    entries: [entry({ id: 'e1', amount: 10 })],
    foremanMoves: [move({ id: 'mv', foremanId: 'f1', kind: 'advance', amount: 1, date: '2026-01-01' })],
  }))));
  assert.equal(none.summary.some(record => record[0] === FOREMAN_BLOCK), false);
  assert.equal(none.summary.some(record => record[0] === MOVE_TITLE), false);
  assert.equal(none.summary.some(record => record[0] === 'لا توجد حركات عهدة'), false);
});

test('T12 escaping matches the base csvCell output', () => {
  const csv = ProjectExport.projectExportToCSV(build(custodyInput({
    foremanMoves: [
      move({ id: 'formula', foremanId: 'f1', kind: 'advance', amount: 1, date: '2026-01-01', note: '=SUM(A1)' }),
      move({ id: 'plus', foremanId: 'f1', kind: 'advance', amount: 1, date: '2026-01-02', note: '+1' }),
      move({ id: 'minus', foremanId: 'f1', kind: 'advance', amount: 1, date: '2026-01-03', note: '-100' }),
      move({ id: 'comma', foremanId: 'f1', kind: 'advance', amount: 1, date: '2026-01-04', note: 'قال "تم", سلّم' }),
      move({ id: 'newline', foremanId: 'f1', kind: 'advance', amount: 1, date: '2026-01-05', note: 'سطر\nثاني' }),
      move({ id: 'reason-orig', foremanId: 'f1', kind: 'advance', amount: 1, date: '2026-01-06' }),
      move({
        id: 'rev_reason',
        foremanId: 'f1',
        kind: 'advance',
        amount: 1,
        date: '2026-01-07',
        isReversal: true,
        reversesMoveId: 'reason-orig',
        reversalReason: '=SUM(A1)',
        note: 'not-the-reason',
      }),
    ],
  })));
  const block = movementBlock(splitDocument(csv).summary);
  assert.ok(block);
  const byId = Object.fromEntries(block.lines.map(line => [line[11], line]));
  assert.equal(byId.formula[6], BASE_PINS.csvCell.formula);
  assert.equal(byId.plus[6], BASE_PINS.csvCell.plus);
  assert.equal(byId.minus[6], BASE_PINS.csvCell.minus);
  assert.equal(byId.comma[6], 'قال "تم", سلّم');
  assert.equal(byId.newline[6], 'سطر\nثاني');
  assert.equal(byId.rev_reason[6], BASE_PINS.csvCell.formula);
  assert.equal(csv.includes(BASE_PINS.csvCell.formula), true);
  assert.equal(csv.includes(BASE_PINS.csvCell.comma), true);
  assert.equal(csv.includes(BASE_PINS.csvCell.newline), true);
});

test('T13 a missing or NaN amount leaves the money cells empty and out of the sum', () => {
  const built = build(custodyInput({
    foremanMoves: [
      move({ id: 'miss', foremanId: 'f1', kind: 'advance', date: '2026-04-01' }),
      move({ id: 'nan', foremanId: 'f1', kind: 'advance', amount: NaN, date: '2026-04-02' }),
      move({ id: 'real', foremanId: 'f1', kind: 'advance', amount: 1000, date: '2026-04-03' }),
    ],
  }));
  const block = movementBlock(splitDocument(ProjectExport.projectExportToCSV(built)).summary);
  assert.ok(block);
  const byId = Object.fromEntries(block.lines.map(line => [line[11], line]));
  for (const id of ['miss', 'nan']) {
    assert.equal(byId[id][3], '');
    assert.equal(byId[id][4], '');
    assert.equal(byId[id][5], '');
    assert.notEqual(byId[id][3], 'NaN');
  }
  let effect = 0;
  for (const item of built.summary.foremanMoves) if (item.custodyEffect != null) effect += item.custodyEffect;
  assert.equal(effect, 1000);
});

test('T14 sort is date, then foreman, then device, then id, with empty dates last', () => {
  const moves = [
    move({ id: 'a-none', foremanId: 'fa', kind: 'advance', amount: 1 }),
    move({ id: 'a-m2', foremanId: 'fa', kind: 'advance', amount: 1, date: '2026-01-02', createdAtDevice: 9 }),
    move({ id: 'b-late', foremanId: 'fb', kind: 'advance', amount: 1, date: '2026-01-04', createdAtDevice: 1 }),
    move({ id: 'a-a', foremanId: 'fa', kind: 'advance', amount: 1, date: '2026-01-02', createdAtDevice: 5 }),
    move({ id: 'a-jan3', foremanId: 'fa', kind: 'advance', amount: 1, date: '2026-01-03', createdAtDevice: 1 }),
    move({ id: 'b-early', foremanId: 'fb', kind: 'advance', amount: 1, date: '2026-01-01', createdAtDevice: 1 }),
    move({ id: 'a-z', foremanId: 'fa', kind: 'advance', amount: 1, date: '2026-01-02', createdAtDevice: 2 }),
    move({ id: 'a-m1', foremanId: 'fa', kind: 'advance', amount: 1, date: '2026-01-02', createdAtDevice: 9 }),
  ];
  const expected = ['b-early', 'a-z', 'a-a', 'a-m1', 'a-m2', 'a-jan3', 'b-late', 'a-none'];
  const input = custodyInput({
    foremen: [
      { id: 'fa', name: 'أ', projectId: 'p1' },
      { id: 'fb', name: 'ب', projectId: 'p1' },
    ],
    foremanMoves: moves,
  });
  const reversed = custodyInput({
    foremen: [
      { id: 'fb', name: 'ب', projectId: 'p1' },
      { id: 'fa', name: 'أ', projectId: 'p1' },
    ],
    foremanMoves: moves.slice().reverse(),
  });
  const first = ProjectExport.projectExportToCSV(build(input));
  const second = ProjectExport.projectExportToCSV(build(reversed));
  assert.equal(first, second);
  const block = movementBlock(splitDocument(first).summary);
  assert.ok(block);
  assert.deepEqual(block.lines.map(line => line[11]), expected);
});

test('T15 three time zones print the Baghdad day of a 22:30 UTC server stamp', () => {
  const input = custodyInput({
    foremanMoves: [move({
      id: 'mv-tz',
      foremanId: 'f1',
      kind: 'advance',
      amount: 10,
      createdAtServer: Date.parse('2026-06-15T22:30:00.000Z'),
      createdAtDevice: Date.parse('2026-06-10T12:00:00.000Z'),
    })],
  });
  const script = `
    const ProjectExport = require(${JSON.stringify(require.resolve('../public/project-export.js'))});
    const built = ProjectExport.buildProjectExport(${JSON.stringify(input)});
    if (!built) process.exit(1);
    process.stdout.write(ProjectExport.projectExportToCSV(built));
  `;
  const texts = ['UTC', 'Asia/Baghdad', 'America/New_York'].map(zone => {
    const res = spawnSync(process.execPath, ['-e', script], { env: { ...process.env, TZ: zone }, encoding: 'utf8' });
    assert.equal(res.status, 0, zone + ' ' + res.stderr);
    return res.stdout;
  });
  assert.equal(texts[0], texts[1]);
  assert.equal(texts[1], texts[2]);
  const block = movementBlock(splitDocument(texts[0]).summary);
  assert.ok(block);
  assert.equal(block.lines[0][0], '2026-06-16');
  assert.equal(block.lines[0][10].includes('التاريخ يوم تسجيله بالسيرفر'), true);
  assert.equal(block.lines[0][10].includes('التاريخ يوم إدخاله بالتلفون'), false);
});

test('T16 an invalid own date falls back, and the server day wins over the phone day', () => {
  const server = Date.parse('2026-06-15T22:30:00.000Z');
  const device = Date.parse('2026-06-01T00:00:00.000Z');
  const doc = splitDocument(ProjectExport.projectExportToCSV(build(custodyInput({
    foremanMoves: [
      move({ id: 'own-bad', foremanId: 'f1', kind: 'advance', amount: 1, date: '15/06/2026', createdAtServer: server, createdAtDevice: device }),
      move({ id: 'server', foremanId: 'f1', kind: 'advance', amount: 1, createdAtServer: server, createdAtDevice: device }),
      move({ id: 'phone', foremanId: 'f1', kind: 'advance', amount: 1, createdAtDevice: device }),
    ],
  }))));
  const block = movementBlock(doc.summary);
  assert.ok(block);
  const byId = Object.fromEntries(block.lines.map(line => [line[11], line]));
  assert.equal(byId['own-bad'][0], '2026-06-16');
  assert.equal(byId['own-bad'][10].includes('التاريخ يوم تسجيله بالسيرفر'), true);
  assert.equal(byId['own-bad'][10].includes('التاريخ يوم إدخاله بالتلفون'), false);
  assert.equal(byId.server[0], '2026-06-16');
  assert.equal(byId.server[10], 'التاريخ يوم تسجيله بالسيرفر');
  assert.equal(byId.phone[0], '2026-06-01');
  assert.equal(byId.phone[10], 'التاريخ يوم إدخاله بالتلفون');
});

test('T17 main rows and من عهدة cells match the base output', () => {
  const doc = splitDocument(ProjectExport.projectExportToCSV(build(goldenInput())));
  assert.deepEqual(doc.rows, BASE_PINS.rows);
  assert.deepEqual(
    doc.rows.filter(record => record[20]).map(record => ({ id: record[1], cell: record[20] })),
    BASE_PINS.custody,
  );
});

test('T18 a zero-amount return and a zero-amount reversal store 0, not -0, and print 0', () => {
  const built = build(custodyInput({
    foremanMoves: [
      move({ id: 'z-ret', foremanId: 'f1', kind: 'return', amount: 0, date: '2026-03-01' }),
      move({ id: 'z-orig', foremanId: 'f1', kind: 'advance', amount: 0, date: '2026-03-01' }),
      move({
        id: 'rev_z',
        foremanId: 'f1',
        kind: 'advance',
        amount: 0,
        date: '2026-03-02',
        isReversal: true,
        reversesMoveId: 'z-orig',
        reversalReason: 'صفر',
        note: '',
      }),
    ],
  }));
  const ret = built.summary.foremanMoves.find(item => item.id === 'z-ret');
  const rev = built.summary.foremanMoves.find(item => item.id === 'rev_z');
  assert.ok(ret);
  assert.ok(rev);
  assert.equal(Object.is(ret.signedAmount, 0), true);
  assert.equal(Object.is(ret.custodyEffect, 0), true);
  assert.equal(Object.is(rev.signedAmount, 0), true);
  assert.equal(Object.is(rev.custodyEffect, 0), true);
  const block = movementBlock(splitDocument(ProjectExport.projectExportToCSV(built)).summary);
  assert.ok(block);
  const byId = Object.fromEntries(block.lines.map(line => [line[11], line]));
  assert.equal(byId['z-ret'][3], '0');
  assert.equal(byId['z-ret'][4], '0');
  assert.equal(byId['z-ret'][5], '0');
  assert.equal(byId.rev_z[4], '0');
  assert.equal(byId.rev_z[5], '0');
});

test('T19 a refused reversal does not mark its original معكوس', () => {
  const doc = splitDocument(ProjectExport.projectExportToCSV(build(custodyInput({
    syncErrors: { rev_orig: 'refused' },
    foremanMoves: [
      move({ id: 'orig', foremanId: 'f1', kind: 'advance', amount: 100, date: '2026-07-01', note: 'اصل' }),
      move({
        id: 'rev_orig',
        foremanId: 'f1',
        kind: 'advance',
        amount: 100,
        date: '2026-07-02',
        isReversal: true,
        reversesMoveId: 'orig',
        reversalReason: 'خطأ',
        note: '',
      }),
    ],
  }))));
  const block = movementBlock(doc.summary);
  assert.ok(block);
  assert.deepEqual(block.lines.map(line => line[11]), ['orig']);
  assert.equal(block.lines[0][9], '');
  assert.equal(block.lines[0][10].includes('معكوس'), false);
});

test('T20 every movement line has 12 fields and the empty line has 1', () => {
  const filled = splitDocument(ProjectExport.projectExportToCSV(build(custodyInput({
    foremanMoves: [move({ id: 'q', foremanId: 'f1', kind: 'advance', amount: 1, date: '2026-01-01', note: 'a,"b"\nc' })],
  }))));
  const filledBlock = movementBlock(filled.summary);
  assert.ok(filledBlock);
  assert.equal(filledBlock.header.length, 12);
  for (const line of filledBlock.lines) assert.equal(line.length, 12);
  assert.equal(filledBlock.lines[0][6], 'a,"b"\nc');
  const empty = splitDocument(ProjectExport.projectExportToCSV(build(custodyInput({ foremanMoves: [] }))));
  const emptyBlock = movementBlock(empty.summary);
  assert.ok(emptyBlock);
  assert.equal(emptyBlock.lines.length, 1);
  assert.equal(emptyBlock.lines[0].length, 1);
  assert.deepEqual(emptyBlock.lines[0], ['لا توجد حركات عهدة']);
});

test('T21 isReversal 1 signs the row and marks the original, without the قيد عكسي word', () => {
  const doc = splitDocument(ProjectExport.projectExportToCSV(build(custodyInput({
    foremanMoves: [
      move({ id: 'orig', foremanId: 'f1', kind: 'advance', amount: 100, date: '2026-08-01' }),
      move({
        id: 'rev-num',
        foremanId: 'f1',
        kind: 'advance',
        amount: 100,
        date: '2026-08-02',
        isReversal: 1,
        reversesMoveId: 'orig',
        reversalReason: 'لا يُطبع',
        note: '',
      }),
    ],
  }))));
  const block = movementBlock(doc.summary);
  assert.ok(block);
  const byId = Object.fromEntries(block.lines.map(line => [line[11], line]));
  assert.equal(byId['rev-num'][4], '-100');
  assert.equal(byId['rev-num'][5], '-100');
  assert.equal(byId['rev-num'][7], 'لا');
  assert.equal(byId['rev-num'][10].includes('قيد عكسي'), false);
  assert.equal(byId.orig[9], 'rev-num');
  assert.equal(byId.orig[10].includes('معكوس'), true);
});
