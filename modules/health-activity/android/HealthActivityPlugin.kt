package com.azizfitness.app

import android.content.Context
import androidx.activity.result.ActivityResultLauncher
import androidx.health.connect.client.HealthConnectClient
import androidx.health.connect.client.PermissionController
import androidx.health.connect.client.aggregate.AggregateMetric
import androidx.health.connect.client.permission.HealthPermission
import androidx.health.connect.client.records.ActiveCaloriesBurnedRecord
import androidx.health.connect.client.records.BodyFatRecord
import androidx.health.connect.client.records.DistanceRecord
import androidx.health.connect.client.records.ExerciseSessionRecord
import androidx.health.connect.client.records.HeartRateRecord
import androidx.health.connect.client.records.RestingHeartRateRecord
import androidx.health.connect.client.records.SleepSessionRecord
import androidx.health.connect.client.records.StepsRecord
import androidx.health.connect.client.records.TotalCaloriesBurnedRecord
import androidx.health.connect.client.records.WeightRecord
import androidx.health.connect.client.request.AggregateGroupByPeriodRequest
import androidx.health.connect.client.request.ReadRecordsRequest
import androidx.health.connect.client.time.TimeRangeFilter
import androidx.work.Constraints
import androidx.work.ExistingPeriodicWorkPolicy
import androidx.work.NetworkType
import androidx.work.PeriodicWorkRequestBuilder
import androidx.work.WorkManager
import com.getcapacitor.JSObject
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.CapacitorPlugin
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import org.json.JSONArray
import org.json.JSONObject
import java.time.Instant
import java.time.LocalDate
import java.time.LocalDateTime
import java.time.Period
import java.time.ZoneId
import java.util.concurrent.TimeUnit

/**
 * Reads the day's activity from Health Connect for modules/health-activity/health-activity.js (the opt-in
 * "Activity for ChatGPT" sync). Read-only. Nothing here runs until the person switches the feature on in
 * Settings: no permission is asked and no background job exists before that.
 *
 * Daily numbers come from Health Connect's own aggregates, which merge phone + watch + several apps by its
 * priority list, so a walk recorded by both is counted once.
 *
 * The copy that is compiled lives next to MainActivity; this file is its source of truth and
 * modules/health-activity/health-activity.test.js checks the two are identical.
 */
object ActivityReader {
    const val BACKGROUND = "android.permission.health.READ_HEALTH_DATA_IN_BACKGROUND"
    const val HISTORY = "android.permission.health.READ_HEALTH_DATA_HISTORY"
    const val PREFS = "mizan_activity_sync"

    /** name used by the web side -> Health Connect read permission */
    val DATA: Map<String, String> = linkedMapOf(
        "steps" to HealthPermission.getReadPermission(StepsRecord::class),
        "distance" to HealthPermission.getReadPermission(DistanceRecord::class),
        "activeCalories" to HealthPermission.getReadPermission(ActiveCaloriesBurnedRecord::class),
        "totalCalories" to HealthPermission.getReadPermission(TotalCaloriesBurnedRecord::class),
        "exercise" to HealthPermission.getReadPermission(ExerciseSessionRecord::class),
        "heartRate" to HealthPermission.getReadPermission(HeartRateRecord::class),
        "restingHeartRate" to HealthPermission.getReadPermission(RestingHeartRateRecord::class),
        "sleep" to HealthPermission.getReadPermission(SleepSessionRecord::class),
        "weight" to HealthPermission.getReadPermission(WeightRecord::class),
        "bodyFat" to HealthPermission.getReadPermission(BodyFatRecord::class)
    )

    fun client(context: Context): HealthConnectClient? =
        if (HealthConnectClient.getSdkStatus(context) == HealthConnectClient.SDK_AVAILABLE)
            HealthConnectClient.getOrCreate(context) else null

    fun grantedJson(g: Set<String>): JSONObject {
        val o = JSONObject()
        DATA.forEach { (name, perm) -> o.put(name, g.contains(perm)) }
        o.put("background", g.contains(BACKGROUND))
        o.put("history", g.contains(HISTORY))
        return o
    }

    private fun day(days: JSONObject, date: String): JSONObject {
        val d = days.optJSONObject(date) ?: JSONObject().also { days.put(date, it) }
        if (!d.has("src")) d.put("src", JSONObject())
        return d
    }

