/**
 * Ahl Al-Jazeera Firestore -> Google Drive backup (Apps Script).
 * Runs as the script owner (Ameer). Uses the Firestore REST API with the
 * owner's OAuth token (IAM-authorized, not Security Rules).
 *
 * Started from the box copy (sha256 b37feff8…, 289 lines). This file is the
 * receipt-photo backup. scriptVersion is bg-r1+receipts-1, defined once below.
 * Paste is a separate go. This file does not deploy anything.
 */
var PROJECT_ID_RE = /^[a-z][a-z0-9-]{4,28}[a-z0-9]$/;

var CONFIG = {
  projectId: 'ahl-aljazeera-accounting',
  databaseId: '(default)',
  // v88 collections, plus the two receipt rows. The photo bytes stay excluded.
  collections: [
    'ledgerEntries',
    'projects',
    'users',
    'projectFinance',
    'subcontracts',
    'subcontractTerms',
    'subcontractAmendments',
    'foremen',
    'foremanMoves',
    'parties',
    'agreements',
    'accountTxns',
    'advanceCaps',
    'purchaseCaps',
    'statementApprovals',
    'laborReviews',
    'materialMoves',
    'receiptMeta',
    'receiptUsage',
  ],
  excludeCollections: ['receiptPhotos'],
  // Append-only only. advanceCaps and receiptUsage stay on the daily file.
  incrCollections: [
    'ledgerEntries',
    'foremanMoves',
    'foremen',
    'subcontracts',
    'subcontractAmendments',
    'parties',
    'agreements',
    'accountTxns',
    'statementApprovals',
    'laborReviews',
    'materialMoves',
    'receiptMeta',
  ],
  discoverCollections: true,
  includeSubcollections: false,
  pageSize: 300,
  folderName: 'AhlAlJazeera-Backups',
  gzip: true,
  keepDaily: 30,
  keepMonthly: 12,
  timeZone: 'Asia/Baghdad',
  maxRunMs: 4.5 * 60 * 1000,
  notifyEmail: '',
  incrEveryHours: 6,
  incrBudgetPerDay: 15000,
  // Script reads only. Above this, the 09:00 incremental stops; 15:00 and
  // 21:00 have already run, so the gap for new rows is about 12 hours.
  // Phones' own pulls are not in this counter.
  dayTotalCapPerDay: 40000,
  readWarnPerDay: 35000,
  // Plan-chosen cap for bytes copied into AhlAlJazeera-Receipts: 150 MiB/day,
  // about 4.4 GiB/month. Not an Apps Script quota. The official quotas page
  // lists no daily UrlFetch bandwidth cap.
  photoBudgetPerDay: 150 * 1024 * 1024,
  restoreBatchSize: 100,
  restoreConfirmMaxAgeMs: 2 * 60 * 60 * 1000,
  scriptVersion: 'bg-r1+receipts-1',
};

// Texts Ameer reads. English keys stay in Logger only.
var MSG = {
  folderShared:
    'مجلد النسخ الاحتياطي صاير مشارك ويا ناس ثانيين، فما حفظنا قائمة حسابات الدخول. رجّع المجلد خاص بيك بس.',
  budgetStop:
    'النسخة الإضافية اللي كل 6 ساعات وقفت اليوم لأن القراءات وصلت الحد. النسخة اليومية شغالة وما ضاع شي، ترجع تكمل وحدها.',
  readWarn:
    'تنبيه: قراءات اليوم صارت أكثر من 35000 من أصل 50000. النسخ شغال، بس لازم نسوي خطة نخلي النسخة الكاملة أسبوعية.',
  liveRefused: 'مرفوض: هذا البرنامج ما يكتب ولا يرجّع أي شي على البيانات الحقيقية. استعمل مشروع تجريبي فارغ.',
  badId: 'مرفوض: اسم المشروع مو صحيح.',
  notEmpty: 'مرفوض: المشروع اللي اخترته بيه بيانات. الإرجاع يصير بس على مشروع فارغ.',
  busy: 'أكو شغلة نسخ ثانية شغالة هسه، جرّب بعد شوية.',
  rosterFailed:
    'النسخة اليومية انحفظت، بس قائمة حسابات الدخول ما انحفظت. شغّل أمر الإعداد مرة وحدة ووافق على الصلاحيات.',
  setupDone: 'الإعداد خلص.',
  photoBudget: function (pending) {
    return 'صور فواتير بانتظار النسخ: ' + pending;
  },
  photoLag: function (pending, days) {
    return 'صور فواتير بانتظار النسخ: ' + pending + ' — متأخر منذ ' + days + ' أيام';
  },
};

var BASE = 'https://firestore.googleapis.com/v1/projects/';
var STATE_KEY = 'BACKUP_STATE';
var READS_KEY = 'READS_DAY';
var CURSORS_KEY = 'INCR_CURSORS';
var RESTORE_KEY = 'RESTORE_STATE';
var MAIL_KEY = 'MAIL_ONCE';
var PHOTO_CURSOR_KEY = 'PHOTO_LAST_TS';
var RECEIPTS_FOLDER = 'AhlAlJazeera-Receipts';
var SKIP_CODES = { 6: true, 9: true };

function docsRoot_() {
  return BASE + CONFIG.projectId + '/databases/' + CONFIG.databaseId + '/documents';
}

function sourceAuthRoot_() {
  return 'https://identitytoolkit.googleapis.com/v1/projects/' + CONFIG.projectId;
}

function isExcluded_(id) {
  return CONFIG.excludeCollections.indexOf(id) >= 0;
}

function relOf_(docName) {
  var mark = '/documents/';
  var i = docName.indexOf(mark);
  return i < 0 ? docName : docName.slice(i + mark.length);
}

function topOfName_(docName) {
  return relOf_(docName).split('/')[0];
}

function tsOf_(doc) {
  return doc.fields.createdAtServer.timestampValue;
}

function countsForFile_(counts) {
  var out = {};
  Object.keys(counts || {}).forEach(function (k) {
    if (!isExcluded_(k)) out[k] = counts[k];
  });
  return out;
}

function checkedTarget_(raw, opts) {
  opts = opts || {};
  if (typeof raw !== 'string') throw new Error('invalid target id: ' + MSG.badId);
  var id = raw.trim().toLowerCase();
  if (!PROJECT_ID_RE.test(id)) throw new Error('invalid target id: ' + MSG.badId);
  if (id === CONFIG.projectId && !opts.allowLive) {
    Logger.log('[live target refused]');
    throw new Error('live target refused: ' + MSG.liveRefused);
  }
  return Object.freeze({ id: id, checked: true });
}

function assertCheckedShape_(ct) {
  if (typeof ct === 'string' || !ct || typeof ct !== 'object' || ct.checked !== true || !Object.isFrozen(ct)) {
    throw new Error('invalid target id: ' + MSG.badId);
  }
  if (typeof ct.id !== 'string' || !PROJECT_ID_RE.test(ct.id)) {
    throw new Error('invalid target id: ' + MSG.badId);
  }
}

// Writers call this even when the object was built with allowLive (R-1).
function refuseLiveWrite_(ct) {
  assertCheckedShape_(ct);
  if (ct.id === CONFIG.projectId) {
    Logger.log('[live target refused]');
    throw new Error('live target refused: ' + MSG.liveRefused);
  }
}

function targetDocsRoot_(ct) {
  assertCheckedShape_(ct);
  return BASE + ct.id + '/databases/' + CONFIG.databaseId + '/documents';
}

function targetAuthRoot_(ct) {
  assertCheckedShape_(ct);
  return 'https://identitytoolkit.googleapis.com/v1/projects/' + ct.id;
}

function targetResource_(ct, sourceName) {
  return 'projects/' + ct.id + '/databases/' + CONFIG.databaseId + '/documents/' + relOf_(sourceName);
}

