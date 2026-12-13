# Home screen widgets (modules/home-widget)

Four Android widgets in design **A "Glass ring"** (Aziz's pick from four mockups, Dec 13 2026; canvas
https://claude.ai/artifact/YYBYT29gt1L52UDcRvqF6X). See-through card (`widget_card`, no blur: RemoteViews can't), Mizan
coral calorie ring, slim macro bars, round shortcuts. Light/dark come from `values/` and `values-night/widget_colors.xml`.

| Widget (picker name) | Class | Default | Shows |
|---|---|---|---|
| Mizan nutrition | `HomeWidget` | 4×2 | ring (kcal left), protein/carbs/fat/water bars, date + "Push A day", Water/Food/Workout buttons. One cell high: ring + 4 bars; two cells wide: the compact layout |
| Mizan compact | `CompactWidget` | 2×2 | kcal left ring, protein. Tap: Log food |
| Mizan water | `WaterWidget` | 2×2 | water ring (manual + bottle, as Mizan counts it), +250 ml |
| Mizan workout | `WorkoutWidget` | 4×2 | today's session or rest day, last workout (name, day, minutes, sets), last 7 days, Start |

Rings and bars are ProgressBars (`widget_ring_*`, `widget_bar_*`), so no bitmaps and nothing to redraw when the phone
switches dark mode. Tests on the drawing: `.github/workflows/widget-preview.yml` renders every widget on an emulator
(RemoteViews.apply) at One UI sizes, light and dark, fails on cut-off text and keeps the PNGs (artifact `widget-preview`).

- Native: `android/HomeWidget.kt` (AppWidgetProviders `HomeWidget`, `CompactWidget`, `WaterWidget`, `WorkoutWidget`) and `android/HomeWidgetPlugin.kt` (plugin `HomeWidget`:
  `update(numbers)`, `status()`, `requestPin()`); copies in `android/app/src/main/java/com/azizfitness/app` (checked by
  the test). Layouts `res/layout/widget_today.xml`, `widget_today_short.xml`, `widget_compact.xml`, `widget_water.xml`, `widget_workout.xml`
  (FrameLayout / LinearLayout / TextView / ImageView / ProgressBar only), one `res/xml/widget_*_info.xml` each, `res/drawable/widget_*`.
- The web app sends today's numbers on every render when they changed (`hwPush()` in the shell →
  `HomeWidgetBridge.push`; workout fields from `workoutInfo(lb_workouts, today, planned)`). So food logged in the app or
  by the ChatGPT plugin, bottle sips, target changes and finished workouts reach the widgets as soon as Mizan renders
  them (Mizan running in the foreground or background). The widgets never read app data themselves and have no
  network access, so they cost no battery between updates.
- New day before Mizan is opened: they show the stored targets with nothing eaten (an inexact alarm at 00:01 and the
  launcher's 30 min refresh redraw them; the workout widget says "Open Mizan for today's plan").
- Tap opens Mizan. Settings shows an "Add to home screen" button (Android's pin sheet) until a widget exists.
- Not on the widget: weight (home screens are visible to others).

Tests: `node --test modules/home-widget/home-widget.test.js`. The drawing itself can only be checked on a phone.

## Buttons (Dec 13 2026)
**Water adds right on the widget** (Aziz, Dec 13: opening Mizan for it was confusing). The nutrition widget's water button and
the water widget's **250 ml** go to `WaterTapReceiver` (not exported): +250 ml is queued in `pendingWater`, the widget shows
"+250 ml added" for 3 s and counts the queue in its water number. Mizan takes the queue with `takeWater()` (start, resume,
and the plugin's `water` event while it runs) and the shell's `hwWater` adds each entry to its own day (`day.water`).
The Quick Settings water tile still opens Mizan (`add-water` action).

The nutrition widget's round buttons (**Water**, **Log food**, **Workout**; hidden in the one-row layout), the water widget's **250 ml** and the workout widget's **Start** (and its body). Each opens Mizan with the extra `mizan_widget_action`; `HomeWidgetPlugin.takeAction()` / event `action` hand it to `HomeWidgetBridge.runAction`, and the shell's `hwAction` adds 250 ml to today (with Undo) or opens Food / Train like the icon shortcuts. Placed widgets keep working after the update: the nutrition widget is the same `HomeWidget` provider, redrawn in the new design.

**Quick Settings tiles** (Dec 13 2026 round 2, `android/QuickTiles.kt`, copy in the app's java folder): **+250 ml water** and **Start workout** in the pull-down shade (add them with the shade's pencil). Each opens Mizan with the same `mizan_widget_action` extra (`add-water`, `start-workout`), so `hwAction` does the work with Undo. Services `.WaterTile` / `.WorkoutTile` need `BIND_QUICK_SETTINGS_TILE`; no permission prompt.
