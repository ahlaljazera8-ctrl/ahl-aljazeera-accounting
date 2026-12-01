// Receipt photo gate, copy, and JPEG ladder. Bytes and upload live in receipt-store.js.
// RECEIPTS_ON stays false. on() reads that const. setForTest flips it only in Node or on 127.0.0.1.
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.ReceiptPhoto = api;
})(typeof self !== 'undefined' ? self : /** @type {Window} */ (/** @type {unknown} */ (this)), /** @returns {ReceiptPhotoApi} */ function () {
  'use strict';

  const RECEIPTS_ON = false;
  /** @type {boolean} */
  let testOn = false;
  const TARGET_BYTES = 200 * 1024;
  const HARD_CAP = 700000;
  /** @type {readonly (readonly [number, number])[]} */
  const LADDER = [
    [1600, 0.72],
    [1600, 0.6],
    [1280, 0.6],
    [1024, 0.55],
  ];
  const MSG = Object.freeze({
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
    view: 'عرض الصورة',
    notSent: 'الصورة لم تُرسل',
    loadFailed: 'تعذر تحميل الصورة. حاول لاحقاً',
    onOriginal: 'صورة الفاتورة على القيد الأصلي',
    addLater: 'إضافة صورة فاتورة',
    addedLater: 'أُضيفت لاحقاً بواسطة … بتاريخ …',
    savePhone: 'حفظ الصورة على الهاتف',
    photosLeft: 'تبقّت صور فواتير',
    detailTitle: 'صورة الفاتورة',
  });
  // 1×1 JPEG used only to see whether createImageBitmap accepts imageOrientation.
  const PROBE_B64 = '/9j/4AAQSkZJRgABAQAAAQABAAD/2wCEAAkGBxISEhUQEhIVFhUVFRUVFRUVFRUVFRUVFRUWFxUVFRUYHSggGBolGxUVITEhJSkrLi4uFx8zODMtNygtLisBCgoKDg0OGhAQGy0lHyUtLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLf/AABEIAQABAMBEQACEQEDEQH/xAAbAAABBQEBAAAAAAAAAAAAAAADAAECBAUGB//EABQQAQAAAAAAAAAAAAAAAAAAAAD/xAAUAQEAAAAAAAAAAAAAAAAAAAAA/9oADAMBAAIRAxEAPwD0p//Z';
  /** @type {boolean | null} */
  let bitmapOk = null;
  const VIEW_BYTES = 20 * 1024 * 1024;
  const ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
  /** @type {Map<string, Uint8Array>} */
  const viewCache = new Map();
  let viewTotal = 0;
  /** @type {Set<string>} */
  const photoIds = new Set();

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
   * @param {string} value
   * @returns {string}
   */
  function escText(value) {
    return String(value).replace(/[&<>"']/g, c => {
      if (c === '&') return '&amp;';
      if (c === '<') return '&lt;';
      if (c === '>') return '&gt;';
      if (c === '"') return '&quot;';
      return '&#39;';
    });
  }

  /**
   * @param {{ displayName?: string } | null | undefined} user
   * @returns {string}
   */
  function recorderNameOf(user) {
    const loaded = nodeRequire('./ledger.js');
    const scope = typeof globalThis !== 'undefined' ? /** @type {{ Ledger?: { recorderName?: (row: { displayName?: string } | null | undefined) => string } }} */ (globalThis) : null;
    const api = /** @type {{ recorderName?: (row: { displayName?: string } | null | undefined) => string } | null} */ (loaded || (scope && scope.Ledger) || null);
    if (api && typeof api.recorderName === 'function') return api.recorderName(user) || '';
    const name = user && typeof user.displayName === 'string' ? user.displayName : '';
    if (name.length < 1 || name.length > 80) return '';
    return name;
  }

  /**
   * @param {readonly string[] | null | undefined} ids
   * @returns {string[]}
   */
  function validIds(ids) {
    return (ids || []).filter(id => typeof id === 'string' && ID_RE.test(id));
  }

  /**
   * @param {ReceiptPullUser | null | undefined} user
   * @returns {string}
   */
  function metaReadKey(user) {
    const ids = validIds(user && user.assignedProjectIds).slice().sort();
    const role = user && user.role === 'owner' ? 'owner' : 'site';
    return role + '\n' + (user && user.active === true ? '1' : '0') + '\n' + ids.join('\n');
  }

  /**
   * @param {ReceiptPullUser | null | undefined} user
   * @param {number | null | undefined} watermark
   * @param {string | null | undefined} readSet
   * @returns {ReadSpec[]}
   */
  function metaReads(user, watermark, readSet) {
    if (!on()) return [];
    const changed = readSet !== metaReadKey(user);
    const since = !changed && typeof watermark === 'number' && Number.isFinite(watermark) ? watermark : null;
    /**
     * @param {ReadSpec['where']} where
     * @returns {ReadSpec}
     */
    const spec = where => {
      /** @type {ReadSpec} */
      const row = { collection: 'receiptMeta', where: where ? where.slice() : [] };
      if (since !== null) row.where = (row.where || []).concat([['createdAtServer', '>=', since]]);
      return row;
    };
    if (user && user.role === 'owner') return [spec([])];
    const uid = user && typeof user.uid === 'string' ? user.uid : '';
    if (!uid) return [];
    /** @type {ReadSpec[]} */
    const reads = [];
    const ids = validIds(user && user.assignedProjectIds);
    for (let i = 0; i < ids.length; i += 10) {
      const chunk = ids.slice(i, i + 10);
      reads.push(spec([['entryCreatedBy', '==', uid], ['projectId', 'in', chunk]]));
    }
    return reads;
  }

  /**
   * @param {any} bytes
   * @returns {string}
   */
  function viewUrl(bytes) {
    const data = asU8(bytes);
    let bin = '';
    for (let i = 0; i < data.length; i += 0x8000) {
      bin += String.fromCharCode.apply(null, /** @type {number[]} */ (/** @type {unknown} */ (data.subarray(i, i + 0x8000))));
    }
    return 'data:image/jpeg;base64,' + btoa(bin);
  }

  /**
   * @param {string} id
   * @param {any} bytes
   * @returns {string}
   */
  function rememberView(id, bytes) {
    const data = asU8(bytes);
    if (viewCache.has(id)) {
      viewTotal -= /** @type {Uint8Array} */ (viewCache.get(id)).byteLength;
      viewCache.delete(id);
    }
    viewCache.set(id, data);
    viewTotal += data.byteLength;
    while (viewTotal > VIEW_BYTES && viewCache.size > 1) {
      const oldest = viewCache.keys().next().value;
      if (!oldest) break;
      viewTotal -= /** @type {Uint8Array} */ (viewCache.get(oldest)).byteLength;
      viewCache.delete(oldest);
    }
    return viewUrl(data);
  }

  function dropCache() {
    viewCache.clear();
    viewTotal = 0;
  }

  /**
   * @param {string} id
   * @returns {boolean}
   */
  function viewHas(id) {
    return viewCache.has(id);
  }

  function failedView() {
    return MSG.loadFailed;
  }

  /**
   * @param {{ createdAtDevice?: unknown } | null | undefined} meta
   * @param {{ createdAtDevice?: unknown } | null | undefined} entry
   * @returns {boolean}
   */
  function isLater(meta, entry) {
    const a = meta && meta.createdAtDevice;
    const b = entry && entry.createdAtDevice;
    return typeof a === 'number' && Number.isFinite(a) && typeof b === 'number' && Number.isFinite(b) && a !== b;
  }

  /**
   * @param {{ createdBy?: string } | null | undefined} meta
   * @param {ReceiptPullUser | null | undefined} viewer
   * @param {readonly { uid?: string, displayName?: string }[] | null | undefined} rows
   * @returns {string}
   */
  function laterName(meta, viewer, rows) {
    if (!meta || !viewer || !meta.createdBy) return '';
    if (meta.createdBy === viewer.uid) return recorderNameOf(viewer);
    if (viewer.role !== 'owner') return '';
    const row = (rows || []).find(item => item && item.uid === meta.createdBy);
    const name = row && row.displayName;
    if (typeof name !== 'string' || name.length < 1 || name.length > 80) return '';
    return name;
  }

  /**
   * @param {{ createdBy?: string, createdAtDevice?: unknown } | null | undefined} meta
   * @param {{ createdAtDevice?: unknown } | null | undefined} entry
   * @param {ReceiptPullUser | null | undefined} viewer
   * @param {readonly { uid?: string, displayName?: string }[] | null | undefined} rows
   * @param {string} day
   * @returns {string}
   */
  function laterLine(meta, entry, viewer, rows, day) {
    if (!isLater(meta, entry)) return '';
    const name = laterName(meta, viewer, rows);
    if (!name || !day) return '';
    const parts = MSG.addedLater.split('\u2026');
    if (parts.length !== 3) return '';
    return parts[0] + escText(name) + parts[1] + '<bdi dir="ltr">' + escText(day) + '</bdi>' + parts[2];
  }

  /**
   * @param {{ id?: string, isReversal?: boolean, createdBy?: string } | null | undefined} entry
   * @param {ReceiptPullUser | null | undefined} viewer
   * @param {boolean} known
   * @param {Readonly<Record<string, unknown>> | null | undefined} syncErrors
   * @returns {boolean}
   */
  function attachLaterEligible(entry, viewer, known, syncErrors) {
    if (!on() || !entry || !viewer) return false;
    if (entry.isReversal) return false;
    if (known) return false;
    if (entry.id && syncErrors && Object.prototype.hasOwnProperty.call(syncErrors, entry.id)) return false;
    if (viewer.role === 'owner') return true;
    return !!entry.createdBy && entry.createdBy === viewer.uid;
  }

  /**
   * @param {readonly string[] | null | undefined} ids
   */
  function setPhotoIds(ids) {
    photoIds.clear();
    (ids || []).forEach(id => { if (typeof id === 'string' && id) photoIds.add(id); });
  }

  /**
   * @param {string} id
   * @returns {boolean}
   */
  function hasPhoto(id) {
    return on() && photoIds.has(id);
  }

  /**
   * @param {string} id
   * @returns {string}
   */
  function clipHtml(id) {
    if (!hasPhoto(id)) return '';
    return '<span class="receipt-clip" aria-hidden="true">📎</span>';
  }

  /**
   * @param {readonly string[] | null | undefined} ids
   */
  function leftoverReceipts(ids) {
    if (!on()) return;
    if (ids && ids.length) throw new Error(MSG.photosLeft);
  }

  function hostAllowsTestFlip() {
    let hostname = '';
    let hasHost = false;
    try {
      if (typeof location !== 'undefined' && location && typeof location.hostname === 'string') {
        hasHost = location.hostname.length > 0;
        hostname = location.hostname;
      }
    } catch (e) {
      hasHost = false;
    }
    if (hasHost) return hostname === '127.0.0.1';
    return typeof module === 'object' && !!module && !!module.exports;
  }

  /** @param {boolean} value */
  function setForTest(value) {
    if (!hostAllowsTestFlip()) return;
    testOn = value === true;
  }

  function on() {
    if (testOn) return true;
    return RECEIPTS_ON;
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
   * @param {BufferSource} bytes
   * @returns {Promise<string>}
   */
  async function sha256Hex(bytes) {
    const view = asU8(bytes);
    const copy = new ArrayBuffer(view.byteLength);
    new Uint8Array(copy).set(view);
    const digest = await crypto.subtle.digest('SHA-256', copy);
    const out = new Uint8Array(digest);
    let hex = '';
    for (let i = 0; i < out.length; i++) hex += out[i].toString(16).padStart(2, '0');
    return hex;
  }

  /**
   * @param {number} srcW
   * @param {number} srcH
   * @param {number} edge
   * @returns {{ width: number, height: number }}
   */
  function scaledSize(srcW, srcH, edge) {
    const long = Math.max(srcW, srcH);
    const scale = long > edge ? edge / long : 1;
    return {
      width: Math.max(1, Math.round(srcW * scale)),
      height: Math.max(1, Math.round(srcH * scale)),
    };
  }

  /**
   * First JPEG at or under TARGET_BYTES. The last ladder slot may be larger, up to HARD_CAP.
   * A short list is not the last slot.
   * @param {readonly { type: string, bytes: number }[]} results
   * @returns {{ ok: true, index: number } | { ok: false, reason: 'type' | 'cap' | 'continue' }}
   */
  function pickStep(results) {
    const steps = results || [];
    for (let i = 0; i < steps.length; i++) {
      const row = steps[i];
      if (!row || row.type !== 'image/jpeg') return { ok: false, reason: 'type' };
      if (row.bytes <= TARGET_BYTES) return { ok: true, index: i };
      if (i === LADDER.length - 1) {
        if (row.bytes > HARD_CAP) return { ok: false, reason: 'cap' };
        return { ok: true, index: i };
      }
    }
    return { ok: false, reason: 'continue' };
  }

  /**
   * @param {readonly ReceiptLocal[]} rows
   * @param {readonly string[]} outbox
   * @param {Readonly<Record<string, unknown>>} syncErrors
   * @returns {{ send: string[], held: string[], refused: string[] }}
   */
  function readyToSend(rows, outbox, syncErrors) {
    /** @type {string[]} */
    const send = [];
    /** @type {string[]} */
    const held = [];
    /** @type {string[]} */
    const refused = [];
    const box = new Set(outbox || []);
    const errs = syncErrors || {};
    for (const row of rows || []) {
      if (!row || typeof row.entryId !== 'string' || !row.entryId || row.status === 'sent') continue;
      if (row.status === 'refused' || row.status === 'budget' || Object.prototype.hasOwnProperty.call(errs, row.entryId)) {
        refused.push(row.entryId);
      } else if (box.has(row.entryId)) held.push(row.entryId);
      else send.push(row.entryId);
    }
    return { send, held, refused };
  }

  /**
   * @param {{ send?: readonly string[], held?: readonly string[] } | null | undefined} split
   * @returns {boolean}
   */
  function logoutBlocked(split) {
    const send = split && split.send ? split.send.length : 0;
    const held = split && split.held ? split.held.length : 0;
    return send + held > 0;
  }

  /**
   * @param {ReceiptLocal} local
   * @param {string} uid
   * @returns {ReceiptBatch}
   */
  function buildBatch(local, uid) {
    const data = new Uint8Array(asU8(local.bytes));
    return {
      meta: {
        entryId: local.entryId,
        projectId: local.projectId,
        entryCreatedBy: local.entryCreatedBy,
        createdBy: uid,
        mime: 'image/jpeg',
        bytes: data.byteLength,
        width: local.width,
        height: local.height,
        sha256: local.sha256,
        createdAtDevice: local.createdAtDevice,
        createdAtServer: null,
        deviceId: local.deviceId,
      },
      photo: {
        entryId: local.entryId,
        projectId: local.projectId,
        createdBy: uid,
        entryCreatedBy: local.entryCreatedBy,
        data,
      },
      usage: {
        bytes: data.byteLength,
        count: 1,
        lastEntryId: local.entryId,
      },
    };
  }

  /**
   * @param {string} b64
   * @returns {Blob}
   */
  function blobFromB64(b64) {
    const bin = atob(b64);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return new Blob([bytes], { type: 'image/jpeg' });
  }

  /**
   * @param {CompressDeps | undefined} deps
   * @returns {Promise<boolean>}
   */
  async function bitmapSupported(deps) {
    if (bitmapOk !== null) return bitmapOk;
    const create = deps && deps.createImageBitmap
      ? deps.createImageBitmap
      : (typeof createImageBitmap === 'function' ? createImageBitmap : null);
    if (!create) {
      bitmapOk = false;
      return false;
    }
    try {
      const bmp = await create(blobFromB64(PROBE_B64), { imageOrientation: 'from-image' });
      if (bmp && typeof bmp.close === 'function') bmp.close();
      bitmapOk = true;
    } catch (e) {
      bitmapOk = false;
    }
    return bitmapOk;
  }

  /**
   * @param {Blob} blob
   * @returns {Promise<string>}
   */
  function readDataUrl(blob) {
    return new Promise((ok, no) => {
      const reader = new FileReader();
      reader.onload = () => ok(String(reader.result || ''));
      reader.onerror = () => no(new Error('decode'));
      reader.readAsDataURL(blob);
    });
  }

  /**
   * @param {string} url
   * @returns {Promise<HTMLImageElement>}
   */
  function loadImage(url) {
    return new Promise((ok, no) => {
      const img = new Image();
      img.onload = () => ok(img);
      img.onerror = () => no(new Error('decode'));
      img.src = url;
    });
  }

  /**
   * @param {Blob} file
   * @param {CompressDeps | undefined} deps
   * @returns {Promise<{ source: CanvasImageSource, width: number, height: number, close: () => void }>}
   */
  async function decodeOriented(file, deps) {
    const create = deps && deps.createImageBitmap
      ? deps.createImageBitmap
      : (typeof createImageBitmap === 'function' ? createImageBitmap : null);
    if (create && await bitmapSupported(deps)) {
      const bmp = await create(file, { imageOrientation: 'from-image' });
      return {
        source: bmp,
        width: bmp.width,
        height: bmp.height,
        close() { if (typeof bmp.close === 'function') bmp.close(); },
      };
    }
    const url = await readDataUrl(file);
    const img = await loadImage(url);
    return {
      source: img,
      width: img.naturalWidth || img.width,
      height: img.naturalHeight || img.height,
      close() {},
    };
  }

  /**
   * @param {CanvasImageSource} source
   * @param {number} srcW
   * @param {number} srcH
   * @param {number} edge
   * @returns {HTMLCanvasElement}
   */
  function drawScaled(source, srcW, srcH, edge) {
    const size = scaledSize(srcW, srcH, edge);
    const canvas = document.createElement('canvas');
    canvas.width = size.width;
    canvas.height = size.height;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('decode');
    ctx.drawImage(source, 0, 0, size.width, size.height);
    return canvas;
  }

  /**
   * @param {HTMLCanvasElement} canvas
   * @param {number} quality
   * @param {CompressDeps | undefined} deps
   * @returns {Promise<Blob>}
   */
  function canvasToBlob(canvas, quality, deps) {
    const toBlob = deps && deps.toBlob ? deps.toBlob : null;
    if (toBlob) return Promise.resolve(toBlob(canvas, 'image/jpeg', quality));
    return new Promise((ok, no) => {
      canvas.toBlob(blob => {
        if (!blob) no(new Error('type'));
        else ok(blob);
      }, 'image/jpeg', quality);
    });
  }

  /**
   * @param {Blob} blob
   * @returns {Promise<string>}
   */
  async function blobToDataUrl(blob) {
    if (typeof FileReader !== 'function') {
      const bytes = new Uint8Array(await blob.arrayBuffer());
      let bin = '';
      for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
      return 'data:image/jpeg;base64,' + btoa(bin);
    }
    return readDataUrl(blob);
  }

  /**
   * @param {Blob} file
   * @param {CompressDeps} [deps]
   * @returns {Promise<{ ok: true, bytes: Uint8Array, width: number, height: number, sha256: string, preview: string } | { ok: false, reason: 'decode' | 'type' | 'cap' }>}
   */
  async function compress(file, deps) {
    const d = deps || {};
    /** @type {{ source: CanvasImageSource, width: number, height: number, close?: () => void }} */
    let decoded;
    try {
      decoded = d.decode ? await d.decode(file) : await decodeOriented(file, d);
    } catch (e) {
      return { ok: false, reason: 'decode' };
    }
    if (!decoded || !decoded.width || !decoded.height) return { ok: false, reason: 'decode' };
    /** @type {{ type: string, bytes: number }[]} */
    const results = [];
    try {
      for (let i = 0; i < LADDER.length; i++) {
        const edge = LADDER[i][0];
        const quality = LADDER[i][1];
        const size = scaledSize(decoded.width, decoded.height, edge);
        /** @type {Blob} */
        let blob;
        if (d.encode) blob = await d.encode(edge, quality, decoded);
        else blob = await canvasToBlob(drawScaled(decoded.source, decoded.width, decoded.height, edge), quality, d);
        const type = blob && blob.type ? blob.type : '';
        const n = blob && typeof blob.size === 'number' ? blob.size : 0;
        results.push({ type, bytes: n });
        const choice = pickStep(results);
        const stepReason = choice.ok ? '' : /** @type {{ reason: 'type' | 'cap' | 'continue' }} */ (choice).reason;
        if (!choice.ok && stepReason === 'continue') continue;
        if (!choice.ok) return { ok: false, reason: stepReason === 'type' ? 'type' : 'cap' };
        const bytes = new Uint8Array(await blob.arrayBuffer());
        const sha256 = await sha256Hex(bytes);
        const preview = d.preview ? await d.preview(blob) : await blobToDataUrl(blob);
        return { ok: true, bytes, width: size.width, height: size.height, sha256, preview };
      }
    } catch (e) {
      return { ok: false, reason: 'decode' };
    } finally {
      if (decoded && typeof decoded.close === 'function') decoded.close();
    }
    return { ok: false, reason: 'cap' };
  }

  return {
    get RECEIPTS_ON() {
      return RECEIPTS_ON;
    },
    set RECEIPTS_ON(value) {
      void value;
    },
    setForTest,
    on,
    MSG,
    TARGET_BYTES,
    HARD_CAP,
    LADDER,
    pickStep,
    readyToSend,
    logoutBlocked,
    sha256Hex,
    buildBatch,
    compress,
    VIEW_BYTES,
    metaReadKey,
    metaReads,
    viewUrl,
    rememberView,
    dropCache,
    viewHas,
    failedView,
    isLater,
    laterName,
    laterLine,
    attachLaterEligible,
    setPhotoIds,
    hasPhoto,
    clipHtml,
    leftoverReceipts,
  };
});
