package com.azizfitness.app

import androidx.activity.result.ActivityResultLauncher
import androidx.activity.result.IntentSenderRequest
import androidx.activity.result.contract.ActivityResultContracts
import com.getcapacitor.JSObject
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.CapacitorPlugin
import com.google.android.gms.auth.api.identity.AuthorizationRequest
import com.google.android.gms.auth.api.identity.Identity
import com.google.android.gms.common.api.Scope
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import org.json.JSONObject
import java.net.HttpURLConnection
import java.net.URL
import java.net.URLEncoder

/**
 * Weekly backup to the person's own Google Drive (modules/drive-backup). Scope drive.file only: Mizan can see
 * and change only the files it made itself, never the rest of the Drive. Google's own consent sheet asks once
 * (AuthorizationClient, no client secret in the APK). Files go in a "Mizan backups" folder; the newest `keep`
 * backups stay, older Mizan backups are deleted. Nothing else on the Drive is touched.
 *
 *   authorize({interactive}) -> {granted, needsConsent?}   interactive:false never shows UI
 *   upload({name, text, keep}) -> {id, name, deleted}       needs a granted authorization (rejects "needs-consent")
 *   revoke() -> {}                                          forgets the access (Settings › switch off)
 * Source of truth: modules/drive-backup/android/DriveBackupPlugin.kt (copy next to MainActivity, checked by the test).
 */
@CapacitorPlugin(name = "DriveBackup")
class DriveBackupPlugin : Plugin() {

    private val io = CoroutineScope(Dispatchers.IO)
    private val scopes = listOf(Scope("https://www.googleapis.com/auth/drive.file"))
    private var consentLauncher: ActivityResultLauncher<IntentSenderRequest>? = null
    private var pendingCall: PluginCall? = null
    private val folderName = "Mizan backups"

    override fun load() {
        consentLauncher = bridge.activity.registerForActivityResult(ActivityResultContracts.StartIntentSenderForResult()) { ar ->
            val call = pendingCall
            pendingCall = null
            if (call == null) return@registerForActivityResult
            try {
                val res = Identity.getAuthorizationClient(bridge.activity).getAuthorizationResultFromIntent(ar.data)
                call.resolve(JSObject().put("granted", res.accessToken != null))
            } catch (e: Exception) {
                call.resolve(JSObject().put("granted", false).put("error", e.message ?: "cancelled"))
            }
        }
    }

    /**
     * Ask for drive.file ONLY. By default Google adds every scope this app was granted before (incremental auth), and
     * the Google Health nutrition scope (modules/google-health) may not be requested together with any other scope:
     * Google answered "Error 400: invalid_request, scopes that cannot be requested together" (Aziz, Dec 13 2026).
     * setOptOutIncludingGrantedScopes(true) turns that off; called by reflection so an older Play services library
     * still builds.
     */
    private fun driveOnly(b: AuthorizationRequest.Builder): AuthorizationRequest.Builder =
        try { b.javaClass.getMethod("setOptOutIncludingGrantedScopes", Boolean::class.javaPrimitiveType).invoke(b, true) as AuthorizationRequest.Builder }
        catch (e: Exception) { b }

    private fun withToken(interactive: Boolean, call: PluginCall, onToken: (String) -> Unit) {
        val request = driveOnly(AuthorizationRequest.builder().setRequestedScopes(scopes)).build()
        Identity.getAuthorizationClient(bridge.activity).authorize(request)
            .addOnSuccessListener { result ->
                val token = result.accessToken
                if (result.hasResolution() || token == null) {
                    val pi = result.pendingIntent
                    val launcher = consentLauncher
                    if (!interactive || pi == null || launcher == null) call.reject("Google Drive access is not allowed yet", "needs-consent")
                    else { pendingCall = call; launcher.launch(IntentSenderRequest.Builder(pi.intentSender).build()) }
                } else onToken(token)
            }
            .addOnFailureListener { e -> call.reject(e.message ?: "authorize failed", "failed") }
    }

