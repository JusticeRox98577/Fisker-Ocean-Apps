package com.justicemw.oceanlive

import android.annotation.SuppressLint
import android.content.Intent
import android.content.pm.ApplicationInfo
import androidx.car.app.CarAppService
import androidx.car.app.CarContext
import androidx.car.app.Screen
import androidx.car.app.Session
import androidx.car.app.model.Pane
import androidx.car.app.model.PaneTemplate
import androidx.car.app.model.Row
import androidx.car.app.model.Template
import androidx.car.app.validation.HostValidator
import androidx.lifecycle.DefaultLifecycleObserver
import androidx.lifecycle.LifecycleOwner
import com.justicemw.oceanlive.car.Car
import com.justicemw.oceanlive.car.CarState
import com.justicemw.oceanlive.car.HistoryEntry
import com.justicemw.oceanlive.car.Mode
import com.justicemw.oceanlive.car.Settings
import com.justicemw.oceanlive.car.Status
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.MainScope
import kotlinx.coroutines.cancel
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlin.math.roundToInt

/** Android Auto: a read-only dashboard of the same live data the phone shows. */
class OceanCarService : CarAppService() {
    /**
     * The service is exported, so only Android Auto hosts signed by Google may bind to it.
     * Debug builds accept any host, for the desktop head unit. The allowlist is the one the
     * car-app library ships and Google's documentation uses (lint calls it private).
     */
    @SuppressLint("PrivateResource")
    override fun createHostValidator(): HostValidator =
        if ((applicationInfo.flags and ApplicationInfo.FLAG_DEBUGGABLE) != 0) {
            HostValidator.ALLOW_ALL_HOSTS_VALIDATOR
        } else {
            HostValidator.Builder(applicationContext)
                .addAllowedHosts(androidx.car.app.R.array.hosts_allowlist_sample)
                .build()
        }

    override fun onCreateSession(): Session = object : Session() {
        init {
            // While Android Auto shows the app, keep reading even with the phone screen off.
            lifecycle.addObserver(object : DefaultLifecycleObserver {
                override fun onCreate(owner: LifecycleOwner) {
                    Car.init(carContext)
                    Car.setCarScreenConnected(true)
                }

                override fun onDestroy(owner: LifecycleOwner) {
                    Car.setCarScreenConnected(false)
                }
            })
        }

        override fun onCreateScreen(intent: Intent): Screen {
            Car.init(carContext)
            return DashScreen(carContext)
        }
    }
}

/** One line of the Android Auto screen. The [title] never changes; everything that does is in [texts] (two at most). */
internal data class DashRow(val title: String, val texts: List<String>)

/**
 * The Android Auto screen as text: always the same rows with the same titles. The host counts a changed
 * title or number of rows as a new page, and after 5 of those it closes the app with an error.
 */
internal fun dashRows(s: Strings, state: CarState, settings: Settings, history: List<HistoryEntry>): List<DashRow> {
    val snap = state.snapshot
    fun row(title: String, vararg texts: String?) = DashRow(title, texts.filterNotNull().filter { it.isNotBlank() })
    val titles = listOf(s.get(R.string.auto_charge), s.get(R.string.auto_power), s.get(R.string.auto_battery), "12V")
    if (state.status != Status.Live && snap.soc == null) {
        return listOf(row(titles[0], s.get(R.string.status_not_connected), s.get(R.string.auto_open_phone))) + titles.drop(1).map { row(it, "—") }
    }
    val doing = when (state.mode) {
        Mode.Charging -> s.get(R.string.status_charging) +
            (state.currentCharge?.let { " · " + s.get(R.string.auto_kwh_added, Format.n(it.kwh, 1)) } ?: "")
        Mode.Driving -> s.get(R.string.status_driving)
        Mode.Parked -> s.get(R.string.status_parked)
    }
    return listOf(
        row(titles[0], snap.soc?.let { "${Format.n(it, 1)}%" } ?: "—", Format.range(snap.soc, settings, history)?.let { s.get(R.string.auto_range, it) }),
        row(titles[1], snap.powerKw?.let { "${Format.n(it, 1)} kW" } ?: "—", doing),
        row(titles[2], Format.temp(snap.tempAvg, settings) ?: "—", snap.cellSpread?.let { s.get(R.string.auto_cell_spread, it.roundToInt()) }),
        row(titles[3], snap.aux12v?.let { "${Format.n(it, 2)} V" } ?: "—", s.get(if (state.status == Status.Live) R.string.auto_live else R.string.last_reading)),
    )
}

class DashScreen(context: CarContext) : Screen(context) {
    private var scope: CoroutineScope? = null
    /** The rows on the car's screen now. */
    private var shown: List<DashRow>? = null

    init {
        lifecycle.addObserver(object : DefaultLifecycleObserver {
            override fun onStart(owner: LifecycleOwner) {
                val s = MainScope()
                scope = s
                // Templates have a refresh budget, so redraw at a calm pace, and only when something changed.
                s.launch {
                    while (true) {
                        delay(5_000)
                        if (rows() != shown) invalidate()
                    }
                }
            }

            override fun onStop(owner: LifecycleOwner) {
                scope?.cancel()
                scope = null
            }
        })
    }

    override fun onGetTemplate(): Template {
        val pane = Pane.Builder()
        rows().also { shown = it }.forEach { r ->
            val row = Row.Builder().setTitle(r.title)
            r.texts.forEach { row.addText(it) }
            pane.addRow(row.build())
        }
        return PaneTemplate.Builder(pane.build()).setTitle(carContext.getString(R.string.app_name)).build()
    }

    private fun rows() = dashRows(carContext.strings(), Car.state.value, Car.settings.value, Car.history.value)
}
