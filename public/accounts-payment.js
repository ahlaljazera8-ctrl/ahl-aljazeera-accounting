// Payments on the «مقاول» screen. Loaded after accounts-work.js and before render.js.
(function (factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else Object.assign(globalThis, { AccountPayment: api });
})(/** @returns {AccountPaymentApi} */ function () {
  'use strict';

  const MAX_AMOUNT = 10000000000;
  const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

  /**
   * A wording swap edits this object only.
   * q19ReturnOverAdvance is approved and painted on refundLabor's sibling
   * returnAdvance over-advance errors. Only the comma note is kept (EA-relayed).
   * @type {Record<string, string>}
   */
  const SENTENCE = {
    payHeading: 'تسجيل دفعة',
    purpose: 'الغرض',
    forApproved: 'عن عمل معتمد',
    advanceComing: 'سلفة عمل قادم',
    advance: 'سلفة',
    returnHeading: 'إرجاع سلفة لم تُصرف',
    refundHeading: 'استرداد نقدي من العامل',
    advanceNoteComma: 'سلفة، ليست مصروفاً.',
    before: 'قبل هذه الدفعة',
    showsOnStatement: 'تظهر الدفعة في الكشف',
    untilOwnerReviews: 'حتى يدقّقها المالك.',
    review: 'تدقيق',
    range: 'المبلغ ليس عدداً صحيحاً',
    amount: 'المبلغ ليس عدداً صحيحاً',
    overflow: 'المبلغ ليس عدداً صحيحاً',
    inexact: 'المبلغ ليس عدداً صحيحاً',
    refundOverPay: 'المُرجَع أكبر من الدفعة',
    q19ReturnOverAdvance: 'المُرجَع والتسوية أكبر من السلفة',
    save: 'حفظ',
    amountLabel: 'مبلغ',
    unreviewed: 'غير مدقّق',
    refused: 'رُفض الإرسال',
  };

  /** @type {RenderApi | null} */
  let viewApi = null;
  let draftBound = false;

  const screen = {
    arg: '',
    msg: '',
    payFor: '',
    payId: '',
    advanceId: '',
    payDone: false,
    returnFor: '',
    returnId: '',
    returnTarget: '',
    returnDone: false,
    refundFor: '',
    refundId: '',
    refundTarget: '',
    refundDone: false,
  };

  /**
   * @param {unknown} value
   */
  function esc(value) {
    const text = value == null ? '' : String(value);
    if (viewApi && viewApi.esc) return viewApi.esc(text);
    return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }

  /**
   * @param {number} amount
   */
  function moneyText(amount) {
    if (viewApi && viewApi.money) return viewApi.money(amount);
    return Ledger.fmt(amount) + ' د.ع';
  }

  /**
   * @param {string} key
   * @returns {Array<Record<string, unknown>>}
   */
  function rows(key) {
    const value = get(key, []);
    return Array.isArray(value) ? /** @type {Array<Record<string, unknown>>} */ (value) : [];
  }

  /** @returns {Record<string, unknown>} */
  function syncErrors() {
    const value = get(K.syncErrors, {});
    return value && typeof value === 'object' ? /** @type {Record<string, unknown>} */ (value) : {};
  }

  /**
   * Reads Accounts.CONTRACTOR_COST_START each call. No stored copy.
   * @returns {string}
   */
  function startDate() {
    const start = typeof Accounts !== 'undefined' ? Accounts.CONTRACTOR_COST_START : null;
    return typeof start === 'string' && DATE_RE.test(start) ? start : '';
  }

  function costOpen() {
    const start = startDate();
    return start !== '' && today() >= start;
  }

  /**
   * @param {string} id
   */
  function field(id) {
    const el = document.querySelector('#' + id);
    if (!el) return '';
    const input = /** @type {HTMLInputElement} */ (el);
    return typeof input.value === 'string' ? input.value : '';
  }

  /**
   * Same shape L.parseAmount accepts: plain digits, or a leading 1–3 digits and groups of three.
   * @param {string} text
   * @returns {string | null}
   */
  function groupedDigits(text) {
    if (/^\d+$/.test(text)) return text;
    if (/^\d{1,3}(,\d{3})+$/.test(text)) return text.replace(/,/g, '');
    return null;
  }

  /**
   * Digits of a comma run that can be regrouped without changing the number.
   * A short group such as 2,5 is not regrouped.
   * @param {string} text
   * @returns {string | null}
   */
  function regroupedDigits(text) {
    if (!text.includes(',')) return null;
    const parts = text.split(',');
    if (parts.some(part => !/^\d+$/.test(part))) return null;
    for (let i = 1; i < parts.length; i += 1) {
      if (parts[i].length < 3) return null;
    }
    return parts.join('');
  }

  /**
   * Western comma grouping for an amount being typed. "100000", "100,000", and Arabic-Indic digits are "100,000".
   * A long mis-group such as 1,50000 is rewritten to 150,000. A short group such as 2,5 keeps its comma.
   * Digits are folded even when the group is refused, so the comma stays and the value does not become 25.
   * On that refused path, ٬ (U+066C) folds to ',' and ٫ (U+066B) folds to '.'.
   * A later screen can call this without rewriting the grouping.
   * @param {string} raw
   * @returns {string}
   */
  function groupThousands(raw) {
    const source = String(raw || '');
    const folded = foldAmountDigits(source);
    const exact = groupedDigits(folded);
    if (exact != null) {
      if (!folded.includes(',')) return exact.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
      return folded;
    }
    const regrouped = regroupedDigits(folded);
    if (regrouped == null) return folded;
    return regrouped.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  }

  /**
   * Same digit fold as L.parseAmount: ٠-٩, ۰-۹, and U+066C as a comma.
   * @param {string} raw
   * @returns {string}
   */
  function foldAmountDigits(raw) {
    let text = String(raw || '').trim();
    text = text.replace(/[٠-٩]/g, ch => String(ch.charCodeAt(0) - 0x0660));
    text = text.replace(/[۰-۹]/g, ch => String(ch.charCodeAt(0) - 0x06f0));
    text = text.replace(/\u066C/g, ',').replace(/\u066B/g, '.');
    return text;
  }

  /**
   * The integer the amount box means. Commas are grouping, not part of the number.
   * @param {string} raw
   * @returns {number | null}
   */
  function plainAmount(raw) {
    const text = groupedDigits(foldAmountDigits(raw));
    if (text == null || !/^\d+$/.test(text)) return null;
    const n = Number(text);
    return Number.isSafeInteger(n) ? n : null;
  }

  /**
   * @param {string} ch
   */
  function isAmountDigit(ch) {
    return (ch >= '0' && ch <= '9') || (ch >= '٠' && ch <= '٩') || (ch >= '۰' && ch <= '۹');
  }

  /**
   * @param {string} value
   * @param {number} caret
   */
  function digitsBeforeCaret(value, caret) {
    const stop = Math.min(Math.max(caret, 0), value.length);
    let count = 0;
    for (let i = 0; i < stop; i += 1) {
      if (isAmountDigit(value.charAt(i))) count += 1;
    }
    return count;
  }

  /**
   * @param {string} grouped
   * @param {number} count
   */
  function caretAfterDigits(grouped, count) {
    if (count <= 0) return 0;
    let seen = 0;
    for (let i = 0; i < grouped.length; i += 1) {
      const ch = grouped.charAt(i);
      if (ch >= '0' && ch <= '9') {
        seen += 1;
        if (seen === count) return i + 1;
      }
    }
    return grouped.length;
  }

  /**
   * Put grouping into the field and leave the caret on the same digit.
   * @param {{ value: string, selectionStart?: number | null, selectionEnd?: number | null, setSelectionRange?: (start: number, end: number) => void }} input
   */
  function applyGroupedAmount(input) {
    if (!input || typeof input.value !== 'string') return;
    const raw = input.value;
    const caret = typeof input.selectionStart === 'number' ? input.selectionStart : raw.length;
    const count = digitsBeforeCaret(raw, caret);
    const grouped = groupThousands(raw);
    if (grouped === raw) return;
    input.value = grouped;
    const next = grouped.length === raw.length && foldAmountDigits(raw) === grouped ? caret : caretAfterDigits(grouped, count);
    if (typeof input.setSelectionRange === 'function') input.setSelectionRange(next, next);
    else {
      input.selectionStart = next;
      input.selectionEnd = next;
    }
  }

  /**
   * @param {string} raw
   * @returns {number | null}
   */
  function digits(raw) {
    return plainAmount(raw);
  }

  /**
   * @param {unknown} src
   */
  function deviceOf(src) {
    const row = src && typeof src === 'object' ? /** @type {{ deviceId?: unknown }} */ (src) : {};
    if (typeof row.deviceId === 'string' && row.deviceId) return row.deviceId;
    if (typeof deviceId === 'string' && deviceId) return deviceId;
    return 'local';
  }

  function actor() {
    const user = me();
    const name = user && typeof user.displayName === 'string' ? user.displayName.trim() : '';
    return {
      createdBy: user && user.uid ? String(user.uid) : '',
      deviceId: deviceOf(null),
      createdByName: name.length >= 1 && name.length <= 80 ? name : '',
    };
  }

  /**
   * @param {string} purpose
   * @param {readonly string[]} errors
   */
  function painted(purpose, errors) {
    for (const code of errors) {
      if (code === 'range' || code === 'amount' || code === 'overflow' || code === 'inexact') return SENTENCE.range;
      if ((code === 'cap' || code === 'cumulative') && purpose === 'refundLabor') return SENTENCE.refundOverPay;
      if ((code === 'cap' || code === 'cumulative') && purpose === 'returnAdvance') return SENTENCE.q19ReturnOverAdvance;
    }
    return '';
  }

  /**
   * @param {string} id
   * @returns {{ id: string, partyId: string, projectId: string } | null}
   */
  function storedAgreement(id) {
    const row = rows(K.agreements).find(item => item && item.id === id && String(item.id).indexOf('rev_') !== 0);
    if (!row || typeof row.id !== 'string') return null;
    if (typeof row.partyId !== 'string' || !row.partyId) return null;
    if (typeof row.projectId !== 'string' || !row.projectId) return null;
    return { id: row.id, partyId: row.partyId, projectId: row.projectId };
  }

  /** @returns {Array<Record<string, unknown>>} */
  function localLedger() {
    const errors = syncErrors();
    return rows(K.accountTxns)
      .filter(row => row && typeof row.id === 'string' && !Object.prototype.hasOwnProperty.call(errors, row.id))
      .map(row => {
        const effect = row.effect && typeof row.effect === 'object'
          ? /** @type {{ cost?: number, person?: number, cash?: number }} */ (row.effect)
          : {};
        /** @type {Record<string, unknown>} */
        const doc = {
          id: row.id,
          purpose: row.purpose,
          ledger: 'labor',
          effect: {
            cost: typeof effect.cost === 'number' ? effect.cost : 0,
            person: typeof effect.person === 'number' ? effect.person : 0,
            cash: typeof effect.cash === 'number' ? effect.cash : 0,
          },
        };
        if (typeof row.amount === 'number') doc.amount = row.amount;
        if (typeof row.targetId === 'string') doc.targetId = row.targetId;
        if (typeof row.settlesId === 'string') doc.settlesId = row.settlesId;
        return doc;
      });
  }

  // Read at call time so a vm-patched ledger in require.cache is the one that counts.
  function supplyOn() {
    if (typeof module === 'object' && module.exports) return require('./ledger.js').SUPPLY_ON === true;
    return typeof Ledger !== 'undefined' && Ledger.SUPPLY_ON === true;
  }

  /**
   * @returns {SupplyInputs}
   */
  function supplyInputs() {
    const agreements = /** @type {AgreementRow[]} */ (/** @type {unknown} */ (rows(K.agreements)));
    const moves = /** @type {MaterialMove[]} */ (/** @type {unknown} */ (rows(K.materialMoves)));
    /** @type {LedgerEntry[]} */
    const purchases = [];
    for (const row of rows(K.entries)) {
      if (row && row.entryType === 'materials') purchases.push(/** @type {LedgerEntry} */ (/** @type {unknown} */ (row)));
    }
    return { agreements, moves, purchases };
  }

  /**
   * @param {string} partyId
   * @param {string} projectId
   */
  function approvedUnpaid(partyId, projectId) {
    const docs = /** @type {FoldDoc[]} */ (/** @type {unknown} */ (rows(K.accountTxns)));
    const filter = { partyId, projectId, syncErrors: syncErrors() };
    if (!supplyOn()) return positiveNet(Accounts.balances(docs, filter).net);
    const ms = typeof module === 'object' && module.exports
      ? require('./material-supply.js')
      : (/** @type {Window} */ (/** @type {unknown} */ (globalThis))).MaterialSupply;
    const net = ms && typeof ms.balancesWithSupply === 'function'
      ? ms.balancesWithSupply(docs, supplyInputs(), filter).net
      : Accounts.balances(docs, filter).net;
    return positiveNet(net);
  }

  /**
   * @param {number} net
   */
  function positiveNet(net) {
    return net > 0 ? net : 0;
  }

  /**
   * @param {number} amount
   * @param {number} approvedUnpaidAmount
   * @returns {{ payLabor: number, advanceLabor: number }}
   */
  function paymentSplit(amount, approvedUnpaidAmount) {
    const amt = typeof amount === 'number' && Number.isInteger(amount) && amount > 0 ? amount : 0;
    const unpaid = typeof approvedUnpaidAmount === 'number' && Number.isInteger(approvedUnpaidAmount) && approvedUnpaidAmount > 0
      ? approvedUnpaidAmount
      : 0;
    const payLabor = Math.min(amt, unpaid);
    const advanceLabor = amt - payLabor;
    return { payLabor, advanceLabor };
  }

  /**
   * @param {'payLabor'|'advanceLabor'|'returnAdvance'|'refundLabor'} purpose
   * @param {object} input
   * @returns {{ doc: object | null, errors: string[] }}
   */
  function cashDoc(purpose, input) {
    const src = /** @type {Record<string, unknown>} */ (input || {});
    if (purpose !== 'payLabor' && purpose !== 'advanceLabor' && purpose !== 'returnAdvance' && purpose !== 'refundLabor') {
      return { doc: null, errors: ['paidAs'] };
    }
    const cash = purpose === 'payLabor' || purpose === 'advanceLabor';
    /** @type {Record<string, unknown>} */
    const postBody = {
      id: typeof src.id === 'string' ? src.id : '',
      amount: src.amount,
    };
    if (cash) postBody.paidAs = purpose;
    else {
      postBody.targetId = typeof src.targetId === 'string' ? src.targetId : '';
      postBody.ledger = Array.isArray(src.ledger) ? src.ledger : localLedger();
    }
    const posted = Accounts.post(cash ? 'payment' : purpose, postBody);
    if (!posted.doc || posted.errors.length) return { doc: null, errors: posted.errors.slice() };
    const core = /** @type {{ amount?: number, effect?: { cost: number, person: number, cash: number } }} */ (posted.doc);
    const effect = core.effect || { cost: 0, person: 0, cash: 0 };
    /** @type {Record<string, unknown>} */
    const doc = {
      id: src.id,
      docType: 'accountTxn',
      kind: 'body',
      purpose,
      projectId: src.projectId,
      partyId: src.partyId,
      ledger: 'labor',
      currency: 'IQD',
      fxRate: 1,
      amount: core.amount,
      txnDate: today(),
      createdBy: typeof src.createdBy === 'string' ? src.createdBy : '',
      createdAtServer: null,
      deviceId: deviceOf(src),
      effect: { cost: effect.cost, person: effect.person, cash: effect.cash },
    };
    if (!cash) doc.targetId = src.targetId;
    if (typeof src.createdByName === 'string' && src.createdByName) doc.createdByName = src.createdByName;
    return { doc: /** @type {object} */ (doc), errors: [] };
  }

  /** @returns {RowIndex} */
  function indexNow() {
    return Accounts.rowIndex(/** @type {FoldDoc[]} */ (/** @type {unknown} */ (rows(K.accountTxns))), syncErrors());
  }

  /**
   * @param {string} bodyId
   * @param {RowIndex} index
   */
  function liveReview(bodyId, index) {
    const exact = 'revw_' + bodyId;
    for (const doc of Object.values(index.byId)) {
      if (!doc || typeof doc.id !== 'string') continue;
      const mark = doc.kind === 'revw' || doc.id.startsWith('revw_');
      if (!mark) continue;
      const same = doc.id === exact;
      const later = doc.id.startsWith(exact + '_') && /^[1-9]$/.test(doc.id.slice(exact.length + 1));
      if ((same || later) && Accounts.rowLive(doc, index)) return true;
    }
    return false;
  }

  /**
   * @param {string} markId
   * @param {RowIndex} index
   */
  function liveRevOf(markId, index) {
    const rev = index.byId['rev_' + markId];
    return !!(rev && Accounts.rowLive(rev, index));
  }

  /**
   * @param {string} cashId
   * @param {RowIndex} index
   * @returns {string}
   */
  function nextGeneration(cashId, index) {
    const base = 'revw_' + cashId;
    if (!index.byId[base]) return '';
    for (let n = 1; n <= 9; n += 1) {
      const gen = String(n);
      const prev = n === 1 ? base : base + '_' + String(n - 1);
      if (!liveRevOf(prev, index)) return '';
      const id = base + '_' + gen;
      const existing = index.byId[id];
      if (!existing) return gen;
      if (!Accounts.rowLive(existing, index)) continue;
    }
    return '';
  }

  /**
   * @param {string} purpose
   */
  function isCashPurpose(purpose) {
    return purpose === 'payLabor' || purpose === 'advanceLabor' || purpose === 'returnAdvance' || purpose === 'refundLabor';
  }

  /**
   * @param {object} input
   * @returns {{ doc: object | null, errors: string[] }}
   */
  function reviewDoc(input) {
    const src = /** @type {Record<string, unknown>} */ (input || {});
    const targetId = typeof src.targetId === 'string' ? src.targetId : '';
    if (!targetId) return { doc: null, errors: ['targetId'] };
    const index = indexNow();
    const cash = index.byId[targetId];
    if (!cash || !isCashPurpose(String(cash.purpose || '')) || !Accounts.rowCounts(cash, index)) {
      return { doc: null, errors: ['targetId'] };
    }
    if (liveReview(targetId, index)) return { doc: null, errors: [] };
    const requested = typeof src.generation === 'string' ? src.generation : '';
    let id = 'revw_' + targetId;
    if (requested) {
      if (!/^[1-9]$/.test(requested)) return { doc: null, errors: [] };
      const prev = requested === '1' ? 'revw_' + targetId : 'revw_' + targetId + '_' + String(Number(requested) - 1);
      if (!liveRevOf(prev, index)) return { doc: null, errors: [] };
      id = 'revw_' + targetId + '_' + requested;
      const existing = index.byId[id];
      if (existing && Accounts.rowLive(existing, index)) return { doc: null, errors: [] };
    } else if (index.byId[id]) {
      return { doc: null, errors: [] };
    }
    const currency = cash.currency === 'USD' ? 'USD' : 'IQD';
    const raw = rows(K.accountTxns).find(row => row && row.id === targetId);
    const rate = raw && typeof raw.fxRate === 'number' ? raw.fxRate : 1;
    /** @type {Record<string, unknown>} */
    const doc = {
      id,
      docType: 'accountTxn',
      kind: 'revw',
      purpose: cash.purpose,
      ledger: 'labor',
      projectId: cash.projectId,
      partyId: cash.partyId,
      currency,
      fxRate: rate,
      targetId,
      createdBy: typeof src.createdBy === 'string' ? src.createdBy : '',
      createdAtServer: null,
      createdAtDevice: Date.now(),
      deviceId: deviceOf(src),
      effect: { cost: 0, person: 0, cash: 0 },
    };
    if (typeof src.createdByName === 'string' && src.createdByName) doc.createdByName = src.createdByName;
    return { doc: /** @type {object} */ (doc), errors: [] };
  }

  /**
   * @param {object} doc
   */
  function commitBuilt(doc) {
    if (typeof AccountsView === 'undefined' || typeof AccountsView.commitDoc !== 'function') return;
    const saved = /** @type {{ id?: string }} */ (doc);
    const id = typeof saved.id === 'string' ? saved.id : '';
    const list = /** @type {readonly { id: string }[]} */ (/** @type {unknown} */ (rows(K.accountTxns)));
    AccountsView.commitDoc(id, doc, list, next => {
      set(K.accountTxns, next);
    });
  }

  /**
   * @param {string} partyId
   * @param {string} projectId
   * @param {readonly string[]} savedIds
   */
  function linkRefusal(partyId, projectId, savedIds) {
    if (!savedIds.length) return;
    const errors = syncErrors();
    const txns = rows(K.accountTxns);
    /** @type {Record<string, unknown> | null} */
    let refused = null;
    for (let i = txns.length - 1; i >= 0; i -= 1) {
      const row = txns[i];
      if (!row || typeof row.id !== 'string' || savedIds.indexOf(row.id) !== -1) continue;
      if (row.partyId !== partyId || row.projectId !== projectId) continue;
      if (!Object.prototype.hasOwnProperty.call(errors, row.id)) continue;
      if (!isCashPurpose(String(row.purpose || ''))) continue;
      const matched = txns.some(item => item && typeof item.id === 'string' && savedIds.indexOf(item.id) !== -1 && item.purpose === row.purpose);
      if (!matched) continue;
      refused = row;
      break;
    }
    if (!refused || typeof refused.id !== 'string') return;
    const next = txns.find(item => item && typeof item.id === 'string' && savedIds.indexOf(item.id) !== -1 && item.purpose === refused.purpose);
    const nextId = next && typeof next.id === 'string' ? next.id : savedIds[savedIds.length - 1];
    set(K.refusedLinks, { refusedId: refused.id, nextId });
  }

  /**
   * @param {{ id: string, partyId: string, projectId: string }} agreement
   * @param {{ createdBy: string, deviceId: string, createdByName: string }} who
   * @param {string} id
   * @param {number} amount
   * @param {string} [targetId]
   * @returns {Record<string, unknown>}
   */
  function header(agreement, who, id, amount, targetId) {
    /** @type {Record<string, unknown>} */
    const input = {
      id,
      amount,
      projectId: agreement.projectId,
      partyId: agreement.partyId,
      createdBy: who.createdBy,
      deviceId: who.deviceId,
      currency: 'IQD',
      fxRate: 1,
    };
    if (who.createdByName) input.createdByName = who.createdByName;
    if (targetId) input.targetId = targetId;
    return input;
  }

  /**
   * @param {{ id: string, partyId: string, projectId: string }} agreement
   */
  function ensurePay(agreement) {
    if (screen.payFor === agreement.id && screen.payId) return;
    screen.payFor = agreement.id;
    screen.payId = uuid();
    screen.advanceId = uuid();
    screen.payDone = false;
    screen.msg = '';
  }

  /**
   * @param {{ id: string, partyId: string, projectId: string }} agreement
   */
  function ensureReturn(agreement) {
    if (screen.returnFor === agreement.id && screen.returnId) return;
    screen.returnFor = agreement.id;
    screen.returnId = uuid();
    screen.returnTarget = '';
    screen.returnDone = false;
  }

  /**
   * @param {{ id: string, partyId: string, projectId: string }} agreement
   */
  function ensureRefund(agreement) {
    if (screen.refundFor === agreement.id && screen.refundId) return;
    screen.refundFor = agreement.id;
    screen.refundId = uuid();
    screen.refundTarget = '';
    screen.refundDone = false;
  }

  /**
   * @param {string} partyId
   * @param {string} projectId
   * @param {string} purpose
   * @returns {FoldDoc[]}
   */
  function offeredRows(partyId, projectId, purpose) {
    const index = indexNow();
    /** @type {FoldDoc[]} */
    const found = [];
    for (const row of Object.values(index.byId)) {
      if (!row || row.purpose !== purpose || row.partyId !== partyId || row.projectId !== projectId) continue;
      if (!Accounts.rowCounts(row, index)) continue;
      found.push(row);
    }
    return found;
  }

  /**
   * @param {{ id: string, partyId: string, projectId: string }} agreement
   * @param {'payLabor' | 'advanceLabor'} purpose
   * @param {number} amount
   * @param {string} id
   * @param {{ createdBy: string, deviceId: string, createdByName: string }} who
   * @returns {{ doc: object | null, errors: string[] }}
   */
  function buildCash(agreement, purpose, amount, id, who) {
    return cashDoc(purpose, header(agreement, who, id, amount));
  }

  /**
   * @param {{ id: string, partyId: string, projectId: string }} agreement
   * @param {HTMLButtonElement} button
   */
  function savePayment(agreement, button) {
    if (!costOpen() || screen.payDone) return;
    const amount = digits(field('cp-amount'));
    if (amount == null || amount < 1 || amount > MAX_AMOUNT) {
      screen.msg = SENTENCE.range;
      button.disabled = false;
      if (viewApi) viewApi.render();
      return;
    }
    const split = paymentSplit(amount, approvedUnpaid(agreement.partyId, agreement.projectId));
    const who = actor();
    /** @type {string[]} */
    const savedIds = [];
    if (split.payLabor > 0) {
      const built = buildCash(agreement, 'payLabor', split.payLabor, screen.payId, who);
      if (!built.doc) {
        screen.msg = painted('payLabor', built.errors);
        button.disabled = false;
        if (viewApi) viewApi.render();
        return;
      }
      commitBuilt(built.doc);
      savedIds.push(screen.payId);
    }
    if (split.advanceLabor > 0) {
      const built = buildCash(agreement, 'advanceLabor', split.advanceLabor, screen.advanceId, who);
      if (!built.doc) {
        screen.msg = painted('advanceLabor', built.errors);
        button.disabled = false;
        if (viewApi) viewApi.render();
        return;
      }
      commitBuilt(built.doc);
      savedIds.push(screen.advanceId);
    }
    linkRefusal(agreement.partyId, agreement.projectId, savedIds);
    screen.msg = '';
    screen.payDone = true;
    clearField('cp-amount');
    button.disabled = false;
    if (viewApi) viewApi.render();
  }

  /**
   * @param {'returnAdvance' | 'refundLabor'} purpose
   * @param {{ id: string, partyId: string, projectId: string }} agreement
   * @param {HTMLButtonElement} button
   */
  function savePointer(purpose, agreement, button) {
    if (!costOpen()) return;
    const returning = purpose === 'returnAdvance';
    if (returning ? screen.returnDone : screen.refundDone) return;
    const targetId = returning ? screen.returnTarget : screen.refundTarget;
    const offered = offeredRows(agreement.partyId, agreement.projectId, returning ? 'advanceLabor' : 'payLabor');
    if (!targetId || !offered.some(row => row.id === targetId)) {
      button.disabled = false;
      return;
    }
    const amount = digits(field(returning ? 'cp-return' : 'cp-refund'));
    if (amount == null || amount < 1 || amount > MAX_AMOUNT) {
      screen.msg = SENTENCE.range;
      button.disabled = false;
      if (viewApi) viewApi.render();
      return;
    }
    const who = actor();
    const id = returning ? screen.returnId : screen.refundId;
    const built = cashDoc(purpose, header(agreement, who, id, amount, targetId));
    if (!built.doc) {
      screen.msg = painted(purpose, built.errors);
      button.disabled = false;
      if (viewApi) viewApi.render();
      return;
    }
    commitBuilt(built.doc);
    linkRefusal(agreement.partyId, agreement.projectId, [id]);
    screen.msg = '';
    if (returning) screen.returnDone = true;
    else screen.refundDone = true;
    clearField(returning ? 'cp-return' : 'cp-refund');
    button.disabled = false;
    if (viewApi) viewApi.render();
  }

  /**
   * @param {{ id: string, partyId: string, projectId: string }} agreement
   * @param {string} cashId
   * @param {HTMLButtonElement} button
   */
  function saveReview(agreement, cashId, button) {
    if (!costOpen() || !cashId) return;
    const index = indexNow();
    const cash = index.byId[cashId];
    if (!cash || cash.partyId !== agreement.partyId || cash.projectId !== agreement.projectId || !Accounts.rowCounts(cash, index) || liveReview(cashId, index)) {
      button.disabled = false;
      return;
    }
    const who = actor();
    const generation = nextGeneration(cashId, index);
    /** @type {Record<string, unknown>} */
    const input = {
      targetId: cashId,
      projectId: agreement.projectId,
      partyId: agreement.partyId,
      createdBy: who.createdBy,
      deviceId: who.deviceId,
    };
    if (who.createdByName) input.createdByName = who.createdByName;
    if (generation) input.generation = generation;
    const built = reviewDoc(input);
    if (!built.doc) {
      button.disabled = false;
      return;
    }
    commitBuilt(built.doc);
    button.disabled = false;
    if (viewApi) viewApi.render();
  }

  /**
   * @param {HTMLButtonElement} button
   * @returns {boolean}
   */
  function onClick(button) {
    if (!button) return false;
    const id = button.id || '';
    const dataset = button.dataset || {};
    const ours =
      id === 'act-pay-labor' ||
      id === 'act-advance-labor' ||
      id === 'act-return-advance' ||
      id === 'act-refund-labor' ||
      isReviewButton(id) ||
      !!dataset.creview ||
      !!dataset.ctarget;
    if (!ours) return false;
    if (button.disabled && id.indexOf('act-') === 0) return true;
    if (!costOpen()) return true;
    if (dataset.ctarget && dataset.cpurpose === 'returnAdvance') {
      screen.returnTarget = dataset.ctarget;
      if (viewApi) viewApi.render();
      return true;
    }
    if (dataset.ctarget && dataset.cpurpose === 'refundLabor') {
      screen.refundTarget = dataset.ctarget;
      if (viewApi) viewApi.render();
      return true;
    }
    const agreement = storedAgreement(screen.arg);
    if (!agreement) return true;
    if (id === 'act-pay-labor' || id === 'act-advance-labor') {
      if (screen.payDone) return true;
      button.disabled = true;
      savePayment(agreement, button);
      return true;
    }
    if (id === 'act-return-advance') {
      if (screen.returnDone) return true;
      button.disabled = true;
      savePointer('returnAdvance', agreement, button);
      return true;
    }
    if (id === 'act-refund-labor') {
      if (screen.refundDone) return true;
      button.disabled = true;
      savePointer('refundLabor', agreement, button);
      return true;
    }
    if (isReviewButton(id) || dataset.creview) {
      button.disabled = true;
      saveReview(agreement, dataset.creview || '', button);
      return true;
    }
    return true;
  }

  function register() {
    if (typeof AccountActions === 'undefined' || !AccountActions) return;
    /** @type {AccountAction[]} */
    const actions = [
      {
        id: 'pay-labor',
        tab: 'contractor',
        label: SENTENCE.payHeading,
        buttonId: 'act-pay-labor',
        renderForm: () => '',
        onClick,
        save: input => cashDoc('payLabor', /** @type {Record<string, unknown>} */ (input)),
      },
      {
        id: 'advance-labor',
        tab: 'contractor',
        label: SENTENCE.advanceComing,
        buttonId: 'act-advance-labor',
        renderForm: () => '',
        onClick,
        save: input => cashDoc('advanceLabor', /** @type {Record<string, unknown>} */ (input)),
      },
      {
        id: 'return-advance',
        tab: 'contractor',
        label: SENTENCE.returnHeading,
        buttonId: 'act-return-advance',
        renderForm: () => '',
        onClick,
        save: input => cashDoc('returnAdvance', /** @type {Record<string, unknown>} */ (input)),
      },
      {
        id: 'refund-labor',
        tab: 'contractor',
        label: SENTENCE.refundHeading,
        buttonId: 'act-refund-labor',
        renderForm: () => '',
        onClick,
        save: input => cashDoc('refundLabor', /** @type {Record<string, unknown>} */ (input)),
      },
      {
        id: 'review-cash',
        tab: 'contractor',
        label: SENTENCE.review,
        buttonId: 'act-review-cash',
        renderForm: () => '',
        onClick,
        save: input => reviewDoc(/** @type {Record<string, unknown>} */ (input)),
      },
    ];
    for (const action of actions) AccountActions.push(action);
  }

  /**
   * @param {string} id
   */
  function isReviewButton(id) {
    return id === 'act-review-cash' || id.indexOf('act-review-cash-') === 0;
  }

  /**
   * @param {string} id
   */
  function clearField(id) {
    const el = document.querySelector('#' + id);
    if (!el) return;
    /** @type {HTMLInputElement} */ (el).value = '';
  }

  /**
   * @param {Element | null} el
   * @param {string} html
   */
  function setHtml(el, html) {
    if (!el) return;
    /** @type {HTMLElement} */ (el).innerHTML = html;
  }

  /**
   * @param {{ payLabor: number, advanceLabor: number }} split
   */
  function previewInner(split) {
    let preview = '<div class="note">' + SENTENCE.before + '</div>';
    if (split.payLabor > 0) {
      preview += '<div class="kv"><span>' + SENTENCE.forApproved + '</span><b>' + moneyText(split.payLabor) + '</b></div>';
    }
    if (split.advanceLabor > 0) {
      preview += '<div class="kv"><span>' + SENTENCE.advance + '</span><b>' + moneyText(split.advanceLabor) + '</b></div>';
      preview += '<div class="note">' + SENTENCE.advanceNoteComma + '</div>';
    }
    return preview;
  }

  /**
   * @param {{ payLabor: number, advanceLabor: number }} split
   */
  function purposeInner(split) {
    let purpose = '<div class="note">' + SENTENCE.purpose + '</div><div class="pills">';
    if (split.payLabor > 0) purpose += '<span class="pill on">' + SENTENCE.forApproved + '</span>';
    if (split.advanceLabor > 0) purpose += '<span class="pill on">' + SENTENCE.advanceComing + '</span>';
    purpose += '</div>';
    return purpose;
  }

  /**
   * @param {{ payLabor: number, advanceLabor: number }} split
   */
  function payButtonId(split) {
    return split.advanceLabor > 0 && split.payLabor === 0 ? 'act-advance-labor' : 'act-pay-labor';
  }

  /**
   * @param {{ id: string, partyId: string, projectId: string }} agreement
   */
  function draftSplit(agreement) {
    const amount = digits(field('cp-amount'));
    if (amount == null || amount < 1) return { payLabor: 0, advanceLabor: 0 };
    return paymentSplit(amount, approvedUnpaid(agreement.partyId, agreement.projectId));
  }

  /**
   * @param {string} raw
   */
  function pointerPreviewInner(raw) {
    const amount = digits(raw);
    if (amount == null || amount < 1) return '';
    return '<div class="kv"><span>' + SENTENCE.amountLabel + '</span><b>' + moneyText(amount) + '</b></div>';
  }

  function refreshPaymentDraft() {
    const agreement = storedAgreement(screen.arg);
    const root = document.querySelector('#cp-pay');
    if (!agreement || !costOpen() || !root || typeof root.querySelector !== 'function') return;
    const split = draftSplit(agreement);
    setHtml(root.querySelector('#cp-preview'), previewInner(split));
    setHtml(root.querySelector('#cp-purpose'), purposeInner(split));
    const button = root.querySelector('button');
    if (!button) return;
    const control = /** @type {HTMLButtonElement} */ (button);
    control.id = payButtonId(split);
    control.disabled = screen.payDone;
  }

  /**
   * @param {string} inputId
   * @param {string} slotId
   */
  function refreshPointerDraft(inputId, slotId) {
    setHtml(document.querySelector('#' + slotId), pointerPreviewInner(field(inputId)));
  }

  /** Ids the shared listener groups. #cw-qty, #cw-days, and #cw-per stay out. */
  const AMOUNT_FIELD_IDS = Object.freeze([
    'cp-amount',
    'cp-return',
    'cp-refund',
    'amt',
    'fm-amount',
    'cw-lump',
    'cw-rate',
    'cw-day',
    'cw-mile',
    'contract',
    'sub-amount',
    'am-amount',
    'cc-deduct',
    'rt-amount',
  ]);

  /**
   * @param {{ id?: string } | null} target
   */
  function isAmountField(target) {
    return !!target && typeof target.id === 'string' && AMOUNT_FIELD_IDS.includes(target.id);
  }

  /**
   * @param {string} id
   */
  function refreshAmountField(id) {
    if (id === 'cp-amount') refreshPaymentDraft();
    else if (id === 'cp-return') refreshPointerDraft('cp-return', 'cp-return-preview');
    else if (id === 'cp-refund') refreshPointerDraft('cp-refund', 'cp-refund-preview');
  }

  /**
   * One Backspace with the caret just after a grouping comma deletes the digit before that comma.
   * @param {{ value: string, selectionStart?: number | null, selectionEnd?: number | null, setSelectionRange?: (start: number, end: number) => void }} input
   * @returns {boolean}
   */
  function deleteDigitBeforeComma(input) {
    if (!input || typeof input.value !== 'string') return false;
    const start = input.selectionStart;
    const end = input.selectionEnd;
    if (typeof start !== 'number' || typeof end !== 'number' || start !== end || start < 2) return false;
    if (input.value.charAt(start - 1) !== ',') return false;
    input.value = input.value.slice(0, start - 2) + input.value.slice(start);
    const caret = start - 2;
    if (typeof input.setSelectionRange === 'function') input.setSelectionRange(caret, caret);
    else {
      input.selectionStart = caret;
      input.selectionEnd = caret;
    }
    applyGroupedAmount(input);
    return true;
  }

  function bindDraft() {
    if (draftBound) return;
    if (typeof document === 'undefined' || typeof document.addEventListener !== 'function') return;
    draftBound = true;
    document.addEventListener('keydown', event => {
      const keyEvent = /** @type {KeyboardEvent} */ (event);
      if (keyEvent.key !== 'Backspace') return;
      const target = /** @type {HTMLInputElement | null} */ (keyEvent.target);
      if (!isAmountField(target) || !target) return;
      if (!deleteDigitBeforeComma(target)) return;
      keyEvent.preventDefault();
      // The document input listener already calls refreshAmountField.
      target.dispatchEvent(new Event('input', { bubbles: true }));
    });
    document.addEventListener('input', event => {
      const target = /** @type {HTMLInputElement | null} */ (event.target);
      if (!isAmountField(target) || !target) return;
      applyGroupedAmount(target);
      refreshAmountField(target.id);
    });
  }

  /**
   * @param {RenderApi} api
   */
  function install(api) {
    viewApi = api;
    screen.arg = '';
    screen.msg = '';
    screen.payFor = '';
    screen.payId = '';
    screen.advanceId = '';
    screen.payDone = false;
    screen.returnFor = '';
    screen.returnId = '';
    screen.returnTarget = '';
    screen.returnDone = false;
    screen.refundFor = '';
    screen.refundId = '';
    screen.refundTarget = '';
    screen.refundDone = false;
    const prior = api.views.contractor;
    api.views.contractor = arg => {
      const base = typeof prior === 'function' ? prior(arg || '') : '';
      return base + blocks(arg || '');
    };
    register();
    bindDraft();
  }

  /**
   * @param {string} arg
   */
  function blocks(arg) {
    screen.arg = arg || '';
    if (!arg || arg === 'new') {
      screen.payFor = '';
      screen.returnFor = '';
      screen.refundFor = '';
      return '';
    }
    const user = me();
    if (!user || !Ledger.can(user, 'owner')) return '';
    const agreement = storedAgreement(arg);
    if (!agreement || !costOpen()) return '';
    return paymentBlock(agreement) + pointerBlock(agreement, 'returnAdvance') + pointerBlock(agreement, 'refundLabor') + cashList(agreement);
  }

  /**
   * @param {{ id: string, partyId: string, projectId: string }} agreement
   */
  function paymentBlock(agreement) {
    ensurePay(agreement);
    const raw = field('cp-amount');
    const split = draftSplit(agreement);
    const preview = previewInner(split);
    const purpose = purposeInner(split);
    const buttonId = payButtonId(split);
    const off = screen.payDone ? ' disabled' : '';
    const msg = screen.msg ? '<div id="cp-msg" class="msg">' + esc(screen.msg) + '</div>' : '';
    return (
      '<div class="card" id="cp-pay"><h2>' + SENTENCE.payHeading + '</h2>' +
      '<label class="field">' + SENTENCE.amountLabel + '<input id="cp-amount" class="full" inputmode="numeric" value="' + esc(groupThousands(raw)) + '"></label>' +
      '<div id="cp-preview">' + preview + '</div>' +
      '<div id="cp-purpose">' + purpose + '</div>' +
      '<button type="button" class="btn" id="' + buttonId + '"' + off + '>' + SENTENCE.save + '</button>' +
      msg + '</div>'
    );
  }

  /**
   * @param {{ id: string, partyId: string, projectId: string }} agreement
   * @param {'returnAdvance' | 'refundLabor'} purpose
   */
  function pointerBlock(agreement, purpose) {
    const returning = purpose === 'returnAdvance';
    if (returning) ensureReturn(agreement);
    else ensureRefund(agreement);
    const named = returning ? 'advanceLabor' : 'payLabor';
    const offered = offeredRows(agreement.partyId, agreement.projectId, named);
    const selected = returning ? screen.returnTarget : screen.refundTarget;
    const chosen = offered.some(row => row.id === selected) ? selected : '';
    if (returning) screen.returnTarget = chosen;
    else screen.refundTarget = chosen;
    const raw = field(returning ? 'cp-return' : 'cp-refund');
    const pills = offered.map(row => {
      const on = row.id === chosen ? ' on' : '';
      const amountText = typeof row.amount === 'number' ? moneyText(row.amount) : '';
      return '<button type="button" class="pill' + on + '" data-ctarget="' + esc(row.id) + '" data-cpurpose="' + purpose + '">' + amountText + '</button>';
    }).join('');
    const preview = pointerPreviewInner(raw);
    const done = returning ? screen.returnDone : screen.refundDone;
    const off = !chosen || done ? ' disabled' : '';
    const heading = returning ? SENTENCE.returnHeading : SENTENCE.refundHeading;
    const inputId = returning ? 'cp-return' : 'cp-refund';
    const slotId = returning ? 'cp-return-preview' : 'cp-refund-preview';
    const buttonId = returning ? 'act-return-advance' : 'act-refund-labor';
    return (
      '<div class="card"><h2>' + heading + '</h2><div class="pills">' + pills + '</div>' +
      '<label class="field">' + SENTENCE.amountLabel + '<input id="' + inputId + '" class="full" inputmode="numeric" value="' + esc(groupThousands(raw)) + '"></label>' +
      '<div id="' + slotId + '">' + preview + '</div>' +
      '<button type="button" class="btn" id="' + buttonId + '"' + off + '>' + SENTENCE.save + '</button></div>'
    );
  }

  /**
   * @param {{ id: string, partyId: string, projectId: string }} agreement
   */
  function cashList(agreement) {
    const index = indexNow();
    const errors = syncErrors();
    let html = '';
    for (const row of Object.values(index.byId)) {
      if (!row || !isCashPurpose(String(row.purpose || ''))) continue;
      if (row.partyId !== agreement.partyId || row.projectId !== agreement.projectId) continue;
      const refused = Object.prototype.hasOwnProperty.call(errors, row.id);
      if (refused) {
        html += '<div class="card"><div class="note">' + SENTENCE.refused + '</div><b>' + esc(row.id) + '</b></div>';
      }
      if (Accounts.rowCounts(row, index) && !liveReview(row.id, index)) {
        html +=
          '<div class="card"><div class="note">' + SENTENCE.unreviewed + '</div>' +
          '<div class="note">' + SENTENCE.showsOnStatement + '</div>' +
          '<div class="note">' + SENTENCE.untilOwnerReviews + '</div>' +
          '<button type="button" class="btn" id="act-review-cash-' + esc(row.id) + '" data-creview="' + esc(row.id) + '">' + SENTENCE.review + '</button></div>';
      }
    }
    const link = get(K.refusedLinks, null);
    const pair = link && typeof link === 'object' ? /** @type {{ refusedId?: unknown, nextId?: unknown }} */ (link) : null;
    if (pair && typeof pair.refusedId === 'string' && typeof pair.nextId === 'string' && Object.prototype.hasOwnProperty.call(errors, pair.refusedId)) {
      html +=
        '<div class="card" data-refused-link="1"><div class="note">' + SENTENCE.refused + '</div><b>' +
        esc(pair.refusedId) + '</b><b>' + esc(pair.nextId) + '</b></div>';
    }
    return html;
  }

  return {
    install,
    paymentSplit,
    cashDoc,
    reviewDoc,
    groupThousands,
    plainAmount,
    applyGroupedAmount,
    amountFieldIds: AMOUNT_FIELD_IDS,
  };
});
