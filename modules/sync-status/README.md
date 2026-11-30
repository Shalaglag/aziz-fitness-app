# SyncStatus: Sync & backup sheet

Aziz, Nov 30 2026 (polish item F1): a compact screen for "is my data safe?". It reads what the app already
keeps and never writes data itself.

- Where: tap the header sync line or the "N changes not saved yet" badge, or Settings › Account and sync ›
  **Sync & backup status**. A `role="dialog"` sheet with a Close button (Android back closes it).
- Shows: Cloud (signed in as, online/offline, **last confirmed by the cloud**), **saved on this phone, not yet
  confirmed** (count per type), **failed last try** (item + plain reason), **last backup file**
  (`DataIO.backupStatus(prefs.main)`), and **Retry now** / Download backup / Sign in.
- Saved on the phone vs confirmed in the cloud: anything still in the shell outbox (`aziz-cut-pending`,
  modules/pending-writes) or the logger's finished-workout journal (`lb_unsaved`) / failed save list is on the
  phone only. "Last confirmed" is stamped (localStorage `aziz-cut-lastConfirmed`) when the db acknowledges an
  outbox write (`onSuccess`), a logger save (`lb:saved` event), or a snapshot arrives from the server
  (`metadata.fromCache === false`).
- Retry: `outbox.retryAll()` + `WorkoutLogger.retrySaves()`; waits at most 10 s (offline, Firestore keeps
  writes pending instead of failing) and then reports what was confirmed and what is still on the phone.

## API
```js
const t = SyncStatus.tracker({ storage, now?, every? });  // t.confirmed(at?), t.lastConfirmed()
const s = SyncStatus.summarize({ mode, email, online, outbox, logger, lastConfirmed, backup, now });
//   s.state: ok | sending | offline | failed | local; s.headline, s.waiting, s.failed, s.groups, s.failedItems, s.canRetry
SyncStatus.sheetHTML(s, { busy, result, canSignIn });
SyncStatus.retryMessage(before, after, { timedOut });
SyncStatus.plainError(err); SyncStatus.css
```
`logger` is `WorkoutLogger.saveStatus()`: `{ inflight, failed:[{path,err,at}], journal:[{id,name,end}] }`.

Tests: `node --test modules/sync-status/sync-status.test.js`; whole-app check "Sync & backup sheet" in
`tests/app-phone.test.js` (a throwaway in-memory db, no real data).
