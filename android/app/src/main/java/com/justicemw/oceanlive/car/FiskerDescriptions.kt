package com.justicemw.oceanlive.car

import com.justicemw.oceanlive.R
import com.justicemw.oceanlive.obd.DtcCatalog
import com.justicemw.oceanlive.obd.DtcDetail
import java.net.HttpURLConnection
import java.net.URL

/**
 * The optional Fisker fault-code descriptions: plain-language names, likely causes and what to do for Ocean codes,
 * downloaded on request (Faults, Code descriptions, "Get Fisker fault descriptions") from the hardware server and
 * kept on the phone. They are used like an imported list with rank 2, so a list the owner imported still wins. The
 * wording is Ocean Live's own (not Fisker's text), so each one is labelled "Ocean Live fault list", not as Fisker data.
 * The server answers 404 until the list is published, which shows as "not available yet".
 *
 * Read-only: this only adds descriptions. Nothing is sent to the car.
 */
object FiskerDescriptions {
    const val URL = NovaPhone.BASE + "/api/dtc-catalog"
    const val RANK = 2
    private const val MAX_BYTES = 8 * 1024 * 1024

    sealed interface Fetch {
        data class Loaded(val map: Map<String, DtcDetail>) : Fetch
        /** The server has nothing to give (404): not published yet. */
        data object Unavailable : Fetch
        /** No connection, a server error or a file that isn't a description list. */
        data object Failed : Fetch
    }

    /** What the screen shows about the download. */
    data class State(val count: Int = 0, val loading: Boolean = false, val last: Fetch? = null)

    /**
     * Reads a downloaded list: the same JSON the import accepts. Every entry is held at [RANK] or lower whatever the
     * file says, so it can never outrank the owner's own list. Null when nothing usable is in it.
     */
    fun parse(text: String): Map<String, DtcDetail>? {
        val map = try { DtcCatalog.parseImport(text) } catch (_: Exception) { return null }
        if (map.isEmpty()) return null
        return map.mapValues { (_, d) -> d.copy(rank = minOf(d.rank, RANK), label = R.string.source_ocean_live_list) }
    }

    /** Downloads the list. Blocking: call off the main thread. */
    fun fetch(url: String = URL): Fetch {
        var c: HttpURLConnection? = null
        return try {
            c = (URL(url).openConnection() as HttpURLConnection).apply {
                connectTimeout = 15_000
                readTimeout = 30_000
                setRequestProperty("Accept", "application/json")
            }
            when (c.responseCode) {
                200 -> {
                    val bytes = c.inputStream.use { input ->
                        val out = java.io.ByteArrayOutputStream()
                        val buf = ByteArray(64 * 1024)
                        while (true) {
                            val n = input.read(buf)
                            if (n < 0) break
                            out.write(buf, 0, n)
                            if (out.size() > MAX_BYTES) return Fetch.Failed
                        }
                        out.toByteArray()
                    }
                    parse(bytes.toString(Charsets.UTF_8))?.let { Fetch.Loaded(it) } ?: Fetch.Failed
                }
                404 -> Fetch.Unavailable
                else -> Fetch.Failed
            }
        } catch (_: Exception) {
            Fetch.Failed
        } finally {
            c?.disconnect()
        }
    }
}
