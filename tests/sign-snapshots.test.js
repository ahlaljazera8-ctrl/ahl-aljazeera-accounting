'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { capture } = require('./sign-snapshot-capture');
const fixture = require('./fixtures/sign-snapshot-fixture');

const GOLDEN = path.join(__dirname, 'golden', 'sign-snapshots.txt');

test('sign snapshots match the golden file recorded on 53a78827', () => {
  const actual = capture(fixture);
  const expected = fs.readFileSync(GOLDEN, 'utf8');
  assert.equal(actual, expected);
});
