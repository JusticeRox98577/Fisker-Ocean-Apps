package com.justicemw.oceanlive.car

import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import org.json.JSONObject
import java.net.HttpURLConnection
import java.net.URL
import java.net.UnknownHostException

/**
 * The owner is exempt from the Security Access EULA (matches the iOS BusinessLog owner).
 * Compared, case-insensitively, against the signed-in account's email.
 */
const val OWNER_EMAIL = "justice@oceanlive.org"

/**
 * The version of the Security Access agreement (EULA_TEXT in ui/SecurityScreen.kt). Raise it whenever that text
 * or legal/security-access-eula.md changes: everyone is then asked to accept it again.
 */
const val EULA_VERSION = 1

/** Live state of a Security Access (UDS 0x27) unlock attempt, shown on the Security screen. */
data class SecurityState(
    val running: Boolean = false,
    /** A short human status while running ("Requesting seed…"), or null. */
    val step: String? = null,
    val ecuCode: String? = null,
    val level: Int = 1,
    val outcome: SecurityOutcome? = null,
)

/** How a Security Access attempt ended. */
sealed interface SecurityOutcome {
    /** The module accepted the key: SecurityAccess is unlocked. */
    data object Unlocked : SecurityOutcome
    /** The module returned an all-zero seed: it is already unlocked. */
    data object AlreadyUnlocked : SecurityOutcome
    /** The module rejected the request or key (NRC, e.g. 0x35 invalid key, 0x36 too many attempts). */
    data class Refused(val nrc: Int) : SecurityOutcome
    /** The signing service refused or errored (HTTP code + message, e.g. 403 VIN not permitted). */
    data class ServerError(val code: Int, val message: String) : SecurityOutcome
    /** No seed could be read from the module's reply. */
    data object NoSeed : SecurityOutcome
    /** The module didn't answer. */
    data object NoAnswer : SecurityOutcome
    /** The signing service couldn't be reached. */
    data object Network : SecurityOutcome
    /** The car wasn't in a safe state (not parked, charging, driving, stale readings). */
    data class Blocked(val reason: String) : SecurityOutcome
}

/**
 * Talks to the access-controlled signing service at [BASE]. The service holds the per-ECU private
 * keys; the app sends a seed + VIN + its account token and gets back the SecurityAccess key. Keys
 * are never stored in the app. See worker/ (sign.oceanlive.org) and legal/security-access-eula.md.
 */
object SeedKeySigner {
    const val BASE = "https://sign.oceanlive.org"

    sealed interface Result {
        data class Ok(val keyHex: String) : Result
        data class Error(val code: Int, val message: String) : Result
        data object Network : Result
    }

    private val HEX_KEY = Regex("^(?:[0-9a-fA-F]{2}){1,64}$")

    /**
     * The key exactly as it may be sent on: 1 to 64 bytes of hex and nothing else, or null. Anything more
     * (a line break would end the adapter's command and start another one) is never passed to the car.
     */
    fun usableKey(text: String): String? = text.takeIf { HEX_KEY.matches(it) }

    suspend fun sign(ecu: String, level: Int, seedHex: String, vin: String, token: String): Result =
        withContext(Dispatchers.IO) {
            var conn: HttpURLConnection? = null
            try {
                val body = JSONObject()
                    .put("ecu", ecu).put("level", level).put("seed", seedHex).put("vin", vin)
                conn = (URL("$BASE/sign").openConnection() as HttpURLConnection).apply {
                    requestMethod = "POST"
                    // The module drops its session after about 5 s, so a slower answer is of no use.
                    connectTimeout = 4_000
                    readTimeout = 4_000
                    setRequestProperty("Authorization", "Bearer $token")
                    setRequestProperty("Content-Type", "application/json; charset=utf-8")
                    doOutput = true
                }
                conn.outputStream.use { it.write(body.toString().toByteArray()) }
                val code = conn.responseCode
                val text = (if (code in 200..299) conn.inputStream else conn.errorStream)
                    ?.bufferedReader()?.use { it.readText() } ?: ""
                val json = runCatching { JSONObject(text) }.getOrDefault(JSONObject())
                if (code in 200..299 && json.has("key")) {
                    usableKey(json.getString("key"))?.let { Result.Ok(it) }
                        ?: Result.Error(code, "The signing service sent a key the app can't use.")
                } else Result.Error(code, json.optString("error").ifEmpty { "HTTP $code" })
            } catch (_: UnknownHostException) {
                Result.Network
            } catch (_: java.io.IOException) {
                Result.Network
            } finally {
                conn?.disconnect()
            }
        }
}
