# Weekly summary notification (modules/weekly-summary)

One notification a week (default Saturday 9:00): change in the weekly average weight, workouts done, days of food
logged with the average kcal. Aziz picked it Dec 6 2026. Off by default; switch, day and time in Settings › Reminders.

- No native code: Capacitor `LocalNotifications`, one pending notification (id 7201, channel `weekly_summary_v1`),
  replaced whenever the text or time changes (app start, app going to the background, settings change).
- The text is as fresh as the last time Mizan was open. The weight itself is never in it (lock screen), only the change.
- Turning it on asks for the notification permission at that moment; refused keeps it off. Off cancels the pending one.
- Tapping it opens Progress.

Settings per phone: localStorage `mizan-weekly-summary` = `{on, day, time}`.
API: `settings()`, `save(s)`, `build(docs, today)`, `nextFire(s, now)`, `sync(force)`, `html()`, `handle(el)`,
`init(ctx)`, `_setPlugin(fake)`. Tests: `node --test modules/weekly-summary/weekly-summary.test.js`.
