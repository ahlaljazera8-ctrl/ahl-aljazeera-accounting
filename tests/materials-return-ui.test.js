'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const harness = require('./helpers/ledger-returns-on.js');
const DomSafe = require('../public/dom-safe.js');
const Off = require('../public/ledger.js');
const ProjectOff = require('../public/project-export.js');
const On = harness.installInRequireCache();
const projectExportId = require.resolve('../public/project-export.js');
delete require.cache[projectExportId];
const ProjectOn = require('../public/project-export.js');
const Foremen = require('../public/foremen.js');

const ROOT = path.join(__dirname, '..');
const owner = { uid: 'owner-1', role: 'owner', active: true, displayName: 'أمير' };
const site = { uid: 'site-1', role: 'site', active: true, displayName: 'سامي', assignedProjectIds: ['p1'] };
const projects = [{ id: 'p1', name: 'School', status: 'active' }];
const TEXTS = [
  ['RETURN_OWNER_ONLY', 'مرتجع المواد للمالك فقط'],
  ['RETURN_LINK_REQUIRED', 'قيد الشراء مطلوب'],
  ['RETURN_ORIGINAL_NOT_FOUND', 'قيد الشراء غير موجود'],
  ['RETURN_ORIGINAL_NOT_MATERIALS', 'المرتجع من قيد مواد فقط'],
  ['RETURN_ORIGINAL_REVERSED', 'الشراء معكوس مسبقاً'],
  ['RETURN_PROJECT_MISMATCH', 'المشروع لا يطابق الشراء'],
  ['RETURN_OVER_CAP', 'مجموع المرتجعات أكبر من قيمة الشراء'],
  ['RETURN_DATE_BEFORE_PURCHASE', 'تاريخ المرتجع لا يكون قبل الشراء'],
  ['RETURN_REASON_REQUIRED', 'سبب المرتجع مطلوب'],
  ['RETURN_REASON_TOO_LONG', 'سبب المرتجع أطول من 500 حرف'],
  ['RETURN_QTY_INVALID', 'الكمية يجب أن تكون رقماً صحيحاً موجباً'],
  ['RETURN_DEST_INVALID', 'جهة الاسترداد غير صالحة'],
  ['RETURN_FOREMAN_REQUIRED', 'اختر خلفة لاستلام النقد'],
  ['RETURN_FOREMAN_FORBIDDEN', 'معرّف الخلفة فقط عند الاسترداد نقداً للخلفة'],
  ['RETURN_VENDOR_NAME_REQUIRED', 'رصيد البائع يحتاج اسم بائع على الشراء'],
  ['RETURN_VENDOR_NAME_MISMATCH', 'اسم البائع لا يطابق الشراء'],
  ['RETURN_FIELDS_ON_OTHER_TYPE', 'حقول المرتجع فقط لقيد المرتجع'],
  ['PURCHASE_HAS_LIVE_RETURN', 'لا يمكن عكس هذا الشراء: له مرتجع. اعكس المرتجع أولاً'],
  ['REVERSAL_RETURN_FIELD_MISMATCH', 'قيد العكس يجب أن ينسخ حقول المرتجع'],
];

/** @type {any} */
const g = globalThis;

/**
 * @param {Record<string, unknown>} [extra]
 */
function purchase(extra) {
  return {
    id: 'buy',
    projectId: 'p1',
    direction: 'expense',
    entryType: 'materials',
    amount: 1000000,
    currency: 'IQD',
    entryDate: '2026-12-01',
    description: 'سمنت',
    partyName: 'شركة النور',
    isReversal: false,
    createdBy: owner.uid,
    createdByName: 'أمير',
    createdAtDevice: 1,
    deviceId: 'phone',
    ...extra,
  };
}

/**
 * @param {Record<string, unknown>} [extra]
 */
function ret(extra) {
  return On.makeReturn(purchase(), {
    user: owner,
    id: 'ret',
    amount: 200000,
    reason: 'تالف',
    refundTo: 'owner',
    now: 2,
    deviceId: 'phone',
    entryDate: '2026-12-07',
    ...extra,
  });
}

/**
 * @param {Record<string, unknown>} row
 * @param {readonly Record<string, unknown>[]} [ledger]
 * @param {Record<string, unknown>} [ctx]
 */
function codes(row, ledger, ctx) {
  return [...On.validateEntry(row, { user: owner, ledger: ledger || [purchase()], projects, ...ctx })];
}

function points(text) {
  return Array.from(String(text)).map(ch => ch.codePointAt(0));
}

function sha(text) {
  return crypto.createHash('sha256').update(text).digest('hex');
}

/**
 * @param {any} api
 * @param {Record<string, unknown>} store
 */
function mount(api, store) {
  g.Ledger = api;
  g.DomSafe = DomSafe;
  g.K = {
    foremen: 'foremen',
    foremanMoves: 'foremanMoves',
    entries: 'entries',
    projects: 'projects',
    outbox: 'outbox',
    syncErrors: 'syncErrors',
  };
  g.get = (key, fallback) => (Object.prototype.hasOwnProperty.call(store, key) ? store[key] : fallback);
  g.set = () => Promise.resolve();
  g.me = () => owner;
  g.uuid = () => 'form';
  g.today = () => '2026-12-07';
  g.deviceId = 'phone';
  g.demoRole = () => '';
  const views = {};
  Foremen.install({
    views,
    titles: {},
    state: {},
    render() {},
    esc(value) {
      return String(value == null ? '' : value)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;');
    },
    money: (n, cls) => '<b class="num' + (cls ? ' ' + cls : '') + '">' + api.fmt(n) + ' د.ع</b>',
    queueDoc() {},
    confirmShell: inner => inner,
    lastSyncAt: () => 0,
    formatSyncTime: () => '',
  });
  return views;
}

function exportInput(entries, foremen) {
  return {
    user: owner,
    projectId: 'p1',
    projects,
    entries,
    accountTxns: [],
    agreements: [],
    parties: [],
    foremen: foremen || [],
    foremanMoves: [],
    syncErrors: {},
    outbox: [],
    start: '',
    contractValue: null,
    legacyCards: [{ id: 'leg-1', name: 'قديم', agreed: 10, paid: 0, remaining: 10 }],
  };
}

function csvLines(csv) {
  return String(csv).replace(/^\uFEFF/, '').replace(/\r\n$/, '').split('\r\n');
}

