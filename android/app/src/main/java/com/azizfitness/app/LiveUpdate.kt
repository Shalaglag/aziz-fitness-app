package com.azizfitness.app

import android.os.Build
import android.os.Bundle
import androidx.core.app.NotificationCompat

/**
 * Android 16 "Live Updates" (shown in Samsung's Now Bar on One UI 8 and as a status-bar chip): an ongoing
 * notification asks to be promoted with the extra android.requestPromotedOngoing. Only standard styles can be
 * promoted (no custom RemoteViews), so callers use it with a plain notification. Older phones ignore the extras.
 * Needs <uses-permission android:name="android.permission.POST_PROMOTED_NOTIFICATIONS" /> (normal permission).
 * Used by RestTimerPlugin (rest look "nowbar") and RunGpsService. Source of truth: modules/android-shell/android.
 */
object LiveUpdate {
    const val EXTRA_PROMOTE = "android.requestPromotedOngoing"
    const val EXTRA_CHIP = "android.shortCriticalText"

    fun supported(): Boolean = Build.VERSION.SDK_INT >= 36

    fun promote(b: NotificationCompat.Builder, chip: CharSequence? = null) {
        if (!supported()) return
        val x = Bundle()
        x.putBoolean(EXTRA_PROMOTE, true)
        if (chip != null) x.putCharSequence(EXTRA_CHIP, chip)
        b.addExtras(x)
    }
}
