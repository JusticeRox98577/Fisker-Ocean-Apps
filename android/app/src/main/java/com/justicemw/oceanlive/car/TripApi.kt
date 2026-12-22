package com.justicemw.oceanlive.car

import org.json.JSONObject
import java.net.HttpURLConnection
import java.net.URL
import java.net.URLEncoder
import java.util.Locale

/**
 * The gateway calls behind "Plan a trip" (hardware.oceanlive.org, the same API as the /plan web page). Signed in
 * with the app's own Ocean Live session ([Accounts.token], Google or email code), sent as a Bearer token; the
 * gateway checks it with the same account server.
 *
 * Calls block: run them off the main thread. They never throw; no connection is code 0.
 */
class TripApi(
    private val token: () -> String?,
    private val transport: Transport = HttpTransport(NovaPhone.BASE),
) {
    data class Request(val method: String, val path: String, val body: String?, val headers: Map<String, String>, val timeoutMs: Int, val stop: Stop? = null)
    data class Response(val code: Int, val json: JSONObject?, val etag: String?) {
        val ok: Boolean get() = code in 200..299
    }

    /** Ends a call early from another thread (not the main one): its connection is closed and it answers like no connection. */
    class Stop {
        private var stopped = false
        private var conn: HttpURLConnection? = null

        @Synchronized fun stop() {
            stopped = true
            conn?.disconnect()
        }

        /** The call's connection, before it is used. False: already stopped, don't start. */
        @Synchronized fun opened(c: HttpURLConnection): Boolean {
            conn = c
            return !stopped
        }
    }

    fun interface Transport {
        fun send(req: Request): Response
    }

    sealed interface Result<out T> {
        data class Ok<T>(val value: T, val etag: String? = null) : Result<T>
        data class Failed(val error: TripError, val body: JSONObject?) : Result<Nothing>
        /** 304: nothing new since the given ETag. */
        data object NotModified : Result<Nothing>
    }

    private fun call(method: String, path: String, body: JSONObject? = null, headers: Map<String, String> = emptyMap(), timeoutMs: Int = 20_000, stop: Stop? = null): Response {
        val t = token() ?: return Response(401, JSONObject().put("code", "signin_required"), null)
        val h = LinkedHashMap<String, String>()
        h["Authorization"] = "Bearer $t"
        h["Accept"] = "application/json"
        h["Accept-Language"] = Locale.getDefault().toLanguageTag()
        if (body != null) h["Content-Type"] = "application/json; charset=utf-8"
        h.putAll(headers)
        return transport.send(Request(method, path, body?.toString(), h, timeoutMs, stop))
    }

    private fun <T> result(r: Response, parse: (JSONObject) -> T?): Result<T> {
        if (r.code == 304) return Result.NotModified
        if (!r.ok) return Result.Failed(TripPlan.errorOf(r.code, r.json), r.json)
        val v = r.json?.let(parse) ?: return Result.Failed(TripError(TripError.Kind.Other, r.code), r.json)
        return Result.Ok(v, r.etag)
    }

    private fun q(s: String) = URLEncoder.encode(s, "UTF-8")

    fun search(text: String, near: Place?): Result<List<Pair<Place, String?>>> {
        val n = near?.let { String.format(Locale.ROOT, "&near=%.4f,%.4f", it.lat, it.lon) }.orEmpty()
        return result(call("GET", "/api/maps/geocode?q=${q(text.trim())}&limit=5$n")) { TripPlan.parsePlaces(it) }
    }

    /** The suggester can take up to a minute on a long route (route plus chargers in pieces); [stop] ends it early. */
    fun suggest(body: JSONObject, stop: Stop? = null): Result<Suggestion> =
        result(call("POST", "/api/maps/trip/suggest", body, timeoutMs = 90_000, stop = stop)) { TripPlan.parseSuggestion(it) }

    fun recent(): Result<List<SavedTrip>> = result(call("GET", "/api/maps/trips")) { TripPlan.parseSavedList(it) }

    /** One trip; with [ifNoneMatch], a 304 when it hasn't changed. */
    fun get(id: String, ifNoneMatch: String? = null): Result<SavedTrip> =
        result(call("GET", "/api/maps/trip/${q(id)}", headers = ifNoneMatch?.let { mapOf("If-None-Match" to it) }.orEmpty())) { saved(it) }

    fun send(trip: JSONObject): Result<SavedTrip> = result(call("POST", "/api/maps/trip", trip)) { saved(it) }

    /** A changed trip, sent again (the car picks up the new version). A stale [ifMatch] gets Conflict with the server's copy. */
    fun update(id: String, ifMatch: String, trip: JSONObject): Result<SavedTrip> =
        result(call("PUT", "/api/maps/trip/${q(id)}", trip, mapOf("If-Match" to ifMatch))) { saved(it) }

    /** Sends [trip] as a change to [editing], or as a new trip when there is none or it's gone (deleted, or older than the server keeps). */
    fun sendOrUpdate(editing: SavedTrip?, trip: JSONObject): Result<SavedTrip> {
        if (editing == null) return send(trip)
        val r = update(editing.id, editing.etag, trip)
        return if (r is Result.Failed && r.error.kind == TripError.Kind.Gone) send(trip) else r
    }

    /** "Don't start it": the car won't start a dismissed trip. */
    fun dismiss(id: String, ifMatch: String): Result<SavedTrip> =
        result(call("POST", "/api/maps/trip/${q(id)}/state", JSONObject().put("state", "dismissed").put("device", "phone"), mapOf("If-Match" to ifMatch))) { saved(it) }

    fun delete(id: String, ifMatch: String?): Result<Unit> =
        result(call("DELETE", "/api/maps/trip/${q(id)}", headers = ifMatch?.let { mapOf("If-Match" to it) }.orEmpty())) { }

    /** Deletes every trip the server still has for this account. False when some may be left. */
    fun deleteAll(): Boolean {
        val trips = (recent() as? Result.Ok)?.value ?: return false
        return trips.map { delete(it.id, null) }.all { it is Result.Ok }
    }

    companion object {
        private fun saved(o: JSONObject): SavedTrip? = o.optJSONObject("trip")?.let { TripPlan.parseSaved(it) }

        /** The server's copy in a 409 version_conflict answer, if it sent one. */
        fun conflictCopy(body: JSONObject?): SavedTrip? = body?.optJSONObject("trip")?.let { TripPlan.parseSaved(it) }
    }
}

