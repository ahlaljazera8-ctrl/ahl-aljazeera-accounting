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

  /**
   * @param {unknown} value
   * @returns {string}
   */
  function esc(value) {
    const text = value == null ? '' : String(value);
    const dom = page().DomSafe;
    if (dom && typeof dom.escapeHtml === 'function') return dom.escapeHtml(text);
    const quote = String.fromCharCode(34);
    const apos = String.fromCharCode(39);
    return text
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(new RegExp(quote, 'g'), '&quot;')
      .replace(new RegExp(apos, 'g'), '&#39;');
  }

  /**
   * Direction words and the dinar suffix already live on AccountStatement.balanceSentence.
   * @param {number} net
   * @returns {{ label: string, direction: string, amountText: string } | null}
   */
  function spoken(net) {
    const st = page().AccountStatement;
    if (!st || typeof st.balanceSentence !== 'function') return null;
    const line = st.balanceSentence(net);
    if (!line || typeof line.amountText !== 'string' || typeof line.label !== 'string') return null;
    return { label: line.label, direction: typeof line.direction === 'string' ? line.direction : '', amountText: line.amountText };
  }

  /**
   * @param {number} net
   * @returns {string}
   */
  function directionLine(net) {
    const line = spoken(net);
    if (!line) return fmt(Math.abs(net));
    return line.direction ? line.direction + ' ' + line.amountText : line.amountText;
  }

  /**
   * @param {number} amount
   * @returns {string}
   */
  function money(amount) {
    const line = spoken(typeof amount === 'number' ? Math.abs(amount) : 0);
    if (line) return line.amountText;
    return fmt(amount);
  }

  /**
   * @param {LogInput | null | undefined} input
   * @returns {LogRow[]}
   */
  function logRows(input) {
    const bag = input || /** @type {LogInput} */ ({});
    const agreementId = typeof bag.agreementId === 'string' ? bag.agreementId : '';
    const syncErrors = bag.syncErrors && typeof bag.syncErrors === 'object' ? bag.syncErrors : {};
    const hints = bag.purchaseById || {};
    const placed = bag.placementById || {};
    /** @type {LogRow[]} */
    const rows = [];
    /** @type {Set<string>} */
    const reversedIds = new Set();
    const moves = Array.isArray(bag.moves) ? bag.moves : [];
    for (const row of moves) {
      if (!row || row.agreementId !== agreementId) continue;
      if (typeof row.reversesId === 'string' && row.reversesId) reversedIds.add(row.reversesId);
    }
    for (const row of moves) {
      if (!row || row.agreementId !== agreementId || typeof row.id !== 'string') continue;
      if (typeof row.reversesId === 'string' && row.reversesId) continue;
      if (row.move !== 'supply' && row.move !== 'return') continue;
      /** @type {LogRow} */
      const item = {
        id: row.id,
        kind: row.move === 'return' ? 'return' : 'supply',
        date: typeof row.txnDate === 'string' ? row.txnDate : '',
        reversed: reversedIds.has(row.id),
        pending: row.createdAtServer == null || Object.hasOwn(syncErrors, row.id),
      };
      if (typeof row.qty === 'number') item.qty = row.qty;
      if (typeof row.unit === 'string') item.unit = row.unit;
      if (row.move === 'supply' && typeof row.purchaseId === 'string' && hints[row.purchaseId]) {
        item.purchase = hints[row.purchaseId];
      }
      if (row.move === 'return' && placed[row.id]) item.placement = placed[row.id];
      rows.push(item);
    }
    const txns = Array.isArray(bag.txns) ? bag.txns : [];
    /** @type {Set<string>} */
    const reversedTxn = new Set();
    for (const doc of txns) {
      if (!doc || doc.agreementId !== agreementId) continue;
      if (typeof doc.reversesId === 'string' && doc.reversesId) reversedTxn.add(doc.reversesId);
    }
    for (const doc of txns) {
      if (!doc || doc.agreementId !== agreementId || typeof doc.id !== 'string') continue;
      if (typeof doc.reversesId === 'string' && doc.reversesId) continue;
      if (doc.kind === 'rev' || doc.kind === 'rej' || doc.kind === 'revw') continue;
      if (doc.purpose !== 'approveLabor' && doc.purpose !== 'payLabor') continue;
      /** @type {LogRow} */
      const item = {
        id: doc.id,
        kind: doc.purpose === 'payLabor' ? 'pay' : 'work',
        date: typeof doc.txnDate === 'string' ? doc.txnDate : '',
        reversed: reversedTxn.has(doc.id),
        pending: doc.createdAtServer == null,
      };
      if (doc.purpose === 'payLabor' && typeof doc.amount === 'number') item.amount = doc.amount;
      if (doc.purpose === 'approveLabor' && typeof doc.targetId === 'string') {
        const body = txns.find(row => row && row.id === doc.targetId);
        if (body && typeof body.qty === 'number') item.qty = body.qty;
        if (typeof bag.unit === 'string') item.unit = bag.unit;
      }
      rows.push(item);
    }
    rows.sort((a, b) => {
      if (a.date !== b.date) return a.date < b.date ? 1 : -1;
      if (a.id !== b.id) return a.id < b.id ? 1 : -1;
      return 0;
    });
    return rows;
  }

  /**
   * @param {SupplyPosition} position
   * @param {BalanceWithSupply} balance
   * @param {AgreementRow} agreement
   * @returns {CardModel}
   */
  function cardModel(position, balance, agreement) {
    const p = position || /** @type {SupplyPosition} */ ({});
    const b = balance || /** @type {BalanceWithSupply} */ ({});
    const a = agreement || /** @type {AgreementRow} */ ({});
    const withMaterials = a.materials === 'withMaterials';
    const unit = typeof a.unitName === 'string' ? a.unitName : '';
    /** @type {SupplyTile[]} */
    const tiles = [
      { label: SUPPLY_TEXT.suppliedLabel, value: fmt(p.supplied || 0) },
      { label: SUPPLY_TEXT.executedLabel, value: fmt(p.executed || 0) },
      { label: SUPPLY_TEXT.workValue, value: money(b.approvedLabor || 0) },
      { label: SUPPLY_TEXT.totalPaid, value: money(b.payments || 0) },
      {
        label: SUPPLY_TEXT.atContractor,
        value: p.atContractor == null ? '—' : fmt(p.atContractor) + (unit ? ' ' + unit : ''),
        wide: true,
      },
    ];
    /** @type {StatusLine[]} */
    const status = [];
    if (withMaterials) {
      status.push({ label: SUPPLY_TEXT.workValue, value: money(b.approvedLabor || 0) });
      status.push({ label: SUPPLY_TEXT.totalPaid, value: money(b.payments || 0) });
      status.push({ label: SUPPLY_TEXT.deductedFromStatement, value: money(b.supplyDeducted || 0) });
    }
    const owed = spoken(0);
    status.push({ label: owed ? owed.label : '', value: directionLine(b.net || 0) });
    /** @type {string[]} */
    const warnings = [];
    if (p.unitMatches && typeof p.excessQty === 'number' && p.excessQty > 0 && unit) {
      warnings.push(textOf('excess', { excess: p.excessQty, unit }));
    }
    if (p.unplaced && p.unplaced.length) warnings.push(textOf('unplaced', {}));
    if (p.roundLineExceeded === true) warnings.push(textOf('roundLine', {}));
    /** @type {CardModel['roundingLine']} */
    let roundingLine = null;
    if (typeof p.roundingDiff === 'number' && p.roundingDiff !== 0) {
      roundingLine = { reference: fmt(p.referenceF || 0), diff: fmt(p.roundingDiff) };
    }
    return {
      deductLabel: SUPPLY_TEXT.deductLabel,
      deductValue: withMaterials ? 'نعم' : 'لا',
      tiles,
      statusTitle: SUPPLY_TEXT.accountStatus,
      status,
      memo: withMaterials
        ? { label: SUPPLY_TEXT.atContractorValue, amount: money(p.atContractorValue || 0), note: SUPPLY_TEXT.memoOnly }
        : null,
      warnings,
      notFinal: p.hasPending === true,
      roundingLine,
      newMoveLabel: SUPPLY_TEXT.newMove,
    };
  }

  /**
   * @param {LogRow} row
   * @returns {string}
   */
  function kindLabel(row) {
    if (row.kind === 'return') return SUPPLY_TEXT.returnFromContractor;
    if (row.kind === 'work') return SUPPLY_TEXT.workDone;
    if (row.kind === 'pay') return SUPPLY_TEXT.cashPayment;
    return SUPPLY_TEXT.supplyKind;
  }

  /**
   * @param {LogRow} row
   * @returns {string}
   */
  function rowValue(row) {
    if (row.kind === 'pay') return typeof row.amount === 'number' ? money(row.amount) : '';
    const qty = typeof row.qty === 'number' ? fmt(row.qty) : '';
    const unit = typeof row.unit === 'string' ? row.unit : '';
    return unit ? qty + ' ' + unit : qty;
  }

  /**
   * @param {LogRow} row
   * @returns {string}
   */
  function subtitle(row) {
    if (row.kind !== 'supply' || !row.purchase) return row.date || '';
    let tail = SUPPLY_TEXT.fromPurchase;
    if (row.purchase.description) tail += ' ' + row.purchase.description;
    if (typeof row.purchase.qty === 'number' && typeof row.purchase.unitPrice === 'number') {
      tail += ' ' + fmt(row.purchase.qty) + ' × ' + fmt(row.purchase.unitPrice);
    }
    return (row.date || '') + ' · ' + tail;
  }

  /**
   * @param {CardModel} model
   * @param {readonly LogRow[]} log
   * @param {string} [reversedHtml]
   * @returns {string}
   */
  function cardHtml(model, log, reversedHtml) {
    const m = model || /** @type {CardModel} */ ({});
    const mark = typeof reversedHtml === 'string' ? reversedHtml : '';
    const bits = ['<div class="card" id="su-card">'];
    bits.push('<div class="kv" data-su-deduct="1"><span>' + esc(m.deductLabel) + '</span><b>' + esc(m.deductValue) + '</b></div>');
    bits.push('<div class="tiles">');
    for (const tile of m.tiles || []) {
      const wide = tile.wide ? ' wide' : '';
      bits.push('<div class="tile' + wide + '" data-su-tile="1"><span>' + esc(tile.label) + '</span><b>' + esc(tile.value) + '</b></div>');
    }
    bits.push('</div>');
    bits.push('<h2>' + esc(m.statusTitle) + '</h2>');
    for (const line of m.status || []) {
      bits.push('<div class="kv" data-su-status="1"><span>' + esc(line.label) + '</span><b>' + esc(line.value) + '</b></div>');
    }
    if (m.memo) {
      bits.push(
        '<div class="memo" id="su-memo"><span>' + esc(m.memo.label) + '</span><b>' + esc(m.memo.amount) + '</b><span>' + esc(m.memo.note) + '</span></div>',
      );
    }
    for (const warning of m.warnings || []) {
      bits.push('<div class="note" data-su-warn="1">' + esc(warning) + '</div>');
    }
    if (m.notFinal) bits.push('<div class="note" id="su-not-final">' + esc(textOf('notFinal', {})) + '</div>');
    if (m.roundingLine) {
      bits.push(
        '<div class="kv" id="su-round"><span>' + esc(SUPPLY_TEXT.roundingDiff) + '</span><b>' +
        esc(m.roundingLine.reference) + ' ' + esc(m.roundingLine.diff) + '</b></div>',
      );
    }
    bits.push('<h2>' + esc(SUPPLY_TEXT.moveLog) + '</h2>');
    for (const row of log || []) {
      const reversed = row.reversed && mark ? mark : '';
      const pending = row.pending ? '<small>' + esc(textOf('notFinal', {})) + '</small>' : '';
      let placed = '';
      if (row.placement && row.placement.supplyDate && row.placement.purchaseLabel && row.placement.purchaseDate) {
        placed = '<div class="note" data-su-placed="1">' + esc(textOf('placedFrom', {
          supplyDate: row.placement.supplyDate,
          purchaseLabel: row.placement.purchaseLabel,
          purchaseDate: row.placement.purchaseDate,
        })) + '</div>';
      }
      bits.push(
        '<div class="kv" data-su-kind="' + esc(row.kind) + '" id="su-log-' + esc(row.id) + '"><span>' +
        esc(kindLabel(row)) + '</span><b>' + esc(rowValue(row)) + '</b><small>' + esc(subtitle(row)) + '</small>' +
        reversed + pending + placed + '</div>',
      );
    }
    bits.push('<button type="button" id="su-new-move">' + esc(m.newMoveLabel) + '</button></div>');
    return bits.join('');
  }

  /**
   * @returns {string}
   */
  function statementLabel() {
    return SUPPLY_TEXT.deductedFromStatement;
  }

  /**
   * @param {SupplyPosition | null | undefined} position
   * @param {readonly LogPlacement[] | null | undefined} placements
   * @param {boolean} [showMemo]
   * @returns {string}
   */
  function statementMemoHtml(position, placements, showMemo) {
    const p = position || /** @type {SupplyPosition} */ ({});
    const bits = [];
    if (showMemo) {
      bits.push(
        '<div class="memo" data-su-memo="1"><span>' + esc(SUPPLY_TEXT.atContractorValue) + '</span><b>' +
        esc(money(p.atContractorValue || 0)) + '</b><span>' + esc(SUPPLY_TEXT.memoOnly) + '</span></div>',
      );
    }
    if (p.hasPending === true) bits.push('<div class="note" data-su-final="1">' + esc(textOf('notFinal', {})) + '</div>');
    if (typeof p.roundingDiff === 'number' && p.roundingDiff !== 0) {
      bits.push(
        '<div class="kv" data-su-round="1"><span>' + esc(SUPPLY_TEXT.roundingDiff) + '</span><b>' +
        esc(fmt(p.referenceF || 0)) + ' ' + esc(fmt(p.roundingDiff)) + '</b></div>',
      );
    }
    if (p.roundLineExceeded === true) bits.push('<div class="note" data-su-w16="1">' + esc(textOf('roundLine', {})) + '</div>');
    if (p.unplaced && p.unplaced.length) bits.push('<div class="note" data-su-unplaced="1">' + esc(textOf('unplaced', {})) + '</div>');
    for (const place of placements || []) {
      if (!place || !place.supplyDate || !place.purchaseLabel || !place.purchaseDate) continue;
      bits.push('<div class="note" data-su-placed="1">' + esc(textOf('placedFrom', {
        supplyDate: place.supplyDate,
        purchaseLabel: place.purchaseLabel,
        purchaseDate: place.purchaseDate,
      })) + '</div>');
    }
    return bits.join('');
  }

  /**
   * @param {number} excess
   * @param {string} unit
   * @returns {string}
   */
  function measureWarning(excess, unit) {
    if (typeof excess !== 'number' || !(excess > 0)) return '';
    if (typeof unit !== 'string' || unit === '') return '';
    return textOf('excess', { excess, unit });
  }

  return {
    SUPPLY_TEXT,
    QTY_INVALID,
    textOf,
    logRows,
    cardModel,
    cardHtml,
    statementLabel,
    statementMemoHtml,
    measureWarning,
  };
});
