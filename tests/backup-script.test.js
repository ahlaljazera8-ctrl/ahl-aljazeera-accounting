// Synthetic fixtures only. No network, no real backup, no live project calls.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const { createHarness, sha256, SOURCE } = require('./helpers/apps-script-vm');

const LIVE = 'ahl-aljazeera-accounting';
const DRILL = 'demo-backup-restore';
const SEED = [
  'ledgerEntries', 'projects', 'users', 'projectFinance', 'subcontracts',
  'subcontractTerms', 'subcontractAmendments', 'foremen', 'foremanMoves',
  'parties', 'agreements', 'accountTxns', 'advanceCaps', 'purchaseCaps', 'statementApprovals',
  'laborReviews', 'materialMoves', 'receiptMeta', 'receiptUsage',
];
const MARKER = 'bg-r1+receipts-1';

function str(value) { return { stringValue: value }; }
function num(value) { return { integerValue: String(value) }; }
function ts(iso) { return { timestampValue: iso }; }
function doc(coll, id, fields) {
  return { name: 'projects/' + LIVE + '/databases/(default)/documents/' + coll + '/' + id, fields: fields };
}
function idOf(name) { return String(name).split('/').pop(); }
function quotaDay(h) {
  return h.ctx.Utilities.formatDate(new Date(h.clock.ms), 'America/Los_Angeles', 'yyyy-MM-dd');
}
function setReads(h, patch) {
  const day = Object.assign({ day: quotaDay(h), full: 0, incr: 0, photo: 0, diff: 0 }, patch || {});
  h.props.READS_DAY = JSON.stringify(day);
}
function plant(h, name, body) {
  return h.addFile(name, JSON.stringify(body));
}
function readFile(h, file) {
  const blob = file.getBlob();
  const text = /\.gz$/.test(file.getName())
    ? h.ctx.Utilities.ungzip(blob.setContentType('application/x-gzip')).getDataAsString()
    : blob.getDataAsString();
  return JSON.parse(text);
}
function filesNamed(h, prefix) {
  return h.files.filter(file => !file.trashed && file.getName().indexOf(prefix) === 0);
}
function incrBodies(h) {
  return filesNamed(h, 'incr-').map(file => readFile(h, file));
}
function idsIn(bodies) {
  const ids = [];
  bodies.forEach(body => (body.documents || []).forEach(item => ids.push(idOf(item.name))));
  return ids;
}
function zeroFetches(h) { h.fetches.length = 0; }
function projectOf(url) {
  const match = String(url).match(/\/projects\/([^/?]+)/);
  return match ? decodeURIComponent(match[1]) : '';
}
function badKey(value, seen) {
  if (!value || typeof value !== 'object') return false;
  if (seen.has(value)) return false;
  seen.add(value);
  if (Array.isArray(value)) return value.some(item => badKey(item, seen));
  return Object.keys(value).some(key => key === 'password' || key === 'rawPassword' || badKey(value[key], seen));
}
function addDays(day, n) {
  return new Date(Date.parse(day + 'T00:00:00Z') + n * 86400000).toISOString().slice(0, 10);
}

test('loaded Code.gs is the file on disk and names no emulator host', () => {
  const h = createHarness();
  const disk = fs.readFileSync(SOURCE);
  assert.equal(h.hash, sha256(disk));
  assert.equal(sha256(Buffer.from(h.source)), sha256(disk));
  assert.equal(/localhost|127\.0\.0\.1|:8080|:9099/.test(h.source), false);
  assert.equal(h.ctx.CONFIG.scriptVersion, MARKER);
  assert.deepEqual(Array.from(h.ctx.CONFIG.excludeCollections), ['receiptPhotos']);
  assert.equal(h.ctx.MSG.folderShared, 'مجلد النسخ الاحتياطي صاير مشارك ويا ناس ثانيين، فما حفظنا قائمة حسابات الدخول. رجّع المجلد خاص بيك بس.');
  assert.equal(h.ctx.MSG.budgetStop, 'النسخة الإضافية اللي كل 6 ساعات وقفت اليوم لأن القراءات وصلت الحد. النسخة اليومية شغالة وما ضاع شي، ترجع تكمل وحدها.');
  assert.equal(h.ctx.MSG.readWarn, 'تنبيه: قراءات اليوم صارت أكثر من 35000 من أصل 50000. النسخ شغال، بس لازم نسوي خطة نخلي النسخة الكاملة أسبوعية.');
  assert.equal(h.ctx.MSG.liveRefused, 'مرفوض: هذا البرنامج ما يكتب ولا يرجّع أي شي على البيانات الحقيقية. استعمل مشروع تجريبي فارغ.');
  assert.equal(h.ctx.MSG.badId, 'مرفوض: اسم المشروع مو صحيح.');
  assert.equal(h.ctx.MSG.notEmpty, 'مرفوض: المشروع اللي اخترته بيه بيانات. الإرجاع يصير بس على مشروع فارغ.');
  assert.equal(h.ctx.MSG.busy, 'أكو شغلة نسخ ثانية شغالة هسه، جرّب بعد شوية.');
  assert.equal(h.ctx.MSG.rosterFailed, 'النسخة اليومية انحفظت، بس قائمة حسابات الدخول ما انحفظت. شغّل أمر الإعداد مرة وحدة ووافق على الصلاحيات.');
  assert.equal(h.ctx.MSG.setupDone, 'الإعداد خلص.');
  assert.equal(h.ctx.MSG.photoBudget(1), 'صور فواتير بانتظار النسخ: 1');
  assert.equal(h.ctx.MSG.photoLag(1, 15), 'صور فواتير بانتظار النسخ: 1 — متأخر منذ 15 أيام');
});

test('T-R1 create-only resume counts a resent batch as already existed', () => {
  const h = createHarness();
  h.ctx.CONFIG.restoreBatchSize = 1;
  plant(h, 'backup-2026-11-16.json', {
    format: 'firestore-rest-v1', date: '2026-11-16', createdAt: '2026-11-16T12:00:00.000Z',
    documents: [
      doc('projects', 'p1', { name: str('A') }),
      doc('ledgerEntries', 'L1', { amount: num(1), createdAtServer: ts('2026-11-01T00:00:00.000Z') }),
    ],
  });
  h.hooks.throwAfterBatchWriteCommit = true;
  assert.throws(() => h.ctx.restoreFromBackup('backup-2026-11-16.json', DRILL), /injected write crash/);
  assert.equal(JSON.parse(h.props.RESTORE_STATE).nextIndex, 0);
  h.db[DRILL].projects.p1.fields.name = str('sentinel');
  zeroFetches(h);
  const done = h.ctx.restoreContinue();
  assert.equal(h.fetches.filter(item => item.url.indexOf('listCollectionIds') >= 0).length, 0);
  assert.equal(done.phase, 'done');
  assert.equal(done.overwritten, 0);
  assert.equal(done.skipped, 1);
  assert.equal(done.created, 1);
  assert.deepEqual(h.db[DRILL].projects.p1.fields.name, str('sentinel'));
  assert.ok(h.db[DRILL].ledgerEntries.L1);
  const writesBefore = h.writeLog.length;
  zeroFetches(h);
  assert.throws(() => h.ctx.restoreFromBackup('backup-2026-11-16.json', DRILL), /target not empty/);
  assert.equal(h.fetches.length, 1);
  assert.equal(h.fetches[0].url.indexOf(':listCollectionIds') >= 0, true);
  assert.equal(h.writeLog.length, writesBefore);

  const auth = createHarness();
  auth.ctx.CONFIG.restoreBatchSize = 1;
  const target = 'demo-auth-target';
  plant(auth, 'backup-2026-11-16.json', {
    format: 'firestore-rest-v1', date: '2026-11-16', createdAt: '2026-11-16T12:00:00.000Z',
    documents: [doc('projects', 'p1', { name: str('A') })],
  });
  plant(auth, 'auth-2026-11-16.json', {
    format: 'auth-roster-v1',
    users: [
      { localId: 'u1', email: 'a@example.invalid' },
      { localId: 'u2', email: 'a@example.invalid' },
      { localId: 'u3', email: 'c@example.invalid' },
    ],
  });
  auth.hooks.throwAfterAuthCreate = true;
  assert.throws(() => auth.ctx.restoreFromBackup('backup-2026-11-16.json', target), /injected auth crash/);
  assert.deepEqual(auth.authDb[target].map(user => user.localId), ['u1']);
  const resumed = auth.ctx.restoreContinue();
  assert.equal(resumed.phase, 'done');
  assert.equal(resumed.skipped, 1);
  assert.equal(resumed.conflicts, 1);
  assert.equal(resumed.overwritten, 0);
  assert.deepEqual(auth.authDb[target].map(user => user.localId).sort(), ['u1', 'u3']);

  const stopped = createHarness();
  stopped.ctx.CONFIG.restoreBatchSize = 1;
  plant(stopped, 'backup-2026-11-16.json', {
    format: 'firestore-rest-v1', date: '2026-11-16', createdAt: '2026-11-16T12:00:00.000Z',
    documents: [doc('projects', 'p1', { name: str('A') })],
  });
  stopped.hooks.nextWriteCode = 7;
  assert.throws(() => stopped.ctx.restoreFromBackup('backup-2026-11-16.json', 'demo-status-seven'), /restore stopped/);
  const state = JSON.parse(stopped.props.RESTORE_STATE);
  assert.equal(state.nextIndex, 0);
  assert.ok(state.errorCount >= 1);
  assert.equal(stopped.db['demo-status-seven'] && stopped.db['demo-status-seven'].projects.p1, undefined);
});

