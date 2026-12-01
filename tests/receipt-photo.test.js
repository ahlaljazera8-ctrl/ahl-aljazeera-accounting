// Receipt photo gate, ladder, queue, and the one upload batch.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.join(__dirname, '..');
const Photo = require('../public/receipt-photo.js');
const Store = require('../public/receipt-store.js');

// STRINGS.md texts for the S3 strings, copied verbatim, plus «رجوع».
const STRINGS = {
  cardTitle: 'صورة الفاتورة (اختياري)',
  add: 'إضافة صورة',
  remove: 'حذف',
  waitEntry: 'الصورة تنتظر إرسال القيد',
  syncRefused: 'لن تُرسل الصورة لأن القيد مرفوض',
  sendRefused: 'رُفض إرسال الصورة',
  badType: 'صيغة الصورة غير مدعومة. صوّرها مرة ثانية',
  tooBig: 'الصورة كبيرة حتى بعد الضغط',
  quota: 'مساحة الهاتف قليلة. القيد ينحفظ بدون صورة',
  idb: 'تعذر حفظ الصورة على الهاتف',
  budget: 'مساحة الصور امتلأت. القيد ينحفظ بدون صورة',
  logoutBlocked: 'يوجد صور فواتير لم تُرسل. أرسلها أولاً ثم اخرج',
  back: 'رجوع',
};

function local(over) {
  return Object.assign({
    entryId: 'e1', projectId: 'p1', entryCreatedBy: 'site-1', createdAtDevice: 1700000000000,
    deviceId: 'dev-1', mime: 'image/jpeg', width: 32, height: 24, sha256: 'ab'.repeat(32),
    bytes: new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8]), status: 'queued',
  }, over || {});
}

function snap(over) {
  const row = local(over);
  return {
    entryId: row.entryId, projectId: row.projectId, entryCreatedBy: row.entryCreatedBy,
    createdAtDevice: row.createdAtDevice, deviceId: row.deviceId,
  };
}

function taken(over) {
  const row = local(over);
  return { bytes: row.bytes, width: row.width, height: row.height, sha256: row.sha256 };
}

function memory(opts) {
  const rows = new Map();
  const o = opts || {};
  return {
    rows,
    puts: 0,
    async getAll() {
      return [...rows.values()].map(row => {
        const copy = Object.assign({}, row);
        if (row.bytes) copy.bytes = new Uint8Array(row.bytes);
        return copy;
      });
    },
    async put(row) {
      this.puts += 1;
      if (o.fail) throw new Error('idb-down');
      const copy = Object.assign({}, row);
      if (row.bytes) copy.bytes = new Uint8Array(row.bytes);
      else delete copy.bytes;
      rows.set(row.entryId, copy);
    },
    async dropProject(projectId) {
      for (const [id, row] of rows) if (row.projectId === projectId) rows.delete(id);
    },
  };
}

async function withOn(fn) {
  Photo.setForTest(true);
  try { return await fn(); }
  finally { Photo.setForTest(false); }
}

function encodeAt(sizes, types) {
  /** @type {number[][]} */
  const seen = [];
  let i = 0;
  return {
    seen,
    /**
     * @param {number} edge
     * @param {number} quality
     * @returns {Promise<Blob>}
     */
    async encode(edge, quality) {
      const n = sizes[i];
      const type = types ? types[i] : 'image/jpeg';
      seen.push([edge, quality]);
      i += 1;
      const bytes = new Uint8Array(n);
      return /** @type {Blob} */ ({ type, size: n, arrayBuffer: async () => bytes.buffer });
    },
  };
}

function compressWith(sizes, types) {
  const enc = encodeAt(sizes, types);
  return Photo.compress(new Blob([new Uint8Array([1])]), {
    decode: async () => ({ source: /** @type {CanvasImageSource} */ ({}), width: 4000, height: 3000, close() {} }),
    encode: (edge, quality) => enc.encode(edge, quality),
    preview: async () => 'data:image/jpeg;base64,qq==',
  }).then(result => ({ result, seen: enc.seen }));
}

