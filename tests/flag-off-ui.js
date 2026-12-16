'use strict';

// Flag-off screen capture. Both flags stay false. Supply rows sit in the store
// and no screen reads them. index.html, sw.js and the version line are not rendered.

const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.join(__dirname, '..');
const PUBLIC = path.join(ROOT, 'public');

/** @type {any} */
const RealDate = Date;
const FIXED_MS = RealDate.UTC(2026, 11, 1, 0, 0, 0);

/**
 * @param {...unknown} args
 */
function FixedDate(...args) {
  if (!new.target) return new RealDate(FIXED_MS).toString();
  if (args.length === 0) return new RealDate(FIXED_MS);
  return Reflect.construct(RealDate, args);
}
FixedDate.now = function now() {
  return FIXED_MS;
};
FixedDate.parse = RealDate.parse;
FixedDate.UTC = RealDate.UTC;
FixedDate.prototype = RealDate.prototype;

function today() {
  const date = new RealDate(FIXED_MS);
  const month = String(date.getUTCMonth() + 1).padStart(2, '0');
  const day = String(date.getUTCDate()).padStart(2, '0');
  return date.getUTCFullYear() + '-' + month + '-' + day;
}

/**
 * @returns {Record<string, unknown>}
 */
function dataset() {
  const base = /** @type {Record<string, any>} */ (
    JSON.parse(JSON.stringify(require('./fixtures/flag-off-supply-fixture')))
  );
  base.projects.forEach((/** @type {{ status?: string }} */ row) => {
    row.status = 'active';
  });
  base.agreements.forEach((/** @type {{ id?: string, materials?: string }} */ row) => {
    if (row.id === 'ag-unit') row.materials = 'laborOnly';
  });
  base.materialMoves = [
    {
      id: 'sm-1',
      docType: 'materialMove',
      move: 'supply',
      agreementId: 'ag-unit',
      partyId: 'party-1',
      projectId: 'p-school',
      purchaseId: 'buy-brick',
      qty: 1000,
      unit: 'قطعة',
      value: 150000,
      deduct: false,
      txnDate: '2026-10-12',
      createdAtServer: null,
    },
    {
      id: 'sm-back',
      docType: 'materialMove',
      move: 'return',
      agreementId: 'ag-unit',
      partyId: 'party-1',
      projectId: 'p-school',
      purchaseId: 'buy-brick',
      qty: 10,
      unit: 'قطعة',
      value: 1500,
      deduct: false,
      txnDate: '2026-10-20',
      createdAtServer: 8,
    },
  ];
  base.entries.push({
    id: 'gone-1',
    projectId: 'p-gone',
    direction: 'expense',
    entryType: 'materials',
    amount: 1000,
    currency: 'IQD',
    entryDate: '2026-10-03',
    description: 'شراء على مشروع محذوف',
    partyName: 'بائع',
    isReversal: false,
    qty: 4,
    unit: 'قطعة',
    createdBy: 'u-ameer',
    createdByName: 'أمير',
    deviceId: 'phone',
  });
  base.syncErrors = {};
  base.goneProjectNames = { 'p-gone': 'مشروع راح' };
  return base;
}

/**
 * @param {string} name
 * @param {string} html
 */
function section(name, html) {
  if (typeof html !== 'string' || html.length === 0) throw new Error(name + ' rendered nothing');
  return '# ' + name + '\n' + html + '\n';
}

/**
 * @param {vm.Context} sandbox
 * @param {string} file
 * @param {(src: string) => string} [patch]
 */
function load(sandbox, file, patch) {
  let src = fs.readFileSync(path.join(PUBLIC, file), 'utf8');
  if (patch) src = patch(src);
  vm.runInContext(src, sandbox, { filename: file });
}

/**
 * The snapshot test calls this and compares the string. It does not write a file.
 * @returns {string}
 */
