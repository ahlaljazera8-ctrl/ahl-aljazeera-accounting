'use strict';

const Ledger = require('../public/ledger.js');
const Accounts = require('../public/accounts.js');
const DomSafe = require('../public/dom-safe.js');
const ProjectExport = require('../public/project-export.js');

/**
 * @typedef {{
 *   partyId: string,
 *   projectId: string,
 *   periodStart: string,
 *   periodEnd: string,
 *   costStart: string,
 *   owner: { uid: string, role: string, active: boolean, displayName: string },
 *   parties: { id: string, name: string }[],
 *   projects: { id: string, name: string }[],
 *   agreements: any[],
 *   accountTxns: any[],
 *   entries: any[],
 *   foremen: { id: string, name: string }[],
 *   moves: any[],
 * }} FlagOffFixture
 */

/** @type {any} */
const root = globalThis;
const RealDate = Date;
const FIXED_MS = RealDate.UTC(2026, 9, 21, 6, 0, 0);

const store = {
  parties: /** @type {object[]} */ ([]),
  agreements: /** @type {object[]} */ ([]),
  accountTxns: /** @type {object[]} */ ([]),
  projects: /** @type {object[]} */ ([]),
  foremen: /** @type {object[]} */ ([]),
  foremanMoves: /** @type {object[]} */ ([]),
  entries: /** @type {object[]} */ ([]),
  outbox: /** @type {string[]} */ ([]),
  syncErrors: /** @type {Record<string, unknown>} */ ({}),
  statementApprovals: /** @type {object[]} */ ([]),
};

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
// The Date and globals swap at require time is safe because node --test runs each test file in its own process, and nothing may require this script into a shared process.
root.Date = FixedDate;
root.today = function today() {
  const date = new RealDate(FixedDate.now());
  const month = String(date.getUTCMonth() + 1).padStart(2, '0');
  const day = String(date.getUTCDate()).padStart(2, '0');
  return date.getUTCFullYear() + '-' + month + '-' + day;
};

root.Ledger = Ledger;
root.Accounts = Accounts;
root.DomSafe = DomSafe;
root.K = {
  parties: 'parties',
  agreements: 'agreements',
  accountTxns: 'accountTxns',
  projects: 'projects',
  foremen: 'foremen',
  foremanMoves: 'foremanMoves',
  entries: 'entries',
  outbox: 'outbox',
  syncErrors: 'syncErrors',
  statementApprovals: 'statementApprovals',
};
const bag = /** @type {any} */ (store);
root.get = (/** @type {string} */ key, /** @type {unknown} */ fallback) =>
  Object.prototype.hasOwnProperty.call(bag, key) ? bag[key] : fallback;
root.set = (/** @type {string} */ key, /** @type {unknown} */ value) => {
  bag[key] = value;
  return Promise.resolve();
};
root.uuid = () => 'flag-off-id';
root.deviceId = 'phone';
root.demoRole = () => '';
root.queueDoc = () => {};
root.location = { hash: '', search: '' };

const Statement = require('../public/accounts-statement.js');
const AccountsView = require('../public/accounts-view.js');
const fixture = require('./fixtures/flag-off-supply-fixture');

root.AccountStatement = Statement;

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
 * @param {FlagOffFixture} data
 */
function load(data) {
  store.parties = data.parties;
  store.agreements = data.agreements;
  store.accountTxns = data.accountTxns;
  store.projects = data.projects;
  store.foremen = data.foremen;
  store.foremanMoves = data.moves;
  store.entries = data.entries;
  store.outbox = [];
  store.syncErrors = {};
  store.statementApprovals = [];
  root.me = () => data.owner;
}

/**
 * The snapshot test calls this and compares the string. It does not write a file.
 * @returns {string}
 */
function capture() {
  const data = /** @type {FlagOffFixture} */ (fixture);
  load(data);
  const filter = { partyId: data.partyId, projectId: data.projectId, syncErrors: /** @type {Record<string, unknown>} */ ({}) };
  const balances = Accounts.balances(data.accountTxns, filter);
  const statementLines = Accounts.statementLines(data.accountTxns, {
    partyId: data.partyId,
    projectId: data.projectId,
    syncErrors: {},
    periodStart: data.periodStart,
    periodEnd: data.periodEnd,
  });
  const booked = Statement.periodStatement({
    docs: data.accountTxns,
    approvals: [],
    syncErrors: {},
    outbox: [],
    partyId: data.partyId,
    projectId: data.projectId,
    periodKind: 'month',
    periodStart: data.periodStart,
    periodEnd: data.periodEnd,
    today: root.today(),
  });
  if (!booked) throw new Error('periodStatement returned nothing');
  const legacySpent = Ledger.totals(
    data.entries.filter(entry => entry && /** @type {{ projectId?: string }} */ (entry).projectId === data.projectId),
  ).spent;
  const projectDue = Accounts.projectDue(data.projectId, data.accountTxns, {}, data.costStart);
  const projectCost = Accounts.projectCost(data.projectId, legacySpent, data.accountTxns, {}, data.costStart);
  const built = ProjectExport.buildProjectExport({
    user: data.owner,
    projectId: data.projectId,
    projects: data.projects,
    entries: data.entries,
    accountTxns: data.accountTxns,
    agreements: data.agreements,
    parties: data.parties,
    foremen: data.foremen,
    foremanMoves: data.moves,
    syncErrors: {},
    outbox: [],
    start: data.costStart,
    contractValue: null,
    legacyCards: [],
  });
  if (!built) throw new Error('buildProjectExport returned nothing');
  const model = AccountsView.modelFor(data.owner);
  model.screen.tab = 'overview';
  model.screen.filter = 'all';
  model.screen.creating = false;
  model.screen.formId = '';
  model.screen.name = '';
  model.screen.msg = '';
  const cardCtx = { parties: data.parties, projects: data.projects, mark: '' };
  const cards = data.agreements.map(row => AccountsView.agreementCardBody(row, cardCtx)).join('');
  return [
    section('balances', balances),
    section('statementLines', statementLines),
    section('bookedStatement', booked),
    section('mustakhlas', Statement.mustakhlas(booked)),
    section('projectDue', projectDue),
    section('projectCost', projectCost),
    section('projectCsv', ProjectExport.projectExportToCSV(built)),
    section('entriesCsv', Ledger.toCSV(data.entries, data.projects, data.foremen)),
    section('custodyCsv', Ledger.foremanCustodyToCSV(data.foremen, data.moves, data.entries, data.projects, {})),
    section('summaryCsv', Ledger.foremanSummaryToCSV(data.foremen, data.moves, data.entries, {})),
    section('overviewHtml', AccountsView.listHtml(model) + AccountsView.accountHtml(model, data.partyId)),
    section('cardHtml', cards + Statement.statementCardHtml(booked) + Statement.mustakhlasHtml(booked)),
  ].join('');
}

module.exports = { capture };

if (require.main === module) process.stdout.write(capture());
