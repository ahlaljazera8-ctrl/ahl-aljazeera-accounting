'use strict';

// S6b-2 card. The served ledger stays SUPPLY_ON = false.
// Flag-on cases patch that one literal in an isolated browser context.
const fs = require('fs');
const path = require('path');
const http = require('http');
const { createCdpSession, openCdpSocket } = require('./cdp-session.js');

const ARTIFACTS = '/opt/cursor/artifacts';

function debuggerJson(port, pathname) {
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
  });
}

/**
 * @param {number} port
 * @param {{ patch: boolean, base: string }} opts
 */
async function openSupplyPage(port, opts) {
  const version = await debuggerJson(port, '/json/version');
  const browserWs = await openCdpSocket(version.webSocketDebuggerUrl);
  const browser = createCdpSession(browserWs);
  const created = await browser.send('Target.createBrowserContext');
  const browserContextId = created.result && created.result.browserContextId;
  if (!browserContextId) throw new Error('supply card: no browser context');
  const target = await browser.send('Target.createTarget', { url: 'about:blank', browserContextId });
  const targetId = target.result && target.result.targetId;
  if (!targetId) throw new Error('supply card: no target');
  let info = null;
  for (let i = 0; i < 50 && !info; i++) {
    const list = await debuggerJson(port, '/json/list');
    info = Array.isArray(list) && list.find(row => row && row.id === targetId && row.webSocketDebuggerUrl);
    if (!info) await new Promise(r => setTimeout(r, 100));
  }
  if (!info) throw new Error('supply card: target did not open');
  const pageWs = await openCdpSocket(info.webSocketDebuggerUrl);
  /** @type {ReturnType<typeof createCdpSession> | null} */
  let page = null;
  page = createCdpSession(pageWs, {
    onEvent(message) {
      if (!opts.patch || message.method !== 'Fetch.requestPaused' || !message.params) return;
      const params = message.params;
      const requestId = params.requestId;
      const url = params.request && params.request.url || '';
      setImmediate(() => {
        if (!page) return;
        if (!/\/ledger\.js(?:\?|$)/.test(url)) {
          page.send('Fetch.continueRequest', { requestId }).catch(() => {});
          return;
        }
        page.send('Fetch.getResponseBody', { requestId }).then(body => {
          const raw = body.result && body.result.base64Encoded
            ? Buffer.from(body.result.body, 'base64').toString('utf8')
            : String(body.result && body.result.body || '');
          const hits = raw.split('const SUPPLY_ON = false;').length - 1;
          if (hits !== 1) throw new Error('supply card: SUPPLY_ON literal count ' + hits);
          const patched = raw.replace('const SUPPLY_ON = false;', 'const SUPPLY_ON = true;');
          return page.send('Fetch.fulfillRequest', {
            requestId,
            responseCode: 200,
            responseHeaders: [{ name: 'Content-Type', value: 'application/javascript; charset=utf-8' }],
            body: Buffer.from(patched).toString('base64'),
          });
        }).catch(() => {
          page.send('Fetch.failRequest', { requestId, errorReason: 'Failed' }).catch(() => {});
        });
      });
    },
  });
  await page.send('Page.enable');
  await page.send('Runtime.enable');
  await page.send('Network.enable');
  await page.send('Network.setBypassServiceWorker', { bypass: true });
  if (opts.patch) {
    await page.send('Fetch.enable', { patterns: [{ urlPattern: '*ledger.js*', requestStage: 'Response' }] });
  }
  await page.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 1200, deviceScaleFactor: 1, mobile: true });
  await page.send('Page.navigate', { url: opts.base + 'index.html?role=owner#home' });
  for (let i = 0; i < 50; i++) {
    const ready = await page.ev(`document.body && document.body.dataset.ready === '1' && typeof render === 'function'`);
    if (ready) break;
    if (i === 49) throw new Error('supply card: document was not ready');
    await new Promise(r => setTimeout(r, 100));
  }
  return {
    ev: page.ev,
    async shot(name) {
      const shot = await page.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true });
      fs.mkdirSync(ARTIFACTS, { recursive: true });
      const file = path.join(ARTIFACTS, name + '.png');
      fs.writeFileSync(file, Buffer.from(shot.result.data, 'base64'));
      return file;
    },
    async close() {
      try { pageWs.close(); } catch (err) { /* context dispose closes it */ }
      try { await browser.send('Target.disposeBrowserContext', { browserContextId }); } catch (err) { /* already gone */ }
      try { browserWs.close(); } catch (err) { /* already gone */ }
    },
  };
}

