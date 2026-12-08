package com.azizfitness.app

import android.Manifest
import android.annotation.SuppressLint
import android.bluetooth.BluetoothAdapter
import android.bluetooth.BluetoothDevice
import android.bluetooth.BluetoothGatt
import android.bluetooth.BluetoothGattCallback
import android.bluetooth.BluetoothGattCharacteristic
import android.bluetooth.BluetoothGattDescriptor
import android.bluetooth.BluetoothManager
import android.bluetooth.BluetoothProfile
import android.bluetooth.BluetoothStatusCodes
import android.bluetooth.le.ScanCallback
import android.bluetooth.le.ScanResult
import android.bluetooth.le.ScanSettings
import android.content.Context
import android.os.Build
import android.os.Handler
import android.os.Looper
import com.getcapacitor.JSArray
import com.getcapacitor.JSObject
import com.getcapacitor.PermissionState
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.CapacitorPlugin
import com.getcapacitor.annotation.Permission
import com.getcapacitor.annotation.PermissionCallback
import java.util.UUID

/**
 * WaterH smart bottle over Bluetooth LE, for modules/bottle-ble/bottle-ble.js (which does all the parsing).
 * The bottle notifies every sip on service 0xFFE0 / characteristic 0xFFE4 and replays saved sips after a subscribe.
 * This plugin only finds the bottle, subscribes and hands the raw bytes to the web side.
 *
 *   status()            -> snapshot
 *   requestAccess()     -> snapshot (asks for Nearby devices on Android 12+, Location on older phones)
 *   start({address})    -> snapshot; finds a device named WATERH… (or the remembered address), connects, subscribes.
 *                          Idempotent. Looks again by itself after a drop while the app is on screen.
 *   read({after, session}) -> snapshot + packets:[{seq, at, hex}] newer than `after` (all of them when `session` differs)
 *   write({hex})        -> sends up to 20 bytes to the bottle's command characteristic (0xFFE5 / 0xFFE9); rejects
 *                          "not-connected" or "busy". The web side builds the commands and spaces them out.
 *   stop()              -> disconnects and stops looking
 *   events: "packet" {seq}, "state" snapshot
 *   snapshot = {state, detail, name, address, session, seq, running, granted, canWrite}
 *   state: idle | scanning | connecting | connected | listening | lost | not-found | bt-off | no-permission |
 *          unknown-bottle (detail = the services it does have) | error (detail = why)
 *
 * Nothing runs until the web side calls start(), which it only does for an account that switched the feature on.
 * No foreground service: the connection lives while the app's process does. Registered in MainActivity.
 */
@SuppressLint("MissingPermission")
@CapacitorPlugin(
    name = "WaterBottle",
    permissions = [
        Permission(alias = "bluetooth", strings = ["android.permission.BLUETOOTH_SCAN", "android.permission.BLUETOOTH_CONNECT"]),
        Permission(alias = "btlocation", strings = [Manifest.permission.ACCESS_FINE_LOCATION])
    ]
)
class WaterBottlePlugin : Plugin() {
    private val main = Handler(Looper.getMainLooper())
    private val session = System.currentTimeMillis()
    private val packets = ArrayList<Triple<Int, Long, String>>()
    private var seq = 0
    private var running = false
    private var foreground = true
    private var state = "idle"
    private var detail = ""
    private var name = ""
    private var address = ""
    private var wanted = ""
    private var gatt: BluetoothGatt? = null
    private var scanCb: ScanCallback? = null
    private var discovering = false

    private val service = short(0xFFE0)
    private val drinkLog = short(0xFFE4)
    private val cccd = short(0x2902)
    private val commandService = short(0xFFE5)
    private val command = short(0xFFE9)
    private var canWrite = false

    private fun short(id: Int): UUID = UUID.fromString(String.format("0000%04x-0000-1000-8000-00805f9b34fb", id))
    private fun label(u: UUID): String { val s = u.toString(); return if (s.endsWith("-0000-1000-8000-00805f9b34fb")) s.substring(4, 8) else s }
    private fun alias() = if (Build.VERSION.SDK_INT >= 31) "bluetooth" else "btlocation"
    private fun granted() = getPermissionState(alias()) == PermissionState.GRANTED
    private fun manager() = context.getSystemService(Context.BLUETOOTH_SERVICE) as? BluetoothManager
    private fun adapter(): BluetoothAdapter? = manager()?.adapter

    private fun snapshot(): JSObject = JSObject().put("state", state).put("detail", detail).put("name", name).put("address", address)
        .put("session", session).put("seq", seq).put("running", running).put("granted", granted()).put("canWrite", canWrite)

    private fun setState(s: String, d: String = "") {
        state = s; detail = d
        notifyListeners("state", snapshot())
    }

    private val scanTimeout = Runnable { if (scanCb != null) { stopScan(); setState("not-found"); retryLater() } }
    private val connectTimeout = Runnable { if (state == "connecting") { drop(); setState("not-found"); retryLater() } }
    private val retry = Runnable { scan() }
    private fun retryLater() { main.removeCallbacks(retry); if (running && foreground) main.postDelayed(retry, 45000) }