    private suspend fun <T : Any> each(
        c: HealthConnectClient, metric: AggregateMetric<T>, start: LocalDateTime, end: LocalDateTime,
        days: JSONObject, srcKey: String, put: (JSONObject, T) -> Unit
    ) {
        val buckets = c.aggregateGroupByPeriod(
            AggregateGroupByPeriodRequest(setOf(metric), TimeRangeFilter.between(start, end), Period.ofDays(1))
        )
        for (b in buckets) {
            val v = b.result[metric] ?: continue
            val d = day(days, b.startTime.toLocalDate().toString())
            put(d, v)
            val origins = JSONArray()
            b.result.dataOrigins.forEach { origins.put(it.packageName) }
            d.getJSONObject("src").put(srcKey, origins)
        }
    }

    /**
     * One object per local day that has any reading: {steps, distanceM, activeKcal, totalKcal, exerciseMin,
     * hrAvg, hrMin, hrMax, restHr, src:{metric:[package]}}. A metric with no data is left out, never 0.
     * Metrics whose permission is missing are skipped; a metric that fails is named in errors.
     */
    suspend fun readDays(c: HealthConnectClient, g: Set<String>, from: LocalDate, toInclusive: LocalDate, errors: JSONArray): JSONObject {
        val days = JSONObject()
        val start = from.atStartOfDay()
        val end = toInclusive.plusDays(1).atStartOfDay()
        suspend fun guarded(name: String, block: suspend () -> Unit) {
            if (!g.contains(DATA[name])) return
            try { block() } catch (e: Exception) { errors.put(name + ": " + (e.message ?: e.javaClass.simpleName)) }
        }
        guarded("steps") { each(c, StepsRecord.COUNT_TOTAL, start, end, days, "steps") { d, v -> d.put("steps", v) } }
        guarded("distance") { each(c, DistanceRecord.DISTANCE_TOTAL, start, end, days, "distance") { d, v -> d.put("distanceM", Math.round(v.inMeters)) } }
        guarded("activeCalories") { each(c, ActiveCaloriesBurnedRecord.ACTIVE_CALORIES_TOTAL, start, end, days, "active") { d, v -> d.put("activeKcal", Math.round(v.inKilocalories)) } }
        guarded("totalCalories") { each(c, TotalCaloriesBurnedRecord.ENERGY_TOTAL, start, end, days, "total") { d, v -> d.put("totalKcal", Math.round(v.inKilocalories)) } }
        guarded("exercise") { each(c, ExerciseSessionRecord.EXERCISE_DURATION_TOTAL, start, end, days, "exercise") { d, v -> d.put("exerciseMin", v.toMinutes()) } }
        guarded("restingHeartRate") { each(c, RestingHeartRateRecord.BPM_AVG, start, end, days, "rest") { d, v -> d.put("restHr", v) } }
        guarded("heartRate") {
            val buckets = c.aggregateGroupByPeriod(
                AggregateGroupByPeriodRequest(setOf(HeartRateRecord.BPM_AVG, HeartRateRecord.BPM_MIN, HeartRateRecord.BPM_MAX), TimeRangeFilter.between(start, end), Period.ofDays(1))
            )
            for (b in buckets) {
                val avg = b.result[HeartRateRecord.BPM_AVG] ?: continue
                val d = day(days, b.startTime.toLocalDate().toString())
                d.put("hrAvg", avg)
                b.result[HeartRateRecord.BPM_MIN]?.let { d.put("hrMin", it) }
                b.result[HeartRateRecord.BPM_MAX]?.let { d.put("hrMax", it) }
                val origins = JSONArray()
                b.result.dataOrigins.forEach { origins.put(it.packageName) }
                d.getJSONObject("src").put("hr", origins)
            }
        }
        return days
    }
}

@CapacitorPlugin(name = "HealthActivity")
class HealthActivityPlugin : Plugin() {

    private val scope = CoroutineScope(Dispatchers.IO)
    private var permissionLauncher: ActivityResultLauncher<Set<String>>? = null
    private var pendingCall: PluginCall? = null

    override fun load() {
        val contract = PermissionController.createRequestPermissionResultContract()
        permissionLauncher = bridge.activity.registerForActivityResult(contract) { _ ->
            val call = pendingCall
            pendingCall = null
            if (call != null) answerStatus(call)
        }
    }

    private fun availability(): String = when (HealthConnectClient.getSdkStatus(context)) {
        HealthConnectClient.SDK_AVAILABLE -> "available"
        HealthConnectClient.SDK_UNAVAILABLE_PROVIDER_UPDATE_REQUIRED -> "not_installed"
        else -> "not_supported"
    }

