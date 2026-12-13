package com.azizfitness.app

import android.app.AlarmManager
import android.app.PendingIntent
import android.appwidget.AppWidgetManager
import android.appwidget.AppWidgetProvider
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.graphics.Typeface
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.text.SpannableStringBuilder
import android.text.Spanned
import android.text.style.StyleSpan
import android.view.View
import android.widget.RemoteViews
import java.text.NumberFormat
import java.text.SimpleDateFormat
import java.util.Calendar
import java.util.Date
import java.util.Locale
import org.json.JSONArray
import org.json.JSONObject

/**
 * Home screen widgets (modules/home-widget), design A "Glass ring" (Aziz's pick, Dec 13 2026):
 *   HomeWidget     nutrition 4x2: calorie ring, protein / carbs / fat / water bars, round Water / Food / Workout buttons
 *                  (under ~130 dp high: ring + four bars; two cells wide: the compact layout)
 *   CompactWidget  2x2: calories left ring and protein
 *   WaterWidget    2x2: water ring and +250 ml
 *   WorkoutWidget  4x2: today's session, last workout, last 7 days, Start
 * The web app hands the day's numbers to HomeWidgetPlugin.update(), which stores them in SharedPreferences and redraws
 * every Mizan widget. The widgets never read the app's data and never touch the network (no battery cost between
 * updates). Rings and bars are ProgressBars with drawables, so light/dark follow the phone (values-night colours).
 * A new day that Mizan has not been opened yet shows the stored targets with nothing eaten; an inexact alarm just
 * after midnight redraws them (plus the launcher's own 30 min refresh).
 * Water buttons (Dec 13, Aziz: opening Mizan to add water was confusing) add 250 ml right on the widget: the tap goes
 * to WaterTapReceiver (not exported, so only Mizan's own widget can add water), which queues {date, ml, at} in "pendingWater", shows "+250 ml added" for a few
 * seconds and counts the queue into the water shown. Mizan takes the queue (HomeWidgetPlugin.takeWater / event
 * "water") the next time it runs and saves it to the day like any other water entry.
 * Other buttons open Mizan with EXTRA_ACTION; HomeWidgetPlugin hands the action to the web app (takeAction / event
 * "action"). Quick Settings tiles send the same extra.
 * Source of truth for the copy in android/app/src/main/java (checked by modules/home-widget/home-widget.test.js).
 */
open class HomeWidget : AppWidgetProvider() {

    override fun onUpdate(context: Context, manager: AppWidgetManager, ids: IntArray) {
        ids.forEach { manager.updateAppWidget(it, draw(context, manager, it)) }
        scheduleMidnight(context)
    }

    override fun onAppWidgetOptionsChanged(context: Context, manager: AppWidgetManager, id: Int, options: Bundle) {
        manager.updateAppWidget(id, draw(context, manager, id))
    }

    override fun onReceive(context: Context, intent: Intent) {
        if (intent.action == ACTION_TICK) { refresh(context); scheduleMidnight(context); return }
        super.onReceive(context, intent)
    }

    /** Which layout this widget gets; subclasses draw their own. */
    open fun draw(ctx: Context, manager: AppWidgetManager, id: Int): RemoteViews {
        val (w, h) = size(manager, id)
        return nutritionFor(ctx, w, h)
    }

