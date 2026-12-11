'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const Ledger = require('../public/ledger.js');
const DomSafe = require('../public/dom-safe.js');
const harness = require('./helpers/ledger-returns-on.js');
const UI = require('../public/foremen.js');

const On = /** @type {typeof Ledger} */ (harness.load());

const host = /** @type {typeof globalThis & {
  Ledger: typeof Ledger,
  DomSafe: typeof DomSafe,
  K: Record<string, string>,
  get: (key: string, fallback: unknown) => unknown,
  set: (key: string, value: unknown) => Promise<void>,
  me: () => { uid: string, role: string, active: boolean, displayName: string },
  uuid: () => string,
  today: () => string,
  deviceId: string,
  demoRole: () => string,
}} */ (globalThis);

/**
 * @typedef {{
 *   foremen: Foreman[],
 *   foremanMoves: ForemanMove[],
 *   entries: LedgerEntry[],
 *   projects: LedgerProject[],
 *   outbox: string[],
 *   syncErrors: Record<string, unknown>,
 * }} CardStore
 */

/**
 * @param {string} id
 * @param {'advance' | 'settle' | 'return'} kind
 * @param {number} amount
 * @param {{ isReversal?: boolean, reversesMoveId?: string }} [extra]
 * @returns {ForemanMove}
 */
function move(id, kind, amount, extra) {
  return {
    id,
    foremanId: 'fm-1',
    kind,
    amount,
    date: '2026-11-19',
    note: '',
    isReversal: !!(extra && extra.isReversal),
    reversesMoveId: extra && extra.reversesMoveId ? extra.reversesMoveId : '',
  };
}

/**
 * @param {number} amount
 * @param {string} [id]
 * @param {string} [entryType]
 * @returns {LedgerEntry}
 */
function expense(amount, id, entryType) {
  return {
    id: id || 'e-1',
    projectId: 'p1',
    foremanId: 'fm-1',
    direction: 'expense',
    entryType: entryType || 'materials',
    amount,
    entryDate: '2026-11-19',
    isReversal: false,
  };
}

/**
 * @param {ForemanMove[]} moves
 * @param {LedgerEntry[]} entries
 * @param {Record<string, unknown>} [errors]
 * @returns {CardStore}
 */
function store(moves, entries, errors) {
  return {
    foremen: [{ id: 'fm-1', docType: 'foreman', name: 'فورمن ضياء', note: '', projectId: 'p1' }],
    foremanMoves: moves,
    entries,
    projects: [{ id: 'p1', name: 'مشروع', status: 'active' }],
    outbox: [],
    syncErrors: errors || {},
  };
}

/**
 * @param {number} n
 * @param {string} [cls]
 * @param {typeof Ledger} [api]
 * @returns {string}
 */
function money(n, cls, api) {
  return '<b class="num' + (cls ? ' ' + cls : '') + '">' + (api || Ledger).fmt(n) + ' د.ع</b>';
}

/**
 * @param {string} label
 * @param {number} n
 * @param {'' | 'hold' | 'owe'} [rule]
 * @param {typeof Ledger} [api]
 * @returns {string}
 */
function line(label, n, rule, api) {
  const cls = rule === 'hold' ? ' fm-rule hold' : rule === 'owe' ? ' fm-rule owe' : '';
  const numCls = rule === 'hold' ? 'fm-hold' : rule === 'owe' ? 'fm-owe' : '';
  return '<div class="kv' + cls + '"><span>' + label + '</span>' + money(n, numCls, api) + '</div>';
}

/**
 * @param {CardStore} box
 * @param {typeof Ledger} [api]
 * @returns {RenderApi['views']}
 */
