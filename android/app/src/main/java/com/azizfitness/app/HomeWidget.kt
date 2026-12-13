package com.azizfitness.app

import android.app.PendingIntent
import android.appwidget.AppWidgetManager
import android.appwidget.AppWidgetProvider
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.os.Bundle
import android.view.View
import android.widget.RemoteViews
import java.text.NumberFormat
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import org.json.JSONObject

/**
 * Home screen widget (modules/home-widget): calories left, protein and water for today, without opening Mizan.
 * The web app hands the day's numbers to HomeWidgetPlugin.update(), which stores them in SharedPreferences and
 * redraws. The widget itself never reads the app's data and never touches the network. On a new day that Mizan
 * has not been opened yet it shows the full targets with nothing eaten. Tapping it opens Mizan.
 * Buttons (Dec 13): + Water, Log food and Start workout open Mizan with EXTRA_ACTION; HomeWidgetPlugin hands the
 * action to the web app (takeAction / event "action"). The row hides itself when the widget is one cell high.
 * Source of truth for the copy in android/app/src/main/java (checked by modules/home-widget/home-widget.test.js).
 */
class HomeWidget : AppWidgetProvider() {

    override fun onUpdate(context: Context, manager: AppWidgetManager, ids: IntArray) {
        ids.forEach { manager.updateAppWidget(it, views(context, tall(manager, it))) }
    }

    override fun onAppWidgetOptionsChanged(context: Context, manager: AppWidgetManager, id: Int, options: Bundle) {
        manager.updateAppWidget(id, views(context, tall(manager, id)))
    }

    companion object {
        const val PREFS = "home_widget"
        const val EXTRA_ACTION = "mizan_widget_action"
        private val BUTTONS = listOf(
            Triple(R.id.widget_btn_water, "add-water", 7302),
            Triple(R.id.widget_btn_food, "log-food", 7303),
            Triple(R.id.widget_btn_workout, "start-workout", 7304))

        /** Buttons need about two cells of height; a one-cell widget keeps the numbers only. */
        fun tall(manager: AppWidgetManager, id: Int): Boolean =
            try { manager.getAppWidgetOptions(id).getInt(AppWidgetManager.OPTION_APPWIDGET_MAX_HEIGHT, 0) >= 100 } catch (e: Exception) { false }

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

        fun store(ctx: Context, json: String) {
            ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit().putString("data", json).apply()
        }

        fun count(ctx: Context): Int =
            AppWidgetManager.getInstance(ctx).getAppWidgetIds(ComponentName(ctx, HomeWidget::class.java)).size

        fun refresh(ctx: Context) {
            val manager = AppWidgetManager.getInstance(ctx)
            val ids = manager.getAppWidgetIds(ComponentName(ctx, HomeWidget::class.java))
            ids.forEach { manager.updateAppWidget(it, views(ctx, tall(manager, it))) }
        }

        fun views(ctx: Context, tall: Boolean = false): RemoteViews {
            val v = RemoteViews(ctx.packageName, R.layout.widget_today)
            val raw = ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE).getString("data", null)
            val o = try { JSONObject(raw ?: "{}") } catch (e: Exception) { JSONObject() }
            val target = o.optInt("kcalTarget", 0)
            if (target <= 0) {
                v.setTextViewText(R.id.widget_kcal, "Mizan")
                v.setTextViewText(R.id.widget_kcal_label, "Open Mizan once to fill this in")
                v.setProgressBar(R.id.widget_bar, 100, 0, false)
                v.setTextViewText(R.id.widget_protein, "")
                v.setTextViewText(R.id.widget_water, "")
            } else {
                val fresh = o.optString("date") == today()
                val eaten = if (fresh) o.optInt("kcalEaten", 0) else 0
                val protein = if (fresh) o.optInt("protein", 0) else 0
                val water = if (fresh) o.optInt("waterMl", 0) else 0
                val left = target - eaten
                v.setTextViewText(R.id.widget_kcal, n(Math.abs(left)))
                v.setTextViewText(R.id.widget_kcal_label, if (left >= 0) "kcal left of ${n(target)}" else "kcal over ${n(target)}")
                v.setProgressBar(R.id.widget_bar, target, eaten.coerceIn(0, target), false)
                val pGoal = o.optInt("proteinGoal", 0)
                v.setTextViewText(R.id.widget_protein, if (pGoal > 0) "Protein $protein / $pGoal g" else "Protein $protein g")
                val wGoal = o.optInt("waterGoalMl", 0)
                v.setTextViewText(R.id.widget_water, if (wGoal > 0) "Water ${litres(water)} / ${litres(wGoal)} L" else "Water ${litres(water)} L")
            }
            val open = Intent(ctx, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP)
            v.setOnClickPendingIntent(R.id.widget_root,
                PendingIntent.getActivity(ctx, 7301, open, PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE))
            v.setViewVisibility(R.id.widget_buttons, if (tall && target > 0) View.VISIBLE else View.GONE)
            BUTTONS.forEach { (viewId, action, code) ->
                val i = Intent(ctx, MainActivity::class.java).setAction("com.azizfitness.app.WIDGET_" + action)
                    .putExtra(EXTRA_ACTION, action).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP)
                v.setOnClickPendingIntent(viewId, PendingIntent.getActivity(ctx, code, i, PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE))
            }
            return v
        }
    }
}
