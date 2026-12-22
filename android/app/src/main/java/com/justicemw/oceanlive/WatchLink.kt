package com.justicemw.oceanlive

import android.content.Context
import com.google.android.gms.common.api.ApiException
import com.google.android.gms.common.api.CommonStatusCodes
import com.google.android.gms.wearable.PutDataMapRequest
import com.google.android.gms.wearable.Wearable
import com.justicemw.oceanlive.car.WatchReading
import com.justicemw.oceanlive.car.WatchSync
import com.justicemw.oceanlive.car.WatchThrottle

/**
 * Which updates wake the watch straight away: a change of status, and otherwise one a minute, so the watch
 * still counts the reading as live (it stops after 3 minutes). Android passes the others on when it suits
 * the batteries. Pure so it can be unit tested.
 */
internal class WatchWake {
    private var lastStatus: String? = null
    private var lastLive = false
    private var lastAt = 0L

    fun urgent(next: WatchReading, now: Long): Boolean {
        if (next.status == lastStatus && next.live == lastLive && now - lastAt < WatchSync.REFRESH_MS) return false
        lastStatus = next.status
        lastLive = next.live
        lastAt = now
        return true
    }
}

/**
 * Sends the latest reading to a paired Wear OS watch through the Data Layer.
 * One way only: nothing the watch does reaches the car.
 */
class WatchLink(context: Context) {
    private val app = context.applicationContext
    private val throttle = WatchThrottle()
    private val wake = WatchWake()
    /** Off for the rest of the run once we learn this phone has no Wear OS support. */
    private var unavailable = false

    fun update(reading: WatchReading) {
        val now = System.currentTimeMillis()
        if (unavailable || !throttle.shouldSend(reading, now)) return
        try {
            val request = PutDataMapRequest.create(WatchSync.PATH).apply {
                val map = dataMap
                reading.toMap().forEach { (key, value) ->
                    when (value) {
                        is Double -> map.putDouble(key, value)
                        is Long -> map.putLong(key, value)
                        is Int -> map.putInt(key, value)
                        is Boolean -> map.putBoolean(key, value)
                        is String -> map.putString(key, value)
                    }
                }
            }.asPutDataRequest()
            if (wake.urgent(reading, now)) request.setUrgent()
            Wearable.getDataClient(app).putDataItem(request).addOnFailureListener { e ->
                if (e is ApiException && e.statusCode == CommonStatusCodes.API_NOT_CONNECTED) unavailable = true
            }
        } catch (_: Exception) {
            unavailable = true
        }
    }
}
