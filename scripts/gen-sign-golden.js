'use strict';

// Records tests/golden/sign-snapshots.txt from the current public/ code.
// Not part of npm test or CI. tests/sign-snapshots.test.js only reads the golden file.

const fs = require('fs');
const path = require('path');
const { capture } = require('../tests/sign-snapshot-capture');
const fixture = require('../tests/fixtures/sign-snapshot-fixture');

const out = path.join(__dirname, '../tests/golden/sign-snapshots.txt');
fs.writeFileSync(out, capture(fixture));
console.log('wrote ' + out);