    private fun matches(n: String?, a: String?): Boolean =
        if (wanted.isNotEmpty()) wanted.equals(a, ignoreCase = true) else n != null && n.startsWith("WATERH", ignoreCase = true)

    private fun stopScan() {
        main.removeCallbacks(scanTimeout)
        val cb = scanCb ?: return
        scanCb = null
        try { adapter()?.bluetoothLeScanner?.stopScan(cb) } catch (_: Exception) {}
    }

    private fun scan() {
        if (!running || !foreground || gatt != null || scanCb != null) return
        val ad = adapter()
        if (ad == null || !ad.isEnabled) { setState("bt-off"); retryLater(); return }
        // Already connected to the phone through another app (WaterH's own): share that link, it will not advertise.
        try {
            for (d in manager()?.getConnectedDevices(BluetoothProfile.GATT) ?: emptyList()) {
                val n = try { d.name } catch (_: Exception) { null }
                if (matches(n, d.address)) { connect(d, n); return }
            }
        } catch (_: Exception) {}
        val scanner = ad.bluetoothLeScanner
        if (scanner == null) { setState("bt-off"); retryLater(); return }
        val cb = object : ScanCallback() {
            override fun onScanResult(callbackType: Int, result: ScanResult) {
                val n = result.scanRecord?.deviceName ?: try { result.device.name } catch (_: Exception) { null }
                if (!matches(n, result.device.address)) return
                val me = this
                main.post { if (scanCb === me) { stopScan(); connect(result.device, n) } }
            }
            override fun onScanFailed(errorCode: Int) {
                val me = this
                main.post { if (scanCb === me) { scanCb = null; main.removeCallbacks(scanTimeout); setState("error", "Bluetooth scan failed ($errorCode)"); retryLater() } }
            }
        }
        scanCb = cb
        try {
            scanner.startScan(null, ScanSettings.Builder().setScanMode(ScanSettings.SCAN_MODE_LOW_LATENCY).build(), cb)
        } catch (e: Exception) {
            scanCb = null
            setState("error", e.message ?: "Bluetooth scan could not start")
            return
        }
        setState("scanning")
        main.postDelayed(scanTimeout, 30000)
    }

    private fun connect(device: BluetoothDevice, n: String?) {
        name = n ?: "WaterH"
        address = device.address ?: ""
        discovering = false
        setState("connecting")
        try {
            gatt = device.connectGatt(context, false, callback, BluetoothDevice.TRANSPORT_LE)
        } catch (e: Exception) {
            gatt = null
            setState("error", e.message ?: "Could not connect")
            retryLater()
            return
        }
        main.postDelayed(connectTimeout, 20000)
    }

    private fun drop() {
        main.removeCallbacks(connectTimeout)
        canWrite = false
        val g = gatt ?: return
        gatt = null
        try { g.disconnect() } catch (_: Exception) {}
        try { g.close() } catch (_: Exception) {}
    }

    private fun discover(g: BluetoothGatt) {
        if (g !== gatt || discovering) return
        discovering = true
        val ok = try { g.discoverServices() } catch (_: Exception) { false }
        if (!ok) setState("error", "Could not read the bottle's services")
    }

    private fun addPacket(value: ByteArray?) {
        if (value == null || value.isEmpty()) return
        val hex = value.joinToString("") { String.format("%02x", it.toInt() and 0xFF) }
        val n: Int
        synchronized(packets) {
            seq += 1; n = seq
            packets.add(Triple(n, System.currentTimeMillis(), hex))
            while (packets.size > 400) packets.removeAt(0)
        }
        notifyListeners("packet", JSObject().put("seq", n))
    }