    private fun answerStatus(call: PluginCall) {
        val c = ActivityReader.client(context)
        if (c == null) { call.resolve(JSObject().put("available", availability()).put("granted", JSONObject())); return }
        scope.launch {
            try {
                val g = c.permissionController.getGrantedPermissions()
                call.resolve(JSObject().put("available", "available").put("granted", ActivityReader.grantedJson(g)))
            } catch (e: Exception) { call.reject(e.message ?: "status failed") }
        }
    }

    /** status() → {available, granted:{steps, distance, …, background, history}}. Never opens anything. */
    @PluginMethod
    fun status(call: PluginCall) = answerStatus(call)

    /**
     * requestAccess({set}) opens Health Connect's own sheet and answers like status().
     * set "data" (default): the ten read permissions. set "extras": reading while the app is closed and
     * history older than 30 days; asked separately so the person can say no to those alone.
     */
    @PluginMethod
    fun requestAccess(call: PluginCall) {
        val c = ActivityReader.client(context) ?: return answerStatus(call)
        val wanted: Set<String> = if (call.getString("set") == "extras") setOf(ActivityReader.BACKGROUND, ActivityReader.HISTORY)
            else ActivityReader.DATA.values.toSet()
        scope.launch {
            try {
                if (c.permissionController.getGrantedPermissions().containsAll(wanted)) { answerStatus(call); return@launch }
                val launcher = permissionLauncher
                if (launcher == null) { call.reject("permission launcher not ready"); return@launch }
                if (pendingCall != null) { call.reject("a permission request is already open"); return@launch }
                pendingCall = call
                bridge.activity.runOnUiThread {
                    try { launcher.launch(wanted) } catch (e: Exception) { pendingCall = null; answerStatus(call) }
                }
            } catch (e: Exception) { call.reject(e.message ?: "requestAccess failed") }
        }
    }

    /**
     * read({startMs, endMs}) → {days:{date:{…}}, sessions:[{id,startMs,endMs,type,title,origin}],
     * bodyFat:[{timeMs,pct,origin}], weights:[{timeMs,kg,origin}], sleep:[{startMs,endMs,asleepMs,origin}],
     * granted, errors:[text], zone}. Only what is allowed is read.
     */
    @PluginMethod
    fun read(call: PluginCall) {
        val c = ActivityReader.client(context) ?: return call.reject("Health Connect unavailable")
        val zone = ZoneId.systemDefault()
        val endMs = call.getLong("endMs") ?: System.currentTimeMillis()
        val startMs = call.getLong("startMs") ?: (endMs - 3L * 86_400_000L)
        val from = Instant.ofEpochMilli(startMs).atZone(zone).toLocalDate()
        val to = Instant.ofEpochMilli(endMs).atZone(zone).toLocalDate()
        val range = TimeRangeFilter.between(from.atStartOfDay(zone).toInstant(), to.plusDays(1).atStartOfDay(zone).toInstant())
        scope.launch {
            try {
                val g = c.permissionController.getGrantedPermissions()
                val errors = JSONArray()
                val days = ActivityReader.readDays(c, g, from, to, errors)
                val sessions = JSONArray(); val fat = JSONArray(); val weights = JSONArray(); val sleep = JSONArray()
                if (g.contains(ActivityReader.DATA["exercise"])) try {
                    var token: String? = null
                    do {
                        val res = c.readRecords(ReadRecordsRequest(ExerciseSessionRecord::class, range, pageSize = 500, pageToken = token))
                        res.records.forEach { r ->
                            sessions.put(JSONObject().put("id", r.metadata.id).put("startMs", r.startTime.toEpochMilli()).put("endMs", r.endTime.toEpochMilli())
                                .put("type", r.exerciseType).put("title", r.title ?: "").put("origin", r.metadata.dataOrigin.packageName))
                        }
                        token = res.pageToken
                    } while (token != null)
                } catch (e: Exception) { errors.put("exercise sessions: " + (e.message ?: "failed")) }
                if (g.contains(ActivityReader.DATA["bodyFat"])) try {
                    var token: String? = null
                    do {
                        val res = c.readRecords(ReadRecordsRequest(BodyFatRecord::class, range, pageSize = 500, pageToken = token))
                        res.records.forEach { r -> fat.put(JSONObject().put("timeMs", r.time.toEpochMilli()).put("pct", r.percentage.value).put("origin", r.metadata.dataOrigin.packageName)) }
                        token = res.pageToken
                    } while (token != null)
                } catch (e: Exception) { errors.put("bodyFat: " + (e.message ?: "failed")) }
                if (g.contains(ActivityReader.DATA["weight"])) try {
                    var token: String? = null
                    do {
                        val res = c.readRecords(ReadRecordsRequest(WeightRecord::class, range, pageSize = 500, pageToken = token))
                        res.records.forEach { r -> weights.put(JSONObject().put("timeMs", r.time.toEpochMilli()).put("kg", r.weight.inKilograms).put("origin", r.metadata.dataOrigin.packageName)) }
                        token = res.pageToken
                    } while (token != null)
                } catch (e: Exception) { errors.put("weight: " + (e.message ?: "failed")) }
                if (g.contains(ActivityReader.DATA["sleep"])) try {
                    var token: String? = null
                    do {
                        val res = c.readRecords(ReadRecordsRequest(SleepSessionRecord::class, range, pageSize = 500, pageToken = token))
                        res.records.forEach { r ->
                            val whole = r.endTime.toEpochMilli() - r.startTime.toEpochMilli()
                            val asleep = if (r.stages.isEmpty()) whole else r.stages
                                .filter { it.stage != 1 && it.stage != 3 && it.stage != 7 }
                                .sumOf { it.endTime.toEpochMilli() - it.startTime.toEpochMilli() }
                            sleep.put(JSONObject().put("startMs", r.startTime.toEpochMilli()).put("endMs", r.endTime.toEpochMilli()).put("asleepMs", asleep).put("origin", r.metadata.dataOrigin.packageName))
                        }
                        token = res.pageToken
                    } while (token != null)
                } catch (e: Exception) { errors.put("sleep: " + (e.message ?: "failed")) }
                call.resolve(JSObject().put("days", days).put("sessions", sessions).put("bodyFat", fat).put("weights", weights).put("sleep", sleep)
                    .put("granted", ActivityReader.grantedJson(g)).put("errors", errors).put("zone", zone.id))
            } catch (e: SecurityException) { call.reject("permission denied: ${e.message}")
            } catch (e: Exception) { call.reject(e.message ?: "read failed") }
        }
    }

