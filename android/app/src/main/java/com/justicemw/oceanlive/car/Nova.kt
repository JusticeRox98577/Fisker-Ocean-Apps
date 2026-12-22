package com.justicemw.oceanlive.car

import android.content.Context
import android.os.Build
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyPermanentlyInvalidatedException
import android.security.keystore.KeyProperties
import android.util.Base64
import org.bouncycastle.math.ec.rfc8032.Ed25519
import org.json.JSONObject
import java.net.HttpURLConnection
import java.net.URL
import java.net.URLEncoder
import java.security.KeyStore
import java.security.MessageDigest
import java.security.SecureRandom
import javax.crypto.AEADBadTagException
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

/**
 * SuperNova remote commands from this phone (Oceanlive-nova docs/nrf.md).
 *
 * The phone has its own Ed25519 key. Pairing: the car screen shows a code; this phone sends its public
 * key with that code to hardware.oceanlive.org; the phone and the car screen show the same check code when
 * the key arrived unchanged; the owner approves in the car; the car's nRF9151 keeps the key. A command is
 * signed here, carried by the server, and checked again by the car (this car, a paired phone, never used
 * before, at most 5 minutes old). The private key never leaves the phone.
 */
object NovaCommands {
    const val LOCK = 1
    const val UNLOCK = 2
    const val CLIMATE_ON = 3
    const val CLIMATE_OFF = 4
    const val LIGHTS = 5
    /** A command is good for 2 minutes. A parked box checks in only every 15 minutes or so, so it often misses one. */
    const val LIFE_S = 120L
    /** How far ahead of the clock the car takes a counter (fw/lib/novacmd, NC_COUNTER_STEP). */
    private const val COUNTS_AHEAD = 1000L

    /**
     * Counters only go up, across phones too: 4 per second since 2023-11-14 (fits until 2057). A [last] far
     * ahead of that came from a wrong clock and is ignored: the car and the server refuse the counters after it,
     * because the car keeps one counter for all its phones and it would shut the others out.
     */
    fun counter(nowS: Long, last: Long): Long {
        val byTime = (nowS - 1_700_000_000L) * 4
        return if (last - byTime > COUNTS_AHEAD) byTime else maxOf(last + 1, byTime)
    }

    /** The 104-byte command (fw/lib/novacmd layout): body 40 bytes + Ed25519 signature. */
    fun build(seed: ByteArray, uid: ByteArray, slot: Int, action: Int, counter: Long, nowS: Long, arg: Int = 0): ByteArray {
        require(seed.size == 32 && uid.size == 12)
        val b = ByteArray(40)
        fun put32(o: Int, v: Long) { for (k in 0..3) b[o + k] = (v ushr (8 * k)).toByte() }
        put32(0, 0x4D43564EL)
        b[4] = 1
        b[5] = action.toByte()
        b[6] = arg.toByte(); b[7] = (arg ushr 8).toByte()
        uid.copyInto(b, 8)
        put32(20, counter)
        put32(24, nowS)
        put32(28, nowS + LIFE_S)
        b[32] = slot.toByte()
        val sig = ByteArray(64)
        Ed25519.sign(seed, 0, b, 0, b.size, sig, 0)
        return b + sig
    }

    fun publicKey(seed: ByteArray): ByteArray = ByteArray(32).also { Ed25519.generatePublicKey(seed, 0, it, 0) }

    /** Signature for GET /api/box/status: Ed25519 over "nova-status:<uid>:<t>". */
    fun statusSig(seed: ByteArray, uidHex: String, t: Long): ByteArray {
        return sign(seed, "nova-status:$uidHex:$t")
    }

    /** Signature for POST /api/box/unpair: Ed25519 over "nova-unpair:<uid>:<t>". */
    fun unpairSig(seed: ByteArray, uidHex: String, t: Long): ByteArray = sign(seed, "nova-unpair:$uidHex:$t")

    private fun sign(seed: ByteArray, text: String): ByteArray {
        val m = text.toByteArray()
        return ByteArray(64).also { Ed25519.sign(seed, 0, m, 0, m.size, it, 0) }
    }

    private const val CODE_CHARS = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789" // no 0/O, 1/I

