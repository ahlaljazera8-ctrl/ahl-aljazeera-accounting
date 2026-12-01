# Sketch r2: switch accounts:batchGet to GET

Revision of draft PR #125. r1 head is `f95fd88fe9f356592e37cc62d5f024964f392a8e`. This r2 answers the Architect NOTES (sha256 prefix `e3503c14`, suffix `dad9`). No `Code.gs`, test, or `ci.yml` change is in this commit. The fix waits for an Architect APPROVE of this r2. This draft does not merge and does not deploy.

## Why

Identity Toolkit `projects.accounts.batchGet` is GET only. `maxResults` and `nextPageToken` are query parameters and the request body must be empty. `docs/backup/Code.gs` POSTs a JSON body, so the call returns 404. The nightly Firestore gz is still written. No `auth-<date>.json` is written, the sidecar records `auth='failed'`, and `finishBackup_` sends the rosterFailed mail. `[auth probe] fallback` is the same bug. `exportAuthRoster_` uses `users-fallback` only on a 403. Restore is blocked because `assertAuthEmpty_` throws on 404 and the auth file is missing.

## Identity

Re-read on `main` `ae8e82ad375491b05cdf5e545e73ac8bb0018550`. `docs/backup/Code.gs` is 1779 lines. Git blob `37781a6b69891c5852410287aec3cc6b9b2de920`. Content sha256 `0fea71683a467d87bafac18d708630eff422b6481dfe4bcb2652cc1d7a8f9882`, which is the D9-pasted box original and `CODE_SHA` at `tests/emulator/restore-backup.test.js:35`. The tree matches PR #124 head `220601c6`.

## Sites on main

`fetchAny_` is `docs/backup/Code.gs:187-220`. It always sets `contentType: 'application/json'` at `:198` and sets `payload` only when the argument is non-null at `:200`. The four-attempt loop is `:201-219` (`attempt` from 0 through 3; 429 or a code of 500 or more sleeps and retries; otherwise it returns `{ code, text, json }`; after four failures it throws `Retries exhausted`). `:220` closes the function. `fetchJson_` starts at `:222`.

Four POST calls, three functions. `batchWrite_` at `:1328` and `authBatchCreate_` at `:1358` stay POST with a payload, `contentType`, and the retry. `readPhotoDoc_` at `:596` and `getDoc_` at `:1171` stay `fetchAny_(url, 'get')` with today's options.

1. `listAuthUsers_` `docs/backup/Code.gs:826-843`. Fetch at `:833`.

Before (`:831-833`):

```javascript
var body = { maxResults: 1000 };
if (token) body.nextPageToken = token;
var res = fetchAny_(root + '/accounts:batchGet', 'post', body);
```

After:

```javascript
var query = { maxResults: 1000 };
if (token) query.nextPageToken = token;
var res = batchGetAccounts_(root, query);
```

`:834` still returns `{ forbidden: true, users: [] }` on 403. `:835` still throws `HTTP ` plus the code on any other non-200. `:836-841` still appends `json.users` and loops while `json.nextPageToken` is set. `exportAuthRoster_` `:845-853` still writes `users-fallback` only when `listed.forbidden` is true (`:848-850`), and `batchGet` otherwise (`:852-853`).

2. `probeAuth_` `docs/backup/Code.gs:893-908`. Fetches at `:895` and `:901`.

Before:

```javascript
var url = sourceAuthRoot_() + '/accounts:batchGet';
var res = fetchAny_(url, 'post', { maxResults: 1 });
// ...
var again = fetchAny_(url, 'post', { maxResults: 1 }, { 'X-Goog-User-Project': CONFIG.projectId });
```

After (the local `url` at `:894` goes away; nothing else reads it):

```javascript
var res = batchGetAccounts_(sourceAuthRoot_(), { maxResults: 1 });
// ...
var again = batchGetAccounts_(sourceAuthRoot_(), { maxResults: 1 }, { 'X-Goog-User-Project': CONFIG.projectId });
```

`:896-899` still logs `[auth probe] direct` on 200. `:900-906` still retries once with that header only on 403, and logs `[auth probe] user-project` when the retry is 200. `:907` still logs `[auth probe] fallback` otherwise. The retry is also GET, and it also goes through `fetchResponse_`. The decision of when to retry and what to log stays in `probeAuth_`.