/** HttpURLConnection to the gateway. */
class HttpTransport(private val base: String) : TripApi.Transport {
    override fun send(req: TripApi.Request): TripApi.Response {
        var conn: HttpURLConnection? = null
        return try {
            conn = (URL(base + req.path).openConnection() as HttpURLConnection).apply {
                requestMethod = req.method
                connectTimeout = 10_000
                readTimeout = req.timeoutMs
                useCaches = false
                instanceFollowRedirects = false
                req.headers.forEach { (k, v) -> setRequestProperty(k, v) }
                if (req.body != null) doOutput = true
            }
            if (req.stop?.opened(conn) == false) return TripApi.Response(0, null, null)
            req.body?.let { b -> conn.outputStream.use { it.write(b.toByteArray(Charsets.UTF_8)) } }
            val code = conn.responseCode
            val stream = if (code in 200..299) conn.inputStream else conn.errorStream
            val text = if (code == 204 || code == 304) "" else stream?.bufferedReader()?.use { it.readText() }.orEmpty()
            TripApi.Response(code, runCatching { JSONObject(text) }.getOrNull(), conn.getHeaderField("ETag"))
        } catch (_: java.io.IOException) {
            TripApi.Response(0, null, null)
        } catch (_: RuntimeException) {
            TripApi.Response(0, null, null)
        } finally {
            conn?.disconnect()
        }
    }
}