test('T-R2 resume goes through the recorded trigger handler', () => {
  function run(advance) {
    const h = createHarness();
    h.ctx.CONFIG.restoreBatchSize = 1;
    h.ctx.CONFIG.maxRunMs = 1000;
    plant(h, 'backup-2026-11-16.json', {
      format: 'firestore-rest-v1', date: '2026-11-16', createdAt: '2026-11-16T12:00:00.000Z',
      documents: [doc('projects', 'p1', { name: str('A') }), doc('projects', 'p2', { name: str('B') })],
    });
    if (advance) h.hooks.advanceAfterWrites = 1;
    const first = h.ctx.restoreFromBackup('backup-2026-11-16.json', DRILL);
    if (advance) {
      assert.equal(first.phase, 'full');
      assert.equal(first.nextIndex, 1);
      const trigger = h.triggers.find(item => item.getHandlerFunction() === 'restoreContinue');
      assert.ok(trigger);
      const done = h.ctx[trigger.getHandlerFunction()]({ authMode: 'FULL', triggerUid: 'x' });
      assert.equal(done.phase, 'done');
      return { created: done.created, skipped: done.skipped, db: h.db[DRILL].projects };
    }
    assert.equal(first.phase, 'done');
    return { created: first.created, skipped: first.skipped, db: h.db[DRILL].projects };
  }
  const clean = run(false);
  const resumed = run(true);
  assert.equal(resumed.created, clean.created);
  assert.equal(resumed.skipped, clean.skipped);
  assert.equal(resumed.created, 2);
  assert.equal(resumed.skipped, 0);
  assert.deepEqual(resumed.db.p1.fields, clean.db.p1.fields);
  assert.deepEqual(resumed.db.p2.fields, clean.db.p2.fields);
});

test('T-R3 incr files apply in name order and legacy files by created time', () => {
  const h = createHarness();
  const created = '2026-11-16T12:00:00.000Z';
  plant(h, 'backup-2026-11-16.json', {
    format: 'firestore-rest-v1', date: '2026-11-16', createdAt: created,
    documents: [doc('ledgerEntries', 'A', { createdAtServer: ts('2026-11-01T00:00:00.000Z') })],
  });
  plant(h, 'incr-2026-11-16T150002.json', {
    format: 'incr-v1', createdAt: '2026-11-16T15:00:02.000Z',
    documents: [doc('ledgerEntries', 'C', { createdAtServer: ts('2026-11-02T00:00:02.000Z') })],
  });
  plant(h, 'incr-2026-11-16T150001.json', {
    format: 'incr-v1', createdAt: '2026-11-16T15:00:01.000Z',
    documents: [doc('ledgerEntries', 'B', { createdAtServer: ts('2026-11-02T00:00:01.000Z') })],
  });
  plant(h, 'ledger-incr-2026-11-16.json', {
    documents: [doc('ledgerEntries', 'E', { createdAtServer: ts('2026-11-03T00:00:01.000Z') })],
  }, );
  h.files[h.files.length - 1].setCreatedMs(Date.parse('2026-11-16T11:00:00Z'));
  plant(h, 'ledger-incr-2026-11-16.json', {
    documents: [doc('ledgerEntries', 'D', { createdAtServer: ts('2026-11-03T00:00:00.000Z') })],
  });
  h.files[h.files.length - 1].setCreatedMs(Date.parse('2026-11-16T10:00:00Z'));
  plant(h, 'incr-2026-11-16T150003.json', {
    format: 'incr-v1', createdAt: '2026-11-16T15:00:03.000Z',
    documents: [doc('ledgerEntries', 'F', { createdAtServer: ts('2026-11-04T00:00:00.000Z') })],
  });
  plant(h, 'incr-2026-11-16T150003.json', {
    format: 'incr-v1', createdAt: '2026-11-16T15:00:03.000Z',
    documents: [doc('ledgerEntries', 'G', { createdAtServer: ts('2026-11-04T00:00:01.000Z') })],
  });
  h.reverseFiles();
  const done = h.ctx.restoreFromBackup('backup-2026-11-16.json', DRILL);
  assert.equal(done.phase, 'done');
  const order = h.writeLog.map(item => idOf(item.name));
  assert.deepEqual(order, ['A', 'B', 'C', 'F', 'G', 'D', 'E']);
  assert.equal(new Set(order).size, order.length);
});

test('T-R4 a timestamp that straddles a page is copied once', () => {
  const h = createHarness();
  h.ctx.CONFIG.pageSize = 2;
  const t1 = '2026-11-04T00:00:00.000Z';
  const t2 = '2026-11-04T00:00:01.000Z';
  h.put(LIVE, 'ledgerEntries', 'a', { createdAtServer: ts(t1) });
  h.put(LIVE, 'ledgerEntries', 'b', { createdAtServer: ts(t2) });
  h.put(LIVE, 'ledgerEntries', 'c', { createdAtServer: ts(t2) });
  h.ctx.incrementalBackup();
  const first = incrBodies(h);
  assert.equal(first.length, 1);
  assert.deepEqual(idsIn(first).sort(), ['a', 'b', 'c']);
  assert.equal(JSON.parse(h.props.INCR_CURSORS).ledgerEntries, t2);
  h.clock.ms += 1000;
  h.ctx.incrementalBackup();
  assert.equal(incrBodies(h).length, 1);
});

test('T-R5 read buckets stop incrementals and still run the daily backup', () => {
  const running = createHarness();
  setReads(running, { full: 20000, incr: 0 });
  running.props.LEDGER_LAST_TS = '2026-11-02T00:00:00.000Z';
  running.put(LIVE, 'ledgerEntries', 'old', { createdAtServer: ts('2026-11-01T00:00:00.000Z') });
  running.put(LIVE, 'ledgerEntries', 'neu', { createdAtServer: ts('2026-11-03T00:00:00.000Z') });
  running.ctx.incrementalBackup();
  const ran = JSON.parse(running.props.READS_DAY);
  assert.equal(ran.full, 20000);
  assert.ok(ran.incr > 0);
  assert.deepEqual(idsIn(incrBodies(running)), ['neu']);
  assert.equal(running.emails.length, 0);

  const tied = createHarness();
  tied.ctx.CONFIG.pageSize = 2;
  tied.ctx.CONFIG.incrBudgetPerDay = 2;
  const same = '2026-11-05T00:00:00.000Z';
  tied.put(LIVE, 'ledgerEntries', 'a', { createdAtServer: ts(same) });
  tied.put(LIVE, 'ledgerEntries', 'b', { createdAtServer: ts(same) });
  tied.put(LIVE, 'ledgerEntries', 'c', { createdAtServer: ts(same) });
  tied.ctx.incrementalBackup();
  assert.deepEqual(idsIn(incrBodies(tied)).sort(), ['a', 'b']);
  assert.equal(JSON.parse(tied.props.INCR_CURSORS || '{}').ledgerEntries, undefined);
  assert.equal(tied.emails.length, 1);
  assert.equal(tied.emails[0].body, tied.ctx.MSG.budgetStop);
  tied.ctx.CONFIG.incrBudgetPerDay = 15000;
  tied.clock.ms += 1000;
  tied.ctx.incrementalBackup();
  assert.equal(tied.emails.length, 1);
  assert.ok(idsIn(incrBodies(tied)).indexOf('c') >= 0);

  const edge = createHarness();
  edge.ctx.CONFIG.pageSize = 2;
  edge.ctx.CONFIG.incrBudgetPerDay = 2;
  const t1 = '2026-11-06T00:00:00.000Z';
  const t2 = '2026-11-06T00:00:01.000Z';
  edge.put(LIVE, 'ledgerEntries', 'a', { createdAtServer: ts(t1) });
  edge.put(LIVE, 'ledgerEntries', 'b', { createdAtServer: ts(t2) });
  edge.put(LIVE, 'ledgerEntries', 'c', { createdAtServer: ts(t2) });
  edge.ctx.incrementalBackup();
  assert.equal(JSON.parse(edge.props.INCR_CURSORS).ledgerEntries, t1);
  assert.equal(idsIn(incrBodies(edge)).indexOf('c'), -1);
  edge.ctx.CONFIG.incrBudgetPerDay = 15000;
  edge.clock.ms += 1000;
  edge.ctx.incrementalBackup();
  assert.ok(idsIn(incrBodies(edge)).indexOf('c') >= 0);

  const capped = createHarness();
  setReads(capped, { full: 39900, incr: 0 });
  capped.ctx.CONFIG.pageSize = 300;
  capped.put(LIVE, 'ledgerEntries', 'x', { createdAtServer: ts('2026-11-07T00:00:00.000Z') });
  capped.ctx.incrementalBackup();
  assert.equal(filesNamed(capped, 'incr-').length, 0);
  assert.equal(capped.fetches.filter(item => item.url.indexOf(':runQuery') >= 0).length, 0);
  assert.equal(capped.emails.length, 1);
  assert.equal(capped.emails[0].body, capped.ctx.MSG.budgetStop);
  assert.equal(JSON.parse(capped.props.READS_DAY).incr, 0);

  const reset = createHarness();
  reset.clock.ms = Date.parse('2026-11-16T07:59:00.000Z');
  const before = quotaDay(reset);
  setReads(reset, { day: before, full: 12345, incr: 50 });
  reset.clock.ms = Date.parse('2026-11-16T08:01:00.000Z');
  const after = quotaDay(reset);
  assert.notEqual(before, after);
  reset.ctx.incrementalBackup();
  const later = JSON.parse(reset.props.READS_DAY);
  assert.equal(later.day, after);
  assert.equal(later.full, 0);
  assert.ok(later.incr > 0 && later.incr < 50);

  const daily = createHarness();
  setReads(daily, { full: 36000, incr: 20000 });
  daily.put(LIVE, 'projects', 'p1', { name: str('P') });
  daily.ctx.dailyBackup();
  assert.equal(filesNamed(daily, 'backup-2026-11-16.json.gz').length, 1);
  assert.ok(daily.emails.some(mail => mail.body === daily.ctx.MSG.readWarn));
});