    companion object {
        const val PREFS = "home_widget"
        const val EXTRA_ACTION = "mizan_widget_action"
        const val ACTION_TICK = "com.azizfitness.app.WIDGET_TICK"
        const val ACTION_ADD_WATER = "com.azizfitness.app.WIDGET_ADD_WATER"
        @Volatile var flashUntil = 0L
        /** Set by HomeWidgetPlugin while Mizan runs, so water added on the widget reaches the app at once. */
        @Volatile var onWater: (() -> Unit)? = null
        private val PROVIDERS = listOf(HomeWidget::class.java, CompactWidget::class.java, WaterWidget::class.java, WorkoutWidget::class.java)

        /** Portrait size in dp (width = min width, height = max height); 0 when the launcher has not said. */
        fun size(manager: AppWidgetManager, id: Int): Pair<Int, Int> = try {
            val o = manager.getAppWidgetOptions(id)
            Pair(o.getInt(AppWidgetManager.OPTION_APPWIDGET_MIN_WIDTH, 0), o.getInt(AppWidgetManager.OPTION_APPWIDGET_MAX_HEIGHT, 0))
        } catch (e: Exception) { Pair(0, 0) }

        /** The action a widget button asked for, kept until the web app takes it (once, within 2 minutes). */
        fun markAction(ctx: Context, intent: Intent?) {
            val a = intent?.getStringExtra(EXTRA_ACTION) ?: return
            intent.removeExtra(EXTRA_ACTION)
            ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit().putString("action", a).putLong("actionAt", System.currentTimeMillis()).commit()
        }

        fun takeAction(ctx: Context): String? {
            val p = ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
            val a = p.getString("action", null) ?: return null
            val at = p.getLong("actionAt", 0L)
            p.edit().remove("action").remove("actionAt").commit()
            return if (System.currentTimeMillis() - at < 120_000L) a else null
        }

        private fun today(): String = SimpleDateFormat("yyyy-MM-dd", Locale.US).format(Date())
        private fun n(v: Int): String = NumberFormat.getIntegerInstance(Locale.US).format(v)
        private fun litres(ml: Int): String = String.format(Locale.US, "%.1f", ml / 1000.0)
        private fun permille(v: Int, goal: Int): Int = if (goal <= 0) 0 else (v.toLong() * 1000 / goal).toInt().coerceIn(0, 1000)

        private fun pending(ctx: Context): JSONArray = try { JSONArray(ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE).getString("pendingWater", null) ?: "[]") } catch (e: Exception) { JSONArray() }

        /** Water added on the widget and not yet saved by Mizan (kept at most 3 days, 40 entries). */
        @Synchronized fun addWater(ctx: Context, ml: Int) {
            val a = pending(ctx); val now = System.currentTimeMillis()
            val keep = JSONArray()
            for (i in 0 until a.length()) { val o = a.optJSONObject(i) ?: continue; if (now - o.optLong("at") < 3 * 86_400_000L) keep.put(o) }
            if (keep.length() < 40) keep.put(JSONObject().put("date", today()).put("ml", ml).put("at", now))
            ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit().putString("pendingWater", keep.toString()).commit()
            onWater?.invoke()
        }

        /** Hands the queue to Mizan once; the stored total keeps it until Mizan's next update, so the widget never dips. */
        @Synchronized fun takeWater(ctx: Context): JSONArray {
            val a = pending(ctx); if (a.length() == 0) return a
            val p = ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
            val data = try { JSONObject(p.getString("data", null) ?: "{}") } catch (e: Exception) { JSONObject() }
            if (data.optString("date") == today()) {
                var add = 0
                for (i in 0 until a.length()) { val o = a.optJSONObject(i) ?: continue; if (o.optString("date") == today()) add += o.optInt("ml") }
                data.put("waterMl", data.optInt("waterMl") + add)
            }
            p.edit().remove("pendingWater").putString("data", data.toString()).commit()
            return a
        }

        fun pendingToday(ctx: Context): Int {
            val a = pending(ctx); var n = 0
            for (i in 0 until a.length()) { val o = a.optJSONObject(i) ?: continue; if (o.optString("date") == today()) n += o.optInt("ml") }
            return n
        }

        fun store(ctx: Context, json: String) {
            ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit().putString("data", json).apply()
        }

        /** Mizan widgets of every kind on the home screen. */
        fun count(ctx: Context): Int {
            val m = AppWidgetManager.getInstance(ctx)
            return PROVIDERS.sumOf { m.getAppWidgetIds(ComponentName(ctx, it)).size }
        }

        fun refresh(ctx: Context) {
            val m = AppWidgetManager.getInstance(ctx)
            PROVIDERS.forEach { cls ->
                val ids = m.getAppWidgetIds(ComponentName(ctx, cls))
                if (ids.isNotEmpty()) { val p = cls.getDeclaredConstructor().newInstance(); ids.forEach { m.updateAppWidget(it, p.draw(ctx, m, it)) } }
            }
        }

