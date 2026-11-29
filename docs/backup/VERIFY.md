# Checking the deployed script

Ameer copies the files himself. This check does not sign in, and it does not read a backup.

## Compare

1. Ameer opens the backup project in the Apps Script editor and copies the whole `Code.gs` and the whole `appsscript.json`.
2. Normalise each side: turn CRLF into LF, strip a leading BOM, and leave exactly one trailing newline.
3. Record the raw sha256 and the normalised sha256.
4. Always run `diff -u` on the normalised texts, including when the hashes match.

```sh
python3 - <<'PY'
import pathlib, hashlib
def norm(path):
    text = pathlib.Path(path).read_bytes().replace(b"\r\n", b"\n").replace(b"\r", b"\n")
    if text.startswith(b"\xef\xbb\xbf"):
        text = text[3:]
    return text.rstrip(b"\n") + b"\n"
pairs = [("deployed-Code.gs", "docs/backup/Code.gs"), ("deployed-appsscript.json", "docs/backup/appsscript.json")]
for left, right in pairs:
    a, b = norm(left), norm(right)
    pathlib.Path(left + ".norm").write_bytes(a)
    pathlib.Path(right + ".norm").write_bytes(b)
    print(hashlib.sha256(a).hexdigest(), left)
    print(hashlib.sha256(b).hexdigest(), right)
PY
diff -u deployed-Code.gs.norm docs/backup/Code.gs.norm
diff -u deployed-appsscript.json.norm docs/backup/appsscript.json.norm
```

If the deployed `Code.gs` differs from the copy this folder started from, stop and show the diff before replacing the repo file.

The deployed `appsscript.json` hash is not stored in this repo. Compare it to `docs/backup/appsscript.json` before a paste. This manifest is the scopes the script calls. It is not a claim that it byte-matches the deployed file.

## Marker

After the paste, and after `setupAfterPaste()` has printed «الإعداد خلص», EA reads only the newest `backup-YYYY-MM-DD.meta.json`. EA does not open the `.json.gz`.

Check all of these:

1. `date` is today's date in Baghdad.
2. `scriptVersion` is `bg-r1+receipts-1`.
3. `excluded` contains `receiptPhotos`.
4. `counts` has no `receiptPhotos` key.
5. `photoBackup` has `pending` and `cursorDate` only.
6. `auth` is `ok` or `users-fallback`. `failed` does not block the books' backup. Run «أمر الإعداد» again and accept the permissions.

Photos must not start while the live marker is only `bg-r1`. That marker excludes `receiptPhotos` and does not copy the JPEGs. This paste is the one that adds the copy. A later paste repeats this compare and the marker check.

`photoBudgetPerDay` is 150 MiB of JPEG bytes per quota day. That figure is a cap chosen in the receipt-photo plan, not an official Apps Script quota. The official quotas page lists no daily UrlFetch bandwidth cap.