function capture() {
  const data = dataset();
  /** @type {Record<string, unknown>} */
  const store = {
    parties: data.parties,
    agreements: data.agreements,
    accountTxns: data.accountTxns,
    projects: data.projects,
    foremen: data.foremen,
    foremanMoves: data.moves,
    entries: data.entries,
    materialMoves: data.materialMoves,
    outbox: [],
    syncErrors: {},
    statementApprovals: [],
    goneProjectNames: data.goneProjectNames,
    users: [],
    finance: {},
    subcontracts: [],
    subcontractTerms: {},
    subcontractAmendments: [],
    laborReviews: [],
    rejectedExportedIds: [],
  };
  const owner = /** @type {{ uid: string, role: string, active: boolean, displayName: string }} */ (data.owner);
  const el = () => ({
    value: '',
    hidden: false,
    textContent: '',
    innerHTML: '',
    dataset: {},
    href: '',
    children: /** @type {unknown[]} */ ([]),
    classList: { toggle() {} },
    addEventListener() {},
    setAttribute() {},
    removeAttribute() {},
    append() {},
    appendChild() {},
    querySelector() {
      return null;
    },
  });
  const sandbox = {
    console,
    Date: FixedDate,
    today,
    uuid: () => 'ui-form',
    deviceId: 'phone',
    demoRole: () => '',
    queueDoc() {},
    me: () => owner,
    location: { hash: '', search: '' },
    navigator: { onLine: true },
    PeopleDir: {
      createLoader() {
        return {};
      },
      TIMEOUT_MS: 1,
      RENDER_ERROR: '',
    },
    withTimeout(/** @type {Promise<unknown>} */ p) {
      return p;
    },
    ensureFirebase: () => Promise.resolve({ listUsers: () => Promise.resolve([]) }),
    document: {
      addEventListener() {},
      querySelector() {
        return null;
      },
      querySelectorAll() {
        return [];
      },
      createElement: () => el(),
      createElementNS: () => el(),
      documentElement: { dir: 'rtl' },
      body: { dataset: {} },
    },
    addEventListener() {},
    $(/** @type {string} */ sel) {
      const id = String(sel || '').replace(/^#/, '');
      if (id === 'app-version' || id === 'app-version-home' || id === 'outbox' || id === 'print-root') return null;
      return el();
    },
    get(/** @type {string} */ key, /** @type {unknown} */ fallback) {
      return Object.prototype.hasOwnProperty.call(store, key) ? store[key] : fallback;
    },
    set(/** @type {string} */ key, /** @type {unknown} */ value) {
      store[key] = value;
      return Promise.resolve();
    },
    K: {
      projects: 'projects',
      entries: 'entries',
      outbox: 'outbox',
      users: 'users',
      finance: 'finance',
      subcontracts: 'subcontracts',
      terms: 'subcontractTerms',
      amendments: 'subcontractAmendments',
      foremen: 'foremen',
      foremanMoves: 'foremanMoves',
      parties: 'parties',
      agreements: 'agreements',
      accountTxns: 'accountTxns',
      statementApprovals: 'statementApprovals',
      laborReviews: 'laborReviews',
      materialMoves: 'materialMoves',
      syncErrors: 'syncErrors',
      goneProjectNames: 'goneProjectNames',
      rejectedExportedIds: 'rejectedExportedIds',
    },
  };
  /** @type {any} */ (sandbox).window = sandbox;
  /** @type {any} */ (sandbox).globalThis = sandbox;
  vm.createContext(sandbox);
  // The deleted-project sentence is the sync-status constant. Set it after that file loads.
  load(sandbox, 'ledger.js');
  load(sandbox, 'dom-safe.js');
  load(sandbox, 'sync-status.js');
  load(sandbox, 'accounts.js');
  load(sandbox, 'material-supply.js');
  load(sandbox, 'accounts-view.js', src =>
    src.replace('    agreementCardBody,\n', '    agreementCardBody,\n    overviewHtml,\n'),
  );
  load(sandbox, 'accounts-statement.js');
  load(sandbox, 'accounts-work.js', src => src.replace('  return {\n    install,\n', '  return {\n    agreementDetail,\n    install,\n'));
  const box = /** @type {any} */ (sandbox);
  if (typeof box.AccountsView.overviewHtml !== 'function') throw new Error('overviewHtml was not exposed');
  if (typeof box.AccountWork.agreementDetail !== 'function') throw new Error('agreementDetail was not exposed');
  store.syncErrors = { 'gone-1': box.SyncStatus.PROJECT_DELETED };
  load(sandbox, 'render.js', src => src + '\nglobalThis.__views = views;\n');
  const views = box.__views;
  const model = box.AccountsView.modelFor(owner);
  const agreements = /** @type {readonly object[]} */ (data.agreements);
  const cards = agreements
    .map(row =>
      '<div class="card">' +
      box.AccountsView.agreementCardBody(row, { parties: data.parties, projects: data.projects, mark: '' }) +
      '</div>',
    )
    .join('');
  const booked = box.AccountStatement.periodStatement({
    docs: data.accountTxns,
    approvals: [],
    syncErrors: {},
    outbox: [],
    partyId: data.partyId,
    projectId: data.projectId,
    periodKind: 'month',
    periodStart: data.periodStart,
    periodEnd: data.periodEnd,
    today: today(),
  });
  if (!booked) throw new Error('periodStatement returned nothing');
  return [
    section('overviewHtml', box.AccountsView.overviewHtml(model, data.partyId)),
    section('cardHtml', cards),
    section('statementCardHtml', box.AccountStatement.statementCardHtml(booked)),
    section('mustakhlasHtml', box.AccountStatement.mustakhlasHtml(booked)),
    section('agreementDetail', box.AccountWork.agreementDetail('ag-unit')),
    section('purchaseForm', views.entry()),
    section('vendorReturn', views.matreturn('buy-brick')),
    section('purchaseDetail', views.detail('buy-brick')),
    section('rejected', views.rejected()),
  ].join('');
}

module.exports = { capture };

if (require.main === module) process.stdout.write(capture());
