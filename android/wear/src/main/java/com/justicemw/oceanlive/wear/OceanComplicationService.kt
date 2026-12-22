package com.justicemw.oceanlive.wear

import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import androidx.wear.watchface.complications.data.ComplicationData
import androidx.wear.watchface.complications.data.ComplicationType
import androidx.wear.watchface.complications.data.NoDataComplicationData
import androidx.wear.watchface.complications.data.PlainComplicationText
import androidx.wear.watchface.complications.data.RangedValueComplicationData
import androidx.wear.watchface.complications.data.ShortTextComplicationData
import androidx.wear.watchface.complications.datasource.ComplicationDataTimeline
import androidx.wear.watchface.complications.datasource.ComplicationRequest
import androidx.wear.watchface.complications.datasource.SuspendingTimelineComplicationDataSourceService
import androidx.wear.watchface.complications.datasource.TimeInterval
import androidx.wear.watchface.complications.datasource.TimelineEntry
import java.time.Instant

/**
 * Battery % for a watch face, as short text or a ring. Updated when the phone sends a reading. "Charging" is
 * only given for as long as the reading counts as live, so it goes by itself if the phone stops sending.
 */
class OceanComplicationService : SuspendingTimelineComplicationDataSourceService() {
    override fun getPreviewData(type: ComplicationType): ComplicationData? =
        data(this, type, WatchReading(soc = 72.0, updatedAt = 1), charging = false)

    override suspend fun onComplicationRequest(request: ComplicationRequest): ComplicationDataTimeline? {
        val r = LastReading.load(this)
        val now = System.currentTimeMillis()
        val plain = data(this, request.complicationType, r, charging = false) ?: return null
        val charging = r?.chargingUntil(now)?.let { until ->
            data(this, request.complicationType, r, charging = true)
                ?.let { TimelineEntry(TimeInterval(Instant.ofEpochMilli(now), Instant.ofEpochMilli(until)), it) }
        }
        return ComplicationDataTimeline(plain, listOfNotNull(charging))
    }

    companion object {
        fun data(context: Context, type: ComplicationType, r: WatchReading?, charging: Boolean): ComplicationData? {
            val soc = r?.soc ?: return NoDataComplicationData()
            val text = PlainComplicationText.Builder(WatchFormat.soc(r)).build()
            val title = PlainComplicationText.Builder(if (charging) context.getString(R.string.status_charging) else "Ocean").build()
            val description = PlainComplicationText.Builder(context.getString(R.string.complication_description, WatchFormat.soc(r))).build()
            val open = PendingIntent.getActivity(
                context, 0, Intent(context, MainActivity::class.java),
                PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
            )
            return when (type) {
                ComplicationType.SHORT_TEXT -> ShortTextComplicationData.Builder(text, description)
                    .setTitle(title)
                    .setTapAction(open)
                    .build()
                ComplicationType.RANGED_VALUE -> RangedValueComplicationData.Builder(
                    value = soc.toFloat().coerceIn(0f, 100f), min = 0f, max = 100f, contentDescription = description,
                )
                    .setText(text)
                    .setTitle(title)
                    .setTapAction(open)
                    .build()
                else -> null
            }
        }
    }
}
