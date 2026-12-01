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
  'statusKeys', 'enteredBy', 'enteredAt', 'linkedId', 'custodyForemanId', 'custodyForeman',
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