    private val callback = object : BluetoothGattCallback() {
        override fun onConnectionStateChange(g: BluetoothGatt, status: Int, newState: Int) {
            main.post {
                if (g !== gatt) { try { g.close() } catch (_: Exception) {}; return@post }
                if (newState == BluetoothProfile.STATE_CONNECTED) {
                    main.removeCallbacks(connectTimeout)
                    setState("connected")
                    // A bigger packet size so a batch of saved sips arrives whole; carry on even if the bottle ignores it.
                    val asked = try { g.requestMtu(247) } catch (_: Exception) { false }
                    if (asked) main.postDelayed({ discover(g) }, 2500) else discover(g)
                } else if (newState == BluetoothProfile.STATE_DISCONNECTED) {
                    drop()
                    if (running) { setState("lost"); retryLater() }
                }
            }
        }

        override fun onMtuChanged(g: BluetoothGatt, mtu: Int, status: Int) { main.post { discover(g) } }

        override fun onServicesDiscovered(g: BluetoothGatt, status: Int) {
            main.post {
                if (g !== gatt) return@post
                val ch = g.getService(service)?.getCharacteristic(drinkLog)
                if (ch == null) {
                    val seen = g.services.joinToString(" ") { s -> label(s.uuid) + "[" + s.characteristics.joinToString(",") { c -> label(c.uuid) } + "]" }
                    drop()
                    setState("unknown-bottle", seen)
                    return@post
                }
                canWrite = g.getService(commandService)?.getCharacteristic(command) != null
                g.setCharacteristicNotification(ch, true)
                val d = ch.getDescriptor(cccd)
                if (d == null) { setState("listening"); return@post }
                val value = if (ch.properties and BluetoothGattCharacteristic.PROPERTY_NOTIFY != 0) BluetoothGattDescriptor.ENABLE_NOTIFICATION_VALUE
                    else BluetoothGattDescriptor.ENABLE_INDICATION_VALUE
                val ok = try {
                    if (Build.VERSION.SDK_INT >= 33) g.writeDescriptor(d, value) == BluetoothStatusCodes.SUCCESS
                    else {
                        @Suppress("DEPRECATION")
                        d.value = value
                        @Suppress("DEPRECATION")
                        g.writeDescriptor(d)
                    }
                } catch (_: Exception) { false }
                if (!ok) setState("error", "Could not subscribe to the bottle")
            }
        }

        override fun onDescriptorWrite(g: BluetoothGatt, descriptor: BluetoothGattDescriptor, status: Int) {
            main.post {
                if (g !== gatt) return@post
                if (status == BluetoothGatt.GATT_SUCCESS) setState("listening") else setState("error", "The bottle refused the subscription ($status)")
            }
        }

        // Android 12 and older.
        @Deprecated("Deprecated in Java")
        @Suppress("DEPRECATION")
        override fun onCharacteristicChanged(g: BluetoothGatt, characteristic: BluetoothGattCharacteristic) {
            if (Build.VERSION.SDK_INT < 33) addPacket(characteristic.value)
        }

        // Android 13+.
        override fun onCharacteristicChanged(g: BluetoothGatt, characteristic: BluetoothGattCharacteristic, value: ByteArray) {
            addPacket(value)
        }
    }

    @PluginMethod
    fun status(call: PluginCall) { call.resolve(snapshot()) }

    @PluginMethod
    fun requestAccess(call: PluginCall) {
        if (granted()) { call.resolve(snapshot()); return }
        requestPermissionForAlias(alias(), call, "permDone")
    }

    @PermissionCallback
    private fun permDone(call: PluginCall) { call.resolve(snapshot()) }

    @PluginMethod
    fun start(call: PluginCall) {
        val want = call.getString("address") ?: ""
        main.post {
            if (!granted()) { setState("no-permission"); call.resolve(snapshot()); return@post }
            wanted = want
            running = true
            if (gatt == null) { main.removeCallbacks(retry); scan() }
            call.resolve(snapshot())
        }
    }

    @PluginMethod
    fun read(call: PluginCall) {
        val after = if (call.data.optLong("session", 0L) == session) call.data.optInt("after", 0) else 0
        val out = JSArray()
        synchronized(packets) {
            for (p in packets) if (p.first > after) out.put(JSObject().put("seq", p.first).put("at", p.second).put("hex", p.third))
        }
        call.resolve(snapshot().put("packets", out))
    }

    @PluginMethod
    fun write(call: PluginCall) {
        val hex = (call.getString("hex") ?: "").filter { it.isLetterOrDigit() }
        main.post {
            val g = gatt
            val ch = g?.getService(commandService)?.getCharacteristic(command)
            if (g == null || ch == null || state != "listening") { call.reject("not-connected", "not-connected"); return@post }
            val bytes = try { ByteArray(hex.length / 2) { i -> hex.substring(i * 2, i * 2 + 2).toInt(16).toByte() } } catch (_: Exception) { ByteArray(0) }
            if (bytes.isEmpty() || bytes.size > 20 || hex.length % 2 != 0) { call.reject("bad command", "bad"); return@post }
            val type = if (ch.properties and BluetoothGattCharacteristic.PROPERTY_WRITE_NO_RESPONSE != 0) BluetoothGattCharacteristic.WRITE_TYPE_NO_RESPONSE
                else BluetoothGattCharacteristic.WRITE_TYPE_DEFAULT
            val ok = try {
                if (Build.VERSION.SDK_INT >= 33) g.writeCharacteristic(ch, bytes, type) == BluetoothStatusCodes.SUCCESS
                else {
                    ch.writeType = type
                    @Suppress("DEPRECATION")
                    ch.value = bytes
                    @Suppress("DEPRECATION")
                    g.writeCharacteristic(ch)
                }
            } catch (_: Exception) { false }
            if (ok) call.resolve() else call.reject("busy", "busy")
        }
    }

    @PluginMethod
    fun stop(call: PluginCall) {
        main.post {
            running = false
            main.removeCallbacks(retry)
            stopScan()
            drop()
            setState("idle")
            call.resolve(snapshot())
        }
    }

    override fun handleOnPause() {
        super.handleOnPause()
        foreground = false
        main.removeCallbacks(retry)
        stopScan()
        if (running && gatt == null) setState("idle")
    }

    override fun handleOnResume() {
        super.handleOnResume()
        foreground = true
        if (running && gatt == null) scan()
    }

    override fun handleOnDestroy() {
        running = false
        main.removeCallbacks(retry)
        stopScan()
        drop()
        super.handleOnDestroy()
    }
}
