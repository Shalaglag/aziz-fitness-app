package com.azizfitness.app

import android.appwidget.AppWidgetManager
import android.content.ComponentName
import com.getcapacitor.JSObject
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.CapacitorPlugin

/**
 * Bridge for modules/home-widget (drawing in HomeWidget.kt).
 *   update({date, kcal*, protein*, carbs*, fat*, water*, dayLabel, training, wk*, last*, week}) -> {count}   count = Mizan widgets on the home screen
 *   status() -> {count, canPin}
 *   requestPin() -> {asked}        Android's own "Add to home screen" sheet for this widget
 *   takeWater() -> {entries:[{date, ml, at}]}   water added on the widget since Mizan last took it (once)
 *   event "water"                  water was added on the widget while Mizan runs
 *   takeAction() -> {action}       a widget button that opened Mizan: "add-water" | "log-food" | "start-workout" (once)
 *   event "action"                 a widget button was tapped while Mizan was already running
 * Source of truth for the copy in android/app/src/main/java (checked by modules/home-widget/home-widget.test.js).
 */
@CapacitorPlugin(name = "HomeWidget")
class HomeWidgetPlugin : Plugin() {

    override fun load() {
        HomeWidget.markAction(context, activity?.intent)   // a widget button started Mizan
        HomeWidget.onWater = { notifyListeners("water", JSObject()) }
    }

    @PluginMethod
    fun takeWater(call: PluginCall) {
        try { call.resolve(JSObject().put("entries", HomeWidget.takeWater(context))) } catch (e: Exception) { call.reject(e.message ?: "takeWater failed") }
    }

    override fun handleOnNewIntent(intent: android.content.Intent) {
        super.handleOnNewIntent(intent)
        HomeWidget.markAction(context, intent)
        notifyListeners("action", JSObject())
    }

    @PluginMethod
    fun takeAction(call: PluginCall) { call.resolve(JSObject().put("action", HomeWidget.takeAction(context))) }

    @PluginMethod
    fun update(call: PluginCall) {
        try {
            HomeWidget.store(context, call.data.toString())
            HomeWidget.refresh(context)
            call.resolve(JSObject().put("count", HomeWidget.count(context)))
        } catch (e: Exception) { call.reject(e.message ?: "update failed") }
    }

    @PluginMethod
    fun status(call: PluginCall) {
        try {
            val manager = AppWidgetManager.getInstance(context)
            call.resolve(JSObject().put("count", HomeWidget.count(context)).put("canPin", manager.isRequestPinAppWidgetSupported))
        } catch (e: Exception) { call.reject(e.message ?: "status failed") }
    }

    @PluginMethod
    fun requestPin(call: PluginCall) {
        try {
            val manager = AppWidgetManager.getInstance(context)
            if (!manager.isRequestPinAppWidgetSupported) { call.resolve(JSObject().put("asked", false)); return }
            val asked = manager.requestPinAppWidget(ComponentName(context, HomeWidget::class.java), null, null)
            call.resolve(JSObject().put("asked", asked))
        } catch (e: Exception) { call.reject(e.message ?: "requestPin failed") }
    }
}