3. `assertAuthEmpty_` `docs/backup/Code.gs:1293-1298`. Fetch at `:1294`. Called from `assertTargetEmpty_` at `:1308`.

Before:

```javascript
var res = fetchAny_(targetAuthRoot_(ct) + '/accounts:batchGet', 'post', { maxResults: 1 });
```

After:

```javascript
var res = batchGetAccounts_(targetAuthRoot_(ct), { maxResults: 1 });
```

`:1295` still throws `target not empty or unreachable` on any code other than 200, including 403 and 404. `:1296-1297` still throws `target not empty` when `users.length` is non-zero. The auth-phase read of `auth-<date>.json` stays at `:1560-1564`.

`finishBackup_` `:461-475` still catches a roster throw, logs it, mails `rosterFailed` (`:473`), and sets `auth = 'failed'` (`:474`). That path is unchanged.

## Shared helper

`function fetchResponse_(url, opts)` is the loop now at `docs/backup/Code.gs:201-219`, moved unchanged. It calls `UrlFetchApp.fetch`. It retries up to four attempts on 429 or a code of 500 or more. It returns `{ code: number, text: string, json: object | null }`.

`fetchAny_` still builds today's options (`contentType` always `application/json`, `payload` only when non-null, bearer header, `muteHttpExceptions: true`) and returns `fetchResponse_(url, opts)`. `readPhotoDoc_` and `getDoc_` keep that path.

`function batchGetAccounts_(root, query, extraHeaders)` sits immediately after `fetchAny_`.

- `root`: string. `sourceAuthRoot_()` (`:113-115`) or `targetAuthRoot_(ct)` (`:178-181`). No query and no trailing slash.
- `query`: `{ maxResults: number, nextPageToken?: string }`.
- `extraHeaders`: optional object of string to string. Same key merge as `fetchAny_` `:189-193`.
- returns the same object `fetchResponse_` returns.

The helper builds the URL and the options, then returns `fetchResponse_(url, opts)`. It does not call `UrlFetchApp.fetch` itself. `listAuthUsers_`, `probeAuth_` (including the 403 retry at `:901`), and `assertAuthEmpty_` keep the four-attempt retry.

URL: `root + '/accounts:batchGet?maxResults=' + encodeURIComponent(String(query.maxResults))`. When `query.nextPageToken` is a non-empty string, append `'&nextPageToken=' + encodeURIComponent(query.nextPageToken)`. `maxResults` is first. `encodeURIComponent('p+2/x')` is `p%2B2%2Fx`. `tenantId` is not sent. The current calls do not send it.

Options passed to `fetchResponse_`: `{ method: 'get', headers: { Authorization: 'Bearer ' + ScriptApp.getOAuthToken(), ...extraHeaders }, muteHttpExceptions: true }`. No `payload` key. No `contentType` key. No `Content-Type` header.

403 handling stays in the three callers, unchanged.

Rejected shape: omit `contentType` inside `fetchAny_` whenever `payload` is null, and inline the query string at the four calls. That drops `contentType` on the two existing GETs. They stay as they are.

## Test

File: `tests/backup-script.test.js`. It already loads `docs/backup/Code.gs` through `createHarness()` in `tests/helpers/apps-script-vm.js`, which stubs `UrlFetchApp.fetch`. The closest existing pattern is `T-R15`, which starts at `tests/backup-script.test.js:652`. `T-R19` is already the seed test at `:930`. The new test is `T-R20 batchGet is GET with query params and no payload`.

`T-R20` replaces `h.ctx.UrlFetchApp.fetch` with its own stub. Harness `auth()` at `tests/helpers/apps-script-vm.js:380-393` requires POST at `:382` and reads `maxResults` and `nextPageToken` from the JSON body at `:389-390`, so it cannot see a missing payload. The stub records `{ url, opts }` and answers JSON.

It calls three sites:

- `h.ctx.listAuthUsers_()`. First response `{ users: [{ localId: 'u1', email: 'a@example.invalid' }], nextPageToken: 'p+2/x' }`, second `{ users: [{ localId: 'u2', email: 'b@example.invalid' }] }`. Asserts two calls. Both have `opts.method === 'get'`, `opts.payload` absent, `opts.contentType` absent, no `Content-Type` header, `opts.muteHttpExceptions === true`, and `headers.Authorization === 'Bearer test-oauth-token'`. The first URL search is `maxResults=1000` and has no `nextPageToken`. The second URL contains `nextPageToken=p%2B2%2Fx`. The returned users are both rows.
- `h.ctx.probeAuth_()` with 200: one GET `maxResults=1`, the same no-payload rules, and the log `[auth probe] direct`. Then a fresh stub: first response 403, second 200. The second call is GET `maxResults=1` with header `X-Goog-User-Project` equal to `CONFIG.projectId`, and the log is `[auth probe] user-project`.
- `h.ctx.assertAuthEmpty_(h.ctx.checkedTarget_('demo-backup-restore'))` with 200 and `users: []`. One GET `maxResults=1`, the same no-payload rules, and the function returns. A 200 with one user still throws `target not empty`.

How it fails on the current POST code: the script still returns. The first assertion `opts.method === 'get'` fails because the recorded method is `post`. The URL has no `?`. `opts.payload` is the JSON string `{"maxResults":1000}` or `{"maxResults":1000,"nextPageToken":"p+2/x"}`. `opts.contentType` is `application/json`.

The harness has to accept GET or `dailyBackup`, `setupAfterPaste`, and restore throw `bad auth url` after the production change. `auth()` accepts GET `batchGet` and reads `maxResults` and `nextPageToken` from `url.searchParams`. `batchCreate` stays POST-only. POST `batchGet` stays accepted, so the unit fake is not a second wire assertion. `T-R20` and the emulator path below are the method gates.

`T-R15` re-read on main: `:663` is `assert.equal(probe.length, 1)`. `:664` is `assert.equal(probe[0].body.maxResults, 1)`. `:665` is the second `h.ctx.setupAfterPaste()`. The NOTES said the `maxResults` assertion was at `:663` and that `:664` was the second `setupAfterPaste()`. This re-read of `origin/main` does not match that pair. The line the fix edits is `:664`. After the GET, the harness records `body` only from `opts.payload` (`apps-script-vm.js:427-429`), so `body` is null and `:664` throws. Change `:664` to `probe[0].method === 'get'`, `probe[0].body === null`, and `new URL(probe[0].url).searchParams.get('maxResults') === '1'`. `:663` and `:665` stay.

`tests/emulator/restore-backup.test.js:35` `CODE_SHA` is the sha256 of `Code.gs`. Any byte change fails `:78` and `:278`. The fix commit sets it to the new sha256. The value is not known until the bytes exist. Moving the pin with a reverted POST script would not catch the method, so the rewrite below is removed as well.

## Emulator rewrite

Remove the POST-to-GET rewrite at `tests/emulator/restore-backup.test.js:217-226` (the `if` that parses a POST body into `search`, forces `method = 'GET'`, and clears `payload`). The NOTES named `tests/restore-backup.test.js`; the file on main is `tests/emulator/restore-backup.test.js`.

Keep `let search = parsed.search` at `:216` and the destination build at `:227-228`, so a GET query string is forwarded as the script sent it. A POST `batchGet` is not rewritten: it is sent as POST, the emulator does not implement that method, and the emulator job fails. Update the comment at `:207-209` to:

```javascript
// The emulator serves accounts:batchGet as GET. Code.gs GETs.
// A POST is not rewritten. Every other call keeps the script's method.
// A non-local host is refused.
```

The host refusal at `:229-235` stays.

## CI

Re-read of `.github/workflows/ci.yml` on main. The floors are already the #124 counts, not the older minima.

- Ledger floor is `:74`: `"$pass" -lt 853`. The ledger `node --test` list is `:68` and already includes `tests/backup-script.test.js`.
- Browser floor is `:120`: `"$pass" -lt 319`.
- Emulator floor is `:217`: `"$pass" -lt 361`. The emulator list is `:210` and already includes `tests/emulator/restore-backup.test.js`.

r1 cited 88 / 73 / 351 and said `ci.yml` is not edited. That was wrong.

This r2 commit adds no test, so its CI should stay 853 / 319 / 361. The placeholder run on `f95fd88` was that count (run `46633677486`).

The fix commit adds one ledger test (`T-R20`) in a file the ledger job already runs. Expected counts: ledger 854, browser 319, emulator 361, all fail 0. The fix commit edits `ci.yml` in one place: `:74` changes from `$pass -lt 853` to `$pass -lt 854`. Browser `:120` stays 319. Emulator `:217` stays 361. Those two floors are not raised and not lowered. No fifth job. `package.json` `"test"` has no floor and is not edited.

