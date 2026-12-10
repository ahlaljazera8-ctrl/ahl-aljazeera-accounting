// S4: contract type on the agreement. Flag off, the docs and the HTML match main.
// Flag-on cases swap Ledger through require.cache and tests/helpers/ledger-supply-on.js.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const { execFileSync } = require('node:child_process');
const supplyLedger = require('./helpers/ledger-supply-on');
const S3B_SHA = 'd561d2e57122d41730cb3905d6ddd4839ce40772';

/**
 * @param {string} spec
 */
function pinnedShow(spec) {
  try {
    const kind = execFileSync('git', ['cat-file', '-t', S3B_SHA], { encoding: 'utf8' }).trim();
    if (kind !== 'commit') throw new Error('not a commit');
  } catch (error) {
    const message = error instanceof Error ? error.message : '';
    if (message.startsWith('S5-F5')) throw error;
    throw new Error('S5-F5 missing commit object ' + S3B_SHA);
  }
  return execFileSync('git', ['show', S3B_SHA + ':' + spec], { encoding: 'utf8' });
}

const LEDGER_ID = require.resolve('../public/ledger.js');
const Ledger = require('../public/ledger.js');
const Accounts = require('../public/accounts.js');
const DomSafe = require('../public/dom-safe.js');
const AccountPayment = require('../public/accounts-payment.js');

const LABEL = 'نوع العقد';
const LABOR = 'عمل فقط';
const WITH = 'عمل ومواد';
const H2 = 'عقد عمل جديد';
const PAY = 'طريقة الدفع';
/** @type {Array<'lump' | 'unit' | 'daily' | 'milestone'>} */
const METHODS = ['lump', 'unit', 'daily', 'milestone'];
const BAD = ['both', '', null, 1, true, []];

/** @type {any} */
const g = globalThis;
g.Ledger = Ledger;
g.Accounts = Accounts;
g.DomSafe = DomSafe;
g.AccountPayment = AccountPayment;
g.K = {
  parties: 'parties',
  agreements: 'agreements',
  accountTxns: 'accountTxns',
  projects: 'projects',
  syncErrors: 'syncErrors',
  outbox: 'outbox',
};
const store = {
  parties: /** @type {any[]} */ ([]),
  agreements: /** @type {any[]} */ ([]),
  accountTxns: /** @type {any[]} */ ([]),
  projects: /** @type {any[]} */ ([]),
  syncErrors: /** @type {Record<string, unknown>} */ ({}),
  outbox: /** @type {string[]} */ ([]),
};
g.get = (key, fallback) => (Object.prototype.hasOwnProperty.call(store, key) ? store[key] : fallback);
g.set = (key, value) => {
  store[key] = value;
};
g.me = () => ({ uid: 'u-ameer', role: 'owner', active: true, displayName: 'Ameer' });
g.uuid = () => 'aaaaaaaa-bbbb-4ccc-8ddd-0000000000aa';
g.today = () => '2026-12-10';
g.deviceId = 'phone';
g.queueDoc = () => {};
g.location = { hash: '#contractor' };
/** @type {Record<string, { value: string }>} */
let fields = {};
g.document = {
  querySelector: sel => {
    const id = String(sel || '').replace('#', '');
    return fields[id] || null;
  },
  createElement: () => ({ setAttribute() {}, append() {} }),
  createElementNS: () => ({ setAttribute() {}, append() {} }),
};

const View = require('../public/accounts-view.js');
g.AccountsView = View;
const Work = require('../public/accounts-work.js');

/**
 * @param {any} exports
 * @param {() => void} fn
 */
function withLedger(exports, fn) {
  const prevCache = require.cache[LEDGER_ID];
  const prevGlobal = g.Ledger;
  require.cache[LEDGER_ID] = /** @type {NodeModule} */ ({
    id: LEDGER_ID,
    filename: LEDGER_ID,
    loaded: true,
    exports,
    children: [],
    paths: [],
  });
  g.Ledger = exports;
  try {
    fn();
  } finally {
    if (prevCache) require.cache[LEDGER_ID] = prevCache;
    else delete require.cache[LEDGER_ID];
    g.Ledger = prevGlobal;
  }
}