function fetchResponse_(url, opts) {
  for (var attempt = 0; attempt < 4; attempt++) {
    var res = UrlFetchApp.fetch(url, opts);
    var code = res.getResponseCode();
    var text = res.getContentText() || '';
    if (code === 429 || code >= 500) {
      Utilities.sleep(1000 * Math.pow(2, attempt));
      continue;
    }
    var json = null;
    if (text) {
      try {
        json = JSON.parse(text);
      } catch (e) {
        json = null;
      }
    }
    return { code: code, text: text, json: json };
  }
  throw new Error('Retries exhausted: ' + url);
}

function fetchAny_(url, method, payload, extraHeaders) {
  var headers = { Authorization: 'Bearer ' + ScriptApp.getOAuthToken() };
  if (extraHeaders) {
    Object.keys(extraHeaders).forEach(function (k) {
      headers[k] = extraHeaders[k];
    });
  }
  var opts = {
    method: method || 'get',
    headers: headers,
    muteHttpExceptions: true,
    contentType: 'application/json',
  };
  if (payload != null) opts.payload = JSON.stringify(payload);
  return fetchResponse_(url, opts);
}

function batchGetAccounts_(root, query, extraHeaders) {
  var q = 'maxResults=' + encodeURIComponent(String(query.maxResults));
  if (query.nextPageToken) q += '&nextPageToken=' + encodeURIComponent(query.nextPageToken);
  var url = root + '/accounts:batchGet?' + q;
  var headers = { Authorization: 'Bearer ' + ScriptApp.getOAuthToken() };
  if (extraHeaders) {
    Object.keys(extraHeaders).forEach(function (k) {
      headers[k] = extraHeaders[k];
    });
  }
  return fetchResponse_(url, {
    method: 'get',
    headers: headers,
    muteHttpExceptions: true,
  });
}

function fetchJson_(url, method, payload, extraHeaders) {
  var res = fetchAny_(url, method, payload, extraHeaders);
  if (res.code === 200) return res.json == null ? {} : res.json;
  throw new Error('HTTP ' + res.code + ' ' + url + ' :: ' + String(res.text).slice(0, 500));
}

function quotaDay_() {
  return Utilities.formatDate(new Date(), 'America/Los_Angeles', 'yyyy-MM-dd');
}

function emptyReads_(day) {
  return { day: day, full: 0, incr: 0, photo: 0, diff: 0 };
}

function loadReads_() {
  var day = quotaDay_();
  var raw = PropertiesService.getScriptProperties().getProperty(READS_KEY);
  if (!raw) return emptyReads_(day);
  var parsed = JSON.parse(raw);
  if (!parsed || parsed.day !== day) return emptyReads_(day);
  parsed.full = parsed.full || 0;
  parsed.incr = parsed.incr || 0;
  parsed.photo = parsed.photo || 0;
  parsed.diff = parsed.diff || 0;
  return parsed;
}

function saveReads_(day) {
  PropertiesService.getScriptProperties().setProperty(READS_KEY, JSON.stringify(day));
}

function countReads_(bucket, n) {
  if (!bucket) return null;
  var day = loadReads_();
  var add = Math.max(1, n || 0);
  day[bucket] = (day[bucket] || 0) + add;
  saveReads_(day);
  return day;
}

function readsTotal_(day) {
  return (day.full || 0) + (day.incr || 0) + (day.photo || 0) + (day.diff || 0);
}

function budgetAllows_(bucket, nextPage) {
  var day = loadReads_();
  var total = readsTotal_(day);
  if (bucket === 'incr' && day.incr + nextPage > CONFIG.incrBudgetPerDay) return false;
  if ((bucket === 'incr' || bucket === 'photo' || bucket === 'diff') && total + nextPage > CONFIG.dayTotalCapPerDay)
    return false;
  return true;
}

function listCollectionIdsAt_(root, bucket) {
  var url = root + ':listCollectionIds';
  var ids = [],
    token = null;
  do {
    var body = { pageSize: 300 };
    if (token) body.pageToken = token;
    var r = fetchJson_(url, 'post', body);
    if (bucket) countReads_(bucket, 1);
    ids = ids.concat(r.collectionIds || []);
    token = r.nextPageToken;
  } while (token);
  return ids;
}

function listCollectionIds_(parentPath, bucket) {
  var root = docsRoot_() + (parentPath ? '/' + parentPath : '');
  return listCollectionIdsAt_(root, bucket || 'full');
}

function listPage_(collPath, pageToken, bucket) {
  var url =
    docsRoot_() +
    '/' +
    collPath +
    '?pageSize=' +
    CONFIG.pageSize +
    '&showMissing=false' +
    (pageToken ? '&pageToken=' + encodeURIComponent(pageToken) : '');
  var page = fetchJson_(url, 'get');
  var n = (page.documents && page.documents.length) || 0;
  countReads_(bucket || 'full', n);
  return page;
}

function today_() {
  return Utilities.formatDate(new Date(), CONFIG.timeZone, 'yyyy-MM-dd');
}

function getFolder_() {
  var it = DriveApp.getFoldersByName(CONFIG.folderName);
  return it.hasNext() ? it.next() : DriveApp.createFolder(CONFIG.folderName);
}

function loadState_() {
  var s = PropertiesService.getScriptProperties().getProperty(STATE_KEY);
  return s ? JSON.parse(s) : null;
}
function saveState_(s) {
  PropertiesService.getScriptProperties().setProperty(STATE_KEY, JSON.stringify(s));
}
function clearState_() {
  PropertiesService.getScriptProperties().deleteProperty(STATE_KEY);
}

function withScriptLock_(onBusy, fn) {
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(5000)) {
    if (onBusy) onBusy();
    return null;
  }
  try {
    return fn();
  } finally {
    lock.releaseLock();
  }
}

function notify_(subject, body) {
  var to = CONFIG.notifyEmail || Session.getEffectiveUser().getEmail();
  if (to) MailApp.sendEmail(to, subject, body);
}

function mailOnce_(key, dayKind, body) {
  var props = PropertiesService.getScriptProperties();
  var sent = {};
  var raw = props.getProperty(MAIL_KEY);
  if (raw) sent = JSON.parse(raw);
  var day = dayKind === 'baghdad' ? today_() : quotaDay_();
  if (sent[key] === day) return false;
  notify_(body, body);
  sent[key] = day;
  props.setProperty(MAIL_KEY, JSON.stringify(sent));
  return true;
}

function maybeWarnReads_() {
  var day = loadReads_();
  if (readsTotal_(day) > CONFIG.readWarnPerDay) mailOnce_('warn', 'quota', MSG.readWarn);
}

function assertFolderPrivate_(folder) {
  if (folder.getSharingAccess() !== DriveApp.Access.PRIVATE) return false;
  var owner = Session.getEffectiveUser().getEmail();
  var lists = [folder.getEditors(), folder.getViewers()];
  for (var i = 0; i < lists.length; i++) {
    var people = lists[i] || [];
    for (var j = 0; j < people.length; j++) {
      var email = people[j].getEmail();
      if (email && email !== owner) return false;
    }
  }
  return true;
}

function collectionsToBackUp_() {
  var cols = [];
  CONFIG.collections.forEach(function (c) {
    if (!isExcluded_(c) && cols.indexOf(c) < 0) cols.push(c);
  });
  if (CONFIG.discoverCollections) {
    listCollectionIds_('', 'full').forEach(function (c) {
      if (isExcluded_(c)) return;
      if (cols.indexOf(c) < 0) cols.push(c);
    });
  }
  return cols;
}

/** Entry point for the daily trigger. Resumable. Takes the script lock. */
function dailyBackup() {
  return withScriptLock_(
    function () {
      scheduleContinuation_(10 * 60 * 1000);
      Logger.log('[busy] ' + MSG.busy);
    },
    function () {
      try {
        return runBackup_();
      } catch (e) {
        notify_('Firestore backup FAILED ' + today_(), String((e && e.stack) || e));
        throw e;
      }
    },
  );
}