    /**
     * What the phone and the car screen both show while pairing. Each works it out itself from the pairing
     * [code] and the phone's public key (the car screen: BoxApi.checkCode), so a key swapped on the way, or
     * another phone using the code, gives another one. 60 bits: too many to find a key that matches.
     */
    fun checkCode(code: String, publicKey: ByteArray): String {
        val h = MessageDigest.getInstance("SHA-256").digest("nova-pair:$code:${hex(publicKey)}".toByteArray())
        return h.take(12).map { CODE_CHARS[it.toInt() and 31] }.joinToString("").chunked(4).joinToString("-")
    }

    /** Whether [e] means the stored key can never be opened again, not that the Keystore is busy or restarting. */
    fun keyIsLost(e: Exception): Boolean =
        e is KeyPermanentlyInvalidatedException || e is AEADBadTagException || e is IllegalArgumentException

    fun hex(b: ByteArray) = b.joinToString("") { "%02x".format(it) }
    fun unhex(s: String) = ByteArray(s.length / 2) { s.substring(it * 2, it * 2 + 2).toInt(16).toByte() }
}

/** This phone's SuperNova pairing: the key (encrypted with an Android Keystore key), the car, the slot. */
class NovaPhone(private val context: Context) {
    private val prefs = context.getSharedPreferences("nova", Context.MODE_PRIVATE)

    val uid: String? get() = prefs.getString("uid", null)
    val slot: Int get() = prefs.getInt("slot", -1)
    /** Showing a made-up Nova Light (sample data, nothing sent anywhere) instead of a paired car. */
    val demo: Boolean get() = prefs.getBoolean("demo", false)
    val paired get() = (uid != null && slot >= 0) || demo

    /** The demo: a Nova Light dashboard with sample data, for trying the app without a box. */
    fun startDemo() = prefs.edit().putBoolean("demo", true).apply()
    /** The code this phone sent and is waiting on (kept across launches, so a wait is never lost). */
    val pendingCode: String? get() = prefs.getString("pendingCode", null)

    /** An answer from the server that isn't 2xx. */
    class ServerError(val code: Int, message: String) : Exception(message)

    /** The Keystore key; null when there is none. */
    private fun storedAes(): SecretKey? =
        KeyStore.getInstance("AndroidKeyStore").apply { load(null) }.getKey(ALIAS, null) as? SecretKey

    private fun aes(): SecretKey {
        storedAes()?.let { return it }
        val g = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore")
        g.init(KeyGenParameterSpec.Builder(ALIAS, KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
            .setBlockModes(KeyProperties.BLOCK_MODE_GCM).setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE).build())
        return g.generateKey()
    }

    /**
     * The phone's Ed25519 seed, made on first use. If the stored seed can't be opened any more (the
     * Keystore key was lost or invalidated, e.g. by an OS upgrade), a new seed is made and the old
     * pairing is dropped, since the car only knows the old key: the owner pairs again. When the Keystore
     * only fails for now, the pairing stays and this throws: the next call tries again.
     */
    @Synchronized
    fun seed(): ByteArray {
        prefs.getString("key", null)?.let { stored ->
            try {
                val raw = Base64.decode(stored, Base64.NO_WRAP)
                storedAes()?.let { key ->
                    val c = Cipher.getInstance("AES/GCM/NoPadding")
                    c.init(Cipher.DECRYPT_MODE, key, GCMParameterSpec(128, raw, 0, 12))
                    return c.doFinal(raw, 12, raw.size - 12)
                }
            } catch (e: Exception) {
                val inUse = uid != null || pendingCode != null
                if (inUse && !NovaCommands.keyIsLost(e)) throw IllegalStateException("This phone's key store didn't answer. Try again. If it keeps failing, forget this car and pair again.", e)
            }
            dropKey()
        }
        val seed = ByteArray(32).also { SecureRandom().nextBytes(it) }
        val c = Cipher.getInstance("AES/GCM/NoPadding")
        c.init(Cipher.ENCRYPT_MODE, aes())
        prefs.edit().putString("key", Base64.encodeToString(c.iv + c.doFinal(seed), Base64.NO_WRAP)).apply()
        return seed
    }

    /** Forget the stored seed, its Keystore key and the pairing that used it. */
    private fun dropKey() {
        prefs.edit().remove("key").remove("uid").remove("slot").remove("pendingCode").apply()
        try {
            KeyStore.getInstance("AndroidKeyStore").apply { load(null) }.deleteEntry(ALIAS)
        } catch (_: Exception) {
        }
    }

    /* ---- the server (blocking: call off the main thread) ---- */

