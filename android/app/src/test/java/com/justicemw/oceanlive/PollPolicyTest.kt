package com.justicemw.oceanlive

import com.justicemw.oceanlive.car.Abrp
import com.justicemw.oceanlive.car.AbrpPacer
import com.justicemw.oceanlive.car.FaultScan
import com.justicemw.oceanlive.car.PollPolicy
import com.justicemw.oceanlive.car.ReconnectBudget
import com.justicemw.oceanlive.car.SeedKeySigner
import com.justicemw.oceanlive.car.SleepPolicy
import com.justicemw.oceanlive.car.SlowValues
import com.justicemw.oceanlive.obd.Ecus
import com.justicemw.oceanlive.obd.Elm
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** The rules around the poll loop: reconnects, a hung adapter, old values, ABRP and what may be sent at all. */
class PollPolicyTest {
    private val t0 = 1_700_000_000_000L

    @Test fun oneReadingDoesNotRefillTheReconnects() {
        val budget = ReconnectBudget()
        repeat(SleepPolicy.maxReconnects) {
            budget.onReading(t0 + it * 30_000L)
            assertNotNull(budget.next())
        }
        budget.onReading(t0 + 200_000L)
        assertNull(budget.next())
    }

    @Test fun aSteadyMinuteRefillsTheReconnects() {
        val budget = ReconnectBudget()
        val first = budget.next()
        budget.next()
        budget.onReading(t0)
        budget.onReading(t0 + 30_000)
        budget.onReading(t0 + 60_000)
        assertEquals(first, budget.next())
    }

    @Test fun resetRefillsTheReconnects() {
        val budget = ReconnectBudget()
        while (budget.next() != null) Unit
        budget.reset()
        assertNotNull(budget.next())
    }

    @Test fun silentAdapterAfterThreeCommands() {
        assertFalse(PollPolicy.adapterSilent(0))
        assertFalse(PollPolicy.adapterSilent(2))
        assertTrue(PollPolicy.adapterSilent(3))
    }

    @Test fun aShortDropKeepsTheDriveOpen() {
        assertFalse(PollPolicy.gapTooLong(null, t0))
        assertFalse(PollPolicy.gapTooLong(t0, t0 + 3 * 60_000))
        assertTrue(PollPolicy.gapTooLong(t0, t0 + 6 * 60_000))
    }

    @Test fun slowValuesGoBlankAfterTwoMissedReads() {
        val slow = SlowValues()
        assertFalse(slow.expired("tempMax", answered = false))
        assertFalse(slow.expired("odometer", answered = false)) // counted on its own
        assertTrue(slow.expired("tempMax", answered = false))
        assertFalse(slow.expired("tempMax", answered = true))
        assertFalse(slow.expired("tempMax", answered = false))
    }

    @Test fun onlyOkCountsAsAccepted() {
        assertTrue(Elm.accepted("OK\r\r"))
        assertTrue(Elm.accepted("ATSH7E1\rOK\r"))
        assertFalse(Elm.accepted("?\r\r"))
        assertFalse(Elm.accepted("STOPPED\r"))
        assertFalse(Elm.accepted(""))
        assertFalse(Elm.accepted(null))
    }

    @Test fun versionsAskEveryModuleThatAnsweredTheScan() {
        val heard = FaultScan(finishedAt = t0, modules = mapOf("BMS" to "ok", "VCU" to "refused", "BCM" to "unreadable", "ESP" to "no answer"))
        assertEquals(listOf("BMS", "VCU", "BCM"), heard.modulesHeard.map { it.code })
    }

    @Test fun versionsAskEverythingWhenNothingAnsweredTheScan() {
        assertEquals(Ecus.scanList, FaultScan().modulesHeard)
        val asleep = FaultScan(finishedAt = t0, modules = Ecus.scanList.associate { it.code to "no answer" })
        assertEquals(Ecus.scanList, asleep.modulesHeard)
    }

    // ── ABRP ────────────────────────────────────────────────────

    private val sent = Abrp.Result(null)
    private val failed = Abrp.Result("No internet")
    private val rejected = Abrp.Result("rejected", rejected = true)

    @Test fun abrpSendsOneAtATime() {
        val pacer = AbrpPacer()
        assertTrue(pacer.start(t0, 5_000, "a"))
        assertFalse(pacer.start(t0 + 10_000, 5_000, "a"))
        pacer.finished(sent, "a")
        assertTrue(pacer.start(t0 + 10_000, 5_000, "a"))
        pacer.finished(sent, "a")
        assertFalse(pacer.start(t0 + 14_000, 5_000, "a"))
        assertTrue(pacer.start(t0 + 15_000, 5_000, "a"))
    }

    @Test fun abrpBacksOffAfterFailures() {
        val pacer = AbrpPacer()
        assertTrue(pacer.start(t0, 10_000, "a"))
        pacer.finished(failed, "a")
        assertFalse(pacer.start(t0 + 10_000, 10_000, "a"))
        assertTrue(pacer.start(t0 + 20_000, 10_000, "a"))
        pacer.finished(failed, "a")
        assertFalse(pacer.start(t0 + 50_000, 10_000, "a"))
        assertTrue(pacer.start(t0 + 60_000, 10_000, "a"))
        // Never longer than two minutes, and back to normal after a success.
        var now = t0 + 60_000
        repeat(20) {
            pacer.finished(failed, "a")
            now += 120_000
            assertTrue(pacer.start(now, 10_000, "a"))
        }
        pacer.finished(sent, "a")
        assertTrue(pacer.start(now + 10_000, 10_000, "a"))
    }

    @Test fun abrpStopsWhenTheTokenIsRefused() {
        val pacer = AbrpPacer()
        assertTrue(pacer.start(t0, 10_000, "old"))
        pacer.finished(rejected, "old")
        assertFalse(pacer.start(t0 + 3_600_000, 10_000, "old"))
        assertTrue(pacer.start(t0 + 3_600_000, 10_000, "new"))
        pacer.finished(rejected, "new")
        assertFalse(pacer.start(t0 + 7_200_000, 10_000, "new"))
        pacer.reset() // the user connected again: one more try
        assertTrue(pacer.start(t0 + 7_200_000, 10_000, "new"))
    }

    // ── The signing service's key ───────────────────────────────

    @Test fun onlyPlainHexKeysAreUsed() {
        assertEquals("AABBcc01", SeedKeySigner.usableKey("AABBcc01"))
        assertNotNull(SeedKeySigner.usableKey("00".repeat(64)))
        for (bad in listOf("", "ABC", "AABB\r2E1234", "AABB\n", "AA BB", "xyzz", "00".repeat(65))) {
            assertNull(bad, SeedKeySigner.usableKey(bad))
        }
    }
}
