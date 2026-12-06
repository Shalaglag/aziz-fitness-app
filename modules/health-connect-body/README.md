# Sleep and weight from Health Connect (modules/health-connect-body)

Fills "Hours slept last night" and the morning weigh-in from Samsung Health (or any app that writes to Android
Health Connect). Aziz picked the sleep part on Dec 6 2026; he types his weight, so the weight half has no prompt on
Today and only runs for someone who allows Weight on the Health Connect sheet.

- Read only, opt-in: nothing is asked until the person taps "Fill this in from Samsung Health" (Today › Check-in) or
  Allow access (Settings › Health Connect). Permissions `READ_SLEEP`, `READ_WEIGHT`; either can be allowed alone.
- Sleep: the night counts for the day it ended on; awake stages are left out; one app's split night and naps are
  added, two apps recording the same night are not (the bigger one wins). Written as `days/{date}.sleep` (hours, one
  decimal) + `sleepSrc: {source:"health-connect", at, origin}`.
- Weight: first reading of the day → `weights/{date} = {date, kg, source:"health-connect", origin, at}`.
- The person's own numbers win: typed sleep (`sleepSrc.source "manual"`, or sleep with no `sleepSrc`) and typed
  weigh-ins are never replaced; a synced weigh-in they remove stays removed (localStorage `aziz-hc-body`.removed).
- Syncs on open / resume (once a minute at most), last 14 days. Foreground only, like steps.

Native: `readSleep`, `readWeight`, `hasBodyAccess`, `requestBodyAccess` in the shared
`modules/health-connect/android/HealthConnectPlugin.kt`. API: `HealthConnectBody.create({plugin, getDay, getWeight,
put, storage})` → `autoSync()`, `syncNow()`, `requestAccess()`, `dismissWeight(date)`, `restoreWeight(date)`,
`sleepNote(day)`, `weightNote(w)`, `guideHTML()`; pure `sleepByDay`, `weightByDay`, `applySleep`, `applyWeight`.

Tests: `node --test modules/health-connect-body/health-connect-body.test.js` and the "sleep and weight fill in" case
in `tests/app-phone.test.js`. Not yet checked on a real phone.