function runBackup_() {
  var start = Date.now();
  var folder = getFolder_();
  var state = loadState_();
  if (!state || state.date !== today_()) {
    var cols = collectionsToBackUp_();
    var counts = {};
    cols.forEach(function (c) {
      counts[c] = 0;
    });
    state = { date: today_(), queue: cols, pageToken: null, part: 0, counts: counts, partIds: [] };
    saveState_(state);
  }
  var buffer = [];
  while (state.queue.length) {
    var coll = state.queue[0];
    if (isExcluded_(coll)) {
      state.queue.shift();
      state.pageToken = null;
      continue;
    }
    var page = listPage_(coll, state.pageToken, 'full');
    var docs = page.documents || [];
    docs.forEach(function (d) {
      if (isExcluded_(topOfName_(d.name))) return;
      buffer.push(d);
      if (CONFIG.includeSubcollections) {
        var rel = relOf_(d.name);
        listCollectionIds_(rel, 'full').forEach(function (sc) {
          if (!isExcluded_(sc)) state.queue.push(rel + '/' + sc);
        });
      }
    });
    state.counts[coll] = (state.counts[coll] || 0) + docs.length;
    state.pageToken = page.nextPageToken || null;
    if (!state.pageToken) state.queue.shift();
    if (Date.now() - start > CONFIG.maxRunMs && state.queue.length) {
      flushPart_(folder, state, buffer);
      saveState_(state);
      scheduleContinuation_(60 * 1000);
      Logger.log('Paused; will resume. Counts so far: ' + JSON.stringify(state.counts));
      return null;
    }
  }
  flushPart_(folder, state, buffer);
  var built = assemble_(folder, state);
  return finishBackup_(folder, state, built.file, built.out);
}

function finishBackup_(folder, state, file, out) {
  // gz is already written. Roster cannot fail the backup. Sidecar records auth.
  var auth = 'failed';
  try {
    if (!assertFolderPrivate_(folder)) {
      mailOnce_('folder', 'baghdad', MSG.folderShared);
      auth = 'skipped-folder-shared';
    } else {
      auth = exportAuthRoster_(out, state.date);
    }
  } catch (e) {
    Logger.log('[roster failed] ' + String((e && e.stack) || e));
    mailOnce_('roster', 'baghdad', MSG.rosterFailed);
    auth = 'failed';
  }
  var photo = { pending: 0, cursorDate: null };
  try {
    photo = photoBackup();
  } catch (ePhoto) {
    Logger.log('[photo backup failed] ' + String((ePhoto && ePhoto.stack) || ePhoto));
  }
  try {
    var side = writeSidecar_(folder, state, out.createdAt, auth, photo);
    file.setDescription(side.text);
  } catch (e2) {
    Logger.log('[sidecar failed] ' + String((e2 && e2.stack) || e2));
  }
  clearState_();
  deleteContinuationTriggers_();
  rotate_(folder);
  maybeWarnReads_();
  Logger.log('Backup OK: ' + file.getName() + ' counts=' + JSON.stringify(countsForFile_(state.counts)));
  return file;
}

function flushPart_(folder, state, buffer) {
  if (!buffer.length) return;
  var f = folder.createFile(
    'part-' + state.date + '-' + state.part++ + '.tmp.json',
    JSON.stringify(buffer),
    'application/json',
  );
  state.partIds.push(f.getId());
  buffer.length = 0;
}

function assemble_(folder, state) {
  var all = [];
  state.partIds.forEach(function (id) {
    all = all.concat(JSON.parse(DriveApp.getFileById(id).getBlob().getDataAsString()));
  });
  all = all.filter(function (d) {
    return !isExcluded_(topOfName_(d.name));
  });
  var createdAt = new Date().toISOString();
  var out = {
    format: 'firestore-rest-v1',
    projectId: CONFIG.projectId,
    databaseId: CONFIG.databaseId,
    date: state.date,
    createdAt: createdAt,
    scriptVersion: CONFIG.scriptVersion,
    excluded: CONFIG.excludeCollections.slice(),
    counts: countsForFile_(state.counts),
    documents: all,
  };
  var name = 'backup-' + state.date + '.json';
  var blob = Utilities.newBlob(JSON.stringify(out), 'application/json', name);
  if (CONFIG.gzip) blob = Utilities.gzip(blob, name + '.gz');
  var existing = folder.getFilesByName(blob.getName());
  while (existing.hasNext()) existing.next().setTrashed(true);
  var file = folder.createFile(blob);
  state.partIds.forEach(function (id) {
    DriveApp.getFileById(id).setTrashed(true);
  });
  return { file: file, out: out };
}

function fieldString_(field) {
  return field && field.stringValue ? String(field.stringValue) : '';
}

function fieldInt_(field) {
  if (!field || field.integerValue == null || field.integerValue === '') return 0;
  var n = Number(field.integerValue);
  return isFinite(n) ? n : 0;
}

function entryIdOf_(doc) {
  var parts = relOf_(doc.name).split('/');
  return parts[parts.length - 1];
}

function photoBytesUsed_() {
  var day = loadReads_();
  if (day.photoBytesDay !== quotaDay_()) return 0;
  return day.photoBytes || 0;
}

function addPhotoBytes_(n) {
  var day = loadReads_();
  var today = quotaDay_();
  if (day.photoBytesDay !== today) {
    day.photoBytes = 0;
    day.photoBytesDay = today;
  }
  day.photoBytes = (day.photoBytes || 0) + n;
  saveReads_(day);
}

function receiptsRoot_(create) {
  var it = DriveApp.getFoldersByName(RECEIPTS_FOLDER);
  if (it.hasNext()) return it.next();
  if (!create) return null;
  return DriveApp.createFolder(RECEIPTS_FOLDER);
}

function findJpeg_(root, projectId, entryId) {
  if (!root || !projectId || !entryId) return null;
  if (projectId.indexOf('/') >= 0 || entryId.indexOf('/') >= 0) return null;
  var folders = root.getFoldersByName(projectId);
  if (!folders.hasNext()) return null;
  var files = folders.next().getFilesByName(entryId + '.jpg');
  return files.hasNext() ? files.next() : null;
}

function writeJpeg_(projectId, entryId, bytes) {
  var root = receiptsRoot_(true);
  var folders = root.getFoldersByName(projectId);
  var folder = folders.hasNext() ? folders.next() : root.createFolder(projectId);
  folder.createFile(Utilities.newBlob(bytes, 'image/jpeg', entryId + '.jpg'));
}

function readPhotoDoc_(id) {
  var url = docsRoot_() + '/receiptPhotos/' + encodeURIComponent(id);
  var res = fetchAny_(url, 'get');
  countReads_('photo', 1);
  if (res.code === 404) return null;
  if (res.code !== 200) throw new Error('HTTP ' + res.code + ' ' + url);
  return res.json;
}

function baghdadDayOf_(iso) {
  return Utilities.formatDate(new Date(iso), CONFIG.timeZone, 'yyyy-MM-dd');
}

function photoCursorDate_() {
  var saved = PropertiesService.getScriptProperties().getProperty(PHOTO_CURSOR_KEY);
  if (!saved) return null;
  return baghdadDayOf_(saved);
}

function savePhotoCursor_(ts) {
  if (!ts) return;
  PropertiesService.getScriptProperties().setProperty(PHOTO_CURSOR_KEY, ts);
}

