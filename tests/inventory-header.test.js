// docs/PSTACK_INVENTORY.md line 3 states the row counts of the three skill
// tables (Principles, Playbooks and the other skills, Playbooks bundled in
// poteto-mode). This test fails when that header and the Status column of
// those tables disagree. It reads the file only. It never asks for a status
// or a count to change: the 35 missing rows are Ameer's call.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const FILE = 'docs/PSTACK_INVENTORY.md';
const APPLIED = '«مطبّقة»';
const MISSING = '«ناقصة»';
const NOT_APPLICABLE = '«لا تنطبق»';
const STATUSES = [APPLIED, MISSING, NOT_APPLICABLE];
const HEADER = /^(\d+) rows: (\d+) «مطبّقة», (\d+) «ناقصة», (\d+) «لا تنطبق», (\d+) for Ameer to decide\.$/;

/** @param {string} line @returns {string} */
function noCr(line) {
  return line.replace(/\r$/, '');
}

/** @returns {string[]} */
function inventoryLines() {
  return fs.readFileSync(path.join(ROOT, FILE), 'utf8').split('\n').map(noCr);
}

// Splits a table line on the pipes that are not escaped with a backslash.
/** @param {string} line @returns {string[]} */
function cells(line) {
  const inner = line.trim().replace(/^\|/, '').replace(/\|$/, '');
  return inner.split(/(?<!\\)\|/).map(cell => cell.trim());
}

/** @param {string} line @returns {boolean} */
function isTableLine(line) {
  return line.startsWith('|');
}

/** @param {string[]} row @returns {boolean} */
function isSeparator(row) {
  return row.every(cell => /^:?-+:?$/.test(cell));
}

/**
 * @typedef {{ rows: number, applied: number, missing: number, notApplicable: number, unknown: string[] }} Counts
 */

// Counts the Status column of every table whose header row has "Status" as
// its second cell. The per-PR blocks lower in the file have a second column
// "This pull request", so they are not counted.
/** @param {string[]} all @returns {Counts} */
function tableCounts(all) {
  /** @type {Counts} */
  const counts = { rows: 0, applied: 0, missing: 0, notApplicable: 0, unknown: [] };
  let i = 0;
  while (i < all.length) {
    if (!isTableLine(all[i]) || cells(all[i])[1] !== 'Status') {
      i += 1;
      continue;
    }
    i += 1;
    if (i < all.length && isTableLine(all[i]) && isSeparator(cells(all[i]))) i += 1;
    while (i < all.length && isTableLine(all[i])) {
      const status = cells(all[i])[1];
      counts.rows += 1;
      if (status === APPLIED) counts.applied += 1;
      else if (status === MISSING) counts.missing += 1;
      else if (status === NOT_APPLICABLE) counts.notApplicable += 1;
      else counts.unknown.push(`line ${i + 1}: ${status}`);
      i += 1;
    }
  }
  return counts;
}

/** @param {string[]} all @returns {{ rows: number, applied: number, missing: number, notApplicable: number, forAmeer: number }} */
function headerCounts(all) {
  const matches = all.filter(line => HEADER.test(line));
  assert.equal(matches.length, 1, `${FILE} must have exactly one header count line ("N rows: ..."), found ${matches.length}`);
  const m = HEADER.exec(matches[0]);
  assert.ok(m);
  return {
    rows: Number(m[1]),
    applied: Number(m[2]),
    missing: Number(m[3]),
    notApplicable: Number(m[4]),
    forAmeer: Number(m[5]),
  };
}

test('the inventory header counts equal the Status column of the skill tables', () => {
  const all = inventoryLines();
  const header = headerCounts(all);
  const table = tableCounts(all);
  assert.deepEqual(table.unknown, [], `${FILE}: a skill row has a status outside ${STATUSES.join(', ')}`);
  assert.deepEqual(
    { rows: table.rows, applied: table.applied, missing: table.missing, notApplicable: table.notApplicable },
    { rows: header.rows, applied: header.applied, missing: header.missing, notApplicable: header.notApplicable },
    `${FILE}: line 3 header counts (expected) and the skill-table Status column (actual) disagree`,
  );
  assert.equal(
    header.rows,
    header.applied + header.missing + header.notApplicable + header.forAmeer,
    `${FILE}: the header row total is not the sum of its status counts`,
  );
});

test('the skill tables are found and are not empty', () => {
  const table = tableCounts(inventoryLines());
  assert.ok(table.rows > 0, `${FILE}: no table with a "Status" second column was found`);
});
