// R4 screen checks. The served ledger stays `RETURNS_ON = false`.
// Flag-on cases patch that one literal in an isolated browser context.
const fs = require('fs');
const path = require('path');
const http = require('http');
const crypto = require('crypto');
const { createCdpSession, openCdpSocket } = require('./cdp-session.js');

const D9 = 'لا يمكن عكس هذا الشراء: له مرتجع. اعكس المرتجع أولاً';
const SHOTS = process.env.AJ_R4_SHOTS || '/tmp/aj-r4-shots';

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

function hashHtml(html) {
  const norm = String(html || '').replace(/\d{4}-\d{2}-\d{2}/g, 'DATE');
  return crypto.createHash('sha256').update(norm).digest('hex');
}

/**
 * @param {number} port
 * @param {{ patch: boolean, base: string }} opts
 */
async function openReturnsPage(port, opts) {
  const version = await debuggerJson(port, '/json/version');
  const browserWs = await openCdpSocket(version.webSocketDebuggerUrl);
  const browser = createCdpSession(browserWs);
  const created = await browser.send('Target.createBrowserContext');
  const browserContextId = created.result && created.result.browserContextId;
  if (!browserContextId) throw new Error('returns page: no browser context');
  const target = await browser.send('Target.createTarget', { url: 'about:blank', browserContextId });
  const targetId = target.result && target.result.targetId;
  if (!targetId) throw new Error('returns page: no target');
  let info = null;
  for (let i = 0; i < 50 && !info; i++) {
    const list = await debuggerJson(port, '/json/list');
    info = Array.isArray(list) && list.find(row => row && row.id === targetId && row.webSocketDebuggerUrl);
    if (!info) await new Promise(r => setTimeout(r, 100));
  }
  if (!info) throw new Error('returns page: target did not open');
  const pageWs = await openCdpSocket(info.webSocketDebuggerUrl);
  /** @type {{ type?: string, message?: string }[]} */
  const dialogs = [];
  let holdDialogs = false;
  /** @type {ReturnType<typeof createCdpSession> | null} */
  let page = null;
  page = createCdpSession(pageWs, {
    onEvent(message) {
      if (message.method === 'Page.javascriptDialogOpening') {
        dialogs.push({
          type: message.params && message.params.type,
          message: message.params && message.params.message,
        });
        if (holdDialogs) return;
        setImmediate(() => {
          if (!page) return;
          page.send('Page.handleJavaScriptDialog', {
            accept: message.params && message.params.type === 'prompt',
            promptText: 'سبب',
          }).catch(() => {});
        });
      }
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
          const hits = raw.split('const RETURNS_ON = false;').length - 1;
          if (hits !== 1) throw new Error('returns page: RETURNS_ON literal count ' + hits);
          const patched = raw.replace('const RETURNS_ON = false;', 'const RETURNS_ON = true;');
          return page.send('Fetch.fulfillRequest', {
            requestId,
            responseCode: 200,
            responseHeaders: [{ name: 'Content-Type', value: 'application/javascript; charset=utf-8' }],
            body: Buffer.from(patched).toString('base64'),
          });
        }).catch(err => {
          page.send('Fetch.failRequest', { requestId, errorReason: 'Failed' }).catch(() => {});
          throw err;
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
    if (i === 49) throw new Error('returns page: document was not ready');
    await new Promise(r => setTimeout(r, 100));
  }
  return {
    ev: page.ev,
    send: page.send,
    dialogs,
    hold(on) { holdDialogs = on; },
    async shot(name) {
      fs.mkdirSync(SHOTS, { recursive: true });
      const shot = await page.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true });
      const file = path.join(SHOTS, name + '.png');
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

function sleep(ms) { return new Promise(r => setTimeout(r, ms)); }

/**
 * @param {{ port: number, check: (name: string, ok: boolean) => void, base: string }} opts
 */
async function runReturnsBrowser(opts) {
  const check = opts.check;
  const shots = [];
  const disk = fs.readFileSync(path.join(__dirname, '..', 'public', 'ledger.js'), 'utf8');
  const diskOff = disk.split('const RETURNS_ON = false;').length - 1 === 1 && disk.indexOf('const RETURNS_ON = true;') < 0;
  const off = await openReturnsPage(opts.port, { patch: false, base: opts.base });
  try {
    const flag = await off.ev(`(async () => {
      const text = await (await fetch('ledger.js', { cache: 'no-store' })).text();
      return { running: Ledger.RETURNS_ON, hits: text.split('const RETURNS_ON = false;').length - 1, on: text.indexOf('const RETURNS_ON = true;') >= 0 };
    })()`);
    if (!(flag && flag.running === false && flag.hits === 1 && flag.on === false)) console.log('O17 off ' + JSON.stringify(flag));
    check('O17: a normal page serves const RETURNS_ON = false', !!(diskOff && flag && flag.running === false && flag.hits === 1 && flag.on === false));
    const f1 = await off.ev(`(() => {
      location.hash = '#detail/seed-2';
      render();
      const detail = document.querySelector('#main').innerText || '';
      location.hash = '#matreturn/seed-2';
      render();
      const route = document.querySelector('#main').innerText || '';
      return {
        button: document.querySelectorAll('[data-matreturn]').length,
        detailHas: detail.indexOf('مرتجع مواد') >= 0,
        route,
        error: !!document.querySelector('#render-error'),
      };
    })()`);
    check('F1: flag off, no return button and the route is unavailable', !!(f1 && f1.button === 0 && !f1.detailHas && f1.route.indexOf('القيد غير متاح') >= 0 && !f1.error));
    const f2 = await off.ev(`(() => {
      location.hash = '#entry';
      render();
      const pills = [...document.querySelectorAll('#main button.pill[data-type]')].map(el => el.textContent);
      location.hash = '#project/p-school';
      render();
      const card = document.querySelector('#main').innerText || '';
      return { pills, purchases: card.indexOf('المشتريات') >= 0, error: !!document.querySelector('#render-error') };
    })()`);
    const wantPills = ['مصروف', 'مواد', 'عمالة/سلفة', 'مقاول', 'دفعة عميل'];
    check('F2: flag off, the five pills and no purchases line', !!(f2 && JSON.stringify(f2.pills) === JSON.stringify(wantPills) && !f2.purchases && !f2.error));
    const screens = await off.ev(`(() => {
      function grab(hash) { location.hash = hash; render(); return document.querySelector('#main').innerHTML; }
      return { entry: grab('#entry'), project: grab('#project/p-school'), foremen: grab('#foremen'), detail: grab('#detail/seed-1') };
    })()`);
    const hashes = {
      entry: hashHtml(screens && screens.entry),
      project: hashHtml(screens && screens.project),
      foremen: hashHtml(screens && screens.foremen),
      detail: hashHtml(screens && screens.detail),
    };
    const expected = {
      entry: '800eca9851505d2ba260e9b830de2410eebebab5378901f05ec41a8472858bbf',
      project: 'ad547d37fbc6ff14db6ca9e9e5dac16e82ad0a564dcd1364348c8a7b257fad15',
      foremen: '8902d1043e15eb756aee9bf024f18ea7dbb6bca3716556ffedd84a7cb0108725',
      detail: 'a4bf4645d122ea905fcadb1e6d82449b46916d482b9c589690b176483fb04cb6',
    };
    const f4ok = Object.keys(expected).every(key => expected[key] && expected[key] === hashes[key]);
    if (!f4ok) console.log('F4 hashes ' + JSON.stringify(hashes));
    check('F4: flag-off entry, project, foremen and seed-1 detail match the pinned HTML', f4ok);
    const guardSource = fs.readFileSync(path.join(__dirname, 'browser-check.js'), 'utf8');
    check('F3: rt-amount is listed and matreturn is mapped', guardSource.includes("'rt-amount'") && guardSource.includes('matreturn: [\'seed-1\']') && guardSource.includes("'rt-reason':'reason'"));
  } finally {
    await off.close();
  }

  const on = await openReturnsPage(opts.port, { patch: true, base: opts.base });
  try {
    const armed = await on.ev(`Ledger.RETURNS_ON === true`);
    check('flag-on page: the running ledger is on and the file on disk is still off', !!(armed && diskOff));
    const setup = await on.ev(`(async () => {
      const now = Date.now();
      const owner = me();
      function row(id, extra) {
        return Object.assign({
          id, projectId: 'p-school', direction: 'expense', entryType: 'materials', amount: 1000000,
          currency: 'IQD', entryDate: '2026-12-01', description: 'سمنت', partyName: 'شركة النور',
          isReversal: false, createdAtDevice: now, createdBy: owner.uid, createdByName: 'أمير', deviceId: 'r4',
        }, extra || {});
      }
      await set(K.foremen, [
        { id: 'f-hassan', name: 'حسن' },
        { id: 'f-ali', name: 'علي' },
        { id: 'f-html', name: '<i>x</i>' },
      ]);
      const prev = get(K.entries, []);
      await set(K.entries, prev.concat([
        row('r4-buy', { foremanId: 'f-hassan' }),
        row('r4-bare', { id: 'r4-bare', partyName: '', foremanId: '' }),
        row('r4-gone', { foremanId: 'f-deleted' }),
        row('r4-site', { createdBy: 'u-ahmed', createdByName: 'أحمد', foremanId: '' }),
      ]));
      return { today: today(), error: !!document.querySelector('#render-error') };
    })()`);
    const o1 = await on.ev(`(() => {
      location.hash = '#detail/r4-buy';
      render();
      const ownerButtons = document.querySelectorAll('[data-matreturn]').length;
      const ownerText = (document.querySelector('#main').innerText || '').split('مرتجع مواد').length - 1;
      set(K.role, 'site');
      render();
      const siteButtons = document.querySelectorAll('[data-matreturn]').length;
      location.hash = '#matreturn/r4-buy';
      render();
      const route = document.querySelector('#main').innerText || '';
      set(K.role, 'owner');
      render();
      return { ownerButtons, ownerText, siteButtons, route, error: !!document.querySelector('#render-error') };
    })()`);
    check('O1: owner sees one return button; a site user sees none and an unavailable route', !!(o1 && o1.ownerButtons === 1 && o1.siteButtons === 0 && o1.route.indexOf('القيد غير متاح') >= 0 && !o1.error));
    const o2 = await on.ev(`(() => {
      set(K.role, 'owner');
      location.hash = '#entry';
      render();
      const pills = [...document.querySelectorAll('#main button.pill[data-type]')].map(el => el.textContent);
      return { pills, error: !!document.querySelector('#render-error') };
    })()`);
    check('O2: the new-entry pills do not offer مرتجع مواد', !!(o2 && o2.pills && o2.pills.indexOf('مرتجع مواد') < 0 && o2.pills.length === 5 && !o2.error));
    const o3 = await on.ev(`(() => {
      location.hash = '#matreturn/r4-buy';
      render();
      const main = document.querySelector('#main');
      const text = main.innerText || '';
      const dest = [...main.querySelectorAll('[data-rt-dest]')];
      const tops = dest.map(el => el.getBoundingClientRect().top);
      const aligned = tops.length === 3 && tops.every(n => Math.abs(n - tops[0]) < 2);
      const select = main.querySelector('#rt-foreman');
      const dateBox = main.querySelector('input[type=date]');
      return {
        dateBox: !!dateBox,
        dateWord: /تاريخ/.test(text) && text.indexOf('التاريخ') >= 0,
        hint: text.indexOf('مثل: زايد عن الحاجة، تالف') >= 0,
        reason: !!main.querySelector('#rt-reason'),
        qty: !!main.querySelector('#rt-qty'),
        aligned,
        selectHidden: !select,
        labels: dest.map(el => el.textContent),
        error: !!document.querySelector('#render-error'),
      };
    })()`);
    check('O3: no date box, approved labels, three buttons in one row, no foreman list yet', !!(o3 && !o3.dateBox && o3.hint && o3.reason && o3.qty && o3.aligned && o3.selectHidden && !o3.error
      && JSON.stringify(o3.labels) === JSON.stringify(['نقداً للمالك', 'نقداً للخلفة', 'رصيد لنا عند البائع'])));
    const o10 = await on.ev(`(() => {
      const box = document.querySelector('#rt-amount');
      box.value = '1200000';
      box.dispatchEvent(new Event('input', { bubbles: true }));
      return box.value;
    })()`);
    check('O10: the return amount box groups digits', o10 === '1,200,000');
    const o6 = await on.ev(`(async () => {
      function msg() { return (document.querySelector('#rt-msg') || {}).textContent || ''; }
      async function save(hash, fill) {
        location.hash = hash;
        render();
        const amount = document.querySelector('#rt-amount');
        amount.value = '100000';
        amount.dispatchEvent(new Event('input', { bubbles: true }));
        if (fill) fill();
        document.querySelector('#rt-save').click();
        await new Promise(r => setTimeout(r, 30));
        return { msg: msg(), hash: location.hash, qty: (document.querySelector('#rt-qty') || {}).value };
      }
      const reason = await save('#matreturn/r4-buy', () => {
        document.querySelector('[data-rt-dest="owner"]').click();
        document.querySelector('#rt-reason').value = '';
      });
      location.hash = '#detail/r4-buy';
      render();
      const dest = await save('#matreturn/r4-buy', () => {
        document.querySelector('#rt-reason').value = 'زايد';
      });
      location.hash = '#detail/r4-buy';
      render();
      location.hash = '#matreturn/r4-buy';
      render();
      document.querySelector('[data-rt-dest="foreman"]').click();
      const pre = (document.querySelector('#rt-foreman') || {}).value || '';
      document.querySelector('#rt-amount').value = '100000';
      document.querySelector('#rt-reason').value = 'نقد';
      document.querySelector('#rt-foreman').value = '';
      document.querySelector('#rt-save').click();
      await new Promise(r => setTimeout(r, 30));
      const foreman = msg();
      const qty = await save('#matreturn/r4-buy', () => {
        document.querySelector('#rt-reason').value = 'زايد';
        document.querySelector('[data-rt-dest="owner"]').click();
        document.querySelector('#rt-qty').value = 'abc';
      });
      const zero = await save('#matreturn/r4-buy', () => {
        document.querySelector('#rt-reason').value = 'زايد';
        document.querySelector('[data-rt-dest="owner"]').click();
        document.querySelector('#rt-qty').value = '0';
      });
      const frac = await save('#matreturn/r4-buy', () => {
        document.querySelector('#rt-reason').value = 'زايد';
        document.querySelector('[data-rt-dest="owner"]').click();
        document.querySelector('#rt-qty').value = '1.5';
      });
      const comma = await save('#matreturn/r4-buy', () => {
        document.querySelector('#rt-reason').value = 'زايد';
        document.querySelector('[data-rt-dest="owner"]').click();
        document.querySelector('#rt-qty').value = '1,000';
      });
      const arabic = await save('#matreturn/r4-buy', () => {
        document.querySelector('#rt-reason').value = 'كمية';
        document.querySelector('[data-rt-dest="owner"]').click();
        document.querySelector('#rt-qty').value = '١٢';
      });
      const saved = get(K.entries, []).find(e => e.returnsEntryId === 'r4-buy' && e.returnQty === 12);
      location.hash = '#matreturn/r4-bare';
      render();
      const bare = (document.querySelector('#rt-foreman') || {}).value || 'hidden';
      document.querySelector('[data-rt-dest="foreman"]').click();
      const barePick = (document.querySelector('#rt-foreman') || {}).value || '';
      location.hash = '#matreturn/r4-gone';
      render();
      document.querySelector('[data-rt-dest="foreman"]').click();
      const gone = (document.querySelector('#rt-foreman') || {}).value || '';
      location.hash = '#matreturn/r4-bare';
      render();
      document.querySelector('[data-rt-dest="vendorCredit"]').click();
      document.querySelector('#rt-reason').value = 'بدون اسم';
      document.querySelector('#rt-amount').value = '1000';
      document.querySelector('#rt-amount').dispatchEvent(new Event('input', { bubbles: true }));
      document.querySelector('#rt-save').click();
      await new Promise(r => setTimeout(r, 30));
      return {
        reason: reason.msg, dest: dest.msg, foreman, pre, qty: qty.msg, zero: zero.msg, frac: frac.msg, comma: comma.msg,
        arabic: arabic.msg, saved: saved && saved.returnQty, bare, barePick, gone,
        vendor: msg(), error: !!document.querySelector('#render-error'),
      };
    })()`);
    check('O6: approved errors for reason, destination, foreman, quantity, a deleted foreman, and a nameless vendor', !!(o6
      && o6.reason === 'سبب المرتجع مطلوب'
      && o6.dest === 'جهة الاسترداد غير صالحة'
      && o6.foreman === 'اختر خلفة لاستلام النقد'
      && o6.pre === 'f-hassan'
      && o6.qty === 'الكمية يجب أن تكون رقماً صحيحاً موجباً'
      && o6.zero === o6.qty && o6.frac === o6.qty && o6.comma === o6.qty
      && o6.saved === 12
      && o6.bare === 'hidden' && o6.barePick === '' && o6.gone === ''
      && o6.vendor === 'رصيد البائع يحتاج اسم بائع على الشراء'
      && !o6.error));
    const o5 = await on.ev(`(async () => {
      location.hash = '#matreturn/r4-buy';
      render();
      const before = get(K.entries, []).length;
      document.querySelector('#rt-amount').value = '1000001';
      document.querySelector('#rt-amount').dispatchEvent(new Event('input', { bubbles: true }));
      document.querySelector('#rt-reason').value = 'زيادة';
      document.querySelector('[data-rt-dest="owner"]').click();
      document.querySelector('#rt-save').click();
      await new Promise(r => setTimeout(r, 30));
      const left = get(K.entries, []).filter(e => e.returnsEntryId === 'r4-buy' && !e.isReversal).length;
      return {
        msg: (document.querySelector('#rt-msg') || {}).textContent || '',
        grew: get(K.entries, []).length > before && left > 1,
        error: !!document.querySelector('#render-error'),
      };
    })()`);
    check('O5: over the cap shows the Arabic sentence and saves nothing', !!(o5 && o5.msg === 'مجموع المرتجعات أكبر من قيمة الشراء' && !o5.grew && !o5.error));
    const o5b = await on.ev(`(async () => {
      const before = (document.querySelector('#rt-msg') || {}).textContent || '';
      const amount = (document.querySelector('#rt-amount') || {}).value || '';
      dispatchEvent(new HashChangeEvent('hashchange'));
      const kept = (document.querySelector('#rt-msg') || {}).textContent || '';
      const amount2 = (document.querySelector('#rt-amount') || {}).value || '';
      const reason = (document.querySelector('#rt-reason') || {}).value || '';
      document.querySelector('[data-rt-dest="owner"]').click();
      const cleared = (document.querySelector('#rt-msg') || {}).textContent || '';
      document.querySelector('#rt-save').click();
      await new Promise(r => setTimeout(r, 40));
      const again = (document.querySelector('#rt-msg') || {}).textContent || '';
      document.querySelector('[data-rt-dest="foreman"]').click();
      document.querySelector('#rt-save').click();
      await new Promise(r => setTimeout(r, 40));
      const beforePick = (document.querySelector('#rt-msg') || {}).textContent || '';
      const sel = document.querySelector('#rt-foreman');
      sel.value = 'f-ali';
      sel.dispatchEvent(new Event('change', { bubbles: true }));
      const afterPick = (document.querySelector('#rt-msg') || {}).textContent || '';
      location.hash = '#detail/r4-buy';
      render();
      location.hash = '#matreturn/r4-buy';
      render();
      const revisit = (document.querySelector('#rt-msg') || {}).textContent || '';
      return { before, kept, amount, amount2, reason, cleared, again, beforePick, afterPick, revisit };
    })()`);
    check('O5b: the return message survives a repaint, a destination tap clears it, a foreman pick clears it, and the next save replaces it', !!(o5b && o5b.before === 'مجموع المرتجعات أكبر من قيمة الشراء' && o5b.kept === o5b.before && o5b.amount2 === o5b.amount && o5b.reason === 'زيادة' && o5b.cleared === '' && o5b.again === o5b.before && o5b.beforePick === o5b.before && o5b.afterPick === '' && o5b.revisit === ''));
    const o4 = await on.ev(`(async () => {
      const reason = 'ر'.repeat(500);
      location.hash = '#matreturn/r4-buy';
      render();
      const amount = document.querySelector('#rt-amount');
      amount.value = '200000';
      amount.dispatchEvent(new Event('input', { bubbles: true }));
      document.querySelector('#rt-reason').value = reason;
      document.querySelector('#rt-qty').value = '';
      document.querySelector('[data-rt-dest="owner"]').click();
      document.querySelector('#rt-save').click();
      await new Promise(r => setTimeout(r, 50));
      const row = get(K.entries, []).find(e => e.returnsEntryId === 'r4-buy' && e.refundTo === 'owner' && e.amount === 200000 && !e.isReversal && e.returnReason === reason);
      location.hash = '#project/p-school';
      render();
      const list = [...document.querySelectorAll('#main .entry')].find(el => (el.innerText || '').indexOf('ر'.repeat(20)) >= 0);
      const listText = list ? list.innerText : '';
      location.hash = '#detail/' + (row && row.id);
      render();
      const detail = document.querySelector('#main').innerText || '';
      location.hash = '#project/p-school';
      render();
      const card = document.querySelector('#main').innerText || '';
      set(K.role, 'site');
      render();
      const site = document.querySelector('#main').innerText || '';
      set(K.role, 'owner');
      return {
        date: row && row.entryDate,
        today: today(),
        qty: row && row.returnQty,
        clipped: listText.indexOf('…') >= 0 && listText.indexOf(reason) < 0,
        full: detail.indexOf(reason) >= 0,
        card: card.indexOf('المشتريات') >= 0 && card.indexOf('المرتجعات') >= 0 && card.indexOf('الصافي') >= 0,
        siteFell: site.indexOf('مواد') >= 0,
        error: !!document.querySelector('#render-error'),
      };
    })()`);
    if (!(o4 && o4.date === o4.today && o4.clipped && o4.full && o4.card)) console.log('O4 ' + JSON.stringify(o4));
    check('O4: a 200,000 owner return uses today, clips the list, and shows the project lines', !!(o4 && o4.date === o4.today && o4.date === setup.today && o4.qty === undefined && o4.clipped && o4.full && o4.card && o4.siteFell && !o4.error));
    const o16 = await on.ev(`(async () => {
      location.hash = '#matreturn/r4-bare';
      render();
      const before = get(K.entries, []).filter(e => e.returnsEntryId === 'r4-bare').length;
      const amount = document.querySelector('#rt-amount');
      amount.value = '1000';
      amount.dispatchEvent(new Event('input', { bubbles: true }));
      document.querySelector('#rt-reason').value = 'واحد';
      document.querySelector('[data-rt-dest="owner"]').click();
      const button = document.querySelector('#rt-save');
      button.click();
      button.click();
      await new Promise(r => setTimeout(r, 50));
      const after = get(K.entries, []).filter(e => e.returnsEntryId === 'r4-bare' && !e.isReversal);
      return { before, count: after.length, ids: after.map(e => e.id), disabled: button.disabled };
    })()`);
    check('O16: two taps on حفظ write one row', !!(o16 && o16.before === 0 && o16.count === 1 && o16.ids[0] === o16.ids[0]));
    const o11 = await on.ev(`(async () => {
      const projects = get(K.projects, []);
      try {
      const school = projects.find(p => p.id === 'p-school');
      const archived = projects.map(p => p.id === 'p-school' ? Object.assign({}, p, { status: 'archived' }) : p);
      await set(K.projects, archived);
      location.hash = '#detail/r4-buy';
      render();
      const button = document.querySelectorAll('[data-matreturn]').length;
      location.hash = '#matreturn/r4-buy';
      render();
      const closed = document.querySelector('#main').innerText || '';
      await set(K.projects, projects);
      location.hash = '#matreturn/r4-buy';
      render();
      const open = !!document.querySelector('#rt-save');
      const amount = document.querySelector('#rt-amount');
      const reason = document.querySelector('#rt-reason');
      if (amount) amount.value = '1000';
      if (reason) reason.value = 'سباق';
      const dest = document.querySelector('[data-rt-dest="owner"]');
      if (dest) dest.click();
      await set(K.projects, archived);
      const before = get(K.entries, []).length;
      const save = document.querySelector('#rt-save');
      if (save) save.click();
      await new Promise(r => setTimeout(r, 40));
      const raced = document.querySelector('#main').innerText || '';
      const grew = get(K.entries, []).length > before;
      await set(K.projects, projects.filter(p => p.id !== 'p-school'));
      location.hash = '#matreturn/r4-buy';
      render();
      const open2 = !!document.querySelector('#rt-save');
      if (open2) {
        document.querySelector('#rt-save').click();
        await new Promise(r => setTimeout(r, 40));
      }
      const missing = document.querySelector('#main').innerText || '';
      await set(K.projects, projects);
      return { button, closed: closed.indexOf('القيد غير متاح') >= 0, open, raced: raced.indexOf('القيد غير متاح') >= 0, grew, missing: missing.indexOf('القيد غير متاح') >= 0 };
    } catch (err) {
      await set(K.projects, projects);
      return { threw: String(err && err.message || err) };
    }
    })()`);
    if (!(o11 && o11.button === 0 && o11.closed && o11.open && o11.raced && !o11.grew && o11.missing)) console.log('O11 ' + JSON.stringify(o11));
    check('O11: an archived or missing project has no button, and a save in flight writes nothing', !!(o11 && o11.button === 0 && o11.closed && o11.open && o11.raced && !o11.grew && o11.missing));
    const o12 = await on.ev(`(() => {
      const row = get(K.entries, []).find(e => e.returnsEntryId === 'r4-buy' && e.returnQty === 12 && !e.isReversal);
      location.hash = '#detail/' + row.id;
      render();
      const owner = document.querySelector('#main').innerText || '';
      const ownerRev = !!document.querySelector('[data-rev="' + row.id + '"]');
      set(K.role, 'site');
      render();
      const site = document.querySelector('#main').innerText || '';
      const siteRev = !!document.querySelector('[data-rev="' + row.id + '"]');
      set(K.role, 'owner');
      const plain = get(K.entries, []).find(e => e.returnsEntryId === 'r4-bare' && !e.isReversal);
      location.hash = '#detail/' + plain.id;
      render();
      const noQty = document.querySelector('#main').innerText || '';
      set(K.role, 'site');
      render();
      const siteNo = document.querySelector('#main').innerText || '';
      set(K.role, 'owner');
      return {
        ownerReason: owner.indexOf('سبب المرتجع') >= 0,
        ownerDest: owner.indexOf('جهة الاسترداد') >= 0 && owner.indexOf('نقداً للمالك') >= 0,
        ownerLink: owner.indexOf('عرض قيد الشراء') >= 0,
        ownerRev,
        ownerQty: owner.indexOf('الكمية') >= 0,
        siteReason: site.indexOf('سبب المرتجع') >= 0,
        siteDest: site.indexOf('جهة الاسترداد') >= 0,
        siteRev,
        siteQty: site.indexOf('الكمية') >= 0,
        noQty: noQty.indexOf('الكمية') < 0 && siteNo.indexOf('الكمية') < 0,
      };
    })()`);
    if (!(o12 && o12.ownerReason && o12.ownerDest && o12.ownerLink && o12.ownerRev && o12.ownerQty && o12.siteReason && !o12.siteDest && !o12.siteRev && o12.siteQty && o12.noQty)) console.log('O12 ' + JSON.stringify(o12));
    check('O12: the owner sees destination and عكس; the site user does not; الكمية only when entered', !!(o12 && o12.ownerReason && o12.ownerDest && o12.ownerLink && o12.ownerRev && o12.ownerQty && o12.siteReason && !o12.siteDest && !o12.siteRev && o12.siteQty && o12.noQty));
    const o14 = await on.ev(`(() => {
      set(K.role, 'owner');
      location.hash = '#detail/r4-buy';
      render();
      const html = document.querySelector('#main').innerHTML || '';
      const text = document.querySelector('#main').innerText || '';
      const block = (document.querySelector('[data-matreturn-block]') || {}).textContent || '';
      set(K.role, 'site');
      render();
      const site = document.querySelector('#main').innerText || '';
      const siteHtml = document.querySelector('#main').innerHTML || '';
      set(K.role, 'owner');
      return {
        left: text.indexOf('المتبقي للمرتجع') >= 0,
        badge: text.indexOf('له مرتجع') >= 0,
        list: text.indexOf('المرتجعات') >= 0 && text.indexOf('عرض المرتجع') >= 0,
        note: block === '${D9}',
        bdi: html.indexOf('<bdi class="num">') >= 0,
        siteNote: site.indexOf('${D9}') >= 0,
        siteDest: site.indexOf('نقداً للمالك') >= 0 || site.indexOf('جهة الاسترداد') >= 0,
        siteList: site.indexOf('عرض المرتجع') >= 0,
        siteBdi: siteHtml.indexOf('<bdi class="num">') >= 0,
        block: (document.querySelector('[data-matreturn-block]') || {}).textContent || '',
        role: me().role,
      };
    })()`);
    if (!(o14 && o14.left && o14.badge && o14.list && o14.note && o14.bdi && !o14.siteNote && !o14.siteDest && o14.siteList && o14.siteBdi)) console.log('O14 ' + JSON.stringify(o14));
    check('O14: remaining, badge, return rows, owner-only D9 note, and a bdi date', !!(o14 && o14.left && o14.badge && o14.list && o14.note && o14.bdi && !o14.siteNote && !o14.siteDest && o14.siteList && o14.siteBdi));
    on.hold(true);
    await on.ev(`(() => { set(K.role, 'owner'); location.hash = '#detail/r4-buy'; render(); setTimeout(() => { const b = document.querySelector('[data-rev="r4-buy"]'); if (b) b.click(); }, 0); return 1; })()`);
    for (let i = 0; i < 30 && on.dialogs.length === 0; i++) await sleep(50);
    const first = on.dialogs[0];
    if (first) await on.send('Page.handleJavaScriptDialog', { accept: false });
    on.hold(false);
    check('O7: عكس on a purchase with a live return alerts D9 and does not prompt', !!(first && first.type === 'alert' && first.message === D9 && on.dialogs.every(d => d.type !== 'prompt')));
    on.dialogs.length = 0;
    on.hold(true);
    await on.ev(`(async () => {
      const owner = me();
      set(K.role, 'owner');
      const buy = get(K.entries, []).find(e => e.id === 'r4-site');
      const ret = Ledger.makeReturn(buy, { user: owner, id: 'r4-site-ret', amount: 1000, reason: 'موقع', refundTo: 'owner', now: Date.now(), deviceId: 'r4', entryDate: today() });
      await set(K.entries, get(K.entries, []).concat([ret]));
      set(K.role, 'site');
      location.hash = '#detail/r4-site';
      render();
      setTimeout(() => { const b = document.querySelector('[data-rev="r4-site"]'); if (b) b.click(); }, 0);
      return 1;
    })()`);
    for (let i = 0; i < 20 && on.dialogs.length === 0; i++) await sleep(50);
    const siteBlocked = on.dialogs[0];
    if (siteBlocked) await on.send('Page.handleJavaScriptDialog', { accept: false });
    on.hold(false);
    const siteHadReturn = await on.ev(`get(K.entries, []).some(e => e.returnsEntryId === 'r4-site' && !e.isReversal)`);
    if (!(siteBlocked && siteBlocked.type === 'alert' && siteBlocked.message === D9)) console.log('O7s ' + JSON.stringify({ siteBlocked, siteHadReturn, dialogs: on.dialogs }));
    check('O7s: a site user who recorded the purchase gets the same alert and no prompt', !!(siteBlocked && siteBlocked.type === 'alert' && siteBlocked.message === D9 && siteHadReturn && on.dialogs.every(d => d.type !== 'prompt')));
    const o7 = await on.ev(`(async () => {
      set(K.role, 'owner');
      const lives = get(K.entries, []).filter(e => e.returnsEntryId === 'r4-buy' && e.entryType === 'materialReturn' && !e.isReversal && !get(K.entries, []).some(r => r.reversesEntryId === e.id));
      let reversed = 0;
      for (const ret of lives) {
        location.hash = '#detail/' + ret.id;
        render();
        const button = document.querySelector('[data-rev="' + ret.id + '"]');
        if (!button) continue;
        button.click();
        reversed += 1;
        await new Promise(r => setTimeout(r, 40));
      }
      location.hash = '#detail/r4-buy';
      render();
      const purchaseButton = document.querySelector('[data-rev="r4-buy"]');
      if (purchaseButton) purchaseButton.click();
      await new Promise(r => setTimeout(r, 40));
      const purchaseReversed = get(K.entries, []).some(e => e.reversesEntryId === 'r4-buy');
      return { reversed, purchaseReversed };
    })()`);
    check('O7: reversing the return, then the purchase, succeeds', !!(o7 && o7.reversed && o7.purchaseReversed));
    const o7b = await on.ev(`(async () => {
      try {
      const now = Date.now();
      const owner = me();
      const buy = {
        id: 'r4-refused-buy', projectId: 'p-school', direction: 'expense', entryType: 'materials', amount: 1000000,
        currency: 'IQD', entryDate: '2026-12-01', description: 'مرفوض', partyName: 'شركة النور', isReversal: false,
        createdAtDevice: now, createdBy: owner.uid, createdByName: 'أمير', deviceId: 'r4',
      };
      const ret = Ledger.makeReturn(buy, { user: owner, id: 'r4-refused-ret', amount: 1000, reason: 'مرفوض', refundTo: 'owner', now, deviceId: 'r4', entryDate: '2026-12-02' });
      await set(K.entries, get(K.entries, []).concat([buy, ret]));
      await set(K.syncErrors, Object.assign({}, get(K.syncErrors, {}) || {}, { 'r4-refused-ret': 'server' }));
      location.hash = '#detail/r4-refused-buy';
      render();
      document.querySelector('[data-rev="r4-refused-buy"]').click();
      await new Promise(r => setTimeout(r, 40));
      const reversed = get(K.entries, []).some(e => e.reversesEntryId === 'r4-refused-buy');
      return { reversed, prompted: false };
      } catch (err) { return { threw: String(err && err.message || err) }; }
    })()`);
    if (!(o7b && o7b.reversed)) console.log('O7b ' + JSON.stringify(o7b));
    check('O7b: a refused return does not block the purchase reversal', !!(o7b && o7b.reversed));
    on.dialogs.length = 0;
    const o41 = await on.ev(`(async () => {
      const now = Date.now();
      const owner = me();
      const buy = {
        id: 'r4-mis-buy', projectId: 'p-school', direction: 'expense', entryType: 'materials', amount: 100000,
        currency: 'IQD', entryDate: '2026-12-01', description: 'نسخ', partyName: 'شركة النور', isReversal: false,
        createdAtDevice: now, createdBy: owner.uid, createdByName: 'أمير', deviceId: 'r4',
      };
      const ret = Ledger.makeReturn(buy, { user: owner, id: 'r4-mis-ret', amount: 1000, reason: 'نسخ', refundTo: 'owner', now, deviceId: 'r4', entryDate: '2026-12-02' });
      await set(K.entries, get(K.entries, []).concat([buy, ret]));
      const orig = Ledger.makeReversal;
      Ledger.makeReversal = function (row, ctx) {
        const made = orig(row, ctx);
        if (row && row.entryType === 'materialReturn') made.returnReason = 'غير';
        return made;
      };
      location.hash = '#detail/r4-mis-ret';
      render();
      document.querySelector('[data-rev="r4-mis-ret"]').click();
      await new Promise(r => setTimeout(r, 80));
      Ledger.makeReversal = orig;
      return { saved: get(K.entries, []).some(e => e.reversesEntryId === 'r4-mis-ret') };
    })()`);
    const mismatch = on.dialogs.filter(row => row.type === 'alert').pop();
    if (!(mismatch && mismatch.message === 'قيد العكس يجب أن ينسخ حقول المرتجع' && o41 && o41.saved === false)) console.log('O41 ' + JSON.stringify({ mismatch, o41, dialogs: on.dialogs }));
    check('O41: a reversal that fails the return-field check alerts the Arabic sentence', !!(mismatch && mismatch.message === 'قيد العكس يجب أن ينسخ حقول المرتجع' && mismatch.message.indexOf('REVERSAL_RETURN_FIELD_MISMATCH') < 0 && o41 && o41.saved === false));
    const o13 = await on.ev(`(async () => {
      const now = Date.now();
      const owner = me();
      const buy = {
        id: 'r4-old-buy', projectId: 'p-school', direction: 'expense', entryType: 'materials', amount: 500000,
        currency: 'IQD', entryDate: '2026-11-01', description: 'قديم', partyName: 'شركة النور', isReversal: false,
        createdAtDevice: now, createdBy: owner.uid, createdByName: 'أمير', deviceId: 'r4',
      };
      const ret = Ledger.makeReturn(buy, { user: owner, id: 'r4-old-ret', amount: 1000, reason: 'قديم', refundTo: 'owner', now: now + 1, deviceId: 'r4', entryDate: '2026-11-02' });
      const fillers = [];
      for (let i = 0; i < 10; i++) {
        fillers.push({
          id: 'r4-new-' + i, projectId: 'p-school', direction: 'expense', entryType: 'expense', amount: 1000,
          currency: 'IQD', entryDate: '2026-12-0' + (i < 9 ? i + 1 : 9), description: 'جديد ' + i, partyName: '',
          isReversal: false, createdAtDevice: now + 10 + i, createdBy: owner.uid, createdByName: 'أمير', deviceId: 'r4',
        });
      }
      await set(K.entries, get(K.entries, []).concat([buy, ret], fillers));
      location.hash = '#detail/r4-old-ret';
      render();
      const had = !!document.querySelector('[data-rev="r4-old-ret"]');
      document.querySelector('[data-rev="r4-old-ret"]').click();
      await new Promise(r => setTimeout(r, 40));
      render();
      const still = !!document.querySelector('[data-rev="r4-old-ret"]');
      location.hash = '#detail/r4-old-buy';
      render();
      const purchaseButton = !!document.querySelector('[data-rev="r4-old-buy"]');
      document.querySelector('[data-rev="r4-old-buy"]').click();
      await new Promise(r => setTimeout(r, 40));
      const purchaseReversed = get(K.entries, []).some(e => e.reversesEntryId === 'r4-old-buy');
      return { had, still, purchaseButton, purchaseReversed };
    })()`);
    check('O13: عكس on an old return, then none on the reversed return, then عكس on the purchase', !!(o13 && o13.had && !o13.still && o13.purchaseButton && o13.purchaseReversed));
    const cards = await on.ev(`(async () => {
      const now = Date.now();
      const owner = me();
      function buy(id, foremanId, amount, date) {
        return {
          id, projectId: 'p-school', direction: 'expense', entryType: 'materials', amount, currency: 'IQD',
          entryDate: date, description: id, partyName: 'شركة النور', isReversal: false, foremanId,
          createdAtDevice: now, createdBy: owner.uid, createdByName: 'أمير', deviceId: 'r4',
        };
      }
      const hassanBuy = buy('r4-h-buy', 'f-hassan', 1500000, '2026-12-06');
      const toAli = Ledger.makeReturn(hassanBuy, { user: owner, id: 'r4-h-ali', amount: 100000, reason: 'تالف', refundTo: 'foreman', foremanId: 'f-ali', now, deviceId: 'r4', entryDate: '2026-12-07' });
      const toOwner = Ledger.makeReturn(hassanBuy, { user: owner, id: 'r4-h-own', amount: 50000, reason: 'زايد', refundTo: 'owner', now: now + 1, deviceId: 'r4', entryDate: '2026-12-07' });
      await set(K.foremanMoves, [
        { id: 'mv-h', foremanId: 'f-hassan', kind: 'advance', amount: 3000000, entryDate: '2026-12-01', createdAtDevice: now },
        { id: 'mv-a', foremanId: 'f-ali', kind: 'advance', amount: 500000, entryDate: '2026-12-01', createdAtDevice: now },
      ]);
      await set(K.entries, get(K.entries, []).concat([hassanBuy, toAli, toOwner]));
      function read(id) {
        location.hash = '#foreman/' + id;
        render();
        return document.querySelector('#main').innerText || '';
      }
      const beforeHassan = read('f-hassan');
      const ali = read('f-ali');
      location.hash = '#foremen';
      render();
      const list = document.querySelector('#main').innerText || '';
      return {
        hassan: beforeHassan,
        ali,
        list,
        error: !!document.querySelector('#render-error'),
      };
    })()`);
    check('O8: Hassan keeps his figures and shows both notes; Ali shows the cash line and no note', !!(cards && !cards.error
      && cards.hassan.indexOf('مرتجع مواد من هذه العهدة: النقد استلمه المالك') >= 0
      && cards.hassan.indexOf('مرتجع مواد من هذه العهدة: النقد استلمه علي') >= 0
      && cards.hassan.indexOf('3,000,000') >= 0
      && cards.hassan.indexOf('1,500,000') >= 0
      && cards.ali.indexOf('مرتجع مواد من هذه العهدة') < 0
      && cards.ali.indexOf('نقد مرتجع مستلم') >= 0
      && cards.ali.indexOf('500,000') >= 0
      && cards.ali.indexOf('600,000') >= 0));
    check('O18: Ali spent is 0 and the cash is 100,000; Hassan still has آخر مصروف and Ali does not', !!(cards
      && cards.ali.indexOf('مجموع المصروف') >= 0
      && /مجموع المصروف\s*0/.test(cards.ali.replace(/,/g, ''))
      && cards.ali.indexOf('100,000') >= 0
      && /المتبقي معه\s*600,000/.test(cards.ali)
      && /المتبقي معه\s*1,500,000/.test(cards.hassan)
      && /المتبقي معه\s*600,000/.test(cards.list.split('علي')[1] || '')
      && cards.list.indexOf('آخر مصروف') >= 0
      && cards.list.indexOf('حسن') >= 0
      && cards.list.split('علي')[1].indexOf('آخر مصروف') < 0));
    const o9 = await on.ev(`(async () => {
      location.hash = '#foreman/f-ali';
      render();
      const text = document.querySelector('#main').innerText || '';
      const beforeEntries = get(K.entries, []);
      const ret = beforeEntries.find(e => e.id === 'r4-h-ali');
      const rev = Ledger.makeReversal(ret, { user: me(), reason: 'تصحيح', now: Date.now(), deviceId: 'r4', entryDate: today() });
      await set(K.entries, beforeEntries.concat([rev]));
      location.hash = '#foreman/f-ali';
      render();
      const html = document.querySelector('#main').innerHTML || '';
      const after = document.querySelector('#main').innerText || '';
      const summary = html.slice(0, html.indexOf('<h2>السلف</h2>'));
      await set(K.entries, beforeEntries);
      return {
        text,
        expense: text.indexOf('لا توجد مصاريف') >= 0,
        label: text.indexOf('مرتجع مواد') >= 0,
        reason: text.indexOf('تالف') >= 0,
        card: html.indexOf('<h2>نقد مرتجع مستلم</h2>') >= 0,
        reversal: after.indexOf('تصحيح (قيد عكسي) · مرتجع مواد') >= 0,
        lineGone: summary.indexOf('نقد مرتجع مستلم') < 0,
      };
    })()`);
    check('O9: Ali history labels the return under نقد مرتجع مستلم and المصاريف is empty', !!(o9 && o9.expense && o9.label && o9.reason && o9.text.indexOf('مصروف') >= 0));
    check('O9b: reversing the only return keeps the history card and drops the cash line', !!(o9 && o9.card && o9.reversal && o9.lineGone));
    const o15 = await on.ev(`(() => {
      const DIG = /[0-9\\u0660-\\u0669\\u06F0-\\u06F9][0-9\\u0660-\\u0669\\u06F0-\\u06F9,\\u066C]*/g;
      function bad(t) {
        if (/[\\u0660-\\u0669\\u06F0-\\u06F9]/.test(t)) return 'arabic-digit';
        if (/[,\\u066C]/.test(t)) return /^\\d{1,3}(,\\d{3})+$/.test(t) ? '' : 'bad-grouping';
        return t.length >= 4 ? 'ungrouped' : '';
      }
      const screens = ['#matreturn/r4-gone', '#detail/r4-h-buy', '#detail/r4-h-ali', '#project/p-school', '#foreman/f-hassan', '#foreman/f-ali'];
      const found = [];
      for (const hash of screens) {
        location.hash = hash;
        render();
        const root = document.querySelector('#main');
        const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
        for (let n = walker.nextNode(); n; n = walker.nextNode()) {
          const el = n.parentElement;
          if (!el || el.closest('bdi, script, style')) continue;
          if (/^\\d{4}-\\d{2}-\\d{2}/.test(String(el.textContent || '').trim())) continue;
          if (el.closest('.entry') && / · \\d{4}-\\d{2}-\\d{2}/.test(String(el.textContent || ''))) continue;
          const hits = String(n.nodeValue).match(DIG) || [];
          for (const token of hits) {
            const why = bad(token);
            if (why) found.push({ hash, token, why, ctx: el.textContent.slice(0, 40) });
          }
        }
      }
      return { bad: found.slice(0, 6), missing: false };
    })()`);
    if (o15 && o15.bad && o15.bad.length) console.log('O15 ' + JSON.stringify(o15.bad));
    check('O15: the separator scan is clean on the return screens', !!(o15 && !o15.missing && o15.bad && o15.bad.length === 0));
    const o19 = await on.ev(`(async () => {
      let text = '';
      const orig = URL.createObjectURL;
      URL.createObjectURL = blob => { text = blob; return 'blob:r4'; };
      location.hash = '#home';
      render();
      document.querySelector('#csv').click();
      URL.createObjectURL = orig;
      const body = text && text.text ? await text.text() : '';
      const line = body.split('\\r\\n').find(row => row.indexOf('نقداً للخلفة (علي)') >= 0) || '';
      return { line, dotted: line.indexOf(' · ') >= 0 && line.indexOf('100000') >= 0 };
    })()`);
    check('O19: the home CSV names the foreman and the purchase reference', !!(o19 && o19.dotted));
    await on.ev(`(() => { set(K.role, 'owner'); location.hash = '#detail/r4-h-buy'; render(); return 1; })()`);
    shots.push(await on.shot('2b-owner-purchase'));
    await on.ev(`(() => { set(K.role, 'site'); location.hash = '#detail/r4-h-buy'; render(); return 1; })()`);
    shots.push(await on.shot('2f-site-purchase'));
    await on.ev(`(() => { set(K.role, 'owner'); location.hash = '#foreman/f-hassan'; render(); return 1; })()`);
    shots.push(await on.shot('4a-hassan'));
    await on.ev(`(() => { location.hash = '#foreman/f-ali'; render(); return 1; })()`);
    shots.push(await on.shot('4b-ali'));
    await on.ev(`(() => { location.hash = '#foremen'; render(); return 1; })()`);
    shots.push(await on.shot('4b-list'));
    console.log('R4 shots ' + shots.join(' '));
  } finally {
    await on.close();
  }
  const again = await openReturnsPage(opts.port, { patch: false, base: opts.base });
  try {
    const still = await again.ev(`(async () => {
      const text = await (await fetch('ledger.js', { cache: 'reload' })).text();
      return { running: Ledger.RETURNS_ON, hits: text.split('const RETURNS_ON = false;').length - 1 };
    })()`);
    if (!(still && still.running === false && still.hits === 1)) console.log('O17 again ' + JSON.stringify(still));
    check('O17: after the flag-on context closes, a fresh page still serves false', !!(diskOff && still && still.running === false && still.hits === 1));
  } finally {
    await again.close();
  }
}

module.exports = { runReturnsBrowser, openReturnsPage };

if (require.main === module) {
  const { openChrome } = require('./chrome-debug.js');
  const { spawn } = require('child_process');
  (async () => {
    const server = spawn('python3', ['-m', 'http.server', '8765', '--bind', '127.0.0.1', '--directory', 'public'], { stdio: 'ignore' });
    const opened = await openChrome({ userDataDir: '/tmp/aj-chrome-r4-' + Date.now() });
    const results = [];
    const check = (name, ok) => { results.push([name, !!ok]); console.log((ok ? 'PASS ' : 'FAIL ') + name); };
    try {
      await runReturnsBrowser({ port: opened.port, check, base: 'http://127.0.0.1:8765/' });
    } finally {
      opened.chrome.kill();
      server.kill();
    }
    const passed = results.filter(row => row[1]).length;
    console.log('returns checks: ' + passed + '/' + results.length);
    process.exit(passed === results.length ? 0 : 1);
  })().catch(err => { console.error(err); process.exit(2); });
}