// Copies JPEGs into AhlAlJazeera-Receipts. That folder is not the backup folder,
// so rotate_ never lists it. The cursor moves only after a page is finished.
function photoBackup() {
  var props = PropertiesService.getScriptProperties();
  var cursor = props.getProperty(PHOTO_CURSOR_KEY) || null;
  var startAfter = null;
  var pending = 0;
  var stopped = false;
  var lagIso = null;
  var guard = 0;
  while (guard++ < 10000) {
    if (!budgetAllows_('photo', CONFIG.pageSize)) {
      stopped = true;
      break;
    }
    var page = queryPage_('receiptMeta', cursor, cursor ? 'GREATER_THAN_OR_EQUAL' : null, startAfter, 'photo');
    if (!page.length) break;
    var index = 0;
    for (; index < page.length; index++) {
      var meta = page[index];
      var id = entryIdOf_(meta);
      var projectId = fieldString_(meta.fields && meta.fields.projectId);
      var size = fieldInt_(meta.fields && meta.fields.bytes);
      if (findJpeg_(receiptsRoot_(false), projectId, id)) continue;
      if (size <= 0 || projectId.indexOf('/') >= 0 || id.indexOf('/') >= 0) continue;
      if (photoBytesUsed_() + size > CONFIG.photoBudgetPerDay || !budgetAllows_('photo', 1)) {
        stopped = true;
        lagIso = tsOf_(meta);
        pending += page.length - index;
        break;
      }
      var photo = readPhotoDoc_(id);
      var encoded = photo && photo.fields && photo.fields.data && photo.fields.data.bytesValue;
      if (!encoded) continue;
      var raw = Utilities.base64Decode(encoded);
      writeJpeg_(projectId, id, raw);
      addPhotoBytes_(raw.length || size);
    }
    if (stopped) break;
    var last = page[page.length - 1];
    var lastTs = tsOf_(last);
    var lastName = last.name;
    savePhotoCursor_(lastTs);
    if (page.length < CONFIG.pageSize) break;
    if (lastTs === cursor && lastName === startAfter) break;
    cursor = lastTs;
    startAfter = lastName;
  }
  // A stop before a page is read does not know the remainder, so pending=0 is not mailed.
  if (stopped && pending > 0) mailOnce_('photo-budget', 'quota', MSG.photoBudget(pending));
  if (stopped && lagIso) {
    var behind = daysBetween_(baghdadDayOf_(lagIso), today_());
    if (behind > 3) mailOnce_('photo-lag', 'baghdad', MSG.photoLag(pending, behind));
  }
  return { pending: pending, cursorDate: photoCursorDate_() };
}

function writeSidecar_(folder, state, createdAt, auth, photoBackup) {
  var pending = photoBackup && typeof photoBackup.pending === 'number' ? photoBackup.pending : 0;
  var cursorDate = photoBackup && photoBackup.cursorDate ? photoBackup.cursorDate : null;
  var meta = {
    format: 'backup-meta-v1',
    scriptVersion: CONFIG.scriptVersion,
    excluded: CONFIG.excludeCollections.slice(),
    date: state.date,
    createdAt: createdAt,
    counts: countsForFile_(state.counts),
    auth: auth,
    photoBackup: { pending: pending, cursorDate: cursorDate },
  };
  var text = JSON.stringify(meta);
  var name = 'backup-' + state.date + '.meta.json';
  var existing = folder.getFilesByName(name);
  while (existing.hasNext()) existing.next().setTrashed(true);
  folder.createFile(name, text, 'application/json');
  return { text: text, meta: meta };
}

function daysBetween_(older, newer) {
  var a = Date.parse(older + 'T00:00:00Z');
  var b = Date.parse(newer + 'T00:00:00Z');
  return Math.round((b - a) / 86400000);
}

function otherBackupDay_(name, file) {
  var m = /^backup-(\d{4}-\d{2}-\d{2})\.meta\.json$/.exec(name);
  if (m) return m[1];
  m = /^auth-(\d{4}-\d{2}-\d{2})\.json$/.exec(name);
  if (m) return m[1];
  m = /^incr-(\d{4}-\d{2}-\d{2})T\d{6}\.json$/.exec(name);
  if (m) return m[1];
  m = /^ledger-incr-(\d{4}-\d{2}-\d{2})\.json$/.exec(name);
  if (m) return m[1];
  if (/^restore-diff-.+\.json$/.test(name)) {
    return Utilities.formatDate(file.getDateCreated(), CONFIG.timeZone, 'yyyy-MM-dd');
  }
  return null;
}

/** Keep last keepDaily daily files + first-of-month files. Trashes copies only. */
function rotate_(folder) {
  var files = [],
    it = folder.getFiles();
  while (it.hasNext()) {
    var f = it.next(),
      m = /^backup-(\d{4}-\d{2}-\d{2})\.json(\.gz)?$/.exec(f.getName());
    if (m) files.push({ f: f, d: m[1] });
  }
  files.sort(function (a, b) {
    return a.d < b.d ? 1 : -1;
  });
  var monthly = 0;
  files.forEach(function (x, i) {
    if (i < CONFIG.keepDaily) return;
    if (/-01$/.test(x.d)) {
      monthly++;
      if (!CONFIG.keepMonthly || monthly <= CONFIG.keepMonthly) return;
    }
    x.f.setTrashed(true);
  });
  var today = today_();
  var it2 = folder.getFiles();
  while (it2.hasNext()) {
    var g = it2.next();
    var day = otherBackupDay_(g.getName(), g);
    if (!day) continue;
    if (daysBetween_(day, today) > CONFIG.keepDaily) g.setTrashed(true);
  }
}

function scheduleContinuation_(delayMs) {
  deleteContinuationTriggers_();
  ScriptApp.newTrigger('dailyBackup')
    .timeBased()
    .after(delayMs || 60 * 1000)
    .create();
}
function deleteContinuationTriggers_() {
  var dailyId = PropertiesService.getScriptProperties().getProperty('DAILY_TRIGGER_ID');
  ScriptApp.getProjectTriggers().forEach(function (t) {
    if (t.getHandlerFunction() === 'dailyBackup' && t.getUniqueId() !== dailyId) ScriptApp.deleteTrigger(t);
  });
}

function installDailyTrigger() {
  ScriptApp.getProjectTriggers().forEach(function (t) {
    if (t.getHandlerFunction() === 'dailyBackup') ScriptApp.deleteTrigger(t);
  });
  var t = ScriptApp.newTrigger('dailyBackup').timeBased().everyDays(1).atHour(3).create();
  PropertiesService.getScriptProperties().setProperty('DAILY_TRIGGER_ID', t.getUniqueId());
  Logger.log('Daily trigger installed: ' + t.getUniqueId());
}

function installIncrementalTrigger() {
  ScriptApp.getProjectTriggers().forEach(function (t) {
    if (t.getHandlerFunction() === 'incrementalBackup') ScriptApp.deleteTrigger(t);
  });
  var t = ScriptApp.newTrigger('incrementalBackup').timeBased().everyHours(CONFIG.incrEveryHours).create();
  PropertiesService.getScriptProperties().setProperty('INCR_TRIGGER_ID', t.getUniqueId());
  Logger.log('Incremental trigger installed: ' + t.getUniqueId());
}

function redactAuthRow_(raw) {
  var row = { localId: raw.localId, email: raw.email || '' };
  if (raw.emailVerified != null) row.emailVerified = raw.emailVerified;
  if (raw.disabled != null) row.disabled = raw.disabled;
  if (raw.displayName) row.displayName = raw.displayName;
  if (raw.providerUserInfo && raw.providerUserInfo.length) {
    row.providerIds = [];
    raw.providerUserInfo.forEach(function (p) {
      row.providerIds.push(p.providerId);
    });
  }
  return row;
}

function usersFromBackup_(out) {
  var rows = [];
  ((out && out.documents) || []).forEach(function (d) {
    if (topOfName_(d.name) !== 'users') return;
    var id = relOf_(d.name).split('/')[1];
    var fields = d.fields || {};
    var email = (fields.email && fields.email.stringValue) || '';
    var displayName = (fields.displayName && fields.displayName.stringValue) || '';
    rows.push({ localId: id, email: email, displayName: displayName });
  });
  return rows;
}

function writeAuthFile_(date, source, users) {
  var folder = getFolder_();
  var out = {
    format: 'auth-roster-v1',
    source: source,
    projectId: CONFIG.projectId,
    scriptVersion: CONFIG.scriptVersion,
    excluded: CONFIG.excludeCollections.slice(),
    date: date,
    createdAt: new Date().toISOString(),
    users: users,
  };
  var name = 'auth-' + date + '.json';
  var existing = folder.getFilesByName(name);
  while (existing.hasNext()) existing.next().setTrashed(true);
  folder.createFile(name, JSON.stringify(out), 'application/json');
  return out;
}

