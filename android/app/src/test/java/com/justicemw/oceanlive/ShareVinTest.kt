package com.justicemw.oceanlive

import com.justicemw.oceanlive.car.CarState
import com.justicemw.oceanlive.car.FaultScan
import com.justicemw.oceanlive.car.SavedCode
import com.justicemw.oceanlive.car.SavedScan
import com.justicemw.oceanlive.car.Settings
import com.justicemw.oceanlive.car.Snapshot
import com.justicemw.oceanlive.ui.faultReport
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/** The full VIN goes into a shared report only when the owner chose to include it. */
class ShareVinTest {
    private val vin = "VCF1ZBU20PG000123"

    @Test fun faultReportLeavesTheVinOutUnlessAsked() {
        val state = CarState(vin = vin)
        val without = faultReport(EnStrings, state, FaultScan())
        assertFalse(without, without.contains(vin))
        assertTrue(without, without.contains("VIN: …0123"))
        assertTrue(faultReport(EnStrings, state, FaultScan(), includeVin = true).contains("VIN: $vin"))
        assertFalse(faultReport(EnStrings, CarState(), FaultScan()).contains("VIN"))
    }

    @Test fun batteryReportLeavesTheVinOutUnlessAsked() {
        fun text(include: Boolean) = BatteryReports.build(
            EnStrings, 1_700_000_000_000L, vin, Snapshot(), Settings(), emptyList(), emptyList(), emptyList(), { "D" }, include, { "" },
        ).toString()
        assertFalse(text(false).contains(vin))
        assertTrue(text(false).contains("VIN …0123"))
        assertTrue(text(true).contains("VIN $vin"))
    }

    // The app doesn't ask when it hasn't read a VIN on this connection, but earlier scans still carry one.
    @Test fun batteryReportNeverShowsAnEarlierScansVin() {
        val scans = listOf(SavedScan(1_699_000_000_000L, vin, mapOf("BMS" to "ok"), listOf(SavedCode("BMS", "P0A1B00", 0x09))))
        for (current in listOf(null, "VCF1ZBU20PG000456")) {
            val text = BatteryReports.build(
                EnStrings, 1_700_000_000_000L, current, Snapshot(), Settings(), emptyList(), emptyList(), scans, { "D" }, false, { "" },
            ).toString()
            assertFalse(text, text.contains(vin))
        }
    }
}
