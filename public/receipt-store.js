// Local receipt bytes and the one upload batch. Opened only after ReceiptPhoto.on() is true.
(function (root, factory) {
  const api = factory(root);
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.ReceiptStore = api;
})(typeof self !== 'undefined' ? self : /** @type {Window} */ (/** @type {unknown} */ (this)), /** @param {Window} root @returns {ReceiptStoreApi} */ function (root) {
  'use strict';

  const BUDGET_BYTES = 700000000;
  const FREE_MIN = 50 * 1024 * 1024;
  const PENDING_MAX = 30 * 1024 * 1024;
  const PENDING_COUNT = 60;
  const SEND_MS = 60000;
  /** @type {Promise<void> | null} */
  let kicking = null;
  /** @type {Set<string>} */
  const inFlight = new Set();
  /** @type {Map<string, ReceiptStorage>} */
  const dbByUid = new Map();
  /** @type {Map<string, ReceiptLocal>} */
  const known = new Map();

  /**
   * @returns {ReceiptPhotoApi}
   */
  /**
   * @param {string} id
   * @returns {unknown}
   */
  function nodeRequire(id) {
    if (typeof module !== 'object' || !module) return null;
    const host = /** @type {{ require?: (spec: string) => unknown }} */ (/** @type {unknown} */ (module));
    if (typeof host.require !== 'function') return null;
    return host.require(id);
  }

  /**
   * @returns {ReceiptPhotoApi}
   */
  function photo() {
    const loaded = nodeRequire('./receipt-photo.js');
    if (loaded) return /** @type {ReceiptPhotoApi} */ (loaded);
    const live = root && root.ReceiptPhoto;
    if (!live) throw new Error('ReceiptPhoto');
    return live;
  }

  /**
   * @returns {SyncStatusApi | null}
   */
  function syncStatus() {
    if (root && root.SyncStatus) return root.SyncStatus;
    const loaded = nodeRequire('./sync-status.js');
    return loaded ? /** @type {SyncStatusApi} */ (loaded) : null;
  }

  /**
   * @param {unknown} bytes
   * @returns {Uint8Array}
   */
  function asU8(bytes) {
    if (bytes instanceof Uint8Array) {
      const out = new Uint8Array(bytes.byteLength);
      out.set(/** @type {Uint8Array} */ (bytes));
      return out;
    }
    if (bytes instanceof ArrayBuffer) return new Uint8Array(bytes);
    return new Uint8Array(0);
  }

  /**
   * @param {unknown} bytes
   * @returns {number}
   */
  function byteLen(bytes) {
    if (!bytes || typeof /** @type {{ byteLength?: unknown }} */ (bytes).byteLength !== 'number') return 0;
    return /** @type {{ byteLength: number }} */ (bytes).byteLength;
  }

  /**
   * @param {ReceiptLocal} row
   * @returns {ReceiptLocal}
   */
  function cloneRow(row) {
    /** @type {ReceiptLocal} */
    const copy = {
      entryId: row.entryId,
      projectId: row.projectId,
      entryCreatedBy: row.entryCreatedBy,
      createdAtDevice: row.createdAtDevice,
      deviceId: row.deviceId,
      mime: 'image/jpeg',
      width: row.width,
      height: row.height,
      sha256: row.sha256,
      status: row.status,
    };
    if (row.bytes) copy.bytes = /** @type {ArrayBuffer} */ (asU8(row.bytes).buffer);
    if (typeof row.createdBy === 'string') copy.createdBy = row.createdBy;
    if (typeof row.createdAtServer === 'number' && Number.isFinite(row.createdAtServer)) copy.createdAtServer = row.createdAtServer;
    if (row.saveOffered === true) copy.saveOffered = true;
    return copy;
  }

  function publishKnown() {
    const api = photo();
    if (typeof api.setPhotoIds === 'function') api.setPhotoIds([...known.keys()]);
  }

  /**
   * @param {ReceiptLocal | null | undefined} row
   */
  function rememberKnown(row) {
    if (!row || !row.entryId) return;
    known.set(row.entryId, cloneRow(row));
  }

  /**
   * A missing or non-finite mark stays null, which is what a phone has before the first pull.
   * @param {unknown} current
   * @returns {number | null}
   */
  function watermarkToStore(current) {
    return typeof current === 'number' && Number.isFinite(current) ? current : null;
  }

  /**
   * @param {unknown} ts
   * @returns {number | null}
   */
  function serverMillis(ts) {
    if (typeof ts === 'number' && Number.isFinite(ts)) return ts;
    if (ts && typeof /** @type {{ toMillis?: unknown }} */ (ts).toMillis === 'function') {
      const n = /** @type {{ toMillis: () => number }} */ (ts).toMillis();
      return typeof n === 'number' && Number.isFinite(n) ? n : null;
    }
    if (ts && typeof /** @type {{ seconds?: unknown }} */ (ts).seconds === 'number') {
      return /** @type {{ seconds: number }} */ (ts).seconds * 1000;
    }
    return null;
  }

  /**
   * @template T
   * @param {IDBRequest<T>} request
   * @returns {Promise<T>}
   */
  function idbReq(request) {
    return new Promise((ok, no) => {
      request.onsuccess = () => ok(request.result);
      request.onerror = () => no(request.error);
    });
  }

  /**
   * @param {IDBDatabase} db
   * @param {string} key
   * @returns {Promise<unknown>}
   */
  async function readStateValue(db, key) {
    try {
      return await idbReq(db.transaction('state', 'readonly').objectStore('state').get(key));
    } catch (e) {
      return null;
    }
  }

  /**
   * @param {IDBDatabase} db
   * @returns {Promise<void>}
   */
  async function writeState(db) {
    const mark = watermarkToStore(await readStateValue(db, 'metaWatermark'));
    const rows = await idbReq(db.transaction('photos', 'readonly').objectStore('photos').getAll());
    /** @type {string[]} */
    const queue = [];
    /** @type {Record<string, 'refused' | 'budget'>} */
    const errors = {};
    for (const row of rows || []) {
      if (!row || row.status === 'sent' || !row.entryId) continue;
      queue.push(row.entryId);
      if (row.status === 'refused' || row.status === 'budget') errors[row.entryId] = row.status;
    }
    /** @type {Promise<void>} */
    const pending = new Promise((ok, no) => {
      const tx = db.transaction('state', 'readwrite');
      const store = tx.objectStore('state');
      store.put(queue, 'queue');
      store.put(errors, 'errors');
      store.put(mark, 'metaWatermark');
      tx.oncomplete = () => ok();
      tx.onerror = () => no(tx.error);
    });
    await pending;
  }

  /**
   * @param {string} uid
   * @returns {ReceiptStorage}
   */
  function idbStorage(uid) {
    const cached = dbByUid.get(uid);
    if (cached) return cached;
    /** @type {Promise<IDBDatabase> | null} */
    let opening = null;
    /** @type {IDBDatabase | null} */
    let handle = null;
    function open() {
      if (!opening) {
        opening = new Promise((ok, no) => {
          const request = indexedDB.open('aj-ph-' + uid, 1);
          request.onupgradeneeded = () => {
            const db = request.result;
            if (!db.objectStoreNames.contains('photos')) db.createObjectStore('photos', { keyPath: 'entryId' });
            if (!db.objectStoreNames.contains('state')) db.createObjectStore('state');
          };
          request.onsuccess = () => {
            handle = request.result;
            handle.onversionchange = () => {
              if (handle) handle.close();
              handle = null;
              opening = null;
              dbByUid.delete(uid);
            };
            ok(handle);
          };
          request.onerror = () => { opening = null; no(request.error || new Error('idb')); };
        });
      }
      return opening;
    }
    function close() {
      if (handle) {
        try { handle.close(); } catch (e) { /* the logout delete still runs */ }
      }
      handle = null;
      opening = null;
      dbByUid.delete(uid);
    }
    /** @type {ReceiptStorage} */
    const storage = {
      async getAll() {
        const db = await open();
        const rows = await idbReq(db.transaction('photos', 'readonly').objectStore('photos').getAll());
        return (rows || []).map(row => cloneRow(row));
      },
      async put(row) {
        const db = await open();
        const stored = cloneRow(row);
        if (!stored.bytes) delete stored.bytes;
        /** @type {Promise<void>} */
        const pending = new Promise((ok, no) => {
          const tx = db.transaction('photos', 'readwrite');
          tx.objectStore('photos').put(stored);
          tx.oncomplete = () => ok();
          tx.onerror = () => no(tx.error || new Error('idb'));
          tx.onabort = () => no(tx.error || new Error('idb'));
        });
        await pending;
        await writeState(db).catch(() => {});
      },
      async dropProject(projectId) {
        const db = await open();
        const rows = await idbReq(db.transaction('photos', 'readonly').objectStore('photos').getAll());
        /** @type {Promise<void>} */
        const pending = new Promise((ok, no) => {
          const tx = db.transaction('photos', 'readwrite');
          const store = tx.objectStore('photos');
          (rows || []).forEach(row => {
            if (row && row.projectId === projectId) store.delete(row.entryId);
          });
          tx.oncomplete = () => ok();
          tx.onerror = () => no(tx.error || new Error('idb'));
        });
        await pending;
        await writeState(db).catch(() => {});
      },
      async readKey(key) {
        const db = await open();
        const value = await readStateValue(db, key);
        return value === undefined ? null : value;
      },
      async writeKey(key, value) {
        const db = await open();
        /** @type {Promise<void>} */
        const pending = new Promise((ok, no) => {
          const tx = db.transaction('state', 'readwrite');
          tx.objectStore('state').put(value, key);
          tx.oncomplete = () => ok();
          tx.onerror = () => no(tx.error || new Error('idb'));
        });
        await pending;
      },
    };
    storage.close = close;
    dbByUid.set(uid, storage);
    return storage;
  }

  /**
   * @param {ReceiptStoreDeps | undefined} deps
   * @returns {string}
   */
  function uidOf(deps) {
    if (!deps) return '';
    if (typeof deps.uid === 'function') return String(deps.uid() || '');
    return typeof deps.uid === 'string' ? deps.uid : '';
  }

  /**
   * @param {ReceiptStoreDeps | undefined} deps
   * @param {string} uid
   * @returns {ReceiptStorage | null}
   */
  function storageFor(deps, uid) {
    if (deps && deps.storage) return deps.storage;
    if (!uid || typeof indexedDB === 'undefined' || !indexedDB || typeof indexedDB.open !== 'function') return null;
    return idbStorage(uid);
  }

  /**
   * Missing or throwing estimate keeps the photo. That is not the quota string.
   * @param {ReceiptStoreDeps | undefined} deps
   * @param {number} pendingBytes
   * @param {number} pendingCount
   * @param {number} extra
   * @returns {Promise<boolean>}
   */
  async function quotaAllows(deps, pendingBytes, pendingCount, extra) {
    /** @type {(() => Promise<{ quota?: number, usage?: number }>) | null} */
    let estimate = null;
    if (deps && typeof deps.estimate === 'function') estimate = deps.estimate;
    else if (typeof navigator !== 'undefined' && navigator.storage && typeof navigator.storage.estimate === 'function') {
      estimate = () => navigator.storage.estimate();
    }
    if (!estimate) return true;
    /** @type {{ quota?: number, usage?: number } | null | undefined} */
    let info;
    try { info = await estimate(); }
    catch (e) { return true; }
    if (!info || typeof info.quota !== 'number' || typeof info.usage !== 'number') return true;
    if (!Number.isFinite(info.quota) || !Number.isFinite(info.usage)) return true;
    const free = info.quota - info.usage;
    if (free < FREE_MIN) return false;
    if (pendingBytes + extra >= PENDING_MAX) return false;
    if (pendingCount >= PENDING_COUNT) return false;
    return true;
  }

  /**
   * @param {ReceiptSnap} snap
   * @param {{ bytes: Uint8Array, width: number, height: number, sha256: string }} taken
   * @param {ReceiptStoreDeps} [deps]
   * @returns {Promise<'kept' | 'quota' | 'idb' | 'off'>}
   */
  async function attachLocal(snap, taken, deps) {
    if (!photo().on()) return 'off';
    if (!snap || !snap.entryId || !taken || !taken.bytes) return 'idb';
    const uid = uidOf(deps);
    const storage = storageFor(deps, uid);
    if (!storage) return 'idb';
    /** @type {ReceiptLocal[]} */
    let rows;
    try { rows = await storage.getAll(); }
    catch (e) { return 'idb'; }
    const pending = rows.filter(row => row && row.bytes && row.status !== 'sent' && row.entryId !== snap.entryId);
    const pendingBytes = pending.reduce((sum, row) => sum + byteLen(row.bytes), 0);
    const extra = byteLen(taken.bytes);
    const allowed = await quotaAllows(deps, pendingBytes, pending.length, extra);
    if (!allowed) return 'quota';
    /** @type {ReceiptLocal} */
    const row = {
      entryId: snap.entryId,
      projectId: snap.projectId,
      entryCreatedBy: snap.entryCreatedBy,
      createdAtDevice: snap.createdAtDevice,
      deviceId: snap.deviceId,
      mime: 'image/jpeg',
      width: taken.width,
      height: taken.height,
      sha256: taken.sha256,
      bytes: taken.bytes,
      status: 'queued',
    };
    try { await storage.put(row); }
    catch (e) { return 'idb'; }
    rememberKnown(row);
    publishKnown();
    return 'kept';
  }

  /**
   * @param {unknown} err
   * @returns {boolean}
   */
  function isDenied(err) {
    const code = String((err && /** @type {{ code?: string }} */ (err).code) || '');
    return code === 'permission-denied' || code.indexOf('permission-denied') >= 0;
  }

  /**
   * @param {unknown} err
   * @returns {boolean}
   */
  function isDead(err) {
    const status = syncStatus();
    return !!(status && typeof status.isDeadAuth === 'function' && status.isDeadAuth(/** @type {SyncFailure} */ (err)));
  }

  /**
   * @param {unknown} err
   * @returns {boolean}
   */
  function isTransient(err) {
    if (!err) return false;
    if (/** @type {{ timeout?: boolean }} */ (err).timeout) return true;
    const status = syncStatus();
    return !!(status && typeof status.isTransient === 'function' && status.isTransient(/** @type {SyncFailure} */ (err)));
  }

  /**
   * @param {Promise<unknown>} job
   * @param {number} ms
   * @returns {Promise<unknown>}
   */
  function withTimeout(job, ms) {
    /** @type {ReturnType<typeof setTimeout> | undefined} */
    let timer;
    const timeout = new Promise((_, no) => {
      timer = setTimeout(() => {
        const err = /** @type {Error & { timeout?: boolean }} */ (new Error('timeout'));
        err.timeout = true;
        no(err);
      }, ms);
    });
    return Promise.race([Promise.resolve(job), timeout]).finally(() => clearTimeout(timer));
  }

  /**
   * @param {ReceiptStoreDeps} deps
   * @param {'sync' | 'send' | 'budget'} kind
   */
  function notice(deps, kind) {
    if (typeof deps.showNotice !== 'function') return;
    try { deps.showNotice(kind); }
    catch (e) { /* a paint failure does not change the row */ }
  }

  /**
   * @param {any} fs
   * @param {any} db
   * @param {ReceiptBatch} batch
   * @returns {Promise<void>}
   */
  function commitReceiptBatch(fs, db, batch) {
    const write = fs.writeBatch(db);
    const data = asU8(batch.photo.data);
    const meta = {
      entryId: batch.meta.entryId,
      projectId: batch.meta.projectId,
      entryCreatedBy: batch.meta.entryCreatedBy,
      createdBy: batch.meta.createdBy,
      mime: 'image/jpeg',
      bytes: data.byteLength,
      width: batch.meta.width,
      height: batch.meta.height,
      sha256: batch.meta.sha256,
      createdAtDevice: batch.meta.createdAtDevice,
      createdAtServer: fs.serverTimestamp(),
      deviceId: batch.meta.deviceId,
    };
    write.set(fs.doc(db, 'receiptMeta', batch.meta.entryId), meta);
    write.set(fs.doc(db, 'receiptPhotos', batch.photo.entryId), {
      entryId: batch.photo.entryId,
      projectId: batch.photo.projectId,
      createdBy: batch.photo.createdBy,
      entryCreatedBy: batch.photo.entryCreatedBy,
      data: fs.Bytes.fromUint8Array(data),
    });
    write.set(fs.doc(db, 'receiptUsage', 'total'), {
      bytes: fs.increment(data.byteLength),
      count: fs.increment(1),
      lastEntryId: batch.usage.lastEntryId,
    }, { merge: true });
    return write.commit();
  }

  /**
   * @param {ReceiptStoreDeps} deps
   * @param {ReceiptStorage} storage
   * @param {ReceiptLocal} row
   * @param {string} uid
   * @returns {Promise<'sent' | 'refused' | 'budget' | 'keep' | 'stop'>}
   */
  async function sendOne(deps, storage, row, uid) {
    const n = byteLen(row.bytes);
    if (n <= 0 || n > photo().HARD_CAP) return 'keep';
    if (!row.deviceId || String(row.deviceId).length > 128) return 'keep';
    if (!Number.isInteger(row.width) || row.width < 1 || row.width > 4096) return 'keep';
    if (!Number.isInteger(row.height) || row.height < 1 || row.height > 4096) return 'keep';
    if (!/^[0-9a-f]{64}$/.test(String(row.sha256 || ''))) return 'keep';
    if (typeof deps.readUsage === 'function') {
      try {
        const usage = await deps.readUsage();
        const used = usage && typeof usage.bytes === 'number' ? usage.bytes : 0;
        if (used + n > BUDGET_BYTES) {
          row.status = 'budget';
          await storage.put(row);
          notice(deps, 'budget');
          return 'budget';
        }
      } catch (err) {
        if (isDead(err)) return 'stop';
        if (isTransient(err)) return 'keep';
      }
    }
    if (typeof deps.commit !== 'function') return 'keep';
    try {
      await withTimeout(deps.commit(photo().buildBatch(row, uid)), SEND_MS);
      row.status = 'sent';
      delete row.bytes;
      await storage.put(row);
      return 'sent';
    } catch (err) {
      if (isDead(err)) return 'stop';
      if (isTransient(err)) return 'keep';
      if (!isDenied(err)) return 'keep';
      return classifyDenied(deps, storage, row, n);
    }
  }

  /**
   * @param {ReceiptStoreDeps} deps
   * @param {ReceiptStorage} storage
   * @param {ReceiptLocal} row
   * @param {number} n
   * @returns {Promise<'sent' | 'refused' | 'budget' | 'keep' | 'stop'>}
   */
  async function classifyDenied(deps, storage, row, n) {
    if (typeof deps.readMeta !== 'function') return 'keep';
    /** @type {{ bytes?: number, sha256?: string } | null | undefined} */
    let meta;
    try { meta = await deps.readMeta(row.entryId); }
    catch (err) {
      if (isDead(err)) return 'stop';
      return 'keep';
    }
    if (meta && meta.bytes === n && meta.sha256 === row.sha256) {
      row.status = 'sent';
      delete row.bytes;
      await storage.put(row);
      return 'sent';
    }
    /** @type {{ bytes?: number } | null} */
    let usage = null;
    if (typeof deps.readUsage === 'function') {
      try { usage = await deps.readUsage(); }
      catch (err) {
        if (isDead(err)) return 'stop';
        return 'keep';
      }
    }
    const used = usage && typeof usage.bytes === 'number' ? usage.bytes : 0;
    if (used + n > BUDGET_BYTES) {
      row.status = 'budget';
      await storage.put(row);
      notice(deps, 'budget');
      return 'budget';
    }
    row.status = 'refused';
    await storage.put(row);
    notice(deps, 'send');
    return 'refused';
  }

  /**
   * @param {ReceiptStoreDeps} [deps]
   * @returns {Promise<void>}
   */
  async function kick(deps) {
    if (!photo().on()) return;
    if (kicking) return kicking;
    kicking = runKick(deps || {}).finally(() => { kicking = null; });
    return kicking;
  }

  /**
   * @param {ReceiptStoreDeps} deps
   * @returns {Promise<void>}
   */
  async function runKick(deps) {
    if (typeof deps.sessionOpen === 'function' && !deps.sessionOpen()) return;
    const uid = uidOf(deps);
    if (!uid) return;
    const storage = storageFor(deps, uid);
    if (!storage) return;
    /** @type {ReceiptLocal[]} */
    let rows;
    try { rows = await storage.getAll(); }
    catch (e) { return; }
    const outbox = typeof deps.outbox === 'function' ? (deps.outbox() || []) : [];
    const syncErrors = typeof deps.syncErrors === 'function' ? (deps.syncErrors() || {}) : {};
    const split = photo().readyToSend(rows, outbox, syncErrors);
    for (const id of split.refused) {
      const row = rows.find(item => item.entryId === id);
      if (!row || row.status === 'refused' || row.status === 'budget' || row.status === 'sent') continue;
      if (!Object.prototype.hasOwnProperty.call(syncErrors, id)) continue;
      row.status = 'refused';
      try { await storage.put(row); }
      catch (e) { continue; }
      notice(deps, 'sync');
    }
    for (const id of split.send) {
      if (inFlight.has(id)) continue;
      if (typeof deps.sessionOpen === 'function' && !deps.sessionOpen()) return;
      const row = rows.find(item => item.entryId === id);
      if (!row || !row.bytes) continue;
      inFlight.add(id);
      try {
        const outcome = await sendOne(deps, storage, row, uid);
        if (outcome === 'stop') return;
      } finally {
        inFlight.delete(id);
      }
    }
  }

  /**
   * @param {string} projectId
   * @param {ReceiptStoreDeps} [deps]
   * @returns {Promise<void>}
   */
  async function dropProject(projectId, deps) {
    if (!photo().on()) return;
    if (!projectId) return;
    const storage = storageFor(deps, uidOf(deps));
    if (!storage) return;
    await storage.dropProject(projectId);
    for (const [id, row] of known) {
      if (row && row.projectId === projectId) known.delete(id);
    }
    publishKnown();
  }

  /**
   * @param {string} id
   * @returns {ReceiptLocal | null}
   */
  function knownRow(id) {
    if (!photo().on()) return null;
    return known.get(id) || null;
  }

  /**
   * @param {ReceiptStoreDeps} [deps]
   * @returns {Promise<void>}
   */
  async function warm(deps) {
    known.clear();
    if (!photo().on()) { publishKnown(); return; }
    const storage = storageFor(deps, uidOf(deps));
    if (!storage) { publishKnown(); return; }
    /** @type {ReceiptLocal[]} */
    let rows;
    try { rows = await storage.getAll(); }
    catch (e) { publishKnown(); return; }
    (rows || []).forEach(rememberKnown);
    publishKnown();
  }

  /**
   * @param {ReceiptStorage} storage
   * @param {ReceiptMeta & { createdAtServer?: unknown }} remote
   */
  async function mergePulled(storage, remote) {
    if (!remote || typeof remote.entryId !== 'string' || !remote.entryId) return;
    const rows = await storage.getAll();
    const local = (rows || []).find(row => row && row.entryId === remote.entryId);
    if (local && byteLen(local.bytes) > 0) return;
    /** @type {ReceiptLocal} */
    const row = {
      entryId: remote.entryId,
      projectId: typeof remote.projectId === 'string' ? remote.projectId : '',
      entryCreatedBy: typeof remote.entryCreatedBy === 'string' ? remote.entryCreatedBy : '',
      createdAtDevice: typeof remote.createdAtDevice === 'number' ? remote.createdAtDevice : 0,
      deviceId: typeof remote.deviceId === 'string' ? remote.deviceId : '',
      mime: 'image/jpeg',
      width: typeof remote.width === 'number' ? remote.width : 0,
      height: typeof remote.height === 'number' ? remote.height : 0,
      sha256: typeof remote.sha256 === 'string' ? remote.sha256 : '',
      status: 'sent',
      createdBy: typeof remote.createdBy === 'string' ? remote.createdBy : '',
    };
    const stamp = serverMillis(remote.createdAtServer);
    if (stamp !== null) row.createdAtServer = stamp;
    if (local && local.saveOffered === true) row.saveOffered = true;
    await storage.put(row);
  }

  /**
   * @param {ReceiptPullUser | null | undefined} user
   * @param {ReceiptStoreDeps} [deps]
   * @returns {Promise<void>}
   */
  async function pullMeta(user, deps) {
    if (!photo().on()) return;
    const d = deps || {};
    const storage = storageFor(d, uidOf(d) || (user && user.uid) || '');
    if (!storage || typeof d.read !== 'function') return;
    /** @type {unknown} */
    let storedMark = null;
    /** @type {unknown} */
    let storedSet = null;
    if (typeof storage.readKey === 'function') {
      try {
        storedMark = await storage.readKey('metaWatermark');
        storedSet = await storage.readKey('metaReadSet');
      } catch (e) { return; }
    }
    const watermark = watermarkToStore(storedMark);
    const readSet = typeof storedSet === 'string' ? storedSet : null;
    const specs = photo().metaReads(user, watermark, readSet);
    const full = readSet !== photo().metaReadKey(user) || watermark === null;
    /** @type {number | null} */
    let maxMs = null;
    try {
      for (const spec of specs) {
        const rows = await d.read(spec);
        for (const remote of rows || []) {
          await mergePulled(storage, /** @type {ReceiptMeta & { createdAtServer?: unknown }} */ (remote));
          const ms = serverMillis(remote && /** @type {{ createdAtServer?: unknown }} */ (remote).createdAtServer);
          if (ms !== null) maxMs = maxMs === null ? ms : Math.max(maxMs, ms);
        }
      }
    } catch (e) {
      return;
    }
    if (typeof storage.writeKey === 'function') {
      /** @type {number | null} */
      let next = watermark;
      if (full) next = maxMs !== null ? maxMs : watermark;
      else if (maxMs !== null) next = Math.max(watermark === null ? 0 : watermark, maxMs);
      if (typeof next === 'number') {
        try { await storage.writeKey('metaWatermark', next); }
        catch (e) { /* the rows already merged; the next pull reads the old mark */ }
      }
      try { await storage.writeKey('metaReadSet', photo().metaReadKey(user)); }
      catch (e) { /* same */ }
    }
    await warm(d);
  }

  /**
   * @param {string} entryId
   * @param {ReceiptStoreDeps} [deps]
   * @returns {Promise<void>}
   */
  async function noteSaveOffered(entryId, deps) {
    if (!photo().on() || !entryId) return;
    const storage = storageFor(deps, uidOf(deps));
    if (!storage) return;
    /** @type {ReceiptLocal[]} */
    let rows;
    try { rows = await storage.getAll(); }
    catch (e) { return; }
    const row = (rows || []).find(item => item && item.entryId === entryId);
    if (!row || row.saveOffered === true) return;
    row.saveOffered = true;
    try { await storage.put(row); }
    catch (e) { return; }
    rememberKnown(row);
  }

  /**
   * @param {ReceiptStoreDeps} [deps]
   * @returns {Promise<boolean>}
   */
  async function refusedKeepsDb(deps) {
    if (!photo().on()) return false;
    const storage = storageFor(deps, uidOf(deps));
    if (!storage) return false;
    const rows = await storage.getAll();
    return (rows || []).some(row => row && row.status === 'refused' && byteLen(row.bytes) > 0 && row.saveOffered !== true);
  }

  /**
   * @param {ReceiptStoreDeps} [deps]
   * @returns {Promise<boolean>}
   */
  async function unsentBlocksLogout(deps) {
    if (!photo().on()) return false;
    const d = deps || {};
    const storage = storageFor(d, uidOf(d));
    if (!storage) return false;
    const rows = await storage.getAll();
    const outbox = typeof d.outbox === 'function' ? (d.outbox() || []) : [];
    const syncErrors = typeof d.syncErrors === 'function' ? (d.syncErrors() || {}) : {};
    return photo().logoutBlocked(photo().readyToSend(rows, outbox, syncErrors));
  }

  /**
   * @param {string} uid
   */
  function close(uid) {
    const cached = uid ? dbByUid.get(uid) : null;
    if (cached && typeof cached.close === 'function') cached.close();
  }

  return { attachLocal, kick, dropProject, unsentBlocksLogout, commitReceiptBatch, pullMeta, warm, noteSaveOffered, refusedKeepsDb, knownRow, watermarkToStore, close };
});
