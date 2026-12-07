package com.azizfitness.app

import android.Manifest
import android.os.Build
import androidx.core.app.NotificationManagerCompat
import com.getcapacitor.JSArray
import com.getcapacitor.JSObject
import com.getcapacitor.PermissionState
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.CapacitorPlugin
import com.getcapacitor.annotation.Permission
import com.getcapacitor.annotation.PermissionCallback

/**
 * Bridge for modules/weigh-in-remind (logic in WeighIn.kt). The web app calls it only after the person turned
 * weigh-in reminders on, so the notification permission is asked at that moment and never before.
 *   configure({on, days, hour, minute, unit}) -> {next, armed}   on:false cancels the alarm and the showing reminder
 *   requestNotify() -> {granted}      Android 13+: the POST_NOTIFICATIONS prompt; older: whether notifications are on
 *   take() -> {entries}                replies saved from the notification, for the weight log
 *   forget({ids})                      entries the web app has settled
 *   setLogged({date})                  today's weigh-in is already in the log: skip today's reminder
 *   takeOpen() -> {open}               the reminder itself was tapped: show the weight box on Today (once)
 *   event "changed"                    a reply, Undo or tap just happened while the app was alive
 * Source of truth for the copy in android/app/src/main/java (checked by modules/weigh-in-remind/weigh-in-remind.test.js).
 */
@CapacitorPlugin(
    name = "WeighIn",
    permissions = [Permission(alias = "notifications", strings = [Manifest.permission.POST_NOTIFICATIONS])]
)
class WeighInPlugin : Plugin() {

    override fun load() {
        WeighIn.listener = { notifyListeners("changed", JSObject()) }
        WeighIn.markOpen(context, activity?.intent)   // Mizan was closed and the reminder's tap started it
    }

    /** Mizan was already running and the reminder was tapped. */
    override fun handleOnNewIntent(intent: android.content.Intent) { super.handleOnNewIntent(intent); WeighIn.markOpen(context, intent) }

    /** takeOpen() -> {open}: true once after the reminder itself was tapped, so the web app shows the weight box. */
    @PluginMethod
    fun takeOpen(call: PluginCall) { call.resolve(JSObject().put("open", WeighIn.takeOpen(context))) }

    override fun handleOnDestroy() { WeighIn.listener = null }

    @PluginMethod
    fun configure(call: PluginCall) {
        val on = call.getBoolean("on", false) == true
        val a = call.getArray("days") ?: JSArray()
        val days = mutableSetOf<Int>()
        for (i in 0 until a.length()) { val d = a.optInt(i, -1); if (d in 0..6) days.add(d) }
        val s = WeighIn.Settings(on, days, (call.getInt("hour", 8) ?: 8).coerceIn(0, 23), (call.getInt("minute", 30) ?: 30).coerceIn(0, 59),
            if (call.getString("unit", "kg") == "lb") "lb" else "kg")
        WeighIn.store(context, s)
        val next = if (on) WeighIn.schedule(context) else { WeighIn.cancel(context); 0L }
        call.resolve(JSObject().put("next", next).put("armed", WeighIn.isArmed(context)))
    }

    @PluginMethod
    fun requestNotify(call: PluginCall) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU && getPermissionState("notifications") != PermissionState.GRANTED) {
            requestPermissionForAlias("notifications", call, "notifyPermission")
            return
        }
        resolveNotify(call)
    }

    @PermissionCallback
    private fun notifyPermission(call: PluginCall) = resolveNotify(call)

    private fun resolveNotify(call: PluginCall) {
        val granted = NotificationManagerCompat.from(context).areNotificationsEnabled() &&
            (Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU || getPermissionState("notifications") == PermissionState.GRANTED)
        call.resolve(JSObject().put("granted", granted))
    }

    @PluginMethod
    fun take(call: PluginCall) {
        val a = WeighIn.take(context)
        val out = JSArray()
        for (i in 0 until a.length()) a.optJSONObject(i)?.let { out.put(it) }
        call.resolve(JSObject().put("entries", out))
    }

    @PluginMethod
    fun forget(call: PluginCall) {
        val a = call.getArray("ids") ?: JSArray()
        val ids = mutableSetOf<String>()
        for (i in 0 until a.length()) a.optString(i).takeIf { it.isNotEmpty() }?.let { ids.add(it) }
        WeighIn.forget(context, ids)
        call.resolve()
    }

    @PluginMethod
    fun setLogged(call: PluginCall) {
        WeighIn.setLogged(context, call.getString("date", "") ?: "")
        call.resolve()
    }
}