test('compress ladder keeps the first step at or under 200 KiB', async () => {
  const { result, seen } = await compressWith([300000, 100000, 50000, 40000]);
  assert.equal(result.ok, true);
  assert.equal(result.bytes.length, 100000);
  assert.deepEqual(seen, [[1600, 0.72], [1600, 0.6]]);
});

test('compress ladder keeps 700000 bytes and refuses 700001', async () => {
  const kept = await compressWith([300000, 300000, 300000, 700000]);
  assert.equal(kept.result.ok, true);
  assert.equal(kept.result.bytes.length, 700000);
  assert.equal(kept.seen.length, 4);
  const refused = await compressWith([300000, 300000, 300000, 700001]);
  assert.equal(refused.result.ok, false);
  assert.equal(refused.result.reason, 'cap');
});

test('a non-JPEG encode is refused', async () => {
  const { result, seen } = await compressWith([1000], ['image/png']);
  assert.equal(result.ok, false);
  assert.equal(result.reason, 'type');
  assert.equal(seen.length, 1);
});

test('readyToSend returns send, held, and refused', () => {
  const rows = [
    local({ entryId: 'send-me' }),
    local({ entryId: 'held-me' }),
    local({ entryId: 'bad-me', status: 'refused' }),
    local({ entryId: 'gone', status: 'sent' }),
  ];
  const split = Photo.readyToSend(rows, ['held-me'], { 'err-me': 'رُفض الإرسال' });
  rows.push(local({ entryId: 'err-me' }));
  const again = Photo.readyToSend(rows, ['held-me'], { 'err-me': 'رُفض الإرسال' });
  assert.deepEqual(split, { send: ['send-me'], held: ['held-me'], refused: ['bad-me'] });
  assert.deepEqual(again.send, ['send-me']);
  assert.deepEqual(again.held, ['held-me']);
  assert.deepEqual(again.refused, ['bad-me', 'err-me']);
});

test('logout counts queued and held photos and ignores refused', () => {
  const refused = [local({ entryId: 'bad', status: 'refused' })];
  assert.equal(Photo.logoutBlocked(Photo.readyToSend(refused, [], {})), false);
  const queued = Photo.readyToSend([local({ entryId: 'q' }), local({ entryId: 'h' })], ['h'], {});
  assert.equal(Photo.logoutBlocked(queued), true);
  assert.deepEqual(queued, { send: ['q'], held: ['h'], refused: [] });
});

test('the receipt batch matches the merged rules key sets', () => {
  const batch = Photo.buildBatch(local(), 'owner-1');
  assert.deepEqual(Object.keys(batch.meta).sort(), [
    'bytes', 'createdAtDevice', 'createdAtServer', 'createdBy', 'deviceId', 'entryCreatedBy', 'entryId',
    'height', 'mime', 'projectId', 'sha256', 'width',
  ]);
  assert.deepEqual(Object.keys(batch.photo).sort(), ['createdBy', 'data', 'entryCreatedBy', 'entryId', 'projectId']);
  assert.deepEqual(Object.keys(batch.usage).sort(), ['bytes', 'count', 'lastEntryId']);
  assert.equal(batch.meta.mime, 'image/jpeg');
  assert.equal(batch.meta.bytes, 8);
  assert.equal(batch.usage.count, 1);
  assert.equal(batch.photo.data.length, 8);
});

