package com.justicemw.oceanlive.car

import android.Manifest
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Build
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.core.content.ContextCompat
import com.justicemw.oceanlive.Format
import com.justicemw.oceanlive.MainActivity
import com.justicemw.oceanlive.R
import java.time.LocalDate
import kotlin.math.roundToInt

/** The battery-health warnings, each with its own notification [id] so one never replaces another. */
enum class HealthWarning(val id: Int) { Aux12v(11), Cells(12), Temp(13) }

/** Remembers which alerts were sent. Pure logic so it can be unit tested. */
class AlertMemory {
    private var highSent = false
    private val healthSent = mutableMapOf<HealthWarning, LocalDate>()

    /**
     * True once when a charge reaches [target]. The alert is armed again when the battery is back
     * below it (a full percent, so a reading settling around the target doesn't count), not when the
     * mode changes: a dropped adapter link shows the car as parked while it still charges.
     */
    fun reachedTarget(soc: Double, target: Int, charging: Boolean): Boolean {
        if (soc <= target - 1) highSent = false
        if (!charging || soc < target || highSent) return false
        highSent = true
        return true
    }

    /** True when [warning] wasn't sent yet on [day]. */
    fun healthDue(warning: HealthWarning, day: LocalDate): Boolean = healthSent.put(warning, day) != day

    /** Forgets the warnings of other days than [day]. */
    fun newDay(day: LocalDate) {
        healthSent.values.removeAll { it != day }
    }
}

/** Charge and battery-health notifications. Decides when to fire; never repeats itself. */
class Alerts(private val context: Context) {
    private val memory = AlertMemory()
    private var lowSent = false

    init {
        if (Build.VERSION.SDK_INT >= 26) {
            val nm = context.getSystemService(NotificationManager::class.java)
            nm.createNotificationChannel(NotificationChannel(CHANNEL_ALERTS, context.getString(R.string.channel_alerts), NotificationManager.IMPORTANCE_HIGH))
            nm.createNotificationChannel(NotificationChannel(CHANNEL_SERVICE, context.getString(R.string.channel_connection), NotificationManager.IMPORTANCE_LOW))
        }
    }

    fun check(s: Snapshot, mode: Mode, settings: Settings) {
        val soc = s.soc
        if (settings.alertsOn && soc != null) {
            if (memory.reachedTarget(soc, settings.alertHigh, mode == Mode.Charging)) {
                notify(1, context.getString(R.string.alert_charged_title, settings.alertHigh), context.getString(R.string.alert_charged_body))
            }
            if (soc <= settings.alertLow && !lowSent && mode != Mode.Charging) {
                lowSent = true
                notify(2, context.getString(R.string.alert_low_title), context.getString(R.string.alert_low_body, soc.roundToInt()))
            }
            if (soc > settings.alertLow + 3) lowSent = false
        }
        if (settings.healthAlerts) {
            s.aux12v?.let {
                if (it < 11.8 && mode != Mode.Driving) {
                    health(HealthWarning.Aux12v, context.getString(R.string.alert_12v_title), context.getString(R.string.alert_12v_body, Format.n(it, 2)))
                }
            }
            s.cellSpread?.let { if (it > 80) health(HealthWarning.Cells, context.getString(R.string.alert_cells_title), context.getString(R.string.alert_cells_body, it.roundToInt())) }
            s.tempMax?.let { if (it > 55) health(HealthWarning.Temp, context.getString(R.string.alert_hot_title), context.getString(R.string.alert_hot_body, it.roundToInt())) }
        }
    }

    /** Low 12V seen while the car sleeps (see [LowVoltAlarm]); uses the Battery warnings switch. */
    fun low12v(level: LowVoltAlarm.Level, volts: Double, settings: Settings) {
        if (!settings.healthAlerts) return
        val v = Format.n(volts, 2)
        when (level) {
            LowVoltAlarm.Level.Low -> notify(20, context.getString(R.string.alert_12v_low_title), context.getString(R.string.alert_12v_low_body, v))
            LowVoltAlarm.Level.VeryLow -> notify(21, context.getString(R.string.alert_12v_very_low_title), context.getString(R.string.alert_12v_very_low_body, v))
        }
    }

    /** Watching the 12V was cut off (see [Car.reportWatchCutOff]). */
    fun watchStopped() = notify(22, context.getString(R.string.alert_watch_stopped_title), context.getString(R.string.alert_watch_stopped_body))

    fun chargingStopped(entry: HistoryEntry, settings: Settings) {
        if (!settings.alertsOn || !settings.alertStop) return
        val soc = entry.socEnd?.roundToInt()
        val added = context.getString(R.string.alert_stopped_added, Format.n(entry.kwh, 1))
        val body = if (soc != null) context.getString(R.string.alert_stopped_at, soc) + " " + added else added
        notify(3, context.getString(R.string.alert_stopped_title), body)
    }

    /**
     * Called when a new session starts (not on a reconnect after a short drop). Connecting again repeats
     * nothing: each health warning comes at most once a day.
     */
    fun resetHealth() = memory.newDay(LocalDate.now())

    private fun health(warning: HealthWarning, title: String, body: String) {
        // Without permission nothing was shown, so it doesn't count as today's warning.
        if (allowed && memory.healthDue(warning, LocalDate.now())) notify(warning.id, title, body)
    }

    private val allowed: Boolean
        get() = Build.VERSION.SDK_INT < 33 ||
            ContextCompat.checkSelfPermission(context, Manifest.permission.POST_NOTIFICATIONS) == PackageManager.PERMISSION_GRANTED

    private fun notify(id: Int, title: String, body: String) {
        if (!allowed) return
        val n = NotificationCompat.Builder(context, CHANNEL_ALERTS)
            .setSmallIcon(R.drawable.ic_stat_ocean)
            .setContentTitle(title)
            .setContentText(body)
            .setStyle(NotificationCompat.BigTextStyle().bigText(body))
            .setContentIntent(openApp(context))
            .setAutoCancel(true)
            .build()
        try {
            NotificationManagerCompat.from(context).notify(id, n)
        } catch (_: SecurityException) {
        }
    }

    companion object {
        const val CHANNEL_ALERTS = "alerts"
        const val CHANNEL_SERVICE = "service"

        fun openApp(context: Context): PendingIntent = PendingIntent.getActivity(
            context, 0,
            Intent(context, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP),
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
        )
    }
}