test('T-R6 live, malformed, and non-empty targets are refused', () => {
  const h = createHarness();
  function refuses(fn, pattern) {
    zeroFetches(h);
    assert.throws(fn, pattern);
    assert.equal(h.fetches.length, 0);
  }
  ['ahl-aljazeera-accounting', ' AHL-ALJAZEERA-ACCOUNTING '].forEach(raw => {
    refuses(() => h.ctx.restoreFromBackup('backup-2026-11-16.json', raw), /live target refused/);
    refuses(() => h.ctx.restoreFromBackup('backup-2026-11-16.json', raw, { mode: 'overwrite', confirm: 'nope' }), /live target refused/);
    refuses(() => h.ctx.restoreAuthRoster({ users: [] }, raw), /live target refused/);
    h.props.RESTORE_STATE = JSON.stringify({ targetProjectId: raw.trim().toLowerCase(), phase: 'full' });
    refuses(() => h.ctx.restoreContinue(), /live target refused/);
    delete h.props.RESTORE_STATE;
  });
  h.props.RESTORE_STATE = JSON.stringify({ targetProjectId: '123456789012', phase: 'full' });
  refuses(() => h.ctx.restoreContinue(), /invalid target id/);
  delete h.props.RESTORE_STATE;
  ['123456789012', 'ahl-aljazeera-accounting/', 'ahl-aljazeera-accounting%2F',
    'demo-x%2F..%2Fahl-aljazeera-accounting', '../ahl-aljazeera-accounting',
    'demo-x/../ahl-aljazeera-accounting', 'demo x', '', null, {}].forEach(raw => {
    refuses(() => h.ctx.restoreFromBackup('backup-2026-11-16.json', raw), /invalid target id/);
  });

  h.put(DRILL, 'projects', 'p1', { name: str('taken') });
  plant(h, 'backup-2026-11-16.json', {
    format: 'firestore-rest-v1', date: '2026-11-16', createdAt: '2026-11-16T12:00:00.000Z', documents: [],
  });
  zeroFetches(h);
  assert.throws(() => h.ctx.restoreFromBackup('backup-2026-11-16.json', DRILL), /target not empty/);
  assert.equal(h.fetches.length, 1);
  assert.equal(h.fetches[0].url.indexOf(':listCollectionIds') >= 0, true);

  h.authDb[DRILL] = [{ localId: 'u', email: 'u@example.invalid' }];
  const emptyAuth = 'demo-auth-busy';
  h.authDb[emptyAuth] = [{ localId: 'u', email: 'u@example.invalid' }];
  zeroFetches(h);
  assert.throws(() => h.ctx.restoreAuthRoster({ users: [{ localId: 'n', email: 'n@example.invalid' }] }, emptyAuth), /target not empty/);
  assert.equal(h.fetches.filter(item => item.url.indexOf('batchGet') >= 0).length, 1);
  assert.equal(h.fetches.filter(item => item.url.indexOf('batchCreate') >= 0).length, 0);

  const live = h.ctx.checkedTarget_(LIVE, { allowLive: true });
  const forged = Object.freeze({ id: LIVE, checked: true });
  [live, forged, LIVE].forEach(ct => {
    refuses(() => h.ctx.batchWrite_(ct, []), /live target refused|invalid target id/);
    refuses(() => h.ctx.authBatchCreate_(ct, []), /live target refused|invalid target id/);
  });

  const diff = createHarness();
  diff.put(LIVE, 'projects', 'p1', { name: str('A') });
  plant(diff, 'backup-2026-11-16.json', {
    format: 'firestore-rest-v1', date: '2026-11-16', createdAt: '2026-11-16T12:00:00.000Z',
    documents: [doc('projects', 'p1', { name: str('A') })],
  });
  const report = diff.ctx.dryRunRestoreDiff('backup-2026-11-16.json', LIVE, { collections: ['projects'] });
  assert.equal(report.targetProjectId, LIVE);
  diff.fetches.forEach(item => {
    assert.equal(projectOf(item.url), LIVE);
    assert.equal(item.url.indexOf(':batchWrite') >= 0, false);
    assert.equal(item.url.indexOf('batchCreate') >= 0, false);
    assert.equal(item.url.indexOf('documentId=') >= 0, false);
    assert.equal(item.url.indexOf('accounts:update') >= 0, false);
  });

  const cased = createHarness();
  plant(cased, 'backup-2026-11-16.json', {
    format: 'firestore-rest-v1', date: '2026-11-16', createdAt: '2026-11-16T12:00:00.000Z',
    documents: [doc('projects', 'p1', { name: str('A') })],
  });
  cased.ctx.restoreFromBackup('backup-2026-11-16.json', ' Demo-Backup-Restore ');
  assert.ok(cased.fetches.length > 0);
  cased.fetches.forEach(item => {
    assert.equal(projectOf(item.url), DRILL);
    assert.equal(item.url.indexOf('Demo-Backup-Restore') >= 0, false);
  });
});

test('T-R7 overwrite needs a fresh token for the same collections', () => {
  const h = createHarness();
  plant(h, 'backup-2026-11-16.json', {
    format: 'firestore-rest-v1', date: '2026-11-16', createdAt: '2026-11-16T12:00:00.000Z',
    documents: [
      doc('projects', 'p1', { name: str('A') }),
      doc('ledgerEntries', 'L1', { amount: num(1) }),
    ],
  });
  h.put(DRILL, 'projects', 'p1', { name: str('B') });
  h.put(DRILL, 'ledgerEntries', 'L1', { amount: num(2) });
  h.put(DRILL, 'ledgerEntries', 'L2', { amount: num(9) });
  const broad = h.ctx.dryRunRestoreDiff('backup-2026-11-16.json', DRILL);
  assert.equal(broad.perCollection.projects.different, 1);
  assert.equal(broad.perCollection.ledgerEntries.different, 1);
  assert.equal(broad.perCollection.ledgerEntries.extraOnTarget, 1);
  function refuse(options, pattern) {
    zeroFetches(h);
    assert.throws(() => h.ctx.restoreFromBackup('backup-2026-11-16.json', DRILL, options), pattern);
    assert.equal(h.fetches.length, 0);
  }
  refuse({ mode: 'overwrite' }, /confirm required/);
  refuse({ mode: 'overwrite', confirm: 'wrong', collections: broad.collections }, /confirm mismatch/);
  refuse({ mode: 'overwrite', confirm: broad.confirmToken, collections: ['projects'] }, /confirm mismatch/);
  const stamp = h.clock.ms;
  h.clock.ms += (2 * 60 * 60 * 1000) + 5;
  refuse({ mode: 'overwrite', confirm: broad.confirmToken, collections: broad.collections }, /confirm expired/);
  h.clock.ms = stamp;
  const scoped = h.ctx.dryRunRestoreDiff('backup-2026-11-16.json', DRILL, { collections: ['projects'] });
  h.writeLog.length = 0;
  const done = h.ctx.restoreFromBackup('backup-2026-11-16.json', DRILL, {
    mode: 'overwrite', confirm: scoped.confirmToken, collections: ['projects'],
  });
  assert.equal(done.phase, 'done');
  assert.deepEqual(h.db[DRILL].projects.p1.fields.name, str('A'));
  assert.deepEqual(h.db[DRILL].ledgerEntries.L1.fields.amount, num(2));
  assert.ok(h.db[DRILL].ledgerEntries.L2);
  assert.deepEqual(h.writeLog.map(item => idOf(item.name)), ['p1']);
});