    @PluginMethod
    fun authorize(call: PluginCall) {
        val interactive = call.getBoolean("interactive", false) ?: false
        withToken(interactive, call) { call.resolve(JSObject().put("granted", true)) }
    }

    @PluginMethod
    fun upload(call: PluginCall) {
        val name = call.getString("name")?.takeIf { it.matches(Regex("[A-Za-z0-9 ._-]{1,80}")) } ?: return call.reject("bad name", "failed")
        val text = call.getString("text") ?: return call.reject("nothing to save", "failed")
        val keep = (call.getInt("keep") ?: 4).coerceIn(1, 20)
        withToken(false, call) { token ->
            io.launch {
                try {
                    val folder = findOrMakeFolder(token)
                    val id = uploadFile(token, folder, name, text)
                    val deleted = prune(token, folder, keep)
                    call.resolve(JSObject().put("id", id).put("name", name).put("deleted", deleted))
                } catch (e: Exception) { call.reject(e.message ?: "upload failed", "failed") }
            }
        }
    }

    @PluginMethod
    fun revoke(call: PluginCall) {
        withToken(false, call) { token ->
            io.launch {
                try { request("POST", "https://oauth2.googleapis.com/revoke?token=" + enc(token), token, null, null) } catch (e: Exception) { }
                call.resolve(JSObject())
            }
        }
    }

    private fun enc(s: String) = URLEncoder.encode(s, "UTF-8")

    private fun request(method: String, url: String, token: String, body: String?, contentType: String?): String {
        val c = URL(url).openConnection() as HttpURLConnection
        c.requestMethod = method
        c.connectTimeout = 15000; c.readTimeout = 60000
        c.setRequestProperty("Authorization", "Bearer $token")
        if (body != null) {
            c.doOutput = true
            c.setRequestProperty("Content-Type", contentType ?: "application/json; charset=UTF-8")
            c.outputStream.use { it.write(body.toByteArray(Charsets.UTF_8)) }
        }
        val code = c.responseCode
        val out = (if (code in 200..299) c.inputStream else c.errorStream)?.bufferedReader()?.use { it.readText() } ?: ""
        if (code !in 200..299) throw Exception("Google Drive answered $code: " + out.take(200))
        return out
    }

    private fun findOrMakeFolder(token: String): String {
        val q = "mimeType='application/vnd.google-apps.folder' and name='$folderName' and trashed=false"
        val list = JSONObject(request("GET", "https://www.googleapis.com/drive/v3/files?fields=files(id)&q=" + enc(q), token, null, null)).optJSONArray("files")
        if (list != null && list.length() > 0) return list.getJSONObject(0).getString("id")
        val meta = JSONObject().put("name", folderName).put("mimeType", "application/vnd.google-apps.folder")
        return JSONObject(request("POST", "https://www.googleapis.com/drive/v3/files?fields=id", token, meta.toString(), null)).getString("id")
    }

    private fun uploadFile(token: String, folder: String, name: String, text: String): String {
        val boundary = "mizan" + System.currentTimeMillis()
        val meta = JSONObject().put("name", name).put("mimeType", "application/json").put("parents", org.json.JSONArray().put(folder))
        val body = "--$boundary\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n$meta\r\n--$boundary\r\nContent-Type: application/json\r\n\r\n$text\r\n--$boundary--"
        return JSONObject(request("POST", "https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id", token, body, "multipart/related; boundary=$boundary")).getString("id")
    }

    /** Keeps the newest `keep` Mizan backups in the folder; returns how many older ones were deleted. */
    private fun prune(token: String, folder: String, keep: Int): Int {
        val q = "'$folder' in parents and trashed=false and name contains 'Mizan backup'"
        val files = JSONObject(request("GET", "https://www.googleapis.com/drive/v3/files?orderBy=createdTime%20desc&pageSize=50&fields=files(id)&q=" + enc(q), token, null, null)).optJSONArray("files") ?: return 0
        var n = 0
        for (i in keep until files.length()) {
            try { request("DELETE", "https://www.googleapis.com/drive/v3/files/" + files.getJSONObject(i).getString("id"), token, null, null); n++ } catch (e: Exception) { }
        }
        return n
    }
}
