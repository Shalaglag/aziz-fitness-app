# Home screen widget (modules/home-widget)

A 4×1 Android widget: calories left (with a bar), protein and water for today. Aziz picked it Dec 6 2026.

- Native: `android/HomeWidget.kt` (AppWidgetProvider) and `android/HomeWidgetPlugin.kt` (plugin `HomeWidget`:
  `update(numbers)`, `status()`, `requestPin()`); copies in `android/app/src/main/java/com/azizfitness/app` (checked by
  the test). Layout `res/layout/widget_today.xml` (LinearLayout / TextView / ProgressBar only), `res/xml/widget_today_info.xml`,
  `res/drawable/widget_bg.xml`, `widget_bar.xml`.
- The web app sends today's numbers on every render when they changed (`hwPush()` in the shell →
  `HomeWidgetBridge.push`). The widget never reads app data itself and has no network access.
- New day before Mizan is opened: it shows the stored targets with nothing eaten (it re-draws every 30 min).
- Tap opens Mizan. Settings shows an "Add to home screen" button (Android's pin sheet) until a widget exists.
- Not on the widget: weight (home screens are visible to others).

Tests: `node --test modules/home-widget/home-widget.test.js`. The drawing itself can only be checked on a phone.

## Buttons (Dec 13 2026)
At two cells high the widget shows **+ Water**, **Log food** and **Workout** (row hidden at one cell, `HomeWidget.tall`). Each opens Mizan with the extra `mizan_widget_action`; `HomeWidgetPlugin.takeAction()` / event `action` hand it to `HomeWidgetBridge.runAction`, and the shell's `hwAction` adds 250 ml to today (with Undo) or opens Food / Train like the icon shortcuts. New widgets are placed 4×2; an existing 4×1 widget needs a resize to show the buttons.

**Quick Settings tiles** (Dec 13 2026 round 2, `android/QuickTiles.kt`, copy in the app's java folder): **+250 ml water** and **Start workout** in the pull-down shade (add them with the shade's pencil). Each opens Mizan with the same `mizan_widget_action` extra (`add-water`, `start-workout`), so `hwAction` does the work with Undo. Services `.WaterTile` / `.WorkoutTile` need `BIND_QUICK_SETTINGS_TILE`; no permission prompt.