## Paste after merge

Merging this git PR does not paste the script. A later paste is a separate step, and it waits for its own go from Ameer. The compare is the one in `docs/backup/VERIFY.md` and `docs/backup/README.md`.

1. Compare the live Apps Script against the box original first. Copy the whole live `Code.gs` and the whole live `appsscript.json`. Normalise CRLF, a leading BOM, and the trailing newline, record the raw sha256 and the normalised sha256, and run `diff -u` on the normalised texts. The box original in this repo today is content sha256 `0fea71683a467d87bafac18d708630eff422b6481dfe4bcb2652cc1d7a8f9882`. Record whatever is actually live at paste time. If the live script differs from that box original, stop and show the diff before any paste.
2. Ameer's paste go must name the new `Code.gs` content sha256. That hash is unknown until the fix bytes exist. Do not reuse `0fea7168`.
3. The OAuth scopes and the manifest stay unchanged. `docs/backup/appsscript.json` is not edited: `timeZone` `Asia/Baghdad`, `exceptionLogging` `STACKDRIVER`, `runtimeVersion` `V8`, and the same seven `oauthScopes`, including `identitytoolkit`. The deployed manifest sha is not stored in this repo (`VERIFY.md` says so). Record it in the compare. Any manifest or scope change needs its own approval. This plan has none.
4. No `firestore.rules`, `storage.rules`, or firebase deploy is tied to that paste.
5. No clasp push and no Apps Script write without that go naming the new content sha256.

## Inventory

The fix commit appends a short section to `docs/PSTACK_INVENTORY.md` after the receipt-photo S4 section, which ends at line 417. It does not rewrite the older backup sections. The new section is `## Auth roster batchGet GET` and says: `docs/backup/Code.gs` calls `accounts:batchGet` with GET through `batchGetAccounts_`, which returns `fetchResponse_`; there is no `public/` change and no service-worker bump; `scriptVersion` stays `bg-r1+receipts-1`; nothing is pasted until the paste go above names the new content sha256; `firestore.rules` and `storage.rules` are not edited; nothing is deployed. `arena` stays banned. Do not merge. Do not deploy.

## Fix commit

After an APPROVE of this r2, one commit on this branch:

- `docs/backup/Code.gs` — `fetchResponse_`, `batchGetAccounts_` returning `fetchResponse_`, and the four call sites.
- `tests/backup-script.test.js` — `T-R20`, and the `T-R15` assertion at `:664`.
- `tests/helpers/apps-script-vm.js` — GET `batchGet` reads the query string. POST `batchGet` stays accepted.
- `tests/emulator/restore-backup.test.js` — new `CODE_SHA`, delete the rewrite at `:217-226`, and the comment at `:207-209`.
- `.github/workflows/ci.yml` — ledger floor `:74` from 853 to 854 only.
- `docs/PSTACK_INVENTORY.md` — the short section above.

`docs/plans/backup-batchget-get-sketch.md` stays. r1 said the fix commit would delete the placeholder. This file is now the r2 sketch, so the fix commit does not delete it.

Not in the fix commit: `firestore.rules`, `storage.rules`, CSV files, `.cursor/rules`, `public/`, `public/sw.js`, `docs/backup/appsscript.json`, `package.json`. No new Arabic string. No clasp, no Apps Script push, no firebase deploy, no merge.

## This commit

Docs only. Parent must be `f95fd88fe9f356592e37cc62d5f024964f392a8e`. Expected CI stays 853 / 319 / 361 because no test was added. All four jobs run.

## Deviation

- r1's floor citations (88 / 73 / 351) and "ci.yml is not edited" are withdrawn. The ledger floor rises 853 to 854.
- The emulator POST rewrite is removed. r1 left it in place.
- The paste step is added. r1 stopped at "no clasp on this git PR".
- `batchGetAccounts_` returns `fetchResponse_`. r1 moved the loop and did not say the helper uses it.
- `docs/PSTACK_INVENTORY.md` is in the fix-commit list.
- The `maxResults` assertion the fix edits is `:664`, from a re-read of main. The NOTES placed it at `:663`.
- No balance, advance, ledger rule, or export-rule question. The accounting advisor was not asked.
- Arena was not run.