function listAuthUsers_() {
  var users = [];
  var token = null;
  var root = sourceAuthRoot_();
  do {
    var query = { maxResults: 1000 };
    if (token) query.nextPageToken = token;
    var res = batchGetAccounts_(root, query);
    if (res.code === 403) return { forbidden: true, users: [] };
    if (res.code !== 200) throw new Error('HTTP ' + res.code);
    var page = (res.json && res.json.users) || [];
    page.forEach(function (raw) {
      users.push(redactAuthRow_(raw));
    });
    token = res.json && res.json.nextPageToken;
  } while (token);
  return { forbidden: false, users: users };
}

function exportAuthRoster_(backupOut, date) {
  var day = date || today_();
  var listed = listAuthUsers_();
  if (listed.forbidden) {
    writeAuthFile_(day, 'users-fallback', usersFromBackup_(backupOut));
    return 'users-fallback';
  }
  writeAuthFile_(day, 'batchGet', listed.users);
  return 'ok';
}

function exportAuthRoster() {
  return withScriptLock_(
    function () {
      throw new Error(MSG.busy);
    },
    function () {
      var folder = getFolder_();
      if (!assertFolderPrivate_(folder)) {
        mailOnce_('folder', 'baghdad', MSG.folderShared);
        return 'skipped-folder-shared';
      }
      var latest = latestBackupOut_();
      return exportAuthRoster_(latest, today_());
    },
  );
}

function latestBackupOut_() {
  var folder = getFolder_();
  var best = null,
    bestDay = '';
  var it = folder.getFiles();
  while (it.hasNext()) {
    var f = it.next();
    var m = /^backup-(\d{4}-\d{2}-\d{2})\.json(\.gz)?$/.exec(f.getName());
    if (!m || m[1] < bestDay) continue;
    bestDay = m[1];
    best = f;
  }
  if (!best) return { documents: [] };
  var blob = best.getBlob();
  var text = /\.gz$/.test(best.getName())
    ? Utilities.ungzip(blob.setContentType('application/x-gzip')).getDataAsString()
    : blob.getDataAsString();
  return JSON.parse(text);
}

function probeAuth_() {
  var res = batchGetAccounts_(sourceAuthRoot_(), { maxResults: 1 });
  if (res.code === 200) {
    Logger.log('[auth probe] direct');
    return;
  }
  if (res.code === 403) {
    var again = batchGetAccounts_(sourceAuthRoot_(), { maxResults: 1 }, { 'X-Goog-User-Project': CONFIG.projectId });
    if (again.code === 200) {
      Logger.log('[auth probe] user-project');
      return;
    }
  }
  Logger.log('[auth probe] fallback');
}

function setupAfterPaste() {
  return withScriptLock_(
    function () {
      throw new Error(MSG.busy);
    },
    function () {
      var folder = getFolder_();
      if (!assertFolderPrivate_(folder)) Logger.log('[folder shared]');
      installDailyTrigger();
      installIncrementalTrigger();
      probeAuth_();
      Logger.log(CONFIG.scriptVersion);
      Logger.log(JSON.stringify(CONFIG.excludeCollections));
      Logger.log(JSON.stringify(CONFIG.collections));
      Logger.log(JSON.stringify(loadReads_()));
      Logger.log(MSG.setupDone);
      return MSG.setupDone;
    },
  );
}

function testBackup() {
  clearState_();
  var saveMax = CONFIG.maxRunMs;
  var file = runBackup_();
  CONFIG.maxRunMs = saveMax;
  if (!file) {
    Logger.log('Backup paused (large DB) – rerun testBackup after continuation finishes.');
    return;
  }
  var again = DriveApp.getFileById(file.getId());
  var blob = again.getBlob();
  var text = CONFIG.gzip
    ? Utilities.ungzip(blob.setContentType('application/x-gzip')).getDataAsString()
    : blob.getDataAsString();
  var data = JSON.parse(text);
  var recount = {};
  data.documents.forEach(function (d) {
    var coll = topOfName_(d.name);
    recount[coll] = (recount[coll] || 0) + 1;
  });
  Logger.log('TEST OK file=' + again.getName() + ' folder=' + CONFIG.folderName);
  Logger.log('TOTAL docs: ' + data.documents.length);
}

function loadCursors_() {
  var raw = PropertiesService.getScriptProperties().getProperty(CURSORS_KEY);
  return raw ? JSON.parse(raw) : {};
}
function saveCursors_(map) {
  PropertiesService.getScriptProperties().setProperty(CURSORS_KEY, JSON.stringify(map));
}
function startCursor_(coll, map) {
  if (Object.prototype.hasOwnProperty.call(map, coll) && map[coll]) return map[coll];
  if (coll === 'ledgerEntries') {
    var legacy = PropertiesService.getScriptProperties().getProperty('LEDGER_LAST_TS');
    if (legacy) return legacy;
  }
  return null;
}

function queryPage_(coll, cursor, op, startAfterName, bucket) {
  var q = {
    structuredQuery: {
      from: [{ collectionId: coll }],
      orderBy: [
        { field: { fieldPath: 'createdAtServer' }, direction: 'ASCENDING' },
        { field: { fieldPath: '__name__' }, direction: 'ASCENDING' },
      ],
      limit: CONFIG.pageSize,
    },
  };
  if (cursor) {
    q.structuredQuery.where = {
      fieldFilter: {
        field: { fieldPath: 'createdAtServer' },
        op: op,
        value: { timestampValue: cursor },
      },
    };
  }
  if (startAfterName) {
    q.structuredQuery.startAt = {
      values: [{ timestampValue: cursor }, { referenceValue: startAfterName }],
      before: false,
    };
  }
  var raw = fetchJson_(docsRoot_() + ':runQuery', 'post', q);
  var docs = [];
  if (Object.prototype.toString.call(raw) === '[object Array]') {
    raw.forEach(function (row) {
      if (row && row.document) docs.push(row.document);
    });
  }
  countReads_(bucket || 'incr', docs.length);
  return docs;
}

function cursorBeforeTie_(docs, startCursor) {
  if (!docs.length) return startCursor || null;
  var lastTs = tsOf_(docs[docs.length - 1]);
  var before = null;
  docs.forEach(function (d) {
    var ts = tsOf_(d);
    if (ts < lastTs && (before == null || ts > before)) before = ts;
  });
  if (before == null) return startCursor || null;
  return before;
}

function readIncrementalCollection_(coll, startCursor) {
  var collected = [];
  var seen = {};
  var cursor = startCursor;
  var op = startCursor ? 'GREATER_THAN' : null;
  var startAfter = null;
  var stopped = false;
  var guard = 0;
  while (guard++ < 10000) {
    if (!budgetAllows_('incr', CONFIG.pageSize)) {
      stopped = true;
      break;
    }
    var page = queryPage_(coll, cursor, op, startAfter);
    if (!page.length) break;
    page.forEach(function (doc) {
      if (seen[doc.name]) return;
      seen[doc.name] = true;
      collected.push(doc);
    });
    if (page.length < CONFIG.pageSize) break;
    var last = page[page.length - 1];
    var nextCursor = tsOf_(last);
    var nextAfter = last.name;
    if (nextCursor === cursor && nextAfter === startAfter) break;
    cursor = nextCursor;
    op = 'GREATER_THAN_OR_EQUAL';
    startAfter = nextAfter;
  }
  var saveCursor = startCursor;
  if (!stopped && collected.length) saveCursor = tsOf_(collected[collected.length - 1]);
  else if (stopped) saveCursor = cursorBeforeTie_(collected, startCursor);
  return { docs: collected, since: startCursor, saveCursor: saveCursor || null, stopped: stopped };
}

function rememberCursor_(map, coll, saveCursor) {
  var props = PropertiesService.getScriptProperties();
  if (saveCursor) {
    map[coll] = saveCursor;
    if (coll === 'ledgerEntries') props.setProperty('LEDGER_LAST_TS', saveCursor);
  } else {
    delete map[coll];
  }
  saveCursors_(map);
}

