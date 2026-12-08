// One local command for the three quality gates. `npm run check` runs lint,
// then format:check, then typecheck, and all three run even when an earlier
// one fails, so one local run shows every problem. The CI quality job
// (.github/workflows/ci.yml) calls the same script, so the local command and
// CI cannot drift apart.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const CHECK = 'npm run lint; l=$?; npm run format:check; f=$?; npm run typecheck; t=$?; exit $((l || f || t))';

/** @param {string} file @returns {string} */
function read(file) {
  return fs.readFileSync(path.join(ROOT, file), 'utf8');
}

test('package.json check runs lint, format:check and typecheck, and reports a failure of any of them', () => {
  const scripts = JSON.parse(read('package.json')).scripts;
  assert.equal(scripts.check, CHECK);
});

test('the three gates that check calls exist as their own scripts', () => {
  const scripts = JSON.parse(read('package.json')).scripts;
  assert.equal(scripts.lint, 'eslint .');
  assert.equal(scripts['format:check'], 'prettier --check .');
  assert.ok(scripts.typecheck.startsWith('tsc --noEmit -p tsconfig.json &&'));
});

test('the CI quality job calls npm run check and has no separate lint, format or typecheck step', () => {
  const ci = read('.github/workflows/ci.yml');
  const quality = ci.split(/^ {2}ledger:$/m)[0];
  assert.match(quality, /^ {6}- name: check$/m);
  assert.match(quality, /^ {8}run: npm run check$/m);
  assert.doesNotMatch(quality, /run: npm run (lint|format:check|typecheck)$/m);
});
