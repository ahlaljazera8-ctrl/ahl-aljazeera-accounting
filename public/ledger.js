// Pure ledger logic (no DOM). Field rules follow data-model.md.
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.Ledger = factory();
})(typeof self !== 'undefined' ? self : /** @type {Window} */ (/** @type {unknown} */ (this)), /** @returns {LedgerApi} */ function () {
  'use strict';
  const RETURNS_ON = false;
  /** @type {boolean} */
  const SUPPLY_ON = false;
  // data-model.md §2: expense, materials, labour, subcontractor, clientPayment.
  /** @type {Record<string, EntryTypeInfo>} */
  const ENTRY_TYPES = {
    expense:       { label: 'مصروف',       direction: 'expense' },
    materials:     { label: 'مواد',        direction: 'expense' },
    labour:        { label: 'عمالة/سلفة',  direction: 'expense' },
    subcontractor: { label: 'مقاول',       direction: 'expense' },
    clientPayment: { label: 'دفعة عميل',   direction: 'income'  },
    ...(RETURNS_ON ? { materialReturn: { label: 'مرتجع مواد', direction: 'expense' } } : {}),
  };
  // data-model.md §4 (2026-10-30): site may record client payments, reverse only its own entries, and see assigned projects.
  const DEFAULT_POLICY = {
    siteCanCreateClientPayment: true,
    siteCanReverseOwn: true,
    siteSeesOnlyAssigned: true,
  };

  /** @type {ReadonlyMap<string, number>} */
  const TYPE_SIGN = new Map([['expense', 1], ['materials', 1], ['labour', 1], ['subcontractor', 1], ['clientPayment', 1], ['materialReturn', -1]]);
  /** @param {LedgerEntry} e */
  function effect(e) { return (e.isReversal ? -1 : 1) * (TYPE_SIGN.get(String(e.entryType)) ?? 1); }
  /** @param {ForemanMove | null | undefined} m */
  function moveSign(m) { return m && m.isReversal ? -1 : 1; }
  const APP_VERSION = 'aj-p0-v110';

  /** @param {readonly LedgerEntry[]} entries @returns {LedgerTotals} */
  function totals(entries) {
    let income = 0, expense = 0, returned = 0, purchases = 0;
    let sawReturn = false;
    /** @type {Record<string, number>} */
    const byType = {};
    for (const e of entries) {
      const v = /** @type {number} */ (e.amount) * effect(e);
      if (e.direction === 'income') income += v; else expense += v;
      if (e.direction === 'expense') {
        const rawKey = /** @type {string} */ (e.entryType);
        const typeKey = rawKey === 'materialReturn' ? 'materials' : rawKey;
        byType[typeKey] = (byType[typeKey] || 0) + v;
        if (rawKey === 'materialReturn') {
          sawReturn = true;
          returned += -v;
        }
        if (rawKey === 'materials') purchases += v;
      }
    }
    /** @type {LedgerTotals} */
    const out = { received: income, spent: expense, profit: income - expense, byType };
    if (sawReturn) {
      out.returned = returned;
      out.purchases = purchases;
      out.net = purchases - returned;
    }
    return out;
  }

  /** @param {LedgerProject | null | undefined} project */
  function isArchived(project) { return !!(project && project.status === 'archived'); }
  /**
   * @param {LedgerUser} user
   * @param {LedgerProject} project
   * @param {LedgerPolicy} [policy]
   */
  function canSeeProject(user, project, policy = DEFAULT_POLICY) {
    if (user.role === 'owner') return true;
    if (isArchived(project)) return false;
    if (user.role !== 'site' || !user.active) return false;
    return !policy.siteSeesOnlyAssigned || (user.assignedProjectIds || []).includes(/** @type {string} */ (project.id));
  }
  /**
   * @param {LedgerUser} user
   * @param {readonly LedgerProject[]} projects
   * @param {LedgerPolicy} [policy]
   */
  function visibleProjects(user, projects, policy) { return projects.filter(p => canSeeProject(user, p, policy)); }
  /**
   * @param {LedgerUser} user
   * @param {readonly LedgerProject[]} projects
   * @param {LedgerPolicy | undefined} policy
   * @param {string} list
   */
  function projectList(user, projects, policy, list) {
    const visible = visibleProjects(user, projects, policy);
    const wantArchived = list === 'archived' && !!(user && user.role === 'owner');
    return visible.filter(p => isArchived(p) === wantArchived);
  }
  /**
   * Which project the entry form is bound to.
   * A blocked id stays. openIds[0] is used only when nothing was requested and nothing is current.
   * @param {{
   *   requestedId?: string,
   *   currentId?: string,
   *   openIds: readonly string[],
   *   stored?: readonly { id?: string, status?: string }[] | null,
   * }} input
   * @returns {EntryProjectChoice}
   */
  function entryProjectChoice(input) {
    const requestedId = input && typeof input.requestedId === 'string' ? input.requestedId : '';
    const currentId = input && typeof input.currentId === 'string' ? input.currentId : '';
    const openIds = input && Array.isArray(input.openIds) ? input.openIds : [];
    const stored = input && Array.isArray(input.stored) ? input.stored : [];
    const open = new Set(openIds);
    /** @param {string} id @returns {'missing' | 'archived'} */
    const kind = id => {
      const row = stored.find(p => p && p.id === id);
      return row && row.status === 'archived' ? 'archived' : 'missing';
    };
    if (requestedId) {
      if (open.has(requestedId)) return { projectId: requestedId, blocked: '' };
      return { projectId: requestedId, blocked: kind(requestedId) };
    }
    if (currentId) {
      if (open.has(currentId)) return { projectId: currentId, blocked: '' };
      return { projectId: currentId, blocked: kind(currentId) };
    }
    if (openIds.length && typeof openIds[0] === 'string') return { projectId: openIds[0], blocked: '' };
    return { projectId: '', blocked: 'missing' };
  }
  /**
   * @param {LedgerUser | null | undefined} user
   * @param {string} action
   */
  function can(user, action) {
    const owner = !!(user && user.role === 'owner');
    if (action === 'owner') return owner;
    if (action === 'manageProject') return owner && user.active === true;
    return false;
  }
  /**
   * @param {LedgerUser | null | undefined} user
   * @param {LedgerProject | null | undefined} project
   * @param {string} action
   * @returns {string | null}
   */
  function nextProjectStatus(user, project, action) {
    if (!can(user, 'manageProject') || !project) return null;
    if (action === 'archive') return isArchived(project) ? null : 'archived';
    if (action === 'restore') return isArchived(project) ? 'active' : null;
    return null;
  }
  // Site sees its own entries and expenses on visible projects. Never received/profit totals.
  /**
   * @param {LedgerUser} user
   * @param {readonly LedgerEntry[]} entries
   * @param {readonly LedgerProject[]} projects
   * @param {LedgerPolicy} [policy]
   */
  function visibleEntries(user, entries, projects, policy) {
    const ok = new Set(visibleProjects(user, projects, policy).map(p => p.id));
    return entries.filter(e => ok.has(e.projectId) && (user.role === 'owner' || e.direction === 'expense' || e.createdBy === user.uid));
  }
  // What a user's project card may show. Site: spending only.
  /**
   * @param {LedgerUser} user
   * @param {readonly LedgerEntry[]} entries
   * @returns {LedgerTotals}
   */
  function projectSummary(user, entries) {
    const t = totals(entries);
    if (user.role === 'owner') return t;
    return { spent: totals(entries.filter(e => e.direction === 'expense')).spent, byType: t.byType };
  }

  // Same ceiling as firestore.rules MAX_AMOUNT_IQD. Integer IQD only; no fils.
  const MAX_AMOUNT_IQD = 10000000000;
  const AMOUNT_MSG = 'المبلغ يجب أن يكون رقماً صحيحاً موجباً';
  const AMOUNT_LIMIT_MSG = 'الحد الأعلى للمبلغ هو 10,000,000,000 د.ع';

  /** @param {unknown} n */
  function isPosInt(n) { return typeof n === 'number' && Number.isSafeInteger(n) && n > 0 && n <= MAX_AMOUNT_IQD; }

  // What the amount field accepts. Arabic-Indic digits count as digits.
  // Thousands commas (1,000) stay. A sign, a decimal, or a short group such as
  // 2,5 is invalid — it is not turned into another number.
  /**
   * @param {unknown} raw
   * @param {{ allowZero?: boolean }} [opts]
   * @returns {AmountResult}
   */
  function parseAmount(raw, opts) {
    const allowZero = !!(opts && opts.allowZero);
    let text = String(raw == null ? '' : raw).trim();
    text = text.replace(/[٠-٩]/g, ch => String(ch.charCodeAt(0) - 0x0660));
    text = text.replace(/[۰-۹]/g, ch => String(ch.charCodeAt(0) - 0x06F0));
    text = text.replace(/\u066C/g, ',').replace(/\u066B/g, '.');
    if (!text) return { ok: false, error: AMOUNT_MSG };
    if (!/^\d{1,3}(,\d{3})+$/.test(text) && !/^\d+$/.test(text)) return { ok: false, error: AMOUNT_MSG };
    const digits = text.replace(/,/g, '');
    if (digits.length > String(MAX_AMOUNT_IQD).length) return { ok: false, error: AMOUNT_LIMIT_MSG };
    const n = Number(digits);
    if (!Number.isSafeInteger(n)) return { ok: false, error: AMOUNT_LIMIT_MSG };
    if (n === 0 && allowZero) return { ok: true, amount: 0 };
    if (n <= 0) return { ok: false, error: AMOUNT_MSG };
    if (n > MAX_AMOUNT_IQD) return { ok: false, error: AMOUNT_LIMIT_MSG };
    return { ok: true, amount: n };
  }

  // Copy of users/{uid}.displayName. Rules require an exact match and at most 80
  // characters, so a missing or longer name is left off the entry.
  /** @param {LedgerUser | null | undefined} user */
  function recorderName(user) {
    const name = user && user.displayName;
    if (typeof name !== 'string' || name.length < 1 || name.length > 80) return '';
    return name;
  }
  /** @param {LedgerEntry | null | undefined} entry */
  function displayRecorder(entry) {
    const name = entry && entry.createdByName;
    return typeof name === 'string' && name.length > 0 ? name : '—';
  }

  const RETURN_COPY_KEYS = /** @type {readonly (keyof LedgerEntry)[]} */ ([
    'returnsEntryId', 'refundTo', 'returnReason', 'returnQty', 'foremanId',
  ]);
  const RETURN_DESTS = ['owner', 'foreman', 'vendorCredit'];

  /**
   * A missing field equals a missing field.
   * @param {LedgerEntry} orig
   * @param {LedgerEntry} entry
   */
  function returnFieldsMatch(orig, entry) {
    for (const key of RETURN_COPY_KEYS) {
      const left = orig[key];
      const right = entry[key];
      if ((left === undefined || left === '') && (right === undefined || right === '')) continue;
      if (left !== right) return false;
    }
    return true;
  }

  /**
   * @param {unknown} value
   * @returns {value is string}
   */
  function isLedgerDay(value) {
    return typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value);
  }

  /**
   * Counted expense returns that are not reversals and have no counted reversal.
   * countedEntries is the only refusal filter, so a built-in id still counts.
   * @param {readonly LedgerEntry[] | null | undefined} entries
   * @param {Record<string, unknown> | null | undefined} [errors]
   * @returns {LedgerEntry[]}
   */
  function liveReturnRows(entries, errors) {
    const counted = countedEntries(entries, errors);
    /** @type {Set<string>} */
    const reversed = new Set();
    for (const row of counted) {
      if (row.isReversal === true && typeof row.reversesEntryId === 'string' && row.reversesEntryId) reversed.add(row.reversesEntryId);
    }
    return counted.filter(row => {
      const id = row.id;
      return row.entryType === 'materialReturn'
        && row.isReversal !== true
        && row.direction === 'expense'
        && typeof id === 'string'
        && !reversed.has(id);
    });
  }

  /**
   * @param {string | undefined} purchaseId
   * @param {readonly LedgerEntry[] | null | undefined} entries
   * @param {Record<string, unknown> | null | undefined} [errors]
   * @returns {LedgerEntry[]}
   */
  function liveReturnsOf(purchaseId, entries, errors) {
    return liveReturnRows(entries, errors).filter(row => row.returnsEntryId === purchaseId);
  }

  /**
   * @param {LedgerEntry} purchase
   * @param {readonly LedgerEntry[] | null | undefined} entries
   * @param {Record<string, unknown> | null | undefined} [errors]
   * @returns {number}
   */
  function returnableLeft(purchase, entries, errors) {
    let sum = 0;
    for (const row of liveReturnsOf(purchase.id, entries, errors)) {
      if (typeof row.amount === 'number' && Number.isFinite(row.amount)) sum += row.amount;
    }
    const amount = typeof purchase.amount === 'number' && Number.isFinite(purchase.amount) ? purchase.amount : 0;
    return amount - sum;
  }

  /**
   * @param {LedgerEntry | null | undefined} purchase
   * @returns {string}
   */
  function returnForemanDefault(purchase) {
    const id = purchase && purchase.foremanId;
    return typeof id === 'string' && id !== '' ? id : '';
  }

  /**
   * @param {LedgerEntry} purchase
   * @param {MakeReturnCtx} ctx
   * @returns {LedgerEntry}
   */
  function makeReturn(purchase, ctx) {
    const reason = typeof ctx.reason === 'string' ? ctx.reason.trim() : '';
    /** @type {LedgerEntry} */
    const row = {
      id: ctx.id,
      projectId: purchase.projectId,
      direction: 'expense',
      entryType: 'materialReturn',
      amount: ctx.amount,
      currency: 'IQD',
      entryDate: ctx.entryDate,
      description: '',
      partyName: purchase.partyName || '',
      isReversal: false,
      returnsEntryId: purchase.id,
      refundTo: ctx.refundTo,
      returnReason: reason,
      createdAtDevice: ctx.now,
      createdAtServer: null,
      createdBy: ctx.user.uid,
      deviceId: ctx.deviceId,
    };
    if (ctx.qty !== undefined) row.returnQty = ctx.qty;
    if (ctx.refundTo === 'foreman' && typeof ctx.foremanId === 'string' && ctx.foremanId) row.foremanId = ctx.foremanId;
    const name = recorderName(ctx.user);
    if (name) row.createdByName = name;
    return row;
  }

  /**
   * @param {readonly LedgerEntry[] | null | undefined} entries
   * @param {Record<string, unknown> | null | undefined} [errors]
   * @returns {VendorCreditGroup[]}
   */
  function vendorCredit(entries, errors) {
    /** @type {Map<string, VendorCreditGroup>} */
    const named = new Map();
    /** @type {VendorCreditGroup[]} */
    const out = [];
    for (const row of liveReturnRows(entries, errors)) {
      if (row.refundTo !== 'vendorCredit') continue;
      const vendor = typeof row.partyName === 'string' ? row.partyName.trim() : '';
      const amount = typeof row.amount === 'number' && Number.isFinite(row.amount) ? row.amount : 0;
      const id = /** @type {string} */ (row.id);
      if (!vendor) {
        out.push({ vendor: '', total: amount, returnIds: [id] });
        continue;
      }
      let group = named.get(vendor);
      if (!group) {
        group = { vendor, total: 0, returnIds: [] };
        named.set(vendor, group);
        out.push(group);
      }
      group.total += amount;
      group.returnIds.push(id);
    }
    return out;
  }

  /**
   * @param {LedgerEntry} entry
   * @returns {boolean}
   */
  function hasReturnFields(entry) {
    return entry.returnsEntryId !== undefined
      || entry.refundTo !== undefined
      || entry.returnReason !== undefined
      || entry.returnQty !== undefined;
  }

  /**
   * @param {LedgerEntry} entry
   * @param {ValidateCtx} ctx
   * @param {readonly LedgerEntry[]} ledger
   * @param {string[]} errs
   */
  function validateMaterialReturn(entry, ctx, ledger, errs) {
    const user = ctx.user;
    if (!user || user.role !== 'owner') errs.push('RETURN_OWNER_ONLY');
    let originalHasQty = false;
    const link = entry.returnsEntryId;
    if (typeof link !== 'string') errs.push('RETURN_LINK_REQUIRED');
    else {
      const original = ledger.find(row => row.id === link);
      if (!original) errs.push('RETURN_ORIGINAL_NOT_FOUND');
      else if (original.entryType !== 'materials' || original.isReversal === true) errs.push('RETURN_ORIGINAL_NOT_MATERIALS');
      else {
        const errors = ctx.errors;
        if (typeof original.qty === 'number' && Number.isFinite(original.qty)) originalHasQty = true;
        if (countedEntries(ledger, errors).some(row => row.isReversal === true && row.reversesEntryId === original.id)) errs.push('RETURN_ORIGINAL_REVERSED');
        if (entry.projectId !== original.projectId) errs.push('RETURN_PROJECT_MISMATCH');
        if (typeof entry.amount === 'number' && entry.amount > returnableLeft(original, ledger, errors)) errs.push('RETURN_OVER_CAP');
        if (isLedgerDay(entry.entryDate) && isLedgerDay(original.entryDate) && entry.entryDate < original.entryDate) errs.push('RETURN_DATE_BEFORE_PURCHASE');
        if (entry.refundTo === 'vendorCredit') {
          const vendor = original.partyName;
          if (typeof vendor !== 'string' || vendor.trim() === '') errs.push('RETURN_VENDOR_NAME_REQUIRED');
          else if (entry.partyName !== vendor) errs.push('RETURN_VENDOR_NAME_MISMATCH');
        }
      }
    }
    const reason = entry.returnReason;
    if (typeof reason !== 'string' || reason.trim() === '') errs.push('RETURN_REASON_REQUIRED');
    else if (reason.length > 500) errs.push('RETURN_REASON_TOO_LONG');
    if (originalHasQty && entry.returnQty === undefined) errs.push('RETURN_QTY_REQUIRED');
    if (entry.returnQty !== undefined) {
      const qty = entry.returnQty;
      if (typeof qty !== 'number' || !Number.isSafeInteger(qty) || qty <= 0) errs.push('RETURN_QTY_INVALID');
    }
    if (!RETURN_DESTS.includes(/** @type {string} */ (entry.refundTo))) errs.push('RETURN_DEST_INVALID');
    else if (entry.refundTo === 'foreman') {
      if (typeof entry.foremanId !== 'string' || entry.foremanId === '') errs.push('RETURN_FOREMAN_REQUIRED');
    } else if (entry.foremanId != null && entry.foremanId !== '') errs.push('RETURN_FOREMAN_FORBIDDEN');
  }

  // Same bound as qtyOk in firestore.rules. This slice does not edit that file.
  const SUPPLY_QTY_MAX = 100000000;
  const SUPPLY_UNIT_MAX = 40;

  /**
   * @param {unknown} value
   * @returns {boolean}
   */
  function supplyPresent(value) {
    return value !== undefined && value !== null;
  }

  /**
   * @param {unknown} qty
   * @returns {boolean}
   */
  function supplyQtyOk(qty) {
    return typeof qty === 'number' && Number.isSafeInteger(qty) && qty >= 1 && qty <= SUPPLY_QTY_MAX;
  }

  /**
   * @param {unknown} unit
   * @returns {boolean}
   */
  function supplyUnitOk(unit) {
    return typeof unit === 'string' && unit.length >= 1 && unit.length <= SUPPLY_UNIT_MAX && unit === unit.trim();
  }

  /**
   * @param {LedgerEntry} entry
   * @param {readonly LedgerEntry[]} ledger
   * @param {string[]} errs
   */
  function refuseSupplyFields(entry, ledger, errs) {
    const hasQty = supplyPresent(entry.qty);
    const hasUnit = supplyPresent(entry.unit);
    if (!SUPPLY_ON) {
      if (hasQty || hasUnit) errs.push('SUPPLY_FIELDS_OFF');
      return;
    }
    if (entry.isReversal === true) {
      const orig = ledger.find(row => row.id === entry.reversesEntryId);
      const copyFrom = !!(orig && orig.entryType === 'materials' && orig.isReversal !== true
        && (supplyPresent(orig.qty) || supplyPresent(orig.unit)));
      if (copyFrom && orig) {
        const qtySame = (supplyPresent(entry.qty) ? entry.qty : undefined) === (supplyPresent(orig.qty) ? orig.qty : undefined);
        const unitSame = (supplyPresent(entry.unit) ? entry.unit : undefined) === (supplyPresent(orig.unit) ? orig.unit : undefined);
        if (!qtySame || !unitSame) errs.push('PURCHASE_QTY_UNIT_PAIR');
        return;
      }
      if (hasQty || hasUnit) errs.push('PURCHASE_QTY_UNIT_PAIR');
      return;
    }
    if (entry.entryType !== 'materials') {
      if (hasQty || hasUnit) errs.push('PURCHASE_QTY_UNIT_PAIR');
      return;
    }
    if (hasQty !== hasUnit) errs.push('PURCHASE_QTY_UNIT_PAIR');
    if (hasQty && !supplyQtyOk(entry.qty)) errs.push('QTY_INVALID');
    if (hasUnit && !supplyUnitOk(entry.unit)) errs.push('UNIT_INVALID');
  }

  /**
   * @param {LedgerEntry} entry
   * @param {ValidateCtx} ctx
   * @returns {string[]}
   */
  function validateEntry(entry, ctx) {
    const { user, ledger: rawLedger, projects: rawProjects, policy = DEFAULT_POLICY } = ctx;
    const ledger = /** @type {readonly LedgerEntry[]} */ (rawLedger);
    const projects = /** @type {readonly LedgerProject[]} */ (rawProjects);
    const errs = [];
    if (!user || !user.active || !['owner', 'site'].includes(/** @type {string} */ (user.role))) errs.push('مستخدم غير مسموح');
    if (!entry.id) errs.push('id مطلوب');
    if (ledger.some(e => e.id === entry.id)) errs.push('DUPLICATE');
    const project = projects.find(p => p.id === entry.projectId);
    if (!project) errs.push('المشروع غير موجود');
    else if (user && !canSeeProject(user, project, policy)) errs.push('مشروع غير مسند');
    const t = ENTRY_TYPES[/** @type {string} */ (entry.entryType)];
    if (!t) errs.push('نوع غير معروف');
    else if (t.direction !== entry.direction) errs.push('الاتجاه لا يطابق النوع');
    if (!['income', 'expense'].includes(/** @type {string} */ (entry.direction))) errs.push('direction غير صالح');
    if (typeof entry.amount === 'number' && entry.amount > MAX_AMOUNT_IQD) errs.push(AMOUNT_LIMIT_MSG);
    else if (!isPosInt(entry.amount)) errs.push(AMOUNT_MSG);
    if (entry.currency !== 'IQD') errs.push('العملة IQD فقط');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(entry.entryDate == null ? '' : String(entry.entryDate))) errs.push('entryDate بصيغة YYYY-MM-DD');
    if ('partyName' in entry && entry.partyName !== undefined) {
      const p = entry.partyName;
      if (typeof p !== 'string' || p.length > 100 || p !== p.trim()) errs.push('الجهة المستلمة غير صالحة');
    }
    if ('createdByName' in entry && entry.createdByName !== undefined) {
      const expected = recorderName(user);
      if (!expected || entry.createdByName !== expected) errs.push('اسم المُسجِّل غير مطابق');
    }
    if (user && entry.createdBy !== user.uid) errs.push('createdBy يجب أن يساوي المستخدم');
    if (typeof entry.isReversal !== 'boolean') errs.push('isReversal مطلوب');
    if (user && user.role === 'site' && entry.entryType === 'subcontractor' && !entry.subcontractId) errs.push('اختر مقاولاً من هذا المشروع');
    if (entry.subcontractId) {
      if (entry.entryType !== 'subcontractor') errs.push('الربط لعقد المقاول فقط');
      else if (typeof entry.subcontractId !== 'string' || !/^[A-Za-z0-9_-]{1,64}$/.test(entry.subcontractId)) errs.push('عقد غير صالح');
      else if (Array.isArray(ctx.subcontracts)) {
        const sub = ctx.subcontracts.find(s => s && s.id === entry.subcontractId);
        if (!sub || sub.projectId !== entry.projectId) errs.push('عقد مشروع آخر');
      }
    }
    if (entry.foremanId != null && entry.foremanId !== '') {
      if (!user || user.role !== 'owner') errs.push('عهدة الخلفة للمالك فقط');
      if (entry.direction !== 'expense') errs.push('عهدة الخلفة للمصروف فقط');
      if (typeof entry.foremanId !== 'string' || !/^[A-Za-z0-9_-]{1,64}$/.test(entry.foremanId)) errs.push('معرّف الخلفة غير صالح');
      else if (Array.isArray(ctx.foremen) && !ctx.foremen.some(f => f && f.id === entry.foremanId)) errs.push('الخلفة غير موجود');
    }
    if (user && user.role === 'site' && entry.direction === 'income' && !policy.siteCanCreateClientPayment) errs.push('دفعة عميل للمالك فقط');
    if (entry.isReversal) {
      const orig = ledger.find(e => e.id === entry.reversesEntryId);
      if (entry.id !== reversalId(entry.reversesEntryId)) errs.push('معرّف قيد العكس يجب أن يكون rev_<id الأصلي>');
      if (!orig) errs.push('القيد الأصلي غير موجود');
      else {
        if (orig.isReversal) errs.push('لا يُعكس قيد عكس');
        if (ledger.some(e => e.isReversal && e.reversesEntryId === orig.id)) errs.push('القيد معكوس مسبقاً');
        for (const k of /** @type {readonly (keyof LedgerEntry)[]} */ (['projectId', 'direction', 'entryType', 'amount'])) if (orig[k] !== entry[k]) errs.push('قيد العكس يجب أن ينسخ ' + k);
        if (user && user.role === 'site' && !(policy.siteCanReverseOwn && orig.createdBy === user.uid)) errs.push('العكس غير مسموح');
        if (orig.entryType === 'materials' && liveReturnsOf(orig.id, ledger, ctx.errors).length > 0) errs.push('PURCHASE_HAS_LIVE_RETURN');
        if (orig.entryType === 'materialReturn') {
          if (!user || user.role !== 'owner') errs.push('RETURN_OWNER_ONLY');
          if (!returnFieldsMatch(orig, entry)) errs.push('REVERSAL_RETURN_FIELD_MISMATCH');
        }
      }
      if (!entry.reversalReason) errs.push('سبب التصحيح مطلوب');
    } else if ('reversesEntryId' in entry || 'reversalReason' in entry) errs.push('حقول العكس فقط لقيد العكس');
    if (entry.entryType === 'materialReturn' && entry.isReversal !== true) validateMaterialReturn(entry, ctx, ledger, errs);
    else if (entry.entryType !== 'materialReturn' && hasReturnFields(entry)) errs.push('RETURN_FIELDS_ON_OTHER_TYPE');
    refuseSupplyFields(entry, ledger, errs);
    if ('syncState' in entry) errs.push('syncState لا يُخزَّن');
    return errs;
  }

  // Append-only ledger: frozen entries, no update/delete API at all.
  /**
   * @param {readonly LedgerEntry[]} [initial]
   * @returns {LedgerBook}
   */
  function createLedger(initial = []) {
    /** @type {LedgerEntry[]} */
    const rows = initial.map(e => Object.freeze({ ...e }));
    return Object.freeze({
      all: () => rows.slice(),
      /**
       * @param {LedgerEntry} entry
       * @param {ValidateCtx} ctx
       */
      append(entry, ctx) {
        const errs = validateEntry(entry, { ...ctx, ledger: rows });
        if (errs.length) { const err = new Error(errs.join('؛ ')); err.errors = errs; throw err; }
        const e = Object.freeze({ ...entry });
        rows.push(e); return e;
      },
    });
  }

  // Deterministic id => one reversal per original (a 2nd create hits the same doc and is refused).
  /** @param {string | undefined} originalId */
  function reversalId(originalId) { return 'rev_' + /** @type {string} */ (originalId); }
  /**
   * @param {LedgerEntry} orig
   * @param {ReversalCtx} ctx
   * @returns {LedgerEntry}
   */
  function makeReversal(orig, { user, reason, now, deviceId, entryDate }) {
    /** @type {LedgerEntry} */
    const row = { id: reversalId(orig.id), projectId: orig.projectId, direction: orig.direction, entryType: orig.entryType,
      amount: orig.amount, currency: 'IQD', entryDate, description: 'تصحيح: ' + (orig.description || ''),
      partyName: orig.partyName || '', isReversal: true, reversesEntryId: orig.id, reversalReason: reason,
      createdAtDevice: now, createdAtServer: null, createdBy: user.uid, deviceId };
    if (typeof orig.subcontractId === 'string' && orig.subcontractId) row.subcontractId = orig.subcontractId;
    if (typeof orig.foremanId === 'string' && orig.foremanId) row.foremanId = orig.foremanId;
    if (SUPPLY_ON && orig.entryType === 'materials' && orig.isReversal !== true) {
      if (typeof orig.qty === 'number') row.qty = orig.qty;
      if (typeof orig.unit === 'string') row.unit = orig.unit;
    }
    if (orig.entryType === 'materialReturn') {
      if (typeof orig.returnsEntryId === 'string' && orig.returnsEntryId) row.returnsEntryId = orig.returnsEntryId;
      if (typeof orig.refundTo === 'string' && orig.refundTo) row.refundTo = orig.refundTo;
      if (typeof orig.returnReason === 'string' && orig.returnReason) row.returnReason = orig.returnReason;
      if (typeof orig.returnQty === 'number') row.returnQty = orig.returnQty;
    }
    const name = recorderName(user);
    if (name) row.createdByName = name;
    return row;
  }

  const CSV_COLS = ['id','projectId','projectName','entryDate','direction','entryType','amount','signedAmount','currency','description','partyName','isReversal','reversesEntryId','reversalReason','createdBy','createdByName','createdAtDevice','deviceId'];
  /** @param {unknown} v */
  function csvCell(v) {
    let s = v == null ? '' : String(v);
    // A space, U+200F, or U+202B before = + - @ is the same formula prefix as a leading mark.
    const formula = /^[=+\-@\t\r]/.test(s) || /^[ \u200F\u202B]+[=+\-@]/.test(s);
    if (formula && isNaN(Number(s))) s = "'" + s;
    return /[",\n\r]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
  }
  const CSV_RETURN_COLS = Object.freeze([
    { key: 'returnsEntryId', header: 'قيد الشراء المرتجع منه' },
    { key: 'refundTo', header: 'جهة الاسترداد' },
  ]);
  /**
   * @param {readonly LedgerEntry[]} entries
   * @param {readonly LedgerProject[]} projects
   * @param {readonly Foreman[] | null | undefined} [foremen]
   */
  function toCSV(entries, projects, foremen) {
    const name = Object.fromEntries(projects.map(p => [p.id, p.name]));
    /** @type {string[]} */
    const header = CSV_COLS.slice();
    if (RETURNS_ON) CSV_RETURN_COLS.forEach(col => header.push(col.header));
    const lines = [header.join(',')];
    for (const e of entries) {
      const r = { ...e, projectName: name[/** @type {string} */ (e.projectId)] || '', signedAmount: /** @type {number} */ (e.amount) * effect(e) };
      /** @type {string[]} */
      const cells = CSV_COLS.map(c => csvCell(/** @type {LedgerEntry} */ (r)[c]));
      if (RETURNS_ON) {
        cells.push(csvCell(returnRefCell(e, entries)));
        cells.push(csvCell(refundCell(e, foremen)));
      }
      lines.push(cells.join(','));
    }
    return '\uFEFF' + lines.join('\r\n') + '\r\n'; // BOM so Excel reads Arabic UTF-8
  }
  /** @param {LedgerUser} user */
  function canExportCSV(user) { return user.role === 'owner' && user.active; }

  // Screen totals, the ledger file, and «عرض جميع القيود» share this list.
  // A server rejection is recorded in syncErrors and is left out. An entry
  // still waiting to send has no error, so it stays.
  /**
   * @param {readonly LedgerEntry[] | null | undefined} entries
   * @param {Record<string, unknown> | null | undefined} errors
   */
  function countedEntries(entries, errors) {
    const err = errors || {};
    return (entries || []).filter(e => e && e.id && !(Object.hasOwn(err, /** @type {string} */ (e.id)) && err[/** @type {string} */ (e.id)]));
  }

  const REJECTED_HEADERS = [
    'رقم القيد المحلي',
    'تاريخ القيد',
    'اسم المشروع كما كان على الهاتف',
    'معرّف المشروع',
    'النوع',
    'البند أو الفئة',
    'البيان',
    'الطرف',
    'المبلغ',
    'العملة',
    'أدخله',
    'وقت إنشاء القيد',
    'سبب الرفض',
    'الحالة',
  ];
  const REJECTED_STATE = 'مرفوض - غير محسوب بالأرصدة';

  /**
   * @param {string} projectId
   * @param {readonly LedgerProject[] | null | undefined} projects
   * @param {GoneProjectNames | null | undefined} goneNames
   * @returns {string}
   */
  function rememberedProjectName(projectId, projects, goneNames) {
    const live = (projects || []).find(p => p && p.id === projectId);
    if (live && typeof live.name === 'string' && live.name) return live.name;
    const copied = goneNames && goneNames[projectId];
    if (typeof copied === 'string' && copied) return copied;
    return '—';
  }

  /**
   * @param {LedgerUser | null | undefined} user
   * @param {readonly LedgerEntry[] | null | undefined} entries
   * @param {Record<string, unknown> | null | undefined} errors
   * @param {string} message
   * @returns {LedgerEntry[]}
   */
  function deletedProjectEntries(user, entries, errors, message) {
    if (!user || (user.role !== 'owner' && user.role !== 'site')) return [];
    const err = errors || {};
    return (entries || []).filter(e => {
      if (!e || typeof e.id !== 'string' || !e.id) return false;
      if (err[e.id] !== message) return false;
      if (user.role === 'owner') return true;
      const by = e.createdBy;
      if (by == null || by === '') return true;
      return by === user.uid;
    });
  }

  /**
   * @param {LedgerUser | null | undefined} user
   * @returns {boolean}
   */
  function canExportRejected(user) {
    return !!(user && user.active === true && (user.role === 'owner' || user.role === 'site'));
  }

  /**
   * @param {readonly { id: string }[]} listed
   * @param {readonly string[] | null | undefined} exportedIds
   * @returns {boolean}
   */
  function rejectedLogoutBlocked(listed, exportedIds) {
    const ids = exportedIds || [];
    return (listed || []).some(row => !!(row && row.id && ids.indexOf(row.id) === -1));
  }

  /**
   * @param {unknown} ms
   * @returns {string}
   */
  function baghdadStamp(ms) {
    const n = typeof ms === 'number' ? ms : Number(ms);
    if (!Number.isFinite(n)) return '';
    const d = new Date(n);
    if (Number.isNaN(d.getTime())) return '';
    const parts = new Intl.DateTimeFormat('en-GB', {
      timeZone: 'Asia/Baghdad',
      year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', second: '2-digit',
      hourCycle: 'h23',
    }).formatToParts(d);
    /** @param {string} type */
    const g = type => {
      const part = parts.find(p => p.type === type);
      return part ? part.value : '';
    };
    const date = g('year') + '-' + g('month') + '-' + g('day');
    const clock = g('hour') + ':' + g('minute') + ':' + g('second');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !/^\d{2}:\d{2}:\d{2}$/.test(clock)) return '';
    return date + 'T' + clock + '+03:00';
  }

  /**
   * @param {readonly LedgerEntry[]} entries
   * @param {readonly LedgerProject[] | null | undefined} projects
   * @param {GoneProjectNames | null | undefined} goneNames
   * @param {Record<string, unknown> | null | undefined} errors
   * @returns {string}
   */
  function rejectedEntriesToCSV(entries, projects, goneNames, errors) {
    const err = errors || {};
    const lines = [REJECTED_HEADERS.join(',')];
    for (const entry of entries || []) {
      const id = entry && typeof entry.id === 'string' ? entry.id : '';
      const entryDate = entry && /^\d{4}-\d{2}-\d{2}$/.test(String(entry.entryDate || '')) ? String(entry.entryDate) : '';
      const direction = entry && entry.direction === 'income' ? 'مقبوض' : (entry && entry.direction === 'expense' ? 'مصروف' : '');
      const typeInfo = entry && entry.entryType ? ENTRY_TYPES[entry.entryType] : null;
      const name = entry && entry.createdByName;
      const entered = typeof name === 'string' && name ? name : (entry && entry.createdBy ? String(entry.createdBy) : '');
      const amount = entry && typeof entry.amount === 'number' && Number.isFinite(entry.amount) ? String(entry.amount) : '';
      const reason = typeof err[id] === 'string' ? String(err[id]) : '';
      const cells = [
        id,
        entryDate,
        rememberedProjectName(entry && entry.projectId ? String(entry.projectId) : '', projects, goneNames),
        entry && entry.projectId ? String(entry.projectId) : '',
        direction,
        typeInfo ? typeInfo.label : '',
        entry && entry.description ? String(entry.description) : '',
        entry && entry.partyName ? String(entry.partyName) : '',
        amount,
        entry && entry.currency ? String(entry.currency) : '',
        entered,
        baghdadStamp(entry && entry.createdAtDevice),
        reason,
        REJECTED_STATE,
      ];
      lines.push(cells.map(cell => csvCell(cell)).join(','));
    }
    return '\uFEFF' + lines.join('\r\n') + '\r\n';
  }
  /** @param {LedgerUser} user */
  function canCreateProject(user) { return user.role === 'owner' && user.active; }

  /** @param {number} n */
  function fmt(n) { return (n < 0 ? '−' : '') + Math.abs(n).toLocaleString('en-US'); }

  // Agreed, paid, and «مسدّد بالكامل» are derived. Nothing here is stored.
  /**
   * @param {number} originalAmount
   * @param {readonly LedgerEntry[] | null | undefined} amendments
   * @param {readonly LedgerEntry[] | null | undefined} entries
   * @param {string} subcontractId
   * @returns {SubcontractFigures}
   */
  function subcontractBalance(originalAmount, amendments, entries, subcontractId) {
    const agreed = originalAmount + (amendments || []).reduce((sum, row) => {
      if (!row || row.subcontractId !== subcontractId || !Number.isInteger(row.amount)) return sum;
      return sum + /** @type {number} */ (row.amount);
    }, 0);
    const paid = (entries || []).reduce((sum, row) => {
      if (!row || row.entryType !== 'subcontractor' || row.subcontractId !== subcontractId) return sum;
      return sum + /** @type {number} */ (row.amount) * effect(row);
    }, 0);
    const remaining = agreed - paid;
    const ratio = agreed > 0 ? paid / agreed : 0;
    const width = Math.max(0, Math.min(100, Math.round(ratio * 1000) / 10));
    return { agreed, paid, remaining, over: paid > agreed, settled: remaining === 0, width };
  }

  // Baghdad is UTC+3 all year. The ledger date is a separate calendar day, so the
  // recorded value is only the clock. formatToParts keeps the digits stable.
  /** @param {unknown} ms @returns {string} */
  function baghdadTime(ms) {
    const n = typeof ms === 'number' ? ms : Number(ms);
    if (!Number.isFinite(n)) return '—';
    const d = new Date(n);
    if (Number.isNaN(d.getTime())) return '—';
    const parts = new Intl.DateTimeFormat('en-GB', {
      timeZone: 'Asia/Baghdad',
      hour: '2-digit', minute: '2-digit', second: '2-digit',
      hourCycle: 'h23',
    }).formatToParts(d);
    /** @param {string} type */
    const g = type => {
      const part = parts.find(p => p.type === type);
      return part ? part.value : '';
    };
    return g('hour') + ':' + g('minute') + ':' + g('second');
  }

  // Fields of one entry the user is already allowed to open.
  // Built from an allowlist: project name, the entry's own columns, and a reversal
  // only when that reversal row is itself visible. Never contract, profit, or totals.
  /**
   * @param {LedgerUser | null | undefined} user
   * @param {LedgerEntry | null | undefined} entry
   * @param {LedgerViewCtx} [ctx]
   * @returns {ExportField[] | null}
   */
  function entryExportFields(user, entry, ctx = {}) {
    if (!user || user.active !== true || (user.role !== 'owner' && user.role !== 'site')) return null;
    if (!entry || !entry.id) return null;
    if (ctx.syncErrors && ctx.syncErrors[/** @type {string} */ (entry.id)]) return null;
    const projects = ctx.projects || [];
    const entries = ctx.entries || [];
    const visible = visibleEntries(user, entries, projects, ctx.policy || DEFAULT_POLICY);
    const row = visible.find(e => e.id === entry.id);
    if (!row) return null;
    const project = projects.find(p => p.id === row.projectId);
    const type = ENTRY_TYPES[/** @type {string} */ (row.entryType)];
    /** @type {ExportField[]} */
    const fields = [];
    /**
     * @param {string} key
     * @param {string} label
     * @param {unknown} value
     */
    const put = (key, label, value) => {
      fields.push({ key, label, value: value == null || value === '' ? '—' : String(value) });
    };
    put('company', 'الشركة', 'أهل الجزيرة');
    put('projectName', 'المشروع', project && project.name ? project.name : '—');
    put('entryType', 'النوع', type ? type.label : '—');
    put('amount', 'المبلغ', fmt(/** @type {number} */ (row.amount) * effect(row)) + ' د.ع');
    put('entryDate', 'تاريخ القيد', row.entryDate || '—');
    put('recordedAt', 'وقت التسجيل', baghdadTime(row.createdAtDevice));
    put('recorder', 'سجّله', displayRecorder(row));
    put('party', 'الجهة', row.partyName || '—');
    put('note', 'الملاحظة', row.description || '—');
    put('id', 'المعرّف', row.id);
    if (row.isReversal) {
      put('reversalStatus', 'حالة العكس', 'قيد عكسي');
      put('reversalReason', 'سبب التصحيح', row.reversalReason || '—');
    } else {
      const reversal = visible.find(e => e.isReversal && e.reversesEntryId === row.id);
      if (reversal) {
        put('reversalStatus', 'حالة العكس', 'معكوس');
        put('reversalReason', 'سبب التصحيح', reversal.reversalReason || '—');
      }
    }
    return fields;
  }

  /**
   * @param {LedgerUser | null | undefined} user
   * @param {LedgerEntry | null | undefined} entry
   * @param {LedgerViewCtx} [ctx]
   * @returns {string | null}
   */
  function entryToCSV(user, entry, ctx) {
    const fields = entryExportFields(user, entry, ctx);
    if (!fields) return null;
    const lines = [
      fields.map(f => csvCell(f.label)).join(','),
      fields.map(f => csvCell(f.value)).join(','),
    ];
    return '\uFEFF' + lines.join('\r\n') + '\r\n';
  }

  // How many rows the project screen paints at once. «المزيد» raises the limit
  // by this many. The rows are already in memory, so a page is not a server read.
  const PROJECT_ENTRY_PAGE = 50;

  /**
   * @param {LedgerEntry} a
   * @param {LedgerEntry} b
   */
  function byNewest(a, b) {
    /** @param {LedgerEntry} row */
    const stamp = row => (typeof row.createdAtDevice === 'number' && Number.isFinite(row.createdAtDevice) ? row.createdAtDevice : -Infinity);
    const ta = stamp(a), tb = stamp(b);
    if (ta !== tb) return tb - ta;
    const da = String(a.entryDate || ''), db = String(b.entryDate || '');
    if (da !== db) return da < db ? 1 : -1;
    const ia = String(a.id || ''), ib = String(b.id || '');
    if (ia === ib) return 0;
    return ia < ib ? 1 : -1;
  }

  /** @param {PageOpts | null | undefined} opts */
  function pageLimit(opts) {
    if (!opts || opts.limit == null) return PROJECT_ENTRY_PAGE;
    const n = opts.limit;
    if (!Number.isInteger(n) || n < 0) return PROJECT_ENTRY_PAGE;
    return n;
  }

  // One project's counted entries, newest recorded first. countedEntries drops
  // a server rejection; visibleEntries then keeps rows this user may already
  // see. Fields are an allowlist: type, amount, ledger date, recorder, party,
  // and reversal status. No contractAmount, profit, totals, or another person's
  // client-payment amount. reads is always 0. Pass the IndexedDB/memory cache.
  // This does not query Firestore.
  /**
   * @param {LedgerUser | null | undefined} user
   * @param {string} projectId
   * @param {LedgerViewCtx} [ctx]
   * @param {PageOpts | null | undefined} [opts]
   * @returns {{ rows: ProjectListRow[], total: number, reads: number } | null}
   */
  function projectEntryList(user, projectId, ctx = {}, opts) {
    if (!user || user.active !== true || (user.role !== 'owner' && user.role !== 'site')) return null;
    const projects = ctx.projects || [];
    const policy = ctx.policy || DEFAULT_POLICY;
    const project = visibleProjects(user, projects, policy).find(p => p && p.id === projectId);
    if (!project) return null;
    const visible = visibleEntries(user, countedEntries(ctx.entries, ctx.syncErrors), projects, policy)
      .filter(e => e && e.projectId === project.id)
      .sort(byNewest);
    const reversed = new Set();
    for (const e of visible) if (e.isReversal && e.reversesEntryId) reversed.add(e.reversesEntryId);
    const rows = visible.slice(0, pageLimit(opts)).map(entry => {
      const type = ENTRY_TYPES[/** @type {string} */ (entry.entryType)];
      const label = Object.hasOwn(ENTRY_TYPES, /** @type {string} */ (entry.entryType)) ? type.label : '—';
      const reversalStatus = entry.isReversal ? 'قيد عكسي' : (reversed.has(entry.id) ? 'معكوس' : '');
      return {
        id: entry.id,
        type: entry.isReversal ? ('تصحيح (قيد عكسي) · ' + label) : label,
        amount: fmt(/** @type {number} */ (entry.amount) * effect(entry)) + ' د.ع',
        entryDate: /** @type {string} */ (entry.entryDate || '—'),
        recorder: displayRecorder(entry),
        party: entry.partyName ? entry.partyName : '—',
        reversalStatus,
      };
    });
    return { rows, total: visible.length, reads: 0 };
  }

  const ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
  const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
  const STALE_MS = 10 * 60 * 1000;

  /**
   * @param {string} foremanId
   * @param {readonly ForemanMove[] | null | undefined} moves
   * @param {readonly LedgerEntry[] | null | undefined} entries
   * @param {Record<string, unknown> | null | undefined} [errors]
   * @returns {ForemanFigures}
   */
  function foremanBalance(foremanId, moves, entries, errors) {
    const err = errors || {};
    /** @param {{ id?: string } | null | undefined} row */
    const live = row => !!(row && row.id && !(Object.hasOwn(err, row.id) && err[row.id]));
    let held = 0;
    for (const m of moves || []) {
      if (!live(m) || m.foremanId !== foremanId || typeof m.amount !== 'number' || !Number.isFinite(m.amount)) continue;
      const signed = m.amount * moveSign(m);
      if (m.kind === 'advance' || m.kind === 'settle') held += signed;
      else if (m.kind === 'return') held -= signed;
    }
    for (const e of entries || []) {
      if (!live(e) || e.foremanId !== foremanId || e.direction !== 'expense') continue;
      if (typeof e.amount !== 'number' || !Number.isFinite(e.amount)) continue;
      held -= e.amount * effect(e);
    }
    const remaining = held > 0 ? held : 0;
    const owedToForeman = held < 0 ? -held : 0;
    const state = held > 0 ? 'holding' : held < 0 ? 'owed' : 'settled';
    return { held, remaining, owedToForeman, state };
  }

  /**
   * @param {{ id?: string, foremanId?: string, kind?: string, amount?: number, date?: string, note?: string, isReversal?: boolean, reversesMoveId?: string, reversalReason?: unknown, createdBy?: string }} move
   * @param {{ user?: LedgerUser | null, moves?: readonly ForemanMove[] | null, foremen?: readonly Foreman[] | null }} ctx
   * @returns {string[]}
   */
  function validateForemanMove(move, ctx) {
    const user = ctx && ctx.user;
    const moves = (ctx && ctx.moves) || [];
    const people = (ctx && ctx.foremen) || [];
    const errs = [];
    if (!user || user.role !== 'owner' || user.active !== true) errs.push('مستخدم غير مسموح');
    if (!move.id || !ID_RE.test(move.id)) errs.push('id غير صالح');
    if (moves.some(m => m && m.id === move.id)) errs.push('الحركة مكررة');
    if (!people.some(f => f && f.id === move.foremanId)) errs.push('الخلفة غير موجود');
    if (move.kind !== 'advance' && move.kind !== 'settle' && move.kind !== 'return') errs.push('نوع الحركة غير صالح');
    if (typeof move.amount === 'number' && move.amount > MAX_AMOUNT_IQD) errs.push(AMOUNT_LIMIT_MSG);
    else if (!isPosInt(move.amount)) errs.push(AMOUNT_MSG);
    if (!DATE_RE.test(move.date == null ? '' : String(move.date))) errs.push('date بصيغة YYYY-MM-DD');
    if (move.note != null && (typeof move.note !== 'string' || move.note.length > 200)) errs.push('الملاحظة غير صالحة');
    if (user && move.createdBy !== user.uid) errs.push('createdBy يجب أن يساوي المستخدم');
    if (move.isReversal === true) {
      if (move.id !== 'rev_' + move.reversesMoveId) errs.push('معرّف قيد العكس يجب أن يكون rev_<id الأصلي>');
      const orig = moves.find(m => m && m.id === move.reversesMoveId);
      if (!orig) errs.push('الحركة الأصلية غير موجودة');
      else {
        if (orig.isReversal) errs.push('لا يُعكس قيد عكس');
        if (moves.some(m => m && m.isReversal && m.reversesMoveId === orig.id)) errs.push('الحركة معكوسة مسبقاً');
        if (orig.foremanId !== move.foremanId) errs.push('قيد العكس يجب أن ينسخ الخلفة');
        if (orig.kind !== move.kind) errs.push('قيد العكس يجب أن ينسخ النوع');
        if (orig.amount !== move.amount) errs.push('قيد العكس يجب أن ينسخ المبلغ');
      }
      if (!move.reversalReason) errs.push('سبب التصحيح مطلوب');
    } else {
      if (move.isReversal !== false) errs.push('isReversal مطلوب');
      if (move.id && move.id.indexOf('rev_') === 0) errs.push('حركة عادية لا تبدأ بـ rev_');
      if ('reversesMoveId' in move || 'reversalReason' in move) errs.push('حقول العكس فقط لقيد العكس');
    }
    return errs;
  }

  /**
   * @param {ForemanMove} orig
   * @param {{ user: LedgerUser, reason: string, now: number, deviceId: string, date: string }} ctx
   * @returns {ForemanMove}
   */
  function foremanMoveReversal(orig, { user, reason, now, deviceId, date }) {
    return {
      id: 'rev_' + orig.id, foremanId: orig.foremanId, kind: orig.kind, amount: orig.amount, date,
      note: '', isReversal: true, reversesMoveId: orig.id, reversalReason: reason,
      createdAtDevice: now, createdAtServer: null, createdBy: user.uid, deviceId, docType: 'foremanMove',
    };
  }

  /**
   * @param {string} foremanId
   * @param {{ outbox?: readonly string[] | null, moves?: readonly ForemanMove[] | null, entries?: readonly LedgerEntry[] | null, lastSyncMs?: number | null, nowMs: number, watermark?: unknown }} opts
   * @returns {SettleGuard}
   */
  function settleGuard(foremanId, opts) {
    const nowMs = opts && opts.nowMs;
    if (typeof nowMs !== 'number' || !Number.isFinite(nowMs)) throw new Error('nowMs');
    const outbox = (opts && opts.outbox) || [];
    const moves = (opts && opts.moves) || [];
    const entries = (opts && opts.entries) || [];
    const lastSyncMs = opts && typeof opts.lastSyncMs === 'number' ? opts.lastSyncMs : 0;
    /** @type {string[]} */
    const pendingIds = [];
    for (const id of outbox) {
      const move = moves.some(m => m && m.id === id && m.foremanId === foremanId);
      const entry = entries.some(e => e && e.id === id && e.foremanId === foremanId);
      if (move || entry) pendingIds.push(id);
    }
    const stale = pendingIds.length > 0 || lastSyncMs === 0 || nowMs - lastSyncMs > STALE_MS;
    return { stale, pendingIds, lastSync: lastSyncMs > 0 ? lastSyncMs : null };
  }

  const DELETE_UNCHECKED = 'لا يمكن الحذف: تعذر التحقق من مصاريف العهدة.';

  /**
   * @param {string} projectId
   * @param {readonly LedgerEntry[] | null | undefined} entries
   * @param {readonly Foreman[] | null | undefined} foremen
   * @param {Record<string, unknown> | null | undefined} errors
   */
  function foremanDeleteBlock(projectId, entries, foremen, errors) {
    const names = [];
    const counted = countedEntries(entries || [], errors || {});
    for (const row of counted) {
      if (!row || row.projectId !== projectId || !row.foremanId) continue;
      const person = (foremen || []).find(item => item && item.id === row.foremanId);
      const name = person && person.name ? person.name : String(row.foremanId);
      if (names.indexOf(name) < 0) names.push(name);
    }
    if (!names.length) return '';
    return 'لا يمكن الحذف: فيه مصاريف عهدة لـ ' + names.join('، ') + '. سوِّ العهدة أو أرشف المشروع';
  }

  const FOREMAN_CUSTODY_COLS = [
    'رقم الخلفة', 'اسم الخلفة', 'نوع الصف', 'النوع', 'الرقم', 'التاريخ', 'رقم المشروع', 'اسم المشروع',
    'المبلغ', 'المبلغ بإشارته', 'أثر العهدة', 'الملاحظة', 'قيد عكسي', 'رقم المعكوس', 'سبب التصحيح',
    'أدخله', 'وقت الجهاز', 'رقم الجهاز',
  ];
  const FOREMAN_SUMMARY_BASE = [
    'رقم الخلفة', 'اسم الخلفة', 'السلف', 'التسديد', 'مجموع المصروف', 'الاستلام (المُرجَع)', 'المتبقي معه', 'مستحق للخلفة',
  ];
  const FOREMAN_SUMMARY_COLS = RETURNS_ON ? FOREMAN_SUMMARY_BASE.concat(['نقد مرتجع مستلم']) : FOREMAN_SUMMARY_BASE;
  /** @type {Readonly<Record<'advance' | 'settle' | 'return', string>>} */
  const MOVE_KIND_LABEL = { advance: 'سلفة', settle: 'تسديد', return: 'استلام' };
  const CUSTODY_ROW_MOVE = 'حركة';
  const CUSTODY_ROW_EXPENSE = 'مصروف من عهدة';
  const CUSTODY_YES = 'نعم';
  const CUSTODY_NO = 'لا';

  /**
   * @param {unknown} value
   * @returns {string}
   */
  function westernDigits(value) {
    const raw = value == null ? '' : String(value);
    return raw
      .replace(/[\u0660-\u0669]/g, digit => String(digit.charCodeAt(0) - 0x0660))
      .replace(/[\u06F0-\u06F9]/g, digit => String(digit.charCodeAt(0) - 0x06F0));
  }

  /** @param {unknown} value */
  function custodyCell(value) {
    return csvCell(westernDigits(value));
  }

  /** @param {unknown} value */
  function plainText(value) {
    return value == null ? '' : String(value);
  }

  /**
   * @param {unknown} amount
   * @param {number} effectSign
   * @param {number} sign
   */
  function custodyMoney(amount, effectSign, sign) {
    if (typeof amount !== 'number' || !Number.isFinite(amount)) {
      return { amount: '', signedAmount: '', custodyEffect: '', signed: /** @type {number | null} */ (null) };
    }
    const signed = amount * sign;
    return {
      amount: String(amount),
      signedAmount: String(signed),
      custodyEffect: effectSign === 0 ? '' : String(effectSign * signed),
      signed,
    };
  }

  /**
   * @typedef {{
   *   foremanId: string,
   *   foremanName: string,
   *   rowType: string,
   *   kind: string,
   *   bucket: string,
   *   id: string,
   *   date: string,
   *   projectId: string,
   *   projectName: string,
   *   amount: string,
   *   signedAmount: string,
   *   custodyEffect: string,
   *   note: string,
   *   isReversal: string,
   *   reversesId: string,
   *   reversalReason: string,
   *   createdBy: string,
   *   createdAtDevice: string,
   *   deviceId: string,
   *   sortDevice: number,
   *   signed: number | null,
   * }} CustodyRow
   */

  /**
   * @param {readonly Foreman[] | null | undefined} foremen
   * @param {readonly ForemanMove[] | null | undefined} moves
   * @param {readonly LedgerEntry[] | null | undefined} entries
   * @param {readonly LedgerProject[] | null | undefined} projects
   * @param {Record<string, unknown> | null | undefined} [errors]
   * @returns {CustodyRow[]}
   */
  function foremanCustodyRows(foremen, moves, entries, projects, errors) {
    const err = errors || {};
    /** @param {{ id?: string } | null | undefined} row */
    const live = row => !!(row && row.id && !(Object.hasOwn(err, row.id) && err[row.id]));
    /** @type {Map<string, string>} */
    const foremanNames = new Map();
    /** @type {string[]} */
    const listedIds = [];
    for (const person of foremen || []) {
      if (!person || typeof person.id !== 'string' || !person.id || foremanNames.has(person.id)) continue;
      foremanNames.set(person.id, typeof person.name === 'string' ? person.name : '');
      listedIds.push(person.id);
    }
    /** @type {Map<string, string>} */
    const projectNames = new Map();
    for (const project of projects || []) {
      if (!project || typeof project.id !== 'string' || !project.id || projectNames.has(project.id)) continue;
      projectNames.set(project.id, typeof project.name === 'string' ? project.name : '');
    }
    /** @type {CustodyRow[]} */
    const rows = [];
    for (const move of moves || []) {
      if (!live(move) || typeof move.foremanId !== 'string' || !move.foremanId) continue;
      const bucket = move.kind === 'advance' || move.kind === 'settle' || move.kind === 'return' ? move.kind : '';
      const effectSign = bucket === 'return' ? -1 : bucket ? 1 : 0;
      const money = custodyMoney(move.amount, effectSign, moveSign(move));
      const device = move.createdAtDevice;
      rows.push({
        foremanId: move.foremanId,
        foremanName: foremanNames.has(move.foremanId) ? /** @type {string} */ (foremanNames.get(move.foremanId)) : '',
        rowType: CUSTODY_ROW_MOVE,
        kind: bucket ? MOVE_KIND_LABEL[bucket] : '',
        bucket,
        id: plainText(move.id),
        date: plainText(move.date),
        projectId: '',
        projectName: '',
        amount: money.amount,
        signedAmount: money.signedAmount,
        custodyEffect: money.custodyEffect,
        note: plainText(move.note),
        isReversal: move.isReversal === true ? CUSTODY_YES : CUSTODY_NO,
        reversesId: plainText(move.reversesMoveId),
        reversalReason: plainText(move.reversalReason),
        createdBy: plainText(move.createdBy),
        createdAtDevice: plainText(device),
        deviceId: plainText(move.deviceId),
        sortDevice: typeof device === 'number' && Number.isFinite(device) ? device : 0,
        signed: money.signed,
      });
    }
    for (const entry of entries || []) {
      if (!live(entry) || entry.direction !== 'expense' || typeof entry.foremanId !== 'string' || !entry.foremanId) continue;
      const typeInfo = entry.entryType ? ENTRY_TYPES[entry.entryType] : null;
      const money = custodyMoney(entry.amount, -1, effect(entry));
      const projectId = typeof entry.projectId === 'string' ? entry.projectId : '';
      const device = entry.createdAtDevice;
      rows.push({
        foremanId: entry.foremanId,
        foremanName: foremanNames.has(entry.foremanId) ? /** @type {string} */ (foremanNames.get(entry.foremanId)) : '',
        rowType: CUSTODY_ROW_EXPENSE,
        kind: typeInfo ? typeInfo.label : '',
        bucket: RETURNS_ON && entry.entryType === 'materialReturn' ? 'returnCash' : 'expense',
        id: plainText(entry.id),
        date: plainText(entry.entryDate),
        projectId,
        projectName: projectId && projectNames.has(projectId) ? /** @type {string} */ (projectNames.get(projectId)) : '',
        amount: money.amount,
        signedAmount: money.signedAmount,
        custodyEffect: money.custodyEffect,
        note: plainText(entry.description),
        isReversal: entry.isReversal === true ? CUSTODY_YES : CUSTODY_NO,
        reversesId: plainText(entry.reversesEntryId),
        reversalReason: plainText(entry.reversalReason),
        createdBy: plainText(entry.createdBy),
        createdAtDevice: plainText(device),
        deviceId: plainText(entry.deviceId),
        sortDevice: typeof device === 'number' && Number.isFinite(device) ? device : 0,
        signed: money.signed,
      });
    }
    /** @type {Map<string, number>} */
    const order = new Map();
    listedIds.forEach((id, index) => order.set(id, index));
    /** @type {string[]} */
    const unknown = [];
    const seenUnknown = new Set();
    for (const row of rows) {
      if (order.has(row.foremanId) || seenUnknown.has(row.foremanId)) continue;
      seenUnknown.add(row.foremanId);
      unknown.push(row.foremanId);
    }
    unknown.sort();
    unknown.forEach((id, index) => order.set(id, listedIds.length + index));
    rows.sort((a, b) => {
      const left = order.get(a.foremanId) || 0;
      const right = order.get(b.foremanId) || 0;
      if (left !== right) return left - right;
      if (a.date < b.date) return -1;
      if (a.date > b.date) return 1;
      if (a.sortDevice !== b.sortDevice) return a.sortDevice - b.sortDevice;
      if (a.id < b.id) return -1;
      if (a.id > b.id) return 1;
      return 0;
    });
    return rows;
  }

  /**
   * @param {CustodyRow} row
   * @returns {string}
   */
  function custodyLine(row) {
    return [
      row.foremanId, row.foremanName, row.rowType, row.kind, row.id, row.date, row.projectId, row.projectName,
      row.amount, row.signedAmount, row.custodyEffect, row.note, row.isReversal, row.reversesId, row.reversalReason,
      row.createdBy, row.createdAtDevice, row.deviceId,
    ].map(cell => custodyCell(cell)).join(',');
  }

  /**
   * @param {readonly string[]} header
   * @param {readonly string[]} lines
   */
  function csvDocument(header, lines) {
    return '\uFEFF' + [header.join(',')].concat(lines).join('\r\n') + '\r\n';
  }

  /**
   * @param {readonly Foreman[] | null | undefined} foremen
   * @param {readonly ForemanMove[] | null | undefined} moves
   * @param {readonly LedgerEntry[] | null | undefined} entries
   * @param {readonly LedgerProject[] | null | undefined} projects
   * @param {Record<string, unknown> | null | undefined} [errors]
   */
  function foremanCustodyToCSV(foremen, moves, entries, projects, errors) {
    const rows = foremanCustodyRows(foremen, moves, entries, projects, errors);
    return csvDocument(FOREMAN_CUSTODY_COLS, rows.map(custodyLine));
  }

  /**
   * @param {readonly Foreman[] | null | undefined} foremen
   * @param {string} id
   */
  function listedForemanName(foremen, id) {
    for (const person of foremen || []) {
      if (person && person.id === id) return typeof person.name === 'string' ? person.name : '';
    }
    return '';
  }

  /**
   * @param {readonly Foreman[] | null | undefined} foremen
   * @param {readonly ForemanMove[] | null | undefined} moves
   * @param {readonly LedgerEntry[] | null | undefined} entries
   * @param {Record<string, unknown> | null | undefined} [errors]
   */
  function foremanSummaryToCSV(foremen, moves, entries, errors) {
    const rows = foremanCustodyRows(foremen, moves, entries, null, errors);
    /** @type {string[]} */
    const ids = [];
    const seen = new Set();
    for (const person of foremen || []) {
      if (!person || typeof person.id !== 'string' || !person.id || seen.has(person.id)) continue;
      seen.add(person.id);
      ids.push(person.id);
    }
    /** @type {string[]} */
    const extra = [];
    for (const row of rows) {
      if (seen.has(row.foremanId)) continue;
      seen.add(row.foremanId);
      extra.push(row.foremanId);
    }
    extra.sort();
    const lines = ids.concat(extra).map(id => {
      const mine = rows.filter(row => row.foremanId === id);
      const add = (/** @type {string} */ bucket) => mine.reduce((total, row) => {
        if (row.bucket !== bucket || row.signed == null) return total;
        return total + row.signed;
      }, 0);
      const fig = foremanBalance(id, moves, entries, errors);
      /** @type {ForemanExportSummary} */
      const summary = {
        foremanId: id,
        foremanName: mine.length ? mine[0].foremanName : listedForemanName(foremen, id),
        advances: add('advance'),
        settled: add('settle'),
        spent: add('expense'),
        returned: add('return'),
        remaining: fig.remaining,
        owedToForeman: fig.owedToForeman,
        returnCash: RETURNS_ON ? -add('returnCash') : 0,
      };
      /** @type {unknown[]} */
      const cells = [
        summary.foremanId, summary.foremanName, summary.advances, summary.settled, summary.spent,
        summary.returned, summary.remaining, summary.owedToForeman,
      ];
      if (RETURNS_ON) cells.push(summary.returnCash);
      return cells.map(cell => custodyCell(cell)).join(',');
    });
    return csvDocument(FOREMAN_SUMMARY_COLS, lines);
  }

  /**
   * @param {unknown} check
   * @param {string} projectId
   * @param {readonly LedgerEntry[] | null | undefined} entries
   * @param {readonly Foreman[] | null | undefined} foremen
   * @param {Record<string, unknown> | null | undefined} errors
   */
  function guardedForemanDelete(check, projectId, entries, foremen, errors) {
    if (typeof check !== 'function') return DELETE_UNCHECKED;
    try {
      const msg = check(projectId, entries, foremen, errors);
      return typeof msg === 'string' ? msg : DELETE_UNCHECKED;
    } catch {
      return DELETE_UNCHECKED;
    }
  }

  const PERSON_DELETE_UNCHECKED = 'لا يمكن الحذف: تعذر التحقق من رصيد الشخص.';

  /**
   * @param {number} amount
   */
  function personDeleteAmount(amount) {
    return fmt(amount);
  }

  /**
   * @param {string} name
   * @param {number} amount
   * @param {string} word
   */
  function personDeleteSentence(name, amount, word) {
    return 'لا يمكن الحذف: رصيد ' + name + ' في هذا المشروع ليس صفراً (' + word + ' ' + personDeleteAmount(amount) + ' د.ع). سوِّ الحساب أو أرشف المشروع';
  }

  /**
   * @param {string} projectId
   * @param {readonly FoldDoc[] | null | undefined} docs
   * @param {readonly { id?: string, name?: string }[] | null | undefined} parties
   * @param {Record<string, unknown> | null | undefined} syncErrors
   * @param {((docs: readonly FoldDoc[], filter: BalanceFilter) => { net: number }) | null | undefined} balancesFn
   * @returns {string}
   * The missing-function check runs before the person walk.
   * A missing balancesFn returns the unchecked sentence even when no person has a row.
   * The whole body is in one try. A non-array docs or parties returns the unchecked sentence.
   * net must pass Number.isFinite. NaN and Infinity are the unchecked sentence.
   * A project row whose partyId is missing from parties, or whose name is empty, is the unchecked sentence.
   * '' when every named person with a row on projectId has net 0.
   * String 87 when net is above 0. The amount is net.
   * String 86 when net is below 0. The amount is -net.
   * Does not read Accounts.
   */
  function personProjectDeleteBlock(projectId, docs, parties, syncErrors, balancesFn) {
    if (typeof balancesFn !== 'function') return PERSON_DELETE_UNCHECKED;
    try {
      if (!Array.isArray(docs) || !Array.isArray(parties)) return PERSON_DELETE_UNCHECKED;
      const errors = syncErrors && typeof syncErrors === 'object' ? syncErrors : {};
      /** @type {string[]} */
      const seen = [];
      for (const doc of docs) {
        if (!doc || doc.projectId !== projectId || typeof doc.partyId !== 'string' || doc.partyId.length === 0) continue;
        if (seen.indexOf(doc.partyId) < 0) seen.push(doc.partyId);
      }
      for (const partyId of seen) {
        const person = parties.find(item => item && item.id === partyId);
        const name = person && typeof person.name === 'string' ? person.name.trim() : '';
        if (!name) return PERSON_DELETE_UNCHECKED;
        const balance = balancesFn(docs, { partyId, projectId, syncErrors: errors });
        const net = balance && balance.net;
        if (typeof net !== 'number' || !Number.isFinite(net)) return PERSON_DELETE_UNCHECKED;
        if (net > 0) return personDeleteSentence(name, net, 'مستحق له');
        if (net < 0) return personDeleteSentence(name, -net, 'مستحق عليه');
      }
      return '';
    } catch {
      return PERSON_DELETE_UNCHECKED;
    }
  }

  /** @type {Readonly<Record<string, string>>} */
  const RETURN_ERROR_TEXT = Object.freeze({
    RETURN_OWNER_ONLY: 'مرتجع المواد للمالك فقط',
    RETURN_LINK_REQUIRED: 'قيد الشراء مطلوب',
    RETURN_ORIGINAL_NOT_FOUND: 'قيد الشراء غير موجود',
    RETURN_ORIGINAL_NOT_MATERIALS: 'المرتجع من قيد مواد فقط',
    RETURN_ORIGINAL_REVERSED: 'الشراء معكوس مسبقاً',
    RETURN_PROJECT_MISMATCH: 'المشروع لا يطابق الشراء',
    RETURN_OVER_CAP: 'مجموع المرتجعات أكبر من قيمة الشراء',
    RETURN_DATE_BEFORE_PURCHASE: 'تاريخ المرتجع لا يكون قبل الشراء',
    RETURN_REASON_REQUIRED: 'سبب المرتجع مطلوب',
    RETURN_REASON_TOO_LONG: 'سبب المرتجع أطول من 500 حرف',
    RETURN_QTY_INVALID: 'الكمية يجب أن تكون رقماً صحيحاً موجباً',
    RETURN_DEST_INVALID: 'جهة الاسترداد غير صالحة',
    RETURN_FOREMAN_REQUIRED: 'اختر خلفة لاستلام النقد',
    RETURN_FOREMAN_FORBIDDEN: 'معرّف الخلفة فقط عند الاسترداد نقداً للخلفة',
    RETURN_VENDOR_NAME_REQUIRED: 'رصيد البائع يحتاج اسم بائع على الشراء',
    RETURN_VENDOR_NAME_MISMATCH: 'اسم البائع لا يطابق الشراء',
    RETURN_FIELDS_ON_OTHER_TYPE: 'حقول المرتجع فقط لقيد المرتجع',
    PURCHASE_HAS_LIVE_RETURN: 'لا يمكن عكس هذا الشراء: له مرتجع. اعكس المرتجع أولاً',
    REVERSAL_RETURN_FIELD_MISMATCH: 'قيد العكس يجب أن ينسخ حقول المرتجع',
  });

  /**
   * Own-key lookup. Any other string, including the existing Arabic messages, passes through.
   * @param {string} code
   * @returns {string}
   */
  function errorText(code) {
    if (typeof code === 'string' && Object.hasOwn(RETURN_ERROR_TEXT, code)) return RETURN_ERROR_TEXT[code];
    return typeof code === 'string' ? code : '';
  }

  /**
   * @param {readonly string[] | null | undefined} codes
   * @returns {string}
   */
  function errorMessage(codes) {
    if (!codes || !codes.length) return '';
    return codes.map(code => errorText(code)).join('؛ ');
  }

  /** @type {Readonly<Record<'owner' | 'foreman' | 'vendorCredit', string>>} */
  const REFUND_LABEL = Object.freeze({
    owner: 'نقداً للمالك',
    foreman: 'نقداً للخلفة',
    vendorCredit: 'رصيد لنا عند البائع',
  });

  /**
   * @param {unknown} dest
   * @returns {string}
   */
  function refundLabel(dest) {
    if (typeof dest === 'string' && Object.hasOwn(REFUND_LABEL, dest)) return REFUND_LABEL[/** @type {'owner' | 'foreman' | 'vendorCredit'} */ (dest)];
    return '';
  }

  /**
   * Empty input omits the field. A safe integer string becomes a number. Anything else is NaN.
   * @param {unknown} raw
   * @returns {number | undefined}
   */
  function parseReturnQty(raw) {
    if (raw == null) return undefined;
    const text = String(raw).trim();
    if (text === '') return undefined;
    const digits = westernDigits(text);
    if (/^\d+$/.test(digits)) return Number(digits);
    return NaN;
  }

  /**
   * @param {LedgerEntry | null | undefined} purchase
   * @param {readonly LedgerProject[] | null | undefined} projects
   * @returns {boolean}
   */
  function returnProjectOpen(purchase, projects) {
    if (!purchase || typeof purchase.projectId !== 'string' || !purchase.projectId) return false;
    const project = (projects || []).find(row => row && row.id === purchase.projectId);
    return !!(project && project.status === 'active');
  }

  /**
   * @param {string | undefined} id
   * @param {Record<string, unknown> | null | undefined} errors
   * @returns {boolean}
   */
  function idRefused(id, errors) {
    const err = errors || {};
    return typeof id === 'string' && id !== '' && Object.hasOwn(err, id) && !!err[id];
  }

  /**
   * @param {LedgerUser | null | undefined} user
   * @param {LedgerEntry | null | undefined} purchase
   * @param {readonly LedgerEntry[] | null | undefined} entries
   * @param {Record<string, unknown> | null | undefined} errors
   * @param {readonly LedgerProject[] | null | undefined} projects
   * @returns {boolean}
   */
  function canRecordReturn(user, purchase, entries, errors, projects) {
    if (!RETURNS_ON) return false;
    if (!user || user.role !== 'owner' || user.active !== true) return false;
    if (!purchase || purchase.entryType !== 'materials' || purchase.isReversal === true || purchase.direction !== 'expense') return false;
    if (typeof purchase.id !== 'string' || !purchase.id || idRefused(purchase.id, errors)) return false;
    if (countedEntries(entries, errors).some(row => row.isReversal === true && row.reversesEntryId === purchase.id)) return false;
    if (!returnProjectOpen(purchase, projects)) return false;
    if (returnableLeft(purchase, entries, errors) <= 0) return false;
    return true;
  }

  /**
   * @param {LedgerEntry | null | undefined} orig
   * @param {readonly LedgerEntry[] | null | undefined} entries
   * @param {Record<string, unknown> | null | undefined} errors
   * @returns {boolean}
   */
  function returnBlocksReversal(orig, entries, errors) {
    if (!orig || typeof orig.id !== 'string' || !orig.id) return false;
    return orig.entryType === 'materials' && liveReturnsOf(orig.id, entries, errors).length > 0;
  }

  /**
   * @typedef {{ kind: 'foreman', receiverId: string, returnIds: string[] } | { kind: 'owner', returnIds: string[] }} ForemanReturnNote
   */

  /**
   * @param {string} foremanId
   * @param {readonly LedgerEntry[] | null | undefined} entries
   * @param {Record<string, unknown> | null | undefined} errors
   * @returns {ForemanReturnNote[]}
   */
  function foremanReturnNotes(foremanId, entries, errors) {
    if (typeof foremanId !== 'string' || foremanId === '') return [];
    /** @type {Map<string, LedgerEntry>} */
    const byId = new Map();
    for (const row of entries || []) {
      if (row && typeof row.id === 'string' && row.id && !byId.has(row.id)) byId.set(row.id, row);
    }
    /** @type {ForemanReturnNote[]} */
    const notes = [];
    /** @type {Map<string, { kind: 'foreman', receiverId: string, returnIds: string[] }>} */
    const byReceiver = new Map();
    /** @type {{ kind: 'owner', returnIds: string[] } | null} */
    let ownerNote = null;
    for (const row of liveReturnRows(entries, errors)) {
      const purchaseId = row.returnsEntryId;
      if (typeof purchaseId !== 'string' || !byId.has(purchaseId)) continue;
      const purchase = byId.get(purchaseId);
      if (!purchase || purchase.foremanId !== foremanId) continue;
      const id = /** @type {string} */ (row.id);
      if (row.refundTo === 'owner') {
        if (!ownerNote) {
          ownerNote = { kind: 'owner', returnIds: [] };
          notes.push(ownerNote);
        }
        ownerNote.returnIds.push(id);
        continue;
      }
      if (row.refundTo !== 'foreman' || typeof row.foremanId !== 'string' || row.foremanId === '' || row.foremanId === foremanId) continue;
      let item = byReceiver.get(row.foremanId);
      if (!item) {
        item = { kind: 'foreman', receiverId: row.foremanId, returnIds: [] };
        byReceiver.set(row.foremanId, item);
        notes.push(item);
      }
      item.returnIds.push(id);
    }
    return notes;
  }

  /**
   * @param {readonly Foreman[] | null | undefined} foremen
   * @param {string} id
   * @returns {string}
   */
  function listedRefundName(foremen, id) {
    for (const person of foremen || []) {
      if (!person || person.id !== id) continue;
      return typeof person.name === 'string' && person.name !== '' ? person.name : '';
    }
    return '';
  }

  /**
   * @param {LedgerEntry} entry
   * @param {readonly Foreman[] | null | undefined} foremen
   * @returns {string}
   */
  function refundCell(entry, foremen) {
    if (!entry || entry.entryType !== 'materialReturn') return '';
    const label = refundLabel(entry.refundTo);
    if (entry.refundTo !== 'foreman' || typeof entry.foremanId !== 'string' || entry.foremanId === '') return label;
    const name = listedRefundName(foremen, entry.foremanId);
    return label + ' (' + (name || entry.foremanId) + ')';
  }

  /**
   * @param {LedgerEntry} entry
   * @param {readonly LedgerEntry[] | null | undefined} entries
   * @returns {string}
   */
  function returnRefCell(entry, entries) {
    if (!entry || entry.entryType !== 'materialReturn') return '';
    const purchaseId = typeof entry.returnsEntryId === 'string' ? entry.returnsEntryId : '';
    if (!purchaseId) return '';
    const purchase = (entries || []).find(row => row && row.id === purchaseId);
    if (!purchase) return purchaseId;
    /** @type {string[]} */
    const parts = [];
    const date = typeof purchase.entryDate === 'string' ? purchase.entryDate.trim() : '';
    const vendor = typeof purchase.partyName === 'string' ? purchase.partyName.trim() : '';
    const amount = typeof purchase.amount === 'number' && Number.isFinite(purchase.amount) ? String(purchase.amount) : '';
    if (date) parts.push(date);
    if (vendor) parts.push(vendor);
    if (amount) parts.push(amount);
    const id = typeof purchase.id === 'string' && purchase.id ? purchase.id : purchaseId;
    parts.push(id.slice(0, 8));
    return parts.join(' · ');
  }

  /**
   * Flag off: the old net over every row, and cashBack 0. Flag on: real expenses and cash received.
   * @param {Iterable<LedgerEntry>} rows
   * @returns {{ spent: number, cashBack: number }}
   */
  function custodySplit(rows) {
    let net = 0;
    let spent = 0;
    let cashBack = 0;
    for (const row of rows || []) {
      if (!row || typeof row.amount !== 'number' || !Number.isFinite(row.amount)) continue;
      const signed = row.amount * effect(row);
      net += signed;
      if (row.entryType === 'materialReturn') cashBack += -signed;
      else spent += signed;
    }
    if (!RETURNS_ON) return { spent: net, cashBack: 0 };
    return { spent, cashBack };
  }

  return { ENTRY_TYPES, DEFAULT_POLICY, MAX_AMOUNT_IQD, PROJECT_ENTRY_PAGE, effect, moveSign, totals, can, canSeeProject, visibleProjects, projectList, entryProjectChoice, nextProjectStatus, visibleEntries,
    projectSummary, validateEntry, parseAmount, recorderName, displayRecorder, reversalId, createLedger, makeReversal, toCSV, csvCell, baghdadStamp, CSV_COLS, canExportCSV, canCreateProject, countedEntries, fmt, subcontractBalance,
    baghdadTime, entryExportFields, entryToCSV, projectEntryList, foremanBalance, validateForemanMove, foremanMoveReversal, settleGuard, foremanDeleteBlock, guardedForemanDelete, personProjectDeleteBlock,
    rememberedProjectName, deletedProjectEntries, canExportRejected, rejectedLogoutBlocked, rejectedEntriesToCSV, REJECTED_HEADERS,
    FOREMAN_CUSTODY_COLS, FOREMAN_SUMMARY_COLS, foremanCustodyToCSV, foremanSummaryToCSV, westernDigits, APP_VERSION, RETURNS_ON, SUPPLY_ON, makeReturn, returnableLeft, returnForemanDefault, vendorCredit,
    liveReturnsOf, RETURN_ERROR_TEXT, errorText, errorMessage, REFUND_LABEL, refundLabel, parseReturnQty, canRecordReturn, returnBlocksReversal, foremanReturnNotes, refundCell, returnRefCell, custodySplit };
});