function runIncremental_() {
  var cols = [];
  CONFIG.incrCollections.forEach(function (c) {
    if (!isExcluded_(c) && cols.indexOf(c) < 0) cols.push(c);
  });
  var map = loadCursors_();
  var all = [];
  var since = {};
  var until = {};
  var counts = {};
  var stopped = false;
  for (var i = 0; i < cols.length; i++) {
    var coll = cols[i];
    var start = startCursor_(coll, map);
    since[coll] = start;
    var read = readIncrementalCollection_(coll, start);
    rememberCursor_(map, coll, read.saveCursor);
    until[coll] = read.saveCursor;
    counts[coll] = read.docs.length;
    all = all.concat(read.docs);
    if (read.stopped) {
      stopped = true;
      break;
    }
  }
  if (stopped) mailOnce_('budget', 'quota', MSG.budgetStop);
  if (!all.length) {
    Logger.log('Incremental: 0');
    return null;
  }
  var stamp = Utilities.formatDate(new Date(), CONFIG.timeZone, "yyyy-MM-dd'T'HHmmss");
  var out = {
    format: 'incr-v1',
    scriptVersion: CONFIG.scriptVersion,
    excluded: CONFIG.excludeCollections.slice(),
    createdAt: new Date().toISOString(),
    since: since,
    until: until,
    counts: counts,
    documents: all,
  };
  getFolder_().createFile('incr-' + stamp + '.json', JSON.stringify(out), 'application/json');
  Logger.log('Incremental: ' + all.length);
  return out;
}

function incrementalBackup() {
  return withScriptLock_(
    function () {
      Logger.log('[busy] ' + MSG.busy);
    },
    function () {
      return runIncremental_();
    },
  );
}

function incrementalLedgerBackup() {
  return incrementalBackup();
}

function filterDocs_(docs, collections) {
  return (docs || []).filter(function (d) {
    var top = topOfName_(d.name);
    if (isExcluded_(top)) return false;
    if (collections && collections.indexOf(top) < 0) return false;
    return true;
  });
}

function normCols_(list) {
  var out = [];
  (list || []).forEach(function (c) {
    if (isExcluded_(c)) return;
    if (out.indexOf(c) < 0) out.push(c);
  });
  out.sort();
  return out;
}

function colsInDocs_(docs) {
  var cols = [];
  (docs || []).forEach(function (d) {
    var top = topOfName_(d.name);
    if (isExcluded_(top)) return;
    if (cols.indexOf(top) < 0) cols.push(top);
  });
  return normCols_(cols);
}

function loadBackupByName_(fileName) {
  var it = getFolder_().getFilesByName(fileName);
  if (!it.hasNext()) throw new Error('Not found: ' + fileName);
  var file = it.next();
  var blob = file.getBlob();
  var text = /\.gz$/.test(fileName)
    ? Utilities.ungzip(blob.setContentType('application/x-gzip')).getDataAsString()
    : blob.getDataAsString();
  var data = JSON.parse(text);
  data._fileId = file.getId();
  return data;
}

function getDoc_(ct, rel) {
  var url = targetDocsRoot_(ct) + '/' + rel;
  var res = fetchAny_(url, 'get');
  countReads_('diff', 1);
  if (res.code === 404) return null;
  if (res.code !== 200) throw new Error('HTTP ' + res.code + ' ' + url);
  return res.json;
}

function listAllTargetDocs_(ct, coll) {
  var docs = [];
  var token = null;
  do {
    var url =
      targetDocsRoot_(ct) +
      '/' +
      coll +
      '?pageSize=' +
      CONFIG.pageSize +
      '&showMissing=false' +
      (token ? '&pageToken=' + encodeURIComponent(token) : '');
    var page = fetchJson_(url, 'get');
    var batch = page.documents || [];
    countReads_('diff', batch.length);
    docs = docs.concat(batch);
    token = page.nextPageToken || null;
  } while (token);
  return docs;
}

function dryRunRestoreDiff(fileName, targetProjectId, options) {
  return withScriptLock_(
    function () {
      throw new Error(MSG.busy);
    },
    function () {
      options = options || {};
      var ct = checkedTarget_(targetProjectId, { allowLive: true });
      var loaded = loadBackupByName_(fileName);
      var cols = options.collections ? normCols_(options.collections) : colsInDocs_(loaded.documents);
      var docs = filterDocs_(loaded.documents, cols);
      var estimate = Math.max(1, docs.length + cols.length);
      if (!budgetAllows_('diff', estimate)) throw new Error('diff skipped: day total cap');
      var per = {};
      cols.forEach(function (c) {
        per[c] = { missing: 0, identical: 0, different: 0, extraOnTarget: 0, missingIds: [], differentIds: [] };
      });
      var seen = {};
      docs.forEach(function (d) {
        var rel = relOf_(d.name);
        var top = rel.split('/')[0];
        if (!per[top]) return;
        seen[rel] = true;
        var got = getDoc_(ct, rel);
        if (!got) {
          per[top].missing++;
          per[top].missingIds.push(rel);
        } else if (JSON.stringify(got.fields || {}) === JSON.stringify(d.fields || {})) {
          per[top].identical++;
        } else {
          per[top].different++;
          per[top].differentIds.push(rel);
        }
      });
      cols.forEach(function (c) {
        listAllTargetDocs_(ct, c).forEach(function (d) {
          var rel = relOf_(d.name);
          if (!seen[rel]) per[c].extraOnTarget++;
        });
      });
      var token = Utilities.getUuid();
      var createdAt = new Date().toISOString();
      var report = {
        format: 'restore-diff-v1',
        confirmToken: token,
        targetProjectId: ct.id,
        fileName: fileName,
        collections: cols,
        createdAt: createdAt,
        perCollection: per,
      };
      getFolder_().createFile('restore-diff-' + token + '.json', JSON.stringify(report), 'application/json');
      var counts = {};
      cols.forEach(function (c) {
        counts[c] = {
          missing: per[c].missing,
          identical: per[c].identical,
          different: per[c].different,
          extraOnTarget: per[c].extraOnTarget,
        };
      });
      Logger.log('[diff] ' + JSON.stringify(counts));
      return {
        confirmToken: token,
        targetProjectId: ct.id,
        fileName: fileName,
        collections: cols.slice(),
        createdAt: createdAt,
        perCollection: counts,
      };
    },
  );
}

function loadConfirm_(token, fileName, ct, collections) {
  if (!token) throw new Error('confirm required');
  var it = getFolder_().getFilesByName('restore-diff-' + token + '.json');
  if (!it.hasNext()) throw new Error('confirm mismatch');
  var report = JSON.parse(it.next().getBlob().getDataAsString());
  if (report.confirmToken !== token) throw new Error('confirm mismatch');
  if (report.fileName !== fileName || report.targetProjectId !== ct.id) throw new Error('confirm mismatch');
  if (JSON.stringify(report.collections || []) !== JSON.stringify(collections || []))
    throw new Error('confirm mismatch');
  var age = Date.now() - Date.parse(report.createdAt);
  if (!(age >= 0 && age <= CONFIG.restoreConfirmMaxAgeMs)) throw new Error('confirm expired');
  return report;
}

function assertNoReset_(options) {
  if (options && options.sendPasswordResets === true) {
    throw new Error('sendPasswordResets is refused by this script');
  }
}

function assertAuthEmpty_(ct) {
  var res = batchGetAccounts_(targetAuthRoot_(ct), { maxResults: 1 });
  if (res.code !== 200) throw new Error('target not empty or unreachable: ' + MSG.notEmpty);
  var users = (res.json && res.json.users) || [];
  if (users.length) throw new Error('target not empty: ' + MSG.notEmpty);
}

function assertTargetEmpty_(ct) {
  var ids;
  try {
    ids = listCollectionIdsAt_(targetDocsRoot_(ct), null);
  } catch (e) {
    throw new Error('target not empty or unreachable: ' + MSG.notEmpty);
  }
  if (ids.length) throw new Error('target not empty: ' + MSG.notEmpty);
  assertAuthEmpty_(ct);
}