    /**
     * setBackground({enabled, refreshToken, apiKey, projectId, uid}): switches the every-6-hours sync on or off.
     * The sign-in is kept in this app's private storage (left out of device backups) and only ever sent to
     * Google's own sign-in and Firestore servers. Off cancels the job and forgets the sign-in.
     */
    @PluginMethod
    fun setBackground(call: PluginCall) {
        val p = context.getSharedPreferences(ActivityReader.PREFS, Context.MODE_PRIVATE)
        val wm = WorkManager.getInstance(context)
        val on = call.getBoolean("enabled", false) == true
        val refresh = call.getString("refreshToken"); val key = call.getString("apiKey")
        val project = call.getString("projectId"); val uid = call.getString("uid")
        if (!on || refresh.isNullOrEmpty() || key.isNullOrEmpty() || project.isNullOrEmpty() || uid.isNullOrEmpty()) {
            wm.cancelUniqueWork(ActivitySyncWorker.NAME)
            p.edit().clear().apply()
            call.resolve(JSObject().put("enabled", false)); return
        }
        p.edit().putBoolean("enabled", true).putString("refreshToken", refresh).putString("apiKey", key)
            .putString("projectId", project).putString("uid", uid).apply()
        val request = PeriodicWorkRequestBuilder<ActivitySyncWorker>(6, TimeUnit.HOURS)
            .setConstraints(Constraints.Builder().setRequiredNetworkType(NetworkType.CONNECTED).setRequiresBatteryNotLow(true).build())
            .build()
        wm.enqueueUniquePeriodicWork(ActivitySyncWorker.NAME, ExistingPeriodicWorkPolicy.KEEP, request)
        call.resolve(JSObject().put("enabled", true))
    }

    /** backgroundStatus() → {enabled, lastRunAt, lastOkAt, lastError} */
    @PluginMethod
    fun backgroundStatus(call: PluginCall) {
        val p = context.getSharedPreferences(ActivityReader.PREFS, Context.MODE_PRIVATE)
        call.resolve(JSObject().put("enabled", p.getBoolean("enabled", false)).put("lastRunAt", p.getLong("lastRunAt", 0L))
            .put("lastOkAt", p.getLong("lastOkAt", 0L)).put("lastError", p.getString("lastError", "") ?: ""))
    }
}
