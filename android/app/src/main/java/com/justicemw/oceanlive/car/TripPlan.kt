package com.justicemw.oceanlive.car

import org.json.JSONArray
import org.json.JSONObject
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt

/**
 * "Plan a trip" for Driftwood: the pure part (no Android), so the unit tests can check it.
 *
 * The phone asks the gateway for the charging stops the car's own planner would pick
 * (POST /api/maps/trip/suggest, a server port of Driftwood's StopPlanner), lets the owner swap, add or
 * remove chargers (up to [MAX_STOPS]), and sends trip JSON v1 (POST /api/maps/trip). The car starts it by
 * itself and works out how far to charge at each stop; the est_* numbers here are only the server's
 * estimate, for showing. Same rules as the web page (hardware/public/plan/lib/stops.js and trip.js) and the
 * server's validateTrip (hardware/src/trip.ts).
 */

/** A place: a search result, the phone's location, or a saved trip's start or end. */
data class Place(val name: String, val lat: Double, val lon: Double, val mine: Boolean = false)

/** A charging stop. The est_* numbers come from the server's planner and are only shown. */
data class TripStop(
    val chargerId: String?,
    val name: String,
    val lat: Double,
    val lon: Double,
    val kw: Double? = null,
    val kmFromStart: Double? = null,
    val estArrivePct: Int? = null,
    val estChargeToPct: Int? = null,
    val estChargeMin: Int? = null,
)

/** A DC charger along the route, for swapping and adding. */
data class AlongCharger(
    val chargerId: String?,
    val name: String,
    val operator: String?,
    val lat: Double,
    val lon: Double,
    val kw: Double?,
    val plannedKw: Double?,
    val kmFromStart: Double?,
    val offRouteKm: Double?,
    /** False: slow, or its power isn't listed (the planner wouldn't pick it by itself). */
    val usable: Boolean,
)

enum class RouteProfile(val wire: String) {
    Fastest("fastest"), Eco("eco");

    companion object {
        fun of(s: String?): RouteProfile = if (s == "eco") Eco else Fastest
    }
}

/** The suggester's answer. */
data class Suggestion(
    val profileUsed: RouteProfile,
    val routeKm: Double,
    val routeMin: Double,
    val polyline: String,
    val stops: List<TripStop>,
    val chargers: List<AlongCharger>,
    val feasible: Boolean,
    val estArrivalPct: Int?,
    val estChargeMin: Int?,
    val estTotalMin: Int?,
    val notes: List<String>,
    val partial: Boolean,
)

enum class TripStatus(val wire: String) {
    Ready("ready"), PickedUp("picked_up"), Started("started"), Done("done"), Dismissed("dismissed"), Replaced("replaced"), Unknown("");

    /** Nothing more will happen to it on its own: stop checking. */
    val settled: Boolean get() = this == Started || this == Done || this == Dismissed || this == Replaced

    /** "Don't start it" still makes sense: no car has it yet (once a car has it, it is stopped on the car). */
    val canDismiss: Boolean get() = this == Ready

    /** A car has it: the page says to stop it on the car. */
    val stopOnCar: Boolean get() = this == PickedUp || this == Started

    companion object {
        fun of(s: String?): TripStatus = entries.firstOrNull { it.wire == s && it != Unknown } ?: Unknown
    }
}

/** A trip saved on the gateway (its {trip: {...}} wrapper), with trip JSON v1 read back. */
data class SavedTrip(
    val id: String,
    val version: Int,
    val status: TripStatus,
    val created: Long,
    val updated: Long,
    val name: String,
    val origin: Place?,
    val destination: Place,
    val profile: RouteProfile,
    val stops: List<TripStop>,
    val startSocPct: Int?,
    val reservePct: Int?,
    val plannedKm: Double?,
    val plannedMin: Double?,
) {
    val etag: String get() = TripPlan.etag(id, version)
}

/** Why a call failed, for plain words on screen. [message] is the server's own text, when it gave one. */
data class TripError(val kind: Kind, val code: Int, val message: String? = null) {
    enum class Kind { Offline, SignIn, NotEnabled, Conflict, Limit, Gone, Invalid, Other }
}

