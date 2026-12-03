package com.azizfitness.app

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import androidx.core.app.RemoteInput

/**
 * Weigh-in reminder alarm, "Log weight" direct reply and Undo (WeighIn.kt). Not exported: only Mizan's own
 * PendingIntents reach it. Runs while the web view sleeps.
 * Source of truth for the copy in android/app/src/main/java (checked by modules/weigh-in-remind/weigh-in-remind.test.js).
 */
class WeighInReceiver : BroadcastReceiver() {
    override fun onReceive(ctx: Context, intent: Intent) {
        when (intent.action) {
            WeighIn.ACTION_FIRE -> WeighIn.fire(ctx)
            WeighIn.ACTION_REPLY -> {
                val text = RemoteInput.getResultsFromIntent(intent)?.getCharSequence(WeighIn.KEY_REPLY)?.toString()
                WeighIn.reply(ctx, intent.getStringExtra("rid") ?: "", text)
            }
            WeighIn.ACTION_UNDO -> WeighIn.undo(ctx, intent.getStringExtra("id") ?: "")
        }
    }
}

/**
 * Alarms are lost on reboot (and can be after an update or a clock change): re-arm the weigh-in reminder, only when
 * the person turned it on. Exported for the system broadcasts below and does nothing else.
 */
class WeighInBootReceiver : BroadcastReceiver() {
    override fun onReceive(ctx: Context, intent: Intent) {
        when (intent.action) {
            Intent.ACTION_BOOT_COMPLETED, Intent.ACTION_MY_PACKAGE_REPLACED, Intent.ACTION_TIMEZONE_CHANGED, Intent.ACTION_TIME_CHANGED ->
                if (WeighIn.settings(ctx).on) WeighIn.schedule(ctx)
        }
    }
}