    private fun call(path: String, body: JSONObject? = null): JSONObject {
        val c = URL(BASE + path).openConnection() as HttpURLConnection
        try {
            c.connectTimeout = 15_000
            c.readTimeout = 15_000
            if (body != null) {
                c.requestMethod = "POST"
                c.doOutput = true
                c.setRequestProperty("Content-Type", "application/json")
                c.outputStream.use { it.write(body.toString().toByteArray()) }
            }
            val ok = c.responseCode in 200..299
            val j = JSONObject((if (ok) c.inputStream else c.errorStream)?.bufferedReader()?.use { it.readText() } ?: "{}")
            if (!ok) throw ServerError(c.responseCode, j.optString("error", "HTTP ${c.responseCode}"))
            return j
        } finally {
            c.disconnect()
        }
    }

    /** Stop waiting on the code (the car screen can start a new one). */
    fun cancelPairing() = prefs.edit().remove("pendingCode").apply()

    /** Letters and digits only, upper case: how both kinds of code are compared. */
    fun cleanCode(code: String) = Companion.cleanCode(code)

    /** A Nova Light: the 12-letter code printed inside its box pairs this phone at once. */
    fun claim(code: String) {
        val name = "${Build.MANUFACTURER} ${Build.MODEL}".trim().take(40)
        val j = call("/api/box/claim", JSONObject().put("code", cleanCode(code))
            .put("phonePub", NovaCommands.hex(NovaCommands.publicKey(seed()))).put("phoneName", name))
        prefs.edit().putString("uid", j.getString("uid")).putInt("slot", j.getInt("slot")).remove("pendingCode").apply()
    }

    /** Send this phone's key for the code on the car screen. */
    fun requestPairing(code: String) {
        val name = "${Build.MANUFACTURER} ${Build.MODEL}".trim().take(40)
        val clean = cleanCode(code)
        call("/api/box/pair/request", JSONObject().put("code", clean)
            .put("phonePub", NovaCommands.hex(NovaCommands.publicKey(seed()))).put("phoneName", name))
        prefs.edit().putString("pendingCode", clean).apply()
    }

    /** The check code for the pairing this phone waits on: the car screen must show the same one. */
    fun pairingCheck(): String? = pendingCode?.let { NovaCommands.checkCode(it, NovaCommands.publicKey(seed())) }

    /** "waiting", "requested", "paired", "refused", "expired" or "none"; on "paired" the car and slot are kept. */
    fun pairingStatus(): String {
        val code = pendingCode ?: return if (paired) "paired" else "none"
        val j = try {
            call("/api/box/pair/status?code=${URLEncoder.encode(cleanCode(code), "UTF-8")}")
        } catch (e: ServerError) {
            if (e.code != 404) throw e
            cancelPairing()
            return "expired"
        }
        val st = j.getString("status")
        if (st == "paired") {
            prefs.edit().putString("uid", j.getString("uid")).putInt("slot", j.getInt("slot")).remove("pendingCode").apply()
        } else if (st == "refused") {
            prefs.edit().remove("pendingCode").apply()
        }
        return st
    }

    fun send(action: Int) {
        val u = uid ?: throw IllegalStateException("not paired")
        val now = System.currentTimeMillis() / 1000
        val counter = NovaCommands.counter(now, prefs.getLong("counter", 0))
        val cmd = NovaCommands.build(seed(), NovaCommands.unhex(u), slot, action, counter, now)
        call("/api/box/command", JSONObject().put("uid", u).put("cmd", NovaCommands.hex(cmd)))
        // only once the server took it: one made with a wrong clock is refused and doesn't count
        prefs.edit().putLong("counter", counter).apply()
    }

