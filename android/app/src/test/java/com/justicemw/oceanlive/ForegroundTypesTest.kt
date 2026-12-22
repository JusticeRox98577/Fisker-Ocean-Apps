package com.justicemw.oceanlive

import android.content.pm.ServiceInfo
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class ForegroundTypesTest {
    private val both = ServiceInfo.FOREGROUND_SERVICE_TYPE_CONNECTED_DEVICE or ServiceInfo.FOREGROUND_SERVICE_TYPE_LOCATION

    @Test fun constantsMatchAndroid() {
        assertEquals(ServiceInfo.FOREGROUND_SERVICE_TYPE_CONNECTED_DEVICE, ForegroundTypes.CONNECTED_DEVICE)
        assertEquals(ServiceInfo.FOREGROUND_SERVICE_TYPE_LOCATION, ForegroundTypes.LOCATION)
    }

    @Test fun locationFallsBackToConnectedDeviceOnly() {
        assertEquals(listOf(both, ForegroundTypes.CONNECTED_DEVICE), ForegroundTypes.attempts(34, wantLocation = true))
        assertEquals(listOf(ForegroundTypes.CONNECTED_DEVICE), ForegroundTypes.attempts(34, wantLocation = false))
        assertEquals(listOf(0), ForegroundTypes.attempts(28, wantLocation = true))
    }

    @Test fun locationRefusedOnlyAfterTheFallback() {
        val wanted = ForegroundTypes.attempts(34, true)
        assertFalse(ForegroundTypes.locationRefused(wanted, both))
        assertTrue(ForegroundTypes.locationRefused(wanted, ForegroundTypes.CONNECTED_DEVICE))
        val notWanted = ForegroundTypes.attempts(34, false)
        assertFalse(ForegroundTypes.locationRefused(notWanted, ForegroundTypes.CONNECTED_DEVICE))
        assertFalse(ForegroundTypes.locationRefused(ForegroundTypes.attempts(26, true), 0))
    }

    @Test fun locationInTheBackgroundNeedsTheTypeFromAndroid10() {
        assertFalse(ForegroundTypes.allowsLocation(34, ForegroundTypes.CONNECTED_DEVICE)) // switched on later: ask again
        assertTrue(ForegroundTypes.allowsLocation(34, both))
        assertTrue(ForegroundTypes.allowsLocation(28, 0)) // no types before Android 10
        assertFalse(ForegroundTypes.allowsLocation(34, null))
        assertFalse(ForegroundTypes.allowsLocation(28, null))
    }

    @Test fun networkPositionsOnlyWhenGpsIsQuiet() {
        assertTrue(PhoneFixes.use(gps = false, now = 1_000, lastGpsAt = null)) // no GPS yet
        assertFalse(PhoneFixes.use(gps = false, now = 6_000, lastGpsAt = 1_000))
        assertFalse(PhoneFixes.use(gps = false, now = 1_000 + PhoneFixes.GPS_QUIET_MS, lastGpsAt = 1_000))
        assertTrue(PhoneFixes.use(gps = false, now = 1_001 + PhoneFixes.GPS_QUIET_MS, lastGpsAt = 1_000)) // e.g. in a garage
        assertTrue(PhoneFixes.use(gps = true, now = 6_000, lastGpsAt = 1_000))
    }

    @Test fun aStopWhileStartingWaitsUntilTheServiceIsUp() {
        val gate = StartGate()
        assertTrue(gate.mayStopNow()) // not running: nothing to wait for
        gate.starting()
        assertFalse(gate.mayStopNow())
        assertTrue(gate.started()) // now it stops itself
        assertTrue(gate.mayStopNow())
    }

    @Test fun aNewStartCancelsAWaitingStop() {
        val gate = StartGate()
        gate.starting()
        gate.mayStopNow()
        gate.starting()
        assertFalse(gate.started())
        assertTrue(gate.mayStopNow())
        assertFalse(gate.started())
    }
}
