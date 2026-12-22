package com.justicemw.oceanlive.car

import com.justicemw.oceanlive.R
import com.justicemw.oceanlive.Strings
import android.location.Location
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import org.json.JSONObject
import java.net.HttpURLConnection
import java.net.URL
import java.net.URLEncoder
import java.net.UnknownHostException

/**
 * Sends live data to A Better Route Planner's generic telemetry API. Only runs
 * when the user has entered both their ABRP token and a telemetry API key.
 */
object Abrp {
    private const val ENDPOINT = "https://api.iternio.com/1/tlm/send"

    fun telemetry(s: Snapshot, mode: Mode, fast: Boolean, settings: Settings, location: Location?): JSONObject {
        val tlm = JSONObject()
        tlm.put("utc", s.time / 1000)
        s.soc?.let { tlm.put("soc", round(it, 1)) }
        // ABRP wants power and current positive while using energy.
        s.powerKw?.let { tlm.put("power", round(-it, 2)) }
        s.packA?.let { tlm.put("current", round(-it, 1)) }
        s.packV?.let { tlm.put("voltage", round(it, 1)) }
        s.tempAvg?.let { tlm.put("batt_temp", round(it, 1)) }
        s.odometerKm?.let { tlm.put("odometer", round(it, 1)) }
        tlm.put("is_charging", if (mode == Mode.Charging) 1 else 0)
        if (mode == Mode.Charging) tlm.put("is_dcfc", if (fast) 1 else 0)
        tlm.put("is_parked", if (mode == Mode.Driving) 0 else 1)
        if (settings.usableKwh > 0) tlm.put("capacity", settings.usableKwh)
        if (location != null && System.currentTimeMillis() - location.time < 120_000) {
            tlm.put("lat", location.latitude)
            tlm.put("lon", location.longitude)
            if (location.hasAltitude()) tlm.put("elevation", round(location.altitude, 0))
            if (location.hasSpeed()) tlm.put("speed", round(location.speed * 3.6, 1))
        }
        return tlm
    }

    /** How one update went: [error] is null on success or a short message for the UI. [rejected]: ABRP refused the token or key. */
    data class Result(val error: String?, val rejected: Boolean = false)

    suspend fun send(tlm: JSONObject, settings: Settings, s: Strings): Result = withContext(Dispatchers.IO) {
        val query = "token=" + enc(settings.abrpToken.trim()) + "&api_key=" + enc(settings.abrpKey.trim())
        val body = "tlm=" + enc(tlm.toString())
        var conn: HttpURLConnection? = null
        try {
            conn = (URL("$ENDPOINT?$query").openConnection() as HttpURLConnection).apply {
                requestMethod = "POST"
                connectTimeout = 8_000
                readTimeout = 8_000
                doOutput = true
                setRequestProperty("Content-Type", "application/x-www-form-urlencoded")
            }
            conn.outputStream.use { it.write(body.toByteArray()) }
            val code = conn.responseCode
            val text = (if (code in 200..299) conn.inputStream else conn.errorStream)?.bufferedReader()?.use { it.readText() } ?: ""
            when {
                code == 401 || code == 403 -> Result(s.get(R.string.abrp_rejected), rejected = true)
                code !in 200..299 -> Result(s.get(R.string.abrp_error, code))
                text.contains("\"status\": \"ok\"") || text.contains("\"status\":\"ok\"") -> Result(null)
                else -> Result(JSONObject(text).optString("error").ifBlank { s.get(R.string.abrp_not_accepted) })
            }
        } catch (_: UnknownHostException) {
            Result(s.get(R.string.abrp_no_internet))
        } catch (e: Exception) {
            Result(e.message ?: s.get(R.string.abrp_unreachable))
        } finally {
            conn?.disconnect()
        }
    }

    private fun enc(s: String) = URLEncoder.encode(s, "UTF-8")
    private fun round(v: Double, d: Int): Double {
        var f = 1.0
        repeat(d) { f *= 10 }
        return Math.round(v * f) / f
    }
}

/**
 * When the next ABRP update may go out: one at a time, less often after failures, and not at all
 * once ABRP refused the token or key, until they change or the user connects again.
 */
class AbrpPacer {
    private var busy = false
    private var last = 0L
    private var failures = 0
    private var refused: String? = null

    /** The user connected again: a fresh try, whatever happened before. */
    fun reset() {
        last = 0L
        failures = 0
        refused = null
    }

    /** Whether to send now. [account] is the token and key in use. True counts as sent: [finished] must follow. */
    fun start(now: Long, everyMs: Long, account: String): Boolean {
        if (busy || account == refused || now - last < gap(everyMs)) return false
        busy = true
        last = now
        return true
    }

    fun finished(result: Abrp.Result, account: String) {
        busy = false
        failures = if (result.error == null) 0 else failures + 1
        refused = if (result.rejected) account else null
    }

    /** Doubles with each failure in a row, up to [MAX_GAP_MS]. */
    private fun gap(everyMs: Long): Long = (everyMs shl failures.coerceAtMost(6)).coerceAtMost(maxOf(everyMs, MAX_GAP_MS))

    private companion object {
        const val MAX_GAP_MS = 2 * 60_000L
    }
}
