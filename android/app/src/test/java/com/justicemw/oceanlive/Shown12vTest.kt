package com.justicemw.oceanlive

import com.justicemw.oceanlive.car.CarState
import com.justicemw.oceanlive.car.Snapshot
import com.justicemw.oceanlive.car.Status
import com.justicemw.oceanlive.car.V12Log
import com.justicemw.oceanlive.car.V12Mode
import com.justicemw.oceanlive.car.V12Sample
import com.justicemw.oceanlive.ui.Shown12v
import com.justicemw.oceanlive.ui.shown12v
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

/** The Battery tab's 12V card: "Now" only while the car is being read. */
class Shown12vTest {
    private val t0 = 1_700_000_000_000L
    private val driving = Snapshot(aux12v = 14.1, aux12vSource = V12Log.SOURCE_BMS, time = t0)
    private val saved = listOf(V12Sample(t0 - 30_000, 14.08, V12Log.SOURCE_BMS, V12Mode.Driving))

    @Test fun nowWhileLive() =
        assertEquals(Shown12v(14.1, V12Log.SOURCE_BMS, live = true, time = null), shown12v(CarState(Status.Live, snapshot = driving, lastUpdate = t0), saved, now = t0 + 5_000))

    // Connected again hours later: until the car answers, the snapshot is still the one from the last drive.
    @Test fun notNowBeforeTheFirstReadingOfANewConnection() {
        val state = CarState(Status.Live, snapshot = driving, lastUpdate = t0)
        assertEquals(Shown12v(14.08, V12Log.SOURCE_BMS, live = false, time = t0 - 30_000), shown12v(state, saved, now = t0 + 3 * 3_600_000L))
    }

    // Disconnect keeps the snapshot: its voltage must not pass for the current one.
    @Test fun lastReadingWithItsTimeAfterDisconnect() {
        for (status in listOf(Status.Idle, Status.Error, Status.Connecting, Status.Reconnecting)) {
            val state = CarState(status, snapshot = driving, lastUpdate = t0)
            assertEquals(Shown12v(14.08, V12Log.SOURCE_BMS, live = false, time = t0 - 30_000), shown12v(state, saved, now = t0 + 5_000))
            assertEquals(Shown12v(14.1, V12Log.SOURCE_BMS, live = false, time = t0), shown12v(state, emptyList(), now = t0 + 5_000))
        }
    }

    @Test fun watchingShowsWhenItWasRead() {
        val asleep = Snapshot(aux12v = 12.6, aux12vSource = V12Log.SOURCE_ASLEEP)
        assertEquals(
            Shown12v(12.6, V12Log.SOURCE_ASLEEP, live = false, time = t0),
            shown12v(CarState(Status.Watching, snapshot = asleep, watchedAt = t0), saved),
        )
    }

    @Test fun nothingYet() = assertNull(shown12v(CarState(), emptyList()))
}
