'use strict';

const fs = require('fs');
const path = require('path');
const vm = require('vm');

const LEDGER = path.join(__dirname, '..', '..', 'public', 'ledger.js');
const FLAG_OFF = 'const RETURNS_ON = false;';
const FLAG_ON = 'const RETURNS_ON = true;';
const RETURN_PREFIX = 'return { ENTRY_TYPES, DEFAULT_POLICY, MAX_AMOUNT_IQD, PROJECT_ENTRY_PAGE,';
const RETURN_PREFIX_EXPOSED = 'return { foremanCustodyRows, ENTRY_TYPES, DEFAULT_POLICY, MAX_AMOUNT_IQD, PROJECT_ENTRY_PAGE,';

/**
 * @param {string} src
 * @param {string} literal
 * @returns {number}
 */
function countLiteral(src, literal) {
  let count = 0;
  let from = 0;
  while (from <= src.length) {
    const at = src.indexOf(literal, from);
    if (at < 0) return count;
    count += 1;
    from = at + literal.length;
  }
  return count;
}

/**
 * One evaluation. The flag patch always runs. The custody exposure runs in the
 * same evaluation when asked, so kind labels and RETURNS_ON come from one copy.
 * @param {{ exposeForemanCustodyRows?: boolean }} [opts]
 */
function load(opts) {
  const src = fs.readFileSync(LEDGER, 'utf8');
  if (countLiteral(src, FLAG_OFF) !== 1) throw new Error('RETURNS_ON literal missing');
  let patched = src.replace(FLAG_OFF, FLAG_ON);
  if (opts && opts.exposeForemanCustodyRows) {
    if (countLiteral(src, RETURN_PREFIX) !== 1) throw new Error('ledger return prefix missing');
    patched = patched.replace(RETURN_PREFIX, RETURN_PREFIX_EXPOSED);
  }
  const sandbox = /** @type {any} */ ({ module: { exports: {} }, exports: {} });
  sandbox.exports = sandbox.module.exports;
  vm.runInNewContext(patched, sandbox, { filename: 'public/ledger.js' });
  return sandbox.module.exports;
}

function installInRequireCache() {
  const id = require.resolve(LEDGER);
  const exports = load();
  require.cache[id] = /** @type {any} */ ({
    id,
    filename: id,
    loaded: true,
    exports,
    children: [],
    paths: [],
  });
  return exports;
}

module.exports = { load, installInRequireCache };
