'use strict';

const fs = require('fs');
const path = require('path');
const vm = require('vm');

const LEDGER = path.join(__dirname, '..', '..', 'public', 'ledger.js');
const SUPPLY_OFF = 'const SUPPLY_ON = false;';
const SUPPLY_TRUE = 'const SUPPLY_ON = true;';
const RETURNS_OFF = 'const RETURNS_ON = false;';
const RETURNS_TRUE = 'const RETURNS_ON = true;';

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
 * One evaluation. Replaces the single `const SUPPLY_ON = false;` with true.
 * Throws unless that literal occurs exactly once. Optionally patches RETURNS_ON
 * in the same evaluation so a materialReturn is a known entry type.
 * @param {{ returnsOn?: boolean }} [opts]
 */
function load(opts) {
  const src = fs.readFileSync(LEDGER, 'utf8');
  if (countLiteral(src, SUPPLY_OFF) !== 1) throw new Error('SUPPLY_ON literal missing or not once');
  let patched = src.replace(SUPPLY_OFF, SUPPLY_TRUE);
  if (opts && opts.returnsOn) {
    if (countLiteral(src, RETURNS_OFF) !== 1) throw new Error('RETURNS_ON literal missing or not once');
    patched = patched.replace(RETURNS_OFF, RETURNS_TRUE);
  }
  const sandbox = /** @type {any} */ ({ module: { exports: {} }, exports: {} });
  sandbox.exports = sandbox.module.exports;
  vm.runInNewContext(patched, sandbox, { filename: 'public/ledger.js' });
  return sandbox.module.exports;
}

module.exports = { load };