test('T-R8 auth rows drop hash and salt, and a 403 uses the users documents', () => {
  const h = createHarness();
  h.authDb[LIVE] = [{
    localId: 'u1', email: 'a@example.invalid', emailVerified: true, disabled: false, displayName: 'A',
    passwordHash: 'hash-not-real', salt: 'salt-not-real',
    providerUserInfo: [{ providerId: 'password' }],
  }];
  h.ctx.dailyBackup();
  const roster = readFile(h, filesNamed(h, 'auth-')[0]);
  assert.equal(roster.source, 'batchGet');
  assert.equal(Object.prototype.hasOwnProperty.call(roster.users[0], 'passwordHash'), false);
  assert.equal(Object.prototype.hasOwnProperty.call(roster.users[0], 'salt'), false);
  assert.deepEqual(roster.users[0].providerIds, ['password']);
  assert.equal(roster.scriptVersion, MARKER);

  const fallback = createHarness();
  fallback.hooks.authHttp = 403;
  fallback.put(LIVE, 'users', 'u2', { email: str('b@example.invalid'), displayName: str('B') });
  fallback.ctx.dailyBackup();
  const body = readFile(fallback, filesNamed(fallback, 'auth-')[0]);
  assert.equal(body.source, 'users-fallback');
  assert.deepEqual(body.users, [{ localId: 'u2', email: 'b@example.invalid', displayName: 'B' }]);
  const side = readFile(fallback, filesNamed(fallback, 'backup-2026-11-16.meta.json')[0]);
  assert.equal(side.auth, 'users-fallback');
});

test('T-R9 a shared folder still gets the daily file and skips the roster', () => {
  function shared(mutate) {
    const h = createHarness();
    mutate(h);
    h.ctx.dailyBackup();
    assert.equal(filesNamed(h, 'auth-').length, 0);
    assert.equal(filesNamed(h, 'backup-2026-11-16.json.gz').length, 1);
    assert.equal(h.emails.length, 1);
    assert.equal(h.emails[0].body, h.ctx.MSG.folderShared);
    assert.equal(readFile(h, filesNamed(h, 'backup-2026-11-16.meta.json')[0]).auth, 'skipped-folder-shared');
  }
  shared(h => { h.sharing.access = h.ctx.DriveApp.Access.ANYONE_WITH_LINK; });
  shared(h => { h.sharing.editors = ['other@example.invalid']; });
  shared(h => { h.sharing.viewers = ['other@example.invalid']; });
});

test('T-R10 a held lock skips the incremental, delays the daily run, and stops a restore', () => {
  const h = createHarness();
  h.holdLock();
  zeroFetches(h);
  assert.equal(h.ctx.incrementalBackup(), null);
  assert.equal(h.fetches.length, 0);
  h.ctx.dailyBackup();
  const daily = h.triggers.filter(item => item.getHandlerFunction() === 'dailyBackup');
  assert.equal(daily.length, 1);
  assert.equal(daily[0].spec.kind, 'after');
  assert.equal(daily[0].spec.ms, 600000);
  assert.throws(() => h.ctx.restoreFromBackup('backup-2026-11-16.json', DRILL), err => {
    const thrown = /** @type {{message?: string}} */ (err);
    return thrown.message === h.ctx.MSG.busy;
  });
  assert.equal(h.fetches.length, 0);
});

test('T-R11 receiptPhotos is excluded from backup, incr, diff, and restore', () => {
  const h = createHarness();
  h.put(LIVE, 'projects', 'p1', { name: str('P') });
  h.put(LIVE, 'notes', 'n1', { name: str('N') });
  h.put(LIVE, 'receiptPhotos', 'r1', { bytes: num(10) });
  h.put(LIVE, 'ledgerEntries', 'L1', { createdAtServer: ts('2026-11-01T00:00:00.000Z') });
  h.ctx.dailyBackup();
  assert.equal(h.fetches.some(item => item.url.indexOf('receiptPhotos') >= 0), false);
  const gz = filesNamed(h, 'backup-2026-11-16.json.gz')[0];
  const backup = readFile(h, gz);
  assert.equal(backup.scriptVersion, MARKER);
  assert.deepEqual(backup.excluded, ['receiptPhotos']);
  assert.equal(Object.prototype.hasOwnProperty.call(backup.counts, 'receiptPhotos'), false);
  assert.equal(backup.counts.notes, 1);
  assert.equal(backup.documents.some(item => item.name.indexOf('receiptPhotos') >= 0), false);
  const sideFile = filesNamed(h, 'backup-2026-11-16.meta.json')[0];
  const side = readFile(h, sideFile);
  assert.equal(gz.getDescription(), sideFile.getBlob().getDataAsString());
  assert.equal(side.format, 'backup-meta-v1');
  assert.equal(side.scriptVersion, MARKER);
  assert.equal(side.date, '2026-11-16');
  assert.deepEqual(side.excluded, ['receiptPhotos']);
  assert.equal(Object.prototype.hasOwnProperty.call(side.counts, 'receiptPhotos'), false);
  assert.deepEqual(Object.keys(side.photoBackup).sort(), ['cursorDate', 'pending']);
  assert.equal(side.photoBackup.pending, 0);
  assert.equal(side.photoBackup.cursorDate, null);
  const roster = readFile(h, filesNamed(h, 'auth-')[0]);
  assert.equal(roster.scriptVersion, MARKER);
  assert.deepEqual(roster.excluded, ['receiptPhotos']);
  h.clock.ms += 1000;
  h.ctx.incrementalBackup();
  const incr = incrBodies(h);
  assert.equal(incr.length, 1);
  assert.equal(incr[0].scriptVersion, MARKER);
  assert.deepEqual(incr[0].excluded, ['receiptPhotos']);
  assert.equal(idsIn(incr).indexOf('r1'), -1);

  const target = 'demo-exclude-target';
  plant(h, 'plant.json', {
    format: 'firestore-rest-v1', date: '2026-11-16', createdAt: '2026-11-16T11:00:00.000Z',
    documents: [doc('projects', 'p9', { name: str('Q') }), doc('receiptPhotos', 'r9', { bytes: num(1) })],
  });
  zeroFetches(h);
  h.ctx.restoreFromBackup('plant.json', target);
  assert.ok(h.db[target].projects.p9);
  assert.equal(h.db[target].receiptPhotos, undefined);
  assert.equal(h.fetches.some(item => item.url.indexOf('receiptPhotos') >= 0), false);
  const diffHost = createHarness();
  plant(diffHost, 'plant.json', {
    format: 'firestore-rest-v1', date: '2026-11-16', createdAt: '2026-11-16T11:00:00.000Z',
    documents: [doc('projects', 'p9', { name: str('Q') }), doc('receiptPhotos', 'r9', { bytes: num(1) })],
  });
  diffHost.ctx.dryRunRestoreDiff('plant.json', target);
  assert.equal(diffHost.fetches.some(item => item.url.indexOf('receiptPhotos') >= 0), false);
});

