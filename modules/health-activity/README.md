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

## One main app (Dec 8 2026)

Health Connect's merged daily aggregate can take each metric from a different app. On Aziz's phone Dec 7 it gave
steps from Samsung Health, distance and active calories from the phone's own records and total calories from
Fitbit, which matches no app. So the native reader reads every metric once per app as well
(`by:{steps|distanceM|activeKcal|totalKcal|exerciseMin:{app id:value}}`) and the day's numbers are taken from one
app, `main`:

- `prefs/activity.source`: `auto` (default: Samsung Health when it shares steps, else the app with steps on most
  days), an app id, or `merged` (Health Connect's mix, the old behaviour). `mainSource` = the app in use.
- A metric the main app does not share is `null` (which also clears an older mixed value); nothing is borrowed.
- `HealthActivity.setSource(v)` saves the choice and re-reads the history. The card shows "Numbers come from"
  with one chip per app seen, and names what the main app does not share.
- Samsung Health's "active time" has no Health Connect type and cannot be read.
- Resting calories = total minus active of the same app (worked out in the Worker, not stored).