        /** Redraw just after midnight so a new day starts at zero even before Mizan is opened (inexact: no permission). */
        fun scheduleMidnight(ctx: Context) {
            try {
                val c = Calendar.getInstance().apply { add(Calendar.DAY_OF_YEAR, 1); set(Calendar.HOUR_OF_DAY, 0); set(Calendar.MINUTE, 1); set(Calendar.SECOND, 0) }
                val i = Intent(ctx, HomeWidget::class.java).setAction(ACTION_TICK)
                val pi = PendingIntent.getBroadcast(ctx, 7310, i, PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE)
                (ctx.getSystemService(Context.ALARM_SERVICE) as AlarmManager).set(AlarmManager.RTC, c.timeInMillis, pi)
            } catch (e: Exception) { }
        }

        /** Stored numbers; values for today only when they were sent today. */
        class Day(ctx: Context) {
            val o: JSONObject = try { JSONObject(ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE).getString("data", null) ?: "{}") } catch (e: Exception) { JSONObject() }
            val fresh = o.optString("date") == today()
            val kcalTarget = o.optInt("kcalTarget", 0)
            private val extraWater = pendingToday(ctx)
            fun eaten(k: String) = (if (fresh) o.optInt(k, 0) else 0) + (if (k == "waterMl") extraWater else 0)
            val flash get() = System.currentTimeMillis() < flashUntil
            fun goal(k: String) = o.optInt(k, 0)
            val ready: Boolean get() = kcalTarget > 0
        }

        /** Water buttons: handled by this receiver, Mizan stays closed. */
        private fun waterTap(ctx: Context, code: Int): PendingIntent =
            PendingIntent.getBroadcast(ctx, code, Intent(ctx, WaterTapReceiver::class.java).setAction(ACTION_ADD_WATER), PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE)

        private fun intent(ctx: Context, action: String?, code: Int): PendingIntent {
            val i = Intent(ctx, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP)
            if (action != null) i.setAction("com.azizfitness.app.WIDGET_" + action).putExtra(EXTRA_ACTION, action)
            return PendingIntent.getActivity(ctx, code, i, PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE)
        }

        private fun kcal(v: RemoteViews, d: Day, label: Boolean) {
            val eaten = d.eaten("kcalEaten"); val left = d.kcalTarget - eaten
            v.setTextViewText(R.id.w_kcal, if (d.ready) n(Math.abs(left)) else "Mizan")
            if (label) v.setTextViewText(R.id.w_kcal_label, if (!d.ready) "open once" else if (left >= 0) "kcal left" else "kcal over")
            v.setProgressBar(R.id.w_ring, 1000, permille(eaten, d.kcalTarget), false)
        }

        private fun macro(v: RemoteViews, d: Day, k: String, valId: Int, barId: Int) {
            val e = d.eaten(k); val g = d.goal(k + "Goal")
            v.setTextViewText(valId, if (g > 0) "$e / $g g" else "$e g")
            v.setProgressBar(barId, 1000, permille(e, g), false)
        }

        private fun water(v: RemoteViews, d: Day, valId: Int, barId: Int) {
            val e = d.eaten("waterMl"); val g = d.goal("waterGoalMl")
            v.setTextViewText(valId, if (d.flash) "+250 ml added" else if (g > 0) "${litres(e)} / ${litres(g)} L" else "${litres(e)} L")
            v.setProgressBar(barId, 1000, permille(e, g), false)
        }

        /** Nutrition widget for a size in dp (0 = unknown): two cells wide gets the compact ring, one cell high the short row. */
        fun nutritionFor(ctx: Context, w: Int, h: Int): RemoteViews = when {
            w in 1..219 -> compact(ctx)
            h in 1..129 -> nutrition(ctx, R.layout.widget_today_short, false)
            else -> nutrition(ctx, R.layout.widget_today, h == 0 || h >= 150, w == 0 || w >= 300)
        }

        /** buttons: the round Water / Food / Workout column, left out below about 3.5 cells wide so the numbers fit. */
        fun nutrition(ctx: Context, layout: Int, header: Boolean, buttons: Boolean = true): RemoteViews {
            val v = RemoteViews(ctx.packageName, layout); val d = Day(ctx)
            kcal(v, d, layout == R.layout.widget_today)
            macro(v, d, "protein", R.id.w_p_val, R.id.w_p_bar)
            macro(v, d, "carbs", R.id.w_c_val, R.id.w_c_bar)
            macro(v, d, "fat", R.id.w_f_val, R.id.w_f_bar)
            water(v, d, R.id.w_w_val, R.id.w_w_bar)
            v.setOnClickPendingIntent(R.id.widget_root, intent(ctx, null, 7301))
            if (layout == R.layout.widget_today) {
                v.setViewVisibility(R.id.w_header, if (header) View.VISIBLE else View.GONE)
                val day = SimpleDateFormat("EEE d", Locale.US).format(Date())
                val label = if (d.fresh) d.o.optString("dayLabel", "") else ""
                v.setTextViewText(R.id.w_day, if (label.isNotEmpty()) "$day · $label" else day)
                v.setViewVisibility(R.id.widget_buttons, if (d.ready && buttons) View.VISIBLE else View.GONE)
                v.setOnClickPendingIntent(R.id.widget_btn_water, waterTap(ctx, 7302))
                v.setOnClickPendingIntent(R.id.widget_btn_food, intent(ctx, "log-food", 7303))
                v.setOnClickPendingIntent(R.id.widget_btn_workout, intent(ctx, "start-workout", 7304))
            }
            return v
        }

        fun compact(ctx: Context): RemoteViews {
            val v = RemoteViews(ctx.packageName, R.layout.widget_compact); val d = Day(ctx)
            kcal(v, d, true)
            macro(v, d, "protein", R.id.w_p_val, R.id.w_p_bar)
            v.setOnClickPendingIntent(R.id.widget_root, intent(ctx, "log-food", 7305))
            return v
        }

        fun waterViews(ctx: Context, h: Int): RemoteViews {
            val v = RemoteViews(ctx.packageName, R.layout.widget_water); val d = Day(ctx)
            val e = d.eaten("waterMl"); val g = d.goal("waterGoalMl")
            v.setTextViewText(R.id.w_water_big, "${litres(e)} L")
            v.setTextViewText(R.id.w_water_goal, if (d.flash) "+250 ml added" else if (g > 0) "of ${litres(g)} L" else "today")
            v.setProgressBar(R.id.w_ring, 1000, permille(e, g), false)
            v.setViewVisibility(R.id.widget_btn_water, if (h in 1..129) View.GONE else View.VISIBLE)
            v.setOnClickPendingIntent(R.id.widget_root, intent(ctx, null, 7306))
            v.setOnClickPendingIntent(R.id.widget_btn_water, waterTap(ctx, 7307))
            return v
        }

        private val DOTS = intArrayOf(R.id.w_d0, R.id.w_d1, R.id.w_d2, R.id.w_d3, R.id.w_d4, R.id.w_d5, R.id.w_d6)
        private val LETTERS = intArrayOf(R.id.w_l0, R.id.w_l1, R.id.w_l2, R.id.w_l3, R.id.w_l4, R.id.w_l5, R.id.w_l6)

        /** "Lower B · Sat · 42 min · 18 sets", with the name in bold. */
        private fun lastLine(o: JSONObject): CharSequence {
            val name = o.optString("lastName", ""); val date = o.optString("lastDate", "")
            if (name.isEmpty() || date.isEmpty()) return "No workouts logged yet"
            val when_ = try {
                val then = SimpleDateFormat("yyyy-MM-dd", Locale.US).parse(date)!!
                val days = ((SimpleDateFormat("yyyy-MM-dd", Locale.US).parse(today())!!.time - then.time) / 86_400_000L).toInt()
                when { days == 0 -> "Today"; days == 1 -> "Yesterday"; days in 2..6 -> SimpleDateFormat("EEE", Locale.US).format(then); else -> SimpleDateFormat("d MMM", Locale.US).format(then) }
            } catch (e: Exception) { date }
            val parts = mutableListOf(when_)
            o.optInt("lastMin", 0).let { if (it > 0) parts.add("$it min") }
            o.optInt("lastSets", 0).let { if (it > 0) parts.add("$it sets") }
            val s = SpannableStringBuilder("Last: ")
            val start = s.length; s.append(name); s.setSpan(StyleSpan(Typeface.BOLD), start, s.length, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
            s.append(" · ").append(parts.joinToString(" · "))
            return s
        }

        fun workout(ctx: Context, h: Int): RemoteViews {
            val v = RemoteViews(ctx.packageName, R.layout.widget_workout); val d = Day(ctx); val o = d.o
            val training = d.fresh && o.optBoolean("training", false)
            val done = d.fresh && o.optBoolean("wkDoneToday", false)
            when {
                !d.fresh -> { v.setTextViewText(R.id.w_wk_name, "Today"); v.setTextViewText(R.id.w_wk_sub, "Open Mizan for today's plan") }
                training -> {
                    v.setTextViewText(R.id.w_wk_name, o.optString("wkToday", "Workout"))
                    val ex = o.optInt("wkExercises", 0)
                    v.setTextViewText(R.id.w_wk_sub, if (done) "Done today" else if (ex > 0) "$ex exercises" else "Planned today")
                }
                else -> { v.setTextViewText(R.id.w_wk_name, o.optString("dayLabel", "Rest day").ifEmpty { "Rest day" }); v.setTextViewText(R.id.w_wk_sub, if (done) "Trained anyway, nice" else "No workout planned") }
            }
            v.setTextViewText(R.id.w_wk_cap, if (training || !d.fresh) "Today's workout" else "Today")
            v.setTextViewText(R.id.w_wk_btn, if (done) "Open" else "Start")
            v.setTextViewText(R.id.w_wk_last, lastLine(o))
            val week = o.optString("week", "0000000").let { if (it.length == 7) it else "0000000" }
            val c = Calendar.getInstance()
            for (i in 0..6) {
                val day = (c.clone() as Calendar).apply { add(Calendar.DAY_OF_YEAR, i - 6) }
                v.setTextViewText(LETTERS[i], SimpleDateFormat("EEEEE", Locale.US).format(day.time))
                v.setImageViewResource(DOTS[i], when (week[i]) { '1' -> R.drawable.widget_dot_done; '2' -> R.drawable.widget_dot_today; else -> R.drawable.widget_dot_none })
            }
            val n7 = week.count { it == '1' }
            v.setTextViewText(R.id.w_wk_count, "$n7 in 7 days")
            v.setViewVisibility(R.id.w_week, if (d.fresh && h !in 1..139) View.VISIBLE else View.GONE)
            v.setOnClickPendingIntent(R.id.widget_root, intent(ctx, "start-workout", 7308))
            v.setOnClickPendingIntent(R.id.widget_btn_workout, intent(ctx, "start-workout", 7309))
            return v
        }
    }
}