test('T-R12 the daily file counts the 19 collections and receiptMeta is incremental', () => {
  const h = createHarness();
  h.put(LIVE, 'projects', 'p1', { name: str('P') });
  h.put(LIVE, 'advanceCaps', 'c1', { cap: num(1) });
  h.put(LIVE, 'laborReviews', 'r1', { createdAtServer: ts('2026-11-08T00:00:00.000Z') });
  h.put(LIVE, 'receiptMeta', 'm1', { projectId: str('p1'), bytes: num(4), createdAtServer: ts('2026-11-08T00:00:00.000Z') });
  h.put(LIVE, 'receiptUsage', 'total', { bytes: num(4), count: num(1), lastEntryId: str('m1'), createdAtServer: ts('2026-11-08T00:00:00.000Z') });
  h.put(LIVE, 'receiptPhotos', 'm1', { data: { bytesValue: Buffer.from('jpeg').toString('base64') } });
  h.ctx.dailyBackup();
  const counts = readFile(h, filesNamed(h, 'backup-2026-11-16.json.gz')[0]).counts;
  assert.deepEqual(Object.keys(counts).sort(), SEED.slice().sort());
  SEED.forEach(name => {
    const present = name === 'projects' || name === 'advanceCaps' || name === 'laborReviews' || name === 'receiptMeta' || name === 'receiptUsage';
    assert.equal(counts[name], present ? 1 : 0);
  });
  ['receiptSettings', 'receiptPhotos'].forEach(name => {
    assert.equal(Object.prototype.hasOwnProperty.call(counts, name), false);
  });
  const backupDocs = readFile(h, filesNamed(h, 'backup-2026-11-16.json.gz')[0]).documents;
  assert.equal(backupDocs.some(item => item.name.indexOf('receiptPhotos') >= 0), false);
  h.clock.ms += 1000;
  h.ctx.incrementalBackup();
  const body = incrBodies(h)[0];
  const ids = idsIn([body]);
  assert.ok(ids.indexOf('r1') >= 0);
  assert.ok(ids.indexOf('m1') >= 0);
  assert.equal(ids.indexOf('c1'), -1);
  assert.equal(ids.indexOf('total'), -1);
  assert.equal(Object.prototype.hasOwnProperty.call(body.counts, 'advanceCaps'), false);
  assert.equal(Object.prototype.hasOwnProperty.call(body.counts, 'purchaseCaps'), false);
  assert.equal(Object.prototype.hasOwnProperty.call(body.counts, 'receiptUsage'), false);
  assert.equal(body.counts.laborReviews, 1);
  assert.equal(body.counts.receiptMeta, 1);
});

test('S3-T11 materialMoves is in both backup lists once and a daily file counts one row', () => {
  const h = createHarness();
  const collections = Array.from(h.ctx.CONFIG.collections);
  const incr = Array.from(h.ctx.CONFIG.incrCollections);
  assert.equal(collections.filter(name => name === 'materialMoves').length, 1);
  assert.equal(incr.filter(name => name === 'materialMoves').length, 1);
  assert.equal(h.ctx.CONFIG.scriptVersion, MARKER);
  h.put(LIVE, 'materialMoves', 'mm1', { createdAtServer: ts('2026-11-08T00:00:00.000Z') });
  h.ctx.dailyBackup();
  const counts = readFile(h, filesNamed(h, 'backup-2026-11-16.json.gz')[0]).counts;
  assert.equal(counts.materialMoves, 1);
  h.clock.ms += 1000;
  h.ctx.incrementalBackup();
  const body = incrBodies(h)[0];
  assert.equal(body.counts.materialMoves, 1);
  assert.ok(idsIn([body]).indexOf('mm1') >= 0);
});

test('S3b-T10 purchaseCaps is on the daily list once and not on the incremental list', () => {
  const h = createHarness();
  const collections = Array.from(h.ctx.CONFIG.collections);
  const incr = Array.from(h.ctx.CONFIG.incrCollections);
  assert.equal(collections.filter(name => name === 'purchaseCaps').length, 1);
  assert.equal(incr.indexOf('purchaseCaps'), -1);
  assert.equal(h.ctx.CONFIG.scriptVersion, MARKER);
  h.put(LIVE, 'purchaseCaps', 'e1', { outQty: num(1) });
  h.put(LIVE, 'laborReviews', 'r1', { createdAtServer: ts('2026-11-08T00:00:00.000Z') });
  h.ctx.dailyBackup();
  const counts = readFile(h, filesNamed(h, 'backup-2026-11-16.json.gz')[0]).counts;
  assert.equal(counts.purchaseCaps, 1);
  h.clock.ms += 1000;
  h.ctx.incrementalBackup();
  const body = incrBodies(h)[0];
  assert.equal(body.counts.laborReviews, 1);
  assert.equal(Object.prototype.hasOwnProperty.call(body.counts, 'purchaseCaps'), false);
  assert.equal(idsIn([body]).indexOf('e1'), -1);
});

test('T-R13 restore state stays under 8000 bytes and an oversize state is refused', () => {
  const h = createHarness();
  for (let i = 0; i < 120; i++) {
    plant(h, 'incr-2026-11-16T' + String(i).padStart(6, '0') + '.json', {
      format: 'incr-v1', createdAt: '2026-11-16T13:00:00.000Z', documents: [],
    });
  }
  plant(h, 'backup-2026-11-16.json', {
    format: 'firestore-rest-v1', date: '2026-11-16', createdAt: '2026-11-16T12:00:00.000Z', documents: [],
  });
  h.ctx.CONFIG.maxRunMs = -1;
  h.ctx.restoreFromBackup('backup-2026-11-16.json', DRILL);
  const raw = h.props.RESTORE_STATE;
  assert.ok(raw.length < 8000);
  assert.throws(() => h.ctx.saveRestoreState_({ blob: 'x'.repeat(8100) }), /8000/);
  assert.equal(h.props.RESTORE_STATE, raw);
  assert.throws(() => h.ctx.PropertiesService.getScriptProperties().setProperty('BIG', 'y'.repeat(9001)), /9KB/);
});

test('T-R14 rotation trashes old copies and keeps the monthly backup', () => {
  const h = createHarness();
  const folder = h.ctx.getFolder_();
  for (let i = 0; i < 420; i++) {
    h.addFile('backup-' + addDays('2026-11-16', -i) + '.json.gz', '{}');
  }
  h.addFile('incr-2026-10-01T000000.json', '{}');
  h.addFile('incr-2026-11-16T120000.json', '{}');
  h.addFile('ledger-incr-2026-10-01.json', '{}');
  h.addFile('ledger-incr-2026-11-16.json', '{}');
  h.addFile('auth-2026-10-01.json', '{}');
  h.addFile('auth-2026-11-16.json', '{}');
  h.addFile('backup-2026-10-01.meta.json', '{}');
  h.addFile('backup-2026-11-16.meta.json', '{}');
  const oldDiff = h.addFile('restore-diff-old.json', '{}');
  oldDiff.setCreatedMs(Date.parse('2026-10-01T00:00:00Z'));
  h.addFile('restore-diff-new.json', '{}');
  h.addFile('notes.txt', 'keep');
  h.ctx.rotate_(folder);
  const live = new Set(h.files.filter(file => !file.trashed).map(file => file.getName()));
  const gone = new Set(h.trashed().map(file => file.getName()));
  assert.equal(live.has('backup-2026-11-16.json.gz'), true);
  assert.equal(gone.has('backup-2026-10-16.json.gz'), true);
  assert.equal(live.has('backup-2026-10-01.json.gz'), true);
  assert.equal(live.has('backup-2025-11-01.json.gz'), true);
  assert.equal(gone.has('backup-2025-10-01.json.gz'), true);
  assert.equal(gone.has('incr-2026-10-01T000000.json'), true);
  assert.equal(live.has('incr-2026-11-16T120000.json'), true);
  assert.equal(gone.has('ledger-incr-2026-10-01.json'), true);
  assert.equal(live.has('ledger-incr-2026-11-16.json'), true);
  assert.equal(gone.has('auth-2026-10-01.json'), true);
  assert.equal(live.has('auth-2026-11-16.json'), true);
  assert.equal(gone.has('backup-2026-10-01.meta.json'), true);
  assert.equal(live.has('backup-2026-11-16.meta.json'), true);
  assert.equal(gone.has('restore-diff-old.json'), true);
  assert.equal(live.has('restore-diff-new.json'), true);
  assert.equal(live.has('notes.txt'), true);
});

test('T-R15 setupAfterPaste installs one daily trigger and one 6-hour trigger', () => {
  const h = createHarness();
  h.ctx.getFolder_();
  const before = h.files.length;
  const done = h.ctx.setupAfterPaste();
  assert.equal(done, h.ctx.MSG.setupDone);
  assert.ok(h.logs.some(line => line === h.ctx.MSG.setupDone));
  assert.ok(h.logs.some(line => line === MARKER));
  assert.equal(h.files.length, before);
  assert.equal(h.fetches.some(item => item.url.indexOf(':batchWrite') >= 0 || item.url.indexOf('batchCreate') >= 0), false);
  const probe = h.fetches.filter(item => item.url.indexOf('batchGet') >= 0);
  assert.equal(probe.length, 1);
  assert.equal(new URL(probe[0].url).searchParams.get('maxResults'), '1');
  assert.equal(probe[0].method, 'get');
  assert.equal(probe[0].body, null);
  h.ctx.setupAfterPaste();
  const handlers = name => h.triggers.filter(item => item.getHandlerFunction() === name);
  assert.equal(handlers('dailyBackup').length, 1);
  assert.equal(handlers('dailyBackup')[0].spec.kind, 'everyDays');
  assert.equal(handlers('dailyBackup')[0].spec.hour, 3);
  assert.equal(handlers('incrementalBackup').length, 1);
  assert.equal(handlers('incrementalBackup')[0].spec.hours, 6);
});