    /** The car's last check-in (GET /api/box/status) and the latest commands from any paired phone. */
    data class Status(
        val lastSeen: Long, val v12mV: Int, val ignition: Boolean,
        /** enum nova_gear: 0 unknown, 1 P, 2 R, 3 N, 4 D. */
        val gear: Int, val speedKmh: Double, val lat: Double?, val lon: Double?,
        val rsrp: Int, val phones: Int, val firmware: Int, val commands: List<Command>,
        /** A Nova Light (listen-only, no GPS) rather than a SuperNova. */
        val isLight: Boolean = false,
        /** A Light's own car state: 0 starting, 1 parked, 2 awake, 3 saving the 12 V (self-protect). */
        val lightState: Int = 0,
        /** Data a Light used this month, kB (its budget is 3,000 kB). */
        val dataKb: Int = 0,
        val lightAlert: Boolean = false,
    ) {
        /** [result] is null while the car hasn't acted on it yet; 0 done; otherwise why it refused. */
        data class Command(val action: Int, val counter: Long, val sent: Long, val result: Int?)

        val lastResult get() = commands.firstOrNull()?.result
        /** Whether the box still checks in as it should: how long it may be quiet depends on the box and the car. */
        fun online(now: Long = System.currentTimeMillis()) = lastSeen > 0 && now - lastSeen < when {
            isLight -> if (lightState == 2) QUIET_1_H else QUIET_6_H
            ignition -> 3 * MINUTE
            else -> QUIET_15_MIN
        }

        companion object {
            private const val MINUTE = 60_000L
            // The longest time between two check-ins, with some room. A Harbor checks in every minute with the car on and
            // every 15 minutes parked (it may miss one); a Buoy every 15 minutes with the car awake and every 4 hours
            // parked (driftwood/docs/nrf.md), or every hour awake and every 6 hours parked when it is saving data
            // (light/firmware ol_sched.c). The iPhone app has the same limits (Nova.swift, reach).
            private const val QUIET_15_MIN = 35 * MINUTE
            private const val QUIET_1_H = 65 * MINUTE
            private const val QUIET_6_H = (6 * 60 + 30) * MINUTE

            /** A made-up Nova Light, parked, checked in a minute ago (the demo). */
            fun demoLight(now: Long = System.currentTimeMillis()) = Status(
                now - 60_000, 12610, false, 0, 0.0, null, null, -97, 1, 0x00010000, emptyList(),
                isLight = true, lightState = 1, dataKb = 41, lightAlert = false,
            )

            fun parse(j: JSONObject): Status {
                val b = j.optJSONObject("box")
                fun int(k: String) = b?.optInt(k) ?: 0
                fun dbl(k: String) = b?.takeIf { !it.isNull(k) && it.has(k) }?.optDouble(k)
                val cmds = j.optJSONArray("commands")
                val commands = (0 until (cmds?.length() ?: 0)).mapNotNull { i ->
                    val c = cmds!!.optJSONObject(i) ?: return@mapNotNull null
                    Command(c.optInt("action"), c.optLong("counter"), c.optLong("created_at"),
                        if (c.isNull("result") || !c.has("result")) null else c.optInt("result"))
                }
                val lat = dbl("lat")
                val lon = dbl("lon")
                val located = lat != null && lon != null && (lat != 0.0 || lon != 0.0)
                return Status(
                    b?.optLong("last_seen") ?: 0, int("v12"), int("ignition") != 0, int("gear"), int("speed") / 100.0,
                    if (located) lat else null, if (located) lon else null,
                    int("rsrp"), int("phones"), int("fw"), commands,
                    b?.optString("kind") == "light", int("state"), int("budget_kb"), int("alerts") != 0,
                )
            }
        }
    }

    fun status(): Status {
        if (demo) return Status.demoLight()
        val u = uid ?: throw IllegalStateException("not paired")
        val t = System.currentTimeMillis() / 1000
        val sig = NovaCommands.hex(NovaCommands.statusSig(seed(), u, t))
        return Status.parse(call("/api/box/status?uid=$u&slot=$slot&t=$t&sig=$sig"))
    }

    /**
     * Ends this phone's access on the server, which also frees its place on the box (a Buoy has 4). Call it before
     * [forget], which drops the key this is signed with. Throws when the server can't be reached.
     */
    fun unpair() {
        val u = uid ?: return
        val t = System.currentTimeMillis() / 1000
        val body = JSONObject().put("uid", u).put("slot", slot).put("t", t).put("sig", NovaCommands.hex(NovaCommands.unpairSig(seed(), u, t)))
        try {
            call("/api/box/unpair", body)
        } catch (e: ServerError) {
            if (e.code != 403) throw e // 403: the server no longer knows this phone, so there is nothing to end
        }
    }

    /** Start over on this phone: the next pairing uses a new key. */
    fun forget() {
        prefs.edit().remove("demo").apply()
        dropKey()
    }

    companion object {
        const val BASE = "https://hardware.oceanlive.org"
        private const val ALIAS = "nova_phone_key"

        /** As the server does it: upper case, then only A-Z and 0-9 are kept. */
        fun cleanCode(code: String) = code.uppercase().filter { it in 'A'..'Z' || it in '0'..'9' }
    }
}
