// Pure project-export builder. Machine keys only. No DOM, no set, no queueDoc, no Firestore.
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory(
      /** @type {LedgerApi} */ (require('./ledger.js')),
      /** @type {AccountsApi} */ (require('./accounts.js')),
      /** @type {AccountsViewApi} */ (require('./accounts-view.js')),
    );
  } else {
    const host = /** @type {Window} */ (root);
    host.ProjectExport = factory(host.Ledger, host.Accounts, /** @type {AccountsViewApi} */ (host.AccountsView));
  }
})(typeof self !== 'undefined' ? self : /** @type {Window} */ (/** @type {unknown} */ (this)), /**
 * @param {LedgerApi} Ledger
 * @param {AccountsApi} Accounts
 * @param {AccountsViewApi} AccountsView
 * @returns {ProjectExportApi}
 */ function (Ledger, Accounts, AccountsView) {
  'use strict';

  const DAY = /^\d{4}-\d{2}-\d{2}$/;
  /** @type {Record<ExportSource, number>} */
  const SOURCE_ORDER = { entry: 0, contractTxn: 1, agreement: 2, legacyContract: 3 };

  /**
   * @typedef {{
   *   id?: string,
   *   txnDate?: string,
   *   entryDate?: unknown,
   *   createdAtServer?: number | null,
   *   createdAtDevice?: unknown,
   *   purpose?: string,
   *   kind?: string,
   *   agreementId?: string,
   *   targetId?: string,
   *   settlesId?: string,
   *   reversesId?: string,
   *   supersedesId?: string,
   *   partyId?: string,
   *   projectId?: string,
   *   description?: string,
   *   amount?: number,
   *   qty?: number,
   *   method?: string,
   *   isReversal?: boolean,
   *   reversesEntryId?: string,
   *   subcontractId?: string,
   *   foremanId?: string,
   *   partyName?: string,
   *   direction?: string,
   *   entryType?: string,
   *   createdByName?: string,
   *   currency?: string,
   * }} AnyDoc
   * @typedef {{
   *   input: ProjectExportInput,
   *   pid: string,
   *   projectName: string,
   *   index: RowIndex,
   *   counted: LedgerEntry[],
   *   effects: Map<string, ProjectContractRow>,
   *   basisByParty: Map<string, number>,
   *   balancesAll: Balance,
   *   foremenById: Map<string, { id: string, name?: string, projectId?: string }>,
   *   agreementsById: Map<string, AgreementDoc>,
   *   partiesById: Map<string, { id: string, name?: string }>,
   *   outbox: Set<string>,
   *   errors: Record<string, unknown>,
   *   start: string,
   *   reversedEntryIds: Set<string>,
   *   currentSource: ExportSource,
   * }} Ctx
   */

  /**
   * @param {ProjectExportInput} input
   * @returns {ProjectExport | null}
   */
  function buildProjectExport(input) {
    if (!input || !input.user || !Ledger.canExportCSV(input.user)) return null;
    const pid = typeof input.projectId === 'string' ? input.projectId : '';
    const project = (input.projects || []).find(item => item && item.id === pid);
    if (!project || !pid) return null;
    const ctx = makeCtx(input, pid, typeof project.name === 'string' ? project.name : '');
    const rows = entryRows(ctx).concat(contractTxnRows(ctx), agreementRows(ctx), legacyCardRows(ctx));
    rows.sort(compareRows);
    const figs = figures(ctx);
    const people = peopleOf(ctx);
    const refused = refusedCounts(ctx);
    const screen = input.screen;
    const foremen = foremenOf(ctx);
    return {
      rows,
      summary: {
        projectId: pid,
        projectName: ctx.projectName,
        received: figs.received,
        spent: figs.spent,
        due: figs.due,
        totalCost: figs.totalCost,
        profit: figs.profit,
        refusedEntries: refused.refusedEntries,
        refusedContractDocs: refused.refusedContractDocs,
        people: people.people,
        peopleNetSum: people.peopleNetSum,
        peopleBasisSum: people.peopleBasisSum,
        balanceDiff: people.balanceDiff,
        foremen,
        foremanMoves: foremanMovesOf(ctx, foremen),
        contractValue: typeof input.contractValue === 'number' ? input.contractValue : null,
        legacyCards: legacyCardsOf(input),
        checks: checksOf(rows, figs, screen),
        start: typeof input.start === 'string' ? input.start : null,
      },
    };
  }

  /**
   * @param {ProjectExportInput} input
   * @param {string} pid
   * @param {string} projectName
   * @returns {Ctx}
   */
  function makeCtx(input, pid, projectName) {
    /** @type {Record<string, unknown>} */
    const errors = {};
    const syncErrors = input.syncErrors || {};
    for (const key of Object.keys(syncErrors)) errors[key] = syncErrors[key];
    const txns = input.accountTxns || [];
    const index = Accounts.rowIndex(txns, errors);
    const counted = Ledger.countedEntries(input.entries || [], errors).filter(entry => entry && entry.projectId === pid);
    const start = typeof input.start === 'string' ? input.start : '';
    const listed = DAY.test(start) ? Accounts.projectContractRows(pid, txns, errors, start) : [];
    /** @type {Map<string, ProjectContractRow>} */
    const effects = new Map();
    /** @type {Map<string, number>} */
    const basisByParty = new Map();
    for (const row of listed) {
      effects.set(row.id, row);
      const partyId = row.partyId || '';
      basisByParty.set(partyId, (basisByParty.get(partyId) || 0) + row.approved - row.deduct - row.cash);
    }
    /** @type {Set<string>} */
    const reversedEntryIds = new Set();
    for (const entry of counted) {
      if (entry.isReversal && typeof entry.reversesEntryId === 'string' && entry.reversesEntryId) reversedEntryIds.add(entry.reversesEntryId);
    }
    return {
      input,
      pid,
      projectName,
      index,
      counted,
      effects,
      basisByParty,
      balancesAll: Accounts.balances(txns, { projectId: pid, syncErrors: errors }),
      foremenById: indexById(input.foremen || []),
      agreementsById: indexById(input.agreements || []),
      partiesById: indexById(input.parties || []),
      outbox: new Set((input.outbox || []).filter(id => typeof id === 'string')),
      errors,
      start,
      reversedEntryIds,
      currentSource: 'entry',
    };
  }

  /**
   * @template {{ id?: string }} T
   * @param {ReadonlyArray<T>} list
   * @returns {Map<string, T>}
   */
  function indexById(list) {
    /** @type {Map<string, T>} */
    const map = new Map();
    const copy = list.slice().sort((a, b) => cmp(text(a && a.id), text(b && b.id)));
    for (const item of copy) {
      const id = text(item && item.id);
      if (id) map.set(id, item);
    }
    return map;
  }

  /**
   * The two cells exist only while the flag is on, so a flag-off export object
   * stays the same shape the sign snapshot recorded.
   * @param {Omit<ProjectExportRow, 'returnsEntryId' | 'refundTo'>} row
   * @param {string} ref
   * @param {string} dest
   * @returns {ProjectExportRow}
   */
  function stampReturn(row, ref, dest) {
    if (!Ledger.RETURNS_ON) return /** @type {ProjectExportRow} */ (row);
    return Object.assign(row, { returnsEntryId: ref, refundTo: dest });
  }

  /** @param {Ctx} ctx @returns {ProjectExportRow[]} */
  function entryRows(ctx) {
    ctx.currentSource = 'entry';
    return ctx.counted.map(entry => {
      const when = dateOf(entry);
      const amount = num(entry.amount);
      const bucket = entry.direction === 'income' ? /** @type {ExportBucket} */ ('received') : /** @type {ExportBucket} */ ('spent');
      const custody = custodyOf(entry, ctx);
      return stampReturn(finish({
        source: 'entry',
        id: text(entry.id),
        date: when.date,
        dateSource: when.dateSource,
        projectId: ctx.pid,
        projectName: ctx.projectName,
        person: text(entry.partyName),
        contract: '',
        contractLink: 'none',
        typeKey: text(entry.entryType),
        qty: null,
        amount,
        signedAmount: (amount || 0) * Ledger.effect(entry),
        dueEffect: 0,
        bucket,
        description: text(entry.description),
        isReversal: entry.isReversal === true,
        reversesId: text(entry.reversesEntryId),
        reversedById: entryReversedBy(text(entry.id), ctx),
        statusKeys: statusKeysOf(entry, ctx, when.dateSource),
        enteredBy: text(entry.createdByName),
        enteredAt: enteredAtOf(entry),
        linkedId: entry.isReversal ? '' : text(entry.subcontractId),
        custodyForemanId: custody.custodyForemanId,
        custodyForeman: custody.custodyForeman,
        agreementMethod: '',
      }), Ledger.returnRefCell(/** @type {LedgerEntry} */ (entry), /** @type {readonly LedgerEntry[]} */ (ctx.input.entries)), Ledger.refundCell(/** @type {LedgerEntry} */ (entry), /** @type {readonly Foreman[]} */ (ctx.input.foremen)));
    });
  }

  /** @param {Ctx} ctx @returns {ProjectExportRow[]} */
  function contractTxnRows(ctx) {
    ctx.currentSource = 'contractTxn';
    /** @type {ProjectExportRow[]} */
    const rows = [];
    for (const doc of Object.values(ctx.index.byId)) {
      if (!inThisProject(doc, ctx)) continue;
      const when = dateOf(doc);
      const link = contractOf(doc, ctx);
      const money = moneyOf(doc, ctx);
      const rejected = markerKind(doc) === 'rej' ? targetDoc(doc, ctx.index) : undefined;
      const identity = rejected || doc;
      rows.push(stampReturn(finish({
        source: 'contractTxn',
        id: doc.id,
        date: when.date,
        dateSource: when.dateSource,
        projectId: ctx.pid,
        projectName: ctx.projectName,
        person: partyName(text(identity.partyId), ctx),
        contract: link.contract,
        contractLink: link.contractLink,
        typeKey: text(identity.purpose) || text(identity.kind),
        qty: num(doc.qty),
        amount: num(doc.amount),
        signedAmount: money.signedAmount,
        dueEffect: money.dueEffect,
        bucket: money.bucket,
        description: text(doc.description),
        isReversal: markerKind(doc) === 'rev',
        reversesId: reversalTarget(doc),
        reversedById: reversedByOf(doc, ctx.index),
        statusKeys: statusKeysOf(doc, ctx, when.dateSource),
        enteredBy: text(doc.createdByName),
        enteredAt: enteredAtOf(doc),
        linkedId: linkedIdOf('contractTxn', doc),
        custodyForemanId: '',
        custodyForeman: '',
        agreementMethod: '',
      }), '', ''));
    }
    return rows;
  }

  /** @param {Ctx} ctx @returns {ProjectExportRow[]} */
  function agreementRows(ctx) {
    ctx.currentSource = 'agreement';
    /** @type {ProjectExportRow[]} */
    const rows = [];
    for (const doc of ctx.input.agreements || []) {
      if (!doc || doc.projectId !== ctx.pid || hasErr(ctx.errors, doc.id)) continue;
      const when = dateOf(doc);
      const terms = agreementTerms(doc);
      const reversal = text(doc.id).startsWith('rev_') || text(doc.reversesId).length > 0;
      rows.push(stampReturn(finish({
        source: 'agreement',
        id: text(doc.id),
        date: when.date,
        dateSource: when.dateSource,
        projectId: ctx.pid,
        projectName: ctx.projectName,
        person: partyName(text(doc.partyId), ctx),
        contract: agreementName(text(doc.id), ctx),
        contractLink: 'own',
        typeKey: 'agreement',
        qty: terms.qty,
        amount: terms.amount,
        signedAmount: 0,
        dueEffect: 0,
        bucket: 'none',
        description: text(doc.description),
        isReversal: reversal,
        reversesId: text(doc.reversesId),
        reversedById: '',
        statusKeys: statusKeysOf(doc, ctx, when.dateSource),
        enteredBy: text(doc.createdByName),
        enteredAt: enteredAtOf(doc),
        linkedId: '',
        custodyForemanId: '',
        custodyForeman: '',
        agreementMethod: text(doc.method),
      }), '', ''));
    }
    return rows;
  }

  /** @param {Ctx} ctx @returns {ProjectExportRow[]} */
  function legacyCardRows(ctx) {
    ctx.currentSource = 'legacyContract';
    return legacyCardsOf(ctx.input).map(card => {
      const when = { date: '', dateSource: /** @type {DateSource} */ ('none') };
      return stampReturn(finish({
        source: 'legacyContract',
        id: card.id,
        date: when.date,
        dateSource: when.dateSource,
        projectId: ctx.pid,
        projectName: ctx.projectName,
        person: '',
        contract: text(card.name),
        contractLink: 'none',
        typeKey: 'legacyContract',
        qty: null,
        amount: num(card.agreed),
        signedAmount: 0,
        dueEffect: 0,
        bucket: 'none',
        description: text(card.name),
        isReversal: false,
        reversesId: '',
        reversedById: '',
        statusKeys: statusKeysOf({ id: card.id }, ctx, when.dateSource),
        enteredBy: '',
        enteredAt: '',
        linkedId: '',
        custodyForemanId: '',
        custodyForeman: '',
        agreementMethod: '',
      }), '', '');
    });
  }

  /**
   * @param {AnyDoc} doc
   * @returns {{ date: string, dateSource: DateSource }}
   */
  function dateOf(doc) {
    const own = typeof doc.txnDate === 'string' ? doc.txnDate : typeof doc.entryDate === 'string' ? doc.entryDate : '';
    if (DAY.test(own)) return { date: own, dateSource: 'own' };
    const server = finite(doc.createdAtServer);
    if (server !== null) {
      const day = Ledger.baghdadStamp(server).slice(0, 10);
      if (DAY.test(day)) return { date: day, dateSource: 'server' };
    }
    const phone = finite(doc.createdAtDevice);
    if (phone !== null) {
      const day = Ledger.baghdadStamp(phone).slice(0, 10);
      if (DAY.test(day)) return { date: day, dateSource: 'phone' };
    }
    return { date: '', dateSource: 'none' };
  }

  /**
   * @param {FoldDoc} row
   * @param {Ctx} ctx
   * @returns {{ contract: string, contractLink: ContractLink }}
   */
  function contractOf(row, ctx) {
    if (cashFamily(row) || markerKind(row) === 'revw') return { contract: '', contractLink: 'none' };
    if (row.purpose === 'deduct') return nameLink(agreementOfApproval(text(row.targetId), ctx.index), 'chain', ctx);
    if (row.purpose === 'approveDeduct') {
      const deduct = ctx.index.byId[text(row.targetId)];
      return nameLink(deduct ? agreementOfApproval(text(deduct.targetId), ctx.index) : '', 'chain', ctx);
    }
    if (row.purpose === 'settle') {
      const qty = ctx.index.byId[settleMeasurementId(row)];
      return nameLink(qty && typeof qty.agreementId === 'string' ? qty.agreementId : '', 'chain', ctx);
    }
    if (markerKind(row) === 'rej') return nameLink(chainAgreementId(targetDoc(row, ctx.index), ctx.index), 'chain', ctx);
    if (row.purpose === 'laborQty' || row.purpose === 'approveLabor' || isSup(row) || markerKind(row) === 'rev') {
      const own = text(row.agreementId);
      if (own) return nameLink(own, 'own', ctx);
      if (row.purpose === 'approveLabor') return nameLink(agreementOfApproval(row.id, ctx.index), 'own', ctx);
    }
    return { contract: '', contractLink: 'none' };
  }

  /**
   * @param {ExportSource} source
   * @param {AnyDoc} row
   * @returns {string}
   */
  function linkedIdOf(source, row) {
    if (source === 'entry') return row.isReversal ? '' : text(row.subcontractId);
    if (source !== 'contractTxn') return '';
    const kind = markerKind(/** @type {FoldDoc} */ (row));
    if (kind === 'rev' || kind === 'rej' || isSup(/** @type {FoldDoc} */ (row))) return '';
    if (row.purpose === 'settle') return text(row.settlesId);
    if (
      row.purpose === 'approveLabor' ||
      row.purpose === 'deduct' ||
      row.purpose === 'approveDeduct' ||
      row.purpose === 'returnAdvance' ||
      row.purpose === 'refundLabor' ||
      kind === 'revw'
    ) {
      return text(row.targetId);
    }
    return '';
  }

  /**
   * @param {LedgerEntry} entry
   * @param {Ctx} ctx
   * @returns {{ custodyForemanId: string, custodyForeman: string }}
   */
  function custodyOf(entry, ctx) {
    const id = text(entry.foremanId);
    if (!id) return { custodyForemanId: '', custodyForeman: '' };
    const foreman = ctx.foremenById.get(id);
    const name = foreman && typeof foreman.name === 'string' && foreman.name ? foreman.name : id;
    return { custodyForemanId: id, custodyForeman: name };
  }

  /**
   * @param {AnyDoc} row
   * @param {Ctx} ctx
   * @param {DateSource} dateSource
   * @returns {StatusKey[]}
   */
  function statusKeysOf(row, ctx, dateSource) {
    /** @type {StatusKey[]} */
    const keys = [];
    const source = ctx.currentSource;
    if (source === 'entry') {
      if (row.isReversal) keys.push('entryReversal');
      else if (ctx.reversedEntryIds.has(text(row.id))) keys.push('entryReversed');
    } else if (source === 'agreement') {
      if (text(row.id).startsWith('rev_') || text(row.reversesId)) keys.push('revMarker');
    } else if (source === 'contractTxn') {
      addContractKeys(/** @type {FoldDoc} */ (row), ctx, keys);
    }
    keys.push(ctx.outbox.has(text(row.id)) ? 'unsent' : 'sent');
    if (source === 'contractTxn' && preStart(/** @type {FoldDoc} */ (row), ctx)) keys.push('preStart');
    if (dateSource === 'server') keys.push('dateServer');
    else if (dateSource === 'phone') keys.push('datePhone');
    return keys;
  }

  /**
   * @param {FoldDoc} row
   * @param {Ctx} ctx
   * @param {StatusKey[]} keys
   */
  function addContractKeys(row, ctx, keys) {
    const index = ctx.index;
    if (!row || typeof row.id !== 'string' || hasErr(index.syncErrors, row.id)) return;
    if (!Accounts.rowLive(row, index)) {
      if (liveMarker(row, index, 'rej')) keys.push('rejected');
      else if (liveMarker(row, index, 'rev')) keys.push('reversed');
      else if (replacedBySup(row, index)) keys.push('supReplaced');
    } else if (Accounts.rowCounts(row, index)) {
      keys.push('approved');
    } else if (liveMarker(row, index, 'rej')) {
      keys.push('rejected');
    } else if (liveMarker(row, index, 'rev')) {
      keys.push('reversed');
    } else if (markerKind(row) === 'rev') keys.push('revMarker');
    else if (markerKind(row) === 'rej') keys.push('rejMarker');
    else if (markerKind(row) === 'revw') keys.push('revwMarker');
    if (isSup(row)) keys.push('supNew');
    const bal = ctx.balancesAll;
    if (bal.pendingIds.indexOf(row.id) !== -1) keys.push('pending');
    if (bal.unreviewedCashIds.indexOf(row.id) !== -1) keys.push('unreviewed');
    if (bal.overLimitIds.indexOf(row.id) !== -1 && row.purpose === 'payLabor') keys.push('overRefund');
    if (bal.overLimitIds.indexOf(row.id) !== -1 && row.purpose === 'approveLabor') keys.push('overDeduct');
  }

  /**
   * @param {Ctx} ctx
   * @returns {{ received: number, spent: number, due: number, totalCost: number, profit: number }}
   */
  function figures(ctx) {
    const legacy = Ledger.totals(ctx.counted).spent;
    const start = DAY.test(ctx.start) ? ctx.start : null;
    const receivedRaw = Ledger.projectSummary(ctx.input.user, ctx.counted).received;
    const received = typeof receivedRaw === 'number' ? receivedRaw : 0;
    const spent = Accounts.projectCost(ctx.pid, legacy, ctx.input.accountTxns || [], ctx.errors, start);
    const due = Accounts.projectDue(ctx.pid, ctx.input.accountTxns || [], ctx.errors, start);
    return { received, spent, due, totalCost: spent + due, profit: received - (spent + due) };
  }

  /** @param {Ctx} ctx @returns {{ refusedEntries: number, refusedContractDocs: number }} */
  function refusedCounts(ctx) {
    let refusedEntries = 0;
    for (const entry of ctx.input.entries || []) {
      if (entry && entry.projectId === ctx.pid && hasErr(ctx.errors, entry.id)) refusedEntries += 1;
    }
    let refusedContractDocs = 0;
    for (const doc of Object.values(ctx.index.byId)) {
      if (!hasErr(ctx.errors, doc.id)) continue;
      if (doc.projectId === ctx.pid) refusedContractDocs += 1;
      else if (markerKind(doc) === 'rej') {
        const target = targetDoc(doc, ctx.index);
        if (target && target.projectId === ctx.pid) refusedContractDocs += 1;
      }
    }
    return { refusedEntries, refusedContractDocs };
  }

  /**
   * @param {Ctx} ctx
   * @returns {{ people: ProjectExportPerson[], peopleNetSum: number, peopleBasisSum: number, balanceDiff: number }}
   */
  function peopleOf(ctx) {
    /** @type {Set<string>} */
    const ids = new Set();
    for (const row of ctx.input.accountTxns || []) {
      if (row && row.projectId === ctx.pid && typeof row.partyId === 'string' && row.partyId) ids.add(row.partyId);
    }
    for (const doc of ctx.input.agreements || []) {
      if (doc && doc.projectId === ctx.pid && typeof doc.partyId === 'string' && doc.partyId) ids.add(doc.partyId);
    }
    /** @type {ProjectExportPerson[]} */
    const people = [];
    for (const partyId of ids) {
      const bal = Accounts.balances(ctx.input.accountTxns || [], { partyId, projectId: ctx.pid, syncErrors: ctx.errors });
      people.push(personLine(partyId, partyName(partyId, ctx), bal, ctx.basisByParty.get(partyId) || 0));
    }
    if (ctx.basisByParty.has('')) people.push(personLine('', '', emptyBalance(), ctx.basisByParty.get('') || 0));
    people.sort((a, b) => cmp(a.partyId, b.partyId));
    let peopleNetSum = 0;
    let peopleBasisSum = 0;
    for (const person of people) {
      peopleNetSum += person.net;
      peopleBasisSum += person.projectBasis;
    }
    return { people, peopleNetSum, peopleBasisSum, balanceDiff: peopleNetSum - peopleBasisSum };
  }

  /** @param {Ctx} ctx @returns {ProjectExportForeman[]} */
  function foremenOf(ctx) {
    /** @type {Set<string>} */
    const assigned = new Set();
    for (const foreman of ctx.input.foremen || []) {
      if (foreman && foreman.id && foreman.projectId === ctx.pid) assigned.add(foreman.id);
    }
    /** @type {Map<string, number>} */
    const spentHere = new Map();
    for (const entry of ctx.counted) {
      if (entry.direction !== 'expense' || typeof entry.foremanId !== 'string' || !entry.foremanId) continue;
      const amount = typeof entry.amount === 'number' && Number.isFinite(entry.amount) ? entry.amount : 0;
      const signed = amount * Ledger.effect(entry);
      spentHere.set(entry.foremanId, (spentHere.get(entry.foremanId) || 0) + signed);
    }
    /** @type {Set<string>} */
    const ids = new Set(assigned);
    for (const id of spentHere.keys()) ids.add(id);
    /** @type {ProjectExportForeman[]} */
    const foremen = [];
    for (const foremanId of ids) {
      const known = ctx.foremenById.get(foremanId);
      const balance = Ledger.foremanBalance(foremanId, ctx.input.foremanMoves || [], ctx.input.entries || [], ctx.errors);
      foremen.push({
        foremanId,
        name: known && typeof known.name === 'string' && known.name ? known.name : foremanId,
        otherProject: !assigned.has(foremanId),
        remaining: balance.remaining,
        owedToForeman: balance.owedToForeman,
        spentHere: spentHere.get(foremanId) || 0,
        spentAll: spentAllOf(foremanId, ctx),
      });
    }
    foremen.sort((a, b) => cmp(a.foremanId, b.foremanId));
    return foremen;
  }

  /**
   * @param {ProjectExportRow[]} rows
   * @param {{ received: number, spent: number, due: number }} figs
   * @param {ProjectExportInput['screen']} screen
   * @returns {ProjectExportSummary['checks']}
   */
  function checksOf(rows, figs, screen) {
    let receivedRows = 0;
    let spentRows = 0;
    let dueRows = 0;
    for (const row of rows) {
      if (row.bucket === 'received') receivedRows += row.signedAmount;
      if (row.bucket === 'spent') spentRows += row.signedAmount;
      dueRows += row.dueEffect;
    }
    const rowsOk = receivedRows === figs.received && spentRows === figs.spent && dueRows === figs.due;
    const screenOk = !screen || (screen.received === figs.received && screen.spent === figs.spent && screen.due === figs.due);
    return { receivedRows, spentRows, dueRows, ok: rowsOk && screenOk };
  }

  /**
   * @param {ProjectExportRow} a
   * @param {ProjectExportRow} b
   * @returns {number}
   */
  function compareRows(a, b) {
    const source = SOURCE_ORDER[a.source] - SOURCE_ORDER[b.source];
    if (source) return source;
    const date = cmp(a.date, b.date);
    if (date) return date;
    return cmp(a.id, b.id);
  }

  /**
   * @param {FoldDoc} row
   * @param {Ctx} ctx
   * @returns {boolean}
   */
  function inThisProject(row, ctx) {
    if (hasErr(ctx.errors, row.id)) return false;
    if (row.projectId === ctx.pid) return true;
    if (markerKind(row) !== 'rej') return false;
    const target = targetDoc(row, ctx.index);
    return !!(target && target.projectId === ctx.pid);
  }

  /**
   * @param {FoldDoc} row
   * @param {Ctx} ctx
   * @returns {{ signedAmount: number, dueEffect: number, bucket: ExportBucket }}
   */
  function moneyOf(row, ctx) {
    const effect = ctx.effects.get(row.id);
    if (!effect) return { signedAmount: 0, dueEffect: 0, bucket: 'none' };
    const dueEffect = effect.approved - effect.deduct - effect.cash;
    if (cashPurpose(row.purpose)) return { signedAmount: effect.cash, dueEffect, bucket: 'spent' };
    return { signedAmount: 0, dueEffect, bucket: 'none' };
  }

  /**
   * @param {Omit<ProjectExportRow, 'returnsEntryId' | 'refundTo'>} row
   * @returns {Omit<ProjectExportRow, 'returnsEntryId' | 'refundTo'>}
   */
  function finish(row) {
    if (row.bucket === 'none') row.signedAmount = 0;
    return row;
  }

  /**
   * @param {string} id
   * @param {Ctx} ctx
   * @returns {string}
   */
  function entryReversedBy(id, ctx) {
    /** @type {string[]} */
    const hits = [];
    for (const entry of ctx.counted) {
      if (entry.isReversal && entry.reversesEntryId === id && typeof entry.id === 'string') hits.push(entry.id);
    }
    hits.sort();
    return hits[0] || '';
  }

  /**
   * @param {FoldDoc} row
   * @param {RowIndex} index
   * @returns {string}
   */
  function reversedByOf(row, index) {
    /** @type {string[]} */
    const live = [];
    /** @type {string[]} */
    const any = [];
    for (const id of (index.byReversesId[row.id] || []).slice().sort()) {
      const doc = index.byId[id];
      if (!doc || markerKind(doc) !== 'rev') continue;
      any.push(id);
      if (Accounts.rowLive(doc, index)) live.push(id);
    }
    return live[0] || any[0] || '';
  }

  /** @param {FoldDoc} row @returns {string} */
  function reversalTarget(row) {
    if (markerKind(row) === 'rev') return text(row.reversesId) || sliceMarker(row.id);
    if (markerKind(row) === 'rej') return text(row.targetId) || sliceMarker(row.id);
    return '';
  }

  /**
   * @param {FoldDoc | undefined} row
   * @param {RowIndex} index
   * @returns {string}
   */
  function chainAgreementId(row, index) {
    if (!row) return '';
    if (row.purpose === 'deduct') return agreementOfApproval(text(row.targetId), index);
    if (row.purpose === 'approveLabor') return agreementOfApproval(row.id, index);
    return text(row.agreementId);
  }

  /**
   * @param {string} approvalId
   * @param {RowIndex} index
   * @returns {string}
   */
  function agreementOfApproval(approvalId, index) {
    if (!approvalId) return '';
    const approval = index.byId[approvalId];
    if (approval && typeof approval.agreementId === 'string') return approval.agreementId;
    const bodyId = approval && typeof approval.targetId === 'string' ? approval.targetId : '';
    const body = bodyId ? index.byId[bodyId] : undefined;
    return body && typeof body.agreementId === 'string' ? body.agreementId : '';
  }

  /**
   * @param {string} agreementId
   * @param {ContractLink} link
   * @param {Ctx} ctx
   * @returns {{ contract: string, contractLink: ContractLink }}
   */
  function nameLink(agreementId, link, ctx) {
    const contract = agreementId ? agreementName(agreementId, ctx) : '';
    if (!contract) return { contract: '', contractLink: 'none' };
    return { contract, contractLink: link };
  }

  /**
   * @param {string} id
   * @param {Ctx} ctx
   * @returns {string}
   */
  function agreementName(id, ctx) {
    const doc = ctx.agreementsById.get(id);
    if (!doc) return '';
    const description = text(doc.description).trim();
    if (description) return description;
    const party = partyName(text(doc.partyId), ctx);
    const word = methodWord(text(doc.method));
    if (party && word) return party + ' · ' + word;
    return party || word;
  }

  /** @param {string} method @returns {string} */
  function methodWord(method) {
    return AccountsView && typeof AccountsView.methodWord === 'function' ? AccountsView.methodWord(method) : '';
  }

  /**
   * @param {AgreementDoc} doc
   * @returns {{ amount: number | null, qty: number | null }}
   */
  function agreementTerms(doc) {
    if (doc.method === 'lump') return { amount: num(doc.lumpAmount), qty: null };
    if (doc.method === 'unit') return { amount: num(doc.unitRate), qty: num(doc.unitQty) };
    if (doc.method === 'daily') return { amount: num(doc.dayRate), qty: null };
    if (doc.method === 'milestone') return { amount: num(doc.milestoneAmount), qty: null };
    return { amount: null, qty: null };
  }

  /** @param {FoldDoc} row @returns {string} */
  function settleMeasurementId(row) {
    if (typeof row.targetId === 'string' && row.targetId.length > 0) return row.targetId;
    if (typeof row.id !== 'string' || !row.id.startsWith('stl_')) return '';
    const rest = row.id.slice(4);
    const cut = rest.lastIndexOf('_');
    if (cut <= 0) return '';
    const generation = rest.slice(cut + 1);
    if (!/^[1-9]$/.test(generation)) return '';
    return rest.slice(0, cut);
  }

  /**
   * @param {FoldDoc} row
   * @param {RowIndex} index
   * @param {'rev' | 'rej'} kind
   * @returns {boolean}
   */
  function liveMarker(row, index, kind) {
    const bag = kind === 'rev' ? index.byReversesId : index.byTargetId;
    for (const id of bag[row.id] || []) {
      const doc = index.byId[id];
      if (!doc || markerKind(doc) !== kind || !Accounts.rowLive(doc, index)) continue;
      if (kind === 'rev' && (doc.id === 'rev_' + row.id || doc.reversesId === row.id)) return true;
      if (kind === 'rej' && (doc.id === 'rej_' + row.id || doc.targetId === row.id)) return true;
    }
    return false;
  }

  /**
   * @param {FoldDoc} row
   * @param {RowIndex} index
   * @returns {boolean}
   */
  function replacedBySup(row, index) {
    for (const id of index.bySupersedesId[row.id] || []) {
      const doc = index.byId[id];
      if (!doc || !isSup(doc) || !Accounts.rowLive(doc, index)) continue;
      if (doc.id === 'sup_' + row.id || doc.supersedesId === row.id) return true;
    }
    return false;
  }

  /**
   * @param {FoldDoc | undefined} row
   * @param {RowIndex} index
   * @returns {FoldDoc | undefined}
   */
  function targetDoc(row, index) {
    if (!row) return undefined;
    const id = text(row.targetId) || sliceMarker(row.id);
    return id ? index.byId[id] : undefined;
  }

  /** @param {FoldDoc} row @param {Ctx} ctx @returns {boolean} */
  function preStart(row, ctx) {
    if (markerKind(row) || isSup(row)) return false;
    if (row.purpose !== 'approveLabor' && row.purpose !== 'deduct') return false;
    return !onOrAfterStart(row, ctx.start);
  }

  /** @param {FoldDoc} row @param {string} start @returns {boolean} */
  function onOrAfterStart(row, start) {
    return typeof row.txnDate === 'string' && DAY.test(row.txnDate) && row.txnDate >= start;
  }

  /** @param {FoldDoc | null | undefined} row @returns {'rev' | 'rej' | 'revw' | ''} */
  function markerKind(row) {
    if (!row) return '';
    if (row.kind === 'rev' || row.kind === 'rej' || row.kind === 'revw') return row.kind;
    if (typeof row.id !== 'string') return '';
    if (row.id.startsWith('rev_')) return 'rev';
    if (row.id.startsWith('rej_')) return 'rej';
    if (row.id.startsWith('revw_')) return 'revw';
    return '';
  }

  /** @param {FoldDoc | null | undefined} row @returns {boolean} */
  function isSup(row) {
    return !!row && (row.kind === 'sup' || (typeof row.id === 'string' && row.id.startsWith('sup_')));
  }

  /** @param {FoldDoc} row @returns {boolean} */
  function cashFamily(row) {
    return cashPurpose(row.purpose) || markerKind(row) === 'revw';
  }

  /** @param {string | undefined} purpose @returns {boolean} */
  function cashPurpose(purpose) {
    return purpose === 'payLabor' || purpose === 'advanceLabor' || purpose === 'returnAdvance' || purpose === 'refundLabor';
  }

  /**
   * @param {string} partyId
   * @param {string} name
   * @param {Balance} bal
   * @param {number} projectBasis
   * @returns {ProjectExportPerson}
   */
  function personLine(partyId, name, bal, projectBasis) {
    return {
      partyId,
      name,
      net: bal.net,
      projectBasis,
      approvedLabor: bal.approvedLabor,
      payments: bal.payments,
      advancesPaid: bal.advancesPaid,
      cashReturned: bal.cashReturned,
      refunds: bal.refunds,
      deductions: bal.deductions,
      openAdvances: bal.openAdvances,
    };
  }

  /** @returns {Balance} */
  function emptyBalance() {
    return {
      net: 0,
      payableGross: 0,
      payable: 0,
      recoverable: 0,
      openAdvances: 0,
      netAdvances: 0,
      approvedLabor: 0,
      payments: 0,
      refunds: 0,
      advancesPaid: 0,
      cashReturned: 0,
      deductions: 0,
      settlements: 0,
      overLimitIds: [],
      unreviewedCashIds: [],
      pendingIds: [],
    };
  }

  /** @param {ProjectExportInput} input */
  function legacyCardsOf(input) {
    return (input.legacyCards || [])
      .slice()
      .sort((a, b) => cmp(text(a && a.id), text(b && b.id)))
      .map(card => ({
        id: text(card && card.id),
        name: text(card && card.name),
        agreed: num(card && card.agreed),
        paid: num(card && card.paid),
        remaining: num(card && card.remaining),
      }));
  }

  /** @param {unknown} value @returns {number | null} */
  function finite(value) {
    const n = typeof value === 'number' ? value : NaN;
    return Number.isFinite(n) ? n : null;
  }

  /** @param {unknown} value @returns {number | null} */
  function num(value) {
    return typeof value === 'number' && Number.isFinite(value) ? value : null;
  }

  /** @param {AnyDoc} doc @returns {string} */
  function enteredAtOf(doc) {
    if (typeof doc.createdAtDevice === 'number' && Number.isFinite(doc.createdAtDevice)) return Ledger.baghdadStamp(doc.createdAtDevice);
    if (typeof doc.createdAtServer === 'number' && Number.isFinite(doc.createdAtServer)) return Ledger.baghdadStamp(doc.createdAtServer);
    return '';
  }

  /** @param {string} partyId @param {Ctx} ctx @returns {string} */
  function partyName(partyId, ctx) {
    if (!partyId) return '';
    const party = ctx.partiesById.get(partyId);
    return party && typeof party.name === 'string' ? party.name : '';
  }

  /** @param {string} id @returns {string} */
  function sliceMarker(id) {
    const at = id.indexOf('_');
    return at >= 0 ? id.slice(at + 1) : '';
  }

  /**
   * Key-present: any value, including a falsy one. Moves and spentAll use `refused`, the truthy test.
   * @param {Record<string, unknown> | Readonly<Record<string, unknown>>} bag
   * @param {string | undefined} id
   * @returns {boolean}
   */
  function hasErr(bag, id) {
    return typeof id === 'string' && id.length > 0 && Object.prototype.hasOwnProperty.call(bag, id);
  }

  /**
   * Truthy refusal, the same test as Ledger.countedEntries. `hasErr` is key-present; this one is not.
   * @param {Record<string, unknown>} err
   * @param {unknown} id
   * @returns {boolean}
   */
  function refused(err, id) {
    return typeof id === 'string' && id.length > 0 && Object.hasOwn(err, id) && !!err[id];
  }

  /** @param {unknown} value @returns {string} */
  function text(value) {
    return typeof value === 'string' ? value : '';
  }

  /** @param {string} a @param {string} b @returns {number} */
  function cmp(a, b) {
    if (a < b) return -1;
    if (a > b) return 1;
    return 0;
  }

  const HEADER_BASE = [
    'المصدر', 'الرقم', 'التاريخ', 'اسم المشروع', 'الطرف', 'العقد', 'النوع', 'الكمية', 'المبلغ', 'المبلغ بإشارته', 'أثر المستحق',
    'يحسب في', 'البيان', 'قيد عكسي', 'رقم المعكوس', 'عكسه القيد', 'الحالة', 'أدخله', 'وقت إنشاء القيد', 'مربوط بالسطر', 'من عهدة',
  ];
  const HEADER = Ledger.RETURNS_ON
    ? HEADER_BASE.concat(['قيد الشراء المرتجع منه', 'جهة الاسترداد'])
    : HEADER_BASE;
  /** @type {Readonly<Record<ExportSource, string>>} */
  const SOURCE_WORD = { entry: 'قيد', contractTxn: 'حركة مقاول', agreement: 'عقد', legacyContract: 'عقد قديم' };
  /** @type {Readonly<Record<ExportBucket, string>>} */
  const BUCKET_WORD = { received: 'المقبوض', spent: 'المصروف', none: 'لا يحسب' };
  /** @type {Readonly<Record<string, string>>} */
  const PURPOSE_WORD = {
    laborQty: 'كمية عمل',
    approveLabor: 'عمل معتمد',
    payLabor: 'مدفوع للعمل',
    refundLabor: 'المُرجَع من الدفعة نقداً',
    advanceLabor: 'السلف المصروفة له',
    returnAdvance: 'المُرجَع من السلف نقداً',
    deduct: 'الخصومات ومرتجعات المواد',
    approveDeduct: 'اعتماد خصم',
    settle: 'تسوية سلفة',
  };
  /** §4c, frozen. Exported only so §7a-15 can assert it. @type {Readonly<Record<StatusKey, string>>} */
  const STATUS_WORDS = {
    approved: 'معتمد',
    rejected: 'مرفوض',
    reversed: 'معكوس',
    pending: 'بانتظار الاعتماد',
    unreviewed: 'غير مدقّق',
    unsent: 'لم يُرسل',
    sent: 'مُرسَل',
    overRefund: 'المُرجَع أكبر من الدفعة',
    overDeduct: 'الخصم أكبر من العمل المعتمد',
    entryReversal: 'قيد عكسي',
    entryReversed: 'معكوس',
    revMarker: 'قيد عكسي',
    rejMarker: 'رفض السطر',
    revwMarker: 'تدقيق',
    supNew: 'نسخة جديدة',
    supReplaced: 'انحطت بداله نسخة جديدة',
    preStart: 'قبل بداية حساب الكلفة',
    dateServer: 'التاريخ يوم تسجيله بالسيرفر',
    datePhone: 'التاريخ يوم إدخاله بالتلفون',
  };
  const STATUS_SEP = ' — ';
  const DUE_FOR_CONTRACTORS = 'المستحق للمقاولين';
  const DUE_OVER_ADVANCES = 'سلف زايدة على المقاولين';
  const REVERSAL_NOTE = 'القيد العكسي يطلع سطرين يلغي واحد الثاني. حركة المقاول المعكوسة أو المرفوضة تطلع بصفر بالمبلغ بإشارته وصفر بأثر المستحق.';
  const DIR_FOR = 'مستحق له';
  const DIR_ON = 'مستحق عليه';

  /**
   * @param {readonly unknown[]} cells
   * @returns {string}
   */
  function joinCells(cells) {
    return cells.map(value => Ledger.csvCell(value)).join(',');
  }

  /**
   * @param {number} due
   * @returns {string}
   */
  function dueLabel(due) {
    return due < 0 ? DUE_OVER_ADVANCES : DUE_FOR_CONTRACTORS;
  }

  /**
   * @param {number} amount
   * @returns {string}
   */
  function dirWord(amount) {
    if (amount > 0) return DIR_FOR;
    if (amount < 0) return DIR_ON;
    return '';
  }

  /**
   * @param {ProjectExportRow} row
   * @returns {string}
   */
  function typeWord(row) {
    if (row.source === 'entry') {
      const info = Ledger.ENTRY_TYPES[row.typeKey];
      return info && typeof info.label === 'string' && info.label ? info.label : row.typeKey;
    }
    if (row.source === 'contractTxn') {
      return Object.prototype.hasOwnProperty.call(PURPOSE_WORD, row.typeKey) ? PURPOSE_WORD[row.typeKey] : row.typeKey;
    }
    if (row.source === 'agreement') {
      const word = methodWord(row.agreementMethod);
      if (word) return 'عقد عمل · ' + word;
      return row.agreementMethod || row.typeKey;
    }
    if (row.source === 'legacyContract') return 'المتفق عليه';
    return row.typeKey;
  }

  /**
   * «مُرسَل» only on a plain entry. «لم يُرسل» stays on every source.
   * @param {ProjectExportRow} row
   * @returns {string}
   */
  function statusCell(row) {
    /** @type {StatusKey[]} */
    const keys = [];
    for (const key of row.statusKeys) {
      if (key === 'sent') {
        const plainEntry = row.source === 'entry' && row.statusKeys.indexOf('entryReversal') < 0 && row.statusKeys.indexOf('entryReversed') < 0;
        if (!plainEntry) continue;
      }
      keys.push(key);
    }
    return keys.map(key => STATUS_WORDS[key] || key).join(STATUS_SEP);
  }

  /**
   * @param {ProjectExportRow} row
   * @returns {string}
   */
  function rowLine(row) {
    const source = Object.prototype.hasOwnProperty.call(SOURCE_WORD, row.source) ? SOURCE_WORD[row.source] : row.source;
    const bucket = Object.prototype.hasOwnProperty.call(BUCKET_WORD, row.bucket) ? BUCKET_WORD[row.bucket] : row.bucket;
    /** @type {unknown[]} */
    const cells = [
      source, row.id, row.date, row.projectName, row.person, row.contract, typeWord(row), row.qty, row.amount, row.signedAmount,
      row.dueEffect, bucket, row.description, row.isReversal ? 'نعم' : 'لا', row.reversesId, row.reversedById, statusCell(row),
      row.enteredBy, row.enteredAt, row.linkedId, row.custodyForeman,
    ];
    if (Ledger.RETURNS_ON) cells.push(row.returnsEntryId, row.refundTo);
    return joinCells(cells);
  }

  const SPENT_ALL = 'إجمالي المصروف بكل المشاريع';
  const MOVE_TITLE = 'حركات عُهد الخلفات (سلف وتسديد ومرتجع — لا تُحسب بكلفة المشروع)';
  const MOVE_EMPTY = 'لا توجد حركات عهدة';
  /** @type {Readonly<Record<'advance' | 'settle' | 'return', string>>} */
  const MOVE_KIND_WORD = { advance: 'سلفة', settle: 'تسديد', return: 'مرتجع للشركة' };
  const MOVE_HEADER = [
    'التاريخ', 'اسم الخلفة', 'النوع', 'المبلغ', 'المبلغ بإشارته', 'أثر العهدة', 'البيان', 'قيد عكسي', 'رقم المعكوس',
    'عكسها الحركة', 'الحالة', 'الرقم',
  ];

  /**
   * @param {number} n
   * @returns {number}
   */
  function zero(n) {
    return n === 0 ? 0 : n;
  }

  /**
   * @param {ProjectExportForeman} foreman
   * @returns {string}
   */
  function foremanCsvName(foreman) {
    return foreman.otherProject ? foreman.name + ' (خلفة مشروع ثاني)' : foreman.name;
  }

  /**
   * All-project expense total for one foreman. Built on countedEntries so a falsy error value stays in.
   * @param {string} foremanId
   * @param {Ctx} ctx
   * @returns {number}
   */
  function spentAllOf(foremanId, ctx) {
    let sum = 0;
    for (const entry of Ledger.countedEntries(ctx.input.entries, ctx.errors)) {
      if (!entry || entry.foremanId !== foremanId || entry.direction !== 'expense') continue;
      if (typeof entry.amount !== 'number' || !Number.isFinite(entry.amount)) continue;
      sum += entry.amount * Ledger.effect(entry);
    }
    return zero(sum);
  }

  /**
   * Same order as dateOf: own YYYY-MM-DD, then the Baghdad day of the server stamp, then the phone stamp.
   * @param {ForemanMove} move
   * @returns {{ date: string, dateSource: DateSource }}
   */
  function moveDateOf(move) {
    const own = typeof move.date === 'string' ? move.date : '';
    if (DAY.test(own)) return { date: own, dateSource: 'own' };
    const server = finite(move.createdAtServer);
    if (server !== null) {
      const day = Ledger.baghdadStamp(server).slice(0, 10);
      if (DAY.test(day)) return { date: day, dateSource: 'server' };
    }
    const phone = finite(move.createdAtDevice);
    if (phone !== null) {
      const day = Ledger.baghdadStamp(phone).slice(0, 10);
      if (DAY.test(day)) return { date: day, dateSource: 'phone' };
    }
    return { date: '', dateSource: 'none' };
  }

  /**
   * Column 10 follows a truthy isReversal. Columns 8 and 11 stay on === true, matching the custody CSV.
   * @param {Ctx} ctx
   * @param {ProjectExportForeman[]} foremen
   * @returns {ProjectExportForemanMove[]}
   */
  function foremanMovesOf(ctx, foremen) {
    /** @type {Map<string, ProjectExportForeman>} */
    const listed = new Map();
    for (const foreman of foremen) listed.set(foreman.foremanId, foreman);
    /** @type {ForemanMove[]} */
    const live = [];
    for (const move of ctx.input.foremanMoves || []) {
      if (!move || typeof move.id !== 'string' || move.id === '') continue;
      if (refused(ctx.errors, move.id)) continue;
      if (typeof move.foremanId !== 'string' || !listed.has(move.foremanId)) continue;
      if (move.kind !== 'advance' && move.kind !== 'settle' && move.kind !== 'return') continue;
      live.push(move);
    }
    /** @type {Map<string, string>} */
    const reversedBy = new Map();
    const reversalRows = live.filter(move => move.isReversal && typeof move.reversesMoveId === 'string' && move.reversesMoveId !== '');
    reversalRows.sort((a, b) => cmp(text(a.id), text(b.id)));
    for (const rev of reversalRows) {
      const target = /** @type {string} */ (rev.reversesMoveId);
      if (!reversedBy.has(target)) reversedBy.set(target, text(rev.id));
    }
    /** @type {ProjectExportForemanMove[]} */
    const out = [];
    for (const move of live) {
      const foreman = listed.get(/** @type {string} */ (move.foremanId));
      if (!foreman) continue;
      const when = moveDateOf(move);
      const kind = /** @type {'advance' | 'settle' | 'return'} */ (move.kind);
      /** @type {number | null} */
      let amount = null;
      /** @type {number | null} */
      let signedAmount = null;
      /** @type {number | null} */
      let custodyEffect = null;
      if (typeof move.amount === 'number' && Number.isFinite(move.amount)) {
        amount = move.amount;
        const signed = zero(move.amount * Ledger.moveSign(move));
        signedAmount = signed;
        custodyEffect = zero(kind === 'return' ? -signed : signed);
      }
      const strictReversal = move.isReversal === true;
      const truthyReversal = !!move.isReversal;
      /** @type {StatusKey[]} */
      const statusKeys = [];
      if (strictReversal) statusKeys.push('entryReversal');
      else if (!truthyReversal && reversedBy.has(text(move.id))) statusKeys.push('entryReversed');
      if (ctx.outbox.has(text(move.id))) statusKeys.push('unsent');
      if (when.dateSource === 'server') statusKeys.push('dateServer');
      else if (when.dateSource === 'phone') statusKeys.push('datePhone');
      const device = move.createdAtDevice;
      out.push({
        id: text(move.id),
        foremanId: foreman.foremanId,
        foremanName: foremanCsvName(foreman),
        kind,
        date: when.date,
        dateSource: when.dateSource,
        amount,
        signedAmount,
        custodyEffect,
        note: strictReversal ? (typeof move.reversalReason === 'string' ? move.reversalReason : '') : text(move.note),
        isReversal: strictReversal,
        reversesId: truthyReversal && typeof move.reversesMoveId === 'string' ? move.reversesMoveId : '',
        reversedById: truthyReversal ? '' : reversedBy.get(text(move.id)) || '',
        statusKeys,
        sortDevice: typeof device === 'number' && Number.isFinite(device) ? device : 0,
      });
    }
    out.sort((a, b) => {
      const emptyA = a.date === '' ? 1 : 0;
      const emptyB = b.date === '' ? 1 : 0;
      if (emptyA !== emptyB) return emptyA - emptyB;
      const byDate = cmp(a.date, b.date);
      if (byDate) return byDate;
      const byForeman = cmp(a.foremanId, b.foremanId);
      if (byForeman) return byForeman;
      if (a.sortDevice !== b.sortDevice) return a.sortDevice < b.sortDevice ? -1 : 1;
      return cmp(a.id, b.id);
    });
    return out;
  }

  /**
   * @param {ProjectExportForemanMove} item
   * @returns {string}
   */
  function foremanMoveLine(item) {
    /** @type {string[]} */
    const words = [];
    for (const key of item.statusKeys) words.push(STATUS_WORDS[key] || key);
    return joinCells([
      item.date,
      item.foremanName,
      MOVE_KIND_WORD[item.kind],
      item.amount == null ? '' : item.amount,
      item.signedAmount == null ? '' : item.signedAmount,
      item.custodyEffect == null ? '' : item.custodyEffect,
      item.note,
      item.isReversal === true ? 'نعم' : 'لا',
      item.reversesId,
      item.reversedById,
      words.join(STATUS_SEP),
      item.id,
    ]);
  }

  /**
   * @param {ProjectExportSummary} summary
   * @returns {string[]}
   */
  function foremanMoveLines(summary) {
    /** @type {string[]} */
    const lines = ['', joinCells([MOVE_TITLE]), joinCells(MOVE_HEADER)];
    if (summary.foremanMoves.length === 0) lines.push(joinCells([MOVE_EMPTY]));
    else for (const item of summary.foremanMoves) lines.push(foremanMoveLine(item));
    return lines;
  }

  /**
   * @param {ProjectExportSummary} summary
   * @returns {string[]}
   */
  function summaryLines(summary) {
    const label = dueLabel(summary.due);
    /** @type {string[]} */
    const lines = [
      joinCells(['الملخص', summary.projectName]),
      joinCells(['المقبوض', summary.received]),
      joinCells(['المصروف', summary.spent]),
      joinCells([label, Math.abs(summary.due)]),
      joinCells(['الكلفة الكلية', summary.totalCost]),
      joinCells(['الربح', summary.profit]),
      joinCells(['رفضها السيرفر وما داخلة بالملف', 'قيود: ' + summary.refusedEntries + ' · حركات مقاولين: ' + summary.refusedContractDocs]),
      joinCells([REVERSAL_NOTE]),
      '',
      joinCells([
        'الطرف', 'الرصيد المستحق', '', 'الرصيد بحساب كلفة المشروع', '', 'مجموع العمل المعتمد', 'مجموع المدفوع للعمل',
        'السلف المصروفة له', 'المُرجَع من السلف نقداً', 'المُرجَع من الدفعة نقداً', 'الخصومات ومرتجعات المواد', 'سلف قائمة عليه',
      ]),
    ];
    for (const person of summary.people) {
      lines.push(joinCells([
        person.name, person.net, dirWord(person.net), person.projectBasis, dirWord(person.projectBasis), person.approvedLabor,
        person.payments, person.advancesPaid, person.cashReturned, person.refunds, person.deductions, person.openAdvances,
      ]));
    }
    lines.push(joinCells([
      'مجموع أرصدة الأشخاص', summary.peopleNetSum, dirWord(summary.peopleNetSum), summary.peopleBasisSum, dirWord(summary.peopleBasisSum),
    ]));
    if (summary.balanceDiff !== 0) {
      lines.push(joinCells([
        'الفرق بين الرصيدين', summary.balanceDiff, 'سببه عمل معتمد قبل بداية حساب الكلفة', 'بداية حساب الكلفة', summary.start == null ? '' : summary.start,
      ]));
    }
    if (summary.foremen.length > 0) {
      lines.push('');
      lines.push(joinCells(['خلفات المشروع (رصيدهم لكل المشاريع)']));
      lines.push(joinCells(['اسم الخلفة', 'المتبقي معه', 'مستحق للخلفة', 'منها بهالمشروع: صرف', SPENT_ALL]));
      for (const foreman of summary.foremen) {
        lines.push(joinCells([
          foremanCsvName(foreman), foreman.remaining, foreman.owedToForeman, foreman.spentHere, foreman.spentAll,
        ]));
      }
      for (const line of foremanMoveLines(summary)) lines.push(line);
    }
    lines.push('');
    lines.push(joinCells(['قيمة العقد', summary.contractValue == null ? 'غير محددة' : summary.contractValue, 'للمعلومات فقط']));
    lines.push(joinCells(['المقاولون', 'المتفق عليه', 'المدفوع', 'المتبقي', 'للمعلومات فقط']));
    for (const card of summary.legacyCards) {
      if (card.agreed === null) lines.push(joinCells([card.name, 'المبلغ غير متاح']));
      else lines.push(joinCells([card.name, card.agreed, card.paid, card.remaining]));
    }
    lines.push('');
    lines.push(joinCells([
      'مطابقة الصفوف', 'مطابق', 'المقبوض', summary.checks.receivedRows, 'المصروف', summary.checks.spentRows, label, Math.abs(summary.checks.dueRows),
    ]));
    return lines;
  }

  /**
   * ONE document, ONE csvDocument-style join (shape of public/ledger.js:1013-1015, which is not exported):
   * '\uFEFF' + [HEADER.join(',')].concat(lines).join('\r\n') + '\r\n'. Every cell through Ledger.csvCell.
   * lines = built.rows in built order, then '' (the one empty record that ends the rows range), then the §5b summary block.
   * @param {ProjectExport} built
   * @returns {string}
   */
  function projectExportToCSV(built) {
    const lines = built.rows.map(rowLine);
    lines.push('');
    for (const line of summaryLines(built.summary)) lines.push(line);
    return '\uFEFF' + [HEADER.join(',')].concat(lines).join('\r\n') + '\r\n';
  }

  /**
   * ASCII only, same id cleaning as public/render.js:467.
   * @param {string} projectId
   * @param {string} day YYYY-MM-DD from today()
   * @returns {string}
   */
  function projectExportFilename(projectId, day) {
    const clean = String(projectId).replace(/[^A-Za-z0-9_-]/g, '').slice(0, 64) || 'project';
    return 'aj-project-' + clean + '-' + day + '.csv';
  }

  return { buildProjectExport, projectExportToCSV, projectExportFilename, STATUS_WORDS };
});