const SEED = `(() => {
  const party = { id: 'p-card', name: 'Kareem' };
  const job = 'p-school';
  const labor = {
    id: 'ag-m1', partyId: 'p-card', projectId: job, method: 'unit', materials: 'laborOnly',
    unitName: 'طابوقة', unitRate: 75, description: 'labour wall', currency: 'IQD',
  };
  const both = {
    id: 'ag-m2', partyId: 'p-card', projectId: job, method: 'unit', materials: 'withMaterials',
    unitName: 'طابوقة', unitRate: 75, description: 'brick wall', currency: 'IQD',
  };
  const buy = {
    id: 'buy-card', projectId: job, direction: 'expense', entryType: 'materials', amount: 3000000,
    qty: 20000, unit: 'طابوقة', currency: 'IQD', entryDate: '2026-12-01', description: 'طابوق',
    partyName: 'Acme', isReversal: false, createdAtDevice: 1, createdAtServer: 1, createdBy: 'u', deviceId: 'd',
  };
  function supply(id, agreementId) {
    return {
      id, docType: 'materialMove', move: 'supply', agreementId, partyId: 'p-card', projectId: job,
      purchaseId: 'buy-card', qty: 8000, unit: 'طابوقة', value: 1200000, deduct: agreementId === 'ag-m2',
      txnDate: '2026-12-02', createdAtServer: 2, createdAtDevice: 2,
    };
  }
  function work(agreementId) {
    return [
      { id: 'body-' + agreementId, kind: 'body', purpose: 'laborQty', ledger: 'labor', agreementId, partyId: 'p-card', projectId: job, currency: 'IQD', qty: 9000, txnDate: '2026-12-03' },
      { id: 'appr_body-' + agreementId, kind: 'appr', purpose: 'approveLabor', ledger: 'labor', targetId: 'body-' + agreementId, agreementId, partyId: 'p-card', projectId: job, currency: 'IQD', amount: 600000, txnDate: '2026-12-03' },
      { id: 'pay-' + agreementId, purpose: 'payLabor', ledger: 'labor', agreementId, partyId: 'p-card', projectId: job, currency: 'IQD', amount: 600000, txnDate: '2026-12-04' },
    ];
  }
  return { party, labor, both, buy, moves: [supply('mv-m1', 'ag-m1'), supply('mv-m2', 'ag-m2')], txns: work('ag-m1').concat(work('ag-m2')) };
})()`;

/**
 * @param {{ port: number, check: (name: string, ok: boolean) => void, base: string }} opts
 */
