package com.azizfitness.app

import android.content.Context
import android.content.res.Configuration
import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.LinearGradient
import android.graphics.Paint
import android.graphics.Shader
import android.view.View
import android.view.ViewGroup
import android.widget.FrameLayout
import android.widget.RemoteViews
import android.widget.TextView
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import java.io.File
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith

/**
 * Draws every Mizan home screen widget (modules/home-widget) the way a launcher does (RemoteViews.apply) at Samsung
 * One UI cell sizes, in light and dark, onto a wallpaper, and saves PNGs to files/widgets/ for the
 * "Widget preview" workflow. Fails when a text line is cut off (ellipsized) or any view sticks out of the widget at a size the widget allows.
 * Run: ./gradlew connectedDebugAndroidTest -Pandroid.testInstrumentationRunnerArguments.class=com.azizfitness.app.WidgetRenderTest
 */
@RunWith(AndroidJUnit4::class)
class WidgetRenderTest {
    private val app: Context = InstrumentationRegistry.getInstrumentation().targetContext

    private fun sample() {
        val today = SimpleDateFormat("yyyy-MM-dd", Locale.US).format(Date())
        val last = SimpleDateFormat("yyyy-MM-dd", Locale.US).format(Date(System.currentTimeMillis() - 86_400_000L))
        HomeWidget.store(app, """{"date":"$today","kcalEaten":1240,"kcalTarget":2000,"protein":112,"proteinGoal":160,"carbs":128,"carbsGoal":220,
            "fat":41,"fatGoal":70,"waterMl":1600,"waterGoalMl":3500,"dayLabel":"Push A day","training":true,"wkToday":"Push A","wkExercises":6,
            "wkDoneToday":false,"lastName":"Lower B","lastDate":"$last","lastMin":42,"lastSets":18,"week":"1101012"}""")
    }

    private fun mode(night: Boolean): Context {
        val c = Configuration(app.resources.configuration)
        c.uiMode = (c.uiMode and Configuration.UI_MODE_NIGHT_MASK.inv()) or (if (night) Configuration.UI_MODE_NIGHT_YES else Configuration.UI_MODE_NIGHT_NO)
        return app.createConfigurationContext(c)
    }

    private fun clipped(v: View): List<String> {
        if (v is TextView && v.visibility == View.VISIBLE) {
            val l = v.layout
            if (l != null && (0 until l.lineCount).any { l.getEllipsisCount(it) > 0 }) return listOf(v.text.toString())
        }
        if (v is ViewGroup) return (0 until v.childCount).flatMap { clipped(v.getChildAt(it)) }
        return emptyList()
    }

    /** Visible views that stick out of the widget (cut off by the launcher), e.g. a bar row below the bottom edge. */
    private fun outside(v: View, x: Int, y: Int, w: Int, h: Int, slack: Int): List<String> {
        if (v.visibility != View.VISIBLE || v.width == 0 || v.height == 0) return emptyList()
        val l = x + v.left; val t = y + v.top
        val squeezed = v is TextView && v.layout != null && v.height + slack < v.layout.height + v.totalPaddingTop + v.totalPaddingBottom
        val me = if (squeezed || l < -slack || t < -slack || l + v.width > w + slack || t + v.height > h + slack)
            listOf((if (v is TextView) "\"" + v.text + "\"" else v.javaClass.simpleName + (if (v.id > 0) "#" + v.resources.getResourceEntryName(v.id) else "")) + " out of bounds") else emptyList()
        if (v is ViewGroup) return me + (0 until v.childCount).flatMap { outside(v.getChildAt(it), l, t, w, h, slack) }
        return me
    }

    private fun shoot(name: String, wDp: Int, hDp: Int, night: Boolean, make: (Context) -> RemoteViews): List<String> {
        val ctx = mode(night); val dp = ctx.resources.displayMetrics.density
        val w = (wDp * dp).toInt(); val h = (hDp * dp).toInt(); val pad = (16 * dp).toInt()
        val host = FrameLayout(ctx)
        val view = make(ctx).apply(ctx, host)
        host.addView(view, FrameLayout.LayoutParams(w, h))
        view.measure(View.MeasureSpec.makeMeasureSpec(w, View.MeasureSpec.EXACTLY), View.MeasureSpec.makeMeasureSpec(h, View.MeasureSpec.EXACTLY))
        view.layout(0, 0, w, h)
        val bmp = Bitmap.createBitmap(w + 2 * pad, h + 2 * pad, Bitmap.Config.ARGB_8888)
        val c = Canvas(bmp)
        val wall = if (night) intArrayOf(0xFF1D2B4A.toInt(), 0xFF3B2A4F.toInt(), 0xFF0D1220.toInt()) else intArrayOf(0xFFCFE3F3.toInt(), 0xFFF3D9C9.toInt(), 0xFFE9E0F5.toInt())
        c.drawRect(0f, 0f, bmp.width.toFloat(), bmp.height.toFloat(), Paint().apply { shader = LinearGradient(0f, 0f, bmp.width.toFloat(), bmp.height.toFloat(), wall, null, Shader.TileMode.CLAMP) })
        c.translate(pad.toFloat(), pad.toFloat()); view.draw(c)
        val dir = File(app.getExternalFilesDir(null), "widgets").apply { mkdirs() }
        File(dir, "$name-${wDp}x$hDp-${if (night) "dark" else "light"}.png").outputStream().use { bmp.compress(Bitmap.CompressFormat.PNG, 100, it) }
        val slack = (2 * dp).toInt()
        val off = (0 until (view as? ViewGroup)?.childCount.let { it ?: 0 }).flatMap { outside((view as ViewGroup).getChildAt(it), 0, 0, w, h, slack) }
        return clipped(view).map { "$name ${wDp}x$hDp: \"$it\" cut" } + off.map { "$name ${wDp}x$hDp: $it" }
    }

    @Test
    fun drawsEveryWidgetAtPhoneSizes() {
        sample()
        val cut = mutableListOf<String>()
        for (night in listOf(false, true)) {
            // Nutrition: 4x2 on One UI phones (two heights), 4x1, and squeezed to 3x2 and 2x2.
            for ((w, h) in listOf(340 to 180, 340 to 150, 340 to 120, 340 to 80, 260 to 170, 170 to 170))
                cut += shoot("nutrition", w, h, night) { HomeWidget.nutritionFor(it, w, h) }
            for ((w, h) in listOf(170 to 170, 150 to 150)) {
                cut += shoot("compact", w, h, night) { HomeWidget.compact(it) }
                cut += shoot("water", w, h, night) { HomeWidget.waterViews(it, h) }
            }
            for ((w, h) in listOf(340 to 180, 340 to 150, 300 to 120))
                cut += shoot("workout", w, h, night) { HomeWidget.workout(it, h) }
        }
        assertTrue("Text cut off: " + cut.distinct().joinToString("; "), cut.isEmpty())
    }
}