object TripPlan {
    const val MAX_STOPS = 5
    const val MAX_NAME = 120
    const val DEFAULT_START_SOC = 80
    const val DEFAULT_RESERVE = 15

    /** The gateway's charger ids (the same rule as trip.ts CHARGER_ID). */
    val CHARGER_ID = Regex("^(?:(?:node|way|relation)/\\d{1,15}|ocm/\\d{1,12})$")

    // Control, zero-width and direction-override characters, as the server removes them.
    private val BAD_CHARS = Regex("[\\u0000-\\u001f\\u007f-\\u009f\\u200b-\\u200f\\u202a-\\u202e\\u2060-\\u2069\\ufeff]")

    fun cleanName(v: String?, fallback: String): String {
        val s = (v ?: "").replace(BAD_CHARS, " ").replace(Regex("\\s+"), " ").trim()
        val cut = if (s.codePointCount(0, s.length) > MAX_NAME) s.substring(0, s.offsetByCodePoints(0, MAX_NAME)) else s
        return cut.trim().ifEmpty { fallback }
    }

    /** "Pullman to Othello", or "To Othello" when starting from the phone's location. */
    fun tripName(origin: Place?, destination: Place): String {
        val to = cleanName(destination.name, "Destination").split(",")[0].trim()
        val from = if (origin != null && !origin.mine) cleanName(origin.name, "").split(",")[0].trim() else ""
        return cleanName(if (from.isNotEmpty()) "$from to $to" else "To $to", "Trip")
    }

    fun etag(id: String, version: Int) = "\"$id.$version\""

    // ── Stop choices ─────────────────────────────────────────────

    fun keyOf(chargerId: String?, lat: Double, lon: Double): String =
        if (!chargerId.isNullOrEmpty()) chargerId else String.format(java.util.Locale.ROOT, "%.5f,%.5f", lat, lon)

    fun keyOf(s: TripStop) = keyOf(s.chargerId, s.lat, s.lon)
    fun keyOf(c: AlongCharger) = keyOf(c.chargerId, c.lat, c.lon)

    /** Driving order: km from the start; stops without a km keep their order at the end. */
    fun inOrder(stops: List<TripStop>): List<TripStop> =
        stops.withIndex().sortedWith(compareBy<IndexedValue<TripStop>> { it.value.kmFromStart ?: Double.POSITIVE_INFINITY }.thenBy { it.index })
            .map { it.value }

    /** The stop number (1..5) of a charger, or 0 when it isn't a stop. */
    fun stopNumber(stops: List<TripStop>, c: AlongCharger): Int = stops.indexOfFirst { keyOf(it) == keyOf(c) } + 1

    /** A charger as a stop. The estimates are cleared: the server works them out again. */
    fun asStop(c: AlongCharger) = TripStop(
        chargerId = c.chargerId?.takeIf { CHARGER_ID.matches(it) },
        name = c.name.ifBlank { "Charger" },
        lat = c.lat, lon = c.lon,
        kw = c.kw?.takeIf { it > 0 } ?: c.plannedKw?.takeIf { it > 0 },
        kmFromStart = c.kmFromStart,
    )

    sealed interface Change {
        data class Ok(val stops: List<TripStop>) : Change
        data class Refused(val why: Why) : Change
    }

    enum class Why { AlreadyStop, TooMany, Gone }

    fun addStop(stops: List<TripStop>, c: AlongCharger): Change = when {
        stopNumber(stops, c) > 0 -> Change.Refused(Why.AlreadyStop)
        stops.size >= MAX_STOPS -> Change.Refused(Why.TooMany)
        else -> Change.Ok(inOrder(stops + asStop(c)))
    }

    fun removeStop(stops: List<TripStop>, i: Int): Change =
        if (i !in stops.indices) Change.Refused(Why.Gone) else Change.Ok(stops.filterIndexed { j, _ -> j != i })

    /** Puts charger [c] in place of stop [i]. A charger that is already another stop can't be used twice. */
    fun swapStop(stops: List<TripStop>, i: Int, c: AlongCharger): Change {
        if (i !in stops.indices) return Change.Refused(Why.Gone)
        val n = stopNumber(stops, c)
        if (n > 0 && n != i + 1) return Change.Refused(Why.AlreadyStop)
        return Change.Ok(inOrder(stops.toMutableList().also { it[i] = asStop(c) }))
    }

