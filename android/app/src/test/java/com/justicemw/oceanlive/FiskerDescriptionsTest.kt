package com.justicemw.oceanlive

import com.justicemw.oceanlive.car.FiskerDescriptions
import com.justicemw.oceanlive.obd.DescriptionSource
import com.justicemw.oceanlive.obd.DtcCatalog
import com.justicemw.oceanlive.obd.ecuNameRes
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** The optional Fisker fault-description download: its format, its rank, and the module names it uses. */
class FiskerDescriptionsTest {
    @After fun reset() = DtcCatalog.setImported(emptyMap())

    // The shape the hardware server serves (made-up wording; the real list is not in this repo).
    private val download = """
        {"dtcLabels": {
          "U1A0087": {"name": "Example module: no messages from the gateway", "ecu": "PVIU",
                      "causes": ["Loose connector"], "steps": ["Check the connector"], "impact": "Solar charging may stop.",
                      "source": "community-fisker-dtc", "rank": 2},
          "C1B0001": {"name": "Example sensor fault", "ecu": "iBooster", "causes": [], "steps": [], "impact": "",
                      "source": "community-fisker-dtc", "rank": 4}
        }}
    """.trimIndent()

    @Test fun readsTheServedFormatAtRankTwo() {
        val m = FiskerDescriptions.parse(download)!!
        assertEquals(setOf("U1A0087", "C1B0001"), m.keys)
        val d = m.getValue("U1A0087")
        assertEquals("Example module: no messages from the gateway", d.title)
        assertEquals("PVIU", d.module)
        assertEquals(listOf("Loose connector"), d.causes)
        assertEquals(listOf("Check the connector"), d.steps)
        assertEquals("Solar charging may stop.", d.impact)
        assertEquals(2, d.rank)
        // a file can't lift itself above the owner's own lists
        assertEquals(2, m.getValue("C1B0001").rank)
        assertNull(m.getValue("C1B0001").impact)
    }

    @Test fun nothingUsableIsNull() {
        assertNull(FiskerDescriptions.parse("<html>Not found</html>"))
        assertNull(FiskerDescriptions.parse("{\"error\": \"not yet\"}"))
        assertNull(FiskerDescriptions.parse(""))
    }

    @Test fun theOwnersListStillWins() {
        val fisker = FiskerDescriptions.parse(download)!!
        val own = DtcCatalog.parseImport("code,description\nU1A0087,My own words\n")
        DtcCatalog.setImported(DtcCatalog.mergeAll(fisker, own))
        val i = DtcCatalog.describe("U1A0087", null)
        assertEquals("My own words", i.title)
        assertEquals(DescriptionSource.Imported, i.source)
        assertEquals(listOf("Loose connector"), i.causes) // gaps filled from the download
        val other = DtcCatalog.describe("C1B0001", null)
        assertEquals("Example sensor fault", other.title)
        // our own wording: labelled as Ocean Live's list, never as Fisker's data
        assertEquals(R.string.source_ocean_live_list, other.sourceLabel)
        assertEquals(R.string.source_yours, i.sourceLabel)
    }

    @Test fun aRankTwoImportKeepsItsOwnLabel() {
        val odx = DtcCatalog.parseImport("""{"dtcLabels": {"P0A0D00": {"name": "Example", "source": "odx-fast"}}}""")
        DtcCatalog.setImported(odx)
        assertEquals(R.string.source_diagnostic_data, DtcCatalog.describe("P0A0D00", null).sourceLabel)
    }

    @Test fun savedCopyReadsBack() {
        val fisker = FiskerDescriptions.parse(download)!!
        assertEquals(fisker, FiskerDescriptions.parse(DtcCatalog.toJson(fisker)))
    }

    @Test fun comesFromTheHardwareServer() = assertEquals("https://hardware.oceanlive.org/api/dtc-catalog", FiskerDescriptions.URL)

    @Test fun moduleNamesForDescriptionLists() {
        for (code in listOf("ADAS", "AMPHA", "AMPSO", "PVIU", "SCM", "WTC_B", "WTC_H", "iBooster")) assertNotNull(code, ecuNameRes(code))
        assertEquals(ecuNameRes("IBOOSTER"), ecuNameRes("iBooster"))
        assertEquals("Battery coolant heater", EnStrings.get(ecuNameRes("WTC_B")!!))
        assertEquals("Cabin coolant heater", EnStrings.get(ecuNameRes("WTC_H")!!))
        assertTrue(EnStrings.get(R.string.v12_calib_steps).contains("5 A"))
    }
}
