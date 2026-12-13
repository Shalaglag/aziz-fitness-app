# Nudges (modules/daily-nudges)

Opt-in reminders that ring only when something is missing (Aziz, Dec 13 2026, idea 1). Settings › Reminders › Nudges.

- **Meals**: Breakfast / Meal 1 / Meal 2, each with its own time (default Meal 1 15:00, Meal 2 21:30, no Breakfast). Rings if no *eaten* row in that slot by then. Button **Same as yesterday** logs yesterday's eaten rows for that slot (shell `dnSame`, waits for the data to load on a cold start); tapping the notification opens Food on that day.
- **Workout**: 90 min after the training time (`ddTrainTime`, from the calendar reminders settings) if no workout was logged or started that day.
- **Supplements running low**: 10:00, the `SuppDrinks.lowText` line (7 or fewer servings left).
- **Water pace** (Dec 13 round 2): at `waterAt` (default 15:00) if today's fluids are under half the goal (3.5 L training day, 3 L rest/Friday; shell `waterGoal`/`waterNow`).
- **Supplement times**: one nudge per supplement at its planned time (`SuppDrinks.suppStatus`), skipped once taken or skipped. Buttons **Took it** / **Skip** (action type `mizan_supp`, shell `suppAction` → `SuppDrinks.takeSupp`/`skipSupp`).
- **Bedtime**: off by default. 30 min before "bed by" = tomorrow's wake-up time minus the sleep target (default 07:00, 8 h).
- Capacitor LocalNotifications only, ids 7300–7339, channel `daily_nudges_v1`, action types `mizan_meal`, `mizan_supp`. The next 3 days are scheduled and rebuilt on every render (only when the list changed) and when Mizan goes to the background, so logging a meal cancels its nudge.
- Per phone: localStorage `mizan-nudges = {on, meals:{slot:"HH:MM"}, workout, stock}`. Off by default.

API: `settings()`, `save(s)`, `plan(docs, s, now, ctx)` (pure), `sync(force)`, `html()`, `handle(el)`, `onAction(ev)`, `init(ctx)`.
Tests: `node --test modules/daily-nudges/daily-nudges.test.js`.
