package com.azizfitness.app

import android.content.Context
import androidx.work.CoroutineWorker
import androidx.work.WorkerParameters
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import org.json.JSONArray
import org.json.JSONObject
import java.io.IOException
import java.net.HttpURLConnection
import java.net.URL
import java.net.URLEncoder
import java.time.LocalDate

/**
 * Keeps today's and yesterday's activity numbers fresh in the person's own Firestore account while Mizan is
 * closed, so the ChatGPT plugin has them. Exists only after the person switched "Keep it fresh when Mizan is
 * closed" on (HealthActivityPlugin.setBackground) and allowed background reading in Health Connect.
 *
 * Cost: at most 4 runs a day, each one small read of Health Connect, one sign-in renewal and one Firestore
 * commit of 3 documents; only with a network and when the battery is not low. No wake locks, no alarms.
 * Source of truth: modules/health-activity/android (the test checks the compiled copy is identical).
 */
class ActivitySyncWorker(ctx: Context, params: WorkerParameters) : CoroutineWorker(ctx, params) {
    companion object { const val NAME = "mizan-activity-sync" }

    override suspend fun doWork(): Result {
        val p = applicationContext.getSharedPreferences(ActivityReader.PREFS, Context.MODE_PRIVATE)
        if (!p.getBoolean("enabled", false)) return Result.success()
        val refresh = p.getString("refreshToken", null) ?: return Result.success()
        val apiKey = p.getString("apiKey", null) ?: return Result.success()
        val project = p.getString("projectId", null) ?: return Result.success()
        val uid = p.getString("uid", null) ?: return Result.success()
        val now = System.currentTimeMillis()
        p.edit().putLong("lastRunAt", now).apply()
        return try {
            val c = ActivityReader.client(applicationContext) ?: return done(p, "Health Connect unavailable")
            val g = c.permissionController.getGrantedPermissions()
            if (!g.contains(ActivityReader.BACKGROUND)) return done(p, "Background reading is not allowed in Health Connect")
            val today = LocalDate.now()
            val errors = JSONArray()
            val days = ActivityReader.readDays(c, g, today.minusDays(1), today, errors, p.getString("source", "") ?: "")
            if (days.length() == 0) return done(p, if (errors.length() > 0) errors.getString(0) else "")
            withContext(Dispatchers.IO) {
                val tok = post("https://securetoken.googleapis.com/v1/token?key=" + URLEncoder.encode(apiKey, "UTF-8"),
                    "application/x-www-form-urlencoded", "grant_type=refresh_token&refresh_token=" + URLEncoder.encode(refresh, "UTF-8"), null)
                if (tok.first == 400 || tok.first == 401 || tok.first == 403) throw IllegalStateException("sign-in expired")
                if (tok.first != 200) throw IOException("sign-in renewal " + tok.first)
                val tj = JSONObject(tok.second)
                if (tj.optString("user_id") != uid) throw IllegalStateException("account changed")
                val root = "projects/$project/databases/(default)/documents"
                val writes = JSONArray()
                val names = days.keys()
                while (names.hasNext()) {
                    val date = names.next()
                    val d = days.getJSONObject(date)
                    val src = d.optJSONObject("src") ?: JSONObject()
                    d.remove("src")
                    d.put("date", date).put("at", now).put("via", "background")
                    val mask = JSONArray()
                    val keys = d.keys()
                    while (keys.hasNext()) mask.put(keys.next())
                    val fields = encodeMap(d)
                    val sk = src.keys()
                    val srcFields = JSONObject()
                    while (sk.hasNext()) { val k = sk.next(); mask.put("src.$k"); srcFields.put(k, encode(src.get(k))) }
                    if (srcFields.length() > 0) fields.put("src", JSONObject().put("mapValue", JSONObject().put("fields", srcFields)))
                    writes.put(JSONObject()
                        .put("update", JSONObject().put("name", "$root/users/$uid/activity/$date").put("fields", fields))
                        .put("updateMask", JSONObject().put("fieldPaths", mask)))
                }
                val meta = JSONObject().put("lastSyncAt", now).put("lastVia", "background").put("granted", ActivityReader.grantedJson(g))
                writes.put(JSONObject()
                    .put("update", JSONObject().put("name", "$root/users/$uid/prefs/activity").put("fields", encodeMap(meta)))
                    .put("updateMask", JSONObject().put("fieldPaths", JSONArray().put("lastSyncAt").put("lastVia").put("granted")))
                    .put("currentDocument", JSONObject().put("exists", true)))
                val res = post("https://firestore.googleapis.com/v1/$root:commit", "application/json",
                    JSONObject().put("writes", writes).toString(), tj.optString("id_token"))
                if (res.first == 401 || res.first == 403) throw IllegalStateException("not allowed")
                if (res.first == 400 || res.first == 404 || res.first == 409) throw IllegalStateException("activity sync is off for this account")
                if (res.first != 200) throw IOException("save " + res.first)
            }
            p.edit().putLong("lastOkAt", now).putString("lastError", "").apply()
            Result.success()
        } catch (e: IOException) {
            p.edit().putString("lastError", "No connection").apply()
            Result.retry()
        } catch (e: Exception) {
            done(p, e.message ?: "failed")
        }
    }

    private fun done(p: android.content.SharedPreferences, error: String): Result {
        p.edit().putString("lastError", error).apply()
        return Result.success()
    }

    private fun post(url: String, type: String, body: String, bearer: String?): Pair<Int, String> {
        val con = URL(url).openConnection() as HttpURLConnection
        try {
            con.requestMethod = "POST"; con.connectTimeout = 15000; con.readTimeout = 20000; con.doOutput = true
            con.setRequestProperty("Content-Type", type)
            if (bearer != null) con.setRequestProperty("Authorization", "Bearer $bearer")
            con.outputStream.use { it.write(body.toByteArray(Charsets.UTF_8)) }
            val code = con.responseCode
            val stream = if (code in 200..299) con.inputStream else con.errorStream
            val text = stream?.bufferedReader(Charsets.UTF_8)?.use { it.readText() } ?: ""
            return Pair(code, text)
        } finally { con.disconnect() }
    }

    private fun encodeMap(o: JSONObject): JSONObject {
        val f = JSONObject()
        val keys = o.keys()
        while (keys.hasNext()) { val k = keys.next(); f.put(k, encode(o.get(k))) }
        return f
    }

    /** JSON value -> Firestore REST value */
    private fun encode(v: Any?): JSONObject = when (v) {
        null, JSONObject.NULL -> JSONObject().put("nullValue", JSONObject.NULL)
        is Boolean -> JSONObject().put("booleanValue", v)
        is Int -> JSONObject().put("integerValue", v.toString())
        is Long -> JSONObject().put("integerValue", v.toString())
        is Number -> JSONObject().put("doubleValue", v.toDouble())
        is JSONArray -> { val a = JSONArray(); for (i in 0 until v.length()) a.put(encode(v.get(i))); JSONObject().put("arrayValue", JSONObject().put("values", a)) }
        is JSONObject -> JSONObject().put("mapValue", JSONObject().put("fields", encodeMap(v)))
        else -> JSONObject().put("stringValue", v.toString())
    }
}
