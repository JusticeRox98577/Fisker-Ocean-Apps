package com.justicemw.oceanlive

import com.justicemw.oceanlive.ui.TripMapStyle
import org.junit.Assert.assertEquals
import org.junit.Test

class TripMapStyleTest {
    @Test fun listUrlSaysWhereTheTripStartsCoarsely() {
        assertEquals("https://h.example/api/maps/tiles?near=53,13", TripMapStyle.listUrl("https://h.example/", 52.52, 13.4))
        assertEquals("https://h.example/api/maps/tiles", TripMapStyle.listUrl("https://h.example", null, null))
    }

    @Test fun ourStyleOnlyWhereTheListNamesItElseOpenFreeMap() {
        val na = """{"style_url":"https://tiles.openfreemap.org/styles/liberty","styles":{"oceanlive-dark":"https://h.example/api/maps/styles/oceanlive-dark.json?v=1","oceanlive-light":"https://h.example/api/maps/styles/oceanlive-light.json?v=1","liberty":"https://tiles.openfreemap.org/styles/liberty"},"fallback_style_url":"https://tiles.openfreemap.org/styles/liberty"}"""
        assertEquals("https://h.example/api/maps/styles/oceanlive-dark.json?v=1", TripMapStyle.candidates(na, night = true).first())
        assertEquals("https://h.example/api/maps/styles/oceanlive-light.json?v=1", TripMapStyle.candidates(na, night = false).first())
        val eu = """{"style_url":"https://tiles.openfreemap.org/styles/liberty","styles":{"liberty":"https://tiles.openfreemap.org/styles/liberty","positron":"https://tiles.openfreemap.org/styles/positron"}}"""
        assertEquals("https://tiles.openfreemap.org/styles/liberty", TripMapStyle.candidates(eu, night = true).first())
        assertEquals("https://tiles.openfreemap.org/styles/positron", TripMapStyle.candidates(eu, night = false).first())
        // no list: OpenFreeMap (our style may have no tiles where the trip is)
        assertEquals(TripMapStyle.OPENFREEMAP_DARK, TripMapStyle.candidates(null, night = true).first())
        assertEquals(TripMapStyle.candidates(eu, true), TripMapStyle.candidates(eu, true).distinct())
    }
}
