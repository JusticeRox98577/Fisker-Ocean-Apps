package com.justicemw.oceanlive

import com.justicemw.oceanlive.car.CarState
import com.justicemw.oceanlive.car.EntryKind
import com.justicemw.oceanlive.car.HistoryEntry
import com.justicemw.oceanlive.car.Mode
import com.justicemw.oceanlive.car.ParkedMark
import com.justicemw.oceanlive.car.Settings
import com.justicemw.oceanlive.car.Snapshot
import com.justicemw.oceanlive.car.Status
import com.justicemw.oceanlive.car.WatchSync
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import java.util.Locale

/** The places outside the app that show the car: Android Auto, the home-screen widget and the watch. */
class GlanceTest {
    private val t0 = 1_700_000_000_000L
    private val settings = Settings(useMiles = false, useFahrenheit = false)

    @Before fun english() = Locale.setDefault(Locale.US)

    private fun live(mode: Mode = Mode.Driving, packA: Double = -50.0, aux: Double = 13.45) = CarState(
        status = Status.Live, mode = mode, lastUpdate = t0,
        snapshot = Snapshot(soc = 72.3, packV = 400.0, packA = packA, tempAvg = 21.0, cellMax = 3812.0, cellMin = 3778.0, aux12v = aux, time = t0),
    )

    private fun rows(state: CarState) = dashRows(EnStrings, state, settings, emptyList())

    @Test fun androidAutoTitlesNeverChange() {
        val charge = HistoryEntry(EntryKind.Charge, t0, t0, 50.0, 60.0, 11.0)
        val states = listOf(
            CarState(), live(), live(packA = 80.0, aux = 14.1), live(Mode.Charging, 100.0).copy(currentCharge = charge), live(Mode.Parked),
            live().copy(status = Status.Idle), CarState(status = Status.Live), CarState(status = Status.Reconnecting),
        )
        for (s in states) {
            assertEquals(listOf("Charge", "Power", "Battery", "12V"), rows(s).map { it.title })
            assertTrue(rows(s).all { it.texts.size in 1..2 }) // Android Auto shows two lines at most
        }
    }

    @Test fun androidAutoShowsTheValuesUnderTheTitles() {
        val r = rows(live())
        assertEquals("72.3%", r[0].texts[0])
        assertTrue(r[0].texts[1].startsWith("Range"))
        assertEquals(listOf("-20.0 kW", "Driving"), r[1].texts)
        assertEquals(listOf("21.0 °C", "Cell spread 34 mV"), r[2].texts)
        assertEquals(listOf("13.45 V", "Live"), r[3].texts)
        assertEquals("Last reading", rows(live().copy(status = Status.Idle))[3].texts[1])
        assertEquals("Not connected", rows(CarState())[0].texts[0])
        assertEquals(rows(live()), rows(live().copy(lastUpdate = t0 + 5_000))) // nothing to redraw
    }

    private fun widget(state: CarState, mark: ParkedMark? = null) = OceanWidget.status(EnStrings, state, mark) { "T${it - t0}" }

    @Test fun widgetSaysWhenItWasRead() {
        assertEquals("Charging · 40.0 kW · T0", widget(live(Mode.Charging, 100.0)))
        assertEquals("Driving · T0", widget(live()))
        assertEquals("As of T0", widget(live().copy(status = Status.Idle)))
        assertEquals("Car asleep · 12V 13.45 V · T60", widget(live().copy(status = Status.Watching, watchedAt = t0 + 60)))
    }

    @Test fun widgetKeepsTheLastChargeAfterARestart() {
        assertEquals("As of T-5", widget(CarState(), ParkedMark(t0 - 5, 72.0)))
        assertEquals("Tap to connect", widget(CarState()))
    }

    @Test fun watchIsWokenForAStatusChangeOrOnceAMinute() {
        fun reading(s: CarState) = WatchSync.reading(s, settings, emptyList())
        val wake = WatchWake()
        assertTrue(wake.urgent(reading(live()), t0))
        assertFalse(wake.urgent(reading(live(packA = -60.0)), t0 + 15_000))
        assertFalse(wake.urgent(reading(live(packA = -70.0)), t0 + 45_000))
        assertTrue(wake.urgent(reading(live(packA = -80.0)), t0 + 60_000))
        assertTrue(wake.urgent(reading(live(Mode.Parked)), t0 + 62_000))
        assertTrue(wake.urgent(reading(live(Mode.Parked).copy(status = Status.Idle)), t0 + 64_000))
    }

    @Test fun efficiencyOfADriveThatGainedEnergy() {
        val miles = settings.copy(useMiles = true)
        assertEquals("3.11 mi/kWh", Format.efficiency(200.0, miles))
        assertNull(Format.efficiency(0.0, miles)) // was infinity
        assertNull(Format.efficiency(-40.0, miles))
        assertEquals("-40 Wh/km", Format.efficiency(-40.0, settings))
    }
}