function mount(box, api) {
  const ledger = api || Ledger;
  host.Ledger = ledger;
  host.DomSafe = DomSafe;
  host.K = {
    foremen: 'foremen',
    foremanMoves: 'foremanMoves',
    entries: 'entries',
    projects: 'projects',
    outbox: 'outbox',
    syncErrors: 'syncErrors',
  };
  host.get = (key, fallback) => (Object.prototype.hasOwnProperty.call(box, key) ? box[/** @type {keyof CardStore} */ (key)] : fallback);
  host.set = () => Promise.resolve();
  host.me = () => ({ uid: 'u-ameer', role: 'owner', active: true, displayName: 'أمير' });
  host.uuid = () => 'card';
  host.today = () => '2026-11-19';
  host.deviceId = 'phone';
  host.demoRole = () => '';
  /** @type {RenderApi['views']} */
  const views = {};
  UI.install({
    views,
    titles: {},
    state: {},
    render() {},
    esc: value => String(value ?? ''),
    money: (n, cls) => money(n, cls, ledger),
    queueDoc() {},
    confirmShell: inner => inner,
    lastSyncAt: () => 0,
    formatSyncTime: () => '',
  });
  return views;
}

/**
 * @param {string} html
 * @returns {string}
 */
function summaryHtml(html) {
  const cut = html.indexOf('<h2>السلف</h2>');
  const region = cut < 0 ? html : html.slice(0, cut);
  const rows = region.match(/<div class="kv[^"]*"><span>[^<]*<\/span>[\s\S]*?<\/div>/g);
  return rows ? rows.join('') : '';
}

/**
 * @param {string} html
 * @returns {{ label: string, amount: number }[]}
 */
function summaryRows(html) {
  /** @type {{ label: string, amount: number }[]} */
  const rows = [];
  const re = /<div class="kv[^"]*"><span>([^<]*)<\/span>([\s\S]*?)<\/div>/g;
  const cut = html.indexOf('<h2>السلف</h2>');
  const region = cut < 0 ? html : html.slice(0, cut);
  let match = re.exec(region);
  while (match) {
    const shown = /<b[^>]*>([^<]*)<\/b>/.exec(match[2]);
    const text = shown ? shown[1] : '';
    const digits = text.replace(/[^\d]/g, '');
    const n = digits.length ? Number(digits) : 0;
    rows.push({ label: match[1], amount: text.includes('\u2212') ? -n : n });
    match = re.exec(region);
  }
  return rows;
}

/**
 * @param {{ label: string, amount: number }[]} rows
 * @returns {number}
 */
function eye(rows) {
  const received = rows.find(row => row.label === 'إجمالي المستلم');
  const back = rows.find(row => row.label === 'مرتجع للشركة');
  const spent = rows.find(row => row.label === 'مجموع المصروف');
  const cash = rows.find(row => row.label === 'نقد مرتجع مستلم');
  assert.ok(received, 'إجمالي المستلم');
  assert.ok(spent, 'مجموع المصروف');
  return received.amount - (back ? back.amount : 0) - spent.amount + (cash ? cash.amount : 0);
}

/**
 * @param {{ label: string, amount: number }[]} rows
 * @returns {number}
 */
function signedBalance(rows) {
  const hold = rows.find(row => row.label === 'المتبقي معه');
  const owe = rows.find(row => row.label === 'مستحق للخلفة');
  const zero = rows.find(row => row.label === 'الرصيد');
  if (hold) return hold.amount;
  if (owe) return -owe.amount;
  assert.ok(zero, 'الرصيد');
  return 0;
}

/**
 * @param {RenderApi['views']} views
 * @param {string} exact
 */
function assertBoth(views, exact) {
  const list = views.foremen('');
  const detail = views.foreman('fm-1');
  assert.equal(summaryHtml(list), exact);
  assert.equal(summaryHtml(detail), exact);
}

/**
 * @param {string} html
 * @param {string} heading
 * @returns {number}
 */
function historyCount(html, heading) {
  const marker = '<h2>' + heading + '</h2>';
  const start = html.indexOf(marker);
  assert.ok(start >= 0, heading);
  const rest = html.slice(start + marker.length);
  const next = rest.indexOf('<h2>');
  const block = next < 0 ? rest : rest.slice(0, next);
  return (block.match(/class="entry"/g) || []).length;
}

