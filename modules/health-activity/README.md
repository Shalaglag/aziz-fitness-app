# Activity for ChatGPT (modules/health-activity)

Opt-in sync of the day's activity from Samsung Health (through Android Health Connect) to the person's own Mizan
account, so the Mizan plugin in ChatGPT can answer with real numbers (Aziz, Dec 8 2026). The plugin's tools are in
`worker/src/activity.js`; the whole picture is in `docs/CHATGPT.md`.

## Off unless all three are true (per account)
1. **Offered:** the Mizan service says so for this account (`features.activity` on `GET /v1/link/status`, owner
   account only; `ACTIVITY_TOOLS = "off"` in `worker/wrangler.toml` withdraws it). Cached in localStorage
   `mizan-activity-flag`, re-checked once a day. Without it `html()` is `""`: no card, no read, no prompt.
2. **Switched on:** Settings › Account and sync › Activity for ChatGPT › Switch on (consent, `prefs/activity.enabled`).
3. **Allowed:** the person ticks data types on Health Connect's own sheet. Any subset works.

## What is read (read-only) and where it goes
| Health Connect | Field in `activity/{date}` | Notes |
|---|---|---|
| Steps, Distance, Active calories, Total calories, Exercise duration | `steps`, `distanceM`, `activeKcal`, `totalKcal`, `exerciseMin` | Health Connect's daily aggregate, which merges phone + watch + apps by its priority list: nothing is counted twice |
| Exercise sessions | `sessions:[{s,e,min,type,o}]` | the same workout from two apps is kept once (the longer) |
| Heart rate, Resting heart rate | `hrAvg`, `hrMin`, `hrMax`, `restHr` | daily aggregate |
| Sleep | `sleepH` | same rule as health-connect-body (night counts for the day it ended) |
| Weight | `hcKg` | a note only: weigh-ins stay in `weights/{date}`; nothing typed is replaced or duplicated |
| Body fat | `bodyFatPct` | the day's last reading |

Also `src:{metric:[app package]}` (original source), `at` (sync time), `via` ("app" or "background"). A metric with
no reading is **absent, never 0**. `prefs/activity = {enabled, consentAt, lastSyncAt, lastVia, lastError, granted, from, background}`.

## When
- On open / resume, at most every 15 min: re-reads 3 days and writes only days that changed. First sync: 90 days
  (30 when Health Connect refuses older history).
- Optional **"Keep it fresh when Mizan is closed"**: asks for Health Connect's background (and older history)
  permission, then WorkManager runs `ActivitySyncWorker` about every 6 h (network + battery not low): today and
  yesterday, one Firestore commit. The sign-in it needs lives in app-private storage, left out of backups, and is
  forgotten on Switch off, Delete, sign-out or account change.
- Switch off stops reading; **Delete synced activity** (two taps) removes every `activity/*` doc.

## Files
- `health-activity.js` (`HealthActivity.create`, pure `buildDocs`, `dedupeSessions`), `health-activity.test.js`.
- `android/HealthActivityPlugin.kt` (plugin `HealthActivity`: `status`, `requestAccess({set})`, `read`, `setBackground`,
  `backgroundStatus`) and `android/ActivitySyncWorker.kt`; compiled copies sit next to `MainActivity` (the test checks).
- Shell: `hAct` (created only when the plugin exists), fold `hact` on the Account page, actions `hact*`.

Tests: `node --test modules/health-activity/health-activity.test.js`, `worker/test/activity.test.js`, and
"Activity for ChatGPT" in `tests/app-phone.test.js` (accounts without the feature, offered, switched on, deleted).
Not yet checked on a real phone.