    fun sameStops(a: List<TripStop>, b: List<TripStop>) = a.size == b.size && a.indices.all { keyOf(a[it]) == keyOf(b[it]) }

    /** The chargers to list: fast ones only if asked, but always the ones that are stops. */
    fun chargerRows(chargers: List<AlongCharger>, stops: List<TripStop>, fastOnly: Boolean): List<Pair<AlongCharger, Int>> =
        chargers.filter { !fastOnly || it.usable || stopNumber(stops, it) > 0 }.map { it to stopNumber(stops, it) }

    // ── Requests ─────────────────────────────────────────────────

    /**
     * The suggester's request. With [stops] (not null) the route goes through the owner's stops in their order
     * instead of asking for suggestions. [includeChargers]: also list the chargers along the route.
     * At most [MAX_STOPS] stops, here and in [buildTrip]: the page checks first, so none is ever dropped unseen.
     */
    fun suggestBody(
        origin: Place, destination: Place, profile: RouteProfile, startSoc: Int, reserve: Int,
        stops: List<TripStop>?, includeChargers: Boolean = stops == null,
    ): JSONObject {
        val body = JSONObject()
            .put("origin", JSONObject().put("lat", origin.lat).put("lon", origin.lon))
            .put("destination", JSONObject().put("lat", destination.lat).put("lon", destination.lon))
            .put("profile", profile.wire)
            .put("start_soc_pct", startSoc.coerceIn(1, 100))
            .put("reserve_pct", reserve.coerceIn(0, 50))
        if (stops != null) {
            require(stops.size <= MAX_STOPS)
            body.put("stops", JSONArray(inOrder(stops).map { s ->
                JSONObject().put("lat", s.lat).put("lon", s.lon).put("name", s.name).also { o ->
                    s.chargerId?.let { o.put("charger_id", it) }
                    s.kw?.takeIf { it.isFinite() }?.let { o.put("kw", it) }
                }
            }))
        }
        body.put("include_chargers", if (stops != null) includeChargers else true)
        return body
    }

    private fun round1(v: Double) = (v * 10).roundToInt() / 10.0

    /**
     * Trip JSON v1. [profileUsed] is the route the phone showed (an Eco route much slower than the fastest one
     * falls back to fastest on the server), so the car drives the same route. No charge-to %: the car decides.
     */
    fun buildTrip(
        origin: Place?, destination: Place, profileUsed: RouteProfile, stops: List<TripStop>,
        startSoc: Int?, reserve: Int?, plannedKm: Double?, plannedMin: Double?,
    ): JSONObject {
        fun place(p: Place, fallback: String) = JSONObject().put("name", cleanName(p.name, fallback)).put("lat", p.lat).put("lon", p.lon)
        fun num(v: Any?) = v ?: JSONObject.NULL
        require(stops.size <= MAX_STOPS)
        val stopArr = JSONArray(inOrder(stops).mapIndexed { i, s ->
            JSONObject()
                .put("name", cleanName(s.name, "Stop ${i + 1}"))
                .put("lat", s.lat).put("lon", s.lon)
                .put("charger_id", num(s.chargerId?.takeIf { CHARGER_ID.matches(it) }))
                .put("kw", num(s.kw?.takeIf { it.isFinite() && it >= 1 && it <= 1000 }?.roundToInt()))
                .put("km_from_start", num(s.kmFromStart?.takeIf { it.isFinite() && it >= 0 }?.let { round1(min(it, 20000.0)) }))
                .put("est_arrive_pct", num(s.estArrivePct?.coerceIn(-100, 100)))
                .put("est_charge_to_pct", num(s.estChargeToPct?.coerceIn(10, 100)))
        })
        val planned = if (plannedKm != null && plannedMin != null && plannedKm.isFinite() && plannedMin.isFinite()) {
            JSONObject().put("km", round1(plannedKm.coerceIn(0.0, 20000.0))).put("min", plannedMin.coerceIn(0.0, 30000.0).roundToInt())
        } else JSONObject.NULL
        return JSONObject()
            .put("v", 1)
            .put("name", tripName(origin, destination))
            .put("origin", origin?.let { place(it, "Start") } ?: JSONObject.NULL)
            .put("destination", place(destination, "Destination"))
            .put("profile", profileUsed.wire)
            .put("stops", stopArr)
            .put("start_soc_pct", num(startSoc?.coerceIn(1, 100)))
            .put("reserve_pct", num(reserve?.coerceIn(0, 50)))
            .put("planned", planned)
    }