test('F1 demo fixture shows إجمالي المستلم 3,020,000 and no مرتجع للشركة', () => {
  const views = mount(store(
    [move('m-adv', 'advance', 520000), move('m-set', 'settle', 2500000)],
    [expense(2349500)],
  ));
  const exact = line('إجمالي المستلم', 3020000) + line('مجموع المصروف', 2349500) + line('المتبقي معه', 670500, 'hold');
  assertBoth(views, exact);
  assert.equal(summaryHtml(views.foremen('')).includes('مرتجع للشركة'), false);
  assert.equal(summaryHtml(views.foreman('fm-1')).includes('مرتجع للشركة'), false);
});

test('F2 demo return fixture shows مرتجع للشركة between المستلم and المصروف', () => {
  const views = mount(store(
    [move('m-adv', 'advance', 1000000), move('m-ret', 'return', 200000)],
    [expense(500000)],
  ));
  const exact = line('إجمالي المستلم', 1000000)
    + line('مرتجع للشركة', 200000)
    + line('مجموع المصروف', 500000)
    + line('المتبقي معه', 300000, 'hold');
  assertBoth(views, exact);
});

test('F3 no settle and no return omits مرتجع للشركة, and a positive return shows it', () => {
  const plain = mount(store([move('m-adv', 'advance', 80000)], []));
  const plainExact = line('إجمالي المستلم', 80000) + line('مجموع المصروف', 0) + line('المتبقي معه', 80000, 'hold');
  assertBoth(plain, plainExact);
  assert.equal(summaryHtml(plain.foremen('')).includes('مرتجع للشركة'), false);
  const back = mount(store(
    [move('m-adv', 'advance', 80000), move('m-ret', 'return', 15000)],
    [],
  ));
  assert.equal(summaryHtml(back.foremen('')).includes(line('مرتجع للشركة', 15000)), true);
  assert.equal(summaryHtml(back.foreman('fm-1')).includes(line('مرتجع للشركة', 15000)), true);
});

test('F4 the summary lines equal foremanBalance.held for holding, owed, settled, and cash back', () => {
  const cases = [
    {
      moves: [move('m-adv', 'advance', 300000), move('m-ret', 'return', 50000)],
      entries: [expense(100000)],
    },
    {
      moves: [move('m-adv', 'advance', 100000)],
      entries: [expense(400000)],
    },
    {
      moves: [move('m-adv', 'advance', 200000), move('m-ret', 'return', 50000)],
      entries: [expense(150000)],
    },
  ];
  for (const item of cases) {
    const box = store(item.moves, item.entries);
    const views = mount(box);
    const fig = Ledger.foremanBalance('fm-1', box.foremanMoves, box.entries, box.syncErrors);
    for (const html of [views.foremen(''), views.foreman('fm-1')]) {
      const rows = summaryRows(html);
      assert.equal(eye(rows), fig.held);
      assert.equal(signedBalance(rows), fig.held);
    }
  }
  const cashEntries = [expense(400000, 'e-buy', 'materials'), expense(80000, 'e-ret', 'materialReturn')];
  const cashBox = store([move('m-adv', 'advance', 600000)], cashEntries);
  const cashViews = mount(cashBox, On);
  const cashFig = On.foremanBalance('fm-1', cashBox.foremanMoves, cashBox.entries, cashBox.syncErrors);
  for (const html of [cashViews.foremen(''), cashViews.foreman('fm-1')]) {
    const rows = summaryRows(html);
    assert.equal(eye(rows), cashFig.held);
    assert.equal(signedBalance(rows), cashFig.held);
    const labels = rows.map(row => row.label);
    const spentAt = labels.indexOf('مجموع المصروف');
    const cashAt = labels.indexOf('نقد مرتجع مستلم');
    const balanceAt = labels.findIndex(label => label === 'المتبقي معه' || label === 'مستحق للخلفة' || label === 'الرصيد');
    assert.equal(cashAt, spentAt + 1);
    assert.equal(balanceAt, cashAt + 1);
  }
  host.Ledger = Ledger;
});

