package com.justicemw.oceanlive.car

import android.app.Activity
import android.content.Context
import android.util.Base64
import android.util.Log
import androidx.annotation.StringRes
import androidx.core.content.edit
import androidx.credentials.ClearCredentialStateRequest
import androidx.credentials.CredentialManager
import androidx.credentials.CustomCredential
import androidx.credentials.GetCredentialRequest
import androidx.credentials.exceptions.GetCredentialCancellationException
import androidx.credentials.exceptions.GetCredentialException
import androidx.credentials.exceptions.NoCredentialException
import com.google.android.libraries.identity.googleid.GetSignInWithGoogleOption
import com.google.android.libraries.identity.googleid.GoogleIdTokenCredential
import com.justicemw.oceanlive.R
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.withContext
import org.json.JSONObject
import java.net.HttpURLConnection
import java.net.URL
import java.net.UnknownHostException
import java.security.SecureRandom
import java.util.Locale

/** The signed-in Ocean Live account, as the server last described it. */
data class AccountInfo(
    val id: String,
    val email: String?,
    val name: String?,
    val providers: List<String>,
    /** The balance in US cents; null when the server didn't say (an older server). */
    val balanceCents: Int? = null,
    /** Badges such as [Balance.EARLY_SUPPORTER]. */
    val badges: List<String> = emptyList(),
) {
    fun toJson(): String = JSONObject().put("id", id).put("email", email ?: JSONObject.NULL).put("name", name ?: JSONObject.NULL)
        .put("providers", org.json.JSONArray(providers))
        .put("balanceCents", balanceCents ?: JSONObject.NULL)
        .put("badges", org.json.JSONArray(badges)).toString()

    companion object {
        fun from(o: JSONObject): AccountInfo = AccountInfo(
            id = o.getString("id"),
            email = o.optString("email").takeIf { it.isNotEmpty() && !o.isNull("email") },
            name = o.optString("name").takeIf { it.isNotEmpty() && !o.isNull("name") },
            providers = o.optJSONArray("providers")?.let { a -> List(a.length()) { a.getString(it) } }.orEmpty(),
            balanceCents = Balance.centsIn(o),
            badges = Balance.badgesIn(o).orEmpty(),
        )

        /** The account in a server reply; null when the reply isn't one. */
        fun orNull(o: JSONObject): AccountInfo? = runCatching { from(o) }.getOrNull()
    }
}

data class AccountState(
    val token: String? = null,
    val account: AccountInfo? = null,
    /** Shown on the sign-in screen: something the owner must know about the session that ended. */
    @StringRes val notice: Int? = null,
) {
    val signedIn: Boolean get() = token != null

    companion object {
        /** The session in a sign-in reply; null when its token or account is missing or can't be read. */
        fun from(o: JSONObject): AccountState? {
            val token = o.optString("token").takeIf { it.isNotEmpty() && !o.isNull("token") } ?: return null
            val account = o.optJSONObject("account")?.let { AccountInfo.orNull(it) } ?: return null
            return AccountState(token, account)
        }
    }
}

/** Sign-in methods the server is set up for (GET /auth/config). */
data class AuthConfig(val google: Boolean, val email: Boolean, val googleWebClientId: String?)

/**
 * Ocean Live accounts. Owners sign in once (Google or an email code); the server returns a session
 * token that is kept on the phone, so the app keeps working offline afterwards. Car data never goes
 * to the account.
 *
 * Accounts live on the same server as "Any questions?" ([Ask.url]); builds without it need no account.
 */
object Accounts {
    private val base: String = Ask.url.removeSuffix("/").removeSuffix("/ask")

    /** True when this build talks to the Ocean Live server, so signing in is required. */
    val required: Boolean get() = Ask.enabled

    private val _state = MutableStateFlow(AccountState())
    val state: StateFlow<AccountState> = _state.asStateFlow()

    val token: String? get() = _state.value.token

    fun init(context: Context) {
        val p = Settings.prefs(context)
        val token = p.getString("account_token", null) ?: return
        val account = p.getString("account_json", null)?.let { runCatching { AccountInfo.from(JSONObject(it)) }.getOrNull() }
        _state.value = AccountState(token, account)
    }

    private fun save(context: Context, state: AccountState) {
        _state.value = state
        Settings.prefs(context).edit {
            putString("account_token", state.token)
            putString("account_json", state.account?.toJson())
        }
    }

    /**
     * The server no longer knows the session [ended] (signed out here or elsewhere, or the account was
     * deleted). Also removes what belongs to that owner and not to whoever signs in next: the
     * "Any questions?" chat and the Security Access token and agreement. A late reply for an earlier
     * session changes nothing. Call it on the main thread.
     */
    fun sessionEnded(context: Context, ended: String? = token) {
        if (ended != token) return
        save(context, AccountState())
        Ask.reset()
        Car.updateSettings { it.copy(securityToken = "", eulaAccepted = false) }
    }

    sealed interface Result {
        data object Ok : Result
        data class Failed(@StringRes val message: Int) : Result
    }