    // ── Answers ──────────────────────────────────────────────────

    private fun JSONObject.dbl(k: String): Double? = if (has(k) && !isNull(k)) optDouble(k).takeIf { it.isFinite() } else null
    private fun JSONObject.int(k: String): Int? = dbl(k)?.roundToInt()
    private fun JSONObject.str(k: String): String? = if (has(k) && !isNull(k)) optString(k).takeIf { it.isNotEmpty() } else null

    private fun place(o: JSONObject?, fallback: String): Place? {
        o ?: return null
        val lat = o.dbl("lat") ?: return null
        val lon = o.dbl("lon") ?: return null
        if (lat !in -90.0..90.0 || lon !in -180.0..180.0) return null
        return Place(cleanName(o.str("name"), fallback), lat, lon)
    }

    fun parseStop(o: JSONObject): TripStop? {
        val lat = o.dbl("lat") ?: return null
        val lon = o.dbl("lon") ?: return null
        return TripStop(
            chargerId = o.str("charger_id")?.takeIf { CHARGER_ID.matches(it) },
            name = cleanName(o.str("name"), "Charger"),
            lat = lat, lon = lon,
            kw = o.dbl("kw"),
            kmFromStart = o.dbl("km_from_start"),
            estArrivePct = o.int("est_arrive_pct"),
            estChargeToPct = o.int("est_charge_to_pct"),
            estChargeMin = o.int("est_charge_min"),
        )
    }

    fun parseCharger(o: JSONObject): AlongCharger? {
        val lat = o.dbl("lat") ?: return null
        val lon = o.dbl("lon") ?: return null
        return AlongCharger(
            chargerId = o.str("charger_id"),
            name = cleanName(o.str("name"), "Charger"),
            operator = o.str("operator")?.let { cleanName(it, "") }?.ifEmpty { null },
            lat = lat, lon = lon,
            kw = o.dbl("kw"), plannedKw = o.dbl("planned_kw"),
            kmFromStart = o.dbl("km_from_start"), offRouteKm = o.dbl("off_route_km"),
            usable = o.optBoolean("usable", true),
        )
    }

    private fun <T> list(a: JSONArray?, f: (JSONObject) -> T?): List<T> =
        if (a == null) emptyList() else (0 until a.length()).mapNotNull { a.optJSONObject(it)?.let(f) }

    fun parseSuggestion(o: JSONObject): Suggestion? {
        val route = o.optJSONObject("route") ?: return null
        return Suggestion(
            profileUsed = RouteProfile.of(o.str("profile_used") ?: o.str("profile")),
            routeKm = route.dbl("km") ?: return null,
            routeMin = route.dbl("min") ?: return null,
            polyline = route.optString("polyline"),
            stops = list(o.optJSONArray("stops"), ::parseStop),
            chargers = list(o.optJSONArray("chargers"), ::parseCharger),
            feasible = o.optBoolean("feasible", true),
            estArrivalPct = o.int("est_arrival_pct"),
            estChargeMin = o.int("est_charge_min"),
            estTotalMin = o.int("est_total_min"),
            notes = o.optJSONArray("notes")?.let { a -> (0 until a.length()).mapNotNull { a.optString(it).takeIf { s -> s.isNotBlank() } } }.orEmpty(),
            partial = o.optBoolean("partial", false),
        )
    }

