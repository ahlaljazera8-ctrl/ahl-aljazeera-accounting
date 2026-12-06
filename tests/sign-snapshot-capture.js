'use strict';

const fs = require('fs');
const path = require('path');
const vm = require('vm');

const Ledger = require('../public/ledger.js');
const Accounts = require('../public/accounts.js');
const DomSafe = require('../public/dom-safe.js');
const ProjectExport = require('../public/project-export.js');

/** @type {any} */
const g = globalThis;
const store = {
  foremen: /** @type {any[]} */ ([]),
  foremanMoves: /** @type {any[]} */ ([]),
  entries: /** @type {any[]} */ ([]),
  projects: /** @type {any[]} */ ([]),
  syncErrors: /** @type {Record<string, unknown>} */ ({}),
  outbox: /** @type {string[]} */ ([]),
};
g.Ledger = Ledger;
g.Accounts = Accounts;
g.DomSafe = DomSafe;
g.K = {
  foremen: 'foremen',
  foremanMoves: 'foremanMoves',
  entries: 'entries',
  projects: 'projects',
  syncErrors: 'syncErrors',
  outbox: 'outbox',
};
g.get = (key, fallback) => (Object.prototype.hasOwnProperty.call(store, key) ? store[key] : fallback);
g.set = (key, value) => {
  store[key] = value;
  return Promise.resolve();
};
g.me = () => ({ uid: 'u-ameer', role: 'owner', active: true });
g.uuid = () => 'sign-snapshot';
g.today = () => '2026-10-21';
g.deviceId = 'phone';
g.demoRole = () => '';
g.location = { hash: '' };
g.document = {
  addEventListener() {},
  querySelector() { return null; },
  querySelectorAll() { return []; },
  createElement() { return {}; },
};

const Statement = require('../public/accounts-statement.js');
const ForemenUI = require('../public/foremen.js');

const RETURN_PREFIX = 'return { ENTRY_TYPES, DEFAULT_POLICY, MAX_AMOUNT_IQD, PROJECT_ENTRY_PAGE,';

function loadForemanCustodyRows() {
  const file = path.join(__dirname, '../public/ledger.js');
  const src = fs.readFileSync(file, 'utf8');
  if (!src.includes(RETURN_PREFIX)) throw new Error('ledger return prefix missing');
  const patched = src.replace(
    RETURN_PREFIX,
    'return { foremanCustodyRows, ENTRY_TYPES, DEFAULT_POLICY, MAX_AMOUNT_IQD, PROJECT_ENTRY_PAGE,',
  );
  const sandbox = { module: { exports: /** @type {any} */ ({}) }, exports: /** @type {any} */ ({}) };
  sandbox.exports = sandbox.module.exports;
  vm.runInNewContext(patched, sandbox, { filename: 'public/ledger.js' });
  const api = sandbox.module.exports;
  if (!api || typeof api.foremanCustodyRows !== 'function') throw new Error('foremanCustodyRows was not exposed');
  return api.foremanCustodyRows;
}

/**
 * @param {unknown} value
 * @returns {string}
 */
function stable(value) {
  if (value === null) return 'null';
  if (value === undefined) return 'undefined';
  if (typeof value === 'number') {
    if (Number.isNaN(value)) return 'NaN';
    if (Object.is(value, -0)) return '-0';
    if (value === Infinity) return 'Infinity';
    if (value === -Infinity) return '-Infinity';
    return JSON.stringify(value);
  }
  if (typeof value === 'string' || typeof value === 'boolean') return JSON.stringify(value);
  if (Array.isArray(value)) return '[' + value.map(item => stable(item)).join(',') + ']';
  if (typeof value === 'object') {
    const keys = Object.keys(value);
    return '{' + keys.map(key => JSON.stringify(key) + ':' + stable(/** @type {any} */ (value)[key])).join(',') + '}';
  }
  return JSON.stringify(String(value));
}

/**
 * @param {string} name
 * @param {unknown} value
 */
function section(name, value) {
  return '# ' + name + '\n' + stable(value) + '\n';
}

/**
 * @param {any} fixture
 */
function foremanViews(fixture) {
  store.foremen = fixture.foremen;
  store.foremanMoves = fixture.moves;
  store.entries = fixture.entries;
  store.projects = fixture.projects;
  store.syncErrors = {};
  store.outbox = [];
  g.me = () => fixture.owner;
  const views = /** @type {any} */ ({});
  ForemenUI.install({
    views,
    titles: {},
    state: {},
    render() {},
    esc: (/** @type {any} */ s) => String(s == null ? '' : s),
    money: (/** @type {any} */ n, /** @type {any} */ cls) => '<b class="num' + (cls ? ' ' + cls : '') + '">' + Ledger.fmt(n) + ' د.ع</b>',
    queueDoc() {},
    confirmShell: (/** @type {any} */ inner) => inner,
    lastSyncAt: () => 0,
    formatSyncTime: () => '',
  });
  return {
    foremen: views.foremen(''),
    foreman: views.foreman('fm-1'),
  };
}

/**
 * The snapshot test calls this and compares the string. It does not write a file.
 * @param {any} fixture
 * @returns {string}
 */
function capture(fixture) {
  const entries = fixture.entries;
  const projects = fixture.projects;
  const moves = fixture.moves;
  const owner = fixture.owner;
  const ctx = { projects, entries, syncErrors: {}, policy: Ledger.DEFAULT_POLICY };
  const custodyRows = loadForemanCustodyRows();
  const built = ProjectExport.buildProjectExport({
    user: owner,
    projectId: 'p-school',
    projects,
    entries,
    accountTxns: [],
    agreements: [],
    parties: [],
    foremen: fixture.foremen,
    foremanMoves: moves,
    syncErrors: {},
    outbox: [],
    start: '',
    contractValue: null,
    legacyCards: [],
  });
  const parts = [
    section('totals', Ledger.totals(entries)),
    section('toCSV', Ledger.toCSV(entries, projects)),
    section('projectEntryList', ['p-school', 'p-road', 'p-market'].map(id => Ledger.projectEntryList(owner, id, ctx, { limit: 200 }))),
    section('foremanBalance', Ledger.foremanBalance('fm-1', moves, entries, {})),
    section('foremanCustodyRows', custodyRows(fixture.foremen, moves, entries, projects, {})),
    section('entryExportFields', entries.map((/** @type {any} */ entry) => ({
      id: entry.id,
      fields: Ledger.entryExportFields(owner, entry, ctx),
    }))),
    section('subcontractBalance', Ledger.subcontractBalance(10000000, [], entries, fixture.subcontractId)),
    section('projectExport', built),
    section('projectExportCSV', built ? ProjectExport.projectExportToCSV(built) : null),
    section('contractorTotals', Statement.contractorTotals(entries, [], {}, { projectId: 'p-school' })),
    section('foremanViews', foremanViews(fixture)),
  ];
  return parts.join('');
}

module.exports = { capture, stable };