test('sha256 is 64 lowercase hex characters', async () => {
  const hex = await Photo.sha256Hex(new Uint8Array(0));
  assert.equal(hex, 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855');
  assert.match(hex, /^[0-9a-f]{64}$/);
  assert.notEqual(hex, hex.toUpperCase());
});

test('createdByName is omitted from the batch', () => {
  const row = Object.assign(local({ entryCreatedBy: 'site-1' }), { createdByName: 'قديم' });
  const batch = Photo.buildBatch(row, 'owner-live');
  assert.equal(Object.prototype.hasOwnProperty.call(batch.meta, 'createdByName'), false);
  assert.equal(Object.prototype.hasOwnProperty.call(batch.photo, 'createdByName'), false);
  assert.equal(batch.meta.createdBy, 'owner-live');
  assert.equal(batch.meta.entryCreatedBy, 'site-1');
});

test('MSG matches the approved STRINGS.md texts byte for byte', () => {
  assert.deepEqual(Object.keys(Photo.MSG), Object.keys(STRINGS));
  for (const key of Object.keys(STRINGS)) {
    assert.equal(Buffer.from(Photo.MSG[key], 'utf8').equals(Buffer.from(STRINGS[key], 'utf8')), true, key);
  }
  const values = Object.values(Photo.MSG);
  assert.equal(values.includes('١٨٥ ك.ب'), false);
  assert.equal(values.includes('تعذر تحميل الصورة. حاول لاحقاً'), false);
  assert.equal(values.includes('تبقّت صور فواتير'), false);
});

test('public/receipt-photo.js ships RECEIPTS_ON = false', () => {
  const src = fs.readFileSync(path.join(ROOT, 'public/receipt-photo.js'), 'utf8');
  assert.match(src, /const RECEIPTS_ON = false;/);
  assert.equal(src.includes('RECEIPTS_ON = true'), false);
});

test('setting RECEIPTS_ON in a prod-like context leaves on() false', () => {
  Photo.setForTest(false);
  try {
    assert.equal(Photo.on(), false);
    Photo.RECEIPTS_ON = true;
    assert.equal(Photo.RECEIPTS_ON, false);
    assert.equal(Photo.on(), false);
    Photo.setForTest(true);
    assert.equal(Photo.on(), true);
    assert.equal(Photo.RECEIPTS_ON, false);
    Photo.setForTest(false);
    assert.equal(Photo.on(), false);
    /** @type {any} */ (global).location = { hostname: 'ahl-aljazeera.web.app' };
    Photo.RECEIPTS_ON = true;
    Photo.setForTest(true);
    assert.equal(Photo.RECEIPTS_ON, false);
    assert.equal(Photo.on(), false);
  } finally {
    delete /** @type {any} */ (global).location;
    Photo.setForTest(false);
  }
});

test('toCSV header is unchanged', () => {
  const L = require('../public/ledger.js');
  const header = 'id,projectId,projectName,entryDate,direction,entryType,amount,signedAmount,currency,description,partyName,isReversal,reversesEntryId,reversalReason,createdBy,createdByName,createdAtDevice,deviceId';
  const csv = L.toCSV([local({ id: 'e1', entryType: 'materials', direction: 'expense', amount: 1 })], [{ id: 'p1', name: 'مشروع' }]);
  assert.equal(csv.slice(1).split('\r\n')[0], header);
});

test('a low phone quota does not keep the photo and a missing estimate does', async () => {
  await withOn(async () => {
    const low = memory();
    const blocked = await Store.attachLocal(snap(), taken(), {
      uid: 'u1', storage: low, estimate: async () => ({ quota: 100, usage: 0 }),
    });
    assert.equal(blocked, 'quota');
    assert.equal(low.puts, 0);
    const thrown = memory();
    const keptThrow = await Store.attachLocal(snap(), taken(), {
      uid: 'u1',
      storage: thrown,
      estimate: async () => { throw new Error('estimate-missing'); },
    });
    assert.equal(keptThrow, 'kept');
    assert.equal(thrown.puts, 1);
    const missing = memory();
    const keptMissing = await Store.attachLocal(snap(), taken(), { uid: 'u1', storage: missing });
    assert.equal(keptMissing, 'kept');
    assert.equal(missing.puts, 1);
  });
});

test('an IndexedDB failure does not keep the photo and does not throw', async () => {
  await withOn(async () => {
    const box = memory({ fail: true });
    const result = await Store.attachLocal(snap(), taken(), {
      uid: 'u1', storage: box, estimate: async () => ({ quota: 1e15, usage: 0 }),
    });
    assert.equal(result, 'idb');
    assert.equal(box.rows.size, 0);
  });
});

test('permission-denied with the same meta is sent and a mismatch is refused', async () => {
  await withOn(async () => {
    const bytes = new Uint8Array([9, 8, 7, 6]);
    const sha = await Photo.sha256Hex(bytes);
    const same = memory();
    await same.put(local({ bytes, sha256: sha }));
    let commits = 0;
    await Store.kick({
      uid: 'u1',
      storage: same,
      sessionOpen: () => true,
      outbox: () => [],
      syncErrors: () => ({}),
      commit: () => { commits += 1; const err = new Error('denied'); err.code = 'permission-denied'; throw err; },
      readMeta: async () => ({ bytes: bytes.length, sha256: sha }),
      readUsage: async () => ({ bytes: 0 }),
    });
    assert.equal(commits, 1);
    const sent = (await same.getAll())[0];
    assert.equal(sent.status, 'sent');
    assert.equal(sent.bytes, undefined);
    const other = memory();
    await other.put(local({ entryId: 'e2', bytes, sha256: sha }));
    const notices = [];
    await Store.kick({
      uid: 'u1',
      storage: other,
      sessionOpen: () => true,
      outbox: () => [],
      syncErrors: () => ({}),
      commit: () => { const err = new Error('denied'); err.code = 'permission-denied'; throw err; },
      readMeta: async () => ({ bytes: 1, sha256: 'cd'.repeat(32) }),
      readUsage: async () => ({ bytes: 0 }),
      showNotice: kind => notices.push(kind),
    });
    const refused = (await other.getAll())[0];
    assert.equal(refused.status, 'refused');
    assert.equal(refused.bytes.length, 4);
    assert.deepEqual(notices, ['send']);
  });
});

test('kick does not touch Firestore while RECEIPTS_ON is false', async () => {
  const box = memory();
  await box.put(local());
  let commits = 0;
  let reads = 0;
  await Store.kick({
    uid: 'u1',
    storage: box,
    commit: () => { commits += 1; return Promise.resolve(); },
    readMeta: () => { reads += 1; return Promise.resolve(null); },
    readUsage: () => { reads += 1; return Promise.resolve(null); },
  });
  assert.equal(commits, 0);
  assert.equal(reads, 0);
  assert.equal(Photo.RECEIPTS_ON, false);
});

test('one writeBatch writes meta, photo, and usage', async () => {
  const seen = [];
  const fsMod = {
    writeBatch() {
      const ops = [];
      return {
        set(ref, data) { ops.push({ ref, data }); },
        commit() { seen.push(ops); return Promise.resolve(); },
      };
    },
    doc(db, col, id) { return { db, col, id }; },
    serverTimestamp() { return { serverTimestamp: true }; },
    increment(n) { return { increment: n }; },
    Bytes: { fromUint8Array(u8) { return { fromUint8Array: u8 }; } },
  };
  const batch = Photo.buildBatch(local(), 'owner-1');
  await Store.commitReceiptBatch(fsMod, { name: 'db' }, batch);
  assert.equal(seen.length, 1);
  assert.equal(seen[0].length, 3);
  assert.equal(seen[0][0].ref.col, 'receiptMeta');
  assert.equal(seen[0][0].data.createdAtServer.serverTimestamp, true);
  assert.equal(seen[0][1].ref.col, 'receiptPhotos');
  assert.equal(seen[0][1].data.data.fromUint8Array.length, 8);
  assert.equal(seen[0][2].ref.col, 'receiptUsage');
  assert.equal(seen[0][2].data.count.increment, 1);
  assert.equal(seen[0][2].data.bytes.increment, 8);
});

test('a transient upload failure is kept and a later kick sends it', async () => {
  await withOn(async () => {
    const box = memory();
    const bytes = new Uint8Array([4, 5, 6]);
    const sha = await Photo.sha256Hex(bytes);
    await box.put(local({ bytes, sha256: sha }));
    let tries = 0;
    const deps = {
      uid: 'u1',
      storage: box,
      sessionOpen: () => true,
      outbox: () => [],
      syncErrors: () => ({}),
      readUsage: async () => ({ bytes: 0 }),
      readMeta: async () => null,
      commit: () => {
        tries += 1;
        if (tries === 1) { const err = new Error('down'); err.code = 'unavailable'; throw err; }
        return Promise.resolve();
      },
    };
    await Store.kick(deps);
    assert.equal((await box.getAll())[0].status, 'queued');
    assert.equal((await box.getAll())[0].bytes.length, 3);
    await Store.kick(deps);
    assert.equal(tries, 2);
    assert.equal((await box.getAll())[0].status, 'sent');
    assert.equal((await box.getAll())[0].bytes, undefined);
  });
});

test('a full photo budget is kept and not sent', async () => {
  await withOn(async () => {
    const box = memory();
    await box.put(local());
    let commits = 0;
    const notices = [];
    await Store.kick({
      uid: 'u1',
      storage: box,
      sessionOpen: () => true,
      outbox: () => [],
      syncErrors: () => ({}),
      readUsage: async () => ({ bytes: 700000000 }),
      commit: () => { commits += 1; return Promise.resolve(); },
      showNotice: kind => notices.push(kind),
    });
    assert.equal(commits, 0);
    const row = (await box.getAll())[0];
    assert.equal(row.status, 'budget');
    assert.equal(row.bytes.length, 8);
    assert.deepEqual(notices, ['budget']);
  });
});

test('a sync error is not sent and the bytes stay', async () => {
  await withOn(async () => {
    const box = memory();
    await box.put(local({ entryId: 'bad-entry' }));
    let commits = 0;
    const notices = [];
    await Store.kick({
      uid: 'u1',
      storage: box,
      sessionOpen: () => true,
      outbox: () => [],
      syncErrors: () => ({ 'bad-entry': 'رُفض الإرسال' }),
      commit: () => { commits += 1; return Promise.resolve(); },
      showNotice: kind => notices.push(kind),
    });
    assert.equal(commits, 0);
    const row = (await box.getAll())[0];
    assert.equal(row.status, 'refused');
    assert.equal(row.bytes.length, 8);
    assert.deepEqual(notices, ['sync']);
  });
});

function clientContext() {
  const context = {
    console, setTimeout, clearTimeout, Map, Object, Array, String, Number, Promise, Error, TypeError,
    navigator: { onLine: true },
    sessionEpoch: 1,
    syncNotice: '',
    demoRole() { return ''; },
    $(sel) { return { hidden: sel === '#shell', textContent: '', addEventListener() {} }; },
    render() {},
    paintBell() {},
    holdSession() { return Promise.resolve(); },
    signOutPending() { return ''; },
    clearSignOutPending() {},
    withTimeout(p) { return Promise.resolve(p); },
    MISSING_PROFILE_MSG: 'missing',
    SUSPENDED_MSG: 'suspended',
    SESSION_DEAD_MSG: 'dead',
    cache: {},
    K: {
      projects: 'projects', entries: 'entries', outbox: 'outbox', finance: 'projectFinance',
      terms: 'subcontractTerms', subcontracts: 'subcontracts', amendments: 'subcontractAmendments',
      foremen: 'foremen', foremanMoves: 'foremanMoves', parties: 'parties', agreements: 'agreements',
      accountTxns: 'accountTxns', statementApprovals: 'statementApprovals', laborReviews: 'laborReviews',
      slotLosers: 'slotLosers', linkRefusals: 'linkRefusals', syncErrors: 'syncErrors',
      sessionUser: 'sessionUser', statusPending: 'statusPending', pullWatermark: 'pullWatermark',
      goneProjectNames: 'goneProjectNames',
    },
  };
  context.window = context;
  context.globalThis = context;
  context.get = (k, d) => (context.cache[k] === undefined ? d : JSON.parse(JSON.stringify(context.cache[k])));
  context.set = (k, v) => { context.cache[k] = JSON.parse(JSON.stringify(v)); };
  vm.createContext(context);
  for (const file of ['ledger.js', 'sync.js', 'sync-status.js', 'firebase-client.js']) {
    vm.runInContext(fs.readFileSync(path.join(ROOT, 'public', file), 'utf8'), context, { filename: file });
  }
  return context;
}

test('an offline flush still calls kick', async () => {
  Photo.setForTest(true);
  try {
    const context = clientContext();
    context.navigator.onLine = false;
    context.ReceiptPhoto = Photo;
    let kicks = 0;
    context.ReceiptStore = { kick() { kicks += 1; return Promise.resolve(); } };
    const run = Promise.resolve();
    context.flushing = run;
    await context.performFlush(context.sessionEpoch, run);
    assert.equal(kicks, 1);
  } finally {
    Photo.setForTest(false);
  }
});

test('forgetGoneProjects calls dropProject', async () => {
  Photo.setForTest(true);
  try {
    const context = clientContext();
    context.deleteRemovedLocalIds = () => Promise.resolve();
    context.ReceiptPhoto = Photo;
    const dropped = [];
    context.ReceiptStore = {
      dropProject(id) { dropped.push(id); return Promise.resolve(); },
    };
    context.set(context.K.projects, [{ id: 'p-gone', createdAtServer: 1 }]);
    context.set(context.K.entries, []);
    context.set(context.K.outbox, []);
    await context.forgetGoneProjects({ uid: 'u-ameer', role: 'owner', active: true }, ['p-gone'], async () => []);
    assert.deepEqual(dropped, ['p-gone']);
  } finally {
    Photo.setForTest(false);
  }
});

test('the demo project delete calls dropProject', async () => {
  Photo.setForTest(true);
  try {
    const context = clientContext();
    context.ReceiptPhoto = Photo;
    const dropped = [];
    context.ReceiptStore = { dropProject(id) { dropped.push(id); return Promise.resolve(); } };
    context.me = () => ({ uid: 'u-ameer', role: 'owner', active: true });
    context.demoRole = () => 'owner';
    context.location = { hash: '#home', search: '' };
    context.document = {
      addEventListener() {},
      querySelector() { return null; },
      querySelectorAll() { return []; },
      createElement() { return { dataset: {}, appendChild() {} }; },
      createElementNS() { return { setAttribute() {} }; },
      body: { dataset: {}, appendChild() {} },
      title: '',
    };
    context.addEventListener = () => {};
    context.Accounts = { balances() { return { net: 0 }; } };
    context.PeopleDir = { RENDER_ERROR: 'render', TIMEOUT_MS: 1, createLoader() { return { reset() {} }; } };
    context.uuid = () => 'id';
    context.today = () => '2026-11-30';
    context.deviceId = 'dev';
    context.deleteLock = false;
    context.flushing = null;
    context.set(context.K.projects, [{ id: 'p-market', name: 'بناية السوق', status: 'active' }]);
    context.set(context.K.entries, []);
    context.set(context.K.outbox, []);
    context.set(context.K.foremen, []);
    context.set(context.K.accountTxns, []);
    context.set(context.K.parties, []);
    vm.runInContext(fs.readFileSync(path.join(ROOT, 'public/render.js'), 'utf8'), context, { filename: 'render.js' });
    await context.deleteProjectNow('p-market');
    assert.deepEqual(dropped, ['p-market']);
  } finally {
    Photo.setForTest(false);
  }
});

test('the online project delete calls dropProject', async () => {
  Photo.setForTest(true);
  try {
    const context = clientContext();
    context.ReceiptPhoto = Photo;
    const dropped = [];
    context.ReceiptStore = { dropProject(id) { dropped.push(id); return Promise.resolve(); } };
    context.me = () => ({ uid: 'u-ameer', role: 'owner', active: true });
    context.demoRole = () => '';
    context.navigator.onLine = true;
    context.location = { hash: '#home', search: '' };
    context.document = {
      addEventListener() {},
      querySelector() { return null; },
      querySelectorAll() { return []; },
      createElement() { return { dataset: {}, appendChild() {} }; },
      createElementNS() { return { setAttribute() {} }; },
      body: { dataset: {}, appendChild() {} },
      title: '',
    };
    context.addEventListener = () => {};
    context.deleteRemovedLocalIds = () => Promise.resolve();
    context.ensureFirebase = async () => ({ deleteProject: async () => {} });
    context.Accounts = { balances() { return { net: 0 }; } };
    context.PeopleDir = {
      RENDER_ERROR: 'render',
      TIMEOUT_MS: 1,
      createLoader() { return { reset() {} }; },
    };
    context.uuid = () => 'id';
    context.today = () => '2026-11-30';
    context.deviceId = 'dev';
    context.deleteLock = false;
    context.flushing = null;
    context.set(context.K.projects, [{ id: 'p-market', name: 'بناية السوق', status: 'active' }]);
    context.set(context.K.entries, []);
    context.set(context.K.outbox, []);
    context.set(context.K.foremen, []);
    context.set(context.K.accountTxns, []);
    context.set(context.K.parties, []);
    vm.runInContext(fs.readFileSync(path.join(ROOT, 'public/render.js'), 'utf8'), context, { filename: 'render.js' });
    await context.deleteProjectNow('p-market');
    assert.deepEqual(dropped, ['p-market']);
  } finally {
    Photo.setForTest(false);
  }
});

test('gate off: the entry form has no photo card', () => {
  Photo.setForTest(false);
  try {
    const context = clientContext();
    context.ReceiptPhoto = Photo;
    context.me = () => ({ uid: 'u-ameer', role: 'owner', active: true });
    context.demoRole = () => 'owner';
    context.uuid = () => 'form-id';
    context.today = () => '2026-11-30';
    context.deviceId = 'dev';
    context.location = { hash: '#entry', search: '' };
    context.document = {
      addEventListener() {},
      querySelector() { return null; },
      querySelectorAll() { return []; },
      createElement() { return { dataset: {}, appendChild() {} }; },
      createElementNS() { return { setAttribute() {} }; },
      body: { dataset: {}, appendChild() {} },
      title: '',
    };
    context.addEventListener = () => {};
    context.PeopleDir = { RENDER_ERROR: 'render', TIMEOUT_MS: 1, createLoader() { return { reset() {} }; } };
    context.set(context.K.projects, [{ id: 'p-school', name: 'مشروع المدرسة', status: 'active' }]);
    context.set(context.K.entries, []);
    context.set(context.K.outbox, []);
    context.set(context.K.foremen, []);
    context.set(context.K.subcontracts, []);
    vm.runInContext(fs.readFileSync(path.join(ROOT, 'public/render.js'), 'utf8'), context, { filename: 'render.js' });
    const off = vm.runInContext('views.entry()', context);
    assert.equal(typeof off, 'string');
    assert.equal(off.includes('receipt-card'), false);
    assert.equal(off.includes('receipt-file'), false);
    assert.equal(off.includes('type="file"'), false);
    Photo.setForTest(true);
    const on = vm.runInContext('views.entry()', context);
    assert.equal(on.includes('id="receipt-card"'), true);
    assert.equal(on.includes('id="receipt-file"'), true);
  } finally {
    Photo.setForTest(false);
  }
});
