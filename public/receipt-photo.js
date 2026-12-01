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
  });
  // 1×1 JPEG used only to see whether createImageBitmap accepts imageOrientation.
  const PROBE_B64 = '/9j/4AAQSkZJRgABAQAAAQABAAD/2wCEAAkGBxISEhUQEhIVFhUVFRUVFRUVFRUVFRUVFRUWFxUVFRUYHSggGBolGxUVITEhJSkrLi4uFx8zODMtNygtLisBCgoKDg0OGhAQGy0lHyUtLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLf/AABEIAQABAMBEQACEQEDEQH/xAAbAAABBQEBAAAAAAAAAAAAAAADAAECBAUGB//EABQQAQAAAAAAAAAAAAAAAAAAAAD/xAAUAQEAAAAAAAAAAAAAAAAAAAAA/9oADAMBAAIRAxEAPwD0p//Z';
  /** @type {boolean | null} */
  let bitmapOk = null;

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
  };
});
