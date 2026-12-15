// Pure material supply figures. No screen and no Firestore.
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else /** @type {Record<string, unknown>} */ (/** @type {unknown} */ (root)).MaterialSupply = api;
})(typeof self !== 'undefined' ? self : /** @type {Window} */ (/** @type {unknown} */ (this)), /** @returns {MaterialSupplyApi} */ function () {
  'use strict';

  // Client-only line (plan r12:412). Measured, not proved. One declaration.
  const ROUND_LINE = 2;
  const MAX_AMOUNT = 10000000000;
  const MAX_QTY = 100000000;

  /**
   * @param {number} n
   * @param {number} min
   * @param {number} max
   */
  function isSafeInt(n, min, max) {
    return typeof n === 'number' && Number.isSafeInteger(n) && n >= min && n <= max;
  }

  /**
   * Mathematical floor of numer/denom. denom is positive.
   * @param {bigint} numer
   * @param {bigint} denom
   */
  function floorDiv(numer, denom) {
    const q = numer / denom;
    if (numer >= 0n || numer % denom === 0n) return q;
    return q - 1n;
  }

  /**
   * Round-half-up of c * value / qty on integers.
   * @param {number} c
   * @param {number} value
   * @param {number} qty
   * @returns {number | null}
   */
  function halfUp(c, value, qty) {
    if (c === qty) return value;
    if (!Number.isSafeInteger(c) || !Number.isSafeInteger(value) || !Number.isSafeInteger(qty) || qty < 1 || c < 0) {
      return null;
    }
    const numer = 2n * BigInt(c) * BigInt(value) + BigInt(qty);
    const denom = 2n * BigInt(qty);
    return Number(floorDiv(numer, denom));
  }

  /**
   * @param {object | null | undefined} purchase
   * @returns {PurchaseBasis}
   */
  function purchaseBasis(purchase) {
    const row = /** @type {{ entryType?: string, isReversal?: boolean, qty?: number, amount?: number } | null | undefined} */ (
      purchase
    );
    if (!row || row.entryType !== 'materials' || row.isReversal === true) {
      return { A0: 0, N0: 0, errors: ['notPurchase'] };
    }
    /** @type {string[]} */
    const errors = [];
    if (!isSafeInt(/** @type {number} */ (row.qty), 1, MAX_QTY)) errors.push('noQty');
    if (!isSafeInt(/** @type {number} */ (row.amount), 0, MAX_AMOUNT)) errors.push('amount');
    if (errors.length) return { A0: 0, N0: 0, errors };
    return { A0: /** @type {number} */ (row.amount), N0: /** @type {number} */ (row.qty), errors: [] };
  }

  /**
   * One left for a purchase. Null when the left check does not apply:
   * no purchase, no usable quantity, or a reversed purchase.
   * moneyLeft uses stored line amounts. unitPrice is a display hint only.
   * @param {{ purchase?: object | null, purchases?: readonly object[] | null, moves?: readonly MaterialMove[] | null, syncErrors?: Readonly<Record<string, unknown>> | null } | null | undefined} input
   * @returns {PurchaseLeft | null}
   */
  function purchaseLeft(input) {
    if (!input) return null;
    const purchase = input.purchase;
    const purchases = input.purchases;
    const moves = input.moves;
    const syncErrors = input.syncErrors;
    if (!purchase || !purchaseHasQty(purchase) || purchaseIsReversed(purchase, purchases)) return null;
    const basis = purchaseBasis(purchase);
    const id = /** @type {{ id?: unknown }} */ (purchase).id;
    const purchaseId = typeof id === 'string' ? id : '';
    const live = purchaseLiveQty(purchaseId, moves, syncErrors);
    const vendor = vendorReturnQty(purchaseId, purchases, syncErrors);
    let supplyValue = 0;
    let returnValue = 0;
    let vendorAmount = 0;
    let pending = false;
    for (const row of /** @type {MaterialMove[]} */ (unreversedRows(moves, syncErrors))) {
      if (row.purchaseId !== purchaseId) continue;
      if (row.move !== 'supply' && row.move !== 'return') continue;
      if (typeof row.reversesId === 'string' && row.reversesId) continue;
      if (!isSafeInt(row.qty, 1, MAX_QTY)) continue;
      if (isSafeInt(row.value, 0, MAX_AMOUNT)) {
        if (row.move === 'supply') supplyValue += row.value;
        else returnValue += row.value;
      }
      if (row.createdAtServer === null) pending = true;
    }
    for (const row of unreversedRows(purchases, syncErrors)) {
      const item = /** @type {{ isReversal?: unknown, returnsEntryId?: unknown, entryType?: unknown, amount?: unknown, createdAtServer?: unknown }} */ (row);
      if (item.isReversal === true) continue;
      if (item.returnsEntryId !== purchaseId) continue;
      if (item.entryType !== 'materialReturn') continue;
      if (isSafeInt(/** @type {number} */ (item.amount), 0, MAX_AMOUNT)) vendorAmount += /** @type {number} */ (item.amount);
      if (item.createdAtServer === null) pending = true;
    }
    const moneyLeft = basis.A0 - supplyValue + returnValue - vendorAmount;
    return {
      N0: basis.N0,
      vendor,
      supplied: live.supplied,
      returned: live.returned,
      left: basis.N0 - vendor - live.supplied + live.returned,
      unitPrice: basis.N0 >= 1 ? Math.round(basis.A0 / basis.N0) : null,
      moneyLeft,
      moneyNegative: moneyLeft < 0,
      pending,
    };
  }

  /**
   * H0(x) = round-half-up(x * A0 / N0) = floor((2*x*A0 + N0) / (2*N0)).
   * @param {number} x
   * @param {number} A0
   * @param {number} N0
   * @returns {{ value: number, errors: string[] }}
   */
  function H0(x, A0, N0) {
    if (!isSafeInt(N0, 1, MAX_QTY)) return { value: 0, errors: ['n0'] };
    if (!isSafeInt(A0, 0, MAX_AMOUNT)) return { value: 0, errors: ['a0'] };
    if (!isSafeInt(x, 0, N0)) return { value: 0, errors: ['x'] };
    const numer = 2n * BigInt(x) * BigInt(A0) + BigInt(N0);
    const denom = 2n * BigInt(N0);
    return { value: Number(numer / denom), errors: [] };
  }

  /**
   * @param {number} out
   * @param {number} q
   * @param {number} A0
   * @param {number} N0
   * @returns {{ value: number, errors: string[] }}
   */
  function previewValue(out, q, A0, N0) {
    if (!isSafeInt(q, 1, MAX_QTY)) return { value: 0, errors: ['q'] };
    if (!isSafeInt(out, 0, MAX_QTY)) return { value: 0, errors: ['out'] };
    if (!isSafeInt(N0, 1, MAX_QTY)) return { value: 0, errors: ['n0'] };
    if (out + q > N0) return { value: 0, errors: ['cap'] };
    const hi = H0(out + q, A0, N0);
    const lo = H0(out, A0, N0);
    if (hi.errors.length || lo.errors.length) return { value: 0, errors: hi.errors.concat(lo.errors) };
    return { value: hi.value - lo.value, errors: [] };
  }

  /**
   * @param {number} out
   * @param {number} q
   * @param {number} A0
   * @param {number} N0
   * @returns {{ value: number, errors: string[] }}
   */
  function returnValue(out, q, A0, N0) {
    if (!isSafeInt(q, 1, MAX_QTY)) return { value: 0, errors: ['q'] };
    if (!isSafeInt(out, 0, MAX_QTY)) return { value: 0, errors: ['out'] };
    if (q > out) return { value: 0, errors: ['cap'] };
    const hi = H0(out, A0, N0);
    const lo = H0(out - q, A0, N0);
    if (hi.errors.length || lo.errors.length) return { value: 0, errors: hi.errors.concat(lo.errors) };
    return { value: hi.value - lo.value, errors: [] };
  }

  /**
   * @param {MaterialMove} row
   */
  function moveRank(row) {
    if (row.move === 'supply') return 0;
    if (row.move === 'return') return 1;
    return 2;
  }

  /**
   * Numbers sort first, ascending. A missing value sorts last.
   * @param {number | null | undefined} value
   * @returns {[number, number]}
   */
  function timeKey(value) {
    if (typeof value === 'number' && Number.isFinite(value)) return [0, value];
    return [1, 0];
  }

  /**
   * Key order: civil day, supply before return, server stamp (null last), device stamp (missing last), id.
   * @param {MaterialMove} a
   * @param {MaterialMove} b
   */
  function compareMoves(a, b) {
    const left = a || /** @type {MaterialMove} */ ({});
    const right = b || /** @type {MaterialMove} */ ({});
    const dayA = typeof left.txnDate === 'string' ? left.txnDate : '';
    const dayB = typeof right.txnDate === 'string' ? right.txnDate : '';
    if (dayA < dayB) return -1;
    if (dayA > dayB) return 1;
    const rank = moveRank(left) - moveRank(right);
    if (rank !== 0) return rank;
    const serverA = timeKey(left.createdAtServer);
    const serverB = timeKey(right.createdAtServer);
    if (serverA[0] !== serverB[0]) return serverA[0] - serverB[0];
    if (serverA[1] < serverB[1]) return -1;
    if (serverA[1] > serverB[1]) return 1;
    const deviceA = timeKey(left.createdAtDevice);
    const deviceB = timeKey(right.createdAtDevice);
    if (deviceA[0] !== deviceB[0]) return deviceA[0] - deviceB[0];
    if (deviceA[1] < deviceB[1]) return -1;
    if (deviceA[1] > deviceB[1]) return 1;
    const idA = typeof left.id === 'string' ? left.id : '';
    const idB = typeof right.id === 'string' ? right.id : '';
    if (idA < idB) return -1;
    if (idA > idB) return 1;
    return 0;
  }

  /**
   * @param {readonly MaterialMove[] | null | undefined} rows
   * @param {{ agreementId?: string, unit?: string, asOf?: string, syncErrors?: Readonly<Record<string, unknown>> | null }} [opts]
   * @returns {MaterialMove[]}
   */
  function liveMoves(rows, opts) {
    const list = Array.isArray(rows) ? rows : [];
    const syncErrors = opts && opts.syncErrors && typeof opts.syncErrors === 'object' ? opts.syncErrors : {};
    const agreementId = opts && opts.agreementId;
    const unit = opts && opts.unit;
    const asOf = opts && opts.asOf;
    /** @type {MaterialMove[]} */
    const kept = [];
    for (const row of list) {
      if (!row || typeof row !== 'object') continue;
      if (typeof row.id === 'string' && Object.hasOwn(syncErrors, row.id)) continue;
      kept.push(row);
    }
    /** @type {Set<MaterialMove>} */
    const reversalRows = new Set();
    /** @type {Set<string>} */
    const reversedIds = new Set();
    for (const row of kept) {
      if (typeof row.reversesId === 'string') {
        reversalRows.add(row);
        reversedIds.add(row.reversesId);
      }
    }
    /** @type {MaterialMove[]} */
    const live = [];
    for (const row of kept) {
      if (reversalRows.has(row)) continue;
      if (typeof row.id === 'string' && reversedIds.has(row.id)) continue;
      if (row.agreementId !== agreementId || row.unit !== unit) continue;
      if (typeof asOf === 'string' && typeof row.txnDate === 'string' && row.txnDate > asOf) continue;
      if (row.move !== 'supply' && row.move !== 'return') continue;
      live.push(row);
    }
    return live;
  }

  /**
   * @param {readonly MaterialMove[] | null | undefined} moves
   * @returns {{ lots: SupplyLot[], unplaced: string[], invalid: string[], outByPurchase: Record<string, number>, negativeValueLots: number }}
   */
  function replayQueue(moves) {
    const sorted = Array.isArray(moves) ? moves.slice() : [];
    sorted.sort(compareMoves);
    /** @type {SupplyLot[]} */
    const lots = [];
    /** @type {string[]} */
    const unplaced = [];
    /** @type {string[]} */
    const invalid = [];
    for (const row of sorted) {
      if (!row || typeof row !== 'object') continue;
      const qtyOk = isSafeInt(row.qty, 1, MAX_QTY);
      const valueOk = isSafeInt(row.value, 0, Number.MAX_SAFE_INTEGER);
      if (!qtyOk || !valueOk) {
        if (typeof row.id === 'string') invalid.push(row.id);
        continue;
      }
      if (row.move === 'supply') {
        lots.push({
          id: typeof row.id === 'string' ? row.id : '',
          purchaseId: typeof row.purchaseId === 'string' ? row.purchaseId : '',
          txnDate: typeof row.txnDate === 'string' ? row.txnDate : '',
          qty: row.qty,
          value: row.value,
        });
        continue;
      }
      if (row.move !== 'return') continue;
      const purchaseId = typeof row.purchaseId === 'string' ? row.purchaseId : '';
      let outstanding = 0;
      for (const lot of lots) {
        if (lot.purchaseId === purchaseId) outstanding += lot.qty;
      }
      if (outstanding < row.qty) {
        if (typeof row.id === 'string') unplaced.push(row.id);
        continue;
      }
      let left = row.qty;
      let vleft = row.value;
      for (let i = lots.length - 1; i >= 0 && left > 0; i--) {
        const lot = lots[i];
        if (lot.purchaseId !== purchaseId || lot.qty <= 0) continue;
        const t = Math.min(lot.qty, left);
        let take = t === left ? vleft : lot.value;
        if (take > vleft) take = vleft;
        lot.qty -= t;
        lot.value -= take;
        left -= t;
        vleft -= take;
      }
    }
    /** @type {SupplyLot[]} */
    const kept = [];
    /** @type {Record<string, number>} */
    const outByPurchase = {};
    let negativeValueLots = 0;
    for (const lot of lots) {
      if (lot.qty <= 0) continue;
      if (lot.value < 0) negativeValueLots += 1;
      kept.push(lot);
      outByPurchase[lot.purchaseId] = (outByPurchase[lot.purchaseId] || 0) + lot.qty;
    }
    return { lots: kept, unplaced, invalid, outByPurchase, negativeValueLots };
  }

  /**
   * @returns {AccountsApi | undefined}
   */
  function accountsAtCall() {
    if (typeof module === 'object' && module.exports) return require('./accounts.js');
    const win = /** @type {Window} */ (/** @type {unknown} */ (globalThis));
    return win.Accounts;
  }

  /**
   * @param {readonly FoldDoc[] | null | undefined} txns
   * @param {RowIndex | null | undefined} index
   * @param {{ id?: string, method?: string, unitName?: string, partyId?: string, projectId?: string } | null | undefined} agreement
   * @param {string} [asOf]
   * @returns {number}
   */
  function executedQty(txns, index, agreement, asOf) {
    const Accounts = accountsAtCall();
    if (!Accounts || typeof Accounts.rowCounts !== 'function') {
      throw new Error('MaterialSupply.executedQty needs Accounts');
    }
    if (!agreement || agreement.method !== 'unit') return 0;
    if (!index || !index.byId || !Array.isArray(txns)) return 0;
    let qty = 0;
    for (const doc of txns) {
      if (!doc || doc.purpose !== 'approveLabor') continue;
      if (!Accounts.rowCounts(doc, index)) continue;
      if (typeof doc.targetId !== 'string') continue;
      const body = index.byId[doc.targetId];
      if (!body || body.purpose !== 'laborQty') continue;
      const agreementId = body.agreementId || doc.agreementId || '';
      if (agreementId !== agreement.id) continue;
      const qtyValue = body.qty;
      if (typeof qtyValue !== 'number' || !(qtyValue > 0)) continue;
      if (typeof asOf === 'string' && (typeof doc.txnDate !== 'string' || doc.txnDate > asOf)) continue;
      if (typeof agreement.partyId === 'string' && typeof doc.partyId === 'string' && agreement.partyId !== doc.partyId) {
        continue;
      }
      if (
        typeof agreement.projectId === 'string' &&
        typeof doc.projectId === 'string' &&
        agreement.projectId !== doc.projectId
      ) {
        continue;
      }
      qty += qtyValue;
    }
    return qty;
  }

  /**
   * @param {readonly SupplyLot[] | null | undefined} lots
   * @param {number} E
   * @param {Readonly<Record<string, { A0: number, N0: number }>> | null | undefined} basisOf
   * @returns {SupplyConsumption}
   */
  function consumption(lots, E, basisOf) {
    const list = Array.isArray(lots) ? lots : [];
    /** @type {string[]} */
    const errors = [];
    let Qnet = 0;
    let Vnet = 0;
    for (const lot of list) {
      if (!lot) continue;
      Qnet += lot.qty;
      Vnet += lot.value;
    }
    if (!isSafeInt(E, 0, Number.MAX_SAFE_INTEGER)) {
      return {
        C: 0,
        Qnet,
        consumedByPurchase: {},
        D: 0,
        F: null,
        d: null,
        roundLineExceeded: null,
        Vnet,
        atContractorValue: Vnet,
        atContractorQty: Math.max(0, Qnet),
        excessQty: 0,
        errors: ['executed'],
      };
    }
    const C = Math.min(E, Qnet);
    /** @type {Record<string, number>} */
    const consumedByPurchase = {};
    let D = 0;
    let left = C;
    for (const lot of list) {
      if (left <= 0) break;
      if (!lot || !isSafeInt(lot.qty, 1, MAX_QTY) || !Number.isSafeInteger(lot.value)) {
        errors.push('lot');
        continue;
      }
      const c = Math.min(lot.qty, left);
      const part = halfUp(c, lot.value, lot.qty);
      if (part === null) {
        errors.push('lot');
        continue;
      }
      D += part;
      const purchaseId = lot.purchaseId || '';
      consumedByPurchase[purchaseId] = (consumedByPurchase[purchaseId] || 0) + c;
      left -= c;
    }
    const basis = basisOf && typeof basisOf === 'object' ? basisOf : {};
    let F = 0;
    let basisMissing = false;
    for (const purchaseId of Object.keys(consumedByPurchase)) {
      const k = consumedByPurchase[purchaseId];
      if (!(k > 0)) continue;
      const row = basis[purchaseId];
      if (!row) {
        basisMissing = true;
        errors.push('noBasis');
        continue;
      }
      const priced = H0(k, row.A0, row.N0);
      if (priced.errors.length) {
        basisMissing = true;
        errors.push(priced.errors[0]);
        continue;
      }
      F += priced.value;
    }
    const atContractorValue = Vnet - D;
    const atContractorQty = Math.max(0, Qnet - E);
    const excessQty = Math.max(0, E - Qnet);
    if (basisMissing) {
      return {
        C,
        Qnet,
        consumedByPurchase,
        D,
        F: null,
        d: null,
        roundLineExceeded: null,
        Vnet,
        atContractorValue,
        atContractorQty,
        excessQty,
        errors,
      };
    }
    const d = D - F;
    return {
      C,
      Qnet,
      consumedByPurchase,
      D,
      F,
      d,
      roundLineExceeded: Math.abs(d) > ROUND_LINE,
      Vnet,
      atContractorValue,
      atContractorQty,
      excessQty,
      errors,
    };
  }

  /**
   * @param {SupplyPositionInput | null | undefined} input
   * @returns {SupplyPosition}
   */
  function supplyPosition(input) {
    const moves = input && input.moves;
    const agreement = input && input.agreement;
    const unit = input && typeof input.unit === 'string' ? input.unit : undefined;
    const basisOf = input && input.basisOf;
    const asOf = input && typeof input.asOf === 'string' ? input.asOf : undefined;
    const syncErrors = input && input.syncErrors;
    const agreementId = agreement && typeof agreement.id === 'string' ? agreement.id : undefined;
    const unitName = agreement && agreement.unitName;
    const unitMatches = typeof unit === 'string' && typeof unitName === 'string' && unit === unitName;
    const live = liveMoves(moves, { agreementId, unit, asOf, syncErrors });
    const replay = replayQueue(live);
    const rawE = input && input.executed;
    const executedOk = isSafeInt(/** @type {number} */ (rawE), 0, Number.MAX_SAFE_INTEGER);
    const E = unitMatches && executedOk ? /** @type {number} */ (rawE) : 0;
    const figures = consumption(replay.lots, E, basisOf);
    let supplied = 0;
    let returned = 0;
    let hasPending = false;
    const unplaced = new Set(replay.unplaced);
    const invalid = new Set(replay.invalid);
    for (const row of live) {
      if (row.createdAtServer === null) hasPending = true;
      if (!isSafeInt(row.qty, 1, MAX_QTY)) continue;
      if (row.move === 'supply') supplied += row.qty;
      else if (row.move === 'return' && typeof row.id === 'string' && !unplaced.has(row.id) && !invalid.has(row.id)) {
        returned += row.qty;
      }
    }
    /** @type {string[]} */
    const errors = figures.errors.slice();
    if (unitMatches && !executedOk) errors.push('executed');
    return {
      supplied,
      returned,
      executed: unitMatches ? E : 0,
      atContractor: unitMatches ? figures.atContractorQty : null,
      atContractorValue: figures.atContractorValue,
      consumedValue: figures.D,
      referenceF: figures.F,
      roundingDiff: figures.d,
      roundLineExceeded: figures.roundLineExceeded,
      excessQty: unitMatches ? figures.excessQty : 0,
      unplaced: replay.unplaced.slice(),
      unitMatches,
      hasPending,
      errors,
    };
  }

  /**
   * @param {string} code
   * @returns {ReturnPlacement}
   */
  function returnFail(code) {
    return { ok: false, errors: [code], children: [], placedElsewhere: false, totalQty: null, totalValue: null };
  }

  /**
   * @param {ReturnInput | null | undefined} input
   * @returns {ReturnPlacement}
   */
  function attributeReturn(input) {
    const moves = input && input.moves;
    const agreementId = input && typeof input.agreementId === 'string' ? input.agreementId : undefined;
    const unit = input && typeof input.unit === 'string' ? input.unit : undefined;
    const asOf = input && typeof input.asOf === 'string' ? input.asOf : undefined;
    const syncErrors = input && input.syncErrors;
    const entered = input && input.enteredPurchaseId;
    const basisOf = input && input.basisOf && typeof input.basisOf === 'object' ? input.basisOf : {};
    const live = liveMoves(moves, { agreementId, unit, asOf, syncErrors });
    const replay = replayQueue(live);
    const lots = replay.lots;
    let Q = 0;
    for (const lot of lots) Q += lot.qty;
    const rawE = input && input.E;
    if (!isSafeInt(/** @type {number} */ (rawE), 0, Number.MAX_SAFE_INTEGER)) return returnFail('executed');
    const E = /** @type {number} */ (rawE);
    const q = input && input.q;
    if (!isSafeInt(/** @type {number} */ (q), 1, MAX_QTY)) return returnFail('qty');
    const holdings = Math.max(0, Q - E);
    if (/** @type {number} */ (q) > holdings) return returnFail('aboveHoldings');
    /** @type {number[]} */
    const remain = lots.map(lot => lot.qty);
    let leftC = Math.min(E, Q);
    for (let i = 0; i < lots.length && leftC > 0; i++) {
      const used = Math.min(lots[i].qty, leftC);
      remain[i] = lots[i].qty - used;
      leftC -= used;
    }
    /** @type {{ purchaseId: string, qty: number, fromSupplyId: string, fromSupplyDate: string }[]} */
    let draft;
    let placedElsewhere = false;
    let unconsumedX = 0;
    if (typeof entered === 'string') {
      for (let i = 0; i < lots.length; i++) {
        if (lots[i].purchaseId === entered) unconsumedX += remain[i];
      }
    }
    if (typeof entered === 'string' && unconsumedX >= /** @type {number} */ (q)) {
      let fromSupplyId = '';
      let fromSupplyDate = '';
      for (let i = lots.length - 1; i >= 0; i--) {
        if (lots[i].purchaseId === entered && remain[i] > 0) {
          fromSupplyId = lots[i].id;
          fromSupplyDate = lots[i].txnDate;
          break;
        }
      }
      draft = [{ purchaseId: entered, qty: /** @type {number} */ (q), fromSupplyId, fromSupplyDate }];
    } else {
      placedElsewhere = true;
      let need = /** @type {number} */ (q);
      /** @type {Record<string, { purchaseId: string, qty: number, fromSupplyId: string, fromSupplyDate: string }>} */
      const byPurchase = {};
      /** @type {string[]} */
      const order = [];
      for (let i = lots.length - 1; i >= 0 && need > 0; i--) {
        if (remain[i] <= 0) continue;
        const take = Math.min(remain[i], need);
        const purchaseId = lots[i].purchaseId;
        if (!byPurchase[purchaseId]) {
          byPurchase[purchaseId] = {
            purchaseId,
            qty: 0,
            fromSupplyId: lots[i].id,
            fromSupplyDate: lots[i].txnDate,
          };
          order.push(purchaseId);
        }
        byPurchase[purchaseId].qty += take;
        need -= take;
      }
      if (need > 0) return returnFail('short');
      draft = order.map(id => byPurchase[id]);
    }
    if (draft.length > 3) return returnFail('tooManyPurchases');
    /** @type {ReturnChild[]} */
    const children = [];
    let totalValue = 0;
    for (const child of draft) {
      const out = replay.outByPurchase[child.purchaseId] || 0;
      const basis = basisOf[child.purchaseId];
      if (!basis) return returnFail('noBasis');
      const hi = H0(out, basis.A0, basis.N0);
      const lo = H0(out - child.qty, basis.A0, basis.N0);
      if (hi.errors.length || lo.errors.length) return returnFail(hi.errors[0] || lo.errors[0] || 'noBasis');
      const value = hi.value - lo.value;
      totalValue += value;
      children.push({
        purchaseId: child.purchaseId,
        qty: child.qty,
        value,
        fromSupplyId: child.fromSupplyId,
        fromSupplyDate: child.fromSupplyDate,
      });
    }
    return {
      ok: true,
      errors: [],
      children,
      placedElsewhere,
      totalQty: /** @type {number} */ (q),
      totalValue,
    };
  }

  /**
   * @param {readonly AgreementRow[] | null | undefined} agreements
   * @returns {Set<string>}
   */
  function reversedAgreementIds(agreements) {
    const ids = new Set();
    const list = Array.isArray(agreements) ? agreements : [];
    for (const row of list) {
      if (!row) continue;
      if (typeof row.id === 'string' && row.id.startsWith('rev_')) ids.add(row.id.slice(4));
      if (typeof row.reversesId === 'string' && row.reversesId) ids.add(row.reversesId);
    }
    return ids;
  }

  /**
   * @param {AgreementRow | null | undefined} row
   * @param {Set<string>} reversed
   * @param {BalanceFilter | null | undefined} filter
   */
  function deductsSupply(row, reversed, filter) {
    if (!row || typeof row.id !== 'string' || !row.id) return false;
    if (row.id.startsWith('rev_')) return false;
    if (reversed.has(row.id)) return false;
    if (filter && filter.partyId && row.partyId !== filter.partyId) return false;
    if (filter && filter.projectId && row.projectId !== filter.projectId) return false;
    const errors = filter && filter.syncErrors;
    if (errors && Object.hasOwn(errors, row.id)) return false;
    return row.method === 'unit' && row.materials === 'withMaterials';
  }

  /**
   * @param {readonly LedgerEntry[] | null | undefined} purchases
   * @returns {Record<string, { A0: number, N0: number }>}
   */
  function basisOfPurchases(purchases) {
    /** @type {Record<string, { A0: number, N0: number }>} */
    const out = {};
    const list = Array.isArray(purchases) ? purchases : [];
    for (const purchase of list) {
      if (!purchase || typeof purchase.id !== 'string') continue;
      const basis = purchaseBasis(purchase);
      if (basis.errors.length) continue;
      out[purchase.id] = { A0: basis.A0, N0: basis.N0 };
    }
    return out;
  }

  /**
   * @param {AgreementRow} agreement
   * @param {readonly MaterialMove[] | null | undefined} moves
   * @param {string[]} errors
   * @returns {MaterialMove[]}
   */
  function countedMoves(agreement, moves, errors) {
    /** @type {MaterialMove[]} */
    const kept = [];
    const list = Array.isArray(moves) ? moves : [];
    for (const row of list) {
      if (!row || row.agreementId !== agreement.id) continue;
      if (row.unit !== agreement.unitName) continue;
      if (row.deduct === true) kept.push(row);
      else if (typeof row.id === 'string') errors.push(row.id);
    }
    return kept;
  }

  /**
   * @param {readonly FoldDoc[] | null | undefined} docs
   * @param {SupplyInputs | null | undefined} supply
   * @param {BalanceFilter} [filter]
   * @returns {BalanceWithSupply}
   */
  function balancesWithSupply(docs, supply, filter) {
    const Accounts = accountsAtCall();
    if (!Accounts || typeof Accounts.balances !== 'function' || typeof Accounts.rowIndex !== 'function') {
      throw new Error('MaterialSupply.balancesWithSupply needs Accounts');
    }
    const list = docs || [];
    const base = Accounts.balances(list, filter);
    const agreements = supply && Array.isArray(supply.agreements) ? supply.agreements : [];
    const moves = supply && Array.isArray(supply.moves) ? supply.moves : [];
    const purchases = supply && Array.isArray(supply.purchases) ? supply.purchases : [];
    const reversed = reversedAgreementIds(agreements);
    const basisOf = basisOfPurchases(purchases);
    const index = Accounts.rowIndex(list, filter && filter.syncErrors);
    const asOf = filter && typeof filter.periodEnd === 'string' ? filter.periodEnd : undefined;
    const syncErrors = filter && filter.syncErrors;
    let supplyDeducted = 0;
    let supplied = 0;
    let returned = 0;
    let executed = 0;
    let atContractor = 0;
    let sawContractor = false;
    let atContractorValue = 0;
    let referenceF = 0;
    let referenceNull = false;
    let roundingDiff = 0;
    let roundingNull = false;
    let excessQty = 0;
    let hasPending = false;
    let qualified = 0;
    /** @type {string[]} */
    const supplyErrors = [];
    for (const agreement of agreements) {
      if (!deductsSupply(agreement, reversed, filter)) continue;
      qualified += 1;
      const rows = countedMoves(agreement, moves, supplyErrors);
      const executedNow = executedQty(list, index, agreement, asOf);
      const position = supplyPosition({
        moves: rows,
        agreement,
        unit: agreement.unitName,
        executed: executedNow,
        basisOf,
        asOf,
        syncErrors,
      });
      supplyDeducted += position.consumedValue;
      supplied += position.supplied;
      returned += position.returned;
      executed += position.executed;
      if (typeof position.atContractor === 'number') {
        atContractor += position.atContractor;
        sawContractor = true;
      }
      atContractorValue += position.atContractorValue;
      if (position.referenceF == null) referenceNull = true;
      else referenceF += position.referenceF;
      if (position.roundingDiff == null) roundingNull = true;
      else roundingDiff += position.roundingDiff;
      excessQty += position.excessQty;
      if (position.hasPending) hasPending = true;
    }
    const net =
      base.approvedLabor - base.advancesPaid - base.payments + base.cashReturned + base.refunds - base.deductions - supplyDeducted;
    const payableGross = base.approvedLabor - base.payments + base.refunds - base.deductions - base.settlements - supplyDeducted;
    return {
      net,
      payableGross,
      payable: payableGross > 0 ? payableGross : 0,
      recoverable: payableGross < 0 ? -payableGross : 0,
      openAdvances: base.openAdvances,
      netAdvances: base.netAdvances,
      approvedLabor: base.approvedLabor,
      payments: base.payments,
      refunds: base.refunds,
      advancesPaid: base.advancesPaid,
      cashReturned: base.cashReturned,
      deductions: base.deductions,
      settlements: base.settlements,
      overLimitIds: base.overLimitIds,
      unreviewedCashIds: base.unreviewedCashIds,
      pendingIds: base.pendingIds,
      supplyDeducted,
      supplied,
      returned,
      executed,
      atContractor: qualified > 0 && sawContractor ? atContractor : null,
      atContractorValue,
      referenceF: qualified > 0 && !referenceNull ? referenceF : null,
      roundingDiff: qualified > 0 && !roundingNull ? roundingDiff : null,
      excessQty,
      hasPending,
      supplyErrors,
    };
  }

  /**
   * @param {string} projectId
   * @param {readonly FoldDoc[] | null | undefined} txns
   * @param {SupplyInputs | null | undefined} supply
   * @param {Readonly<Record<string, unknown>> | null | undefined} errors
   * @param {string | null} start
   * @returns {number}
   */
  function projectDueWithSupply(projectId, txns, supply, errors, start) {
    const Accounts = accountsAtCall();
    if (!Accounts || typeof Accounts.projectDue !== 'function') {
      throw new Error('MaterialSupply.projectDueWithSupply needs Accounts');
    }
    if (typeof start !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(start)) return 0;
    const due = Accounts.projectDue(projectId, txns, errors, start);
    return due - balancesWithSupply(txns, supply, { projectId, syncErrors: errors || null }).supplyDeducted;
  }

  const SUPPLY_REFUSALS = ['noType', 'notUnit', 'noQty', 'nothingLeft', 'overPurchase', 'purchaseReversed', 'purchaseMissing'];

  /**
   * Trim, lower-case, then fold alef, yeh and Arabic diacritics.
   * Teh marbuta stays as written.
   * @param {unknown} value
   * @returns {string}
   */
  function foldDescription(value) {
    let text = value == null ? '' : String(value);
    text = text.trim().toLowerCase();
    text = text.replace(/[\u0622\u0623\u0625\u0671]/g, '\u0627');
    text = text.replace(/[\u0649\u0626]/g, '\u064A');
    text = text.replace(/[\u064B-\u0652\u0670]/g, '');
    return text;
  }

  /**
   * @param {object | null | undefined} agreement
   * @returns {boolean}
   */
  function materialsTyped(agreement) {
    const materials = agreement && /** @type {{ materials?: unknown }} */ (agreement).materials;
    return materials === 'laborOnly' || materials === 'withMaterials';
  }

  /**
   * @param {object | null | undefined} agreement
   * @returns {boolean}
   */
  function agreementIsUnit(agreement) {
    return !!(agreement && /** @type {{ method?: string }} */ (agreement).method === 'unit');
  }

  /**
   * @param {readonly string[]} hits
   * @param {readonly string[]} order
   * @returns {string[]}
   */
  function orderedCodes(hits, order) {
    /** @type {string[]} */
    const out = [];
    const set = new Set(hits);
    for (const code of order) if (set.has(code)) out.push(code);
    for (const code of hits) if (!out.includes(code)) out.push(code);
    return out;
  }

  /**
   * @param {readonly object[] | null | undefined} rows
   * @param {Readonly<Record<string, unknown>> | null | undefined} syncErrors
   * @returns {object[]}
   */
  function unreversedRows(rows, syncErrors) {
    const list = Array.isArray(rows) ? rows : [];
    const errors = syncErrors && typeof syncErrors === 'object' ? syncErrors : {};
    /** @type {Set<string>} */
    const reversed = new Set();
    /** @type {object[]} */
    const kept = [];
    for (const row of list) {
      if (!row || typeof row !== 'object') continue;
      const id = /** @type {{ id?: unknown }} */ (row).id;
      if (typeof id === 'string' && Object.hasOwn(errors, id)) continue;
      kept.push(row);
    }
    for (const row of kept) {
      const rev = /** @type {{ reversesId?: unknown, reversesEntryId?: unknown, id?: unknown, isReversal?: unknown }} */ (row);
      if (typeof rev.reversesId === 'string' && rev.reversesId) reversed.add(rev.reversesId);
      if (rev.isReversal === true && typeof rev.reversesEntryId === 'string' && rev.reversesEntryId) reversed.add(rev.reversesEntryId);
      if (typeof rev.id === 'string' && rev.id.startsWith('rev_')) reversed.add(rev.id.slice(4));
    }
    return kept.filter(row => {
      const id = /** @type {{ id?: unknown }} */ (row).id;
      return !(typeof id === 'string' && reversed.has(id));
    });
  }

  /**
   * @param {string} purchaseId
   * @param {readonly object[] | null | undefined} purchases
   * @param {Readonly<Record<string, unknown>> | null | undefined} syncErrors
   * @returns {number}
   */
  function vendorReturnQty(purchaseId, purchases, syncErrors) {
    let qty = 0;
    for (const row of unreversedRows(purchases, syncErrors)) {
      const item = /** @type {{ returnsEntryId?: unknown, entryType?: unknown, returnQty?: unknown, isReversal?: unknown }} */ (row);
      if (item.isReversal === true) continue;
      if (item.returnsEntryId !== purchaseId) continue;
      if (item.entryType !== 'materialReturn') continue;
      if (typeof item.returnQty === 'number' && Number.isSafeInteger(item.returnQty) && item.returnQty > 0) qty += item.returnQty;
    }
    return qty;
  }

  /**
   * Net still out on one purchase, from rows only. Live means not reversed and not refused.
   * @param {string} purchaseId
   * @param {readonly MaterialMove[] | null | undefined} moves
   * @param {Readonly<Record<string, unknown>> | null | undefined} syncErrors
   * @returns {{ supplied: number, returned: number }}
   */
  function purchaseLiveQty(purchaseId, moves, syncErrors) {
    let supplied = 0;
    let returned = 0;
    for (const row of /** @type {MaterialMove[]} */ (unreversedRows(moves, syncErrors))) {
      if (row.purchaseId !== purchaseId) continue;
      if (row.move !== 'supply' && row.move !== 'return') continue;
      if (typeof row.reversesId === 'string' && row.reversesId) continue;
      if (!isSafeInt(row.qty, 1, MAX_QTY)) continue;
      if (row.move === 'supply') supplied += row.qty;
      else returned += row.qty;
    }
    return { supplied, returned };
  }

  /**
   * @param {object | null | undefined} purchase
   * @param {readonly object[] | null | undefined} purchases
   * @returns {boolean}
   */
  function purchaseIsReversed(purchase, purchases) {
    if (!purchase) return false;
    const row = /** @type {{ id?: unknown, isReversal?: unknown }} */ (purchase);
    if (row.isReversal === true) return true;
    if (typeof row.id !== 'string' || !row.id) return false;
    const list = Array.isArray(purchases) ? purchases : [];
    for (const item of list) {
      if (!item) continue;
      const rev = /** @type {{ id?: unknown, isReversal?: unknown, reversesEntryId?: unknown }} */ (item);
      if (rev.id === 'rev_' + row.id) return true;
      if (rev.isReversal === true && rev.reversesEntryId === row.id) return true;
    }
    return false;
  }

  /**
   * @param {object | null | undefined} purchase
   * @returns {boolean}
   */
  function purchaseHasQty(purchase) {
    if (!purchase) return false;
    const row = /** @type {{ qty?: unknown, unit?: unknown, entryType?: unknown }} */ (purchase);
    if (row.entryType && row.entryType !== 'materials') return false;
    return isSafeInt(/** @type {number} */ (row.qty), 1, MAX_QTY) && typeof row.unit === 'string' && row.unit.length > 0 && row.unit.length <= 40;
  }

  /**
   * @param {SupplyBuildInput | null | undefined} input
   * @returns {string[]}
   */
  function supplyRefusalCodes(input) {
    const agreement = input && input.agreement;
    const purchase = input && input.purchase;
    const moves = input && input.moves;
    const purchases = input && input.purchases;
    const syncErrors = input && input.syncErrors;
    const qty = input && input.qty;
    /** @type {string[]} */
    const hits = [];
    if (!materialsTyped(agreement)) hits.push('noType');
    if (!agreementIsUnit(agreement)) hits.push('notUnit');
    if (!purchase) hits.push('purchaseMissing');
    else if (!purchaseHasQty(purchase)) hits.push('noQty');
    if (purchase && purchaseIsReversed(purchase, purchases)) hits.push('purchaseReversed');
    const state = purchaseLeft({ purchase, purchases, moves, syncErrors });
    if (state) {
      if (state.left <= 0) hits.push('nothingLeft');
      else if (typeof qty === 'number' && qty > state.left) hits.push('overPurchase');
    }
    return orderedCodes(hits, SUPPLY_REFUSALS);
  }

  /**
   * @param {SupplyBuildInput | null | undefined} input
   * @returns {string[]}
   */
  function supplyWarningCodes(input) {
    /** @type {string[]} */
    const warnings = [];
    const agreement = input && input.agreement;
    const purchase = input && input.purchase;
    const unitName = agreement && /** @type {{ unitName?: string }} */ (agreement).unitName;
    const unit = purchase && /** @type {{ unit?: string }} */ (purchase).unit;
    if (typeof unitName === 'string' && typeof unit === 'string' && unitName !== unit) warnings.push('unitMismatch');
    const moves = input && input.moves;
    const syncErrors = input && input.syncErrors;
    const agreementId = agreement && /** @type {{ id?: string }} */ (agreement).id;
    const qty = input && input.qty;
    const txnDate = input && input.txnDate;
    const purchaseId = purchase && /** @type {{ id?: string }} */ (purchase).id;
    if (typeof agreementId === 'string' && typeof unit === 'string' && typeof purchaseId === 'string') {
      const live = liveMoves(moves, { agreementId, unit, syncErrors });
      for (const row of live) {
        if (row.move !== 'supply') continue;
        if (row.purchaseId === purchaseId && row.qty === qty && row.txnDate === txnDate) {
          warnings.push('maybeDuplicate');
          break;
        }
      }
      const folded = foldDescription(/** @type {{ description?: unknown }} */ (purchase).description);
      for (const row of live) {
        if (row.move !== 'supply') continue;
        const source = purchasesOf(input).find(item => item && /** @type {{ id?: string }} */ (item).id === row.purchaseId);
        const text = foldDescription(source && /** @type {{ description?: unknown }} */ (source).description);
        if (text !== folded) {
          warnings.push('otherMaterial');
          break;
        }
      }
    }
    return warnings;
  }

  /**
   * @param {SupplyBuildInput | null | undefined} input
   * @returns {readonly object[]}
   */
  function purchasesOf(input) {
    const list = input && input.purchases;
    return Array.isArray(list) ? list : [];
  }

  /**
   * @param {object} header
   * @param {MaterialMove} row
   */
  function stampHeader(header, row) {
    const createdBy = /** @type {{ createdBy?: unknown }} */ (header).createdBy;
    const deviceId = /** @type {{ deviceId?: unknown }} */ (header).deviceId;
    const createdByName = /** @type {{ createdByName?: unknown }} */ (header).createdByName;
    const createdAtDevice = /** @type {{ createdAtDevice?: unknown }} */ (header).createdAtDevice;
    if (typeof createdBy === 'string') row.createdBy = createdBy;
    if (typeof deviceId === 'string') row.deviceId = deviceId;
    if (typeof createdByName === 'string' && createdByName) row.createdByName = createdByName;
    if (typeof createdAtDevice === 'number') row.createdAtDevice = createdAtDevice;
  }

  /**
   * @param {SupplyBuildInput | null | undefined} input
   * @returns {SupplyBuildResult}
   */
  function buildSupply(input) {
    const codes = supplyRefusalCodes(input);
    if (codes.length) return { ok: false, codes: /** @type {SupplyCode[]} */ (codes) };
    const agreement = /** @type {{ id: string, partyId?: string, projectId?: string, materials?: string, unitName?: string }} */ (input && input.agreement);
    const purchase = /** @type {{ id: string, unit?: string, qty?: number, amount?: number }} */ (input && input.purchase);
    const qty = /** @type {number} */ (input && input.qty);
    const live = purchaseLiveQty(purchase.id, input && input.moves, input && input.syncErrors);
    const out = live.supplied - live.returned;
    const basis = purchaseBasis(purchase);
    const priced = previewValue(out, qty, basis.A0, basis.N0);
    /** @type {MaterialMove} */
    const row = {
      id: /** @type {string} */ (input && input.id),
      docType: 'materialMove',
      move: 'supply',
      agreementId: agreement.id,
      partyId: agreement.partyId || '',
      projectId: agreement.projectId || '',
      purchaseId: purchase.id,
      qty,
      unit: /** @type {string} */ (purchase.unit),
      value: priced.errors.length ? 0 : priced.value,
      deduct: agreement.materials === 'withMaterials',
      txnDate: /** @type {string} */ (input && input.txnDate),
      createdAtServer: null,
    };
    stampHeader(input || {}, row);
    return { ok: true, row, warnings: /** @type {SupplyCode[]} */ (supplyWarningCodes(input)) };
  }

  /**
   * @param {ReturnBuildInput | null | undefined} input
   * @returns {ReturnBuildResult}
   */
  function buildContractorReturn(input) {
    /** @type {string[]} */
    const early = [];
    if (!materialsTyped(input && input.agreement)) early.push('noType');
    if (!agreementIsUnit(input && input.agreement)) early.push('notUnit');
    if (early.length || !input) return { ok: false, codes: /** @type {SupplyCode[]} */ (orderedCodes(early.length ? early : ['noType'], ['noType', 'notUnit'])) };
    const agreement = /** @type {{ id: string, partyId?: string, projectId?: string, materials?: string, unitName?: string }} */ (input && input.agreement);
    const Accounts = accountsAtCall();
    const txns = input && input.txns;
    const index = Accounts && typeof Accounts.rowIndex === 'function'
      ? Accounts.rowIndex(txns || [], input && input.syncErrors)
      : null;
    const txnDate = input && typeof input.txnDate === 'string' ? input.txnDate : undefined;
    const enteredId = input && typeof input.enteredPurchaseId === 'string' ? input.enteredPurchaseId : undefined;
    const E = executedQty(txns, index, agreement, txnDate);
    const placed = attributeReturn({
      moves: input && input.moves,
      agreementId: agreement.id,
      unit: agreement.unitName,
      E,
      q: input && typeof input.q === 'number' ? input.q : undefined,
      asOf: txnDate,
      enteredPurchaseId: enteredId,
      basisOf: basisOfPurchases(/** @type {readonly LedgerEntry[] | null | undefined} */ (input && input.purchases)),
      syncErrors: input && input.syncErrors,
    });
    if (!placed.ok) return { ok: false, codes: /** @type {SupplyCode[]} */ (placed.errors.slice()) };
    const formId = /** @type {string} */ (input && input.id);
    const n = placed.children.length;
    const grouped = n >= 2;
    const purchases = Array.isArray(input.purchases) ? input.purchases : [];
    /** @type {MaterialMove[]} */
    const rows = [];
    for (let i = 0; i < n; i++) {
      const child = placed.children[i];
      const target = purchases.find(item => item && /** @type {{ id?: string }} */ (item).id === child.purchaseId);
      const id = i === 0 ? formId : formId + '_' + (i + 1);
      /** @type {MaterialMove} */
      const row = {
        id,
        docType: 'materialMove',
        move: 'return',
        agreementId: agreement.id,
        partyId: agreement.partyId || '',
        projectId: agreement.projectId || '',
        purchaseId: child.purchaseId,
        qty: child.qty,
        unit: target && typeof /** @type {{ unit?: unknown }} */ (target).unit === 'string'
          ? /** @type {string} */ (/** @type {{ unit?: string }} */ (target).unit)
          : '',
        value: child.value,
        deduct: agreement.materials === 'withMaterials',
        txnDate: /** @type {string} */ (input && input.txnDate),
        createdAtServer: null,
      };
      stampHeader(input || {}, row);
      const note = input && input.note;
      if (typeof note === 'string' && note.length <= 500) row.note = note;
      const entered = input && input.enteredPurchaseId;
      if (typeof entered === 'string' && entered !== child.purchaseId) row.enteredPurchaseId = entered;
      if (grouped) {
        row.groupId = formId;
        row.groupSize = n;
        row.groupQty = /** @type {number} */ (input && input.q);
      }
      rows.push(row);
    }
    return {
      ok: true,
      rows,
      placedElsewhere: placed.placedElsewhere,
      warnings: /** @type {SupplyCode[]} */ ([]),
    };
  }

  /**
   * @param {readonly MaterialMove[] | null | undefined} moves
   * @param {MaterialMove} supply
   * @param {Readonly<Record<string, unknown>> | null | undefined} syncErrors
   * @param {readonly FoldDoc[] | null | undefined} txns
   * @param {{ id?: string, method?: string, unitName?: string, partyId?: string, projectId?: string } | null | undefined} agreement
   * @returns {boolean}
   */
  function supplyReached(moves, supply, syncErrors, txns, agreement) {
    const live = liveMoves(moves, { agreementId: supply.agreementId, unit: supply.unit, syncErrors });
    for (const row of live) {
      if (row.id === supply.id) continue;
      if (compareMoves(supply, row) < 0) return true;
    }
    const replay = replayQueue(live);
    let ahead = 0;
    for (const lot of replay.lots) {
      if (lot.id === supply.id) break;
      ahead += lot.qty;
    }
    const Accounts = accountsAtCall();
    const index = Accounts && typeof Accounts.rowIndex === 'function' ? Accounts.rowIndex(txns || [], syncErrors) : null;
    const E = executedQty(txns, index, agreement);
    return E > ahead;
  }

  /**
   * @param {MaterialMove} original
   * @param {MoveReversalInput} input
   * @returns {MaterialMove}
   */
  function reversalRow(original, input) {
    /** @type {MaterialMove} */
    const row = {
      id: 'rev_' + original.id,
      docType: 'materialMove',
      move: original.move,
      agreementId: original.agreementId,
      purchaseId: original.purchaseId,
      qty: original.qty,
      unit: original.unit,
      value: original.value,
      deduct: original.deduct === true,
      txnDate: original.txnDate,
      createdAtServer: null,
      reversesId: original.id,
      reversalReason: /** @type {string} */ (input.reversalReason),
    };
    if (typeof original.partyId === 'string') row.partyId = original.partyId;
    if (typeof original.projectId === 'string') row.projectId = original.projectId;
    if (typeof original.enteredPurchaseId === 'string') row.enteredPurchaseId = original.enteredPurchaseId;
    if (typeof original.groupId === 'string') row.groupId = original.groupId;
    if (typeof original.groupSize === 'number') row.groupSize = original.groupSize;
    if (typeof original.groupQty === 'number') row.groupQty = original.groupQty;
    if (typeof original.note === 'string') row.note = original.note;
    stampHeader(input, row);
    return row;
  }

  /**
   * @param {MoveReversalInput | null | undefined} input
   * @returns {{ ok: true, rows: MaterialMove[] } | { ok: false, codes: SupplyCode[] }}
   */
  function buildMoveReversal(input) {
    const source = input && input.rows;
    const rows = Array.isArray(source) ? source.filter(row => row && typeof row.id === 'string') : [];
    if (!rows.length) return { ok: false, codes: ['noRows'] };
    const reason = input && input.reversalReason;
    if (typeof reason !== 'string' || reason.length < 1 || reason.length > 500) return { ok: false, codes: ['noReason'] };
    const head = rows[0];
    if (head.move === 'supply' && supplyReached(input && input.moves, head, input && input.syncErrors, input && input.txns, input && input.agreement)) {
      return { ok: false, codes: ['laterMoves'] };
    }
    return { ok: true, rows: rows.map(row => reversalRow(row, /** @type {MoveReversalInput} */ (input))) };
  }

  /**
   * @param {SupplyWarningInput | null | undefined} input
   * @returns {SupplyCode[]}
   */
  function supplyWarnings(input) {
    const agreement = input && input.agreement;
    const position = supplyPosition({
      moves: input && input.moves,
      agreement,
      unit: agreement && typeof agreement.unitName === 'string' ? agreement.unitName : undefined,
      executed: input && typeof input.executed === 'number'
        ? input.executed
        : executedQty(input && input.txns ? input.txns : [], (function () {
          const Accounts = accountsAtCall();
          const txns = input && input.txns ? input.txns : [];
          return Accounts && typeof Accounts.rowIndex === 'function' ? Accounts.rowIndex(txns, input && input.syncErrors) : null;
        })(), agreement, input && typeof input.asOf === 'string' ? input.asOf : undefined),
      basisOf: input && input.basisOf,
      asOf: input && typeof input.asOf === 'string' ? input.asOf : undefined,
      syncErrors: input && input.syncErrors,
    });
    /** @type {string[]} */
    const codes = [];
    if (position.excessQty > 0) codes.push('excess');
    if (position.unplaced.length > 0) codes.push('unplaced');
    if (position.roundLineExceeded === true) codes.push('roundLine');
    if (position.hasPending) codes.push('notFinal');
    const purchase = input && input.purchase;
    if (agreement && purchase && typeof agreement.unitName === 'string' && typeof purchase.unit === 'string' && agreement.unitName !== purchase.unit) {
      codes.push('unitMismatch');
    }
    const qty = input && input.qty;
    const warnDate = input && input.txnDate;
    const purchaseId = purchase && purchase.id;
    const purchaseUnit = purchase && purchase.unit;
    if (typeof purchaseId === 'string' && agreement && typeof agreement.id === 'string' && typeof purchaseUnit === 'string') {
      const live = liveMoves(input && input.moves, { agreementId: agreement.id, unit: purchaseUnit, syncErrors: input && input.syncErrors });
      for (const row of live) {
        if (row.move === 'supply' && row.purchaseId === purchaseId && row.qty === qty && row.txnDate === warnDate) {
          codes.push('maybeDuplicate');
          break;
        }
      }
    }
    return /** @type {SupplyCode[]} */ (codes);
  }

  return {
    ROUND_LINE,
    MAX_AMOUNT,
    MAX_QTY,
    purchaseBasis,
    purchaseLeft,
    H0,
    previewValue,
    returnValue,
    liveMoves,
    compareMoves,
    replayQueue,
    executedQty,
    consumption,
    supplyPosition,
    attributeReturn,
    balancesWithSupply,
    projectDueWithSupply,
    buildSupply,
    buildContractorReturn,
    buildMoveReversal,
    supplyWarnings,
  };
});
