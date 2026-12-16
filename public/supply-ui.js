// Supply text. No flag, no Firestore, no clock, no storage.
// Rows 28 and 28b belong to the ledger error tables and are added in S6b-3.
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else /** @type {Record<string, unknown>} */ (/** @type {unknown} */ (root)).SupplyUi = api;
})(typeof self !== 'undefined' ? self : /** @type {Window} */ (/** @type {unknown} */ (this)), /** @returns {SupplyUiApi} */ function () {
  'use strict';

  // Existing sentence. Not a SUPPLY_TEXT key. accounts-work.js SENTENCE.qty is the same words.
  const QTY_INVALID = 'الكمية لازم رقم صحيح بدون كسور، مثل 25 أو 1,000';

  /** @type {Readonly<Record<string, string>>} */
  const SUPPLY_TEXT = Object.freeze({
    supplyTitle: 'تسجيل تجهيز',
    excess: 'المنفذ أكثر من المجهز بـ {excess} {unit}',
    overPurchase: 'المجهز أكثر من كمية الشراء',
    noQty: 'هذا الشراء بلا كمية، لا يمكن التجهيز منه',
    unitMismatch: 'وحدة التجهيز تختلف عن وحدة العقد، بدون مقارنة',
    aboveHoldings: 'لا يمكن إرجاع أكثر من المواد عنده',
    noType: 'العقد بلا نوع، لا يمكن التجهيز عليه',
    maybeDuplicate: 'قد يكون تجهيزاً مكرراً',
    unitOptional: 'الوحدة (اختياري)',
    returnQtyLabel: 'الكمية',
    purchaseMissing: 'الشراء غير موجود على هذا الجهاز',
    pickPurchase: 'الشراء',
    leftQty: 'الكمية المتبقية من الشراء',
    unitPrice: 'سعر الوحدة من الشراء',
    moneyNoQty: 'بقي من الشراء مبلغ بلا كمية',
    nothingLeft: 'لا توجد كمية متبقية من هذا الشراء',
    approxUntilSync: 'تقريبي حتى المزامنة',
    unplaced: 'مرتجع لم يجد كمية كافية من هذا الشراء عند المقاول',
    notFinal: 'غير نهائي',
    placementChanged: 'تغيّر المبلغ أو توزيع المرتجع بعد المزامنة (أكثر من دينار)',
    placedFrom: 'انحسب من تجهيز يوم {supplyDate} لأن الشراء {purchaseLabel} {purchaseDate} انستهلك',
    tooManyPurchases: 'المرتجع يحتاج أكثر من 3 شراءات: سجّله على دفعات بنفس التاريخ، ومجموع كمياتها = الكمية الفعلية. التطبيق ما يربط الدفعات ببعض، فمطابقة المجموع عليك',
    roundingDiff: 'فرق تقريب',
    roundLine: 'الفرق أكثر من الحد المسموح: راجع الحركات',
    notUnit: 'التجهيز متاح لعقود الكمية فقط',
    laterMoves: 'لا يمكن عكس هذا التجهيز: استُهلك منه أو سُجّلت بعده حركات. اعكس الحركات اللاحقة أولاً',
    otherMaterial: 'تجهيز مادة وصفها يختلف عن تجهيز سابق بنفس العقد والوحدة',
    suppliedLabel: 'المجهز',
    executedLabel: 'المنفذ',
    workValue: 'قيمة العمل',
    totalPaid: 'إجمالي المدفوع',
    accountStatus: 'حالة الحساب',
    moveLog: 'سجل الحركات',
    supplyKind: 'تجهيز',
    workDone: 'إنجاز عمل',
    cashPayment: 'دفعة مالية',
    newMove: '+ تسجيل حركة جديدة',
    atContractor: 'مواد عند المقاول',
    atContractorValue: 'مواد عند المقاول بقيمتها',
    deductLabel: 'يُخصم من المقاول',
    returnFromContractor: 'مرتجع من المقاول',
    recordReturn: 'تسجيل مرتجع من المقاول',
    deductedFromStatement: 'مواد مخصومة من المستخلص',
    contractType: 'نوع العقد',
    memoOnly: 'مذكرة فقط: مو دين على المقاول، وما تنقص كلفة المشروع.',
    fromPurchase: 'من شراء',
    vendorReturnN: 'مرتجع للبائع {N}',
    reverseSupply: 'عكس تجهيز',
    fallback: 'تعذّر حفظ الحركة. راجع الأرقام وحاول مرة ثانية',
  });

  // Codes with a sentence of their own. Anything else, including noRows and noReason, uses fallback.
  /** @type {Readonly<Record<string, string>>} */
  const CODE_KEY = Object.freeze({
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
    placedFrom: 'placedFrom',
    fallback: 'fallback',
  });

  /** @returns {Window} */
  function page() {
    return /** @type {Window} */ (/** @type {unknown} */ (globalThis));
  }

  /**
   * @param {number} n
   * @returns {string}
   */
  function fmt(n) {
    const ledger = page().Ledger;
    if (ledger && typeof ledger.fmt === 'function') return ledger.fmt(n);
    return String(n);
  }

  /**
   * @param {string} name
   * @param {TextCtx} ctx
   * @returns {string}
   */
  function slot(name, ctx) {
    if (name === 'excess') return typeof ctx.excess === 'number' ? fmt(ctx.excess) : '';
    if (name === 'unit') return typeof ctx.unit === 'string' ? ctx.unit : '';
    if (name === 'supplyDate') return typeof ctx.supplyDate === 'string' ? ctx.supplyDate : '';
    if (name === 'purchaseLabel') return typeof ctx.purchaseLabel === 'string' ? ctx.purchaseLabel : '';
    if (name === 'purchaseDate') return typeof ctx.purchaseDate === 'string' ? ctx.purchaseDate : '';
    return '';
  }

  /**
   * @param {string} template
   * @param {TextCtx} ctx
   * @returns {string}
   */
  function fill(template, ctx) {
    return template.replace(/\{(excess|unit|supplyDate|purchaseLabel|purchaseDate)\}/g, (_mark, name) => slot(String(name), ctx));
  }

  /**
   * SyncStatus is read here, not at load, and never through require.
   * @returns {string}
   */
  function partialText() {
    const api = page().SyncStatus;
    if (!api || typeof api.moveRefusalMessage !== 'function') return SUPPLY_TEXT.fallback;
    const msg = api.moveRefusalMessage('partial');
    return typeof msg === 'string' ? msg : SUPPLY_TEXT.fallback;
  }

  /**
   * @param {string} code
   * @param {TextCtx} [ctx]
   * @returns {string}
   */
  function textOf(code, ctx) {
    if (code === 'qty') return QTY_INVALID;
    if (code === 'partialGroup') return partialText();
    const key = CODE_KEY[code];
    const text = key && Object.hasOwn(SUPPLY_TEXT, key) ? SUPPLY_TEXT[key] : SUPPLY_TEXT.fallback;
    if (!ctx) return text;
    return fill(text, ctx);
  }

  return { SUPPLY_TEXT, QTY_INVALID, textOf };
});