async function runSupplyCardBrowser(opts) {
  const check = opts.check;
  const disk = fs.readFileSync(path.join(__dirname, '..', 'public', 'ledger.js'), 'utf8');
  const diskOff = disk.split('const SUPPLY_ON = false;').length - 1 === 1 && disk.indexOf('const SUPPLY_ON = true;') < 0;

  const off = await openSupplyPage(opts.port, { patch: false, base: opts.base });
  try {
    const bare = await off.ev(`(async () => {
      const world = ${SEED};
      const parties = get(K.parties, []).filter(row => row && row.id !== 'p-card');
      const agreements = get(K.agreements, []).filter(row => row && row.id !== 'ag-m1' && row.id !== 'ag-m2');
      await set(K.parties, parties.concat([world.party]));
      await set(K.agreements, agreements.concat([world.labor, world.both]));
      await set(K.entries, get(K.entries, []).concat([world.buy]));
      await set(K.materialMoves, get(K.materialMoves, []).concat(world.moves));
      await set(K.accountTxns, get(K.accountTxns, []).concat(world.txns));
      location.hash = '#contractor/ag-m2';
      render();
      const contractor = document.querySelector('#main');
      const contractorHtml = contractor ? contractor.innerHTML : '';
      location.hash = '#account/p-card';
      render();
      const tab = document.querySelector('[data-acctab="statement"]');
      if (tab) tab.click();
      const account = document.querySelector('#main');
      const accountHtml = account ? account.innerHTML : '';
      return {
        flag: Ledger.SUPPLY_ON === false,
        su: contractorHtml.indexOf('su-') >= 0 || accountHtml.indexOf('id="su-') >= 0,
        memo: contractorHtml.indexOf('مواد عند المقاول بقيمتها') >= 0 || accountHtml.indexOf('مواد عند المقاول بقيمتها') >= 0,
        log: contractorHtml.indexOf('سجل الحركات') >= 0,
        error: !!document.querySelector('#render-error'),
      };
    })()`);
    if (!(bare && bare.flag && !bare.su && !bare.memo && !bare.log && !bare.error)) console.log('B5 ' + JSON.stringify(bare));
    check('B5: flag off has no card node, memo, or move log', !!(diskOff && bare && bare.flag && !bare.su && !bare.memo && !bare.log && !bare.error));
  } finally {
    await off.close();
  }

  const on = await openSupplyPage(opts.port, { patch: true, base: opts.base });
  try {
    const armed = await on.ev(`Ledger.SUPPLY_ON === true && Ledger.RETURNS_ON === false`);
    const cards = await on.ev(`(async () => {
      const world = ${SEED};
      const parties = get(K.parties, []).filter(row => row && row.id !== 'p-card');
      const agreements = get(K.agreements, []).filter(row => row && row.id !== 'ag-m1' && row.id !== 'ag-m2');
      await set(K.parties, parties.concat([world.party]));
      await set(K.agreements, agreements.concat([world.labor, world.both]));
      await set(K.entries, get(K.entries, []).concat([world.buy]));
      await set(K.materialMoves, get(K.materialMoves, []).concat(world.moves));
      await set(K.accountTxns, get(K.accountTxns, []).concat(world.txns));
      location.hash = '#contractor/ag-m2';
      render();
      const m2 = document.querySelector('#main');
      const m2Html = m2 ? m2.innerHTML : '';
      const m2Text = m2 ? m2.innerText || '' : '';
      const before = location.hash;
      const button = document.querySelector('#su-new-move');
      if (button) button.click();
      const after = location.hash;
      location.hash = '#contractor/ag-m1';
      render();
      const m1 = document.querySelector('#main');
      const m1Html = m1 ? m1.innerHTML : '';
      const m1Text = m1 ? m1.innerText || '' : '';
      return {
        armed: ${'true'},
        rtl: document.documentElement.dir === 'rtl' || document.dir === 'rtl',
        m2Memo: m2Html.indexOf('id="su-memo"') >= 0 && m2Text.indexOf('مذكرة فقط: مو دين على المقاول، وما تنقص كلفة المشروع.') >= 0,
        m2Tiles: ['المجهز', 'المنفذ', 'قيمة العمل', 'إجمالي المدفوع', 'مواد عند المقاول'].every(word => m2Text.indexOf(word) >= 0),
        m2Yes: m2Text.indexOf('نعم') >= 0,
        button: !!button && before === after,
        m1Memo: m1Html.indexOf('id="su-memo"') >= 0,
        m1No: m1Text.indexOf('لا') >= 0,
        hash: location.hash,
        m1Deduct: (m1Text.split('يُخصم من المقاول')[1] || '').slice(0, 8),
        error: !!document.querySelector('#render-error'),
      };
    })()`);
    if (!(cards && cards.m2Memo && cards.m2Tiles && cards.button && cards.m1Memo === false)) console.log('B1 ' + JSON.stringify(cards));
    check(
      'B1: both contract cards render, the materials card has the memo, and the new-move button does nothing',
      !!(armed && cards && cards.m2Memo && cards.m2Tiles && cards.m2Yes && cards.button && cards.m1Memo === false && cards.m1No && !cards.error),
    );
    await on.shot('s6b2-card-m1');
    const form = await on.ev(`(() => {
      location.hash = '#contractor/ag-m2';
      render();
      const html = document.querySelector('#main') ? document.querySelector('#main').innerHTML : '';
      const qty = html.indexOf('id="cw-qty"');
      const warn = html.indexOf('id="su-w1"');
      const node = document.querySelector('#su-w1');
      const text = node ? node.textContent || '' : '';
      return {
        order: qty >= 0 && warn > qty,
        text,
        unit: text.indexOf('طابوقة') >= 0,
        excess: text.indexOf('المنفذ أكثر من المجهز') >= 0,
        error: !!document.querySelector('#render-error'),
      };
    })()`);
    if (!(form && form.order && form.unit && form.excess)) console.log('B2 ' + JSON.stringify(form));
    check('B2: the measure form warns after the quantity, with the excess and the unit', !!(form && form.order && form.unit && form.excess && !form.error));
    await on.shot('s6b2-measure-form');
    await on.ev(`(() => { location.hash = '#contractor/ag-m2'; render(); })()`);
    await on.shot('s6b2-card-m2');
    const statement = await on.ev(`(() => {
      AccountsView.writeAccountScope({ scope: 'project', projectId: 'p-school', periodKind: 'month', anchorDate: '2026-12-04' });
      location.hash = '#account/p-card';
      render();
      const tab = document.querySelector('[data-acctab="statement"]');
      if (tab) tab.click();
      const root = document.querySelector('#main');
      const text = root ? root.innerText || '' : '';
      return {
        label: text.indexOf('مواد مخصومة من المستخلص') >= 0,
        memo: text.indexOf('مواد عند المقاول بقيمتها') >= 0 && text.indexOf('مذكرة فقط: مو دين على المقاول، وما تنقص كلفة المشروع.') >= 0,
        memoCount: root ? root.querySelectorAll('[data-su-memo]').length : 0,
        error: !!document.querySelector('#render-error'),
      };
    })()`);
    if (!(statement && statement.label && statement.memo && statement.memoCount === 1)) console.log('B-statement ' + JSON.stringify(statement));
    check(
      'B1: the statement shows the deduction line and the memo once',
      !!(statement && statement.label && statement.memo && statement.memoCount === 1 && !statement.error),
    );
    await on.shot('s6b2-statement');
  } finally {
    await on.close();
  }
}

module.exports = { runSupplyCardBrowser };