test('F5 a negative return is shown with U+2212 and the equation holds', () => {
  const box = store(
    [move('m-ret', 'return', 200000), move('m-rev', 'return', 200000, { isReversal: true, reversesMoveId: 'm-ret' })],
    [],
    { 'm-ret': 'refused' },
  );
  const views = mount(box);
  const fig = Ledger.foremanBalance('fm-1', box.foremanMoves, box.entries, box.syncErrors);
  for (const html of [views.foremen(''), views.foreman('fm-1')]) {
    const rows = summaryRows(html);
    const back = rows.find(row => row.label === 'مرتجع للشركة');
    assert.ok(back);
    assert.equal(back.amount, -200000);
    assert.equal(summaryHtml(html).includes('\u2212'), true);
    assert.equal(eye(rows), fig.held);
    assert.equal(signedBalance(rows), fig.held);
  }
});

test('F6 a refused settle is left out of إجمالي المستلم', () => {
  const box = store(
    [move('m-adv', 'advance', 100000), move('m-set', 'settle', 50000)],
    [],
    { 'm-set': 'refused' },
  );
  const views = mount(box);
  const exact = line('إجمالي المستلم', 100000) + line('مجموع المصروف', 0) + line('المتبقي معه', 100000, 'hold');
  assertBoth(views, exact);
});

test('F6 a refused return does not draw مرتجع للشركة', () => {
  const box = store(
    [move('m-adv', 'advance', 100000), move('m-ret', 'return', 40000)],
    [],
    { 'm-ret': 'refused' },
  );
  const views = mount(box);
  const exact = line('إجمالي المستلم', 100000) + line('مجموع المصروف', 0) + line('المتبقي معه', 100000, 'hold');
  assertBoth(views, exact);
  assert.equal(summaryHtml(views.foreman('fm-1')).includes('مرتجع للشركة'), false);
});

test('F7 list and detail summary lines are the same', () => {
  const views = mount(store(
    [move('m-adv', 'advance', 520000), move('m-set', 'settle', 2500000), move('m-ret', 'return', 200000)],
    [expense(2349500)],
  ));
  const list = summaryHtml(views.foremen(''));
  const detail = summaryHtml(views.foreman('fm-1'));
  assert.equal(list, detail);
  assert.equal(list.includes('<span>إجمالي المستلم</span>'), true);
  assert.equal(list.includes('<span>السلف</span>'), false);
  assert.equal(detail.includes('<span>السلف</span>'), false);
});

test('F8 a live return and its live reversal cancel, and history keeps both rows', () => {
  const box = store(
    [
      move('m-adv', 'advance', 100000),
      move('m-ret', 'return', 200000),
      move('m-rev', 'return', 200000, { isReversal: true, reversesMoveId: 'm-ret' }),
    ],
    [],
  );
  const views = mount(box);
  const fig = Ledger.foremanBalance('fm-1', box.foremanMoves, box.entries, box.syncErrors);
  const detail = views.foreman('fm-1');
  for (const html of [views.foremen(''), detail]) {
    const rows = summaryRows(html);
    assert.equal(rows.some(row => row.label === 'مرتجع للشركة'), false);
    assert.equal(eye(rows), fig.held);
    assert.equal(signedBalance(rows), fig.held);
  }
  assert.equal(historyCount(detail, 'السلف'), 3);
});

test('F9 a live advance reversal and a live settle reversal each net to zero', () => {
  const advanceOnly = mount(store(
    [move('m-adv', 'advance', 100000), move('m-adv-rev', 'advance', 100000, { isReversal: true, reversesMoveId: 'm-adv' })],
    [],
  ));
  const settleOnly = mount(store(
    [move('m-set', 'settle', 100000), move('m-set-rev', 'settle', 100000, { isReversal: true, reversesMoveId: 'm-set' })],
    [],
  ));
  assert.equal(summaryHtml(advanceOnly.foremen('')), line('إجمالي المستلم', 0) + line('مجموع المصروف', 0) + line('الرصيد', 0));
  assert.equal(summaryHtml(settleOnly.foreman('fm-1')), line('إجمالي المستلم', 0) + line('مجموع المصروف', 0) + line('الرصيد', 0));
});
