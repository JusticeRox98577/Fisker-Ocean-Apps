package com.justicemw.oceanlive.ui

import org.json.JSONObject
import java.net.HttpURLConnection
import java.net.URL

/**
 * Which map style the trip map loads, from the gateway's list (GET /api/maps/tiles?near=lat,lon). The gateway names
 * Ocean Live's own style only where its tiles are (North America today); elsewhere (Europe) the list has OpenFreeMap's
 * styles only, which the phone loads straight from OpenFreeMap's CDN (its terms allow that, not re-serving). Pure but
 * for [fetchList].
 */
object TripMapStyle {
    const val OPENFREEMAP_LIBERTY = "https://tiles.openfreemap.org/styles/liberty"
    const val OPENFREEMAP_POSITRON = "https://tiles.openfreemap.org/styles/positron"
    const val OPENFREEMAP_DARK = "https://tiles.openfreemap.org/styles/dark"

    /** The list's URL with where the trip starts, to the whole degree (~100 km); without a place, no near=. */
    fun listUrl(base: String, lat: Double?, lon: Double?): String {
        val ok = lat != null && lon != null && !lat.isNaN() && !lon.isNaN() && kotlin.math.abs(lat) <= 90 && kotlin.math.abs(lon) <= 180
        return base.trimEnd('/') + "/api/maps/tiles" + if (ok) "?near=${Math.round(lat!!)},${Math.round(lon!!)}" else ""
    }

    /**
     * The styles to try, in order (https only, no repeats): ours for the theme while the list names it, then the list's
     * fallback and OpenFreeMap styles. No list (offline, an old server): OpenFreeMap only, as our style may have no
     * tiles where the trip is.
     */
    fun candidates(listJson: String?, night: Boolean): List<String> {
        val o = listJson?.let { runCatching { JSONObject(it) }.getOrNull() }
        val styles = o?.optJSONObject("styles")
        fun s(key: String) = styles?.optString(key)?.takeIf { it.startsWith("https://") }
        fun top(key: String) = o?.optString(key)?.takeIf { it.startsWith("https://") }
        val out = if (night) listOfNotNull(s("oceanlive-dark"), s("oceanlive-light"), top("fallback_style_url"), top("style_url"), s("liberty"), OPENFREEMAP_DARK, OPENFREEMAP_LIBERTY)
        else listOfNotNull(s("oceanlive-light"), s("oceanlive-dark"), s("positron"), top("fallback_style_url"), top("style_url"), s("liberty"), OPENFREEMAP_POSITRON, OPENFREEMAP_LIBERTY)
        return out.distinct()
    }

    /** The list, or null when it can't be read (then [candidates] gives OpenFreeMap). Call off the main thread. */
    fun fetchList(url: String): String? = runCatching {
        val conn = URL(url).openConnection() as HttpURLConnection
        try {
            conn.connectTimeout = 8_000; conn.readTimeout = 8_000
            conn.instanceFollowRedirects = false
            if (conn.responseCode != 200) null else conn.inputStream.use { it.readBytes().take(64 * 1024).toByteArray().toString(Charsets.UTF_8) }
        } finally { conn.disconnect() }
    }.getOrNull()
}
