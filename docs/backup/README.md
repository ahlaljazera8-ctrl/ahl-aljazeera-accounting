# Backup script

Ameer pastes `Code.gs` into his own Apps Script project. This folder does not deploy, and it does not push the script.

`scriptVersion` is `bg-r1`, defined once in `Code.gs`.

## Paste

1. Compare the deployed `Code.gs` and `appsscript.json` with this folder. The steps are in `VERIFY.md`.
2. Replace the script with the whole `Code.gs` from `main`, named by its sha256.
3. Run `setupAfterPaste()` from the editor and accept the permission prompt.

The paste is not finished until that run has completed after the prompt was accepted and it prints:

```text
الإعداد خلص
```

`setupAfterPaste()` does not run a backup. The 03:00 run writes the first `backup-YYYY-MM-DD.meta.json`.

`appsscript.json` here lists the scopes this script calls, including `identitytoolkit`. The deployed manifest's bytes are not in this repo. Compare that file before pasting it.

## What the daily file covers

The seed list is the 15 top-level collections at v88:

`ledgerEntries`, `projects`, `users`, `projectFinance`, `subcontracts`, `subcontractTerms`, `subcontractAmendments`, `foremen`, `foremanMoves`, `parties`, `agreements`, `accountTxns`, `advanceCaps`, `statementApprovals`, `laborReviews`.

`advanceCaps` stays on the daily file. `laborReviews` is also in the 6-hour incremental. `receiptPhotos` is excluded from discovery, the daily file, the incremental files, the diff, and every restore list. The sidecar `counts` has no `receiptPhotos` key.

This version does not copy receipt photos. The receipt-photo paste uses `scriptVersion` `bg-r1+receipts-1`. `bg-r1` keeps photos out of the daily file. It does not back them up.

## Live project

The script refuses every Firestore or Auth write whose target is `ahl-aljazeera-accounting`. Restore and overwrite run only into a checked, empty, separate project. `dryRunRestoreDiff` may read the live project. It does not write.

## If live data is lost before a live-repair plan exists

1. Stop entering new data. «وقفوا إدخال أي بيانات جديدة.»
2. Don't sign any phone out. «لا أحد يطلع من التطبيق بأي تلفون.»
3. Drill-restore into a separate empty project and check the counts.
4. Ask EA. «كلّم EA.»

## Passwords

The script never creates, logs, or emails a password. Do not pass `sendPasswordResets: true` on a drill. That would email real people reset links for a demo project.

A temporary password belongs to the later live-repair plan. EA's condition: a temporary password is never written in any chat. It is saved only in a box file with mode `600` (directory `700`), and Ameer gets only the file path.

Anything a manual run prints stays in the Apps Script Executions history.

## Rotation

Rotation trashes copies with `setTrashed(true)`. Drive keeps a trashed file for 30 days. Nothing is purged. The `backup-*-01` monthly rule is unchanged. Rotation touches only copies in `AhlAlJazeera-Backups`.

## Read budget

`dayTotalCapPerDay` counts this script's reads. Phones' own pulls are not in that counter. An owner's fresh sign-in costs about as many reads as the document count, and that cost is outside this counter. "Leaves 10,000 for the phones" is only the script's share of the 50,000 quota.

When the daily full has already passed the cap, the 09:00 incremental stops. The 15:00 and 21:00 incrementals have already run, so the gap for new rows is about 12 hours. The daily full still runs. Above 35,000 script reads, one warning mail goes out.

## Messages Ameer reads

1. «مجلد النسخ الاحتياطي صاير مشارك ويا ناس ثانيين، فما حفظنا قائمة حسابات الدخول. رجّع المجلد خاص بيك بس.»
2. «النسخة الإضافية اللي كل 6 ساعات وقفت اليوم لأن القراءات وصلت الحد. النسخة اليومية شغالة وما ضاع شي، ترجع تكمل وحدها.»
3. «تنبيه: قراءات اليوم صارت أكثر من 35000 من أصل 50000. النسخ شغال، بس لازم نسوي خطة نخلي النسخة الكاملة أسبوعية.»
4. «مرفوض: هذا البرنامج ما يكتب ولا يرجّع أي شي على البيانات الحقيقية. استعمل مشروع تجريبي فارغ.»
5. «مرفوض: اسم المشروع مو صحيح.» / «مرفوض: المشروع اللي اخترته بيه بيانات. الإرجاع يصير بس على مشروع فارغ.»
6. «أكو شغلة نسخ ثانية شغالة هسه، جرّب بعد شوية.»
7. «النسخة اليومية انحفظت، بس قائمة حسابات الدخول ما انحفظت. شغّل أمر الإعداد مرة وحدة ووافق على الصلاحيات.»
8. «الإعداد خلص.»
