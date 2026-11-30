package com.azizfitness.app

import android.app.Activity
import android.content.Intent
import android.net.Uri
import android.provider.DocumentsContract
import android.util.Base64
import androidx.activity.result.ActivityResult
import com.getcapacitor.JSObject
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.ActivityCallback
import com.getcapacitor.annotation.CapacitorPlugin
import java.io.OutputStream
import java.util.concurrent.ConcurrentHashMap

/**
 * Saves a file the user picks a place for (Android's own "Save to" screen: Downloads, Drive, a USB stick).
 * Used by modules/data-io (backups, the photo archive, CSV exports) because the WebView can't download files.
 * No storage permission is needed: the system picker grants access to the one file the user creates.
 *
 *   create({ filename, mime }) -> { id, name }  after the user picked a place; rejects "cancelled" if they backed out
 *   write({ id, data })        -> {}            appends base64 `data` (call it in chunks for big files)
 *   close({ id })              -> { bytes }     finishes the file (cloud providers upload on close)
 *   abort({ id })              -> {}            closes and deletes the half-written file
 *
 * Registered in MainActivity before super.onCreate. The compiled copy lives next to MainActivity;
 * this file is the source of truth and modules/data-io/data-io.test.js checks they are identical.
 */
@CapacitorPlugin(name = "FileSave")
class FileSavePlugin : Plugin() {

    private class Open(val uri: Uri, val out: OutputStream) { var bytes = 0L }
    private val open = ConcurrentHashMap<String, Open>()
    private var next = 0

    @PluginMethod
    fun create(call: PluginCall) {
        val name = call.getString("filename") ?: "mizan-file"
        val intent = Intent(Intent.ACTION_CREATE_DOCUMENT).apply {
            addCategory(Intent.CATEGORY_OPENABLE)
            type = call.getString("mime") ?: "application/octet-stream"
            putExtra(Intent.EXTRA_TITLE, name)
        }
        startActivityForResult(call, intent, "created")
    }

    @ActivityCallback
    private fun created(call: PluginCall?, result: ActivityResult) {
        if (call == null) return
        val uri = result.data?.data
        if (result.resultCode != Activity.RESULT_OK || uri == null) { call.reject("Not saved", "cancelled"); return }
        try {
            val out = context.contentResolver.openOutputStream(uri, "wt") ?: throw IllegalStateException("no stream")
            val id = "f" + (++next)
            open[id] = Open(uri, out)
            call.resolve(JSObject().put("id", id).put("name", displayName(uri) ?: call.getString("filename")))
        } catch (e: Exception) {
            call.reject(e.message ?: "Could not open the file", "io")
        }
    }

    @PluginMethod
    fun write(call: PluginCall) {
        val f = open[call.getString("id") ?: ""] ?: return call.reject("File is not open", "closed")
        try {
            val bytes = Base64.decode(call.getString("data") ?: "", Base64.DEFAULT)
            f.out.write(bytes); f.bytes += bytes.size
            call.resolve()
        } catch (e: Exception) { call.reject(e.message ?: "Write failed", "io") }
    }

    @PluginMethod
    fun close(call: PluginCall) {
        val f = open.remove(call.getString("id") ?: "") ?: return call.reject("File is not open", "closed")
        try { f.out.flush(); f.out.close(); call.resolve(JSObject().put("bytes", f.bytes)) }
        catch (e: Exception) { call.reject(e.message ?: "Could not finish the file", "io") }
    }

    @PluginMethod
    fun abort(call: PluginCall) {
        val f = open.remove(call.getString("id") ?: "")
        if (f != null) {
            try { f.out.close() } catch (_: Exception) {}
            try { DocumentsContract.deleteDocument(context.contentResolver, f.uri) } catch (_: Exception) {}
        }
        call.resolve()
    }

    private fun displayName(uri: Uri): String? = try {
        context.contentResolver.query(uri, arrayOf(android.provider.OpenableColumns.DISPLAY_NAME), null, null, null)
            ?.use { c -> if (c.moveToFirst()) c.getString(0) else null }
    } catch (_: Exception) { null }
}
