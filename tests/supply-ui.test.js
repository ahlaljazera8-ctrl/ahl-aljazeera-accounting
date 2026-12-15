// Pin of the 51 entries and 54 literal strings. Existing labels are not in
// the 54. qtyInvalid is not one of the 46 SUPPLY_TEXT entries.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const PUBLIC = path.join(ROOT, 'public');
const QTY = 'الكمية لازم رقم صحيح بدون كسور، مثل 25 أو 1,000';
const FALLBACK = 'تعذّر حفظ الحركة. راجع الأرقام وحاول مرة ثانية';

// One copy. An entry is a row. A string is a cell. Row 17 has two strings
// and row 32 has three, so 51 entries and 54 strings. «الكمية (اختياري)» is
// an existing purchase-form label and is not a cell.
const PIN = [
  { entry: '16', key: 'supplyTitle', owner: 'ST', text: 'تسجيل تجهيز' },
  { entry: '19', key: 'excess', owner: 'ST', text: 'المنفذ أكثر من المجهز بـ {excess} {unit}' },
  { entry: '20', key: 'overPurchase', owner: 'ST', text: 'المجهز أكثر من كمية الشراء' },
  { entry: '21', key: 'noQty', owner: 'ST', text: 'هذا الشراء بلا كمية، لا يمكن التجهيز منه' },
  { entry: '22', key: 'unitMismatch', owner: 'ST', text: 'وحدة التجهيز تختلف عن وحدة العقد، بدون مقارنة' },
  { entry: '23', key: 'aboveHoldings', owner: 'ST', text: 'لا يمكن إرجاع أكثر من المواد عنده' },
  { entry: '26', key: 'noType', owner: 'ST', text: 'العقد بلا نوع، لا يمكن التجهيز عليه' },
  { entry: '27', key: 'maybeDuplicate', owner: 'ST', text: 'قد يكون تجهيزاً مكرراً' },
  { entry: '28', key: 'PURCHASE_HAS_LIVE_SUPPLY', owner: 'LG', text: 'لا يمكن عكس هذا الشراء: له تجهيز. اعكس التجهيز أولاً' },
  { entry: '28b', key: 'RETURN_BLOCKED_BY_SUPPLY', owner: 'LG', text: 'لا يمكن إرجاع المواد للبائع: جزء منها عند المقاول. سجّل مرتجعاً من المقاول أولاً' },
  { entry: '29', key: 'unitOptional', owner: 'ST', text: 'الوحدة (اختياري)' },
  { entry: '29b', key: 'returnQtyLabel', owner: 'ST', text: 'الكمية' },
  { entry: '30', key: 'purchaseMissing', owner: 'ST', text: 'الشراء غير موجود على هذا الجهاز' },
  { entry: '32', key: 'pickPurchase', owner: 'ST', text: 'الشراء' },
  { entry: '32', key: 'leftQty', owner: 'ST', text: 'الكمية المتبقية من الشراء' },
  { entry: '32', key: 'unitPrice', owner: 'ST', text: 'سعر الوحدة من الشراء' },
  { entry: '33', key: 'MOVE_OVER', owner: 'SS', reason: 'over', text: 'رُفض الإرسال: المجهز أكثر من كمية الشراء' },
  { entry: '36', key: 'moneyNoQty', owner: 'ST', text: 'بقي من الشراء مبلغ بلا كمية' },
  { entry: '37', key: 'nothingLeft', owner: 'ST', text: 'لا توجد كمية متبقية من هذا الشراء' },
  { entry: '39', key: 'approxUntilSync', owner: 'ST', text: 'تقريبي حتى المزامنة' },
  { entry: '41', key: 'unplaced', owner: 'ST', text: 'مرتجع لم يجد كمية كافية من هذا الشراء عند المقاول' },
  { entry: '43', key: 'notFinal', owner: 'ST', text: 'غير نهائي' },
  { entry: '44', key: 'placementChanged', owner: 'ST', text: 'تغيّر المبلغ أو توزيع المرتجع بعد المزامنة (أكثر من دينار)' },
  { entry: '45', key: 'placedFrom', owner: 'ST', text: 'انحسب من تجهيز يوم {supplyDate} لأن الشراء {purchaseLabel} {purchaseDate} انستهلك' },
  { entry: '46', key: 'MOVE_OUT', owner: 'SS', reason: 'out', text: 'رُفض المرتجع عند المزامنة: أكثر مما عند المقاول' },
  { entry: '47', key: 'tooManyPurchases', owner: 'ST', text: 'المرتجع يحتاج أكثر من 3 شراءات: سجّله على دفعات بنفس التاريخ، ومجموع كمياتها = الكمية الفعلية. التطبيق ما يربط الدفعات ببعض، فمطابقة المجموع عليك' },
  { entry: '48', key: 'roundingDiff', owner: 'ST', text: 'فرق تقريب' },
  { entry: '50', key: 'roundLine', owner: 'ST', text: 'الفرق أكثر من الحد المسموح: راجع الحركات' },
  { entry: '51', key: 'notUnit', owner: 'ST', text: 'التجهيز متاح لعقود الكمية فقط' },
  { entry: '52', key: 'laterMoves', owner: 'ST', text: 'لا يمكن عكس هذا التجهيز: استُهلك منه أو سُجّلت بعده حركات. اعكس الحركات اللاحقة أولاً' },
  { entry: '53', key: 'otherMaterial', owner: 'ST', text: 'تجهيز مادة وصفها يختلف عن تجهيز سابق بنفس العقد والوحدة' },
  { entry: '54', key: 'MOVE_PARTIAL', owner: 'SS', reason: 'partial', text: 'المرتجع وصل للخادم ناقص (جزء من دفعاته مفقود): راجعه قبل أي شي' },
  { entry: 'b1', key: 'suppliedLabel', owner: 'ST', text: 'المجهز' },
  { entry: 'b2', key: 'executedLabel', owner: 'ST', text: 'المنفذ' },
  { entry: 'b3', key: 'workValue', owner: 'ST', text: 'قيمة العمل' },
  { entry: 'b4', key: 'totalPaid', owner: 'ST', text: 'إجمالي المدفوع' },
  { entry: 'b5', key: 'accountStatus', owner: 'ST', text: 'حالة الحساب' },
  { entry: 'b6', key: 'moveLog', owner: 'ST', text: 'سجل الحركات' },
  { entry: 'b7', key: 'supplyKind', owner: 'ST', text: 'تجهيز' },
  { entry: 'b8', key: 'workDone', owner: 'ST', text: 'إنجاز عمل' },
  { entry: 'b9', key: 'cashPayment', owner: 'ST', text: 'دفعة مالية' },
  { entry: 'b10', key: 'newMove', owner: 'ST', text: '+ تسجيل حركة جديدة' },
  { entry: 'b11', key: 'atContractor', owner: 'ST', text: 'مواد عند المقاول' },
  { entry: 'b12', key: 'atContractorValue', owner: 'ST', text: 'مواد عند المقاول بقيمتها' },
  { entry: 'b13', key: 'deductLabel', owner: 'ST', text: 'يُخصم من المقاول' },
  { entry: '17', key: 'returnFromContractor', owner: 'ST', text: 'مرتجع من المقاول' },
  { entry: '17', key: 'recordReturn', owner: 'ST', text: 'تسجيل مرتجع من المقاول' },
  { entry: 'b14', key: 'deductedFromStatement', owner: 'ST', text: 'مواد مخصومة من المستخلص' },
  { entry: 'b15', key: 'contractType', owner: 'ST', text: 'نوع العقد' },
  { entry: 'b16', key: 'memoOnly', owner: 'ST', text: 'مذكرة فقط: مو دين على المقاول، وما تنقص كلفة المشروع.' },
  { entry: 'b17', key: 'fromPurchase', owner: 'ST', text: 'من شراء' },
  { entry: 'c1', key: 'vendorReturnN', owner: 'ST', text: 'مرتجع للبائع {N}' },
  { entry: 'c2', key: 'reverseSupply', owner: 'ST', text: 'عكس تجهيز' },
  { entry: 'd1', key: 'fallback', owner: 'ST', text: FALLBACK },
];