/** 2x2: calories left ring and protein. */
class CompactWidget : HomeWidget() {
    override fun draw(ctx: Context, manager: AppWidgetManager, id: Int): RemoteViews = HomeWidget.compact(ctx)
}

/** 2x2: water ring (manual entries plus the WaterH bottle, as Mizan counts them) and +250 ml. */
class WaterWidget : HomeWidget() {
    override fun draw(ctx: Context, manager: AppWidgetManager, id: Int): RemoteViews = HomeWidget.waterViews(ctx, HomeWidget.size(manager, id).second)
}

/** 4x2: today's session, last workout and the last 7 days. */
class WorkoutWidget : HomeWidget() {
    override fun draw(ctx: Context, manager: AppWidgetManager, id: Int): RemoteViews = HomeWidget.workout(ctx, HomeWidget.size(manager, id).second)
}

/** A water button on a widget: +250 ml now, "+250 ml added" for 3 seconds. Not exported: only Mizan's own PendingIntents reach it. */
class WaterTapReceiver : android.content.BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        if (intent.action != HomeWidget.ACTION_ADD_WATER) return
        HomeWidget.addWater(context, 250)
        HomeWidget.flashUntil = System.currentTimeMillis() + 3000
        HomeWidget.refresh(context)
        val done = goAsync()
        Handler(Looper.getMainLooper()).postDelayed({ try { HomeWidget.refresh(context) } finally { done.finish() } }, 3200)
    }
}
