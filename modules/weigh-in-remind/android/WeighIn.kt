package com.azizfitness.app

import android.app.AlarmManager
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.os.Build
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.core.app.RemoteInput
import java.text.SimpleDateFormat
import java.util.Calendar
import java.util.Date
import java.util.Locale
import org.json.JSONArray
import org.json.JSONObject

/**
 * Opt-in weigh-in reminders (modules/weigh-in-remind). Nothing here runs until the person turns the switch on in
 * Mizan's Settings: WeighInPlugin.configure({on:true, ...}) stores the settings and arms one alarm for the next chosen
 * day and time; each alarm posts "Log your weight." and arms the next one. configure({on:false}) cancels the alarm and
 * the showing reminder. WeighInBootReceiver re-arms after a reboot, an app update or a clock/time-zone change, only
 * when the setting is on.
 *
 * "Log weight" is a direct reply (RemoteInput). reply() validates the text, ignores a second reply to the same reminder,
 * stores the entry in SharedPreferences with commit() (synchronous) and only when that returns true replaces the
 * notification with "Weight saved" + Undo. The typed number is never put in a notification, so it never shows on the
 * lock screen. The web app replays the stored entries into the weight log (WeighInPlugin.take) when it opens or
 * resumes, or at once through `listener` when it is alive.
 * Source of truth for the copy in android/app/src/main/java (checked by modules/weigh-in-remind/weigh-in-remind.test.js).
 */
object WeighIn {
    const val PREFS = "weigh_in"
    const val CHANNEL = "weigh_in_v1"
    const val NOTE_ID = 7101
    const val ACTION_FIRE = "com.azizfitness.app.WEIGHIN_FIRE"
    const val ACTION_REPLY = "com.azizfitness.app.WEIGHIN_REPLY"
    const val ACTION_UNDO = "com.azizfitness.app.WEIGHIN_UNDO"
    const val KEY_REPLY = "weight"
    private const val UNDO_MS = 10 * 60 * 1000L
    private const val KEEP_MS = 14L * 24 * 60 * 60 * 1000

    /** Set by WeighInPlugin while the app's bridge is alive; tells the web app to pull the queue now. */
    @Volatile var listener: (() -> Unit)? = null

    /** days are the web app's weekday numbers: 0 = Sunday … 6 = Saturday. */
    data class Settings(val on: Boolean, val days: Set<Int>, val hour: Int, val minute: Int, val unit: String)

    private fun prefs(ctx: Context) = ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
    private fun today(): String = SimpleDateFormat("yyyy-MM-dd", Locale.US).format(Date())

    fun settings(ctx: Context): Settings {
        val o = try { JSONObject(prefs(ctx).getString("settings", null) ?: "{}") } catch (e: Exception) { JSONObject() }
        val days = mutableSetOf<Int>()
        val a = o.optJSONArray("days") ?: JSONArray()
        for (i in 0 until a.length()) { val d = a.optInt(i, -1); if (d in 0..6) days.add(d) }
        return Settings(o.optBoolean("on", false), days, o.optInt("hour", 8).coerceIn(0, 23), o.optInt("minute", 30).coerceIn(0, 59),
            if (o.optString("unit") == "lb") "lb" else "kg")
    }

    fun store(ctx: Context, s: Settings) {
        val o = JSONObject().put("on", s.on).put("days", JSONArray(s.days.sorted())).put("hour", s.hour).put("minute", s.minute).put("unit", s.unit)
        prefs(ctx).edit().putString("settings", o.toString()).commit()
    }

    fun setLogged(ctx: Context, date: String) { prefs(ctx).edit().putString("logged", date).apply() }

