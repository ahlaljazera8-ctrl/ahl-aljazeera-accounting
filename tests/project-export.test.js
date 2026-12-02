const test = require('node:test');
const assert = require('node:assert/strict');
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
    records.push(['اسم الخلفة', 'المتبقي معه', 'مستحق للخلفة', 'منها بهالمشروع: صرف']);
    for (const foreman of summary.foremen) {
      const name = foreman.otherProject ? foreman.name + ' (خلفة مشروع ثاني)' : foreman.name;
      records.push([name, String(foreman.remaining), String(foreman.owedToForeman), String(foreman.spentHere)]);
    }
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