function batchWrite_(ct, writes) {
  refuseLiveWrite_(ct);
  if (!writes || !writes.length) return { created: 0, skipped: 0, overwritten: 0, errorCount: 0 };
  var deduped = [];
  var seen = {};
  writes.forEach(function (w) {
    var name = targetResource_(ct, w.doc.name);
    if (seen[name]) return;
    seen[name] = true;
    var entry = { update: { name: name, fields: (w.doc && w.doc.fields) || {} } };
    if (w.exists === false) entry.currentDocument = { exists: false };
    deduped.push(entry);
  });
  if (deduped.length > CONFIG.restoreBatchSize) throw new Error('batch too large');
  var payload = { writes: deduped };
  if (JSON.stringify(payload).length > 10 * 1024 * 1024) throw new Error('batch too large');
  var url = targetDocsRoot_(ct) + ':batchWrite';
  var res = fetchAny_(url, 'post', payload);
  if (res.code !== 200) throw new Error('HTTP ' + res.code + ' ' + url);
  var statuses = (res.json && res.json.status) || [];
  var created = 0,
    skipped = 0,
    overwritten = 0,
    errorCount = 0;
  for (var i = 0; i < deduped.length; i++) {
    var code = (statuses[i] && statuses[i].code) || 0;
    if (code === 0) {
      if (deduped[i].currentDocument && deduped[i].currentDocument.exists === false) created++;
      else overwritten++;
    } else if (SKIP_CODES[code]) skipped++;
    else errorCount++;
  }
  return { created: created, skipped: skipped, overwritten: overwritten, errorCount: errorCount };
}

function authBatchCreate_(ct, rows) {
  refuseLiveWrite_(ct);
  if (!rows || !rows.length) return { created: 0, alreadyExisted: 0, conflicts: 0 };
  var clean = [];
  rows.forEach(function (row) {
    var u = { localId: row.localId, email: row.email || '' };
    if (row.emailVerified != null) u.emailVerified = !!row.emailVerified;
    if (row.disabled != null) u.disabled = !!row.disabled;
    if (row.displayName) u.displayName = row.displayName;
    clean.push(u);
  });
  var url = targetAuthRoot_(ct) + '/accounts:batchCreate';
  var res = fetchAny_(url, 'post', { users: clean, allowOverwrite: false });
  if (res.code !== 200) throw new Error('HTTP ' + res.code + ' ' + url);
  var errors = {};
  ((res.json && res.json.errors) || []).forEach(function (e) {
    errors[e.index] = e.message || '';
  });
  var created = 0,
    already = 0,
    conflicts = 0;
  for (var i = 0; i < clean.length; i++) {
    if (!errors[i]) {
      created++;
      continue;
    }
    if (errors[i].indexOf('EMAIL_EXISTS') >= 0) conflicts++;
    else if (errors[i].indexOf('DUPLICATE_LOCAL_ID') >= 0 || errors[i].indexOf('ALREADY_EXISTS') >= 0) already++;
    else throw new Error('auth create failed');
  }
  return { created: created, alreadyExisted: already, conflicts: conflicts };
}

function loadRestoreState_() {
  var raw = PropertiesService.getScriptProperties().getProperty(RESTORE_KEY);
  return raw ? JSON.parse(raw) : null;
}

function saveRestoreState_(state) {
  var json = JSON.stringify(state);
  if (json.length > 8000) throw new Error('RESTORE_STATE exceeds 8000 bytes');
  PropertiesService.getScriptProperties().setProperty(RESTORE_KEY, json);
}

function clearRestoreState_() {
  PropertiesService.getScriptProperties().deleteProperty(RESTORE_KEY);
}

function scheduleRestoreContinuation_() {
  deleteRestoreTriggers_();
  ScriptApp.newTrigger('restoreContinue')
    .timeBased()
    .after(60 * 1000)
    .create();
}

function deleteRestoreTriggers_() {
  ScriptApp.getProjectTriggers().forEach(function (t) {
    if (t.getHandlerFunction() === 'restoreContinue') ScriptApp.deleteTrigger(t);
  });
}

function listIncrFilesAfter_(folder, backupCreatedAt) {
  var incr = [],
    legacy = [];
  var it = folder.getFiles();
  while (it.hasNext()) {
    var f = it.next();
    var name = f.getName();
    if (/^incr-\d{4}-\d{2}-\d{2}T\d{6}\.json$/.test(name)) {
      var body = JSON.parse(f.getBlob().getDataAsString());
      if (backupCreatedAt && body.createdAt && !(body.createdAt > backupCreatedAt)) continue;
      incr.push({ id: f.getId(), name: name, documents: body.documents || [] });
    } else if (/^ledger-incr-\d{4}-\d{2}-\d{2}\.json$/.test(name)) {
      var legacyBody = JSON.parse(f.getBlob().getDataAsString());
      legacy.push({
        id: f.getId(),
        name: name,
        created: f.getDateCreated().getTime(),
        documents: legacyBody.documents || [],
      });
    }
  }
  incr.sort(function (a, b) {
    if (a.name < b.name) return -1;
    if (a.name > b.name) return 1;
    if (a.id < b.id) return -1;
    if (a.id > b.id) return 1;
    return 0;
  });
  legacy.sort(function (a, b) {
    return a.created - b.created;
  });
  return incr.concat(legacy);
}

function overwriteWrites_(backup, report) {
  var byRel = {};
  (backup.documents || []).forEach(function (d) {
    byRel[relOf_(d.name)] = d;
  });
  var writes = [];
  (report.collections || []).forEach(function (c) {
    var bucket = report.perCollection[c] || { missingIds: [], differentIds: [] };
    (bucket.missingIds || []).forEach(function (rel) {
      if (byRel[rel]) writes.push({ doc: byRel[rel], exists: false });
    });
    (bucket.differentIds || []).forEach(function (rel) {
      if (byRel[rel]) writes.push({ doc: byRel[rel], exists: null });
    });
  });
  return writes;
}

function applyBatch_(ct, state, writes, indexKey) {
  var start = state[indexKey];
  if (start >= writes.length) return false;
  var slice = writes.slice(start, start + CONFIG.restoreBatchSize);
  // Saved before the write so a crash inside the batch can resume (R-7).
  saveRestoreState_(state);
  var result = batchWrite_(ct, slice);
  if (result.errorCount) {
    state.errorCount += result.errorCount;
    saveRestoreState_(state);
    throw new Error('restore stopped');
  }
  state.created += result.created;
  state.skipped += result.skipped;
  state.overwritten += result.overwritten;
  state[indexKey] = start + slice.length;
  saveRestoreState_(state);
  return true;
}

