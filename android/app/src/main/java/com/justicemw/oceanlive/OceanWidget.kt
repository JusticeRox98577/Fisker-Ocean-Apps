package com.justicemw.oceanlive

import android.appwidget.AppWidgetManager
import android.appwidget.AppWidgetProvider
import android.content.ComponentName
import android.content.Context
import android.text.format.DateUtils
import android.widget.RemoteViews
import com.justicemw.oceanlive.car.Car
import com.justicemw.oceanlive.car.CarState
import com.justicemw.oceanlive.car.Mode
import com.justicemw.oceanlive.car.ParkedMark
import com.justicemw.oceanlive.car.Status
import java.text.DateFormat
import kotlin.math.roundToInt

/** Home-screen widget with the charge, the range and what the car is doing. */
class OceanWidget : AppWidgetProvider() {
    override fun onUpdate(context: Context, manager: AppWidgetManager, ids: IntArray) {
        Car.init(context)
        ids.forEach { manager.updateAppWidget(it, views(context)) }
    }

    companion object {
        fun updateAll(context: Context) {
            // Null on a device without home-screen widgets; this runs at every app start.
            val manager: AppWidgetManager = AppWidgetManager.getInstance(context) ?: return
            val ids = manager.getAppWidgetIds(ComponentName(context, OceanWidget::class.java))
            if (ids.isNotEmpty()) ids.forEach { manager.updateAppWidget(it, views(context)) }
        }

        private fun views(context: Context): RemoteViews {
            val state = Car.state.value
            val settings = Car.settings.value
            // After a restart nothing has been read yet: the last charge is still known, with its time.
            val mark = Car.lastMark
            val soc = state.snapshot.soc ?: mark?.soc
            val v = RemoteViews(context.packageName, R.layout.widget_ocean)
            v.setTextViewText(R.id.widget_soc, soc?.let { "${it.roundToInt()}%" } ?: "—")
            val range = Format.range(soc, settings, Car.history.value)
            v.setTextViewText(R.id.widget_range, range ?: "")
            v.setTextViewText(R.id.widget_status, status(context.strings(), state, mark) {
                DateUtils.formatSameDayTime(it, System.currentTimeMillis(), DateFormat.SHORT, DateFormat.SHORT).toString()
            })
            v.setOnClickPendingIntent(R.id.widget_root, com.justicemw.oceanlive.car.Alerts.openApp(context))
            return v
        }

        /**
         * What the car is doing and when that was read: nothing redraws the widget once Android has closed
         * the app, so the time shows how old it is.
         */
        internal fun status(s: Strings, state: CarState, mark: ParkedMark?, time: (Long) -> String): String {
            val snap = state.snapshot
            fun at(t: Long?) = t?.let { " · " + time(it) } ?: ""
            val read = state.lastUpdate ?: mark?.time
            return when {
                state.status == Status.Live && state.mode == Mode.Charging ->
                    s.get(R.string.status_charging) + (snap.powerKw?.let { " · " + Format.n(it, 1) + " kW" } ?: "") + at(state.lastUpdate)
                state.status == Status.Live && state.mode == Mode.Driving -> s.get(R.string.status_driving) + at(state.lastUpdate)
                state.status == Status.Live -> s.get(R.string.auto_live) + at(state.lastUpdate)
                state.status == Status.Watching ->
                    s.get(R.string.widget_asleep) + (snap.aux12v?.let { " · 12V " + Format.n(it, 2) + " V" } ?: "") + at(state.watchedAt)
                read != null -> s.get(R.string.widget_as_of, time(read))
                else -> s.get(R.string.widget_tap_to_connect)
            }
        }
    }
}
