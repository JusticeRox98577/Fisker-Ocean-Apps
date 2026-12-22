package com.justicemw.oceanlive

import com.justicemw.oceanlive.car.AlertMemory
import com.justicemw.oceanlive.car.HealthWarning
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import java.time.LocalDate

class AlertsTest {
    private val today = LocalDate.of(2026, 12, 22)

    @Test fun chargedAlertComesOncePerCharge() {
        val m = AlertMemory()
        assertFalse(m.reachedTarget(79.9, 80, charging = true))
        assertTrue(m.reachedTarget(80.0, 80, charging = true))
        assertFalse(m.reachedTarget(80.5, 80, charging = true))
        // The adapter drops and reconnects: parked for a few readings, then charging again.
        assertFalse(m.reachedTarget(81.0, 80, charging = false))
        assertFalse(m.reachedTarget(81.2, 80, charging = true))
        // Settling just under the target isn't a new charge.
        assertFalse(m.reachedTarget(79.6, 80, charging = false))
        assertFalse(m.reachedTarget(80.1, 80, charging = true))
        // Driven below the target: the next charge alerts again.
        assertFalse(m.reachedTarget(62.0, 80, charging = false))
        assertTrue(m.reachedTarget(80.2, 80, charging = true))
    }

    @Test fun parkedAboveTheTargetIsNoAlert() {
        assertFalse(AlertMemory().reachedTarget(95.0, 80, charging = false))
    }

    @Test fun healthWarningsRepeatOnlyOnANewDay() {
        val m = AlertMemory()
        assertTrue(m.healthDue(HealthWarning.Aux12v, today))
        assertFalse(m.healthDue(HealthWarning.Aux12v, today))
        assertTrue("another warning isn't held back", m.healthDue(HealthWarning.Cells, today))
        m.newDay(today) // a reconnect on the same day
        assertFalse(m.healthDue(HealthWarning.Aux12v, today))
        assertFalse(m.healthDue(HealthWarning.Cells, today))
        assertTrue(m.healthDue(HealthWarning.Aux12v, today.plusDays(1)))
        assertFalse(m.healthDue(HealthWarning.Aux12v, today.plusDays(1)))
    }

    @Test fun everyHealthWarningHasItsOwnNotification() {
        val ids = HealthWarning.entries.map { it.id }
        assertEquals(ids.size, ids.toSet().size)
        // 1-3 are the charge alerts, 20 and 21 the 12V alarm while asleep, 100 the connection.
        assertTrue(ids.none { it in setOf(1, 2, 3, 20, 21, 100) })
    }
}
