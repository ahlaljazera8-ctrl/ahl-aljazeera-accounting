// Headless Chrome via raw CDP (no npm deps). Run: node --experimental-websocket tests/browser-check.js
const fs = require('fs'); const path = require('path');
const http = require('http');
const { openChrome } = require('./chrome-debug.js');
const { createCdpSession, openCdpSocket, isCdpTimeout, isCdpSocketError } = require('./cdp-session.js');
const BASE = process.env.AJ_BROWSER_BASE || 'http://127.0.0.1:8765/'; const SHOTS = path.join(__dirname, '..', 'shots');
const sleep = ms => new Promise(r => setTimeout(r, ms));
function assertHashLanded(expected, actual) {
  if (expected !== actual) {
    throw new Error('browser-check: location.href is ' + actual + ', expected ' + expected);
  }
}
// Slice 5 guard. Page-side check only: saved amounts show separators on every screen.
// routeList, checkTokens, SKIP, seedLocal, resetLocal, and guard follow PLAN-r3 §5c.
const GUARD_PAGE = String.raw`
(() => {
  const AMOUNT_IDS = ['cp-amount','cp-return','cp-refund','amt','fm-amount','cw-lump','cw-rate','cw-day','cw-mile','contract','sub-amount','am-amount','cc-deduct','cs-amount','rt-amount'];
  const SEEDED_QTY = 12000;
  const NON_AMOUNT_IDS = { 'am-date':'date', 'statement-from':'date', 'cw-qty':'qty (M3)', 'cw-days':'days (M3)', 'cw-per':'unit qty', 'cw-unit':'unit name',
    'person-uid':'uid', 'person-name':'name', 'person-email':'email', 'person-active':'checkbox', 'party':'name', 'party-name':'name', 'sub-name':'name',
    'fm-name':'name', 'fm-person-note':'note', 'fm-note':'note', 'am-note':'note', 'cw-reason':'reason', 'cc-reason':'reason', 'cc-ded-reason':'reason', 'cc-sup-qty':'qty', 'delete-name':'project name',
    'rt-reason':'reason', 'rt-qty':'qty', 'rt-foreman':'select' };
  const DATE = /^\d{4}-\d{2}-\d{2}( \d{2}:\d{2}(:\d{2})?)?$/;
  const TIME = /^\d{2}:\d{2}:\d{2}$/;
  const ID_SHAPE = /^(?=.*[A-Za-z_-])[A-Za-z0-9_-]{1,64}$/;
  const label = el => ((el.parentElement && el.parentElement.querySelector(':scope > span')) || {}).textContent;
  const prevTh = el => (el.previousElementSibling || {}).textContent;
  const exact = re => t => (re.test(String(t).trim()) ? '' : null);
  const SKIP = [
    { why: '«N من M» entry count (render.js:790)', match: el => el.id === 'entry-count', shape: t => {
      const m = String(t).trim().match(/^(\d+) من (\d+)$/);
      if (!m) return null;
      const projectId = (location.hash.slice(1).split('/')[1]) || '';
      const list = Ledger.projectEntryList(me(), projectId, { projects: get(K.projects, []), entries: get(K.entries, []), syncErrors: get(K.syncErrors, {}) || {}, policy: POLICY }, { limit: 1000000 });
      if (!list || Number(m[2]) !== list.total) return null;
      const page = Ledger.PROJECT_ENTRY_PAGE || 50;
      const shown = Number(m[1]);
      if (shown !== Math.min(list.total, page) && shown !== list.total) return null;
      return '';
    } },
    { why: 'rejected count (render.js:978)', match: el => el.id === 'rejected-count', shape: t => {
      if (!/^\d+$/.test(String(t).trim())) return null;
      const rows = Ledger.deletedProjectEntries(me(), get(K.entries, []), get(K.syncErrors, {}) || {}, SyncStatus.PROJECT_DELETED);
      return Number(String(t).trim()) === rows.length ? '' : null;
    } },
    { why: 'agreement qty «الكمية» (accounts-work.js:967)', match: el => el.matches('.kv > b') && label(el) === 'الكمية', shape: t => {
      const text = String(t).trim();
      if (/^\d+$/.test(text) && Number(text) === SEEDED_QTY) return '';
      const grouped = text.match(/^(\d{1,3}(,\d{3})*) د\.ع$/);
      return grouped && Number(grouped[1].replace(/,/g, '')) === SEEDED_QTY ? '' : null;
    } },
    { why: '«المحاولة N من 9» (accounts-work.js:957)', match: el => el.matches('.note') && el.textContent.indexOf('المحاولة') === 0, shape: exact(/^المحاولة \d من 9$/) },
    { why: 'date: entry .meta small.num, kv span.num, bdi.num', match: el => el.matches('.entry .meta > small.num, .kv > span > span.num, bdi.num'), shape: exact(DATE) },
    { why: 'date: kv labelled التاريخ / من / إلى', match: el => el.matches('.kv > b') && ['التاريخ','من','إلى'].includes(label(el)), shape: exact(DATE) },
    { why: 'print: تاريخ القيد date cell', match: el => el.matches('td.num') && prevTh(el) === 'تاريخ القيد', shape: exact(DATE) },
    { why: 'print: وقت التسجيل time cell', match: el => el.matches('td.num') && prevTh(el) === 'وقت التسجيل', shape: exact(TIME) },
    { why: 'print/detail: المعرّف id cell', match: el => el.matches('td.num') && prevTh(el) === 'المعرّف', shape: exact(ID_SHAPE) },
    { why: 'entry row «description · date» (render.js:588): strip trailing date, check the rest', match: el => el.matches('.entry .meta > small:not(.num)') && el.textContent.indexOf(' · ') >= 0,
      shape: t => { const m = String(t).match(/^([\s\S]*) · (\d{4}-\d{2}-\d{2})$/); return m ? m[1] : null; } },
    { why: 'rejected «direction · type · date» (render.js:962): strip date, check the rest', match: el => el.tagName === 'DIV' && el.parentElement && el.parentElement.matches('.card') && /^(مقبوض|مصروف) · /.test(el.textContent),
      shape: t => { const m = String(t).match(/^([\s\S]*) · (\d{4}-\d{2}-\d{2})?$/); return m ? m[1] : null; } },
  ];
  const DIG = '0-9\u0660-\u0669\u06F0-\u06F9';
  const TOK = new RegExp('[' + DIG + '][' + DIG + ',\u066C]*', 'g');
  function bad(t) {
    if (/[\u0660-\u0669\u06F0-\u06F9]/.test(t)) return 'arabic-digit';
    if (/[,\u066C]/.test(t)) return /^\d{1,3}(,\d{3})+$/.test(t) ? '' : 'bad-grouping';
    return t.length >= 4 ? 'ungrouped' : '';
  }
  function checkTokens(text) { return (String(text).match(TOK) || []).map(t => ({ t, why: bad(t) })).filter(x => x.why); }
  window.__checkTokens = checkTokens;
  window.__amountIds = AMOUNT_IDS;
  window.__seededQty = SEEDED_QTY;
  window.__guard = function (lbl, roots) {
    const out = [], skips = {}; let grouped = 0; const done = new Set();
    const push = (where, el, t, why, ctx) => out.push({ label: lbl, hash: location.hash, where, token: t, why, ctx: String(ctx).replace(/\s+/g, ' ').slice(0, 100) });
    const tag = el => el.tagName.toLowerCase() + (el.id ? '#' + el.id : '') + (el.className && typeof el.className === 'string' ? '.' + el.className.trim().split(/\s+/).join('.') : '');
    for (const sel of roots) {
      const root = document.querySelector(sel); if (!root) continue;
      const w = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
      for (let n = w.nextNode(); n; n = w.nextNode()) {
        const el = n.parentElement; if (!el || el.closest('script,style,[hidden]')) continue;
        grouped += (String(n.nodeValue).match(/\d{1,3}(,\d{3})+/g) || []).length;
        const rule = SKIP.find(s => s.match(el));
        if (!rule) { for (const x of checkTokens(n.nodeValue)) push(sel + ' ' + tag(el), el, x.t, x.why, (el.closest('.kv,.entry,tr,.card') || el).innerText); continue; }
        if (done.has(el)) continue; done.add(el);
        const residual = rule.shape(el.textContent);
        if (residual === null) { push(sel + ' ' + tag(el), el, el.textContent.trim().slice(0, 40), 'skip-shape-mismatch: ' + rule.why, el.textContent); continue; }
        skips[rule.why] = (skips[rule.why] || 0) + 1;
        for (const x of checkTokens(residual)) push(sel + ' ' + tag(el) + ' (residual)', el, x.t, x.why, el.textContent);
      }
      for (const i of root.querySelectorAll('input')) {
        if (i.type === 'hidden') continue;
        if (!i.id && i.type === 'checkbox' && i.hasAttribute('data-assign')) { skips['input non-amount: project-assign checkbox'] = (skips['input non-amount: project-assign checkbox'] || 0) + 1; continue; }
        if (!i.id) { push('input(no id)', i, '', 'unlisted-input', i.outerHTML); continue; }
        if (NON_AMOUNT_IDS[i.id]) {
          if (NON_AMOUNT_IDS[i.id] === 'date') {
            const value = String(i.value || '').trim();
            if (value && !DATE.test(value)) { push('input#' + i.id, i, value.slice(0, 40), 'skip-shape-mismatch: date input', value); continue; }
          }
          skips['input non-amount: ' + NON_AMOUNT_IDS[i.id]] = (skips['input non-amount: ' + NON_AMOUNT_IDS[i.id]] || 0) + 1;
          continue;
        }
        if (!AMOUNT_IDS.includes(i.id)) { push('input#' + i.id, i, i.value, 'unlisted-input', i.outerHTML); continue; }
        for (const x of checkTokens(i.value)) push('input#' + i.id, i, x.t, x.why, i.value);
      }
    }
    return { out, skips, grouped };
  };
  window.__seedLocal = async function () {
    await set(K.parties, [{ id: 'p1', name: 'حسن' }]);
    await set(K.agreements, [
      { id: 'ag-lump', partyId: 'p1', projectId: 'p-school', method: 'lump', lumpAmount: 1500000, description: 'لبخ', currency: 'IQD' },
      { id: 'ag-unit', partyId: 'p1', projectId: 'p-school', method: 'unit', unitRate: 25000, unitQty: 1, unitName: 'م2', description: 'كاشي', currency: 'IQD' }]);
    await set(K.accountTxns, [
      { id: 'm1', purpose: 'laborQty', partyId: 'p1', projectId: 'p-school', agreementId: 'ag-unit', qty: SEEDED_QTY, txnDate: '2026-11-01', ledger: 'labor' },
      { id: 'appr_m1', purpose: 'approveLabor', amount: 1500000, targetId: 'm1', partyId: 'p1', projectId: 'p-school', agreementId: 'ag-unit', txnDate: '2026-11-01', ledger: 'labor' },
      { id: 'm2', purpose: 'laborQty', partyId: 'p1', projectId: 'p-school', agreementId: 'ag-unit', qty: SEEDED_QTY, txnDate: '2026-11-05', ledger: 'labor' },
      { id: 'pay1', purpose: 'payLabor', amount: 1250000, partyId: 'p1', projectId: 'p-school', agreementId: 'ag-unit', txnDate: '2026-11-02', ledger: 'labor' },
      { id: 'adv1', purpose: 'advanceLabor', amount: 1100000, partyId: 'p1', projectId: 'p-school', agreementId: 'ag-unit', txnDate: '2026-11-03', ledger: 'labor' },
      { id: 'ret1', purpose: 'returnAdvance', amount: 30000, targetId: 'adv1', partyId: 'p1', projectId: 'p-school', agreementId: 'ag-unit', txnDate: '2026-11-04', ledger: 'labor' },
      { id: 'd1appr_m1', docType: 'accountTxn', kind: 'body', purpose: 'deduct', amount: 50000, cumAmount: 50000, targetId: 'appr_m1', partyId: 'p1', projectId: 'p-school', ledger: 'labor', currency: 'IQD', fxRate: 1, txnDate: '2026-11-06', description: 'دين' }]);
    const rej = { id: 'rej-del', projectId: 'p-school', direction: 'expense', entryType: 'materials', amount: 1500000, currency: 'IQD', entryDate: '2026-11-03', description: 'سمنت مرفوض', partyName: '', isReversal: false, createdAtDevice: Date.UTC(2026, 10, 3), createdBy: 'u-ameer', createdByName: 'أمير', deviceId: 'phone' };
    await set(K.entries, get(K.entries, []).concat([rej]));
    await set(K.syncErrors, Object.assign({}, get(K.syncErrors, {}) || {}, { 'rej-del': SyncStatus.PROJECT_DELETED }));
  };
  window.__resetLocal = async function () {
    Accounts.CONTRACTOR_COST_START = null;
    await set(K.parties, []);
    await set(K.agreements, []);
    await set(K.accountTxns, []);
    await set(K.entries, get(K.entries, []).filter(e => e.id !== 'rej-del'));
    const errs = Object.assign({}, get(K.syncErrors, {}) || {});
    delete errs['rej-del'];
    await set(K.syncErrors, errs);
    return {
      cost: Accounts.CONTRACTOR_COST_START,
      left: [get(K.parties, []).length, get(K.agreements, []).length, get(K.accountTxns, []).length],
      rej: get(K.entries, []).some(e => e.id === 'rej-del'),
    };
  };
})();`;

const GUARD_ARGS = {
  home: [''], entry: ['', 'p-school'], projects: [''], project: ['@links:#project/'], entries: ['p-school'],
  people: [''], person: ['@links:#person/'], detail: ['seed-1', 'seed-3', '@newEntry'], matreturn: ['seed-1'], sub: ['@links:#sub/'], subnew: ['p-school'],
  amend: ['@links:#amend/'], rejected: [''], foremen: [''], foreman: ['@links:#foreman/'], foremannew: [''], foremanmove: ['@fm'],
  accounts: [''], account: ['@links:#account/'], contractor: ['', '@links:#contractor/', 'new'],
};
const GUARD_FALLBACK = { project: ['p-school'], person: ['u-ahmed'], sub: ['sc-kahraba'], amend: ['sc-kahraba'], foreman: ['none'], account: ['p1'], contractor: [] };
const GUARD_LINK_SOURCE = { '#project/': '#projects', '#person/': '#people', '#sub/': '#project/p-school', '#amend/': '@sub', '#foreman/': '#foremen', '#account/': '#accounts', '#contractor/': '#contractor' };

function guardDebuggerJson(port, pathname) {
  return new Promise((resolve, reject) => {
    const req = http.get({ host: '127.0.0.1', port, path: pathname, timeout: 2000 }, res => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', chunk => { body += chunk; });
      res.on('end', () => {
        try { resolve(JSON.parse(body.replace(/^\)\]\}'\s*/, ''))); }
        catch (err) { reject(err); }
      });
    });
    req.on('error', reject);
    req.on('timeout', () => { req.destroy(); reject(new Error('separator guard: debugger timeout')); });
  });
}

function guardSameIds(appIds, testIds) {
  if (!appIds || !testIds || appIds.length !== testIds.length) return false;
  const left = appIds.slice().sort();
  const right = testIds.slice().sort();
  return left.every((id, index) => id === right[index]);
}

function guardExpect(role) {
  return role === 'owner'
    ? /^(owner (cost-null|cost-open) #(home|projects|project\/|entries|detail|sub\/|amend|rejected|account\/p1( tab (overview|movements|statement))?$|foremen|foreman\/)|owner print|owner cost-open #contractor\/ag-)/
    : /^site (cost-null|cost-open) #(home|projects|project\/p-(school|road)|entries\/p-school|detail\/seed-3)$/;
}

function guardRequired(role) {
  const phases = ['cost-null', 'cost-open'];
  const tails = role === 'owner'
    ? ['#home', '#projects', '#project/p-school', '#entries/p-school', '#detail/', '#sub/', '#amend/', '#rejected', '#foremen', '#foreman/', '#account/p1 tab overview', '#account/p1 tab movements', '#account/p1 tab statement']
    : ['#home', '#projects', '#project/p-school', '#project/p-road', '#entries/p-school', '#detail/seed-3'];
  const need = [];
  for (const phase of phases) for (const tail of tails) need.push(role + ' ' + phase + ' ' + tail);
  if (role === 'owner') {
    need.push('owner print ');
    need.push('owner cost-open #contractor/ag-');
  }
  return need;
}

function routeList(viewKeys) {
  return { keys: viewKeys, unmapped: viewKeys.filter(key => !GUARD_ARGS[key]) };
}

/**
 * Isolated browser context. The suite's page, role, and IndexedDB are not this page.
 * @param {ReturnType<typeof createCdpSession>} browser
 * @param {number} port
 * @param {string} url
 */
async function openGuardPage(browser, port, url) {
  const created = await browser.send('Target.createBrowserContext');
  const browserContextId = created.result && created.result.browserContextId;
  if (!browserContextId) throw new Error('separator guard: no browser context');
  const target = await browser.send('Target.createTarget', { url: 'about:blank', browserContextId });
  const targetId = target.result && target.result.targetId;
  if (!targetId) throw new Error('separator guard: no target');
  let info = null;
  for (let i = 0; i < 50 && !info; i++) {
    const list = await guardDebuggerJson(port, '/json/list');
    info = Array.isArray(list) && list.find(row => row && row.id === targetId && row.webSocketDebuggerUrl);
    if (!info) await new Promise(r => setTimeout(r, 100));
  }
  if (!info) throw new Error('separator guard: target did not open');
  const pageWs = await openCdpSocket(info.webSocketDebuggerUrl);
  const remote = [];
  const errors = [];
  const origin = new URL(url).origin;
  const page = createCdpSession(pageWs, {
    onEvent(message) {
      if (message.method === 'Page.javascriptDialogOpening') {
        page.send('Page.handleJavaScriptDialog', { accept: false }).catch(() => {});
      }
      if (message.method === 'Runtime.exceptionThrown') {
        const details = message.params && message.params.exceptionDetails;
        errors.push(String((details && (details.text || details.exception && details.exception.description)) || 'exception'));
      }
      if (message.method === 'Network.requestWillBeSent') {
        const reqUrl = message.params && message.params.request && message.params.request.url;
        if (!reqUrl || reqUrl.startsWith(origin) || /^(data|blob|devtools):/.test(reqUrl)) return;
        remote.push(reqUrl);
      }
    },
  });
  await page.send('Page.enable');
  await page.send('Runtime.enable');
  await page.send('Network.enable');
  await page.send('Page.addScriptToEvaluateOnNewDocument', { source: GUARD_PAGE });
  await page.send('Page.navigate', { url });
  for (let i = 0; i < 40; i++) {
    const ready = await page.ev(`document.body && document.body.dataset.ready === '1' && typeof window.__guard === 'function'`);
    if (ready) break;
    if (i === 39) throw new Error('separator guard: document was not ready');
    await new Promise(r => setTimeout(r, 100));
  }
  return {
    ev: page.ev,
    send: page.send,
    remote,
    errors,
    async reset() {
      const reset = await page.ev(`window.__resetLocal()`);
      return !!reset && reset.cost === null && Array.isArray(reset.left) && reset.left.every(n => n === 0) && reset.rej === false;
    },
    async close() {
      try { pageWs.close(); } catch (err) { /* the context dispose closes the page */ }
      try { await browser.send('Target.disposeBrowserContext', { browserContextId }); } catch (err) { /* already gone */ }
    },
  };
}

/**
 * @param {number} port
 * @param {(name: string, ok: boolean) => void} check
 */
async function runSeparatorGuard(port, check) {
  const sourcePath = process.env.AJ_GUARD_SOURCE || path.join(__dirname, '..', 'public', 'accounts.js');
  const source = fs.readFileSync(sourcePath, 'utf8');
  const costShippedInSource = /const CONTRACTOR_COST_START = '2026-11-27';/.test(source)
    && !/const CONTRACTOR_COST_START = null;/.test(source);
  check('separator guard: public/accounts.js sets CONTRACTOR_COST_START to 2026-11-27', costShippedInSource);
  const version = await guardDebuggerJson(port, '/json/version');
  const browserWs = await openCdpSocket(version.webSocketDebuggerUrl);
  const browser = createCdpSession(browserWs);
  const reports = [];
  try {
    const roles = /** @type {const} */ (['owner', 'site']);
    for (const role of roles) {
      let guardPage = null;
      try {
        guardPage = await openGuardPage(browser, port, BASE + 'index.html?role=' + role + '#home');
        const report = await crawlSeparatorGuard(guardPage, role, check);
        report.costShippedInSource = costShippedInSource;
        reports.push(report);
        const pass = !report.findings.length && !report.unvisited.length && !report.unmapped.length && !report.routeMiss.length && !report.empty.length && !report.missing.length && !report.remote.length && !report.errors.length && report.idsEqual;
        check('separator guard ' + role + ' amount ids deep-equal the app list', report.idsEqual);
        check('separator guard ' + role + ' shows separators on every money screen', pass);
        console.log('GUARD ' + role + ': ' + (pass ? 'GREEN' : 'RED') + ' findings=' + report.findings.length + ' empty=' + report.empty.length + ' idsEqual=' + report.idsEqual + ' routeMiss=' + report.routeMiss.length + ' unvisited=' + report.unvisited.length + ' unmapped=' + report.unmapped.length + ' missing=' + report.missing.length + ' remote=' + report.remote.length + ' errors=' + report.errors.length + ' screens=' + report.screens);
        const by = {};
        for (const finding of report.findings) {
          const key = finding.why + ' | ' + finding.where;
          by[key] = (by[key] || 0) + 1;
        }
        for (const key of Object.keys(by)) console.log('   ' + by[key] + 'x ' + key);
        if (report.empty.length) console.log('   empty: ' + report.empty.join(', '));
        if (report.missing.length) console.log('   missing: ' + report.missing.join(', '));
        if (report.routeMiss.length) console.log('   routeMiss: ' + report.routeMiss.join(', '));
        if (report.errors.length) console.log('   errors: ' + report.errors.slice(0, 5).join(' | '));
        console.log('   skips ' + JSON.stringify(report.skips));
        console.log('   tokenProbes ' + JSON.stringify(report.tokenProbes));
      } catch (err) {
        console.error(err);
        check('separator guard ' + role + ' shows separators on every money screen', false);
        reports.push({ role, pass: false, error: String(err && err.message || err) });
      } finally {
        if (guardPage) {
          let resetOk = false;
          try { resetOk = await guardPage.reset(); } catch (err) { resetOk = false; }
          check('separator guard ' + role + ' resets COST_START, the seed, and the rejected row', resetOk);
          console.log('GUARD ' + role + ' reset: ' + resetOk);
          const last = reports[reports.length - 1];
          if (last && last.role === role) last.resetOk = resetOk;
          await guardPage.close();
        }
      }
    }
  } finally {
    try { browserWs.close(); } catch (err) { /* the browser socket is only for this guard */ }
    if (process.env.AJ_GUARD_OUT) fs.writeFileSync(process.env.AJ_GUARD_OUT, JSON.stringify(reports, null, 1));
  }
  return reports;
}

/**
 * @param {{ ev: (expression: string) => Promise<any>, send: (method: string, params?: object) => Promise<any>, remote: string[], errors: string[] }} guardPage
 * @param {'owner' | 'site'} role
 * @param {(name: string, ok: boolean) => void} check
 */
async function crawlSeparatorGuard(guardPage, role, check) {
  const ev = guardPage.ev;
  const findings = [];
  const skips = {};
  const seen = [];
  const routeMiss = [];
  const fallbacks = [];
  const ids = { newEntry: role === 'owner' ? '' : 'seed-5', fm: '' };
  async function nav(hash) {
    await ev(`(() => { location.hash = ${JSON.stringify(hash)}; dispatchEvent(new HashChangeEvent('hashchange')); return location.hash; })()`);
  }
  async function fill(sel, value) {
    return ev(`(() => {
      const el = document.querySelector(${JSON.stringify(sel)});
      if (!el) return null;
      el.value = ${JSON.stringify(value)};
      el.dispatchEvent(new Event('input', { bubbles: true }));
      return el.value;
    })()`);
  }
  async function click(sel) {
    return ev(`new Promise(resolve => {
      const el = document.querySelector(${JSON.stringify(sel)});
      if (el) el.click();
      setTimeout(() => resolve(!!el), 80);
    })`);
  }
  async function scan(label, roots) {
    const result = await ev(`window.__guard(${JSON.stringify(label)}, ${JSON.stringify(roots || ['#main'])})`);
    if (!result || !Array.isArray(result.out)) throw new Error('separator guard: no result for ' + label);
    findings.push(...result.out);
    for (const key of Object.keys(result.skips || {})) skips[key] = (skips[key] || 0) + result.skips[key];
    seen.push([label, result.grouped]);
  }
  async function links(prefix) {
    const found = await ev(`(() => {
      const p = ${JSON.stringify(prefix)};
      const out = [];
      document.querySelectorAll('#main a[href]').forEach(a => {
        const href = a.getAttribute('href') || '';
        if (href.indexOf(p) === 0) out.push(href);
      });
      return [...new Set(out)];
    })()`);
    return found || [];
  }
  async function storeCount(key) {
    return ev(`(AJ.get(${JSON.stringify(key)}) || []).length`);
  }
  async function lastStored(kind) {
    if (kind === 'sub') {
      return ev(`(() => {
        const subs = AJ.get('subcontracts') || [];
        const last = subs[subs.length - 1];
        const terms = AJ.get('subcontractTerms') || {};
        return last && terms[last.id] ? terms[last.id].originalAmount : null;
      })()`);
    }
    return ev(`(() => {
      const rows = AJ.get('subcontractAmendments') || [];
      const last = rows[rows.length - 1];
      return last ? last.amount : null;
    })()`);
  }
  const keys = await ev(`(() => {
    window.__visited = new Set();
    window.print = () => {};
    const names = Object.keys(views);
    for (const key of names) {
      const fn = views[key];
      views[key] = arg => { window.__visited.add(key); return fn(arg); };
    }
    return names;
  })()`);
  const listed = routeList(keys || []);
  const appIds = await ev(`(() => { const ids = (window.AccountPayment && AccountPayment.amountFieldIds) ? Array.from(AccountPayment.amountFieldIds) : null; if (ids && window.AccountStatement && ids.indexOf('cs-amount') < 0) ids.push('cs-amount'); return ids; })()`);
  const testIds = await ev(`window.__amountIds.slice()`);
  const idsEqual = guardSameIds(appIds, testIds);
  const tokenProbes = await ev(`Object.fromEntries(['1500000','١٥٠٠٠٠٠','۱۵۰۰۰۰۰','1,50000','15,0000','1٬500٬000','1,500,000','0','999'].map(t => [t, window.__checkTokens(t).length]))`);
  const probeOk = tokenProbes && tokenProbes['1500000'] > 0 && tokenProbes['١٥٠٠٠٠٠'] > 0 && tokenProbes['۱۵۰۰۰۰۰'] > 0 && tokenProbes['1,50000'] > 0 && tokenProbes['15,0000'] > 0 && tokenProbes['1٬500٬000'] > 0 && tokenProbes['1,500,000'] === 0 && tokenProbes['0'] === 0 && tokenProbes['999'] === 0;
  check('separator guard ' + role + ' token rules', !!probeOk);
  if (role === 'owner') {
    await ev(`Accounts.CONTRACTOR_COST_START = null`);
    await nav('#entry/p-school');
    await click('[data-type="materials"]');
    const entryShown = await fill('#amt', '١٥٠٠٠٠٠');
    await scan('entry typed ١٥٠٠٠٠٠');
    await click('#save');
    ids.newEntry = await ev(`(() => { const rows = AJ.get('entries') || []; const last = rows[rows.length - 1]; return last && last.amount === 1500000 ? last.id : ''; })()`) || '';
    check('#amt Arabic digits show 1,500,000 and save 1500000', entryShown === '1,500,000' && !!ids.newEntry);
    await nav('#project/p-school');
    const beforeContract = await ev(`((AJ.get('projectFinance') || {})['p-school'] || {}).contractAmount`);
    const contractBad = await fill('#contract', '2,5');
    await click('#save-contract');
    const contractState = await ev(`(() => { const fin = (AJ.get('projectFinance') || {})['p-school'] || {}; const el = document.querySelector('#contract'); return { amount: fin.contractAmount, value: el && el.value }; })()`);
    check('#contract 2,5 is refused', contractBad === '2,5' && contractState && contractState.amount === beforeContract && contractState.value === '2,5');
    const contractArabic = await fill('#contract', '١٥٠٠٠٠٠');
    await scan('contract typed ١٥٠٠٠٠٠');
    await click('#save-contract');
    await nav('#home');
    await nav('#project/p-school');
    await scan('contract reopened after save');
    check('#contract Arabic digits show 1,500,000', contractArabic === '1,500,000');
    async function amountCase(route, field, other, otherVal, save, storeKey, kind) {
      await nav(route);
      const before = await storeCount(storeKey);
      const refused = await fill(field, '2,5');
      await click(save);
      const refusedField = await ev(`(document.querySelector(${JSON.stringify(field)}) || {}).value`);
      const afterRefuse = await storeCount(storeKey);
      check(field + ' 2,5 is refused', refused === '2,5' && refusedField === '2,5' && afterRefuse === before);
      const misGroup = await fill(field, '1,50000');
      await ev(`(() => { const el = document.querySelector(${JSON.stringify(other)}); if (el && !String(el.value || '').trim()) el.value = ${JSON.stringify(otherVal)}; return true; })()`);
      await scan(field + ' typed 1,50000');
      await click(save);
      const savedShort = await lastStored(kind);
      check(field + ' 1,50000 shows 150,000 and saves 150000', misGroup === '150,000' && savedShort === 150000);
      await nav(route);
      const beforeArabic = await storeCount(storeKey);
      const arabic = await fill(field, '١٥٠٠٠٠٠');
      await ev(`(() => { const el = document.querySelector(${JSON.stringify(other)}); if (el && !String(el.value || '').trim()) el.value = ${JSON.stringify(otherVal)}; return true; })()`);
      await scan(field + ' typed ١٥٠٠٠٠٠');
      await click(save);
      const savedArabic = await lastStored(kind);
      const afterArabic = await storeCount(storeKey);
      check(field + ' Arabic digits show 1,500,000 and save 1500000', arabic === '1,500,000' && savedArabic === 1500000 && afterArabic === beforeArabic + 1);
      await nav(route);
      const beforeRepaint = await storeCount(storeKey);
      const again = await fill(field, '١٥٠٠٠٠٠');
      await ev(`(() => { const el = document.querySelector(${JSON.stringify(other)}); if (el) el.value = ''; return true; })()`);
      await click(save);
      const kept = await ev(`(document.querySelector(${JSON.stringify(field)}) || {}).value`);
      const afterRepaint = await storeCount(storeKey);
      check(field + ' repaint after a refused save keeps 1,500,000', again === '1,500,000' && kept === '1,500,000' && afterRepaint === beforeRepaint);
      await scan(field + ' repaint after refused save');
    }
    await amountCase('#subnew/p-school', '#sub-amount', '#sub-name', 'فحص فوارز', '#save-sub', 'subcontracts', 'sub');
    await amountCase('#amend/sc-kahraba', '#am-amount', '#am-date', '2026-10-28', '#save-amend', 'subcontractAmendments', 'am');
    await nav('#foremannew');
    await fill('#fm-name', 'حسن فحص');
    await click('[data-fm="save-foreman"]');
    ids.fm = await ev(`((((AJ.get('foremen') || []).slice(-1)[0]) || {}).id) || ''`) || '';
    if (ids.fm) {
      await nav('#foreman/' + ids.fm);
      await click('[data-fm="advance"]');
      const fmShown = await fill('#fm-amount', '١٥٠٠٠٠٠');
      if (fmShown != null) {
        await scan('#fm-amount typed ١٥٠٠٠٠٠');
        await click('[data-fm="save-move"]');
      }
      check('#fm-amount Arabic digits show 1,500,000', fmShown === '1,500,000');
    } else check('#fm-amount Arabic digits show 1,500,000', false);
  }
  await ev(`window.__seedLocal()`);
  for (const phase of ['cost-null', 'cost-open']) {
    if (phase === 'cost-open') await ev(`Accounts.CONTRACTOR_COST_START = '2026-10-01'`);
    else await ev(`Accounts.CONTRACTOR_COST_START = null`);
    const scanned = new Set();
    for (const key of listed.keys) {
      let args = [];
      for (const arg of GUARD_ARGS[key] || []) {
        if (arg === '@newEntry') { if (ids.newEntry) args.push(ids.newEntry); }
        else if (arg === '@fm') { if (ids.fm) args.push(ids.fm); }
        else if (String(arg).startsWith('@links:')) {
          const prefix = String(arg).slice(7);
          const sources = GUARD_LINK_SOURCE[prefix] === '@sub' ? (await nav('#project/p-school'), await links('#sub/')) : [GUARD_LINK_SOURCE[prefix]];
          for (const source of sources) {
            await nav(source);
            for (const href of await links(prefix)) args.push(href.slice(prefix.length));
          }
        } else args.push(arg);
      }
      args = [...new Set(args)];
      if ((GUARD_ARGS[key] || []).some(arg => String(arg).startsWith('@links:')) && args.filter(Boolean).length === 0 && GUARD_FALLBACK[key] && GUARD_FALLBACK[key].length) {
        args = args.concat(GUARD_FALLBACK[key]);
        fallbacks.push(phase + ' ' + key + ' -> ' + GUARD_FALLBACK[key].join(','));
      }
      if (key === 'foremanmove' && !args.length) {
        args = ['none'];
        fallbacks.push(phase + ' foremanmove -> none');
      }
      for (const arg of args) {
        const hash = '#' + key + (arg ? '/' + arg : '');
        await nav(hash);
        scanned.add(hash);
        await scan(role + ' ' + phase + ' ' + hash);
        if (key === 'detail' && role === 'owner') {
          const printed = await ev(`(() => { const b = document.querySelector('#entry-print'); if (b) b.click(); return !!b; })()`);
          if (printed) await scan(role + ' print ' + hash, ['#print-root']);
        }
        if (key === 'account') {
          const tabs = await ev(`[...document.querySelectorAll('[data-acctab]')].map(b => b.dataset.acctab)`) || [];
          for (const tab of tabs) {
            await nav(hash);
            await ev(`(() => { const b = document.querySelector(${JSON.stringify('[data-acctab="' + tab + '"]')}); if (b) b.click(); return !!b; })()`);
            scanned.add(hash + ' tab ' + tab);
            await scan(role + ' ' + phase + ' ' + hash + ' tab ' + tab);
            if (tab === 'statement') {
              await guardPage.send('Emulation.setEmulatedMedia', { media: 'print' });
              await scan(role + ' ' + phase + ' ' + hash + ' statement print media');
              await guardPage.send('Emulation.setEmulatedMedia', { media: 'screen' });
              if (phase === 'cost-open' && arg === 'p1') {
                await ev(`AccountsView.writeAccountScope({ scope: 'project', projectId: 'p-school', periodKind: 'week', anchorDate: '2026-11-18' })`);
                await nav(hash);
                await ev(`(() => { const b = document.querySelector('[data-acctab="statement"]'); if (b) b.click(); return !!b; })()`);
                const statementHtml = await ev(`(document.querySelector('#main') || {}).innerHTML || ''`);
                const statementText = await ev(`(document.querySelector('#main') || {}).innerText || ''`);
                const cardAt = typeof statementHtml === 'string' ? statementHtml.indexOf('data-st-card') : -1;
                const totalsAt = typeof statementHtml === 'string' ? statementHtml.indexOf('data-st-totals') : -1;
                check(
                  'statement totals sit outside the statement card',
                  cardAt > 0 && totalsAt > cardAt && typeof statementText === 'string' && statementText.includes('المدفوع للمقاولين') && !statementText.includes('النقد الخارج'),
                );
                await ev(`AccountsView.writeAccountScope({ scope: 'all', projectId: '', periodKind: 'week', anchorDate: today() })`);
              }
            }
          }
          const seenTabs = await ev(`[...document.querySelectorAll('[data-acctab]')].map(b => b.dataset.acctab)`) || [];
          for (const tab of seenTabs) if (!scanned.has(hash + ' tab ' + tab)) routeMiss.push(phase + ' ' + hash + ' tab ' + tab);
        }
        if (key === 'contractor' && role === 'owner' && arg && arg !== 'new') {
          await ev(`(() => { const b = document.querySelector('[data-ctarget]'); if (b) b.click(); return !!b; })()`);
          const hasAmount = await ev(`!!document.querySelector('#cp-amount')`);
          if (hasAmount) {
            await fill('#cp-amount', '١٥٠٠٠٠٠');
            await scan(role + ' ' + phase + ' ' + hash + ' cp-amount typed');
          }
          if (phase === 'cost-open' && arg === 'ag-unit') {
            await nav(hash);
            const hasPay = await ev(`!!document.querySelector('#cp-amount')`);
            check('cost-open ag-unit requires #cp-amount', hasPay === true);
            await fill('#cp-amount', '١٥٠٠٠٠٠');
            const preview = await ev(`(document.querySelector('#cp-preview') || {}).innerText || ''`);
            const commaNote = 'سلفة، ليست مصروفاً.';
            const plainNote = 'السلفة ليست مصروفاً';
            const commaCount = typeof preview === 'string' ? preview.split(commaNote).length - 1 : 0;
            check(
              'advance preview keeps the comma note once',
              hasPay === true && commaCount === 1 && typeof preview === 'string' && !preview.includes(plainNote),
            );
            const unitLabel = 'حسب الإنجاز (الكمية × سعر الوحدة)';
            const oldUnit = 'بسعر الوحدة';
            const contractorText = await ev(`(document.querySelector('#main') || {}).innerText || ''`);
            check(
              'مقاول unit agreement shows the progress label',
              typeof contractorText === 'string' && contractorText.includes(unitLabel) && !contractorText.includes(oldUnit),
            );
            await nav('#account/p1');
            await click('[data-acctab="agreements"]');
            const accountText = await ev(`(document.querySelector('#main') || {}).innerText || ''`);
            check(
              'حسابات agreements tab shows the progress label',
              typeof accountText === 'string' && accountText.includes(unitLabel) && !accountText.includes(oldUnit),
            );
            await guardPage.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
            await ev(`(async () => { const rows = (get(K.accountTxns, []) || []).filter(row => !row || row.id !== 'd1appr_m1'); await set(K.accountTxns, rows); return true; })()`);
            await nav(hash);
            const shown = await fill('#cc-deduct', '١٥٠٠٠٠');
            await fill('#cc-ded-reason', 'سبب');
            const before = await ev(`(get(K.accountTxns, []) || []).length`);
            await click('#act-deduct');
            const saved = await ev(`(() => { const row = (get(K.accountTxns, []) || []).find(item => item && item.purpose === 'deduct' && item.amount === 150000); return row ? { id: row.id, cum: row.cumAmount, n: get(K.accountTxns, []).length } : null; })()`);
            check('deduct Arabic digits show 150,000 and save one position', shown === '150,000' && !!saved && saved.id === 'd1appr_m1' && saved.cum === 150000 && saved.n === before + 1);
            const mid = await ev(`(get(K.accountTxns, []) || []).length`);
            const kept = await fill('#cc-deduct', '2,5');
            const after = await ev(`(() => ({ n: (get(K.accountTxns, []) || []).length, value: (document.querySelector('#cc-deduct') || {}).value, rtl: document.documentElement.dir, width: window.innerWidth, hz: document.documentElement.scrollWidth > window.innerWidth }))()`);
            check('deduct 2,5 appends nothing and the card does not overflow', kept === '2,5' && !!after && after.n === mid && after.value === '2,5' && after.rtl === 'rtl' && after.width === 390 && after.hz === false);
            await fill('#cc-deduct', '');
            await nav('#accounts');
            await nav(hash);
            const hasSettle = await ev(`!!document.querySelector('#cs-amount')`);
            const settleShown = await fill('#cs-amount', '١٥٠٠٠٠');
            await scan(role + ' ' + phase + ' ' + hash + ' cs-amount typed');
            const beforeSettle = await ev(`(() => ({ n: (get(K.accountTxns, []) || []).length, box: (get(K.outbox, []) || []).length }))()`);
            await click('#act-settle');
            await click('#act-settle');
            const settled = await ev(`(() => { const rows = get(K.accountTxns, []) || []; const row = rows.find(item => item && item.purpose === 'settle' && item.amount === 150000); return { n: rows.length, box: (get(K.outbox, []) || []).length, id: row && row.id, settlesId: row && row.settlesId }; })()`);
            check(
              'settle Arabic digits show 150,000 and two taps write one row',
              hasSettle === true && settleShown === '150,000' && !!settled && settled.id === 'stl_m1_1' && settled.settlesId === 'adv1' && settled.n === beforeSettle.n + 1 && settled.box === beforeSettle.box + 1,
            );
            await ev(`AccountsView.writeAccountScope({ scope: 'project', projectId: 'p-school', periodKind: 'week', anchorDate: '2026-10-28' })`);
            await nav('#accounts');
            await nav(hash);
            const issueText = await ev(`(document.querySelector('#main') || {}).innerText || ''`);
            const beforeIssue = await ev(`(get(K.statementApprovals, []) || []).length`);
            await click('#act-issue');
            await ev(`(async () => { for (let i = 0; i < 30; i += 1) { if ((get(K.statementApprovals, []) || []).length > ${beforeIssue}) return true; await new Promise(resolve => setTimeout(resolve, 20)); } return false; })()`);
            await click('#act-issue');
            const issued = await ev(`(() => { const rows = get(K.statementApprovals, []) || []; return { n: rows.length, box: (get(K.outbox, []) || []).filter(id => rows.some(row => row && row.id === id)).length }; })()`);
            check(
              'issue card shows the figures and two taps write one approval',
              typeof issueText === 'string' && issueText.includes('رصيد أول المدة') && issueText.includes('عمل معتمد') && !!issued && issued.n === beforeIssue + 1 && issued.box === 1,
            );
            await ev(`AccountsView.writeAccountScope({ scope: 'all', projectId: '', periodKind: 'week', anchorDate: today() })`);
          }
        }
      }
    }
    for (const pair of [['#contractor/', '#contractor'], ['#account/', '#accounts']]) {
      await nav(pair[1]);
      for (const href of await links(pair[0])) if (!scanned.has(href)) routeMiss.push(phase + ' ' + href);
    }
  }
  const expect = guardExpect(role);
  const empty = seen.filter(row => expect.test(row[0]) && row[1] === 0).map(row => row[0]);
  const visited = await ev(`window.__visited ? [...window.__visited] : []`) || [];
  const unvisited = listed.keys.filter(key => !visited.includes(key));
  const labels = seen.map(row => row[0]);
  const missing = guardRequired(role).filter(prefix => !labels.some(label => label.startsWith(prefix)));
  return {
    role, idsEqual, appIds, testIds, tokenProbes, findings, skips, empty, missing, routeMiss, fallbacks,
    unmapped: listed.unmapped, unvisited, remote: guardPage.remote.slice(), errors: guardPage.errors.slice(),
    screens: seen.length, seen: labels,
  };
}

let chrome;
(async () => {
  const opened = await openChrome({ userDataDir: '/tmp/aj-chrome-' + Date.now() });
  chrome = opened.chrome;
  const debugPort = opened.port;
  if (process.env.AJ_GUARD_ONLY === '1') {
    const guardResults = [];
    const guardCheck = (name, ok) => { guardResults.push([name, !!ok]); console.log((ok ? 'PASS ' : 'FAIL ') + name); };
    await runSeparatorGuard(debugPort, guardCheck);
    const guardPassed = guardResults.filter(row => row[1]).length;
    console.log('browser checks: ' + guardPassed + '/' + guardResults.length + ' passed');
    chrome.kill();
    process.exit(guardPassed === guardResults.length ? 0 : 1);
  }
  const tgt = opened.page;
  const ws = await openCdpSocket(tgt.webSocketDebuggerUrl);
  const navLoaders = [];
  /** @type {{ kind: 'frameNavigated' | 'loadingFinished', loaderId: string }[]} */
  const navSeen = [];
  /** @type {Record<string, string>} */
  const requestLoader = {};
  let networkEnabled = false;
  const { send, ev } = createCdpSession(ws, {
    onEvent(d) {
      if (d.method === 'Page.frameStartedNavigating' && d.params && d.params.loaderId) navLoaders.push(d.params.loaderId);
      if (d.method === 'Network.requestWillBeSent' && d.params && d.params.requestId) {
        requestLoader[d.params.requestId] = d.params.loaderId || '';
      }
      if (d.method === 'Page.frameNavigated' && d.params && d.params.frame) {
        navSeen.push({ kind: 'frameNavigated', loaderId: d.params.frame.loaderId || '' });
      }
      if (d.method === 'Network.loadingFinished' && d.params && d.params.requestId) {
        navSeen.push({ kind: 'loadingFinished', loaderId: requestLoader[d.params.requestId] || '' });
      }
    }
  });
  await send('Page.enable'); await send('Runtime.enable');
  await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
  fs.mkdirSync('/tmp/aj-dl', { recursive: true });
  await send('Page.setDownloadBehavior', { behavior: 'allow', downloadPath: '/tmp/aj-dl' });
  const LOGIN_MS = 20000;
  const roleDemo = url => {
    try {
      const role = new URL(url).searchParams.get('role');
      return role === 'owner' || role === 'site';
    } catch (e) { return false; }
  };
  const loaderOf = message => {
    const loaderId = message && message.result && message.result.loaderId;
    return typeof loaderId === 'string' ? loaderId : '';
  };
  const waitReady = async (url, loaderId, origin) => {
    if (!loaderId) return;
    const ready = async () => {
      try {
        const now = await ev(`({o:performance.timeOrigin,r:document.body&&document.body.dataset.ready==='1'})`);
        return !!(now && now.o !== origin && now.r);
      } catch (e) {
        if (isCdpTimeout(e)) logNav(loaderId);
        if (isCdpTimeout(e) || isCdpSocketError(e)) throw e;
        return false;
      }
    };
    if (roleDemo(url)) {
      await sleep(900);
      for (let i = 0; i < 30 && !(await ready()); i++) await sleep(100);
    } else {
      const deadline = Date.now() + 2 * LOGIN_MS;
      while (Date.now() < deadline) {
        if (await ready()) return;
        await sleep(100);
      }
    }
    if (!(await ready())) throw new Error('browser-check: document was not ready');
  };
  const sameDocument = async target => {
    try {
      const href = await ev('location.href');
      return !!href && new URL(href).href === new URL(target).href;
    } catch (e) {
      if (isCdpTimeout(e) || isCdpSocketError(e)) throw e;
      return false;
    }
  };
  let netOffline = false;
  const setNetwork = async offline => {
    netOffline = !!offline;
    await send('Network.emulateNetworkConditions', {
      offline: netOffline,
      latency: 0,
      downloadThroughput: -1,
      uploadThroughput: -1,
    });
  };
  const assertDeclared = opts => {
    const declared = !!(opts && opts.offline);
    if (netOffline && !declared) throw new Error('browser-check: navigating while offline; pass {offline:true}');
    if (!netOffline && declared) throw new Error('browser-check: navigating while online; do not pass {offline:true}');
  };
  /**
   * @param {string} loaderId
   */
  const logNav = loaderId => {
    const unknown = !loaderId || loaderId === 'reload';
    const frame = unknown ? 'n/a' : (navSeen.some(row => row.kind === 'frameNavigated' && row.loaderId === loaderId) ? 'yes' : 'no');
    const finished = unknown || !networkEnabled ? 'n/a' : (navSeen.some(row => row.kind === 'loadingFinished' && row.loaderId === loaderId) ? 'yes' : 'no');
    console.error('browser-check: navigation ' + loaderId + ' frameNavigated=' + frame + ' loadingFinished=' + finished);
  };
  const go = async (url, opts) => {
    assertDeclared(opts);
    const origin = await ev('performance.timeOrigin');
    const message = await send('Page.navigate', { url });
    const loaderId = loaderOf(message);
    if (!loaderId) {
      const deadline = Date.now() + 3000;
      while (Date.now() < deadline && !(await sameDocument(url))) await sleep(20);
      if (!(await sameDocument(url))) {
        let actual;
        try {
          actual = String((await ev('location.href')) || '');
        } catch (e) {
          if (isCdpTimeout(e) || isCdpSocketError(e)) throw e;
          actual = '';
        }
        let expectedHref = url;
        let actualHref = actual;
        try {
          expectedHref = new URL(url).href;
        } catch (e) {}
        try {
          if (actual) actualHref = new URL(actual).href;
        } catch (e) {}
        assertHashLanded(expectedHref, actualHref);
      }
      await sleep(900);
      return;
    }
    await waitReady(url, loaderId, origin);
  };
  const reload = async (params, opts) => {
    assertDeclared(opts);
    const origin = await ev('performance.timeOrigin');
    const url = await ev('location.href');
    const before = navLoaders.length;
    const message = await send('Page.reload', params || {});
    let loaderId = loaderOf(message);
    const heard = Date.now() + 1000;
    while (!loaderId && Date.now() < heard) {
      if (navLoaders.length > before) loaderId = navLoaders[navLoaders.length - 1];
      if (!loaderId) await sleep(20);
    }
    await waitReady(url, loaderId || 'reload', origin);
  };
  const results = [];
  const check = (name, ok) => { results.push([name, !!ok]); console.log((ok ? 'PASS ' : 'FAIL ') + name); };
  const screens = [['o1-home','owner','home'],['o2-entry','owner','entry'],['o3-projects','owner','projects'],['o4-profit','owner','project/p-school'],
                   ['o5-people','owner','person/u-ahmed'],
                   ['s1-home','site','home'],['s2-entry','site','entry'],['s3-projects','site','projects'],['s4-profit','site','project/p-school']];
  await go(BASE + 'index.html');
  const login = await ev(`({dir:document.documentElement.dir, email:!!document.querySelector('#login-email'), pass:!!document.querySelector('#login-password'), btn:(document.querySelector('#login-btn')||{}).textContent||'', loginHidden:document.querySelector('#login').hidden, shellHidden:document.querySelector('#shell').hidden, text:document.querySelector('#login').innerText, hz:document.documentElement.scrollWidth>innerWidth})`);
  check('login: dir=rtl', login.dir === 'rtl');
  check('login: form shown, ledger hidden', login.email && login.pass && login.btn.includes('دخول') && login.loginHidden === false && login.shellHidden === true);
  check('login: no profit or received text', !/ربح|المقبوض|خسارة/.test(login.text));
  check('login: no horizontal overflow', !login.hz);
  const loginVersion = await ev(`(async () => {
    const sw = await (await fetch('sw.js')).text();
    const version = (sw.match(/const VERSION = '([^']+)'/) || [])[1] || '';
    const el = document.querySelector('#app-version');
    const loginEl = document.querySelector('#login');
    const shell = document.querySelector('#shell');
    return {
      text: el ? el.textContent : '',
      version,
      app: window.Ledger && Ledger.APP_VERSION,
      inside: !!(el && loginEl && loginEl.contains(el) && !(shell && shell.contains(el))),
      visible: !!(el && loginEl && loginEl.hidden === false && el.getClientRects().length > 0),
      hz: document.documentElement.scrollWidth > innerWidth,
      width: innerWidth,
    };
  })()`);
  check('r0b S15 login 390: version line inside #login equals sw.js VERSION', !!(loginVersion && loginVersion.width === 390 && loginVersion.inside && loginVersion.visible && !loginVersion.hz && loginVersion.text === 'إصدار التطبيق: ' + loginVersion.app && loginVersion.app === loginVersion.version && loginVersion.version.length > 0));
  const versionMarkup = await ev(`(() => {
    const saved = Ledger.APP_VERSION;
    let text = '';
    let children = -1;
    try {
      Ledger.APP_VERSION = '<i>x</i>';
      fillAppVersion();
      const el = document.querySelector('#app-version');
      text = el ? el.textContent : '';
      children = el ? el.childElementCount : -1;
    } finally {
      Ledger.APP_VERSION = saved;
      fillAppVersion();
    }
    const el = document.querySelector('#app-version');
    return { text, children, restored: Ledger.APP_VERSION === saved && !!(el && el.textContent === 'إصدار التطبيق: ' + saved && el.childElementCount === 0) };
  })()`);
  check('r0b S15 login: <i>x</i> stays text and the version node has no children', !!(versionMarkup && versionMarkup.text === 'إصدار التطبيق: <i>x</i>' && versionMarkup.children === 0 && versionMarkup.restored));
  check('hostile project id is not written into HTML', await ev(`DomSafe.projectButton(${JSON.stringify('"><img src=x onerror=alert(1)>')},'اسم',false)==='' && DomSafe.projectHref('project',${JSON.stringify('"><img src=x onerror=alert(1)>')})==='#projects'`));
  check('rejected sync shows an Arabic error, not لم يُرسل', await ev(`(()=>{const h=SyncStatus.badgeHtml('e1',['e1'],{e1:'رُفض الإرسال'});return h.includes('رُفض الإرسال')&&!h.includes('لم يُرسل')&&h.includes('data-sync="error"')})()`));
  await ev(`document.querySelector('#login-btn').click()`);
  await sleep(150);
  check('login: empty submit stays on the login screen', await ev(`document.querySelector('#shell').hidden === true && document.querySelector('#login').hidden === false && (document.querySelector('#login-msg').innerText||'').length > 0`));
  await ev(`new Promise(r=>{const q=indexedDB.deleteDatabase('aj-p0');q.onsuccess=q.onerror=q.onblocked=()=>r(1)})`);
  for (const [name, role, hash] of screens) {
    await go(`${BASE}index.html?role=${role}#${hash}`); await ev('dispatchEvent(new HashChangeEvent("hashchange"))'); await sleep(300);
    const shot = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true });
    const png = Buffer.from(shot.result.data, 'base64');
    fs.writeFileSync(path.join(SHOTS, name + '.png'), png);
    if (name === 'o4-profit') fs.writeFileSync(path.join(SHOTS, 'owner-project-contract.png'), png);
    if (name === 'o5-people') {
      fs.writeFileSync(path.join(SHOTS, 'owner-people-top.png'), png);
      await ev(`document.querySelector('#save-person').scrollIntoView({block:'center'})`);
      await sleep(250);
      const form = await send('Page.captureScreenshot', { format: 'png' });
      fs.writeFileSync(path.join(SHOTS, 'owner-people.png'), Buffer.from(form.result.data, 'base64'));
    }
    if (name === 's4-profit') fs.writeFileSync(path.join(SHOTS, 'site-project-no-contract.png'), png);
    if (name === 'o2-entry') {
      await ev(`document.querySelector('#party').scrollIntoView({block:'center'})`);
      await sleep(250);
      const form = await send('Page.captureScreenshot', { format: 'png' });
      fs.writeFileSync(path.join(SHOTS, 'new-entry-form.png'), Buffer.from(form.result.data, 'base64'));
    }
    const info = await ev(`({dir:document.documentElement.dir, text:document.querySelector('main').innerText, hz:document.documentElement.scrollWidth>innerWidth})`);
    check(`${name}: dir=rtl`, info.dir === 'rtl'); check(`${name}: no horizontal overflow`, !info.hz);
    if (role === 'site') check(`${name}: no profit/received/loss text`, !/ربح|المقبوض|خسارة/.test(info.text));
    if (role === 'site' && hash === 'entry') {
      check('s2: site entry offers مقاول and hides agreed amounts', ['مصروف','مواد','عمالة/سلفة','مقاول','دفعة عميل'].every(t => info.text.includes(t)) && !info.text.includes('المتفق عليه') && !info.text.includes('المتبقي'));
      check('s2: site entry has no من عهدة select', await ev(`!document.querySelector('#foreman') && !document.querySelector('#main').innerText.includes('من عهدة')`));
    }
    if (role === 'site') check(`${name}: reverse buttons only on own non-reversed entries`, await ev(`(()=>{const es=AJ.get('entries');const bs=[...document.querySelectorAll('[data-rev]')].map(b=>b.dataset.rev);return bs.every(id=>{const e=es.find(x=>x.id===id);return e.createdBy==='u-ahmed'&&!e.isReversal&&!es.some(x=>x.reversesEntryId===id)})&&(location.hash!=='#project/p-school'||bs.length>0)})()`));
    if (role === 'site' && hash === 'home') check('s1: own client payment listed', /دفعة عميل/.test(info.text));
    if (role === 'site' && hash === 'projects') {
      check('s3: only assigned projects', !info.text.includes('بناية السوق') && info.text.includes('مشروع المدرسة'));
      check('s3: site has no archived filter', !info.text.includes('المؤرشفة') && !info.text.includes('استعادة') && !info.text.includes('أرشفة') && await ev(`!document.querySelector('#project-filter')`));
    }
    if (role === 'owner' && hash === 'entry') check('o2: all 5 types offered', ['مصروف','مواد','عمالة/سلفة','مقاول','دفعة عميل'].every(t => info.text.includes(t)));
    if (hash === 'entry') check(name + ': payee input', info.text.includes('الجهة المستلمة / المورّد (اختياري)') && await ev(`(()=>{const el=document.querySelector('#party');return !!el && el.maxLength===100})()`));
    if (role === 'owner' && hash === 'project/p-school') {
      check('o4: rows show the recorder name', info.text.includes('أمير'));
      check('o4: old entry without a name shows a dash', await ev(`(()=>{const row=[...document.querySelectorAll('.entry')].find(el=>el.innerText.includes('إدخال خاطئ')&&!el.innerText.includes('تصحيح'));return !!row&&row.innerText.includes('—')&&!row.innerText.includes('أحمد')})()`));
      check('o4: owner project shows the contract value', info.text.includes('قيمة العقد') && info.text.includes('60,000,000') && await ev(`document.querySelector('#contract') && document.querySelector('#contract').value==='60,000,000'`));
      check('o4: all-entries option on the project', info.text.includes('عرض جميع القيود') && await ev(`document.querySelector('#all-entries') && document.querySelector('#all-entries').getAttribute('href')==='#entries/p-school'`));
      check('o4: manage sits below the new-entry button', await ev(`(()=>{const entry=[...document.querySelectorAll('a.btn')].find(a=>a.textContent.includes('قيد لهذا المشروع'));const manage=document.querySelector('#project-manage');const btn=document.querySelector('#manage-project');if(!entry||!manage||!btn)return false;const gap=manage.getBoundingClientRect().top-entry.getBoundingClientRect().bottom;const border=parseFloat(getComputedStyle(manage).borderTopWidth)||0;const text=(manage.innerText||'').trim();return gap>=40&&border>=1&&btn.textContent==='إدارة المشروع'&&text==='إدارة المشروع'&&!document.querySelector('#archive-project')&&!document.querySelector('#delete-project')&&!document.querySelector('#choose-archive')})()`));
    }
    if (role === 'owner' && hash === 'person/u-ahmed') {
      check('o5: instructions name the Firebase UID column', info.text.includes('Firebase') && info.text.includes('Authentication') && info.text.includes('Users') && info.text.includes('User UID'));
      check('o5: projects are named checkboxes', await ev(`(()=>{const boxes=[...document.querySelectorAll('[data-assign]')]; const ids=boxes.map(b=>b.dataset.assign).slice().sort().join(); const on=boxes.filter(b=>b.checked).map(b=>b.dataset.assign).slice().sort().join(); const text=document.querySelector('#main').innerText; return ids==='p-market,p-road,p-school' && on==='p-road,p-school' && text.includes('مشروع المدرسة') && text.includes('مشروع الطريق') && text.includes('بناية السوق') && !text.includes('كل المشاريع') && document.querySelector('#person-uid').readOnly && document.querySelector('#person-name').value==='أحمد' && document.querySelector('#person-role').value==='site' && document.querySelector('#person-active').checked===true})()`));
    }
    if (role === 'site' && hash === 'project/p-school') {
      check('s4: site project hides the contract', !info.text.includes('قيمة العقد') && !info.text.includes('60,000,000') && await ev(`!document.querySelector('#contract') && !document.body.innerHTML.includes('projectFinance')`));
      check('s4: all-entries option on the project', info.text.includes('عرض جميع القيود') && await ev(`document.querySelector('#all-entries') && document.querySelector('#all-entries').getAttribute('href')==='#entries/p-school'`));
      check('s4: site has no project management', !info.text.includes('إدارة المشروع') && !info.text.includes('أرشفة') && !info.text.includes('حذف') && await ev(`!document.querySelector('#project-manage') && !document.querySelector('#manage-project') && !document.querySelector('#choose-archive') && !document.querySelector('#choose-delete')`));
    }
    if (role === 'site' && hash === 'home') check('s1: own rows show the recorder', info.text.includes('أحمد'));
    if (role === 'owner' && hash === 'home') check('o1: totals shown', /صافي الربح/.test(info.text));
    if (hash === 'home') check(name + ': home card is only the connection pill', await ev(`(()=>{
      const card = document.querySelector('#main .card');
      const pill = card && card.querySelector('.pill');
      const n = (AJ.get('outbox') || []).length;
      const mainText = document.querySelector('#main').innerText;
      const btn = document.querySelector('#outbox');
      if (btn.getAttribute('aria-expanded') !== 'true') btn.click();
      const panel = document.querySelector('#bell-panel');
      const text = panel.innerText;
      const visible = panel.hidden === false && panel.getBoundingClientRect().height > 0;
      btn.click();
      return pill && pill.textContent === 'متصل (محاكاة)'
        && card.innerText.trim() === 'متصل (محاكاة)'
        && !mainText.includes('قيود محفوظة على الهاتف')
        && !mainText.includes('يُرسل تلقائياً')
        && text.includes(n + ' قيود محفوظة على الهاتف')
        && text.includes('لم تُرسل بعد. اضغط «إرسال الآن» للمحاكاة (لا يوجد خادم حقيقي).')
        && visible
        && text.split('متصل').length === 2;
    })()`));
  }
  await go(`${BASE}index.html?role=owner#project/p-school`);
  await ev('dispatchEvent(new HashChangeEvent("hashchange"))');
  await sleep(300);
  const shippedStart = await ev(`Accounts.CONTRACTOR_COST_START`);
  check('the loaded page ships CONTRACTOR_COST_START 2026-11-27', shippedStart === '2026-11-27');
  await ev(`Accounts.CONTRACTOR_COST_START = null; dispatchEvent(new HashChangeEvent('hashchange')); 1`);
  await sleep(200);
  const subScreen = await ev(`(()=>{
    const text = document.querySelector('#main').innerText;
    const bars = [...document.querySelectorAll('[data-bar]')].map(el => ({ id: el.getAttribute('data-bar'), over: el.classList.contains('over'), width: (el.querySelector('i') || {}).style.width }));
    const cards = [...document.querySelectorAll('a.card.proj')];
    const badged = cards.filter(c => c.innerText.includes('مسدّد بالكامل')).map(c => (c.querySelector('h2') || {}).textContent);
    const linkish = [...document.querySelectorAll('#main button, #main a')].filter(el => /ربط/.test(el.textContent || ''));
    const stored = (AJ.get('subcontracts') || []).map(s => Object.keys(s).slice().sort().join(','));
    const terms = AJ.get('subcontractTerms') || {};
    const noor = terms['sc-noor'] || {};
    return {
      rtl: document.documentElement.dir,
      width: window.innerWidth,
      hz: document.documentElement.scrollWidth > window.innerWidth,
      text,
      bars, badged, links: linkish.length, stored,
      noorKeys: Object.keys(noor).slice().sort().join(','),
      section: !!document.querySelector('#subcontracts'),
    };
  })()`);
  check('subcontracts: project section for the owner', subScreen && subScreen.section && subScreen.text.includes('المقاولون') && subScreen.text.includes('ورشة الحدادة') && subScreen.text.includes('شركة النور للبناء') && subScreen.text.includes('مقاول الكهرباء') && subScreen.text.includes('+ عقد مقاول'));
  check('subcontracts: agreed, paid, and remaining are on the project', subScreen && subScreen.text.includes('4,000,000') && subScreen.text.includes('1,500,000') && subScreen.text.includes('2,500,000') && subScreen.text.includes('3,000,000') && subScreen.text.includes('3,200,000') && subScreen.text.includes(await ev(`Ledger.fmt(-200000)`)));
  check('subcontracts: bars match the paid ratio and clamp the overpayment', subScreen && JSON.stringify(subScreen.bars) === JSON.stringify([{id:'sc-hadaada',over:false,width:'37.5%'},{id:'sc-noor',over:false,width:'100%'},{id:'sc-kahraba',over:true,width:'100%'}]));
  check('subcontracts: fully paid badge is only on Noor and is not stored', subScreen && JSON.stringify(subScreen.badged) === JSON.stringify(['شركة النور للبناء']) && subScreen.noorKeys === 'originalAmount' && subScreen.stored.every(keys => !keys.includes('paid') && !keys.includes('remaining') && !keys.includes('originalAmount')));
  check('subcontracts: project has no link control', subScreen && subScreen.links === 0 && !subScreen.text.includes('ربط'));
  check('subcontracts: project rtl, 390px, no overflow', subScreen && subScreen.rtl === 'rtl' && subScreen.width === 390 && subScreen.hz === false);
  fs.mkdirSync('/opt/cursor/artifacts/screenshots', { recursive: true });
  const ownerShot = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true });
  fs.writeFileSync('/opt/cursor/artifacts/screenshots/owner-subcontracts.png', Buffer.from(ownerShot.result.data, 'base64'));
  fs.writeFileSync(path.join(SHOTS, 'owner-subcontracts.png'), Buffer.from(ownerShot.result.data, 'base64'));
  await go(`${BASE}index.html?role=owner#sub/sc-kahraba`);
  await ev('dispatchEvent(new HashChangeEvent("hashchange"))');
  await sleep(300);
  const detail = await ev(`(()=>{
    const text = document.querySelector('#main').innerText;
    const paid = [...document.querySelectorAll('.kv')].find(el => (el.innerText || '').includes('المدفوع'));
    const unlinked = document.querySelector('#unlinked');
    return {
      title: document.querySelector('#title').textContent,
      text,
      paid: paid ? paid.innerText : '',
      unlinked: unlinked ? unlinked.innerText : '',
      buttons: unlinked ? unlinked.querySelectorAll('button, a').length : -1,
      rtl: document.documentElement.dir,
      width: window.innerWidth,
      hz: document.documentElement.scrollWidth > window.innerWidth,
      warn: !!document.querySelector('.warnbox'),
    };
  })()`);
  check('subcontracts: electricity detail shows agreed 3,000,000 and paid 3,200,000', detail && detail.title === 'مقاول الكهرباء' && detail.text.includes('3,000,000') && detail.paid.includes('3,200,000') && !detail.paid.includes('7,200,000'));
  check('subcontracts: overpayment warns and names the extra 200,000', detail && detail.warn && detail.text.includes('تنبيه فقط') && detail.text.includes('لا يمنع') && detail.text.includes('200,000'));
  check('subcontracts: dated amendment is listed and old entry stays unlinked', detail && detail.text.includes('2026-10-18') && detail.text.includes('نقطة إنارة إضافية') && detail.text.includes('لا يُعدَّل صف ولا يُحذف') && detail.unlinked.includes('غير مرتبط') && detail.unlinked.includes('7,200,000') && detail.unlinked.includes('مقاول كهرباء'));
  check('subcontracts: unlinked row has no link control', detail && detail.buttons === 0 && !detail.text.includes('ربط'));
  check('subcontracts: detail rtl, 390px, no overflow', detail && detail.rtl === 'rtl' && detail.width === 390 && detail.hz === false);
  await go(`${BASE}index.html?role=owner#entry/p-school`);
  await ev('dispatchEvent(new HashChangeEvent("hashchange"))');
  await sleep(200);
  await ev(`document.querySelector('[data-type="subcontractor"]').click(); 1`);
  await sleep(200);
  const picker = await ev(`(()=>{
    const sel = document.querySelector('#subcontract');
    const names = sel ? [...sel.options].map(o => o.textContent) : [];
    const digits = names.some(n => /[0-9٠-٩]/.test(n));
    return { names, digits, party: !!document.querySelector('#party'), rtl: document.documentElement.dir, width: window.innerWidth, hz: document.documentElement.scrollWidth > window.innerWidth };
  })()`);
  check('subcontracts: owner payment replaces the free-text name with this project only', picker && !picker.party && JSON.stringify(picker.names) === JSON.stringify(['ورشة الحدادة','شركة النور للبناء','مقاول الكهرباء']) && picker.digits === false);
  check('subcontracts: payment form rtl, 390px, no overflow', picker && picker.rtl === 'rtl' && picker.width === 390 && picker.hz === false);
  await go(`${BASE}index.html?role=owner#entry`);
  await ev('dispatchEvent(new HashChangeEvent("hashchange"))');
  await sleep(200);
  await ev(`document.querySelector('[data-proj="p-school"]').click(); document.querySelector('[data-type="subcontractor"]').click(); 1`);
  await sleep(150);
  await ev(`document.querySelector('[data-proj="p-road"]').click(); 1`);
  await sleep(150);
  check('subcontracts: another project does not offer this project\'s names', await ev(`(()=>{const sel=document.querySelector('#subcontract'); const names=sel?[...sel.options].map(o=>o.textContent):['missing']; return names.length===0 || !names.includes('مقاول الكهرباء');})()`));
  await go(`${BASE}index.html?role=owner#subnew/p-school`);
  await ev('dispatchEvent(new HashChangeEvent("hashchange"))');
  await sleep(200);
  await ev(`Accounts.CONTRACTOR_COST_START = null; dispatchEvent(new HashChangeEvent('hashchange')); 1`);
  await sleep(200);
  const addSub = await ev(`(()=>{
    return { name: (document.querySelector('#sub-name')||{}).value, amount: (document.querySelector('#sub-amount')||{}).value, work: (document.querySelector('#sub-work')||{}).value, text: document.querySelector('#main').innerText, rtl: document.documentElement.dir, width: window.innerWidth, hz: document.documentElement.scrollWidth > window.innerWidth };
  })()`);
  check('subcontracts: add form is name, agreed amount, and the work', addSub && addSub.name === 'مقاول السباكة' && addSub.amount === '1,500,000' && addSub.work === 'تمديد شبكة الماء للمجمع المدرسي' && addSub.text.includes('حفظ العقد') && addSub.text.includes('لا يتغير المبلغ إلا بملحق'));
  check('subcontracts: add form rtl, 390px, no overflow', addSub && addSub.rtl === 'rtl' && addSub.width === 390 && addSub.hz === false);
  await go(`${BASE}index.html?role=owner#amend/sc-kahraba`);
  await ev('dispatchEvent(new HashChangeEvent("hashchange"))');
  await sleep(200);
  const addAm = await ev(`(()=>{
    return { title: document.querySelector('#title').textContent, date: (document.querySelector('#am-date')||{}).value, amount: (document.querySelector('#am-amount')||{}).value, note: (document.querySelector('#am-note')||{}).value, text: document.querySelector('#main').innerText, rtl: document.documentElement.dir, width: window.innerWidth, hz: document.documentElement.scrollWidth > window.innerWidth };
  })()`);
  check('subcontracts: amendment form shows the current agreed amount and an add-only row', addAm && addAm.title === 'مقاول الكهرباء' && addAm.text.includes('3,000,000') && addAm.date === '2026-10-28' && addAm.amount === '200,000' && addAm.note === 'خزان ماء إضافي' && addAm.text.includes('يُضاف فقط') && addAm.text.includes('لا تعديل ولا حذف'));
  check('subcontracts: amendment form rtl, 390px, no overflow', addAm && addAm.rtl === 'rtl' && addAm.width === 390 && addAm.hz === false);
  await go(`${BASE}index.html?role=site#entry/p-school`);
  await ev('dispatchEvent(new HashChangeEvent("hashchange"))');
  await sleep(200);
  await ev(`document.querySelector('[data-type="subcontractor"]').click(); 1`);
  await sleep(200);
  const siteForm = await ev(`(()=>{
    const pills = [...document.querySelectorAll('[data-type]')].map(b => ({ id: b.getAttribute('data-type'), label: b.textContent }));
    const sel = document.querySelector('#subcontract');
    const names = sel ? [...sel.options].map(o => o.textContent) : [];
    return { who: document.querySelector('#who').textContent, pills, names, digits: names.some(n => /[0-9٠-٩]/.test(n)), party: !!document.querySelector('#party'), text: document.querySelector('#main').innerText, rtl: document.documentElement.dir, width: window.innerWidth, hz: document.documentElement.scrollWidth > window.innerWidth };
  })()`);
  check('subcontracts: site مقاول form picks names only and shows no agreed or remaining amount', siteForm && siteForm.who.includes('أحمد') && siteForm.pills.some(p => p.id === 'subcontractor' && p.label === 'مقاول') && siteForm.party === false && JSON.stringify(siteForm.names) === JSON.stringify(['ورشة الحدادة','شركة النور للبناء','مقاول الكهرباء']) && siteForm.digits === false && !siteForm.text.includes('المتفق عليه') && !siteForm.text.includes('المتبقي') && !siteForm.text.includes('3,000,000') && !siteForm.text.includes('4,000,000') && !siteForm.text.includes('2,500,000'));
  check('subcontracts: site entry rtl, 390px, no overflow', siteForm && siteForm.rtl === 'rtl' && siteForm.width === 390 && siteForm.hz === false);
  await ev(`document.querySelector('#subcontract').scrollIntoView({block:'center'}); 1`);
  await sleep(200);
  fs.mkdirSync('/opt/cursor/artifacts/screenshots', { recursive: true });
  const siteShot = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true });
  fs.writeFileSync('/opt/cursor/artifacts/screenshots/site-subcontractor-form.png', Buffer.from(siteShot.result.data, 'base64'));
  fs.writeFileSync(path.join(SHOTS, 'site-subcontractor-form.png'), Buffer.from(siteShot.result.data, 'base64'));
  await go(`${BASE}index.html?role=site#project/p-school`);
  await ev('dispatchEvent(new HashChangeEvent("hashchange"))');
  await sleep(200);
  check('subcontracts: site project hides names, agreed amounts, and the badge', await ev(`(()=>{const text=document.querySelector('#main').innerText; return !document.querySelector('#subcontracts') && !text.includes('المتفق عليه') && !text.includes('مسدّد بالكامل') && !text.includes('3,000,000') && !text.includes('4,000,000') && !text.includes('3,200,000') && !text.includes('قيمة العقد');})()`));
  await go(`${BASE}index.html?role=site#sub/sc-kahraba`);
  await ev('dispatchEvent(new HashChangeEvent("hashchange"))');
  await sleep(200);
  check('subcontracts: site detail does not show the amount', await ev(`(()=>{const text=document.querySelector('#main').innerText; return text.includes('هذه الشاشة للمالك') && !text.includes('3,000,000') && !text.includes('3,200,000') && !document.querySelector('.warnbox');})()`));
  // functional: save expense as site -> outbox +1; send now drains
  await go(`${BASE}index.html?role=site#entry`);
  const before = await ev(`AJ.get('outbox').length`);
  await ev(`document.querySelector('[data-add="1000"]').click(); document.querySelector('#save').click(); 1`);
  const after = await ev(`AJ.get('outbox').length`);
  check(`save adds to outbox (${before}->${after})`, after === before + 1);
  await ev('AJ.flush().then(()=>1)');
  const idb = async () => ev(`new Promise(r=>{const q=indexedDB.open('aj-p0');q.onsuccess=()=>{const d=q.result,t=d.transaction(['entries','outbox','projects']);const out={};let n=3;for(const s of ['entries','outbox','projects']){const g=t.objectStore(s).count();g.onsuccess=()=>{out[s]=g.result;if(!--n)r(out)}}}})`);
  const ls = await ev('localStorage.length');
  const i1 = await idb();
  check(`data in IndexedDB (entries ${i1.entries}, outbox ${i1.outbox}, projects ${i1.projects}), localStorage empty (${ls})`, i1.entries > 10 && i1.outbox === after && i1.projects === 3 && ls === 0);
  await reload({});
  const i2 = await idb(); const after2 = await ev(`AJ.get('outbox').length`);
  check('IndexedDB data survives reload', i2.entries === i1.entries && i2.outbox === i1.outbox && after2 === after);
  check('navigator.storage.persist called (result: ' + (await ev('String(AJ.persisted)')) + ')', (await ev('typeof navigator.storage.persist')) === 'function');
  check('header bell shows the unsent count', await ev(`(()=>{const btn=document.querySelector('#outbox');const badge=btn&&btn.querySelector('.bell-badge');const panel=document.querySelector('#bell-panel');const n=AJ.get('outbox').length;const label=(btn&&btn.getAttribute('aria-label'))||'';const text=panel?panel.innerText:'';return btn&&btn.tagName==='BUTTON'&&n===${after}&&label.includes('لم يُرسل بعد: '+n)&&badge&&badge.hidden===false&&badge.textContent===String(n)&&text.includes('لم يُرسل بعد')&&text.includes('آخر مزامنة')&&text.includes('إرسال الآن')&&text.includes(String(n))&&!document.querySelector('#send')})()`));
  // offline reload: SW must control page, then block network
  await ev(`navigator.serviceWorker.ready.then(()=>1)`); await go(`${BASE}index.html?role=owner#home`);
  check('service worker controls page', await ev('!!navigator.serviceWorker.controller'));
  await send('Network.enable');
  networkEnabled = true;
  await setNetwork(true);
  await reload({ ignoreCache: false }, { offline: true });
  const off = await ev(`(()=>{const btn=document.querySelector('#outbox');const badge=btn&&btn.querySelector('.bell-badge');const n=String((AJ.get('outbox')||[]).length);return {t:document.querySelector('main')?.innerText||'', label:(btn&&btn.getAttribute('aria-label'))||'', badge:badge?badge.textContent:'', hidden:!(badge&&badge.hidden===false), on:navigator.onLine, n}})()`);
  check('offline reload renders app with data', off.t.includes('صافي الربح') && off.n === String(after) && off.label.includes('لم يُرسل بعد: ' + off.n) && off.label.includes('بدون إنترنت') && off.badge === off.n && off.hidden === false && off.on === false);
  await send('Page.captureScreenshot', { format: 'png' }).then(s => fs.writeFileSync(path.join(SHOTS, 'offline-reload-owner-home.png'), Buffer.from(s.result.data, 'base64')));
  await ev(`(()=>{const b=document.querySelector('#outbox');if(b.getAttribute('aria-expanded')!=='true')b.click();document.querySelector('#bell-send').click();return 1})(); AJ.flush().then(()=>1)`);
  check('send now drains outbox', (await ev(`AJ.get('outbox').length`)) === 0 && (await ev(`(()=>{const btn=document.querySelector('#outbox');const badge=btn.querySelector('.bell-badge');const text=document.querySelector('#bell-panel').innerText;return badge.hidden===true&&(btn.getAttribute('aria-label')||'').includes('لم يُرسل بعد: 0')&&text.includes('لم يُرسل بعد')&&text.includes('إرسال الآن')&&text.includes('0')})()`)));
  const csv = await ev(`(()=>{let got=null;const o=URL.createObjectURL;URL.createObjectURL=b=>{got=b;return 'blob:x'};document.querySelector('#csv').click();URL.createObjectURL=o;return got?got.text():null})()`);
  check('owner CSV export produces rows', csv && csv.split('\r\n').length > 10 && csv.includes('reversesEntryId') && csv.includes('createdByName') && csv.includes('partyName'));
  const shotOf = async file => { const s = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true }); fs.writeFileSync(path.join(SHOTS, file), Buffer.from(s.result.data, 'base64')); };
  await ev(`location.hash='#entry'; document.querySelector('#role').value='owner'; document.querySelector('#role').dispatchEvent(new Event('change')); 1`);
  await sleep(200);
  await ev(`document.querySelector('[data-proj="p-school"]').click(); 1`);
  await ev(`document.querySelector('[data-add="1000000"]').click(); 1`);
  await ev(`document.querySelector('#party').value='  مكتب الأنوار  '; document.querySelector('#desc').value='قيد للعرض'; document.querySelector('#save').click(); 1`);
  const saved = await ev(`(()=>{const e=(AJ.get('entries')||[]).find(x=>x.description==='قيد للعرض');return e&&{party:e.partyName,name:e.createdByName,project:e.projectId}})()`);
  check('save stores trimmed payee and the owner name', saved && saved.party === 'مكتب الأنوار' && saved.name === 'أمير' && saved.project === 'p-school');
  await ev(`location.hash='#project/p-school'; dispatchEvent(new HashChangeEvent('hashchange')); 1`);
  await sleep(200);
  check('tapping a row opens details', await ev(`(()=>{const row=[...document.querySelectorAll('.entry')].find(el=>el.innerText.includes('قيد للعرض'));row.querySelector('a.entry-open').click();return location.hash.startsWith('#detail/')})()`));
  await sleep(200);
  const ownerDetail = await ev(`document.querySelector('#main').innerText`);
  check('owner details show the entry', ['النوع','المبلغ','مشروع المدرسة','قيد للعرض','مكتب الأنوار','أمير','لم يُرسل','1,000,000'].every(t => ownerDetail.includes(t)));
  await shotOf('owner-details.png');
  const ownerButtons = await ev(`['#entry-print','#entry-pdf','#entry-file'].map(s => { const el = document.querySelector(s); return el ? el.textContent : ''; })`);
  check('owner details have print, PDF, and file buttons', ownerButtons && ownerButtons.join('|') === 'طباعة|حفظ PDF|حفظ كملف');
  const ownerPrint = await ev(`(() => {
    window.__printed = 0;
    window.print = () => { window.__printed++; };
    document.querySelector('#entry-print').click();
    document.querySelector('#entry-pdf').click();
    const text = document.querySelector('#print-root').textContent || '';
    const entry = (AJ.get('entries') || []).find(e => e.description === 'قيد للعرض');
    const fields = Ledger.entryExportFields(AJ.get('users').find(u => u.uid === 'u-ameer'), entry, { projects: AJ.get('projects'), entries: AJ.get('entries'), finance: AJ.get('projectFinance'), policy: Ledger.DEFAULT_POLICY });
    return { printed: window.__printed, ok: !!fields && fields.every(f => text.includes(f.value)), text };
  })()`);
  check('owner print layout shows the entry fields', ownerPrint && ownerPrint.printed === 2 && ownerPrint.ok && ['أهل الجزيرة','مشروع المدرسة','1,000,000','مكتب الأنوار','أمير','قيد للعرض','د.ع'].every(t => ownerPrint.text.includes(t)));
  const ownerFile = await ev(`(async () => {
    const u = AJ.get('users').find(x => x.uid === 'u-ameer');
    const entry = (AJ.get('entries') || []).find(e => e.description === 'قيد للعرض');
    const expected = Ledger.entryToCSV(u, entry, { projects: AJ.get('projects'), entries: AJ.get('entries'), finance: AJ.get('projectFinance'), policy: Ledger.DEFAULT_POLICY });
    const body = expected.slice(1);
    const bomOf = async file => { const b = new Uint8Array(await file.arrayBuffer()); return b[0] === 0xEF && b[1] === 0xBB && b[2] === 0xBF; };
    let shared = null;
    navigator.canShare = () => true;
    navigator.share = async (data) => { const file = data.files[0]; shared = { text: await file.text(), name: file.name, bom: await bomOf(file) }; };
    document.querySelector('#entry-file').click();
    for (let i = 0; i < 20 && !shared; i++) await new Promise(r => setTimeout(r, 20));
    let downloaded = null;
    navigator.canShare = () => false;
    const prev = URL.createObjectURL;
    URL.createObjectURL = b => { downloaded = b; return 'blob:entry-export'; };
    document.querySelector('#entry-file').click();
    const downloadText = downloaded ? await downloaded.text() : '';
    const downloadBom = downloaded ? await bomOf(downloaded) : false;
    URL.createObjectURL = prev;
    return { body, shared, downloadText, downloadBom, bom: expected.charCodeAt(0) === 0xFEFF };
  })()`);
  check('owner entry CSV share and download match', ownerFile && ownerFile.bom && ownerFile.shared && ownerFile.shared.bom && ownerFile.downloadBom && ownerFile.shared.text === ownerFile.body && ownerFile.downloadText === ownerFile.body && ownerFile.shared.name.indexOf('aj-entry-') === 0 && ownerFile.body.includes('قيد للعرض') && ownerFile.body.includes('مكتب الأنوار'));
  await send('Emulation.setDeviceMetricsOverride', { width: 794, height: 1123, deviceScaleFactor: 2, mobile: false });
  await send('Emulation.setEmulatedMedia', { media: 'print' });
  await sleep(150);
  check('owner print stylesheet hides the app', await ev(`getComputedStyle(document.querySelector('#print-root')).display === 'block' && getComputedStyle(document.querySelector('#app')).display === 'none'`));
  check('owner print keeps the Baghdad clock in order', await ev(`(() => { const row = [...document.querySelectorAll('#print-root tr')].find(tr => tr.textContent.includes('وقت التسجيل')); const cell = row && row.querySelector('td'); const date = [...document.querySelectorAll('#print-root tr')].find(tr => tr.textContent.includes('تاريخ القيد')); return !!cell && /^\\d{2}:\\d{2}:\\d{2}$/.test(cell.textContent.trim()) && cell.dir === 'ltr' && getComputedStyle(cell).direction === 'ltr' && !!date && !cell.textContent.includes(date.querySelector('td').textContent.trim()); })()`));
  await shotOf('print-layout-owner.png');
  await send('Emulation.setEmulatedMedia', { media: 'screen' });
  await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
  check('back returns to the project', await ev(`document.querySelector('#back').click(); location.hash==='#project/p-school'`));
  await ev(`const row=[...document.querySelectorAll('.entry')].find(el=>el.innerText.includes('إدخال خاطئ')&&!el.innerText.includes('تصحيح')); row.querySelector('a.entry-open').click(); 1`);
  await sleep(200);
  const reversed = await ev(`document.querySelector('#main').innerText`);
  check('reversed entry shows the link and reason, and a dash for the old name', reversed.includes('عرض قيد العكس') && reversed.includes('مبلغ مكرر (مثال)') && reversed.includes('—') && !reversed.includes('أحمد'));
  await ev(`document.querySelector('#role').value='site'; location.hash='#home'; document.querySelector('#role').dispatchEvent(new Event('change')); 1`);
  await sleep(200);
  check('site home row opens own details', await ev(`(()=>{const a=document.querySelector('#main a.entry-open'); if(!a) return false; a.click(); return location.hash.startsWith('#detail/')})()`));
  await sleep(200);
  const siteDetail = await ev(`({text:document.querySelector('#main').innerText, html:document.querySelector('#main').innerHTML})`);
  check('site details show the recorder and no profit or others income', siteDetail.text.includes('سجّله') && siteDetail.text.includes('أحمد') && !/ربح|المقبوض|خسارة/.test(siteDetail.text) && !siteDetail.text.includes('40,000,000') && !siteDetail.text.includes('30,000,000'));
  await ev(`location.hash='#project/p-road'; dispatchEvent(new HashChangeEvent('hashchange')); 1`);
  await sleep(150);
  check('site project row opens details', await ev(`(()=>{const row=[...document.querySelectorAll('.entry')].find(el=>el.innerText.includes('أجور')); if(!row) return false; row.querySelector('a.entry-open').click(); return location.hash.startsWith('#detail/')})()`));
  await sleep(200);
  const labour = await ev(`document.querySelector('#main').innerText`);
  check('site expense details show the recorder and hide profit', labour.includes('أجور') && labour.includes('أحمد') && labour.includes('8,200,000') && !/ربح|المقبوض|خسارة/.test(labour) && !labour.includes('11,200,000'));
  await shotOf('site-details.png');
  const siteButtons = await ev(`['#entry-print','#entry-pdf','#entry-file'].map(s => { const el = document.querySelector(s); return el ? el.textContent : ''; })`);
  check('site details have print, PDF, and file buttons', siteButtons && siteButtons.join('|') === 'طباعة|حفظ PDF|حفظ كملف');
  const sitePrint = await ev(`(() => {
    window.__printed = 0;
    window.print = () => { window.__printed++; };
    document.querySelector('#entry-print').click();
    document.querySelector('#entry-pdf').click();
    const text = document.querySelector('#print-root').textContent || '';
    const entry = (AJ.get('entries') || []).find(e => e.id === 'seed-6');
    const fields = Ledger.entryExportFields(AJ.get('users').find(u => u.uid === 'u-ahmed'), entry, { projects: AJ.get('projects'), entries: AJ.get('entries'), finance: AJ.get('projectFinance'), policy: Ledger.DEFAULT_POLICY });
    const banned = ['ربح','المقبوض','خسارة','قيمة العقد','contractAmount','profit','60,000,000','40,000,000','11,200,000','30,000,000','60000000'];
    return { printed: window.__printed, ok: !!fields && fields.every(f => text.includes(f.value)), clean: banned.every(w => !text.includes(w)), text };
  })()`);
  check('site print layout has the expense and no hidden money', sitePrint && sitePrint.printed === 2 && sitePrint.ok && sitePrint.clean && ['أهل الجزيرة','مشروع الطريق','عمالة/سلفة','8,200,000','أحمد','أجور','تاريخ القيد','2026-10-06','وقت التسجيل','12:00:06'].every(t => sitePrint.text.includes(t)) && !sitePrint.text.includes('2026-10-01'));
  const siteFile = await ev(`(async () => {
    const u = AJ.get('users').find(x => x.uid === 'u-ahmed');
    const entry = (AJ.get('entries') || []).find(e => e.id === 'seed-6');
    const ctx = { projects: AJ.get('projects'), entries: AJ.get('entries'), finance: AJ.get('projectFinance'), policy: Ledger.DEFAULT_POLICY };
    const expected = Ledger.entryToCSV(u, entry, ctx);
    const hidden = Ledger.entryToCSV(u, (AJ.get('entries') || []).find(e => e.id === 'seed-1'), ctx);
    const body = expected.slice(1);
    const bomOf = async file => { const b = new Uint8Array(await file.arrayBuffer()); return b[0] === 0xEF && b[1] === 0xBB && b[2] === 0xBF; };
    let shared = null;
    navigator.canShare = () => true;
    navigator.share = async (data) => { const file = data.files[0]; shared = { text: await file.text(), bom: await bomOf(file) }; };
    document.querySelector('#entry-file').click();
    for (let i = 0; i < 20 && shared == null; i++) await new Promise(r => setTimeout(r, 20));
    navigator.canShare = () => false;
    let downloaded = null;
    const prev = URL.createObjectURL;
    URL.createObjectURL = b => { downloaded = b; return 'blob:entry-export'; };
    document.querySelector('#entry-file').click();
    const downloadText = downloaded ? await downloaded.text() : '';
    const downloadBom = downloaded ? await bomOf(downloaded) : false;
    URL.createObjectURL = prev;
    return { body, shared, downloadText, downloadBom, hidden, bom: expected.charCodeAt(0) === 0xFEFF };
  })()`);
  check('site entry CSV share and download omit hidden money', siteFile && siteFile.hidden === null && siteFile.bom && siteFile.shared && siteFile.shared.bom && siteFile.downloadBom && siteFile.shared.text === siteFile.body && siteFile.downloadText === siteFile.body && siteFile.body.includes('8,200,000') && siteFile.body.includes('أجور') && !siteFile.body.includes('11,200,000') && !siteFile.body.includes('contractAmount') && !siteFile.body.includes('40,000,000'));
  await send('Emulation.setDeviceMetricsOverride', { width: 794, height: 1123, deviceScaleFactor: 2, mobile: false });
  await send('Emulation.setEmulatedMedia', { media: 'print' });
  await sleep(150);
  check('site print stylesheet hides the app', await ev(`getComputedStyle(document.querySelector('#print-root')).display === 'block' && getComputedStyle(document.querySelector('#app')).display === 'none' && !(document.querySelector('#print-root').textContent || '').includes('11,200,000')`));
  check('site print keeps the Baghdad clock in order', await ev(`(() => { const row = [...document.querySelectorAll('#print-root tr')].find(tr => tr.textContent.includes('وقت التسجيل')); const cell = row && row.querySelector('td'); const dateRow = [...document.querySelectorAll('#print-root tr')].find(tr => tr.textContent.includes('تاريخ القيد')); const date = dateRow && dateRow.querySelector('td').textContent.trim(); return !!cell && cell.textContent.trim() === '12:00:06' && date === '2026-10-06' && cell.dir === 'ltr' && getComputedStyle(cell).direction === 'ltr' && !(document.querySelector('#print-root').textContent || '').includes('2026-10-01'); })()`));
  await shotOf('print-layout-site.png');
  await send('Emulation.setEmulatedMedia', { media: 'screen' });
  await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
  await ev(`location.hash='#detail/seed-1'; dispatchEvent(new HashChangeEvent('hashchange')); 1`);
  await sleep(150);
  const hiddenIncome = await ev(`document.querySelector('#main').innerText`);
  check('site cannot open another user income entry', hiddenIncome.includes('القيد غير متاح') && !hiddenIncome.includes('40,000,000') && !hiddenIncome.includes('دفعة أولى'));
  check('hidden entry has no export buttons', await ev(`!document.querySelector('#entry-print') && !document.querySelector('#entry-pdf') && !document.querySelector('#entry-file')`));
  await ev(`location.hash='#project/p-school'; dispatchEvent(new HashChangeEvent('hashchange')); 1`);
  await sleep(150);
  const revTap = await ev(`(()=>{window.prompt=()=>null; const before=location.hash; const btn=document.querySelector('[data-rev]'); if(!btn||btn.closest('a')) return 'nested-or-missing'; btn.click(); return location.hash===before && !location.hash.startsWith('#detail/') ? 'stayed' : location.hash})()`);
  check('reverse click does not open details', revTap === 'stayed');
  const revDone = await ev(`(()=>{window.prompt=()=>'خطأ في الإدخال'; const before=location.hash; const n=(AJ.get('entries')||[]).length; const btn=document.querySelector('[data-rev]'); btn.click(); const rows=AJ.get('entries')||[]; const added=rows.length===n+1; const last=rows[rows.length-1]; return before===location.hash && !location.hash.startsWith('#detail/') && added && last.isReversal===true && last.createdByName==='أحمد'})()`);
  check('reverse still writes a reversal in the recorder name', revDone === true);
  await ev(`location.hash='#entry'; dispatchEvent(new HashChangeEvent('hashchange')); 1`);
  await sleep(150);
  await ev(`document.querySelector('[data-add="1000"]').click(); 1`);
  await ev(`document.querySelector('#party').value=${JSON.stringify('<img src=x onerror=alert(1)>')}; document.querySelector('#desc').value=${JSON.stringify('<script>alert(1)</script>')}; document.querySelector('#save').click(); 1`);
  await ev(`(()=>{const e=(AJ.get('entries')||[]).find(x=>x.partyName==='<img src=x onerror=alert(1)>'); location.hash='#detail/'+e.id; return 1})()`);
  await sleep(150);
  const xss = await ev(`({img:!!document.querySelector('#main img'), script:!!document.querySelector('#main script'), html:document.querySelector('#main').innerHTML, text:document.querySelector('#main').innerText})`);
  check('details escape payee and description', xss.img === false && xss.script === false && !xss.html.includes('<img') && !xss.html.includes('<script') && xss.text.includes('<img') && xss.text.includes('alert(1)'));
  await ev(`document.querySelector('#role').value='owner'; location.hash='#person/u-ahmed'; document.querySelector('#role').dispatchEvent(new Event('change')); 1`);
  await sleep(200);
  await ev(`document.querySelector('[data-assign="p-road"]').checked=false; document.querySelector('[data-assign="p-market"]').checked=true; document.querySelector('#person-name').value='أحمد الموقع'; document.querySelector('#save-person').click(); 1`);
  await sleep(250);
  check('editing a person stores the name and exactly the checked projects', await ev(`(()=>{const u=AJ.get('users').find(x=>x.uid==='u-ahmed'); const ids=(u.assignedProjectIds||[]).slice().sort().join(); return location.hash==='#people' && u.displayName==='أحمد الموقع' && u.active===true && u.role==='site' && ids==='p-market,p-school'})()`));
  await ev(`location.hash='#person'; dispatchEvent(new HashChangeEvent('hashchange')); 1`);
  await sleep(200);
  const hostile = '<img src=x onerror=alert(1)>';
  await ev(`document.querySelector('#person-uid').value='u-new'; document.querySelector('#person-name').value=${JSON.stringify(hostile)}; document.querySelector('#person-email').value='new@example.invalid'; document.querySelector('#person-role').value='owner'; document.querySelector('#person-active').checked=false; document.querySelector('[data-assign="p-school"]').checked=true; document.querySelector('#save-person').click(); 1`);
  await sleep(250);
  const made = await ev(`(()=>{const u=AJ.get('users').find(x=>x.uid==='u-new'); const html=document.querySelector('#main').innerHTML; return {ok:!!u && u.role==='owner' && u.active===false && u.assignedProjectIds.join()==='p-school' && u.displayName===${JSON.stringify(hostile)}, img:!!document.querySelector('#main img'), raw:html.includes('<img'), text:document.querySelector('#main').innerText.includes('<img')}})()`);
  check('a new person is stored and the name is escaped', made.ok && made.img === false && made.raw === false && made.text === true);
  await ev(`document.querySelector('#role').value='site'; location.hash='#projects'; document.querySelector('#role').dispatchEvent(new Event('change')); 1`);
  await sleep(200);
  const siteProjects = await ev(`({text:document.querySelector('#main').innerText, tab:!!document.querySelector('[data-tab="people"]')})`);
  check('site sees exactly the projects assigned in the owner screen', siteProjects.text.includes('مشروع المدرسة') && siteProjects.text.includes('بناية السوق') && !siteProjects.text.includes('مشروع الطريق') && siteProjects.tab === false);
  check('site has no العُهد tab', await ev(`!document.querySelector('[data-tab="foremen"]')`));
  await ev(`location.hash='#people'; dispatchEvent(new HashChangeEvent('hashchange')); 1`);
  await sleep(150);
  check('site person screen does not list people', await ev(`document.querySelector('#main').innerText.includes('هذه الشاشة للمالك') && !document.querySelector('#person-uid') && !document.querySelector('[data-assign]')`));
  await ev(`document.querySelector('#role').value='owner'; location.hash='#project/p-school'; document.querySelector('#role').dispatchEvent(new Event('change')); 1`);
  await sleep(200);
  await ev(`document.querySelector('#contract').value='1234567'; document.querySelector('#save-contract').click(); 1`);
  await sleep(200);
  check('owner save stores the contract away from the project', await ev(`(()=>{const p=AJ.get('projects').find(x=>x.id==='p-school'); const f=(AJ.get('projectFinance')||{})['p-school']; return !!p && !('contractAmount' in p) && f.contractAmount===1234567 && f.pending===true && (AJ.get('outbox')||[]).includes('p-school') && document.querySelector('#main').innerText.includes('1,234,567')})()`));
  await ev(`(()=>{
    const el = document.querySelector('#contract');
    el.value = '١٥٠٠٠٠';
    el.dispatchEvent(new Event('input', { bubbles: true }));
    window.__contractArabic = el.value;
    el.value = '1,50000';
    el.dispatchEvent(new Event('input', { bubbles: true }));
    window.__contractGrouped = el.value;
    document.querySelector('#save-contract').click();
    return 1;
  })()`);
  await sleep(200);
  check('contract 1,50000 groups to 150,000 and saves 150000', await ev(`(()=>{
    const f = (AJ.get('projectFinance') || {})['p-school'];
    const el = document.querySelector('#contract');
    return window.__contractArabic === '150,000' && window.__contractGrouped === '150,000' && f.contractAmount === 150000 && !!el && el.value === '150,000';
  })()`));
  await ev(`(()=>{
    const el = document.querySelector('#contract');
    el.value = '0';
    el.dispatchEvent(new Event('input', { bubbles: true }));
    window.__contractZero = el.value;
    document.querySelector('#save-contract').click();
    return 1;
  })()`);
  await sleep(200);
  check('contract 0 stays 0', await ev(`(()=>{
    const f = (AJ.get('projectFinance') || {})['p-school'];
    const el = document.querySelector('#contract');
    return window.__contractZero === '0' && f.contractAmount === 0 && !!el && el.value === '0';
  })()`));
  await ev(`document.querySelector('#role').value='site'; location.hash='#project/p-school'; document.querySelector('#role').dispatchEvent(new Event('change')); 1`);
  await sleep(200);
  const hiddenContract = await ev(`document.querySelector('#main').innerText`);
  check('site project still has no contract after the owner save', !hiddenContract.includes('قيمة العقد') && !hiddenContract.includes('1,234,567') && !hiddenContract.includes('60,000,000') && await ev(`!document.querySelector('#contract')`));
  await go(`${BASE}index.html?role=owner#entry`, { offline: true });
  const keptForm = await ev(`(()=>{
    document.querySelector('#desc').value = 'ملاحظة لا تُمسح';
    document.querySelector('#party').value = 'جهة لا تُمسح';
    document.querySelector('#amt').value = '٧';
    dispatchEvent(new Event('offline'));
    dispatchEvent(new Event('online'));
    const pill = document.querySelector('[data-type="labour"]');
    if (pill) pill.click();
    const desc = document.querySelector('#desc');
    const party = document.querySelector('#party');
    const amt = document.querySelector('#amt');
    return { desc: desc && desc.value, party: party && party.value, amt: amt && amt.value };
  })()`);
  check('note, party, and amount survive online, offline, and a re-render', keptForm && keptForm.desc === 'ملاحظة لا تُمسح' && keptForm.party === 'جهة لا تُمسح' && keptForm.amt === '٧');
  const attempt = async raw => ev(`(()=>{
    const before = (AJ.get('entries') || []).length;
    const amt = document.querySelector('#amt');
    amt.value = ${JSON.stringify(raw)};
    document.querySelector('#desc').value = 'amount-case';
    document.querySelector('#save').click();
    const entries = AJ.get('entries') || [];
    const msg = (document.querySelector('#msg') && document.querySelector('#msg').innerText) || '';
    const added = entries.length - before;
    const last = added ? entries[entries.length - 1] : null;
    return { added, msg, amount: last && last.amount, desc: last && last.description };
  })()`);
  const neg = await attempt('-3');
  check('amount -3 is rejected and not stored as 3', neg.added === 0 && /صحيحاً/.test(neg.msg));
  const frac = await attempt('1.5');
  check('amount 1.5 is rejected and not stored as 15', frac.added === 0 && /صحيحاً/.test(frac.msg));
  const fracKept = await ev(`(()=>{
    dispatchEvent(new Event('offline'));
    dispatchEvent(new Event('online'));
    const msg = (document.querySelector('#msg') && document.querySelector('#msg').innerText) || '';
    return { msg, saved: (AJ.get('entries') || []).some(e => e && e.description === 'amount-case' && e.amount === 1.5) };
  })()`);
  check('amount 1.5 message survives a redraw', fracKept && fracKept.saved === false && /صحيحاً/.test(fracKept.msg));
  const comma = await attempt('2,5');
  check('amount 2,5 is rejected and not stored as 25', comma.added === 0 && /صحيحاً/.test(comma.msg));
  const indic = await attempt('٧');
  check('Arabic-Indic ٧ is saved as 7', indic.added === 1 && indic.amount === 7);
  const ceiling = await attempt('10000000000');
  check('the rules ceiling 10000000000 is accepted', ceiling.added === 1 && ceiling.amount === 10000000000);
  const over = await attempt('10000000001');
  check('amount above 10000000000 is rejected with the ceiling', over.added === 0 && /10,000,000,000/.test(over.msg));
  const huge = await attempt('99999999999999999999');
  check('a 20-digit amount is rejected and not stored as 1e20', huge.added === 0 && /10,000,000,000/.test(huge.msg));
  const partyLimit = await ev(`(()=>{
    const el = document.querySelector('#party');
    el.value = 'ا'.repeat(el.maxLength);
    el.setSelectionRange(el.value.length, el.value.length);
    el.dispatchEvent(new InputEvent('beforeinput', { bubbles: true, cancelable: true, data: 'ز', inputType: 'insertText' }));
    return (document.querySelector('#msg') && document.querySelector('#msg').textContent) || '';
  })()`);
  check('an over-long party name shows a limit message', /100/.test(partyLimit));
  const partyKept = await ev(`(()=>{
    dispatchEvent(new Event('offline'));
    dispatchEvent(new Event('online'));
    return (document.querySelector('#msg') && document.querySelector('#msg').textContent) || '';
  })()`);
  check('the party limit message survives a redraw', /100/.test(partyKept || ''));
  const nameLimit = await ev(`(()=>{
    const role = document.querySelector('#role');
    role.value = 'owner';
    role.dispatchEvent(new Event('change'));
    location.hash = '#person';
    dispatchEvent(new HashChangeEvent('hashchange'));
    const el = document.querySelector('#person-name');
    if (!el) return 'missing';
    el.focus();
    el.value = 'ن'.repeat(el.maxLength);
    el.setSelectionRange(el.value.length, el.value.length);
    el.dispatchEvent(new InputEvent('beforeinput', { bubbles: true, cancelable: true, data: 'ا', inputType: 'insertText' }));
    return (document.querySelector('#person-msg') && document.querySelector('#person-msg').textContent) || 'empty';
  })()`);
  check('an over-long person name shows a limit message', /80/.test(nameLimit || ''));
  const nameKept = await ev(`(()=>{
    dispatchEvent(new Event('offline'));
    dispatchEvent(new Event('online'));
    return (document.querySelector('#person-msg') && document.querySelector('#person-msg').textContent) || '';
  })()`);
  check('the person-name limit message survives a redraw', /80/.test(nameKept || ''));
  const wide = await ev(`(()=>{
    const who = document.querySelector('#who');
    who.textContent = 'مستخدم موقع · ' + 'و'.repeat(80);
    const wrap = getComputedStyle(who).overflowWrap;
    const hz = document.documentElement.scrollWidth > document.documentElement.clientWidth + 1;
    return { wrap, hz };
  })()`);
  check('an 80-character name without spaces does not widen the page', wide && wide.hz === false && (wide.wrap === 'anywhere' || wide.wrap === 'break-word'));
  const listView = async (role, projectId, limit = 50) => ev(`(()=>{
    const u = (AJ.get('users') || []).find(x => x.uid === ${JSON.stringify(role === 'site' ? 'u-ahmed' : 'u-ameer')});
    const ctx = { projects: AJ.get('projects'), entries: AJ.get('entries'), finance: AJ.get('projectFinance'), policy: Ledger.DEFAULT_POLICY, syncErrors: AJ.get('syncErrors') || {} };
    const list = Ledger.projectEntryList(u, ${JSON.stringify(projectId)}, ctx, { limit: ${Number(limit) || 50} });
    const text = (document.querySelector('#main') && document.querySelector('#main').innerText) || '';
    const html = (document.querySelector('#main') && document.querySelector('#main').innerHTML) || '';
    const rows = [...document.querySelectorAll('#entry-list a.entry-open')];
    const ids = rows.map(a => (a.getAttribute('href') || '').replace('#detail/', ''));
    const fields = !!list && rows.length === list.rows.length && list.rows.every((row, i) => {
      const t = rows[i].innerText;
      return t.includes(row.type) && t.includes(row.amount) && t.includes(row.entryDate) && t.includes(row.recorder) && t.includes(row.party) && (!row.reversalStatus || t.includes(row.reversalStatus));
    });
    return {
      same: !!list && ids.join('|') === list.rows.map(r => r.id).join('|'),
      fields, reads: list && list.reads, total: list && list.total, n: rows.length,
      keys: !!list && list.rows.every(r => Object.keys(r).join(',') === 'id,type,amount,entryDate,recorder,party,reversalStatus'),
      text, html, more: !!document.querySelector('#more-entries'),
      hz: document.documentElement.scrollWidth > document.documentElement.clientWidth + 1,
      hash: location.hash, tab: document.querySelector('.tabs a.on') && document.querySelector('.tabs a.on').dataset.tab,
    };
  })()`);
  await ev(`document.querySelector('#role').value='owner'; location.hash='#project/p-school'; document.querySelector('#role').dispatchEvent(new Event('change')); 1`);
  await sleep(200);
  check('owner project screen has the all-entries button', await ev(`(()=>{const a=document.querySelector('#all-entries'); return !!a && a.textContent==='عرض جميع القيود' && a.getAttribute('href')==='#entries/p-school'})()`));
  await ev(`document.querySelector('#all-entries').click(); 1`);
  await sleep(200);
  const ownerEntries = await listView('owner', 'p-school');
  check('owner list is this project, newest first, from memory', ownerEntries && ownerEntries.same && ownerEntries.fields && ownerEntries.keys && ownerEntries.reads === 0 && ownerEntries.total > 0 && ownerEntries.n === ownerEntries.total && ownerEntries.more === false && ownerEntries.hash === '#entries/p-school' && ownerEntries.tab === 'projects' && ownerEntries.text.includes('قيد عكسي') && ownerEntries.text.includes('معكوس') && ownerEntries.text.includes('40,000,000') && !ownerEntries.text.includes('بناية السوق') && !ownerEntries.text.includes('6,800,000') && !ownerEntries.text.includes('قيمة العقد') && !ownerEntries.text.includes('60,000,000') && !ownerEntries.html.includes('contractAmount') && ownerEntries.hz === false);
  await shotOf('owner-all-entries.png');
  const ownerHref = await ev(`(()=>{const a=document.querySelector('#entry-list a.entry-open'); if(!a) return ''; a.click(); return a.getAttribute('href')||''; })()`);
  await sleep(200);
  check('tapping a listed entry opens its details', await ev(`location.hash===${JSON.stringify(ownerHref)} && location.hash.startsWith('#detail/') && !!document.querySelector('#entry-print') && !!document.querySelector('#entry-pdf') && !!document.querySelector('#entry-file')`));
  await ev(`document.querySelector('#back').click(); 1`);
  await sleep(200);
  check('details back returns to the project list', await ev(`location.hash==='#entries/p-school' && !!document.querySelector('#entry-list')`));
  check('project list works offline from the cache', await ev(`navigator.onLine===false && (document.querySelector('#entry-list').innerText||'').includes('كل القيود')`));
  await ev(`document.querySelector('#role').value='site'; location.hash='#project/p-school'; document.querySelector('#role').dispatchEvent(new Event('change')); 1`);
  await sleep(200);
  check('site project screen has the all-entries button', await ev(`(()=>{const a=document.querySelector('#all-entries'); return !!a && a.textContent==='عرض جميع القيود' && !document.querySelector('#main').innerText.includes('قيمة العقد')})()`));
  await ev(`document.querySelector('#all-entries').click(); 1`);
  await sleep(200);
  const siteEntries = await listView('site', 'p-school');
  const siteBanned = ['ربح', 'المقبوض', 'خسارة', 'قيمة العقد', 'contractAmount', 'projectFinance', '60,000,000', '40,000,000 د.ع', '10,000,000 د.ع', '11,200,000', '6,800,000', 'بناية السوق', 'دفعة عميل'];
  check('site list shows only allowed project entries', siteEntries && siteEntries.same && siteEntries.fields && siteEntries.keys && siteEntries.reads === 0 && siteEntries.more === false && siteEntries.text.includes('30,000,000') && siteEntries.text.includes('معكوس') && siteEntries.text.includes('قيد عكسي') && siteBanned.every(w => !siteEntries.text.includes(w) && !siteEntries.html.includes(w)) && siteEntries.hz === false);
  await shotOf('site-all-entries.png');
  const siteHref = await ev(`(()=>{const row=[...document.querySelectorAll('#entry-list a.entry-open')].find(a=>a.innerText.includes('30,000,000')); if(!row) return ''; row.click(); return row.getAttribute('href')||''; })()`);
  await sleep(200);
  check('tapping a site row opens details without forbidden money', await ev(`(()=>{const text=document.querySelector('#main').innerText; return location.hash===${JSON.stringify(siteHref)} && location.hash.startsWith('#detail/') && text.includes('30,000,000') && text.includes('أمير') && !!document.querySelector('#entry-print') && !/ربح|المقبوض|خسارة/.test(text) && !text.includes('40,000,000') && !text.includes('قيمة العقد'); })()`));
  await ev(`location.hash='#entries/p-market'; dispatchEvent(new HashChangeEvent('hashchange')); 1`);
  await sleep(150);
  const siteMarket = await listView('site', 'p-market');
  check('site market list shows the expense and hides the client payment', siteMarket && siteMarket.same && siteMarket.text.includes('6,800,000') && siteMarket.text.includes('مقاول') && !siteMarket.text.includes('6,000,000') && !siteMarket.text.includes('دفعة عميل') && !/ربح|المقبوض|خسارة|قيمة العقد/.test(siteMarket.text));
  await ev(`location.hash='#entries/p-road'; dispatchEvent(new HashChangeEvent('hashchange')); 1`);
  await sleep(150);
  check('site cannot list a project that was unassigned', await ev(`document.querySelector('#main').innerText.includes('المشروع غير متاح') && !document.querySelector('#entry-list') && !document.querySelector('#main').innerText.includes('2,000,000') && !document.querySelector('#main').innerText.includes('11,200,000') && !document.querySelector('#main').innerText.includes('8,200,000')`));
  await ev(`document.querySelector('#back-project').click(); 1`);
  await sleep(100);
  check('list back from a hidden project returns to projects', await ev(`location.hash==='#projects'`));
  await ev(`document.querySelector('#role').value='owner'; location.hash='#projects'; document.querySelector('#role').dispatchEvent(new Event('change')); 1`);
  await sleep(200);
  const emptyId = await ev(`(()=>{ window.prompt=(q)=>String(q).includes('زبون')?'زبون فارغ':'مشروع فارغ'; document.querySelector('#newproj').click(); const card=[...document.querySelectorAll('a.proj')].find(a=>a.innerText.includes('مشروع فارغ')); if(!card) return ''; const id=(card.getAttribute('href')||'').replace('#project/',''); location.hash='#entries/'+id; dispatchEvent(new HashChangeEvent('hashchange')); return id; })()`);
  await sleep(150);
  check('a project with no entries shows an empty list', await ev(`(()=>{const text=document.querySelector('#main').innerText; const title=document.querySelector('#title').textContent; return ${JSON.stringify(emptyId)} && location.hash==='#entries/'+${JSON.stringify(emptyId)} && text.includes('لا توجد قيود لهذا المشروع') && title.includes('مشروع فارغ') && !document.querySelector('#more-entries') && !document.querySelector('#entry-list a.entry-open')})()`));
  await shotOf('empty-all-entries.png');
  const wrote = await ev(`(async () => { try {
    const base = 9000000000000000;
    await new Promise((resolve, reject) => {
      const q = indexedDB.open('aj-p0');
      q.onerror = () => reject(q.error || new Error('idb'));
      q.onsuccess = () => {
        const d = q.result;
        const tx = d.transaction('entries', 'readwrite');
        const st = tx.objectStore('entries');
        const img = '<img src=x onerror=alert(1)>';
        st.put({ id: 'bulk-img', projectId: 'p-school', direction: 'expense', entryType: 'materials', amount: 4242, currency: 'IQD', entryDate: '2026-11-04', description: 'جملة', partyName: img, isReversal: false, createdAtDevice: base + 2000, createdAtServer: base + 2000, createdBy: 'u-ameer', createdByName: 'أمير', deviceId: 'bulk' });
        for (let i = 0; i < 80; i++) st.put({ id: 'bulk-' + i, projectId: 'p-school', direction: 'expense', entryType: 'materials', amount: 3000 + i, currency: 'IQD', entryDate: '2026-11-01', description: 'جملة', partyName: 'مورّد ' + i, isReversal: false, createdAtDevice: base + i, createdAtServer: base + i, createdBy: 'u-ameer', createdByName: 'أمير', deviceId: 'bulk' });
        for (let i = 0; i < 5; i++) st.put({ id: 'bulk-pay-' + i, projectId: 'p-school', direction: 'income', entryType: 'clientPayment', amount: 777777, currency: 'IQD', entryDate: '2026-11-02', description: 'دفعة مخفية', partyName: 'زبون', isReversal: false, createdAtDevice: base + 1000 + i, createdAtServer: base + 1000 + i, createdBy: 'u-ameer', createdByName: 'أمير', deviceId: 'bulk' });
        st.put({ id: 'bulk-other', projectId: 'p-market', direction: 'expense', entryType: 'materials', amount: 654321, currency: 'IQD', entryDate: '2026-11-03', description: 'سوق', partyName: 'آخر', isReversal: false, createdAtDevice: base + 5000, createdAtServer: base + 5000, createdBy: 'u-ameer', createdByName: 'أمير', deviceId: 'bulk' });
        tx.oncomplete = () => { d.close(); resolve(1); };
        tx.onerror = () => reject(tx.error);
      };
    });
    return 'ok';
  } catch (e) { return String(e && e.message || e); } })()`);
  check('many entries are stored in the local cache', wrote === 'ok');
  await ev(`location.hash='#entries/p-school'; 1`);
  await reload({ ignoreCache: false }, { offline: true });
  await sleep(1500);
  for (let i = 0; i < 40 && !(await ev(`document.body && document.body.dataset.ready==='1' && location.hash.indexOf('#entries/p-school')===0`)); i++) await sleep(150);
  const paged = await listView('owner', 'p-school');
  check('a large project pages 50 rows and stays offline', paged && paged.same && paged.fields && paged.n === 50 && paged.total > 50 && paged.more === true && paged.reads === 0 && paged.text.includes('50 من ' + paged.total) && paged.text.includes('777,777') && paged.text.includes('4,242') && !paged.text.includes('654,321') && !paged.html.includes('<img') && paged.text.includes('<img') && await ev(`navigator.onLine===false`));
  await ev(`document.querySelector('#role').value='site'; document.querySelector('#role').dispatchEvent(new Event('change')); 1`);
  await sleep(200);
  const sitePage = await listView('site', 'p-school');
  check('site page hides other client payments while paging', sitePage && sitePage.same && sitePage.n === 50 && sitePage.more === true && sitePage.reads === 0 && !sitePage.text.includes('777,777') && !sitePage.text.includes('40,000,000') && !sitePage.text.includes('654,321') && !sitePage.text.includes('قيمة العقد') && !/ربح|المقبوض|خسارة/.test(sitePage.text));
  await ev(`(()=>{ let i=0; while (document.querySelector('#more-entries') && i<20) { document.querySelector('#more-entries').click(); i++; } return i; })()`);
  await sleep(200);
  const siteAll = await listView('site', 'p-school', 1000);
  check('المزيد reveals the rest of the site list without forbidden amounts', siteAll && siteAll.same && siteAll.n === siteAll.total && siteAll.total > 50 && siteAll.more === false && siteAll.text.includes('30,000,000') && siteAll.text.includes('معكوس') && !siteAll.text.includes('777,777') && !siteAll.text.includes('40,000,000') && !siteAll.text.includes('10,000,000 د.ع') && !siteAll.text.includes('654,321') && !siteAll.html.includes('contractAmount') && !/ربح|المقبوض|خسارة|قيمة العقد/.test(siteAll.text));
  await ev(`document.querySelector('#role').value='owner'; document.querySelector('#role').dispatchEvent(new Event('change')); 1`);
  await ev(`(()=>{ let i=0; while (document.querySelector('#more-entries') && i<20) { document.querySelector('#more-entries').click(); i++; } return i; })()`);
  await sleep(200);
  const ownerAll = await listView('owner', 'p-school', 1000);
  check('owner المزيد keeps the other project out and shows the client payments', ownerAll && ownerAll.same && ownerAll.n === ownerAll.total && ownerAll.more === false && ownerAll.text.includes('777,777') && ownerAll.text.includes('40,000,000') && !ownerAll.text.includes('654,321') && !ownerAll.text.includes('بناية السوق') && !ownerAll.text.includes('قيمة العقد'));
  const clearOfBar = async (selector) => ev(`(()=>{
    const el = document.querySelector(${JSON.stringify(selector)});
    const bar = document.querySelector('.tabs');
    if (!el || !bar) return { ok: false, reason: 'missing' };
    const scroller = document.scrollingElement || document.documentElement;
    scroller.scrollTop = scroller.scrollHeight;
    let er = el.getBoundingClientRect();
    let br = bar.getBoundingClientRect();
    if (er.top < 0) {
      scroller.scrollTop += er.bottom - (br.top - 12);
      er = el.getBoundingClientRect();
      br = bar.getBoundingClientRect();
    }
    return {
      ok: er.width >= 1 && er.height >= 1 && er.top >= -0.5 && er.bottom <= br.top + 0.5,
      top: Math.round(er.top), bottom: Math.round(er.bottom), barTop: Math.round(br.top), gap: Math.round(br.top - er.bottom)
    };
  })()`);
  const lastRow = await clearOfBar('#entry-list .entry:last-child');
  console.log('last row clearance ' + JSON.stringify(lastRow));
  check('owner list last row stays above the bar', lastRow && lastRow.ok === true);
  await ev(`location.hash='#entry'; dispatchEvent(new HashChangeEvent('hashchange')); 1`);
  await sleep(200);
  const saveClear = await clearOfBar('#save');
  console.log('save button clearance ' + JSON.stringify(saveClear));
  check('entry save button stays above the bar', saveClear && saveClear.ok === true);
  await ev(`location.hash='#home'; dispatchEvent(new HashChangeEvent('hashchange')); 1`);
  await sleep(200);
  await ev(`Accounts.CONTRACTOR_COST_START = null; dispatchEvent(new HashChangeEvent('hashchange')); 1`);
  await sleep(200);
  const tabs = await ev(`(()=>{
    const links = [...document.querySelectorAll('.tabs a')];
    const bar = document.querySelector('.tabs');
    const on = document.querySelector('.tabs a.on');
    const cs = on ? getComputedStyle(on) : null;
    const xs = links.map(a => a.getBoundingClientRect().x);
    const boxes = links.map(a => { const r = a.getBoundingClientRect(); return { w: r.width, h: r.height }; });
    const barCs = bar ? getComputedStyle(bar) : null;
    return {
      order: links.map(a => a.dataset.tab).join(','),
      labels: links.map(a => (a.querySelector('span') || {}).textContent || '').join('|'),
      icons: links.every(a => !!a.querySelector('svg')),
      rtl: xs.length > 1 && xs.every((x, i) => i === 0 || x < xs[i - 1] - 1),
      on: on && on.dataset.tab,
      bg: cs && cs.backgroundColor,
      color: cs && cs.color,
      others: links.filter(a => a !== on).map(a => getComputedStyle(a).backgroundColor).join('|'),
      boxes,
      radius: barCs ? parseFloat(barCs.borderTopLeftRadius) : 0,
      shadow: barCs ? barCs.boxShadow : '',
      side: bar ? Math.min(bar.getBoundingClientRect().left, innerWidth - bar.getBoundingClientRect().right) : 0,
      bottom: barCs ? parseFloat(barCs.bottom) : 0,
      pad: parseFloat(getComputedStyle(document.querySelector('main')).paddingBottom),
      hz: document.documentElement.scrollWidth > document.documentElement.clientWidth + 1
    };
  })()`);
  console.log('owner tabs ' + JSON.stringify(tabs));
  const green = 'rgb(15, 92, 77)';
  check('owner home fills the home tab and keeps six tappable tabs', tabs && tabs.order === 'home,entry,projects,people,foremen,accounts' && tabs.labels === 'الرئيسية|قيد جديد|المشاريع|الأشخاص|العُهد|حسابات' && tabs.icons === true && tabs.rtl === true && tabs.on === 'home' && tabs.bg === green && tabs.color === 'rgb(255, 255, 255)' && tabs.others.indexOf(green) === -1 && tabs.boxes.every(b => b.w >= 44 && b.h >= 44) && tabs.radius >= 20 && tabs.shadow && tabs.shadow !== 'none' && tabs.side >= 8 && tabs.bottom >= 46 && tabs.pad >= 170 && tabs.hz === false);
  const entryBox = await ev(`(()=>{
    const a = document.querySelector('.tabs a[data-tab="entry"]');
    const r = a.getBoundingClientRect();
    const x = r.x + r.width / 2;
    const y = r.y + r.height / 2;
    const hit = document.elementFromPoint(x, y);
    return { x, y, w: r.width, h: r.height, tab: hit && hit.closest('a') && hit.closest('a').dataset.tab };
  })()`);
  await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: entryBox.x, y: entryBox.y });
  await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: entryBox.x, y: entryBox.y, button: 'left', clickCount: 1 });
  await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: entryBox.x, y: entryBox.y, button: 'left', clickCount: 1 });
  await sleep(250);
  const tapped = await ev(`(()=>{
    const on = document.querySelector('.tabs a.on');
    const home = document.querySelector('.tabs a[data-tab="home"]');
    return {
      hash: location.hash,
      on: on && on.dataset.tab,
      bg: on ? getComputedStyle(on).backgroundColor : '',
      homeBg: home ? getComputedStyle(home).backgroundColor : ''
    };
  })()`);
  console.log('entry tap ' + JSON.stringify({ entryBox, tapped }));
  check('entry tab is a 44px target and shows the new entry screen', entryBox && entryBox.tab === 'entry' && entryBox.w >= 44 && entryBox.h >= 44 && tapped && tapped.hash === '#entry' && tapped.on === 'entry' && tapped.bg === green && tapped.homeBg !== green);
  check('the loaded page ships CONTRACTOR_COST_START 2026-11-27', shippedStart === '2026-11-27');
  // Owner project page, three fixed states. The sha256 is #main innerText with the refused rows present.
  // Hex literals are the base behaviour on ce737658, captured twice before projectScreenFigures existed.
  const projectScreenSpec = {
    start: '2026-11-27',
    contract: 60000000,
    otherIncome: 111111,
    otherExpense: 222222,
    refusedIncome: 5000000,
    refusedExpense: 7000000,
    states: {
      S1: { income: 1000000, expense: 200000, approve: 400000, pay: 100000, advance: 0 },
      S2: { income: 1000000, expense: 200000, approve: 100000, pay: 0, advance: 500000 },
      S3: { income: 100000, expense: 400000, approve: 200000, pay: 0, advance: 0 },
    },
  };
  const projectScreenGolden = {
    S1: '7f238d1c7270f5f8f91c8b10a7bb3e9be5cf660c5bf2f3dbaf057e7ccb1decbb',
    S2: '711f405077b8f111b92d3bdaefb3cb0d11a9ebce5196b971518b9b4b8e40fc4d',
    S3: 'd3912d616b563ed081577eb5eb85f25ae5663d934b7446e73349e0aaca44cf4a',
  };
  const projectScreenExpected = fig => {
    const received = fig.income;
    const spent = fig.expense + fig.pay + fig.advance;
    const due = fig.approve - fig.pay - fig.advance;
    const total = spent + due;
    return { received, spent, due, total, profit: received - total };
  };
  const screenPack = await ev(`(async () => {
    const spec = ${JSON.stringify(projectScreenSpec)};
    const ids = [];
    const snap = {
      entries: get(K.entries, []),
      accountTxns: get(K.accountTxns, []),
      parties: get(K.parties, []),
      agreements: get(K.agreements, []),
      syncErrors: get(K.syncErrors, {}) || {},
      outbox: get(K.outbox, []),
      finance: get(K.finance, {}),
      subcontracts: get(K.subcontracts, []),
      terms: get(K.terms, {}),
      amendments: get(K.amendments, []),
      start: Accounts.CONTRACTOR_COST_START,
    };
    function entry(id, projectId, entryType, amount, description, stamp) {
      ids.push(id);
      return {
        id: id, projectId: projectId, direction: entryType === 'clientPayment' ? 'income' : 'expense',
        entryType: entryType, amount: amount, currency: 'IQD', entryDate: '2026-11-15', description: description,
        partyName: '', isReversal: false, createdAtDevice: stamp, createdAtServer: stamp,
        createdBy: 'u-ameer', createdByName: 'Owner', deviceId: 'pr2',
      };
    }
    function txn(id, purpose, amount, projectId) {
      return {
        id: id, purpose: purpose, amount: amount, projectId: projectId, partyId: 'party-pr2',
        agreementId: 'ag-pr2', txnDate: '2026-12-01', ledger: 'labor', currency: 'IQD',
      };
    }
    function readFigures() {
      const card = document.querySelector('#main .card');
      const rows = card ? [...card.querySelectorAll('.kv')] : [];
      const num = el => {
        const raw = String(el.innerText || '').replace(/\\u2212/g, '-');
        const m = raw.match(/-?\\d[\\d,]*/);
        return m ? Number(m[0].replace(/,/g, '')) : null;
      };
      const profitEl = rows[5] && rows[5].querySelector('.ok, .bad');
      return {
        n: rows.length,
        received: rows[1] ? num(rows[1]) : null,
        spent: rows[2] ? num(rows[2]) : null,
        due: rows[3] ? num(rows[3]) : null,
        total: rows[4] ? num(rows[4]) : null,
        profit: rows[5] ? num(rows[5]) : null,
        cls: profitEl ? (profitEl.classList.contains('bad') ? 'bad' : 'ok') : '',
      };
    }
    function rowsFor(name, fig, withRefused) {
      const list = [
        entry('pr2-' + name + '-other-in', 'p-road', 'clientPayment', spec.otherIncome, 'other income', 1),
        entry('pr2-' + name + '-other-ex', 'p-road', 'materials', spec.otherExpense, 'other expense', 2),
        entry('pr2-' + name + '-in', 'p-school', 'clientPayment', fig.income, 'counted income', 3),
        entry('pr2-' + name + '-ex', 'p-school', 'materials', fig.expense, 'counted expense', 4),
      ];
      if (withRefused) {
        list.push(entry('pr2-' + name + '-ref-in', 'p-school', 'clientPayment', spec.refusedIncome, 'refused income', 5));
        list.push(entry('pr2-' + name + '-ref-ex', 'p-school', 'materials', spec.refusedExpense, 'refused expense', 6));
      }
      return list;
    }
    function txnsFor(name, fig) {
      const list = [];
      if (fig.approve) list.push(txn('pr2-' + name + '-appr', 'approveLabor', fig.approve, 'p-school'));
      if (fig.pay) list.push(txn('pr2-' + name + '-pay', 'payLabor', fig.pay, 'p-school'));
      if (fig.advance) list.push(txn('pr2-' + name + '-adv', 'advanceLabor', fig.advance, 'p-school'));
      return list;
    }
    function stripExportChrome() {
      const button = document.querySelector('#project-export');
      const note = document.querySelector('#project-export-note');
      const present = !!button;
      if (button) button.remove();
      if (note) note.remove();
      return present;
    }
    function dueLabelText() {
      const card = document.querySelector('#main .card');
      const rows = card ? [...card.querySelectorAll('.kv')] : [];
      const span = rows[3] && rows[3].querySelector('span');
      return span ? String(span.textContent || '') : '';
    }
    async function show(name, fig, withRefused) {
      const errors = {};
      if (withRefused) {
        errors['pr2-' + name + '-ref-in'] = SyncStatus.REJECTED;
        errors['pr2-' + name + '-ref-ex'] = SyncStatus.REJECTED;
      }
      Accounts.CONTRACTOR_COST_START = spec.start;
      await set(K.parties, [{ id: 'party-pr2', name: 'Party PR2' }]);
      await set(K.agreements, [{ id: 'ag-pr2', partyId: 'party-pr2', projectId: 'p-school', method: 'lump', lumpAmount: 1000000, description: 'PR2 agreement', currency: 'IQD' }]);
      await set(K.accountTxns, txnsFor(name, fig));
      await set(K.syncErrors, errors);
      await set(K.outbox, []);
      await set(K.finance, { 'p-school': { contractAmount: spec.contract }, 'p-road': { contractAmount: 20000000 }, 'p-market': { contractAmount: 15000000 } });
      await set(K.subcontracts, []);
      await set(K.terms, {});
      await set(K.amendments, []);
      await set(K.entries, rowsFor(name, fig, withRefused));
      state.deleteMsg = '';
      if (location.hash !== '#project/p-school') location.hash = '#project/p-school';
      render();
      const exportButton = stripExportChrome();
      const main = document.querySelector('#main');
      const text = main ? main.innerText : '';
      const figures = readFigures();
      const dueLabel = dueLabelText();
      render();
      return { text: text, figures: figures, exportButton: exportButton, dueLabel: dueLabel };
    }
    let result = { error: 'not run', entryCount: snap.entries.length, wantStart: snap.start };
    try {
      const states = [];
      for (const name of ['S1', 'S2', 'S3']) {
        const fig = spec.states[name];
        const bare = await show(name, fig, false);
        const full = await show(name, fig, true);
        states.push({ name: name, text: full.text, figures: full.figures, bare: bare.figures, dueLabel: full.dueLabel, exportButton: full.exportButton, bareButton: bare.exportButton });
      }
      result = { states: states, entryCount: snap.entries.length, wantStart: snap.start };
    } catch (err) {
      result = { error: String(err && (err.stack || err.message) || err), entryCount: snap.entries.length, wantStart: snap.start };
    } finally {
      try {
        Accounts.CONTRACTOR_COST_START = snap.start;
        await set(K.entries, snap.entries);
        await set(K.accountTxns, snap.accountTxns);
        await set(K.parties, snap.parties);
        await set(K.agreements, snap.agreements);
        await set(K.syncErrors, snap.syncErrors);
        await set(K.outbox, snap.outbox);
        await set(K.finance, snap.finance);
        await set(K.subcontracts, snap.subcontracts);
        await set(K.terms, snap.terms);
        await set(K.amendments, snap.amendments);
        await new Promise((resolve, reject) => {
          const q = indexedDB.open('aj-p0');
          q.onerror = () => reject(q.error || new Error('idb'));
          q.onsuccess = () => {
            const d = q.result;
            const tx = d.transaction('entries', 'readwrite');
            ids.forEach(id => tx.objectStore('entries').delete(id));
            tx.oncomplete = () => { d.close(); resolve(1); };
            tx.onerror = () => reject(tx.error);
          };
        });
        render();
      } catch (err) {
        result.restoreError = String(err && (err.stack || err.message) || err);
      }
    }
    result.restoredEntries = get(K.entries, []).length;
    result.restoredStart = Accounts.CONTRACTOR_COST_START;
    return result;
  })()`);
  let screenOk = !!(screenPack && !screenPack.error && !screenPack.restoreError && Array.isArray(screenPack.states) && screenPack.states.length === 3);
  if (!screenOk) console.log('project screen figures pack ' + JSON.stringify(screenPack && (screenPack.error || screenPack.restoreError) ? { error: screenPack.error, restoreError: screenPack.restoreError } : screenPack));
  if (screenOk && (screenPack.restoredEntries !== screenPack.entryCount || screenPack.restoredStart !== screenPack.wantStart)) {
    screenOk = false;
    console.log('project screen figures restore ' + JSON.stringify({ restoredEntries: screenPack.restoredEntries, entryCount: screenPack.entryCount, restoredStart: screenPack.restoredStart, wantStart: screenPack.wantStart }));
  }
  if (screenOk) {
    const s1 = screenPack.states.find(row => row.name === 'S1');
    const s2 = screenPack.states.find(row => row.name === 'S2');
    if (!(s1 && s2 && s1.dueLabel && s2.dueLabel && s1.dueLabel !== s2.dueLabel)) {
      screenOk = false;
      console.log('project screen due labels ' + JSON.stringify({ s1: s1 && s1.dueLabel, s2: s2 && s2.dueLabel }));
    }
  }
  if (screenOk) {
    for (const row of screenPack.states) {
      const expect = projectScreenExpected(projectScreenSpec.states[row.name]);
      const hash = require('crypto').createHash('sha256').update(String(row.text), 'utf8').digest('hex');
      console.log('project screen figures ' + row.name + ' ' + hash);
      const shownDue = expect.due < 0 ? Math.abs(expect.due) : expect.due;
      const cls = expect.profit < 0 ? 'bad' : 'ok';
      const fig = row.figures || {};
      const bare = row.bare || {};
      const sameBare = ['received', 'spent', 'due', 'total', 'profit'].every(key => bare[key] === fig[key]);
      const branch = row.name === 'S1' ? expect.due > 0 && expect.profit >= 0 : row.name === 'S2' ? expect.due < 0 : expect.profit < 0;
      const buttonThere = row.exportButton === true && row.bareButton === true;
      const match = fig.n === 6 && fig.received === expect.received && fig.spent === expect.spent && fig.due === shownDue && fig.total === expect.total && fig.profit === expect.profit && fig.cls === cls && sameBare && branch && buttonThere && hash === projectScreenGolden[row.name];
      if (!match) {
        screenOk = false;
        console.log('project screen figures mismatch ' + row.name + ' ' + JSON.stringify({ hash, expect, shownDue, cls, fig, bare, branch, sameBare, buttonThere, exportButton: row.exportButton, bareButton: row.bareButton }));
        console.log(row.text);
      }
    }
  }
  check('owner project page text is unchanged by projectScreenFigures', screenOk);
  const exportPack = await ev(`(async () => {
    const ids = ['pr3-in', 'pr3-ex', 'pr3-ref'];
    const snap = {
      entries: get(K.entries, []),
      accountTxns: get(K.accountTxns, []),
      parties: get(K.parties, []),
      agreements: get(K.agreements, []),
      syncErrors: get(K.syncErrors, {}) || {},
      outbox: get(K.outbox, []),
      finance: get(K.finance, {}) || {},
      subcontracts: get(K.subcontracts, []),
      terms: get(K.terms, {}) || {},
      amendments: get(K.amendments, []),
      foremen: get(K.foremen, []),
      foremanMoves: get(K.foremanMoves, []),
      users: get(K.users, []),
      start: Accounts.CONTRACTOR_COST_START,
    };
    function readCard() {
      const card = document.querySelector('#main .card');
      const rows = card ? [...card.querySelectorAll('.kv')] : [];
      const num = el => {
        const raw = String(el.innerText || '').replace(/\\u2212/g, '-');
        const m = raw.match(/-?\\d[\\d,]*/);
        return m ? Number(m[0].replace(/,/g, '')) : null;
      };
      const span = rows[3] && rows[3].querySelector('span');
      return {
        received: rows[1] ? num(rows[1]) : null,
        spent: rows[2] ? num(rows[2]) : null,
        due: rows[3] ? num(rows[3]) : null,
        total: rows[4] ? num(rows[4]) : null,
        profit: rows[5] ? num(rows[5]) : null,
        dueLabel: span ? String(span.textContent || '') : '',
      };
    }
    function parseCsv(text) {
      const records = [];
      let row = [];
      let cell = '';
      let quoted = false;
      const feff = String.fromCharCode(0xFEFF);
      const body = text.charAt(0) === feff ? text.slice(1) : text;
      for (let i = 0; i < body.length; i++) {
        const ch = body[i];
        if (quoted) {
          if (ch === '"') {
            if (body[i + 1] === '"') { cell += '"'; i += 1; }
            else quoted = false;
          } else cell += ch;
        } else if (ch === '"') quoted = true;
        else if (ch === ',') { row.push(cell); cell = ''; }
        else if (ch === '\\r' && body[i + 1] === '\\n') {
          row.push(cell); cell = ''; records.push(row); row = []; i += 1;
        } else cell += ch;
      }
      return records;
    }
    let result = { error: 'not run' };
    const origShare = navigator.share;
    const origCan = navigator.canShare;
    try {
      Accounts.CONTRACTOR_COST_START = '2026-11-27';
      const errors = Object.assign({}, snap.syncErrors);
      errors['pr3-ref'] = 'refused';
      const entries = snap.entries.concat([
        { id: 'pr3-in', projectId: 'p-school', direction: 'income', entryType: 'clientPayment', amount: 250000, currency: 'IQD', entryDate: '2026-12-01', description: 'pr3 income', partyName: 'Client', isReversal: false, createdAtDevice: 10, createdAtServer: 10, createdBy: 'u-ameer', createdByName: 'Owner', deviceId: 'pr3' },
        { id: 'pr3-ex', projectId: 'p-school', direction: 'expense', entryType: 'materials', amount: 40000, currency: 'IQD', entryDate: '2026-12-01', description: 'pr3 expense', partyName: 'Shop', isReversal: false, createdAtDevice: 11, createdAtServer: 11, createdBy: 'u-ameer', createdByName: 'Owner', deviceId: 'pr3' },
        { id: 'pr3-ref', projectId: 'p-school', direction: 'income', entryType: 'clientPayment', amount: 999999, currency: 'IQD', entryDate: '2026-12-01', description: 'pr3 refused', partyName: 'Client', isReversal: false, createdAtDevice: 12, createdAtServer: 12, createdBy: 'u-ameer', createdByName: 'Owner', deviceId: 'pr3' },
      ]);
      await set(K.parties, snap.parties.concat([{ id: 'party-pr3', name: 'Diyaa' }]));
      await set(K.agreements, snap.agreements.concat([{ id: 'ag-pr3', partyId: 'party-pr3', projectId: 'p-school', method: 'daily', description: '', dayRate: 15000, currency: 'IQD' }]));
      await set(K.accountTxns, (snap.accountTxns || []).concat([
        { id: 'pr3-qty', purpose: 'laborQty', amount: 0, qty: 2, projectId: 'p-school', partyId: 'party-pr3', agreementId: 'ag-pr3', txnDate: '2026-12-01', ledger: 'labor', currency: 'IQD' },
        { id: 'pr3-appr', purpose: 'approveLabor', kind: 'appr', targetId: 'pr3-qty', amount: 100000, projectId: 'p-school', partyId: 'party-pr3', agreementId: 'ag-pr3', txnDate: '2026-12-01', ledger: 'labor', currency: 'IQD' },
        { id: 'pr3-pay', purpose: 'payLabor', amount: 5000000, projectId: 'p-school', partyId: 'party-pr3', agreementId: 'ag-pr3', txnDate: '2026-12-01', ledger: 'labor', currency: 'IQD' },
      ]));
      await set(K.syncErrors, errors);
      await set(K.entries, entries);
      if (location.hash !== '#project/p-school') location.hash = '#project/p-school';
      render();
      const card = readCard();
      let calls = 0;
      let file = null;
      navigator.canShare = () => true;
      navigator.share = payload => {
        calls += 1;
        file = payload && payload.files && payload.files[0];
        return Promise.resolve();
      };
      const button = document.querySelector('#project-export');
      if (button) button.click();
      await new Promise(r => setTimeout(r, 50));
      const bytes = file ? new Uint8Array(await file.arrayBuffer()) : new Uint8Array();
      const text = new TextDecoder('utf-8', { ignoreBOM: true }).decode(bytes);
      const feff = String.fromCharCode(0xFEFF);
      const records = text ? parseCsv(text) : [];
      const emptyAt = records.findIndex((record, index) => index > 0 && record.length === 1 && record[0] === '');
      const rows = emptyAt < 0 ? [] : records.slice(1, emptyAt);
      const summary = emptyAt < 0 ? [] : records.slice(emptyAt + 1);
      const home = Ledger.toCSV(Ledger.countedEntries(get(K.entries, []), get(K.syncErrors, {}) || {}), get(K.projects, []));
      result = {
        error: '',
        calls,
        files: file ? 1 : 0,
        name: file ? file.name : '',
        oneBom: text.indexOf(feff) === 0 && text.lastIndexOf(feff) === 0,
        card,
        summary: {
          received: summary[1] ? summary[1][1] : '',
          spent: summary[2] ? summary[2][1] : '',
          due: summary[3] ? summary[3][1] : '',
          dueLabel: summary[3] ? summary[3][0] : '',
          total: summary[4] ? summary[4][1] : '',
          profit: summary[5] ? summary[5][1] : '',
        },
        check: summary.length ? summary[summary.length - 1] : [],
        payInRows: rows.some(record => record[1] === 'pr3-pay'),
        homeHasPay: home.indexOf('pr3-pay') >= 0,
        seedInRows: rows.some(record => record[1] === 'seed-1'),
        button: !!button,
      };
    } catch (err) {
      result = { error: String(err && (err.stack || err.message) || err) };
    } finally {
      navigator.share = origShare;
      navigator.canShare = origCan;
      try {
        Accounts.CONTRACTOR_COST_START = snap.start;
        await set(K.entries, snap.entries);
        await set(K.accountTxns, snap.accountTxns);
        await set(K.parties, snap.parties);
        await set(K.agreements, snap.agreements);
        await set(K.syncErrors, snap.syncErrors);
        await set(K.outbox, snap.outbox);
        await set(K.finance, snap.finance);
        await set(K.subcontracts, snap.subcontracts);
        await set(K.terms, snap.terms);
        await set(K.amendments, snap.amendments);
        await set(K.foremen, snap.foremen);
        await set(K.foremanMoves, snap.foremanMoves);
        await set(K.users, snap.users);
        await new Promise((resolve, reject) => {
          const q = indexedDB.open('aj-p0');
          q.onerror = () => reject(q.error || new Error('idb'));
          q.onsuccess = () => {
            const d = q.result;
            const tx = d.transaction('entries', 'readwrite');
            ids.forEach(id => tx.objectStore('entries').delete(id));
            tx.oncomplete = () => { d.close(); resolve(1); };
            tx.onerror = () => reject(tx.error);
          };
        });
        render();
      } catch (err) {
        result.restoreError = String(err && (err.stack || err.message) || err);
      }
    }
    return result;
  })()`);
  const exportCard = exportPack && exportPack.card ? exportPack.card : {};
  const exportSummary = exportPack && exportPack.summary ? exportPack.summary : {};
  const exportCheck = exportPack && exportPack.check ? exportPack.check : [];
  const exportSame = String(exportSummary.received) === String(exportCard.received) && String(exportSummary.spent) === String(exportCard.spent) && String(exportSummary.due) === String(exportCard.due) && String(exportSummary.total) === String(exportCard.total) && String(exportSummary.profit) === String(exportCard.profit) && exportSummary.dueLabel === exportCard.dueLabel && String(exportCheck[3]) === String(exportCard.received) && String(exportCheck[5]) === String(exportCard.spent) && String(exportCheck[6]) === String(exportCard.dueLabel) && String(exportCheck[7]) === String(exportCard.due);
  if (!(exportPack && exportPack.calls === 1 && exportPack.files === 1 && /^aj-project-p-school-\d{4}-\d{2}-\d{2}\.csv$/.test(exportPack.name) && exportPack.oneBom && exportSame && exportPack.payInRows && exportPack.homeHasPay === false && exportPack.seedInRows && !exportPack.error && !exportPack.restoreError)) {
    console.log('project export golden ' + JSON.stringify(exportPack));
  }
  check('project export: one file, summary and check line equal the card', !!(exportPack && exportPack.calls === 1 && exportPack.files === 1 && /^aj-project-p-school-\d{4}-\d{2}-\d{2}\.csv$/.test(exportPack.name) && exportPack.oneBom && exportSame && exportPack.payInRows && exportPack.homeHasPay === false && exportPack.seedInRows && !exportPack.error && !exportPack.restoreError));
  await go(BASE + 'index.html?role=site#project/p-school', { offline: true });
  await sleep(500);
  const siteHidden = await ev(`!document.querySelector('#project-export') && !document.querySelector('#project-export-note')`);
  await go(BASE + 'index.html?role=owner#project/p-school', { offline: true });
  await sleep(500);
  const inactive = await ev(`(async () => {
    const users = get(K.users, []);
    const next = users.map(u => u && u.uid === 'u-ameer' ? Object.assign({}, u, { active: false }) : u);
    await set(K.users, next);
    render();
    const hidden = !document.querySelector('#project-export');
    await set(K.users, users);
    render();
    return { hidden, back: !!document.querySelector('#project-export') };
  })()`);
  if (!(siteHidden === true && inactive && inactive.hidden === true && inactive.back === true)) console.log('project export hidden ' + JSON.stringify({ siteHidden, inactive }));
  check('project export button hidden for site user and inactive owner', siteHidden === true && !!(inactive && inactive.hidden === true && inactive.back === true));
  const fallback = await ev(`(async () => {
    const origUrl = URL.createObjectURL;
    const origClick = HTMLAnchorElement.prototype.click;
    const origCan = navigator.canShare;
    const origShare = navigator.share;
    let downloads = 0;
    const names = [];
    URL.createObjectURL = function () { downloads += 1; return origUrl.apply(this, arguments); };
    HTMLAnchorElement.prototype.click = function () {
      if (this.download) names.push(String(this.download));
      return origClick.apply(this, arguments);
    };
    navigator.canShare = () => false;
    try {
      const button = document.querySelector('#project-export');
      if (button) button.click();
      await new Promise(r => setTimeout(r, 40));
      const note = document.querySelector('#project-export-note');
      return {
        downloads,
        names,
        textOk: !!(note && note.textContent === FALLBACK_ONE),
        className: note ? note.className : '',
        warn: !!document.querySelector('.warnbox'),
        button: !!button,
      };
    } finally {
      URL.createObjectURL = origUrl;
      HTMLAnchorElement.prototype.click = origClick;
      navigator.canShare = origCan;
      navigator.share = origShare;
    }
  })()`);
  if (!(fallback && fallback.downloads === 1 && fallback.names.length === 1 && fallback.textOk && fallback.className === 'note' && fallback.warn === false)) console.log('project export fallback ' + JSON.stringify(fallback));
  check('share failure downloads one file and shows the grey fallback note', !!(fallback && fallback.downloads === 1 && fallback.names.length === 1 && fallback.textOk && fallback.className === 'note' && fallback.warn === false));
  const mismatch = await ev(`(async () => {
    function readCard() {
      const card = document.querySelector('#main .card');
      const rows = card ? [...card.querySelectorAll('.kv')] : [];
      const num = el => {
        const raw = String(el.innerText || '').replace(/\\u2212/g, '-');
        const m = raw.match(/-?\\d[\\d,]*/);
        return m ? Number(m[0].replace(/,/g, '')) : null;
      };
      return [1, 2, 3, 4, 5].map(i => rows[i] ? num(rows[i]) : null);
    }
    const orig = projectScreenFigures;
    const origUrl = URL.createObjectURL;
    const origCan = navigator.canShare;
    const origShare = navigator.share;
    let calls = 0;
    let downloads = 0;
    URL.createObjectURL = function () { downloads += 1; return origUrl.apply(this, arguments); };
    navigator.canShare = () => true;
    navigator.share = () => { calls += 1; return Promise.resolve(); };
    const before = readCard();
    const hashBefore = location.hash;
    projectScreenFigures = function (id) {
      const fig = orig(id);
      return { received: fig.received + 1, spent: fig.spent, due: fig.due, total: fig.total, profit: fig.profit };
    };
    let during = { calls: 0, downloads: 0, textOk: false, className: '', hash: false };
    try {
      const button = document.querySelector('#project-export');
      if (button) button.click();
      await new Promise(r => setTimeout(r, 40));
      const note = document.querySelector('#project-export-note');
      during = {
        calls,
        downloads,
        textOk: !!(note && note.textContent === EXPORT_MISMATCH_NOTE),
        className: note ? note.className : '',
        hash: location.hash === hashBefore,
      };
    } finally {
      projectScreenFigures = orig;
      URL.createObjectURL = origUrl;
      navigator.canShare = origCan;
      navigator.share = origShare;
      render();
    }
    return Object.assign(during, { same: JSON.stringify(before) === JSON.stringify(readCard()) });
  })()`);
  if (!(mismatch && mismatch.calls === 0 && mismatch.downloads === 0 && mismatch.textOk && mismatch.className === 'note' && mismatch.same && mismatch.hash)) console.log('project export mismatch ' + JSON.stringify(mismatch));
  check('mismatch saves nothing and shows the mismatch note', !!(mismatch && mismatch.calls === 0 && mismatch.downloads === 0 && mismatch.textOk && mismatch.className === 'note' && mismatch.same && mismatch.hash));
  const exportCleared = await ev(`(async () => {
    const origCan = navigator.canShare;
    navigator.canShare = () => false;
    try {
      const button = document.querySelector('#project-export');
      if (button) button.click();
      await new Promise(r => setTimeout(r, 40));
      const shown = !!document.querySelector('#project-export-note');
      location.hash = '#projects';
      dispatchEvent(new HashChangeEvent('hashchange'));
      location.hash = '#project/p-school';
      dispatchEvent(new HashChangeEvent('hashchange'));
      return { shown, gone: !document.querySelector('#project-export-note') };
    } finally {
      navigator.canShare = origCan;
    }
  })()`);
  if (!(exportCleared && exportCleared.shown && exportCleared.gone)) console.log('project export note cleared ' + JSON.stringify(exportCleared));
  check('the export note is cleared after leaving the project page', !!(exportCleared && exportCleared.shown && exportCleared.gone));
  await ev(`Accounts.CONTRACTOR_COST_START = '2026-10-01'; location.hash = '#project/p-school'; dispatchEvent(new HashChangeEvent('hashchange')); 1`);
  await sleep(250);
  const datedProject = await ev(`(document.querySelector('#main') && document.querySelector('#main').innerText) || ''`);
  check('dated owner project hides + عقد مقاول', typeof datedProject === 'string' && !datedProject.includes('+ عقد مقاول'));
  await ev(`location.hash = '#subnew/p-school'; dispatchEvent(new HashChangeEvent('hashchange')); 1`);
  await sleep(250);
  const datedForm = await ev(`({ amount: !!document.querySelector('#sub-amount'), text: (document.querySelector('#main') && document.querySelector('#main').innerText) || '' })`);
  check('dated subnew shows the contractor-screen note', !!(datedForm && datedForm.amount === false && datedForm.text.includes('العقد الجديد من شاشة مقاول')));
  await ev(`Accounts.CONTRACTOR_COST_START = '2026-10-01'; location.hash = '#home'; dispatchEvent(new HashChangeEvent('hashchange')); 1`);
  await sleep(250);
  const datedTabs = await ev(`([...document.querySelectorAll('.tabs a')].map(a => a.dataset.tab)).join(',')`);
  check('dated owner home has seven tabs including مقاول', datedTabs === 'home,entry,projects,people,foremen,accounts,contractor');
  await ev(`Accounts.CONTRACTOR_COST_START = null; location.hash = '#entry'; dispatchEvent(new HashChangeEvent('hashchange')); 1`);
  await sleep(200);
  const beforeSafe = await ev(`({bottom:parseFloat(getComputedStyle(document.querySelector('.tabs')).bottom), pad:parseFloat(getComputedStyle(document.querySelector('main')).paddingBottom)})`);
  const safeCall = await send('Emulation.setSafeAreaInsetsOverride', { insets: { top: 0, left: 0, right: 0, bottom: 50 } });
  await sleep(150);
  const afterSafe = await ev(`({bottom:parseFloat(getComputedStyle(document.querySelector('.tabs')).bottom), pad:parseFloat(getComputedStyle(document.querySelector('main')).paddingBottom), err:${JSON.stringify(!!(safeCall && safeCall.error))}})`);
  await send('Emulation.setSafeAreaInsetsOverride', { insets: { top: 0, left: 0, right: 0, bottom: 0 } });
  console.log('safe area ' + JSON.stringify({ beforeSafe, afterSafe, safeError: safeCall && safeCall.error }));
  check('safe area inset lifts the bar and the page padding', beforeSafe && afterSafe && !safeCall.error && beforeSafe.bottom >= 46 && afterSafe.bottom >= beforeSafe.bottom + 12 && afterSafe.pad >= beforeSafe.pad + 12);
  await ev(`location.hash='#entry'; dispatchEvent(new HashChangeEvent('hashchange')); 1`);
  await sleep(200);
  const savedKept = await ev(`(()=>{
    const before = (AJ.get('entries') || []).length;
    document.querySelector('#amt').value = '1000';
    document.querySelector('#desc').value = 'يبقى بعد الرسم';
    document.querySelector('#save').click();
    const msg = (document.querySelector('#msg') && document.querySelector('#msg').innerText) || '';
    dispatchEvent(new Event('offline'));
    dispatchEvent(new Event('online'));
    const after = (document.querySelector('#msg') && document.querySelector('#msg').innerText) || '';
    return { added: (AJ.get('entries') || []).length - before, msg, after };
  })()`);
  check('the saved confirmation survives a redraw', savedKept && savedKept.added === 1 && /حُفظ/.test(savedKept.msg) && /حُفظ/.test(savedKept.after));
  const longName = 'W'.repeat(80);
  const planted = await ev(`(async () => {
    const name = ${JSON.stringify(longName)};
    const stamp = (AJ.get('entries') || []).reduce((m, e) => Math.max(m, e.createdAtDevice || 0), 0) + 1000;
    return await new Promise((resolve, reject) => {
      const q = indexedDB.open('aj-p0');
      q.onerror = () => reject(q.error || new Error('idb'));
      q.onsuccess = () => {
        const d = q.result;
        const tx = d.transaction('entries', 'readwrite');
        tx.objectStore('entries').put({
          id: 'long-name-row', projectId: 'p-school', direction: 'expense', entryType: 'materials',
          amount: 17, currency: 'IQD', entryDate: '2026-11-01', description: 'اسم طويل', partyName: 'جهة',
          isReversal: false, createdAtDevice: stamp, createdAtServer: stamp,
          createdBy: 'u-ameer', createdByName: name, deviceId: 'long'
        });
        tx.oncomplete = () => {
          const check = d.transaction('entries').objectStore('entries').get('long-name-row');
          check.onsuccess = () => { const hit = check.result && check.result.createdByName === name; d.close(); resolve(hit ? 'stored' : 'missing'); };
          check.onerror = () => { d.close(); reject(check.error); };
        };
        tx.onerror = () => reject(tx.error);
      };
    });
  })()`);
  check('a long recorder name can be stored', planted === 'stored');
  await send('Emulation.setDeviceMetricsOverride', { width: 412, height: 915, deviceScaleFactor: 1, mobile: true });
  await go(`${BASE}index.html?role=owner&fresh=long#project/p-school`, { offline: true });
  await ev(`dispatchEvent(new HashChangeEvent('hashchange')); 1`);
  await sleep(300);
  const longRow = await ev(`(async ()=>{
    const name = ${JSON.stringify(longName)};
    const row = [...document.querySelectorAll('.entry')].find(el => (el.innerText || '').includes(name));
    const page = document.documentElement;
    const small = row && [...row.querySelectorAll('small')].find(el => (el.textContent || '').includes(name));
    const cs = small ? getComputedStyle(small) : null;
    const ids = (AJ.get('entries') || []).map(e => e.id);
    const idb = await new Promise(resolve => {
      const q = indexedDB.open('aj-p0');
      q.onerror = () => resolve('err');
      q.onsuccess = () => {
        const d = q.result;
        const g = d.transaction('entries').objectStore('entries').get('long-name-row');
        g.onsuccess = () => { d.close(); resolve(g.result ? 'yes' : 'no'); };
        g.onerror = () => { d.close(); resolve('get-err'); };
      };
    });
    return {
      found: !!row,
      full: !!row && row.innerText.includes(name),
      hz: page.scrollWidth > page.clientWidth + 1,
      wrap: cs ? cs.overflowWrap : '',
      rowWide: row ? row.scrollWidth > page.clientWidth + 1 : true,
      has: ids.includes('long-name-row'),
      idb,
      n: ids.length,
      hash: location.hash,
      title: document.querySelector('#title') && document.querySelector('#title').textContent,
      rows: document.querySelectorAll('.entry').length
    };
  })()`);
  console.log('long name row ' + JSON.stringify(longRow));
  check('an 80-character recorder name stays inside the entry row', longRow && longRow.found && longRow.full && longRow.hz === false && longRow.rowWide === false && (longRow.wrap === 'anywhere' || longRow.wrap === 'break-word'));
  await ev(`location.hash='#entries/p-school'; dispatchEvent(new HashChangeEvent('hashchange')); 1`);
  await sleep(200);
  const longList = await ev(`(()=>{
    const name = ${JSON.stringify(longName)};
    const row = [...document.querySelectorAll('#entry-list .entry')].find(el => (el.innerText || '').includes(name));
    const page = document.documentElement;
    return { found: !!row, full: !!row && row.innerText.includes(name), hz: page.scrollWidth > page.clientWidth + 1 };
  })()`);
  check('the long recorder name does not widen the full entry list', longList && longList.found && longList.full && longList.hz === false);
  await ev(`document.querySelector('#entry-list a.entry-open').click(); 1`);
  await sleep(200);
  const longDetail = await ev(`(()=>{
    const page = document.documentElement;
    return { hz: page.scrollWidth > page.clientWidth + 1, text: (document.querySelector('#main') && document.querySelector('#main').innerText) || '' };
  })()`);
  check('the long recorder name does not widen the entry details', longDetail && longDetail.hz === false && longDetail.text.includes(longName.slice(0, 40)));
  const rejectedId = await ev(`(async () => {
    const entries = AJ.get('entries') || [];
    const bad = entries.find(e => e && e.id === 'long-name-row');
    const good = entries.find(e => e && e.projectId === 'p-school' && e.id !== 'long-name-row' && !e.isReversal);
    if (!bad || !good) return null;
    await new Promise((resolve, reject) => {
      const q = indexedDB.open('aj-p0');
      q.onerror = () => reject(q.error || new Error('idb'));
      q.onsuccess = () => {
        const d = q.result;
        const tx = d.transaction('meta', 'readwrite');
        tx.objectStore('meta').put({ [bad.id]: 'رُفض الإرسال' }, 'syncErrors');
        tx.oncomplete = () => { d.close(); resolve(1); };
        tx.onerror = () => reject(tx.error);
      };
    });
    return { bad: bad.id, good: good.id, goodAmount: good.amount };
  })()`);
  check('a rejected entry id was chosen for the export', !!(rejectedId && rejectedId.bad && rejectedId.good));
  await go(`${BASE}index.html?role=owner&fresh=csv#home`, { offline: true });
  await sleep(300);
  const csvExport = await ev(`(async () => {
    const orig = URL.createObjectURL;
    let text = '';
    URL.createObjectURL = function (blob) {
      window.__csvBlob = blob;
      return orig.apply(this, arguments);
    };
    const btn = document.querySelector('#csv');
    if (btn) btn.click();
    if (window.__csvBlob) text = await window.__csvBlob.text();
    URL.createObjectURL = orig;
    const lines = text.replace(/^\\uFEFF/, '').trim().split(/\\r?\\n/).filter(Boolean);
    const screen = (document.querySelector('#main') && document.querySelector('#main').innerText) || '';
    return { text, rows: Math.max(0, lines.length - 1), hasBad: text.includes(${JSON.stringify(rejectedId && rejectedId.bad)}), hasGood: text.includes(${JSON.stringify(rejectedId && rejectedId.good)}), screen };
  })()`);
  check('the ledger CSV matches the screen and omits a server rejection', csvExport && csvExport.hasBad === false && csvExport.hasGood === true && csvExport.rows === (await ev(`(AJ.get('entries') || []).filter(e => !(AJ.get('syncErrors') || {})[e.id]).length`)));
  await ev(`location.hash=${JSON.stringify('#detail/' + (rejectedId && rejectedId.bad))}; dispatchEvent(new HashChangeEvent('hashchange')); 1`);
  await sleep(200);
  const rejectedPrint = await ev(`(()=>{
    window.__printed = 0;
    window.print = () => { window.__printed++; };
    const printBtn = document.querySelector('#entry-print');
    const pdfBtn = document.querySelector('#entry-pdf');
    if (printBtn) printBtn.click();
    if (pdfBtn) pdfBtn.click();
    return {
      buttons: !!printBtn || !!pdfBtn,
      printed: window.__printed,
      sheet: (document.querySelector('#print-root') && document.querySelector('#print-root').textContent) || '',
      reason: (document.querySelector('#main') && document.querySelector('#main').innerText) || ''
    };
  })()`);
  check('print and PDF are not offered for a server-rejected entry', rejectedPrint && rejectedPrint.buttons === false && rejectedPrint.printed === 0 && rejectedPrint.sheet.trim() === '' && /رُفض الإرسال/.test(rejectedPrint.reason));
  await ev(`location.hash=${JSON.stringify('#detail/' + (rejectedId && rejectedId.good))}; dispatchEvent(new HashChangeEvent('hashchange')); 1`);
  await sleep(200);
  const acceptedPrint = await ev(`(()=>{
    window.__printed = 0;
    window.print = () => { window.__printed++; };
    document.querySelector('#entry-print').click();
    document.querySelector('#entry-pdf').click();
    const text = (document.querySelector('#print-root') && document.querySelector('#print-root').textContent) || '';
    return { printed: window.__printed, text, hasId: text.includes(${JSON.stringify(rejectedId && rejectedId.good)}) };
  })()`);
  check('print and PDF still include an entry the server accepted', acceptedPrint && acceptedPrint.printed === 2 && acceptedPrint.hasId === true);
  const plantedView = await ev(`(async () => {
    const stamp = 9900000000000000;
    const rejected = { id: 'view-rejected', projectId: 'p-school', direction: 'expense', entryType: 'materials', amount: 919191, currency: 'IQD', entryDate: '2026-11-05', description: 'مرفوض للعرض', partyName: 'جهة مرفوضة', isReversal: false, createdAtDevice: stamp + 2, createdAtServer: null, createdBy: 'u-ameer', createdByName: 'أمير', deviceId: 'view' };
    const pending = { id: 'view-pending', projectId: 'p-school', direction: 'expense', entryType: 'materials', amount: 818181, currency: 'IQD', entryDate: '2026-11-05', description: 'ينتظر للعرض', partyName: 'جهة تنتظر', isReversal: false, createdAtDevice: stamp + 1, createdAtServer: null, createdBy: 'u-ameer', createdByName: 'أمير', deviceId: 'view' };
    return await new Promise((resolve, reject) => {
      const q = indexedDB.open('aj-p0');
      q.onerror = () => reject(q.error || new Error('idb'));
      q.onsuccess = () => {
        const d = q.result;
        const tx = d.transaction(['entries', 'outbox', 'meta'], 'readwrite');
        const meta = tx.objectStore('meta');
        const cur = meta.get('syncErrors');
        cur.onsuccess = () => {
          const prev = cur.result && typeof cur.result === 'object' ? cur.result : {};
          meta.put(Object.assign({}, prev, { [rejected.id]: 'رُفض الإرسال' }), 'syncErrors');
        };
        tx.objectStore('entries').put(rejected);
        tx.objectStore('entries').put(pending);
        tx.objectStore('outbox').put({ id: pending.id, queuedAt: stamp });
        tx.oncomplete = () => { d.close(); resolve('ok'); };
        tx.onerror = () => reject(tx.error);
      };
    });
  })()`);
  check('view-all fixtures are stored', plantedView === 'ok');
  await go(`${BASE}index.html?role=owner&fresh=viewall#entries/p-school`, { offline: true });
  await ev(`dispatchEvent(new HashChangeEvent('hashchange')); 1`);
  await sleep(300);
  const viewAll = await ev(`(()=>{
    const school = (AJ.get('entries') || []).filter(e => e && e.projectId === 'p-school');
    const errors = AJ.get('syncErrors') || {};
    const out = AJ.get('outbox') || [];
    const rejectedIds = school.filter(e => errors[e.id]).map(e => e.id);
    const pending = school.find(e => e.id === 'view-pending');
    const note = ((document.querySelector('#entry-count') || {}).textContent || '').trim();
    const m = note.match(/^(\\d+) من (\\d+)$/);
    const ids = [...document.querySelectorAll('#entry-list a.entry-open')].map(a => (a.getAttribute('href') || '').replace('#detail/', ''));
    const text = ((document.querySelector('#entry-list') || {}).innerText) || '';
    return {
      note,
      shown: m ? Number(m[1]) : -1,
      total: m ? Number(m[2]) : -1,
      rows: ids.length,
      rejectedIds,
      listHasRejected: ids.some(id => rejectedIds.includes(id)),
      listHasPending: ids.includes('view-pending'),
      textHasRejectedParty: text.includes('جهة مرفوضة'),
      textHasPendingParty: text.includes('جهة تنتظر'),
      stored: school.length,
      pendingOk: !!pending && pending.createdAtServer == null && out.includes('view-pending') && !errors['view-pending'],
      rejectedStored: errors['view-rejected'] === 'رُفض الإرسال' && school.some(e => e.id === 'view-rejected'),
    };
  })()`);
  console.log('view-all rejected ' + JSON.stringify(viewAll));
  check('view-all count and list drop a server rejection and keep a pending entry', viewAll && viewAll.pendingOk === true && viewAll.rejectedStored === true && viewAll.rejectedIds.length >= 1 && viewAll.listHasRejected === false && viewAll.listHasPending === true && viewAll.textHasRejectedParty === false && viewAll.textHasPendingParty === true && viewAll.shown === viewAll.rows && viewAll.rows > 0 && viewAll.total === viewAll.stored - viewAll.rejectedIds.length && viewAll.total < viewAll.stored && viewAll.shown <= viewAll.total);
  await go(`${BASE}index.html?role=owner#project/p-market`, { offline: true });
  await ev(`document.querySelector('#project-manage').scrollIntoView({block:'center'})`);
  await sleep(250);
  const shotView = async file => { const s = await send('Page.captureScreenshot', { format: 'png' }); fs.writeFileSync(path.join(SHOTS, file), Buffer.from(s.result.data, 'base64')); };
  await shotView('archive-section.png');
  check('archive section is separated from the new-entry button', await ev(`(()=>{const entry=[...document.querySelectorAll('a.btn')].find(a=>a.textContent.includes('قيد لهذا المشروع'));const manage=document.querySelector('#project-manage');const btn=document.querySelector('#manage-project');if(!entry||!manage||!btn)return false;const gap=manage.getBoundingClientRect().top-entry.getBoundingClientRect().bottom;return gap>=40&&btn.textContent==='إدارة المشروع'})()`));
  const ledgerBefore = await ev(`(AJ.get('entries')||[]).length`);
  await ev(`document.querySelector('#manage-project').click(); 1`);
  await sleep(200);
  const choice = await ev(`(()=>{const archive=document.querySelector('#choose-archive');const del=document.querySelector('#choose-delete');const no=document.querySelector('#confirm-no');if(!archive||!del||!no)return null;return {archive:archive.textContent,del:del.textContent,no:no.textContent,red:getComputedStyle(del).backgroundColor==='rgb(198, 40, 40)',order:archive.compareDocumentPosition(del)&Node.DOCUMENT_POSITION_FOLLOWING?true:false,title:(document.querySelector('#confirm-dialog p')||{}).textContent}})()`);
  check('manage sheet offers أرشفة, red حذف, and إلغاء', choice && choice.title==='إدارة المشروع' && choice.archive==='أرشفة' && choice.del==='حذف' && choice.no==='إلغاء' && choice.red && choice.order);
  await ev(`document.querySelector('#choose-archive').click(); 1`);
  await sleep(200);
  await shotView('archive-dialog.png');
  const dialog = await ev(`(()=>{const yes=document.querySelector('#confirm-yes');const no=document.querySelector('#confirm-no');if(!yes||!no)return null;const bg=getComputedStyle(yes).backgroundColor;return {ask:(document.querySelector('#confirm-dialog')||{}).innerText||'',yes:yes.textContent,no:no.textContent,danger:bg==='rgb(198, 40, 40)'}})()`);
  check('archive asks for نعم in red and إلغاء', dialog && dialog.yes === 'نعم' && dialog.no === 'إلغاء' && dialog.danger && dialog.ask.includes('أرشفة'));
  await ev(`document.querySelector('#confirm-no').click(); 1`);
  await sleep(150);
  check('إلغاء leaves the project on the main list', await ev(`!document.querySelector('#confirm-dialog') && (AJ.get('projects').find(p=>p.id==='p-market')||{}).status!=='archived' && location.hash==='#project/p-market'`));
  await ev(`document.querySelector('#manage-project').click(); document.querySelector('#choose-archive').click(); document.querySelector('#confirm-yes').click(); 1`);
  await sleep(200);
  const archived = await ev(`(()=>{const p=(AJ.get('projects')||[]).find(x=>x.id==='p-market');const text=document.querySelector('#main').innerText||'';return {status:p&&p.status,hash:location.hash,text,entries:(AJ.get('entries')||[]).length}})()`);
  check('archive keeps every ledger row and hides the project', archived && archived.status === 'archived' && archived.hash === '#projects' && !archived.text.includes('بناية السوق') && archived.text.includes('مشروع المدرسة') && archived.entries === ledgerBefore);
  const archivedHome = await ev(`(()=>{
    location.hash = '#home';
    dispatchEvent(new HashChangeEvent('hashchange'));
    const projects = AJ.get('projects') || [];
    const entries = AJ.get('entries') || [];
    const errs = AJ.get('syncErrors') || {};
    const spentOf = (list) => list.reduce((sum, p) => {
      if (!p || typeof p.id !== 'string') return sum;
      const counted = L.countedEntries(entries, errs).filter(e => e.projectId === p.id);
      return sum + L.totals(counted).spent;
    }, 0);
    const spent = spentOf(projects);
    const openOnly = spentOf(projects.filter(p => p && p.status !== 'archived'));
    const row = [...document.querySelectorAll('#main .kv')].find(el => (el.innerText || '').includes('إجمالي المصروف'));
    const market = projects.find(p => p && p.id === 'p-market');
    return { archived: !!(market && market.status === 'archived'), shown: !!(row && row.innerText.includes(L.fmt(spent))), counted: spent > openOnly };
  })()`);
  check('owner home still counts an archived project', archivedHome && archivedHome.archived && archivedHome.counted && archivedHome.shown);
  await ev(`location.hash='#projects'; dispatchEvent(new HashChangeEvent('hashchange')); 1`);
  await sleep(150);
  await ev(`document.querySelector('[data-list="archived"]').click(); 1`);
  await sleep(200);
  await shotView('archive-list.png');
  check('المؤرشفة lists the project with استعادة', await ev(`(()=>{const text=document.querySelector('#main').innerText||'';const btn=document.querySelector('[data-restore="p-market"]');return text.includes('بناية السوق')&&text.includes('استعادة')&&!!btn&&!text.includes('مشروع المدرسة')&&!document.querySelector('#newproj')})()`));
  await ev(`document.querySelector('#role').value='site'; document.querySelector('#role').dispatchEvent(new Event('change')); 1`);
  await sleep(200);
  check('site never sees the archived filter or the archived project', await ev(`(()=>{const text=document.querySelector('#main').innerText||'';return !document.querySelector('#project-filter')&&!document.querySelector('[data-restore]')&&!document.querySelector('#project-manage')&&!text.includes('المؤرشفة')&&!text.includes('بناية السوق')&&!text.includes('أرشفة')&&!text.includes('استعادة')})()`));
  await ev(`document.querySelector('#role').value='owner'; location.hash='#projects'; document.querySelector('#role').dispatchEvent(new Event('change')); 1`);
  await sleep(150);
  await ev(`document.querySelector('[data-list="archived"]').click(); 1`);
  await sleep(150);
  await ev(`location.hash='#project/p-market'; dispatchEvent(new HashChangeEvent('hashchange')); 1`);
  await sleep(200);
  check('an archived project offers delete and not archive', await ev(`(()=>{document.querySelector('#manage-project').click();const del=document.querySelector('#choose-delete');const no=document.querySelector('#confirm-no');return !!del&&del.textContent==='حذف'&&getComputedStyle(del).backgroundColor==='rgb(198, 40, 40)'&&!!no&&no.textContent==='إلغاء'&&!document.querySelector('#choose-archive')})()`));
  await ev(`location.hash='#projects'; dispatchEvent(new HashChangeEvent('hashchange')); 1`);
  await sleep(150);
  await ev(`document.querySelector('[data-list="archived"]').click(); document.querySelector('[data-restore="p-market"]').click(); 1`);
  await sleep(150);
  check('restore uses the same confirm buttons', await ev(`(()=>{const yes=document.querySelector('#confirm-yes');const no=document.querySelector('#confirm-no');const ask=(document.querySelector('#confirm-dialog')||{}).innerText||'';return !!yes&&yes.textContent==='نعم'&&!!no&&no.textContent==='إلغاء'&&getComputedStyle(yes).backgroundColor==='rgb(198, 40, 40)'&&ask.includes('استعادة')})()`));
  await ev(`document.querySelector('#confirm-yes').click(); 1`);
  await sleep(200);
  check('restore clears the project from المؤرشفة', await ev(`(()=>{const p=(AJ.get('projects')||[]).find(x=>x.id==='p-market');const text=document.querySelector('#main').innerText||'';return p&&p.status==='active'&&!text.includes('بناية السوق')&&!document.querySelector('[data-restore]')&&(AJ.get('entries')||[]).length===${ledgerBefore}})()`));
  await ev(`document.querySelector('[data-list="open"]').click(); 1`);
  await sleep(150);
  check('the restored project is back on the main list', await ev(`(()=>{const text=document.querySelector('#main').innerText||'';return text.includes('بناية السوق')&&text.includes('مشروع المدرسة')&&!!document.querySelector('#newproj')})()`));
  await go(`${BASE}index.html?role=owner#entry/p-school`, { offline: true });
  await ev('dispatchEvent(new HashChangeEvent("hashchange"))');
  await sleep(200);
  const overPaid = await ev(`(()=>{
    document.querySelector('[data-type="subcontractor"]').click();
    const sel = document.querySelector('#subcontract');
    sel.value = 'sc-kahraba';
    document.querySelector('#amt').value = '1000';
    document.querySelector('#desc').value = 'دفعة فوق العقد';
    document.querySelector('#save').click();
    const row = (AJ.get('entries') || []).find(e => e.description === 'دفعة فوق العقد');
    return row ? { type: row.entryType, sub: row.subcontractId, amount: row.amount } : null;
  })()`);
  check('subcontracts: an overpayment is saved and does not block', overPaid && overPaid.type === 'subcontractor' && overPaid.sub === 'sc-kahraba' && overPaid.amount === 1000);
  await ev(`location.hash='#sub/sc-kahraba'; dispatchEvent(new HashChangeEvent('hashchange')); 1`);
  await sleep(200);
  check('subcontracts: the warning is still a warning after the extra payment', await ev(`(()=>{const text=document.querySelector('#main').innerText; return !!document.querySelector('.warnbox') && text.includes('تنبيه فقط') && text.includes('دفعة فوق العقد');})()`));
  await ev(`location.hash='#amend/sc-kahraba'; dispatchEvent(new HashChangeEvent('hashchange')); 1`);
  await sleep(200);
  const added = await ev(`(()=>{
    const before = (AJ.get('subcontractAmendments') || []).length;
    document.querySelector('#save-amend').click();
    const rows = AJ.get('subcontractAmendments') || [];
    const row = rows.find(a => a.note === 'خزان ماء إضافي' && a.subcontractId === 'sc-kahraba');
    return { before, after: rows.length, amount: row && row.amount, date: row && row.date, controls: document.querySelectorAll('#main button').length };
  })()`);
  check('subcontracts: an amendment is appended and the form does not offer edit or delete', added && added.after === added.before + 1 && added.amount === 200000 && added.date === '2026-10-28');
  await go(`${BASE}index.html?role=owner#project/p-school`, { offline: true });
  await ev('dispatchEvent(new HashChangeEvent("hashchange"))');
  await sleep(200);
  await ev(`document.querySelector('#project-manage').scrollIntoView({block:'center'}); 1`);
  await sleep(150);
  await ev(`document.querySelector('#manage-project').click(); 1`);
  await sleep(150);
  const placed = await ev(`(()=>{
    const archive=document.querySelector('#choose-archive');
    const del=document.querySelector('#choose-delete');
    const no=document.querySelector('#confirm-no');
    if(!archive||!del||!no)return null;
    return {
      order: !!(archive.compareDocumentPosition(del) & Node.DOCUMENT_POSITION_FOLLOWING) && !!(del.compareDocumentPosition(no) & Node.DOCUMENT_POSITION_FOLLOWING),
      above: archive.getBoundingClientRect().top < del.getBoundingClientRect().top,
      red: getComputedStyle(del).backgroundColor==='rgb(198, 40, 40)',
      labels: archive.textContent+'|'+del.textContent+'|'+no.textContent,
    };
  })()`);
  check('the manage sheet lists أرشفة, red حذف, then إلغاء', placed && placed.order && placed.above && placed.red && placed.labels==='أرشفة|حذف|إلغاء');
  await ev(`(async () => {
    const school = new Set((AJ.get('entries') || []).filter(e => e && e.projectId === 'p-school').map(e => e.id));
    await set(K.outbox, (AJ.get('outbox') || []).filter(id => !school.has(id)));
    const errors = Object.assign({}, AJ.get('syncErrors') || {});
    school.forEach(id => { delete errors[id]; });
    await set(K.syncErrors, errors);
    return 1;
  })()`);
  await ev(`document.querySelector('#choose-delete').click(); 1`);
  await sleep(150);
  const step1 = await ev(`(()=>{
    const yes=document.querySelector('#confirm-yes');
    const no=document.querySelector('#confirm-no');
    const text=(document.querySelector('#confirm-dialog')||{}).innerText||'';
    return {yes:yes&&yes.textContent,no:no&&no.textContent,red:yes&&getComputedStyle(yes).backgroundColor==='rgb(198, 40, 40)',text};
  })()`);
  check('delete step 1 warns and asks نعم or إلغاء', step1 && step1.yes==='نعم' && step1.no==='إلغاء' && step1.red && step1.text.includes('لم تُرسل بعد') && step1.text.includes('لا توجد نسخة احتياطية') && !step1.text.includes('نسخة احتياطية محفوظة') && step1.text.includes('مقاول'));
  await ev(`document.querySelector('#confirm-no').click(); 1`);
  await sleep(100);
  check('إلغاء on delete leaves the project', await ev(`!document.querySelector('#confirm-dialog') && !!(AJ.get('projects')||[]).find(p=>p.id==='p-school')`));
  await ev(`document.querySelector('#manage-project').click(); document.querySelector('#choose-delete').click(); document.querySelector('#confirm-yes').click(); 1`);
  await sleep(150);
  const gate = await ev(`(()=>{
    const btn=document.querySelector('#confirm-delete');
    const input=document.querySelector('#delete-name');
    if(!btn||!input)return null;
    const empty=btn.disabled===true;
    input.value='مشروع المدرس';
    input.dispatchEvent(new Event('input',{bubbles:true}));
    const short=btn.disabled===true;
    input.value='مشروع المدرسة ';
    input.dispatchEvent(new Event('input',{bubbles:true}));
    const spaced=btn.disabled===true;
    input.value='مشروع المدرسة';
    input.dispatchEvent(new Event('input',{bubbles:true}));
    return {empty,short,spaced,ready:btn.disabled===false,label:btn.textContent};
  })()`);
  check('delete step 2 stays disabled until the exact project name', gate && gate.empty && gate.short && gate.spaced && gate.ready && gate.label==='حذف نهائياً');
  await ev(`document.querySelector('#confirm-no').click(); 1`);
  await sleep(100);
  const countsBefore = await ev(`({
    school:(AJ.get('entries')||[]).filter(e=>e.projectId==='p-school').length,
    market:(AJ.get('entries')||[]).filter(e=>e.projectId==='p-market').length,
    road:(AJ.get('projects')||[]).some(p=>p.id==='p-road'),
  })`);
  await go(`${BASE}index.html?role=owner#project/p-market`, { offline: true });
  await ev('dispatchEvent(new HashChangeEvent("hashchange"))');
  await sleep(200);
  await ev(`document.querySelector('#manage-project').click(); document.querySelector('#choose-delete').click(); document.querySelector('#confirm-yes').click(); 1`);
  await sleep(150);
  await ev(`(()=>{const input=document.querySelector('#delete-name'); input.value='بناية السوق'; input.dispatchEvent(new Event('input',{bubbles:true})); document.querySelector('#confirm-delete').click(); return 1})()`);
  await sleep(250);
  const deleted = await ev(`(()=>{
    const projects=AJ.get('projects')||[];
    const entries=AJ.get('entries')||[];
    const subs=AJ.get('subcontracts')||[];
    const csv=Ledger.toCSV(Ledger.countedEntries(entries, AJ.get('syncErrors')||{}), projects);
    const u=AJ.get('users').find(x=>x.uid==='u-ameer');
    const visible=Ledger.visibleEntries(u, entries, projects, Ledger.DEFAULT_POLICY);
    const totals=Ledger.totals(Ledger.countedEntries(visible, AJ.get('syncErrors')||{}));
    return {
      hash: location.hash,
      market: projects.some(p=>p.id==='p-market'),
      school: projects.some(p=>p.id==='p-school'),
      road: projects.some(p=>p.id==='p-road'),
      marketEntries: entries.filter(e=>e.projectId==='p-market').length,
      schoolEntries: entries.filter(e=>e.projectId==='p-school').length,
      marketSubs: subs.filter(s=>s.projectId==='p-market').length,
      csvMarket: csv.includes('p-market'),
      csvSchool: csv.includes('p-school'),
      received: totals.received,
      text: document.querySelector('#main').innerText,
    };
  })()`);
  check('confirming the exact name removes that project from the list, totals, and CSV', deleted && deleted.hash==='#projects' && deleted.market===false && deleted.school===true && deleted.road===true && deleted.marketEntries===0 && deleted.schoolEntries===countsBefore.school && deleted.marketSubs===0 && deleted.csvMarket===false && deleted.csvSchool===true && !deleted.text.includes('بناية السوق') && deleted.text.includes('مشروع المدرسة') && countsBefore.market>0 && countsBefore.road===true);
  await ev(`(()=>{
    const t = Date.now();
    const person = { id:'fm-hassan', docType:'foreman', name:'حسن', note:'خلفة الكهرباء', projectId:'p-missing', createdBy:'u-ameer', createdAtServer:t };
    const advance = { id:'mv-hassan', docType:'foremanMove', foremanId:'fm-hassan', kind:'advance', amount:300000, date:'2026-11-01', note:'', isReversal:false, createdAtDevice:t, createdAtServer:t, createdBy:'u-ameer', deviceId:'phone' };
    const spent = { id:'e-fm-hassan', projectId:'p-school', direction:'expense', entryType:'materials', amount:335000, currency:'IQD', entryDate:'2026-11-03', description:'كابلات', partyName:'', foremanId:'fm-hassan', isReversal:false, createdAtDevice:t, createdAtServer:t, createdBy:'u-ameer', deviceId:'phone' };
    set(K.foremen, [person]);
    set(K.foremanMoves, [advance]);
    set(K.entries, (get(K.entries)||[]).concat([spent]));
    set(K.outbox, ['mv-hassan']);
    return 1;
  })()`);
  await ev(`location.hash='#foremen'; dispatchEvent(new HashChangeEvent('hashchange')); 1`);
  await sleep(200);
  const list = await ev(`(()=>{
    const text=document.querySelector('#main').innerText;
    const num=document.querySelector('.num');
    const dir=num?getComputedStyle(num).direction:'';
    return { text, dir, tab:document.querySelector('[data-tab="foremen"]')&&document.querySelector('[data-tab="foremen"]').textContent };
  })()`);
  check('owner العُهد list shows the owed foreman and LTR amounts', list && list.tab.includes('العُهد') && list.text.includes('حسن') && list.text.includes('مستحق له') && list.text.includes('300,000') && list.text.includes('335,000') && list.text.includes('35,000') && list.dir==='ltr');
  check('owner sees تصدير العهدة on العُهد', await ev(`(document.querySelector('[data-fm="export"]')||{}).textContent==='تصدير العهدة (CSV)'`));
  const summaryCard = await ev(`(() => {
    const text = document.querySelector('#main').innerText;
    const csv = Ledger.foremanSummaryToCSV(AJ.get('foremen'), AJ.get('foremanMoves'), AJ.get('entries'), AJ.get('syncErrors') || {});
    const line = csv.slice(1).replace(/\\r$/, '').split('\\r\\n').find(row => row.indexOf('fm-hassan') === 0);
    const cells = line ? line.split(',') : [];
    return { text, advances: cells[2], spent: cells[4], remaining: cells[6], owed: cells[7], arabic: /[\\u0660-\\u0669\\u06F0-\\u06F9]/.test(csv) };
  })()`);
  check('the summary row matches إجمالي المستلم and مجموع المصروف and مستحق للخلفة', summaryCard && summaryCard.text.includes('إجمالي المستلم') && summaryCard.text.includes('300,000') && summaryCard.text.includes('مجموع المصروف') && summaryCard.text.includes('335,000') && summaryCard.text.includes('مستحق للخلفة') && summaryCard.text.includes('35,000') && summaryCard.advances === '300000' && summaryCard.spent === '335000' && summaryCard.remaining === '0' && summaryCard.owed === '35000' && summaryCard.arabic === false);
  const diaCard = await ev(`(async () => {
    const t = Date.now();
    const prevPeople = get(K.foremen);
    const prevMoves = get(K.foremanMoves);
    const prevEntries = get(K.entries);
    const person = { id:'fm-dia', docType:'foreman', name:'ضياء', note:'', projectId:'p-school', createdBy:'u-ameer', createdAtServer:t };
    const advance = { id:'mv-dia-adv', docType:'foremanMove', foremanId:'fm-dia', kind:'advance', amount:520000, date:'2026-11-01', note:'', isReversal:false, createdAtDevice:t, createdAtServer:t, createdBy:'u-ameer', deviceId:'phone' };
    const settle = { id:'mv-dia-set', docType:'foremanMove', foremanId:'fm-dia', kind:'settle', amount:2500000, date:'2026-11-02', note:'', isReversal:false, createdAtDevice:t, createdAtServer:t, createdBy:'u-ameer', deviceId:'phone' };
    const spent = { id:'e-fm-dia', projectId:'p-school', direction:'expense', entryType:'materials', amount:2349500, currency:'IQD', entryDate:'2026-11-19', description:'مصروف', partyName:'', foremanId:'fm-dia', isReversal:false, createdAtDevice:t, createdAtServer:t, createdBy:'u-ameer', deviceId:'phone' };
    function rows(root) {
      return Array.from(root.querySelectorAll(':scope > .kv')).map(el => ((el.querySelector(':scope > span') || {}).textContent || '') + '|' + ((el.querySelector('b') || {}).textContent || ''));
    }
    function cardLines() {
      const listCard = Array.from(document.querySelectorAll('#main a.card')).find(el => (el.innerText || '').includes('ضياء'));
      const detailCard = document.querySelector('#main .card');
      return { list: listCard ? rows(listCard) : [], detail: detailCard ? rows(detailCard) : [] };
    }
    try {
      await set(K.foremen, (prevPeople || []).concat([person]));
      await set(K.foremanMoves, (prevMoves || []).concat([advance, settle]));
      await set(K.entries, (prevEntries || []).concat([spent]));
      location.hash = '#foremen';
      dispatchEvent(new HashChangeEvent('hashchange'));
      const list = cardLines().list;
      location.hash = '#foreman/fm-dia';
      dispatchEvent(new HashChangeEvent('hashchange'));
      const detail = cardLines().detail;
      const fig = Ledger.foremanBalance('fm-dia', get(K.foremanMoves) || [], get(K.entries) || [], get(K.syncErrors) || {});
      return { list, detail, held: fig.held, state: fig.state };
    } finally {
      await set(K.foremen, prevPeople);
      await set(K.foremanMoves, prevMoves);
      await set(K.entries, prevEntries);
      location.hash = '#foremen';
      dispatchEvent(new HashChangeEvent('hashchange'));
    }
  })()`);
  await sleep(150);
  const diaWanted = ['إجمالي المستلم|3,020,000 د.ع', 'مجموع المصروف|2,349,500 د.ع', 'المتبقي معه|670,500 د.ع'];
  check('a settle move shows إجمالي المستلم on the list and the detail, and the lines reconcile', diaCard && diaCard.state === 'holding' && diaCard.held === 670500 && diaWanted.every((row, i) => diaCard.list[i] === row && diaCard.detail[i] === row) && diaCard.list.length === 3 && diaCard.detail.length === 3 && !diaCard.list.some(row => row.indexOf('مرتجع للشركة') === 0));
  const sharedFiles = await ev(`(async () => {
    let calls = 0;
    let names = [];
    navigator.canShare = () => true;
    navigator.share = payload => {
      calls += 1;
      names = (payload.files || []).map(file => file.name);
      return Promise.resolve();
    };
    document.querySelector('[data-fm="export"]').click();
    await new Promise(r => setTimeout(r, 40));
    const note = document.querySelector('#fm-export-note');
    const text = document.querySelector('#main').innerText || '';
    return { calls, names, note: note ? note.textContent : '', shown: text.includes('ما انفتحت المشاركة') };
  })()`);
  check('one tap shares both custody files and shows no fallback note', sharedFiles && sharedFiles.calls === 1 && sharedFiles.names.length === 2 && sharedFiles.names[0].indexOf('aj-foreman-custody-') === 0 && sharedFiles.names[1].indexOf('aj-foreman-summary-') === 0 && sharedFiles.note === '' && sharedFiles.shown === false);
  const abortedExport = await ev(`(async () => {
    let downloads = 0;
    const orig = URL.createObjectURL;
    URL.createObjectURL = function () { downloads += 1; return orig.apply(this, arguments); };
    navigator.canShare = () => true;
    navigator.share = () => Promise.reject(Object.assign(new Error('cancel'), { name: 'AbortError' }));
    try { document.querySelector('[data-fm="export"]').click(); }
    finally { await new Promise(r => setTimeout(r, 40)); }
    URL.createObjectURL = orig;
    const note = document.querySelector('#fm-export-note');
    return { downloads, note: note ? note.textContent : '' };
  })()`);
  check('cancelling the custody share shows no fallback note', abortedExport && abortedExport.downloads === 0 && abortedExport.note === '');
  const downloadedExport = await ev(`(async () => {
    const origUrl = URL.createObjectURL;
    const origClick = HTMLAnchorElement.prototype.click;
    const blobs = [];
    const names = [];
    URL.createObjectURL = function (blob) { blobs.push(blob); return origUrl.apply(this, arguments); };
    HTMLAnchorElement.prototype.click = function () {
      if (this.download) names.push(String(this.download));
      return origClick.apply(this, arguments);
    };
    navigator.canShare = () => false;
    let bytes = [];
    try {
      document.querySelector('[data-fm="export"]').click();
      await new Promise(r => setTimeout(r, 40));
      for (const blob of blobs) bytes.push([...(new Uint8Array(await blob.arrayBuffer()))].slice(0, 3));
    } finally {
      URL.createObjectURL = origUrl;
      HTMLAnchorElement.prototype.click = origClick;
    }
    const note = document.querySelector('#fm-export-note');
    const text = document.querySelector('#main').innerText || '';
    const sentence = 'ما انفتحت المشاركة، فانحفظ ملفين بالتنزيلات: ملف العهدة وملف الملخص.';
    return { names, bytes, note: note ? note.textContent : '', shown: text.includes(sentence) };
  })()`);
  check('a failed share downloads both custody files and shows the fallback note', downloadedExport && downloadedExport.names.length === 2 && downloadedExport.names[0].indexOf('aj-foreman-custody-') === 0 && downloadedExport.names[1].indexOf('aj-foreman-summary-') === 0 && downloadedExport.bytes.length === 2 && downloadedExport.bytes.every(b => b[0] === 0xEF && b[1] === 0xBB && b[2] === 0xBF) && downloadedExport.note === 'ما انفتحت المشاركة، فانحفظ ملفين بالتنزيلات: ملف العهدة وملف الملخص.' && downloadedExport.shown === true);
  await ev(`location.hash='#foreman/fm-hassan'; dispatchEvent(new HashChangeEvent('hashchange')); 1`);
  await sleep(150);
  check('a deleted default project shows the warning', await ev(`document.querySelector('#main').innerText.includes('المشروع الافتراضي محذوف') && document.querySelector('#main').innerText.includes('تسديد المستحق (35,000)') && document.querySelector('#main').innerText.includes('صرف حسن من جيبه')`));
  await ev(`document.querySelector('[data-fm="settle"]').click(); 1`);
  await sleep(150);
  const stale = await ev(`(()=>{
    const text=document.querySelector('#main').innerText;
    const num=document.querySelector('#fm-amt-text');
    return { text, ltr:num&&getComputedStyle(num).direction==='ltr', amount:num&&num.textContent };
  })()`);
  check('the settle sheet says it has not been updated since the app opened', stale && stale.text.includes('لم يُحدَّث منذ فتح التطبيق') && stale.text.includes('تحديث الآن') && stale.text.includes('قيد واحد') && stale.text.includes('35,000') && stale.ltr && stale.amount==='35,000');
  await ev(`(()=>{ const el=document.querySelector('#fm-amount'); el.value='50000'; el.dispatchEvent(new Event('input',{bubbles:true})); return 1; })()`);
  await sleep(50);
  const overSettle = await ev(`(()=>{
    const text=document.querySelector('#fm-copy').innerText;
    const warn=document.querySelector('#fm-over');
    return { text, shown:warn&&warn.hidden===false, amt:document.querySelector('#fm-amt-text').textContent, field:document.querySelector('#fm-amount').value };
  })()`);
  check('settle text follows the amount and over-settle warns', overSettle && overSettle.amt==='50,000' && overSettle.field==='50,000' && overSettle.text.includes('50,000') && !overSettle.text.includes('صفراً') && overSettle.shown);
  await ev(`(()=>{ const el=document.querySelector('#fm-amount'); el.value='35000'; el.dispatchEvent(new Event('input',{bubbles:true})); window.__fmField=el.value; document.querySelector('[data-fm="save-move"]').click(); document.querySelector('[data-fm="save-move"]').click(); return 1; })()`);
  await sleep(200);
  const settled = await ev(`(()=>{
    const moves=get(K.foremanMoves)||[];
    const added=moves.filter(m=>m.foremanId==='fm-hassan' && m.kind==='settle' && m.amount===35000 && !m.isReversal);
    const text=document.querySelector('#main').innerText;
    const fig=Ledger.foremanBalance('fm-hassan', moves, get(K.entries)||[]);
    return { n:added.length, state:fig.state, held:fig.held, text, note:added[0]&&added[0].note, field:window.__fmField };
  })()`);
  check('one settle of the owed amount zeroes the balance', settled && settled.n===1 && settled.state==='settled' && settled.held===0 && settled.note==='' && settled.field==='35,000');
  await ev(`location.hash='#project/p-school'; dispatchEvent(new HashChangeEvent('hashchange')); 1`);
  await sleep(150);
  await ev(`(async () => {
    const school = new Set((AJ.get('entries') || []).filter(e => e && e.projectId === 'p-school').map(e => e.id));
    await set(K.outbox, (AJ.get('outbox') || []).filter(id => !school.has(id)));
    const errors = Object.assign({}, AJ.get('syncErrors') || {});
    school.forEach(id => { delete errors[id]; });
    await set(K.syncErrors, errors);
    return 1;
  })()`);
  await ev(`document.querySelector('#manage-project').click(); document.querySelector('#choose-delete').click(); 1`);
  await sleep(150);
  const blocked = await ev(`(()=>{
    const yes=document.querySelector('#confirm-yes');
    const text=(document.querySelector('#confirm-dialog')||{}).innerText||'';
    return { disabled:yes&&yes.disabled===true, text, archive:!!document.querySelector('#choose-archive') };
  })()`);
  check('a project with a foreman expense cannot be deleted', blocked && blocked.disabled && blocked.text.includes('لا يمكن الحذف') && blocked.text.includes('حسن'));
  await ev(`document.querySelector('#confirm-no').click(); document.querySelector('#manage-project').click(); 1`);
  await sleep(100);
  check('archive stays available when delete is blocked', await ev(`!!document.querySelector('#choose-archive')`));
  await ev(`document.querySelector('#confirm-no').click(); 1`);
  await ev(`location.hash='#foreman/fm-hassan'; dispatchEvent(new HashChangeEvent('hashchange')); 1`);
  await sleep(150);
  await ev(`document.querySelector('[data-fm="expense"]').click(); 1`);
  await sleep(150);
  const carried = await ev(`(()=>{ const sel=document.querySelector('#foreman'); return sel && sel.value==='fm-hassan'; })()`);
  check('مصروف من العهدة opens the entry with that foreman', carried === true);
  await ev(`location.hash='#home'; dispatchEvent(new HashChangeEvent('hashchange')); 1`);
  await sleep(100);
  await ev(`location.hash='#entry'; dispatchEvent(new HashChangeEvent('hashchange')); 1`);
  await sleep(150);
  const openedEmpty = await ev(`(()=>{ const sel=document.querySelector('#foreman'); return { exists: !!sel, value: sel ? sel.value : null }; })()`);
  check('a normal entry open has an empty من عهدة select', openedEmpty && openedEmpty.exists && openedEmpty.value === '');
  const cleared = await ev(`(()=>{
    const sel=document.querySelector('#foreman');
    const emptyBefore = !!(sel && sel.value === '');
    if (!emptyBefore) return { emptyBefore: false };
    document.querySelector('#amt').value='1500';
    document.querySelector('#desc').value='عهدة أولى';
    sel.value='fm-hassan';
    document.querySelector('#save').click();
    const first=(get(K.entries)||[]).find(e=>e.description==='عهدة أولى');
    const again=document.querySelector('#foreman');
    document.querySelector('#amt').value='2500';
    document.querySelector('#desc').value='عهدة ثانية';
    document.querySelector('#save').click();
    const second=(get(K.entries)||[]).find(e=>e.description==='عهدة ثانية');
    return { emptyBefore, first: first && first.foremanId, empty: again && again.value==='', second: second && second.foremanId };
  })()`);
  check('a saved foreman tag does not carry onto the next expense', cleared && cleared.emptyBefore===true && cleared.first==='fm-hassan' && cleared.empty===true && (cleared.second===undefined || cleared.second===''));
  await send('Network.enable');
  networkEnabled = true;
  await setNetwork(true);
  const cachedOffline = await ev(`(()=>{
    history.replaceState(null, '', location.pathname + '#people');
    const owner = (get(K.users)||[]).find(u => u.uid==='u-ameer');
    set(K.sessionUser, owner);
    set(K.peopleSynced, Date.parse('2026-11-03T12:00:00Z'));
    window.ensureFirebase = () => Promise.reject(new Error('offline'));
    location.hash = '#people';
    dispatchEvent(new HashChangeEvent('hashchange'));
    const main = document.querySelector('#main');
    return { onLine: navigator.onLine, text: main ? main.innerText : '', err: !!document.querySelector('#people-error'), note: (document.querySelector('#people-sync')||{}).innerText || '' };
  })()`);
  check('owner with cached people offline lists them and shows the last update', cachedOffline && cachedOffline.onLine===false && cachedOffline.text.includes('أمير') && cachedOffline.text.includes('أحمد') && cachedOffline.note.includes('غير متصل') && cachedOffline.note.includes('آخر تحديث') && cachedOffline.err===false);
  const cachedPerson = await ev(`(()=>{
    location.hash = '#person/u-ahmed';
    dispatchEvent(new HashChangeEvent('hashchange'));
    const name = document.querySelector('#person-name');
    const uid = document.querySelector('#person-uid');
    return { name: name ? name.value : '', uid: uid ? uid.value : '', err: !!document.querySelector('#people-error'), note: !!document.querySelector('#people-sync') };
  })()`);
  check('owner with cached people offline still opens the person', cachedPerson && cachedPerson.uid==='u-ahmed' && cachedPerson.name.indexOf('أحمد')===0 && cachedPerson.err===false && cachedPerson.note===true);
  await setNetwork(false);
  await go(BASE + 'index.html?role=owner#home');
  const hanging = await ev(`(async()=>{
    history.replaceState(null, '', location.pathname + '#people');
    const owner = (get(K.users)||[]).find(u => u.uid==='u-ameer');
    set(K.sessionUser, owner);
    window.__userCalls = 0;
    window.ensureFirebase = () => Promise.resolve({ listUsers() { window.__userCalls++; return new Promise(()=>{}); } });
    location.hash = '#people';
    dispatchEvent(new HashChangeEvent('hashchange'));
    await Promise.resolve();
    const main = document.querySelector('#main');
    return { calls: window.__userCalls, text: main ? main.innerText : '', err: !!document.querySelector('#people-error') };
  })()`);
  check('a people load that never resolves still shows the cached list', hanging && hanging.calls===1 && hanging.text.includes('أمير') && hanging.text.includes('أحمد') && hanging.err===false);
  await go(BASE + 'index.html?role=owner#home');
  const onlineFail = await ev(`(async()=>{
    history.replaceState(null, '', location.pathname + '#people');
    const owner = (get(K.users)||[]).find(u => u.uid==='u-ameer');
    set(K.sessionUser, owner);
    set(K.peopleSynced, Date.parse('2026-11-03T12:00:00Z'));
    window.ensureFirebase = () => Promise.resolve({ listUsers() { return Promise.reject(new Error('down')); } });
    location.hash = '#people';
    dispatchEvent(new HashChangeEvent('hashchange'));
    await new Promise(r => setTimeout(r, 50));
    const note = (document.querySelector('#people-sync')||{}).innerText || '';
    return { onLine: navigator.onLine, note, err: !!document.querySelector('#people-error'), ameer: document.querySelector('#main').innerText.includes('أمير') };
  })()`);
  check('an online refresh failure with a saved list says the update failed', onlineFail && onlineFail.onLine!==false && onlineFail.ameer && onlineFail.note.includes('تعذّر التحديث') && onlineFail.note.includes('آخر تحديث') && onlineFail.note.includes('غير متصل')===false && onlineFail.err===false);
  await go(BASE + 'index.html?role=owner#home');
  const failedEmpty = await ev(`(async()=>{
    history.replaceState(null, '', location.pathname);
    const owner = { uid:'u-ameer', displayName:'أمير', role:'owner', active:true, assignedProjectIds:[] };
    set(K.sessionUser, owner);
    set(K.users, []);
    set(K.peopleSynced, 0);
    window.__userCalls = 0;
    window.ensureFirebase = () => Promise.resolve({ listUsers() { window.__userCalls++; return Promise.reject(new Error('down')); } });
    location.hash = '#people';
    dispatchEvent(new HashChangeEvent('hashchange'));
    await new Promise(r => setTimeout(r, 50));
    const card = document.querySelector('#people-error');
    const mid = window.__userCalls;
    location.hash = '#home';
    dispatchEvent(new HashChangeEvent('hashchange'));
    location.hash = '#people';
    dispatchEvent(new HashChangeEvent('hashchange'));
    await new Promise(r => setTimeout(r, 50));
    return { mid, calls: window.__userCalls, text: card ? card.innerText : '', retry: !!document.querySelector('#people-retry'), names: document.querySelector('#main').innerText.includes('أحمد') };
  })()`);
  check('an empty cache and a failed load shows the error card and retry', failedEmpty && failedEmpty.text.includes('تعذّر تحميل الأشخاص') && failedEmpty.text.includes('تحقّق من الاتصال') && failedEmpty.retry===true && failedEmpty.names===false);
  check('a failed people load calls listUsers once until the cooldown', failedEmpty && failedEmpty.mid===1 && failedEmpty.calls===1);
  const renderError = await ev(`(()=>{
    const orig = window.get;
    window.get = function(k, d) { if (k==='users') throw new Error('boom'); return orig(k, d); };
    try {
      location.hash = '#people';
      dispatchEvent(new HashChangeEvent('hashchange'));
      const card = document.querySelector('#render-error');
      return { text: card ? card.textContent : '', blank: (document.querySelector('#main').textContent||'')==='' };
    } finally { window.get = orig; }
  })()`);
  check('a render error shows the generic card', renderError && renderError.text==='حدث خطأ في العرض. أعد فتح الصفحة.' && renderError.blank===false);
  await go(BASE + 'index.html?role=owner#home');
  const savedRefresh = await ev(`(async()=>{
    try {
    history.replaceState(null, '', location.pathname);
    const owner = { uid:'u-ameer', displayName:'أمير', email:'owner@example.invalid', role:'owner', active:true, assignedProjectIds:[] };
    const ahmed = { uid:'u-ahmed', displayName:'أحمد', email:'ahmed@example.invalid', role:'site', active:true, assignedProjectIds:['p-school','p-road'] };
    set(K.users, [owner, ahmed]);
    set(K.sessionUser, owner);
    const stamp = Date.parse('2026-11-03T12:00:00Z');
    set(K.peopleSynced, stamp);
    window.ensureFirebase = () => Promise.resolve({
      saveUser() { return Promise.resolve(); },
      listUsers() { return Promise.reject(new Error('down')); },
    });
    location.hash = '#person/u-ahmed';
    dispatchEvent(new HashChangeEvent('hashchange'));
    await new Promise(r => setTimeout(r, 40));
    const name = document.querySelector('#person-name');
    const email = document.querySelector('#person-email');
    const boxes = [...document.querySelectorAll('[data-assign]')];
    if (name) name.value = 'أحمد المحفوظ';
    if (email && !email.value) email.value = 'ahmed@example.invalid';
    if (boxes.length && !boxes.some(b => b.checked)) boxes[0].checked = true;
    const save = document.querySelector('#save-person');
    if (save) save.click();
    await new Promise(r => setTimeout(r, 80));
    const users = get(K.users) || [];
    const rows = users.filter(u => u && u.uid==='u-ahmed');
    const msg = document.querySelector('#person-msg');
    const note = (document.querySelector('#people-sync')||{}).innerText || '';
    const afterFail = {
      hash: location.hash,
      msg: msg ? msg.textContent : '',
      note,
      count: rows.length,
      name: rows[0] && rows[0].displayName,
      synced: Number(get(K.peopleSynced)),
      stamp,
    };
    window.ensureFirebase = () => Promise.resolve({
      listUsers() {
        return Promise.resolve([
          { uid:'u-ahmed', displayName:'أحمد الخادم', email:'ahmed@example.invalid', role:'site', active:true, assignedProjectIds:['p-school','p-road'] },
          { uid:'u-ameer', displayName:'أمير', email:'owner@example.invalid', role:'owner', active:true, assignedProjectIds:[] },
        ]);
      },
    });
    await ensureDirectory('retry');
    render();
    const next = (get(K.users)||[]).filter(u => u && u.uid==='u-ahmed');
    return Object.assign(afterFail, {
      refreshed: true,
      nextCount: next.length,
      nextName: next[0] && next[0].displayName,
    });
    } catch (e) { return { thrown: String(e && e.stack || e) }; }
  })()`);
  check('a saved person whose refresh fails shows the update note, not the save error', savedRefresh && !savedRefresh.thrown && savedRefresh.hash==='#people' && savedRefresh.msg!=='تعذر حفظ الشخص' && savedRefresh.note.includes('تعذّر التحديث') && savedRefresh.note.includes('آخر تحديث') && savedRefresh.note.includes('غير متصل')===false && savedRefresh.name==='أحمد المحفوظ');
  check('the local save stays one row and the next refresh replaces it', savedRefresh && savedRefresh.count===1 && savedRefresh.refreshed===true && savedRefresh.nextCount===1 && savedRefresh.nextName==='أحمد الخادم');
  check('a failed people refresh does not advance the last update', savedRefresh && savedRefresh.synced===savedRefresh.stamp && savedRefresh.stamp>0);
  await setNetwork(true);
  const savedOffline = await ev(`(async()=>{
    const owner = { uid:'u-ameer', displayName:'أمير', email:'owner@example.invalid', role:'owner', active:true, assignedProjectIds:[] };
    const ahmed = { uid:'u-ahmed', displayName:'أحمد', email:'ahmed@example.invalid', role:'site', active:true, assignedProjectIds:['p-school','p-road'] };
    set(K.users, [owner, ahmed]);
    set(K.sessionUser, owner);
    let calls = 0;
    window.ensureFirebase = () => Promise.resolve({
      saveUser() { return Promise.resolve(); },
      listUsers() { calls += 1; return Promise.reject(new Error('down')); },
    });
    location.hash = '#person/u-ameer';
    dispatchEvent(new HashChangeEvent('hashchange'));
    await new Promise(r => setTimeout(r, 40));
    const name = document.querySelector('#person-name');
    const email = document.querySelector('#person-email');
    if (name) name.value = 'أمير المحفوظ';
    if (email) email.value = 'owner@example.invalid';
    const save = document.querySelector('#save-person');
    if (save) save.click();
    await new Promise(r => setTimeout(r, 80));
    const msg = document.querySelector('#person-msg');
    const note = (document.querySelector('#people-sync')||{}).innerText || '';
    const row = (get(K.users)||[]).find(u => u && u.uid==='u-ameer');
    const session = get(K.sessionUser, null);
    return {
      hash: location.hash,
      msg: msg ? msg.textContent : '',
      note,
      calls,
      onLine: navigator.onLine,
      name: row && row.displayName,
      sessionName: session && session.uid==='u-ameer' ? session.displayName : '',
      count: (get(K.users)||[]).filter(u => u && u.uid==='u-ameer').length,
    };
  })()`);
  check('an offline save keeps the new name and does not say the save failed', savedOffline && savedOffline.onLine===false && savedOffline.hash==='#people' && savedOffline.msg!=='تعذر حفظ الشخص' && savedOffline.note.includes('غير متصل') && savedOffline.calls===0 && savedOffline.name==='أمير المحفوظ' && savedOffline.sessionName==='أمير المحفوظ' && savedOffline.count===1);
  const savedThenThrow = await ev(`(async()=>{
    const owner = { uid:'u-ameer', displayName:'أمير', email:'owner@example.invalid', role:'owner', active:true, assignedProjectIds:[] };
    const ahmed = { uid:'u-ahmed', displayName:'أحمد', email:'ahmed@example.invalid', role:'site', active:true, assignedProjectIds:['p-school','p-road'] };
    set(K.users, [owner, ahmed]);
    set(K.sessionUser, owner);
    const orig = window.get;
    let armed = false;
    let reads = 0;
    let threw = false;
    window.get = function(k, d) {
      if (armed && k==='users') {
        reads += 1;
        if (reads===2) {
          threw = true;
          window.get = orig;
          throw new Error('after-save');
        }
      }
      return orig(k, d);
    };
    window.ensureFirebase = () => Promise.resolve({
      saveUser() { armed = true; return Promise.resolve(); },
      listUsers() { return Promise.resolve([owner, ahmed]); },
    });
    location.hash = '#person/u-ahmed';
    dispatchEvent(new HashChangeEvent('hashchange'));
    await new Promise(r => setTimeout(r, 40));
    const email = document.querySelector('#person-email');
    if (email && !email.value) email.value = 'ahmed@example.invalid';
    const save = document.querySelector('#save-person');
    let lastDisabled = true;
    if (save) {
      const proto = Object.getOwnPropertyDescriptor(HTMLButtonElement.prototype, 'disabled');
      Object.defineProperty(save, 'disabled', {
        configurable: true,
        get() { return proto.get.call(this); },
        set(v) { lastDisabled = !!v; proto.set.call(this, v); },
      });
    }
    if (save) save.click();
    await new Promise(r => setTimeout(r, 80));
    window.get = orig;
    const msg = document.querySelector('#person-msg');
    return { hash: location.hash, msg: msg ? msg.textContent : '', disabled: lastDisabled, threw, reads, onLine: navigator.onLine };
  })()`);
  check('a save that already succeeded still opens the people list', savedThenThrow && savedThenThrow.onLine===false && savedThenThrow.threw===true && savedThenThrow.reads===2 && savedThenThrow.hash==='#people' && savedThenThrow.msg!=='تعذر حفظ الشخص' && savedThenThrow.disabled===false);
  const saveFailed = await ev(`(async()=>{
    history.replaceState(null, '', location.pathname);
    const owner = { uid:'u-ameer', displayName:'أمير', email:'owner@example.invalid', role:'owner', active:true, assignedProjectIds:[] };
    const ahmed = { uid:'u-ahmed', displayName:'أحمد', email:'ahmed@example.invalid', role:'site', active:true, assignedProjectIds:['p-school','p-road'] };
    set(K.users, [owner, ahmed]);
    set(K.sessionUser, owner);
    window.ensureFirebase = () => Promise.resolve({
      saveUser() { return Promise.reject(new Error('no')); },
      listUsers() { return Promise.resolve([]); },
    });
    location.hash = '#person/u-ahmed';
    dispatchEvent(new HashChangeEvent('hashchange'));
    await new Promise(r => setTimeout(r, 40));
    const email = document.querySelector('#person-email');
    const boxes = [...document.querySelectorAll('[data-assign]')];
    if (email && !email.value) email.value = 'ahmed@example.invalid';
    if (boxes.length && !boxes.some(b => b.checked)) boxes[0].checked = true;
    const save = document.querySelector('#save-person');
    if (save) save.click();
    await new Promise(r => setTimeout(r, 80));
    const msg = document.querySelector('#person-msg');
    return { hash: location.hash, msg: msg ? msg.textContent : '' };
  })()`);
  check('a rejected save still says the person was not saved', saveFailed && saveFailed.hash.indexOf('#person/')===0 && saveFailed.msg==='تعذر حفظ الشخص');
  // The app files are shared-global scripts, so the rejected-save mock is what performFlush calls
  // (firebase-client.js:624). The mock has no writeLocal, so the write fails, the id leaves the outbox,
  // queuePendingFinance puts p-school back, and the tail at firebase-client.js:747-755 calls flushRemote again.
  // That loop runs as microtasks and starves the page. These stubs stop it on this document only. The next go
  // discards the page. How the old offline navigation entered the same loop is still unproven.
  await ev('window.flushRemote = () => Promise.resolve(); window.refreshDirectory = () => {}; 1');
  await setNetwork(false);
  await ev('AJ.flush().then(()=>1)');
  await go(`${BASE}index.html?role=owner&fresh=rejected#home`);
  await sleep(300);
  const rejectedHome = await ev(`(async () => {
    const row = { id:'rej-del', projectId:'p-school', direction:'expense', entryType:'materials', amount:150000, currency:'IQD', entryDate:'2026-11-03', description:'سمنت مرفوض', partyName:'جهة', isReversal:false, createdAtDevice:Date.UTC(2026,10,3,11,5,1), createdBy:'u-ameer', createdByName:'أمير', deviceId:'phone' };
    const old = { id:'rej-old', projectId:'p-school', direction:'expense', entryType:'expense', amount:150000, currency:'IQD', entryDate:'2026-11-03', description:'رفض قديم', partyName:'', isReversal:false, createdAtDevice:Date.now(), createdBy:'u-ameer', deviceId:'phone' };
    const other = { id:'rej-other', projectId:'p-road', direction:'expense', entryType:'labour', amount:150000, currency:'IQD', entryDate:'2026-11-03', description:'سلفة غيره', partyName:'', isReversal:false, createdAtDevice:Date.now(), createdBy:'u-other', deviceId:'phone' };
    await set(K.entries, (AJ.get('entries') || []).concat([row, old, other]));
    const errors = Object.assign({}, AJ.get('syncErrors') || {});
    errors['rej-del'] = SyncStatus.PROJECT_DELETED;
    errors['rej-old'] = SyncStatus.REJECTED;
    errors['rej-other'] = SyncStatus.PROJECT_DELETED;
    await set(K.syncErrors, errors);
    const counted = L.countedEntries(AJ.get('entries'), AJ.get('syncErrors') || {});
    return { spent: L.fmt(L.totals(counted).spent), hasOld: counted.some(e => e.id === 'rej-old'), hasDel: counted.some(e => e.id === 'rej-del') };
  })()`);
  await reload();
  await sleep(250);
  const ownerHome = await ev(`(() => {
    const text = (document.querySelector('#main') && document.querySelector('#main').innerText) || '';
    const link = document.querySelector('#rejected-link');
    const spent = L.fmt(L.totals(L.countedEntries(AJ.get('entries'), AJ.get('syncErrors') || {})).spent);
    return { text, spent, link: link ? link.textContent : '', hasAmount: text.includes('150,000') };
  })()`);
  check('the owner home links deleted-project rows and the total excludes them', rejectedHome && rejectedHome.hasDel === false && rejectedHome.hasOld === false && ownerHome && ownerHome.link.includes('رُفض الإرسال لأن المشروع محذوف') && ownerHome.link.includes('2') && ownerHome.text.includes(ownerHome.spent) && ownerHome.hasAmount === false);
  await ev(`location.hash='#rejected'; dispatchEvent(new HashChangeEvent('hashchange')); 1`);
  await sleep(200);
  const ownerScreen = await ev(`(() => {
    const text = (document.querySelector('#main') && document.querySelector('#main').innerText) || '';
    const btn = document.querySelector('#rejected-csv');
    const sums = [...document.querySelectorAll('#main .kv')].map(el => el.innerText);
    return { text, button: btn ? btn.textContent : '', count: (document.querySelector('#rejected-count') || {}).textContent || '', sums };
  })()`);
  check('the rejected screen shows the Arabic reason, the button, and 150,000 د.ع', ownerScreen && ownerScreen.text.includes('رُفض الإرسال لأن المشروع محذوف') && ownerScreen.button === 'تصدير القيود المرفوضة' && ownerScreen.count === '2' && ownerScreen.text.includes('150,000 د.ع') && ownerScreen.text.includes('هذه المبالغ غير محسوبة بأرصدة المشاريع') && ownerScreen.text.includes('مشروع الطريق') && ownerScreen.text.includes('رفض قديم') === false && ownerScreen.text.includes('IQD 150000') === false && ownerScreen.sums.length === 1 && ownerScreen.sums[0].includes('مصروف') && ownerScreen.sums[0].includes('300,000') && ownerScreen.sums[0].includes('150,000') === false);
  const shareNow = await ev(`(() => {
    let shared = false;
    navigator.canShare = () => true;
    navigator.share = function () { shared = true; return Promise.resolve(); };
    const el = document.querySelector('#rejected-csv');
    el.click();
    return shared;
  })()`);
  check('the export click calls share before click returns', shareNow === true);
  await sleep(50);
  const sharedIds = await ev(`JSON.stringify(AJ.get('rejectedExportedIds') || [])`);
  check('a resolved share records the listed ids', sharedIds && sharedIds.includes('rej-del') && sharedIds.includes('rej-other') && sharedIds.includes('rej-old') === false);
  const aborted = await ev(`(async () => {
    await set(K.rejectedExportedIds, []);
    navigator.canShare = () => true;
    navigator.share = () => Promise.reject(Object.assign(new Error('cancel'), { name: 'AbortError' }));
    document.querySelector('#rejected-csv').click();
    await new Promise(r => setTimeout(r, 30));
    return AJ.get('rejectedExportedIds') || [];
  })()`);
  check('cancelling the share does not record the ids', aborted && aborted.length === 0);
  const downloaded = await ev(`(async () => {
    const orig = URL.createObjectURL;
    let bytes = [];
    URL.createObjectURL = function (blob) {
      window.__rejBlob = blob;
      return orig.apply(this, arguments);
    };
    navigator.canShare = () => false;
    document.querySelector('#rejected-csv').click();
    await new Promise(r => setTimeout(r, 30));
    if (window.__rejBlob) bytes = [...new Uint8Array(await window.__rejBlob.arrayBuffer())];
    URL.createObjectURL = orig;
    const ids = AJ.get('rejectedExportedIds') || [];
    const text = window.__rejBlob ? await window.__rejBlob.text() : '';
    return { bom: bytes[0] === 0xEF && bytes[1] === 0xBB && bytes[2] === 0xBF, hasId: text.includes('rej-del'), noOtherWait: text.includes('rej-old') === false, ids };
  })()`);
  check('a plain download is the rejected file and counts as exported', downloaded && downloaded.bom && downloaded.hasId && downloaded.noOtherWait && downloaded.ids.includes('rej-del'));
  const denied = await ev(`(async () => {
    await set(K.rejectedExportedIds, []);
    navigator.canShare = () => true;
    navigator.share = () => Promise.reject(Object.assign(new Error('no'), { name: 'NotAllowedError' }));
    document.querySelector('#rejected-csv').click();
    await new Promise(r => setTimeout(r, 30));
    return AJ.get('rejectedExportedIds') || [];
  })()`);
  check('a share error other than cancel still counts as exported', denied && denied.includes('rej-del'));
  const thrown = await ev(`(async () => {
    await set(K.rejectedExportedIds, []);
    const orig = L.rejectedEntriesToCSV;
    let called = false;
    L.rejectedEntriesToCSV = () => { called = true; throw new Error('builder'); };
    try { document.querySelector('#rejected-csv').click(); }
    catch (e) { /* the listener may swallow the throw; the flag is the proof */ }
    L.rejectedEntriesToCSV = orig;
    return { called, ids: AJ.get('rejectedExportedIds') || [] };
  })()`);
  check('a builder error does not record the ids', thrown && thrown.called === true && thrown.ids.length === 0);
  const blockedLogout = await ev(`(async () => {
    await openUserDb('u-logout');
    const row = { id:'rej-del', projectId:'p-school', direction:'expense', entryType:'materials', amount:150000, currency:'IQD', entryDate:'2026-11-03', description:'سمنت مرفوض', partyName:'', isReversal:false, createdAtDevice:1, createdBy:'u-ameer', deviceId:'phone' };
    const users = [{ uid:'u-ameer', displayName:'أمير', role:'owner', active:true, assignedProjectIds:[] }];
    await set(K.users, users);
    await set(K.role, 'owner');
    await set(K.entries, [row]);
    await set(K.syncErrors, { 'rej-del': SyncStatus.PROJECT_DELETED });
    await set(K.outbox, []);
    await set(K.rejectedExportedIds, []);
    render();
    const alerts = [];
    window.alert = message => alerts.push(message);
    const button = document.querySelector('#logout');
    button.hidden = false;
    button.click();
    await new Promise(r => setTimeout(r, 40));
    return { alerts, name: db && db.name, hidden: document.querySelector('#shell').hidden };
  })()`);
  check('logout is blocked while a deleted-project row is unexported', blockedLogout && blockedLogout.alerts[0] === 'يوجد قيود مرفوضة على هذا الهاتف. صدّرها قبل الخروج.' && blockedLogout.name === 'aj-u-u-logout' && blockedLogout.hidden === false);
  const again = await ev(`(async () => {
    navigator.canShare = () => true;
    navigator.share = () => Promise.resolve();
    document.querySelector('#rejected-csv').click();
    await new Promise(r => setTimeout(r, 30));
    const row = { id:'rej-new', projectId:'p-school', direction:'expense', entryType:'materials', amount:1000, currency:'IQD', entryDate:'2026-11-04', description:'جديد', partyName:'', isReversal:false, createdAtDevice:2, createdBy:'u-ameer', deviceId:'phone' };
    await set(K.entries, (AJ.get('entries') || []).concat([row]));
    const errors = Object.assign({}, AJ.get('syncErrors') || {});
    errors['rej-new'] = SyncStatus.PROJECT_DELETED;
    await set(K.syncErrors, errors);
    render();
    const alerts = [];
    window.alert = message => alerts.push(message);
    document.querySelector('#logout').click();
    await new Promise(r => setTimeout(r, 40));
    return { alerts, name: db && db.name, exported: AJ.get('rejectedExportedIds') || [] };
  })()`);
  check('a new deleted-project row blocks logout again', again && again.exported.includes('rej-del') && again.exported.includes('rej-new') === false && again.alerts[0] === 'يوجد قيود مرفوضة على هذا الهاتف. صدّرها قبل الخروج.' && again.name === 'aj-u-u-logout');
  const allowed = await ev(`(async () => {
    navigator.canShare = () => false;
    document.querySelector('#rejected-csv').click();
    await new Promise(r => setTimeout(r, 30));
    const alerts = [];
    const deleted = [];
    const origDelete = indexedDB.deleteDatabase.bind(indexedDB);
    indexedDB.deleteDatabase = function (name) { deleted.push(name); return origDelete(name); };
    window.alert = message => alerts.push(message);
    document.querySelector('#logout').click();
    await new Promise(r => setTimeout(r, 80));
    return { alerts, deleted, open: db && db.name, login: document.querySelector('#login').hidden === false };
  })()`);
  check('logout proceeds after the plain download', allowed && allowed.alerts.length === 0 && allowed.deleted.includes('aj-u-u-logout') && allowed.open === null && allowed.login === true);
  await go(`${BASE}index.html?role=site&fresh=rejected-site#home`);
  await sleep(300);
  await ev(`(async () => {
    const mine = { id:'rej-mine', projectId:'p-school', direction:'expense', entryType:'materials', amount:150000, currency:'IQD', entryDate:'2026-11-03', description:'قيد أحمد', partyName:'', isReversal:false, createdAtDevice:3, createdBy:'u-ahmed', deviceId:'phone' };
    const other = { id:'rej-foreign', projectId:'p-road', direction:'expense', entryType:'labour', amount:150000, currency:'IQD', entryDate:'2026-11-03', description:'قيد المالك', partyName:'', isReversal:false, createdAtDevice:4, createdBy:'u-ameer', deviceId:'phone' };
    await set(K.entries, (AJ.get('entries') || []).concat([mine, other]));
    const errors = Object.assign({}, AJ.get('syncErrors') || {});
    errors['rej-mine'] = SyncStatus.PROJECT_DELETED;
    errors['rej-foreign'] = SyncStatus.PROJECT_DELETED;
    await set(K.syncErrors, errors);
    await set(K.outbox, []);
    await set(K.rejectedExportedIds, []);
  })()`);
  await ev(`location.hash='#rejected'; dispatchEvent(new HashChangeEvent('hashchange')); 1`);
  await sleep(200);
  const siteScreen = await ev(`(async () => {
    const text = (document.querySelector('#main') && document.querySelector('#main').innerText) || '';
    const orig = URL.createObjectURL;
    URL.createObjectURL = function (blob) { window.__siteBlob = blob; return orig.apply(this, arguments); };
    navigator.canShare = () => false;
    const button = document.querySelector('#rejected-csv');
    if (button) button.click();
    await new Promise(r => setTimeout(r, 30));
    const file = window.__siteBlob ? await window.__siteBlob.text() : '';
    URL.createObjectURL = orig;
    const alerts = [];
    window.alert = message => alerts.push(message);
    await set(K.syncErrors, { 'rej-foreign': SyncStatus.PROJECT_DELETED });
    await set(K.rejectedExportedIds, []);
    render();
    const logout = document.querySelector('#logout');
    logout.hidden = false;
    logout.click();
    await new Promise(r => setTimeout(r, 40));
    return { text, file, alerts, login: document.querySelector('#login').hidden === false };
  })()`);
  check('a site user exports only his row and is not blocked by another user', siteScreen && siteScreen.text.includes('مشروع المدرسة') && siteScreen.text.includes('مشروع الطريق') === false && siteScreen.file.includes('rej-mine') && siteScreen.file.includes('rej-foreign') === false && siteScreen.alerts.length === 0 && siteScreen.login === true);
  await ev(`location.hash='#foremen'; dispatchEvent(new HashChangeEvent('hashchange')); 1`);
  await sleep(150);
  check('a site user has no custody export button', await ev(`!document.querySelector('[data-fm="export"]') && ((document.querySelector('#main') && document.querySelector('#main').innerText) || '').includes('تصدير العهدة') === false`));
  await go(`${BASE}index.html?role=owner#accounts`);
  await sleep(250);
  check('demo owner accounts list is empty and has no create button', await ev(`(() => {
    const text = (document.querySelector('#main') && document.querySelector('#main').innerText) || '';
    return text.includes('لا توجد حسابات أشخاص.') && text.includes('+ شخص جديد') === false && !!document.querySelector('a[data-tab="accounts"]');
  })()`));
  await go(`${BASE}index.html?role=site#accounts`);
  await sleep(250);
  check('a site user has no accounts tab and sees the owner sentence', await ev(`(() => {
    const text = (document.querySelector('#main') && document.querySelector('#main').innerText) || '';
    return !document.querySelector('a[data-tab="accounts"]') && text.includes('هذه الشاشة للمالك.');
  })()`));
  await go(`${BASE}index.html?role=owner#entry`);
  await sleep(300);
  const goneForm = await ev(`(async () => {
    const selected = document.querySelector('[data-proj].on');
    const picked = selected ? selected.getAttribute('data-proj') : '';
    const rest = (AJ.get('projects') || []).filter(p => p && p.id !== picked);
    const otherIds = rest.map(p => p.id);
    const before = {};
    otherIds.forEach(id => { before[id] = (AJ.get('entries') || []).filter(e => e && e.projectId === id).length; });
    await set(K.projects, rest);
    const amt = document.querySelector('#amt');
    const desc = document.querySelector('#desc');
    const party = document.querySelector('#party');
    if (amt) amt.value = '1500';
    if (desc) desc.value = 'ملاحظة الحفظ';
    if (party) party.value = 'جهة الحفظ';
    render();
    const save = document.querySelector('#save');
    const text = (document.querySelector('#main') && document.querySelector('#main').innerText) || '';
    if (save) save.click();
    await new Promise(r => setTimeout(r, 30));
    const after = {};
    otherIds.forEach(id => { after[id] = (AJ.get('entries') || []).filter(e => e && e.projectId === id).length; });
    const gained = otherIds.some(id => after[id] !== before[id]);
    return {
      picked,
      text,
      disabled: !!(save && save.disabled),
      selected: !!document.querySelector('[data-proj].on'),
      gained,
      amount: document.querySelector('#amt') && document.querySelector('#amt').value,
      note: document.querySelector('#desc') && document.querySelector('#desc').value,
      party: document.querySelector('#party') && document.querySelector('#party').value,
      entries: (AJ.get('entries') || []).length,
    };
  })()`);
  const goneSentence = 'هذا المشروع لم يعد موجوداً. لم يُحفظ القيد، اختر مشروعاً ثم احفظ.';
  check('a gone demo project blocks حفظ and does not fill another project', goneForm && goneForm.text.includes(goneSentence) && goneForm.disabled === true && goneForm.selected === false && goneForm.gained === false);
  const oneLeft = await ev(`(async () => {
    const open = AJ.get('projects') || [];
    const keep = open.slice(0, 1);
    await set(K.projects, keep);
    render();
    const save = document.querySelector('#save');
    return {
      selected: !!document.querySelector('[data-proj].on'),
      disabled: !!(save && save.disabled),
      text: (document.querySelector('#main') && document.querySelector('#main').innerText) || '',
      openId: keep[0] && keep[0].id,
    };
  })()`);
  check('a blocked form does not auto-select the one project that is left', oneLeft && oneLeft.selected === false && oneLeft.disabled === true && oneLeft.text.includes(goneSentence));
  const stayed = await ev(`(async () => {
    const before = (AJ.get('entries') || []).length;
    const save = document.querySelector('#save');
    if (save) save.click();
    await new Promise(r => setTimeout(r, 30));
    return {
      disabled: !!(document.querySelector('#save') && document.querySelector('#save').disabled),
      amount: document.querySelector('#amt') && document.querySelector('#amt').value,
      note: document.querySelector('#desc') && document.querySelector('#desc').value,
      party: document.querySelector('#party') && document.querySelector('#party').value,
      entries: (AJ.get('entries') || []).length,
      before,
    };
  })()`);
  check('حفظ stays disabled and a click keeps the amount, the note, and the party', stayed && stayed.disabled === true && stayed.amount === '1500' && stayed.note === 'ملاحظة الحفظ' && stayed.party === 'جهة الحفظ' && stayed.entries === stayed.before);
  const hashed = await ev(`(async () => {
    location.hash = '#entry/' + ${JSON.stringify(oneLeft && oneLeft.openId)};
    dispatchEvent(new HashChangeEvent('hashchange'));
    const save = document.querySelector('#save');
    return {
      selected: !!document.querySelector('[data-proj].on'),
      disabled: !!(save && save.disabled),
      text: (document.querySelector('#main') && document.querySelector('#main').innerText) || '',
    };
  })()`);
  check('a hash of an open project does not clear a blocked entry', hashed && hashed.selected === false && hashed.disabled === true && hashed.text.includes(goneSentence));
  await runSeparatorGuard(debugPort, check);
  const reclass = await ev(`(async () => {
    const errors = [];
    const previous = console.error;
    console.error = function () { errors.push(Array.prototype.join.call(arguments, ' ')); return previous.apply(console, arguments); };
    try {
      const projects = AJ.get('projects') || [];
      const job = projects.find(row => row && row.status !== 'archived') || projects[0];
      if (!job) return { ok: false };
      const entries = AJ.get('entries') || [];
      entries.push({ id: 'e80', projectId: job.id, direction: 'expense', entryType: 'labour', amount: 80000, currency: 'IQD', entryDate: '2026-03-04', isReversal: false, description: 'أجر', partyName: 'حسن', createdAtDevice: 1, createdBy: 'u-ameer', createdAtServer: 1, deviceId: 'dev' });
      await set(K.entries, entries);
      const parties = AJ.get('parties') || [];
      if (!parties.some(row => row && row.id === 'p1')) parties.push({ id: 'p1', name: 'حسن' });
      await set(K.parties, parties);
      Accounts.CONTRACTOR_COST_START = null;
      location.hash = '#accounts';
      dispatchEvent(new HashChangeEvent('hashchange'));
      const main = document.querySelector('#main');
      const list = document.querySelector('[data-rc-list]');
      const owner = {
        list: !!list,
        count: !!(list && /\\(\\d+\\)/.test(list.textContent || '')),
        row: !!document.querySelector('[data-rc-row="e80"]'),
        rtl: document.documentElement.dir === 'rtl',
        hz: document.documentElement.scrollWidth > window.innerWidth,
        errors: errors.length,
      };
      await set(K.role, 'site');
      render();
      const site = { list: !!document.querySelector('[data-rc-list]'), owed: !!document.querySelector('[data-rc-owed]') };
      await set(K.role, 'owner');
      const users = AJ.get('users') || [];
      const ameer = users.find(row => row && row.uid === 'u-ameer');
      const prevActive = ameer && ameer.active;
      if (ameer) ameer.active = false;
      await set(K.users, users);
      render();
      const off = { list: !!document.querySelector('[data-rc-list]'), owed: !!document.querySelector('[data-rc-owed]') };
      if (ameer) ameer.active = prevActive;
      await set(K.users, users);
      Accounts.CONTRACTOR_COST_START = '2026-10-01';
      const rev = { id: 'rev_e80', projectId: job.id, direction: 'expense', entryType: 'labour', amount: 80000, currency: 'IQD', entryDate: '2026-11-25', isReversal: true, reversesEntryId: 'e80', reversalReason: 'سبب', description: 'L:e80;تصحيح: أجر', createdAtDevice: 2, createdBy: 'u-ameer', createdAtServer: 1700000000000, deviceId: 'dev' };
      const nextEntries = AJ.get('entries') || [];
      nextEntries.push(rev);
      await set(K.entries, nextEntries);
      await set(K.accountTxns, [{ id: 'aaaaaaaa-bbbb-4ccc-8ddd-0000000000b3', docType: 'accountTxn', kind: 'body', purpose: 'advanceLabor', projectId: job.id, partyId: 'p1', ledger: 'labor', currency: 'IQD', fxRate: 1, amount: 80000, txnDate: '2026-11-25', description: 'L:e80;2026-03-04 e80', createdBy: 'u-ameer', createdByName: 'أمير', createdAtServer: 1700000000001, deviceId: 'dev' }]);
      AccountsView.writeAccountScope({ scope: 'project', projectId: job.id, periodKind: 'week', anchorDate: '2026-10-28' });
      location.hash = '#account/p1';
      dispatchEvent(new HashChangeEvent('hashchange'));
      const statement = document.querySelector('[data-acctab="statement"]');
      if (statement) statement.click();
      const card = !!document.querySelector('[data-st-reclass]');
      const person = (main && document.querySelector('#main') && document.querySelector('#main').innerText) || '';
      location.hash = '#account/p1';
      dispatchEvent(new HashChangeEvent('hashchange'));
      const overview = document.querySelector('[data-acctab="overview"]');
      if (overview) overview.click();
      const labels = (document.querySelector('#main') && document.querySelector('#main').innerText) || '';
      Accounts.CONTRACTOR_COST_START = null;
      AccountsView.writeAccountScope({ scope: 'all', projectId: '', periodKind: 'week', anchorDate: today() });
      return { ok: true, owner, site, off, card, labels, person };
    } catch (err) {
      Accounts.CONTRACTOR_COST_START = null;
      return { ok: false, error: String(err) };
    } finally {
      console.error = previous;
    }
  })()`);
  check(
    'B1 owner accounts list shows the labour reclass count',
    !!(reclass && reclass.ok && reclass.owner && reclass.owner.list && reclass.owner.count && reclass.owner.row && reclass.owner.rtl && reclass.owner.hz === false && reclass.owner.errors === 0),
  );
  check(
    'B2 a site user and an inactive owner do not see the reclass lists',
    !!(reclass && reclass.site && reclass.site.list === false && reclass.site.owed === false && reclass.off && reclass.off.list === false && reclass.off.owed === false),
  );
  check('B3 the statement totals name the reclassified advance', !!(reclass && reclass.card === true));
  check(
    'B4 the person page uses the approved work and payment labels',
    !!(reclass && typeof reclass.labels === 'string' && reclass.labels.includes('مجموع العمل المعتمد') && reclass.labels.includes('مجموع المدفوع للعمل')),
  );
  const dateFocus = await ev(`(() => {
    function typeDate(id, value, caret) {
      const el = document.querySelector('#' + id);
      if (!el) return { missing: id };
      el.focus();
      el.value = value;
      el.setSelectionRange(caret, caret);
      el.setAttribute('data-probe', 'old');
      el.dispatchEvent(new Event('input', { bubbles: true }));
      const next = document.activeElement;
      return {
        id: next && next.id,
        caret: next && typeof next.selectionStart === 'number' ? next.selectionStart : null,
        probe: next && next.getAttribute('data-probe'),
        detached: !document.body.contains(el),
        text: (document.querySelector('#main') && document.querySelector('#main').innerText) || '',
        html: (document.querySelector('#main') && document.querySelector('#main').innerHTML) || '',
      };
    }
    try {
      AccountsView.writeAccountScope({ scope: 'all', projectId: '', periodKind: 'week', anchorDate: '2026-11-16' });
      location.hash = '#account/p1';
      dispatchEvent(new HashChangeEvent('hashchange'));
      const tab = document.querySelector('[data-acctab="statement"]');
      if (tab) tab.click();
      const week = typeDate('statement-from', '2026-11-23', 10);
      const customBtn = document.querySelector('[data-acperiod="custom"]');
      if (customBtn) customBtn.click();
      const from = typeDate('statement-from', '2026-11-18', 10);
      const to = typeDate('statement-to', '2026-11-20', 8);
      AccountsView.writeAccountScope({ scope: 'all', projectId: '', periodKind: 'week', anchorDate: '2026-11-16' });
      const back = document.querySelector('[data-acperiod="week"]');
      if (back) back.click();
      return { week, from, to };
    } catch (err) {
      return { error: String(err && err.message || err) };
    }
  })()`);
  check(
    'a full statement date redraws and keeps the caret on that field',
    !!(dateFocus
      && dateFocus.week && dateFocus.week.id === 'statement-from' && dateFocus.week.caret === 10 && dateFocus.week.probe == null && dateFocus.week.detached === true
      && typeof dateFocus.week.text === 'string' && dateFocus.week.text.includes('2026-11-21') && dateFocus.week.text.includes('2026-11-27')
      && dateFocus.from && dateFocus.from.id === 'statement-from' && dateFocus.from.caret === 10 && dateFocus.from.probe == null && dateFocus.from.detached === true
      && dateFocus.to && dateFocus.to.id === 'statement-to' && dateFocus.to.caret === 8 && dateFocus.to.probe == null && dateFocus.to.detached === true
      && typeof dateFocus.to.html === 'string' && dateFocus.to.html.includes('data-st-card')),
  );
  const dateTrap = await ev(`(() => {
    const stuck = ['2026-11-2', '2026-11-193', '٢٠٢٦-١١-٢'];
    function typeDate(id, value) {
      const el = document.querySelector('#' + id);
      if (!el) return false;
      el.focus();
      el.value = value;
      el.dispatchEvent(new Event('input', { bubbles: true }));
      return !!document.querySelector('#' + id);
    }
    function openStatement() {
      location.hash = '#home';
      dispatchEvent(new HashChangeEvent('hashchange'));
      location.hash = '#account/p1';
      dispatchEvent(new HashChangeEvent('hashchange'));
      const tab = document.querySelector('[data-acctab="statement"]');
      if (tab) tab.click();
    }
    function text() {
      return (document.querySelector('#main') && document.querySelector('#main').innerText) || '';
    }
    function html() {
      return (document.querySelector('#main') && document.querySelector('#main').innerHTML) || '';
    }
    function tap(kind) {
      const button = document.querySelector('[data-acperiod="' + kind + '"]');
      if (button) button.click();
      return !!button;
    }
    try {
      AccountsView.writeAccountScope({ scope: 'all', projectId: '', periodKind: 'week', anchorDate: '2026-11-16' });
      openStatement();
      const weekOk = stuck.every(value => {
        if (!typeDate('statement-from', value)) return false;
        openStatement();
        if (!document.querySelector('#statement-from')) return false;
        tap('month');
        tap('week');
        const body = text();
        return !!document.querySelector('#statement-from') && body.includes('2026-11-14') && body.includes('2026-11-20');
      });
      tap('month');
      const monthOk = stuck.every(value => {
        if (!typeDate('statement-from', value)) return false;
        openStatement();
        tap('month');
        const body = text();
        if (!document.querySelector('#statement-from') || !body.includes('2026-11-01') || !body.includes('2026-11-30')) return false;
        tap('month');
        tap('week');
        const weekBody = text();
        const kept = !!document.querySelector('#statement-from') && weekBody.includes('2026-11-14') && weekBody.includes('2026-11-20');
        tap('month');
        return kept;
      });
      if (!typeDate('statement-from', '2026-10-05')) return { weekOk, monthOk, error: 'month date' };
      const monthValid = text().includes('2026-10-01') && text().includes('2026-10-31');
      if (!typeDate('statement-from', '٢٠٢٦-١١-٢٣')) return { weekOk, monthOk, monthValid, error: 'arabic month' };
      const arabicMonth = text().includes('2026-11-01') && text().includes('2026-11-30') && html().includes('value="٢٠٢٦-١١-٢٣"');
      tap('week');
      if (!typeDate('statement-from', '٢٠٢٦-١١-١٠')) return { weekOk, monthOk, monthValid, arabicMonth, error: 'arabic week' };
      const arabicWeek = text().includes('2026-11-07') && text().includes('2026-11-13') && html().includes('value="٢٠٢٦-١١-١٠"');
      tap('custom');
      if (!typeDate('statement-from', '2026-11-2') || !typeDate('statement-to', '2026-11-193')) return { error: 'custom partial' };
      openStatement();
      const customPartial = !!document.querySelector('#statement-from') && !!document.querySelector('#statement-to') && !html().includes('data-st-card');
      if (!typeDate('statement-from', '٢٠٢٦-١١-٢') || !typeDate('statement-to', '٢٠٢٦-١١-١٩٣')) return { error: 'custom arabic partial' };
      dispatchEvent(new HashChangeEvent('hashchange'));
      const customArabic = html().includes('value="٢٠٢٦-١١-٢"') && html().includes('value="٢٠٢٦-١١-١٩٣"') && !html().includes('data-st-card');
      tap('month');
      tap('week');
      const back = !!document.querySelector('#statement-from') && text().includes('2026-11-07') && text().includes('2026-11-13');
      tap('custom');
      if (!typeDate('statement-from', '٢٠٢٦-١١-١٨') || !typeDate('statement-to', '٢٠٢٦-١١-٢٠')) return { error: 'custom valid' };
      const customOk = html().includes('data-st-card') && html().includes('value="٢٠٢٦-١١-١٨"') && html().includes('value="٢٠٢٦-١١-٢٠"');
      AccountsView.writeAccountScope({ scope: 'all', projectId: '', periodKind: 'week', anchorDate: '2026-11-16' });
      tap('week');
      return { weekOk, monthOk, monthValid, arabicMonth, arabicWeek, customPartial, customArabic, back, customOk };
    } catch (err) {
      return { error: String(err && err.message || err) };
    }
  })()`);
  check(
    'a partial statement date stays on screen after a hashchange and pill taps',
    !!(dateTrap
      && dateTrap.weekOk === true
      && dateTrap.monthOk === true
      && dateTrap.monthValid === true
      && dateTrap.arabicMonth === true
      && dateTrap.arabicWeek === true
      && dateTrap.customPartial === true
      && dateTrap.customArabic === true
      && dateTrap.back === true
      && dateTrap.customOk === true),
  );
  const dateHold = await ev(`(() => {
    function typeDate(id, value, caret) {
      const el = document.querySelector('#' + id);
      if (!el) return false;
      el.focus();
      el.value = value;
      if (typeof el.setSelectionRange === 'function') el.setSelectionRange(caret, caret);
      el.dispatchEvent(new Event('input', { bubbles: true }));
      const next = document.activeElement;
      return !!(next && next.id === id);
    }
    function held(id, value, caret) {
      const el = document.activeElement;
      return !!(el && el.id === id && el.value === value && el.selectionStart === caret);
    }
    try {
      AccountsView.writeAccountScope({ scope: 'all', projectId: '', periodKind: 'week', anchorDate: '2026-11-16' });
      location.hash = '#account/p1';
      dispatchEvent(new HashChangeEvent('hashchange'));
      const tab = document.querySelector('[data-acctab="statement"]');
      if (tab) tab.click();
      if (!typeDate('statement-from', '2026-11-2', 8)) return { error: 'week type' };
      dispatchEvent(new HashChangeEvent('hashchange'));
      const weekHold = held('statement-from', '2026-11-2', 8);
      const weekAnchor = AccountsView.readAccountScope().anchorDate === '2026-11-16';
      if (!typeDate('statement-from', '٢٠٢٦-١١-٢٣', 10)) return { weekHold, weekAnchor, error: 'week arabic' };
      const weekText = (document.querySelector('#main') && document.querySelector('#main').innerText) || '';
      const weekArabic = weekText.includes('2026-11-21') && weekText.includes('2026-11-27') && held('statement-from', '٢٠٢٦-١١-٢٣', 10);
      const customBtn = document.querySelector('[data-acperiod="custom"]');
      if (customBtn) customBtn.click();
      if (!typeDate('statement-from', '2026-11-1', 8)) return { weekHold, weekAnchor, weekArabic, error: 'custom type' };
      dispatchEvent(new HashChangeEvent('hashchange'));
      const customHold = held('statement-from', '2026-11-1', 8);
      if (!typeDate('statement-from', '٢٠٢٦-١١-١٨', 10) || !typeDate('statement-to', '٢٠٢٦-١١-٢٠', 8)) return { error: 'custom arabic' };
      const html = (document.querySelector('#main') && document.querySelector('#main').innerHTML) || '';
      const customArabic = html.includes('data-st-card') && html.includes('value="٢٠٢٦-١١-١٨"') && html.includes('value="٢٠٢٦-١١-٢٠"') && held('statement-to', '٢٠٢٦-١١-٢٠', 8);
      AccountsView.writeAccountScope({ scope: 'all', projectId: '', periodKind: 'week', anchorDate: '2026-11-16' });
      const back = document.querySelector('[data-acperiod="week"]');
      if (back) back.click();
      return { weekHold, weekAnchor, weekArabic, customHold, customArabic };
    } catch (err) {
      return { error: String(err && err.message || err) };
    }
  })()`);
  check(
    'a half-typed statement date keeps its text and focus, and Arabic digits set the period',
    !!(dateHold
      && dateHold.weekHold === true
      && dateHold.weekAnchor === true
      && dateHold.weekArabic === true
      && dateHold.customHold === true
      && dateHold.customArabic === true),
  );
  const photoSrc = fs.readFileSync(path.join(__dirname, '../public/receipt-photo.js'), 'utf8');
  check('receipt gate: public/receipt-photo.js ships RECEIPTS_ON = false', /const RECEIPTS_ON = false;/.test(photoSrc) && photoSrc.indexOf('RECEIPTS_ON = true') < 0);
  const GATE_OFF_ENTRY = Buffer.from('PGRpdiBjbGFzcz0iY2FyZCI+PGRpdiBjbGFzcz0ic3RlcCI+MSDYp9mE2YbZiNi5PC9kaXY+PGRpdiBjbGFzcz0icGlsbHMiPjxidXR0b24gY2xhc3M9InBpbGwgIiBkYXRhLXR5cGU9ImV4cGVuc2UiPtmF2LXYsdmI2YE8L2J1dHRvbj48YnV0dG9uIGNsYXNzPSJwaWxsIG9uIiBkYXRhLXR5cGU9Im1hdGVyaWFscyI+2YXZiNin2K88L2J1dHRvbj48YnV0dG9uIGNsYXNzPSJwaWxsICIgZGF0YS10eXBlPSJsYWJvdXIiPti52YXYp9mE2Kkv2LPZhNmB2Kk8L2J1dHRvbj48YnV0dG9uIGNsYXNzPSJwaWxsICIgZGF0YS10eXBlPSJzdWJjb250cmFjdG9yIj7ZhdmC2KfZiNmEPC9idXR0b24+PGJ1dHRvbiBjbGFzcz0icGlsbCAiIGRhdGEtdHlwZT0iY2xpZW50UGF5bWVudCI+2K/Zgdi52Kkg2LnZhdmK2YQ8L2J1dHRvbj48L2Rpdj48L2Rpdj4KICAgICAgPGRpdiBjbGFzcz0iY2FyZCI+PGRpdiBjbGFzcz0ic3RlcCI+MiDYp9mE2YXYqNmE2Lo8L2Rpdj48ZGl2IGNsYXNzPSJhbW91bnQiPjxpbnB1dCBpZD0iYW10IiBpbnB1dG1vZGU9Im51bWVyaWMiIHZhbHVlPSIiIHBsYWNlaG9sZGVyPSIwIj4gPHNwYW4+2K8u2Lk8L3NwYW4+PC9kaXY+CiAgICAgICAgPGRpdiBjbGFzcz0icGlsbHMiIHN0eWxlPSJqdXN0aWZ5LWNvbnRlbnQ6Y2VudGVyIj48YnV0dG9uIGNsYXNzPSJwaWxsIiBkYXRhLWFkZD0iMTAwMCI+KyDYo9mE2YE8L2J1dHRvbj48YnV0dG9uIGNsYXNzPSJwaWxsIiBkYXRhLWFkZD0iMTAwMDAwMCI+KyDZhdmE2YrZiNmGPC9idXR0b24+PGJ1dHRvbiBjbGFzcz0icGlsbCBiYWQiIGRhdGEtYWRkPSIwIj7Zhdiz2K08L2J1dHRvbj48L2Rpdj48L2Rpdj4KICAgICAgPGRpdiBjbGFzcz0iY2FyZCI+PGRpdiBjbGFzcz0ic3RlcCI+MyDYp9mE2YXYtNix2YjYuTwvZGl2PjxkaXYgY2xhc3M9InBpbGxzIj48YnV0dG9uIGNsYXNzPSJwaWxsIG9uIiBkYXRhLXByb2o9InAtc2Nob29sIj7Zhdi02LHZiNi5INin2YTZhdiv2LHYs9ipPC9idXR0b24+PGJ1dHRvbiBjbGFzcz0icGlsbCIgZGF0YS1wcm9qPSJwLXJvYWQiPtmF2LTYsdmI2Lkg2KfZhNi32LHZitmCPC9idXR0b24+PGJ1dHRvbiBjbGFzcz0icGlsbCIgZGF0YS1wcm9qPSJwLW1hcmtldCI+2KjZhtin2YrYqSDYp9mE2LPZiNmCPC9idXR0b24+PC9kaXY+PC9kaXY+CiAgICAgIDx0ZXh0YXJlYSBpZD0iZGVzYyIgcm93cz0iMiIgcGxhY2Vob2xkZXI9ItmF2YTYp9it2LjYqSAo2KfYrtiq2YrYp9ix2YopIj48L3RleHRhcmVhPgogICAgICA8bGFiZWwgY2xhc3M9ImZpZWxkIj7Yp9mE2KzZh9ipINin2YTZhdiz2KrZhNmF2KkgLyDYp9mE2YXZiNix2ZHYryAo2KfYrtiq2YrYp9ix2YopCiAgICAgICAgICA8aW5wdXQgaWQ9InBhcnR5IiBjbGFzcz0iZnVsbCIgbWF4bGVuZ3RoPSIxMDAiIGF1dG9jb21wbGV0ZT0ib2ZmIiB2YWx1ZT0iIj4KICAgICAgICA8L2xhYmVsPgogICAgICA8bGFiZWwgY2xhc3M9ImZpZWxkIj7ZhdmGINi52YfYr9ipICjYp9iu2KrZitin2LHZiik8c2VsZWN0IGlkPSJmb3JlbWFuIiBjbGFzcz0iZnVsbCI+PG9wdGlvbiB2YWx1ZT0iIj7igJQ8L29wdGlvbj48L3NlbGVjdD48L2xhYmVsPgogICAgICA8YnV0dG9uIGNsYXNzPSJidG4iIGlkPSJzYXZlIj7YrdmB2Lg8L2J1dHRvbj48ZGl2IGlkPSJtc2ciIGNsYXNzPSJtc2ciPjwvZGl2PgogICAgICA8ZGl2IGNsYXNzPSJub3RlIG1zZyI+2YTYpyDZitmF2YPZhiDYqti52K/ZitmEINin2YTZgtmK2K8g2KPZiCDYrdiw2YHZhyDYqNi52K8g2KfZhNit2YHYuC48L2Rpdj4=', 'base64').toString('utf8');
  const ORIENT_JPEG = '/9j/4QAiRXhpZgAASUkqAAgAAAABABIBAwABAAAABgAAAAAAAAD/4AAQSkZJRgABAgAAAQABAAD//gAQTGF2YzYwLjMxLjEwMgD/2wBDAAgEBAQEBAUFBQUFBQYGBgYGBgYGBgYGBgYHBwcICAgHBwcGBgcHCAgICAkJCQgICAgJCQoKCgwMCwsODg4RERT/xABNAAEBAAAAAAAAAAAAAAAAAAAABgEBAQEAAAAAAAAAAAAAAAAAAAYHEAEAAAAAAAAAAAAAAAAAAAAAEQEAAAAAAAAAAAAAAAAAAAAA/8AAEQgAEAAgAwEiAAIRAAMRAP/aAAwDAQACEQMRAD8AiwEo38AB/9k=';
  await send('Page.addScriptToEvaluateOnNewDocument', { source: `(() => {
    window.__receiptErrors = [];
    window.addEventListener('error', ev => window.__receiptErrors.push(String(ev.message || 'error')));
    const orig = console.error;
    console.error = function () {
      try { window.__receiptErrors.push(Array.prototype.map.call(arguments, String).join(' ')); } catch (e) {}
      return orig.apply(this, arguments);
    };
    window.__receiptPick = function (b64, type) {
      const input = document.querySelector('#receipt-file');
      if (!input) return false;
      const bin = atob(b64);
      const bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      const file = new File([bytes], 'receipt.bin', { type: type || 'image/jpeg' });
      const transfer = new DataTransfer();
      transfer.items.add(file);
      input.files = transfer.files;
      input.dispatchEvent(new Event('change', { bubbles: true }));
      return true;
    };
  })();` });
  await ev(`(async () => {
    try { if (typeof db !== 'undefined' && db && db.close) db.close(); } catch (e) {}
    await new Promise(ok => {
      const req = indexedDB.deleteDatabase('aj-p0');
      req.onsuccess = () => ok(1);
      req.onerror = () => ok(0);
      req.onblocked = () => ok(0);
    });
    return true;
  })()`);
  await go(BASE + 'index.html?role=owner&fresh=receipt-off#entry');
  await ev(`dispatchEvent(new HashChangeEvent('hashchange'))`);
  await sleep(250);
  const gateOffHtml = await ev(`(document.querySelector('#main') && document.querySelector('#main').innerHTML) || ''`);
  if (gateOffHtml !== GATE_OFF_ENTRY) console.log('gate-off html lengths ' + String(gateOffHtml || '').length + ' ' + GATE_OFF_ENTRY.length);
  check('gate off: owner entry HTML matches the form without a photo card', gateOffHtml === GATE_OFF_ENTRY);
  check('gate off: no file input', await ev(`!document.querySelector('input[type=file]')`));
  const phReady = await ev(`(async () => { const list = await indexedDB.databases(); return (list || []).map(d => d && d.name).filter(n => n && String(n).indexOf('aj-ph-') === 0); })()`);
  check('gate off: no aj-ph database after ready', Array.isArray(phReady) && phReady.length === 0);
  const savedOff = await ev(`(async () => {
    const before = (get(K.entries, []) || []).length;
    const amt = document.querySelector('#amt');
    if (amt) amt.value = '1000';
    document.querySelector('#save').click();
    for (let i = 0; i < 20; i++) {
      if ((get(K.entries, []) || []).length > before) break;
      await new Promise(r => setTimeout(r, 50));
    }
    const list = await indexedDB.databases();
    return { saved: (get(K.entries, []) || []).length > before, ph: (list || []).map(d => d && d.name).filter(n => n && String(n).indexOf('aj-ph-') === 0) };
  })()`);
  check('gate off: save does not open aj-ph', !!(savedOff && savedOff.saved && savedOff.ph.length === 0));
  const loggedOff = await ev(`(async () => {
    await set(K.outbox, []);
    await set(K.statusPending, []);
    window.__dialogs = 0;
    window.alert = function () { window.__dialogs += 1; };
    window.confirm = function () { window.__dialogs += 1; return false; };
    window.__deleted = [];
    const orig = indexedDB.deleteDatabase.bind(indexedDB);
    indexedDB.deleteDatabase = function (name) { window.__deleted.push(String(name)); return orig(name); };
    document.querySelector('#logout').click();
    for (let i = 0; i < 40; i++) {
      const login = document.querySelector('#login');
      if (login && login.hidden === false) break;
      await new Promise(r => setTimeout(r, 100));
    }
    const list = await indexedDB.databases();
    const login = document.querySelector('#login');
    return {
      login: !!(login && login.hidden === false),
      sheet: !!document.querySelector('#confirm-dialog'),
      deleted: (window.__deleted || []).filter(n => n.indexOf('aj-ph-') === 0),
      dialogs: window.__dialogs || 0,
      ph: (list || []).map(d => d && d.name).filter(n => n && String(n).indexOf('aj-ph-') === 0),
    };
  })()`);
  check('gate off: logout with an empty outbox reaches login and opens no sheet', !!(loggedOff && loggedOff.login && !loggedOff.sheet && loggedOff.dialogs === 0));
  check('gate off: logout does not call deleteDatabase for aj-ph', !!(loggedOff && loggedOff.deleted.length === 0 && loggedOff.ph.length === 0));
  const gateOffErrors = await ev(`window.__receiptErrors || []`);
  console.log('receipt gate-off console errors: ' + JSON.stringify(gateOffErrors));
  check('gate off: no new console error on #entry', Array.isArray(gateOffErrors) && gateOffErrors.length === 0);
  await send('Page.addScriptToEvaluateOnNewDocument', { source: `(() => {
    try {
      if (new URLSearchParams(location.search).get('receipts') !== '1') return;
      let current;
      Object.defineProperty(window, 'ReceiptPhoto', {
        configurable: true,
        enumerable: true,
        get() { return current; },
        set(api) {
          if (api && typeof api.setForTest === 'function') api.setForTest(true);
          current = api;
        },
      });
    } catch (e) {}
  })();` });
  await go(BASE + 'index.html?role=owner&receipts=1#entry');
  await ev(`dispatchEvent(new HashChangeEvent('hashchange'))`);
  await sleep(250);
  const inputInfo = await ev(`(() => { const input = document.querySelector('#receipt-file'); if (!input) return null; return { accept: input.getAttribute('accept'), capture: input.hasAttribute('capture') }; })()`);
  check('gate on: file input accepts images and has no capture attribute', !!(inputInfo && inputInfo.accept === 'image/*' && inputInfo.capture === false));
  const preview = await ev(`(async () => {
    const canvas = document.createElement('canvas');
    canvas.width = 16; canvas.height = 12;
    const g = canvas.getContext('2d');
    g.fillStyle = '#48a';
    g.fillRect(0, 0, 16, 12);
    const blob = await new Promise(ok => canvas.toBlob(ok, 'image/jpeg', 0.8));
    const buf = new Uint8Array(await blob.arrayBuffer());
    let bin = '';
    for (let i = 0; i < buf.length; i++) bin += String.fromCharCode(buf[i]);
    window.__receiptPick(btoa(bin), 'image/jpeg');
    for (let i = 0; i < 40; i++) {
      const img = document.querySelector('#receipt-card img');
      if (img && String(img.getAttribute('src') || '').indexOf('data:image/jpeg') === 0) {
        const card = document.querySelector('#receipt-card').innerText || '';
        return { src: true, remove: card.indexOf('حذف') >= 0, size: card.indexOf('ك.ب') >= 0, title: card.indexOf('صورة الفاتورة (اختياري)') >= 0 };
      }
      await new Promise(r => setTimeout(r, 100));
    }
    return { src: false };
  })()`);
  check('gate on: a synthetic JPEG shows a data URL, حذف, and no size', !!(preview && preview.src && preview.remove && preview.title && !preview.size));
  const removed = await ev(`(() => { const btn = document.querySelector('#receipt-remove'); if (btn) btn.click(); return !document.querySelector('#receipt-card img'); })()`);
  check('gate on: حذف drops the thumbnail', removed === true);
  const big = await ev(`(async () => {
    const canvas = document.createElement('canvas');
    canvas.width = 4000; canvas.height = 3000;
    const g = canvas.getContext('2d');
    const pixels = g.createImageData(4000, 3000);
    for (let i = 0; i < pixels.data.length; i += 16) {
      pixels.data[i] = i % 256; pixels.data[i + 1] = (i * 3) % 256; pixels.data[i + 2] = (i * 7) % 256; pixels.data[i + 3] = 255;
    }
    g.putImageData(pixels, 0, 0);
    const blob = await new Promise(ok => canvas.toBlob(ok, 'image/png'));
    const result = await ReceiptPhoto.compress(blob);
    return result.ok ? result.bytes.length : -1;
  })()`);
  console.log('synthetic 4000x3000 compressed bytes: ' + big);
  check('gate on: a 4000x3000 noise canvas compresses to at most 700000 bytes', typeof big === 'number' && big > 0 && big <= 700000);
  const badType = await ev(`(async () => {
    const before = (get(K.entries, []) || []).length;
    window.__receiptPick(btoa(String.fromCharCode(0, 1, 2, 3, 4)), 'image/jpeg');
    let shown = false;
    for (let i = 0; i < 30; i++) {
      const msg = (document.querySelector('#msg') && document.querySelector('#msg').innerText) || '';
      if (msg.indexOf('صيغة الصورة غير مدعومة. صوّرها مرة ثانية') >= 0) { shown = true; break; }
      await new Promise(r => setTimeout(r, 100));
    }
    const amt = document.querySelector('#amt');
    if (amt) amt.value = '1500';
    document.querySelector('#save').click();
    for (let i = 0; i < 20; i++) {
      if ((get(K.entries, []) || []).length > before) break;
      await new Promise(r => setTimeout(r, 50));
    }
    const msg = (document.querySelector('#msg') && document.querySelector('#msg').innerText) || '';
    return { shown, saved: (get(K.entries, []) || []).length > before, still: msg.indexOf('صيغة الصورة غير مدعومة. صوّرها مرة ثانية') >= 0, wait: msg.indexOf('الصورة تنتظر إرسال القيد') >= 0 };
  })()`);
  check('gate on: an undecodable file still saves and shows the type message', !!(badType && badType.shown && badType.saved && badType.still && !badType.wait));
  const tooBig = await ev(`(async () => {
    const orig = HTMLCanvasElement.prototype.toBlob;
    HTMLCanvasElement.prototype.toBlob = function (cb) { cb(new Blob([new Uint8Array(700001)], { type: 'image/jpeg' })); };
    const before = (get(K.entries, []) || []).length;
    const canvas = document.createElement('canvas');
    canvas.width = 8; canvas.height = 8;
    canvas.getContext('2d').fillRect(0, 0, 8, 8);
    const blob = await new Promise(ok => orig.call(canvas, ok, 'image/jpeg', 0.8));
    const buf = new Uint8Array(await blob.arrayBuffer());
    let bin = '';
    for (let i = 0; i < buf.length; i++) bin += String.fromCharCode(buf[i]);
    window.__receiptPick(btoa(bin), 'image/jpeg');
    let shown = false;
    for (let i = 0; i < 30; i++) {
      const msg = (document.querySelector('#msg') && document.querySelector('#msg').innerText) || '';
      if (msg.indexOf('الصورة كبيرة حتى بعد الضغط') >= 0) { shown = true; break; }
      await new Promise(r => setTimeout(r, 100));
    }
    HTMLCanvasElement.prototype.toBlob = orig;
    const amt = document.querySelector('#amt');
    if (amt) amt.value = '1600';
    document.querySelector('#save').click();
    for (let i = 0; i < 20; i++) {
      if ((get(K.entries, []) || []).length > before) break;
      await new Promise(r => setTimeout(r, 50));
    }
    const msg = (document.querySelector('#msg') && document.querySelector('#msg').innerText) || '';
    return { shown, saved: (get(K.entries, []) || []).length > before, still: msg.indexOf('الصورة كبيرة حتى بعد الضغط') >= 0 };
  })()`);
  check('gate on: a still-too-large image still saves and shows the cap message', !!(tooBig && tooBig.shown && tooBig.saved && tooBig.still));
  const upright = await ev(`(async () => {
    const bin = atob(${JSON.stringify(ORIENT_JPEG)});
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    const blob = new Blob([bytes], { type: 'image/jpeg' });
    const result = await ReceiptPhoto.compress(blob);
    if (!result.ok) return { ok: false, reason: result.reason };
    const text = new TextDecoder('latin1').decode(result.bytes);
    return { ok: true, w: result.width, h: result.height, exif: text.indexOf('Exif') >= 0 };
  })()`);
  console.log('orientation fixture: ' + JSON.stringify(upright));
  check('gate on: an orientation-6 JPEG is upright once and the output has no EXIF', !!(upright && upright.ok && upright.w === 16 && upright.h === 32 && upright.exif === false));
  const png = await ev(`(async () => {
    const orig = HTMLCanvasElement.prototype.toBlob;
    HTMLCanvasElement.prototype.toBlob = function (cb) { cb(new Blob([new Uint8Array([1, 2, 3, 4])], { type: 'image/png' })); };
    const canvas = document.createElement('canvas');
    canvas.width = 8; canvas.height = 8;
    canvas.getContext('2d').fillRect(0, 0, 8, 8);
    const blob = await new Promise(ok => orig.call(canvas, ok, 'image/jpeg', 0.8));
    const buf = new Uint8Array(await blob.arrayBuffer());
    let bin = '';
    for (let i = 0; i < buf.length; i++) bin += String.fromCharCode(buf[i]);
    window.__receiptPick(btoa(bin), 'image/jpeg');
    let shown = false;
    for (let i = 0; i < 30; i++) {
      const msg = (document.querySelector('#msg') && document.querySelector('#msg').innerText) || '';
      if (msg.indexOf('صيغة الصورة غير مدعومة. صوّرها مرة ثانية') >= 0) { shown = true; break; }
      await new Promise(r => setTimeout(r, 100));
    }
    HTMLCanvasElement.prototype.toBlob = orig;
    return shown;
  })()`);
  check('gate on: a PNG encode is refused and shows the type message', png === true);
  const plainSave = await ev(`(async () => {
    location.hash = '#home';
    dispatchEvent(new HashChangeEvent('hashchange'));
    location.hash = '#entry';
    dispatchEvent(new HashChangeEvent('hashchange'));
    const btn = document.querySelector('#receipt-remove');
    if (btn) btn.click();
    const before = (get(K.entries, []) || []).map(e => e.id);
    const amt = document.querySelector('#amt');
    if (amt) amt.value = '1700';
    document.querySelector('#save').click();
    for (let i = 0; i < 20; i++) {
      if ((get(K.entries, []) || []).length > before.length) break;
      await new Promise(r => setTimeout(r, 50));
    }
    const ids = (get(K.entries, []) || []).map(e => e.id);
    const added = ids.filter(id => before.indexOf(id) < 0);
    const msg = document.querySelector('#msg');
    return { html: msg ? msg.innerHTML : '', out: added.length === 1 && (get(K.outbox, []) || []).indexOf(added[0]) >= 0 };
  })()`);
  check('gate on: حفظ with no photo keeps the saved pill and the outbox', plainSave && plainSave.html === '<span class="pill warn">✓ حُفظ على الهاتف · لم يُرسل بعد</span>' && plainSave.out === true);
  const thrownAttach = await ev(`(async () => {
    const canvas = document.createElement('canvas');
    canvas.width = 8; canvas.height = 8;
    canvas.getContext('2d').fillRect(0, 0, 8, 8);
    const blob = await new Promise(ok => canvas.toBlob(ok, 'image/jpeg', 0.8));
    const buf = new Uint8Array(await blob.arrayBuffer());
    let bin = '';
    for (let i = 0; i < buf.length; i++) bin += String.fromCharCode(buf[i]);
    window.__receiptPick(btoa(bin), 'image/jpeg');
    for (let i = 0; i < 30; i++) {
      if (document.querySelector('#receipt-card img')) break;
      await new Promise(r => setTimeout(r, 100));
    }
    const orig = ReceiptStore.attachLocal;
    ReceiptStore.attachLocal = function () { throw new Error('attach-boom'); };
    const before = (get(K.entries, []) || []).length;
    const amt = document.querySelector('#amt');
    if (amt) amt.value = '1750';
    document.querySelector('#save').click();
    await new Promise(r => setTimeout(r, 80));
    const text = (document.querySelector('#msg') && document.querySelector('#msg').innerText) || '';
    ReceiptStore.attachLocal = orig;
    return { saved: (get(K.entries, []) || []).length > before, boom: text.indexOf('attach-boom') >= 0, pill: text.indexOf('حُفظ على الهاتف') >= 0 };
  })()`);
  check('gate on: a throwing attachLocal still leaves the saved entry', !!(thrownAttach && thrownAttach.saved && thrownAttach.pill && !thrownAttach.boom));
  const idbFail = await ev(`(async () => {
    const orig = indexedDB.open.bind(indexedDB);
    indexedDB.open = function (name) {
      if (String(name).indexOf('aj-ph-') === 0) {
        const request = {};
        setTimeout(() => { if (request.onerror) request.onerror(); }, 0);
        return request;
      }
      return orig(name);
    };
    const canvas = document.createElement('canvas');
    canvas.width = 8; canvas.height = 8;
    canvas.getContext('2d').fillRect(0, 0, 8, 8);
    const blob = await new Promise(ok => canvas.toBlob(ok, 'image/jpeg', 0.8));
    const buf = new Uint8Array(await blob.arrayBuffer());
    let bin = '';
    for (let i = 0; i < buf.length; i++) bin += String.fromCharCode(buf[i]);
    window.__receiptPick(btoa(bin), 'image/jpeg');
    for (let i = 0; i < 30; i++) {
      if (document.querySelector('#receipt-card img')) break;
      await new Promise(r => setTimeout(r, 100));
    }
    const before = (get(K.entries, []) || []).length;
    const amt = document.querySelector('#amt');
    if (amt) amt.value = '1800';
    document.querySelector('#save').click();
    let text = '';
    for (let i = 0; i < 30; i++) {
      text = (document.querySelector('#msg') && document.querySelector('#msg').innerText) || '';
      if ((get(K.entries, []) || []).length > before && text.indexOf('تعذر حفظ الصورة على الهاتف') >= 0) break;
      await new Promise(r => setTimeout(r, 100));
    }
    indexedDB.open = orig;
    return { saved: (get(K.entries, []) || []).length > before, idb: text.indexOf('تعذر حفظ الصورة على الهاتف') >= 0, wait: text.indexOf('الصورة تنتظر إرسال القيد') >= 0 };
  })()`);
  check('gate on: an IndexedDB failure still saves and shows the phone message', !!(idbFail && idbFail.saved && idbFail.idb && !idbFail.wait));
  const kept = await ev(`(async () => {
    const canvas = document.createElement('canvas');
    canvas.width = 20; canvas.height = 14;
    const g = canvas.getContext('2d');
    g.fillStyle = '#c43';
    g.fillRect(0, 0, 20, 14);
    const blob = await new Promise(ok => canvas.toBlob(ok, 'image/jpeg', 0.8));
    const buf = new Uint8Array(await blob.arrayBuffer());
    let bin = '';
    for (let i = 0; i < buf.length; i++) bin += String.fromCharCode(buf[i]);
    window.__receiptPick(btoa(bin), 'image/jpeg');
    for (let i = 0; i < 30; i++) {
      if (document.querySelector('#receipt-card img')) break;
      await new Promise(r => setTimeout(r, 100));
    }
    const before = (get(K.entries, []) || []).length;
    const amt = document.querySelector('#amt');
    if (amt) amt.value = '1900';
    document.querySelector('#save').click();
    let text = '';
    for (let i = 0; i < 40; i++) {
      text = (document.querySelector('#msg') && document.querySelector('#msg').innerText) || '';
      if (text.indexOf('الصورة تنتظر إرسال القيد') >= 0) break;
      await new Promise(r => setTimeout(r, 100));
    }
    return { saved: (get(K.entries, []) || []).length > before, wait: text.indexOf('الصورة تنتظر إرسال القيد') >= 0, pill: text.indexOf('حُفظ على الهاتف') >= 0 };
  })()`);
  check('gate on: a kept photo shows the waiting pill next to the saved pill', !!(kept && kept.saved && kept.wait && kept.pill));
  const sheet = await ev(`(async () => {
    await set(K.outbox, []);
    await set(K.statusPending, []);
    await set(K.syncErrors, {});
    await set(K.slotLosers, {});
    await set(K.linkRefusals, {});
    await set(K.rejectedExportedIds, []);
    window.__dialogs = 0;
    window.alert = function () { window.__dialogs += 1; };
    window.confirm = function () { window.__dialogs += 1; return false; };
    document.querySelector('#logout').click();
    for (let i = 0; i < 30; i++) {
      if (document.querySelector('#receipt-logout-back')) break;
      await new Promise(r => setTimeout(r, 100));
    }
    const box = document.querySelector('#confirm-dialog');
    const text = box ? box.innerText : '';
    return {
      text12: text.indexOf('يوجد صور فواتير لم تُرسل. أرسلها أولاً ثم اخرج') >= 0,
      back: text.indexOf('رجوع') >= 0,
      dialogs: window.__dialogs || 0,
      signedIn: document.querySelector('#login').hidden === true,
      text,
    };
  })()`);
  console.log('receipt sheet: ' + JSON.stringify(sheet));
  check('gate on: an unsent photo opens the in-app sheet and no native dialog', !!(sheet && sheet.text12 && sheet.back && sheet.dialogs === 0 && sheet.signedIn));
  const receiptStay = await ev(`(() => {
    const back = document.querySelector('#receipt-logout-back');
    if (back) back.click();
    return { sheet: !!document.querySelector('#confirm-dialog'), signedIn: document.querySelector('#login').hidden === true };
  })()`);
  check('gate on: رجوع closes the sheet and the session stays', !!(receiptStay && !receiptStay.sheet && receiptStay.signedIn));
  const quotaNote = await ev(`(async () => {
    location.hash = '#entry';
    dispatchEvent(new HashChangeEvent('hashchange'));
    const estimate = async () => ({ quota: 100, usage: 0 });
    if (!navigator.storage) navigator.storage = {};
    navigator.storage.estimate = estimate;
    const canvas = document.createElement('canvas');
    canvas.width = 12; canvas.height = 12;
    canvas.getContext('2d').fillRect(0, 0, 12, 12);
    const blob = await new Promise(ok => canvas.toBlob(ok, 'image/jpeg', 0.8));
    const buf = new Uint8Array(await blob.arrayBuffer());
    let bin = '';
    for (let i = 0; i < buf.length; i++) bin += String.fromCharCode(buf[i]);
    window.__receiptPick(btoa(bin), 'image/jpeg');
    for (let i = 0; i < 30; i++) {
      if (document.querySelector('#receipt-card img')) break;
      await new Promise(r => setTimeout(r, 100));
    }
    const amt = document.querySelector('#amt');
    if (amt) amt.value = '2100';
    document.querySelector('#save').click();
    let text = '';
    for (let i = 0; i < 30; i++) {
      text = (document.querySelector('#msg') && document.querySelector('#msg').innerText) || '';
      if (text.indexOf('مساحة الهاتف قليلة. القيد ينحفظ بدون صورة') >= 0) break;
      await new Promise(r => setTimeout(r, 100));
    }
    return text.indexOf('مساحة الهاتف قليلة. القيد ينحفظ بدون صورة') >= 0;
  })()`);
  check('gate on: a low phone quota shows the quota message and keeps the entry', quotaNote === true);
  const syncNote = await ev(`(async () => {
    await new Promise((ok, no) => {
      const request = indexedDB.open('aj-ph-' + me().uid, 1);
      request.onsuccess = () => {
        const tx = request.result.transaction(['photos', 'state'], 'readwrite');
        tx.objectStore('photos').clear();
        tx.objectStore('state').clear();
        tx.oncomplete = () => ok(1);
        tx.onerror = () => no(tx.error);
      };
      request.onerror = () => no(request.error);
    });
    const bytes = new Uint8Array([3, 1, 4, 1, 5]);
    const sha = await ReceiptPhoto.sha256Hex(bytes);
    window.__commits = 0;
    await ReceiptStore.attachLocal({
      entryId: 'sync-photo', projectId: 'p-school', entryCreatedBy: me().uid,
      createdAtDevice: Date.now(), deviceId: (typeof deviceId === 'string' && deviceId) || 'dev-receipt',
    }, { bytes, width: 8, height: 8, sha256: sha }, { uid: me().uid, estimate: async () => ({ quota: 1e15, usage: 0 }) });
    set(K.syncErrors, { 'sync-photo': 'رُفض الإرسال' });
    location.hash = '#entry';
    await ReceiptStore.kick({
      uid: me().uid,
      sessionOpen: () => true,
      outbox: () => [],
      syncErrors: () => get(K.syncErrors, {}) || {},
      commit() { window.__commits += 1; return Promise.resolve(); },
      showNotice(kind) { if (window.showReceiptNotice) window.showReceiptNotice(kind); },
    });
    const text = (document.querySelector('#msg') && document.querySelector('#msg').innerText) || '';
    return { text: text.indexOf('لن تُرسل الصورة لأن القيد مرفوض') >= 0, commits: window.__commits };
  })()`);
  check('gate on: a refused entry shows the sync message and does not upload', !!(syncNote && syncNote.text && syncNote.commits === 0));
  const budgetNote = await ev(`(async () => {
    await new Promise((ok, no) => {
      const request = indexedDB.open('aj-ph-' + me().uid, 1);
      request.onsuccess = () => {
        const tx = request.result.transaction(['photos', 'state'], 'readwrite');
        tx.objectStore('photos').clear();
        tx.objectStore('state').clear();
        tx.oncomplete = () => ok(1);
        tx.onerror = () => no(tx.error);
      };
      request.onerror = () => no(request.error);
    });
    const bytes = new Uint8Array([8, 6, 7, 5]);
    const sha = await ReceiptPhoto.sha256Hex(bytes);
    window.__commits = 0;
    await ReceiptStore.attachLocal({
      entryId: 'budget-photo', projectId: 'p-school', entryCreatedBy: me().uid,
      createdAtDevice: Date.now(), deviceId: (typeof deviceId === 'string' && deviceId) || 'dev-receipt',
    }, { bytes, width: 8, height: 8, sha256: sha }, { uid: me().uid, estimate: async () => ({ quota: 1e15, usage: 0 }) });
    location.hash = '#entry';
    await ReceiptStore.kick({
      uid: me().uid,
      sessionOpen: () => true,
      outbox: () => [],
      syncErrors: () => ({}),
      readUsage: async () => ({ bytes: 700000000 }),
      commit() { window.__commits += 1; return Promise.resolve(); },
      showNotice(kind) { if (window.showReceiptNotice) window.showReceiptNotice(kind); },
    });
    const text = (document.querySelector('#msg') && document.querySelector('#msg').innerText) || '';
    return { text: text.indexOf('مساحة الصور امتلأت. القيد ينحفظ بدون صورة') >= 0, commits: window.__commits };
  })()`);
  check('gate on: a full photo budget shows the budget message and does not upload', !!(budgetNote && budgetNote.text && budgetNote.commits === 0));
  const refusedOut = await ev(`(async () => {
    await new Promise((ok, no) => {
      const request = indexedDB.open('aj-ph-' + me().uid, 1);
      request.onsuccess = () => {
        const tx = request.result.transaction('photos', 'readwrite');
        const store = tx.objectStore('photos');
        const all = store.getAll();
        all.onsuccess = () => {
          (all.result || []).forEach(row => {
            if (row && row.status !== 'refused' && row.status !== 'budget') store.delete(row.entryId);
          });
        };
        tx.oncomplete = () => ok(1);
        tx.onerror = () => no(tx.error);
      };
      request.onerror = () => no(request.error);
    });
    await set(K.outbox, []);
    await set(K.statusPending, []);
    set(K.syncErrors, {});
    window.__dialogs = 0;
    window.alert = function () { window.__dialogs += 1; };
    window.confirm = function () { window.__dialogs += 1; return false; };
    document.querySelector('#logout').click();
    for (let i = 0; i < 40; i++) {
      const login = document.querySelector('#login');
      if (login && login.hidden === false) break;
      await new Promise(r => setTimeout(r, 100));
    }
    const login = document.querySelector('#login');
    return { login: !!(login && login.hidden === false), sheet: !!document.querySelector('#receipt-logout-back'), dialogs: window.__dialogs || 0 };
  })()`);
  check('gate on: a refused photo does not block logout', !!(refusedOut && refusedOut.login && !refusedOut.sheet && refusedOut.dialogs === 0));
  await go(BASE + 'index.html?role=owner&receipts=1#entry');
  await ev(`dispatchEvent(new HashChangeEvent('hashchange'))`);
  await sleep(250);
  const cleanOut = await ev(`(async () => {
    await set(K.outbox, []);
    await set(K.statusPending, []);
    window.__dialogs = 0;
    window.alert = function () { window.__dialogs += 1; };
    window.confirm = function () { window.__dialogs += 1; return false; };
    document.querySelector('#logout').click();
    for (let i = 0; i < 40; i++) {
      const login = document.querySelector('#login');
      if (login && login.hidden === false) break;
      await new Promise(r => setTimeout(r, 100));
    }
    const login = document.querySelector('#login');
    return { login: !!(login && login.hidden === false), sheet: !!document.querySelector('#confirm-dialog'), dialogs: window.__dialogs || 0 };
  })()`);
  check('gate on: logout with no photos reaches login and opens no sheet', !!(cleanOut && cleanOut.login && !cleanOut.sheet && cleanOut.dialogs === 0));
  await go(BASE + 'index.html?role=owner&receipts=1#entry');
  await ev(`dispatchEvent(new HashChangeEvent('hashchange'))`);
  await sleep(200);
  const five = await ev(`(async () => {
    const kinds = ['noise', 'blocks', 'gradient', 'white', 'busy'];
    const sizes = [];
    for (const kind of kinds) {
      const canvas = document.createElement('canvas');
      canvas.width = 1800; canvas.height = 1200;
      const g = canvas.getContext('2d');
      if (kind === 'noise') {
        const pixels = g.createImageData(1800, 1200);
        for (let i = 0; i < pixels.data.length; i += 16) {
          pixels.data[i] = (i * 17) % 256; pixels.data[i + 1] = (i * 3) % 256; pixels.data[i + 2] = (i * 9) % 256; pixels.data[i + 3] = 255;
        }
        g.putImageData(pixels, 0, 0);
      } else if (kind === 'blocks') {
        for (let y = 0; y < 8; y++) for (let x = 0; x < 8; x++) {
          g.fillStyle = (x + y) % 2 ? '#246' : '#ccc';
          g.fillRect(x * 225, y * 150, 225, 150);
        }
      } else if (kind === 'gradient') {
        const grd = g.createLinearGradient(0, 0, 1800, 1200);
        grd.addColorStop(0, '#fff'); grd.addColorStop(1, '#123');
        g.fillStyle = grd; g.fillRect(0, 0, 1800, 1200);
      } else if (kind === 'white') {
        g.fillStyle = '#fff'; g.fillRect(0, 0, 1800, 1200);
        g.fillStyle = '#222'; g.fillRect(12, 12, 30, 16);
      } else {
        g.fillStyle = '#fff'; g.fillRect(0, 0, 1800, 1200);
        for (let i = 0; i < 500; i++) {
          g.fillStyle = i % 2 ? '#000' : '#ddd';
          g.fillRect((i * 13) % 1800, (i * 7) % 1200, 2, 2);
        }
      }
      const blob = await new Promise(ok => canvas.toBlob(ok, 'image/png'));
      const result = await ReceiptPhoto.compress(blob);
      sizes.push(result.ok ? result.bytes.length : -1);
    }
    return sizes;
  })()`);
  console.log('synthetic receipt-like compress bytes: ' + JSON.stringify(five));
  check('gate on: five synthetic receipt-like canvases each compress to at most 700000 bytes', Array.isArray(five) && five.length === 5 && five.every(n => n > 0 && n <= 700000));
  await go(BASE + 'index.html?role=owner#project/p-school');
  await ev(`dispatchEvent(new HashChangeEvent('hashchange'))`);
  await sleep(200);
  const gateOff = await ev(`(async () => {
    const html = () => (document.querySelector('#main') && document.querySelector('#main').innerHTML) || '';
    const visibleId = () => {
      const link = document.querySelector('#main a.entry-open');
      const href = link ? (link.getAttribute('href') || '') : '';
      const parts = href.split('/');
      return parts[parts.length - 1] || '';
    };
    ReceiptPhoto.setForTest(false);
    ReceiptPhoto.setPhotoIds([]);
    location.hash = '#project/p-school';
    render();
    const markId = visibleId();
    const projectOff = html();
    location.hash = '#entries/p-school';
    render();
    const listOff = html();
    ReceiptPhoto.setForTest(true);
    ReceiptPhoto.setPhotoIds([markId]);
    location.hash = '#project/p-school';
    render();
    const projectOn = html();
    location.hash = '#entries/p-school';
    render();
    const listOn = html();
    ReceiptPhoto.setPhotoIds([]);
    location.hash = '#project/p-school';
    render();
    const projectNone = html();
    location.hash = '#entries/p-school';
    render();
    const listNone = html();
    ReceiptPhoto.setForTest(false);
    location.hash = '#project/p-school';
    render();
    const projectBack = html();
    location.hash = '#entries/p-school';
    render();
    const listBack = html();
    location.hash = '#detail/' + markId;
    render();
    const detailOff = html();
    ReceiptPhoto.setForTest(true);
    render();
    const detailOn = html();
    ReceiptPhoto.setForTest(false);
    render();
    const detailBack = html();
    location.hash = '#project/p-school';
    render();
    document.querySelector('#manage-project').click();
    document.querySelector('#choose-delete').click();
    const sheetOff = document.querySelector('#confirm-dialog').innerHTML;
    document.querySelector('#confirm-no').click();
    ReceiptPhoto.setForTest(true);
    document.querySelector('#manage-project').click();
    document.querySelector('#choose-delete').click();
    const sheetOn = document.querySelector('#confirm-dialog').innerHTML;
    document.querySelector('#confirm-no').click();
    ReceiptPhoto.setForTest(false);
    let reads = 0;
    await ReceiptStore.pullMeta({ uid: me().uid, role: 'owner', active: true }, {
      uid: me().uid,
      read() { reads += 1; return []; },
    });
    const src = await (await fetch('firebase-client.js')).text();
    const lists = projectOff === projectBack && listOff === listBack && projectOff === projectNone && listOff === listNone && projectOff.indexOf('receipt-clip') < 0 && listOff.indexOf('receipt-clip') < 0 && projectOn.indexOf('receipt-clip') >= 0 && listOn.indexOf('receipt-clip') >= 0;
    return {
      lists,
      detail: detailOff === detailBack && detailOff.indexOf('receipt-detail') < 0 && detailOn.indexOf('id="receipt-detail"') >= 0,
      sheet: sheetOff === sheetOn && sheetOff.indexOf('تبقّت صور فواتير') < 0,
      pull: reads === 0 && src.indexOf("receiptsOn ? await listIds('receiptMeta')") >= 0 && src.indexOf("listIds('receiptPhotos')") < 0,
    };
  })()`);
  check('gate off: both list renderers equal this main', !!(gateOff && gateOff.lists));
  check('gate off: detail equals this main', !!(gateOff && gateOff.detail));
  check('gate off: the project-delete sheet equals this main', !!(gateOff && gateOff.sheet));
  check('gate off: a pull and a deleteProject issue no receiptMeta request', !!(gateOff && gateOff.pull));
  await go(BASE + 'index.html?role=owner&receipts=1#project/p-school');
  await ev(`dispatchEvent(new HashChangeEvent('hashchange'))`);
  await sleep(200);
  const gateOn = await ev(`(async () => {
    const uid = me().uid;
    async function clearPhotos() {
      await new Promise((ok, no) => {
        const request = indexedDB.open('aj-ph-' + uid, 1);
        request.onupgradeneeded = () => {
          const db = request.result;
          if (!db.objectStoreNames.contains('photos')) db.createObjectStore('photos', { keyPath: 'entryId' });
          if (!db.objectStoreNames.contains('state')) db.createObjectStore('state');
        };
        request.onsuccess = () => {
          const tx = request.result.transaction(['photos', 'state'], 'readwrite');
          tx.objectStore('photos').clear();
          tx.objectStore('state').clear();
          tx.oncomplete = () => { request.result.close(); ok(1); };
          tx.onerror = () => no(tx.error);
        };
        request.onerror = () => no(request.error);
      });
      await ReceiptStore.warm({ uid });
    }
    async function attach(id) {
      const bytes = new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8]);
      const sha = await ReceiptPhoto.sha256Hex(bytes);
      return ReceiptStore.attachLocal({
        entryId: id, projectId: 'p-school', entryCreatedBy: 'u-ameer', createdAtDevice: Date.now(), deviceId: 'seed',
      }, { bytes, width: 8, height: 8, sha256: sha }, { uid });
    }
    async function putRow(row) {
      await new Promise((ok, no) => {
        const request = indexedDB.open('aj-ph-' + uid, 1);
        request.onsuccess = () => {
          const tx = request.result.transaction('photos', 'readwrite');
          tx.objectStore('photos').put(row);
          tx.oncomplete = () => { request.result.close(); ok(1); };
          tx.onerror = () => no(tx.error);
        };
        request.onerror = () => no(request.error);
      });
      await ReceiptStore.warm({ uid });
    }
    await clearPhotos();
    location.hash = '#project/p-school';
    render();
    const markLink = document.querySelector('#main a.entry-open');
    const markHref = markLink ? (markLink.getAttribute('href') || '') : '';
    const markId = markHref.split('/').pop();
    ReceiptPhoto.setPhotoIds([markId]);
    render();
    const projectClip = document.querySelector('#main').innerHTML.indexOf('receipt-clip') >= 0;
    location.hash = '#entries/p-school';
    render();
    const listClip = document.querySelector('#main').innerHTML.indexOf('receipt-clip') >= 0;
    ReceiptPhoto.setPhotoIds([]);
    location.hash = '#project/p-school';
    render();
    const projectBare = document.querySelector('#main').innerHTML.indexOf('receipt-clip') < 0;
    location.hash = '#entries/p-school';
    render();
    const listBare = document.querySelector('#main').innerHTML.indexOf('receipt-clip') < 0;
    const clip = projectClip && listClip && projectBare && listBare;
    await attach('seed-2');
    location.hash = '#detail/seed-2';
    render();
    const pendingHtml = document.querySelector('#app').innerHTML;
    const pending = pendingHtml.indexOf('data:image/jpeg;base64,') >= 0 && pendingHtml.indexOf('الصورة لم تُرسل') >= 0;
    const box = get(K.outbox, []).slice();
    box.push('seed-2');
    set(K.outbox, box);
    render();
    const held = document.querySelector('#app').innerHTML.indexOf('الصورة تنتظر إرسال القيد') >= 0;
    set(K.outbox, []);
    await attach('seed-1');
    await putRow({
      entryId: 'seed-1', projectId: 'p-school', entryCreatedBy: 'u-ameer', createdBy: 'u-ameer',
      createdAtDevice: Date.now(), deviceId: 'seed', width: 8, height: 8, sha256: 'ab'.repeat(32),
      status: 'refused', bytes: new Uint8Array([4, 5, 6, 7]), mime: 'image/jpeg',
    });
    location.hash = '#detail/seed-1';
    render();
    const refusedHtml = document.querySelector('#app').innerHTML;
    const refused = refusedHtml.indexOf('رُفض إرسال الصورة') >= 0 && refusedHtml.indexOf('حفظ الصورة على الهاتف') >= 0;
    const save = document.querySelector('#receipt-detail a[download]');
    const saveOk = !!(save && save.getAttribute('download') === 'seed-1.jpg' && (save.getAttribute('href') || '').indexOf('data:image/jpeg;base64,') === 0);
    await putRow({
      entryId: 'seed-7', projectId: 'p-market', entryCreatedBy: 'u-ameer', createdBy: 'u-ameer',
      createdAtDevice: 1, deviceId: 'seed', width: 8, height: 8, sha256: 'ab'.repeat(32),
      status: 'sent', mime: 'image/jpeg',
    });
    location.hash = '#detail/seed-7';
    render();
    const realLoad = ensureFirebase;
    ensureFirebase = () => Promise.reject(new Error('miss'));
    document.querySelector('#receipt-view').click();
    let failed = false;
    for (let i = 0; i < 20; i++) {
      failed = document.querySelector('#app').innerHTML.indexOf('تعذر تحميل الصورة. حاول لاحقاً') >= 0;
      if (failed) break;
      await new Promise(r => setTimeout(r, 25));
    }
    ensureFirebase = () => Promise.resolve({ readReceiptPhoto: async () => new Uint8Array([9, 8, 7, 6]) });
    document.querySelector('#receipt-view').click();
    let shown = false;
    for (let i = 0; i < 20; i++) {
      const img = document.querySelector('#receipt-detail img');
      shown = !!(img && (img.getAttribute('src') || '').indexOf('data:image/jpeg;base64,') === 0);
      if (shown) break;
      await new Promise(r => setTimeout(r, 25));
    }
    ensureFirebase = realLoad;
    await putRow({
      entryId: 'seed-4', projectId: 'p-school', entryCreatedBy: 'u-ahmed', createdBy: 'u-ameer',
      createdAtDevice: 1, deviceId: 'seed', width: 8, height: 8, sha256: 'ab'.repeat(32),
      status: 'sent', mime: 'image/jpeg',
    });
    location.hash = '#detail/rev_seed-4';
    render();
    const revHtml = document.querySelector('#app').innerHTML;
    const reversal = revHtml.indexOf('صورة الفاتورة على القيد الأصلي') >= 0 && revHtml.indexOf('إضافة صورة فاتورة') < 0;
    location.hash = '#detail/seed-9';
    render();
    const later = document.querySelector('#receipt-later');
    const inputOk = !!(later && later.getAttribute('accept') === 'image/*' && !later.hasAttribute('capture') && !later.multiple);
    async function failWith(compress, attachLocal, needle) {
      state.receiptDetailNote = '';
      render();
      const input = document.querySelector('#receipt-later');
      const realCompress = ReceiptPhoto.compress;
      const realAttach = ReceiptStore.attachLocal;
      ReceiptPhoto.compress = compress;
      if (attachLocal) ReceiptStore.attachLocal = attachLocal;
      const file = new File([new Uint8Array([1, 2, 3])], 'a.png', { type: 'image/png' });
      const transfer = new DataTransfer();
      transfer.items.add(file);
      input.files = transfer.files;
      input.dispatchEvent(new Event('change', { bubbles: true }));
      let text = '';
      for (let i = 0; i < 20; i++) {
        text = document.querySelector('#app').innerText || '';
        if (text.indexOf(needle) >= 0) break;
        await new Promise(r => setTimeout(r, 25));
      }
      ReceiptPhoto.compress = realCompress;
      ReceiptStore.attachLocal = realAttach;
      return text;
    }
    const capText = await failWith(async () => ({ ok: false, reason: 'cap' }), null, 'الصورة كبيرة حتى بعد الضغط');
    const typeText = await failWith(async () => { throw new Error('bad'); }, null, 'صيغة الصورة غير مدعومة. صوّرها مرة ثانية');
    const quotaText = await failWith(async () => ({ ok: true, bytes: new Uint8Array([1]), width: 1, height: 1, sha256: 'ab'.repeat(32) }), async () => 'quota', 'مساحة الهاتف قليلة. القيد ينحفظ بدون صورة');
    const idbText = await failWith(async () => ({ ok: true, bytes: new Uint8Array([1]), width: 1, height: 1, sha256: 'ab'.repeat(32) }), async () => 'idb', 'تعذر حفظ الصورة على الهاتف');
    return {
      clip,
      pending, held, refused, saveOk, failed, shown, reversal, inputOk,
      cap: capText.indexOf('الصورة كبيرة حتى بعد الضغط') >= 0,
      type: typeText.indexOf('صيغة الصورة غير مدعومة. صوّرها مرة ثانية') >= 0,
      quota: quotaText.indexOf('مساحة الهاتف قليلة. القيد ينحفظ بدون صورة') >= 0,
      idb: idbText.indexOf('تعذر حفظ الصورة على الهاتف') >= 0,
    };
  })()`);
  check('gate on: 📎 on entryRow and on entryListRow when a photo exists, and on neither when it does not', !!(gateOn && gateOn.clip));
  check('gate on: pending detail is a data: preview plus 6a', !!(gateOn && gateOn.pending));
  check('gate on: a held entry shows 6b', !!(gateOn && gateOn.held));
  check('gate on: refused detail shows 6d and 12b', !!(gateOn && gateOn.refused));
  check('gate on: a failed read shows 9b', !!(gateOn && gateOn.failed));
  check('gate on: «عرض الصورة» then shows data:image/jpeg', !!(gateOn && gateOn.shown));
  check('gate on: a reversal shows 10 and does not show 11a', !!(gateOn && gateOn.reversal));
  check('gate on: the attach-later input has accept="image/*" and no capture', !!(gateOn && gateOn.inputOk));
  check('gate on: the 12b anchor has download="<entryId>.jpg" and a data:image/jpeg href', !!(gateOn && gateOn.saveOk));
  check('gate on: attach-later shows 7b, 7a, 8a, and 8b for cap, bad type, quota, and IndexedDB', !!(gateOn && gateOn.cap && gateOn.type && gateOn.quota && gateOn.idb));
  const logoutPair = await ev(`(async () => {
    const uid = me().uid;
    async function clearPhotos() {
      await new Promise((ok, no) => {
        const request = indexedDB.open('aj-ph-' + uid, 1);
        request.onsuccess = () => {
          const tx = request.result.transaction(['photos', 'state'], 'readwrite');
          tx.objectStore('photos').clear();
          tx.objectStore('state').clear();
          tx.oncomplete = () => { request.result.close(); ok(1); };
          tx.onerror = () => no(tx.error);
        };
        request.onerror = () => no(request.error);
      });
      await ReceiptStore.warm({ uid });
    }
    await clearPhotos();
    const bytes = new Uint8Array([1, 2, 3, 4]);
    const sha = await ReceiptPhoto.sha256Hex(bytes);
    await ReceiptStore.attachLocal({
      entryId: 'seed-2', projectId: 'p-school', entryCreatedBy: 'u-ameer', createdAtDevice: Date.now(), deviceId: 'seed',
    }, { bytes, width: 8, height: 8, sha256: sha }, { uid });
    location.hash = '#home';
    render();
    document.querySelector('#logout').click();
    let blocked = false;
    for (let i = 0; i < 30; i++) {
      const title = document.querySelector('#receipt-logout-title');
      if (title && title.textContent.indexOf('يوجد صور فواتير لم تُرسل. أرسلها أولاً ثم اخرج') >= 0) { blocked = true; break; }
      await new Promise(r => setTimeout(r, 50));
    }
    const back = document.querySelector('#receipt-logout-back');
    if (back) back.click();
    await clearPhotos();
    await new Promise((ok, no) => {
      const request = indexedDB.open('aj-ph-' + uid, 1);
      request.onsuccess = () => {
        const tx = request.result.transaction('photos', 'readwrite');
        tx.objectStore('photos').put({
          entryId: 'seed-3', projectId: 'p-school', entryCreatedBy: 'u-ameer', createdBy: 'u-ameer',
          createdAtDevice: Date.now(), deviceId: 'seed', width: 8, height: 8, sha256: 'ab'.repeat(32),
          status: 'refused', bytes: new Uint8Array([8, 7, 6, 5]), mime: 'image/jpeg',
        });
        tx.oncomplete = () => { request.result.close(); ok(1); };
        tx.onerror = () => no(tx.error);
      };
      request.onerror = () => no(request.error);
    });
    await ReceiptStore.warm({ uid });
    document.querySelector('#logout').click();
    let login = false;
    for (let i = 0; i < 40; i++) {
      const box = document.querySelector('#login');
      if (box && box.hidden === false) { login = true; break; }
      await new Promise(r => setTimeout(r, 50));
    }
    const names = (await indexedDB.databases()).map(row => row.name);
    return { blocked, login, kept: names.indexOf('aj-ph-' + uid) >= 0, sheet: !!document.querySelector('#confirm-dialog') };
  })()`);
  check('gate on: M10 still shows 12a for a queued photo, and a refused-only phone does not open that sheet', !!(logoutPair && logoutPair.blocked && logoutPair.login && !logoutPair.sheet));
  await go(BASE + 'index.html?role=owner&receipts=1&s4=keep#detail/seed-3');
  await ev(`dispatchEvent(new HashChangeEvent('hashchange'))`);
  await sleep(300);
  const released = await ev(`(async () => {
    try {
      let uid = '';
      for (let i = 0; i < 40 && !uid; i++) {
        const user = me();
        uid = user && user.uid || '';
        if (!uid) await new Promise(r => setTimeout(r, 50));
      }
      if (!uid) return { error: 'no user' };
      await ReceiptStore.warm({ uid });
      location.hash = '#detail/seed-3';
      render();
      let offered = false;
      let shown = false;
      for (let i = 0; i < 30; i++) {
        shown = (document.querySelector('#main').innerHTML || '').indexOf('حفظ الصورة على الهاتف') >= 0;
        const row = ReceiptStore.knownRow('seed-3');
        offered = !!(row && row.saveOffered === true);
        if (shown && offered) break;
        await new Promise(r => setTimeout(r, 50));
      }
      document.querySelector('#logout').click();
      let login = false;
      for (let i = 0; i < 40; i++) {
        const box = document.querySelector('#login');
        if (box && box.hidden === false) { login = true; break; }
        await new Promise(r => setTimeout(r, 50));
      }
      const names = (await indexedDB.databases()).map(row => row.name);
      return { shown, offered, login, gone: names.indexOf('aj-ph-' + uid) < 0 };
    } catch (e) {
      return { error: String(e && e.message || e) };
    }
  })()`);
  check('gate on: a normal logout keeps aj-ph-<uid> until the refused detail has shown 12b, and the next normal logout deletes it', !!(logoutPair && logoutPair.kept && released && released.shown && released.offered && released.login && released.gone));
  await go(`${BASE}index.html?role=owner#project/p-school`);
  await ev(`dispatchEvent(new HashChangeEvent('hashchange'))`);
  await sleep(300);
  const signedRows = await ev(`(async () => {
    const minus = '\\u2212';
    function textOf(node) { return node && node.textContent ? node.textContent.trim() : ''; }
    function entryAmount(description) {
      const row = [...document.querySelectorAll('#main .entry')].find(el => (el.textContent || '').includes(description));
      return textOf(row && row.querySelector('a.entry-open > span.num'));
    }
    location.hash = '#project/p-school';
    render();
    const list = entryAmount('تصحيح: إدخال خاطئ');
    location.hash = '#detail/rev_seed-4';
    render();
    const detailRow = [...document.querySelectorAll('#main .kv')].find(el => ((el.querySelector('span') || {}).textContent || '') === 'المبلغ');
    const detail = textOf(detailRow && detailRow.querySelector('b.num'));
    const linked = { id: 'r0a-sub-linked-rev', projectId: 'p-school', direction: 'expense', entryType: 'subcontractor', amount: 180000, currency: 'IQD', entryDate: '2026-10-28', description: 'r0a linked reversal', partyName: '', isReversal: true, reversesEntryId: 'seed-3', reversalReason: 'r0a', subcontractId: 'sc-kahraba', createdAtDevice: 1, createdAtServer: 1, createdBy: 'u-ameer', deviceId: 'seed' };
    const loose = { id: 'r0a-sub-loose-rev', projectId: 'p-school', direction: 'expense', entryType: 'subcontractor', amount: 90000, currency: 'IQD', entryDate: '2026-10-28', description: 'r0a loose reversal', partyName: '', isReversal: true, reversesEntryId: 'seed-3', reversalReason: 'r0a', createdAtDevice: 2, createdAtServer: 2, createdBy: 'u-ameer', deviceId: 'seed' };
    const prev = get(K.entries, []);
    await set(K.entries, prev.concat([linked, loose]));
    location.hash = '#sub/sc-kahraba';
    render();
    function amountFor(description) {
      const row = [...document.querySelectorAll('#main .kv, #main .entry')].find(el => (el.textContent || '').includes(description));
      return textOf(row && row.querySelector('b.num'));
    }
    const pay = amountFor('r0a linked reversal');
    const looseAmount = amountFor('r0a loose reversal');
    await set(K.entries, prev);
    return { list, detail, pay, looseAmount, minus };
  })()`);
  check('render.js:611 reversal entry row is −50,000', !!(signedRows && signedRows.list === '\u2212' + '50,000'));
  check('render.js:902 reversal detail amount is −50,000 د.ع', !!(signedRows && signedRows.detail === '\u2212' + '50,000 د.ع'));
  check('render.js:931 reversal subcontractor pay row is −180,000', !!(signedRows && signedRows.pay === '\u2212' + '180,000'));
  check('render.js:933 reversal subcontractor loose row is −90,000', !!(signedRows && signedRows.looseAmount === '\u2212' + '90,000'));
  async function homeVersion(role) {
    await go(`${BASE}index.html?role=${role}#home`);
    await ev(`dispatchEvent(new HashChangeEvent('hashchange'))`);
    await sleep(300);
    return ev(`(async () => {
      const sw = await (await fetch('sw.js')).text();
      const version = (sw.match(/const VERSION = '([^']+)'/) || [])[1] || '';
      const home = document.querySelector('#app-version-home');
      const main = document.querySelector('#main');
      const loginEl = document.querySelector('#login');
      return {
        text: home ? home.textContent : '',
        version,
        app: window.Ledger && Ledger.APP_VERSION,
        last: !!(home && main && main.lastElementChild === home),
        loginHidden: !!(loginEl && loginEl.hidden === true),
        hz: document.documentElement.scrollWidth > innerWidth,
        width: innerWidth,
        noDialog: !document.querySelector('#confirm-dialog'),
        error: !!document.querySelector('#render-error'),
      };
    })()`);
  }
  const versionOk = (info) => !!(info && info.width && info.last && info.loginHidden && info.noDialog && !info.error && !info.hz && info.text === 'إصدار التطبيق: ' + info.app && info.app === info.version && info.version.length > 0);
  await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
  const owner390 = await homeVersion('owner');
  check('r0b S15 owner home 390: version line is last and equals sw.js VERSION', versionOk(owner390) && owner390.width === 390);
  await send('Emulation.setDeviceMetricsOverride', { width: 320, height: 700, deviceScaleFactor: 1, mobile: true });
  const owner320 = await homeVersion('owner');
  check('r0b S15 owner home 320: version line is last and equals sw.js VERSION', versionOk(owner320) && owner320.width === 320);
  await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
  const site390 = await homeVersion('site');
  check('r0b S15 site home 390: version line is last and equals sw.js VERSION', versionOk(site390) && site390.width === 390);
  await send('Emulation.setDeviceMetricsOverride', { width: 320, height: 700, deviceScaleFactor: 1, mobile: true });
  const site320 = await homeVersion('site');
  check('r0b S15 site home 320: version line is last and equals sw.js VERSION', versionOk(site320) && site320.width === 320);
  await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
  await go(`${BASE}index.html?role=owner#home`);
  await ev(`dispatchEvent(new HashChangeEvent('hashchange'))`);
  await sleep(300);
  const versionNav = await ev(`(async () => {
    location.hash = '#home';
    render();
    const beforeEl = document.querySelector('#app-version-home');
    const before = beforeEl ? beforeEl.textContent : '';
    location.hash = '#projects';
    dispatchEvent(new HashChangeEvent('hashchange'));
    const away = !!document.querySelector('#app-version-home');
    location.hash = '#home';
    dispatchEvent(new HashChangeEvent('hashchange'));
    const home = document.querySelector('#app-version-home');
    const main = document.querySelector('#main');
    return {
      before,
      away,
      text: home ? home.textContent : '',
      last: !!(home && main && main.lastElementChild === home),
      app: window.Ledger && Ledger.APP_VERSION,
      error: !!document.querySelector('#render-error'),
    };
  })()`);
  check('r0b S15 home re-render: version line returns after leaving home', !!(versionNav && !versionNav.away && !versionNav.error && versionNav.last && versionNav.before === versionNav.text && versionNav.text === 'إصدار التطبيق: ' + versionNav.app && versionNav.app.length > 0));
  await go(`${BASE}index.html?role=site#home`);
  await ev(`dispatchEvent(new HashChangeEvent('hashchange'))`);
  await sleep(300);
  const guard447 = await ev(`(async () => {
    const prev = get(K.entries, []);
    const now = Date.now();
    function entry(id, entryType, amount, extra) {
      return Object.assign({
        id, projectId: 'p-school', direction: 'expense', entryType, amount, currency: 'IQD',
        entryDate: '2026-12-06', description: id, partyName: '', isReversal: false,
        createdAtDevice: now, createdAtServer: now, createdBy: 'u-ahmed', createdByName: 'أحمد', deviceId: 'r0b',
      }, extra || {});
    }
    const unknown = entry('r0b-447-unknown', 'zzzNotAType', 1000, { createdAtDevice: now + 1 });
    const ret = entry('r0b-447-return', 'materialReturn', 200000, { createdAtDevice: now + 2 });
    const rev = entry('r0b-447-rev', 'materialReturn', 200000, { createdAtDevice: now + 3, isReversal: true, reversesEntryId: 'r0b-447-return', reversalReason: 'r0b' });
    await set(K.entries, prev.concat([unknown, ret, rev]));
    const dash = '\\u2014';
    const prefix = 'تصحيح (قيد عكسي) · ' + dash;
    location.hash = '#home';
    render();
    const home = document.querySelector('#main');
    const homeHtml = home.innerHTML;
    const homeText = home.innerText;
    const homeError = !!home.querySelector('#render-error');
    function detail(id) {
      location.hash = '#detail/' + id;
      render();
      const box = document.querySelector('#main');
      const row = [...box.querySelectorAll('.kv')].find(el => ((el.querySelector('span') || {}).textContent || '') === 'النوع');
      return {
        type: row && row.querySelector('b') ? row.querySelector('b').textContent : '',
        error: !!box.querySelector('#render-error'),
        html: box.innerHTML,
      };
    }
    const dUnknown = detail('r0b-447-unknown');
    const dReturn = detail('r0b-447-return');
    const dRev = detail('r0b-447-rev');
    location.hash = '#project/p-school';
    render();
    const project = document.querySelector('#main');
    const projectHtml = project.innerHTML;
    const projectText = project.innerText;
    const projectError = !!project.querySelector('#render-error');
    await set(K.entries, prev);
    render();
    return {
      homeError,
      homeDash: homeText.indexOf(dash) >= 0,
      homePrefix: homeText.indexOf(prefix) >= 0,
      noRawHome: homeHtml.indexOf('materialReturn') < 0 && homeHtml.indexOf('zzzNotAType') < 0,
      dUnknown: dUnknown.type === dash && !dUnknown.error && dUnknown.html.indexOf('zzzNotAType') < 0,
      dReturn: dReturn.type === dash && !dReturn.error && dReturn.html.indexOf('materialReturn') < 0,
      dRev: dRev.type === prefix && !dRev.error && dRev.html.indexOf('materialReturn') < 0,
      projectOk: !projectError && projectText.indexOf('آخر القيود') >= 0 && projectText.indexOf(prefix) >= 0 && projectHtml.indexOf('materialReturn') < 0 && projectHtml.indexOf('zzzNotAType') < 0,
    };
  })()`);
  check('r0b guard 447: unknown and materialReturn rows render with an em dash', !!(guard447 && !guard447.homeError && guard447.homeDash && guard447.homePrefix && guard447.noRawHome && guard447.dUnknown && guard447.dReturn && guard447.dRev && guard447.projectOk));
  await go(`${BASE}index.html?role=site#project/p-school`);
  await ev(`dispatchEvent(new HashChangeEvent('hashchange'))`);
  await sleep(300);
  const guard819 = await ev(`(async () => {
    function materials() {
      const row = [...document.querySelectorAll('#main .kv')].find(el => ((el.querySelector(':scope > span') || {}).textContent || '') === 'مواد');
      const num = row && row.querySelector('b.num');
      if (!num) return null;
      return Number(String(num.textContent).replace(/,/g, '').replace('\\u2212', '-'));
    }
    location.hash = '#project/p-school';
    render();
    const before = materials();
    const prev = get(K.entries, []);
    const now = Date.now();
    function entry(id, entryType, amount) {
      return {
        id, projectId: 'p-school', direction: 'expense', entryType, amount, currency: 'IQD',
        entryDate: '2026-12-06', description: id, partyName: '', isReversal: false,
        createdAtDevice: now + amount, createdAtServer: now + amount, createdBy: 'u-ahmed', createdByName: 'أحمد', deviceId: 'r0b',
      };
    }
    await set(K.entries, prev.concat([
      entry('r0b-819-buy', 'materials', 1000000),
      entry('r0b-819-return', 'materialReturn', 200000),
      entry('r0b-819-unknown', 'zzzNotAType819', 1000),
    ]));
    render();
    const after = materials();
    const main = document.querySelector('#main');
    const html = main.innerHTML;
    const labels = [...main.querySelectorAll('.kv > span')].map(el => el.textContent);
    const error = !!main.querySelector('#render-error');
    await set(K.entries, prev);
    render();
    return { before, after, delta: after == null || before == null ? null : after - before, error, raw: html.indexOf('materialReturn') >= 0 || html.indexOf('zzzNotAType819') >= 0, extraReturn: labels.indexOf('materialReturn') >= 0, hasDash: labels.indexOf('\\u2014') >= 0, hasMaterials: labels.indexOf('مواد') >= 0 };
  })()`);
  check('r0b guard 819: materials rises by 800,000 and the raw key stays out of the card', !!(guard819 && guard819.before != null && guard819.delta === 800000 && !guard819.error && !guard819.raw && !guard819.extraReturn && guard819.hasDash && guard819.hasMaterials));
  await go(`${BASE}index.html?role=owner#home`);
  await ev(`dispatchEvent(new HashChangeEvent('hashchange'))`);
  await sleep(300);
  const inheritedRoutes = [
    ['#constructor/x', 'codeql107: #constructor/x lands on home'],
    ['#toString', 'codeql107: #toString lands on home'],
    ['#valueOf', 'codeql107: #valueOf lands on home'],
    ['#__proto__', 'codeql107: #__proto__ lands on home'],
    ['#hasOwnProperty', 'codeql107: #hasOwnProperty lands on home'],
  ];
  for (const [hash, name] of inheritedRoutes) {
    const landed = await ev(`(async () => {
      try {
        location.hash = ${JSON.stringify(hash)};
        dispatchEvent(new HashChangeEvent('hashchange'));
        const title = document.querySelector('#title');
        return {
          threw: false,
          title: title ? title.textContent : '',
          home: !!document.querySelector('#app-version-home'),
          error: !!document.querySelector('#render-error'),
          hash: location.hash,
        };
      } catch (e) {
        return { threw: true, message: String(e && e.message || e) };
      }
    })()`);
    const routeOk = !!(landed && landed.threw === false && landed.title === 'الرئيسية' && landed.home && !landed.error);
    if (!routeOk) console.log('codeql107 route ' + hash + ' ' + JSON.stringify(landed));
    check(name, routeOk);
  }
  await go(`${BASE}index.html?role=site#project/p-school`);
  await ev(`dispatchEvent(new HashChangeEvent('hashchange'))`);
  await sleep(300);
  const codeqlTypes = await ev(`(async () => {
    try {
      const dash = '\\u2014';
      location.hash = '#project/p-school';
      dispatchEvent(new HashChangeEvent('hashchange'));
      function dashCount() {
        return [...document.querySelectorAll('#main .kv > span')].filter(el => el.textContent === dash).length;
      }
      const beforeDash = dashCount();
      const prev = get(K.entries, []);
      const now = 9e15;
      function mk(id, entryType, stamp) {
        return {
          id: id, projectId: 'p-school', direction: 'expense', entryType: entryType, amount: 5000, currency: 'IQD',
          entryDate: '2026-12-06', description: id, partyName: '', isReversal: false,
          createdAtDevice: stamp, createdAtServer: stamp, createdBy: 'u-ahmed', createdByName: 'أحمد', deviceId: 'cq107',
        };
      }
      await set(K.entries, prev.concat([mk('cq107-c', 'constructor', now), mk('cq107-t', 'toString', now - 1)]));
      function detail(id, rawKey) {
        location.hash = '#detail/' + id;
        dispatchEvent(new HashChangeEvent('hashchange'));
        const box = document.querySelector('#main');
        const row = [...box.querySelectorAll('.kv')].find(el => ((el.querySelector('span') || {}).textContent || '') === 'النوع');
        const type = row && row.querySelector('b') ? row.querySelector('b').textContent : '';
        return {
          type: type,
          error: !!document.querySelector('#render-error'),
          raw: (box.innerHTML || '').indexOf(rawKey) >= 0,
        };
      }
      const dC = detail('cq107-c', 'constructor');
      const dT = detail('cq107-t', 'toString');
      location.hash = '#project/p-school';
      dispatchEvent(new HashChangeEvent('hashchange'));
      const main = document.querySelector('#main');
      const labels = [...main.querySelectorAll('.kv > span')].map(el => el.textContent);
      const afterDash = labels.filter(t => t === dash).length;
      const undefinedLabel = labels.indexOf('undefined') >= 0;
      const hasMaterials = labels.indexOf('مواد') >= 0;
      const projectError = !!document.querySelector('#render-error');
      const rawLabel = labels.indexOf('constructor') >= 0 || labels.indexOf('toString') >= 0;
      location.hash = '#entries/p-school';
      dispatchEvent(new HashChangeEvent('hashchange'));
      const cells = [...document.querySelectorAll('#entry-list .entry .meta > span:first-child')];
      function typeCell(id) {
        const link = document.querySelector('#entry-list a[href="#detail/' + id + '"]');
        const span = link && link.querySelector('.meta > span:first-child');
        return span ? span.textContent : null;
      }
      const listC = typeCell('cq107-c');
      const listT = typeCell('cq107-t');
      const emptyType = cells.some(el => el.textContent === '');
      const listError = !!document.querySelector('#render-error');
      await set(K.entries, prev);
      render();
      return {
        threw: false,
        beforeDash: beforeDash,
        afterDash: afterDash,
        dC: dC,
        dT: dT,
        undefinedLabel: undefinedLabel,
        hasMaterials: hasMaterials,
        projectError: projectError,
        rawLabel: rawLabel,
        emptyType: emptyType,
        listError: listError,
        cellCount: cells.length,
        listC: listC,
        listT: listT,
      };
    } catch (e) {
      return { threw: true, message: String(e && e.message || e) };
    }
  })()`);
  const typeOk = !!(codeqlTypes && codeqlTypes.threw === false
    && codeqlTypes.dC && codeqlTypes.dC.type === '\u2014' && !codeqlTypes.dC.error && !codeqlTypes.dC.raw
    && codeqlTypes.dT && codeqlTypes.dT.type === '\u2014' && !codeqlTypes.dT.error && !codeqlTypes.dT.raw
    && codeqlTypes.afterDash === codeqlTypes.beforeDash + 2
    && !codeqlTypes.undefinedLabel && codeqlTypes.hasMaterials && !codeqlTypes.projectError && !codeqlTypes.rawLabel
    && !codeqlTypes.emptyType && !codeqlTypes.listError && codeqlTypes.cellCount > 0
    && codeqlTypes.listC === '\u2014' && codeqlTypes.listT === '\u2014');
  if (!typeOk) console.log('codeql107 types ' + JSON.stringify(codeqlTypes));
  check('codeql107: typeLabel and byType show — for constructor and toString', typeOk);
  async function entryPills(role) {
    await go(`${BASE}index.html?role=${role}#entry`);
    await ev(`dispatchEvent(new HashChangeEvent('hashchange'))`);
    await sleep(300);
    return ev(`(() => {
      const pills = [...document.querySelectorAll('#main button.pill[data-type]')].map(el => el.textContent);
      const text = document.body.innerText || '';
      return {
        pills,
        banned: text.indexOf('مرتجع مواد') >= 0 || text.indexOf('إرجاع للبائع') >= 0,
        error: !!document.querySelector('#render-error'),
      };
    })()`);
  }
  const ownerPills = await entryPills('owner');
  const sitePills = await entryPills('site');
  const wantPills = ['مصروف', 'مواد', 'عمالة/سلفة', 'مقاول', 'دفعة عميل'];
  const pillsOk = !!(ownerPills && sitePills
    && JSON.stringify(ownerPills.pills) === JSON.stringify(wantPills)
    && JSON.stringify(sitePills.pills) === JSON.stringify(wantPills)
    && !ownerPills.banned && !sitePills.banned
    && !ownerPills.error && !sitePills.error);
  if (!pillsOk) console.log('r1 B1 ' + JSON.stringify({ ownerPills, sitePills }));
  check('r1 B1: entry type pills stay the five existing labels', pillsOk);
  await go(`${BASE}index.html?role=owner#home`);
  await ev(`dispatchEvent(new HashChangeEvent('hashchange'))`);
  await sleep(300);
  const b2 = await ev(`(async () => {
    const prev = get(K.entries, []);
    const now = Date.now();
    function row(id, entryType, extra) {
      return Object.assign({
        id, projectId: 'p-school', direction: 'expense', entryType, amount: entryType === 'materials' ? 1000000 : 200000,
        currency: 'IQD', entryDate: '2026-12-01', description: id, partyName: '', isReversal: false,
        createdAtDevice: now, createdAtServer: now, createdBy: 'u-ameer', createdByName: 'أمير', deviceId: 'r1b2',
      }, extra || {});
    }
    await set(K.entries, prev.concat([
      row('r1b2-buy', 'materials'),
      row('r1b2-ret', 'materialReturn', { createdAtDevice: now + 1 }),
      row('r1b2-rev', 'materialReturn', { createdAtDevice: now + 2, isReversal: true, reversesEntryId: 'r1b2-ret', reversalReason: 'r1' }),
    ]));
    function open(hash) {
      location.hash = hash;
      render();
      return {
        error: !!document.querySelector('#render-error'),
        text: document.body.innerText || '',
      };
    }
    const home = open('#home');
    const project = open('#project/p-school');
    location.hash = '#detail/r1b2-ret';
    render();
    const box = document.querySelector('#main');
    const typeRow = [...box.querySelectorAll('.kv')].find(el => ((el.querySelector('span') || {}).textContent || '') === 'النوع');
    const typeRet = typeRow && typeRow.querySelector('b') ? typeRow.querySelector('b').textContent : '';
    location.hash = '#detail/r1b2-rev';
    render();
    const revBox = document.querySelector('#main');
    const revRow = [...revBox.querySelectorAll('.kv')].find(el => ((el.querySelector('span') || {}).textContent || '') === 'النوع');
    const typeRev = revRow && revRow.querySelector('b') ? revRow.querySelector('b').textContent : '';
    const detailText = document.body.innerText || '';
    const detailError = !!document.querySelector('#render-error');
    await set(K.entries, prev);
    render();
    const banned = text => text.indexOf('مرتجع مواد') >= 0 || text.indexOf('إرجاع للبائع') >= 0;
    return {
      homeError: home.error,
      projectError: project.error,
      detailError,
      typeRet,
      typeRev,
      banned: banned(home.text) || banned(project.text) || banned(detailText),
    };
  })()`);
  const b2ok = !!(b2 && !b2.homeError && !b2.projectError && !b2.detailError && !b2.banned
    && b2.typeRet === '\u2014' && b2.typeRev === 'تصحيح (قيد عكسي) · \u2014');
  if (!b2ok) console.log('r1 B2 ' + JSON.stringify(b2));
  check('r1 B2: seeded return renders with an em dash and no return label', b2ok);
  await go(`${BASE}index.html?role=site#home`);
  await ev(`dispatchEvent(new HashChangeEvent('hashchange'))`);
  await sleep(300);
  const b3 = await ev(`(async () => {
    function spent() {
      location.hash = '#home';
      render();
      const row = [...document.querySelectorAll('#main .kv')].find(el => ((el.querySelector(':scope > span') || {}).textContent || '') === 'مشروع المدرسة');
      const num = row && row.querySelector('span.num');
      if (!num) return null;
      return Number(String(num.textContent).replace(/,/g, '').replace('\\u2212', '-'));
    }
    const before = spent();
    const prev = get(K.entries, []);
    const day = today();
    const now = Date.now();
    function row(id, entryType, amount) {
      return {
        id, projectId: 'p-school', direction: 'expense', entryType, amount, currency: 'IQD',
        entryDate: day, description: id, partyName: '', isReversal: false,
        createdAtDevice: now, createdAtServer: now, createdBy: 'u-ahmed', createdByName: 'أحمد', deviceId: 'r1b3',
      };
    }
    await set(K.entries, prev.concat([
      row('r1b3-buy', 'materials', 1000000),
      row('r1b3-ret', 'materialReturn', 200000),
    ]));
    const after = spent();
    await set(K.entries, prev);
    render();
    return { before, after, delta: after == null || before == null ? null : after - before, error: !!document.querySelector('#render-error') };
  })()`);
  if (!(b3 && b3.delta === 800000)) console.log('r1 B3 ' + JSON.stringify(b3));
  check('r1 B3: site today spent moves by 800,000', !!(b3 && b3.before != null && b3.delta === 800000 && !b3.error));
  const { runReturnsBrowser } = require('./materials-return-browser.js');
  await runReturnsBrowser({ port: debugPort, check, base: BASE });
  const { runSupplyBrowser } = require('./supply-fields-browser.js');
  await runSupplyBrowser({ port: debugPort, check, base: BASE });
  const { runSupplyCardBrowser } = require('./supply-card-browser.js');
  await runSupplyCardBrowser({ port: debugPort, check, base: BASE });
  const p = results.filter(r => r[1]).length; console.log(`browser checks: ${p}/${results.length} passed`);
  ws.close(); chrome.kill(); process.exit(p === results.length ? 0 : 1);
})().catch(e => { console.error(e); if (chrome) chrome.kill(); process.exit(2); });