test.describe('materials return ui', { concurrency: 1 }, () => {
  test('U1 the 19 texts match the approved list as code points', () => {
    assert.deepEqual(Object.keys(On.RETURN_ERROR_TEXT), TEXTS.map(row => row[0]));
    const buy = purchase();
    const made = ret();
    const reversedBuy = purchase();
    const buyRev = On.makeReversal(reversedBuy, { user: owner, reason: 'تصحيح', now: 3, deviceId: 'phone', entryDate: '2026-12-03' });
    const cases = {
      RETURN_OWNER_ONLY: On.validateEntry(made, { user: site, ledger: [buy], projects }),
      RETURN_LINK_REQUIRED: codes(Object.assign({}, made, { returnsEntryId: undefined })),
      RETURN_ORIGINAL_NOT_FOUND: codes({ ...made, returnsEntryId: 'missing' }, []),
      RETURN_ORIGINAL_NOT_MATERIALS: codes(made, [{ ...buy, entryType: 'labour' }]),
      RETURN_ORIGINAL_REVERSED: codes(made, [reversedBuy, buyRev]),
      RETURN_PROJECT_MISMATCH: codes({ ...made, projectId: 'p2' }),
      RETURN_OVER_CAP: codes({ ...made, amount: 1000001 }),
      RETURN_DATE_BEFORE_PURCHASE: codes({ ...made, entryDate: '2026-11-01' }),
      RETURN_REASON_REQUIRED: codes({ ...made, returnReason: '   ' }),
      RETURN_REASON_TOO_LONG: codes({ ...made, returnReason: 'ا'.repeat(501) }),
      RETURN_QTY_INVALID: codes({ ...made, returnQty: 0 }),
      RETURN_DEST_INVALID: codes({ ...made, refundTo: 'nope' }),
      RETURN_FOREMAN_REQUIRED: codes({ ...made, refundTo: 'foreman', foremanId: '' }),
      RETURN_FOREMAN_FORBIDDEN: codes({ ...made, refundTo: 'owner', foremanId: 'f1' }),
      RETURN_VENDOR_NAME_REQUIRED: codes(ret({ refundTo: 'vendorCredit' }), [purchase({ partyName: '  ' })]),
      RETURN_VENDOR_NAME_MISMATCH: codes({ ...ret({ refundTo: 'vendorCredit' }), partyName: 'آخر' }),
      RETURN_FIELDS_ON_OTHER_TYPE: codes({ ...buy, returnReason: 'تالف' }, [buy]),
      PURCHASE_HAS_LIVE_RETURN: On.validateEntry(
        On.makeReversal(buy, { user: owner, reason: 'تصحيح', now: 4, deviceId: 'phone', entryDate: '2026-12-08' }),
        { user: owner, ledger: [buy, made], projects },
      ),
      REVERSAL_RETURN_FIELD_MISMATCH: On.validateEntry(
        { ...On.makeReversal(made, { user: owner, reason: 'تصحيح', now: 5, deviceId: 'phone', entryDate: '2026-12-08' }), refundTo: 'foreman' },
        { user: owner, ledger: [buy, made], projects },
      ),
    };
    for (const [code, text] of TEXTS) {
      assert.ok(cases[code].includes(code), code);
      assert.deepEqual(points(On.errorMessage([code])), points(text));
    }
  });

  test('U2 errorText is own-key only', () => {
    for (const key of ['constructor', '__proto__', 'toString', 'hasOwnProperty']) {
      assert.equal(On.errorText(key), key);
    }
    assert.equal(On.errorText('DUPLICATE'), 'DUPLICATE');
    assert.equal(On.errorText('القيد معكوس مسبقاً'), 'القيد معكوس مسبقاً');
    assert.equal(On.errorMessage(undefined), '');
    assert.equal(On.errorMessage([]), '');
  });

  test('U3 errorMessage keeps order and the Arabic semicolon', () => {
    assert.equal(On.errorMessage(['RETURN_OWNER_ONLY', 'القيد معكوس مسبقاً', 'RETURN_LINK_REQUIRED']), 'مرتجع المواد للمالك فقط؛ القيد معكوس مسبقاً؛ قيد الشراء مطلوب');
  });

  test('U4 canRecordReturn truth table', () => {
    const buy = purchase({ foremanId: 'f1' });
    const entries = [buy];
    assert.equal(Off.canRecordReturn(owner, buy, entries, {}, projects), false);
    assert.equal(On.canRecordReturn(site, buy, entries, {}, projects), false);
    assert.equal(On.canRecordReturn({ ...owner, active: false }, buy, entries, {}, projects), false);
    assert.equal(On.canRecordReturn(owner, { ...buy, entryType: 'labour' }, entries, {}, projects), false);
    assert.equal(On.canRecordReturn(owner, { ...buy, isReversal: true }, entries, {}, projects), false);
    const rev = On.makeReversal(buy, { user: owner, reason: 'تصحيح', now: 3, deviceId: 'phone', entryDate: '2026-12-03' });
    assert.equal(On.canRecordReturn(owner, buy, [buy, rev], {}, projects), false);
    const full = ret({ amount: 1000000 });
    assert.equal(On.canRecordReturn(owner, buy, [buy, full], {}, projects), false);
    assert.equal(On.canRecordReturn(owner, buy, entries, {}, [{ id: 'p1', name: 'School', status: 'archived' }]), false);
    assert.equal(On.canRecordReturn(owner, buy, entries, {}, [{ id: 'p1', name: 'School', status: 'closed' }]), false);
    assert.equal(On.canRecordReturn(owner, buy, entries, {}, []), false);
    assert.equal(On.canRecordReturn(owner, buy, entries, {}, undefined), false);
    assert.equal(On.canRecordReturn(owner, buy, entries, {}, projects), true);
    const refused = ret({ amount: 1000000 });
    assert.equal(On.canRecordReturn(owner, buy, [buy, refused], { ret: 'refused' }, projects), true);
  });

  test('U5 refundLabel', () => {
    assert.equal(On.refundLabel('owner'), 'نقداً للمالك');
    assert.equal(On.refundLabel('foreman'), 'نقداً للخلفة');
    assert.equal(On.refundLabel('vendorCredit'), 'رصيد لنا عند البائع');
    assert.equal(On.refundLabel('constructor'), '');
    assert.equal(On.refundLabel(''), '');
    assert.equal(On.refundLabel(undefined), '');
  });

  test('U6 parseReturnQty', () => {
    assert.equal(On.parseReturnQty(''), undefined);
    assert.equal(On.parseReturnQty('  '), undefined);
    assert.equal(On.parseReturnQty(null), undefined);
    assert.equal(On.parseReturnQty(undefined), undefined);
    assert.equal(On.parseReturnQty('12'), 12);
    assert.equal(On.parseReturnQty(' 5 '), 5);
    assert.equal(On.parseReturnQty('١٢'), 12);
    assert.equal(On.parseReturnQty('۱۲'), 12);
    assert.ok(Number.isNaN(On.parseReturnQty('abc')));
    assert.ok(Number.isNaN(On.parseReturnQty('1.5')));
    assert.ok(Number.isNaN(On.parseReturnQty('1,000')));
    assert.ok(Number.isNaN(On.parseReturnQty('-5')));
    assert.equal(On.parseReturnQty('0'), 0);
    const saved = On.makeReturn(purchase(), {
      user: owner, id: 'qty', amount: 10, reason: 'تالف', refundTo: 'owner', qty: On.parseReturnQty('١٢'),
      now: 1, deviceId: 'phone', entryDate: '2026-12-07',
    });
    assert.equal(saved.returnQty, 12);
    assert.deepEqual(codes(saved), []);
    for (const raw of ['abc', '1.5', '1,000', '-5', '0']) {
      const row = On.makeReturn(purchase(), {
        user: owner, id: 'bad-' + raw, amount: 10, reason: 'تالف', refundTo: 'owner', qty: On.parseReturnQty(raw),
        now: 1, deviceId: 'phone', entryDate: '2026-12-07',
      });
      assert.ok(codes(row).includes('RETURN_QTY_INVALID'), raw);
    }
  });

  test('U7 foremanReturnNotes', () => {
    const buy = purchase({ id: 'buy', foremanId: 'f1' });
    const other = purchase({ id: 'buy2', foremanId: 'f2' });
    const toF2a = { ...ret({ id: 'a', refundTo: 'foreman', foremanId: 'f2' }), returnsEntryId: 'buy' };
    const toF2b = { ...ret({ id: 'b', refundTo: 'foreman', foremanId: 'f2' }), returnsEntryId: 'buy' };
    const toOwner = { ...ret({ id: 'c', refundTo: 'owner' }), returnsEntryId: 'buy' };
    const same = { ...ret({ id: 'd', refundTo: 'foreman', foremanId: 'f1' }), returnsEntryId: 'buy' };
    const credit = { ...ret({ id: 'e', refundTo: 'vendorCredit' }), returnsEntryId: 'buy' };
    const gone = On.makeReversal(toOwner, { user: owner, reason: 'تصحيح', now: 9, deviceId: 'phone', entryDate: '2026-12-08' });
    const onOther = { ...ret({ id: 'g', refundTo: 'foreman', foremanId: 'f1' }), returnsEntryId: 'buy2' };
    const none = purchase({ id: 'buy3' });
    const fromNone = { ...ret({ id: 'h', refundTo: 'owner' }), returnsEntryId: 'buy3' };
    const rows = [buy, other, none, toF2a, toF2b, toOwner, same, credit, onOther, fromNone];
    const dump = value => JSON.parse(JSON.stringify(value));
    const notes = dump(On.foremanReturnNotes('f1', rows, {}));
    assert.equal(notes.length, 2);
    assert.deepEqual(notes[0], { kind: 'foreman', receiverId: 'f2', returnIds: ['a', 'b'] });
    assert.deepEqual(notes[1], { kind: 'owner', returnIds: ['c'] });
    assert.deepEqual(dump(On.foremanReturnNotes('f1', rows, { c: 'no' })), [{ kind: 'foreman', receiverId: 'f2', returnIds: ['a', 'b'] }]);
    assert.deepEqual(dump(On.foremanReturnNotes('f1', rows.concat([gone]), {})), [{ kind: 'foreman', receiverId: 'f2', returnIds: ['a', 'b'] }]);
    assert.deepEqual(dump(On.foremanReturnNotes('f2', rows, {})), [{ kind: 'foreman', receiverId: 'f1', returnIds: ['g'] }]);
    const ctorBuy = purchase({ id: 'ctor', foremanId: 'constructor' });
    const ctorRet = { ...ret({ id: 'cr', refundTo: 'foreman', foremanId: 'f2' }), returnsEntryId: 'ctor' };
    assert.equal(On.foremanReturnNotes('constructor', [ctorBuy, ctorRet], {})[0].receiverId, 'f2');
    const ctorCash = { ...ret({ id: 'cc', refundTo: 'foreman', foremanId: 'constructor' }), returnsEntryId: 'buy' };
    assert.equal(On.foremanReturnNotes('f1', [buy, ctorCash], {})[0].receiverId, 'constructor');
    const before = dump(On.foremanBalance('f1', [], rows, {}));
    On.foremanReturnNotes('f1', rows, {});
    assert.deepEqual(dump(On.foremanBalance('f1', [], rows, {})), before);
  });

  test('U8 home CSV', () => {
    const buy = purchase({ id: 'ab12cd34ef567890' });
    const back = {
      ...ret({ id: 'ret1', refundTo: 'owner' }),
      returnsEntryId: buy.id,
      createdAtDevice: 2,
    };
    const off = Off.toCSV([buy, back], projects);
    const golden = '\uFEFFid,projectId,projectName,entryDate,direction,entryType,amount,signedAmount,currency,description,partyName,isReversal,reversesEntryId,reversalReason,createdBy,createdByName,createdAtDevice,deviceId\r\nab12cd34ef567890,p1,School,2026-12-01,expense,materials,1000000,1000000,IQD,سمنت,شركة النور,false,,,owner-1,أمير,1,phone\r\nret1,p1,School,2026-12-07,expense,materialReturn,200000,-200000,IQD,,شركة النور,false,,,owner-1,أمير,2,phone\r\n';
    assert.equal(off, golden);
    const ali = [{ id: 'f2', name: 'علي' }];
    const toAli = { ...back, id: 'ret2', refundTo: 'foreman', foremanId: 'f2' };
    const on = On.toCSV([buy, toAli], projects, ali);
    const lines = csvLines(on);
    assert.equal(lines[0], 'id,projectId,projectName,entryDate,direction,entryType,amount,signedAmount,currency,description,partyName,isReversal,reversesEntryId,reversalReason,createdBy,createdByName,createdAtDevice,deviceId,قيد الشراء المرتجع منه,جهة الاسترداد');
    assert.equal(lines[1].split(',').slice(0, 18).join(','), golden.replace(/^\uFEFF/, '').split('\r\n')[1]);
    assert.equal(lines[2].split(',').slice(0, 18).join(','), 'ret2,p1,School,2026-12-07,expense,materialReturn,200000,-200000,IQD,,شركة النور,false,,,owner-1,أمير,2,phone');
    assert.ok(lines[2].endsWith('2026-12-01 · شركة النور · 1000000 · ab12cd34,نقداً للخلفة (علي)'));
    const ownerRow = csvLines(On.toCSV([buy, back], projects, ali))[2];
    assert.ok(ownerRow.endsWith('2026-12-01 · شركة النور · 1000000 · ab12cd34,نقداً للمالك'));
    const credit = { ...back, refundTo: 'vendorCredit' };
    assert.ok(csvLines(On.toCSV([buy, credit], projects, ali))[2].endsWith('رصيد لنا عند البائع'));
    const missingName = csvLines(On.toCSV([buy, toAli], projects))[2];
    assert.ok(missingName.endsWith('نقداً للخلفة (f2)'));
    const orphan = { ...back, returnsEntryId: 'gone' };
    assert.ok(csvLines(On.toCSV([orphan], projects, ali))[1].endsWith('gone,نقداً للمالك'));
    assert.ok(lines[1].endsWith(',,'));
    assert.equal(lines[2].split(',')[5], 'materialReturn');
  });

  test('U9 project CSV', () => {
    const buy = purchase({ id: 'ab12cd34ef567890', foremanId: 'f1' });
    const back = { ...ret({ id: 'ret1', refundTo: 'foreman', foremanId: 'f2' }), returnsEntryId: buy.id };
    const foremen = [{ id: 'f2', name: 'علي', projectId: 'p1' }];
    const offBuilt = ProjectOff.buildProjectExport(exportInput([buy, back], foremen));
    const onBuilt = ProjectOn.buildProjectExport(exportInput([buy, back], foremen));
    const offCsv = ProjectOff.projectExportToCSV(offBuilt);
    const onCsv = ProjectOn.projectExportToCSV(onBuilt);
    const offLines = csvLines(offCsv);
    const onLines = csvLines(onCsv);
    assert.equal(offLines[0].split(',').length, 21);
    assert.equal(onLines[0].split(',').slice(0, 21).join(','), offLines[0]);
    assert.ok(onLines[0].endsWith(',قيد الشراء المرتجع منه,جهة الاسترداد'));
    const onRet = onLines.find(line => line.startsWith('قيد,ret1,'));
    assert.ok(onRet.endsWith('2026-12-01 · شركة النور · 1000000 · ab12cd34,نقداً للخلفة (علي)'));
    const onBuy = onLines.find(line => line.startsWith('قيد,ab12cd34ef567890,'));
    assert.ok(onBuy.endsWith(',,'));
    const legacy = onLines.find(line => line.startsWith('عقد قديم,'));
    assert.equal(legacy.split(',').length, 23);
    assert.ok(legacy.endsWith(',,'));
    const offSummary = offCsv.slice(offCsv.indexOf('\r\n\r\n') + 4);
    const onSummary = onCsv.slice(onCsv.indexOf('\r\n\r\n') + 4);
    assert.equal(onSummary, offSummary);
    assert.ok(onSummary.includes('خلفات المشروع'));
  });

  test('U10 foreman history notes and figures', () => {
    const buy = purchase({ foremanId: 'f1' });
    const cash = { ...ret({ refundTo: 'foreman', foremanId: 'f2', returnReason: 'تالف' }), returnsEntryId: 'buy' };
    const store = {
      foremen: [{ id: 'f1', name: '<i>x</i>', projectId: 'p1' }, { id: 'f2', name: 'علي', projectId: 'p1' }],
      foremanMoves: [{ id: 'm1', foremanId: 'f1', kind: 'advance', amount: 1000000, date: '2026-12-01', isReversal: false, createdBy: 'owner-1' }],
      entries: [buy, cash],
      projects,
      outbox: [],
      syncErrors: {},
    };
    const before = On.foremanBalance('f1', store.foremanMoves, [buy], {});
    const views = mount(On, store);
    const f1 = views.foreman('f1');
    assert.match(f1, /مرتجع مواد من هذه العهدة: النقد استلمه علي/);
    assert.equal(f1.includes('<i>'), false);
    const nasty = mount(On, {
      ...store,
      entries: [buy, { ...cash, foremanId: 'f9', id: 'n' }],
      foremen: [{ id: 'f1', name: 'حسن', projectId: 'p1' }, { id: 'f9', name: '<i>x</i>', projectId: 'p1' }],
    });
    assert.match(nasty.foreman('f1'), /النقد استلمه &lt;i&gt;x&lt;\/i&gt;/);
    const ownerCash = mount(On, { ...store, entries: [buy, { ...ret({ refundTo: 'owner' }), returnsEntryId: 'buy' }] });
    assert.match(ownerCash.foreman('f1'), /مرتجع مواد من هذه العهدة: النقد استلمه المالك/);
    const f1views = mount(On, store);
    const card = f1views.foreman('f1');
    const summary = card.slice(0, card.indexOf('<h2>السلف</h2>'));
    assert.match(summary, /إجمالي المستلم/);
    const spentAt = card.indexOf('<span>مجموع المصروف</span>');
    const spentCell = card.slice(spentAt, card.indexOf('</div>', spentAt));
    assert.match(spentCell, /1,000,000/);
    assert.match(card, /الرصيد/);
    assert.equal(before.held, 0);
    const f2 = mount(On, {
      ...store,
      foremanMoves: [{ id: 'm2', foremanId: 'f2', kind: 'advance', amount: 0, date: '2026-12-01', isReversal: false, createdBy: 'owner-1' }],
      entries: [buy, cash],
    }).foreman('f2');
    assert.equal(f2.includes('مرتجع مواد من هذه العهدة'), false);
    const f2spent = f2.slice(f2.indexOf('<span>مجموع المصروف</span>'), f2.indexOf('</div>', f2.indexOf('<span>مجموع المصروف</span>')));
    assert.match(f2spent, />0 د\.ع</);
    assert.match(f2, /نقد مرتجع مستلم/);
    assert.match(f2, /مرتجع مواد/);
    assert.ok(f2.indexOf('<h2>نقد مرتجع مستلم</h2>') > f2.indexOf('<h2>المصاريف</h2>'));
    const expenseCard = f2.slice(f2.indexOf('<h2>المصاريف</h2>'), f2.indexOf('<h2>نقد مرتجع مستلم</h2>'));
    assert.equal(expenseCard.includes('مرتجع مواد'), false);
    const rev = On.makeReversal(cash, { user: owner, reason: 'تصحيح', now: 8, deviceId: 'phone', entryDate: '2026-12-08' });
    const still = { ...cash, id: 'ret2' };
    const reversed = mount(On, { ...store, entries: [buy, cash, still, rev] }).foreman('f2');
    assert.match(reversed, /تصحيح \(قيد عكسي\) · مرتجع مواد/);
    assert.equal(before.remaining, On.foremanBalance('f1', store.foremanMoves, store.entries, {}).remaining);
  });

  test('U10b a reversed-only return stays on the cash history card', () => {
    const buy = purchase({ foremanId: 'f1' });
    const cash = { ...ret({ refundTo: 'foreman', foremanId: 'f2', returnReason: 'تالف' }), returnsEntryId: 'buy' };
    const rev = On.makeReversal(cash, { user: owner, reason: 'تصحيح', now: 8, deviceId: 'phone', entryDate: '2026-12-08' });
    const html = mount(On, {
      foremen: [{ id: 'f1', name: 'حسن', projectId: 'p1' }, { id: 'f2', name: 'علي', projectId: 'p1' }],
      foremanMoves: [{ id: 'm2', foremanId: 'f2', kind: 'advance', amount: 500000, date: '2026-12-01', isReversal: false, createdBy: 'owner-1' }],
      entries: [buy, cash, rev],
      projects,
      outbox: [],
      syncErrors: {},
    }).foreman('f2');
    const summary = html.slice(0, html.indexOf('<h2>السلف</h2>'));
    assert.equal(summary.includes('نقد مرتجع مستلم'), false);
    assert.match(html, /<h2>نقد مرتجع مستلم<\/h2>/);
    assert.match(html, /تصحيح \(قيد عكسي\) · مرتجع مواد/);
    const holdAt = html.indexOf('<span>المتبقي معه</span>');
    const holdCell = html.slice(holdAt, html.indexOf('</div>', holdAt));
    assert.match(holdCell, /500,000/);
  });

  test('U12 returnBlocksReversal matches the validator', () => {
    const buy = purchase();
    const made = ret();
    const rev = On.makeReversal(made, { user: owner, reason: 'تصحيح', now: 4, deviceId: 'phone', entryDate: '2026-12-08' });
    const matrix = [
      { orig: buy, entries: [buy], errors: {} },
      { orig: buy, entries: [buy, made], errors: {} },
      { orig: buy, entries: [buy, made, rev], errors: {} },
      { orig: buy, entries: [buy, made], errors: { ret: 'no' } },
      { orig: rev, entries: [buy, made, rev], errors: {} },
      { orig: { ...buy, id: 'lab', entryType: 'labour' }, entries: [{ ...buy, id: 'lab', entryType: 'labour' }, buy, made], errors: {} },
      { orig: undefined, entries: [buy, made], errors: {} },
    ];
    for (const row of matrix) {
      const blocked = On.returnBlocksReversal(row.orig, row.entries, row.errors);
      let fromValidator = false;
      if (row.orig) {
        const attempt = On.makeReversal(row.orig, { user: owner, reason: 'تصحيح', now: 9, deviceId: 'phone', entryDate: '2026-12-09' });
        fromValidator = On.validateEntry(attempt, { user: owner, ledger: row.entries, projects, errors: row.errors }).includes('PURCHASE_HAS_LIVE_RETURN');
      }
      assert.equal(blocked, fromValidator);
      assert.equal(Off.returnBlocksReversal(row.orig, row.entries, row.errors), fromValidator);
    }
  });

  test('U13 version pins', () => {
    const sw = fs.readFileSync(path.join(ROOT, 'public/sw.js'), 'utf8');
    const version = sw.match(/const VERSION = '([^']+)'/)[1];
    assert.equal(Off.APP_VERSION, version);
    assert.match(version, /^aj-p0-v[0-9]+$/);
    for (const file of ['tests/shell-cache.test.js', 'tests/webkit-upgrade.test.js', 'tests/materials-return-ui.test.js']) {
      assert.equal(/aj-p0-v[0-9]+/.test(fs.readFileSync(path.join(ROOT, file), 'utf8')), false, file + ' must read the sw version, not hard-code it');
    }
  });

  test('U14 RETURNS_ON stays false once', () => {
    const ledger = fs.readFileSync(path.join(ROOT, 'public/ledger.js'), 'utf8');
    const render = fs.readFileSync(path.join(ROOT, 'public/render.js'), 'utf8');
    assert.equal(ledger.split('const RETURNS_ON = false;').length - 1, 1);
    assert.equal(/RETURNS_ON\s*=/.test(render), false);
  });

  test('U15 golden sha', () => {
    const file = fs.readFileSync(path.join(ROOT, 'tests/golden/sign-snapshots.txt'));
    assert.equal(sha(file), '6cc966a2f208fdde30ad61b250799d546ddb592993631f48cf81135046e3c296');
  });

  test('U16 custody split property', () => {
    function mulberry32(seed) {
      let a = seed >>> 0;
      return function next() {
        a = (a + 0x6d2b79f5) | 0;
        let t = Math.imul(a ^ (a >>> 15), 1 | a);
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
      };
    }
    function effectOf(row) {
      const sign = row.entryType === 'materialReturn' ? -1 : 1;
      return (row.isReversal ? -1 : 1) * sign;
    }
    function moveSigned(row) {
      return row.amount * (row.isReversal ? -1 : 1);
    }
    function independent(foremanId, moves, entries, errors) {
      const err = errors || {};
      const live = row => !!(row && row.id && !(Object.hasOwn(err, row.id) && err[row.id]));
      let held = 0;
      let advances = 0;
      let settles = 0;
      let returnMoves = 0;
      for (const move of moves) {
        if (!live(move) || move.foremanId !== foremanId || typeof move.amount !== 'number' || !Number.isFinite(move.amount)) continue;
        const signed = moveSigned(move);
        if (move.kind === 'advance') { held += signed; advances += signed; }
        else if (move.kind === 'settle') { held += signed; settles += signed; }
        else if (move.kind === 'return') { held -= signed; returnMoves += signed; }
      }
      let spentOld = 0;
      const rows = [];
      for (const row of entries) {
        if (!live(row) || row.foremanId !== foremanId || row.direction !== 'expense') continue;
        if (typeof row.amount !== 'number' || !Number.isFinite(row.amount)) continue;
        held -= row.amount * effectOf(row);
        spentOld += row.amount * effectOf(row);
        rows.push(row);
      }
      return { held, advances, settles, returnMoves, spentOld, rows };
    }
    const foremanIds = ['f1', 'f2', 'f3'];
    for (let n = 1; n <= 300; n += 1) {
      const rnd = mulberry32(n * 997);
      const pick = list => list[Math.floor(rnd() * list.length)];
      /** @type {any[]} */
      const moves = [];
      /** @type {any[]} */
      const entries = [];
      const errors = {};
      for (let i = 0; i < 4; i += 1) {
        const id = 'm' + n + '-' + i;
        moves.push({
          id,
          foremanId: pick(foremanIds),
          kind: pick(['advance', 'settle', 'return']),
          amount: Math.floor(rnd() * 20) * 1000,
          date: '2026-12-01',
          isReversal: rnd() < 0.2,
          createdBy: owner.uid,
        });
        if (rnd() < 0.15) errors[id] = 'refused';
      }
      for (let i = 0; i < 3; i += 1) {
        const id = 'e' + n + '-' + i;
        const type = pick(['materials', 'expense', 'labour']);
        entries.push({
          id,
          projectId: 'p1',
          direction: 'expense',
          entryType: type,
          amount: 1000 + Math.floor(rnd() * 50) * 1000,
          currency: 'IQD',
          entryDate: '2026-12-01',
          description: 'بند',
          partyName: 'شركة النور',
          isReversal: rnd() < 0.1,
          createdBy: owner.uid,
          foremanId: rnd() < 0.2 ? '' : pick(foremanIds),
        });
      }
      const materials = entries.filter(row => row.entryType === 'materials' && row.isReversal !== true && row.foremanId);
      if (materials.length) {
        const buy = materials[0];
        const dest = pick(['owner', 'foreman', 'vendorCredit']);
        const receiver = dest === 'foreman' ? pick(foremanIds) : '';
        const back = On.makeReturn(buy, {
          user: owner,
          id: 'r' + n,
          amount: Math.max(1, Math.floor(buy.amount / 5)),
          reason: 'تالف',
          refundTo: dest,
          foremanId: receiver,
          now: n,
          deviceId: 'phone',
          entryDate: '2026-12-02',
        });
        entries.push(back);
        if (rnd() < 0.25) {
          entries.push(On.makeReversal(back, { user: owner, reason: 'تصحيح', now: n, deviceId: 'phone', entryDate: '2026-12-03' }));
        }
        if (rnd() < 0.2) errors[back.id] = 'refused';
      }
      for (const id of foremanIds) {
        const model = independent(id, moves, entries, errors);
        const split = On.custodySplit(model.rows);
        assert.equal(split.spent - split.cashBack, model.spentOld, 'ledger ' + n + ' ' + id);
        const fig = On.foremanBalance(id, moves, entries, errors);
        assert.equal(fig.held, model.held);
        assert.equal(model.held, model.advances + model.settles - model.returnMoves + split.cashBack - split.spent);
        if (!entries.some(row => row.entryType === 'materialReturn' && row.foremanId === id && !errors[row.id])) {
          const liveReturn = model.rows.some(row => row.entryType === 'materialReturn');
          if (!liveReturn) {
            assert.equal(split.cashBack, 0);
            assert.equal(split.spent, model.spentOld);
          }
        }
        const off = Off.custodySplit(model.rows);
        assert.deepEqual(off, { spent: model.spentOld, cashBack: 0 });
      }
    }
  });

  test('U17 foreman cards', () => {
    const buy = purchase({ foremanId: 'f1', description: 'سمنت' });
    const back = {
      ...ret({ refundTo: 'foreman', foremanId: 'f1', returnReason: 'تالف' }),
      entryDate: '2026-12-02',
      description: '',
    };
    const store = {
      foremen: [{ id: 'f1', name: 'حسن', projectId: 'p1' }],
      foremanMoves: [{ id: 'm1', foremanId: 'f1', kind: 'advance', amount: 1000000, date: '2026-12-01', isReversal: false, createdBy: 'owner-1' }],
      entries: [buy, back],
      projects,
      outbox: [],
      syncErrors: {},
    };
    const on = mount(On, store);
    for (const html of [on.foremen(), on.foreman('f1')]) {
      const at = html.indexOf('<span>مجموع المصروف</span>');
      const cell = html.slice(at, html.indexOf('</div>', at));
      assert.match(cell, /1,000,000/);
      assert.equal(cell.includes('\u2212'), false);
      assert.match(html, /نقد مرتجع مستلم/);
      const holdAt = html.indexOf('<span>المتبقي معه</span>');
      const holdCell = html.slice(holdAt, html.indexOf('</div>', holdAt));
      assert.match(holdCell, /200,000/);
      assert.equal(holdCell.includes('استلام'), false);
    }
    const detail = on.foreman('f1');
    const expense = detail.slice(detail.indexOf('<h2>المصاريف</h2>'), detail.indexOf('<h2>نقد مرتجع مستلم</h2>'));
    assert.equal(expense.includes('>مرتجع مواد<'), false);
    assert.equal(expense.includes('>مصروف<'), false);
    const plainStore = {
      ...store,
      entries: [buy],
    };
    const plainHtml = mount(On, plainStore).foreman('f1');
    assert.equal(plainHtml.includes('نقد مرتجع مستلم'), false);
    const rev = On.makeReversal(back, { user: owner, reason: 'تصحيح', now: 4, deviceId: 'phone', entryDate: '2026-12-08' });
    const reversedHtml = mount(On, { ...store, entries: [buy, back, rev] }).foreman('f1');
    const reversedSummary = reversedHtml.slice(0, reversedHtml.indexOf('<h2>السلف</h2>'));
    assert.equal(reversedSummary.includes('نقد مرتجع مستلم'), false);
    assert.match(reversedHtml, /<h2>نقد مرتجع مستلم<\/h2>/);
    assert.match(reversedHtml, /تصحيح \(قيد عكسي\) · مرتجع مواد/);
    const payer = mount(On, { ...store, entries: [buy, { ...back, foremanId: 'f2' }], foremen: [{ id: 'f1', name: 'حسن', projectId: 'p1' }, { id: 'f2', name: 'علي', projectId: 'p1' }] }).foreman('f1');
    assert.equal(payer.includes('نقد مرتجع مستلم'), false);
    const refused = mount(On, { ...store, syncErrors: { ret: 'no' } }).foreman('f1');
    assert.equal(refused.includes('نقد مرتجع مستلم'), false);
    const both = mount(On, {
      ...store,
      foremanMoves: store.foremanMoves.concat([{ id: 'm2', foremanId: 'f1', kind: 'return', amount: 10000, date: '2026-12-03', isReversal: false, createdBy: 'owner-1' }]),
    }).foreman('f1');
    const advances = both.slice(both.indexOf('<h2>السلف</h2>'), both.indexOf('<h2>المصاريف</h2>'));
    assert.equal(advances.split('>استلام<').length - 1, 1);
    assert.equal(advances.includes('نقد مرتجع مستلم'), false);
    assert.equal(both.split('نقد مرتجع مستلم').length - 1, 2);
    const aliOnly = mount(On, {
      foremen: [{ id: 'f2', name: 'علي', projectId: 'p1' }, { id: 'f1', name: 'حسن', projectId: 'p1' }],
      foremanMoves: [{ id: 'a', foremanId: 'f2', kind: 'advance', amount: 500000, date: '2026-12-01', isReversal: false, createdBy: 'owner-1' }],
      entries: [buy, { ...back, id: 'ali', foremanId: 'f2', amount: 100000 }],
      projects, outbox: [], syncErrors: {},
    });
    assert.equal(aliOnly.foremen().includes('آخر مصروف'), true);
    const aliCard = aliOnly.foremen();
    const aliBlock = aliCard.slice(aliCard.indexOf('علي'), aliCard.indexOf('حسن'));
    assert.equal(aliBlock.includes('آخر مصروف'), false);
    assert.match(aliCard.slice(aliCard.indexOf('حسن')), /آخر مصروف/);
    const off = mount(Off, store);
    const baseList = '<a class="card proj" href="#foreman/f1"><div class="subhead"><h2>حسن</h2><span class="pill ok">لديه رصيد</span></div><div class="note">آخر مصروف <bdi class="num">2026-12-02</bdi></div><div class="kv"><span>إجمالي المستلم</span><b class="num">1,000,000 د.ع</b></div><div class="kv"><span>مجموع المصروف</span><b class="num">800,000 د.ع</b></div><div class="kv fm-rule hold"><span>المتبقي معه</span><b class="num fm-hold">200,000 د.ع</b></div></a><a class="btn" href="#foremannew">+ خلفة جديد</a><button type="button" class="btn ghost" data-fm="export">تصدير العهدة (CSV)</button>';
    const baseDetail = '<button type="button" class="mini" data-fm="back">رجوع</button><div class="card"><div class="subhead"><h2>حسن</h2><span class="pill ok">لديه رصيد</span></div><div class="kv"><span>إجمالي المستلم</span><b class="num">1,000,000 د.ع</b></div><div class="kv"><span>مجموع المصروف</span><b class="num">800,000 د.ع</b></div><div class="kv fm-rule hold"><span>المتبقي معه</span><b class="num fm-hold">200,000 د.ع</b></div></div><button type="button" class="btn" data-fm="expense" data-id="f1">+ مصروف من العهدة</button><button type="button" class="btn ghost" data-fm="advance" data-id="f1">+ سلفة جديدة</button><button type="button" class="btn ghost" data-fm="return" data-id="f1">استلام المتبقي (200,000)</button><div class="card"><h2>السلف</h2><div class="entry"><div class="meta"><span>سلفة</span><small><bdi class="num">2026-12-01</bdi></small></div><span class="num ok">1,000,000</span><button type="button" class="mini" data-fm="reverse" data-id="m1">عكس</button></div></div><div class="card"><h2>المصاريف</h2><div class="entry"><div class="meta"><span>سمنت</span><small><bdi class="num">2026-12-01</bdi></small></div><span class="num">−1,000,000</span></div><div class="entry"><div class="meta"><span>مصروف</span><small><bdi class="num">2026-12-02</bdi></small></div><span class="num">200,000</span></div></div>';
    assert.equal(off.foremen(), baseList);
    assert.equal(off.foreman('f1'), baseDetail);
    const offAli = mount(Off, {
      foremen: [{ id: 'f2', name: 'علي', projectId: 'p1' }, { id: 'f1', name: 'حسن', projectId: 'p1' }],
      foremanMoves: [],
      entries: [buy, { ...back, id: 'ali', foremanId: 'f2' }],
      projects, outbox: [], syncErrors: {},
    }).foremen();
    assert.match(offAli, /آخر مصروف <bdi class="num">2026-12-02<\/bdi>/);
  });

  test('U18 refundCell', () => {
    const row = { ...ret({ refundTo: 'foreman', foremanId: 'f2' }), entryType: 'materialReturn' };
    assert.equal(On.refundCell(row, [{ id: 'f2', name: 'علي' }]), 'نقداً للخلفة (علي)');
    assert.equal(On.refundCell(row, []), 'نقداً للخلفة (f2)');
    assert.equal(On.refundCell(row, undefined), 'نقداً للخلفة (f2)');
    assert.equal(On.refundCell(row, [{ id: 'f2', name: '' }]), 'نقداً للخلفة (f2)');
    assert.equal(On.refundCell({ ...row, foremanId: 'f9' }, [{ id: 'f9', name: 'علي, حسن' }]), 'نقداً للخلفة (علي, حسن)');
    assert.equal(On.refundCell({ ...row, foremanId: 'f9' }, [{ id: 'f9', name: 'علي (ابن)' }]), 'نقداً للخلفة (علي (ابن))');
    assert.equal(On.refundCell({ ...ret({ refundTo: 'owner' }) }, [{ id: 'f2', name: 'علي' }]), 'نقداً للمالك');
    assert.equal(On.refundCell({ ...ret({ refundTo: 'vendorCredit' }) }, []), 'رصيد لنا عند البائع');
    assert.equal(On.refundCell({ ...row, foremanId: '' }, [{ id: 'f2', name: 'علي' }]), 'نقداً للخلفة');
    assert.equal(On.refundCell(purchase(), []), '');
    assert.equal(On.refundCell({ ...row, foremanId: 'constructor' }, []), 'نقداً للخلفة (constructor)');
  });

  test('U19 returnRefCell', () => {
    const buy = purchase({ id: 'ab12cd34ef567890', amount: 1000000 });
    const back = { ...ret(), returnsEntryId: buy.id };
    assert.equal(On.returnRefCell(back, [buy, back]), '2026-12-01 · شركة النور · 1000000 · ab12cd34');
    assert.equal(On.returnRefCell(back, [purchase({ id: 'seed-2', amount: 5 })]), buy.id);
    const short = { ...back, returnsEntryId: 'seed-2' };
    assert.equal(On.returnRefCell(short, [purchase({ id: 'seed-2', amount: 5, partyName: 'شركة النور' })]), '2026-12-01 · شركة النور · 5 · seed-2');
    const bare = { ...back, returnsEntryId: buy.id };
    assert.equal(On.returnRefCell(bare, [purchase({ id: buy.id, partyName: '  ', entryDate: '' })]), '1000000 · ab12cd34');
    assert.equal(On.returnRefCell(back, []), buy.id);
    assert.equal(On.returnRefCell(purchase(), [buy]), '');
    const other = purchase({ id: 'zz98zz98yyyy', amount: 1000000 });
    assert.notEqual(On.returnRefCell({ ...back, returnsEntryId: other.id }, [other]), On.returnRefCell(back, [buy]));
    const commaVendor = purchase({ id: buy.id, partyName: 'نور, وشركاه' });
    const csv = On.toCSV([commaVendor, { ...back, returnsEntryId: commaVendor.id }], projects, []);
    const line = csvLines(csv)[2];
    assert.ok(line.includes('"2026-12-01 · نور, وشركاه · 1000000 · ab12cd34"'));
    assert.equal(line.split(/,(?=(?:[^"]*"[^"]*")*[^"]*$)/).length, 20);
    const formula = purchase({ id: buy.id, partyName: '=cmd' });
    const formulaCell = On.returnRefCell({ ...back, returnsEntryId: formula.id }, [formula]);
    assert.ok(formulaCell.startsWith('2026-12-01 ·'));
    assert.ok(formulaCell.includes('=cmd'));
    const quoted = csvLines(On.toCSV([formula, { ...back, returnsEntryId: formula.id }], projects))[2];
    assert.ok(quoted.includes('2026-12-01 ·'));
    assert.equal(quoted.includes(',=cmd'), false);
  });

  test('U20 summary CSV', () => {
    const foremen = [{ id: 'f1', name: 'حسن' }];
    /** @type {ForemanMove[]} */
    const moves = [{ id: 'm1', foremanId: 'f1', kind: 'advance', amount: 1000000, date: '2026-12-01', isReversal: false, createdBy: 'owner-1' }];
    const buy = purchase({ foremanId: 'f1' });
    const back = { ...ret({ refundTo: 'foreman', foremanId: 'f1' }), entryDate: '2026-12-02' };
    const golden = '\uFEFFرقم الخلفة,اسم الخلفة,السلف,التسديد,مجموع المصروف,الاستلام (المُرجَع),المتبقي معه,مستحق للخلفة\r\nf1,حسن,1000000,0,800000,0,200000,0\r\n';
    assert.equal(Off.foremanSummaryToCSV(foremen, moves, [buy, back], {}), golden);
    const on = On.foremanSummaryToCSV(foremen, moves, [buy, back], {});
    const lines = csvLines(on);
    assert.equal(lines[0], 'رقم الخلفة,اسم الخلفة,السلف,التسديد,مجموع المصروف,الاستلام (المُرجَع),المتبقي معه,مستحق للخلفة,نقد مرتجع مستلم');
    const cells = lines[1].split(',');
    assert.equal(cells.length, 9);
    assert.equal(cells[4], '1000000');
    assert.equal(cells[8], '200000');
    const advances = Number(cells[2]);
    const settled = Number(cells[3]);
    const spent = Number(cells[4]);
    const returned = Number(cells[5]);
    const remaining = Number(cells[6]);
    const owed = Number(cells[7]);
    const cash = Number(cells[8]);
    assert.equal(advances + settled - returned - spent + cash, remaining - owed);
    const none = csvLines(On.foremanSummaryToCSV(foremen, moves, [buy], {}))[1].split(',');
    assert.equal(none[8], '0');
    const rev = On.makeReversal(back, { user: owner, reason: 'تصحيح', now: 4, deviceId: 'phone', entryDate: '2026-12-08' });
    const after = csvLines(On.foremanSummaryToCSV(foremen, moves, [buy, back, rev], {}))[1].split(',');
    assert.equal(after[8], '0');
    assert.equal(Off.foremanCustodyToCSV(foremen, moves, [buy, back], projects, {}), Off.foremanCustodyToCSV(foremen, moves, [buy, back], projects, {}));
    const detailOff = Off.foremanCustodyToCSV(foremen, moves, [buy, back], projects, {});
    const detailOn = On.foremanCustodyToCSV(foremen, moves, [buy, back], projects, {});
    assert.notEqual(detailOff, detailOn);
    assert.ok(detailOn.includes('مرتجع مواد'));
    assert.equal(Off.foremanSummaryToCSV(foremen, moves, [buy, back], {}), golden);
    assert.equal(Off.foremanCustodyToCSV(foremen, moves, [buy, back], projects, {}), detailOff);
  });

  test('U22 foremanBalance source is untouched', () => {
    assert.equal(sha(Off.foremanBalance.toString()), '66321d306778d02f31c7d08c0d23e12808bf429612138a1d85349d29404d670a');
  });
});