const ALLOW = [
  'معتمد', 'نعم', 'لا', 'عمل فقط', 'عمل ومواد', 'الرصيد المستحق', 'مستحق له', 'مستحق عليه',
  'د.ع', 'حفظ', 'رجوع', 'سبب التصحيح', 'عكس', QTY, 'رُفض الإرسال', 'التاريخ', 'الكمية',
  'الكمية (اختياري)',
];

// SupplyCode to the pin key. Fallback codes have no key of their own.
const CODE_KEY = {
  excess: 'excess',
  overPurchase: 'overPurchase',
  noQty: 'noQty',
  unitMismatch: 'unitMismatch',
  aboveHoldings: 'aboveHoldings',
  noType: 'noType',
  maybeDuplicate: 'maybeDuplicate',
  purchaseMissing: 'purchaseMissing',
  nothingLeft: 'nothingLeft',
  unplaced: 'unplaced',
  notFinal: 'notFinal',
  roundLine: 'roundLine',
  notUnit: 'notUnit',
  laterMoves: 'laterMoves',
  otherMaterial: 'otherMaterial',
  tooManyPurchases: 'tooManyPurchases',
  partialGroup: 'MOVE_PARTIAL',
  qty: null,
  purchaseReversed: null,
  executed: null,
  short: null,
  noBasis: null,
  samePurchaseTwice: null,
  noRows: null,
  noReason: null,
};

