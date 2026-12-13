package com.azizfitness.app

import android.annotation.SuppressLint
import android.app.PendingIntent
import android.content.Intent
import android.os.Build
import android.service.quicksettings.Tile
import android.service.quicksettings.TileService

/**
 * Quick Settings tiles (modules/home-widget): pull down the notification shade, tap "+250 ml water" or "Start workout".
 * A tile only opens Mizan with the same action extra as the home-screen widget buttons, so the web app does the work
 * (HomeWidget.markAction → takeAction → hwAction) and shows Undo. Nothing is written here; no permission is needed.
 */
abstract class MizanTile(private val action: String, private val code: Int) : TileService() {
    override fun onStartListening() {
        qsTile?.let { it.state = Tile.STATE_INACTIVE; it.updateTile() }
    }

    @SuppressLint("StartActivityAndCollapseDeprecated")
    override fun onClick() {
        val i = Intent(this, MainActivity::class.java).setAction("com.azizfitness.app.TILE_" + action)
            .putExtra(HomeWidget.EXTRA_ACTION, action)
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP)
        if (Build.VERSION.SDK_INT >= 34) {
            startActivityAndCollapse(PendingIntent.getActivity(this, code, i, PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE))
        } else {
            @Suppress("DEPRECATION")
            startActivityAndCollapse(i)
        }
    }
}

class WaterTile : MizanTile("add-water", 7305)
class WorkoutTile : MizanTile("start-workout", 7306)