test('T-R20 batchGet is GET with query params and no payload', () => {
  function answer(code, json) {
    const text = json == null ? '' : JSON.stringify(json);
    return {
      getResponseCode() { return code; },
      getContentText() { return text; },
    };
  }
  function assertGet(call, query) {
    assert.equal(call.opts.method, 'get');
    assert.equal(Object.prototype.hasOwnProperty.call(call.opts, 'payload'), false);
    assert.equal(Object.prototype.hasOwnProperty.call(call.opts, 'contentType'), false);
    assert.equal(call.opts.muteHttpExceptions, true);
    assert.equal(call.opts.headers.Authorization, 'Bearer test-oauth-token');
    assert.equal(call.opts.headers['Content-Type'], undefined);
    assert.equal(call.opts.headers['content-type'], undefined);
    const url = new URL(call.url);
    assert.equal(url.pathname.endsWith('/accounts:batchGet'), true);
    Object.keys(query).forEach(key => assert.equal(url.searchParams.get(key), query[key]));
    return url;
  }

  const h = createHarness();
  const calls = [];
  h.ctx.UrlFetchApp.fetch = (url, opts) => {
    calls.push({ url, opts: opts || {} });
    if (calls.length === 1) {
      return answer(200, {
        users: [{ localId: 'u1', email: 'a@example.invalid' }],
        nextPageToken: 'p+2/x',
      });
    }
    return answer(200, { users: [{ localId: 'u2', email: 'b@example.invalid' }] });
  };
  const listed = h.ctx.listAuthUsers_();
  assert.equal(calls.length, 2);
  const first = assertGet(calls[0], { maxResults: '1000' });
  assert.equal(first.searchParams.has('nextPageToken'), false);
  const second = assertGet(calls[1], { maxResults: '1000', nextPageToken: 'p+2/x' });
  assert.equal(second.search, '?maxResults=1000&nextPageToken=p%2B2%2Fx');
  assert.equal(listed.users.length, 2);
  assert.equal(listed.users[0].localId, 'u1');
  assert.equal(listed.users[1].localId, 'u2');
  assert.equal(listed.forbidden, false);

  calls.length = 0;
  h.logs.length = 0;
  h.ctx.UrlFetchApp.fetch = (url, opts) => {
    calls.push({ url, opts: opts || {} });
    return answer(200, { users: [] });
  };
  h.ctx.probeAuth_();
  assert.equal(calls.length, 1);
  assertGet(calls[0], { maxResults: '1' });
  assert.ok(h.logs.indexOf('[auth probe] direct') >= 0);

  calls.length = 0;
  h.logs.length = 0;
  h.ctx.UrlFetchApp.fetch = (url, opts) => {
    calls.push({ url, opts: opts || {} });
    if (calls.length === 1) return answer(403, { error: { message: 'forbidden' } });
    return answer(200, { users: [] });
  };
  h.ctx.probeAuth_();
  assert.equal(calls.length, 2);
  assertGet(calls[0], { maxResults: '1' });
  assertGet(calls[1], { maxResults: '1' });
  assert.equal(calls[1].opts.headers['X-Goog-User-Project'], h.ctx.CONFIG.projectId);
  assert.ok(h.logs.indexOf('[auth probe] user-project') >= 0);

  calls.length = 0;
  const ct = h.ctx.checkedTarget_(DRILL);
  h.ctx.UrlFetchApp.fetch = (url, opts) => {
    calls.push({ url, opts: opts || {} });
    return answer(200, { users: [] });
  };
  h.ctx.assertAuthEmpty_(ct);
  assert.equal(calls.length, 1);
  const emptyUrl = assertGet(calls[0], { maxResults: '1' });
  assert.equal(emptyUrl.pathname, '/v1/projects/' + DRILL + '/accounts:batchGet');

  h.ctx.UrlFetchApp.fetch = () => answer(200, { users: [{ localId: 'u', email: 'u@example.invalid' }] });
  assert.throws(() => h.ctx.assertAuthEmpty_(ct), /target not empty/);
});

test('T-R16 the first incremental uses the ledger cursor and reads the other collections once', () => {
  const h = createHarness();
  h.props.LEDGER_LAST_TS = '2026-11-10T00:00:00.000Z';
  h.put(LIVE, 'ledgerEntries', 'old', { createdAtServer: ts('2026-11-01T00:00:00.000Z') });
  h.put(LIVE, 'ledgerEntries', 'neu', { createdAtServer: ts('2026-11-11T00:00:00.000Z') });
  h.put(LIVE, 'foremen', 'f1', { createdAtServer: ts('2026-11-01T00:00:00.000Z') });
  h.put(LIVE, 'foremen', 'f2', { createdAtServer: ts('2026-11-02T00:00:00.000Z') });
  h.put(LIVE, 'foremanMoves', 'm1', { createdAtServer: ts('2026-11-01T00:00:00.000Z') });
  h.ctx.incrementalBackup();
  const first = idsIn(incrBodies(h)).sort();
  assert.deepEqual(first, ['f1', 'f2', 'm1', 'neu']);
  h.put(LIVE, 'foremen', 'f3', { createdAtServer: ts('2026-11-03T00:00:00.000Z') });
  h.clock.ms += 1000;
  h.ctx.incrementalBackup();
  const second = incrBodies(h)[1];
  assert.deepEqual(idsIn([second]), ['f3']);

  const whole = createHarness();
  whole.put(LIVE, 'ledgerEntries', 'a', { createdAtServer: ts('2026-11-01T00:00:00.000Z') });
  whole.put(LIVE, 'ledgerEntries', 'b', { createdAtServer: ts('2026-11-02T00:00:00.000Z') });
  whole.put(LIVE, 'ledgerEntries', 'c', { createdAtServer: ts('2026-11-03T00:00:00.000Z') });
  whole.ctx.incrementalBackup();
  assert.deepEqual(idsIn(incrBodies(whole)).sort(), ['a', 'b', 'c']);
  assert.ok(JSON.parse(whole.props.READS_DAY).incr >= 3);
});

test('T-R17 a failed roster still writes the sidecar, and the date is Baghdad', () => {
  function at(iso) {
    const h = createHarness();
    h.clock.ms = Date.parse(iso);
    h.hooks.throwOnBatchGet = true;
    h.addFile('incr-2026-10-15T000000.json', '{}');
    h.ctx.dailyBackup();
    const side = readFile(h, filesNamed(h, 'backup-') .find(file => file.getName().endsWith('.meta.json')));
    return { h: h, side: side };
  }
  const early = at('2026-11-15T23:59:00.000Z');
  assert.equal(filesNamed(early.h, 'backup-2026-11-16.json.gz').length, 1);
  assert.equal(early.side.date, '2026-11-16');
  assert.notEqual(early.side.date, '2026-11-15');
  assert.equal(early.side.auth, 'failed');
  assert.equal(early.h.emails.length, 1);
  assert.equal(early.h.emails[0].body, early.h.ctx.MSG.rosterFailed);
  assert.equal(early.h.trashed().some(file => file.getName() === 'incr-2026-10-15T000000.json'), true);
  const later = at('2026-11-16T00:01:00.000Z');
  assert.equal(later.side.date, '2026-11-16');
  assert.equal(later.side.auth, 'failed');
});