function loadUi() {
  return require('../public/supply-ui.js');
}

/** @returns {Record<string, unknown>} */
function host() {
  return /** @type {Record<string, unknown>} */ (/** @type {unknown} */ (globalThis));
}

/** @returns {string[]} */
function supplyCodes() {
  const src = fs.readFileSync(path.join(ROOT, 'types/checkjs.d.ts'), 'utf8');
  const match = src.match(/type SupplyCode =\n([\s\S]*?);/);
  assert.ok(match, 'SupplyCode union');
  return [...match[1].matchAll(/'([^']+)'/g)].map(hit => hit[1]);
}

/**
 * @param {string} src
 * @returns {string[]}
 */
function arabicLiterals(src) {
  /** @type {string[]} */
  const out = [];
  const re = /'(?:\\.|[^'\\])*'|"(?:\\.|[^"\\])*"|`(?:\\.|[^`\\])*`/g;
  for (const hit of src.matchAll(re)) {
    const raw = hit[0].slice(1, -1);
    if (/[\u0600-\u06FF]/.test(raw)) out.push(raw);
  }
  return out;
}

test('the pin is 51 entries and 54 strings, and existing labels are excluded', () => {
  const entries = new Set(PIN.map(row => row.entry));
  const strings = PIN.length;
  const st = PIN.filter(row => row.owner === 'ST');
  const ss = PIN.filter(row => row.owner === 'SS');
  const lg = PIN.filter(row => row.owner === 'LG');
  const stEntries = new Set(st.map(row => row.entry));
  assert.equal(entries.size, 51, '51 entries');
  assert.equal(strings, 54, '54 literal strings');
  assert.equal(stEntries.size, 46, '46 SUPPLY_TEXT entries');
  assert.equal(st.length, 49, '49 SUPPLY_TEXT strings');
  assert.equal(ss.length, 3);
  assert.equal(lg.length, 2);
  assert.equal(stEntries.size + ss.length + lg.length, 51);
  assert.equal(st.length + ss.length + lg.length, 54);
  assert.equal(PIN.some(row => row.text === 'الكمية (اختياري)'), false);
  assert.equal(new Set(PIN.map(row => row.key)).size, PIN.length);
  const Ui = loadUi();
  assert.equal(Object.keys(Ui.SUPPLY_TEXT).length, 49);
  assert.equal(Object.hasOwn(Ui.SUPPLY_TEXT, 'qtyInvalid'), false);
  for (const row of st) assert.equal(Ui.SUPPLY_TEXT[row.key], row.text, row.key);
  assert.deepEqual(Object.keys(Ui.SUPPLY_TEXT).sort(), st.map(row => row.key).sort());
  const Status = require('../public/sync-status.js');
  for (const row of ss) {
    assert.equal(Status[row.key], row.text, row.key);
    assert.equal(Status.moveRefusalMessage(row.reason), row.text, row.reason);
  }
  const uiSrc = fs.readFileSync(path.join(PUBLIC, 'supply-ui.js'), 'utf8');
  const ssSrc = fs.readFileSync(path.join(PUBLIC, 'sync-status.js'), 'utf8');
  for (const row of lg) {
    assert.equal(uiSrc.includes(row.text), false, row.entry);
    assert.equal(ssSrc.includes(row.text), false, row.entry);
    assert.equal(uiSrc.includes(row.key), false, row.key);
    assert.equal(ssSrc.includes(row.key), false, row.key);
    assert.equal(Object.values(Ui.SUPPLY_TEXT).includes(row.text), false);
  }
  for (const row of ss) assert.equal(Object.values(Ui.SUPPLY_TEXT).includes(row.text), false);
});

test('an Arabic literal in supply-ui.js is a pin string or an allow-listed word', () => {
  const src = fs.readFileSync(path.join(PUBLIC, 'supply-ui.js'), 'utf8');
  const pinned = new Set(PIN.filter(row => row.owner === 'ST').map(row => row.text));
  const allowed = new Set(ALLOW);
  const others = fs.readdirSync(PUBLIC).filter(name => name.endsWith('.js') && name !== 'supply-ui.js');
  const elsewhere = others.map(name => fs.readFileSync(path.join(PUBLIC, name), 'utf8')).join('\n');
  for (const word of ALLOW) assert.equal(elsewhere.includes(word), true, word);
  for (const literal of arabicLiterals(src)) {
    assert.equal(pinned.has(literal) || allowed.has(literal), true, literal);
  }
});

test('qtyInvalid matches SENTENCE.qty in accounts-work.js and is not a SUPPLY_TEXT key', () => {
  const work = fs.readFileSync(path.join(PUBLIC, 'accounts-work.js'), 'utf8');
  assert.equal(work.includes(QTY), true);
  const Ui = loadUi();
  assert.equal(Ui.QTY_INVALID, QTY);
  assert.equal(Ui.textOf('qty'), QTY);
  assert.equal(Object.hasOwn(Ui.SUPPLY_TEXT, 'qtyInvalid'), false);
  assert.equal(Object.values(Ui.SUPPLY_TEXT).includes(QTY), false);
});