function reset() {
  fields = {};
  store.parties = [{ id: 'party-1', name: 'Kareem' }];
  store.agreements = [];
  store.accountTxns = [];
  store.projects = [{ id: 'job', name: 'School', status: 'active' }];
  store.syncErrors = {};
  store.outbox = [];
  g.location.hash = '#contractor';
}

/**
 * @param {'lump' | 'unit' | 'daily' | 'milestone'} method
 * @param {Record<string, unknown>} [extra]
 */
function input(method, extra) {
  /** @type {Record<string, unknown>} */
  const row = {
    id: 'aaaaaaaa-bbbb-4ccc-8ddd-000000000001',
    partyId: 'party-1',
    projectId: 'job',
    method,
    description: 'wall',
    createdBy: 'u-ameer',
    deviceId: 'phone',
  };
  if (method === 'lump') row.lumpAmount = 5000;
  if (method === 'unit') {
    row.unitRate = 300000;
    row.unitQty = 4000;
    row.unitName = 'brick';
  }
  if (method === 'daily') row.dayRate = 500;
  if (method === 'milestone') row.milestoneAmount = 8000;
  return Object.assign(row, extra || {});
}

/**
 * @param {'lump' | 'unit' | 'daily' | 'milestone'} method
 * @param {Record<string, unknown>} [extra]
 */
function stored(method, extra) {
  return Object.assign(
    {
      id: 'aaaaaaaa-bbbb-4ccc-8ddd-000000000001',
      partyId: 'party-1',
      projectId: 'job',
      method,
      description: 'wall',
      currency: 'IQD',
    },
    method === 'lump' ? { lumpAmount: 5000 } : {},
    method === 'unit' ? { unitRate: 300000, unitQty: 4000, unitName: 'brick' } : {},
    method === 'daily' ? { dayRate: 500 } : {},
    method === 'milestone' ? { milestoneAmount: 8000, milestoneMode: 'amount' } : {},
    extra || {},
  );
}

/**
 * @param {Record<string, unknown>} row
 */
function card(row) {
  return View.agreementCardBody(row, {
    parties: [{ id: 'party-1', name: 'Kareem' }],
    projects: [{ id: 'job', name: 'School' }],
    mark: '',
  });
}

function install() {
  const api = {
    views: /** @type {Record<string, (arg?: string) => string>} */ ({}),
    titles: /** @type {Record<string, string>} */ ({}),
    state: {},
    render() {},
    esc: s => String(s ?? ''),
    money: n => String(n),
    queueDoc: g.queueDoc,
    confirmShell: () => '',
    lastSyncAt: () => 0,
    formatSyncTime: () => '',
  };
  Work.install(api);
  return api;
}

/**
 * @param {ReturnType<typeof install>} view
 */
