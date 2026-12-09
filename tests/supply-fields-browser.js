'use strict';

const { openReturnsPage } = require('./materials-return-browser.js');

/**
 * Flag-off purchase form, entry list and entry card. The served ledger stays off.
 * @param {{ port: number, check: (name: string, ok: boolean) => void, base: string }} opts
 */
async function runSupplyBrowser(opts) {
  const check = opts.check;
  const page = await openReturnsPage(opts.port, { patch: false, base: opts.base });
  try {
    const flag = await page.ev(`Ledger.SUPPLY_ON === false && Ledger.RETURNS_ON === false`);
    check('S1b: Ledger.SUPPLY_ON is false', flag === true);

    const form = await page.ev(`(() => {
      location.hash = '#entry';
      render();
      const pill = document.querySelector('#main button.pill[data-type="materials"]');
      if (pill) pill.click();
      const root = document.querySelector('#main');
      const fields = root ? [...root.querySelectorAll('input, textarea, select')] : [];
      const names = fields.map(el => (el.id || '') + ' ' + (el.getAttribute('name') || ''));
      const text = root ? root.innerText || '' : '';
      return {
        qty: names.some(name => /(^|\\s)qty(\\s|$)/.test(name)),
        unit: names.some(name => /(^|\\s)unit(\\s|$)/.test(name)),
        label: text.indexOf('الوحدة') >= 0,
        error: !!document.querySelector('#render-error'),
      };
    })()`);
    check(
      'S1b: purchase form has no qty or unit field and no الوحدة label',
      !!(form && form.qty === false && form.unit === false && form.label === false && !form.error),
    );

    const shown = await page.ev(`(async () => {
      const prev = get(K.entries, []);
      const owner = me();
      const row = {
        id: 's1b-buy', projectId: 'p-school', direction: 'expense', entryType: 'materials',
        amount: 2400000, currency: 'IQD', entryDate: '2026-10-21', description: 's1b-brick',
        partyName: 'Acme', isReversal: false, createdAtDevice: 1, createdBy: owner.uid,
        createdByName: 'أمير', deviceId: 's1b', qty: 16000, unit: 'S1BUNIT',
      };
      await set(K.entries, prev.concat([row]));
      location.hash = '#entries/p-school';
      render();
      const list = document.querySelector('#entry-list');
      const listText = list ? list.innerText || '' : '';
      const listHtml = list ? list.innerHTML || '' : '';
      location.hash = '#detail/s1b-buy';
      render();
      const card = document.querySelector('#main');
      const cardText = card ? card.innerText || '' : '';
      await set(K.entries, prev);
      render();
      function leaks(text) {
        return text.indexOf('16000') >= 0 || text.indexOf('16,000') >= 0 || text.indexOf('S1BUNIT') >= 0;
      }
      return {
        listed: listHtml.indexOf('detail/s1b-buy') >= 0,
        listLeak: leaks(listText) || leaks(listHtml),
        cardBrick: cardText.indexOf('s1b-brick') >= 0,
        cardLeak: leaks(cardText),
        error: !!document.querySelector('#render-error'),
      };
    })()`);
    if (!(shown && shown.listed && shown.cardBrick && !shown.listLeak && !shown.cardLeak && !shown.error)) {
      console.log('S1b display ' + JSON.stringify(shown));
    }
    check(
      'S1b: a purchase qty and unit are absent from the entry list and the entry card',
      !!(shown && shown.listed && shown.cardBrick && !shown.listLeak && !shown.cardLeak && !shown.error),
    );
  } finally {
    await page.close();
  }
}

module.exports = { runSupplyBrowser };