test('U-S1 every SupplyCode maps to its entry, and unknown codes use the fallback', () => {
  const codes = supplyCodes();
  assert.ok(codes.includes('noRows'));
  assert.ok(codes.includes('noReason'));
  assert.deepEqual([...codes].sort(), Object.keys(CODE_KEY).sort());
  const Ui = loadUi();
  const Status = require('../public/sync-status.js');
  const page = host();
  const previous = page.SyncStatus;
  page.SyncStatus = Status;
  try {
    for (const code of codes) {
      const key = CODE_KEY[code];
      const got = Ui.textOf(code);
      assert.equal(typeof got, 'string', code);
      assert.notEqual(got, null, code);
      if (code === 'qty') {
        assert.equal(got, QTY);
      } else if (code === 'partialGroup') {
        assert.equal(got, PIN.find(row => row.key === 'MOVE_PARTIAL').text);
      } else if (code === 'laterMoves') {
        assert.equal(got, PIN.find(row => row.key === 'laterMoves').text);
        assert.notEqual(got, FALLBACK);
      } else if (key) {
        assert.equal(got, PIN.find(row => row.key === key).text, code);
      } else {
        assert.equal(got, FALLBACK, code);
      }
    }
    assert.equal(Ui.textOf('not-a-code'), FALLBACK);
    assert.equal(Ui.textOf('fallback'), FALLBACK);
    assert.notEqual(Ui.textOf('not-a-code'), null);
  } finally {
    if (previous === undefined) delete page.SyncStatus;
    else page.SyncStatus = previous;
  }
});

test('row 19 and row 45 fill their slots and do not invent a sentence', () => {
  const Ledger = require('../public/ledger.js');
  const page = host();
  const previous = page.Ledger;
  page.Ledger = Ledger;
  try {
    const Ui = loadUi();
    const excess = Ui.textOf('excess', { excess: 1000, unit: 'طابوقة' });
    assert.equal(excess, 'المنفذ أكثر من المجهز بـ 1,000 طابوقة');
    const placed = Ui.textOf('placedFrom', {
      supplyDate: '2026-12-01',
      purchaseLabel: 'طابوق',
      purchaseDate: '2026-10-02',
    });
    assert.equal(placed, 'انحسب من تجهيز يوم 2026-12-01 لأن الشراء طابوق 2026-10-02 انستهلك');
  } finally {
    if (previous === undefined) delete page.Ledger;
    else page.Ledger = previous;
  }
});

test('partialGroup reads SyncStatus at call time and falls back when it is absent', () => {
  const Ui = loadUi();
  const Status = require('../public/sync-status.js');
  const page = host();
  const previous = page.SyncStatus;
  delete page.SyncStatus;
  try {
    assert.equal(Ui.textOf('partialGroup'), FALLBACK);
    page.SyncStatus = {};
    assert.equal(Ui.textOf('partialGroup'), FALLBACK);
    page.SyncStatus = Status;
    assert.equal(Ui.textOf('partialGroup'), PIN.find(row => row.entry === '54').text);
  } finally {
    if (previous === undefined) delete page.SyncStatus;
    else page.SyncStatus = previous;
  }
});

test('moveRefusalMessage returns rows 33, 46 and 54, and null for an unknown reason', () => {
  const Status = require('../public/sync-status.js');
  assert.equal(Status.moveRefusalMessage('over'), PIN.find(row => row.entry === '33').text);
  assert.equal(Status.moveRefusalMessage('out'), PIN.find(row => row.entry === '46').text);
  assert.equal(Status.moveRefusalMessage('partial'), PIN.find(row => row.entry === '54').text);
  assert.equal(Status.moveRefusalMessage('x'), null);
  assert.equal(Status.moveRefusalMessage(''), null);
});

test('UI-F1 supply-ui.js has no flag, clock, storage or firebase, and may name Ledger', () => {
  const src = fs.readFileSync(path.join(PUBLIC, 'supply-ui.js'), 'utf8');
  for (const word of ['SUPPLY_ON', 'RETURNS_ON', 'WASTE_PCT', 'Date.now', 'localStorage', 'firebase']) {
    assert.equal(src.includes(word), false, word);
  }
  assert.equal(src.includes('Ledger'), true);
});

test('UI-F3 SUPPLY_ON and RETURNS_ON stay literal false', () => {
  const src = fs.readFileSync(path.join(PUBLIC, 'ledger.js'), 'utf8');
  assert.match(src, /const RETURNS_ON = false;/);
  assert.match(src, /const SUPPLY_ON = false;/);
});
