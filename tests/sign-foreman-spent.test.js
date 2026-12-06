const test = require('node:test');
const assert = require('node:assert/strict');
const Ledger = require('../public/ledger.js');
const DomSafe = require('../public/dom-safe.js');

/** @type {any} */
const g = globalThis;
g.Ledger = Ledger;
g.DomSafe = DomSafe;

const store = {
  foremen: [{ id: 'fm-1', docType: 'foreman', name: 'Hassan', projectId: 'p-school' }],
  foremanMoves: [],
  entries: [
    {
      id: 'e-spend',
      projectId: 'p-school',
      foremanId: 'fm-1',
      direction: 'expense',
      entryType: 'materials',
      amount: 100000,
      isReversal: false,
      entryDate: '2026-10-01',
    },
    {
      id: 'e-rev',
      projectId: 'p-school',
      foremanId: 'fm-1',
      direction: 'expense',
      entryType: 'materials',
      amount: 30000,
      isReversal: true,
      entryDate: '2026-10-02',
    },
  ],
  projects: [{ id: 'p-school', name: 'School', status: 'active' }],
  outbox: [],
  syncErrors: {},
};

g.K = {
  foremen: 'foremen',
  foremanMoves: 'foremanMoves',
  entries: 'entries',
  projects: 'projects',
  outbox: 'outbox',
  syncErrors: 'syncErrors',
};
g.get = (key, fallback) => (Object.prototype.hasOwnProperty.call(store, key) ? store[key] : fallback);
g.set = (key, value) => {
  store[key] = value;
  return Promise.resolve();
};
g.me = () => ({ uid: 'u-ameer', role: 'owner', active: true, displayName: 'Ameer' });
g.uuid = () => 'unused';
g.today = () => '2026-10-03';
g.deviceId = 'phone';
g.demoRole = () => '';

const UI = require('../public/foremen.js');

const LABEL = 'مجموع المصروف';

/**
 * @param {string} html
 * @returns {string}
 */
function spentCell(html) {
  const marker = '<span>' + LABEL + '</span>';
  const at = html.indexOf(marker);
  assert.notEqual(at, -1);
  const rest = html.slice(at + marker.length);
  const end = rest.indexOf('</div>');
  assert.notEqual(end, -1);
  return rest.slice(0, end);
}

test('foreman card spent is 70,000 with no minus after a 100,000 row and a 30,000 reversal', () => {
  const views = {};
  UI.install({
    views,
    titles: {},
    state: {},
    render() {},
    esc: s => String(s ?? ''),
    money: (n, cls) => '<b class="num' + (cls ? ' ' + cls : '') + '">' + Ledger.fmt(n) + ' د.ع</b>',
    queueDoc() {},
    confirmShell: inner => inner,
    lastSyncAt: () => 0,
    formatSyncTime: () => '',
  });
  for (const html of [views.foremen(), views.foreman('fm-1')]) {
    const cell = spentCell(html);
    assert.match(cell, /70,000/);
    assert.equal(cell.includes('\u2212'), false);
    assert.equal(cell.includes('-'), false);
  }
  assert.equal(Ledger.foremanBalance('fm-1', store.foremanMoves, store.entries, store.syncErrors).held, -70000);
});