test('T-R18 the script has no password field and no settings collection', () => {
  const h = createHarness();
  assert.equal(h.source.indexOf('accounts:update') >= 0, false);
  assert.equal(h.source.indexOf('receiptSettings') >= 0, false);
  assert.equal(h.source.indexOf('receiptMeta') >= 0, true);
  assert.equal(h.source.indexOf('receiptUsage') >= 0, true);
  assert.equal(h.source.indexOf('photoBackup') >= 0, true);
  assert.equal(h.source.indexOf('restorePhotos') >= 0, true);
  assert.equal(h.source.match(/scriptVersion:\s*'bg-r1\+receipts-1'/g).length, 1);
  assert.equal(/['"]password['"]\s*:/.test(h.source), false);
  assert.equal(/['"]rawPassword['"]\s*:/.test(h.source), false);
  h.put(LIVE, 'projects', 'p1', { name: str('P') });
  const file = h.ctx.dailyBackup();
  h.ctx.incrementalBackup();
  const returned = h.ctx.setupAfterPaste();
  assert.throws(() => h.ctx.restoreFromBackup('missing.json', DRILL, { sendPasswordResets: true }), /sendPasswordResets is refused by this script/);
  const bag = [h.logs, h.emails, h.props, returned, file && file.getName()];
  h.files.forEach(item => {
    if (item.trashed) return;
    if (/\.json$/.test(item.getName())) bag.push(readFile(h, item));
  });
  h.fetches.forEach(item => bag.push(item.body));
  bag.forEach(value => assert.equal(badKey(value, new Set()), false));
});

function putPhoto(h, id, projectId, text, iso) {
  const raw = Buffer.from(text);
  h.put(LIVE, 'receiptMeta', id, {
    entryId: str(id), projectId: str(projectId), entryCreatedBy: str('owner'), createdBy: str('owner'),
    mime: str('image/jpeg'), bytes: num(raw.length), createdAtServer: ts(iso),
  });
  h.put(LIVE, 'receiptPhotos', id, {
    entryId: str(id), projectId: str(projectId), createdBy: str('owner'), entryCreatedBy: str('owner'),
    data: { bytesValue: raw.toString('base64') },
  });
  return raw;
}
function jpegNames(h) {
  return h.files.filter(file => !file.trashed && /\.jpg$/.test(file.getName())).map(file => file.getName()).sort();
}
function receiptTrash(h) {
  return h.driveOps.filter(op => (op.op === 'setTrashed' || op.op === 'trash') && op.root === 'AhlAlJazeera-Receipts');
}

test('T-P1 photoBackup copies a JPEG once and never trashes the receipts folder', () => {
  const empty = createHarness();
  const summary = empty.ctx.photoBackup();
  assert.equal(summary.pending, 0);
  assert.equal(summary.cursorDate, null);
  assert.equal(empty.emails.length, 0);
  assert.deepEqual(jpegNames(empty), []);

  const h = createHarness();
  const raw = putPhoto(h, 'e1', 'p1', 'jpeg-one', '2026-11-16T08:00:00.000Z');
  const root = h.ctx.DriveApp.createFolder('AhlAlJazeera-Receipts');
  root.createFolder('p1').createFile(h.ctx.Utilities.newBlob(Buffer.from('keep-me'), 'image/jpeg', 'keep.jpg'));
  h.ctx.photoBackup();
  assert.deepEqual(jpegNames(h), ['e1.jpg', 'keep.jpg']);
  assert.equal(h.files.find(file => file.getName() === 'e1.jpg').getSize(), raw.length);
  assert.equal(h.files.find(file => file.getName() === 'keep.jpg').trashed, false);
  assert.equal(receiptTrash(h).length, 0);
  assert.equal(h.fetches.filter(item => item.url.indexOf('/receiptPhotos/') >= 0).length, 1);
  zeroFetches(h);
  h.ctx.photoBackup();
  assert.deepEqual(jpegNames(h), ['e1.jpg', 'keep.jpg']);
  assert.equal(h.fetches.filter(item => item.url.indexOf('/receiptPhotos/') >= 0).length, 0);
  assert.equal(h.props.PHOTO_LAST_TS, '2026-11-16T08:00:00.000Z');
  h.ctx.rotate_(h.ctx.getFolder_());
  assert.equal(h.files.find(file => file.getName() === 'keep.jpg').trashed, false);
  assert.equal(h.files.find(file => file.getName() === 'e1.jpg').trashed, false);
  assert.equal(receiptTrash(h).length, 0);
});

test('T-P2 photoBackup copies one timestamp across pages', () => {
  const h = createHarness();
  h.ctx.CONFIG.pageSize = 2;
  const same = '2026-11-10T00:00:00.000Z';
  putPhoto(h, 'a', 'p1', 'aa', same);
  putPhoto(h, 'b', 'p1', 'bbb', same);
  putPhoto(h, 'c', 'p1', 'cccc', same);
  h.ctx.photoBackup();
  assert.deepEqual(jpegNames(h), ['a.jpg', 'b.jpg', 'c.jpg']);
  assert.equal(h.props.PHOTO_LAST_TS, same);
  assert.equal(h.fetches.filter(item => item.url.indexOf('/receiptPhotos/') >= 0).length, 3);
  assert.equal(receiptTrash(h).length, 0);
  zeroFetches(h);
  h.ctx.photoBackup();
  assert.deepEqual(jpegNames(h), ['a.jpg', 'b.jpg', 'c.jpg']);
  assert.equal(h.fetches.filter(item => item.url.indexOf('/receiptPhotos/') >= 0).length, 0);
  assert.equal(receiptTrash(h).length, 0);
});

test('T-P3 a photo budget stop keeps the cursor and mails counts once', () => {
  const h = createHarness();
  h.ctx.CONFIG.pageSize = 10;
  const first = putPhoto(h, 'e1', 'p1', '12345', '2026-11-16T01:00:00.000Z');
  putPhoto(h, 'e2', 'p1', '67890', '2026-11-16T02:00:00.000Z');
  h.ctx.CONFIG.photoBudgetPerDay = first.length;
  h.ctx.photoBackup();
  assert.deepEqual(jpegNames(h), ['e1.jpg']);
  assert.equal(h.props.PHOTO_LAST_TS, undefined);
  assert.equal(h.emails.length, 1);
  assert.equal(h.emails[0].subject, 'صور فواتير بانتظار النسخ: 1');
  assert.equal(h.emails[0].body, 'صور فواتير بانتظار النسخ: 1');
  assert.equal(h.emails[0].subject, h.emails[0].body);
  assert.equal(h.emails[0].body.indexOf('p1'), -1);
  h.ctx.photoBackup();
  assert.equal(h.emails.length, 1);
  assert.deepEqual(jpegNames(h), ['e1.jpg']);
  h.ctx.CONFIG.photoBudgetPerDay = 150 * 1024 * 1024;
  h.ctx.photoBackup();
  assert.deepEqual(jpegNames(h), ['e1.jpg', 'e2.jpg']);
  assert.equal(h.props.PHOTO_LAST_TS, '2026-11-16T02:00:00.000Z');
  assert.equal(receiptTrash(h).length, 0);

  const lag = createHarness();
  lag.ctx.CONFIG.photoBudgetPerDay = 0;
  putPhoto(lag, 'old', 'proj-lag', 'abcdef', '2026-11-01T00:00:00.000Z');
  lag.ctx.photoBackup();
  assert.deepEqual(jpegNames(lag), []);
  assert.equal(lag.props.PHOTO_LAST_TS, undefined);
  const budgetMail = 'صور فواتير بانتظار النسخ: 1';
  const lagMail = 'صور فواتير بانتظار النسخ: 1 — متأخر منذ 15 أيام';
  assert.deepEqual(lag.emails.map(mail => mail.subject).sort(), [budgetMail, lagMail].sort());
  assert.deepEqual(lag.emails.map(mail => mail.body).sort(), [budgetMail, lagMail].sort());
  lag.emails.forEach(mail => {
    assert.equal(mail.subject, mail.body);
    assert.equal(mail.body.indexOf('pending='), -1);
    assert.equal(mail.body.indexOf('days='), -1);
    assert.equal(mail.body.indexOf('proj-lag'), -1);
    assert.equal(mail.body.indexOf('old'), -1);
  });
  lag.ctx.photoBackup();
  assert.equal(lag.emails.length, 2);
});

test('T-P4 restorePhotos refuses the live id and writes only a matching JPEG', () => {
  const live = createHarness();
  assert.throws(() => live.ctx.restorePhotos(LIVE), /live target refused/);
  assert.equal(live.writeLog.length, 0);
  assert.equal(live.fetches.length, 0);
  const frozen = Object.freeze({ id: LIVE, checked: true });
  assert.throws(() => live.ctx.writeReceiptPhotos_(frozen, []), /live target refused/);
  assert.equal(live.writeLog.length, 0);

  const h = createHarness();
  const good = Buffer.from('good-jpeg');
  const wrong = Buffer.from('nope');
  function meta(id, projectId, bytes, iso) {
    return doc('receiptMeta', id, {
      entryId: str(id), projectId: str(projectId), entryCreatedBy: str('owner'), createdBy: str('owner'),
      mime: str('image/jpeg'), bytes: num(bytes), createdAtServer: ts(iso),
    });
  }
  const metas = [
    meta('good', 'p1', good.length, '2026-11-16T01:00:00.000Z'),
    meta('bad', 'p1', 50, '2026-11-16T02:00:00.000Z'),
    meta('gone', 'p1', 4, '2026-11-16T03:00:00.000Z'),
  ];
  plant(h, 'backup-2026-11-16.json', {
    format: 'firestore-rest-v1', date: '2026-11-16', createdAt: '2026-11-16T12:00:00.000Z',
    documents: metas.concat([doc('projects', 'p1', { name: str('P') })]),
  });
  const root = h.ctx.DriveApp.createFolder('AhlAlJazeera-Receipts');
  const project = root.createFolder('p1');
  project.createFile(h.ctx.Utilities.newBlob(good, 'image/jpeg', 'good.jpg'));
  project.createFile(h.ctx.Utilities.newBlob(wrong, 'image/jpeg', 'bad.jpg'));
  const result = h.ctx.restorePhotos(DRILL);
  assert.equal(result.created, 1);
  assert.equal(result.skipped, 2);
  assert.equal(h.writeLog.length, 1);
  assert.equal(h.writeLog[0].name.indexOf('/receiptPhotos/good') >= 0, true);
  const fields = h.db[DRILL].receiptPhotos.good.fields;
  assert.deepEqual(Object.keys(fields).sort(), ['createdBy', 'data', 'entryCreatedBy', 'entryId', 'projectId']);
  assert.equal(fields.data.bytesValue, good.toString('base64'));
  assert.equal(h.db[DRILL].receiptPhotos.bad, undefined);
  assert.equal(h.db[DRILL].receiptPhotos.gone, undefined);
  assert.equal(h.db[DRILL].receiptMeta, undefined);

  const phase = createHarness();
  plant(phase, 'backup-2026-11-16.json', {
    format: 'firestore-rest-v1', date: '2026-11-16', createdAt: '2026-11-16T12:00:00.000Z',
    documents: [doc('projects', 'p1', { name: str('P') }), metas[0]],
  });
  phase.ctx.DriveApp.createFolder('AhlAlJazeera-Receipts').createFolder('p1').createFile(
    phase.ctx.Utilities.newBlob(good, 'image/jpeg', 'good.jpg'),
  );
  const done = phase.ctx.restoreFromBackup('backup-2026-11-16.json', DRILL);
  assert.equal(done.phase, 'done');
  assert.ok(phase.db[DRILL].projects.p1);
  assert.ok(phase.db[DRILL].receiptMeta.good);
  assert.ok(phase.db[DRILL].receiptPhotos.good);
  assert.equal(phase.db[DRILL].receiptPhotos.bad, undefined);

  const scoped = createHarness();
  plant(scoped, 'backup-2026-11-16.json', {
    format: 'firestore-rest-v1', date: '2026-11-16', createdAt: '2026-11-16T12:00:00.000Z',
    documents: [doc('projects', 'p1', { name: str('P') }), metas[0]],
  });
  scoped.ctx.DriveApp.createFolder('AhlAlJazeera-Receipts').createFolder('p1').createFile(
    scoped.ctx.Utilities.newBlob(good, 'image/jpeg', 'good.jpg'),
  );
  scoped.ctx.restoreFromBackup('backup-2026-11-16.json', 'demo-scoped-target', { collections: ['projects'] });
  assert.equal(scoped.db['demo-scoped-target'].receiptPhotos, undefined);
  assert.equal(scoped.writeLog.some(item => item.name.indexOf('receiptPhotos') >= 0), false);
});

test('T-R19 the seed is the 19 names when discovery returns nothing', () => {
  const h = createHarness();
  h.ctx.CONFIG.discoverCollections = false;
  h.put(LIVE, 'notes', 'n1', { name: str('N') });
  h.put(LIVE, 'receiptPhotos', 'r1', { bytes: num(4) });
  h.put(LIVE, 'receiptUsage', 'total', { bytes: num(4), count: num(1), lastEntryId: str('m1') });
  h.put(LIVE, 'receiptMeta', 'm1', {
    projectId: str('p1'), bytes: num(4), createdAtServer: ts('2026-11-08T00:00:00.000Z'),
  });
  h.ctx.dailyBackup();
  assert.equal(h.fetches.some(item => item.url.indexOf('listCollectionIds') >= 0), false);
  const backup = readFile(h, filesNamed(h, 'backup-2026-11-16.json.gz')[0]);
  assert.deepEqual(Object.keys(backup.counts).sort(), SEED.slice().sort());
  assert.equal(backup.counts.receiptUsage, 1);
  assert.equal(backup.counts.receiptMeta, 1);
  assert.equal(Object.prototype.hasOwnProperty.call(backup.counts, 'notes'), false);
  assert.equal(Object.prototype.hasOwnProperty.call(backup.counts, 'receiptPhotos'), false);
  assert.equal(Object.prototype.hasOwnProperty.call(backup.counts, 'receiptSettings'), false);
  assert.equal(backup.documents.some(item => item.name.indexOf('/notes/') >= 0), false);
  assert.equal(backup.documents.some(item => item.name.indexOf('receiptPhotos') >= 0), false);
  assert.deepEqual(Array.from(h.ctx.CONFIG.collections).sort(), SEED.slice().sort());
  assert.equal(Array.from(h.ctx.CONFIG.incrCollections).indexOf('receiptMeta') >= 0, true);
  assert.equal(Array.from(h.ctx.CONFIG.incrCollections).indexOf('receiptUsage'), -1);
  assert.deepEqual(Array.from(h.ctx.CONFIG.excludeCollections), ['receiptPhotos']);
  assert.equal(h.source.indexOf('receiptSettings') >= 0, false);
  h.clock.ms += 1000;
  h.ctx.incrementalBackup();
  const incr = incrBodies(h)[0];
  assert.equal(incr.counts.receiptMeta, 1);
  assert.equal(Object.prototype.hasOwnProperty.call(incr.counts, 'receiptUsage'), false);
  assert.equal(idsIn([incr]).indexOf('total'), -1);
});

test('T-P5 photoBackup writes a missing JPEG and trashes nothing', () => {
  const h = createHarness();
  putPhoto(h, 'e1', 'p1', 'jpeg-one', '2026-11-16T08:00:00.000Z');
  assert.equal(h.files.some(file => file.getName() === 'e1.jpg'), false);
  const before = h.driveOps.length;
  h.ctx.photoBackup();
  const during = h.driveOps.slice(before);
  assert.equal(during.some(op => op.op === 'createFile' && op.file === 'e1.jpg'), true);
  assert.deepEqual(during.filter(op => op.op === 'setTrashed' || op.op === 'trash' || op.op === 'delete'), []);
  const written = h.files.find(file => file.getName() === 'e1.jpg');
  assert.ok(written);
  assert.equal(written.trashed, false);
  assert.equal(h.fetches.some(item => item.url.indexOf('/receiptPhotos/e1') >= 0), true);
});

test('T-P6 a day-cap stop before any photo query sends no mail', () => {
  const h = createHarness();
  h.ctx.CONFIG.pageSize = 10;
  setReads(h, { full: 39999, photo: 0 });
  putPhoto(h, 'e9', 'p9', 'zz', '2026-11-16T03:00:00.000Z');
  h.ctx.photoBackup();
  assert.equal(h.fetches.some(item => item.url.indexOf(':runQuery') >= 0), false);
  assert.equal(h.fetches.some(item => item.url.indexOf('/receiptPhotos/') >= 0), false);
  assert.deepEqual(jpegNames(h), []);
  assert.equal(h.props.PHOTO_LAST_TS, undefined);
  assert.equal(h.emails.length, 0);
  setReads(h, { full: 0, photo: 0 });
  h.ctx.photoBackup();
  assert.deepEqual(jpegNames(h), ['e9.jpg']);
  assert.equal(h.emails.length, 0);
});

test('T-P7 writeJpeg_ does not trash a JPEG that is already in the folder', () => {
  const h = createHarness();
  const root = h.ctx.DriveApp.createFolder('AhlAlJazeera-Receipts');
  const existing = root.createFolder('p1').createFile(h.ctx.Utilities.newBlob(Buffer.from('already'), 'image/jpeg', 'e1.jpg'));
  const before = h.driveOps.length;
  h.ctx.writeJpeg_('p1', 'e1', Array.from(Buffer.from('again')));
  const during = h.driveOps.slice(before);
  assert.deepEqual(during.filter(op => op.op === 'setTrashed' || op.op === 'trash' || op.op === 'delete'), []);
  assert.equal(existing.trashed, false);
  assert.equal(h.files.filter(file => file.getName() === 'e1.jpg').every(file => !file.trashed), true);
});

test('T-P8 each photo mail subject and body is the Arabic line', () => {
  const h = createHarness();
  h.ctx.CONFIG.photoBudgetPerDay = 0;
  putPhoto(h, 'old', 'proj-lag', 'abcdef', '2026-11-01T00:00:00.000Z');
  h.ctx.photoBackup();
  const budget = 'صور فواتير بانتظار النسخ: 1';
  const lag = 'صور فواتير بانتظار النسخ: 1 — متأخر منذ 15 أيام';
  const mails = h.emails.map(mail => ({ subject: mail.subject, body: mail.body }));
  mails.sort((a, b) => a.body.length - b.body.length);
  assert.equal(mails.length, 2);
  assert.deepEqual(mails[0], { subject: budget, body: budget });
  assert.deepEqual(mails[1], { subject: lag, body: lag });
});
