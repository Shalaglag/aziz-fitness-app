# Weigh-in reminders (modules/weigh-in-remind)

Optional "Log your weight." notification for the Mizan Android app, answered with Android direct reply without
opening Mizan. Aziz's spec, Dec 3 2026.

- **Off by default** for new and existing users. While it is off the app makes no native call at all: nothing is
  scheduled, no notification permission is asked and no onboarding mentions it. The switch is in Settings › Reminders.
- Turning it on asks for the notification permission (Android 13+) at that moment, then schedules the next reminder.
  Refused permission keeps it off. Turning it off cancels the alarm and clears a showing reminder.
- Days (any of Mon–Sun, "Every day"), a local time, and the unit you type (kg / lb; default = the logger's default
  unit). Suggested schedule: Monday and Thursday at 8:30 a.m. (also the values it starts with).
- **Log weight** → type `93.5` (also `93,5`, `206 lb`) → send. The phone validates (kg 30–250, lb 66–551, one or two
  decimals). Invalid: the notification asks again. Valid: the entry is stored with `commit()`, and only after that
  succeeds the notification says **Weight saved** with **Undo** (for 10 minutes). The number never appears in a
  notification, so it never shows on the lock screen.
- Tapping the reminder itself (not **Log weight**) opens Mizan on Today with the weight box focused
  (`takeOpen()`, ctx `openWeight`). The reminder's text says to pull it down and tap **Log weight** to type in place.
- Duplicates: one entry per reminder (a second send of the same reminder is ignored); the same number twice within
  2 minutes is one weigh-in; the day's reminder is skipped when today's weigh-in is already in the log.
- The weight log is `weights/{date}` = `{date, kg}` (kg; lb is converted). Entries saved while Mizan is closed are
  replayed into it on start, on resume, or at once when the app is alive; replay is idempotent (state per entry id in
  localStorage `mizan-weighin-applied`). Undo after replay restores the day's earlier weigh-in (or removes it), but
  never overwrites a weight typed in the app afterwards.
- Reboot, app update, time or time-zone change: `WeighInBootReceiver` re-arms, only when it is on.

Settings are per phone (localStorage `mizan-weighin-remind`, mirrored in SharedPreferences `weigh_in` for the alarm).
On the web, in Claude and on iPhone the card only explains the feature (no plugin there).

## API (`WeighInRemind`)
`settings()`, `save(s)`, `parseWeight(text, unit)`, `nextFire(s, now)`, `applyEntries(entries, weights, state, io)`,
`html()`, `css`, `init(ctx)`, `onRender()`, `sync()`, `handle(el)`, `_setPlugin(fake)` (tests).
ctx: `{weights, put, remove, toast, render, today, ready, defaultUnit}`.

Native plugin `WeighIn` (`android/WeighInPlugin.kt`, logic in `android/WeighIn.kt`, receivers in
`android/WeighInReceiver.kt`; copies in `android/app/src/main/java/com/azizfitness/app`, checked by the test):
`configure({on, days, hour, minute, unit})`, `requestNotify()`, `take()`, `forget({ids})`, `setLogged({date})`,
event `changed`. Channel `weigh_in_v1` ("Weigh-in reminders"), notification id 7101.

Not the same as the Guide's "Phone calendar reminders" (modules/calendar-reminders), which exports an .ics file.

Tests: `node --test modules/weigh-in-remind/weigh-in-remind.test.js` and the "weigh-in reminders" case in
`tests/app-phone.test.js`.