    /** Next reminder strictly after `now` in local time, or 0 (mirrors WeighInRemind.nextFire). */
    fun next(s: Settings, now: Long): Long {
        if (!s.on || s.days.isEmpty()) return 0L
        for (i in 0..7) {
            val c = Calendar.getInstance()
            c.timeInMillis = now
            c.add(Calendar.DAY_OF_YEAR, i)
            c.set(Calendar.HOUR_OF_DAY, s.hour); c.set(Calendar.MINUTE, s.minute); c.set(Calendar.SECOND, 0); c.set(Calendar.MILLISECOND, 0)
            val jsDay = c.get(Calendar.DAY_OF_WEEK) - 1 // Calendar: 1 = Sunday
            if (c.timeInMillis > now && s.days.contains(jsDay)) return c.timeInMillis
        }
        return 0L
    }

    private fun firePi(ctx: Context, flags: Int): PendingIntent? {
        val i = Intent(ctx, WeighInReceiver::class.java).setAction(ACTION_FIRE)
        return PendingIntent.getBroadcast(ctx, NOTE_ID, i, flags or PendingIntent.FLAG_IMMUTABLE)
    }

    /** Arms the alarm for the next reminder when the setting is on (cancels otherwise). Returns its time or 0. */
    fun schedule(ctx: Context): Long {
        val s = settings(ctx)
        val am = ctx.getSystemService(Context.ALARM_SERVICE) as AlarmManager
        firePi(ctx, PendingIntent.FLAG_NO_CREATE)?.let { am.cancel(it) }
        val at = next(s, System.currentTimeMillis())
        if (at == 0L) return 0L
        val pi = firePi(ctx, PendingIntent.FLAG_UPDATE_CURRENT)!!
        val exact = Build.VERSION.SDK_INT < Build.VERSION_CODES.S || am.canScheduleExactAlarms()
        try {
            if (exact) am.setExactAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, at, pi)
            else am.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, at, pi)
        } catch (e: SecurityException) {
            am.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, at, pi)
        }
        return at
    }

    /** Turning the feature off: no alarm left, no reminder showing. */
    fun cancel(ctx: Context) {
        val am = ctx.getSystemService(Context.ALARM_SERVICE) as AlarmManager
        firePi(ctx, PendingIntent.FLAG_NO_CREATE)?.let { am.cancel(it); it.cancel() }
        NotificationManagerCompat.from(ctx).cancel(NOTE_ID)
    }

    fun isArmed(ctx: Context): Boolean = firePi(ctx, PendingIntent.FLAG_NO_CREATE) != null

    /** The alarm went off: arm the next one, then remind unless today's weigh-in is already in the log. */
    fun fire(ctx: Context) {
        val s = settings(ctx)
        if (!s.on) { cancel(ctx); return }
        schedule(ctx)
        if (prefs(ctx).getString("logged", "") == today()) return
        val rid = System.currentTimeMillis().toString()
        prefs(ctx).edit().putString("rid", rid).commit()
        postAsk(ctx, rid, "Pull this down, tap Log weight and type it in ${s.unit} right here. Or tap to open Mizan at the weight box.", false)
    }

    // ---- validation (same rules as WeighInRemind.parseWeight) ----
    data class Parsed(val kg: Double, val value: Double, val unit: String)
    private val NUM = Regex("^(\\d{1,3}(?:[.,]\\d{1,2})?)(kg|kgs|lb|lbs)?$")

    fun parse(text: String?, unit: String): Parsed? {
        val t = (text ?: "").trim().lowercase(Locale.US).replace(Regex("\\s+"), "")
        val m = NUM.matchEntire(t) ?: return null
        val u = when { m.groupValues[2].startsWith("lb") -> "lb"; m.groupValues[2].startsWith("kg") -> "kg"; else -> unit }
        val v = m.groupValues[1].replace(',', '.').toDoubleOrNull() ?: return null
        val ok = if (u == "lb") v in 66.0..551.0 else v in 30.0..250.0
        if (!ok) return null
        val kg = Math.round((if (u == "lb") v * 0.45359237 else v) * 10.0) / 10.0
        return Parsed(kg, v, u)
    }

    // ---- the queue the web app replays ----
    private fun entries(ctx: Context): JSONArray = try { JSONArray(prefs(ctx).getString("entries", null) ?: "[]") } catch (e: Exception) { JSONArray() }

    private fun writeEntries(ctx: Context, a: JSONArray): Boolean {
        val now = System.currentTimeMillis()
        val keep = JSONArray()
        for (i in 0 until a.length()) { val e = a.optJSONObject(i) ?: continue; if (now - e.optLong("at") < KEEP_MS) keep.put(e) }
        return prefs(ctx).edit().putString("entries", keep.toString()).commit()
    }

    fun take(ctx: Context): JSONArray = entries(ctx)

    fun forget(ctx: Context, ids: Set<String>) {
        val a = entries(ctx); val keep = JSONArray()
        for (i in 0 until a.length()) { val e = a.optJSONObject(i) ?: continue; if (!ids.contains(e.optString("id"))) keep.put(e) }
        writeEntries(ctx, keep)
    }

    /** A direct reply arrived. Always re-posts the notification (Android keeps a spinner until it is updated). */
    fun reply(ctx: Context, rid: String, text: String?) {
        val s = settings(ctx)
        if (!s.on) { NotificationManagerCompat.from(ctx).cancel(NOTE_ID); return }
        val a = entries(ctx)
        for (i in 0 until a.length()) {
            val e = a.optJSONObject(i) ?: continue
            // A second send for the same reminder (double tap, re-delivered intent) is not a second weigh-in.
            if (e.optString("rid") == rid && !e.optBoolean("undone")) { postSaved(ctx, e.optString("id")); return }
        }
        val p = parse(text, s.unit)
        if (p == null) { postAsk(ctx, rid, "That didn't look like a weight. Type just the number, like 93.5.", true); return }
        val now = System.currentTimeMillis()
        val id = "$rid-$now"
        val e = JSONObject().put("id", id).put("rid", rid).put("date", today()).put("kg", p.kg).put("value", p.value)
            .put("unit", p.unit).put("at", now).put("undone", false)
        a.put(e)
        if (!writeEntries(ctx, a)) { postAsk(ctx, rid, "Couldn't save that. Try again.", true); return }
        postSaved(ctx, id)
        listener?.invoke()
    }

    fun undo(ctx: Context, id: String) {
        val a = entries(ctx); var rid = ""
        for (i in 0 until a.length()) { val e = a.optJSONObject(i) ?: continue; if (e.optString("id") == id) { e.put("undone", true); rid = e.optString("rid") } }
        if (rid.isEmpty()) { NotificationManagerCompat.from(ctx).cancel(NOTE_ID); return }
        if (!writeEntries(ctx, a)) { postSaved(ctx, id); return }
        postAsk(ctx, rid, "Undone. Type it again, or swipe this away.", true)
        listener?.invoke()
    }

    // ---- notifications ----
    private fun channel(ctx: Context) {
        val nm = ctx.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
        if (nm.getNotificationChannel(CHANNEL) != null) return
        val ch = NotificationChannel(CHANNEL, "Weigh-in reminders", NotificationManager.IMPORTANCE_DEFAULT)
        ch.description = "The optional \"Log your weight.\" reminder you turned on in Mizan's Settings"
        ch.lockscreenVisibility = Notification.VISIBILITY_PUBLIC
        nm.createNotificationChannel(ch)
    }

    const val EXTRA_OPEN = "weighin_open"

    /** Tapping the notification opens Mizan; `weigh` = straight to the weight box on Today (the reminder), not for "Weight saved". */
    private fun openPi(ctx: Context, weigh: Boolean): PendingIntent {
        val open = Intent(ctx, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP).putExtra(EXTRA_OPEN, weigh)
        return PendingIntent.getActivity(ctx, if (weigh) NOTE_ID else NOTE_ID + 3, open, PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE)
    }

    /** The reminder itself was tapped: remember it until the web app asks (it may still be starting). */
    fun markOpen(ctx: Context, intent: Intent?) {
        if (intent?.getBooleanExtra(EXTRA_OPEN, false) != true) return
        intent.removeExtra(EXTRA_OPEN)
        prefs(ctx).edit().putLong("open", System.currentTimeMillis()).commit()
        listener?.invoke()
    }

    /** True once per tap, and only for a tap in the last minute (not a stale one from days ago). */
    fun takeOpen(ctx: Context): Boolean {
        val at = prefs(ctx).getLong("open", 0L)
        if (at == 0L) return false
        prefs(ctx).edit().remove("open").commit()
        return System.currentTimeMillis() - at < 60_000L
    }

    private fun show(ctx: Context, n: Notification) {
        if (!NotificationManagerCompat.from(ctx).areNotificationsEnabled()) return
        try { NotificationManagerCompat.from(ctx).notify(NOTE_ID, n) } catch (e: SecurityException) { }
    }

    /** "Log your weight." with the Log weight direct reply. `quiet` = an update to the one already showing. */
    fun postAsk(ctx: Context, rid: String, text: String, quiet: Boolean) {
        channel(ctx)
        val unit = settings(ctx).unit
        val input = RemoteInput.Builder(KEY_REPLY).setLabel("Weight in $unit, e.g. ${if (unit == "lb") "206" else "93.5"}").build()
        val i = Intent(ctx, WeighInReceiver::class.java).setAction(ACTION_REPLY).putExtra("rid", rid)
        val mutable = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) PendingIntent.FLAG_MUTABLE else 0
        val replyPi = PendingIntent.getBroadcast(ctx, NOTE_ID + 1, i, PendingIntent.FLAG_UPDATE_CURRENT or mutable)
        val action = NotificationCompat.Action.Builder(R.drawable.ic_stat_notify, "Log weight", replyPi)
            .addRemoteInput(input)
            .setAllowGeneratedReplies(false)
            .setShowsUserInterface(false)
            .setSemanticAction(NotificationCompat.Action.SEMANTIC_ACTION_REPLY)
            .build()
        val n = NotificationCompat.Builder(ctx, CHANNEL)
            .setSmallIcon(R.drawable.ic_stat_notify)
            .setContentTitle("Log your weight.")
            .setContentText(text)
            .setStyle(NotificationCompat.BigTextStyle().bigText(text))
            .setContentIntent(openPi(ctx, true))
            .setCategory(NotificationCompat.CATEGORY_REMINDER)
            .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
            .setOnlyAlertOnce(quiet)
            .setSilent(quiet)
            .setAutoCancel(true)
            .addAction(action)
            .build()
        show(ctx, n)
    }

    /** "Weight saved" + Undo. No number in it. Clears itself after the Undo window. */
    fun postSaved(ctx: Context, id: String) {
        channel(ctx)
        val i = Intent(ctx, WeighInReceiver::class.java).setAction(ACTION_UNDO).putExtra("id", id)
        val undoPi = PendingIntent.getBroadcast(ctx, NOTE_ID + 2, i, PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE)
        val n = NotificationCompat.Builder(ctx, CHANNEL)
            .setSmallIcon(R.drawable.ic_stat_notify)
            .setContentTitle("Weight saved")
            .setContentText("Added to today's weigh-in. Tap Undo if it was a typo.")
            .setContentIntent(openPi(ctx, false))
            .setCategory(NotificationCompat.CATEGORY_STATUS)
            .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
            .setOnlyAlertOnce(true)
            .setSilent(true)
            .setAutoCancel(true)
            .setTimeoutAfter(UNDO_MS)
            .addAction(NotificationCompat.Action.Builder(R.drawable.ic_stat_notify, "Undo", undoPi).build())
            .build()
        show(ctx, n)
    }
}