    suspend fun config(): AuthConfig? {
        val r = call("GET", "/auth/config", null, null) ?: return null
        if (r.code != 200) return null
        // Android signs in with the web client ID; a server with only the iOS ID set has no Google for us.
        val webId = r.json.optString("googleWebClientId").takeIf { it.isNotEmpty() && !r.json.isNull("googleWebClientId") }
        return AuthConfig(
            google = r.json.optBoolean("google") && webId != null,
            email = r.json.optBoolean("email"),
            googleWebClientId = webId,
        )
    }

    /**
     * Shows Google's sign-in sheet ("Sign in with Google": every Google account on the phone, not only
     * ones that used Ocean Live before), then signs in with the ID token it returns. The token's
     * audience is the server's web client ID; the random nonce ties the token to this attempt.
     */
    suspend fun signInWithGoogle(activity: Activity, webClientId: String): Result {
        val nonce = newNonce()
        val idToken = try {
            val request = GetCredentialRequest.Builder()
                .addCredentialOption(GetSignInWithGoogleOption.Builder(webClientId).setNonce(nonce).build())
                .build()
            val credential = CredentialManager.create(activity).getCredential(activity, request).credential
            if (credential is CustomCredential && credential.type == GoogleIdTokenCredential.TYPE_GOOGLE_ID_TOKEN_CREDENTIAL) {
                GoogleIdTokenCredential.createFrom(credential.data).idToken
            } else {
                return Result.Failed(R.string.account_error_failed)
            }
        } catch (_: GetCredentialCancellationException) {
            return Result.Failed(R.string.account_cancelled)
        } catch (_: NoCredentialException) {
            return Result.Failed(R.string.account_error_no_google)
        } catch (e: GetCredentialException) {
            // A wrong SHA-1 or client ID in Google Cloud shows up here (type and message say which).
            Log.w("Accounts", "Google sign-in failed: ${e.type}: ${e.message}")
            return Result.Failed(R.string.account_error_failed)
        } catch (e: Exception) {
            // A malformed credential from Play services: GoogleIdTokenCredential parsing failed.
            Log.w("Accounts", "Google sign-in returned an unusable credential", e)
            return Result.Failed(R.string.account_error_failed)
        }
        return finish(
            activity,
            call("POST", "/auth/google", JSONObject().put("idToken", idToken).put("nonce", nonce).put("device", Ask.installId(activity)), null),
        )
    }

    private fun newNonce(): String {
        val bytes = ByteArray(24).also { SecureRandom().nextBytes(it) }
        return Base64.encodeToString(bytes, Base64.URL_SAFE or Base64.NO_WRAP or Base64.NO_PADDING)
    }

    suspend fun emailStart(email: String): Result {
        val r = call("POST", "/auth/email/start", JSONObject().put("email", email.trim()), null)
            ?: return Result.Failed(R.string.account_error_network)
        return when {
            r.code == 200 -> Result.Ok
            r.error == "bad_email" -> Result.Failed(R.string.account_error_email)
            r.error == "rate_limited" -> Result.Failed(R.string.account_error_limit)
            else -> Result.Failed(R.string.account_error_failed)
        }
    }

    suspend fun emailVerify(context: Context, email: String, code: String): Result =
        finish(context, call("POST", "/auth/email/verify", JSONObject().put("email", email.trim()).put("code", code).put("device", Ask.installId(context)), null))

    private fun finish(context: Context, r: Response?): Result {
        if (r == null) return Result.Failed(R.string.account_error_network)
        val session = if (r.code == 200) AccountState.from(r.json) else null
        if (session != null) {
            save(context, session)
            return Result.Ok
        }
        return Result.Failed(signInError(r.error))
    }

    /** What the server's reason for refusing a sign-in means for the person. */
    @StringRes
    fun signInError(error: String?): Int = when (error) {
        "wrong_code" -> R.string.account_error_code
        "code_expired" -> R.string.account_error_expired
        "rate_limited" -> R.string.account_error_limit // too many wrong codes from this network this hour
        "provider_unavailable" -> R.string.account_error_network
        "email_code_required" -> R.string.account_error_email_code // a Google account that isn't Gmail or Workspace
        else -> R.string.account_error_failed
    }

    /** Fetches the account again. Offline, or with a reply that can't be read, the saved copy stays. */
    suspend fun refresh(context: Context) {
        val token = token ?: return
        val r = call("GET", "/account", null, token) ?: return
        if (r.code == 401) sessionEnded(context, token)
        else if (r.code == 200) AccountInfo.orNull(r.json)?.let { saveAccount(context, token, it) }
    }

    /** Saves [account], unless the session it was asked with has ended meanwhile. */
    private fun saveAccount(context: Context, token: String, account: AccountInfo) {
        if (token == this.token) save(context, AccountState(token, account))
    }

