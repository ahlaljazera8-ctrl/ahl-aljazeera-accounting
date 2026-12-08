// One source of truth for what CI runs. package.json `test` (unit job) and
// `test:emulator` (emulator job) list every test file. .github/workflows/ci.yml
// calls those two scripts and holds no copy of a list. A test file that is on
// disk but in no list never runs in CI, so this file fails on it.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const SKIP_DIRS = new Set(['node_modules', '.git', '.firebase', 'shots']);

/** @param {string} dir @param {string[]} out @returns {string[]} */
function testFilesOnDisk(dir, out) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (!SKIP_DIRS.has(entry.name)) testFilesOnDisk(full, out);
    } else if (entry.name.endsWith('.test.js')) {
      out.push(path.relative(ROOT, full).split(path.sep).join('/'));
    }
  }
  return out.sort();
}

/** @param {string} text @returns {string[]} */
function listedFiles(text) {
  return text.match(/[\w./-]+\.test\.js/g) || [];
}

const scripts = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')).scripts;
const unitList = listedFiles(scripts.test);
const emulatorList = listedFiles(scripts['test:emulator']);

test('package.json test lists no file twice and test:emulator lists no file twice', () => {
  /** @type {Array<[string, string[]]>} */
  const lists = [['test', unitList], ['test:emulator', emulatorList]];
  for (const [name, list] of lists) {
    const dupes = list.filter((file, i) => list.indexOf(file) !== i);
    assert.deepEqual(dupes, [], `${name} lists a file twice`);
  }
});

test('every *.test.js on disk is in exactly one of test and test:emulator', () => {
  const problems = [];
  for (const file of testFilesOnDisk(ROOT, [])) {
    const count = Number(unitList.includes(file)) + Number(emulatorList.includes(file));
    if (count === 0) problems.push(`${file} is in no list, so CI never runs it`);
    if (count === 2) problems.push(`${file} is in both lists`);
  }
  assert.deepEqual(problems, []);
});

test('every file named in test and test:emulator exists on disk', () => {
  const missing = [...unitList, ...emulatorList].filter(file => !fs.existsSync(path.join(ROOT, file)));
  assert.deepEqual(missing, []);
});

test('this file is in a list, and the lists are not empty', () => {
  assert.ok(unitList.includes('tests/test-lists.test.js'));
  assert.ok(unitList.length > 0 && emulatorList.length > 0);
});

test('ci.yml runs npm test and npm run test:emulator and keeps no copy of a list', () => {
  const ci = fs.readFileSync(path.join(ROOT, '.github/workflows/ci.yml'), 'utf8');
  assert.deepEqual(listedFiles(ci), [], 'ci.yml names a test file; call the npm script instead');
  assert.match(ci, /^\s+npm test \| tee "\$RUNNER_TEMP\/unit\.txt"$/m);
  assert.match(ci, /^\s+npm run test:emulator \| tee "\$RUNNER_TEMP\/emulator\.txt"$/m);
});
