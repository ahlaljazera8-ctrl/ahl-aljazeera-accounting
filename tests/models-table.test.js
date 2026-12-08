// The pstack models table is kept in two files: the fenced block under
// "## pstack models" in AGENTS.md and the body of .cursor/rules/pstack-models.mdc
// from the "# budget" line to the end. AGENTS.md:74 says to keep them identical.
// This test fails when the two copies differ, so a drift is caught by CI.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const BUDGET = '# budget: large (xhigh)';
const AGENTS_LABEL = 'actual = AGENTS.md';
const MDC_LABEL = 'expected = .cursor/rules/pstack-models.mdc';

/** @param {string} file @returns {string[]} */
function lines(file) {
  return fs.readFileSync(path.join(ROOT, file), 'utf8').split('\n');
}

/** @param {string} line @returns {string} */
function noCr(line) {
  return line.replace(/\r$/, '');
}

// Finds an anchor without a trailing '\r', so a CRLF checkout still finds it.
// The compared table slices stay raw, so a CRLF in only one file still differs.
/** @param {string[]} all @param {string} anchor @param {number} from @returns {number} */
function indexOfAnchor(all, anchor, from) {
  return all.map(noCr).indexOf(anchor, from);
}

/** @param {string[]} all @returns {string[]} */
function agentsTable(all) {
  const heading = indexOfAnchor(all, '## pstack models', 0);
  assert.notEqual(heading, -1, 'AGENTS.md has no "## pstack models" heading');
  const open = indexOfAnchor(all, '```text', heading);
  assert.notEqual(open, -1, 'AGENTS.md has no ```text fence after "## pstack models"');
  const close = indexOfAnchor(all, '```', open + 1);
  assert.notEqual(close, -1, 'AGENTS.md has no closing fence for the models table');
  return all.slice(open + 1, close);
}

/** @param {string[]} all @returns {string[]} */
function mdcTable(all) {
  const start = indexOfAnchor(all, BUDGET, 0);
  assert.notEqual(start, -1, `.cursor/rules/pstack-models.mdc has no "${BUDGET}" line`);
  const table = all.slice(start);
  while (table.length > 0 && noCr(table[table.length - 1]) === '') table.pop();
  return table;
}

test('the models table in AGENTS.md is identical to the one in .cursor/rules/pstack-models.mdc', () => {
  const agents = agentsTable(lines('AGENTS.md'));
  const mdc = mdcTable(lines('.cursor/rules/pstack-models.mdc'));
  const message = [AGENTS_LABEL, MDC_LABEL, 'the two copies of the pstack models table differ'].join('; ');
  assert.deepEqual(agents, mdc, message);
});

test('the models table is not empty and starts with the budget line', () => {
  const table = agentsTable(lines('AGENTS.md'));
  assert.ok(table.length > 1, 'the models table is empty');
  assert.equal(noCr(table[0]), BUDGET);
});