    /** One saved trip: the {id, version, status, ..., trip: v1} object (the value of "trip" in a response). */
    fun parseSaved(o: JSONObject): SavedTrip? {
        val id = o.str("id") ?: return null
        val t = o.optJSONObject("trip") ?: return null
        val destination = place(t.optJSONObject("destination"), "Destination") ?: return null
        val planned = t.optJSONObject("planned")
        return SavedTrip(
            id = id,
            version = o.int("version") ?: return null,
            status = TripStatus.of(o.str("status")),
            created = o.optLong("created"),
            updated = o.optLong("updated"),
            name = cleanName(t.str("name"), "Trip"),
            origin = place(t.optJSONObject("origin"), "Start"),
            destination = destination,
            profile = RouteProfile.of(t.str("profile")),
            stops = list(t.optJSONArray("stops"), ::parseStop).take(MAX_STOPS),
            startSocPct = t.int("start_soc_pct"),
            reservePct = t.int("reserve_pct"),
            plannedKm = planned?.dbl("km"),
            plannedMin = planned?.dbl("min"),
        )
    }

    fun parseSavedList(o: JSONObject): List<SavedTrip> = list(o.optJSONArray("trips"), ::parseSaved)

    /**
     * [sent] as the server's [list] has it now, when the car took it (or finished it, ...). A trip whose route or stops
     * were changed somewhere else stays as it was sent, so the next change gets a conflict instead of overwriting that one.
     */
    fun newest(sent: SavedTrip?, list: List<SavedTrip>): SavedTrip? = sent?.let { s ->
        list.firstOrNull { it.id == s.id && it.version > s.version && it.copy(version = s.version, status = s.status, updated = s.updated) == s } ?: s
    }

    /** Geocoder results ({results: [{name, label, address, lat, lon, km}]}) as places plus a detail line. */
    fun parsePlaces(o: JSONObject): List<Pair<Place, String?>> = list(o.optJSONArray("results")) { r ->
        val p = place(JSONObject().put("name", r.str("name") ?: r.str("label") ?: "Place").put("lat", r.opt("lat")).put("lon", r.opt("lon")), "Place")
            ?: return@list null
        val label = r.str("label")
        p to (r.str("address") ?: label?.takeIf { it != p.name })?.let { cleanName(it, "") }?.ifEmpty { null }
    }

    /** Plain reasons for a failed call; [code] 0 means no connection. */
    fun errorOf(code: Int, body: JSONObject?): TripError {
        val c = body?.str("code")
        val msg = body?.str("error")
        val kind = when {
            code == 0 -> TripError.Kind.Offline
            c == "not_enabled" -> TripError.Kind.NotEnabled
            code == 401 -> TripError.Kind.SignIn
            c == "version_conflict" -> TripError.Kind.Conflict
            code == 429 -> TripError.Kind.Limit
            code == 404 -> TripError.Kind.Gone
            code == 400 || code == 422 -> TripError.Kind.Invalid
            else -> TripError.Kind.Other
        }
        return TripError(kind, code, msg)
    }

    // ── Map ──────────────────────────────────────────────────────

    /** Decodes a 6-digit encoded polyline (Valhalla's) into lat/lon pairs. Stops at the first bad value. */
    fun decodePolyline6(s: String): List<Pair<Double, Double>> {
        val out = ArrayList<Pair<Double, Double>>()
        var i = 0
        var lat = 0L
        var lon = 0L
        fun next(): Long? {
            var result = 0L
            var shift = 0
            while (true) {
                if (i >= s.length || shift > 60) return null
                val b = s[i++].code - 63
                if (b < 0 || b > 63) return null
                result = result or ((b and 0x1f).toLong() shl shift)
                shift += 5
                if (b < 0x20) break
            }
            return if (result and 1L != 0L) (result shr 1).inv() else result shr 1
        }
        while (i < s.length) {
            val dLat = next() ?: break
            val dLon = next() ?: break
            lat += dLat
            lon += dLon
            out += lat / 1e6 to lon / 1e6
        }
        return out
    }

    /** Every n-th point, so a long route stays light on the map (the ends are always kept). */
    fun thin(points: List<Pair<Double, Double>>, maxPoints: Int = 2000): List<Pair<Double, Double>> {
        if (points.size <= maxPoints) return points
        val step = max(1, points.size / maxPoints)
        val out = points.filterIndexed { i, _ -> i % step == 0 }.toMutableList()
        if (out.last() != points.last()) out += points.last()
        return out
    }
}
