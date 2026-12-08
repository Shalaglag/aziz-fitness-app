package com.azizfitness.app

import android.app.AppOpsManager
import android.app.usage.UsageEvents
import android.app.usage.UsageStatsManager
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.os.Process
import android.provider.Settings
import com.getcapacitor.JSArray
import com.getcapacitor.JSObject
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.CapacitorPlugin

/**
 * Bridge for modules/phone-sleep: the times the screen went on/off and the phone was unlocked/locked, so the web app
 * can estimate last night's sleep as the long stretch without phone use. Nothing else is read: no app names, no
 * notifications, no content. Needs Android's "usage access", which only the person can turn on in system settings;
 * the web app calls this only after they switched the estimate on.
 *   hasAccess() -> {granted}
 *   openAccess()                      the system "Usage data access" page (Mizan's own row where the phone allows it)
 *   screenEvents({startMs, endMs}) -> {events:[{t, k}]}   k = "on" | "off" | "lock" | "unlock", oldest first
 * Source of truth for the copy in android/app/src/main/java (checked by modules/phone-sleep/phone-sleep.test.js).
 */
@CapacitorPlugin(name = "PhoneSleep")
class PhoneSleepPlugin : Plugin() {

    private fun granted(): Boolean {
        val ops = context.getSystemService(Context.APP_OPS_SERVICE) as AppOpsManager
        val mode = if (Build.VERSION.SDK_INT >= 29)
            ops.unsafeCheckOpNoThrow(AppOpsManager.OPSTR_GET_USAGE_STATS, Process.myUid(), context.packageName)
        else
            @Suppress("DEPRECATION") ops.checkOpNoThrow(AppOpsManager.OPSTR_GET_USAGE_STATS, Process.myUid(), context.packageName)
        return mode == AppOpsManager.MODE_ALLOWED
    }

    @PluginMethod
    fun hasAccess(call: PluginCall) {
        try { call.resolve(JSObject().put("granted", granted())) } catch (e: Exception) { call.resolve(JSObject().put("granted", false)) }
    }

    @PluginMethod
    fun openAccess(call: PluginCall) {
        try {
            val own = Intent(Settings.ACTION_USAGE_ACCESS_SETTINGS, Uri.parse("package:" + context.packageName))
            try { activity.startActivity(own) } catch (e: Exception) { activity.startActivity(Intent(Settings.ACTION_USAGE_ACCESS_SETTINGS)) }
            call.resolve()
        } catch (e: Exception) { call.reject(e.message ?: "openAccess failed") }
    }

    @PluginMethod
    fun screenEvents(call: PluginCall) {
        val end = call.getLong("endMs") ?: System.currentTimeMillis()
        val start = call.getLong("startMs") ?: (end - 48L * 3_600_000L)
        Thread {
            try {
                if (!granted()) { call.reject("usage access not granted"); return@Thread }
                val usm = context.getSystemService(Context.USAGE_STATS_SERVICE) as UsageStatsManager
                val events = usm.queryEvents(start, end)
                val e = UsageEvents.Event()
                val out = JSArray()
                while (events.hasNextEvent()) {
                    events.getNextEvent(e)
                    // 15 SCREEN_INTERACTIVE, 16 SCREEN_NON_INTERACTIVE, 17 KEYGUARD_SHOWN, 18 KEYGUARD_HIDDEN (Android 9+)
                    val k = when (e.eventType) { 15 -> "on"; 16 -> "off"; 17 -> "lock"; 18 -> "unlock"; else -> null }
                    if (k != null) out.put(JSObject().put("t", e.timeStamp).put("k", k))
                }
                call.resolve(JSObject().put("events", out))
            } catch (ex: Exception) { call.reject(ex.message ?: "screenEvents failed") }
        }.start()
    }
}
