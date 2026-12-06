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
 *   update({date, kcalEaten, kcalTarget, protein, proteinGoal, waterMl, waterGoalMl}) -> {count}   count = widgets on the home screen
 *   status() -> {count, canPin}
 *   requestPin() -> {asked}        Android's own "Add to home screen" sheet for this widget
 * Source of truth for the copy in android/app/src/main/java (checked by modules/home-widget/home-widget.test.js).
 */
@CapacitorPlugin(name = "HomeWidget")
class HomeWidgetPlugin : Plugin() {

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