function followHash(view) {
  /** @type {string} */
  let html = '';
  view.render = () => {
    const parts = String(g.location.hash || '').replace(/^#/, '').split('/');
    if (parts[0] === 'contractor') html = view.views.contractor(parts[1] || '');
  };
  return { html: () => html };
}

/**
 * Main's accounts-view and accounts-work, loaded in their own realm.
 * The form comparison uses this, not a hand-built literal.
 * @param {Record<string, unknown>} seed
 */
function mainScreens(seed) {
  const srcView = pinnedShow('public/accounts-view.js');
  const srcWork = pinnedShow('public/accounts-work.js');
  const boxStore = {
    parties: seed.parties,
    agreements: seed.agreements,
    accountTxns: [],
    projects: seed.projects,
    syncErrors: {},
    outbox: [],
  };
  const realm = vm.createContext({
    console,
    Ledger,
    Accounts,
    DomSafe,
    AccountPayment,
    K: g.K,
    deviceId: 'phone',
    today: () => '2026-12-10',
    me: () => ({ uid: 'u-ameer', role: 'owner', active: true, displayName: 'Ameer' }),
    uuid: () => 'aaaaaaaa-bbbb-4ccc-8ddd-0000000000aa',
    queueDoc() {},
    location: { hash: '#contractor' },
    document: {
      querySelector: () => null,
      createElement: () => ({ setAttribute() {}, append() {} }),
      createElementNS: () => ({ setAttribute() {}, append() {} }),
    },
    get(key, fallback) {
      return Object.prototype.hasOwnProperty.call(boxStore, key) ? boxStore[key] : fallback;
    },
    set(key, value) {
      boxStore[key] = value;
    },
  });
  /**
   * @param {string} code
   * @param {string} filename
   */
  function load(code, filename) {
    realm.module = { exports: {} };
    realm.exports = realm.module.exports;
    vm.runInContext(code, realm, { filename });
    return realm.module.exports;
  }
  const view = load(srcView, 'accounts-view.js');
  realm.AccountsView = view;
  const work = load(srcWork, 'accounts-work.js');
  const api = {
    views: /** @type {Record<string, (arg?: string) => string>} */ ({}),
    titles: {},
    state: {},
    render() {},
    esc: s => String(s ?? ''),
    money: n => String(n),
    queueDoc() {},
    confirmShell: () => '',
    lastSyncAt: () => 0,
    formatSyncTime: () => '',
  };
  work.install(api);
  return {
    form: () => api.views.contractor('new'),
    list: () => api.views.contractor(''),
    detail: id => api.views.contractor(id),
  };
}

/**
 * @param {Record<string, unknown>} doc
 */
function withoutMaterials(doc) {
  const copy = Object.assign({}, doc);
  delete copy.materials;
  return copy;
}

let chain = Promise.resolve();
/**
 * @param {string} name
 * @param {() => void} fn
 */
function testSeq(name, fn) {
  test(name, async () => {
    const prev = chain;
    let release;
    chain = new Promise(r => {
      release = r;
    });
    await prev;
    try {
      fn();
    } finally {
      release();
    }
  });
}

testSeq('S4-T1 flag off agreementDoc drops materials for every method', () => {
  reset();
  withLedger(Ledger, () => {
    for (const method of METHODS) {
      const plain = Work.agreementDoc(/** @type {any} */ (input(method)));
      assert.equal(plain.errors.length, 0);
      assert.equal(Object.prototype.hasOwnProperty.call(plain.doc, 'materials'), false);
      for (const word of ['withMaterials', 'laborOnly', 'junk']) {
        const built = Work.agreementDoc(/** @type {any} */ (input(method, { materials: word })));
        assert.equal(built.errors.length, 0, method + ' ' + word);
        assert.equal(Object.prototype.hasOwnProperty.call(built.doc, 'materials'), false);
        assert.deepEqual(built.doc, plain.doc);
      }
    }
  });
});

testSeq('S4-T2 flag on agreementDoc defaults laborOnly and refuses any other word', () => {
  reset();
  const on = supplyLedger.load();
  withLedger(on, () => {
    for (const method of METHODS) {
      const off = withOff(method);
      const missing = Work.agreementDoc(/** @type {any} */ (input(method)));
      assert.deepEqual(missing.errors, []);
      assert.equal(/** @type {any} */ (missing.doc).materials, 'laborOnly');
      assert.deepEqual(withoutMaterials(/** @type {any} */ (missing.doc)), off);
      const kept = Work.agreementDoc(/** @type {any} */ (input(method, { materials: 'withMaterials' })));
      assert.equal(/** @type {any} */ (kept.doc).materials, 'withMaterials');
      assert.deepEqual(withoutMaterials(/** @type {any} */ (kept.doc)), off);
      const labor = Work.agreementDoc(/** @type {any} */ (input(method, { materials: 'laborOnly' })));
      assert.equal(/** @type {any} */ (labor.doc).materials, 'laborOnly');
      for (const bad of BAD) {
        const refused = Work.agreementDoc(/** @type {any} */ (input(method, { materials: bad })));
        assert.deepEqual(refused, { doc: null, errors: ['materials'] }, method + ' ' + String(bad));
      }
    }
  });
});

/**
 * Flag-off doc for the same method, captured while the flag is off.
 * @param {'lump' | 'unit' | 'daily' | 'milestone'} method
 */
function withOff(method) {
  let doc = /** @type {object | null} */ (null);
  withLedger(Ledger, () => {
    const built = Work.agreementDoc(/** @type {any} */ (input(method)));
    doc = built.doc;
  });
  return doc;
}

testSeq('S4-T3 agreementReversalDoc copies materials when the stored row has it', () => {
  for (const flag of [Ledger, supplyLedger.load()]) {
    withLedger(flag, () => {
      for (const method of METHODS) {
        for (const word of ['laborOnly', 'withMaterials']) {
          const built = Work.agreementReversalDoc({
            agreement: stored(method, { materials: word }),
            reversalReason: 'fix',
            createdBy: 'u-ameer',
            deviceId: 'phone',
          });
          assert.deepEqual(built.errors, []);
          assert.equal(/** @type {any} */ (built.doc).materials, word);
          assert.equal(/** @type {any} */ (built.doc).id, 'rev_aaaaaaaa-bbbb-4ccc-8ddd-000000000001');
        }
        const bare = Work.agreementReversalDoc({
          agreement: stored(method),
          reversalReason: 'fix',
          createdBy: 'u-ameer',
          deviceId: 'phone',
        });
        assert.equal(Object.prototype.hasOwnProperty.call(bare.doc, 'materials'), false);
        const nested = Work.agreementReversalDoc({
          agreement: stored(method, { id: 'rev_aaaaaaaa-bbbb-4ccc-8ddd-000000000001', materials: 'laborOnly' }),
          reversalReason: 'fix',
          createdBy: 'u-ameer',
          deviceId: 'phone',
        });
        assert.equal(nested.doc, null);
        assert.deepEqual(nested.errors, ['kind']);
      }
    });
  }
});

testSeq('S4-T4-pin mainScreens baseline ref is the pinned SHA', () => {
  try {
    const kind = execFileSync('git', ['cat-file', '-t', S3B_SHA], { encoding: 'utf8' }).trim();
    if (kind !== 'commit') throw new Error('S5-F5 missing commit object ' + S3B_SHA);
  } catch (error) {
    const message = error instanceof Error ? error.message : '';
    if (message.startsWith('S5-F5')) throw error;
    throw new Error('S5-F5 missing commit object ' + S3B_SHA);
  }
  const src = fs.readFileSync(__filename, 'utf8');
  const start = src.indexOf('function pinnedShow');
  const end = src.indexOf('const LEDGER_ID');
  const fn = src.slice(start, end);
  assert.equal(fn.includes("S3B_SHA + ':' + spec"), true);
  assert.equal(fn.includes('origin/main'), false);
  assert.equal(fn.includes('HEAD'), false);
  const shown = pinnedShow('public/accounts-view.js');
  assert.equal(shown.includes('function '), true);
});

testSeq('S4-T4 flag on card shows the type word after the project line', () => {
  withLedger(supplyLedger.load(), () => {
    const labor = card(stored('unit', { materials: 'laborOnly' }));
    const project = '<div class="kv"><span>المشروع</span><b>School</b></div>';
    const laborLine = '<div class="kv"><span>' + LABEL + '</span><b>' + LABOR + '</b></div>';
    const withLine = '<div class="kv"><span>' + LABEL + '</span><b>' + WITH + '</b></div>';
    assert.equal(labor.includes(project + laborLine), true);
    assert.ok(labor.indexOf('الوصف') > labor.indexOf(LABEL));
    const withMat = card(stored('unit', { materials: 'withMaterials', description: 'a&b<c' }));
    assert.equal(withMat.includes(project + withLine), true);
    assert.equal(withMat.includes('a&amp;b&lt;c'), true);
    const legacy = card(stored('unit'));
    assert.equal(legacy.includes(LABEL), false);
    for (const bad of ['both', '', 'LABORONLY']) {
      const html = card(stored('unit', { materials: bad }));
      assert.equal(html, legacy, String(bad));
    }
  });
});

testSeq('S4-T4b contractor list and detail show the type only for a typed row', () => {
  const typed = 'aaaaaaaa-bbbb-4ccc-8ddd-000000000010';
  const legacy = 'aaaaaaaa-bbbb-4ccc-8ddd-000000000011';
  reset();
  store.agreements = [
    Object.assign(stored('unit', { materials: 'laborOnly' }), { id: typed }),
    Object.assign(stored('lump'), { id: legacy, lumpAmount: 5000 }),
  ];
  withLedger(supplyLedger.load(), () => {
    const view = install();
    const nav = followHash(view);
    view.views.contractor('');
    const list = view.views.contractor('');
    assert.equal(list.includes(LABEL), true);
    assert.equal(list.includes(LABOR), true);
    const detailTyped = view.views.contractor(typed);
    assert.equal(detailTyped.includes('<div class="kv"><span>' + LABEL + '</span><b>' + LABOR + '</b></div>'), true);
    const detailLegacy = view.views.contractor(legacy);
    assert.equal(detailLegacy.includes(LABEL), false);
    void nav;
  });
  reset();
  store.agreements = [
    Object.assign(stored('unit', { materials: 'laborOnly' }), { id: typed }),
    Object.assign(stored('lump'), { id: legacy, lumpAmount: 5000 }),
  ];
  withLedger(Ledger, () => {
    const view = install();
    const main = mainScreens({
      parties: store.parties,
      projects: store.projects,
      agreements: store.agreements,
    });
    assert.equal(view.views.contractor(''), main.list());
    assert.equal(view.views.contractor(typed), main.detail(typed));
    assert.equal(view.views.contractor(legacy), main.detail(legacy));
  });
});

testSeq('S4-T5 flag off card HTML ignores materials for every method', () => {
  withLedger(Ledger, () => {
    for (const method of METHODS) {
      const bare = card(stored(method));
      const carried = card(stored(method, { materials: 'withMaterials' }));
      assert.equal(carried, bare, method);
      assert.equal(bare.includes(LABEL), false);
    }
  });
});

testSeq('S4-T6 the form choice is option A and only when the flag is on', () => {
  reset();
  withLedger(Ledger, () => {
    const view = install();
    const html = view.views.contractor('new');
    const main = mainScreens({ parties: store.parties, projects: store.projects, agreements: [] });
    assert.equal(html, main.form());
    assert.equal(html.includes(LABEL), false);
    assert.equal(html.includes('data-cmaterials'), false);
  });
  reset();
  withLedger(supplyLedger.load(), () => {
    const view = install();
    const nav = followHash(view);
    g.location.hash = '#contractor/new';
    const html = view.views.contractor('new');
    const h2 = html.indexOf('<h2>' + H2 + '</h2>');
    const typeAt = html.indexOf('<div class="note">' + LABEL + '</div>');
    const payAt = html.indexOf('<div class="note">' + PAY + '</div>');
    assert.equal(html.split(LABEL).length - 1, 1);
    assert.ok(h2 >= 0 && typeAt > h2 && payAt > typeAt);
    const block =
      '<div class="note">' + LABEL + '</div><div class="pills">' +
      '<button type="button" class="pill on" data-cmaterials="laborOnly">' + LABOR + '</button>' +
      '<button type="button" class="pill" data-cmaterials="withMaterials">' + WITH + '</button>' +
      '</div>';
    assert.equal(html.slice(typeAt, payAt), block);
    assert.equal(block.includes('style='), false);
    View.onClick(/** @type {any} */ ({ id: '', disabled: false, dataset: { cmaterials: 'withMaterials' } }));
    const moved = nav.html();
    assert.equal(moved.includes('class="pill" data-cmaterials="laborOnly"'), true);
    assert.equal(moved.includes('class="pill on" data-cmaterials="withMaterials"'), true);
    View.onClick(/** @type {any} */ ({ id: '', disabled: false, dataset: { cmaterials: 'both' } }));
    const ignored = nav.html();
    assert.equal(ignored.includes('class="pill on" data-cmaterials="withMaterials"'), true);
    View.onClick(/** @type {any} */ ({ id: '', disabled: false, dataset: { cparty: 'party-1' } }));
    View.onClick(/** @type {any} */ ({ id: '', disabled: false, dataset: { cproj: 'job' } }));
    fields = { 'cw-desc': { value: 'wall' }, 'cw-rate': { value: '300000' }, 'cw-per': { value: '4000' }, 'cw-unit': { value: 'brick' } };
    View.onClick(/** @type {any} */ ({ id: 'act-new-agreement', disabled: false, dataset: {} }));
    assert.equal(store.agreements.length, 1);
    assert.equal(store.agreements[0].materials, 'withMaterials');
    View.onClick(/** @type {any} */ ({ id: 'act-new-agreement', disabled: false, dataset: {} }));
    const again = nav.html();
    assert.equal(again.includes('class="pill on" data-cmaterials="laborOnly"'), true);
  });
});

testSeq('S4-T7 toRemote keeps materials when the row has it and drops an extra key', () => {
  const Sync = require('../public/sync.js');
  for (const method of METHODS) {
    /** @type {any} */
    const row = input(method, { docType: 'agreement', currency: 'IQD', createdAtServer: 1, extra: 1, materials: 'withMaterials' });
    const remote = Sync.toRemote(row);
    assert.equal(remote.materials, 'withMaterials');
    assert.equal(Object.prototype.hasOwnProperty.call(remote, 'extra'), false);
    const bare = Sync.toRemote(input(method, { docType: 'agreement', currency: 'IQD', createdAtServer: 1, extra: 1 }));
    assert.equal(Object.prototype.hasOwnProperty.call(bare, 'materials'), false);
    /** @type {any} */
    const rev = Object.assign({}, row, {
      id: 'rev_aaaaaaaa-bbbb-4ccc-8ddd-000000000001',
      reversesId: row.id,
      reversalReason: 'fix',
    });
    const revRemote = Sync.toRemote(rev);
    assert.equal(revRemote.materials, 'withMaterials');
    assert.equal(Object.prototype.hasOwnProperty.call(revRemote, 'extra'), false);
    const built = Sync.toRemote(Object.assign({}, input(method, { docType: 'agreement', currency: 'IQD', createdAtServer: 1 }), {
      id: 'rev_aaaaaaaa-bbbb-4ccc-8ddd-000000000001',
      reversesId: row.id,
      reversalReason: 'fix',
    }));
    assert.equal(Object.prototype.hasOwnProperty.call(built, 'materials'), false);
  }
});

testSeq('S4-T8 sameContent treats materials as agreement content', () => {
  const Status = require('../public/sync-status.js');
  /** @type {any} */
  const row = {
    docType: 'agreement',
    id: 'aaaaaaaa-bbbb-4ccc-8ddd-000000000001',
    partyId: 'party-1',
    projectId: 'job',
    method: 'unit',
    description: 'wall',
    currency: 'IQD',
    createdBy: 'u-ameer',
    unitRate: 300000,
    unitQty: 4000,
    unitName: 'brick',
    materials: 'laborOnly',
  };
  assert.equal(Status.sameContent(row, Object.assign({}, row)), true);
  assert.equal(Status.sameContent(row, Object.assign({}, row, { materials: 'withMaterials' })), false);
  const left = Object.assign({}, row);
  const right = Object.assign({}, row);
  delete left.materials;
  delete right.materials;
  assert.equal(Status.sameContent(left, right), true);
});

testSeq('S4-T9 the rendered words are the three approved literals', () => {
  assert.equal(LABEL, 'نوع العقد');
  assert.equal(LABOR, 'عمل فقط');
  assert.equal(WITH, 'عمل ومواد');
  withLedger(supplyLedger.load(), () => {
    const html = card(stored('unit', { materials: 'withMaterials' }));
    assert.equal(html.includes(LABEL), true);
    assert.equal(html.includes(WITH), true);
    assert.equal(html.includes(LABOR), false);
    reset();
    const view = install();
    const form = view.views.contractor('new');
    assert.equal(form.split(LABEL).length - 1, 1);
    assert.equal(form.includes(LABOR), true);
    assert.equal(form.includes(WITH), true);
  });
});

testSeq('S5-F3 cancel of a withMaterials agreement copies materials onto the reversal', () => {
  reset();
  store.agreements = [stored('unit', { materials: 'withMaterials' })];
  const originalId = /** @type {string} */ (store.agreements[0].id);
  withLedger(supplyLedger.load(), () => {
    const view = install();
    view.views.contractor(originalId);
    fields['cw-reason'] = { value: 'ended' };
    View.onClick(/** @type {any} */ ({ id: 'act-cancel-agreement', disabled: false, dataset: {} }));
    const reversal = store.agreements.find(row => row && String(row.id).startsWith('rev_'));
    assert.ok(reversal);
    assert.equal(reversal.materials, 'withMaterials');
    assert.equal(reversal.reversesId, originalId);
  });
});