    /** A newer balance (and badges) from another reply, e.g. a paid question or a reward. */
    fun updateBalance(context: Context, cents: Int?, badges: List<String>? = null) {
        val s = _state.value
        val a = s.account ?: return
        if (cents == null && badges == null) return
        save(context, s.copy(account = a.copy(balanceCents = cents ?: a.balanceCents, badges = badges ?: a.badges)))
    }

    /**
     * Sends a Google Play pre-registration reward to the server, which checks it with Google Play
     * and adds it to this account once.
     */
    suspend fun claimPlayReward(context: Context, productId: String, purchaseToken: String): Balance.Claim {
        val token = token ?: return Balance.Claim.Later
        val r = call("POST", "/rewards/play", JSONObject().put("productId", productId).put("purchaseToken", purchaseToken), token)
        if (r?.code == 401) { sessionEnded(context, token); return Balance.Claim.Later }
        val result = Balance.claimResult(r?.code, r?.json)
        // Not when another account signed in meanwhile: this is the first one's balance.
        if (result is Balance.Claim.Added && token == this.token) updateBalance(context, result.balanceCents, result.badges)
        return result
    }

    suspend fun rename(context: Context, name: String): Result {
        val token = token ?: return Result.Failed(R.string.account_error_failed)
        val r = call("PATCH", "/account", JSONObject().put("name", name.trim()), token) ?: return Result.Failed(R.string.account_error_network)
        if (r.code == 401) { sessionEnded(context, token); return Result.Failed(R.string.account_error_failed) }
        val account = (if (r.code == 200) AccountInfo.orNull(r.json) else null) ?: return Result.Failed(R.string.account_error_failed)
        saveAccount(context, token, account)
        return Result.Ok
    }

    /** Signs out on this phone first, so it holds with slow or no internet; the server is told afterwards if it can be. */
    suspend fun signOut(context: Context) {
        val token = token
        sessionEnded(context)
        runCatching { CredentialManager.create(context).clearCredentialState(ClearCredentialStateRequest()) }
        token?.let { call("POST", "/auth/signout", JSONObject(), it) }
    }

    /**
     * Deletes the account on the server and signs out here once the server confirms. When the session had
     * already ended nothing was deleted, and the sign-in screen says so. Runs to its end even when the
     * screen is left, so a result is never lost.
     */
    suspend fun delete(context: Context): Result = withContext(NonCancellable) {
        val token = token ?: return@withContext Result.Failed(R.string.account_error_failed)
        // The trips sent to the car are on another server, and only this session can delete them (they go by themselves after 30 days).
        withContext(Dispatchers.IO) { TripApi({ token }).deleteAll() }
        val r = call("DELETE", "/account", null, token) ?: return@withContext Result.Failed(R.string.account_error_network)
        val error = deleteError(r.code)
        if (r.code == 401) {
            sessionEnded(context, token)
            // Not when someone signed in again meanwhile.
            _state.update { if (it.signedIn) it else it.copy(notice = error) }
        }
        if (error != null) return@withContext Result.Failed(error)
        runCatching { CredentialManager.create(context).clearCredentialState(ClearCredentialStateRequest()) }
        sessionEnded(context, token)
        Result.Ok
    }

    /** What the answer to DELETE /account means for the owner; null once the account is gone. */
    @StringRes
    fun deleteError(code: Int): Int? = when (code) {
        200 -> null
        // The server didn't know the session, so it deleted nothing.
        401 -> R.string.account_error_not_deleted
        else -> R.string.account_error_failed
    }

    private class Response(val code: Int, val json: JSONObject) {
        val error: String? get() = json.optString("error").takeIf { it.isNotEmpty() }
    }

    /** Null when the server can't be reached. */
    private suspend fun call(method: String, path: String, body: JSONObject?, token: String?): Response? = withContext(Dispatchers.IO) {
        if (base.isEmpty()) return@withContext null
        var conn: HttpURLConnection? = null
        try {
            conn = (URL(base + path).openConnection() as HttpURLConnection).apply {
                // HttpURLConnection has no PATCH; the server accepts the override header.
                requestMethod = if (method == "PATCH") "POST" else method
                if (method == "PATCH") setRequestProperty("X-HTTP-Method-Override", "PATCH")
                connectTimeout = 10_000
                readTimeout = 20_000
                setRequestProperty("Accept-Language", Locale.getDefault().toLanguageTag())
                token?.let { setRequestProperty("Authorization", "Bearer $it") }
                if (body != null) {
                    doOutput = true
                    setRequestProperty("Content-Type", "application/json; charset=utf-8")
                }
            }
            body?.let { b -> conn.outputStream.use { it.write(b.toString().toByteArray()) } }
            val code = conn.responseCode
            val text = (if (code in 200..299) conn.inputStream else conn.errorStream)?.bufferedReader()?.use { it.readText() } ?: ""
            Response(code, runCatching { JSONObject(text) }.getOrDefault(JSONObject()))
        } catch (_: UnknownHostException) {
            null
        } catch (_: java.io.IOException) {
            null
        } finally {
            conn?.disconnect()
        }
    }
}
