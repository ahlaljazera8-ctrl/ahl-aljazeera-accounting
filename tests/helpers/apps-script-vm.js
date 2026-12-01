// Loads docs/backup/Code.gs in a vm. UrlFetch stays inside this process.
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const zlib = require('zlib');

const ROOT = path.join(__dirname, '..', '..');
const SOURCE = path.join(ROOT, 'docs', 'backup', 'Code.gs');
const RealDate = Date;

function sha256(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

function hasPasswordKey(value, seen) {
  if (!value || typeof value !== 'object') return false;
  if (seen.has(value)) return false;
  seen.add(value);
  if (Array.isArray(value)) return value.some(item => hasPasswordKey(item, seen));
  return Object.keys(value).some(key => {
    if (key === 'password' || key === 'rawPassword') return true;
    return hasPasswordKey(value[key], seen);
  });
}

function watch(value, where) {
  if (typeof value === 'string' && /"(password|rawPassword)"\s*:/.test(value)) {
    throw new Error('password key in ' + where);
  }
  if (hasPasswordKey(value, new Set())) throw new Error('password key in ' + where);
}

function copyBytes(data) {
  if (Buffer.isBuffer(data)) return Buffer.from(data.buffer, data.byteOffset, data.byteLength);
  if (Array.isArray(data)) return Buffer.from(data);
  return Buffer.from(String(data), 'utf8');
}

function makeBlob(bytes, mime, name) {
  const buf = Buffer.isBuffer(bytes) ? Buffer.from(bytes) : Buffer.from(bytes);
  return {
    _buf: buf,
    getName() { return name; },
    getDataAsString() { return buf.toString('utf8'); },
    getBytes() { return Array.from(buf); },
    setContentType(next) { mime = next; return this; },
    getContentType() { return mime; },
    getSize() { return buf.length; },
  };
}

function iter(items) {
  const copy = items.slice();
  let i = 0;
  return {
    hasNext() { return i < copy.length; },
    next() { return copy[i++]; },
  };
}

function installDate(sandbox, clock) {
  function FakeDate(a, b, c, d, e, f, g) {
    if (!(this instanceof FakeDate)) {
      var call = /** @type {any} */ (RealDate);
      return arguments.length ? call.apply(null, arguments) : call(clock.ms);
    }
    if (arguments.length === 0) return new RealDate(clock.ms);
    if (arguments.length === 1) return new RealDate(a);
    return new RealDate(a, b, c || 1, d || 0, e || 0, f || 0, g || 0);
  }
  FakeDate.now = function () { return clock.ms; };
  FakeDate.parse = RealDate.parse;
  FakeDate.UTC = RealDate.UTC;
  FakeDate.prototype = RealDate.prototype;
  sandbox.Date = FakeDate;
}

function formatDate(date, timeZone, format) {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(date);
  const got = type => parts.find(part => part.type === type).value;
  let hour = got('hour');
  if (hour === '24') hour = '00';
  const y = got('year');
  const m = got('month');
  const d = got('day');
  if (format === 'yyyy-MM-dd') return y + '-' + m + '-' + d;
  if (format === "yyyy-MM-dd'T'HHmmss") return y + '-' + m + '-' + d + 'T' + hour + got('minute') + got('second');
  throw new Error('unsupported format ' + format);
}

function createHarness() {
  const buf = fs.readFileSync(SOURCE);
  const again = fs.readFileSync(SOURCE);
  if (!buf.equals(again)) throw new Error('Code.gs changed while loading');
  const text = buf.toString('utf8');
  if (/localhost|127\.0\.0\.1/.test(text)) throw new Error('emulator host in Code.gs');
  const hash = sha256(buf);
  if (hash !== sha256(again)) throw new Error('hash mismatch');

  const clock = { ms: Date.parse('2026-11-16T12:00:00.000Z') };
  const props = {};
  const files = [];
  const folders = [];
  const driveOps = [];
  const triggers = [];
  const logs = [];
  const emails = [];
  const fetches = [];
  const writeLog = [];
  const db = {};
  const authDb = {};
  const hooks = {
    throwAfterBatchWriteCommit: false,
    throwAfterAuthCreate: false,
    throwOnBatchGet: false,
    authHttp: 200,
    nextWriteCode: 0,
    advanceAfterWrites: 0,
    writesDone: 0,
  };
  let fileSeq = 0;
  let triggerSeq = 0;
  let uuidSeq = 0;
  let lockHeldBy = 0;
  const sharing = { access: 'PRIVATE', editors: [], viewers: [] };
  const ownerEmail = 'owner@example.invalid';

  function ensure(project, coll) {
    if (!db[project]) db[project] = {};
    if (!db[project][coll]) db[project][coll] = {};
    return db[project][coll];
  }

  function docName(project, coll, id) {
    return 'projects/' + project + '/databases/(default)/documents/' + coll + '/' + id;
  }

  function putDoc(project, coll, id, fields) {
    const name = docName(project, coll, id);
    ensure(project, coll)[id] = {
      name: name,
      fields: fields,
      createTime: '2026-11-01T00:00:00.000Z',
      updateTime: '2026-11-01T00:00:00.000Z',
    };
    return ensure(project, coll)[id];
  }

  function rootOf(node) {
    let top = node;
    while (top && top.parent) top = top.parent;
    return top;
  }

  function makeFile(name, bytes, mime, createdMs, folderNode) {
    let created = createdMs == null ? clock.ms : createdMs;
    const id = 'f-' + (++fileSeq);
    const file = {
      trashed: false,
      description: '',
      _folder: folderNode || null,
      getId() { return id; },
      getName() { return name; },
      getBlob() { return makeBlob(bytes, mime, name); },
      setTrashed(value) {
        driveOps.push({
          op: 'setTrashed',
          folder: file._folder ? file._folder.name : '',
          root: file._folder ? rootOf(file._folder).name : '',
          file: name,
        });
        file.trashed = !!value;
        return file;
      },
      trash() {
        driveOps.push({
          op: 'trash',
          folder: file._folder ? file._folder.name : '',
          root: file._folder ? rootOf(file._folder).name : '',
          file: name,
        });
        file.trashed = true;
        return file;
      },
      getSize() { return bytes.length; },
      getUrl() { return 'https://drive.google.com/file/d/' + id; },
      setDescription(value) { file.description = String(value); return file; },
      getDescription() { return file.description || ''; },
      getDateCreated() { return new RealDate(created); },
      setCreatedMs(ms) { created = ms; },
    };
    files.push(file);
    if (mime && String(mime).indexOf('json') >= 0) watch(bytes.toString('utf8'), 'drive ' + name);
    return file;
  }

  function liveFiles() {
    return files.filter(file => !file.trashed);
  }

  function filesIn(node) {
    return liveFiles().filter(file => {
      if (file._folder === node) return true;
      if (!file._folder && node && !node.parent && node.name === 'AhlAlJazeera-Backups') return true;
      return false;
    });
  }

  function folderApi(node) {
    return {
      getName() { return node.name; },
      getSharingAccess() { return sharing.access; },
      getEditors() { return sharing.editors.map(email => ({ getEmail: () => email })); },
      getViewers() { return sharing.viewers.map(email => ({ getEmail: () => email })); },
      getFiles() { return iter(filesIn(node)); },
      getFilesByName(fileName) { return iter(filesIn(node).filter(file => file.getName() === fileName)); },
      getFoldersByName(sub) {
        return iter(folders.filter(child => child.parent === node && child.name === sub).map(folderApi));
      },
      createFolder(sub) {
        let child = folders.find(item => item.parent === node && item.name === sub);
        if (!child) {
          child = { name: sub, parent: node };
          folders.push(child);
          driveOps.push({ op: 'createFolder', folder: sub, root: rootOf(node).name, file: '' });
        }
        return folderApi(child);
      },
      createFile(a, b, c) {
        const fileName = typeof a === 'string' ? a : a.getName();
        driveOps.push({ op: 'createFile', folder: node.name, root: rootOf(node).name, file: fileName });
        if (typeof a === 'string') return makeFile(a, Buffer.from(String(b), 'utf8'), c || 'application/json', null, node);
        return makeFile(fileName, Buffer.from(a.getBytes()), a.getContentType() || 'application/octet-stream', null, node);
      },
    };
  }

  function topFolder(name, create) {
    let node = folders.find(item => !item.parent && item.name === name);
    if (!node && create) {
      node = { name: name, parent: null };
      folders.push(node);
      driveOps.push({ op: 'createFolder', folder: name, root: name, file: '' });
    }
    return node ? folderApi(node) : null;
  }

  function response(code, obj) {
    const text = typeof obj === 'string' ? obj : JSON.stringify(obj == null ? {} : obj);
    return {
      getResponseCode() { return code; },
      getContentText() { return text; },
    };
  }

  function splitDoc(resource) {
    const rel = resource.split('/documents/')[1];
    const parts = rel.split('/');
    const id = parts.pop();
    return { coll: parts.join('/'), id: id };
  }

  function projectOf(resource) {
    return resource.split('/')[1];
  }

  function queryDocs(project, body) {
    const q = body.structuredQuery;
    const coll = q.from[0].collectionId;
    let docs = Object.keys(ensure(project, coll)).map(id => ensure(project, coll)[id]);
    docs = docs.filter(doc => doc.fields && doc.fields.createdAtServer && doc.fields.createdAtServer.timestampValue);
    docs.sort((a, b) => {
      const ta = a.fields.createdAtServer.timestampValue;
      const tb = b.fields.createdAtServer.timestampValue;
      if (ta < tb) return -1;
      if (ta > tb) return 1;
      if (a.name < b.name) return -1;
      if (a.name > b.name) return 1;
      return 0;
    });
    const filter = q.where && q.where.fieldFilter;
    const start = q.startAt;
    docs = docs.filter(doc => {
      const ts = doc.fields.createdAtServer.timestampValue;
      if (filter) {
        const cursor = filter.value.timestampValue;
        if (filter.op === 'GREATER_THAN' && !(ts > cursor)) return false;
        if (filter.op === 'GREATER_THAN_OR_EQUAL' && ts < cursor) return false;
      }
      if (start && start.before === false) {
        const sTs = start.values[0].timestampValue;
        const sName = start.values[1].referenceValue;
        if (ts < sTs) return false;
        if (ts === sTs && !(doc.name > sName)) return false;
      }
      return true;
    });
    return docs.slice(0, q.limit || 300).map(doc => ({ document: doc }));
  }

  function firestore(url, method, body) {
    const match = url.pathname.match(/^\/v1\/projects\/([^/]+)\/databases\/([^/]+)\/documents(.*)$/);
    if (!match) throw new Error('bad firestore url ' + url.pathname);
    const project = decodeURIComponent(match[1]);
    const tail = match[3] || '';
    if (method === 'post' && tail === ':listCollectionIds') {
      const ids = Object.keys(db[project] || {}).filter(coll => Object.keys(db[project][coll]).length);
      return response(200, { collectionIds: ids });
    }
    if (method === 'post' && tail === ':runQuery') return response(200, queryDocs(project, body));
    if (method === 'post' && tail === ':batchWrite') {
      const statuses = [];
      (body.writes || []).forEach(write => {
        const name = write.update.name;
        const loc = splitDoc(name);
        const dest = ensure(projectOf(name), loc.coll);
        const exists = !!dest[loc.id];
        const guard = write.currentDocument && write.currentDocument.exists;
        writeLog.push({ project: projectOf(name), name: name, exists: guard, fields: write.update.fields });
        if (hooks.nextWriteCode) {
          const code = hooks.nextWriteCode;
          hooks.nextWriteCode = 0;
          statuses.push({ code: code, message: 'FAILED' });
          return;
        }
        if (guard === false && exists) {
          statuses.push({ code: 6, message: 'ALREADY_EXISTS' });
          return;
        }
        dest[loc.id] = {
          name: name,
          fields: write.update.fields || {},
          createTime: new RealDate(clock.ms).toISOString(),
          updateTime: new RealDate(clock.ms).toISOString(),
        };
        statuses.push({ code: 0 });
      });
      if (hooks.throwAfterBatchWriteCommit) {
        hooks.throwAfterBatchWriteCommit = false;
        throw new Error('injected write crash');
      }
      hooks.writesDone += 1;
      if (hooks.advanceAfterWrites && hooks.writesDone >= hooks.advanceAfterWrites) {
        hooks.advanceAfterWrites = 0;
        clock.ms += 5 * 60 * 1000;
      }
      return response(200, { status: statuses, writeResults: statuses.map(() => ({ updateTime: 't' })) });
    }
    if (method === 'get' && tail.indexOf('/') === 0) {
      const rel = tail.slice(1);
      const parts = rel.split('/');
      if (parts.length === 1) {
        const coll = decodeURIComponent(parts[0]);
        const all = Object.keys(ensure(project, coll)).sort().map(id => ensure(project, coll)[id]);
        const size = Number(url.searchParams.get('pageSize') || 300);
        const offset = Number(url.searchParams.get('pageToken') || 0);
        const slice = all.slice(offset, offset + size);
        const next = offset + size < all.length ? String(offset + size) : undefined;
        return response(200, { documents: slice, nextPageToken: next });
      }
      const id = decodeURIComponent(parts.pop());
      const coll = parts.map(decodeURIComponent).join('/');
      const doc = (db[project] && db[project][coll] && db[project][coll][id]) || null;
      if (!doc) return response(404, { error: { status: 'NOT_FOUND' } });
      return response(200, doc);
    }
    throw new Error('unhandled firestore ' + method + ' ' + tail);
  }

  function auth(url, method, body) {
    const match = url.pathname.match(/^\/v1\/projects\/([^/]+)\/accounts:(batchGet|batchCreate)$/);
    if (!match) throw new Error('bad auth url ' + url.pathname);
    const project = decodeURIComponent(match[1]);
    const op = match[2];
    if (op === 'batchCreate' && method !== 'post') throw new Error('bad auth url ' + url.pathname);
    if (op === 'batchGet' && method !== 'get' && method !== 'post') throw new Error('bad auth url ' + url.pathname);
    if (!authDb[project]) authDb[project] = [];
    if (op === 'batchGet') {
      if (hooks.throwOnBatchGet) throw new Error('injected auth failure');
      if (hooks.authHttp === 403) return response(403, { error: { message: 'forbidden' } });
      const fromQuery = method === 'get';
      const maxRaw = fromQuery ? url.searchParams.get('maxResults') : body && body.maxResults;
      const tokenRaw = fromQuery ? url.searchParams.get('nextPageToken') : body && body.nextPageToken;
      const max = maxRaw ? Number(maxRaw) : 1000;
      const start = tokenRaw ? Number(tokenRaw) : 0;
      const slice = authDb[project].slice(start, start + max);
      const next = start + max < authDb[project].length ? String(start + max) : undefined;
      return response(200, { users: slice, nextPageToken: next });
    }
    const results = [];
    const errors = [];
    (body.users || []).forEach((row, index) => {
      const sameId = authDb[project].find(user => user.localId === row.localId);
      const sameEmail = authDb[project].find(user => row.email && user.email === row.email && user.localId !== row.localId);
      if (sameId) {
        errors.push({ index: index, message: 'DUPLICATE_LOCAL_ID' });
        return;
      }
      if (sameEmail) {
        errors.push({ index: index, message: 'EMAIL_EXISTS' });
        return;
      }
      authDb[project].push({
        localId: row.localId,
        email: row.email || '',
        emailVerified: row.emailVerified,
        disabled: row.disabled,
        displayName: row.displayName,
      });
      results.push({ localId: row.localId });
    });
    if (hooks.throwAfterAuthCreate) {
      hooks.throwAfterAuthCreate = false;
      throw new Error('injected auth crash');
    }
    return response(200, { users: results, errors: errors });
  }

  function fetch(url, opts) {
    const method = String((opts && opts.method) || 'get').toLowerCase();
    const headers = (opts && opts.headers) || {};
    let body = null;
    if (opts && opts.payload) body = JSON.parse(opts.payload);
    const recorded = { url: url, method: method, headers: headers, body: body };
    fetches.push(recorded);
    watch(body, 'fetch ' + url);
    const parsed = new URL(url);
    if (parsed.hostname === 'firestore.googleapis.com') return firestore(parsed, method, body);
    if (parsed.hostname === 'identitytoolkit.googleapis.com') return auth(parsed, method, body);
    throw new Error('UrlFetch blocked host ' + parsed.hostname);
  }

  const sandbox = {
    console: console,
    ScriptApp: {
      getOAuthToken() { return 'test-oauth-token'; },
      getProjectTriggers() { return triggers.slice(); },
      newTrigger(handler) {
        const spec = { handler: handler };
        const api = {
          timeBased() { return api; },
          after(ms) { spec.kind = 'after'; spec.ms = ms; return api; },
          everyDays(n) { spec.kind = 'everyDays'; spec.days = n; return api; },
          atHour(hour) { spec.hour = hour; return api; },
          everyHours(n) { spec.kind = 'everyHours'; spec.hours = n; return api; },
          create() {
            const id = 't-' + (++triggerSeq);
            const trigger = {
              spec: Object.assign({}, spec),
              getHandlerFunction() { return handler; },
              getUniqueId() { return id; },
            };
            triggers.push(trigger);
            return trigger;
          },
        };
        return api;
      },
      deleteTrigger(trigger) {
        const at = triggers.indexOf(trigger);
        if (at >= 0) triggers.splice(at, 1);
      },
    },
    PropertiesService: {
      getScriptProperties() {
        return {
          getProperty(key) {
            return Object.prototype.hasOwnProperty.call(props, key) ? props[key] : null;
          },
          setProperty(key, value) {
            const text = String(value);
            if (text.length > 9000) throw new Error('property value exceeds 9KB');
            watch(text, 'property ' + key);
            props[key] = text;
          },
          deleteProperty(key) { delete props[key]; },
          getProperties() { return Object.assign({}, props); },
        };
      },
    },
    DriveApp: {
      Access: { PRIVATE: 'PRIVATE', ANYONE: 'ANYONE', ANYONE_WITH_LINK: 'ANYONE_WITH_LINK' },
      getFoldersByName(name) {
        const found = topFolder(name, false);
        return found ? iter([found]) : iter([]);
      },
      createFolder(name) { return topFolder(name, true); },
      getFileById(id) {
        const file = files.find(item => item.getId() === id);
        if (!file) throw new Error('file not found ' + id);
        return file;
      },
    },
    LockService: {
      getScriptLock() {
        return {
          tryLock() {
            if (lockHeldBy !== 0) return false;
            lockHeldBy = 1;
            return true;
          },
          releaseLock() {
            if (lockHeldBy === 1) lockHeldBy = 0;
          },
        };
      },
    },
    Utilities: {
      formatDate: formatDate,
      sleep() {},
      getUuid() { uuidSeq += 1; return 'uuid-' + uuidSeq; },
      newBlob(data, mime, name) { return makeBlob(copyBytes(data), mime, name); },
      base64Encode(data) { return copyBytes(data).toString('base64'); },
      base64Decode(data) { return Array.from(Buffer.from(String(data), 'base64')); },
      gzip(blob, name) {
        const src = blob._buf || Buffer.from(blob.getDataAsString(), 'utf8');
        return makeBlob(zlib.gzipSync(src), 'application/x-gzip', name || blob.getName() + '.gz');
      },
      ungzip(blob) {
        const src = blob._buf || Buffer.from(blob.getBytes());
        return makeBlob(zlib.gunzipSync(src), 'application/json', String(blob.getName()).replace(/\.gz$/, ''));
      },
    },
    MailApp: {
      sendEmail(to, subject, body) {
        watch(subject, 'mail subject');
        watch(body, 'mail body');
        emails.push({ to: to, subject: subject, body: body });
      },
    },
    Logger: { log(message) { const text = String(message); watch(text, 'log'); logs.push(text); } },
    Session: { getEffectiveUser() { return { getEmail: () => ownerEmail }; } },
    UrlFetchApp: { fetch: fetch },
  };

  vm.createContext(sandbox);
  installDate(sandbox, clock);
  vm.runInContext(text, sandbox, { filename: 'docs/backup/Code.gs' });

  return {
    ctx: sandbox,
    clock: clock,
    hash: hash,
    source: text,
    props: props,
    files: files,
    driveOps: driveOps,
    triggers: triggers,
    logs: logs,
    emails: emails,
    fetches: fetches,
    writeLog: writeLog,
    hooks: hooks,
    db: db,
    authDb: authDb,
    sharing: sharing,
    ownerEmail: ownerEmail,
    put: putDoc,
    docName: docName,
    holdLock() { lockHeldBy = 2; },
    releaseLock() { if (lockHeldBy === 2) lockHeldBy = 0; },
    reverseFiles() { files.reverse(); },
    fileByName(name) { return liveFiles().filter(file => file.getName() === name); },
    trashed() { return files.filter(file => file.trashed); },
    addFile(name, content, createdMs) {
      return makeFile(name, Buffer.from(content, 'utf8'), 'application/json', createdMs);
    },
    watch: watch,
  };
}

module.exports = { createHarness, sha256, SOURCE };