function restoreLoop_(ct, state) {
  var started = Date.now();
  var backup = null;
  var fullList = null;
  var incrFiles = null;
  while (true) {
    if (state.phase === 'done') {
      clearRestoreState_();
      deleteRestoreTriggers_();
      Logger.log(
        'Restore done: created=' +
          state.created +
          ' alreadyExisted=' +
          state.skipped +
          ' overwritten=' +
          state.overwritten,
      );
      return state;
    }
    if (Date.now() - started > CONFIG.maxRunMs) {
      saveRestoreState_(state);
      scheduleRestoreContinuation_();
      Logger.log('Paused restore');
      return state;
    }
    if (state.phase === 'full') {
      if (!backup) backup = loadBackupByName_(state.fileName);
      if (!fullList) {
        if (state.mode === 'overwrite') {
          var report = loadConfirm_(state.confirm, state.fileName, ct, state.collections);
          fullList = overwriteWrites_(backup, report);
        } else {
          fullList = filterDocs_(backup.documents, state.collections).map(function (d) {
            return { doc: d, exists: false };
          });
        }
      }
      if (state.nextIndex >= fullList.length) {
        state.phase = 'incr';
        state.incrIndex = 0;
        state.incrNextIndex = 0;
        saveRestoreState_(state);
        continue;
      }
      applyBatch_(ct, state, fullList, 'nextIndex');
      continue;
    }
    if (state.phase === 'incr') {
      if (!incrFiles) incrFiles = listIncrFilesAfter_(getFolder_(), state.backupCreatedAt);
      if (state.incrIndex >= incrFiles.length) {
        state.phase = 'auth';
        state.authNextIndex = 0;
        saveRestoreState_(state);
        continue;
      }
      var file = incrFiles[state.incrIndex];
      var idocs = filterDocs_(file.documents, state.collections).map(function (d) {
        return { doc: d, exists: false };
      });
      if (state.incrNextIndex >= idocs.length) {
        state.incrIndex++;
        state.incrNextIndex = 0;
        saveRestoreState_(state);
        continue;
      }
      var start = state.incrNextIndex;
      var slice = idocs.slice(start, start + CONFIG.restoreBatchSize);
      saveRestoreState_(state);
      var result = batchWrite_(ct, slice);
      if (result.errorCount) {
        state.errorCount += result.errorCount;
        saveRestoreState_(state);
        throw new Error('restore stopped');
      }
      state.created += result.created;
      state.skipped += result.skipped;
      state.incrNextIndex = start + slice.length;
      saveRestoreState_(state);
      continue;
    }
    if (state.phase === 'auth') {
      var roster = null;
      var ait = getFolder_().getFilesByName('auth-' + state.authDate + '.json');
      if (ait.hasNext()) roster = JSON.parse(ait.next().getBlob().getDataAsString());
      var users = (roster && roster.users) || [];
      if (state.authNextIndex >= users.length) {
        state.phase = 'photos';
        state.photoNextIndex = 0;
        saveRestoreState_(state);
        continue;
      }
      var ustart = state.authNextIndex;
      var uslice = users.slice(ustart, ustart + CONFIG.restoreBatchSize);
      saveRestoreState_(state);
      var aresult = authBatchCreate_(ct, uslice);
      state.skipped += aresult.alreadyExisted;
      state.conflicts += aresult.conflicts;
      state.created += aresult.created;
      state.authNextIndex = ustart + uslice.length;
      saveRestoreState_(state);
      continue;
    }
    if (state.phase === 'photos') {
      refuseLiveWrite_(ct);
      if (state.collections && state.collections.indexOf('receiptPhotos') < 0) {
        state.phase = 'done';
        saveRestoreState_(state);
        continue;
      }
      if (state.photoNextIndex == null) state.photoNextIndex = 0;
      if (!backup) backup = loadBackupByName_(state.fileName);
      var planned = planPhotoWrites_(metaDocs_(backup));
      state.photosSkipped = planned.skipped;
      if (state.photoNextIndex >= planned.writes.length) {
        state.phase = 'done';
        saveRestoreState_(state);
        continue;
      }
      var pstart = state.photoNextIndex;
      var pslice = planned.writes.slice(pstart, pstart + CONFIG.restoreBatchSize);
      saveRestoreState_(state);
      var presult = batchWrite_(ct, pslice);
      if (presult.errorCount) {
        state.errorCount += presult.errorCount;
        saveRestoreState_(state);
        throw new Error('restore stopped');
      }
      state.created += presult.created;
      state.skipped += presult.skipped;
      state.photoNextIndex = pstart + pslice.length;
      saveRestoreState_(state);
      continue;
    }
    throw new Error('restore phase');
  }
}

function newRestoreState_(fileName, data, ct, mode, collections, confirm) {
  return {
    fileId: data._fileId || '',
    fileName: fileName,
    backupCreatedAt: data.createdAt || '',
    authDate: data.date || '',
    targetProjectId: ct.id,
    mode: mode,
    collections: collections,
    confirm: confirm || null,
    phase: 'full',
    nextIndex: 0,
    incrIndex: 0,
    incrNextIndex: 0,
    authNextIndex: 0,
    photoNextIndex: 0,
    photosSkipped: 0,
    created: 0,
    skipped: 0,
    overwritten: 0,
    conflicts: 0,
    errorCount: 0,
    startedAt: new Date().toISOString(),
  };
}

function metaDocs_(data) {
  var out = [];
  ((data && data.documents) || []).forEach(function (d) {
    if (topOfName_(d.name) === 'receiptMeta') out.push(d);
  });
  return out;
}

function planPhotoWrites_(metas) {
  var root = receiptsRoot_(false);
  var writes = [];
  var skipped = 0;
  (metas || []).forEach(function (meta) {
    var id = entryIdOf_(meta);
    var projectId = fieldString_(meta.fields && meta.fields.projectId);
    var expect = fieldInt_(meta.fields && meta.fields.bytes);
    var file = findJpeg_(root, projectId, id);
    if (!file || file.getSize() !== expect || expect <= 0) {
      skipped++;
      return;
    }
    var raw = file.getBlob().getBytes();
    if (!raw || raw.length !== expect) {
      skipped++;
      return;
    }
    var copied = {
      entryId: { stringValue: id },
      projectId: { stringValue: projectId },
      createdBy: (meta.fields && meta.fields.createdBy) || { stringValue: '' },
      entryCreatedBy: (meta.fields && meta.fields.entryCreatedBy) || { stringValue: '' },
      data: { bytesValue: Utilities.base64Encode(raw) },
    };
    writes.push({
      doc: { name: String(meta.name).replace('/receiptMeta/', '/receiptPhotos/'), fields: copied },
      exists: false,
    });
  });
  return { writes: writes, skipped: skipped };
}

function writeReceiptPhotos_(ct, metas) {
  refuseLiveWrite_(ct);
  var planned = planPhotoWrites_(metas);
  var created = 0;
  var skipped = planned.skipped;
  var errorCount = 0;
  var size = CONFIG.restoreBatchSize;
  for (var i = 0; i < planned.writes.length; i += size) {
    var slice = planned.writes.slice(i, i + size);
    var result = batchWrite_(ct, slice);
    created += result.created;
    skipped += result.skipped;
    errorCount += result.errorCount;
    if (result.errorCount) break;
  }
  return { created: created, skipped: skipped, errorCount: errorCount };
}

function restorePhotos(target, fileName) {
  return withScriptLock_(
    function () {
      throw new Error(MSG.busy);
    },
    function () {
      var ct = checkedTarget_(target);
      var data = fileName ? loadBackupByName_(fileName) : latestBackupOut_();
      return writeReceiptPhotos_(ct, metaDocs_(data));
    },
  );
}

function restoreFromBackup(fileName, targetProjectId, options) {
  return withScriptLock_(
    function () {
      throw new Error(MSG.busy);
    },
    function () {
      options = options || {};
      assertNoReset_(options);
      var mode = options.mode || 'create-only';
      if (mode !== 'create-only' && mode !== 'overwrite') throw new Error('invalid mode');
      var ct = checkedTarget_(targetProjectId);
      if (loadRestoreState_()) throw new Error('restore already in progress');
      var collections = options.collections ? normCols_(options.collections) : null;
      if (mode === 'overwrite') {
        loadConfirm_(options.confirm, fileName, ct, collections);
      }
      var data = loadBackupByName_(fileName);
      if (mode === 'create-only') assertTargetEmpty_(ct);
      var state = newRestoreState_(fileName, data, ct, mode, collections, options.confirm);
      saveRestoreState_(state);
      return restoreLoop_(ct, state);
    },
  );
}

function restoreContinue() {
  return withScriptLock_(
    function () {
      throw new Error(MSG.busy);
    },
    function () {
      var state = loadRestoreState_();
      if (!state) throw new Error('no restore in progress');
      var ct = checkedTarget_(state.targetProjectId);
      return restoreLoop_(ct, state);
    },
  );
}

function restoreAuthRoster(roster, targetProjectId, options) {
  return withScriptLock_(
    function () {
      throw new Error(MSG.busy);
    },
    function () {
      options = options || {};
      assertNoReset_(options);
      var ct = checkedTarget_(targetProjectId);
      assertAuthEmpty_(ct);
      var users = (roster && roster.users) || roster || [];
      var created = 0,
        skipped = 0,
        conflicts = 0;
      for (var i = 0; i < users.length; i += CONFIG.restoreBatchSize) {
        var slice = users.slice(i, i + CONFIG.restoreBatchSize);
        var result = authBatchCreate_(ct, slice);
        created += result.created;
        skipped += result.alreadyExisted;
        conflicts += result.conflicts;
      }
      Logger.log('Auth restore created=' + created + ' alreadyExisted=' + skipped + ' conflicts=' + conflicts);
      return { created: created, alreadyExisted: skipped, conflicts: conflicts };
    },
  );
}
